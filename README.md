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
Clone https://github.com/chunbucket/chatwrap and build a local-first, privacy-conscious Interactive Chatwrap (group chat or 1-on-1 DM, single year or All Time) from my macOS iMessage history inside the repository's existing Windows XP Archive OS / MapQuest / 2004 AIM UI, without altering its visual design or adding external dependencies.

### Privacy Guardrails (Follow Strictly)
- Keep chat selection, extraction, storage, validation, and preview strictly local on this machine (`127.0.0.1`); never upload, publish, commit, or transmit personal chat data externally.
- Do NOT print chat IDs, display names, participant counts, message counts, date spans, raw message bodies, `chat.db` rows, handle tables, phone numbers, emails, denylist words, original filenames, or token-bearing URLs into terminal output or agent context by default.
- If you are running on a cloud-backed model, any text placed into your context may be sent to your remote model provider. Do NOT claim fully offline inference unless I have verified this session uses a local/offline model. Never read message text unless I explicitly checked the local-processing consent box in the browser picker.
- Do NOT auto-redact participant names, workplaces, or employers in the private local `127.0.0.1` view (use real full names from Contacts / the chat; preserve only explicit user denylist `████` markers). Anonymizing to initials and custom `████` redaction happen live on **06 Share Studio** before exporting the recap movie or share posters.
- Never claim full coverage silently: unsupported DB schemas, unreadable blobs, missing or iCloud-unfetched attachments, and failed media exports fail closed and are recorded locally in gitignored `scratch/extraction-report.json`.

### Step 1 — Inspect the repo, start the detached local daemon, and open the private XP chat picker
Before reading any message content:
1. Inspect `README.md`, `SCHEMA.md`, `index.html`, `loading.html`, `serve.mjs`, `js/wrapped.js`, `js/os-shell.js`, `js/merlin.js`, `js/map-gestures.js`, `js/share.js`, `scripts/select-chat.py`, `scripts/extract-chat.py`, `scripts/agent-bridge.mjs`, `scripts/search-photos.py`, `scripts/extract-gps.swift`, and `scripts/validate-data.mjs`.
2. Start the local preview server as a detached background daemon: `npm run daemon` (`http://127.0.0.1:4740/` — survives closing the terminal and shuts down automatically once all Chatwrap browser tabs close; `npm run stop` stops it manually).
3. Launch the private local XP chat picker:
   `python3 scripts/select-chat.py --year <TARGET_YEAR> --loading-url http://127.0.0.1:4740/loading.html`
   (Supports a specific year or `--year all` for All Time. Opens `~/Library/Messages/chat.db` and macOS Contacts strictly read-only and opens a one-time-token `127.0.0.1` UI directly in my browser without printing the URL, token, or chat metadata to stdout/stderr.) Inside that window I will select one or more chats (nothing is pre-selected; full names locally; previously built slots show `Saved` or `+N new` badges for instant reopen or fast delta update), check the explicit local-processing consent box, and click **Build Chatwrap →** (which immediately transitions my tab to the live Windows XP loading screen at `http://127.0.0.1:4740/loading.html`).
4. Do NOT read or print `scratch/chat-selection.json`, `scratch/denylist.txt`, or pass `--show-metadata` to `scripts/list-chats.py` — wait only for the opaque completion JSON (`{"status":"selected","stateFile":"scratch/chat-selection.json","mode":...}`). If it exits with `chat_db_permission_denied` / `chat_db_unreadable`, tell me to grant **Full Disk Access** to my agent/terminal app in macOS (`System Settings → Privacy & Security → Full Disk Access`), restart it, and retry. If it exits with `{"status":"error","reason":"browser_open_failed",...}`, tell me to run `python3 scripts/select-chat.py --year <TARGET_YEAR> --loading-url http://127.0.0.1:4740/loading.html` directly in my own macOS Terminal (no URL/token is exposed to the agent) and continue once `scratch/chat-selection.json` exists.
   *(Once Chatwrap is open at `http://127.0.0.1:4740/`, picking additional chats later from the in-window Home / Pick Chat view automatically runs local extraction, incremental delta updates, and Step 4 synthesis inside `serve.mjs`.)*

### Step 2 — Run deterministic local extraction & narrative + photo synthesis
1. Run `python3 scripts/extract-chat.py --from-selection` and wait for its opaque completion JSON (`{"status":"ok",...}`). Do NOT print `scratch/chat-selection.json`, raw `chat.db` rows, or `scratch/redacted-excerpts.json` to stdout. Keep `scratch/redacted-excerpts.json` intact on disk so the local UI's click-to-context transcript viewer (`GET /api/transcript/context`) can open surrounding messages for any quote, takeaway, link, photo, or AIM bubble.
2. When photo export is enabled, `scripts/extract-chat.py` invokes cached native Swift ImageIO helpers (`scripts/extract-gps.swift` and `scripts/export-media.swift`, using `scratch/swift-modcache` and persistent `scratch/media-cache/`) to quantize coordinates to coarse `0.1°` (~11 km), map coarse coordinates to offline metro labels without network geocoding, batch-export downscaled JPEGs (with `ffmpeg`/`/usr/bin/sips` fallback), deterministically strip all JPEG metadata segments (`APP1..APP15`, `COM`), and fail closed if EXIF/XMP stripping fails or an attachment is missing/iCloud-only/unsupported.
3. Synthesize the archive only after explicit browser consent (`full_consented`; if `metadata_only`, do NOT read message text into agent context and leave `peakMoments: []`, `principles: []`):
   - **High-speed single-read synthesis:** Read gitignored `scratch/analysis-brief.json` in **ONE single read** (it is compact ~28–36 KB JSON containing balanced monthly `topQuotes` + `topPhotoContexts`, speaker-balanced `globalTopQuotes` + `quotesByMember` with compact `qid` IDs, and `peakBursts` with integer `burstId` IDs — only dig into `scratch/redacted-excerpts.json` if you genuinely need extra context, and NEVER read raw `chat.db`).
   - **3-way parallel fan-out + zero-copy patcher (`scripts/apply-synthesis.py`):** If running a delta update, synthesize ONLY `dirtyMonths[]`. On fresh builds, fan out **3 parallel subagents** when available (`Jan–Jun` landmarks, `Jul–Dec` landmarks, and `Highlights + Principles + Meta`), or produce one compact JSON patch file, referencing `burstId` for `peakMoments[]` (so you NEVER waste output tokens re-typing 72 verbatim burst lines!) and `qid` for `principles[]` / `landmarks[]` / `meta.closingQid` (guaranteeing 100% verbatim click-to-context matches!). Apply & validate in **one command**: `python3 scripts/apply-synthesis.py scratch/synth*.json` (it resolves every `burstId`/`qid`, auto-fills `photoDate`/`photoCity`/`photoWho` and `monthlySummaries[]`, fixes grammar, and runs `npm run validate` automatically).
   - **Marry semantic analysis with photo analysis:** For every active period in `landmarks[]` (12 months Jan–Dec for a single year, or every active `YYYY-MM` period in `all_time` mode), supply:
     - `title` (2–5 words), `subtitle` (1–2 plain factual sentences),
     - `takeaways[]` (2–3 crisp bullets capturing what actually defined that month),
     - `chapters[]` (2–4 narrative chat landmarks `{ date, title, summary, who, qid | quote, quoteWho?, photoSrcs }` directly connecting what the chat was discussing with the photos dropped in that moment),
     - exact verbatim single-message quote via `qid` (or verbatim `quote` + `quoteWho` + `quoteDate`),
     - matched hero `photo` (`src` from `topPhotoContexts`, or `""` if none fits) + factual `photoCaption`. Only run `python3 scripts/search-photos.py --from-wrapped --top 4 --contact-sheet scratch/contact-sheets` when a chat has 15+ photos and `topPhotoContexts` is ambiguous (inspect at most 1–2 contact sheets).
   - Populate `peakMoments[]` (pick the 5–6 genuinely wildest, funniest, most unforgettable storytimes/confessions/roasts from `peakBursts` — skip mundane logistics chatter — via `burstId`, `tab`, `title`, optional `photo`/`photoLabel`), `principles[]` (5 sharp, specific group rules backed by 2–3 `qid` citations — **balance speakers across all 5 principles using `quotesByMember` + `globalTopQuotes` so no single member's tapbacks dominate every card**, especially leading citation #1 on each card), and `meta.closingQid` (or `closingQuote` / `closingAttr`).
   - Keep `data/vault-data.json` free of sensitive/tokenized URLs.

### Step 3 — Preserve the Archive OS shell, 6-view UI & data contract (`SCHEMA.md`)
Keep the Archive OS shell and all 6 single-viewport views intact with zero manual edits to `index.html`, `styles/`, or `js/`:
- **Archive OS Shell:** Minimal Start Menu & My Computer (`Chatwrap`, `Merlin`, `My Computer` only), draggable/resizable XP window, zero-flicker GPU XP cursor, Address Bar search & person lens, Explorer Back/Forward history stack, independent per-chat tab state with non-destructive `×` close, built-in **Merlin** assistant (connects to the host CLI or offline Ollama for live edits, questions, and dragged-in screenshots), and clickable quotes/takeaways/chapters/links/photos opening the compact retro opposing-bubble context popup.
- **01 Map & Timeline:** Time-only top controls (`Selected Month` | `Year to Date`, adapting cleanly to multi-year `All Time` spans when `meta.scope === "all_time"`), `Play Tour`, daily waveform/scrubber, monthly breakdown cards + expandable "See more" monthly timeline (`takeaways[]` + photo-paired `chapters[]`), and **the map itself as the location filter** (coarse `0.1°` clustering, Area Photo Tray, trackpad/mouse/touch/keyboard gestures). Do NOT add a top row of location-filter buttons or an `Other views…` dropdown.
- **02 Photos:** Apple Photos-style monthly grid (`Large` / `Medium` / `Dense`), right-edge month scrubber rail, dynamic member filters, "Missing Photos?" iCloud help dialog, and Picture & Fax Viewer (`Show on Map` + `View in Chat`).
- **03 Vault:** Masonry gallery + list toggle, Top Domains smart filter switching, sender/month/search/sort filters, opt-in accessible `Auto-Scroll`, and clickable links opening the retro chat context popup (with `Open Link ↗`).
- **04 Highlights:** 5–6 authentic 2004 AIM retro opposing-bubble bursts (`peakMoments[]`) with tapbacks, optional inline photo card, and click-through to the full thread (clean chrome, no Buddy List or warning level).
- **05 Principles:** 5 group rules (`principles[]`) on one page with zero-bounce in-place citation flipping (`◀`/`▶` and dots) + closing summary card.
- **06 Share Studio:** Live 60-second 9:16 Windows XP / MapQuest / 2004 AIM recap movie (`Export Video` locally in-browser) plus 3 matching `1080×1920` HiDPI PNG share graphics (`Map & Stats`, `2004 AIM Log`, `Core Principles`), with live share-time **Anonymize to initials** and **Redact (`████`)** controls that regenerate the movie and all 3 posters on the fly.

Write only into `data/wrapped-data.json`, `data/vault-data.json`, and EXIF-stripped photos in `media/`. Populate `data.meta` (`title`, `year`, `scope?`, `yearLabel?`, `members`, `closingQuote`, `closingAttr`) so the UI updates titles, member badges, colors, and filters automatically.

### Step 4 — Voice, grammar, privacy, verification gates & launch
- **Voice & Grammar (strict anti-slop rules):** Write plain, dry, specific prose in the chat's actual voice. Use natural second-person English grammar for `"You"` (`"your laptop"`, `"you were"`, `"you sent"` — NEVER `"You's"`, `"You is"`, or `"You was"`). Keep every quote an **exact unmodified single message** from the chat so click-to-context lookup resolves cleanly. Banned AI tells: NO em-dashes (`—`), NO "Not X, but Y" or "Half the chat... the other half..." contrasts, NO rule-of-three wrap-up punchlines ("take the hit, crack a joke, keep building"), NO Substack/LinkedIn headlines, and NO spliced quotes with `...`. Keep principle titles short (3–6 words) and descriptions to 1 plain factual sentence.
- **Privacy:** Preserve any user-specified denylist `████` redactions (without auto-redacting names or workplaces in the private local view), confirm every coordinate (`photos`, `worldCities`, `travelArcs`) is quantized to `0.1°`, confirm exported JPEGs contain zero EXIF/XMP metadata, confirm zero phone numbers/emails/tokens/secrets/local paths exist in `data/`, and never upload or transmit files externally.
- **Verify locally & open the finished Chatwrap:**
  1. Run `npm run validate` (with `WRAPPED_DENYLIST_FILE=scratch/denylist.txt` if a local denylist was created; must exit 0 with zero schema, EXIF, coarse-GPS, or privacy-lint errors).
  2. Write `{"phase":"ready","step":5,"totalSteps":5,"progress":100,"label":"Your Chatwrap is ready — opening now!"}` to `scratch/build-status.json` so my open `http://127.0.0.1:4740/loading.html` tab automatically opens `http://127.0.0.1:4740/`. Verify `http://127.0.0.1:4740/api/lifecycle/status` (restarting `npm run daemon` if needed), and if `tabs === 0` (e.g., if the loading tab was closed), auto-open the finished app in my browser with `open http://127.0.0.1:4740/`.
  3. Report any coverage gaps recorded in `scratch/extraction-report.json` honestly (including any iCloud-only photos not downloaded locally) without claiming full coverage or printing private chat contents, and do NOT commit, push, or deploy until I have reviewed the local preview and explicitly approved what (if anything) should be shared.
```

> The same prompt is also saved standalone in [`PROMPT.md`](PROMPT.md). Full JSON schema reference is in [`SCHEMA.md`](SCHEMA.md).

## What's Inside (6 Single-Viewport Views + XP Wizard)

- **Archive OS Shell & Unified XP Picker (`scripts/select-chat.py` + `loading.html` + `js/os-shell.js` + `js/merlin.js`)** — Pick one or more group chats or DMs (single year or All Time) right inside the draggable/resizable Archive OS window with non-destructive tab close, fast `+N new` delta updates, GPU-composited XP cursor, and built-in **Merlin** companion for live edits and dragged-in screenshots.
1. **`01 Map & Timeline`** — Offline Natural Earth 1:110m MapQuest-style vector atlas, offline coarse metro labels, time-only toggle (`Selected Month` | `Year to Date`, plus multi-year `All Time` spans), stacked waveform + scrubber, live message odometer/leaderboard, and monthly breakdowns + expandable "See more" timelines (`takeaways[]` + photo-paired `chapters[]`, clickable into the retro opposing-bubble context popup). Click grouped pins to split child cities or click a city pin to open the in-map **Area Photo Tray**.
2. **`02 Photos`** — Chronological monthly photo timeline with `Large` / `Medium` / `Dense` density toggle, dynamic member filters, right-edge month scrubber rail, "Missing Photos?" iCloud help dialog, and Picture & Fax Viewer lightbox (`Show on Map` + `View in Chat`).
3. **`03 Vault`** — Masonry gallery + list toggle for shared links and file metadata, smart Top Domains filtering, sender/month/search/sort controls, opt-in accessible `Auto-Scroll`, and clickable links opening the retro chat context popup.
4. **`04 Highlights`** — 2004 AOL / AIM retro opposing-bubble transcript viewer for peak bursts with tapback chips, inline photo cards, and click-through to the full surrounding thread.
5. **`05 Principles`** — 5 group principles on one screen with zero-bounce in-place citation flipping (`◀` / `▶` and arrow keys) plus a closing summary card.
6. **`06 Share`** — 60-second vertical `9:16` Windows XP / MapQuest / 2004 AIM animated recap film (local in-browser video export, zero uploads) alongside 3 matching `1080×1920` PNG share graphics (`Map & Stats`, `2004 AIM Log`, `Core Principles`) with live share-time **Anonymize to initials** and **Redact (`████`)** controls that regenerate the movie and posters on the fly.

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
