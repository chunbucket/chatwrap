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


def parse_year_val(raw, fallback=2026):
    s = str(raw if raw is not None else fallback).strip().lower()
    if s == "all":
        return "all"
    try:
        yr = int(s)
        if 2008 <= yr <= 2100:
            return yr
    except ValueError:
        pass
    return fallback


def year_apple_ns_bounds(year):
    """Return local-time (start_ns, end_ns) bounds in Apple CoreData epoch nanoseconds."""
    if year == "all":
        return -(10**18), 10**18
    start_dt = datetime.datetime(int(year), 1, 1, 0, 0, 0).astimezone()
    end_dt = datetime.datetime(int(year) + 1, 1, 1, 0, 0, 0).astimezone()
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
        cmj_cols = {r[1] for r in cur.execute("PRAGMA table_info(chat_message_join)").fetchall()}
        ident_expr = "c.chat_identifier" if "chat_identifier" in chat_cols else "NULL"

        # Fast two-step query: rank top N active chats for the selected year FIRST
        # (using message_date / message.date index), then compute all-time totals/spans
        # ONLY for those top N chats instead of scanning the entire multi-year DB.
        if "message_date" in cmj_cols:
            cur.execute(
                """
                WITH active_chats AS (
                    SELECT cmj.chat_id, COUNT(cmj.message_id) AS year_msgs
                    FROM chat_message_join cmj
                    WHERE cmj.message_date >= ? AND cmj.message_date < ?
                    GROUP BY cmj.chat_id
                ),
                handle_counts AS (
                    SELECT chj.chat_id, COUNT(DISTINCT chj.handle_id) + 1 AS member_count
                    FROM chat_handle_join chj
                    JOIN active_chats ac ON ac.chat_id = chj.chat_id
                    GROUP BY chj.chat_id
                )
                SELECT ac.chat_id, ac.year_msgs, COALESCE(hc.member_count, 1) AS member_count
                FROM active_chats ac
                LEFT JOIN handle_counts hc ON hc.chat_id = ac.chat_id
                WHERE COALESCE(hc.member_count, 1) >= 2
                ORDER BY ac.year_msgs DESC
                LIMIT ?
                """,
                (start_ns, end_ns, limit),
            )
            top = cur.fetchall()
            if not top:
                rows = []
            else:
                top_ids = [int(r[0]) for r in top]
                ym_map = {int(r[0]): (int(r[1]), int(r[2])) for r in top}
                ph = ",".join("?" for _ in top_ids)
                stats_by_cid = {}
                for cid, tot, fday, lday in cur.execute(
                    f"""
                    SELECT
                        chat_id,
                        COUNT(message_id) AS total_msgs,
                        date(MIN(message_date)/1000000000 + 978307200, 'unixepoch', 'localtime') AS first_day,
                        date(MAX(message_date)/1000000000 + 978307200, 'unixepoch', 'localtime') AS last_day
                    FROM chat_message_join
                    WHERE chat_id IN ({ph}) AND message_date > 0
                    GROUP BY chat_id
                    """,
                    top_ids,
                ).fetchall():
                    stats_by_cid[int(cid)] = (int(tot or 0), fday, lday)

                meta_by_cid = {}
                for cid, disp, ident in cur.execute(
                    f"SELECT c.ROWID, c.display_name, {ident_expr} FROM chat c WHERE c.ROWID IN ({ph})",
                    top_ids,
                ).fetchall():
                    meta_by_cid[int(cid)] = (disp, ident)

                rows = []
                for cid in top_ids:
                    ymsgs, mcnt = ym_map[cid]
                    disp, ident = meta_by_cid.get(cid, ("", None))
                    tot, fday, lday = stats_by_cid.get(cid, (ymsgs, None, None))
                    rows.append((cid, disp, ident, mcnt, tot, ymsgs, fday, lday))
                rows.sort(key=lambda r: (-r[5], -r[4]))
        else:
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
                ),
                top_chats AS (
                    SELECT ac.chat_id, ac.year_msgs, COALESCE(hc.member_count, 1) AS member_count
                    FROM active_chats ac
                    LEFT JOIN handle_counts hc ON hc.chat_id = ac.chat_id
                    WHERE COALESCE(hc.member_count, 1) >= 2
                    ORDER BY ac.year_msgs DESC
                    LIMIT ?
                )
                SELECT
                    c.ROWID AS chat_id,
                    c.display_name,
                    {ident_expr} AS chat_identifier,
                    tc.member_count,
                    COUNT(cmj.message_id) AS total_msgs,
                    tc.year_msgs AS year_msgs,
                    date(MIN(m.date)/1000000000 + 978307200, 'unixepoch', 'localtime') AS first_day,
                    date(MAX(m.date)/1000000000 + 978307200, 'unixepoch', 'localtime') AS last_day
                FROM top_chats tc
                JOIN chat c ON c.ROWID = tc.chat_id
                JOIN chat_message_join cmj ON cmj.chat_id = tc.chat_id
                JOIN message m ON m.ROWID = cmj.message_id
                GROUP BY c.ROWID
                ORDER BY tc.year_msgs DESC, total_msgs DESC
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


def resolve_chat_handle_names(db_path: str, chat_id: int, contact_book: dict) -> dict:
    """Resolve { str(handle_id): [first, last, full] } for a selected chat strictly in memory."""
    out = {}
    if not contact_book:
        return out
    try:
        uri = f"file:{urllib.parse.quote(db_path, safe='/')}?mode=ro"
        conn = sqlite3.connect(uri, uri=True)
    except sqlite3.Error:
        return out
    try:
        cur = conn.cursor()
        rows = cur.execute(
            """
            SELECT h.ROWID, h.id
            FROM chat_handle_join chj
            JOIN handle h ON h.ROWID = chj.handle_id
            WHERE chj.chat_id = ?
            ORDER BY h.ROWID ASC
            """,
            (int(chat_id),),
        ).fetchall()
        for hid, raw_h in rows:
            info = lookup_handle_name(str(raw_h or ""), contact_book)
            if info and info[2]:
                out[str(int(hid))] = [info[0], info[1], info[2]]
    except sqlite3.Error:
        pass
    finally:
        conn.close()
    return out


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
    resolved_handles=None,
    queue=None,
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
        "year": "all" if year == "all" else int(year),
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
    if clean_chat_name:
        payload["chat_name"] = clean_chat_name
    if is_dm:
        payload["is_dm"] = True
    if resolved_handles and isinstance(resolved_handles, dict):
        payload["resolved_handles"] = resolved_handles
    if queue and len(queue) > 1:
        payload["queue"] = queue
    write_text_atomic(state_path, json.dumps(payload, indent=2) + "\n", mode=0o600)

    if has_denylist:
        deny_path = state_path.parent / "denylist.txt"
        write_text_atomic(deny_path, "\n".join(denylist_terms) + "\n", mode=0o600)

    status_path = state_path.parent / "build-status.json"
    is_batch = bool(queue and len(queue) > 1)
    status_payload = {
        "phase": "starting",
        "step": 1,
        "totalSteps": 5 if payload["mode"] == "full_consented" else 3,
        "progress": 4,
        "year": payload["year"],
        "label": f"Building chat 1 of {len(queue)}..." if is_batch else "Dialing into your local Messages archive...",
        "updatedAt": payload["selected_at"],
    }
    if is_batch:
        status_payload["batchIndex"] = 1
        status_payload["batchTotal"] = len(queue)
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


def load_saved_slots(chats_dir: pathlib.Path):
    """Read local scratch/chats/*/slot-meta.json to detect already-built Chatwraps & message deltas."""
    out = {}
    if not chats_dir or not chats_dir.is_dir():
        return out
    for slot in chats_dir.iterdir():
        if not slot.is_dir():
            continue
        wd_path = slot / "wrapped-data.json"
        if not wd_path.is_file():
            continue
        meta_path = slot / "slot-meta.json"
        meta = {}
        if meta_path.is_file():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        slot_id = str(meta.get("id") or slot.name)
        m = re.match(r"^chat-(\d+)-(all|\d{4})$", slot_id)
        chat_id = meta.get("chatId")
        year_key = str(meta.get("yearKey") or "")
        if m:
            if chat_id is None:
                chat_id = int(m.group(1))
            if not year_key:
                year_key = m.group(2)
        if chat_id is None or not year_key:
            continue
        msgs = int(meta.get("totalDbRows") or 0)
        synth = meta.get("synthesized")
        if synth is None or msgs == 0:
            try:
                raw_wd = wd_path.read_text(encoding="utf-8")
                wd_obj = json.loads(raw_wd)
                if msgs == 0:
                    tots = wd_obj.get("totals") or {}
                    msgs = int(tots.get("messages") or 0) + int(tots.get("tapbacks") or 0)
                if synth is None:
                    synth = ("Local placeholder" not in raw_wd) and bool(wd_obj.get("principles"))
            except Exception:
                synth = False
        out[(int(chat_id), year_key)] = {
            "slot_id": slot_id,
            "messages": msgs,
            "synthesized": bool(synth),
        }
    return out


def render_page(chats, year: int, token: str, state_label: str, back_url: str = "", base_path: str = "", embed: bool = False, saved_slots=None) -> bytes:
    dm_icon_uri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3CradialGradient id='bh' cx='35%25' cy='30%25' r='70%25'%3E%3Cstop offset='0%25' stop-color='%23e3f8ff'/%3E%3Cstop offset='45%25' stop-color='%2369ccf8'/%3E%3Cstop offset='100%25' stop-color='%231976c8'/%3E%3C/radialGradient%3E%3ClinearGradient id='bb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23b7eeff'/%3E%3Cstop offset='40%25' stop-color='%2348b3f2'/%3E%3Cstop offset='100%25' stop-color='%231160ad'/%3E%3C/linearGradient%3E%3CradialGradient id='gh' cx='35%25' cy='30%25' r='70%25'%3E%3Cstop offset='0%25' stop-color='%23ebffdc'/%3E%3Cstop offset='45%25' stop-color='%236de052'/%3E%3Cstop offset='100%25' stop-color='%231f8c1d'/%3E%3C/radialGradient%3E%3ClinearGradient id='gb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23c8fba9'/%3E%3Cstop offset='40%25' stop-color='%2349c938'/%3E%3Cstop offset='100%25' stop-color='%23187816'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M12 24.5c0-5 3.1-8.5 7.4-8.5s7.4 3.5 7.4 8.5c0 1.3-1.2 2-3.2 2h-8.4c-2 0-3.2-.7-3.2-2z' fill='url(%23bb)' stroke='%2308326b' stroke-width='1.6'/%3E%3Ccircle cx='19.4' cy='10.2' r='4.9' fill='url(%23bh)' stroke='%2308326b' stroke-width='1.6'/%3E%3Cpath d='M4.2 26.8c0-5.4 3.4-9.3 8.2-9.3s8.2 3.9 8.2 9.3c0 1.4-1.3 2.2-3.5 2.2H7.7c-2.2 0-3.5-.8-3.5-2.2z' fill='url(%23gb)' stroke='%230c4710' stroke-width='1.7'/%3E%3Ccircle cx='12.4' cy='11.6' r='5.4' fill='url(%23gh)' stroke='%230c4710' stroke-width='1.7'/%3E%3C/svg%3E"
    grp_icon_uri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3ClinearGradient id='o' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23ffd08a'/%3E%3Cstop offset='100%25' stop-color='%23d45500'/%3E%3C/linearGradient%3E%3ClinearGradient id='c' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23c4f3ff'/%3E%3Cstop offset='100%25' stop-color='%231479cc'/%3E%3C/linearGradient%3E%3ClinearGradient id='g' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23c9fdaa'/%3E%3Cstop offset='100%25' stop-color='%231b8519'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M2.2 24.4c0-4.1 2.4-7 5.8-7s5.8 2.9 5.8 7c0 1-.8 1.5-2.2 1.5H4.4c-1.4 0-2.2-.5-2.2-1.5z' fill='url(%23o)' stroke='%235c2100' stroke-width='1.5'/%3E%3Ccircle cx='8' cy='11.8' r='4' fill='url(%23o)' stroke='%235c2100' stroke-width='1.5'/%3E%3Cpath d='M18.2 24.4c0-4.1 2.4-7 5.8-7s5.8 2.9 5.8 7c0 1-.8 1.5-2.2 1.5h-7.2c-1.4 0-2.2-.5-2.2-1.5z' fill='url(%23c)' stroke='%23073169' stroke-width='1.5'/%3E%3Ccircle cx='24' cy='11.8' r='4' fill='url(%23c)' stroke='%23073169' stroke-width='1.5'/%3E%3Cpath d='M8.8 27.2c0-4.9 3.1-8.5 7.2-8.5s7.2 3.6 7.2 8.5c0 1.2-1 1.9-2.8 1.9h-8.8c-1.8 0-2.8-.7-2.8-1.9z' fill='url(%23g)' stroke='%230b460f' stroke-width='1.7'/%3E%3Ccircle cx='16' cy='12.5' r='4.8' fill='url(%23g)' stroke='%230b460f' stroke-width='1.7'/%3E%3C/svg%3E"
    chat_icon_uri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3ClinearGradient id='yb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23fff8b8'/%3E%3Cstop offset='50%25' stop-color='%23ffd23f'/%3E%3Cstop offset='100%25' stop-color='%23e59a00'/%3E%3C/linearGradient%3E%3ClinearGradient id='wb' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%23ffffff'/%3E%3Cstop offset='65%25' stop-color='%23e6f1ff'/%3E%3Cstop offset='100%25' stop-color='%23bdd6f5'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M12.5 5.2h12.8c2.2 0 3.9 1.6 3.9 3.7v7.6c0 2.1-1.7 3.7-3.9 3.7h-1.6l1.8 3.9-5.3-3.9h-7.7c-2.2 0-3.9-1.6-3.9-3.7V8.9c0-2.1 1.7-3.7 3.9-3.7z' fill='url(%23yb)' stroke='%236e4200' stroke-width='1.6' stroke-linejoin='round'/%3E%3Cpath d='M6.4 10.6h13.4c2.2 0 4 1.6 4 3.7v7.6c0 2.1-1.8 3.7-4 3.7h-8.1L6 29.5l1.9-3.9H6.4c-2.2 0-4-1.6-4-3.7v-7.6c0-2.1 1.8-3.7 4-3.7z' fill='url(%23wb)' stroke='%23093275' stroke-width='1.7' stroke-linejoin='round'/%3E%3Ccircle cx='8.8' cy='18.1' r='1.6' fill='%230054e3'/%3E%3Ccircle cx='13.2' cy='18.1' r='1.6' fill='%230054e3'/%3E%3Ccircle cx='17.6' cy='18.1' r='1.6' fill='%230054e3'/%3E%3C/svg%3E"

    saved_slots = saved_slots or {}
    year_key = "all" if year == "all" else str(year)
    rows_html = []
    for idx, c in enumerate(chats):
        checked = ""
        span = f"{c['first_day']} .. {c['last_day']}"
        dm_pill = '<span class="dm-pill">DM</span>' if c.get("is_dm") else ""
        row_ico = dm_icon_uri if c.get("is_dm") else grp_icon_uri
        live_msgs = int(c["total_msgs"] if year == "all" else c["year_msgs"])
        saved_info = saved_slots.get((int(c["chat_id"]), year_key))
        saved_pill = ""
        saved_attrs = ""
        if saved_info:
            delta = max(0, live_msgs - int(saved_info.get("messages") or 0))
            is_synth = bool(saved_info.get("synthesized"))
            slot_id = str(saved_info.get("slot_id") or "")
            saved_attrs = f' data-saved="1" data-slot-id="{html.escape(slot_id)}" data-delta="{delta}" data-synthesized="{"1" if is_synth else "0"}"'
            if delta > 0:
                saved_pill = f'<span class="delta-pill">+{delta:,} new</span>'
            elif is_synth:
                saved_pill = '<span class="saved-pill">Saved</span>'
            else:
                saved_pill = '<span class="delta-pill">Update ready</span>'
        meta_line = (
            f"{c['members']} members · {c['total_msgs']:,} msgs all-time · {html.escape(span)}"
            if year == "all"
            else f"{c['members']} members · {c['year_msgs']:,} msgs in {year} ({c['total_msgs']:,} total) · {html.escape(span)}"
        )
        rows_html.append(
            f"""
            <label class="row" data-search="{html.escape((c['name'] + (' dm direct message' if c.get('is_dm') else '') + (' saved' if saved_info else '') + ' ' + str(c['members']) + ' members ' + span).lower())}">
              <input type="checkbox" name="chat_id" value="{c['chat_id']}"{checked}{saved_attrs}>
              <img class="row-ico" src="{row_ico}" width="18" height="18" alt="">
              <span class="row-main">
                <span class="row-name">{html.escape(c['name'])}{dm_pill}{saved_pill}</span>
                <span class="row-meta">{meta_line}</span>
              </span>
            </label>
            """
        )

    if rows_html:
        list_body = "\n".join(rows_html)
        submit_attr = ""
    else:
        yr_lbl = "All Time" if year == "all" else str(year)
        list_body = f'<div class="empty">No chats with messages found for {yr_lbl}. Try another year above.</div>'
        submit_attr = " disabled"

    back_link_html = (
        f'<a class="xp-link-btn" href="{html.escape(back_url)}">← Back to Chatwrap</a>'
        if back_url
        else ""
    )
    ref_yr = 2026 if year == "all" else int(year)
    year_choices = sorted(set(range(min(ref_yr, 2016), max(ref_yr, 2026) + 1)), reverse=True)
    year_options_html = (
        f'<option value="all"{" selected" if year == "all" else ""}>All Time</option>\n'
        + "\n".join(f'<option value="{y}"{" selected" if y == year else ""}>{y}</option>' for y in year_choices)
    )
    norm_base = base_path.rstrip("/") if base_path else ""
    year_action = norm_base or "/"
    select_action = f"{norm_base}/select"
    cancel_action = f"{norm_base}/cancel"
    year_token_input = "" if norm_base else f'<input type="hidden" name="token" value="{html.escape(token)}">'
    embed_hidden_input = '<input type="hidden" name="embed" value="1">' if embed else ""
    html_cls = ' class="is-embed"' if embed else ""
    crt_attr = "off" if embed else "on"

    doc = f"""<!doctype html>
<html lang="en"{html_cls} data-crt="{crt_attr}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Chatwrap</title>
  <link rel="icon" type="image/svg+xml" href="/assets/xp-computer.svg?v=2">
  <link rel="stylesheet" href="/styles/crt.css">
  <link rel="stylesheet" href="/styles/xp-cursors.css?v=5">
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; padding: 14px 16px 48px; height: 100vh; overflow: hidden;
      font: 13px/1.45 Tahoma, "Segoe UI", -apple-system, sans-serif;
      background: #3a7bd5 url("/assets/xp-bliss.jpg") center/cover no-repeat fixed;
      color: #162238;
      display: flex; align-items: center; justify-content: center;
    }}
    .xp-desktop-icons {{
      position: fixed; top: 18px; left: 18px; z-index: 1;
      display: flex; flex-direction: column; gap: 14px;
      pointer-events: none; user-select: none;
    }}
    .xp-desk-icon {{
      width: 72px; padding: 5px 4px; display: flex; flex-direction: column;
      align-items: center; gap: 4px; text-align: center;
    }}
    .xp-desk-icon img {{
      display: block; width: 44px; height: 44px;
      filter: drop-shadow(0 2px 3px rgba(0, 14, 42, 0.55));
    }}
    .xp-desk-icon span {{
      font: 600 11px/1.2 Tahoma, sans-serif; color: #ffffff;
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.95), 0 0 4px rgba(0, 0, 0, 0.78);
    }}
    .win {{
      position: relative; z-index: 2;
      width: 100%; max-width: 680px; max-height: 100%; background: #ece9d8;
      border: 2px solid #0054e3; border-radius: 8px 8px 4px 4px;
      box-shadow: 0 14px 36px rgba(0, 20, 60, 0.42); overflow: hidden;
      display: flex; flex-direction: column;
    }}
    .tb {{
      flex: none;
      background: linear-gradient(180deg, #3a83f1 0%, #245edb 18%, #1d52c4 86%, #133c9e 100%);
      color: #fff; font-weight: 700; padding: 6px 8px 6px 10px;
      display: flex; justify-content: space-between; align-items: center; gap: 8px;
      text-shadow: 0 1px 1px rgba(0,0,0,0.45);
    }}
    .tb-right {{ display: flex; align-items: center; gap: 8px; }}
    .badge {{ font-size: 10.5px; font-weight: 600; background: rgba(255,255,255,0.18); padding: 2px 8px; border-radius: 10px; }}
    .xp-caption-btns {{ display: flex; gap: 3px; }}
    .xp-cap {{
      width: 21px; height: 21px; border-radius: 3px; position: relative;
      border: 1px solid rgba(255, 255, 255, 0.75);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
      display: inline-block;
    }}
    .xp-min, .xp-max {{ background: linear-gradient(180deg, #5ba4ff 0%, #1d64dc 60%, #1248b3 100%); }}
    .xp-cls {{ background: linear-gradient(180deg, #f07b65 0%, #d4381f 55%, #b5240e 100%); }}
    .xp-min::after {{ content: ''; position: absolute; left: 5px; right: 5px; bottom: 5px; height: 2px; background: #fff; }}
    .xp-max::after {{ content: ''; position: absolute; left: 4px; right: 4px; top: 4px; bottom: 4px; border: 2px solid #fff; border-top-width: 3px; }}
    .xp-cls::before, .xp-cls::after {{ content: ''; position: absolute; left: 9px; top: 4px; width: 2px; height: 11px; background: #fff; }}
    .xp-cls::before {{ transform: rotate(45deg); }}
    .xp-cls::after {{ transform: rotate(-45deg); }}
    .xp-taskbar {{
      position: fixed; left: 0; right: 0; bottom: 0; height: 34px; z-index: 40;
      display: flex; align-items: center; gap: 8px;
      background: linear-gradient(180deg, #3168d5 0%, #4993e6 8%, #245edb 18%, #2157d5 58%, #1941a5 92%, #14368a 100%);
      box-shadow: 0 -1px 4px rgba(0, 14, 48, 0.45);
    }}
    .xp-start-btn {{
      appearance: none; border: 0; cursor: url("/assets/cursors/hand.png") 6 1, pointer; text-decoration: none;
      height: 100%; padding: 0 15px 0 10px;
      display: flex; align-items: center; gap: 6px; color: #ffffff;
      font: italic 700 14.5px/1 "Trebuchet MS", Tahoma, sans-serif; text-shadow: 1px 1px 2px rgba(8, 52, 4, 0.85);
      border-radius: 0 12px 12px 0;
      background: linear-gradient(180deg, #8ae474 0%, #4eb63e 16%, #3c9c2d 55%, #2f8821 90%, #246f18 100%);
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.45);
    }}
    .xp-tb-items {{ display: flex; align-items: center; gap: 4px; flex: 1; min-width: 0; overflow: hidden; padding: 0 6px 0 4px; }}
    .xp-tb-pill {{
      appearance: none; cursor: url("/assets/cursors/arrow.png") 1 1, default;
      height: 25px; width: 196px; max-width: 100%; padding: 0 10px 0 8px; border-radius: 3px;
      display: inline-flex; align-items: center; justify-content: flex-start; gap: 6px;
      color: #ffffff; font: 700 11px/1 Tahoma, sans-serif; white-space: nowrap; overflow: hidden;
      text-shadow: 0 1px 1px rgba(0, 18, 64, 0.72);
      background: linear-gradient(180deg, #163fa3 0%, #1c4cc0 22%, #245cd0 84%, #1945ae 100%);
      border: 1px solid #0d2b74;
      box-shadow: inset 1px 1px 2px rgba(0, 12, 46, 0.48), inset 0 -1px 0 rgba(126, 182, 255, 0.28);
    }}
    .xp-tb-pill img {{ flex: none; }}
    .xp-tb-pill span {{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
    .xp-tray {{
      height: 100%; padding: 0 11px; display: flex; align-items: center; gap: 7px;
      color: #ffffff; font: 11px/1 Tahoma, sans-serif; white-space: nowrap;
      background: linear-gradient(180deg, #1290e9 0%, #19a0f5 12%, #0e7bd6 88%, #0a63b8 100%);
      border-left: 1px solid #095296;
    }}
    .tray-dot {{ width: 8px; height: 8px; border-radius: 50%; background: #64e85c; border: 1px solid #176b12; }}
    .xp-clock {{ font-weight: 700; }}
    .body {{ padding: 12px 14px; flex: 1; min-height: 0; overflow-y: auto; }}
    .note {{
      background: #ffffe1; border: 1px solid #b8ab72; padding: 8px 10px;
      border-radius: 3px; margin-bottom: 12px; font-size: 12px;
    }}
    .yearbar {{ display: flex; gap: 8px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }}
    .yearbar select, .yearbar input[type="number"], .yearbar input[type="search"], .field input[type="text"], .field textarea {{
      padding: 5px 7px; border: 1px solid #7f9db9; background: #fff; font: inherit; border-radius: 2px;
    }}
    .yearbar select {{ min-width: 82px; font-weight: 700; color: #0a246a; cursor: url("/assets/cursors/hand.png") 6 1, pointer; }}
    .year-loading {{ font-size: 11px; color: #4d5970; font-style: italic; }}
    .year-loading[hidden] {{ display: none; }}
    .filter-input {{ flex: 1; min-width: 180px; }}
    .row[hidden] {{ display: none; }}
    .custom-labels-box[hidden] {{ display: none; }}
    .list {{
      min-height: 112px; max-height: 210px; overflow: auto; background: #fff;
      border: 1px solid #7f9db9; border-radius: 2px; margin-bottom: 10px;
    }}
    .row {{
      display: flex; gap: 10px; align-items: flex-start; padding: 9px 10px;
      border-bottom: 1px solid #eceef4; cursor: url("/assets/cursors/hand.png") 6 1, pointer;
    }}
    .row:last-child {{ border-bottom: 0; }}
    .row:hover {{ background: #eef4ff; }}
    .row:has(input:checked) {{ background: #e6f0ff; }}
    .row input {{ margin-top: 3px; cursor: url("/assets/cursors/hand.png") 6 1, pointer; }}
    .sel-count {{
      font-size: 11px; font-weight: 700; color: #1d52c4;
      background: #e8f1ff; border: 1px solid #b4c9e8; border-radius: 3px;
      padding: 3px 7px; white-space: nowrap; font-variant-numeric: tabular-nums;
    }}
    .row-ico {{ flex: none; margin-top: 1px; display: block; }}
    .row-main {{ display: flex; flex-direction: column; gap: 2px; }}
    .row-name {{ font-weight: 700; color: #0a246a; display: inline-flex; align-items: center; gap: 6px; }}
    .dm-pill {{ font-size: 10px; font-weight: 700; color: #1d52c4; background: #e8f1ff; border: 1px solid #b8cdec; border-radius: 3px; padding: 0 5px; line-height: 1.4; }}
    .saved-pill {{ font-size: 10px; font-weight: 700; color: #15652c; background: #e8f8ec; border: 1px solid #9bd1a9; border-radius: 3px; padding: 0 5px; line-height: 1.4; }}
    .delta-pill {{ font-size: 10px; font-weight: 700; color: #8c5200; background: #fff4d1; border: 1px solid #dfc06c; border-radius: 3px; padding: 0 5px; line-height: 1.4; }}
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
      padding: 8px 10px; display: flex; gap: 8px; align-items: flex-start; cursor: url("/assets/cursors/hand.png") 6 1, pointer;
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
      font: inherit; font-weight: 600; padding: 6px 14px; cursor: url("/assets/cursors/hand.png") 6 1, pointer;
      background: linear-gradient(180deg, #fff 0%, #e4e0d0 100%);
      border: 1px solid #003c74; border-radius: 3px; color: #162238;
    }}
    button.primary {{
      background: linear-gradient(180deg, #3c8df0 0%, #1d5bc4 100%);
      color: #fff; border-color: #0e3885;
    }}
    button:disabled {{ opacity: 0.5; cursor: url("/assets/cursors/no.png") 10 10, not-allowed; }}
    .foot {{ font-size: 11px; color: #4d5970; margin-top: 10px; }}

    /* Seamless In-Window Embed Mode (inside Chatwrap's main XP stage) */
    html.is-embed, html.is-embed body {{
      height: 100%; margin: 0; padding: 0; overflow: hidden;
      background: #ece9d8;
    }}
    html.is-embed .xp-desktop-icons,
    html.is-embed .tb,
    html.is-embed .xp-taskbar,
    html.is-embed .crt-optics,
    html.is-embed .xp-link-btn,
    html.is-embed .foot {{ display: none !important; }}
    html.is-embed .win {{
      max-width: none; width: 100%; height: 100%; max-height: none;
      border: 0; border-radius: 0; box-shadow: none; background: #ece9d8;
    }}
    html.is-embed .body {{
      height: 100%; padding: 10px 12px; overflow: hidden;
      display: grid;
      grid-template-columns: minmax(0, 1.32fr) minmax(290px, 0.68fr);
      grid-template-rows: auto minmax(0, 1fr) auto;
      gap: 8px 12px;
    }}
    html.is-embed .yearbar {{ grid-column: 1; grid-row: 1; margin: 0; }}
    html.is-embed #select-form {{ display: contents; }}
    html.is-embed #chat-list {{
      grid-column: 1; grid-row: 2 / 4;
      max-height: none; min-height: 0; height: 100%; margin: 0;
    }}
    html.is-embed .panel {{
      grid-column: 2; grid-row: 1 / 3;
      margin: 0; min-height: 0; overflow-y: auto; align-content: start;
    }}
    html.is-embed .actions {{
      grid-column: 2; grid-row: 3; margin: 0; align-items: center;
    }}
    @media (max-width: 820px) {{
      html.is-embed .body {{ display: block; overflow-y: auto; }}
      html.is-embed #select-form {{ display: block; }}
      html.is-embed .yearbar, html.is-embed #chat-list, html.is-embed .panel {{ margin-bottom: 10px; }}
      html.is-embed #chat-list {{ max-height: 240px; height: auto; }}
      html.is-embed .actions {{ margin-top: 8px; }}
    }}
  </style>
</head>
<body>
  <div class="xp-desktop-icons" aria-hidden="true">
    <div class="xp-desk-icon">
      <img src="/assets/chatwrap-icon.svg" alt="" width="44" height="44">
      <span>Chatwrap</span>
    </div>
  </div>
  <main class="win">
    <header class="tb">
      <span style="display:inline-flex;align-items:center;gap:7px;"><img src="/assets/chatwrap-icon.svg" width="18" height="18" alt=""><span>Chatwrap</span></span>
      <span class="tb-right">
        <span class="badge">127.0.0.1 only</span>
        <span class="xp-caption-btns" aria-hidden="true">
          <span class="xp-cap xp-min"></span>
          <span class="xp-cap xp-max"></span>
          <span class="xp-cap xp-cls"></span>
        </span>
      </span>
    </header>
    <div class="body">
      <form class="yearbar" id="year-form" method="get" action="{html.escape(year_action)}">
        {year_token_input}
        {embed_hidden_input}
        <label for="year-input"><strong>Year:</strong></label>
        <select id="year-input" name="year" aria-label="Calendar year">
          {year_options_html}
        </select>
        <noscript><button type="submit">Load Year</button></noscript>
        <span id="year-loading" class="year-loading" hidden>Loading...</span>
        <input id="chat-filter" class="filter-input" type="search" placeholder="Filter chats by name..." aria-label="Filter chats by name">
        <span class="sel-count" id="sel-count">0 selected</span>
      </form>
      <form method="post" action="{html.escape(select_action)}" id="select-form">
        <input type="hidden" name="token" value="{html.escape(token)}">
        <input type="hidden" name="year" id="select-year-hidden" value="{year}">
        {embed_hidden_input}
        <div class="list" id="chat-list" role="group" aria-label="Local chats (select one or more)">
          {list_body}
          <div class="empty" id="filter-empty" hidden>No chats match your filter.</div>
        </div>

        <div class="panel">
          <input type="hidden" name="export_media" value="yes">
          <input type="hidden" name="mode" value="full_consented">
          <input type="hidden" name="anonymize_initials_present" value="1">
          <input type="hidden" name="label_self_as_you_present" value="1">
          <input type="hidden" name="label_self_as_you" value="yes">

          <label class="consent-box" id="consent-box">
            <input type="checkbox" name="consent" value="yes" id="consent-chk" required>
            <span>
              <strong>Local Privacy &amp; Build Disclaimer</strong><br>
              <span>This read-only chooser stays strictly on <code>127.0.0.1</code> — chat names, counts, dates, and tokens are never printed to stdout and save only to gitignored <code>{html.escape(state_label)}</code>.</span><br><br>
              <span>Phones, emails, handles, and tokens are scrubbed locally before your coding agent reads excerpts to build monthly stories, 2004 AIM highlights, core principles, and vault links. Nothing is redacted in your private local view — you can anonymize names or redact workplaces/words on the <strong>06 Share</strong> tab before exporting your movie or posters. If using a cloud-backed agent, excerpts may be sent to its remote provider; use a local model to stay offline.</span>
            </span>
          </label>
        </div>

        <div class="actions">
          {back_link_html}
          <button type="submit" formaction="{html.escape(cancel_action)}" formnovalidate>Cancel</button>
          <button type="submit" class="primary" id="build-btn"{submit_attr}>Build Chatwrap →</button>
        </div>
      </form>
      <div class="foot">Read-only SQLite query against local Messages database. This temporary chooser closes automatically after you choose.</div>
    </div>
  </main>
  <!-- Authentic Windows XP Blue Taskbar (single active app slot inside Archive OS) -->
  <footer class="xp-taskbar" aria-label="Windows XP Taskbar">
    <a class="xp-start-btn" href="{html.escape(back_url or '/')}" title="Archive OS Start">
      <img src="/assets/start-logo.svg?v=2" alt="" width="18" height="18">
      <span>start</span>
    </a>
    <div class="xp-tb-items">
      <button type="button" class="xp-tb-pill on" aria-pressed="true" title="Chatwrap">
        <img src="/assets/chatwrap-icon.svg" alt="" width="16" height="16">
        <span>Chatwrap</span>
      </button>
    </div>
    <div class="xp-tray">
      <span id="xp-clock" class="xp-clock"></span>
    </div>
  </footer>
  <div class="crt-optics" aria-hidden="true">
    <div class="crt-bloom"></div>
    <div class="crt-phosphor"></div>
    <div class="crt-grain"></div>
    <div class="crt-dust"></div>
    <div class="crt-glass"></div>
  </div>
  <script>
    (function initChrome() {{
      const isEmbed = document.documentElement.classList.contains('is-embed');
      document.documentElement.dataset.crt = isEmbed ? 'off' : 'on';
      const clockEl = document.getElementById('xp-clock');
      const tickClock = () => {{
        if (!clockEl) return;
        const d = new Date();
        const h = d.getHours();
        const m = String(d.getMinutes()).padStart(2, '0');
        clockEl.textContent = `${{h % 12 || 12}}:${{m}} ${{h >= 12 ? 'PM' : 'AM'}}`;
      }};
      tickClock();
      setInterval(tickClock, 15000);
    }})();
    const consentBox = document.getElementById('consent-box');
    const consentChk = document.getElementById('consent-chk');
    const filterInput = document.getElementById('chat-filter');
    const chatListEl = document.getElementById('chat-list');
    const yearForm = document.getElementById('year-form');
    const yearInput = document.getElementById('year-input');
    const yearLoadingEl = document.getElementById('year-loading');
    const selectYearHidden = document.getElementById('select-year-hidden');
    const selCountEl = document.getElementById('sel-count');
    let filterEmpty = document.getElementById('filter-empty');
    let chatRows = [...document.querySelectorAll('#chat-list label.row')];
    const buildBtn = document.getElementById('build-btn');
    let yearReqSeq = 0;

    function getCheckedBoxes() {{
      return chatRows
        .map(r => r.querySelector('input[type="checkbox"]'))
        .filter(cb => cb && cb.checked);
    }}

    function syncMode() {{
      const boxes = getCheckedBoxes();
      const checkedCount = boxes.length;
      if (selCountEl) selCountEl.textContent = `${{checkedCount}} selected`;

      const allSavedUpToDate = checkedCount > 0 && boxes.every(cb =>
        cb.dataset.saved === '1' && cb.dataset.synthesized === '1' && Number(cb.dataset.delta || 0) === 0
      );
      const savedCount = boxes.filter(cb => cb.dataset.saved === '1').length;
      const totalDelta = boxes.reduce((acc, cb) => acc + Math.max(0, Number(cb.dataset.delta || 0)), 0);

      consentBox.hidden = false;
      consentChk.required = !allSavedUpToDate;

      if (allSavedUpToDate) {{
        buildBtn.textContent = checkedCount > 1
          ? `Open ${{checkedCount}} Chatwraps →`
          : 'Open Chatwrap →';
        buildBtn.disabled = false;
      }} else if (checkedCount === 1 && savedCount === 1) {{
        buildBtn.textContent = totalDelta > 0
          ? `Update Chatwrap (+${{totalDelta.toLocaleString('en-US')}} new) →`
          : 'Update Chatwrap →';
        buildBtn.disabled = !consentChk.checked;
      }} else if (checkedCount > 1 && savedCount === checkedCount) {{
        buildBtn.textContent = `Update ${{checkedCount}} Chatwraps →`;
        buildBtn.disabled = !consentChk.checked;
      }} else if (checkedCount > 1 && savedCount > 0) {{
        buildBtn.textContent = `Update & Build ${{checkedCount}} →`;
        buildBtn.disabled = !consentChk.checked;
      }} else {{
        buildBtn.textContent = checkedCount > 1
          ? `Build ${{checkedCount}} Chatwraps →`
          : 'Build Chatwrap →';
        buildBtn.disabled = checkedCount === 0 || !consentChk.checked;
      }}
    }}
    function syncFilter() {{
      const q = (filterInput.value || '').trim().toLowerCase();
      let visibleCount = 0;
      for (const row of chatRows) {{
        const match = !q || (row.dataset.search || '').includes(q);
        row.hidden = !match;
        if (match) visibleCount++;
      }}
      if (filterEmpty) filterEmpty.hidden = !chatRows.length || visibleCount > 0;
      syncMode();
    }}
    chatListEl?.addEventListener('change', (e) => {{
      if (e.target && e.target.matches('input[type="checkbox"]')) syncMode();
    }});
    async function loadYearInline(nextYear) {{
      const yr = parseInt(nextYear, 10);
      if (!Number.isFinite(yr) || yr < 2008 || yr > 2100) return;
      const seq = ++yearReqSeq;
      const showTimer = setTimeout(() => {{
        if (seq === yearReqSeq && yearLoadingEl) {{
          yearLoadingEl.textContent = `Loading ${{yr}}...`;
          yearLoadingEl.hidden = false;
        }}
      }}, 80);
      if (chatListEl) chatListEl.style.opacity = '0.55';
      try {{
        const actionUrl = new URL(yearForm.getAttribute('action') || window.location.pathname, window.location.origin);
        const fd = new FormData(yearForm);
        fd.set('year', String(yr));
        for (const [k, v] of fd.entries()) actionUrl.searchParams.set(k, String(v));
        const res = await fetch(actionUrl.toString(), {{ cache: 'no-store' }});
        if (!res.ok || seq !== yearReqSeq) return;
        const text = await res.text();
        if (seq !== yearReqSeq) return;
        const doc = new DOMParser().parseFromString(text, 'text/html');
        const nextList = doc.getElementById('chat-list');
        if (nextList && chatListEl) {{
          chatListEl.innerHTML = nextList.innerHTML;
          chatListEl.scrollTop = 0;
          filterEmpty = document.getElementById('filter-empty');
          chatRows = [...document.querySelectorAll('#chat-list label.row')];
          if (selectYearHidden) selectYearHidden.value = String(yr);
          syncFilter();
        }}
      }} catch {{
        if (seq === yearReqSeq) yearForm.submit();
      }} finally {{
        clearTimeout(showTimer);
        if (seq === yearReqSeq) {{
          if (yearLoadingEl) yearLoadingEl.hidden = true;
          if (chatListEl) chatListEl.style.opacity = '';
        }}
      }}
    }}
    yearInput?.addEventListener('change', () => {{ void loadYearInline(yearInput.value); }});
    yearForm?.addEventListener('submit', (e) => {{
      e.preventDefault();
      if (yearInput) void loadYearInline(yearInput.value);
    }});
    consentChk.addEventListener('change', syncMode);
    filterInput.addEventListener('input', syncFilter);
    document.getElementById('select-form').addEventListener('submit', (e) => {{
      const isCancel = e.submitter && (e.submitter.getAttribute('formaction') || '').endsWith('/cancel');
      if (isCancel) {{
        if (document.documentElement.classList.contains('is-embed') && window.parent && window.parent !== window) {{
          e.preventDefault();
          window.parent.postMessage({{ type: 'chatwrap-picker-cancel' }}, window.location.origin);
        }}
        return;
      }}
      const boxes = getCheckedBoxes();
      const allSavedUpToDate = boxes.length > 0 && boxes.every(cb =>
        cb.dataset.saved === '1' && cb.dataset.synthesized === '1' && Number(cb.dataset.delta || 0) === 0
      );
      if (allSavedUpToDate && document.documentElement.classList.contains('is-embed') && window.parent && window.parent !== window) {{
        e.preventDefault();
        const ids = boxes.map(cb => cb.dataset.slotId).filter(Boolean);
        window.parent.postMessage({{ type: 'chatwrap-reopen-slots', ids }}, window.location.origin);
        return;
      }}
      buildBtn.textContent = 'Launching...';
      buildBtn.style.opacity = '0.82';
    }});
    window.addEventListener('pageshow', (e) => {{
      if (e.persisted) window.location.reload();
    }});
    (function initLocalTabLifecycle() {{
      if (window.parent && window.parent !== window) return;
      if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
      const tabId = 'pk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      const ping = () => {{
        fetch('/api/lifecycle/ping', {{
          method: 'POST',
          headers: {{ 'Content-Type': 'application/json' }},
          body: JSON.stringify({{ tabId }}),
          keepalive: true,
        }}).catch(() => {{}});
      }};
      const bye = () => {{
        const payload = JSON.stringify({{ tabId }});
        if (navigator.sendBeacon) {{
          navigator.sendBeacon('/api/lifecycle/bye', new Blob([payload], {{ type: 'application/json' }}));
        }}
      }};
      ping();
      const iv = setInterval(ping, 5000);
      window.addEventListener('pagehide', () => {{ clearInterval(iv); bye(); }});
    }})();
    syncMode();
  </script>
  <script type="module" src="/js/xp-cursor.js?v=1"></script>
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
        f'<div style="margin-top:14px;"><a class="xp-link" href="{html.escape(back_url)}">← Back to Chatwrap</a></div>'
        if (back_url and not redirect_url)
        else ""
    )
    doc = f"""<!doctype html>
<html lang="en" data-crt="on">
<head>
  <meta charset="utf-8">
  {redir_meta}
  <title>Chatwrap — {html.escape(title)}</title>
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
    <header class="tb">Chatwrap — Local Chat Chooser</header>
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
    parser.add_argument("--year", default="2026", help="Initial calendar year to display (YYYY or 'all')")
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
    chats_cache = {}
    page_cache = {}
    cache_lock = threading.Lock()

    def get_slots_sig():
        chats_dir = state_path.parent / "chats"
        if not chats_dir.is_dir():
            return ""
        parts = []
        try:
            for d in sorted(chats_dir.iterdir()):
                mp = d / "slot-meta.json"
                if mp.is_file():
                    st = mp.stat()
                    parts.append(f"{d.name}:{st.st_size}:{int(st.st_mtime_ns)}")
        except OSError:
            pass
        return "|".join(parts)

    def get_db_sig():
        try:
            st = os.stat(args.db)
            return f"{st.st_size}:{int(st.st_mtime_ns)}#{get_slots_sig()}"
        except OSError:
            return get_slots_sig()

    def get_cached_page(yr: int, embed: bool = False):
        sig = get_db_sig()
        db_only_sig = sig.split("#", 1)[0]
        cache_key = (yr, bool(embed))
        with cache_lock:
            hit = page_cache.get(cache_key)
            if hit and hit[0] == sig:
                return hit[1]
            chats_hit = chats_cache.get(yr)
        if chats_hit and chats_hit[0] == db_only_sig:
            chats = chats_hit[1]
        else:
            chats = query_chats(args.db, yr, args.limit, contact_book=contact_book)
            with cache_lock:
                chats_cache[yr] = (db_only_sig, chats)
                valid_ids_by_year[yr] = {c["chat_id"] for c in chats}
                names_by_year[yr] = {c["chat_id"]: c["name"] for c in chats}
                is_dm_by_year[yr] = {c["chat_id"]: bool(c.get("is_dm")) for c in chats}
        saved_slots = load_saved_slots(state_path.parent / "chats")
        page_bytes = render_page(chats, yr, token, state_label, back_url=back_url, base_path=base_path, embed=embed, saved_slots=saved_slots)
        with cache_lock:
            page_cache[cache_key] = (sig, page_bytes)
        return page_bytes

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

        STATIC_ASSETS = {
            "/assets/xp-bliss.jpg": ("assets/xp-bliss.jpg", "image/jpeg"),
            "/assets/start-logo.svg": ("assets/start-logo.svg", "image/svg+xml"),
            "/assets/xp-chat.svg": ("assets/xp-chat.svg", "image/svg+xml"),
            "/assets/chatwrap-icon.svg": ("assets/chatwrap-icon.svg", "image/svg+xml"),
            "/assets/xp-computer.svg": ("assets/xp-computer.svg", "image/svg+xml"),
            "/assets/texture-grain.jpg": ("assets/texture-grain.jpg", "image/jpeg"),
            "/styles/crt.css": ("styles/crt.css", "text/css; charset=utf-8"),
            "/styles/xp-cursors.css": ("styles/xp-cursors.css", "text/css; charset=utf-8"),
            "/js/xp-cursor.js": ("js/xp-cursor.js", "application/javascript; charset=utf-8"),
            "/assets/cursors/arrow.png": ("assets/cursors/arrow.png", "image/png"),
            "/assets/cursors/hand.png": ("assets/cursors/hand.png", "image/png"),
            "/assets/cursors/text.png": ("assets/cursors/text.png", "image/png"),
            "/assets/cursors/move.png": ("assets/cursors/move.png", "image/png"),
            "/assets/cursors/ns.png": ("assets/cursors/ns.png", "image/png"),
            "/assets/cursors/ew.png": ("assets/cursors/ew.png", "image/png"),
            "/assets/cursors/nwse.png": ("assets/cursors/nwse.png", "image/png"),
            "/assets/cursors/nesw.png": ("assets/cursors/nesw.png", "image/png"),
            "/assets/cursors/progress.png": ("assets/cursors/progress.png", "image/png"),
            "/assets/cursors/wait.png": ("assets/cursors/wait.png", "image/png"),
            "/assets/cursors/no.png": ("assets/cursors/no.png", "image/png"),
            "/js/crt-warp.js": ("js/crt-warp.js", "text/javascript; charset=utf-8"),
        }

        def do_GET(self):
            if not self.valid_host():
                self.send_html(403, render_done_page("Forbidden", "Invalid local host header.", back_url=back_url))
                return
            parsed = urllib.parse.urlparse(self.path)
            req_path = self.normalize_req_path(parsed.path)
            if req_path in self.STATIC_ASSETS:
                rel_asset, ctype = self.STATIC_ASSETS[req_path]
                asset_path = REPO_ROOT / rel_asset
                if asset_path.is_file():
                    data = asset_path.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header(
                        "Cache-Control",
                        "public, max-age=31536000, immutable" if req_path.startswith("/assets/cursors/") else "public, max-age=3600",
                    )
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Connection", "close")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    self.wfile.flush()
                    self.close_connection = True
                    return
            if req_path != "/":
                self.send_html(404, render_done_page("Not Found", "Unknown path.", back_url=back_url))
                return
            qs = urllib.parse.parse_qs(parsed.query)
            req_token = (qs.get("token") or [""])[0]
            if not secrets.compare_digest(req_token, token):
                self.send_html(403, render_done_page("Forbidden", "Invalid or missing local chooser token.", back_url=back_url))
                return
            yr = parse_year_val((qs.get("year") or [str(args.year)])[0], parse_year_val(args.year))
            embed_mode = (qs.get("embed") or [""])[0] == "1"
            try:
                page_bytes = get_cached_page(yr, embed=embed_mode)
            except sqlite3.Error:
                self.send_html(500, render_done_page("Database Error", "Could not read local Messages database. Check macOS Full Disk Access.", back_url=back_url))
                return
            self.send_html(200, page_bytes)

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
                raw_ids = form.get("chat_id") or []
                chat_ids = []
                seen_cids = set()
                for raw_cid in raw_ids:
                    cid = int(raw_cid)
                    if cid not in seen_cids:
                        seen_cids.add(cid)
                        chat_ids.append(cid)
                chat_ids = chat_ids[:12]
                if not chat_ids:
                    raise ValueError("empty")
                chat_id = chat_ids[0]
                raw_yr = (form.get("year") or [str(args.year)])[0]
                yr = parse_year_val(raw_yr, None)
                if yr is None:
                    raise ValueError("bad_year")
            except ValueError:
                self.send_html(400, render_done_page("Invalid Input", "Please select at least one valid chat and year."))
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
                anonymize_initials = (form.get("anonymize_initials") or [""])[0] == "yes"
            if (form.get("label_self_as_you_present") or [""])[0] == "1":
                label_self_as_you = (form.get("label_self_as_you") or [""])[0] == "yes"
            else:
                label_self_as_you = (form.get("label_self_as_you") or [""])[0] == "yes"
            title = (form.get("title") or [""])[0]
            labels = "" if anonymize_initials else (form.get("labels") or [""])[0]
            raw_deny = (form.get("denylist") or [""])[0]
            deny_lines = [part.strip() for part in re.split(r"[,\r\n]+", raw_deny) if part.strip()]

            cached_ids = valid_ids_by_year.get(yr)
            valid_queue = []
            for cid in chat_ids:
                if cached_ids is not None and cid in cached_ids:
                    is_valid = True
                else:
                    try:
                        is_valid = verify_chat_exists(args.db, cid, yr)
                    except sqlite3.Error:
                        self.send_html(500, render_done_page("Database Error", "Could not verify selection against local Messages database."))
                        return
                if not is_valid:
                    self.send_html(400, render_done_page("Invalid Selection", "One or more selected chats were not found for that year."))
                    return
                cname = (title if len(chat_ids) == 1 else "") or (names_by_year.get(yr, {}).get(cid, ""))
                if cname in ("(Direct message)",) or cname.startswith("(Unnamed group"):
                    cname = ""
                c_is_dm = bool(is_dm_by_year.get(yr, {}).get(cid, False)) and not bool(title.strip() if len(chat_ids) == 1 else False)
                c_handles = resolve_chat_handle_names(args.db, cid, contact_book)
                valid_queue.append({
                    "chat_id": cid,
                    "chat_name": cname,
                    "is_dm": c_is_dm,
                    "resolved_handles": c_handles,
                })

            chosen_name = valid_queue[0]["chat_name"]
            chosen_is_dm = valid_queue[0]["is_dm"]
            chosen_handles = valid_queue[0]["resolved_handles"]

            saved = write_selection(
                state_path,
                chat_id,
                yr,
                mode=mode,
                consent=consent,
                export_media=export_media,
                title=title if len(valid_queue) == 1 else "",
                labels=labels,
                denylist_lines=deny_lines,
                anonymize_initials=anonymize_initials,
                label_self_as_you=label_self_as_you,
                chat_name=chosen_name,
                is_dm=chosen_is_dm,
                resolved_handles=chosen_handles,
                queue=valid_queue if len(valid_queue) > 1 else None,
            )
            result["status"] = "selected"
            result["stateFile"] = state_label
            result["mode"] = saved["mode"]
            result["exportMedia"] = saved["export_media"]
            result["hasDenylist"] = saved["has_denylist"]
            embed_post = (form.get("embed") or [""])[0] == "1"
            if loading_url:
                target_loading = loading_url
                if embed_post:
                    sep = "&" if "?" in target_loading else "?"
                    target_loading = f"{target_loading}{sep}embed=1"
                self.send_html(
                    303,
                    render_done_page(
                        "Selection Saved Locally",
                        "Starting local build...",
                        redirect_url=target_loading,
                    ),
                    extra_headers={"Location": target_loading},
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

    # Pre-warm the default year HTML cache in the background so the first browser GET is instant
    def _prewarm():
        try:
            get_cached_page(args.year)
        except Exception:
            pass
    threading.Thread(target=_prewarm, daemon=True).start()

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
