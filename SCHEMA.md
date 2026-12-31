# Data & UI Contract (`SCHEMA.md`)

The front end (`index.html` + `js/wrapped.js`) is 100% data-driven. Populating `data/wrapped-data.json` and `data/vault-data.json` updates every view, member filter, color class, title bar, Buddy List, and closing card without modifying HTML, CSS, or JS.

## 1. `data/wrapped-data.json`

| Key | Type | Notes |
| --- | --- | --- |
| `meta` | `object` | `{ title, year, subtitle?, closingQuote?, closingAttr?, members: [{ id, label?, color? }] }`. Supports 2–6+ members; member CSS classes (`.c-<id>`, leaderboard bars, photo badges, AIM handles) are injected dynamically at runtime. |
| `totals` | `object` | `{ messages, tapbacks, threads, photos }` |
| `daily` | `array` | 365/366 daily objects: `{ date: "YYYY-MM-DD", total: number, [memberId]: number }`. |
| `monthlySummaries` | `string[12]` | One short narrative line per month (`Jan`..`Dec`) shown in the XP yellow InfoBar. |
| `dailyLocs` | `array` | Optional daily city snapshots `{ date, [memberId]: city }`. |
| `worldCities` | `array` | Coarse city dots for `Year to Date` mode: `{ city, lat, lon, count, firstDate }` (`lat`/`lon` quantized to `0.1°`). |
| `travelArcs` | `array` | Flight arcs: `{ date, who, from, to, lat1, lon1, lat2, lon2 }` (coarse `0.1°`). |
| `landmarks` | `array[12]` | 12 month-by-month breakdowns (`Jan`..`Dec`): `{ month, date, dateLabel, city, cities, title, subtitle, quote, quoteWho, quoteDate, photo, msgCount, photoDate, photoCity, photoWho, photoCaption }`. Fresh load starts at index `0` (January). Empty `quote` (`""`) is omitted cleanly; empty `photo` (`""`) renders a neutral month placeholder; `cities` may be a string or string array. |
| `peakMoments` | `array` | 2004 AIM highlight tabs: `{ tab, title, date, stat, photo?, photoLabel?, lines: [{ who, time, text, react? }] }`. May be `[]` in metadata-only Option A bundles (renders an intentional empty state). |
| `principles` | `array` | Core principles: `{ num, rule, detail, citations: [{ who, date, badge, quote }] }`. May be `[]` in metadata-only Option A bundles (renders an intentional empty state + closing summary card). |
| `photos` | `array` | Photo timeline + map pins: `{ src, date, month, who, city, lat, lon, caption?, reacts? }`. **`lat`/`lon` must be quantized to `0.1°` (~11 km) or `null`; local JPEGs must be EXIF/XMP-stripped.** |

Redacted strings wrapped in block characters (`████`) render automatically as solid black redaction bars via `colorize()`.

## 2. `data/vault-data.json`

| Key | Type | Notes |
| --- | --- | --- |
| `stats` | `object` | `{ totalLinks, totalFiles, pdfCount, audioCount, cadCount, videoCount, topDomains: [[domain, count], ...], catCounts: { [cat]: count } }`. |
| `links` | `array` | `{ kind: "link", cat, date, month, who, dom, url, note, reacts, replies }`. `month` is `"YYYY-MM"`; `cat` uses lowercase Vault keys (`"music"`, `"events"`, `"social"`, `"tech"`, `"web"`). |
| `files` | `array` | `{ kind: "file", cat, ftype, date, month, who, name, bytes, note, reacts, replies }`. `month` is `"YYYY-MM"`; `cat` is `"files"`. |

## 3. Gitignored Local Pipeline Files (`scratch/`, mode `0600`)

- `scratch/chat-selection.json` — written by `scripts/select-chat.py` (`{ chat_id, year, mode, consent, export_media, title, labels, has_denylist, selected_at }`; never printed to stdout or committed).
- `scratch/denylist.txt` — optional user-entered redaction words written by `scripts/select-chat.py` (never printed to stdout or committed).
- `scratch/build-status.json` — opaque progress JSON (`{ phase, step, totalSteps, label }`) polled by `loading.html` via `GET /api/build-status` on `serve.mjs` to animate the XP loading bar and auto-open `/` when `phase === "ready"`.
- `scratch/extraction-report.json` — written by `scripts/extract-chat.py` with honest coverage & gap counts (`partialCoverage`, `partialReasons`, `undecodedAttributedBodies`, `missingAttachments`, `unsupportedMediaSkipped`, `failedMediaExports`, `omittedSensitiveLinks`, `gpsExtractionStatus`).
- `scratch/redacted-excerpts.json` — written only on explicit opt-in (`--from-selection` after browser consent or `--include-redacted-text --i-confirm-local-redaction`) with handles, phones, emails, tokens, local paths, and denylist terms replaced by `████`.

## 4. Optional Localhost-Only Extended Vault Endpoints

When served on `127.0.0.1` / `localhost`, `js/wrapped.js` optionally probes these endpoints and degrades gracefully to `data/vault-data.json` when absent (e.g., on `npm start` or static hosts):

- `GET /api/local-vault-manifest` — local media routes for PDFs, audio, and `.stl` CAD files.
- `GET /api/local-vault-extended` — extended local-only media (videos, GIFs, extra images, archive links, unavailable markers, and `127.0.0.1`-isolated `privateLocalItems`).
- `GET /api/local-link-previews` & `GET /api/local-link-preview?url=...` — cached local `LPLinkMetadata` previews and optional SSRF-guarded on-demand previews (never auto-fetched for private/tokenized links).
