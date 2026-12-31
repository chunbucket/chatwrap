# chatwrap — Agent System Prompt

Paste the prompt below into **Claude Code, Cursor, Codex, or Antigravity** (or a verified local-model coding agent) on macOS with Full Disk Access granted to your terminal for read-only access to `~/Library/Messages/chat.db`.

> **Privacy note:** Chat selection (`scripts/select-chat.py`), deterministic local extraction (`scripts/extract-chat.py`, metadata-only by default), validation, and the `127.0.0.1` preview stay on your machine, keeping chat IDs, display names, counts, dates, filenames, denylist words, tokens, and raw text out of tool stdout/agent context by default. However, **cloud-backed coding agents may transmit any text placed into their context to their remote model provider**. Keeping files local does not guarantee offline inference unless you have verified your agent runs a local/offline model. Full Wrapped mode requires checking the explicit consent box in the local browser chooser (or passing `--include-redacted-text --i-confirm-local-redaction`).

---

```text
Clone https://github.com/chunbucket/chatwrap and build a local-first, privacy-conscious Interactive Group Chat Wrapped from one of my macOS iMessage group chats, using the repository's existing Windows XP / MapQuest / AIM skeleton UI without changing its visual design or adding external dependencies.

### Privacy Guardrails (Follow Strictly)
- Keep chat selection, extraction, storage, validation, and preview local on this machine (`127.0.0.1`); never upload, publish, commit, or transmit files externally.
- Do NOT print chat IDs, chat display names, participant counts, message counts, date spans, raw message bodies, `chat.db` rows, handle tables, phone numbers, emails, denylist words, original filenames, or token-bearing URLs into terminal output or agent context by default.
- If you are running on a cloud-backed model, any text placed into your context may be sent to your remote model provider. Do NOT claim fully offline inference unless I have verified this session uses a local/offline model. Never read message text unless I explicitly selected Full Wrapped + checked the consent box in the local chooser (or explicitly approved Option B).
- Never claim full coverage silently: unsupported DB schemas, unreadable blobs, missing attachments, or failed media exports fail closed and are recorded locally in gitignored `scratch/extraction-report.json`.

### Step 1 — Inspect the repo, start the local preview server, and launch the 1-window XP chat picker
Before reading any message content:
1. Inspect `README.md`, `SCHEMA.md`, `index.html`, `loading.html`, `serve.mjs`, `js/wrapped.js`, `js/map-gestures.js`, `scripts/select-chat.py`, `scripts/extract-chat.py`, `scripts/extract-gps.swift`, and `scripts/validate-data.mjs`.
2. Start the local preview server in the background: `npm start` (`http://127.0.0.1:4740/`).
3. Launch the private 1-window local XP browser chooser:
   `python3 scripts/select-chat.py --year <TARGET_YEAR> --loading-url http://127.0.0.1:4740/loading.html`
   This opens `~/Library/Messages/chat.db` read-only (`mode=ro`) and opens a one-time-token `127.0.0.1` UI directly in my browser without printing the URL, token, or chat metadata to stdout/stderr. Inside that single window I will pick my group chat, photo export and initials toggles, and **Full Wrapped (default, with explicit consent checkbox)** vs. **Metadata-Only**, then click **Build My Wrapped →** (which immediately transitions my browser tab to the live Windows XP loading screen at `http://127.0.0.1:4740/loading.html`).
4. Do NOT read or print `scratch/chat-selection.json`, `scratch/denylist.txt`, or pass `--show-metadata` to `scripts/list-chats.py`—wait only for the opaque completion JSON (`{"status":"selected","stateFile":"scratch/chat-selection.json","mode":...}`). If it exits with `{"status":"error","reason":"browser_open_failed",...}`, tell me to run `python3 scripts/select-chat.py --year <TARGET_YEAR> --loading-url http://127.0.0.1:4740/loading.html` directly in my own macOS Terminal (no URL/token is exposed to the agent) and continue once `scratch/chat-selection.json` exists.

### Step 2 — Run deterministic local extraction on this machine
1. Run `python3 scripts/extract-chat.py --from-selection` and wait for its opaque completion JSON (`{"status":"ok",...}`). Do NOT print `scratch/chat-selection.json`, raw `chat.db` rows, or `scratch/redacted-excerpts.json` to stdout.
2. When photo export is enabled, `scripts/extract-chat.py` invokes `scripts/extract-gps.swift` (using a writable module cache under `scratch/swift-modcache`) to quantize coordinates to coarse `0.1°` (~11 km), maps coarse coordinates to offline metro labels without network geocoding, converts/downscales supported images via `/usr/bin/sips`, deterministically strips all JPEG metadata segments (`APP1..APP15`, `COM`), and fails closed if EXIF/XMP stripping fails or an attachment is missing/unsupported.
3. Respect the mode I chose in the browser:
   - **Option A (`metadata_only`):** Do NOT read message text into agent context. `scripts/extract-chat.py` already marks `scratch/build-status.json` as `"ready"` so my XP loading screen auto-redirects straight into the Wrapped preview (`peakMoments: []`, `principles: []`, clean local placeholders).
   - **Option B (`full_consented` — only when explicitly approved in the browser consent box):** Read `topReactedQuotes`, `peakBursts`, and `monthlyTopQuotes` from gitignored `scratch/redacted-excerpts.json` (never raw `chat.db`). First synthesize each member's real recurring arcs, obsessions, and running jokes, and **automatically identify any employers, companies, or sensitive workplace names mentioned in the chat and redact them with `████`** (so the user does not have to maintain a manual denylist up front). Then populate `data/wrapped-data.json` with a fitting group title, 12 source-backed monthly breakdowns (`landmarks[0..11]` + `monthlySummaries[0..11]`), 5–6 genuine 5-minute chaos bursts (`peakMoments[]`, 8–14 lines with real `HH:MM` timestamps and tapback badges—only attach a photo if it matches that burst), 5 sharp, specific `principles[]` backed by the group's highest-reacted quotes, and `meta.closingQuote` / `closingAttr`. Keep `data/vault-data.json` free of sensitive/tokenized URLs.

### Step 3 — Preserve the exact UI/data contract (`SCHEMA.md`)
Keep the existing 5-view UI structure and interaction contract intact:
- **01 Map & Timeline:** Time-only top controls (`Selected Month` | `Year to Date`), `Play Tour`, 365-day waveform/scrubber, 12-month breakdown (`landmarks[0..11]`, Jan → Dec, starting on January in sync, blank quotes omitted cleanly), and **the map itself as the location filter** (dynamic coarse `0.1°` clustering, clicking a group zooms in to split child pins, clicking a city zooms to coarse metro focus and opens the in-map Area Photo Tray instead of immediately opening the lightbox; trackpad scroll/pinch, mouse wheel, touch pinch, drag, and keyboard `+`/`-`/`0`/`Enter`/`Backspace`/`Escape` all preserved). Do NOT add a top row of location-filter buttons or an `Other views…` dropdown.
- **02 Photos:** Apple Photos-style monthly grid (`Large` / `Medium` / `Dense`), right-edge month scrubber rail, dynamic member filters (populated automatically from `data.meta.members`), and Picture & Fax Viewer lightbox (`Show on Map`).
- **03 Vault:** Retro-modern masonry gallery + list toggle, Top Domains smart filter switching, sender/month/search/sort filters, opt-in accessible `Auto-Scroll` (`prefers-reduced-motion` aware). Keep any private, token-bearing, or local-only media strictly on localhost outside deployable `data/` files.
- **04 Highlights:** 5–6 authentic 2004 AIM chatroom bursts (`peakMoments[]`) in Option B, or `[]` (renders a clean empty state) in Option A.
- **05 Principles:** 5 group rules (`principles[]`) on one page with zero-bounce in-place citation flipping (`◀`/`▶` and dots) in Option B, or `[]` (renders a clean empty state + closing summary card) in Option A.

Write only into `data/wrapped-data.json`, `data/vault-data.json`, and EXIF-stripped photos in `media/`. Populate `data.meta` (`title`, `year`, `members`, `closingQuote`, `closingAttr`) so the UI updates titles, member badges, colors, filters, and Buddy List automatically with zero manual edits to `index.html`, `styles/wrapped.css`, or `js/wrapped.js`.

### Step 4 — Voice, privacy, verification gates & launch
- **Voice (strict anti-slop rules):** When drafting copy (Option B), write plain, dry, specific prose in the group's actual voice. Banned AI tells: NO em-dashes (`—`), NO "Not X, but Y" or "Half the chat... the other half..." contrasts, NO rule-of-three wrap-up punchlines ("take the hit, crack a joke, keep building"), NO Substack/LinkedIn headlines, and NO spliced quotes with `...`. Keep principle titles short (3–6 words) and descriptions to 1 plain factual sentence. Ground every principle in unmodified single-message quotes from `topReactedQuotes` and every highlight in an authentic rapid-fire burst from `peakBursts`.
- **Privacy:** Apply all user redactions (`████`), confirm every coordinate (`photos`, `worldCities`, `travelArcs`) is quantized to `0.1°`, confirm exported JPEGs contain zero EXIF/XMP metadata, confirm zero phone numbers/emails/tokens/secrets/local paths exist in deployable files, and never upload or transmit files externally.
- **Verify locally & flip the loading screen into the finished Wrapped:**
  1. Run `npm run validate` (with `WRAPPED_DENYLIST_FILE=scratch/denylist.txt` if a local denylist was created; must exit 0 with zero schema, EXIF, coarse-GPS, or privacy-lint errors).
  2. Write `{"phase":"ready","step":5,"totalSteps":5,"label":"Your Wrapped is ready — opening now!"}` to `scratch/build-status.json` so my open `http://127.0.0.1:4740/loading.html` tab automatically opens the finished Wrapped at `http://127.0.0.1:4740/`.
  3. Report any coverage gaps recorded in `scratch/extraction-report.json` without claiming full coverage, and do NOT commit, push, or deploy until I have reviewed the local preview and explicitly approved what (if anything) should be shared.
```
