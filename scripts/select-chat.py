#!/usr/bin/env python3
"""
Local-only browser chooser for macOS iMessage group chats (~/Library/Messages/chat.db).

Privacy contract:
- Opens chat.db strictly read-only (mode=ro); never modifies chat.db.
- Serves the selection UI exclusively on 127.0.0.1 with a per-run CSRF/session token
  and opens it directly in the user's browser.
- Never prints the chooser URL, port, session token, chat IDs, display names, counts,
  dates, handles, phone numbers, emails, or message text to stdout or stderr.
- If browser opening fails, immediately shuts down the temporary server (invalidating
  the token) and emits only an opaque error status with a manual local retry hint.
- Writes only { chat_id, year, selected_at } to gitignored local state
  (default: scratch/chat-selection.json, mode 0600) and emits only an opaque status.
"""
import argparse
import datetime
import html
import json
import os
import pathlib
import secrets
import sqlite3
import subprocess
import sys
import threading
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_STATE = REPO_ROOT / "scratch" / "chat-selection.json"


def launch_browser(url: str) -> bool:
    """Open the localhost chooser directly in the user's browser without writing to stdout/stderr."""
    try:
        if sys.platform == "darwin":
            proc = subprocess.run(
                ["/usr/bin/open", url],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
                timeout=10,
            )
            return proc.returncode == 0
        return bool(webbrowser.open(url))
    except Exception:
        return False


def query_chats(db_path: str, year: int, limit: int):
    uri = f"file:{urllib.parse.quote(db_path, safe='/')}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT
                c.ROWID AS chat_id,
                COALESCE(NULLIF(TRIM(c.display_name), ''), '(unnamed group)') AS name,
                COUNT(DISTINCT chj.handle_id) + 1 AS member_count,
                COUNT(DISTINCT cmj.message_id) AS total_msgs,
                SUM(CASE WHEN strftime('%Y', datetime(m.date/1000000000 + 978307200, 'unixepoch', 'localtime')) = ? THEN 1 ELSE 0 END) AS year_msgs,
                MIN(date(m.date/1000000000 + 978307200, 'unixepoch', 'localtime')) AS first_day,
                MAX(date(m.date/1000000000 + 978307200, 'unixepoch', 'localtime')) AS last_day
            FROM chat c
            JOIN chat_message_join cmj ON c.ROWID = cmj.chat_id
            JOIN message m ON m.ROWID = cmj.message_id
            LEFT JOIN chat_handle_join chj ON c.ROWID = chj.chat_id
            GROUP BY c.ROWID
            HAVING member_count >= 2 AND year_msgs > 0
            ORDER BY year_msgs DESC, total_msgs DESC
            LIMIT ?
            """,
            (str(year), limit),
        )
        rows = cur.fetchall()
        return [
            {
                "chat_id": int(r[0]),
                "name": str(r[1]),
                "members": int(r[2]),
                "total_msgs": int(r[3]),
                "year_msgs": int(r[4]),
                "first_day": str(r[5] or "?"),
                "last_day": str(r[6] or "?"),
            }
            for r in rows
        ]
    finally:
        conn.close()


def safe_state_label(state_path: pathlib.Path) -> str:
    try:
        rel = state_path.resolve().relative_to(REPO_ROOT)
        return rel.as_posix()
    except ValueError:
        return state_path.name


def write_selection(state_path: pathlib.Path, chat_id: int, year: int):
    state_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "chat_id": int(chat_id),
        "year": int(year),
        "selected_at": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    tmp_path = state_path.with_suffix(state_path.suffix + ".tmp")
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
            fh.write("\n")
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
    os.chmod(tmp_path, 0o600)
    os.replace(tmp_path, state_path)
    os.chmod(state_path, 0o600)


def render_page(chats, year: int, token: str, state_label: str) -> bytes:
    rows_html = []
    for idx, c in enumerate(chats):
        checked = " checked" if idx == 0 else ""
        span = f"{c['first_day']} .. {c['last_day']}"
        rows_html.append(
            f"""
            <label class="row">
              <input type="radio" name="chat_id" value="{c['chat_id']}"{checked} required>
              <span class="row-main">
                <span class="row-name">{html.escape(c['name'])}</span>
                <span class="row-meta">{c['members']} members · {c['year_msgs']:,} msgs in {year} ({c['total_msgs']:,} total) · {html.escape(span)}</span>
              </span>
            </label>
            """
        )

    if rows_html:
        list_body = "\n".join(rows_html)
        submit_attr = ""
    else:
        list_body = f'<div class="empty">No group chats with messages found for {year}. Try another year above.</div>'
        submit_attr = " disabled"

    doc = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>chatwrap — Local Chat Chooser</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; padding: 24px 16px; min-height: 100vh;
      font: 13px/1.45 Tahoma, "Segoe UI", -apple-system, sans-serif;
      background: linear-gradient(180deg, #4b8fe2 0%, #86b7f0 55%, #5b9c39 100%);
      color: #162238;
      display: flex; align-items: flex-start; justify-content: center;
    }}
    .win {{
      width: 100%; max-width: 640px; background: #ece9d8;
      border: 2px solid #0054e3; border-radius: 8px 8px 4px 4px;
      box-shadow: 0 12px 30px rgba(0, 20, 60, 0.35); overflow: hidden;
    }}
    .tb {{
      background: linear-gradient(180deg, #245edb 0%, #1941a5 100%);
      color: #fff; font-weight: 700; padding: 8px 12px;
      display: flex; justify-content: space-between; align-items: center;
    }}
    .badge {{ font-size: 11px; font-weight: 600; background: rgba(255,255,255,0.18); padding: 2px 8px; border-radius: 10px; }}
    .body {{ padding: 14px; }}
    .note {{
      background: #ffffe1; border: 1px solid #b8ab72; padding: 8px 10px;
      border-radius: 3px; margin-bottom: 12px; font-size: 12px;
    }}
    .yearbar {{ display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }}
    .yearbar input[type="number"] {{
      width: 88px; padding: 4px 6px; border: 1px solid #7f9db9; background: #fff; font: inherit;
    }}
    .list {{
      max-height: 360px; overflow: auto; background: #fff;
      border: 1px solid #7f9db9; border-radius: 2px;
    }}
    .row {{
      display: flex; gap: 10px; align-items: flex-start; padding: 9px 10px;
      border-bottom: 1px solid #eceef4; cursor: pointer;
    }}
    .row:last-child {{ border-bottom: 0; }}
    .row:hover {{ background: #eef4ff; }}
    .row input {{ margin-top: 3px; }}
    .row-main {{ display: flex; flex-direction: column; gap: 2px; }}
    .row-name {{ font-weight: 700; color: #0a246a; }}
    .row-meta {{ font-size: 11.5px; color: #4d5970; }}
    .empty {{ padding: 18px; color: #5b6577; text-align: center; }}
    .actions {{ display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }}
    button {{
      font: inherit; font-weight: 600; padding: 6px 14px; cursor: pointer;
      background: linear-gradient(180deg, #fff 0%, #e4e0d0 100%);
      border: 1px solid #003c74; border-radius: 3px; color: #162238;
    }}
    button.primary {{
      background: linear-gradient(180deg, #3c8df0 0%, #1d5bc4 100%);
      color: #fff; border-color: #0e3885;
    }}
    button:disabled {{ opacity: 0.5; cursor: not-allowed; }}
    .foot {{ font-size: 11px; color: #4d5970; margin-top: 10px; }}
  </style>
</head>
<body>
  <main class="win">
    <header class="tb">
      <span>chatwrap — Select Group Chat</span>
      <span class="badge">127.0.0.1 only</span>
    </header>
    <div class="body">
      <div class="note">
        <strong>Private local chooser:</strong> Chat names, counts, dates, and this session token stay in your local browser and are <strong>never</strong> printed to stdout or sent to your coding agent. Saving writes only the selected chat ID &amp; year into gitignored <code>{html.escape(state_label)}</code>.
      </div>
      <form class="yearbar" method="get" action="/">
        <input type="hidden" name="token" value="{html.escape(token)}">
        <label for="year-input"><strong>Calendar year:</strong></label>
        <input id="year-input" type="number" name="year" value="{year}" min="2008" max="2100" required>
        <button type="submit">Load Year</button>
      </form>
      <form method="post" action="/select">
        <input type="hidden" name="token" value="{html.escape(token)}">
        <input type="hidden" name="year" value="{year}">
        <div class="list" role="radiogroup" aria-label="Local group chats">
          {list_body}
        </div>
        <div class="actions">
          <button type="submit" formaction="/cancel" formnovalidate>Cancel</button>
          <button type="submit" class="primary"{submit_attr}>Save Selection Locally</button>
        </div>
      </form>
      <div class="foot">Read-only SQLite query against local Messages database. This temporary server closes automatically after you choose.</div>
    </div>
  </main>
</body>
</html>
"""
    return doc.encode("utf-8")


def render_done_page(title: str, detail: str) -> bytes:
    doc = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>chatwrap — {html.escape(title)}</title>
  <style>
    body {{
      margin: 0; padding: 36px 16px; min-height: 100vh;
      font: 13px/1.5 Tahoma, "Segoe UI", sans-serif;
      background: linear-gradient(180deg, #4b8fe2 0%, #86b7f0 55%, #5b9c39 100%);
      display: flex; align-items: flex-start; justify-content: center;
    }}
    .card {{
      max-width: 480px; width: 100%; background: #ece9d8;
      border: 2px solid #0054e3; border-radius: 8px 8px 4px 4px; overflow: hidden;
      box-shadow: 0 12px 30px rgba(0, 20, 60, 0.35);
    }}
    .tb {{ background: linear-gradient(180deg, #245edb 0%, #1941a5 100%); color: #fff; font-weight: 700; padding: 8px 12px; }}
    .body {{ padding: 16px; }}
    h1 {{ font-size: 16px; margin: 0 0 8px; color: #0a246a; }}
    p {{ margin: 0; color: #24324a; }}
  </style>
</head>
<body>
  <main class="card">
    <header class="tb">chatwrap — Local Chat Chooser</header>
    <div class="body">
      <h1>{html.escape(title)}</h1>
      <p>{html.escape(detail)}</p>
    </div>
  </main>
</body>
</html>
"""
    return doc.encode("utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Local-only 127.0.0.1 browser chooser for macOS iMessage group chats (no URL, token, or metadata printed to stdout)."
    )
    parser.add_argument("--db", default=os.path.expanduser("~/Library/Messages/chat.db"), help="Path to chat.db")
    parser.add_argument("--year", type=int, default=2026, help="Initial calendar year to display")
    parser.add_argument("--limit", type=int, default=50, help="Max chats to display in browser UI")
    parser.add_argument("--state", default=str(DEFAULT_STATE), help="Ignored local JSON file to write selection")
    parser.add_argument("--port", type=int, default=4741, help="Localhost port (0 for ephemeral)")
    parser.add_argument("--timeout", type=int, default=300, help="Seconds before auto-closing")
    args = parser.parse_args(argv)

    if not os.path.exists(args.db):
        print(json.dumps({"status": "error", "reason": "chat_db_not_found"}), flush=True)
        sys.exit(1)

    state_path = pathlib.Path(args.state)
    state_label = safe_state_label(state_path)
    token = secrets.token_urlsafe(24)
    result = {"status": "timeout"}
    done_event = threading.Event()
    expected_hosts = set()

    class ChooserHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *log_args):
            # Silence HTTP access logs so no URL, token, or metadata ever reaches stderr.
            return

        def send_html(self, status: int, body: bytes):
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def valid_host(self) -> bool:
            host = (self.headers.get("Host") or "").strip().lower()
            return host in expected_hosts

        def do_GET(self):
            if not self.valid_host():
                self.send_html(403, render_done_page("Forbidden", "Invalid local host header."))
                return
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/":
                self.send_html(404, render_done_page("Not Found", "Unknown path."))
                return
            qs = urllib.parse.parse_qs(parsed.query)
            req_token = (qs.get("token") or [""])[0]
            if not secrets.compare_digest(req_token, token):
                self.send_html(403, render_done_page("Forbidden", "Invalid or missing local chooser token."))
                return
            try:
                yr = int((qs.get("year") or [str(args.year)])[0])
                if yr < 2008 or yr > 2100:
                    yr = args.year
            except ValueError:
                yr = args.year
            try:
                chats = query_chats(args.db, yr, args.limit)
            except sqlite3.Error:
                self.send_html(500, render_done_page("Database Error", "Could not read local Messages database. Check macOS Full Disk Access."))
                return
            self.send_html(200, render_page(chats, yr, token, state_label))

        def do_POST(self):
            if not self.valid_host():
                self.send_html(403, render_done_page("Forbidden", "Invalid local host header."))
                return
            parsed = urllib.parse.urlparse(self.path)
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length > 16384:
                self.send_html(413, render_done_page("Payload Too Large", "Request too large."))
                return
            raw = self.rfile.read(length).decode("utf-8", errors="replace")
            form = urllib.parse.parse_qs(raw)
            req_token = (form.get("token") or [""])[0]
            if not secrets.compare_digest(req_token, token):
                self.send_html(403, render_done_page("Forbidden", "Invalid or missing local chooser token."))
                return

            if parsed.path == "/cancel":
                result["status"] = "cancelled"
                self.send_html(200, render_done_page("Cancelled", "No chat was selected. You can close this tab."))
                done_event.set()
                return

            if parsed.path != "/select":
                self.send_html(404, render_done_page("Not Found", "Unknown action."))
                return

            try:
                chat_id = int((form.get("chat_id") or [""])[0])
                yr = int((form.get("year") or [str(args.year)])[0])
            except ValueError:
                self.send_html(400, render_done_page("Invalid Input", "Please select a valid group chat and year."))
                return

            try:
                valid_ids = {c["chat_id"] for c in query_chats(args.db, yr, max(args.limit, 500))}
            except sqlite3.Error:
                self.send_html(500, render_done_page("Database Error", "Could not verify selection against local Messages database."))
                return

            if chat_id not in valid_ids:
                self.send_html(400, render_done_page("Invalid Selection", "Selected chat was not found for that year."))
                return

            write_selection(state_path, chat_id, yr)
            result["status"] = "selected"
            result["stateFile"] = state_label
            self.send_html(
                200,
                render_done_page(
                    "Selection Saved Locally",
                    f"Saved to ignored local file {state_label} (without printing chat IDs, names, or tokens to your agent). You can close this tab and return to your terminal.",
                ),
            )
            done_event.set()

    server = ThreadingHTTPServer(("127.0.0.1", args.port), ChooserHandler)
    actual_port = server.server_address[1]
    expected_hosts.update({f"127.0.0.1:{actual_port}", f"localhost:{actual_port}"})
    url = f"http://127.0.0.1:{actual_port}/?token={token}"

    serve_thread = threading.Thread(target=server.serve_forever, daemon=True)
    serve_thread.start()

    if not launch_browser(url):
        # Fail safely: shut down immediately so no live bearer token lingers, and never print the URL/token.
        server.shutdown()
        server.server_close()
        print(
            json.dumps(
                {
                    "status": "error",
                    "reason": "browser_open_failed",
                    "retry": "Open your own macOS Terminal in the chatwrap folder and run: python3 scripts/select-chat.py",
                }
            ),
            flush=True,
        )
        sys.exit(4)

    print(json.dumps({"status": "ready"}), flush=True)

    done_event.wait(timeout=max(1, args.timeout))
    server.shutdown()
    server.server_close()

    if result["status"] == "selected":
        print(json.dumps({"status": "selected", "stateFile": result["stateFile"]}), flush=True)
        sys.exit(0)
    elif result["status"] == "cancelled":
        print(json.dumps({"status": "cancelled"}), flush=True)
        sys.exit(2)
    else:
        print(json.dumps({"status": "timeout"}), flush=True)
        sys.exit(3)


if __name__ == "__main__":
    main()
