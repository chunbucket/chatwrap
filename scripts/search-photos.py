#!/usr/bin/env python3
"""
Smart local image-candidate search for chatwrap (Option B topical photo matching).

Ranks exported EXIF-stripped photos in `media/` against a milestone or burst query
using redacted surrounding message context (`photoContext` in
`scratch/redacted-excerpts.json`, with fallback to same-day `excerpts`), coarse
city alignment, date proximity, sender alignment, and reaction tiebreakers.

Designed for multimodal coding agents: quickly shortlist 3-4 high-signal photo
candidates per milestone/burst so the agent only inspects a handful of JPEGs
instead of scanning the entire camera roll.
"""
import argparse
import datetime
import json
import math
import os
import pathlib
import re
import shutil
import subprocess
import sys
from collections import Counter

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
CONTACT_SHEET_SWIFT = REPO_ROOT / "scripts" / "contact-sheet.swift"

STOPWORDS = {
    "about", "after", "again", "against", "all", "almost", "also", "always",
    "and", "another", "any", "are", "around", "back", "because", "been",
    "before", "being", "between", "both", "but", "can", "cant", "could", "day",
    "did", "didnt", "does", "doesnt", "doing", "done", "dont", "down", "each",
    "even", "ever", "every", "first", "for", "from", "get", "going", "good",
    "gonna", "got", "great", "had", "hadnt", "has", "hasnt", "have", "havent",
    "her", "here", "him", "his", "how", "idk", "into", "isnt", "its", "just",
    "keep", "know", "last", "like", "literally", "lmao", "lmfao", "lol",
    "look", "made", "make", "many", "maybe", "month", "more", "most", "much",
    "need", "never", "next", "nice", "not", "now", "off", "omg", "one", "only",
    "other", "our", "out", "over", "people", "pretty", "really", "right",
    "said", "same", "see", "she", "should", "some", "someone", "something",
    "still", "sure", "take", "than", "that", "thats", "the", "their", "them",
    "then", "there", "these", "they", "thing", "things", "think", "this",
    "those", "though", "through", "time", "today", "tomorrow", "too", "two",
    "very", "want", "was", "wasnt", "way", "week", "well", "were", "what",
    "when", "where", "which", "while", "who", "why", "will", "with", "wont",
    "would", "yeah", "year", "yes", "yet", "you", "your", "youre",
}

SHORT_KEEP = {"sf", "la", "ny", "dc", "uk", "jp", "dj", "tv", "ai", "vr", "3d", "pr", "bbq"}
TOKEN_RE = re.compile(r"[a-z0-9]+")


def stem(tok: str) -> str:
    if len(tok) <= 4:
        return tok
    for suf in ("ingly", "edly", "ing", "ied", "ies", "ed", "es", "s"):
        if tok.endswith(suf) and len(tok) - len(suf) >= 3:
            return tok[: -len(suf)]
    return tok


def tokenize(text: str) -> list[str]:
    if not text:
        return []
    out = []
    for raw in TOKEN_RE.findall(text.lower()):
        if raw.isdigit():
            continue
        if len(raw) < 3 and raw not in SHORT_KEEP:
            continue
        if raw in STOPWORDS:
            continue
        out.append(raw)
    return out


def parse_iso_date(ds: str):
    if not ds or len(ds) < 10:
        return None
    try:
        return datetime.date.fromisoformat(ds[:10])
    except ValueError:
        return None


def load_corpus(root: pathlib.Path, wrapped_path: pathlib.Path, excerpts_path: pathlib.Path, metadata_only: bool):
    if not wrapped_path.is_file():
        raise FileNotFoundError(f"wrapped-data.json not found at {wrapped_path}")
    wrapped = json.loads(wrapped_path.read_text(encoding="utf-8"))
    photos = wrapped.get("photos") or []

    excerpts_data = None
    if not metadata_only:
        if not excerpts_path.is_file():
            raise FileNotFoundError(
                f"{excerpts_path} not found. Text-aware photo search requires Option B "
                "redacted excerpts (or pass --metadata-only for date/city/react ranking)."
            )
        excerpts_data = json.loads(excerpts_path.read_text(encoding="utf-8"))

    ctx_by_src = {}
    if excerpts_data:
        for item in excerpts_data.get("photoContext") or []:
            src = item.get("src")
            if src:
                ctx_by_src[src] = item

        # Fallback for older extractions that have `excerpts` without `photoContext`
        if not ctx_by_src and excerpts_data.get("excerpts"):
            by_date = {}
            for ex in excerpts_data["excerpts"]:
                ds = ex.get("date")
                txt = (ex.get("text") or "").strip()
                if ds and txt:
                    by_date.setdefault(ds, []).append(ex)
            for ph in photos:
                ds = ph.get("date") or ""
                who = ph.get("who") or ""
                day_msgs = by_date.get(ds) or []
                same_sender = [m for m in day_msgs if m.get("who") == who]
                ordered = sorted(
                    same_sender if same_sender else day_msgs,
                    key=lambda m: (-(int(m.get("reacts", 0)) * 2 + int(m.get("replies", 0))), m.get("time", "")),
                )[:6]
                ctx_by_src[ph["src"]] = {
                    "src": ph["src"],
                    "date": ds,
                    "month": ph.get("month") or ds[:7],
                    "time": "",
                    "who": who,
                    "city": ph.get("city") or "Unmapped",
                    "reacts": int(ph.get("reacts", 0)),
                    "sameMsgText": "",
                    "nearby": [
                        f"{m.get('time', '')} {m.get('who', '')}: {(m.get('text') or '')[:140]}".strip()
                        for m in ordered
                    ],
                    "_fallbackDayContext": True,
                }

    docs = []
    df = Counter()
    for ph in photos:
        src = ph.get("src") or ""
        if not src:
            continue
        ctx = ctx_by_src.get(src) or {}
        same_txt = (ctx.get("sameMsgText") or "").strip()
        nearby = list(ctx.get("nearby") or [])
        city = ph.get("city") or ctx.get("city") or "Unmapped"
        same_toks = set(tokenize(same_txt))
        same_stems = {stem(t) for t in same_toks}
        near_toks = set(tokenize(" ".join(nearby)))
        near_stems = {stem(t) for t in near_toks}
        city_toks = set(tokenize("" if city.lower() == "unmapped" else city))
        all_stems = same_stems | near_stems | {stem(t) for t in city_toks}
        for st in all_stems:
            df[st] += 1
        docs.append({
            "src": src,
            "date": ph.get("date") or ctx.get("date") or "",
            "month": ph.get("month") or ctx.get("month") or (ph.get("date") or "")[:7],
            "time": ctx.get("time") or "",
            "who": ph.get("who") or ctx.get("who") or "",
            "city": city,
            "reacts": int(ph.get("reacts", ctx.get("reacts", 0)) or 0),
            "sameMsgText": same_txt,
            "nearby": nearby,
            "isFallbackDay": bool(ctx.get("_fallbackDayContext")),
            "sameToks": same_toks,
            "sameStems": same_stems,
            "nearToks": near_toks,
            "nearStems": near_stems,
            "cityToks": city_toks,
            "dateObj": parse_iso_date(ph.get("date") or ctx.get("date") or ""),
        })

    n_docs = max(1, len(docs))
    idf = {st: math.log((n_docs + 1.0) / (cnt + 1.0)) + 1.0 for st, cnt in df.items()}
    return wrapped, docs, idf


def search_candidates(docs, idf, *, query="", month="", date="", city="", who="", top=4, allow_cross_month=False):
    q_toks = tokenize(query)
    q_stems = []
    seen_st = set()
    for t in q_toks:
        st = stem(t)
        if st not in seen_st:
            seen_st.add(st)
            q_stems.append((t, st))

    target_dt = parse_iso_date(date)
    month_norm = month.strip()[:7] if month else ""
    if not month_norm and target_dt:
        month_norm = target_dt.isoformat()[:7]
    city_l = (city or "").strip().lower()
    if city_l == "unmapped":
        city_l = ""
    who_l = (who or "").strip().lower()

    pool = [d for d in docs if not month_norm or d["month"] == month_norm]
    if not pool and allow_cross_month:
        pool = list(docs)
    if not pool:
        return []

    scored = []
    for d in pool:
        score = 0.0
        matched_words = []
        reasons = []

        # 1. Lexical & stem match against photo caption, +/-20m context, and city
        near_weight = 1.0 if d["isFallbackDay"] else 2.2
        for raw_t, st in q_stems:
            w_idf = idf.get(st, 2.2)
            hit = False
            if raw_t in d["sameToks"] or st in d["sameStems"]:
                score += 3.4 * w_idf
                hit = True
            elif raw_t in d["nearToks"] or st in d["nearStems"]:
                score += near_weight * w_idf
                hit = True
            elif raw_t in d["cityToks"]:
                score += 2.4 * w_idf
                hit = True
            elif len(raw_t) >= 5 and any(
                (t.startswith(raw_t[:5]) or raw_t.startswith(t[:5]))
                for t in (d["sameToks"] | d["nearToks"])
                if len(t) >= 5
            ):
                score += 1.2 * w_idf
                hit = True
            if hit:
                matched_words.append(raw_t)

        if len(matched_words) >= 2:
            score += min(5.0, 1.35 * (len(matched_words) - 1))
        if matched_words:
            reasons.append(f"topic: {', '.join(matched_words[:5])}")

        # 2. Temporal proximity to milestone/burst date
        if target_dt and d["dateObj"]:
            delta = abs((d["dateObj"] - target_dt).days)
            if delta == 0:
                score += 6.2
                reasons.append("same day")
            elif delta == 1:
                score += 4.0
                reasons.append("+-1 day")
            elif delta <= 3:
                score += 2.2
                reasons.append(f"+-{delta}d")
            elif delta <= 7:
                score += 0.9

        # 3. Coarse city match
        d_city_l = (d["city"] or "").strip().lower()
        if city_l and d_city_l and d_city_l != "unmapped":
            if d_city_l == city_l:
                score += 4.0
                reasons.append(f"city: {d['city']}")
            elif city_l in d_city_l or d_city_l in city_l:
                score += 2.4
                reasons.append(f"city~: {d['city']}")

        # 4. Sender alignment
        if who_l and (d["who"] or "").strip().lower() == who_l:
            score += 1.2
            reasons.append(f"who: {d['who']}")

        # 5. Engagement tiebreaker (capped so topical match wins over random high-react photo)
        if d["reacts"] > 0:
            score += min(3.6, d["reacts"] * 0.85)
            reasons.append(f"{d['reacts']} reacts")

        scored.append((score, d, reasons))

    scored.sort(key=lambda item: (-item[0], -item[1]["reacts"], item[1]["date"], item[1]["src"]))

    # Light burst deduplication so top-K offers distinct visual options
    selected = []
    seen_burst_keys = Counter()
    deferred = []
    for score, d, reasons in scored:
        bkey = (d["date"], d["time"][:4] if d["time"] else "", d["who"], d["sameMsgText"][:40])
        if seen_burst_keys[bkey] >= 1 and len(scored) > top:
            deferred.append((score, d, reasons))
            continue
        seen_burst_keys[bkey] += 1
        selected.append((score, d, reasons))
        if len(selected) >= top:
            break

    while len(selected) < top and deferred:
        selected.append(deferred.pop(0))

    return [
        {
            "src": d["src"],
            "score": round(score, 2),
            "date": d["date"],
            "time": d["time"],
            "who": d["who"],
            "city": d["city"],
            "reacts": d["reacts"],
            "reasons": reasons,
            "sameMsgText": d["sameMsgText"],
            "nearby": d["nearby"][:5],
        }
        for score, d, reasons in selected
    ]


def build_queries_from_wrapped(wrapped: dict) -> list[dict]:
    queries = []
    for idx, lm in enumerate(wrapped.get("landmarks") or []):
        parts = [
            lm.get("title") or "",
            lm.get("subtitle") or "",
            lm.get("quote") or "",
            lm.get("photoCaption") or "",
        ]
        q_text = " ".join(p for p in parts if p and "Local placeholder" not in p).strip()
        queries.append({
            "id": f"landmark-{idx + 1:02d}",
            "kind": "landmark",
            "month": lm.get("month") or "",
            "date": lm.get("quoteDate") or lm.get("date") or "",
            "city": lm.get("city") or "",
            "who": lm.get("quoteWho") or "",
            "currentPhoto": lm.get("photo") or "",
            "title": lm.get("title") or "",
            "query": q_text,
        })
    for idx, pm in enumerate(wrapped.get("peakMoments") or []):
        line_text = " ".join((ln.get("t") or "") for ln in (pm.get("lines") or [])[:12])
        q_text = f"{pm.get('title') or ''} {line_text}".strip()
        ds = pm.get("date") or ""
        queries.append({
            "id": f"burst-{idx + 1:02d}",
            "kind": "peakMoment",
            "month": ds[:7],
            "date": ds,
            "city": "",
            "who": "",
            "currentPhoto": pm.get("photo") or "",
            "title": pm.get("title") or "",
            "query": q_text,
        })
    return queries


def ensure_contact_sheet_bin(scratch_dir: pathlib.Path):
    swiftc = shutil.which("swiftc")
    if not swiftc or not CONTACT_SHEET_SWIFT.is_file():
        return None
    bin_path = scratch_dir / "contact-sheet-bin"
    try:
        if bin_path.is_file() and os.access(str(bin_path), os.X_OK) and bin_path.stat().st_mtime >= CONTACT_SHEET_SWIFT.stat().st_mtime:
            return bin_path
    except OSError:
        pass
    scratch_dir.mkdir(parents=True, exist_ok=True)
    modcache = scratch_dir / "swift-modcache"
    modcache.mkdir(parents=True, exist_ok=True)
    tmp_bin = scratch_dir / f"contact-sheet-bin.{os.getpid()}.tmp"
    try:
        r = subprocess.run(
            [swiftc, "-Onone", "-module-cache-path", str(modcache), str(CONTACT_SHEET_SWIFT), "-o", str(tmp_bin)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=60,
        )
        if r.returncode == 0 and tmp_bin.is_file():
            os.chmod(tmp_bin, 0o700)
            os.replace(tmp_bin, bin_path)
            return bin_path
    except Exception:
        pass
    finally:
        tmp_bin.unlink(missing_ok=True)
    return None


def render_contact_sheets(root: pathlib.Path, results: list, out_dir: pathlib.Path, rows_per_sheet: int = 4) -> list:
    """
    Group search result rows into labeled 4-column JPEG contact sheets so a
    multimodal agent can visually inspect 16 candidates per image read.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    scratch_dir = root / "scratch"
    bin_path = ensure_contact_sheet_bin(scratch_dir)
    if bin_path is None:
        return []

    non_empty = [r for r in results if r.get("candidates")]
    if not non_empty:
        return []

    specs = []
    manifest = []
    letters = "ABCDEFGHIJKL"
    chunk_size = max(1, min(6, int(rows_per_sheet)))

    for s_idx in range(0, len(non_empty), chunk_size):
        chunk = non_empty[s_idx : s_idx + chunk_size]
        sheet_num = (s_idx // chunk_size) + 1
        out_path = out_dir / f"sheet-{sheet_num:02d}.jpg"
        spec_rows = []
        label_map = {}

        for row in chunk:
            rid = str(row.get("id") or "item")
            prefix = rid.replace("landmark-", "M").replace("burst-", "B").upper()
            title = f"{row.get('month') or ''} · {row.get('title') or rid}".strip(" ·")
            tiles = []
            for t_idx, cand in enumerate(row.get("candidates") or []):
                lbl = f"{prefix}-{letters[t_idx] if t_idx < len(letters) else t_idx + 1}"
                rel_src = str(cand.get("src") or "")
                abs_src = str((root / rel_src).resolve()) if rel_src else ""
                sub_parts = [cand.get("date", "")[5:], cand.get("city", ""), f"{cand.get('reacts', 0)}★" if cand.get("reacts") else ""]
                sub = " · ".join(p for p in sub_parts if p and p != "Unmapped")
                tiles.append({"label": lbl, "src": abs_src, "sub": sub or rel_src})
                label_map[lbl] = {"id": rid, "month": row.get("month", ""), "src": rel_src, "score": cand.get("score", 0)}
            spec_rows.append({"title": title, "tiles": tiles})

        specs.append({"outPath": str(out_path.resolve()), "rows": spec_rows})
        manifest.append({"sheet": str(out_path), "rows": [r.get("id") for r in chunk], "labels": label_map})

    spec_file = out_dir / f".spec-{os.getpid()}.json"
    try:
        spec_file.write_text(json.dumps(specs), encoding="utf-8")
        r = subprocess.run(
            [str(bin_path), str(spec_file)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=60,
        )
        if r.returncode != 0:
            return []
        return [m for m in manifest if pathlib.Path(m["sheet"]).is_file()]
    finally:
        spec_file.unlink(missing_ok=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Smart local photo candidate search for chatwrap Option B.")
    parser.add_argument("--root", default=".", help="Repo or chat root directory (default: .)")
    parser.add_argument("--wrapped", default=None, help="Path to wrapped-data.json (default: <root>/data/wrapped-data.json)")
    parser.add_argument("--excerpts", default=None, help="Path to redacted-excerpts.json (default: <root>/scratch/redacted-excerpts.json)")
    parser.add_argument("--query", default="", help="Topic/caption search keywords")
    parser.add_argument("--month", default="", help="Restrict to YYYY-MM")
    parser.add_argument("--date", default="", help="Anchor date YYYY-MM-DD for proximity boost")
    parser.add_argument("--city", default="", help="Coarse metro city boost")
    parser.add_argument("--who", default="", help="Sender boost")
    parser.add_argument("--top", type=int, default=4, help="Max candidates to return per query (default: 4)")
    parser.add_argument("--batch", default=None, help="JSON file containing a list of query objects")
    parser.add_argument("--from-wrapped", action="store_true", help="Auto-generate candidate shortlists for all landmarks & peakMoments in wrapped-data.json")
    parser.add_argument("--metadata-only", action="store_true", help="Rank by date/city/reacts only without reading redacted-excerpts.json")
    parser.add_argument("--allow-cross-month", action="store_true", help="Fall back across all months if target month has no photos")
    parser.add_argument("--contact-sheet", default="", help="Output directory to render labeled 4-column JPEG contact sheets for batch visual inspection")
    parser.add_argument("--rows-per-sheet", type=int, default=4, help="Rows per contact sheet JPEG (default: 4 = 16 photos/sheet)")
    args = parser.parse_args(argv)

    root = pathlib.Path(args.root).resolve()
    wrapped_path = pathlib.Path(args.wrapped).resolve() if args.wrapped else (root / "data" / "wrapped-data.json")
    excerpts_path = pathlib.Path(args.excerpts).resolve() if args.excerpts else (root / "scratch" / "redacted-excerpts.json")

    try:
        wrapped, docs, idf = load_corpus(root, wrapped_path, excerpts_path, args.metadata_only)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1

    top_k = max(1, min(12, int(args.top)))

    if args.from_wrapped:
        queries = build_queries_from_wrapped(wrapped)
        results = []
        for q in queries:
            cands = search_candidates(
                docs,
                idf,
                query=q["query"],
                month=q["month"],
                date=q["date"],
                city=q["city"],
                who=q["who"],
                top=top_k,
                allow_cross_month=args.allow_cross_month,
            )
            results.append({
                "id": q["id"],
                "kind": q["kind"],
                "month": q["month"],
                "title": q["title"],
                "currentPhoto": q["currentPhoto"],
                "candidates": cands,
            })
        out_obj = {"ok": True, "mode": "from_wrapped", "totalPhotos": len(docs), "results": results}
        if args.contact_sheet:
            out_obj["contactSheets"] = render_contact_sheets(root, results, pathlib.Path(args.contact_sheet), rows_per_sheet=args.rows_per_sheet)
        print(json.dumps(out_obj, indent=2, ensure_ascii=False))
        return 0

    if args.batch:
        batch_items = json.loads(pathlib.Path(args.batch).read_text(encoding="utf-8"))
        results = []
        for i, q in enumerate(batch_items):
            cands = search_candidates(
                docs,
                idf,
                query=q.get("query", ""),
                month=q.get("month", ""),
                date=q.get("date", ""),
                city=q.get("city", ""),
                who=q.get("who", ""),
                top=int(q.get("top", top_k)),
                allow_cross_month=bool(q.get("allowCrossMonth", args.allow_cross_month)),
            )
            results.append({"id": q.get("id", f"q-{i + 1:02d}"), "month": q.get("month", ""), "title": q.get("title", ""), "candidates": cands})
        out_obj = {"ok": True, "mode": "batch", "totalPhotos": len(docs), "results": results}
        if args.contact_sheet:
            out_obj["contactSheets"] = render_contact_sheets(root, results, pathlib.Path(args.contact_sheet), rows_per_sheet=args.rows_per_sheet)
        print(json.dumps(out_obj, indent=2, ensure_ascii=False))
        return 0

    cands = search_candidates(
        docs,
        idf,
        query=args.query,
        month=args.month,
        date=args.date,
        city=args.city,
        who=args.who,
        top=top_k,
        allow_cross_month=args.allow_cross_month,
    )
    print(json.dumps({"ok": True, "mode": "single", "totalPhotos": len(docs), "candidates": cands}, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
