#!/usr/bin/env python3
"""
Local-only browser chooser for macOS iMessage group chats (~/Library/Messages/chat.db).

Privacy contract:
- Opens chat.db strictly read-only (mode=ro); never modifies chat.db.
- Serves the selection UI exclusively on 127.0.0.1 with a per-run CSRF/session token
  and opens it directly in the user's browser.
- Never prints the chooser URL, port, session token, chat IDs, display names, counts,
  dates, handles, phone numbers, emails, denylist words, or message text to stdout/stderr.
- If browser opening fails, immediately shuts down the temporary server (invalidating
  the token) and emits only an opaque error status with a manual local retry hint.
- Writes only { chat_id, year, mode, consent, export_media, title, labels, has_denylist,
  selected_at } to gitignored local state (default: scratch/chat-selection.json, mode 0600),
  optional redaction terms to gitignored scratch/denylist.txt (0600), and initial progress
  to scratch/build-status.json (0600), emitting only an opaque status line.
"""
import argparse
import datetime
import errno
import glob
import html
import json
import os
import pathlib
import re
import secrets
import sqlite3
import subprocess
import sys
import threading
import time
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


def year_apple_ns_bounds(year: int):
    """Return local-time (start_ns, end_ns) bounds in Apple CoreData epoch nanoseconds."""
    start_dt = datetime.datetime(year, 1, 1, 0, 0, 0).astimezone()
    end_dt = datetime.datetime(year + 1, 1, 1, 0, 0, 0).astimezone()
    start_ns = int((start_dt.timestamp() - 978307200) * 1_000_000_000)
    end_ns = int((end_dt.timestamp() - 978307200) * 1_000_000_000)
    return start_ns, end_ns


def _norm_phone(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def _clean_display_name(first: str = "", last: str = "", nick: str = ""):
    f = re.sub(r"\s+", " ", (first or "").strip())
    l = re.sub(r"\s+", " ", (last or "").strip())
    n = re.sub(r"\s+", " ", (nick or "").strip())
    if f and l:
        full = f"{f} {l}"
    elif f:
        full = f
    elif n:
        full = n
        f = n
    elif l:
        full = l
        f = l
    else:
        full = ""
    return (f, l, full)


def load_local_contact_names(contacts_dir: str = "") -> dict:
    """
    Read-only local lookup of macOS Contacts (AddressBook-v22.abcddb) strictly in memory.
    Never prints or writes raw phone numbers, emails, or contact rows.
    """
    phones = {}
    phones8 = {}
    emails = {}
    db_files = []
    if contacts_dir:
        try:
            base = pathlib.Path(os.path.expanduser(contacts_dir))
            if base.is_file():
                db_files = [str(base)]
            elif base.is_dir():
                cands = []
                direct = base / "AddressBook-v22.abcddb"
                if direct.is_file():
                    cands.append(str(direct))
                cands.extend(sorted(glob.glob(str(base / "Sources" / "*" / "AddressBook-v22.abcddb"))))
                if not cands:
                    cands.extend(sorted(glob.glob(str(base / "*" / "AddressBook-v22.abcddb"))))
                seen_db = set()
                db_files = [p for p in cands if not (p in seen_db or seen_db.add(p))]
        except OSError:
            db_files = []

    for db_file in db_files:
        try:
            uri = f"file:{urllib.parse.quote(os.path.abspath(db_file), safe='/')}?mode=ro"
            cconn = sqlite3.connect(uri, uri=True)
        except sqlite3.Error:
            continue
        try:
            ccur = cconn.cursor()
            ctables = {r[0] for r in ccur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            if "ZABCDRECORD" not in ctables:
                continue
            rcols = {r[1] for r in ccur.execute("PRAGMA table_info(ZABCDRECORD)").fetchall()}
            has_first = "ZFIRSTNAME" in rcols
            has_last = "ZLASTNAME" in rcols
            has_nick = "ZNICKNAME" in rcols
            if not (has_first or has_last or has_nick):
                continue

            rec_sel = [
                "Z_PK",
                "ZFIRSTNAME" if has_first else "NULL",
                "ZLASTNAME" if has_last else "NULL",
                "ZNICKNAME" if has_nick else "NULL",
            ]
            by_pk = {}
            for pk, fn, ln, nk in ccur.execute(f"SELECT {', '.join(rec_sel)} FROM ZABCDRECORD").fetchall():
                info = _clean_display_name(fn, ln, nk)
                if info[2]:
                    by_pk[int(pk)] = info

            if "ZABCDPHONENUMBER" in ctables:
                pcols = {r[1] for r in ccur.execute("PRAGMA table_info(ZABCDPHONENUMBER)").fetchall()}
                if {"ZOWNER", "ZFULLNUMBER"}.issubset(pcols):
                    for owner, num in ccur.execute(
                        "SELECT ZOWNER, ZFULLNUMBER FROM ZABCDPHONENUMBER WHERE ZOWNER IS NOT NULL AND ZFULLNUMBER IS NOT NULL"
                    ).fetchall():
                        info = by_pk.get(int(owner))
                        key = _norm_phone(str(num))
                        if info and len(key) >= 7:
                            if key not in phones:
                                phones[key] = info
                            if len(key) >= 8:
                                k8 = key[-8:]
                                phones8[k8] = info if k8 not in phones8 else None

            if "ZABCDEMAILADDRESS" in ctables:
                ecols = {r[1] for r in ccur.execute("PRAGMA table_info(ZABCDEMAILADDRESS)").fetchall()}
                addr_col = "ZADDRESSNORMALIZED" if "ZADDRESSNORMALIZED" in ecols else ("ZADDRESS" if "ZADDRESS" in ecols else None)
                if addr_col and "ZOWNER" in ecols:
                    for owner, addr in ccur.execute(
                        f"SELECT ZOWNER, {addr_col} FROM ZABCDEMAILADDRESS WHERE ZOWNER IS NOT NULL AND {addr_col} IS NOT NULL"
                    ).fetchall():
                        info = by_pk.get(int(owner))
                        key = str(addr).strip().lower()
                        if info and key and key not in emails:
                            emails[key] = info
        except sqlite3.Error:
            pass
        finally:
            cconn.close()

    return {"phones": phones, "phones8": phones8, "emails": emails}


def lookup_handle_name(raw_handle: str, contact_book: dict):
    h = re.sub(r"^(?:imessage|sms|rcs);[+-];", "", (raw_handle or "").strip(), flags=re.I)
    if not h or not contact_book:
        return None
    if "@" in h:
        hit = contact_book["emails"].get(h.lower())
        if hit:
            return hit
    p = _norm_phone(h)
    if len(p) >= 7:
        hit = contact_book["phones"].get(p)
        if hit:
            return hit
        if len(p) >= 8:
            hit8 = (contact_book.get("phones8") or {}).get(p[-8:])
            if hit8:
                return hit8
    return None


def query_chats(db_path: str, year: int, limit: int, contact_book=None):
    start_ns, end_ns = year_apple_ns_bounds(year)
    uri = f"file:{urllib.parse.quote(db_path, safe='/')}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.cursor()
        chat_cols = {r[1] for r in cur.execute("PRAGMA table_info(chat)").fetchall()}
        ident_expr = "c.chat_identifier" if "chat_identifier" in chat_cols else "NULL"
        cur.execute(
            f"""
            WITH active_chats AS (
                SELECT cmj.chat_id, COUNT(cmj.message_id) AS year_msgs
                FROM chat_message_join cmj
                JOIN message m ON m.ROWID = cmj.message_id
                WHERE m.date >= ? AND m.date < ?
                GROUP BY cmj.chat_id
            ),
            handle_counts AS (
                SELECT chj.chat_id, COUNT(DISTINCT chj.handle_id) + 1 AS member_count
                FROM chat_handle_join chj
                JOIN active_chats ac ON ac.chat_id = chj.chat_id
                GROUP BY chj.chat_id
            )
            SELECT
                c.ROWID AS chat_id,
                c.display_name,
                {ident_expr} AS chat_identifier,
                COALESCE(hc.member_count, 1) AS member_count,
                COUNT(cmj.message_id) AS total_msgs,
                ac.year_msgs AS year_msgs,
                date(MIN(m.date)/1000000000 + 978307200, 'unixepoch', 'localtime') AS first_day,
                date(MAX(m.date)/1000000000 + 978307200, 'unixepoch', 'localtime') AS last_day
            FROM active_chats ac
            JOIN chat c ON c.ROWID = ac.chat_id
            LEFT JOIN handle_counts hc ON hc.chat_id = ac.chat_id
            JOIN chat_message_join cmj ON cmj.chat_id = ac.chat_id
            JOIN message m ON m.ROWID = cmj.message_id
            WHERE COALESCE(hc.member_count, 1) >= 2
            GROUP BY c.ROWID
            ORDER BY ac.year_msgs DESC, total_msgs DESC
            LIMIT ?
            """,
            (start_ns, end_ns, limit),
        )
        rows = cur.fetchall()
        handles_by_chat = {}
        if rows and contact_book and (contact_book.get("phones") or contact_book.get("emails")):
            cids = [int(r[0]) for r in rows]
            placeholders = ",".join("?" for _ in cids)
            for cid, hid in cur.execute(
                f"""
                SELECT DISTINCT chj.chat_id, h.id
                FROM chat_handle_join chj
                JOIN handle h ON h.ROWID = chj.handle_id
                WHERE chj.chat_id IN ({placeholders})
                """,
                cids,
            ).fetchall():
                handles_by_chat.setdefault(int(cid), []).append(str(hid or ""))

        out = []
        for r in rows:
            cid, disp, chat_ident, mem_cnt, tot, ymsgs, fday, lday = r
            cid = int(cid)
            mem_cnt = int(mem_cnt or 1)
            clean_disp = (disp or "").strip()
            raw_handles = list(handles_by_chat.get(cid, []))
            if not raw_handles and chat_ident:
                raw_handles = [str(chat_ident)]
            resolved = []
            seen_names = set()
            for rh in raw_handles:
                info = lookup_handle_name(rh, contact_book)
                if info and info[2] and info[2].lower() not in seen_names:
                    seen_names.add(info[2].lower())
                    resolved.append(info)

            is_dm = mem_cnt <= 2 and not clean_disp
            if clean_disp:
                name = clean_disp
            elif is_dm:
                if resolved:
                    name = resolved[0][2]
                else:
                    name = "(Direct message)"
            else:
                if resolved:
                    firsts = [info[0] or info[2] for info in resolved]
                    if len(firsts) == 1:
                        name = f"{firsts[0]} + {max(1, mem_cnt - 2)} others"
                    elif len(firsts) <= 3 and mem_cnt - 1 <= len(firsts):
                        name = ", ".join(firsts[:-1]) + " & " + firsts[-1]
                    else:
                        shown = firsts[:3]
                        extra = max(0, (mem_cnt - 1) - len(shown))
                        name = ", ".join(shown) + (f" +{extra} more" if extra > 0 else "")
                else:
                    name = f"(Unnamed group · {mem_cnt} members)"
            out.append(
                {
                    "chat_id": cid,
                    "name": name,
                    "is_dm": is_dm,
                    "members": mem_cnt,
                    "total_msgs": int(tot or 0),
                    "year_msgs": int(ymsgs or 0),
                    "first_day": str(fday or "?"),
                    "last_day": str(lday or "?"),
                }
            )
        return out
    finally:
        conn.close()


def verify_chat_exists(db_path: str, chat_id: int, year: int) -> bool:
    """Fast indexed check (<1 ms) that chat_id exists with at least 1 message in `year`."""
    start_ns, end_ns = year_apple_ns_bounds(year)
    uri = f"file:{urllib.parse.quote(db_path, safe='/')}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.cursor()
        row = cur.execute(
            """
            SELECT 1
            FROM chat_message_join cmj
            JOIN message m ON m.ROWID = cmj.message_id
            WHERE cmj.chat_id = ? AND m.date >= ? AND m.date < ?
            LIMIT 1
            """,
            (int(chat_id), start_ns, end_ns),
        ).fetchone()
        return row is not None
    finally:
        conn.close()


def safe_state_label(state_path: pathlib.Path) -> str:
    try:
        rel = state_path.resolve().relative_to(REPO_ROOT)
        return rel.as_posix()
    except ValueError:
        return state_path.name


def write_text_atomic(path: pathlib.Path, content: str, mode: int = 0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
    os.chmod(tmp_path, mode)
    os.replace(tmp_path, path)
    os.chmod(path, mode)


def write_selection(
    state_path: pathlib.Path,
    chat_id: int,
    year: int,
    mode: str = "metadata_only",
    consent: bool = False,
    export_media: bool = False,
    title: str = "",
    labels: str = "",
    denylist_lines=None,
    anonymize_initials: bool = True,
    label_self_as_you: bool = False,
    chat_name: str = "",
    is_dm: bool = False,
):
    clean_title = re.sub(r"[\r\n\t]+", " ", (title or "").strip())[:48]
    clean_chat_name = re.sub(r"[\r\n\t]+", " ", (chat_name or clean_title).strip())[:64]
    if anonymize_initials:
        clean_labels = ",".join(
            re.sub(r"[^A-Za-z0-9_-]", "", part.strip())[:12]
            for part in (labels or "").split(",")
            if re.sub(r"[^A-Za-z0-9_-]", "", part.strip())
        )
    else:
        clean_labels = ",".join(
            re.sub(r"\s+", " ", re.sub(r"[^A-Za-z0-9 _'-]", "", part.strip())).strip()[:32]
            for part in (labels or "").split(",")
            if re.sub(r"\s+", " ", re.sub(r"[^A-Za-z0-9 _'-]", "", part.strip())).strip()
        )
    denylist_terms = [t.strip() for t in (denylist_lines or []) if t.strip() and not t.strip().startswith("#")]
    has_denylist = len(denylist_terms) > 0

    payload = {
        "chat_id": int(chat_id),
        "year": int(year),
        "mode": "full_consented" if (mode == "full_consented" and consent) else "metadata_only",
        "consent": bool(mode == "full_consented" and consent),
        "export_media": bool(export_media),
        "anonymize_initials": bool(anonymize_initials),
        "label_self_as_you": bool(label_self_as_you),
        "title": clean_title,
        "labels": clean_labels,
        "has_denylist": has_denylist,
        "selected_at": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    write_text_atomic(state_path, json.dumps(payload, indent=2) + "\n", mode=0o600)

    if has_denylist:
        deny_path = state_path.parent / "denylist.txt"
        write_text_atomic(deny_path, "\n".join(denylist_terms) + "\n", mode=0o600)

    status_path = state_path.parent / "build-status.json"
    status_payload = {
        "phase": "starting",
        "step": 1,
        "totalSteps": 5 if payload["mode"] == "full_consented" else 3,
        "progress": 4,
        "year": payload["year"],
        "label": "Dialing into your local Messages archive...",
        "updatedAt": payload["selected_at"],
    }
    if clean_chat_name:
        status_payload["chatName"] = clean_chat_name
    if is_dm and not clean_title:
        status_payload["isDm"] = True
    write_text_atomic(
        status_path,
        json.dumps(status_payload, indent=2) + "\n",
        mode=0o600,
    )
    return payload


def render_page(chats, year: int, token: str, state_label: str, back_url: str = "", base_path: str = "") -> bytes:
    dm_icon_uri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3CradialGradient id='bh' cx='35%25' cy='30%25' r='70%25'%3E%3Cstop offset='0%25' stop-color='%23e3f8ff'/%3E%3Cstop offset='45%25' stop-color='%2369ccf8'/%3E%3Cstop offset='100%25' stop-color='%231976c8'/%3E%3C/radialGradient%3E%3ClinearGradient id='bb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23b7eeff'/%3E%3Cstop offset='40%25' stop-color='%2348b3f2'/%3E%3Cstop offset='100%25' stop-color='%231160ad'/%3E%3C/linearGradient%3E%3CradialGradient id='gh' cx='35%25' cy='30%25' r='70%25'%3E%3Cstop offset='0%25' stop-color='%23ebffdc'/%3E%3Cstop offset='45%25' stop-color='%236de052'/%3E%3Cstop offset='100%25' stop-color='%231f8c1d'/%3E%3C/radialGradient%3E%3ClinearGradient id='gb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23c8fba9'/%3E%3Cstop offset='40%25' stop-color='%2349c938'/%3E%3Cstop offset='100%25' stop-color='%23187816'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M12 24.5c0-5 3.1-8.5 7.4-8.5s7.4 3.5 7.4 8.5c0 1.3-1.2 2-3.2 2h-8.4c-2 0-3.2-.7-3.2-2z' fill='url(%23bb)' stroke='%2308326b' stroke-width='1.6'/%3E%3Ccircle cx='19.4' cy='10.2' r='4.9' fill='url(%23bh)' stroke='%2308326b' stroke-width='1.6'/%3E%3Cpath d='M4.2 26.8c0-5.4 3.4-9.3 8.2-9.3s8.2 3.9 8.2 9.3c0 1.4-1.3 2.2-3.5 2.2H7.7c-2.2 0-3.5-.8-3.5-2.2z' fill='url(%23gb)' stroke='%230c4710' stroke-width='1.7'/%3E%3Ccircle cx='12.4' cy='11.6' r='5.4' fill='url(%23gh)' stroke='%230c4710' stroke-width='1.7'/%3E%3C/svg%3E"
    grp_icon_uri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3ClinearGradient id='o' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23ffd08a'/%3E%3Cstop offset='100%25' stop-color='%23d45500'/%3E%3C/linearGradient%3E%3ClinearGradient id='c' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23c4f3ff'/%3E%3Cstop offset='100%25' stop-color='%231479cc'/%3E%3C/linearGradient%3E%3ClinearGradient id='g' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23c9fdaa'/%3E%3Cstop offset='100%25' stop-color='%231b8519'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M2.2 24.4c0-4.1 2.4-7 5.8-7s5.8 2.9 5.8 7c0 1-.8 1.5-2.2 1.5H4.4c-1.4 0-2.2-.5-2.2-1.5z' fill='url(%23o)' stroke='%235c2100' stroke-width='1.5'/%3E%3Ccircle cx='8' cy='11.8' r='4' fill='url(%23o)' stroke='%235c2100' stroke-width='1.5'/%3E%3Cpath d='M18.2 24.4c0-4.1 2.4-7 5.8-7s5.8 2.9 5.8 7c0 1-.8 1.5-2.2 1.5h-7.2c-1.4 0-2.2-.5-2.2-1.5z' fill='url(%23c)' stroke='%23073169' stroke-width='1.5'/%3E%3Ccircle cx='24' cy='11.8' r='4' fill='url(%23c)' stroke='%23073169' stroke-width='1.5'/%3E%3Cpath d='M8.8 27.2c0-4.9 3.1-8.5 7.2-8.5s7.2 3.6 7.2 8.5c0 1.2-1 1.9-2.8 1.9h-8.8c-1.8 0-2.8-.7-2.8-1.9z' fill='url(%23g)' stroke='%230b460f' stroke-width='1.7'/%3E%3Ccircle cx='16' cy='12.5' r='4.8' fill='url(%23g)' stroke='%230b460f' stroke-width='1.7'/%3E%3C/svg%3E"
    chat_icon_uri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3ClinearGradient id='yb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23fff8b8'/%3E%3Cstop offset='50%25' stop-color='%23ffd23f'/%3E%3Cstop offset='100%25' stop-color='%23e59a00'/%3E%3C/linearGradient%3E%3ClinearGradient id='wb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23ffffff'/%3E%3Cstop offset='65%25' stop-color='%23e6f1ff'/%3E%3Cstop offset='100%25' stop-color='%23bdd6f5'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M12.5 5.2h12.8c2.2 0 3.9 1.6 3.9 3.7v7.6c0 2.1-1.7 3.7-3.9 3.7h-1.6l1.8 3.9-5.3-3.9h-7.7c-2.2 0-3.9-1.6-3.9-3.7V8.9c0-2.1 1.7-3.7 3.9-3.7z' fill='url(%23yb)' stroke='%236e4200' stroke-width='1.6' stroke-linejoin='round'/%3E%3Cpath d='M6.4 10.6h13.4c2.2 0 4 1.6 4 3.7v7.6c0 2.1-1.8 3.7-4 3.7h-8.1L6 29.5l1.9-3.9H6.4c-2.2 0-4-1.6-4-3.7v-7.6c0-2.1 1.8-3.7 4-3.7z' fill='url(%23wb)' stroke='%23093275' stroke-width='1.7' stroke-linejoin='round'/%3E%3Ccircle cx='8.8' cy='18.1' r='1.6' fill='%230054e3'/%3E%3Ccircle cx='13.2' cy='18.1' r='1.6' fill='%230054e3'/%3E%3Ccircle cx='17.6' cy='18.1' r='1.6' fill='%230054e3'/%3E%3C/svg%3E"

    rows_html = []
    for idx, c in enumerate(chats):
        checked = " checked" if idx == 0 else ""
        span = f"{c['first_day']} .. {c['last_day']}"
        dm_pill = '<span class="dm-pill">DM</span>' if c.get("is_dm") else ""
        row_ico = dm_icon_uri if c.get("is_dm") else grp_icon_uri
        rows_html.append(
            f"""
            <label class="row" data-search="{html.escape((c['name'] + (' dm direct message' if c.get('is_dm') else '') + ' ' + str(c['members']) + ' members ' + span).lower())}">
              <input type="radio" name="chat_id" value="{c['chat_id']}"{checked} required>
              <img class="row-ico" src="{row_ico}" width="18" height="18" alt="">
              <span class="row-main">
                <span class="row-name">{html.escape(c['name'])}{dm_pill}</span>
                <span class="row-meta">{c['members']} members · {c['year_msgs']:,} msgs in {year} ({c['total_msgs']:,} total) · {html.escape(span)}</span>
              </span>
            </label>
            """
        )

    if rows_html:
        list_body = "\n".join(rows_html)
        submit_attr = ""
    else:
        list_body = f'<div class="empty">No chats with messages found for {year}. Try another year above.</div>'
        submit_attr = " disabled"

    back_link_html = (
        f'<a class="xp-link-btn" href="{html.escape(back_url)}">← Back to chatwrap</a>'
        if back_url
        else ""
    )
    norm_base = base_path.rstrip("/") if base_path else ""
    year_action = norm_base or "/"
    select_action = f"{norm_base}/select"
    cancel_action = f"{norm_base}/cancel"
    year_token_input = "" if norm_base else f'<input type="hidden" name="token" value="{html.escape(token)}">'

    doc = f"""<!doctype html>
<html lang="en" data-crt="on">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>chatwrap</title>
  <link rel="icon" type="image/svg+xml" href="{chat_icon_uri}">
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
      width: 100%; max-width: 680px; background: #ece9d8;
      border: 2px solid #0054e3; border-radius: 8px 8px 4px 4px;
      box-shadow: 0 14px 36px rgba(0, 20, 60, 0.38); overflow: hidden;
    }}
    .tb {{
      background: linear-gradient(180deg, #3a83f1 0%, #245edb 18%, #1d52c4 86%, #133c9e 100%);
      color: #fff; font-weight: 700; padding: 8px 12px;
      display: flex; justify-content: space-between; align-items: center;
      text-shadow: 0 1px 1px rgba(0,0,0,0.4);
    }}
    .badge {{ font-size: 11px; font-weight: 600; background: rgba(255,255,255,0.18); padding: 2px 8px; border-radius: 10px; }}
    .body {{ padding: 14px; }}
    .note {{
      background: #ffffe1; border: 1px solid #b8ab72; padding: 8px 10px;
      border-radius: 3px; margin-bottom: 12px; font-size: 12px;
    }}
    .yearbar {{ display: flex; gap: 8px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }}
    .yearbar input[type="number"], .yearbar input[type="search"], .field input[type="text"], .field textarea {{
      padding: 5px 7px; border: 1px solid #7f9db9; background: #fff; font: inherit; border-radius: 2px;
    }}
    .yearbar input[type="number"] {{ width: 88px; }}
    .filter-input {{ flex: 1; min-width: 180px; }}
    .row[hidden] {{ display: none; }}
    .custom-labels-box[hidden] {{ display: none; }}
    .list {{
      max-height: 240px; overflow: auto; background: #fff;
      border: 1px solid #7f9db9; border-radius: 2px; margin-bottom: 12px;
    }}
    .row {{
      display: flex; gap: 10px; align-items: flex-start; padding: 9px 10px;
      border-bottom: 1px solid #eceef4; cursor: pointer;
    }}
    .row:last-child {{ border-bottom: 0; }}
    .row:hover {{ background: #eef4ff; }}
    .row input {{ margin-top: 3px; }}
    .row-ico {{ flex: none; margin-top: 1px; display: block; }}
    .row-main {{ display: flex; flex-direction: column; gap: 2px; }}
    .row-name {{ font-weight: 700; color: #0a246a; display: inline-flex; align-items: center; gap: 6px; }}
    .dm-pill {{ font-size: 10px; font-weight: 700; color: #1d52c4; background: #e8f1ff; border: 1px solid #b8cdec; border-radius: 3px; padding: 0 5px; line-height: 1.4; }}
    .row-meta {{ font-size: 11.5px; color: #4d5970; }}
    .xp-link-btn {{
      font: inherit; font-weight: 600; padding: 6px 12px; text-decoration: none;
      background: linear-gradient(180deg, #fff 0%, #e4e0d0 100%);
      border: 1px solid #003c74; border-radius: 3px; color: #162238; margin-right: auto;
    }}
    .empty {{ padding: 18px; color: #5b6577; text-align: center; }}
    .panel {{
      background: #f7f5eb; border: 1px solid #c6c1ac; border-radius: 3px;
      padding: 10px 12px; margin-bottom: 12px; display: grid; gap: 10px;
    }}
    .grid2 {{ display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }}
    @media (max-width: 560px) {{ .grid2 {{ grid-template-columns: 1fr; }} }}
    .field {{ display: flex; flex-direction: column; gap: 3px; }}
    .field label {{ font-weight: 700; font-size: 12px; color: #0a246a; }}
    .field small {{ font-size: 11px; color: #546176; }}
    .mode-card {{
      background: #fff; border: 1px solid #7f9db9; border-radius: 3px;
      padding: 8px 10px; display: flex; gap: 8px; align-items: flex-start; cursor: pointer;
    }}
    .mode-card:hover {{ background: #f2f7ff; }}
    .mode-card strong {{ color: #0a246a; }}
    .consent-box {{
      background: #fff6db; border: 1px solid #c8a23e; border-radius: 3px;
      padding: 8px 10px; font-size: 12px; display: flex; gap: 8px; align-items: flex-start;
    }}
    .consent-box[hidden] {{ display: none; }}
    .chk-row {{ display: flex; gap: 8px; align-items: center; font-size: 12.5px; font-weight: 600; }}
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
    .crt-optics, .crt-bloom, .crt-phosphor, .crt-glass {{
      position: fixed; inset: 0; pointer-events: none; z-index: 9990; overflow: hidden;
    }}
    html[data-crt="off"] .crt-optics {{ display: none; }}
    .crt-bloom {{
      mix-blend-mode: screen;
      background: radial-gradient(ellipse 76% 68% at 50% 47%, rgba(175,222,255,0.085) 0%, rgba(128,188,255,0.032) 54%, rgba(18,36,68,0.045) 100%);
    }}
    .crt-phosphor {{
      inset: -4px 0;
      background-image:
        repeating-linear-gradient(180deg, rgba(220,232,255,0.03) 0px, rgba(220,232,255,0.03) 1.5px, rgba(0,8,24,0.062) 1.5px, rgba(0,8,24,0.062) 3px),
        repeating-linear-gradient(90deg, rgba(255,52,52,0.032) 0px, rgba(255,52,52,0.032) 1px, rgba(56,255,112,0.025) 1px, rgba(56,255,112,0.025) 2px, rgba(64,152,255,0.036) 2px, rgba(64,152,255,0.036) 3px);
      animation: crtScanHum 0.52s steps(1, end) infinite;
    }}
    .crt-grain {{
      position: absolute; inset: -240px; pointer-events: none;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180' viewBox='0 0 180 180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.88' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0.18'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)' opacity='0.95'/%3E%3C/svg%3E");
      background-size: 168px 168px; background-repeat: repeat;
      mix-blend-mode: overlay; opacity: 0.17; will-change: transform;
      animation: crtGrainBoil 0.54s steps(1, end) infinite;
    }}
    html[data-crt="deep"] .crt-grain {{ opacity: 0.28; }}
    @keyframes crtGrainBoil {{
      0% {{ transform: translate3d(0px, 0px, 0); }}
      12% {{ transform: translate3d(-73px, -31px, 0); }}
      25% {{ transform: translate3d(59px, -89px, 0); }}
      37% {{ transform: translate3d(-41px, 67px, 0); }}
      50% {{ transform: translate3d(97px, 23px, 0); }}
      62% {{ transform: translate3d(-83px, 53px, 0); }}
      75% {{ transform: translate3d(37px, -47px, 0); }}
      87% {{ transform: translate3d(-29px, -79px, 0); }}
    }}
    @keyframes crtScanHum {{
      0% {{ transform: translate3d(0, 0px, 0); }}
      20% {{ transform: translate3d(0, 0.28px, 0); }}
      40% {{ transform: translate3d(0, -0.22px, 0); }}
      60% {{ transform: translate3d(0, 0.18px, 0); }}
      80% {{ transform: translate3d(0, -0.28px, 0); }}
    }}
    @media (prefers-reduced-motion: reduce) {{
      .crt-phosphor, .crt-grain {{ animation: none; }}
    }}
    .crt-glass {{
      background:
        radial-gradient(ellipse 64% 30% at 24% 3%, rgba(255,255,255,0.145) 0%, rgba(220,242,255,0.048) 44%, rgba(255,255,255,0) 72%),
        radial-gradient(ellipse 44% 22% at 85% 93%, rgba(195,228,255,0.055) 0%, rgba(195,228,255,0) 68%),
        radial-gradient(ellipse 84% 82% at 50% 49%, rgba(0,0,0,0) 56%, rgba(4,14,34,0.13) 80%, rgba(2,8,22,0.34) 100%);
      box-shadow: inset 0 0 32px rgba(0,10,28,0.34), inset 0 0 6px rgba(0,6,18,0.44), inset 0 1px 0 rgba(255,255,255,0.22);
    }}
    html[data-crt="on"] .win {{
      filter: contrast(1.055) brightness(1.02) saturate(1.10);
      box-shadow: 0 0 26px rgba(138,202,255,0.22), 0 18px 46px rgba(0,16,54,0.48);
    }}
    html[data-crt="deep"] .win {{
      filter: contrast(1.09) brightness(1.035) saturate(1.16);
      box-shadow: 0 0 42px rgba(120,198,255,0.34), 0 20px 52px rgba(0,12,42,0.58);
    }}
    html[data-crt="deep"] .crt-glass {{
      box-shadow: inset 0 0 60px rgba(0,8,24,0.56), inset 0 0 12px rgba(0,5,16,0.65), inset 0 1px 0 rgba(255,255,255,0.26);
    }}
  </style>
</head>
<body>
  <main class="win">
    <header class="tb">
      <span style="display:inline-flex;align-items:center;gap:7px;"><img src="{chat_icon_uri}" width="18" height="18" alt=""><span>chatwrap</span></span>
      <span class="badge">127.0.0.1 only</span>
    </header>
    <div class="body">
      <div class="note">
        <strong>Private local chooser:</strong> Chat names, counts, dates, and this session token stay in this local browser tab and are <strong>never</strong> printed to stdout or sent to your coding agent. Saving writes only into gitignored <code>{html.escape(state_label)}</code>.
      </div>
      <form class="yearbar" method="get" action="{html.escape(year_action)}">
        {year_token_input}
        <label for="year-input"><strong>Calendar year:</strong></label>
        <input id="year-input" type="number" name="year" value="{year}" min="2008" max="2100" required>
        <button type="submit">Load Year</button>
        <input id="chat-filter" class="filter-input" type="search" placeholder="Filter chats by name..." aria-label="Filter chats by name">
      </form>
      <form method="post" action="{html.escape(select_action)}" id="select-form">
        <input type="hidden" name="token" value="{html.escape(token)}">
        <input type="hidden" name="year" value="{year}">
        <div class="list" id="chat-list" role="radiogroup" aria-label="Local chats">
          {list_body}
          <div class="empty" id="filter-empty" hidden>No chats match your filter.</div>
        </div>

        <div class="panel">
          <label class="chk-row">
            <input type="checkbox" name="export_media" value="yes" checked>
            <span>Include EXIF-stripped photos &amp; coarse 0.1° map pins</span>
          </label>

          <label class="chk-row">
            <input type="hidden" name="anonymize_initials_present" value="1">
            <input type="checkbox" name="anonymize_initials" id="anon-chk" value="yes" checked>
            <span>Anonymize participants to initials (uses real first initials locally; uncheck for full names)</span>
          </label>

          <label class="chk-row">
            <input type="hidden" name="label_self_as_you_present" value="1">
            <input type="checkbox" name="label_self_as_you" id="self-you-chk" value="yes" checked>
            <span>Label yourself as &ldquo;You&rdquo; (uncheck to use your own initial or name)</span>
          </label>

          <div class="field custom-labels-box" id="custom-labels-box" hidden>
            <label for="labels-input">Custom full names / labels (optional override, comma-separated)</label>
            <input id="labels-input" type="text" name="labels" placeholder="Leave blank to use full names from local Contacts (or enter e.g. Alex Rivera, Sam Park)">
            <small>Unchecked resolves full names from local macOS Contacts (never exposing raw phone numbers or emails).</small>
          </div>

          <label class="mode-card">
            <input type="radio" name="mode" value="full_consented" checked>
            <span>
              <strong>Full chatwrap (Recommended — Stories, 2004 AIM Highlights, Core Principles &amp; Vault Links)</strong><br>
              <small>Pre-redacts phones, emails, handles &amp; tokens locally into <code>scratch/redacted-excerpts.json</code>, then uses your coding agent (cloud or local model) to run full semantic analysis and detect employers/companies to redact with ████.</small>
            </span>
          </label>

          <label class="consent-box" id="consent-box">
            <input type="checkbox" name="consent" value="yes" id="consent-chk" required>
            <span><strong>Confirm before building:</strong> My coding agent will read pre-redacted excerpts to write monthly stories, highlights, and principles. (If using a cloud-backed agent, excerpts may be sent to its remote model provider; switch to Metadata-Only or a local model to stay offline.)</span>
          </label>

          <label class="mode-card">
            <input type="radio" name="mode" value="metadata_only">
            <span>
              <strong>Metadata-Only (Strictest — Stats, Map &amp; Photos Only)</strong><br>
              <small>Builds stats, 365-day waveform, leaderboard, EXIF-stripped photos &amp; coarse map locally. Zero message text ever enters agent context.</small>
            </span>
          </label>
        </div>

        <div class="actions">
          {back_link_html}
          <button type="submit" formaction="{html.escape(cancel_action)}" formnovalidate>Cancel</button>
          <button type="submit" class="primary" id="build-btn"{submit_attr}>Build chatwrap →</button>
        </div>
      </form>
      <div class="foot">Read-only SQLite query against local Messages database. This temporary chooser closes automatically after you choose.</div>
    </div>
  </main>
  <div class="crt-optics" aria-hidden="true">
    <div class="crt-bloom"></div>
    <div class="crt-phosphor"></div>
    <div class="crt-grain"></div>
    <div class="crt-glass"></div>
  </div>
  <script>
    try {{
      const savedCrt = localStorage.getItem('chatwrap-crt');
      if (savedCrt === 'on' || savedCrt === 'deep' || savedCrt === 'off') {{
        document.documentElement.dataset.crt = savedCrt;
      }}
    }} catch {{}}
    const modeRadios = [...document.querySelectorAll('input[name="mode"]')];
    const consentBox = document.getElementById('consent-box');
    const consentChk = document.getElementById('consent-chk');
    const anonChk = document.getElementById('anon-chk');
    const customLabelsBox = document.getElementById('custom-labels-box');
    const customLabelsInput = document.getElementById('labels-input');
    const filterInput = document.getElementById('chat-filter');
    const filterEmpty = document.getElementById('filter-empty');
    const chatRows = [...document.querySelectorAll('#chat-list label.row')];
    const buildBtn = document.getElementById('build-btn');
    const initiallyDisabled = buildBtn.disabled;
    function syncMode() {{
      const isFull = document.querySelector('input[name="mode"]:checked')?.value === 'full_consented';
      consentBox.hidden = !isFull;
      consentChk.required = isFull;
      if (!isFull) consentChk.checked = false;
      const anyVisible = !chatRows.length || chatRows.some(r => !r.hidden);
      buildBtn.disabled = initiallyDisabled || !anyVisible || (isFull && !consentChk.checked);
    }}
    function syncAnon() {{
      const useInitials = anonChk.checked;
      customLabelsBox.hidden = useInitials;
      if (useInitials) customLabelsInput.value = '';
    }}
    function syncFilter() {{
      const q = (filterInput.value || '').trim().toLowerCase();
      let visibleCount = 0;
      let checkedVisible = false;
      for (const row of chatRows) {{
        const match = !q || (row.dataset.search || '').includes(q);
        row.hidden = !match;
        if (match) {{
          visibleCount++;
          if (row.querySelector('input[type="radio"]')?.checked) checkedVisible = true;
        }}
      }}
      if (visibleCount > 0 && !checkedVisible) {{
        const firstVis = chatRows.find(r => !r.hidden)?.querySelector('input[type="radio"]');
        if (firstVis) firstVis.checked = true;
      }}
      if (filterEmpty) filterEmpty.hidden = !chatRows.length || visibleCount > 0;
      syncMode();
    }}
    modeRadios.forEach(r => r.addEventListener('change', syncMode));
    consentChk.addEventListener('change', syncMode);
    anonChk.addEventListener('change', syncAnon);
    filterInput.addEventListener('input', syncFilter);
    document.getElementById('select-form').addEventListener('submit', (e) => {{
      if (e.submitter && (e.submitter.getAttribute('formaction') || '').endsWith('/cancel')) return;
      buildBtn.textContent = 'Launching...';
      buildBtn.style.opacity = '0.82';
    }});
    window.addEventListener('pageshow', (e) => {{
      if (e.persisted) window.location.reload();
    }});
    syncAnon();
    syncMode();
  </script>
</body>
</html>
"""
    return doc.encode("utf-8")


def render_done_page(title: str, detail: str, redirect_url: str = "", back_url: str = "") -> bytes:
    redir_meta = f'<meta http-equiv="refresh" content="0;url={html.escape(redirect_url)}">' if redirect_url else ""
    redir_js = f'<script>window.location.replace({json.dumps(redirect_url)});</script>' if redirect_url else ""
    progress_html = (
        """
        <div class="bar-well"><div class="bar-fill"></div></div>
        """
        if redirect_url
        else ""
    )
    back_html = (
        f'<div style="margin-top:14px;"><a class="xp-link" href="{html.escape(back_url)}">← Back to chatwrap</a></div>'
        if (back_url and not redirect_url)
        else ""
    )
    doc = f"""<!doctype html>
<html lang="en" data-crt="on">
<head>
  <meta charset="utf-8">
  {redir_meta}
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
    .bar-well {{
      height: 20px; background: #fff; border: 1px solid #686868; border-radius: 3px;
      padding: 3px; margin-top: 12px; overflow: hidden;
    }}
    .bar-fill {{
      height: 100%; width: 35%;
      background: repeating-linear-gradient(90deg, #34d058 0px, #22b14c 8px, #8ef2a2 8px, #fff 10px);
    }}
    .xp-link {{
      display: inline-block; font: inherit; font-weight: 600; padding: 6px 12px; text-decoration: none;
      background: linear-gradient(180deg, #fff 0%, #e4e0d0 100%);
      border: 1px solid #003c74; border-radius: 3px; color: #162238;
    }}
  </style>
</head>
<body>
  <main class="card">
    <header class="tb">chatwrap — Local Chat Chooser</header>
    <div class="body">
      <h1>{html.escape(title)}</h1>
      <p>{html.escape(detail)}</p>
      {progress_html}
      {back_html}
    </div>
  </main>
  {redir_js}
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
    parser.add_argument(
        "--loading-url",
        default="",
        help="Optional localhost loading screen URL (e.g. http://127.0.0.1:4740/loading.html) to open right after selection.",
    )
    parser.add_argument(
        "--back-url",
        default="",
        help="Optional localhost URL to return to an already-open chatwrap window.",
    )
    parser.add_argument(
        "--contacts-dir",
        default="",
        help="Optional local AddressBook directory or SQLite file for read-only local contact name resolution.",
    )
    parser.add_argument(
        "--no-open",
        action="store_true",
        help="Do not auto-launch browser (used when serve.mjs redirects an existing local tab).",
    )
    parser.add_argument(
        "--url-file",
        default="",
        help="Optional local 0600 file path to write the chooser URL for serve.mjs same-tab redirect.",
    )
    parser.add_argument(
        "--base-path",
        default="",
        help="Optional URL base path prefix (e.g. /picker) when reverse-proxied by serve.mjs on the same origin.",
    )
    args = parser.parse_args(argv)

    try:
        db_exists = os.path.exists(args.db)
    except OSError:
        print(json.dumps({"status": "error", "reason": "chat_db_permission_denied"}), flush=True)
        sys.exit(1)
    if not db_exists:
        print(json.dumps({"status": "error", "reason": "chat_db_not_found"}), flush=True)
        sys.exit(1)

    try:
        probe_uri = f"file:{urllib.parse.quote(os.path.abspath(args.db), safe='/')}?mode=ro"
        probe_conn = sqlite3.connect(probe_uri, uri=True)
        probe_conn.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
        probe_conn.close()
    except sqlite3.Error:
        print(json.dumps({"status": "error", "reason": "chat_db_unreadable"}), flush=True)
        sys.exit(1)

    base_path = ""
    if args.base_path:
        cleaned_bp = "/" + args.base_path.strip().strip("/")
        if cleaned_bp != "/" and re.match(r"^/[A-Za-z0-9/_-]+$", cleaned_bp):
            base_path = cleaned_bp

    loading_url = ""
    if args.loading_url:
        pu = urllib.parse.urlparse(args.loading_url)
        if pu.scheme == "http" and pu.hostname in ("127.0.0.1", "localhost"):
            loading_url = args.loading_url

    back_url = ""
    if args.back_url:
        bu = urllib.parse.urlparse(args.back_url)
        if bu.scheme == "http" and bu.hostname in ("127.0.0.1", "localhost"):
            back_url = args.back_url

    real_messages_db = os.path.abspath(os.path.expanduser("~/Library/Messages/chat.db"))
    using_real_db = os.path.abspath(os.path.expanduser(args.db)) == real_messages_db
    contacts_source = args.contacts_dir or (
        os.path.expanduser("~/Library/Application Support/AddressBook") if using_real_db else ""
    )
    contact_book = load_local_contact_names(contacts_source) if contacts_source else {"phones": {}, "emails": {}}

    state_path = pathlib.Path(args.state)
    state_label = safe_state_label(state_path)
    token = secrets.token_urlsafe(24)
    result = {"status": "timeout"}
    done_event = threading.Event()
    expected_hosts = set()
    valid_ids_by_year = {}
    names_by_year = {}
    is_dm_by_year = {}

    class ChooserHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *log_args):
            # Silence HTTP access logs so no URL, token, or metadata ever reaches stderr.
            return

        def send_html(self, status: int, body: bytes, extra_headers=None):
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
            self.send_header("Pragma", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Connection", "close")
            if extra_headers:
                for hk, hv in extra_headers.items():
                    self.send_header(hk, hv)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()
            self.close_connection = True

        def normalize_req_path(self, raw_path: str) -> str:
            if base_path and (raw_path == base_path or raw_path.startswith(base_path + "/")):
                sub = raw_path[len(base_path):]
                return sub or "/"
            return raw_path

        def valid_host(self) -> bool:
            host = (self.headers.get("Host") or "").strip().lower()
            return host in expected_hosts

        def do_GET(self):
            if not self.valid_host():
                self.send_html(403, render_done_page("Forbidden", "Invalid local host header.", back_url=back_url))
                return
            parsed = urllib.parse.urlparse(self.path)
            req_path = self.normalize_req_path(parsed.path)
            if req_path != "/":
                self.send_html(404, render_done_page("Not Found", "Unknown path.", back_url=back_url))
                return
            qs = urllib.parse.parse_qs(parsed.query)
            req_token = (qs.get("token") or [""])[0]
            if not secrets.compare_digest(req_token, token):
                self.send_html(403, render_done_page("Forbidden", "Invalid or missing local chooser token.", back_url=back_url))
                return
            try:
                yr = int((qs.get("year") or [str(args.year)])[0])
                if yr < 2008 or yr > 2100:
                    yr = args.year
            except ValueError:
                yr = args.year
            try:
                chats = query_chats(args.db, yr, args.limit, contact_book=contact_book)
            except sqlite3.Error:
                self.send_html(500, render_done_page("Database Error", "Could not read local Messages database. Check macOS Full Disk Access.", back_url=back_url))
                return
            valid_ids_by_year[yr] = {c["chat_id"] for c in chats}
            names_by_year[yr] = {c["chat_id"]: c["name"] for c in chats}
            is_dm_by_year[yr] = {c["chat_id"]: bool(c.get("is_dm")) for c in chats}
            self.send_html(200, render_page(chats, yr, token, state_label, back_url=back_url, base_path=base_path))

        def do_POST(self):
            if not self.valid_host():
                self.send_html(403, render_done_page("Forbidden", "Invalid local host header.", back_url=back_url))
                return
            parsed = urllib.parse.urlparse(self.path)
            req_path = self.normalize_req_path(parsed.path)
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length > 16384:
                self.send_html(413, render_done_page("Payload Too Large", "Request too large.", back_url=back_url))
                return
            raw = self.rfile.read(length).decode("utf-8", errors="replace")
            form = urllib.parse.parse_qs(raw)
            req_token = (form.get("token") or [""])[0]
            if not secrets.compare_digest(req_token, token):
                self.send_html(403, render_done_page("Forbidden", "Invalid or missing local chooser token.", back_url=back_url))
                return

            if req_path == "/cancel":
                result["status"] = "cancelled"
                if back_url:
                    self.send_html(
                        303,
                        render_done_page("Returning to chatwrap", "No chat was selected.", redirect_url=back_url),
                        extra_headers={"Location": back_url},
                    )
                else:
                    self.send_html(200, render_done_page("Cancelled", "No chat was selected. You can close this tab."))
                done_event.set()
                return

            if req_path != "/select":
                self.send_html(404, render_done_page("Not Found", "Unknown action.", back_url=back_url))
                return

            try:
                chat_id = int((form.get("chat_id") or [""])[0])
                yr = int((form.get("year") or [str(args.year)])[0])
            except ValueError:
                self.send_html(400, render_done_page("Invalid Input", "Please select a valid chat and year."))
                return

            mode = (form.get("mode") or ["metadata_only"])[0]
            if mode not in ("metadata_only", "full_consented"):
                mode = "metadata_only"
            consent = (form.get("consent") or [""])[0] == "yes"
            if mode == "full_consented" and not consent:
                self.send_html(400, render_done_page("Consent Required", "Full chatwrap mode requires checking the explicit consent box."))
                return

            export_media = (form.get("export_media") or [""])[0] == "yes"
            if (form.get("anonymize_initials_present") or [""])[0] == "1":
                anonymize_initials = (form.get("anonymize_initials") or [""])[0] == "yes"
            else:
                anonymize_initials = (form.get("anonymize_initials") or ["yes"])[0] == "yes"
            if (form.get("label_self_as_you_present") or [""])[0] == "1":
                label_self_as_you = (form.get("label_self_as_you") or [""])[0] == "yes"
            else:
                label_self_as_you = (form.get("label_self_as_you") or [""])[0] == "yes"
            title = (form.get("title") or [""])[0]
            labels = "" if anonymize_initials else (form.get("labels") or [""])[0]
            raw_deny = (form.get("denylist") or [""])[0]
            deny_lines = [part.strip() for part in re.split(r"[,\r\n]+", raw_deny) if part.strip()]

            cached_ids = valid_ids_by_year.get(yr)
            if cached_ids is not None and chat_id in cached_ids:
                is_valid = True
            else:
                try:
                    is_valid = verify_chat_exists(args.db, chat_id, yr)
                except sqlite3.Error:
                    self.send_html(500, render_done_page("Database Error", "Could not verify selection against local Messages database."))
                    return

            if not is_valid:
                self.send_html(400, render_done_page("Invalid Selection", "Selected chat was not found for that year."))
                return

            chosen_name = title or (names_by_year.get(yr, {}).get(chat_id, ""))
            if chosen_name in ("(Direct message)",) or chosen_name.startswith("(Unnamed group"):
                chosen_name = ""
            chosen_is_dm = bool(is_dm_by_year.get(yr, {}).get(chat_id, False)) and not bool(title.strip())

            saved = write_selection(
                state_path,
                chat_id,
                yr,
                mode=mode,
                consent=consent,
                export_media=export_media,
                title=title,
                labels=labels,
                denylist_lines=deny_lines,
                anonymize_initials=anonymize_initials,
                label_self_as_you=label_self_as_you,
                chat_name=chosen_name,
                is_dm=chosen_is_dm,
            )
            result["status"] = "selected"
            result["stateFile"] = state_label
            result["mode"] = saved["mode"]
            result["exportMedia"] = saved["export_media"]
            result["hasDenylist"] = saved["has_denylist"]
            if loading_url:
                self.send_html(
                    303,
                    render_done_page(
                        "Selection Saved Locally",
                        "Starting local build...",
                        redirect_url=loading_url,
                    ),
                    extra_headers={"Location": loading_url},
                )
            else:
                self.send_html(
                    200,
                    render_done_page(
                        "Selection Saved Locally",
                        f"Saved to ignored local file {state_label} (without printing chat IDs, names, or tokens to your agent). You can close this tab and return to your terminal.",
                    ),
                )
            done_event.set()

    class ReusableChooserServer(ThreadingHTTPServer):
        allow_reuse_address = True
        daemon_threads = True
        request_queue_size = 32

    try:
        server = ReusableChooserServer(("127.0.0.1", args.port), ChooserHandler)
    except OSError as exc:
        if args.port != 0 and exc.errno == errno.EADDRINUSE:
            server = ReusableChooserServer(("127.0.0.1", 0), ChooserHandler)
        else:
            print(json.dumps({"status": "error", "reason": "server_bind_failed"}), flush=True)
            sys.exit(4)
    actual_port = server.server_address[1]
    expected_hosts.update({f"127.0.0.1:{actual_port}", f"localhost:{actual_port}"})
    url = f"http://127.0.0.1:{actual_port}/?token={token}"

    serve_thread = threading.Thread(target=server.serve_forever, daemon=True)
    serve_thread.start()

    if args.url_file:
        write_text_atomic(pathlib.Path(args.url_file), url + "\n", mode=0o600)

    if not args.no_open:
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
    # Brief drain so Safari/Chrome finishes reading the 303/200 response before socket teardown
    time.sleep(0.35)
    server.shutdown()
    server.server_close()

    if result["status"] == "selected":
        print(
            json.dumps(
                {
                    "status": "selected",
                    "stateFile": result["stateFile"],
                    "mode": result["mode"],
                    "exportMedia": result["exportMedia"],
                    "hasDenylist": result["hasDenylist"],
                }
            ),
            flush=True,
        )
        sys.exit(0)
    elif result["status"] == "cancelled":
        print(json.dumps({"status": "cancelled"}), flush=True)
        sys.exit(2)
    else:
        print(json.dumps({"status": "timeout"}), flush=True)
        sys.exit(3)


if __name__ == "__main__":
    main()
