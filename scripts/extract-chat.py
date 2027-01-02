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
import bisect
import calendar
import concurrent.futures
import datetime
import glob
import hashlib
import json
import math
import os
import pathlib
import plistlib
import pwd
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import urllib.parse

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_STATE = REPO_ROOT / "scratch" / "chat-selection.json"
EXTRACT_GPS_SWIFT = REPO_ROOT / "scripts" / "extract-gps.swift"
EXPORT_MEDIA_SWIFT = REPO_ROOT / "scripts" / "export-media.swift"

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
LOCAL_PATH_RE = re.compile(r"(?:(?<![A-Za-z0-9._-])/(?:Users|home)/[^\s\"'<>]+|C:\\Users\\[^\s\"'<>]+|file://[^\s\"'<>]+)")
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


def find_ffmpeg():
    for cand in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"):
        if os.path.exists(cand):
            return cand
    return shutil.which("ffmpeg")


def export_stripped_jpeg(src_path: pathlib.Path, dst_path: pathlib.Path, max_dim: int = 1200) -> bool:
    """
    Convert/downscale a supported image attachment to JPEG and deterministically
    strip all EXIF/GPS/XMP/COM metadata segments.
    - Prefers pure-CPU ffmpeg when available (avoids macOS sips Metal/IOSurface
      silent-black output inside sandboxed terminals on iPhone HEIC/JPEG photos).
    - Falls back cleanly to macOS /usr/bin/sips (with direct EXIF-strip fallback
      for JPEGs if sips produces a suspiciously tiny all-black output).
    Fails closed (returns False and deletes temp outputs) on any error.
    """
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_full = dst_path.with_suffix(".ff.full.tmp.jpg")
    tmp_jpg = dst_path.with_suffix(".conv.tmp.jpg")
    ext = src_path.suffix.lower()

    try:
        ffmpeg_bin = find_ffmpeg()
        if ffmpeg_bin:
            scale_expr = f"scale='min({max_dim},iw)':'min({max_dim},ih)':force_original_aspect_ratio=decrease"
            if ext in (".heic", ".heif"):
                # Two-step decode avoids filtergraph conflict with FFmpeg's internal HEIC tile-grid stitcher.
                r1 = subprocess.run(
                    [ffmpeg_bin, "-y", "-loglevel", "error", "-i", str(src_path), "-frames:v", "1", "-update", "1", "-q:v", "2", "-map_metadata", "-1", str(tmp_full)],
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=25,
                )
                if r1.returncode == 0 and tmp_full.is_file() and tmp_full.stat().st_size > 200:
                    r2 = subprocess.run(
                        [ffmpeg_bin, "-y", "-loglevel", "error", "-i", str(tmp_full), "-frames:v", "1", "-update", "1", "-vf", scale_expr, "-q:v", "3", "-map_metadata", "-1", str(tmp_jpg)],
                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=20,
                    )
                    if r2.returncode == 0 and tmp_jpg.is_file() and tmp_jpg.stat().st_size > 200:
                        cleaned = strip_jpeg_metadata(tmp_jpg.read_bytes())
                        dst_path.write_bytes(cleaned)
                        return True
            else:
                r = subprocess.run(
                    [ffmpeg_bin, "-y", "-loglevel", "error", "-i", str(src_path), "-frames:v", "1", "-update", "1", "-vf", scale_expr, "-q:v", "3", "-map_metadata", "-1", str(tmp_jpg)],
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=20,
                )
                if r.returncode == 0 and tmp_jpg.is_file() and tmp_jpg.stat().st_size > 200:
                    cleaned = strip_jpeg_metadata(tmp_jpg.read_bytes())
                    dst_path.write_bytes(cleaned)
                    return True

        # Fallback: macOS /usr/bin/sips
        sips_bin = "/usr/bin/sips"
        if not os.path.exists(sips_bin):
            return False
        dim_proc = subprocess.run(
            [sips_bin, "-g", "pixelWidth", "-g", "pixelHeight", str(src_path)],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=False, timeout=15,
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
            cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=20,
        )
        if conv.returncode != 0 or not tmp_jpg.is_file():
            return False

        raw_out = tmp_jpg.read_bytes()
        # Guard against silent all-black sips output on camera JPEGs inside restricted sandboxes
        if ext in (".jpg", ".jpeg") and src_path.stat().st_size > 100_000 and len(raw_out) < 28_000:
            raw_out = src_path.read_bytes()

        cleaned = strip_jpeg_metadata(raw_out)
        dst_path.write_bytes(cleaned)
        return True
    except Exception:
        if dst_path.exists():
            dst_path.unlink(missing_ok=True)
        return False
    finally:
        for tp in (tmp_full, tmp_jpg):
            if tp.exists():
                tp.unlink(missing_ok=True)


def ensure_compiled_swift_bin(swift_src: pathlib.Path, bin_name: str, modcache_dir: pathlib.Path):
    """Compile a Swift helper once into scratch/<bin_name> for fast (~20ms) subsequent runs."""
    swiftc_bin = shutil.which("swiftc")
    if not swiftc_bin or not swift_src.is_file():
        return None
    cache_dir = REPO_ROOT / "scratch"
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        cache_dir = modcache_dir.parent
        cache_dir.mkdir(parents=True, exist_ok=True)
    bin_path = cache_dir / bin_name
    try:
        src_mtime = swift_src.stat().st_mtime
        if bin_path.is_file() and os.access(str(bin_path), os.X_OK) and bin_path.stat().st_mtime >= src_mtime:
            return bin_path
    except OSError:
        pass

    tmp_bin = cache_dir / f"{bin_name}.{os.getpid()}.tmp"
    modcache_dir.mkdir(parents=True, exist_ok=True)
    try:
        res = subprocess.run(
            [
                swiftc_bin,
                "-Onone",
                "-module-cache-path",
                str(modcache_dir),
                str(swift_src),
                "-o",
                str(tmp_bin),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=60,
        )
        if res.returncode == 0 and tmp_bin.is_file():
            os.chmod(tmp_bin, 0o700)
            os.replace(tmp_bin, bin_path)
            return bin_path
    except Exception:
        pass
    finally:
        if tmp_bin.exists():
            tmp_bin.unlink(missing_ok=True)
    return None


def ensure_compiled_gps_bin(modcache_dir: pathlib.Path):
    """Compile scripts/extract-gps.swift once into a cached binary for fast (~20ms) subsequent runs."""
    return ensure_compiled_swift_bin(EXTRACT_GPS_SWIFT, "extract-gps-bin", modcache_dir)


def media_cache_key(src_path: pathlib.Path, max_dim: int) -> str:
    try:
        st = src_path.stat()
        raw = f"{os.path.abspath(str(src_path))}|{st.st_size}|{st.st_mtime_ns}|{max_dim}"
    except OSError:
        raw = f"{src_path}|{max_dim}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def copy_or_link_file(src: pathlib.Path, dst: pathlib.Path) -> bool:
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists():
            dst.unlink()
        try:
            os.link(str(src), str(dst))
        except OSError:
            shutil.copy2(str(src), str(dst))
        return dst.is_file() and dst.stat().st_size > 200
    except OSError:
        return False


def export_media_batch_fast(
    jobs: list,
    scratch_dir: pathlib.Path,
    modcache_dir: pathlib.Path,
    max_dim: int = 1200,
    progress_cb=None,
) -> list:
    """
    Fast batch media exporter:
    1. Checks persistent scratch/media-cache/ (keyed by src path+size+mtime+maxDim)
       for instant (<0.1ms) hard-link reuse on re-runs.
    2. Exports cache misses in ONE concurrent macOS ImageIO Swift worker process
       (scripts/export-media.swift) with deterministic APP1..APP15/COM stripping.
    3. Fails closed / falls back per-image to ffmpeg/sips export_stripped_jpeg()
       for any item Swift couldn't decode (or if Swift is unavailable).
    """
    total = len(jobs)
    results = [False] * total
    if not total:
        return results

    cache_dir = REPO_ROOT / "scratch" / "media-cache"
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        cache_dir = scratch_dir / "media-cache"
        cache_dir.mkdir(parents=True, exist_ok=True)

    misses = []
    cache_paths = {}
    done_count = 0

    for pos, src_p, abs_dst in jobs:
        ckey = media_cache_key(src_p, max_dim)
        cpath = cache_dir / f"{ckey}.jpg"
        cache_paths[pos] = cpath
        if cpath.is_file() and cpath.stat().st_size > 400 and copy_or_link_file(cpath, abs_dst):
            results[pos] = True
            done_count += 1
        else:
            misses.append((pos, src_p, abs_dst))

    if done_count and progress_cb:
        progress_cb(done_count, total)

    if not misses:
        return results

    # Try single-process concurrent Swift ImageIO batch worker for all misses
    remaining = misses
    swift_bin = ensure_compiled_swift_bin(EXPORT_MEDIA_SWIFT, "export-media-bin", modcache_dir)
    if swift_bin is not None:
        jobs_json = scratch_dir / f"export-jobs-{os.getpid()}.json"
        res_json = scratch_dir / f"export-results-{os.getpid()}.json"
        try:
            payload = [
                {"idx": pos, "src": str(src_p), "dst": str(cache_paths[pos]), "maxDim": max_dim}
                for pos, src_p, _ in misses
            ]
            write_json_atomic(jobs_json, payload, mode=0o600)
            proc = subprocess.run(
                [str(swift_bin), str(jobs_json), str(res_json)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
                timeout=max(60, len(misses) * 2),
            )
            if proc.returncode == 0 and res_json.is_file():
                swift_out = json.loads(res_json.read_text(encoding="utf-8"))
                ok_map = {int(r["idx"]): bool(r.get("ok")) for r in swift_out if isinstance(r, dict) and "idx" in r}
                still_missing = []
                for pos, src_p, abs_dst in misses:
                    cpath = cache_paths[pos]
                    # Verify non-tiny output and copy/link to target
                    if ok_map.get(pos) and cpath.is_file() and cpath.stat().st_size > 400:
                        if copy_or_link_file(cpath, abs_dst):
                            results[pos] = True
                            done_count += 1
                            continue
                    still_missing.append((pos, src_p, abs_dst))
                remaining = still_missing
                if progress_cb:
                    progress_cb(done_count, total)
        except Exception:
            remaining = misses
        finally:
            jobs_json.unlink(missing_ok=True)
            res_json.unlink(missing_ok=True)

    # Fallback: per-image ffmpeg/sips exporter for any remaining items
    if remaining:
        max_workers = max(1, min(6, os.cpu_count() or 2))

        def _export_one(item):
            pos, src_p, abs_dst = item
            cpath = cache_paths[pos]
            ok = export_stripped_jpeg(src_p, cpath, max_dim=max_dim)
            if ok and copy_or_link_file(cpath, abs_dst):
                return pos, True
            return pos, export_stripped_jpeg(src_p, abs_dst, max_dim=max_dim)

        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
            for pos, ok in pool.map(_export_one, remaining):
                results[pos] = ok
                done_count += 1
                if progress_cb and (done_count % 4 == 0 or done_count == total):
                    progress_cb(done_count, total)

    return results


COMMON_CAP_STOP = {
    "The", "This", "That", "There", "Their", "They", "Then", "Than", "These", "Those",
    "What", "When", "Where", "Which", "While", "Who", "Why", "How", "Just", "Like",
    "Yeah", "Yes", "Yep", "Nope", "Wait", "Well", "Also", "Still", "Even", "Really",
    "Very", "Good", "Great", "Nice", "Sure", "Okay", "Haha", "Lmao", "Lmfao", "Omg",
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
    "January", "February", "March", "April", "May", "June", "July", "August",
    "September", "October", "November", "December", "Today", "Tomorrow", "Yesterday",
    "Tonight", "Morning", "Night", "Happy", "Thanks", "Thank", "Sorry", "Please",
    "Maybe", "Actually", "Literally", "Honestly", "Probably", "Definitely", "Think",
    "Know", "Need", "Want", "Have", "Will", "Would", "Could", "Should", "Might",
    "From", "With", "About", "After", "Before", "Into", "Over", "Under", "Back",
    "Here", "Some", "More", "Most", "Much", "Many", "Very", "Only", "Just", "Been",
    "Being", "Going", "Gonna", "Gotta", "Dont", "Cant", "Wont", "Didnt", "Doesnt",
}
PROPER_NOUN_RE = re.compile(r"\b([A-Z][a-zA-Z0-9&'-]{2,}(?:\s+[A-Z][a-zA-Z0-9&'-]{2,}){0,2})\b")


def extract_proper_noun_candidates(excerpts: list, exclude_words: set, limit: int = 35) -> list:
    """
    Deterministically surface frequent capitalized words/phrases across redacted
    excerpts so Option B agents can spot employers/workplaces to redact with ████
    in one glance instead of scanning tens of thousands of rows.
    """
    counts = {}
    excl_l = {w.lower() for w in exclude_words if w}
    for ex in excerpts:
        txt = ex.get("text") or ""
        if not txt or "http" in txt.lower():
            continue
        for m in PROPER_NOUN_RE.finditer(txt):
            # Skip position 0 of sentence unless multi-word or all-caps-like
            phrase = m.group(1).strip()
            if m.start() == 0 and " " not in phrase and not any(c.isupper() for c in phrase[1:]):
                continue
            if phrase in COMMON_CAP_STOP or phrase.lower() in excl_l:
                continue
            if "█" in phrase:
                continue
            counts[phrase] = counts.get(phrase, 0) + 1
    ranked = sorted(
        [(term, cnt) for term, cnt in counts.items() if cnt >= 3],
        key=lambda kv: (-kv[1], kv[0]),
    )
    return [{"term": term, "count": cnt} for term, cnt in ranked[:limit]]


GENERIC_QUOTE_RE = re.compile(
    r"^(?:ok(?:ay)?|k+|yep|yup|yeah+|yea|nah|nope|lol+|lmao+|haha+|sounds good|for sure|"
    r"bet|word|nice|cool|true|facts|same|omg|wait|what|idk|ty|thx|thanks|thank you|"
    r"np|no problem|omw|on my way|here|coming|see you|see u|good morning|gm|gn|good night|"
    r"happy birthday|congrats|love you|miss you)[\s!?.~]*$",
    re.I,
)


def rank_balanced_quotes(
    quotable: list,
    member_ids: list,
    limit: int = 150,
    per_member_cap: int = 0,
) -> tuple:
    """
    Balance message volume, tapback asymmetry, and standalone quote quality across speakers:
    - Normalizes reactions relative to each speaker's own tapback rate so asymmetric tapbacking
      in a DM or group chat never lets one person monopolize all top quotes.
    - Combines normalized reactions + replies + standalone lexical substance (sweet-spot length,
      unique non-trivial words, penalizing bare logistics/acknowledgments).
    - Interleaves speakers with sublinear sqrt(volume) quotas (with a ~40% floor per active
      member in 2-person DMs) so higher-volume voices still contribute where they have deeper
      material while every active member is strongly represented.
    Returns (balanced_list, by_member_dict).
    """
    if not quotable:
        return [], {m: [] for m in member_ids}

    vol_by = {}
    reacts_by = {}
    for x in quotable:
        w = x.get("who") or ""
        vol_by[w] = vol_by.get(w, 0) + 1
        reacts_by[w] = reacts_by.get(w, 0) + int(x.get("reacts", 0))

    avg_react_rate = (sum(reacts_by.values()) / max(1, sum(vol_by.values())))

    def quality_score(x: dict) -> float:
        txt = (x.get("text") or "").strip()
        if not txt or GENERIC_QUOTE_RE.match(txt):
            return -10.0
        w = x.get("who") or ""
        r = int(x.get("reacts", 0))
        rep = int(x.get("replies", 0))
        # Within-speaker normalized reaction boost: if a speaker rarely gets tapbacks,
        # each tapback they DO receive carries extra weight (clamped to [0.6, 2.5]).
        sp_rate = (reacts_by.get(w, 0) + 0.5) / (vol_by.get(w, 0) + 15.0)
        norm_mult = max(0.6, min(2.5, (avg_react_rate + 0.02) / (sp_rate + 0.02)))
        react_pts = (r * 3.2 * norm_mult) if r > 0 else 0.0
        reply_pts = min(6.0, rep * 1.4)

        n_chars = len(txt)
        words = [tok for tok in re.findall(r"[a-zA-Z0-9']+", txt.lower()) if len(tok) >= 3]
        uniq_words = len(set(words))
        # Reward complete, readable thoughts (32-210 chars, >=5 distinct content words)
        len_pts = 0.0
        if 36 <= n_chars <= 210:
            len_pts = 2.4
        elif 24 <= n_chars < 36 or 210 < n_chars <= 260:
            len_pts = 1.1
        elif n_chars < 20 and r == 0:
            len_pts = -1.5
        lex_pts = min(2.5, uniq_words * 0.25)
        # Penalize pure URLs/numbers/logistics
        if txt.endswith("?") and r == 0 and n_chars < 45:
            len_pts -= 0.8
        return react_pts + reply_pts + len_pts + lex_pts

    by_member_all = {}
    for x in quotable:
        w = x.get("who") or ""
        by_member_all.setdefault(w, []).append((quality_score(x), x))

    by_member_sorted = {}
    for w, pairs in by_member_all.items():
        pairs.sort(key=lambda kv: (-kv[0], -int(kv[1].get("reacts", 0)), -len(kv[1].get("text", ""))))
        seen_txt = set()
        dedup = []
        for sc, item in pairs:
            if sc < -5.0:
                continue
            norm = re.sub(r"\s+", " ", (item.get("text") or "").strip().lower())
            if not norm or norm in seen_txt:
                continue
            seen_txt.add(norm)
            dedup.append(item)
        by_member_sorted[w] = dedup

    active_members = [m for m in member_ids if by_member_sorted.get(m)]
    for w in by_member_sorted:
        if w not in active_members and by_member_sorted[w]:
            active_members.append(w)

    if not active_members:
        return [], {m: [] for m in member_ids}

    # Sublinear sqrt(volume) weights so quieter/less-tapbacked speakers get genuine representation
    # without forcing a 5-message lurker to match a 500-message speaker.
    raw_weights = {m: math.sqrt(max(1, vol_by.get(m, 1))) for m in active_members}
    w_sum = sum(raw_weights.values()) or 1.0
    quotas = {}
    if len(active_members) == 2:
        # In 2-person DMs, keep the split within [40%, 60%] whenever both have material
        for m in active_members:
            share = max(0.40, min(0.60, raw_weights[m] / w_sum))
            quotas[m] = max(1, int(round(limit * share)))
    else:
        for m in active_members:
            quotas[m] = max(2, int(round(limit * (raw_weights[m] / w_sum))))

    # Weighted round-robin interleaving so the top slice (e.g. top 60) is ALSO balanced
    out = []
    idx_by = {m: 0 for m in active_members}
    taken_by = {m: 0 for m in active_members}
    order = sorted(active_members, key=lambda m: (-raw_weights[m], m))
    while len(out) < limit:
        progressed = False
        for m in order:
            if len(out) >= limit:
                break
            if taken_by[m] >= quotas[m]:
                continue
            lst = by_member_sorted.get(m) or []
            if idx_by[m] < len(lst):
                out.append(lst[idx_by[m]])
                idx_by[m] += 1
                taken_by[m] += 1
                progressed = True
        if not progressed:
            # Fill any remaining slots from whichever speakers still have unpicked quotes
            filled = False
            for m in order:
                if len(out) >= limit:
                    break
                lst = by_member_sorted.get(m) or []
                if idx_by[m] < len(lst):
                    out.append(lst[idx_by[m]])
                    idx_by[m] += 1
                    taken_by[m] += 1
                    filled = True
            if not filled:
                break

    cap = per_member_cap if per_member_cap > 0 else max(12, limit // max(1, len(active_members)))
    by_member_out = {m: (by_member_sorted.get(m) or [])[:cap] for m in active_members}
    return out, by_member_out


def build_analysis_brief(
    *,
    year: int,
    member_ids: list,
    totals: dict,
    world_cities: list,
    top_domains: list,
    daily_map: dict,
    month_counts: list,
    clean_excerpts: list,
    top_reacted_quotes: list,
    quotes_by_member: dict,
    monthly_top_quotes: dict,
    peak_bursts: list,
    photo_context: list,
) -> dict:
    """
    Compact (~35-55 KB) high-signal Option B synthesis brief so any coding agent
    gets balanced 12-month coverage, top quotes, chaos bursts, photo context, and
    redaction candidates in ONE single file read instead of slicing multi-MB logs.
    """
    # Compute per-month member message counts and peak days
    mo_member = {m: {mid: 0 for mid in member_ids} for m in range(1, 13)}
    mo_peak_day = {}
    for ds, row in daily_map.items():
        mo_i = int(ds[5:7])
        tot = int(row.get("total", 0))
        if mo_i not in mo_peak_day or tot > mo_peak_day[mo_i]["msgs"]:
            mo_peak_day[mo_i] = {"date": ds, "msgs": tot}
        for mid in member_ids:
            mo_member[mo_i][mid] += int(row.get(mid, 0))

    photos_by_mo = {m: [] for m in range(1, 13)}
    for pc in photo_context:
        mo_s = str(pc.get("month") or "")
        if len(mo_s) == 7 and mo_s[5:7].isdigit():
            photos_by_mo[int(mo_s[5:7])].append(pc)

    months_brief = []
    for m in range(1, 13):
        mo_key = f"{m:02d}"
        mo_photos = sorted(
            photos_by_mo[m],
            key=lambda p: (-(int(p.get("reacts", 0)) * 3 + (2 if p.get("sameMsgText") else 0) + (1 if p.get("nearby") else 0)), p.get("date", "")),
        )
        city_cnt = {}
        for p in photos_by_mo[m]:
            c = p.get("city")
            if c and c != "Unmapped":
                city_cnt[c] = city_cnt.get(c, 0) + 1
        top_mo_cities = [c for c, _ in sorted(city_cnt.items(), key=lambda kv: (-kv[1], kv[0]))[:3]]

        months_brief.append({
            "month": f"{year}-{mo_key}",
            "name": MONTH_NAMES[m - 1],
            "msgCount": month_counts[m - 1],
            "peakDay": mo_peak_day.get(m, {"date": f"{year}-{mo_key}-15", "msgs": 0}),
            "topCities": top_mo_cities,
            "memberCounts": mo_member[m],
            "topQuotes": [
                {
                    "qid": f"m{m}_{qi}",
                    "date": q.get("date", ""),
                    "time": q.get("time", ""),
                    "who": q.get("who", ""),
                    "reacts": q.get("reacts", 0),
                    "replies": q.get("replies", 0),
                    "text": (q.get("text") or "")[:165],
                }
                for qi, q in enumerate((monthly_top_quotes.get(mo_key) or [])[:8])
            ],
            "topPhotoContexts": [
                {
                    "src": p.get("src", ""),
                    "date": p.get("date", ""),
                    "who": p.get("who", ""),
                    "city": p.get("city", ""),
                    "reacts": p.get("reacts", 0),
                    "sameMsgText": (p.get("sameMsgText") or "")[:120],
                    "nearby": [(nb or "")[:110] for nb in (p.get("nearby") or [])[:2]],
                }
                for p in mo_photos[:3]
            ],
        })

    # Deduplicate global top quotes (with compact qid references) and trim bursts compactly
    seen_q = set()
    global_quotes = []
    for q in top_reacted_quotes:
        norm = re.sub(r"\s+", " ", (q.get("text") or "").strip().lower())
        if not norm or norm in seen_q:
            continue
        seen_q.add(norm)
        global_quotes.append({
            "qid": f"g{len(global_quotes)}",
            "date": q.get("date", ""),
            "time": q.get("time", ""),
            "who": q.get("who", ""),
            "reacts": q.get("reacts", 0),
            "replies": q.get("replies", 0),
            "text": (q.get("text") or "")[:200],
        })
        if len(global_quotes) >= 36:
            break

    compact_bursts = []
    for bi, b in enumerate(peak_bursts[:12]):
        lines = b.get("lines") or []
        compact_bursts.append({
            "burstId": bi,
            "kind": b.get("kind", "highlight"),
            "date": b.get("date", ""),
            "month": str(b.get("date", ""))[:7],
            "stat": b.get("stat", ""),
            "lineCount": len(lines),
            "lines": [
                {
                    "who": ln.get("who", ""),
                    "time": ln.get("time", ""),
                    "text": (ln.get("text") or "")[:155],
                    "react": ln.get("react", ""),
                }
                for ln in lines[:12]
            ],
        })

    excl = set(member_ids) | {c.get("city", "") for c in world_cities}
    proper_nouns = extract_proper_noun_candidates(clean_excerpts, excl, limit=25)

    compact_by_member = {}
    for mi, (m, lst) in enumerate((quotes_by_member or {}).items()):
        compact_by_member[m] = [
            {
                "qid": f"u{mi}_{qi}",
                "date": q.get("date", ""),
                "time": q.get("time", ""),
                "who": q.get("who", m),
                "reacts": q.get("reacts", 0),
                "replies": q.get("replies", 0),
                "text": (q.get("text") or "")[:200],
            }
            for qi, q in enumerate((lst or [])[:10])
        ]

    return {
        "schema": "analysis-brief-v2",
        "year": year,
        "members": member_ids,
        "totals": totals,
        "topCities": [{"city": c["city"], "count": c["count"]} for c in world_cities[:10]],
        "topVaultDomains": [{"dom": d, "count": cnt} for d, cnt in top_domains[:8]],
        "months": months_brief,
        "globalTopQuotes": global_quotes,
        "quotesByMember": compact_by_member,
        "peakBursts": compact_bursts,
        "properNounCandidates": proper_nouns,
    }


def run_coarse_gps(manifest_path: pathlib.Path, out_path: pathlib.Path, modcache_dir: pathlib.Path) -> tuple:
    """
    Runs scripts/extract-gps.swift (preferring a cached compiled binary, falling back to swift)
    using a writable module cache directory.
    Returns (records_dict_by_att_id, status_str). Never exposes fine GPS.
    """
    if not EXTRACT_GPS_SWIFT.is_file():
        return {}, "script_missing"
    cached_bin = ensure_compiled_gps_bin(modcache_dir)
    if cached_bin is not None:
        cmd = [str(cached_bin), str(manifest_path), str(out_path)]
    else:
        swift_bin = shutil.which("swift")
        if not swift_bin:
            return {}, "swift_unavailable"
        modcache_dir.mkdir(parents=True, exist_ok=True)
        cmd = [
            swift_bin,
            "-module-cache-path",
            str(modcache_dir),
            str(EXTRACT_GPS_SWIFT),
            str(manifest_path),
            str(out_path),
        ]
    proc = subprocess.run(
        cmd,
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


COARSE_METROS = [
    ("New York City", 40.7, -74.0), ("San Francisco", 37.8, -122.4), ("Los Angeles", 34.1, -118.2),
    ("Chicago", 41.9, -87.6), ("Miami", 25.8, -80.2), ("Austin", 30.3, -97.7),
    ("Seattle", 47.6, -122.3), ("Boston", 42.4, -71.1), ("Washington DC", 38.9, -77.0),
    ("Philadelphia", 40.0, -75.2), ("New Orleans", 30.0, -90.1), ("Denver", 39.7, -105.0),
    ("Nashville", 36.2, -86.8), ("Portland", 45.5, -122.7), ("Atlanta", 33.7, -84.4),
    ("Dallas", 32.8, -96.8), ("Houston", 29.8, -95.4), ("San Diego", 32.7, -117.2),
    ("Las Vegas", 36.2, -115.1), ("Phoenix", 33.4, -112.1), ("Minneapolis", 45.0, -93.3),
    ("Detroit", 42.3, -83.0), ("Honolulu", 21.3, -157.9), ("Anchorage", 61.2, -149.9),
    ("Toronto", 43.7, -79.4), ("Montreal", 45.5, -73.6), ("Vancouver", 49.3, -123.1),
    ("Mexico City", 19.4, -99.1), ("Cancun", 21.2, -86.8), ("Tulum", 20.2, -87.5),
    ("Cabo San Lucas", 22.9, -109.9), ("San Jose del Cabo", 23.1, -109.7),
    ("Puerto Vallarta", 20.7, -105.2), ("Oaxaca", 17.1, -96.7),
    ("Guadalajara", 20.7, -103.3), ("Palm Springs", 33.8, -116.5), ("Lake Tahoe", 39.1, -120.0),
    ("Aspen", 39.2, -106.8), ("Park City", 40.6, -111.5), ("Charleston", 32.8, -79.9),
    ("Key West", 24.6, -81.8), ("Nassau", 25.1, -77.3), ("Punta Cana", 18.6, -68.4),
    ("Quito", -0.2, -78.5), ("Bogota", 4.7, -74.1), ("Medellin", 6.2, -75.6),
    ("Lima", -12.0, -77.0), ("Sao Paulo", -23.6, -46.6), ("Rio de Janeiro", -22.9, -43.2),
    ("Buenos Aires", -34.6, -58.4), ("Santiago", -33.4, -70.7), ("San Juan", 18.5, -66.1),
    ("London", 51.5, -0.1), ("Paris", 48.9, 2.4), ("Nice", 43.7, 7.3), ("Amsterdam", 52.4, 4.9),
    ("Berlin", 52.5, 13.4), ("Munich", 48.1, 11.6), ("Barcelona", 41.4, 2.2),
    ("Madrid", 40.4, -3.7), ("Ibiza", 38.9, 1.4), ("Mallorca", 39.6, 2.6),
    ("Lisbon", 38.7, -9.1), ("Porto", 41.2, -8.6),
    ("Rome", 41.9, 12.5), ("Milan", 45.5, 9.2), ("Florence", 43.8, 11.3),
    ("Venice", 45.4, 12.3), ("Amalfi", 40.6, 14.6), ("Zurich", 47.4, 8.5), ("Geneva", 46.2, 6.1),
    ("Vienna", 48.2, 16.4), ("Prague", 50.1, 14.4), ("Copenhagen", 55.7, 12.6),
    ("Stockholm", 59.3, 18.1), ("Oslo", 59.9, 10.8), ("Dublin", 53.3, -6.3), ("Edinburgh", 56.0, -3.2),
    ("Athens", 38.0, 23.7), ("Santorini", 36.4, 25.4), ("Mykonos", 37.4, 25.3),
    ("Istanbul", 41.0, 29.0), ("Brussels", 50.8, 4.4),
    ("Warsaw", 52.2, 21.0), ("Budapest", 47.5, 19.0), ("Reykjavik", 64.1, -21.9),
    ("Tokyo", 35.7, 139.7), ("Kyoto", 35.0, 135.8), ("Osaka", 34.7, 135.5), ("Sapporo", 43.1, 141.4),
    ("Fukuoka", 33.6, 130.4), ("Okinawa", 26.2, 127.7), ("Seoul", 37.6, 127.0), ("Busan", 35.2, 129.1),
    ("Jeju", 33.5, 126.5), ("Taipei", 25.0, 121.6), ("Taichung", 24.1, 120.7), ("Kaohsiung", 22.6, 120.3),
    ("Hong Kong", 22.3, 114.2), ("Singapore", 1.4, 103.8), ("Kuala Lumpur", 3.1, 101.7),
    ("Bangkok", 13.8, 100.5), ("Chiang Mai", 18.8, 99.0), ("Phuket", 7.9, 98.4),
    ("Ho Chi Minh City", 10.8, 106.7), ("Hanoi", 21.0, 105.8), ("Manila", 14.6, 121.0),
    ("Bali", -8.4, 115.2), ("Jakarta", -6.2, 106.8),
    ("Shanghai", 31.2, 121.5), ("Beijing", 39.9, 116.4), ("Mumbai", 19.1, 72.9),
    ("New Delhi", 28.6, 77.2), ("Bengaluru", 13.0, 77.6), ("Dubai", 25.2, 55.3),
    ("Tel Aviv", 32.1, 34.8), ("Cairo", 30.0, 31.2), ("Cape Town", -33.9, 18.4),
    ("Lagos", 6.5, 3.4), ("Nairobi", -1.3, 36.8), ("Marrakech", 31.6, -8.0),
    ("Sydney", -33.9, 151.2), ("Melbourne", -37.8, 145.0), ("Auckland", -36.8, 174.8),
]

COARSE_REGIONS = [
    ("Taiwan", 23.7, 121.0, 2.0, 1.5),
    ("Japan", 36.2, 138.2, 5.0, 6.0),
    ("South Korea", 36.0, 127.8, 2.6, 2.2),
    ("Hawaii", 20.8, -156.6, 2.5, 3.5),
    ("California", 36.8, -119.5, 4.5, 4.5),
    ("New York", 42.5, -75.5, 2.5, 3.5),
    ("Florida", 27.8, -81.5, 3.2, 2.8),
    ("Colorado", 39.0, -105.5, 2.2, 3.0),
    ("Texas", 31.2, -99.0, 4.5, 5.5),
    ("Mexico", 21.0, -101.0, 6.0, 8.0),
    ("UK", 54.0, -2.5, 4.5, 4.5),
    ("France", 46.6, 2.5, 4.5, 5.5),
    ("Italy", 42.5, 12.5, 4.8, 4.5),
    ("Spain", 40.4, -3.7, 4.2, 5.5),
    ("Portugal", 39.6, -8.0, 2.8, 2.0),
    ("Germany", 51.2, 10.4, 3.8, 4.5),
    ("Switzerland", 46.8, 8.2, 1.4, 2.4),
    ("Greece", 38.5, 23.5, 3.5, 4.5),
]


def coarse_grid_label(lat: float, lon: float) -> str:
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    return f"{abs(lat):.1f}°{ns}, {abs(lon):.1f}°{ew}"


def coarse_place_label(lat: float, lon: float) -> str:
    """Offline nearest-metro (~65 km) then coarse region match for 0.1-deg coordinates; falls back honestly to grid cell."""
    best_name = None
    best_dist = 999.0
    for name, mlat, mlon in COARSE_METROS:
        dlat = abs(lat - mlat)
        dlon = abs(lon - mlon)
        if dlat <= 0.55 and dlon <= 0.7:
            dist = (dlat * dlat + dlon * dlon) ** 0.5
            if dist < best_dist:
                best_dist = dist
                best_name = name
    if best_name:
        return best_name
    for rname, rlat, rlon, max_dlat, max_dlon in COARSE_REGIONS:
        if abs(lat - rlat) <= max_dlat and abs(lon - rlon) <= max_dlon:
            return rname
    return coarse_grid_label(lat, lon)


def classify_link_cat(dom: str) -> str:
    d = (dom or "").lower()
    if any(k in d for k in ("spotify", "soundcloud", "bandcamp", "apple.com", "ra.co", "nts.live", "mixcloud", "discogs")):
        return "music"
    if any(k in d for k in ("partiful", "lu.ma", "luma.com", "eventbrite", "dice.fm", "resy", "opentable", "maps.", "airbnb", "flight", "hotel")):
        return "events"
    if any(k in d for k in ("youtube", "youtu.be", "instagram", "tiktok", "x.com", "twitter.com", "reddit", "vimeo", "twitch")):
        return "social"
    if any(k in d for k in ("github", "npmjs", "vercel", "railway", "huggingface", "arxiv", "ycombinator", "stackoverflow", "developer.", "docs.")):
        return "tech"
    return "web"


IGNORED_SYSTEM_ATT_EXTS = {
    ".pluginpayloadattachment", ".plist", ".ichat", ".watchface", ".vcf",
}


def classify_vault_file(ext: str, mime_l: str):
    """Map genuine user-shared non-photo attachments to (ftype, manifest_kind). Returns (None, None) for system caches."""
    if ext in IGNORED_SYSTEM_ATT_EXTS or "pluginpayload" in mime_l:
        return None, None
    if ext == ".gif" or mime_l == "image/gif":
        return "GIF", "gif"
    if ext in {".mov", ".mp4", ".m4v", ".webm"} or mime_l.startswith("video/"):
        return "VIDEO", "video"
    if ext == ".caf":
        return "VOICE", "audio"
    if ext in {".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac"} or mime_l.startswith("audio/"):
        return "AUDIO", "audio"
    if ext == ".pdf" or mime_l == "application/pdf":
        return "PDF", "pdf"
    if ext in {".stl", ".step", ".obj"}:
        return "3D CAD", ("stl" if ext == ".stl" else None)
    if ext in {".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".csv", ".txt", ".md", ".zip", ".pages", ".numbers", ".key"}:
        return "DOC", None
    return None, None


def extract_lplink_preview_bytes(raw: bytes):
    """Best-effort local extraction of Apple LPLinkMetadata title/summary/siteName/url from bplist00 bytes."""
    try:
        if not raw or not isinstance(raw, (bytes, bytearray)) or not bytes(raw).startswith(b"bplist00"):
            return None
        pl = plistlib.loads(bytes(raw))
        objs = pl.get("$objects") if isinstance(pl, dict) else None
        if not isinstance(objs, list):
            return None
        title = ""
        summary = ""
        site_name = ""
        url = ""

        def deref(v):
            if hasattr(v, "data"):
                idx = int(v.data)
                if 0 <= idx < len(objs):
                    return objs[idx]
            return v

        for o in objs:
            if not isinstance(o, dict):
                continue
            for k, v in o.items():
                val = deref(v)
                kl = str(k).lower()
                if isinstance(val, str):
                    s = val.strip()
                    if not s or s.startswith("$"):
                        continue
                    if kl == "title" and not title:
                        title = s[:180]
                    elif kl in ("summary", "subtitle") and not summary:
                        summary = s[:240]
                    elif kl == "sitename" and not site_name:
                        site_name = s[:60]
                    elif kl in ("ns.relative", "url", "originalurl") and s.startswith(("http://", "https://")) and not url:
                        url = s
                elif isinstance(val, dict) and kl in ("originalurl", "url") and not url:
                    rel = deref(val.get("NS.relative"))
                    if isinstance(rel, str) and rel.startswith(("http://", "https://")):
                        url = rel.strip()

        if not url:
            for o in objs:
                if isinstance(o, str) and o.startswith(("http://", "https://")):
                    url = o.strip()
                    break
        if not url or not (title or summary):
            return None
        return {"url": url, "title": title, "summary": summary, "siteName": site_name}
    except Exception:
        return None


def extract_lplink_preview(file_path: pathlib.Path):
    try:
        return extract_lplink_preview_bytes(file_path.read_bytes())
    except Exception:
        return None


def sniff_image_mime(file_path: pathlib.Path):
    """Detect raw raster image bytes inside Apple .pluginPayloadAttachment preview thumbnails."""
    info = inspect_preview_image(file_path)
    return info["mime"] if info else None


def inspect_preview_image(file_path: pathlib.Path):
    """Inspect a cached rich-link image attachment for MIME, pixel dimensions, byte size, and SHA-256."""
    try:
        size = file_path.stat().st_size
        if size < 128 or size > 25 * 1024 * 1024:
            return None
        raw = file_path.read_bytes()
        mime = None
        w = 0
        h = 0
        if raw.startswith(b"\x89PNG\r\n\x1a\n") and len(raw) >= 24:
            mime = "image/png"
            w, h = struct.unpack(">II", raw[16:24])
        elif raw.startswith(b"\xff\xd8\xff"):
            mime = "image/jpeg"
            i = 2
            n = len(raw)
            while i + 9 < n:
                if raw[i] != 0xFF:
                    break
                while i < n and raw[i] == 0xFF:
                    i += 1
                if i >= n:
                    break
                mk = raw[i]
                i += 1
                if mk in (0xD8, 0xD9) or (0xD0 <= mk <= 0xD7):
                    continue
                if i + 2 > n:
                    break
                seg_len = struct.unpack(">H", raw[i:i + 2])[0]
                if seg_len < 2 or i + seg_len > n:
                    break
                if mk in (0xC0, 0xC1, 0xC2, 0xC3) and seg_len >= 7:
                    h, w = struct.unpack(">HH", raw[i + 3:i + 7])
                    break
                i += seg_len
        elif len(raw) >= 30 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            mime = "image/webp"
            chunk = raw[12:16]
            if chunk == b"VP8X" and len(raw) >= 30:
                w = 1 + int.from_bytes(raw[24:27], "little")
                h = 1 + int.from_bytes(raw[27:30], "little")
            elif chunk == b"VP8 " and len(raw) >= 30 and raw[23:26] == b"\x9d\x01\x2a":
                w = struct.unpack("<H", raw[26:28])[0] & 0x3FFF
                h = struct.unpack("<H", raw[28:30])[0] & 0x3FFF
            elif chunk == b"VP8L" and len(raw) >= 25 and raw[20] == 0x2F:
                bits = struct.unpack("<I", raw[21:25])[0]
                w = 1 + (bits & 0x3FFF)
                h = 1 + ((bits >> 14) & 0x3FFF)
        if not mime:
            return None
        return {
            "path": file_path,
            "mime": mime,
            "w": int(w),
            "h": int(h),
            "size": int(size),
            "sha": hashlib.sha256(raw).hexdigest()[:16],
        }
    except Exception:
        return None


def resolve_link_preview_images(link_img_candidates: dict, local_link_previews: dict, local_media_map: dict, media_seq: int):
    """
    Pick genuine hero preview images vs compact site icons for rich-link previews.
    - Apple iMessage stores multiple .pluginPayloadAttachment images per link, often putting
      the site favicon/logo (e.g. 180x180 apple-touch-icon or 1024x1024 X logo) FIRST and
      the real tweet/article photo SECOND.
    - Any image whose exact bytes repeat across >=2 distinct URLs is a generic site logo/icon,
      never a hero banner. Small square icons (<=256px) and ultra-low-entropy large square
      vector logos (e.g. flat monochrome X logo) are also demoted to compact `icon`.
    """
    hash_url_counts = {}
    for t_url, cands in link_img_candidates.items():
        for sh in {c["sha"] for c in cands}:
            hash_url_counts[sh] = hash_url_counts.get(sh, 0) + 1

    def is_generic_or_icon(c, t_url: str, site_name: str):
        if hash_url_counts.get(c["sha"], 0) >= 2:
            return True
        w, h, sz = c["w"], c["h"], c["size"]
        if w > 0 and h > 0 and w == h:
            if w <= 256:
                return True
            # X/Twitter caches 400x400 profile avatars on text-only tweets; render those as compact header icons, not cropped banners
            is_x = ("x.com/" in t_url.lower() or "twitter.com/" in t_url.lower() or "formerly twitter" in (site_name or "").lower())
            if is_x and w <= 400:
                return True
            # Flat monochrome/vector site logos (e.g. 1024x1024 X mark at 13-46 KB)
            if w >= 512 and (sz / float(w * h)) < 0.06:
                return True
        return False

    for t_url, cands in link_img_candidates.items():
        if not cands:
            continue
        entry_pv = local_link_previews.setdefault(t_url, {"title": "", "summary": "", "siteName": ""})
        site_name = entry_pv.get("siteName") or ""
        heroes = [c for c in cands if not is_generic_or_icon(c, t_url, site_name) and c["size"] >= 4096]
        if heroes:
            best = max(
                heroes,
                key=lambda c: (
                    1 if (c["w"] > 0 and c["h"] > 0 and c["w"] != c["h"]) else 0,
                    c["w"] * c["h"],
                    c["size"],
                ),
            )
            media_seq += 1
            media_id = f"m-{media_seq:04d}"
            local_media_map[media_id] = {
                "path": str(best["path"]),
                "mime": best["mime"],
                "kind": "image",
            }
            entry_pv["image"] = f"/api/local-media/{media_id}"
        else:
            # Compact text card with a small header favicon instead of a giant logo banner
            icon_cand = min(
                cands,
                key=lambda c: (
                    0 if (c["w"] > 0 and c["w"] == c["h"]) else 1,
                    abs((c["w"] or 180) - 180),
                    c["size"],
                ),
            )
            media_seq += 1
            media_id = f"m-{media_seq:04d}"
            local_media_map[media_id] = {
                "path": str(icon_cand["path"]),
                "mime": icon_cand["mime"],
                "kind": "image",
            }
            entry_pv["icon"] = f"/api/local-media/{media_id}"
    return media_seq


TAPBACK_EMOJI = {
    2000: "❤️",
    2001: "👍",
    2002: "👎",
    2003: "😂",
    2004: "!!",
    2005: "?",
}


def format_react_label(counts: dict) -> str:
    if not counts:
        return ""
    parts = []
    for sym, cnt in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        if cnt == 1:
            parts.append(sym)
        elif cnt <= 3:
            parts.append(sym * cnt if len(sym) == 1 else f"{sym} ×{cnt}")
        else:
            parts.append(f"{sym} ×{cnt}")
    return " ".join(parts[:3])


SHOCK_LAUGH_RE = re.compile(
    r"(?:\b(?:lmao+|lmfao+|rofl|dead+|crying|insane|crazy|unhinged|wild+|diabolical|foul|"
    r"cooked|no\s+way|aint\s+no\s+way|ain't\s+no\s+way|wait\s+what|bro\s+what|wtf+|wth|"
    r"holy\s+shit|no\s+shot|cap|bruh+|hell\s+nah|banged|hooked\s+up|arrested|crashed\s+out|"
    r"legendary|iconic|cinema|peak|screaming)\b|[😂💀😭🤯😱🤣🔥‼️]|(?:\?{3,}|!{3,}))",
    re.I,
)


def _msg_shock_score(ex: dict) -> float:
    txt = str(ex.get("text") or "")
    if not txt:
        return 0.0
    hits = len(SHOCK_LAUGH_RE.findall(txt))
    caps_words = sum(1 for w in re.findall(r"\b[A-Z]{4,}\b", txt) if w not in {"HTTP", "HTTPS", "HTML", "JSON", "LMAO", "LMFAO"})
    rlbl = str(ex.get("reactLabel") or "")
    laugh_tb = 1.5 if ("😂" in rlbl or "‼️" in rlbl or "❓" in rlbl) else 0.0
    return min(4.0, hits * 1.1) + min(2.0, caps_words * 0.7) + laugh_tb


def _clip_around_climax(win: list, clip_len: int = 12) -> list:
    if len(win) <= clip_len:
        return win
    best_idx = 0
    best_sc = -1.0
    for idx, x in enumerate(win):
        sc = (
            int(x.get("reacts", 0)) * 3.5
            + int(x.get("replies", 0)) * 2.5
            + _msg_shock_score(x) * 2.0
            + (1.2 if 50 <= len(str(x.get("text") or "")) <= 240 else 0.0)
        )
        if sc > best_sc:
            best_sc = sc
            best_idx = idx
    start = max(0, best_idx - 3)
    end = start + clip_len
    if end > len(win):
        end = len(win)
        start = max(0, end - clip_len)
    return win[start:end]


def detect_peak_bursts(excerpts: list, max_bursts: int = 20):
    """
    Surface genuinely memorable chat highlights across 3 complementary detectors
    instead of letting raw 5-minute logistical spam drown out real lore:
    1. Storytime & Shock windows (adaptive 12-min windows scored by laugh/shock
       density, tapback density, narrative substance + stunned replies, and sublinear
       log2(volume) so 76-text spam cannot bury a 15-text legendary story).
    2. Bombshell single-message anchors (highest-reacted / most-replied / wild
       confessions with immediate group shock replies, even outside rapid-fire bursts).
    3. Classic 5-minute rapid-fire group chaos.
    Every selected clip is centered around its reaction/shock climax and diversified
    across months (max 2 per month, 6h minimum separation).
    """
    if not excerpts:
        return []
    n = len(excerpts)
    shock_arr = [_msg_shock_score(x) for x in excerpts]

    story_cands = []
    chaos_cands = []
    anchor_cands = []

    # 1. Adaptive 12-minute Storytime / Comedy / Shock windows
    j12 = 0
    for i in range(n):
        t0 = excerpts[i].get("_ts", 0)
        if not t0:
            continue
        while j12 < n and (excerpts[j12].get("_ts", 0) - t0) <= 720:
            j12 += 1
        win_len = j12 - i
        if win_len < 6:
            continue
        win = excerpts[i:j12]
        senders = {x["who"] for x in win}
        if len(senders) < 2:
            continue

        reacts_sum = sum(int(x.get("reacts", 0)) for x in win)
        replies_sum = sum(int(x.get("replies", 0)) for x in win)
        shock_sum = sum(shock_arr[i:j12])
        shock_senders = {excerpts[k]["who"] for k in range(i, j12) if shock_arr[k] >= 1.0}
        story_msgs = sum(1 for x in win if len(str(x.get("text") or "")) >= 55 and not str(x.get("text") or "").lower().startswith("http"))
        laugh_tb = sum(1 for x in win if "😂" in str(x.get("reactLabel") or "") or "‼️" in str(x.get("reactLabel") or ""))
        turns = sum(1 for k in range(i + 1, j12) if excerpts[k]["who"] != excerpts[k - 1]["who"])

        react_density = reacts_sum / float(win_len)
        shock_density = shock_sum / float(win_len)
        # Storytime synergy: real narrative sentences + multiple people reacting/freaking out
        story_synergy = 8.0 if (story_msgs >= 2 and len(shock_senders) >= 2) else (3.5 if (story_msgs >= 1 and shock_sum >= 3.0) else 0.0)
        group_bonus = 7.0 if len(senders) >= 3 else 0.0

        score = (
            math.log2(1 + win_len) * 3.8
            + reacts_sum * 3.6
            + react_density * 22.0
            + laugh_tb * 2.5
            + replies_sum * 2.2
            + shock_sum * 2.4
            + shock_density * 14.0
            + len(shock_senders) * 4.0
            + min(8.0, story_msgs * 1.4)
            + story_synergy
            + group_bonus
            + min(6.0, turns * 0.45)
        )
        story_cands.append((score, t0, i, j12, "storytime"))

    # 2. Bombshell single-message anchors (catches legendary moments even at slower pace!)
    for idx in range(n):
        x = excerpts[idx]
        t_cur = x.get("_ts", 0)
        if not t_cur:
            continue
        r = int(x.get("reacts", 0))
        rep = int(x.get("replies", 0))
        txt = str(x.get("text") or "")
        sh = shock_arr[idx]
        # Look at next 6 messages within 25 minutes for stunned/laughing group reactions
        follow_end = idx + 1
        while follow_end < min(n, idx + 8) and (excerpts[follow_end].get("_ts", 0) - t_cur) <= 1500:
            follow_end += 1
        follow_shock = sum(shock_arr[idx + 1 : follow_end])
        follow_senders = {excerpts[k]["who"] for k in range(idx + 1, follow_end) if excerpts[k]["who"] != x["who"]}
        if not follow_senders:
            continue
        if r < 2 and rep < 2 and (follow_shock < 3.5 or len(txt) < 35):
            continue
        a_start = max(0, idx - 3)
        while a_start < idx and (t_cur - excerpts[a_start].get("_ts", 0)) > 900:
            a_start += 1
        a_end = min(n, max(follow_end, idx + 8))
        while a_end > idx + 2 and (excerpts[a_end - 1].get("_ts", 0) - t_cur) > 1500:
            a_end -= 1
        if a_end - a_start < 4:
            continue
        a_score = (
            r * 6.5
            + rep * 4.5
            + follow_shock * 3.8
            + len(follow_senders) * 5.0
            + (3.5 if 45 <= len(txt) <= 260 else 0.0)
            + sh * 2.0
        )
        anchor_cands.append((a_score, t_cur, a_start, a_end, "bombshell"))

    # 3. Classic 5-minute rapid-fire group chaos
    j5 = 0
    for i in range(n):
        t0 = excerpts[i].get("_ts", 0)
        if not t0:
            continue
        while j5 < n and (excerpts[j5].get("_ts", 0) - t0) <= 300:
            j5 += 1
        win_len = j5 - i
        if win_len < 8:
            continue
        win = excerpts[i:j5]
        senders = {x["who"] for x in win}
        if len(senders) < 2:
            continue
        reacts_sum = sum(int(x.get("reacts", 0)) for x in win)
        shock_sum = sum(shock_arr[i:j5])
        c_score = math.log2(1 + win_len) * 6.0 + len(senders) * 4.0 + reacts_sum * 2.5 + shock_sum * 1.8
        chaos_cands.append((c_score, t0, i, j5, "chaos"))

    story_cands.sort(key=lambda c: -c[0])
    anchor_cands.sort(key=lambda c: -c[0])
    chaos_cands.sort(key=lambda c: -c[0])

    # Interleave the 3 streams so Storytime + Bombshell + Chaos all get fair representation
    chosen = []
    chosen_ts = []
    month_used = {}

    def try_take(cand_list, target_quota, max_per_month=2):
        taken = 0
        for score, t0, i, j, kind in cand_list:
            if len(chosen) >= max_bursts or taken >= target_quota:
                break
            if any(abs(t0 - ct) < 6 * 3600 for ct in chosen_ts):
                continue
            win = excerpts[i:j]
            mo_key = str(win[0].get("date") or "")[:7]
            if month_used.get(mo_key, 0) >= max_per_month:
                continue
            clipped = _clip_around_climax(win, clip_len=12)
            span_min = max(1, int(round((clipped[-1]["_ts"] - clipped[0]["_ts"]) / 60.0)))
            senders = {x["who"] for x in win}
            reacts_sum = sum(int(x.get("reacts", 0)) for x in win)
            lines = []
            for x in clipped:
                ln = {"who": x["who"], "time": x["time"], "text": x["text"]}
                if x.get("reactLabel"):
                    ln["react"] = x["reactLabel"]
                lines.append(ln)
            chosen.append({
                "kind": kind,
                "date": clipped[0]["date"],
                "startTime": clipped[0]["time"],
                "score": round(score, 1),
                "stat": f"{len(win)} texts in {span_min} min · {len(senders)} buddies · {reacts_sum} tapbacks",
                "lines": lines,
            })
            chosen_ts.append(t0)
            month_used[mo_key] = month_used.get(mo_key, 0) + 1
            taken += 1

    # Prioritize storytimes & bombshells first, then rapid-fire chaos, then fill remaining slots
    try_take(story_cands, max(6, max_bursts // 2), max_per_month=2)
    try_take(anchor_cands, max(4, max_bursts // 4), max_per_month=2)
    try_take(chaos_cands, max(3, max_bursts // 5), max_per_month=2)
    if len(chosen) < max_bursts:
        try_take(story_cands, max_bursts, max_per_month=4)
        try_take(anchor_cands, max_bursts, max_per_month=4)
        try_take(chaos_cands, max_bursts, max_per_month=4)

    return chosen


def write_build_status(scratch_dir: pathlib.Path, phase: str, step: int, total_steps: int, label: str, progress=None, year=None, chat_name=None, is_dm=None):
    existing_chat_name = ""
    existing_is_dm = False
    status_file = scratch_dir / "build-status.json"
    if status_file.is_file():
        try:
            prev = json.loads(status_file.read_text(encoding="utf-8"))
            existing_chat_name = str(prev.get("chatName") or "").strip()[:64]
            existing_is_dm = bool(prev.get("isDm"))
        except Exception:
            existing_chat_name = ""
            existing_is_dm = False
    final_chat_name = (str(chat_name).strip()[:64] if chat_name is not None else existing_chat_name)
    final_is_dm = (bool(is_dm) if is_dm is not None else existing_is_dm)
    payload = {
        "phase": phase,
        "step": int(step),
        "totalSteps": int(total_steps),
        "label": str(label),
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    if progress is not None:
        payload["progress"] = max(0, min(100, int(round(progress))))
    if year is not None:
        payload["year"] = "all" if str(year).lower() == "all" else int(year)
    if final_chat_name:
        payload["chatName"] = final_chat_name
    if final_is_dm:
        payload["isDm"] = True
    write_json_atomic(status_file, payload, mode=0o600)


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


def compile_handle_regex(raw_handles: list):
    parts = sorted({h for h in (raw_handles or []) if h and len(h) >= 3}, key=len, reverse=True)
    if not parts:
        return None
    return re.compile("|".join(re.escape(h) for h in parts), flags=re.IGNORECASE)


def compile_denylist_regex(denylist_terms: list):
    parts = sorted({t for t in (denylist_terms or []) if t}, key=len, reverse=True)
    if not parts:
        return None
    return re.compile(r"\b(?:" + "|".join(re.escape(t) for t in parts) + r")\b", flags=re.IGNORECASE)


def redact_text(text: str, raw_handles: list, denylist_terms: list, handle_re=None, denylist_re=None) -> str:
    s = (text or "").replace("\ufffc", " ")
    h_re = handle_re if handle_re is not None else compile_handle_regex(raw_handles)
    if h_re is not None:
        s = h_re.sub("████", s)
    s = EMAIL_RE.sub("████", s)
    s = PHONE_RE.sub("████", s)
    s = LOCAL_PATH_RE.sub("████", s)
    s = SECRET_RE.sub("████", s)
    d_re = denylist_re if denylist_re is not None else compile_denylist_regex(denylist_terms)
    if d_re is not None:
        s = d_re.sub("████", s)
    return s


def is_safe_public_url(url: str, denylist_terms: list, denylist_re=None) -> bool:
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
    d_re = denylist_re if denylist_re is not None else compile_denylist_regex(denylist_terms)
    if d_re is not None and d_re.search(url):
        return False
    return True


def _norm_phone(s: str) -> str:
    digits = re.sub(r"\D", "", s or "")
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def _clean_display_name(first: str, last: str, nick: str = "") -> tuple:
    f = re.sub(r"\s+", " ", (first or "").strip())
    l = re.sub(r"\s+", " ", (last or "").strip())
    n = re.sub(r"\s+", " ", (nick or "").strip())
    full = f"{f} {l}".strip() if (f or l) else n
    return (f or n, l, full)


def load_local_contact_names(contacts_dir: str = "", allow_system_me: bool = True) -> dict:
    """
    Read-only local lookup of macOS Contacts (AddressBook-v22.abcddb) strictly in memory.
    Never prints or writes raw phone numbers, emails, or contact rows.
    Returns {'phones': {last10: (first, last, full)}, 'emails': {lower: (first, last, full)}, 'me': (first, last, full) | None}.
    """
    phones = {}
    phones8 = {}
    emails = {}
    me_info = None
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
            has_me_col = "ZCONTAINERWHERECONTACTISME" in rcols
            if not (has_first or has_last or has_nick):
                continue

            rec_sel = [
                "Z_PK",
                "ZFIRSTNAME" if has_first else "NULL",
                "ZLASTNAME" if has_last else "NULL",
                "ZNICKNAME" if has_nick else "NULL",
                "ZCONTAINERWHERECONTACTISME" if has_me_col else "NULL",
            ]
            by_pk = {}
            for pk, fn, ln, nk, is_me in ccur.execute(f"SELECT {', '.join(rec_sel)} FROM ZABCDRECORD").fetchall():
                info = _clean_display_name(fn, ln, nk)
                if info[2]:
                    by_pk[int(pk)] = info
                    if is_me is not None and me_info is None:
                        me_info = info

            if "ZABCDPHONENUMBER" in ctables:
                pcols = {r[1] for r in ccur.execute("PRAGMA table_info(ZABCDPHONENUMBER)").fetchall()}
                if {"ZOWNER", "ZFULLNUMBER"}.issubset(pcols):
                    for owner, num in ccur.execute("SELECT ZOWNER, ZFULLNUMBER FROM ZABCDPHONENUMBER WHERE ZOWNER IS NOT NULL AND ZFULLNUMBER IS NOT NULL").fetchall():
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
                    for owner, addr in ccur.execute(f"SELECT ZOWNER, {addr_col} FROM ZABCDEMAILADDRESS WHERE ZOWNER IS NOT NULL AND {addr_col} IS NOT NULL").fetchall():
                        info = by_pk.get(int(owner))
                        key = str(addr).strip().lower()
                        if info and key and key not in emails:
                            emails[key] = info
        except sqlite3.Error:
            pass
        finally:
            cconn.close()

    if me_info is None and allow_system_me:
        try:
            gecos = pwd.getpwuid(os.getuid()).pw_gecos.split(",")[0].strip()
            if gecos and gecos.lower() not in ("user", "admin", "root", "system administrator"):
                parts = gecos.split()
                me_info = _clean_display_name(parts[0], " ".join(parts[1:]) if len(parts) > 1 else "")
        except Exception:
            pass

    return {"phones": phones, "phones8": phones8, "emails": emails, "me": me_info}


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


def make_member_labels(
    count: int,
    user_labels_csv: str,
    anonymize_initials: bool = True,
    resolved_names=None,
    label_self_as_you: bool = False,
) -> list:
    """
    Generate unique participant labels:
    - Explicit user_labels_csv always wins (preserving spaces in full names when anonymize_initials=False).
    - When label_self_as_you=True (and no explicit labels override index 0): labels self (index 0) as "You".
    - When anonymize_initials=True: uses each participant's real first initial from local Contacts
      (disambiguating collisions with first+last initial or 2 letters), falling back to A, B, C...
    - When anonymize_initials=False: uses each participant's real full name from local Contacts,
      falling back to Me / Member 2 / Member 3... (never exposing raw phone numbers or emails).
    """
    target_n = max(2, count)
    labels = []
    if user_labels_csv:
        for part in user_labels_csv.split(","):
            if anonymize_initials:
                clean = re.sub(r"[^A-Za-z0-9_-]", "", part.strip())[:12]
            else:
                clean = re.sub(r"\s+", " ", re.sub(r"[^A-Za-z0-9 _'-]", "", part.strip())).strip()[:32]
            if clean and clean not in labels:
                labels.append(clean)
        if len(labels) >= target_n:
            return labels[:target_n]
    elif label_self_as_you:
        labels.append("You")

    names = list(resolved_names or [])
    while len(names) < target_n:
        names.append(None)

    used = set(labels)
    if anonymize_initials:
        # First pass: count first-initial collisions among resolved names
        first_letters = []
        for info in names[len(labels):target_n]:
            f = (info[0] if info else "") or ""
            m_ch = re.search(r"[A-Za-z]", f)
            first_letters.append(m_ch.group(0).upper() if m_ch else "")
        from collections import Counter
        letter_counts = Counter(ch for ch in first_letters if ch)

        alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        alpha_idx = 0
        for idx_rel, info in enumerate(names[len(labels):target_n]):
            cand = ""
            if info:
                f, l, _ = info
                f_alpha = re.sub(r"[^A-Za-z]", "", f or "")
                l_alpha = re.sub(r"[^A-Za-z]", "", l or "")
                if f_alpha:
                    ch1 = f_alpha[0].upper()
                    if letter_counts[ch1] == 1 and ch1 not in used:
                        cand = ch1
                    else:
                        # Disambiguate shared first initial using first+last initial, then 2 letters of first name
                        tries = []
                        if l_alpha:
                            tries.append(ch1 + l_alpha[0].upper())
                        if len(f_alpha) >= 2:
                            tries.append(ch1 + f_alpha[1].lower())
                        tries.append(ch1)
                        for t in tries:
                            if t not in used:
                                cand = t
                                break
            while not cand or cand in used:
                cand = alphabet[alpha_idx] if alpha_idx < len(alphabet) else f"M{alpha_idx + 1}"
                alpha_idx += 1
            used.add(cand)
            labels.append(cand)
        return labels[:target_n]

    # Full-name mode (anonymization disabled)
    for slot_idx in range(len(labels), target_n):
        info = names[slot_idx]
        base_name = ""
        if info and info[2]:
            base_name = re.sub(r"\s+", " ", re.sub(r"[^A-Za-z0-9 _'-]", "", info[2])).strip()[:32]
        if not base_name:
            base_name = "Me" if slot_idx == 0 else f"Member {slot_idx + 1}"
        cand = base_name
        suffix = 2
        while cand in used:
            cand = f"{base_name} {suffix}"
            suffix += 1
        used.add(cand)
        labels.append(cand)
    return labels[:target_n]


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
    parser.add_argument("--labels", default="", help="Comma-separated participant labels (initials or full names)")
    parser.add_argument(
        "--anonymize-initials",
        dest="anonymize_initials",
        action="store_true",
        default=True,
        help="Use real first-letter initials (default) instead of full participant names.",
    )
    parser.add_argument(
        "--no-anonymize-initials",
        dest="anonymize_initials",
        action="store_false",
        help="Disable initial anonymization and show full participant names from local Contacts or --labels.",
    )
    parser.add_argument(
        "--label-self-as-you",
        dest="label_self_as_you",
        action="store_true",
        default=False,
        help='Label yourself (is_from_me) as "You" instead of your own initial or name.',
    )
    parser.add_argument(
        "--no-label-self-as-you",
        dest="label_self_as_you",
        action="store_false",
        help='Use your own initial or name instead of "You".',
    )
    parser.add_argument(
        "--contacts-dir",
        default="",
        help="Optional local AddressBook directory or SQLite file for read-only local name resolution.",
    )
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
    parser.add_argument(
        "--from-selection",
        action="store_true",
        help="Load mode, title, labels, export_media, and optional scratch/denylist.txt recorded by scripts/select-chat.py.",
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
        raw_year = sel["year"]
        is_all_time = str(raw_year).strip().lower() == "all"
        if is_all_time:
            year = datetime.date.today().year
        else:
            year = int(raw_year)
            if year < 2008 or year > 2100:
                raise ValueError("out_of_range")
        if chat_id < 0:
            raise ValueError("out_of_range")
    except Exception:
        emit_error("selection_state_invalid")

    if args.from_selection:
        if sel.get("title") and args.title == "GROUP CHAT":
            args.title = str(sel["title"])
        if sel.get("labels") and not args.labels:
            args.labels = str(sel["labels"])
        if "anonymize_initials" in sel:
            args.anonymize_initials = bool(sel["anonymize_initials"])
        if "label_self_as_you" in sel:
            args.label_self_as_you = bool(sel["label_self_as_you"])
        if sel.get("export_media") is True:
            args.export_media = True
        if sel.get("mode") == "full_consented" and sel.get("consent") is True:
            args.include_redacted_text = True
            args.i_confirm_local_redaction = True
        elif sel.get("mode") == "full_consented" and sel.get("consent") is not True:
            emit_error("redaction_opt_in_required")

    try:
        db_exists = os.path.exists(args.db)
    except OSError:
        emit_error("chat_db_unreadable")
    if not db_exists:
        emit_error("chat_db_not_found")

    out_root = pathlib.Path(args.out_dir).resolve()
    scratch_dir = out_root / "scratch"
    data_dir = out_root / "data"
    media_dir = out_root / "media" / "extracted"
    scratch_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)

    # Purge stale media/caches from previous runs so switching chats never leaks old photos or posters
    if media_dir.is_dir():
        for old_f in media_dir.iterdir():
            if old_f.is_file():
                old_f.unlink(missing_ok=True)
    poster_cache = scratch_dir / "video-posters"
    if poster_cache.is_dir():
        shutil.rmtree(poster_cache, ignore_errors=True)
    for stale_name in (
        "local-vault-manifest.json",
        "local-media-map.json",
        "local-link-previews.json",
        "redacted-excerpts.json",
    ):
        stale_p = scratch_dir / stale_name
        if stale_p.exists():
            stale_p.unlink(missing_ok=True)

    denylist_arg = args.denylist
    if not denylist_arg and args.from_selection and sel.get("has_denylist"):
        local_deny = scratch_dir / "denylist.txt"
        if local_deny.is_file():
            denylist_arg = str(local_deny)
    denylist_terms, denylist_used = load_denylist(denylist_arg)

    total_steps = 5 if args.include_redacted_text else 3
    write_build_status(scratch_dir, "reading_db", 1, total_steps, "Dialing into your local Messages archive...", progress=8, year=year)

    uri = f"file:{urllib.parse.quote(os.path.abspath(args.db), safe='/')}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True)
    except sqlite3.Error:
        write_build_status(scratch_dir, "error", 1, total_steps, "Could not open local Messages database (check macOS Full Disk Access).")
        emit_error("chat_db_unreadable")

    try:
        msg_cols, has_attachments = check_schema(conn, need_attachments=args.export_media)
        cur = conn.cursor()

        exists_row = cur.execute("SELECT 1 FROM chat WHERE ROWID = ?", (chat_id,)).fetchone()
        if not exists_row:
            write_build_status(scratch_dir, "error", 1, total_steps, "Selected chat was not found in the local Messages database.")
            emit_error("chat_not_found")

        # Build participant mapping strictly in memory (never emitted to stdout/stderr).
        # Only consult system macOS Contacts when reading the user's real ~/Library/Messages/chat.db (or explicit --contacts-dir).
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
        raw_handle_by_id = {int(r[0]): str(r[1] or "") for r in handle_rows}

        default_real_db = os.path.abspath(os.path.expanduser("~/Library/Messages/chat.db"))
        using_real_db = os.path.abspath(os.path.expanduser(args.db)) == default_real_db
        contacts_source = args.contacts_dir or (
            os.path.expanduser("~/Library/Application Support/AddressBook") if using_real_db else ""
        )
        contact_book = load_local_contact_names(contacts_source, allow_system_me=using_real_db) if contacts_source else {"phones": {}, "emails": {}, "me": None}
        sel_resolved_handles = sel.get("resolved_handles") if (args.from_selection and isinstance(sel.get("resolved_handles"), dict)) else {}
        sel_chat_name = str(sel.get("chat_name") or "").strip() if args.from_selection else ""
        resolved_others = []
        for hid in distinct_handle_ids:
            info = lookup_handle_name(raw_handle_by_id.get(hid, ""), contact_book)
            if not info:
                cached = sel_resolved_handles.get(str(hid))
                if isinstance(cached, (list, tuple)) and len(cached) >= 3 and str(cached[2]).strip():
                    info = (str(cached[0]), str(cached[1]), str(cached[2]))
            if not info and len(distinct_handle_ids) == 1 and sel_chat_name:
                parts = sel_chat_name.split()
                info = _clean_display_name(parts[0], " ".join(parts[1:]) if len(parts) > 1 else "")
            resolved_others.append(info)
        resolved_names = [contact_book.get("me")] + resolved_others

        labels = make_member_labels(
            len(distinct_handle_ids) + 1,
            args.labels,
            anonymize_initials=args.anonymize_initials,
            resolved_names=resolved_names,
            label_self_as_you=args.label_self_as_you,
        )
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
        has_assoc_guid = "associated_message_guid" in msg_cols
        has_guid = "guid" in msg_cols
        has_thread = "thread_originator_guid" in msg_cols
        has_text = "text" in msg_cols
        has_attr_body = "attributedBody" in msg_cols
        has_payload_data = "payload_data" in msg_cols

        select_parts = [
            "m.ROWID",
            "m.date",
            "m.is_from_me" if has_is_from_me else "0",
            "m.handle_id" if has_handle_id else "0",
            "m.associated_message_type" if has_assoc_type else "0",
            "m.associated_message_guid" if has_assoc_guid else "NULL",
            "m.guid" if has_guid else "NULL",
            "m.thread_originator_guid" if has_thread else "NULL",
            "m.text" if (args.include_redacted_text and has_text) else "NULL",
            "m.attributedBody" if (args.include_redacted_text and has_attr_body) else "NULL",
            "m.payload_data" if (args.include_redacted_text and has_payload_data) else "NULL",
        ]
        # Date-bounded query (padded +/-2 days, or full lifespan when All Time)
        if is_all_time:
            date_filter_sql = "1=1"
            date_filter_params = ()
        else:
            pad_sec = 2 * 86400
            start_sec = int(datetime.datetime(year, 1, 1, tzinfo=datetime.timezone.utc).timestamp() - APPLE_EPOCH_OFFSET) - pad_sec
            end_sec = int(datetime.datetime(year + 1, 1, 1, tzinfo=datetime.timezone.utc).timestamp() - APPLE_EPOCH_OFFSET) + pad_sec
            start_ns_pad = start_sec * 1_000_000_000
            end_ns_pad = end_sec * 1_000_000_000
            date_filter_sql = "(m.date IS NULL OR typeof(m.date) NOT IN ('integer', 'real') OR (m.date >= ? AND m.date < ?) OR (m.date >= ? AND m.date < ?))"
            date_filter_params = (start_ns_pad, end_ns_pad, start_sec, end_sec)

        handle_re = compile_handle_regex(raw_handle_strings)
        denylist_re = compile_denylist_regex(denylist_terms)

        msg_rows = cur.execute(
            f"""
            SELECT {', '.join(select_parts)}
            FROM chat_message_join cmj
            JOIN message m ON m.ROWID = cmj.message_id
            WHERE cmj.chat_id = ? AND {date_filter_sql}
            ORDER BY m.date ASC, m.ROWID ASC
            """,
            (chat_id, *date_filter_params),
        ).fetchall()

        daily_map = {}
        if not is_all_time:
            days_in_year = 366 if calendar.isleap(year) else 365
            start_date = datetime.date(year, 1, 1)
            for i in range(days_in_year):
                ds = (start_date + datetime.timedelta(days=i)).isoformat()
                entry = {"date": ds, "total": 0}
                for m in member_ids:
                    entry[m] = 0
                daily_map[ds] = entry
        ym_counts = {}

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
        msg_time_by_id = {}
        msg_ts_by_id = {}
        msg_guid_by_id = {}
        msg_note_by_id = {}
        msg_urls_by_id = {}
        payload_previews = {}
        reacts_by_guid = {}
        react_types_by_guid = {}
        replies_by_guid = {}

        for row in msg_rows:
            msg_id, raw_dt, is_from_me, hid, assoc_type, assoc_guid, msg_guid, thread_guid, text_val, attr_blob, payload_blob = row
            dt = apple_ns_to_dt(raw_dt)
            if dt is None:
                unparsed_dates += 1
                continue
            if not is_all_time and dt.year != year:
                continue
            local_dt = dt.astimezone()
            ds = local_dt.date().isoformat()
            mo = local_dt.month
            ym_key = ds[:7]
            hhmm = local_dt.strftime("%H:%M")
            ts_sec = int(dt.timestamp())
            who = me_label if is_from_me else handle_map.get(int(hid or 0), member_ids[1])
            msg_sender_by_id[int(msg_id)] = who
            msg_date_by_id[int(msg_id)] = ds
            msg_time_by_id[int(msg_id)] = hhmm
            msg_ts_by_id[int(msg_id)] = ts_sec
            if msg_guid:
                msg_guid_by_id[int(msg_id)] = str(msg_guid)

            assoc_num = int(assoc_type or 0)
            if 2000 <= assoc_num <= 2007:
                total_tapbacks += 1
                if assoc_guid:
                    # Apple prefixes associated_message_guid with "p:0/" or "bp:"
                    clean_ag = str(assoc_guid).split("/")[-1].removeprefix("bp:")
                    reacts_by_guid[clean_ag] = reacts_by_guid.get(clean_ag, 0) + 1
                    sym = TAPBACK_EMOJI.get(assoc_num)
                    if sym:
                        bucket = react_types_by_guid.setdefault(clean_ag, {})
                        bucket[sym] = bucket.get(sym, 0) + 1
                continue

            total_messages += 1
            if thread_guid:
                total_threads += 1
                tg = str(thread_guid)
                replies_by_guid[tg] = replies_by_guid.get(tg, 0) + 1
            if ds not in daily_map:
                entry = {"date": ds, "total": 0}
                for m_id in member_ids:
                    entry[m_id] = 0
                daily_map[ds] = entry
            daily_map[ds]["total"] += 1
            daily_map[ds][who] = daily_map[ds].get(who, 0) + 1
            month_counts[mo - 1] += 1
            ym_counts[ym_key] = ym_counts.get(ym_key, 0) + 1

            if args.include_redacted_text:
                body_str = text_val or ""
                if not body_str and attr_blob:
                    decoded, ok = decode_attributed_body(attr_blob)
                    if ok:
                        body_str = decoded
                    else:
                        undecoded_attr_bodies += 1
                if body_str:
                    redacted = redact_text(body_str, raw_handle_strings, denylist_terms, handle_re=handle_re, denylist_re=denylist_re).strip()
                    note_no_url = re.sub(r"\s+", " ", URL_RE.sub("", redacted)).strip()[:180]
                    if note_no_url:
                        msg_note_by_id[int(msg_id)] = note_no_url
                    for raw_url in URL_RE.findall(body_str):
                        clean_url = raw_url.rstrip(".,;:!?)")
                        if not is_safe_public_url(clean_url, denylist_terms, denylist_re=denylist_re):
                            omitted_sensitive_links += 1
                            continue
                        if clean_url in seen_urls:
                            continue
                        seen_urls.add(clean_url)
                        msg_urls_by_id.setdefault(int(msg_id), []).append(clean_url)
                        dom = (urllib.parse.urlparse(clean_url).hostname or "").lower().removeprefix("www.")
                        safe_links.append({
                            "kind": "link",
                            "cat": classify_link_cat(dom),
                            "date": ds,
                            "month": ds[:7],
                            "who": who,
                            "dom": dom,
                            "url": clean_url,
                            "note": note_no_url,
                            "reacts": 0,
                            "replies": 0,
                            "_mid": int(msg_id),
                        })
                    if payload_blob:
                        pv = extract_lplink_preview_bytes(payload_blob)
                        if pv:
                            target_url = pv["url"] if pv["url"] in seen_urls else (msg_urls_by_id.get(int(msg_id), [None])[0])
                            if target_url and target_url in seen_urls and target_url not in payload_previews:
                                payload_previews[target_url] = {
                                    "title": redact_text(pv["title"], raw_handle_strings, denylist_terms, handle_re=handle_re, denylist_re=denylist_re),
                                    "summary": redact_text(pv["summary"], raw_handle_strings, denylist_terms, handle_re=handle_re, denylist_re=denylist_re),
                                    "siteName": pv["siteName"],
                                }
                    if redacted:
                        redacted_excerpts.append({
                            "date": ds,
                            "time": hhmm,
                            "month": mo,
                            "who": who,
                            "text": redacted[:500],
                            "reacts": 0,
                            "reactLabel": "",
                            "replies": 0,
                            "_mid": int(msg_id),
                            "_ts": ts_sec,
                        })

        # Backfill real tapback & reply counts onto Vault links and redacted excerpts
        for lnk in safe_links:
            mg = msg_guid_by_id.get(lnk.pop("_mid", -1))
            if mg:
                lnk["reacts"] = reacts_by_guid.get(mg, 0)
                lnk["replies"] = replies_by_guid.get(mg, 0)
        for ex_item in redacted_excerpts:
            mg = msg_guid_by_id.get(ex_item.pop("_mid", -1))
            if mg:
                ex_item["reacts"] = reacts_by_guid.get(mg, 0)
                ex_item["reactLabel"] = format_react_label(react_types_by_guid.get(mg, {}))
                ex_item["replies"] = replies_by_guid.get(mg, 0)

        # Attachments & optional EXIF-stripped media export + coarse 0.1-deg GPS + localhost Vault previews
        exported_photos = []
        vault_files = []
        local_vault_manifest = {}
        local_media_map = {}
        local_link_previews = dict(payload_previews)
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
                WHERE cmj.chat_id = ? AND {date_filter_sql}
                ORDER BY m.date ASC, a.ROWID ASC
                """,
                (chat_id, *date_filter_params),
            ).fetchall()

            gps_manifest = []
            image_candidates = []
            link_img_candidates = {}
            file_seq = 0
            media_seq = 0
            for msg_id, att_id, raw_fname, mime, total_bytes in att_rows:
                mid = int(msg_id)
                if mid not in msg_date_by_id:
                    continue
                ds = msg_date_by_id[mid]
                mo = int(ds[5:7])
                who = msg_sender_by_id.get(mid, me_label)
                mime_l = (mime or "").strip().lower()
                ext = pathlib.Path(raw_fname or "").suffix.lower()

                # Parse Apple rich-link caches (plist metadata + cached preview images), never dump into vault_files
                if ext == ".pluginpayloadattachment":
                    if args.include_redacted_text and raw_fname:
                        src_p = pathlib.Path(os.path.expanduser(str(raw_fname)))
                        if src_p.is_file():
                            pv = extract_lplink_preview(src_p)
                            if pv:
                                target_url = pv["url"] if pv["url"] in seen_urls else (msg_urls_by_id.get(mid, [None])[0])
                                if target_url and target_url in seen_urls and target_url not in local_link_previews:
                                    local_link_previews[target_url] = {
                                        "title": redact_text(pv["title"], raw_handle_strings, denylist_terms, handle_re=handle_re, denylist_re=denylist_re),
                                        "summary": redact_text(pv["summary"], raw_handle_strings, denylist_terms, handle_re=handle_re, denylist_re=denylist_re),
                                        "siteName": pv["siteName"],
                                    }
                            else:
                                img_info = inspect_preview_image(src_p)
                                target_urls = msg_urls_by_id.get(mid) or []
                                if img_info and target_urls:
                                    t_url = target_urls[0]
                                    if t_url in seen_urls:
                                        link_img_candidates.setdefault(t_url, []).append(img_info)
                    continue

                is_image = (mime_l in SUPPORTED_IMAGE_MIMES) or (ext in SUPPORTED_IMAGE_EXTS)
                if not is_image:
                    ftype, manifest_kind = classify_vault_file(ext, mime_l)
                    if not ftype:
                        if args.export_media:
                            unsupported_media_skipped += 1
                        continue
                    if args.export_media:
                        unsupported_media_skipped += 1
                    file_seq += 1
                    safe_ext = ext if re.match(r"^\.[a-z0-9]{1,6}$", ext) else ""
                    vname = f"attachment-{file_seq:04d}{safe_ext}"
                    vbytes = int(total_bytes or 0)
                    mg = msg_guid_by_id.get(mid)
                    vault_files.append({
                        "kind": "file",
                        "cat": "files",
                        "ftype": ftype,
                        "date": ds,
                        "month": ds[:7],
                        "who": who,
                        "name": vname,
                        "bytes": vbytes,
                        "note": msg_note_by_id.get(mid, ""),
                        "reacts": reacts_by_guid.get(mg, 0) if mg else 0,
                        "replies": replies_by_guid.get(mg, 0) if mg else 0,
                    })
                    if args.export_media and manifest_kind and raw_fname:
                        src_p = pathlib.Path(os.path.expanduser(str(raw_fname)))
                        if src_p.is_file():
                            media_seq += 1
                            media_id = f"m-{media_seq:04d}"
                            vkey = f"{ds}|{who}|{vname}|{vbytes}"
                            local_media_map[media_id] = {
                                "path": str(src_p),
                                "mime": mime_l or "application/octet-stream",
                                "kind": manifest_kind,
                            }
                            local_vault_manifest[vkey] = {
                                "kind": manifest_kind,
                                "url": f"/api/local-media/{media_id}",
                            }
                    continue

                if args.export_media:
                    if not raw_fname:
                        missing_attachments += 1
                        continue
                    src_p = pathlib.Path(os.path.expanduser(str(raw_fname)))
                    if not src_p.is_file():
                        missing_attachments += 1
                        continue
                    image_candidates.append((mid, int(att_id), src_p, mime_l or "image/jpeg", who, ds, mo))

            if link_img_candidates:
                media_seq = resolve_link_preview_images(link_img_candidates, local_link_previews, local_media_map, media_seq)

            # Balance photo selection across all 12 months when attachments exceed --max-photos
            max_photos = max(1, args.max_photos)
            if args.export_media and len(image_candidates) > max_photos:
                by_mo_cands = {m: [] for m in range(1, 13)}
                for cand in image_candidates:
                    by_mo_cands[cand[6]].append(cand)
                active_mos = [m for m in range(1, 13) if by_mo_cands[m]]
                picked = []
                # Round-robin spread evenly across each active month's timeline
                per_mo_idx = {m: 0 for m in active_mos}
                per_mo_spread = {}
                for m in active_mos:
                    lst = by_mo_cands[m]
                    quota = max(1, (max_photos + len(active_mos) - 1) // len(active_mos))
                    if len(lst) <= quota:
                        per_mo_spread[m] = lst
                    else:
                        step = len(lst) / float(quota)
                        per_mo_spread[m] = [lst[min(len(lst) - 1, int(i * step))] for i in range(quota)]
                while len(picked) < max_photos:
                    progressed = False
                    for m in active_mos:
                        i = per_mo_idx[m]
                        if i < len(per_mo_spread[m]):
                            picked.append(per_mo_spread[m][i])
                            per_mo_idx[m] = i + 1
                            progressed = True
                            if len(picked) >= max_photos:
                                break
                    if not progressed:
                        break
                image_candidates = sorted(picked, key=lambda c: (c[5], c[0], c[1]))

            if args.export_media and image_candidates:
                # Pre-compile both Swift helpers in parallel on cold start (~2x faster!)
                with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                    f_gps = pool.submit(ensure_compiled_gps_bin, scratch_dir / "swift-modcache")
                    f_exp = pool.submit(ensure_compiled_swift_bin, EXPORT_MEDIA_SWIFT, "export-media-bin", scratch_dir / "swift-modcache")
                    f_gps.result()
                    f_exp.result()
            if args.export_media:
                for mid, aid, src_p, mime_l, who, ds, mo in image_candidates:
                    gps_manifest.append({
                        "msg_id": mid,
                        "att_id": aid,
                        "path": str(src_p),
                        "mime": mime_l,
                        "sender": who,
                        "dt": ds,
                    })

            gps_by_att = {}
            if args.export_media and gps_manifest:
                write_build_status(
                    scratch_dir,
                    "extracting_media",
                    2,
                    total_steps,
                    f"Pinning {len(gps_manifest)} camera roll shots on the MapQuest atlas...",
                    progress=20 if args.include_redacted_text else 30,
                    year=year,
                )
                manifest_path = scratch_dir / "attachments-manifest.json"
                gps_out_path = scratch_dir / "coarse-gps.json"
                write_json_atomic(manifest_path, gps_manifest, mode=0o600)
                gps_by_att, gps_status = run_coarse_gps(manifest_path, gps_out_path, scratch_dir / "swift-modcache")

            if args.export_media and image_candidates:
                # Pre-compile both Swift helpers in parallel on cold start (~2x faster!)
                with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                    f_gps = pool.submit(ensure_compiled_gps_bin, scratch_dir / "swift-modcache")
                    f_exp = pool.submit(ensure_compiled_swift_bin, EXPORT_MEDIA_SWIFT, "export-media-bin", scratch_dir / "swift-modcache")
                    f_gps.result()
                    f_exp.result()
            if args.export_media:
                total_imgs = len(image_candidates)
                prog_start = 24 if args.include_redacted_text else 36
                prog_end = 58 if args.include_redacted_text else 78
                if total_imgs > 0:
                    write_build_status(
                        scratch_dir,
                        "extracting_media",
                        2,
                        total_steps,
                        f"Developing camera roll & stripping EXIF (1 / {total_imgs})...",
                        progress=prog_start,
                        year=year,
                    )
                    jobs = [
                        (pos, cand[2], out_root / f"media/extracted/p-{pos + 1:04d}.jpg")
                        for pos, cand in enumerate(image_candidates)
                    ]

                    def _on_media_progress(done_n, tot_n):
                        pct_now = prog_start + (prog_end - prog_start) * (done_n / float(max(1, tot_n)))
                        write_build_status(
                            scratch_dir,
                            "extracting_media",
                            2,
                            total_steps,
                            f"Developing camera roll & stripping EXIF ({done_n} / {tot_n})...",
                            progress=pct_now,
                            year=year,
                        )

                    export_results = export_media_batch_fast(
                        jobs,
                        scratch_dir=scratch_dir,
                        modcache_dir=scratch_dir / "swift-modcache",
                        max_dim=1200,
                        progress_cb=_on_media_progress,
                    )

                    for pos, (mid, aid, src_p, mime_l, who, ds, mo) in enumerate(image_candidates):
                        if not export_results[pos]:
                            failed_media_exports += 1
                            continue
                        rel_dst = f"media/extracted/p-{pos + 1:04d}.jpg"
                        abs_dst = out_root / rel_dst
                        coords = gps_by_att.get(aid)
                        lat = coords[0] if coords else None
                        lon = coords[1] if coords else None
                        city_lbl = coarse_place_label(lat, lon) if coords else "Unmapped"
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
                        mg = msg_guid_by_id.get(mid)
                        ph_reacts = reacts_by_guid.get(mg, 0) if mg else 0
                        exported_photos.append({
                            "src": rel_dst,
                            "date": ds,
                            "month": ds[:7],
                            "who": who,
                            "city": city_lbl,
                            "lat": lat,
                            "lon": lon,
                            "caption": "",
                            "reacts": ph_reacts,
                            "_mid": mid,
                            "_ts": msg_ts_by_id.get(mid, 0),
                            "_time": msg_time_by_id.get(mid, ""),
                            "_bytes": abs_dst.stat().st_size if abs_dst.is_file() else 0,
                        })

        # Fill continuous calendar days for All Time wraps so waveform spacing is linear
        if is_all_time:
            if daily_map:
                min_ds = min(daily_map.keys())
                max_ds = max(daily_map.keys())
                start_d = datetime.date.fromisoformat(min_ds)
                end_d = datetime.date.fromisoformat(max_ds)
                cur_d = start_d
                while cur_d <= end_d:
                    ds_k = cur_d.isoformat()
                    if ds_k not in daily_map:
                        entry = {"date": ds_k, "total": 0}
                        for m_id in member_ids:
                            entry[m_id] = 0
                        daily_map[ds_k] = entry
                    cur_d += datetime.timedelta(days=1)
                year = end_d.year
                span_start_yr = start_d.year
                span_end_yr = end_d.year
            else:
                span_start_yr = year
                span_end_yr = year
                start_date = datetime.date(year, 1, 1)
                for i in range(365):
                    ds = (start_date + datetime.timedelta(days=i)).isoformat()
                    daily_map[ds] = {"date": ds, "total": 0, **{m_id: 0 for m_id in member_ids}}
        else:
            span_start_yr = year
            span_end_yr = year

        # Build 12 honest month/era entries with photos aligned to peak milestone days/cities
        landmarks = []
        monthly_summaries = []
        if is_all_time and span_end_yr > span_start_yr:
            photos_by_ym = {}
            for ph in exported_photos:
                photos_by_ym.setdefault(ph["month"], []).append(ph)
            peak_day_by_ym = {}
            for ds, entry in daily_map.items():
                ymk = ds[:7]
                tot = int(entry.get("total", 0))
                if ymk not in peak_day_by_ym or tot > peak_day_by_ym[ymk][1]:
                    peak_day_by_ym[ymk] = (ds, tot)
            active_yms = [k for k, v in ym_counts.items() if v > 0]
            if len(active_yms) > 12:
                top_yms = sorted(active_yms, key=lambda k: (-ym_counts.get(k, 0), k))[:12]
                selected_yms = sorted(top_yms)
            else:
                selected_yms = sorted(active_yms) or [f"{year}-{m:02d}" for m in range(1, 13)]
            for ymk in selected_yms:
                yr_n = int(ymk[:4])
                mo_n = int(ymk[5:7])
                mo_name = MONTH_NAMES[mo_n - 1]
                mo_photos = photos_by_ym.get(ymk, [])
                mo_city_counts = {}
                for p in mo_photos:
                    c = p.get("city")
                    if c and c != "Unmapped":
                        mo_city_counts[c] = mo_city_counts.get(c, 0) + 1
                mo_cities = [c for c, _ in sorted(mo_city_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
                primary_city = mo_cities[0] if mo_cities else "Unmapped"
                peak_ds = peak_day_by_ym.get(ymk, (f"{ymk}-15", 0))[0]
                peak_day_num = int(peak_ds[8:10])
                rep_photo = None
                if mo_photos:
                    rep_photo = max(
                        mo_photos,
                        key=lambda p: (
                            p.get("reacts", 0) * 20
                            + (14 if (primary_city != "Unmapped" and p.get("city") == primary_city) else 0)
                            + max(0.0, 10.0 - abs(int(p["date"][8:10]) - peak_day_num) * 0.7)
                            + (6 if p.get("lat") is not None else 0)
                            + min(10.0, p.get("_bytes", 0) / 30000.0)
                        ),
                    )
                lm_date = rep_photo["date"] if rep_photo else peak_ds
                lm_city = rep_photo["city"] if (rep_photo and rep_photo.get("city") != "Unmapped") else primary_city
                cnt_ym = ym_counts.get(ymk, 0)
                landmarks.append({
                    "month": ymk,
                    "monthKey": ymk,
                    "monthLabel": f"{mo_name[:3]} {yr_n}",
                    "date": lm_date,
                    "dateLabel": f"{mo_name} {yr_n}",
                    "city": lm_city,
                    "cities": " · ".join(mo_cities[:3]),
                    "title": f"{mo_name} {yr_n}",
                    "subtitle": "Local placeholder — edit locally on disk or fill after user-approved Option B review.",
                    "takeaways": [],
                    "chapters": [],
                    "quote": "",
                    "quoteWho": "",
                    "quoteDate": "",
                    "photo": rep_photo["src"] if rep_photo else "",
                    "msgCount": cnt_ym,
                    "photoDate": rep_photo["date"] if rep_photo else "",
                    "photoCity": rep_photo["city"] if rep_photo else "",
                    "photoWho": rep_photo["who"] if rep_photo else "",
                    "photoCaption": "",
                })
                monthly_summaries.append(f"{mo_name} {yr_n}: {cnt_ym} messages (placeholder summary).")
        else:
            photos_by_month = {m: [] for m in range(1, 13)}
            for ph in exported_photos:
                photos_by_month[int(ph["month"][5:7])].append(ph)

            peak_day_by_month = {}
            for ds, entry in daily_map.items():
                mo_i = int(ds[5:7])
                tot = int(entry.get("total", 0))
                if mo_i not in peak_day_by_month or tot > peak_day_by_month[mo_i][1]:
                    peak_day_by_month[mo_i] = (ds, tot)

            for m in range(1, 13):
                mo_name = MONTH_NAMES[m - 1]
                mo_photos = photos_by_month[m]
                mo_city_counts = {}
                for p in mo_photos:
                    c = p.get("city")
                    if c and c != "Unmapped":
                        mo_city_counts[c] = mo_city_counts.get(c, 0) + 1
                mo_cities = [c for c, _ in sorted(mo_city_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
                primary_city = mo_cities[0] if mo_cities else "Unmapped"
                peak_ds = peak_day_by_month.get(m, (f"{year}-{m:02d}-15", 0))[0]
                peak_day_num = int(peak_ds[8:10])
                rep_photo = None
                if mo_photos:
                    rep_photo = max(
                        mo_photos,
                        key=lambda p: (
                            p.get("reacts", 0) * 20
                            + (14 if (primary_city != "Unmapped" and p.get("city") == primary_city) else 0)
                            + max(0.0, 10.0 - abs(int(p["date"][8:10]) - peak_day_num) * 0.7)
                            + (6 if p.get("lat") is not None else 0)
                            + min(10.0, p.get("_bytes", 0) / 30000.0)
                        ),
                    )
                lm_date = rep_photo["date"] if rep_photo else peak_ds
                lm_city = rep_photo["city"] if (rep_photo and rep_photo.get("city") != "Unmapped") else primary_city
                landmarks.append({
                    "month": f"{year}-{m:02d}",
                    "date": lm_date,
                    "dateLabel": f"{year}.{m:02d}",
                    "city": lm_city,
                    "cities": " · ".join(mo_cities[:3]),
                    "title": f"{mo_name} {year}",
                    "subtitle": "Local placeholder — edit locally on disk or fill after user-approved Option B review.",
                    "takeaways": [],
                    "chapters": [],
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

        photo_context = []
        if args.include_redacted_text and exported_photos:
            ex_ts = [int(x.get("_ts", 0)) for x in redacted_excerpts]
            window_sec = 1200  # +/- 20 minutes around each photo
            for ph in exported_photos:
                p_ts = int(ph.get("_ts", 0))
                p_mid = int(ph.get("_mid", -1))
                same_txt = (msg_note_by_id.get(p_mid) or "").strip()[:180]
                nearby = []
                if p_ts > 0 and ex_ts:
                    lo = bisect.bisect_left(ex_ts, p_ts - window_sec)
                    hi = bisect.bisect_right(ex_ts, p_ts + window_sec)
                    before = []
                    after = []
                    for idx_ex in range(lo, hi):
                        ex = redacted_excerpts[idx_ex]
                        txt = (ex.get("text") or "").strip()
                        if not txt:
                            continue
                        if same_txt and txt == same_txt and ex.get("date") == ph["date"] and ex.get("who") == ph["who"]:
                            continue
                        line = f"{ex.get('time', '')} {ex.get('who', '')}: {txt[:140]}".strip()
                        if int(ex.get("_ts", 0)) <= p_ts:
                            before.append(line)
                        else:
                            after.append(line)
                    nearby = before[-3:] + after[:4]
                # Attach a compact redacted narrative context snippet directly to the photo when Option B is consented
                ctx_snippet = same_txt
                if not ctx_snippet and nearby:
                    for nb in nearby:
                        body = nb.split(": ", 1)[1] if ": " in nb else nb
                        if body and not body.lower().startswith("http") and len(body) >= 6:
                            ctx_snippet = body[:140]
                            break
                if ctx_snippet:
                    ph["context"] = ctx_snippet
                photo_context.append({
                    "src": ph["src"],
                    "date": ph["date"],
                    "month": ph["month"],
                    "time": ph.get("_time", ""),
                    "who": ph["who"],
                    "city": ph["city"],
                    "reacts": int(ph.get("reacts", 0)),
                    "sameMsgText": same_txt,
                    "nearby": nearby,
                })

        for ph in exported_photos:
            ph.pop("_bytes", None)
            ph.pop("_mid", None)
            ph.pop("_ts", None)
            ph.pop("_time", None)

        raw_title = re.sub(r"[\r\n\t]+", " ", args.title.strip())[:48]
        if raw_title and raw_title != "GROUP CHAT":
            clean_title = raw_title
        elif len(member_ids) == 2:
            clean_title = f"{member_ids[0]} & {member_ids[1]}"[:48]
        elif len(member_ids) == 3:
            clean_title = f"{member_ids[0]}, {member_ids[1]} & {member_ids[2]}"[:48]
        else:
            clean_title = "GROUP CHAT"
        meta_obj = {
            "title": clean_title,
            "year": year,
            "closingQuote": "Local archive generated on this machine.",
            "closingAttr": "",
            "members": [{"id": m} for m in member_ids],
        }
        if is_all_time:
            meta_obj["scope"] = "all_time"
            meta_obj["yearLabel"] = f"{span_start_yr}–{span_end_yr}" if span_end_yr > span_start_yr else str(year)
        wrapped_data = {
            "meta": meta_obj,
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
        for lnk in safe_links:
            c = lnk.get("cat") or "web"
            cat_counts[c] = cat_counts.get(c, 0) + 1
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
            peak_bursts = detect_peak_bursts(redacted_excerpts, max_bursts=20)
            clean_excerpts = [{k: v for k, v in x.items() if k != "_ts"} for x in redacted_excerpts]
            quotable = [
                x for x in clean_excerpts
                if 12 <= len(x["text"]) <= 260 and not x["text"].lower().startswith("http")
            ]
            top_reacted_quotes, quotes_by_member = rank_balanced_quotes(
                quotable,
                member_ids,
                limit=150,
                per_member_cap=14,
            )
            monthly_top_quotes = {}
            for m in range(1, 13):
                m_items = [x for x in quotable if x["month"] == m]
                mo_ranked, _ = rank_balanced_quotes(m_items, member_ids, limit=20)
                monthly_top_quotes[f"{m:02d}"] = mo_ranked

            write_json_atomic(
                scratch_dir / "redacted-excerpts.json",
                {
                    "year": year,
                    "members": member_ids,
                    "denylistApplied": denylist_used,
                    "topReactedQuotes": top_reacted_quotes,
                    "quotesByMember": quotes_by_member,
                    "peakBursts": peak_bursts,
                    "monthlyTopQuotes": monthly_top_quotes,
                    "photoContext": photo_context,
                    "excerpts": clean_excerpts,
                },
                mode=0o600,
            )
            files_written.append("scratch/redacted-excerpts.json")

            analysis_brief = build_analysis_brief(
                year=year,
                member_ids=member_ids,
                totals=wrapped_data["totals"],
                world_cities=wrapped_data["worldCities"],
                top_domains=top_domains,
                daily_map=daily_map,
                month_counts=month_counts,
                clean_excerpts=clean_excerpts,
                top_reacted_quotes=top_reacted_quotes,
                quotes_by_member=quotes_by_member,
                monthly_top_quotes=monthly_top_quotes,
                peak_bursts=peak_bursts,
                photo_context=photo_context,
            )
            # Write analysis-brief.json compactly (~28-38 KB) so agents read it in ONE single read_file call!
            brief_path = scratch_dir / "analysis-brief.json"
            tmp_brief = brief_path.with_suffix(".json.tmp")
            tmp_brief.write_text(json.dumps(analysis_brief, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
            os.chmod(tmp_brief, 0o600)
            os.replace(tmp_brief, brief_path)
            os.chmod(brief_path, 0o600)
            files_written.append("scratch/analysis-brief.json")

        if local_vault_manifest:
            write_json_atomic(scratch_dir / "local-vault-manifest.json", local_vault_manifest, mode=0o600)
            files_written.append("scratch/local-vault-manifest.json")
        if local_media_map:
            write_json_atomic(scratch_dir / "local-media-map.json", local_media_map, mode=0o600)
        if local_link_previews:
            write_json_atomic(scratch_dir / "local-link-previews.json", local_link_previews, mode=0o600)
            files_written.append("scratch/local-link-previews.json")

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

        if args.include_redacted_text:
            write_build_status(
                scratch_dir,
                "redacting",
                3,
                total_steps,
                "Grabbing the black Sharpie for phone numbers & handles...",
                progress=38,
                year=year,
            )
            write_build_status(
                scratch_dir,
                "writing_narrative",
                4,
                total_steps,
                "Pulling the funniest bursts, best quotes & unwritten rules...",
                progress=44,
                year=year,
            )
        else:
            write_build_status(
                scratch_dir,
                "ready",
                total_steps,
                total_steps,
                "Your Wrapped is ready — opening now!",
                progress=100,
                year=year,
            )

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
