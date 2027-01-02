#!/usr/bin/env python3
"""
Fast deterministic synthesis patcher & validator for Chatwrap (Step 4).

Accepts one or more compact JSON patch files (e.g. from 3 parallel workers:
Jan-Jun landmarks, Jul-Dec landmarks, and Highlights + Principles + Meta)
and merges them onto `data/wrapped-data.json`:
- Resolves `burstId` references against `scratch/analysis-brief.json` so the LLM
  never wastes ~2,500 output tokens re-typing verbatim AIM burst lines.
- Resolves `qid` quote references against `globalTopQuotes` / `quotesByMember` /
  monthly `topQuotes` so every cited quote is guaranteed 100% verbatim for
  click-to-context transcript lookup.
- Auto-fills `photoDate`, `photoCity`, `photoWho` from `photos[]` whenever a
  landmark sets `photo`, and auto-generates `monthlySummaries[]` from `landmarks[]`.
- Fixes awkward third-person "You's" / "You was" grammar in prose fields only
  (never modifies verbatim quotes).
- Runs `node scripts/validate-data.mjs` immediately and exits 0 only on pass.
"""
import argparse
import json
import os
import pathlib
import re
import subprocess
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent


def fix_you_grammar(text: str) -> str:
    if not text or not isinstance(text, str):
        return text or ""
    s = text
    s = re.sub(r"(^|[.!?]\s+)You['’]s\b", r"\1Your", s)
    s = re.sub(r"\bYou['’]s\b", "your", s)
    s = re.sub(r"\bYou was\b", "You were", s)
    s = re.sub(r"\byou was\b", "you were", s)
    s = re.sub(r"\bYou is\b", "You are", s)
    s = re.sub(r"\byou is\b", "you are", s)
    s = re.sub(r"\bYou has\b", "You have", s)
    s = re.sub(r"\byou has\b", "you have", s)
    s = re.sub(r"\bYou doesn['’]t\b", "You don't", s)
    s = re.sub(r"\bYou isn['’]t\b", "You aren't", s)
    s = re.sub(r"\bYou wasn['’]t\b", "You weren't", s)
    return s


def strip_ai_emdash(text: str) -> str:
    if not text or not isinstance(text, str):
        return text or ""
    return re.sub(r"\s*—\s*", ", ", text).strip()


def clean_prose(text: str) -> str:
    return strip_ai_emdash(fix_you_grammar(str(text or "").strip()))


def build_lookup_tables(brief: dict):
    quotes_by_id = {}
    bursts_by_id = {}
    if not isinstance(brief, dict):
        return quotes_by_id, bursts_by_id

    for q in brief.get("globalTopQuotes") or []:
        qid = q.get("qid")
        if qid:
            quotes_by_id[str(qid)] = q
    for lst in (brief.get("quotesByMember") or {}).values():
        for q in lst or []:
            qid = q.get("qid")
            if qid:
                quotes_by_id[str(qid)] = q
    for mo in brief.get("months") or []:
        for q in mo.get("topQuotes") or []:
            qid = q.get("qid")
            if qid:
                quotes_by_id[str(qid)] = q
    for idx, b in enumerate(brief.get("peakBursts") or []):
        bid = b.get("burstId", idx)
        bursts_by_id[int(bid)] = b
    return quotes_by_id, bursts_by_id


def parse_patch_file(path: pathlib.Path) -> dict:
    raw = path.read_text(encoding="utf-8").strip()
    # Strip optional markdown code fences if a model wrapped its JSON output
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw).strip()
    # Recover JSON object if surrounded by minor prose
    if not raw.startswith("{"):
        start = raw.find("{")
        end = raw.rfind("}")
        if start != -1 and end > start:
            raw = raw[start : end + 1]
    obj = json.loads(raw)
    if not isinstance(obj, dict):
        raise ValueError(f"Patch file {path} must contain a JSON object")
    return obj


def resolve_quote_ref(item: dict, quotes_by_id: dict):
    qid = item.get("qid")
    if qid and str(qid) in quotes_by_id:
        ref = quotes_by_id[str(qid)]
        return {
            "text": str(ref.get("text") or "").strip(),
            "who": str(ref.get("who") or "").strip(),
            "date": str(ref.get("date") or "").strip(),
            "reacts": int(ref.get("reacts") or 0),
        }
    return None


def apply_patches(root: pathlib.Path, patch_paths: list[pathlib.Path], skip_validate: bool = False) -> dict:
    wrapped_path = root / "data" / "wrapped-data.json"
    brief_path = root / "scratch" / "analysis-brief.json"
    if not wrapped_path.is_file():
        raise FileNotFoundError(f"Missing {wrapped_path}")

    wd = json.loads(wrapped_path.read_text(encoding="utf-8"))
    brief = json.loads(brief_path.read_text(encoding="utf-8")) if brief_path.is_file() else {}
    quotes_by_id, bursts_by_id = build_lookup_tables(brief)

    photos = wd.get("photos") or []
    photo_by_src = {str(p.get("src") or ""): p for p in photos if p.get("src")}
    landmarks = wd.get("landmarks") or []
    lm_idx_by_month = {str(lm.get("month") or ""): i for i, lm in enumerate(landmarks)}

    landmarks_updated = 0
    for pp in patch_paths:
        patch = parse_patch_file(pp)

        # 1. Meta updates
        p_meta = patch.get("meta")
        if isinstance(p_meta, dict):
            meta = wd.setdefault("meta", {})
            if p_meta.get("title"):
                meta["title"] = str(p_meta["title"]).strip()[:48]
            if p_meta.get("closingQid") and str(p_meta["closingQid"]) in quotes_by_id:
                ref = quotes_by_id[str(p_meta["closingQid"])]
                meta["closingQuote"] = str(ref.get("text") or "").strip()
                meta["closingAttr"] = f"{ref.get('who', '')} · {ref.get('date', '')}".strip(" ·")
            else:
                if "closingQuote" in p_meta and p_meta["closingQuote"] is not None:
                    meta["closingQuote"] = str(p_meta["closingQuote"]).strip()
                if "closingAttr" in p_meta and p_meta["closingAttr"] is not None:
                    meta["closingAttr"] = str(p_meta["closingAttr"]).strip()

        # 2. Landmark updates (supports list of dicts with index/month OR dict keyed by month/index)
        p_lms = patch.get("landmarks")
        lm_entries = []
        if isinstance(p_lms, list):
            lm_entries = p_lms
        elif isinstance(p_lms, dict):
            for k, v in p_lms.items():
                if isinstance(v, dict):
                    item = dict(v)
                    if str(k).isdigit():
                        item.setdefault("index", int(k))
                    else:
                        item.setdefault("month", str(k))
                    lm_entries.append(item)

        for item in lm_entries:
            if not isinstance(item, dict):
                continue
            target_idx = None
            if isinstance(item.get("index"), int) and 0 <= item["index"] < len(landmarks):
                target_idx = item["index"]
            elif item.get("month") and str(item["month"]) in lm_idx_by_month:
                target_idx = lm_idx_by_month[str(item["month"])]
            if target_idx is None:
                continue

            lm = landmarks[target_idx]
            if item.get("title"):
                lm["title"] = clean_prose(item["title"])[:64]
            if "subtitle" in item and item["subtitle"] is not None:
                lm["subtitle"] = clean_prose(item["subtitle"])
            if isinstance(item.get("takeaways"), list):
                lm["takeaways"] = [clean_prose(t) for t in item["takeaways"] if str(t or "").strip()][:4]

            if isinstance(item.get("chapters"), list):
                clean_chs = []
                for ch in item["chapters"][:4]:
                    if not isinstance(ch, dict) or not str(ch.get("title") or "").strip():
                        continue
                    q_ref = resolve_quote_ref(ch, quotes_by_id)
                    ch_quote = q_ref["text"] if q_ref else str(ch.get("quote") or "").strip()
                    ch_qwho = (q_ref["who"] if q_ref else str(ch.get("quoteWho") or ch.get("who") or "").strip())
                    raw_srcs = ch.get("photoSrcs") if isinstance(ch.get("photoSrcs"), list) else ([ch["photo"]] if ch.get("photo") else [])
                    valid_srcs = [str(s) for s in raw_srcs if str(s) in photo_by_src][:4]
                    entry = {
                        "date": str(ch.get("date") or (q_ref["date"] if q_ref else "") or lm.get("date") or "").strip()[:10],
                        "title": clean_prose(ch.get("title"))[:64],
                        "summary": clean_prose(ch.get("summary") or ""),
                        "who": str(ch.get("who") or ch_qwho or "").strip(),
                    }
                    if ch_quote:
                        entry["quote"] = ch_quote
                    if ch_qwho and ch_quote:
                        entry["quoteWho"] = ch_qwho
                    if valid_srcs:
                        entry["photoSrcs"] = valid_srcs
                    clean_chs.append(entry)
                lm["chapters"] = clean_chs

            q_ref = resolve_quote_ref(item, quotes_by_id)
            if q_ref:
                lm["quote"] = q_ref["text"]
                lm["quoteWho"] = q_ref["who"]
                if q_ref["date"]:
                    lm["quoteDate"] = q_ref["date"]
            else:
                if "quote" in item and item["quote"] is not None:
                    lm["quote"] = str(item["quote"]).strip()
                if "quoteWho" in item and item["quoteWho"] is not None:
                    lm["quoteWho"] = str(item["quoteWho"]).strip()
                if "quoteDate" in item and item["quoteDate"] is not None:
                    lm["quoteDate"] = str(item["quoteDate"]).strip()

            if "photo" in item and item["photo"] is not None:
                p_src = str(item["photo"]).strip()
                if not p_src:
                    lm["photo"] = ""
                    lm["photoDate"] = ""
                    lm["photoCity"] = ""
                    lm["photoWho"] = ""
                elif p_src in photo_by_src:
                    p_obj = photo_by_src[p_src]
                    lm["photo"] = p_src
                    lm["photoDate"] = str(p_obj.get("date") or "")
                    lm["photoCity"] = str(p_obj.get("city") or "")
                    lm["photoWho"] = str(p_obj.get("who") or "")
            if "photoCaption" in item and item["photoCaption"] is not None:
                lm["photoCaption"] = clean_prose(item["photoCaption"])

            landmarks_updated += 1

        # 3. Peak Moments (AIM Highlights) — supports zero-copy burstId references!
        p_peaks = patch.get("peakMoments")
        if isinstance(p_peaks, list) and p_peaks:
            out_peaks = []
            for pm in p_peaks[:6]:
                if not isinstance(pm, dict):
                    continue
                base_burst = None
                if pm.get("burstId") is not None:
                    try:
                        base_burst = bursts_by_id.get(int(pm["burstId"]))
                    except (TypeError, ValueError):
                        base_burst = None
                lines = pm.get("lines") if isinstance(pm.get("lines"), list) and pm["lines"] else (base_burst.get("lines") if base_burst else [])
                if not lines:
                    continue
                p_src = str(pm.get("photo") or "").strip()
                if p_src and p_src not in photo_by_src:
                    p_src = ""
                entry = {
                    "tab": clean_prose(pm.get("tab") or pm.get("title") or "Highlight")[:24],
                    "title": clean_prose(pm.get("title") or pm.get("tab") or "Peak Moment")[:64],
                    "date": str(pm.get("date") or (base_burst.get("date") if base_burst else "") or "").strip(),
                    "stat": str(pm.get("stat") or (base_burst.get("stat") if base_burst else f"{len(lines)} msgs") or "").strip(),
                    "lines": [
                        {
                            "who": str(ln.get("who") or "").strip(),
                            "time": str(ln.get("time") or "").strip(),
                            "text": str(ln.get("text") or "").strip(),
                            **({"react": str(ln.get("react")).strip()} if ln.get("react") else {}),
                        }
                        for ln in lines[:14]
                        if isinstance(ln, dict) and str(ln.get("text") or "").strip()
                    ],
                }
                if p_src:
                    entry["photo"] = p_src
                    entry["photoLabel"] = clean_prose(pm.get("photoLabel") or "") or f"{photo_by_src[p_src].get('date', '')} photo"
                if entry["lines"]:
                    out_peaks.append(entry)
            if out_peaks:
                wd["peakMoments"] = out_peaks

        # 4. Core Principles — supports qid references + verbatim citations
        p_princ = patch.get("principles")
        if isinstance(p_princ, list) and p_princ:
            out_princ = []
            for idx, pr in enumerate(p_princ[:5]):
                if not isinstance(pr, dict) or not str(pr.get("rule") or "").strip():
                    continue
                cits = []
                for c in (pr.get("citations") or [])[:4]:
                    if not isinstance(c, dict):
                        continue
                    q_ref = resolve_quote_ref(c, quotes_by_id)
                    if q_ref:
                        badge = str(c.get("badge") or (f"{q_ref['reacts']} tapback{'s' if q_ref['reacts'] != 1 else ''}" if q_ref["reacts"] else "Standout line")).strip()
                        cits.append({
                            "who": q_ref["who"],
                            "date": q_ref["date"],
                            "badge": badge,
                            "quote": q_ref["text"],
                        })
                    elif str(c.get("quote") or "").strip():
                        cits.append({
                            "who": str(c.get("who") or "").strip(),
                            "date": str(c.get("date") or "").strip(),
                            "badge": str(c.get("badge") or "Standout line").strip(),
                            "quote": str(c.get("quote") or "").strip(),
                        })
                if not cits:
                    continue
                out_princ.append({
                    "num": f"{idx + 1:02d}",
                    "rule": clean_prose(pr.get("rule"))[:56],
                    "detail": clean_prose(pr.get("detail") or ""),
                    "citations": cits,
                })
            if out_princ:
                wd["principles"] = out_princ

    # Auto-sync monthlySummaries[] cleanly from landmarks[]
    synced_summaries = []
    for lm in landmarks:
        dl = str(lm.get("dateLabel") or lm.get("month") or "").strip()
        tl = str(lm.get("title") or "").strip()
        sub = str(lm.get("subtitle") or "").strip()
        if sub and "Local placeholder" not in sub:
            synced_summaries.append(f"{dl} · {tl}: {sub}"[:220])
        else:
            synced_summaries.append(f"{dl} · {tl} ({int(lm.get('msgCount') or 0)} texts)")
    wd["monthlySummaries"] = synced_summaries

    tmp = wrapped_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(wd, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, wrapped_path)

    val_ok = True
    val_errors = []
    if not skip_validate:
        env = dict(os.environ)
        deny_p = root / "scratch" / "denylist.txt"
        if deny_p.is_file() and "WRAPPED_DENYLIST_FILE" not in env:
            env["WRAPPED_DENYLIST_FILE"] = str(deny_p)
        res = subprocess.run(
            ["node", str(root / "scripts" / "validate-data.mjs")],
            cwd=str(root),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            val_ok = False
            try:
                vobj = json.loads(res.stdout or "{}")
                val_errors = vobj.get("errors") or [res.stderr.strip() or "validation_failed"]
            except Exception:
                val_errors = [res.stderr.strip() or res.stdout.strip() or "validation_failed"]

    return {
        "ok": val_ok,
        "landmarksUpdated": landmarks_updated,
        "peakMoments": len(wd.get("peakMoments") or []),
        "principles": len(wd.get("principles") or []),
        "validationErrors": val_errors,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Apply compact Step 4 synthesis JSON patches to data/wrapped-data.json.")
    parser.add_argument("patches", nargs="+", help="One or more JSON patch files to merge.")
    parser.add_argument("--root", default=str(REPO_ROOT), help="Chatwrap repo root.")
    parser.add_argument("--skip-validate", action="store_true", help="Skip running validate-data.mjs.")
    args = parser.parse_args(argv)

    result = apply_patches(
        pathlib.Path(args.root).resolve(),
        [pathlib.Path(p).resolve() for p in args.patches],
        skip_validate=args.skip_validate,
    )
    print(json.dumps(result))
    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
