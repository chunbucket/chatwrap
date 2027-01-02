#!/usr/bin/env python3
"""
Fast, read-only local query helper for Chatwrap's Merlin companion agent.
Mines active wrapped-data.json, optional vault-data.json, and optional
pre-redacted scratch/redacted-excerpts.json without ever touching chat.db.

Outputs compact, high-signal JSON designed for LLM semantic reasoning.
"""
import argparse
import json
import os
import re
import sys
from collections import Counter


def load_json(path):
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def norm_text(s):
    return re.sub(r"\s+", " ", str(s or "")).strip().lower()


def clip(s, n=220):
    t = re.sub(r"\s+", " ", str(s or "")).strip()
    return t if len(t) <= n else t[: n - 1].rstrip() + "…"


def tokenize(q):
    return [w for w in re.findall(r"[a-z0-9']+", str(q or "").lower()) if len(w) >= 2]


def find_vault_path(wrapped_path, explicit_vault):
    if explicit_vault and os.path.isfile(explicit_vault):
        return explicit_vault
    cand = os.path.join(os.path.dirname(os.path.abspath(wrapped_path)), "vault-data.json")
    return cand if os.path.isfile(cand) else None


def get_principle_rule(p):
    return str(p.get("rule") or p.get("title") or "").strip()


def get_principle_detail(p):
    return str(p.get("detail") or p.get("desc") or "").strip()


def get_citation_quote(c):
    return str(c.get("quote") or c.get("text") or "").strip()


def get_photo_who(ph):
    return str(ph.get("who") or ph.get("sender") or "").strip()


def get_vault_items(vault):
    if not vault:
        return []
    if isinstance(vault, list):
        return [x for x in vault if isinstance(x, dict)]
    out = []
    for k in ("links", "files", "items"):
        arr = vault.get(k)
        if isinstance(arr, list):
            out.extend(x for x in arr if isinstance(x, dict))
    return out


def collect_cited_texts(wd):
    cited = set()
    for p in wd.get("principles") or []:
        for c in p.get("citations") or []:
            t = norm_text(get_citation_quote(c))
            if t:
                cited.add(t)
    return cited


def mode_principles_candidates(wd, excerpts, vault):
    cited = collect_cited_texts(wd)
    existing = [
        {
            "num": p.get("num") or f"{i + 1:02d}",
            "rule": get_principle_rule(p),
            "detail": get_principle_detail(p),
            "citationsCount": len(p.get("citations") or []),
        }
        for i, p in enumerate(wd.get("principles") or [])
    ]

    unused_top_quotes = []
    seen = set(cited)

    def add_quote(bucket, item, limit):
        if len(bucket) >= limit:
            return
        txt = str(item.get("text") or item.get("quote") or "").strip()
        nt = norm_text(txt)
        if not nt or len(nt) < 12 or nt in seen:
            return
        seen.add(nt)
        entry = {
            "who": item.get("who") or item.get("sender") or "",
            "date": item.get("date") or "",
            "text": clip(txt, 240),
        }
        if item.get("reactions") or item.get("reacts"):
            entry["reactions"] = item.get("reactions") or item.get("reacts")
        if item.get("replies"):
            entry["replies"] = item["replies"]
        if item.get("month"):
            entry["month"] = item["month"]
        bucket.append(entry)

    source = "wrapped_and_vault_only"
    unused_monthly = []
    unused_bursts = []

    if excerpts:
        source = "redacted_excerpts"
        for q in excerpts.get("topReactedQuotes") or []:
            add_quote(unused_top_quotes, q, 45)
        mtq = excerpts.get("monthlyTopQuotes") or {}
        if isinstance(mtq, dict):
            for mo, items in sorted(mtq.items()):
                for q in (items or [])[:4]:
                    q2 = dict(q)
                    q2.setdefault("month", mo)
                    add_quote(unused_monthly, q2, 24)
        used_burst_dates = {str(pm.get("date") or "") for pm in (wd.get("peakMoments") or [])}
        for b in excerpts.get("peakBursts") or []:
            if len(unused_bursts) >= 8:
                break
            b_date = str(b.get("date") or "")
            lines = b.get("lines") or b.get("messages") or []
            if not lines:
                continue
            unused_bursts.append({
                "date": b_date,
                "alreadyInHighlights": b_date in used_burst_dates,
                "lineCount": len(lines),
                "sample": [
                    f"{ln.get('who', '')}: {clip(ln.get('text', ''), 120)}"
                    for ln in lines[:6]
                ],
            })

    # Always include rich quotes/themes from wrapped-data landmarks, peakMoments, photos, and vault
    landmark_themes = []
    for lm in wd.get("landmarks") or []:
        q = str(lm.get("quote") or "").strip()
        landmark_themes.append({
            "month": lm.get("month", ""),
            "city": lm.get("city", ""),
            "title": lm.get("title", ""),
            "subtitle": clip(lm.get("subtitle", ""), 180),
            "quote": clip(q, 180) if q else "",
            "quoteWho": lm.get("quoteWho", ""),
            "quoteDate": lm.get("quoteDate") or lm.get("date") or "",
        })

    burst_lines = []
    for pm in wd.get("peakMoments") or []:
        for ln in pm.get("lines") or []:
            txt = str(ln.get("text") or "").strip()
            nt = norm_text(txt)
            if len(nt) >= 16 and nt not in seen:
                seen.add(nt)
                burst_lines.append({
                    "who": ln.get("who", ""),
                    "date": pm.get("date", ""),
                    "moment": pm.get("title", ""),
                    "text": clip(txt, 200),
                    "react": ln.get("react", ""),
                })

    photo_captions = []
    for ph in wd.get("photos") or []:
        cap = str(ph.get("caption") or "").strip()
        if cap and len(cap) >= 12:
            photo_captions.append({
                "date": ph.get("date", ""),
                "who": get_photo_who(ph),
                "city": ph.get("city", ""),
                "caption": clip(cap, 120),
                "reacts": ph.get("reacts", 0),
            })

    vault_domains = []
    vault_highlights = []
    if vault:
        items = get_vault_items(vault)
        dom_counts = Counter()
        for it in items:
            dom = str(it.get("dom") or it.get("domain") or "").strip()
            if dom:
                dom_counts[dom] += 1
            msg = str(it.get("note") or it.get("message") or it.get("title") or "").strip()
            if len(msg) >= 14 and len(vault_highlights) < 16:
                vault_highlights.append({
                    "who": it.get("who") or it.get("sender") or "",
                    "date": it.get("date") or "",
                    "domain": dom,
                    "cat": it.get("cat") or "",
                    "text": clip(msg, 140),
                    "reacts": it.get("reacts", 0),
                })
        vault_domains = [{"domain": d, "count": c} for d, c in dom_counts.most_common(12)]

    return {
        "mode": "principles-candidates",
        "source": source,
        "existingPrinciples": existing,
        "unusedTopReactedQuotes": unused_top_quotes,
        "unusedMonthlyQuotes": unused_monthly,
        "unusedPeakBursts": unused_bursts,
        "landmarkThemes": landmark_themes,
        "highlightLines": burst_lines[:24],
        "photoCaptionsSample": photo_captions[:20],
        "topVaultDomains": vault_domains,
        "vaultHighlights": vault_highlights,
    }


def mode_highlights_candidates(wd, excerpts):
    existing = [
        {
            "tab": pm.get("tab", ""),
            "date": pm.get("date", ""),
            "title": pm.get("title", ""),
            "lines": len(pm.get("lines") or []),
        }
        for pm in (wd.get("peakMoments") or [])
    ]
    used_dates = {pm["date"] for pm in existing}
    candidates = []
    if excerpts:
        for b in excerpts.get("peakBursts") or []:
            lines = b.get("lines") or b.get("messages") or []
            if not lines:
                continue
            d = str(b.get("date") or "")
            candidates.append({
                "date": d,
                "alreadyUsed": d in used_dates,
                "lineCount": len(lines),
                "lines": [
                    {
                        "who": ln.get("who", ""),
                        "time": ln.get("time") or ln.get("t") or "",
                        "text": clip(ln.get("text", ""), 160),
                        "react": ln.get("react", ""),
                    }
                    for ln in lines[:12]
                ],
            })
            if len(candidates) >= 10:
                break
    return {
        "mode": "highlights-candidates",
        "source": "redacted_excerpts" if excerpts else "wrapped_only",
        "existingHighlights": existing,
        "candidateBursts": candidates,
    }


def mode_month(wd, excerpts, vault, month):
    lm = next((x for x in (wd.get("landmarks") or []) if x.get("month") == month), None)
    summary = next((x for x in (wd.get("monthlySummaries") or []) if x.get("month") == month), None)
    photos = [
        {
            "src": p.get("src", ""),
            "date": p.get("date", ""),
            "who": get_photo_who(p),
            "city": p.get("city", ""),
            "caption": clip(p.get("caption", ""), 140),
            "reacts": p.get("reacts", 0),
        }
        for p in (wd.get("photos") or [])
        if str(p.get("date") or "").startswith(month) or p.get("month") == month
    ]
    moments = [
        pm for pm in (wd.get("peakMoments") or [])
        if str(pm.get("date") or "").startswith(month)
    ]
    quotes = []
    if excerpts:
        mtq = excerpts.get("monthlyTopQuotes") or {}
        if isinstance(mtq, dict) and month in mtq:
            quotes = [
                {
                    "who": q.get("who", ""),
                    "date": q.get("date", ""),
                    "reactions": q.get("reactions", 0),
                    "text": clip(q.get("text", ""), 220),
                }
                for q in (mtq.get(month) or [])[:15]
            ]
    vault_items = []
    if vault:
        for it in get_vault_items(vault):
            if str(it.get("date") or "").startswith(month) or it.get("month") == month:
                vault_items.append({
                    "who": it.get("who") or it.get("sender") or "",
                    "date": it.get("date") or "",
                    "domain": it.get("dom") or it.get("domain") or "",
                    "cat": it.get("cat") or "",
                    "text": clip(it.get("note") or it.get("message") or it.get("title") or "", 140),
                })
                if len(vault_items) >= 12:
                    break
    return {
        "mode": "month",
        "month": month,
        "landmark": lm,
        "summary": summary,
        "photoCount": len(photos),
        "photos": photos[:18],
        "peakMoments": moments,
        "monthlyTopQuotes": quotes,
        "vaultItems": vault_items,
    }


def mode_member(wd, excerpts, vault, who):
    needle = who.strip().lower()
    matches_who = lambda s: needle and (needle == str(s or "").strip().lower() or needle in str(s or "").strip().lower())

    quotes = []
    seen = set()

    def add_q(src, q_who, date, text, reactions=0):
        nt = norm_text(text)
        if not nt or nt in seen:
            return
        seen.add(nt)
        quotes.append({"source": src, "who": q_who, "date": date, "reactions": reactions, "text": clip(text, 220)})

    if excerpts:
        for q in excerpts.get("topReactedQuotes") or []:
            if matches_who(q.get("who")):
                add_q("top_reacted", q.get("who"), q.get("date", ""), q.get("text", ""), q.get("reactions", 0))
                if len(quotes) >= 20:
                    break
    for p in wd.get("principles") or []:
        for c in p.get("citations") or []:
            if matches_who(c.get("who")):
                add_q("principle", c.get("who"), c.get("date", ""), get_citation_quote(c))
    for pm in wd.get("peakMoments") or []:
        for ln in pm.get("lines") or []:
            if matches_who(ln.get("who")):
                add_q("highlight", ln.get("who"), pm.get("date", ""), ln.get("text", ""))
    for lm in wd.get("landmarks") or []:
        if matches_who(lm.get("quoteWho")):
            add_q("landmark", lm.get("quoteWho"), lm.get("quoteDate") or lm.get("month", ""), lm.get("quote", ""))

    photos = [
        {"src": p.get("src", ""), "date": p.get("date", ""), "city": p.get("city", ""), "caption": clip(p.get("caption", ""), 120)}
        for p in (wd.get("photos") or [])
        if matches_who(get_photo_who(p))
    ]
    return {
        "mode": "member",
        "who": who,
        "quoteCount": len(quotes),
        "quotes": quotes[:24],
        "photoCount": len(photos),
        "photosSample": photos[:12],
    }


def mode_search(wd, excerpts, vault, query, month="", who=""):
    terms = tokenize(query)
    who_l = who.strip().lower()
    hits = []
    seen = set()

    def score_and_add(source, sender, date, text, extra=None, reactions=0):
        if month and not str(date or "").startswith(month):
            return
        if who_l and who_l not in str(sender or "").lower():
            return
        hay = f"{sender} {text} {extra or ''}".lower()
        if terms:
            matched = sum(1 for t in terms if t in hay)
            if matched == 0:
                return
            score = matched * 10 + (6 if query.lower() in hay else 0) + min(int(reactions or 0), 10)
        else:
            score = 1 + min(int(reactions or 0), 10)
        key = (source, norm_text(text)[:80])
        if key in seen:
            return
        seen.add(key)
        item = {
            "score": score,
            "source": source,
            "who": sender or "",
            "date": date or "",
            "text": clip(text, 220),
        }
        if reactions:
            item["reactions"] = reactions
        if extra:
            item["meta"] = extra
        hits.append(item)

    if excerpts:
        for q in excerpts.get("topReactedQuotes") or []:
            score_and_add("top_reacted", q.get("who"), q.get("date"), q.get("text"), reactions=q.get("reactions", 0))
        for ex in excerpts.get("excerpts") or []:
            score_and_add("excerpt", ex.get("who"), ex.get("date"), ex.get("text"), reactions=ex.get("reactions", 0))
    for lm in wd.get("landmarks") or []:
        score_and_add("landmark", lm.get("quoteWho"), lm.get("date") or lm.get("month"), f"{lm.get('title', '')}: {lm.get('subtitle', '')} {lm.get('quote', '')}", extra=lm.get("city"))
    for pm in wd.get("peakMoments") or []:
        for ln in pm.get("lines") or []:
            score_and_add("highlight", ln.get("who"), pm.get("date"), ln.get("text"), extra=pm.get("title"))
    for p in wd.get("principles") or []:
        score_and_add("principle", "", "", f"{get_principle_rule(p)}: {get_principle_detail(p)}")
        for c in p.get("citations") or []:
            score_and_add("principle_citation", c.get("who"), c.get("date"), get_citation_quote(c), extra=get_principle_rule(p))
    for ph in wd.get("photos") or []:
        if ph.get("caption"):
            score_and_add("photo", get_photo_who(ph), ph.get("date"), ph.get("caption"), extra=f"{ph.get('city', '')}", reactions=ph.get("reacts", 0))
    if vault:
        for it in get_vault_items(vault):
            score_and_add(
                "vault",
                it.get("who") or it.get("sender"),
                it.get("date"),
                it.get("note") or it.get("message") or it.get("title") or "",
                extra=it.get("dom") or it.get("domain") or it.get("cat"),
                reactions=it.get("reacts", 0),
            )

    hits.sort(key=lambda x: (-x["score"], x["date"]))
    return {
        "mode": "search",
        "query": query,
        "month": month,
        "who": who,
        "source": "redacted_excerpts" if excerpts else "wrapped_and_vault_only",
        "totalMatches": len(hits),
        "results": hits[:25],
    }


def main():
    ap = argparse.ArgumentParser(description="Read-only local query helper for Chatwrap Merlin agent.")
    ap.add_argument("--wrapped", required=True, help="Path to active wrapped-data.json")
    ap.add_argument("--excerpts", default="", help="Optional path to redacted-excerpts.json")
    ap.add_argument("--vault", default="", help="Optional path to vault-data.json")
    ap.add_argument(
        "--mode",
        required=True,
        choices=["principles-candidates", "highlights-candidates", "search", "month", "member"],
    )
    ap.add_argument("--q", default="", help="Search query (for --mode search)")
    ap.add_argument("--month", default="", help="Month YYYY-MM (for --mode month or search)")
    ap.add_argument("--who", default="", help="Member name/label (for --mode member or search)")
    args = ap.parse_args()

    wd = load_json(args.wrapped)
    if not wd:
        print(json.dumps({"ok": False, "error": "wrapped_not_found"}))
        sys.exit(1)

    excerpts = load_json(args.excerpts) if args.excerpts else None
    vault = load_json(find_vault_path(args.wrapped, args.vault))

    if args.mode == "principles-candidates":
        out = mode_principles_candidates(wd, excerpts, vault)
    elif args.mode == "highlights-candidates":
        out = mode_highlights_candidates(wd, excerpts)
    elif args.mode == "month":
        out = mode_month(wd, excerpts, vault, args.month)
    elif args.mode == "member":
        out = mode_member(wd, excerpts, vault, args.who)
    else:
        out = mode_search(wd, excerpts, vault, args.q, month=args.month, who=args.who)

    out["ok"] = True
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
