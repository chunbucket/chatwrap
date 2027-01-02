# Merlin OS — Multi-App Directory, UX Sync & Self-Bootstrapping Spec

Chatwrap is App #1 inside **Merlin OS** — a local-first nostalgic desktop (`127.0.0.1:4740`) where every sequel app lives cleanly in its own folder under `~/Merlin/apps/` while all private extracted data stays strictly isolated under `~/Merlin/vault/`.

## Canonical Directory Layout (`~/Merlin/`)

```text
~/Merlin/
  os.json                # OS metadata, host port (4740), hostDir, osRepo, osSha, registered apps
  apps/                  # Self-contained app CODE only (safe to update or share)
    chatwrap/            # (or linked via os.json when cloned elsewhere)
    <sequel-app>/
      manifest.json
      index.html
      icon.svg
      scripts/
      PROMPT.md
  vault/                 # ALL private extracted data & media (0700, never inside apps/)
    chatwrap/
    <sequel-app>/
  shared/                # Cross-app themes, CRT settings, global denylist.txt (0700)
```

## Change Routing: Merlin OS Repo vs. App Repos

To ensure every user gets the latest desktop vibe automatically whenever they install a new app:

- **Higher-level OS UX / vibe changes → Merlin OS repo (`osRepo`):**
  - Start button (`assets/start-logo.svg`), taskbar, Bliss desktop, Start Menu, XP cursors (`assets/cursors/`, `styles/xp-cursors.css`)
  - CRT optics (`styles/crt.css`, `js/crt-warp.js`)
  - Merlin companion & live theming (`js/agent-drawer.js`, `js/merlin-engine.js`, `styles/agent-drawer.css`, `scripts/agent-bridge.mjs`)
  - Multi-app window shell & Merlin Directory (`js/os-shell.js`, `styles/os-shell.css`, `scripts/merlin-os.mjs`, `scripts/merlin-ctl.mjs`)
- **App-specific UI & local extractors → `~/Merlin/apps/<app-id>/`** (each app runs inside a sandboxed XP iframe window).
- **Private user archives & preferences → `~/Merlin/vault/<app-id>/` and `~/Merlin/shared/`** (never overwritten by OS or app updates).

## App Manifest (`manifest.json`)

Every sequel app includes a tiny `manifest.json` at its root:

```json
{
  "schemaVersion": 1,
  "id": "rabbithole",
  "name": "RabbitHole",
  "subtitle": "1999 Encarta Browser Spiral Explorer",
  "version": "1.0.0",
  "entry": "index.html",
  "icon": "icon.svg",
  "category": "archive",
  "window": { "width": 1120, "height": 760, "maximized": false },
  "permissions": ["browser_history_readonly"],
  "vaultPaths": ["data", "media"],
  "repo": "https://github.com/<org>/<app-repo>"
}
```

## Reusable Self-Bootstrapping Header for Sequel Prompts

Start every future sequel's `PROMPT.md` with this block. First-time users get Merlin OS installed automatically; existing users **automatically pull any Merlin OS UX updates** and get the new app opened right next to Chatwrap and their previous apps:

```text
### Step 0 — Ensure Merlin OS is installed, sync OS UX updates, & register this app
1. Check whether `~/Merlin/os.json` already exists on this machine:
   - **If `~/Merlin/os.json` does NOT exist:**
     1. Clone the Merlin OS host (`https://github.com/chunbucket/chatwrap`) into `~/Merlin/apps/chatwrap`.
     2. Initialize the local OS directory:
        `node ~/Merlin/apps/chatwrap/scripts/merlin-ctl.mjs init --host-dir ~/Merlin/apps/chatwrap --port 4740`
   - **If `~/Merlin/os.json` ALREADY exists:**
     1. Keep all existing apps in `~/Merlin/apps/` and private data in `~/Merlin/vault/` untouched.
     2. Read `hostDir` and `port` (default `4740`) from `~/Merlin/os.json`.
2. Clone or install THIS app (`<APP_REPO_URL>`) into `~/Merlin/apps/<APP_ID>/`, keeping all extracted private data inside `~/Merlin/vault/<APP_ID>/` (never inside `~/Merlin/apps/`).
3. **Sync Merlin OS UX updates + register this app in one step:**
   `node <hostDir>/scripts/merlin-ctl.mjs sync-and-register ~/Merlin/apps/<APP_ID>`
   - If the Merlin OS repo has a newer UX/shell update and the working tree is clean, this fast-forwards `<hostDir>` automatically (never touching `~/Merlin/vault/` or `~/Merlin/shared/`). If `osUpdate.status === "dirty_worktree"`, preserve the user's local edits and mention that an OS UX update is available.
4. Ensure the local OS server is running on `http://127.0.0.1:<port>/`:
   - If `osUpdate.status === "updated"` and the server was already running, restart `serve.mjs` so any updated OS routes/assets load cleanly.
   - If not running, start `node <hostDir>/serve.mjs` in the background and open `http://127.0.0.1:<port>/?open=<APP_ID>`.
   - If already running, trigger `POST http://127.0.0.1:<port>/api/os/open` with `{"id":"<APP_ID>"}` so the existing OS desktop pops `<APP_ID>` straight to the front alongside Chatwrap and all previously installed apps.
```

## CLI Quick Reference (`scripts/merlin-ctl.mjs`)

```bash
node scripts/merlin-ctl.mjs status
node scripts/merlin-ctl.mjs init --host-dir . --port 4740
node scripts/merlin-ctl.mjs update-os --check-only
node scripts/merlin-ctl.mjs update-os
node scripts/merlin-ctl.mjs sync-and-register ~/Merlin/apps/rabbithole
node scripts/merlin-ctl.mjs scaffold rabbithole --name "RabbitHole" --subtitle "Browser Spiral Explorer"
```
