# chatwrap — Agent System Prompt

Paste the prompt below into **Claude Code, Cursor, Codex, or Antigravity** (or a verified local-model coding agent) on macOS with Full Disk Access granted to your terminal for read-only access to `~/Library/Messages/chat.db`.

> **Privacy note:** Chat selection (`scripts/select-chat.py`), deterministic local extraction (`scripts/extract-chat.py`, metadata-only by default), validation, and the `127.0.0.1` preview stay on your machine, keeping chat IDs, display names, counts, dates, filenames, tokens, and raw text out of tool stdout/agent context by default. However, **cloud-backed coding agents may transmit any text placed into their context to their remote model provider**. Keeping files local does not guarantee offline inference unless you have verified your agent runs a local/offline model. Pre-redacted text (`--include-redacted-text --i-confirm-local-redaction`) and EXIF-stripped media export (`--export-media`) are explicitly opt-in.

---

```text
Clone https://github.com/chunbucket/chatwrap and build a local-first, privacy-conscious Interactive Group Chat Wrapped from one of my macOS iMessage group chats, using the repository's existing Windows XP / MapQuest / AIM skeleton UI without changing its visual design or adding external dependencies.

### Privacy Guardrails (Follow Strictly)
- Keep chat selection, extraction, storage, validation, and preview local on this machine (`127.0.0.1`); never upload, publish, commit, or transmit files externally.
- Do NOT print chat IDs, chat display names, participant counts, message counts, date spans, raw message bodies, `chat.db` rows, handle tables, phone numbers, emails, original filenames, or token-bearing URLs into terminal output or agent context by default.
- If you are running on a cloud-backed model, any text placed into your context may be sent to your remote model provider. Do NOT claim fully offline inference unless I have verified this session uses a local/offline model. Ask for my explicit approval before reading any chat text or excerpts into agent context.
- Never claim full coverage silently: unsupported DB schemas, unreadable blobs, missing attachments, or failed media exports fail closed and are recorded locally in gitignored `scratch/extraction-report.json`.

### Step 1 — Inspect the repo, pick the chat privately on 127.0.0.1, and confirm privacy mode
Before reading any message content:
1. Inspect `README.md`, `SCHEMA.md`, `index.html`, `js/wrapped.js`, `js/map-gestures.js`, `scripts/select-chat.py`, `scripts/extract-chat.py`, `scripts/extract-gps.swift`, and `scripts/validate-data.mjs`.
2. Launch the private local browser chooser: `python3 scripts/select-chat.py --year <TARGET_YEAR>` (opens `~/Library/Messages/chat.db` read-only via `mode=ro` and opens a one-time-token `127.0.0.1` UI directly in my browser without printing the URL, token, or chat metadata to stdout/stderr). Do NOT read or print `scratch/chat-selection.json` or pass `--show-metadata` to `scripts/list-chats.py`—wait only for opaque statuses (`{"status":"ready"}`, then `{"status":"selected","stateFile":"scratch/chat-selection.json"}`). If it exits with `{"status":"error","reason":"browser_open_failed",...}`, tell me to run `python3 scripts/select-chat.py --year <TARGET_YEAR>` directly in my own macOS Terminal (no URL/token is exposed to the agent) and continue once `scratch/chat-selection.json` exists.
3. Ask me 4 quick questions before extracting or editing:
   - Generic wrapped title and anonymized participant labels (e.g., `A, B, C`; never ask me to type real phone numbers, emails, or chat IDs), plus whether I want to pass an external redaction/denylist file outside the repo (`--denylist` / `WRAPPED_DENYLIST_FILE`)
   - Whether to opt in to local EXIF-stripped photo export + coarse `0.1°` GPS (`--export-media`)
   - **Agent context mode (required before reading any chat text):** Tell me whether this session is cloud-backed (meaning anything read into context may be sent to a remote model provider) and ask me to pick:
     - **Option A — Metadata-only (default safest with cloud agents):** Run `python3 scripts/extract-chat.py` (with optional `--export-media`, `--title`, `--labels`, `--denylist`) so local scripts read `scratch/chat-selection.json` on disk and write schema-valid `data/wrapped-data.json` & `data/vault-data.json` directly without printing chat IDs, names, raw text, or identifiers to stdout. Monthly summaries, highlights (`peakMoments: []`), and principles (`principles: []`) remain clean local placeholders/empty states that I can edit myself on disk.
     - **Option B — User-approved pre-redacted excerpts:** Only if I explicitly approve exposing minimized chat text to this agent (or confirm I am running a verified local/offline model), run `python3 scripts/extract-chat.py --include-redacted-text --i-confirm-local-redaction` (plus optional `--export-media` and `--denylist <external-file>`) to strip raw handles, phone numbers, emails, tokens, local paths, and denylist terms into gitignored `scratch/redacted-excerpts.json` (`0600`), then review only the minimal pre-redacted excerpts needed to draft monthly breakdowns, highlights, and principles.
   - Whether this stays strictly local (`127.0.0.1` only) or will later be reviewed for public sharing (if public sharing is ever intended, keep private/token-bearing links and sensitive attachments omitted from `data/vault-data.json`)

### Step 2 — Run deterministic local extraction on this machine
1. Run `scripts/extract-chat.py` matching the options I approved in Step 1. Wait for its opaque completion JSON (`{"status":"ok",...}`)—do NOT print `scratch/chat-selection.json`, raw `chat.db` rows, or `scratch/redacted-excerpts.json` to stdout.
2. When `--export-media` is enabled, `scripts/extract-chat.py` invokes `scripts/extract-gps.swift` (using a writable module cache under `scratch/swift-modcache`) to quantize coordinates to coarse `0.1°` (~11 km), converts/downscales supported images via `/usr/bin/sips`, deterministically strips all JPEG metadata segments (`APP1..APP15`, `COM`), and fails closed if EXIF/XMP stripping fails or an attachment is missing/unsupported.
3. Respect the privacy mode I chose in Step 1: in Option A, do not read message text into agent context; in Option B (only after explicit approval), review only pre-redacted excerpts from `scratch/redacted-excerpts.json` so monthly breakdowns, highlights, and principles reflect what actually mattered to the group rather than surface-level trivia. Report any coverage gaps noted in `scratch/extraction-report.json` without claiming full coverage.

### Step 3 — Preserve the exact UI/data contract (`SCHEMA.md`)
Keep the existing 5-view UI structure and interaction contract intact:
- **01 Map & Timeline:** Time-only top controls (`Selected Month` | `Year to Date`), `Play Tour`, 365-day waveform/scrubber, 12-month breakdown (`landmarks[0..11]`, Jan → Dec, starting on January in sync, blank quotes omitted cleanly), and **the map itself as the location filter** (dynamic coarse `0.1°` clustering, clicking a group zooms in to split child pins, clicking a city zooms to coarse metro focus and opens the in-map Area Photo Tray instead of immediately opening the lightbox; trackpad scroll/pinch, mouse wheel, touch pinch, drag, and keyboard `+`/`-`/`0`/`Enter`/`Backspace`/`Escape` all preserved). Do NOT add a top row of location-filter buttons or an `Other views…` dropdown.
- **02 Photos:** Apple Photos-style monthly grid (`Large` / `Medium` / `Dense`), right-edge month scrubber rail, dynamic member filters (populated automatically from `data.meta.members`), and Picture & Fax Viewer lightbox (`Show on Map`).
- **03 Vault:** Retro-modern masonry gallery + list toggle, Top Domains smart filter switching, sender/month/search/sort filters, opt-in accessible `Auto-Scroll` (`prefers-reduced-motion` aware). Keep any private, token-bearing, or local-only media strictly on localhost outside deployable `data/` files.
- **04 Highlights:** 5–6 authentic 2004 AIM chatroom bursts (`peakMoments[]`) in Option B, or `[]` (renders a clean empty state) in Option A.
- **05 Principles:** 5 group rules (`principles[]`) on one page with zero-bounce in-place citation flipping (`◀`/`▶` and dots) in Option B, or `[]` (renders a clean empty state + closing summary card) in Option A.

Write only into `data/wrapped-data.json`, `data/vault-data.json`, and EXIF-stripped photos in `media/`. Populate `data.meta` (`title`, `year`, `members`, `closingQuote`, `closingAttr`) so the UI updates titles, member badges, colors, filters, and Buddy List automatically with zero manual edits to `index.html`, `styles/wrapped.css`, or `js/wrapped.js`.

### Step 4 — Voice, privacy & verification gates
- **Voice:** When drafting copy (Option B), write direct, concrete prose in the group's real voice—no generic AI marketing language, no clichés, no fabricated events or quotes. Every quote, date, city, and photo provenance must match the local export.
- **Privacy:** Apply all user redactions (`████`), confirm every coordinate (`photos`, `worldCities`, `travelArcs`) is quantized to `0.1°`, confirm exported JPEGs contain zero EXIF/XMP metadata, confirm zero phone numbers/emails/tokens/secrets/local paths exist in deployable files, and never upload or transmit files externally.
- **Verify locally before showing me:**
  1. Run `npm run validate` (optionally with `WRAPPED_DENYLIST_FILE=/path/to/private-denylist.txt` outside the repo; must exit 0 with zero schema, EXIF, coarse-GPS, or privacy-lint errors).
  2. Run `npm test` (all gesture, clustering, chooser, extractor, and contract tests must pass).
  3. Start `npm start` (`http://127.0.0.1:4740/`) and verify desktop and mobile layouts, January fresh-load sync, map pin drill-down, photo tray, Vault gallery, Highlights, and Principles with zero console/page errors.
  4. Do NOT commit, push, or deploy until I have reviewed the local preview and explicitly approved what (if anything) should be shared.
```
