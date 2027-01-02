# chatwrap

Turn any macOS iMessage group chat or DM into an interactive Windows XP / MapQuest / 2004 AIM year-in-review — **local-first extraction & preview, zero build step, zero npm install**.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/00-picker.jpg" alt="chatwrap private 127.0.0.1 Windows XP local chat selector" />
      <br /><sub><strong>1. Private Local Chat Selector</strong> — read-only <code>127.0.0.1</code> chooser for group chats &amp; DMs.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/00-loading.jpg" alt="chatwrap Windows XP segmented green loading screen" />
      <br /><sub><strong>2. Live Windows XP Loader</strong> — tracks extraction, EXIF stripping &amp; coarse <code>0.1°</code> pinning in real time.</sub>
    </td>
  </tr>
</table>

<p>
  <img src="docs/screenshots/01-map.jpg" alt="Chatwrap — MapQuest Atlas & 365-Day Timeline (WAGMI 2026 synthetic demo)" />
  <br /><sub><strong>3. Interactive MapQuest Atlas &amp; 365-Day Timeline</strong> — <code>WAGMI 2026</code> synthetic demo (9.1k texts, 150 mapped Polaroids, 16 coarse <code>0.1°</code> cities, 15 flight arcs).</sub>
</p>

Ships with synthetic demo fixtures (`WAGMI 2026`) so you can preview the UI right away, plus a one-copy prompt below that opens a private `127.0.0.1` Windows XP chat picker, animates through a retro XP loading screen while running deterministic local extraction (`scripts/extract-chat.py`), and auto-opens your finished archive on `127.0.0.1`.

> **Privacy note on cloud-backed agents:** `chatwrap`'s scripts, validation, and preview server (`127.0.0.1`) keep your files local and never upload data on their own. However, if you use a **cloud-backed coding agent** (such as Claude Code, Cursor, Codex, or Antigravity) and opt into **Full Wrapped** mode, **any pre-redacted excerpts placed into the agent's context may be transmitted to its remote model provider**. Local files and avoiding explicit uploads do not guarantee offline inference. By default, chat selection happens in a private `127.0.0.1` browser window (`scripts/select-chat.py`) and defaults to **Metadata-Only** (`scripts/extract-chat.py`), keeping chat IDs, display names, counts, dates, filenames, denylist terms, tokens, and raw text out of tool stdout and agent context. Full Wrapped narrative mode requires checking the explicit consent box in the browser (or passing `--include-redacted-text --i-confirm-local-redaction`). Do not assume offline inference unless you have verified your agent uses a local/offline model.

## Copy & Paste Into Your Agent

Works with **any coding agent & model you already have** — cloud-backed (**Antigravity, Claude Code, Cursor, Codex**) or a **100% offline local model** (e.g., Ollama / LM Studio via OpenCode or Aider) — no packaged model or API keys needed. Paste this on macOS with Full Disk Access enabled for your terminal so local scripts can open `~/Library/Messages/chat.db` read-only:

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
2. Start the local preview server as a detached background daemon: `npm run daemon` (`http://127.0.0.1:4740/` — survives closing the terminal and shuts down automatically once all Chatwrap browser tabs close).
3. Launch the private 1-window local XP browser chooser:
   `python3 scripts/select-chat.py --year <TARGET_YEAR> --loading-url http://127.0.0.1:4740/loading.html`
   This opens `~/Library/Messages/chat.db` read-only (`mode=ro`) and opens a one-time-token `127.0.0.1` UI directly in my browser without printing the URL, token, or chat metadata to stdout/stderr. Inside that single window I will pick one or more chats (full names locally; initials and redactions happen later on **06 Share Studio**), check the explicit local-processing consent box, and click **Build Chatwrap →** (or **Open / Update Chatwrap** for previously built slots, which immediately transitions my browser tab to the live Windows XP loading screen at `http://127.0.0.1:4740/loading.html`).
4. Do NOT read or print `scratch/chat-selection.json`, `scratch/denylist.txt`, or pass `--show-metadata` to `scripts/list-chats.py`—wait only for the opaque completion JSON (`{"status":"selected","stateFile":"scratch/chat-selection.json","mode":...}`). If it exits with `{"status":"error","reason":"browser_open_failed",...}`, tell me to run `python3 scripts/select-chat.py --year <TARGET_YEAR> --loading-url http://127.0.0.1:4740/loading.html` directly in my own macOS Terminal (no URL/token is exposed to the agent) and continue once `scratch/chat-selection.json` exists.

### Step 2 — Run deterministic local extraction on this machine
1. Run `python3 scripts/extract-chat.py --from-selection` and wait for its opaque completion JSON (`{"status":"ok",...}`). Do NOT print `scratch/chat-selection.json`, raw `chat.db` rows, or `scratch/redacted-excerpts.json` to stdout.
2. When photo export is enabled, `scripts/extract-chat.py` invokes cached native Swift ImageIO helpers (`scripts/extract-gps.swift` and `scripts/export-media.swift`, using a writable module cache under `scratch/swift-modcache` and persistent `scratch/media-cache/`) to quantize coordinates to coarse `0.1°` (~11 km), map coarse coordinates to offline metro labels without network geocoding, batch-export downscaled JPEGs (with `ffmpeg`/`/usr/bin/sips` fallback), deterministically strip all JPEG metadata segments (`APP1..APP15`, `COM`), and fail closed if EXIF/XMP stripping fails or an attachment is missing/unsupported.
3. Respect the mode I chose in the browser:
   - **Option A (`metadata_only`):** Do NOT read message text into agent context. `scripts/extract-chat.py` already marks `scratch/build-status.json` as `"ready"` so my XP loading screen auto-redirects straight into the Wrapped preview (`peakMoments: []`, `principles: []`, clean local placeholders).
   - **Option B (`full_consented` — only when explicitly approved in the browser consent box):** Start by reading gitignored `scratch/analysis-brief.json` (the compact ~40 KB pre-packed brief containing balanced 12-month `topQuotes` + `topPhotoContexts`, global `globalTopQuotes`, and `peakBursts`—only dig into full `scratch/redacted-excerpts.json` if you need extra context, and never read raw `chat.db`). Synthesize each member's real recurring arcs, obsessions, and running jokes without auto-redacting workplaces or names in the private local view (all name/workplace redaction happens on **06 Share Studio** when regenerating the share movie and posters). On larger chats, fan out synthesis in parallel when subagents are available (Jan–Jun stories, Jul–Dec stories, Highlights + Principles, and contact-sheet photo matching), then merge cleanly into `data/wrapped-data.json` with a fitting group title, 12 source-backed monthly breakdowns (`landmarks[0..11]` + `monthlySummaries[0..11]`, each including 2–3 plain semantic `takeaways[]` and 2–4 `chapters[]` `{date, title, summary, who, quote, photoSrcs}` marrying what the group was actually discussing with the photos dropped in that moment), 5–6 genuine 5-minute chaos bursts (`peakMoments[]`, 8–14 lines with real `HH:MM` timestamps and tapback badges), 5 sharp, specific `principles[]` backed by the group's highest-reacted quotes, and `meta.closingQuote` / `closingAttr`. For every monthly milestone (`landmarks[0..11]`) and burst (`peakMoments[]`), use **smart agent image search with labeled contact sheets** (`python3 scripts/search-photos.py --from-wrapped --top 4 --contact-sheet scratch/contact-sheets`) to inspect up to 16 shortlisted candidates per sheet in 3–4 image reads instead of 40+ individual files, pick the single photo that best matches each milestone/burst caption, and sync `photo`, `photoDate`, `photoCity`, `photoWho`, and a factual `photoCaption` (or leave `photo: ""` if no candidate genuinely matches). Keep `data/vault-data.json` free of sensitive/tokenized URLs.

### Step 3 — Preserve the exact UI/data contract (`SCHEMA.md`)
Keep the existing 6-view UI structure and interaction contract intact:
- **01 Map & Timeline:** Time-only top controls (`Selected Month` | `Year to Date`), `Play Tour`, 365-day waveform/scrubber, 12-month breakdown (`landmarks[0..11]`, Jan → Dec, starting on January in sync, blank quotes omitted cleanly), and **the map itself as the location filter** (dynamic coarse `0.1°` clustering, clicking a group zooms in to split child pins, clicking a city zooms to coarse metro focus and opens the in-map Area Photo Tray instead of immediately opening the lightbox; trackpad scroll/pinch, mouse wheel, touch pinch, drag, and keyboard `+`/`-`/`0`/`Enter`/`Backspace`/`Escape` all preserved). Do NOT add a top row of location-filter buttons or an `Other views…` dropdown.
- **02 Photos:** Apple Photos-style monthly grid (`Large` / `Medium` / `Dense`), right-edge month scrubber rail, dynamic member filters (populated automatically from `data.meta.members`), and Picture & Fax Viewer lightbox (`Show on Map`).
- **03 Vault:** Retro-modern masonry gallery + list toggle, Top Domains smart filter switching, sender/month/search/sort filters, opt-in accessible `Auto-Scroll` (`prefers-reduced-motion` aware). Keep any private, token-bearing, or local-only media strictly on localhost outside deployable `data/` files.
- **04 Highlights:** 5–6 authentic 2004 AIM chatroom bursts (`peakMoments[]`) in Option B, or `[]` (renders a clean empty state) in Option A.
- **05 Principles:** 5 group rules (`principles[]`) on one page with zero-bounce in-place citation flipping (`◀`/`▶` and dots) in Option B, or `[]` (renders a clean empty state + closing summary card) in Option A.
- **06 Share:** Live 60-second 9:16 Windows XP / MapQuest / 2004 AIM recap movie (`Export Video` locally in-browser) plus 3 matching `1080×1920` HiDPI PNG share graphics (`Map & Stats`, `2004 AIM Log`, `Core Principles`) generated automatically from `wrapped-data.json`, with live share-time redaction controls (anonymize to initials & custom word/workplace `████` redaction) that regenerate the movie and posters on the fly.

Write only into `data/wrapped-data.json`, `data/vault-data.json`, and EXIF-stripped photos in `media/`. Populate `data.meta` (`title`, `year`, `members`, `closingQuote`, `closingAttr`) so the UI updates titles, member badges, colors, and filters automatically with zero manual edits to `index.html`, `styles/wrapped.css`, or `js/wrapped.js`.

### Step 4 — Voice, privacy, verification gates & launch
- **Voice (strict anti-slop rules):** When drafting copy (Option B), write plain, dry, specific prose in the group's actual voice. Use natural second-person grammar for `"You"` (`"your"`, `"you were"`, `"you sent"` — never `"You's"` or `"You was"`). Banned AI tells: NO em-dashes (`—`), NO "Not X, but Y" or "Half the chat... the other half..." contrasts, NO rule-of-three wrap-up punchlines ("take the hit, crack a joke, keep building"), NO Substack/LinkedIn headlines, and NO spliced quotes with `...`. Keep principle titles short (3–6 words) and descriptions to 1 plain factual sentence. Ground every principle in unmodified single-message quotes from `topReactedQuotes` and every highlight in an authentic rapid-fire burst from `peakBursts`.
- **Privacy:** Apply all user redactions (`████`), confirm every coordinate (`photos`, `worldCities`, `travelArcs`) is quantized to `0.1°`, confirm exported JPEGs contain zero EXIF/XMP metadata, confirm zero phone numbers/emails/tokens/secrets/local paths exist in deployable files, and never upload or transmit files externally.
- **Verify locally & flip the loading screen into the finished Wrapped:**
  1. Run `npm run validate` (with `WRAPPED_DENYLIST_FILE=scratch/denylist.txt` if a local denylist was created; must exit 0 with zero schema, EXIF, coarse-GPS, or privacy-lint errors).
  2. Write `{"phase":"ready","step":5,"totalSteps":5,"label":"Your Wrapped is ready — opening now!"}` to `scratch/build-status.json` so my open `http://127.0.0.1:4740/loading.html` tab automatically opens the finished Wrapped at `http://127.0.0.1:4740/`.
  3. Report any coverage gaps recorded in `scratch/extraction-report.json` without claiming full coverage, and do NOT commit, push, or deploy until I have reviewed the local preview and explicitly approved what (if anything) should be shared.
```

> The same prompt is also saved standalone in [`PROMPT.md`](PROMPT.md). Full JSON schema reference is in [`SCHEMA.md`](SCHEMA.md).

## What's Inside (6 Single-Viewport Views + XP Wizard)

- **1-Window XP Chat Picker & Loading Screen (`scripts/select-chat.py` + `loading.html`)** — Pick a group chat, year, optional title/redactions, and Metadata-Only vs. consented Full Wrapped right in a private `127.0.0.1` browser window, watch the retro Windows XP segmented green loading bar progress in real time, and auto-land straight inside your finished Wrapped.
1. **`01 Map & Timeline`** — Offline Natural Earth 1:110m MapQuest-style vector atlas, offline coarse metro labels, time-only toggle (`Selected Month` | `Year to Date`), 365-day stacked waveform + scrubber, live message odometer/leaderboard, and 12-month breakdown (`Jan–Dec`, starting on January in sync). Click grouped pins to split child cities or click a city pin to zoom into coarse metro focus and open the in-map **Area Photo Tray** (`← Back`, `Escape`, `Enter`, `0`). Smooth anchored trackpad scroll/pinch, mouse wheel, touch pinch, drag, and keyboard `+`/`-`/`0`.
2. **`02 Photos`** — Chronological monthly photo timeline with `Large` / `Medium` / `Dense` density toggle, dynamic member filters, right-edge month scrubber rail, and Picture & Fax Viewer lightbox (`Show on Map`).
3. **`03 Vault`** — Masonry gallery + list toggle for shared links and file metadata, smart Top Domains filtering, sender/month/search/sort controls, and opt-in accessible `Auto-Scroll` (`prefers-reduced-motion` aware).
4. **`04 Highlights`** — 2004 AOL / AIM chatroom transcript viewer for peak bursts with tapback chips, inline photo cards, and dynamic Buddy List stats (renders a clean empty state in metadata-only Option A).
5. **`05 Principles`** — 5 group principles on one screen with zero-bounce in-place citation flipping (`◀` / `▶` and arrow keys) plus a closing summary card (renders a clean empty state in metadata-only Option A).
6. **`06 Share`** — 60-second vertical `9:16` Windows XP / MapQuest / 2004 AIM animated recap film (local in-browser video export, zero uploads) alongside 3 matching `1080×1920` PNG share graphics (`Map & Stats`, `2004 AIM Log`, `Core Principles`) with one-click Copy, PNG download, and full-size preview.

| 04 Highlights (2004 AOL Instant Messenger) | 05 Core Principles | 06 Share Studio (`9:16` Movie + 3 PNGs) |
| :---: | :---: | :---: |
| ![chatwrap 04 Highlights](docs/screenshots/04-highlights.jpg) | ![chatwrap 05 Principles](docs/screenshots/05-principles.jpg) | ![chatwrap 06 Share Studio](docs/screenshots/06-share.jpg) |

*(All screenshots above use the bundled synthetic `WAGMI 2026` fixtures — no real chats or private photos.)*

## Preview the Synthetic Demo Locally

Requires **Node.js 20+** (no `npm install` needed):

```bash
git clone https://github.com/chunbucket/chatwrap.git
cd chatwrap
npm run validate   # validate data/wrapped-data.json & data/vault-data.json schema, EXIF-free JPEGs, coarse GPS & privacy lint
npm test           # run unit tests (map gestures, coarse clustering, local chooser, extractor, data contract)
npm start          # serve locally at http://127.0.0.1:4740/
```

## Privacy Architecture & Limits

- **Private localhost chat selection (`scripts/select-chat.py`):** Opens `~/Library/Messages/chat.db` read-only (`mode=ro`), opens a one-time-token `127.0.0.1` chooser directly in your browser without emitting the URL or token to stdout/stderr, stores only selection state in gitignored `scratch/chat-selection.json` (`0600`) and optional redaction terms in `scratch/denylist.txt` (`0600`), and emits only opaque statuses (`{"status":"ready"}` → `{"status":"selected",...}`). If browser launch fails from an agent subshell, it shuts down immediately (invalidating the token) and tells you to run `python3 scripts/select-chat.py` directly in your own macOS Terminal. `scripts/list-chats.py` refuses to print metadata by default unless explicitly passed `--show-metadata` in a manual terminal.
- **Deterministic local extractor (`scripts/extract-chat.py`):** Runs **metadata-only by default** (Option A: no raw message text, no original filenames, no identifiers printed to stdout; honest coverage gaps recorded locally in `scratch/extraction-report.json`). Opt-in Full Wrapped (`--from-selection` after browser consent or `--include-redacted-text --i-confirm-local-redaction`) strips raw handles, phones, emails, tokens, local paths, and denylist terms into gitignored `scratch/redacted-excerpts.json` (`0600`) and omits sensitive/tokenized URLs from `vault-data.json`. Opt-in `--export-media` downscales supported images via `/usr/bin/sips`, deterministically strips all JPEG `APP1..APP15` / `COM` metadata segments, extracts coarse `0.1°` GPS via `scripts/extract-gps.swift`, resolves offline coarse metro names without network geocoding, and fails closed on missing/unsupported media.
- **Cloud-backed agent boundary:** Using a cloud-backed coding agent means any chat text or identifiers placed in that agent's context may be sent to its remote model provider. Keep raw messages and identifiers out of agent/tool output by default, use Option A (metadata-only) if you do not want chat text exposed to a remote model, or run a verified local/offline model for offline narrative synthesis.
- **Coarse locations (`0.1°` / ~11 km) & EXIF-free validation:** `scripts/extract-gps.swift`, `js/map-gestures.js`, and `scripts/validate-data.mjs` enforce `0.1°` quantization across `photos`, `worldCities`, and `travelArcs`, check local JPEGs for surviving EXIF/XMP metadata, and flag phone/email/token/local-path patterns plus optional external `WRAPPED_DENYLIST_FILE` terms.
- **Optional third-party Vault embeds:** The shipped synthetic demo (`WAGMI 2026`, `*.example.org`) makes zero external network requests. On a real chat archive, opening YouTube or Spotify links inside `03 Vault` may load third-party `youtube.com`, `i.ytimg.com`, or `open.spotify.com` embeds directly in your browser.
- **Clean `.gitignore`:** excludes `scratch/`, `local-private/`, `*.jsonl`, `chat.db*`, `.env*`, and `.vercel`.

## License & Visual Homage Note

Code, scripts, documentation, and synthetic demo fixtures (`data/wrapped-data.json`, `data/vault-data.json`, `media/sample/*.svg`) are licensed under [MIT](LICENSE). `data/land.geojson` is derived from Natural Earth 1:110m vector land boundaries (public domain). Retro Windows XP / Bliss / AIM / MapQuest visual elements and homage styling in `assets/` and `styles/` are included for non-commercial aesthetic homage only and are not affiliated with or endorsed by Microsoft, AOL/Yahoo, or MapQuest; the MIT license does not grant rights to third-party trademarks or artwork.
