/**
 * Merlin OS Directory & Multi-App Registry (local-first, zero dependencies).
 *
 * Canonical layout on disk (configurable via MERLIN_HOME for tests):
 *   ~/Merlin/
 *     os.json       — OS metadata, active host port/dir, registered apps
 *     apps/<id>/    — Self-contained app code (manifest.json + static UI + scripts)
 *     vault/<id>/   — Private extracted data & media (0700, strictly separate from apps/)
 *     shared/       — Cross-app preferences & global privacy denylist (0700)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const OS_SCHEMA_VERSION = 1;
export const DEFAULT_OS_REPO = 'https://github.com/chunbucket/chatwrap';
export const DEFAULT_OS_BRANCH = 'main';
export const OS_UX_PATHS = [
  'assets/start-logo.svg',
  'assets/xp-bliss.jpg',
  'assets/xp-folder.svg',
  'assets/xp-merlin.png',
  'assets/cursors/',
  'styles/os-shell.css',
  'styles/crt.css',
  'styles/agent-drawer.css',
  'styles/xp-cursors.css',
  'js/os-shell.js',
  'js/merlin-engine.js',
  'js/agent-drawer.js',
  'js/crt-warp.js',
  'scripts/merlin-os.mjs',
  'scripts/merlin-ctl.mjs',
  'scripts/agent-bridge.mjs',
];
const VALID_APP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const BLOCKED_STATIC_SEGMENTS = new Set(['.git', 'scratch', 'node_modules']);

export function getMerlinHome(explicitHome) {
  const raw = explicitHome || process.env.MERLIN_HOME;
  if (raw && String(raw).trim()) return path.resolve(String(raw).trim());
  return path.join(os.homedir(), 'Merlin');
}

export function merlinHomeExists(explicitHome) {
  const home = getMerlinHome(explicitHome);
  return fs.existsSync(path.join(home, 'os.json'));
}

export function isValidAppId(id) {
  return typeof id === 'string' && VALID_APP_ID_RE.test(id);
}

export function slugifyAppId(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function readJsonSafe(fp) {
  try {
    if (!fs.existsSync(fp)) return null;
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(fp, data, mode = 0o644) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = `${fp}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.renameSync(tmp, fp);
}

function sanitizeRelPath(raw, fallback = '') {
  const s = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!s || s.includes('..') || s.includes('\0')) return fallback;
  return s;
}

export function ensureMerlinHome(explicitHome) {
  const home = getMerlinHome(explicitHome);
  const appsDir = path.join(home, 'apps');
  const vaultDir = path.join(home, 'vault');
  const sharedDir = path.join(home, 'shared');
  const osFile = path.join(home, 'os.json');

  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(appsDir, { recursive: true });
  fs.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(sharedDir, { recursive: true, mode: 0o700 });

  let osData = readJsonSafe(osFile);
  if (!osData || typeof osData !== 'object') {
    osData = {
      schemaVersion: OS_SCHEMA_VERSION,
      name: 'Merlin OS',
      port: 4740,
      hostAppId: 'chatwrap',
      hostDir: '',
      osRepo: DEFAULT_OS_REPO,
      osBranch: DEFAULT_OS_BRANCH,
      osSha: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      apps: {},
    };
    writeJsonAtomic(osFile, osData, 0o600);
  }
  return { home, appsDir, vaultDir, sharedDir, osFile, osData };
}

export function readAppManifest(appDir, fallbackId = '') {
  const resolvedDir = path.resolve(appDir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) return null;

  const manifestFile = path.join(resolvedDir, 'manifest.json');
  const raw = readJsonSafe(manifestFile);
  const hasIndex = fs.existsSync(path.join(resolvedDir, 'index.html'));
  if (!raw && !hasIndex) return null;

  const id = isValidAppId(raw?.id)
    ? raw.id
    : slugifyAppId(fallbackId || path.basename(resolvedDir));
  if (!isValidAppId(id)) return null;

  const entry = sanitizeRelPath(raw?.entry, 'index.html');
  const entryFull = path.resolve(resolvedDir, entry);
  if (!entryFull.startsWith(resolvedDir + path.sep) && entryFull !== resolvedDir) return null;

  const icon = sanitizeRelPath(raw?.icon, '');
  const win = raw?.window && typeof raw.window === 'object' ? raw.window : {};
  const width = Math.max(480, Math.min(1800, Number(win.width) || 1060));
  const height = Math.max(360, Math.min(1200, Number(win.height) || 720));

  return {
    schemaVersion: Number(raw?.schemaVersion) || 1,
    id,
    name: String(raw?.name || id).trim().slice(0, 48) || id,
    subtitle: String(raw?.subtitle || '').trim().slice(0, 120),
    version: String(raw?.version || '0.1.0').trim().slice(0, 24),
    entry,
    icon,
    category: String(raw?.category || 'app').trim().slice(0, 32),
    window: {
      width,
      height,
      maximized: Boolean(win.maximized),
    },
    permissions: Array.isArray(raw?.permissions)
      ? raw.permissions.map(p => String(p || '').trim()).filter(Boolean).slice(0, 12)
      : [],
    repo: typeof raw?.repo === 'string' && /^https?:\/\//i.test(raw.repo.trim())
      ? raw.repo.trim().slice(0, 200)
      : '',
    hasManifest: Boolean(raw),
    hasPrompt: fs.existsSync(path.join(resolvedDir, 'PROMPT.md')),
    dir: resolvedDir,
  };
}

export function registerApp(appDir, { merlinHome, port, isHost = false } = {}) {
  const env = ensureMerlinHome(merlinHome);
  const manifest = readAppManifest(appDir);
  if (!manifest) return { ok: false, error: 'invalid_app_directory' };

  const osData = readJsonSafe(env.osFile) || env.osData;
  if (!osData.apps || typeof osData.apps !== 'object') osData.apps = {};

  const prev = osData.apps[manifest.id] || {};
  const now = new Date().toISOString();
  osData.apps[manifest.id] = {
    id: manifest.id,
    name: manifest.name,
    subtitle: manifest.subtitle,
    version: manifest.version,
    entry: manifest.entry,
    icon: manifest.icon,
    category: manifest.category,
    window: manifest.window,
    permissions: manifest.permissions,
    repo: manifest.repo,
    dir: manifest.dir,
    installedAt: prev.installedAt || now,
    updatedAt: now,
  };

  if (isHost) {
    osData.hostAppId = manifest.id;
    osData.hostDir = manifest.dir;
    if (!osData.osRepo) osData.osRepo = manifest.repo || DEFAULT_OS_REPO;
    if (!osData.osBranch) osData.osBranch = DEFAULT_OS_BRANCH;
    if (Number.isFinite(Number(port)) && Number(port) > 0) {
      osData.port = Math.trunc(Number(port));
    }
  }
  osData.updatedAt = now;

  // Ensure isolated vault directory exists for this app
  const appVaultDir = path.join(env.vaultDir, manifest.id);
  fs.mkdirSync(appVaultDir, { recursive: true, mode: 0o700 });

  writeJsonAtomic(env.osFile, osData, 0o600);
  return { ok: true, id: manifest.id, home: env.home, vaultDir: appVaultDir };
}

function summarizeVault(vaultDir, appId) {
  const appVault = path.join(vaultDir, appId);
  if (!fs.existsSync(appVault)) return { exists: false, workspaces: 0, entries: 0 };
  let workspaces = 0;
  let entries = 0;
  try {
    const items = fs.readdirSync(appVault).filter(n => !n.startsWith('.'));
    entries = items.length;
    const wsDir = path.join(appVault, 'workspaces');
    if (fs.existsSync(wsDir) && fs.statSync(wsDir).isDirectory()) {
      workspaces = fs.readdirSync(wsDir).filter(n => !n.startsWith('.')).length;
    }
  } catch {}
  return { exists: true, workspaces, entries };
}

function toDisplayLocation(fullPath, merlinHome) {
  const normHome = path.resolve(merlinHome);
  const normFull = path.resolve(fullPath);
  if (normFull === normHome || normFull.startsWith(normHome + path.sep)) {
    const rel = path.relative(normHome, normFull);
    return rel ? `~/Merlin/${rel.replace(/\\/g, '/')}` : '~/Merlin';
  }
  return `linked:${path.basename(normFull)}`;
}

export function discoverApps({ merlinHome, hostAppDir, hostAppId = 'chatwrap' } = {}) {
  const env = ensureMerlinHome(merlinHome);
  const osData = readJsonSafe(env.osFile) || env.osData;
  const byId = new Map();

  // 1. Registered apps in ~/Merlin/os.json
  if (osData.apps && typeof osData.apps === 'object') {
    for (const [key, entry] of Object.entries(osData.apps)) {
      if (!entry || typeof entry !== 'object' || !entry.dir) continue;
      const manifest = readAppManifest(entry.dir, key);
      if (!manifest) continue;
      byId.set(manifest.id, {
        ...manifest,
        installedAt: entry.installedAt || '',
        updatedAt: entry.updatedAt || '',
        source: 'registered',
      });
    }
  }

  // 2. Auto-discovered folders inside ~/Merlin/apps/<id>/
  if (fs.existsSync(env.appsDir)) {
    for (const entry of fs.readdirSync(env.appsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const candidateDir = path.join(env.appsDir, entry.name);
      const manifest = readAppManifest(candidateDir, entry.name);
      if (!manifest) continue;
      const prev = byId.get(manifest.id);
      byId.set(manifest.id, {
        ...manifest,
        installedAt: prev?.installedAt || '',
        updatedAt: prev?.updatedAt || '',
        source: prev ? 'registered' : 'discovered',
      });
    }
  }

  // 3. Ensure active host app is always present
  if (hostAppDir) {
    const hostManifest = readAppManifest(hostAppDir, hostAppId);
    if (hostManifest) {
      const prev = byId.get(hostManifest.id);
      byId.set(hostManifest.id, {
        ...hostManifest,
        installedAt: prev?.installedAt || '',
        updatedAt: prev?.updatedAt || '',
        isHost: true,
      });
    }
  }

  const apps = Array.from(byId.values())
    .map((app) => {
      const isHost = Boolean(app.isHost || app.id === hostAppId);
      return {
        id: app.id,
        name: app.name,
        subtitle: app.subtitle,
        version: app.version,
        category: app.category,
        isHost,
        entryUrl: isHost ? '/' : `/apps/${encodeURIComponent(app.id)}/${app.entry}`,
        iconUrl: app.icon
          ? (isHost ? app.icon : `/apps/${encodeURIComponent(app.id)}/${app.icon}`)
          : 'assets/xp-computer.svg',
        window: app.window,
        permissions: app.permissions,
        repo: app.repo,
        hasPrompt: app.hasPrompt,
        locationLabel: toDisplayLocation(app.dir, env.home),
        vault: summarizeVault(env.vaultDir, app.id),
        installedAt: app.installedAt,
        updatedAt: app.updatedAt,
        _dir: app.dir,
      };
    })
    .sort((a, b) => {
      if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

  return {
    os: {
      name: osData.name || 'Merlin OS',
      schemaVersion: OS_SCHEMA_VERSION,
      port: Number(osData.port) || 4740,
      hostAppId: osData.hostAppId || hostAppId,
      osRepo: osData.osRepo || DEFAULT_OS_REPO,
      osBranch: osData.osBranch || DEFAULT_OS_BRANCH,
      osSha: osData.osSha || '',
      homeLabel: '~/Merlin',
      sharedDenylist: fs.existsSync(path.join(env.sharedDir, 'denylist.txt')),
    },
    apps,
  };
}

export function getPublicOsStatus(opts = {}) {
  const { os: osInfo, apps } = discoverApps(opts);
  return {
    ok: true,
    os: osInfo,
    apps: apps.map(({ _dir, ...pub }) => pub),
  };
}

export function resolveAppAsset(appId, relPath, opts = {}) {
  if (!isValidAppId(appId)) return null;
  const { apps } = discoverApps(opts);
  const app = apps.find(a => a.id === appId);
  if (!app || !app._dir) return null;

  const rawRel = String(relPath || '').trim().replace(/\\/g, '/');
  if (rawRel.includes('..') || rawRel.includes('\0')) {
    return { forbidden: true };
  }
  const cleanRel = sanitizeRelPath(rawRel || app.entryUrl.split('/').slice(3).join('/') || 'index.html', 'index.html');
  const segments = cleanRel.split('/').filter(Boolean);
  for (const seg of segments) {
    if (BLOCKED_STATIC_SEGMENTS.has(seg) || seg.startsWith('.env') || seg.endsWith('.db') || seg.endsWith('.db-wal') || seg.endsWith('.db-shm')) {
      return { forbidden: true };
    }
  }

  const appRoot = path.resolve(app._dir);
  let target = path.resolve(appRoot, cleanRel);
  if (!target.startsWith(appRoot + path.sep) && target !== appRoot) {
    return { forbidden: true };
  }
  try {
    let st = fs.statSync(target);
    if (st.isDirectory()) {
      target = path.join(target, 'index.html');
      st = fs.statSync(target);
    }
    if (!st.isFile()) return null;
    return { filePath: target, stat: st, appId: app.id };
  } catch {
    return null;
  }
}

export function scaffoldApp(rawId, { merlinHome, name, subtitle } = {}) {
  const id = slugifyAppId(rawId);
  if (!isValidAppId(id)) return { ok: false, error: 'invalid_app_id' };

  const env = ensureMerlinHome(merlinHome);
  const appDir = path.join(env.appsDir, id);
  if (fs.existsSync(appDir)) return { ok: false, error: 'already_exists', appDir };

  const title = String(name || id.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase())).trim().slice(0, 48);
  const sub = String(subtitle || 'Built for Merlin OS').trim().slice(0, 120);

  fs.mkdirSync(appDir, { recursive: true });
  writeJsonAtomic(path.join(appDir, 'manifest.json'), {
    schemaVersion: 1,
    id,
    name: title,
    subtitle: sub,
    version: '0.1.0',
    entry: 'index.html',
    icon: 'icon.svg',
    category: 'app',
    window: { width: 980, height: 680, maximized: false },
    permissions: [],
    vaultPaths: ['data', 'media'],
  });

  const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="5" y="7" width="38" height="34" rx="5" fill="#1e63d6" stroke="#0b2d7a" stroke-width="2"/><rect x="8" y="15" width="32" height="23" rx="2" fill="#ece9d8"/><circle cx="37" cy="11" r="2" fill="#ff7052"/><rect x="13" y="21" width="22" height="4" rx="1" fill="#0b46b5"/><rect x="13" y="28" width="15" height="3" rx="1" fill="#7d8da6"/></svg>\n`;
  fs.writeFileSync(path.join(appDir, 'icon.svg'), iconSvg, 'utf8');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Tahoma, "Segoe UI", system-ui, sans-serif;
      background: #ece9d8;
      color: #111827;
      padding: 24px;
    }
    .card {
      max-width: 680px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #9db4d8;
      border-radius: 4px;
      padding: 20px;
      box-shadow: 0 2px 10px rgba(0, 42, 128, 0.08);
    }
    h1 { margin: 0 0 6px; font-size: 20px; color: #003c9d; }
    p { margin: 0 0 12px; font-size: 13px; line-height: 1.5; color: #475569; }
    code { background: #f1f5f9; padding: 2px 5px; border-radius: 3px; font-size: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${sub}</p>
    <p>This app lives in <code>~/Merlin/apps/${id}/</code> with isolated private data in <code>~/Merlin/vault/${id}/</code>. Ask Merlin to build out its UI and local extractor.</p>
  </div>
</body>
</html>
`;
  fs.writeFileSync(path.join(appDir, 'index.html'), html, 'utf8');

  const reg = registerApp(appDir, { merlinHome: env.home });
  return { ok: true, id, appDir, vaultDir: reg.vaultDir };
}

function runGit(cwd, args, timeoutMs = 15_000) {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, out: String(out || '').trim() };
  } catch (err) {
    return {
      ok: false,
      out: String(err?.stdout || '').trim(),
      err: String(err?.stderr || err?.message || 'git_failed').trim(),
    };
  }
}

function isOsUxPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  return OS_UX_PATHS.some((p) => (p.endsWith('/') ? norm.startsWith(p) : norm === p));
}

export function updateMerlinOs({
  merlinHome,
  hostDir,
  branch,
  remote = 'origin',
  checkOnly = false,
  stash = false,
} = {}) {
  const env = ensureMerlinHome(merlinHome);
  const osData = readJsonSafe(env.osFile) || env.osData;
  const repoDir = path.resolve(hostDir || osData.hostDir || '');
  const targetBranch = String(branch || osData.osBranch || DEFAULT_OS_BRANCH).trim() || DEFAULT_OS_BRANCH;

  if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) {
    return { ok: false, status: 'not_a_git_repo' };
  }

  const localRes = runGit(repoDir, ['rev-parse', 'HEAD'], 5000);
  if (!localRes.ok) return { ok: false, status: 'git_head_failed', error: localRes.err };
  const localSha = localRes.out;

  const fetchRes = runGit(repoDir, ['fetch', '--quiet', remote, targetBranch], 20_000);
  if (!fetchRes.ok) {
    return {
      ok: false,
      status: 'fetch_failed',
      localSha: localSha.slice(0, 7),
      error: fetchRes.err.slice(0, 200),
    };
  }

  const remoteRes = runGit(repoDir, ['rev-parse', `${remote}/${targetBranch}`], 5000);
  if (!remoteRes.ok) {
    return { ok: false, status: 'remote_ref_missing', localSha: localSha.slice(0, 7) };
  }
  const remoteSha = remoteRes.out;

  // Already up to date (or local branch is already ahead of remote)
  const isAncestor = runGit(repoDir, ['merge-base', '--is-ancestor', remoteSha, 'HEAD'], 5000).ok;
  if (localSha === remoteSha || isAncestor) {
    osData.osSha = localSha.slice(0, 12);
    osData.updatedAt = new Date().toISOString();
    writeJsonAtomic(env.osFile, osData, 0o600);
    return {
      ok: true,
      status: 'up_to_date',
      localSha: localSha.slice(0, 7),
      remoteSha: remoteSha.slice(0, 7),
      uxUpdated: false,
    };
  }

  const diffFilesRes = runGit(repoDir, ['diff', '--name-only', `${localSha}..${remoteSha}`], 5000);
  const incomingFiles = diffFilesRes.ok ? diffFilesRes.out.split('\n').filter(Boolean) : [];
  const incomingUxFiles = incomingFiles.filter(isOsUxPath);

  if (checkOnly) {
    return {
      ok: true,
      status: 'update_available',
      localSha: localSha.slice(0, 7),
      remoteSha: remoteSha.slice(0, 7),
      incomingCount: incomingFiles.length,
      incomingUxFiles: incomingUxFiles.slice(0, 20),
    };
  }

  // Check for tracked local changes before fast-forwarding
  const dirtyRes = runGit(repoDir, ['status', '--porcelain', '--untracked-files=no'], 5000);
  const dirtyFiles = dirtyRes.ok ? dirtyRes.out.split('\n').filter(Boolean) : [];
  let stashed = false;
  if (dirtyFiles.length > 0) {
    if (!stash) {
      return {
        ok: false,
        status: 'dirty_worktree',
        localSha: localSha.slice(0, 7),
        remoteSha: remoteSha.slice(0, 7),
        dirtyCount: dirtyFiles.length,
        incomingUxFiles: incomingUxFiles.slice(0, 20),
      };
    }
    const stashRes = runGit(repoDir, ['stash', 'push', '-m', 'merlin-os-auto-update'], 10_000);
    if (!stashRes.ok) {
      return { ok: false, status: 'stash_failed', error: stashRes.err.slice(0, 200) };
    }
    stashed = true;
  }

  const pullRes = runGit(repoDir, ['pull', '--ff-only', remote, targetBranch], 20_000);
  if (!pullRes.ok) {
    if (stashed) runGit(repoDir, ['stash', 'pop'], 10_000);
    return {
      ok: false,
      status: 'ff_pull_failed',
      localSha: localSha.slice(0, 7),
      remoteSha: remoteSha.slice(0, 7),
      error: pullRes.err.slice(0, 200),
    };
  }

  let stashConflict = false;
  if (stashed) {
    const popRes = runGit(repoDir, ['stash', 'pop'], 10_000);
    if (!popRes.ok) stashConflict = true;
  }

  const newSha = runGit(repoDir, ['rev-parse', 'HEAD'], 5000).out || remoteSha;
  osData.osSha = newSha.slice(0, 12);
  osData.updatedAt = new Date().toISOString();
  writeJsonAtomic(env.osFile, osData, 0o600);

  return {
    ok: true,
    status: 'updated',
    fromSha: localSha.slice(0, 7),
    toSha: newSha.slice(0, 7),
    updatedCount: incomingFiles.length,
    uxUpdated: incomingUxFiles.length > 0,
    updatedUxFiles: incomingUxFiles.slice(0, 20),
    stashConflict,
  };
}
