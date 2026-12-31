#!/usr/bin/env python3
"""
Deterministic local-first extractor for chatwrap (macOS ~/Library/Messages/chat.db).

Privacy & safety contract:
- Reads chat_id and year exclusively from gitignored local state
  (default: scratch/chat-selection.json). Fails closed if missing or invalid.
- Opens chat.db strictly read-only (mode=ro) and fails closed if required tables
  or columns are absent.
- Metadata-only by default (Option A): never reads message bodies or original
  filenames into wrapped outputs or scratch excerpts; generates valid schema
  outputs with empty narrative arrays (peakMoments: [], principles: []) and
  editable local placeholders.
- Redacted text extraction (Option B prep) requires explicit double opt-in:
  `--include-redacted-text --i-confirm-local-redaction`. Strips raw handles,
  phone numbers, emails, secrets/tokens, local filesystem paths, and external
  denylist terms before writing `scratch/redacted-excerpts.json` (0600).
- Media export (`--export-media`) is explicitly opt-in: skips missing or
  unsupported attachments (never fabricates), quantizes GPS to coarse 0.1 deg
  via scripts/extract-gps.swift (using a writable module cache in scratch/),
  resizes via macOS sips, strips ALL JPEG metadata segments (APP1..APP15, COM),
  and verifies zero EXIF/XMP markers survive (failing closed otherwise).
- Emits ONLY opaque completion/error status JSON to stdout (empty stderr):
  zero chat IDs, display names, counts, dates, handles, filenames, raw text,
  URLs, tokens, or local user paths in agent-visible output.
- Writes honest coverage/gap accounting to local gitignored
  `scratch/extraction-report.json` (0600) so partial coverage is never hidden.
"""
import argparse
import calendar
import datetime
import json
import os
import pathlib
import re
import shutil
import sqlite3
import subprocess
import sys
import urllib.parse

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_STATE = REPO_ROOT / "scratch" / "chat-selection.json"
EXTRACT_GPS_SWIFT = REPO_ROOT / "scripts" / "extract-gps.swift"

APPLE_EPOCH_OFFSET = 978307200
MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

SUPPORTED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp"}
SUPPORTED_IMAGE_MIMES = {
    "image/jpeg", "image/jpg", "image/png", "image/heic", "image/heif", "image/webp",
}

PHONE_RE = re.compile(r"(?:\+\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}|\+\d{10,15})")
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
LOCAL_PATH_RE = re.compile(r"(?:/Users/[^\s\"'<>]+|/home/[^\s\"'<>]+|C:\\Users\\[^\s\"'<>]+|file://[^\s\"'<>]+)")
SECRET_RE = re.compile(
    r"(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|"
    r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{20,}|"
    r"(?:api[_-]?key|token|password|secret|auth|sig)=[^\s&\"']{6,})",
    re.IGNORECASE,
)
URL_RE = re.compile(r"https?://[^\s<>\"')]+", re.IGNORECASE)
SENSITIVE_HOST_RE = re.compile(
    r"(?:^|\.)(mail\.google\.com|accounts\.|login\.|signin\.|auth\.|docs\.google\.com|"
    r"drive\.google\.com|dropbox\.com|icloud\.com|notion\.so|figma\.com|linear\.app|"
    r"slack\.com|discord\.com|venmo\.com|paypal\.com|stripe\.com|chase\.com|mercury\.com|"
    r"fidelity\.com|calendar\.google\.com|localhost|local|internal)$",
    re.IGNORECASE,
)
SENSITIVE_QUERY_RE = re.compile(
    r"(?:^|[?&])(?:token|key|api_key|apikey|auth|sig|signature|code|password|secret|session|jwt|access_token)=",
    re.IGNORECASE,
)


def emit_error(reason: str, code: int = 1):
    print(json.dumps({"status": "error", "reason": reason}), flush=True)
    sys.exit(code)


def write_json_atomic(path: pathlib.Path, payload, mode: int = 0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
    os.chmod(tmp_path, mode)
    os.replace(tmp_path, path)
    os.chmod(path, mode)


def apple_ns_to_dt(raw_date):
    if raw_date is None:
        return None
    try:
        val = int(raw_date)
    except (TypeError, ValueError):
        return None
    # Modern macOS Messages stores nanoseconds since 2001-01-01; older DBs stored seconds.
    if abs(val) > 10**12:
        sec = val / 1_000_000_000.0
    else:
        sec = float(val)
    try:
        return datetime.datetime.fromtimestamp(sec + APPLE_EPOCH_OFFSET, tz=datetime.timezone.utc)
    except (OverflowError, OSError, ValueError):
        return None


def decode_attributed_body(blob: bytes):
    """
    Best-effort, fail-closed decoder for Apple NSAttributedString `streamtyped` blobs.
    Returns (decoded_text, ok_bool). Never raises on corrupt/unknown binary formats.
    """
    if not blob:
        return "", True
    if not isinstance(blob, (bytes, bytearray)):
        return "", False
    data = bytes(blob)
    marker = b"NSString"
    idx = data.find(marker)
    if idx == -1:
        return "", False
    # Standard streamtyped layout after NSString: typically `\x01\x94\x84\x01+<len><utf8>`
    plus_idx = data.find(b"+", idx + len(marker), idx + len(marker) + 32)
    if plus_idx == -1 or plus_idx + 1 >= len(data):
        return "", False
    pos = plus_idx + 1
    first = data[pos]
    pos += 1
    if first < 0x80:
        length = first
    elif first == 0x81 and pos + 2 <= len(data):
        length = int.from_bytes(data[pos:pos + 2], "little")
        pos += 2
    elif first == 0x82 and pos + 4 <= len(data):
        length = int.from_bytes(data[pos:pos + 4], "little")
        pos += 4
    else:
        return "", False
    if length <= 0 or pos + length > len(data):
        return "", False
    try:
        text = data[pos:pos + length].decode("utf-8")
        return text, True
    except UnicodeDecodeError:
        return "", False


def strip_jpeg_metadata(data: bytes) -> bytes:
    """
    Deterministic JPEG bitstream scrubber: removes APP1..APP15 (EXIF, GPS, XMP,
    IPTC, ICC) and COM comment segments while keeping visual JPEG markers.
    Fails closed (raises ValueError) on invalid or truncated JPEG streams.
    """
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        raise ValueError("not_jpeg")
    out = bytearray(b"\xff\xd8")
    i = 2
    n = len(data)
    saw_sos = False
    while i < n:
        if data[i] != 0xFF:
            raise ValueError("corrupt_jpeg_marker")
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            raise ValueError("truncated_jpeg")
        marker = data[i]
        i += 1
        if marker == 0xD9:
            out.extend(b"\xff\xd9")
            return bytes(out)
        if marker == 0xDA:
            saw_sos = True
            out.extend(b"\xff\xda")
            out.extend(data[i:])
            break
        if 0xD0 <= marker <= 0xD7 or marker == 0x01:
            out.extend(bytes([0xFF, marker]))
            continue
        if i + 2 > n:
            raise ValueError("truncated_segment")
        seg_len = int.from_bytes(data[i:i + 2], "big")
        if seg_len < 2 or i + seg_len > n:
            raise ValueError("invalid_segment_length")
        seg = data[i:i + seg_len]
        i += seg_len
        if (0xE1 <= marker <= 0xEF) or marker == 0xFE:
            continue
        out.extend(bytes([0xFF, marker]))
        out.extend(seg)
    if not saw_sos or len(out) < 4:
        raise ValueError("missing_sos")
    cleaned = bytes(out)
    sos_pos = cleaned.find(b"\xff\xda")
    header_part = cleaned[:sos_pos] if sos_pos != -1 else cleaned
    if b"Exif\x00\x00" in header_part or b"http://ns.adobe.com/xap" in header_part:
        raise ValueError("metadata_survived_strip")
    return cleaned


def export_stripped_jpeg(src_path: pathlib.Path, dst_path: pathlib.Path, max_dim: int = 1200) -> bool:
    """
    Convert/downscale a supported image attachment to JPEG via macOS /usr/bin/sips
    and deterministically strip all EXIF/GPS/XMP/COM metadata segments.
    Fails closed (returns False and deletes temp outputs) on any error.
    """
    sips_bin = "/usr/bin/sips"
    if not os.path.exists(sips_bin):
        return False
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_jpg = dst_path.with_suffix(".sips.tmp.jpg")
    try:
        # Probe dimensions first so we never upscale tiny images.
        dim_proc = subprocess.run(
            [sips_bin, "-g", "pixelWidth", "-g", "pixelHeight", str(src_path)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            check=False,
            timeout=15,
        )
        if dim_proc.returncode != 0:
            return False
        w_m = re.search(r"pixelWidth:\s*(\d+)", dim_proc.stdout)
        h_m = re.search(r"pixelHeight:\s*(\d+)", dim_proc.stdout)
        w = int(w_m.group(1)) if w_m else 0
        h = int(h_m.group(1)) if h_m else 0
        if w <= 0 or h <= 0:
            return False

        cmd = [sips_bin, "-s", "format", "jpeg", "-s", "formatOptions", "82"]
        if max(w, h) > max_dim:
            cmd.extend(["-Z", str(max_dim)])
        cmd.extend([str(src_path), "--out", str(tmp_jpg)])

        conv = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=20,
        )
        if conv.returncode != 0 or not tmp_jpg.is_file():
            return False

        cleaned = strip_jpeg_metadata(tmp_jpg.read_bytes())
        dst_path.write_bytes(cleaned)
        return True
    except Exception:
        if dst_path.exists():
            dst_path.unlink(missing_ok=True)
        return False
    finally:
        if tmp_jpg.exists():
            tmp_jpg.unlink(missing_ok=True)


def run_coarse_gps(manifest_path: pathlib.Path, out_path: pathlib.Path, modcache_dir: pathlib.Path) -> tuple:
    """
    Runs scripts/extract-gps.swift using a writable module cache directory.
    Returns (records_dict_by_att_id, status_str). Never exposes fine GPS.
    """
    if not EXTRACT_GPS_SWIFT.is_file():
        return {}, "script_missing"
    swift_bin = shutil.which("swift")
    if not swift_bin:
        return {}, "swift_unavailable"
    modcache_dir.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            swift_bin,
            "-module-cache-path",
            str(modcache_dir),
            str(EXTRACT_GPS_SWIFT),
            str(manifest_path),
            str(out_path),
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
        timeout=60,
    )
    if proc.returncode != 0 or not out_path.is_file():
        return {}, "swift_failed"
    try:
        rows = json.loads(out_path.read_text(encoding="utf-8"))
    except Exception:
        return {}, "invalid_gps_json"
    out = {}
    for r in rows:
        try:
            att_id = int(r["att_id"])
            lat = round(float(r["lat"]), 1)
            lon = round(float(r["lon"]), 1)
            out[att_id] = (lat, lon)
        except Exception:
            continue
    return out, "ok"


def coarse_grid_label(lat: float, lon: float) -> str:
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    return f"{abs(lat):.1f}°{ns}, {abs(lon):.1f}°{ew}"


def load_denylist(denylist_arg: str):
    path_str = denylist_arg or os.environ.get("WRAPPED_DENYLIST_FILE", "")
    if not path_str:
        return [], False
    p = pathlib.Path(path_str).expanduser()
    if not p.is_file():
        emit_error("denylist_file_not_found")
    terms = []
    for line in p.read_text(encoding="utf-8").splitlines():
        t = line.strip()
        if t and not t.startswith("#"):
            terms.append(t)
    return terms, True


def redact_text(text: str, raw_handles: list, denylist_terms: list) -> str:
    s = text or ""
    for h in raw_handles:
        if h and len(h) >= 3:
            s = re.sub(re.escape(h), "████", s, flags=re.IGNORECASE)
    s = EMAIL_RE.sub("████", s)
    s = PHONE_RE.sub("████", s)
    s = LOCAL_PATH_RE.sub("████", s)
    s = SECRET_RE.sub("████", s)
    for term in denylist_terms:
        s = re.sub(r"\b" + re.escape(term) + r"\b", "████", s, flags=re.IGNORECASE)
    return s


def is_safe_public_url(url: str, denylist_terms: list) -> bool:
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    host = parsed.hostname.lower()
    if SENSITIVE_HOST_RE.search(host):
        return False
    if SENSITIVE_QUERY_RE.search(url) or SECRET_RE.search(url) or EMAIL_RE.search(url) or PHONE_RE.search(url):
        return False
    for term in denylist_terms:
        if re.search(r"\b" + re.escape(term) + r"\b", url, flags=re.IGNORECASE):
            return False
    return True


def make_member_labels(count: int, user_labels_csv: str) -> list:
    labels = []
    if user_labels_csv:
        for part in user_labels_csv.split(","):
            clean = re.sub(r"[^A-Za-z0-9_-]", "", part.strip())[:12]
            if clean and clean not in labels:
                labels.append(clean)
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    idx = 0
    while len(labels) < max(2, count):
        cand = alphabet[idx] if idx < len(alphabet) else f"M{idx + 1}"
        idx += 1
        if cand not in labels:
            labels.append(cand)
    return labels[:max(2, count)]


def check_schema(conn: sqlite3.Connection, need_attachments: bool):
    cur = conn.cursor()
    tables = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    required_tables = {"chat", "message", "chat_message_join", "chat_handle_join", "handle"}
    if not required_tables.issubset(tables):
        emit_error("unsupported_db_schema")

    def cols(tbl):
        return {r[1] for r in cur.execute(f"PRAGMA table_info({tbl})").fetchall()}

    if not {"ROWID"}.issubset(cols("chat")):
        emit_error("unsupported_db_schema")
    msg_cols = cols("message")
    if not {"ROWID", "date"}.issubset(msg_cols):
        emit_error("unsupported_db_schema")
    if not {"chat_id", "message_id"}.issubset(cols("chat_message_join")):
        emit_error("unsupported_db_schema")
    if not {"chat_id", "handle_id"}.issubset(cols("chat_handle_join")):
        emit_error("unsupported_db_schema")
    if not {"ROWID", "id"}.issubset(cols("handle")):
        emit_error("unsupported_db_schema")

    has_attachments = {"attachment", "message_attachment_join"}.issubset(tables)
    if has_attachments:
        att_cols = cols("attachment")
        maj_cols = cols("message_attachment_join")
        if not {"ROWID", "filename", "mime_type"}.issubset(att_cols) or not {"message_id", "attachment_id"}.issubset(maj_cols):
            has_attachments = False
    if need_attachments and not has_attachments:
        emit_error("unsupported_attachment_schema")

    return msg_cols, has_attachments


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Deterministic local-first chatwrap extractor (metadata-only by default; zero identifiers printed to stdout)."
    )
    parser.add_argument("--db", default=os.path.expanduser("~/Library/Messages/chat.db"), help="Path to chat.db")
    parser.add_argument("--state", default=str(DEFAULT_STATE), help="Path to scratch/chat-selection.json")
    parser.add_argument("--out-dir", default=str(REPO_ROOT), help="Output root directory (writes data/, scratch/, optional media/)")
    parser.add_argument("--title", default="GROUP CHAT", help="Generic wrapped title (never reads chat.display_name)")
    parser.add_argument("--labels", default="", help="Comma-separated anonymized participant labels (e.g. A,B,C)")
    parser.add_argument("--denylist", default="", help="Optional path to external private denylist file")
    parser.add_argument(
        "--include-redacted-text",
        action="store_true",
        help="Opt-in Option B prep: locally pre-redact text into gitignored scratch/redacted-excerpts.json (requires --i-confirm-local-redaction).",
    )
    parser.add_argument(
        "--i-confirm-local-redaction",
        action="store_true",
        help="Explicit opt-in confirmation required with --include-redacted-text.",
    )
    parser.add_argument(
        "--export-media",
        action="store_true",
        help="Opt-in media export: extract coarse 0.1-deg GPS and export resized EXIF-stripped JPEGs into media/extracted/.",
    )
    parser.add_argument("--max-photos", type=int, default=200, help="Max exported photos when --export-media is enabled")
    args = parser.parse_args(argv)

    if args.include_redacted_text and not args.i_confirm_local_redaction:
        emit_error("redaction_opt_in_required")

    state_path = pathlib.Path(args.state)
    if not state_path.is_file():
        emit_error("selection_state_missing")
    try:
        sel = json.loads(state_path.read_text(encoding="utf-8"))
        chat_id = int(sel["chat_id"])
        year = int(sel["year"])
        if year < 2008 or year > 2100 or chat_id < 0:
            raise ValueError("out_of_range")
    except Exception:
        emit_error("selection_state_invalid")

    if not os.path.exists(args.db):
        emit_error("chat_db_not_found")

    denylist_terms, denylist_used = load_denylist(args.denylist)
    out_root = pathlib.Path(args.out_dir).resolve()
    scratch_dir = out_root / "scratch"
    data_dir = out_root / "data"
    media_dir = out_root / "media" / "extracted"
    scratch_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)

    uri = f"file:{urllib.parse.quote(os.path.abspath(args.db), safe='/')}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True)
    except sqlite3.Error:
        emit_error("chat_db_unreadable")

    try:
        msg_cols, has_attachments = check_schema(conn, need_attachments=args.export_media)
        cur = conn.cursor()

        exists_row = cur.execute("SELECT 1 FROM chat WHERE ROWID = ?", (chat_id,)).fetchone()
        if not exists_row:
            emit_error("chat_not_found")

        # Build anonymized participant mapping strictly in memory (never emitted or saved)
        handle_rows = cur.execute(
            """
            SELECT h.ROWID, h.id
            FROM chat_handle_join chj
            JOIN handle h ON h.ROWID = chj.handle_id
            WHERE chj.chat_id = ?
            ORDER BY h.ROWID ASC
            """,
            (chat_id,),
        ).fetchall()
        raw_handle_strings = [str(r[1]) for r in handle_rows if r[1]]
        distinct_handle_ids = [int(r[0]) for r in handle_rows]
        labels = make_member_labels(len(distinct_handle_ids) + 1, args.labels)
        me_label = labels[0]
        handle_map = {}
        for idx, hid in enumerate(distinct_handle_ids):
            handle_map[hid] = labels[idx + 1] if (idx + 1) < len(labels) else f"M{idx + 2}"
        member_ids = [me_label] + [handle_map[h] for h in distinct_handle_ids]
        # Ensure unique ordered member_ids
        seen_m = set()
        member_ids = [m for m in member_ids if not (m in seen_m or seen_m.add(m))]
        if len(member_ids) < 2:
            member_ids = labels[:2]

        has_is_from_me = "is_from_me" in msg_cols
        has_handle_id = "handle_id" in msg_cols
        has_assoc_type = "associated_message_type" in msg_cols
        has_thread = "thread_originator_guid" in msg_cols
        has_text = "text" in msg_cols
        has_attr_body = "attributedBody" in msg_cols

        select_parts = [
            "m.ROWID",
            "m.date",
            "m.is_from_me" if has_is_from_me else "0",
            "m.handle_id" if has_handle_id else "0",
            "m.associated_message_type" if has_assoc_type else "0",
            "m.thread_originator_guid" if has_thread else "NULL",
            "m.text" if (args.include_redacted_text and has_text) else "NULL",
            "m.attributedBody" if (args.include_redacted_text and has_attr_body) else "NULL",
        ]
        msg_rows = cur.execute(
            f"""
            SELECT {', '.join(select_parts)}
            FROM chat_message_join cmj
            JOIN message m ON m.ROWID = cmj.message_id
            WHERE cmj.chat_id = ?
            ORDER BY m.date ASC, m.ROWID ASC
            """,
            (chat_id,),
        ).fetchall()

        days_in_year = 366 if calendar.isleap(year) else 365
        daily_map = {}
        start_date = datetime.date(year, 1, 1)
        for i in range(days_in_year):
            ds = (start_date + datetime.timedelta(days=i)).isoformat()
            entry = {"date": ds, "total": 0}
            for m in member_ids:
                entry[m] = 0
            daily_map[ds] = entry

        month_counts = [0] * 12
        total_messages = 0
        total_tapbacks = 0
        total_threads = 0
        undecoded_attr_bodies = 0
        unparsed_dates = 0
        redacted_excerpts = []
        safe_links = []
        seen_urls = set()
        omitted_sensitive_links = 0
        msg_sender_by_id = {}
        msg_date_by_id = {}

        for row in msg_rows:
            msg_id, raw_dt, is_from_me, hid, assoc_type, thread_guid, text_val, attr_blob = row
            dt = apple_ns_to_dt(raw_dt)
            if dt is None:
                unparsed_dates += 1
                continue
            if dt.year != year:
                continue
            ds = dt.date().isoformat()
            mo = dt.month
            who = me_label if is_from_me else handle_map.get(int(hid or 0), member_ids[1])
            msg_sender_by_id[int(msg_id)] = who
            msg_date_by_id[int(msg_id)] = ds

            assoc_num = int(assoc_type or 0)
            if 2000 <= assoc_num <= 2007:
                total_tapbacks += 1
                continue

            total_messages += 1
            if thread_guid:
                total_threads += 1
            if ds in daily_map:
                daily_map[ds]["total"] += 1
                daily_map[ds][who] = daily_map[ds].get(who, 0) + 1
            month_counts[mo - 1] += 1

            if args.include_redacted_text:
                body_str = text_val or ""
                if not body_str and attr_blob:
                    decoded, ok = decode_attributed_body(attr_blob)
                    if ok:
                        body_str = decoded
                    else:
                        undecoded_attr_bodies += 1
                if body_str:
                    for raw_url in URL_RE.findall(body_str):
                        clean_url = raw_url.rstrip(".,;:!?)")
                        if not is_safe_public_url(clean_url, denylist_terms):
                            omitted_sensitive_links += 1
                            continue
                        if clean_url in seen_urls:
                            continue
                        seen_urls.add(clean_url)
                        dom = (urllib.parse.urlparse(clean_url).hostname or "").lower().removeprefix("www.")
                        safe_links.append({
                            "kind": "link",
                            "cat": "web",
                            "date": ds,
                            "month": ds[:7],
                            "who": who,
                            "dom": dom,
                            "url": clean_url,
                            "note": "",
                            "reacts": 0,
                            "replies": 0,
                        })
                    redacted = redact_text(body_str, raw_handle_strings, denylist_terms).strip()
                    if redacted:
                        redacted_excerpts.append({
                            "date": ds,
                            "month": mo,
                            "who": who,
                            "text": redacted[:500],
                        })

        # Attachments & optional EXIF-stripped media export + coarse 0.1-deg GPS
        exported_photos = []
        vault_files = []
        missing_attachments = 0
        unsupported_media_skipped = 0
        failed_media_exports = 0
        gps_status = "not_requested"
        world_cities_map = {}

        if has_attachments:
            att_cols = {r[1] for r in cur.execute("PRAGMA table_info(attachment)").fetchall()}
            has_total_bytes = "total_bytes" in att_cols
            att_rows = cur.execute(
                f"""
                SELECT m.ROWID, a.ROWID, a.filename, a.mime_type, {'a.total_bytes' if has_total_bytes else '0'}
                FROM chat_message_join cmj
                JOIN message m ON m.ROWID = cmj.message_id
                JOIN message_attachment_join maj ON maj.message_id = m.ROWID
                JOIN attachment a ON a.ROWID = maj.attachment_id
                WHERE cmj.chat_id = ?
                ORDER BY m.date ASC, a.ROWID ASC
                """,
                (chat_id,),
            ).fetchall()

            gps_manifest = []
            image_candidates = []
            file_seq = 0
            for msg_id, att_id, raw_fname, mime, total_bytes in att_rows:
                mid = int(msg_id)
                if mid not in msg_date_by_id:
                    continue
                ds = msg_date_by_id[mid]
                mo = int(ds[5:7])
                who = msg_sender_by_id.get(mid, me_label)
                mime_l = (mime or "").strip().lower()
                ext = pathlib.Path(raw_fname or "").suffix.lower()

                is_image = (mime_l in SUPPORTED_IMAGE_MIMES) or (ext in SUPPORTED_IMAGE_EXTS)
                if not is_image:
                    if args.export_media:
                        unsupported_media_skipped += 1
                    file_seq += 1
                    ftype = (ext.lstrip(".").upper() or (mime_l.split("/")[-1].upper() if "/" in mime_l else "FILE"))[:12]
                    safe_ext = ext if re.match(r"^\.[a-z0-9]{1,6}$", ext) else ""
                    vault_files.append({
                        "kind": "file",
                        "cat": "files",
                        "ftype": ftype,
                        "date": ds,
                        "month": ds[:7],
                        "who": who,
                        "name": f"attachment-{file_seq:04d}{safe_ext}",
                        "bytes": int(total_bytes or 0),
                        "note": "Sanitized local attachment metadata",
                        "reacts": 0,
                        "replies": 0,
                    })
                    continue

                if args.export_media:
                    if not raw_fname:
                        missing_attachments += 1
                        continue
                    src_p = pathlib.Path(os.path.expanduser(str(raw_fname)))
                    if not src_p.is_file():
                        missing_attachments += 1
                        continue
                    if len(image_candidates) >= max(1, args.max_photos):
                        continue
                    image_candidates.append((mid, int(att_id), src_p, mime_l or "image/jpeg", who, ds, mo))
                    gps_manifest.append({
                        "msg_id": mid,
                        "att_id": int(att_id),
                        "path": str(src_p),
                        "mime": mime_l or "image/jpeg",
                        "sender": who,
                        "dt": ds,
                    })

            gps_by_att = {}
            if args.export_media and gps_manifest:
                manifest_path = scratch_dir / "attachments-manifest.json"
                gps_out_path = scratch_dir / "coarse-gps.json"
                write_json_atomic(manifest_path, gps_manifest, mode=0o600)
                gps_by_att, gps_status = run_coarse_gps(manifest_path, gps_out_path, scratch_dir / "swift-modcache")

            if args.export_media:
                for idx_img, (mid, aid, src_p, mime_l, who, ds, mo) in enumerate(image_candidates, start=1):
                    rel_dst = f"media/extracted/p-{idx_img:04d}.jpg"
                    abs_dst = out_root / rel_dst
                    if not export_stripped_jpeg(src_p, abs_dst):
                        failed_media_exports += 1
                        continue
                    coords = gps_by_att.get(aid)
                    lat = coords[0] if coords else None
                    lon = coords[1] if coords else None
                    city_lbl = coarse_grid_label(lat, lon) if coords else "Unmapped"
                    if coords:
                        ckey = (lat, lon)
                        if ckey not in world_cities_map:
                            world_cities_map[ckey] = {
                                "city": city_lbl,
                                "lat": lat,
                                "lon": lon,
                                "count": 0,
                                "firstDate": ds,
                            }
                        world_cities_map[ckey]["count"] += 1
                    exported_photos.append({
                        "src": rel_dst,
                        "date": ds,
                        "month": ds[:7],
                        "who": who,
                        "city": city_lbl,
                        "lat": lat,
                        "lon": lon,
                        "caption": "",
                    })

        # Build 12 honest month-by-month entries (Jan..Dec)
        photos_by_month = {m: [] for m in range(1, 13)}
        for ph in exported_photos:
            photos_by_month[int(ph["month"][5:7])].append(ph)

        landmarks = []
        monthly_summaries = []
        for m in range(1, 13):
            mo_name = MONTH_NAMES[m - 1]
            mo_photos = photos_by_month[m]
            rep_photo = mo_photos[0] if mo_photos else None
            mo_cities = sorted({p["city"] for p in mo_photos if p["city"] and p["city"] != "Unmapped"})
            landmarks.append({
                "month": f"{year}-{m:02d}",
                "date": f"{year}-{m:02d}-15",
                "dateLabel": f"{year}.{m:02d}",
                "city": mo_cities[0] if mo_cities else "Unmapped",
                "cities": " · ".join(mo_cities[:3]),
                "title": f"{mo_name} {year}",
                "subtitle": "Local placeholder — edit locally on disk or fill after user-approved Option B review.",
                "quote": "",
                "quoteWho": "",
                "quoteDate": "",
                "photo": rep_photo["src"] if rep_photo else "",
                "msgCount": month_counts[m - 1],
                "photoDate": rep_photo["date"] if rep_photo else "",
                "photoCity": rep_photo["city"] if rep_photo else "",
                "photoWho": rep_photo["who"] if rep_photo else "",
                "photoCaption": "",
            })
            monthly_summaries.append(f"{m:02d}/{year} — {mo_name}: {month_counts[m - 1]} messages (placeholder summary).")

        clean_title = re.sub(r"[\r\n\t]+", " ", args.title.strip())[:48] or "GROUP CHAT"
        wrapped_data = {
            "meta": {
                "title": clean_title,
                "year": year,
                "closingQuote": "Local archive generated on this machine.",
                "closingAttr": "",
                "members": [{"id": m} for m in member_ids],
            },
            "totals": {
                "messages": total_messages,
                "tapbacks": total_tapbacks,
                "threads": total_threads,
                "photos": len(exported_photos),
            },
            "daily": [daily_map[k] for k in sorted(daily_map.keys())],
            "monthlySummaries": monthly_summaries,
            "dailyLocs": [],
            "worldCities": sorted(world_cities_map.values(), key=lambda x: (-x["count"], x["firstDate"])),
            "travelArcs": [],
            "landmarks": landmarks,
            "peakMoments": [],
            "principles": [],
            "photos": exported_photos,
        }

        dom_counts = {}
        for lnk in safe_links:
            d = lnk["dom"]
            if d:
                dom_counts[d] = dom_counts.get(d, 0) + 1
        top_domains = sorted(dom_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:12]
        cat_counts = {}
        if safe_links:
            cat_counts["web"] = len(safe_links)
        if vault_files:
            cat_counts["files"] = len(vault_files)

        vault_data = {
            "stats": {
                "totalLinks": len(safe_links),
                "totalFiles": len(vault_files),
                "pdfCount": sum(1 for f in vault_files if f["ftype"] == "PDF"),
                "audioCount": sum(1 for f in vault_files if f["ftype"] in {"MP3", "M4A", "WAV", "CAF", "AAC"}),
                "cadCount": sum(1 for f in vault_files if f["ftype"] in {"STL", "STEP", "OBJ"}),
                "videoCount": sum(1 for f in vault_files if f["ftype"] in {"MOV", "MP4", "M4V"}),
                "topDomains": [[d, c] for d, c in top_domains],
                "catCounts": cat_counts,
            },
            "links": safe_links,
            "files": vault_files,
        }

        files_written = []
        write_json_atomic(data_dir / "wrapped-data.json", wrapped_data, mode=0o644)
        files_written.append("data/wrapped-data.json")
        write_json_atomic(data_dir / "vault-data.json", vault_data, mode=0o644)
        files_written.append("data/vault-data.json")

        if args.include_redacted_text:
            write_json_atomic(
                scratch_dir / "redacted-excerpts.json",
                {
                    "year": year,
                    "members": member_ids,
                    "denylistApplied": denylist_used,
                    "excerpts": redacted_excerpts,
                },
                mode=0o600,
            )
            files_written.append("scratch/redacted-excerpts.json")

        partial_reasons = []
        if not args.include_redacted_text:
            partial_reasons.append("text_and_links_omitted_metadata_only_mode")
        if not args.export_media:
            partial_reasons.append("media_and_gps_not_exported")
        if not has_attachments:
            partial_reasons.append("attachment_tables_absent")
        if undecoded_attr_bodies > 0:
            partial_reasons.append("some_attributed_bodies_undecoded")
        if unparsed_dates > 0:
            partial_reasons.append("some_dates_unparsed")
        if missing_attachments > 0:
            partial_reasons.append("some_attachments_missing_on_disk")
        if unsupported_media_skipped > 0:
            partial_reasons.append("unsupported_media_types_skipped")
        if failed_media_exports > 0:
            partial_reasons.append("some_media_exports_failed_closed")
        if omitted_sensitive_links > 0:
            partial_reasons.append("sensitive_or_tokenized_links_omitted")
        if args.export_media and gps_status not in ("ok", "not_requested"):
            partial_reasons.append(f"gps_{gps_status}")

        report = {
            "mode": "redacted_text_opt_in" if args.include_redacted_text else "metadata_only",
            "mediaExport": bool(args.export_media),
            "denylistApplied": denylist_used,
            "partialCoverage": len(partial_reasons) > 0,
            "partialReasons": partial_reasons,
            "gaps": {
                "undecodedAttributedBodies": undecoded_attr_bodies,
                "unparsedDates": unparsed_dates,
                "missingAttachments": missing_attachments,
                "unsupportedMediaSkipped": unsupported_media_skipped,
                "failedMediaExports": failed_media_exports,
                "omittedSensitiveLinks": omitted_sensitive_links,
                "gpsExtractionStatus": gps_status,
            },
            "exported": {
                "exifStrippedPhotos": len(exported_photos),
                "safeLinks": len(safe_links),
                "sanitizedFiles": len(vault_files),
            },
        }
        write_json_atomic(scratch_dir / "extraction-report.json", report, mode=0o600)
        files_written.append("scratch/extraction-report.json")

        # Emit strictly opaque status to stdout (zero IDs, names, counts, dates, paths, or text)
        print(
            json.dumps(
                {
                    "status": "ok",
                    "mode": report["mode"],
                    "redactedText": bool(args.include_redacted_text),
                    "mediaExport": bool(args.export_media),
                    "coverage": "partial" if report["partialCoverage"] else "complete",
                    "filesWritten": files_written,
                }
            ),
            flush=True,
        )
    finally:
        conn.close()


if __name__ == "__main__":
    main()
