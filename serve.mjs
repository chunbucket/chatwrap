#!/usr/bin/env node
/**
 * Zero-dependency localhost static server for chatwrap.
 * Binds strictly to 127.0.0.1 (never exposes your local archive to LAN/WAN).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  applyAtomicArchiveAction,
  detectAgentEngines,
  handleAgentChatSSE,
  isAgentJobRunning,
  isSynthesisRunning,
  isTrustedLocalRequest,
  runAutoOptionBSynthesis,
  stopActiveAgentJob,
  stopActiveSynthesisJob,
  undoAgentEdit,
} from './scripts/agent-bridge.mjs';
import {
  ensureMerlinHome,
  getPublicOsStatus,
  isValidAppId,
  merlinHomeExists,
  registerApp,
  resolveAppAsset,
  scaffoldApp,
  updateMerlinOs,
} from './scripts/merlin-os.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CLI_ARGS = new Set(process.argv.slice(2));
const PORT = Number(process.env.PORT ?? 4740);
const HOST = '127.0.0.1';
const SCRATCH_DIR = path.join(ROOT, 'scratch');
const PID_FILE = path.join(SCRATCH_DIR, 'serve.pid');
const CHATS_DIR = path.join(SCRATCH_DIR, 'chats');
const ACTIVE_CHAT_FILE = path.join(CHATS_DIR, 'active.json');
const POSTER_CACHE_DIR = path.join(SCRATCH_DIR, 'video-posters');
const IS_DAEMON_CHILD = CLI_ARGS.has('--daemon-child') || process.env.CHATWRAP_DAEMON === '1';
const AUTO_EXIT_ON_CLOSE = !CLI_ARGS.has('--no-auto-exit') && (
  CLI_ARGS.has('--auto-exit') ||
  IS_DAEMON_CHILD ||
  process.env.CHATWRAP_AUTO_EXIT === '1'
);
const AUTO_EXIT_GRACE_MS = Math.max(250, Number(process.env.CHATWRAP_IDLE_GRACE_MS ?? 12_000));
const TAB_STALE_MS = Math.max(AUTO_EXIT_GRACE_MS + 3000, 18_000);

function probeLocalServer(port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: HOST, port, path: '/api/lifecycle/status', timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function stopRunningDaemon() {
  let pid = 0;
  try {
    pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  } catch {}
  if (pid > 1) {
    try {
      process.kill(pid, 'SIGTERM');
      try { fs.unlinkSync(PID_FILE); } catch {}
      console.log(`chatwrap daemon (pid ${pid}) stopped.`);
      return true;
    } catch {}
  }
  try { if (fs.existsSync(PID_FILE)) fs.unlinkSync(PID_FILE); } catch {}
  console.log('chatwrap daemon is not running.');
  return false;
}

async function launchDetachedDaemon() {
  if (await probeLocalServer(PORT, 400)) {
    console.log(`chatwrap preview already running at http://${HOST}:${PORT}/`);
    process.exit(0);
  }
  const childArgs = [fileURLToPath(import.meta.url), '--daemon-child'];
  if (CLI_ARGS.has('--no-auto-exit')) childArgs.push('--no-auto-exit');
  const childEnv = {
    ...process.env,
    CHATWRAP_DAEMON: '1',
    CHATWRAP_AUTO_EXIT: CLI_ARGS.has('--no-auto-exit') ? '0' : '1',
  };
  const child = spawn(process.execPath, childArgs, {
    cwd: ROOT,
    env: childEnv,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    if (await probeLocalServer(PORT, 300)) {
      const modeNote = childEnv.CHATWRAP_AUTO_EXIT === '1'
        ? ' (survives closing terminal; auto-exits when all browser tabs close)'
        : ' (background daemon)';
      console.log(`chatwrap preview running at http://${HOST}:${PORT}/${modeNote}`);
      process.exit(0);
    }
    await new Promise(r => setTimeout(r, 120));
  }
  console.error(`chatwrap daemon did not respond on http://${HOST}:${PORT}/ within 6s.`);
  process.exit(1);
}

if (CLI_ARGS.has('--stop')) {
  stopRunningDaemon();
  process.exit(0);
}

if (CLI_ARGS.has('--daemon') && !CLI_ARGS.has('--daemon-child')) {
  await launchDetachedDaemon();
}

if (IS_DAEMON_CHILD) {
  // Closing the launching terminal sends SIGHUP; ignore it so the server stays up until browser tabs close.
  process.on('SIGHUP', () => {});
}

const ACTIVE_BUILD_PHASES = new Set(['starting', 'reading_db', 'extracting_media', 'redacting', 'writing_narrative', 'validating', 'error']);
const posterInFlight = new Map();
const MAX_POSTER_JOBS = 3;
let activePosterJobs = 0;
const posterQueue = [];
let mediaMapCache = { key: '', data: null };
let excerptsCache = { key: '', items: null, norm: null };
let activeChatId = null;
let closedChatIds = new Set();
let lastRootFingerprint = '';
let lastSnapshotCheckMs = 0;
let pickerSession = null;
let activeExtractProc = null;
let extractRunSeq = 0;
let boundPort = PORT;
const osEventClients = new Set();
const osWatchers = [];
let osWatchTimer = null;
const activeClientTabs = new Map();
let everSawBrowserClient = false;
let autoExitTimer = null;
let shuttingDown = false;

function hasActiveExternalBuild() {
  try {
    const fp = path.join(SCRATCH_DIR, 'build-status.json');
    if (!fs.existsSync(fp)) return false;
    const stat = fs.statSync(fp);
    if (Date.now() - stat.mtimeMs > 10 * 60 * 1000) return false;
    const st = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return Boolean(st && ACTIVE_BUILD_PHASES.has(st.phase) && st.phase !== 'error');
  } catch {
    return false;
  }
}

function isServerBusy() {
  return Boolean(
    (activeExtractProc && activeExtractProc.exitCode === null) ||
    isSynthesisRunning() ||
    isAgentJobRunning() ||
    activePosterJobs > 0 ||
    hasActiveExternalBuild()
  );
}

function removeOwnPidFile() {
  try {
    if (!fs.existsSync(PID_FILE)) return;
    const raw = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    if (raw === process.pid) fs.unlinkSync(PID_FILE);
  } catch {}
}

function shutdownServerCleanly() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (autoExitTimer) { clearTimeout(autoExitTimer); autoExitTimer = null; }
  stopActiveAgentJob();
  stopActiveSynthesisJob();
  if (activeExtractProc && activeExtractProc.exitCode === null) {
    try { activeExtractProc.kill('SIGTERM'); } catch {}
  }
  if (pickerSession?.proc && pickerSession.proc.exitCode === null) {
    try { pickerSession.proc.kill('SIGTERM'); } catch {}
  }
  for (const w of osWatchers) {
    try { w.close(); } catch {}
  }
  for (const client of osEventClients) {
    try { client.end(); } catch {}
  }
  osEventClients.clear();
  removeOwnPidFile();
  try {
    server.close(() => process.exit(0));
  } catch {
    process.exit(0);
  }
  const forceExit = setTimeout(() => process.exit(0), 1500);
  forceExit.unref?.();
}

function touchBrowserClient(tabId = '') {
  everSawBrowserClient = true;
  if (tabId) {
    activeClientTabs.set(String(tabId).slice(0, 64), Date.now());
  }
  if (autoExitTimer) {
    clearTimeout(autoExitTimer);
    autoExitTimer = null;
  }
}

function pruneStaleTabs() {
  const now = Date.now();
  for (const [id, ts] of activeClientTabs) {
    if (now - ts > TAB_STALE_MS) activeClientTabs.delete(id);
  }
}

function maybeScheduleAutoExit() {
  if (!AUTO_EXIT_ON_CLOSE || !everSawBrowserClient || shuttingDown) return;
  pruneStaleTabs();
  if (activeClientTabs.size > 0 || osEventClients.size > 0 || isServerBusy()) {
    if (autoExitTimer) {
      clearTimeout(autoExitTimer);
      autoExitTimer = null;
    }
    return;
  }
  if (autoExitTimer) return;
  autoExitTimer = setTimeout(() => {
    autoExitTimer = null;
    pruneStaleTabs();
    if (activeClientTabs.size === 0 && osEventClients.size === 0 && !isServerBusy()) {
      shutdownServerCleanly();
    }
  }, AUTO_EXIT_GRACE_MS);
  autoExitTimer.unref?.();
}

if (AUTO_EXIT_ON_CLOSE) {
  const sweepMs = Math.min(5000, Math.max(200, Math.floor(AUTO_EXIT_GRACE_MS / 2)));
  const sweep = setInterval(() => maybeScheduleAutoExit(), sweepMs);
  sweep.unref?.();
}

function broadcastOsEvent(eventName, payload) {
  if (osEventClients.size === 0) return;
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of osEventClients) {
    try {
      client.write(frame);
    } catch {
      osEventClients.delete(client);
    }
  }
}

function initMerlinOsRuntime(port) {
  if (process.env.MERLIN_DISABLE_OS === '1') return;
  // Never let ephemeral /tmp test servers pollute the user's real ~/Merlin/os.json
  const realRoot = (() => { try { return fs.realpathSync(ROOT); } catch { return ROOT; } })();
  if (!process.env.MERLIN_HOME && (realRoot.startsWith('/tmp/') || realRoot.startsWith('/private/tmp/'))) return;
  // Do not silently create ~/Merlin on a casual demo preview unless already initialized (or explicitly set via MERLIN_HOME)
  if (!process.env.MERLIN_HOME && !merlinHomeExists()) return;
  try {
    const env = ensureMerlinHome();
    registerApp(ROOT, { merlinHome: env.home, port, isHost: true });
    const triggerRefresh = () => {
      if (osWatchTimer) clearTimeout(osWatchTimer);
      osWatchTimer = setTimeout(() => {
        osWatchTimer = null;
        broadcastOsEvent('apps-changed', getPublicOsStatus({ hostAppDir: ROOT }));
      }, 180);
    };
    for (const watchPath of [env.appsDir, env.home]) {
      try {
        const w = fs.watch(watchPath, { persistent: false }, (ev, fname) => {
          if (watchPath === env.home && fname && fname !== 'os.json' && fname !== 'apps') return;
          triggerRefresh();
        });
        osWatchers.push(w);
      } catch {}
    }
  } catch {}
}

function slugifyId(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'chat';
}

const UPDATE_REPO = 'chunbucket/chatwrap';
const UPDATE_CACHE_TTL_MS = 60 * 60 * 1000;
let updateCheckCache = { ts: 0, data: null };

function execGit(args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: ROOT, timeout: 3000 }, (err, stdout) => {
      if (err) resolve(null);
      else resolve(String(stdout || '').trim());
    });
  });
}

async function checkGithubUpdate(force = false) {
  const now = Date.now();
  if (!force && updateCheckCache.data && (now - updateCheckCache.ts) < UPDATE_CACHE_TTL_MS) {
    return updateCheckCache.data;
  }
  const localSha = await execGit(['rev-parse', 'HEAD']);
  const localShort = localSha ? localSha.slice(0, 7) : '';
  const baseRes = {
    ok: false,
    updateAvailable: false,
    localSha: localSha || '',
    localShort,
    remoteSha: '',
    remoteShort: '',
    remoteSubject: '',
    remoteDate: '',
    repoUrl: `https://github.com/${UPDATE_REPO}`,
  };
  if (!localSha || typeof fetch !== 'function') return baseRes;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const resp = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/commits/main`, {
      headers: {
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'chatwrap-local-update-check',
      },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return baseRes;
    const json = await resp.json();
    const remoteSha = String(json?.sha || '').trim();
    if (!/^[0-9a-f]{7,40}$/i.test(remoteSha)) return baseRes;

    let updateAvailable = false;
    if (remoteSha.toLowerCase() !== localSha.toLowerCase()) {
      // If remote HEAD is already an ancestor of local HEAD (user has local commits ahead), do not nag
      const isAncestor = await new Promise((resolve) => {
        execFile('git', ['merge-base', '--is-ancestor', remoteSha, 'HEAD'], { cwd: ROOT, timeout: 3000 }, (err) => {
          resolve(!err);
        });
      });
      updateAvailable = !isAncestor;
    }

    const rawMsg = String(json?.commit?.message || '').split('\n')[0].trim();
    const result = {
      ok: true,
      updateAvailable,
      localSha,
      localShort,
      remoteSha,
      remoteShort: remoteSha.slice(0, 7),
      remoteSubject: rawMsg.slice(0, 120),
      remoteDate: String(json?.commit?.committer?.date || '').slice(0, 10),
      repoUrl: `https://github.com/${UPDATE_REPO}`,
    };
    updateCheckCache = { ts: now, data: result };
    return result;
  } catch {
    return baseRes;
  }
}

function isValidSlotId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]{1,64}$/.test(id);
}

function readJsonSafe(fp) {
  if (!fs.existsSync(fp)) return null;
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return null; }
}

function copyOrLinkFile(src, dst) {
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    if (fs.existsSync(dst)) fs.unlinkSync(dst);
    fs.linkSync(src, dst);
  } catch {
    fs.copyFileSync(src, dst);
  }
}

function getSlotDir(slotId) {
  if (!isValidSlotId(slotId)) return null;
  const d = path.join(CHATS_DIR, slotId);
  return fs.existsSync(path.join(d, 'wrapped-data.json')) ? d : null;
}

function loadActiveChatId() {
  const saved = readJsonSafe(ACTIVE_CHAT_FILE);
  closedChatIds = new Set(
    Array.isArray(saved?.closedIds)
      ? saved.closedIds.filter(id => isValidSlotId(id) && getSlotDir(id))
      : []
  );
  if (saved && isValidSlotId(saved.activeId) && getSlotDir(saved.activeId) && !closedChatIds.has(saved.activeId)) {
    activeChatId = saved.activeId;
  } else {
    activeChatId = null;
  }
}

function persistChatTabState() {
  try {
    fs.mkdirSync(CHATS_DIR, { recursive: true });
    fs.writeFileSync(ACTIVE_CHAT_FILE, JSON.stringify({
      activeId: activeChatId || null,
      closedIds: [...closedChatIds],
    }, null, 2) + '\n', { mode: 0o600 });
  } catch {}
}

function persistActiveChatId(id) {
  activeChatId = id;
  if (id) closedChatIds.delete(id);
  mediaMapCache = { key: '', data: null };
  excerptsCache = { key: '', items: null, norm: null };
  persistChatTabState();
}

function rootDataFingerprint() {
  const wdFile = path.join(ROOT, 'data', 'wrapped-data.json');
  const selFile = path.join(SCRATCH_DIR, 'chat-selection.json');
  const stFile = path.join(SCRATCH_DIR, 'build-status.json');
  const sig = (fp) => {
    try {
      const s = fs.statSync(fp);
      return `${s.size}:${Math.trunc(s.mtimeMs)}`;
    } catch {
      return '0';
    }
  };
  return `${sig(wdFile)}|${sig(selFile)}|${sig(stFile)}`;
}

function snapshotRootChat(forceActivate = false) {
  const wdFile = path.join(ROOT, 'data', 'wrapped-data.json');
  const wd = readJsonSafe(wdFile);
  if (!wd || !wd.meta) return null;

  const sel = readJsonSafe(path.join(SCRATCH_DIR, 'chat-selection.json'));
  const title = String(wd.meta.title || 'Chat').trim() || 'Chat';
  const year = Number(wd.meta.year || 2026);
  const yearLabel = wd.meta.scope === 'all_time'
    ? String(wd.meta.yearLabel || 'All Time')
    : String(year);
  const slotSuffix = wd.meta.scope === 'all_time' ? 'all' : String(year);
  // Avoid creating a synthetic placeholder slot once real local chats exist
  const existingSlots = fs.existsSync(CHATS_DIR)
    ? fs.readdirSync(CHATS_DIR).filter(name => isValidSlotId(name) && fs.existsSync(path.join(CHATS_DIR, name, 'wrapped-data.json')))
    : [];
  const isSyntheticDemo = title === 'WAGMI' || title === 'SUNSET CLUB' || String(wd.meta.subtitle || '').includes('Synthetic Demo');
  if (isSyntheticDemo && existingSlots.length > 0) {
    return null;
  }

  const slotId = sel && Number.isFinite(Number(sel.chat_id))
    ? `chat-${Math.trunc(Number(sel.chat_id))}-${slotSuffix}`
    : `${slugifyId(title)}-${slotSuffix}`;
  if (!isValidSlotId(slotId)) return null;

  const slotDir = path.join(CHATS_DIR, slotId);
  fs.mkdirSync(slotDir, { recursive: true });
  fs.copyFileSync(wdFile, path.join(slotDir, 'wrapped-data.json'));
  const vdFile = path.join(ROOT, 'data', 'vault-data.json');
  if (fs.existsSync(vdFile)) fs.copyFileSync(vdFile, path.join(slotDir, 'vault-data.json'));

  for (const extra of ['local-vault-manifest.json', 'local-link-previews.json', 'local-media-map.json', 'redacted-excerpts.json', 'analysis-brief.json']) {
    const src = path.join(SCRATCH_DIR, extra);
    const dst = path.join(slotDir, extra);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
    else if (fs.existsSync(dst)) {
      try { fs.unlinkSync(dst); } catch {}
    }
  }

  // Hard-link extracted photos into the slot (clearing stale files if this slot is re-wrapped)
  const rootMediaDir = path.join(ROOT, 'media', 'extracted');
  const slotMediaDir = path.join(slotDir, 'media', 'extracted');
  if (fs.existsSync(slotMediaDir)) {
    try { fs.rmSync(slotMediaDir, { recursive: true, force: true }); } catch {}
  }
  if (fs.existsSync(rootMediaDir)) {
    fs.mkdirSync(slotMediaDir, { recursive: true });
    for (const fname of fs.readdirSync(rootMediaDir)) {
      if (fname.startsWith('.')) continue;
      copyOrLinkFile(path.join(rootMediaDir, fname), path.join(slotMediaDir, fname));
    }
  }

  let synthesized = false;
  try {
    const rawWd = fs.readFileSync(wdFile, 'utf8');
    synthesized = !rawWd.includes('Local placeholder') && Array.isArray(wd.principles) && wd.principles.length > 0;
  } catch {}
  const metaSummary = {
    id: slotId,
    chatId: sel && Number.isFinite(Number(sel.chat_id)) ? Math.trunc(Number(sel.chat_id)) : null,
    title,
    year: yearLabel,
    yearKey: slotSuffix,
    members: Array.isArray(wd.meta.members) ? wd.meta.members.map(m => String(m.label || m.id || '')).filter(Boolean) : [],
    messages: Number(wd.totals?.messages || 0),
    totalDbRows: Number(wd.totals?.messages || 0) + Number(wd.totals?.tapbacks || 0),
    photos: Array.isArray(wd.photos) ? wd.photos.length : Number(wd.totals?.photos || 0),
    synthesized,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(slotDir, 'slot-meta.json'), JSON.stringify(metaSummary, null, 2) + '\n', { mode: 0o600 });
  if (forceActivate || !activeChatId) {
    persistActiveChatId(slotId);
  }
  return slotId;
}

function syncRootSnapshotIfChanged(force = false) {
  const now = Date.now();
  if (!force && now - lastSnapshotCheckMs < 500) return;
  lastSnapshotCheckMs = now;
  const status = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json'));
  if (status && ACTIVE_BUILD_PHASES.has(status.phase)) {
    return;
  }
  const fp = rootDataFingerprint();
  if (fp === lastRootFingerprint) return;
  const prevFp = lastRootFingerprint;
  lastRootFingerprint = fp;
  const newlyFinished = Boolean(prevFp) && (!status || status.phase === 'ready' || status.phase === 'writing_narrative');
  snapshotRootChat(newlyFinished);
}

function normalizeTranscriptText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d'"`]/g, '')
    .replace(/\u2588+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadActiveExcerpts() {
  const slotDir = activeChatId ? getSlotDir(activeChatId) : null;
  const candidates = [
    slotDir ? path.join(slotDir, 'redacted-excerpts.json') : null,
    path.join(SCRATCH_DIR, 'redacted-excerpts.json'),
  ].filter(Boolean);
  const filePath = candidates.find(p => fs.existsSync(p));
  if (!filePath) return null;
  let st;
  try { st = fs.statSync(filePath); } catch { return null; }
  const cacheKey = `${filePath}:${Math.trunc(st.mtimeMs)}:${st.size}`;
  if (excerptsCache.key === cacheKey && Array.isArray(excerptsCache.items)) {
    return excerptsCache;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const items = Array.isArray(parsed?.excerpts) ? parsed.excerpts : [];
    const norm = items.map(it => normalizeTranscriptText(it?.text));
    excerptsCache = { key: cacheKey, items, norm };
    return excerptsCache;
  } catch {
    return null;
  }
}

const TRANSCRIPT_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'into', 'over', 'after', 'before',
  'while', 'when', 'where', 'what', 'which', 'their', 'there', 'they', 'them', 'then',
  'than', 'just', 'like', 'about', 'around', 'through', 'between', 'across', 'during',
  'month', 'year', 'week', 'days', 'text', 'texts', 'chat', 'group', 'messages', 'message',
  'opened', 'closed', 'started', 'ended', 'kicked', 'spilled', 'turned', 'stayed', 'kept',
  'still', 'more', 'most', 'some', 'very', 'much', 'even', 'back', 'down', 'also', 'both',
  'each', 'every', 'first', 'last', 'next', 'other', 'only', 'same', 'such', 'your', 'were',
  'been', 'being', 'have', 'has', 'had', 'does', 'did', 'will', 'would', 'could', 'should',
  'you', 'are', 'was', 'not', 'but', 'all', 'out', 'off', 'one', 'two', 'three', 'four',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug',
  'sep', 'sept', 'oct', 'nov', 'dec',
]);

const MONTH_NAME_TO_NUM = {
  jan: '01', january: '01', feb: '02', february: '02', mar: '03', march: '03',
  apr: '04', april: '04', may: '05', jun: '06', june: '06', jul: '07', july: '07',
  aug: '08', august: '08', sep: '09', sept: '09', september: '09',
  oct: '10', october: '10', nov: '11', november: '11', dec: '12', december: '12',
};

function extractMentionedDate(text, fallbackMonth = '') {
  const m = String(text || '').match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})\b/i);
  if (!m) return '';
  const mo = MONTH_NAME_TO_NUM[m[1].toLowerCase()];
  const day = Number(m[2]);
  if (!mo || day < 1 || day > 31) return '';
  const yr = (fallbackMonth && /^\d{4}/.test(fallbackMonth)) ? fallbackMonth.slice(0, 4) : '2026';
  return `${yr}-${mo}-${String(day).padStart(2, '0')}`;
}

function findTranscriptContext({ q = '', date = '', month = '', who = '', mode = 'quote', matchOffset = 0, index = null, before = 12, after = 16 }) {
  const loaded = loadActiveExcerpts();
  if (!loaded || !loaded.items.length) {
    return { ok: false, reason: 'no_transcript' };
  }
  const { items, norm } = loaded;
  const total = items.length;
  const bWin = Math.max(0, Math.min(60, Number.isFinite(before) ? Math.trunc(before) : 12));
  const aWin = Math.max(0, Math.min(60, Number.isFinite(after) ? Math.trunc(after) : 16));

  let matchIndex = -1;
  let altMatches = [];
  if (index !== null && Number.isInteger(index) && index >= 0 && index < total) {
    matchIndex = index;
  } else {
    const qNorm = normalizeTranscriptText(q);
    const qTokens = qNorm.split(' ').filter(t => t.length >= 2);
    const inferredDate = (!date && mode === 'topic') ? extractMentionedDate(q, month) : '';
    const qDate = String(date || inferredDate || '').slice(0, 10);
    const qMonth = String(month || qDate.slice(0, 7) || '').slice(0, 7);
    const qWho = String(who || '').trim().toLowerCase();
    const targetDayMs = qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? Date.parse(`${qDate}T12:00:00Z`) : NaN;

    let bestScore = -1;
    let bestIdx = -1;

    if (qNorm && mode !== 'topic') {
      for (let i = 0; i < total; i++) {
        const nt = norm[i];
        if (!nt) continue;
        const it = items[i];
        let textScore = 0;
        if (nt === qNorm) {
          textScore = 100;
        } else if (qNorm.length >= 6 && nt.includes(qNorm)) {
          textScore = 82;
        } else if (nt.length >= 8 && qNorm.includes(nt)) {
          textScore = 68;
        } else if (qTokens.length >= 3 && (!qMonth || String(it.date || '').startsWith(qMonth))) {
          let hits = 0;
          for (const tk of qTokens) {
            if (nt.includes(tk)) hits++;
          }
          const ratio = hits / qTokens.length;
          if (ratio >= 0.65) textScore = Math.round(30 + ratio * 35);
        }
        if (textScore <= 0) continue;

        let score = textScore;
        if (qDate && it.date === qDate) {
          score += 45;
        } else if (!Number.isNaN(targetDayMs) && it.date) {
          const diffDays = Math.abs(Date.parse(`${it.date}T12:00:00Z`) - targetDayMs) / 86_400_000;
          if (diffDays <= 2) score += 28;
          else if (diffDays <= 7) score += 14;
          else if (qMonth && it.date.startsWith(qMonth)) score += 8;
        }
        if (qWho && String(it.who || '').trim().toLowerCase() === qWho) {
          score += 12;
        }
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
          if (score >= 157) break;
        }
      }
    }

    // Topic / narrative reference matching (for Key Takeaways & Landmark summaries)
    if (bestIdx === -1 && qNorm) {
      const keywords = [...new Set(
        qNorm.split(' ').filter(t => t.length >= 3 && !TRANSCRIPT_STOPWORDS.has(t) && !/^\d+$/.test(t))
      )];
      if (keywords.length) {
        // Scope to target month if available, else full transcript
        const scopeIndices = [];
        for (let i = 0; i < total; i++) {
          if (!qMonth || String(items[i]?.date || '').startsWith(qMonth)) {
            scopeIndices.push(i);
          }
        }
        const indices = scopeIndices.length ? scopeIndices : Array.from({ length: total }, (_, i) => i);

        // Compute inverse document frequency inside scope so rare nouns ("telegram", "citibike", "usm") dominate
        const df = new Map(keywords.map(k => [k, 0]));
        const lineHits = new Map(); // idx -> matched keywords[]
        for (const i of indices) {
          const nt = norm[i];
          if (!nt) continue;
          let matched = null;
          for (const kw of keywords) {
            if (nt.includes(kw)) {
              df.set(kw, (df.get(kw) || 0) + 1);
              if (!matched) matched = [];
              matched.push(kw);
            }
          }
          if (matched) lineHits.set(i, matched);
        }

        const kwWeight = new Map();
        for (const kw of keywords) {
          const freq = df.get(kw) || 0;
          if (freq > 0) kwWeight.set(kw, 12 / Math.log2(2 + freq));
        }

        // Score every hit message using its own keywords + a ±4 message neighborhood cluster
        const scored = [];
        for (const [i, ownMatched] of lineHits.entries()) {
          const seen = new Set(ownMatched);
          let score = 0;
          for (const kw of ownMatched) score += (kwWeight.get(kw) || 0) * 1.4;
          for (let j = Math.max(0, i - 4); j <= Math.min(total - 1, i + 4); j++) {
            if (j === i) continue;
            const nh = lineHits.get(j);
            if (!nh) continue;
            for (const kw of nh) {
              if (!seen.has(kw)) {
                seen.add(kw);
                score += (kwWeight.get(kw) || 0) * 0.9;
              }
            }
          }
          const it = items[i] || {};
          if (qDate && it.date === qDate) score += 18;
          else if (!Number.isNaN(targetDayMs) && it.date) {
            const diffDays = Math.abs(Date.parse(`${it.date}T12:00:00Z`) - targetDayMs) / 86_400_000;
            if (diffDays <= 2) score += 9;
          }
          if (qWho && String(it.who || '').trim().toLowerCase() === qWho) score += 3;
          score += Math.min(6, Number(it.reacts || 0) * 1.5 + Number(it.replies || 0) * 0.3);
          scored.push({ idx: i, score });
        }

        scored.sort((a, b) => b.score - a.score);
        // Deduplicate into distinct conversation moments (at least 35 messages apart)
        for (const cand of scored) {
          if (altMatches.every(prev => Math.abs(prev - cand.idx) >= 35)) {
            altMatches.push(cand.idx);
            if (altMatches.length >= 5) break;
          }
        }
        if (altMatches.length) {
          const pickSlot = ((Number(matchOffset) || 0) % altMatches.length + altMatches.length) % altMatches.length;
          bestIdx = altMatches[pickSlot];
        }
      }
    }

    if (bestIdx === -1 && qDate) {
      const sameDay = [];
      for (let i = 0; i < total; i++) {
        if (items[i]?.date === qDate) sameDay.push(i);
      }
      if (sameDay.length) {
        bestIdx = sameDay[Math.floor(sameDay.length / 2)];
      }
    }
    matchIndex = bestIdx;
  }

  if (matchIndex < 0) {
    return { ok: false, reason: 'not_found' };
  }

  const startIndex = Math.max(0, matchIndex - bWin);
  const endIndex = Math.min(total - 1, matchIndex + aWin);
  const lines = [];
  for (let i = startIndex; i <= endIndex; i++) {
    const it = items[i] || {};
    lines.push({
      index: i,
      date: String(it.date || ''),
      time: String(it.time || ''),
      who: String(it.who || ''),
      text: String(it.text || ''),
      reacts: Number(it.reacts || 0),
      reactLabel: String(it.reactLabel || ''),
      isMatch: i === matchIndex,
    });
  }

  const anchor = items[matchIndex] || {};
  return {
    ok: true,
    matchIndex,
    total,
    startIndex,
    endIndex,
    hasEarlier: startIndex > 0,
    hasLater: endIndex < total - 1,
    anchorDate: String(anchor.date || ''),
    anchorTime: String(anchor.time || ''),
    altMatches,
    lines,
  };
}

function listSavedChats() {
  syncRootSnapshotIfChanged(true);
  if (!fs.existsSync(CHATS_DIR)) return { activeId: activeChatId, chats: [] };
  const chats = [];
  for (const name of fs.readdirSync(CHATS_DIR)) {
    if (!isValidSlotId(name)) continue;
    const slotDir = path.join(CHATS_DIR, name);
    const meta = readJsonSafe(path.join(slotDir, 'slot-meta.json'));
    if (meta && meta.id) {
      chats.push(meta);
    } else if (fs.existsSync(path.join(slotDir, 'wrapped-data.json'))) {
      const wd = readJsonSafe(path.join(slotDir, 'wrapped-data.json'));
      if (wd && wd.meta) {
        chats.push({
          id: name,
          title: String(wd.meta.title || name),
          year: wd.meta.scope === 'all_time' ? String(wd.meta.yearLabel || 'All Time') : Number(wd.meta.year || 2026),
          members: Array.isArray(wd.meta.members) ? wd.meta.members.map(m => String(m.label || m.id || '')).filter(Boolean) : [],
          messages: Number(wd.totals?.messages || 0),
          photos: Array.isArray(wd.photos) ? wd.photos.length : 0,
          updatedAt: '',
        });
      }
    }
  }
  const hasRealChats = chats.some(c => /^chat-\d+-/.test(c.id));
  const filtered = hasRealChats ? chats.filter(c => c.id !== 'sunset-club-2026') : chats;
  filtered.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const openChats = filtered.filter(c => !closedChatIds.has(c.id));
  if (activeChatId && !openChats.some(c => c.id === activeChatId)) {
    persistActiveChatId(openChats[0]?.id || null);
  } else if (!activeChatId && openChats.length) {
    persistActiveChatId(openChats[0].id);
  }
  return { activeId: activeChatId, chats: openChats, totalSaved: filtered.length };
}

loadActiveChatId();
syncRootSnapshotIfChanged();

function withPosterSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      activePosterJobs++;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          activePosterJobs--;
          const next = posterQueue.shift();
          if (next) next();
        });
    };
    if (activePosterJobs < MAX_POSTER_JOBS) run();
    else posterQueue.push(run);
  });
}

function getLocalMediaMap() {
  const slotDir = activeChatId ? getSlotDir(activeChatId) : null;
  const slotMapFile = slotDir ? path.join(slotDir, 'local-media-map.json') : '';
  const mapFile = (slotMapFile && fs.existsSync(slotMapFile))
    ? slotMapFile
    : path.join(SCRATCH_DIR, 'local-media-map.json');
  if (!fs.existsSync(mapFile)) {
    mediaMapCache = { key: '', data: null };
    return null;
  }
  try {
    const st = fs.statSync(mapFile);
    const key = `${mapFile}:${st.size}:${Math.trunc(st.mtimeMs)}`;
    if (mediaMapCache.key === key && mediaMapCache.data) return mediaMapCache.data;
    const parsed = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    mediaMapCache = { key, data: parsed };
    return parsed;
  } catch {
    return null;
  }
}

function pipeFileSafely(filePath, res, opts) {
  const stream = fs.createReadStream(filePath, opts);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (!res.writableEnded) res.end();
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

function findFfmpeg() {
  for (const cand of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

function generateVideoPoster(srcPath, mediaId) {
  fs.mkdirSync(POSTER_CACHE_DIR, { recursive: true });
  const srcStat = fs.statSync(srcPath);
  const srcKey = crypto
    .createHash('sha1')
    .update(`${srcPath}|${srcStat.size}|${Math.trunc(srcStat.mtimeMs)}`)
    .digest('hex')
    .slice(0, 12);
  const dstPath = path.join(POSTER_CACHE_DIR, `${mediaId}-${srcKey}.jpg`);
  if (fs.existsSync(dstPath) && fs.statSync(dstPath).size > 200) {
    return Promise.resolve(dstPath);
  }
  if (posterInFlight.has(dstPath)) return posterInFlight.get(dstPath);

  const ffmpegBin = findFfmpeg();
  const tmpPath = `${dstPath}.${process.pid}.${Date.now()}.tmp.jpg`;

  const tryFfmpeg = (seekSec) => new Promise((resolve, reject) => {
    if (!ffmpegBin) return reject(new Error('no_ffmpeg'));
    execFile(
      ffmpegBin,
      ['-y', '-loglevel', 'error', '-ss', String(seekSec), '-i', srcPath, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '3', tmpPath],
      { timeout: 15000 },
      (err) => {
        if (!err && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 200) {
          return resolve(tmpPath);
        }
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
        reject(err || new Error('ffmpeg_failed'));
      }
    );
  });

  const tryQlmanage = () => new Promise((resolve, reject) => {
    if (!fs.existsSync('/usr/bin/qlmanage')) return reject(new Error('no_qlmanage'));
    const qlOut = path.join(POSTER_CACHE_DIR, `ql_${mediaId}_${Date.now()}`);
    fs.mkdirSync(qlOut, { recursive: true });
    execFile('/usr/bin/qlmanage', ['-t', '-s', '640', '-o', qlOut, srcPath], { timeout: 15000 }, (err) => {
      try {
        if (err) return reject(err);
        const files = fs.readdirSync(qlOut).filter(f => /\.(png|jpe?g)$/i.test(f));
        if (!files.length) return reject(new Error('no_ql_output'));
        const produced = path.join(qlOut, files[0]);
        if (fs.existsSync('/usr/bin/sips')) {
          execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '84', produced, '--out', tmpPath], { timeout: 10000 }, (sErr) => {
            try { fs.rmSync(qlOut, { recursive: true, force: true }); } catch {}
            if (!sErr && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 200) return resolve(tmpPath);
            reject(sErr || new Error('sips_convert_failed'));
          });
        } else {
          fs.copyFileSync(produced, tmpPath);
          fs.rmSync(qlOut, { recursive: true, force: true });
          resolve(tmpPath);
        }
      } catch (e) {
        try { fs.rmSync(qlOut, { recursive: true, force: true }); } catch {}
        reject(e);
      }
    });
  });

  const p = withPosterSlot(() =>
    tryFfmpeg(0.25)
      .catch(() => tryFfmpeg(0))
      .catch(() => tryQlmanage())
      .then(() => {
        fs.renameSync(tmpPath, dstPath);
        return dstPath;
      })
  )
    .then((outPath) => {
      posterInFlight.delete(dstPath);
      return outPath;
    })
    .catch((err) => {
      posterInFlight.delete(dstPath);
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      throw err;
    });

  posterInFlight.set(dstPath, p);
  return p;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.caf': 'audio/x-caf',
};

function readBodyRaw(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('too_large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBodyJson(req, maxBytes = 8192) {
  return readBodyRaw(req, maxBytes).then((buf) => {
    try {
      return JSON.parse(buf.toString('utf8') || '{}');
    } catch {
      return {};
    }
  });
}

function isAllowedHost(req) {
  const hostHdr = String(req.headers.host || '').toLowerCase();
  return hostHdr === `127.0.0.1:${boundPort}` || hostHdr === `localhost:${boundPort}`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function writeBuildStatusSafe(payload) {
  try {
    fs.mkdirSync(SCRATCH_DIR, { recursive: true });
    const statusPath = path.join(SCRATCH_DIR, 'build-status.json');
    const tmpPath = `${statusPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify({
      ...payload,
      updatedAt: new Date().toISOString(),
    }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmpPath, statusPath);
  } catch {}
}

function loadPreviousSynthesizedSlot(chatId, yearVal) {
  if (!Number.isFinite(Number(chatId))) return null;
  const suffix = String(yearVal || '').toLowerCase() === 'all' ? 'all' : String(yearVal || 2026);
  const slotId = `chat-${Math.trunc(Number(chatId))}-${suffix}`;
  const slotDir = getSlotDir(slotId);
  if (!slotDir) return null;
  const wp = path.join(slotDir, 'wrapped-data.json');
  try {
    const raw = fs.readFileSync(wp, 'utf8');
    if (raw.includes('Local placeholder')) return null;
    const wd = JSON.parse(raw);
    if (!Array.isArray(wd.principles) || wd.principles.length === 0) return null;
    return { slotId, wd };
  } catch {
    return null;
  }
}

function mergePreviousSynthesisOntoRoot(prevSlot) {
  if (!prevSlot || !prevSlot.wd) return null;
  const rootWp = path.join(ROOT, 'data', 'wrapped-data.json');
  const nextWd = readJsonSafe(rootWp);
  if (!nextWd || !Array.isArray(nextWd.landmarks)) return null;
  const prevWd = prevSlot.wd;

  const prevPhotosBySrc = new Map((prevWd.photos || []).map(p => [p.src, p]));
  const prevPhotoCountByMonth = new Map();
  for (const p of (prevWd.photos || [])) {
    const mo = p.month || String(p.date || '').slice(0, 7);
    if (mo) prevPhotoCountByMonth.set(mo, (prevPhotoCountByMonth.get(mo) || 0) + 1);
  }
  const nextPhotoCountByMonth = new Map();
  for (const p of (nextWd.photos || [])) {
    const mo = p.month || String(p.date || '').slice(0, 7);
    if (mo) nextPhotoCountByMonth.set(mo, (nextPhotoCountByMonth.get(mo) || 0) + 1);
    const oldP = prevPhotosBySrc.get(p.src);
    if (oldP && oldP.caption && !String(oldP.caption).includes('Local placeholder')) {
      p.caption = oldP.caption;
    }
  }

  const prevLmByMonth = new Map((prevWd.landmarks || []).map(l => [l.month, l]));
  const dirtyMonths = [];
  const nextValidPhotoSrcs = new Set((nextWd.photos || []).map(p => p.src));

  nextWd.landmarks.forEach((lm, idx) => {
    const old = prevLmByMonth.get(lm.month);
    if (!old) {
      if (Number(lm.msgCount || 0) > 0) dirtyMonths.push(lm.month);
      return;
    }
    const prevMsgs = Number(old.msgCount || 0);
    const nextMsgs = Number(lm.msgCount || 0);
    const prevPhs = prevPhotoCountByMonth.get(lm.month) || 0;
    const nextPhs = nextPhotoCountByMonth.get(lm.month) || 0;
    const changed = nextMsgs > prevMsgs || nextPhs > prevPhs;
    if (changed) dirtyMonths.push(lm.month);

    // Carry forward all existing narrative synthesis so unchanged months stay 100% intact
    lm.title = old.title || lm.title;
    lm.subtitle = old.subtitle || lm.subtitle;
    if (Array.isArray(old.takeaways) && old.takeaways.length) lm.takeaways = old.takeaways;
    if (Array.isArray(old.chapters) && old.chapters.length) lm.chapters = old.chapters;
    if (old.quote) {
      lm.quote = old.quote;
      lm.quoteWho = old.quoteWho || '';
      lm.quoteDate = old.quoteDate || '';
    }
    if (old.photo && nextValidPhotoSrcs.has(old.photo)) {
      lm.photo = old.photo;
      lm.photoDate = old.photoDate || lm.photoDate;
      lm.photoCity = old.photoCity || lm.photoCity;
      lm.photoWho = old.photoWho || lm.photoWho;
      lm.photoCaption = old.photoCaption || lm.photoCaption;
    }
    if (Array.isArray(prevWd.monthlySummaries) && typeof prevWd.monthlySummaries[idx] === 'string' && prevWd.monthlySummaries[idx]) {
      if (!Array.isArray(nextWd.monthlySummaries)) nextWd.monthlySummaries = [];
      nextWd.monthlySummaries[idx] = prevWd.monthlySummaries[idx];
    }
  });

  if (Array.isArray(prevWd.peakMoments) && prevWd.peakMoments.length) {
    nextWd.peakMoments = prevWd.peakMoments;
  }
  if (Array.isArray(prevWd.principles) && prevWd.principles.length) {
    nextWd.principles = prevWd.principles;
  }
  if (prevWd.meta?.closingQuote) {
    nextWd.meta.closingQuote = prevWd.meta.closingQuote;
    nextWd.meta.closingAttr = prevWd.meta.closingAttr || '';
  }

  fs.writeFileSync(rootWp, JSON.stringify(nextWd, null, 2) + '\n');
  const prevTotal = Number(prevWd.totals?.messages || 0);
  const newTotal = Number(nextWd.totals?.messages || 0);
  return {
    dirtyMonths,
    prevTotal,
    newTotal,
    addedMessages: Math.max(0, newTotal - prevTotal),
  };
}

function startLocalExtraction() {
  const extractScript = path.join(ROOT, 'scripts', 'extract-chat.py');
  if (!fs.existsSync(extractScript)) return;

  if (activeExtractProc && activeExtractProc.exitCode === null && !activeExtractProc.killed) {
    try { activeExtractProc.kill('SIGTERM'); } catch {}
  }
  stopActiveSynthesisJob();
  const runId = ++extractRunSeq;
  const selPath = path.join(SCRATCH_DIR, 'chat-selection.json');
  const baseSel = readJsonSafe(selPath);
  const wantsAutoSynth = Boolean(baseSel && baseSel.mode === 'full_consented' && baseSel.consent);
  const queue = (baseSel && Array.isArray(baseSel.queue) && baseSel.queue.length > 1)
    ? baseSel.queue
    : null;

  const spawnOne = () => new Promise((resolve) => {
    const args = [extractScript, '--from-selection'];
    if (process.env.CHATWRAP_DB) {
      args.push('--db', process.env.CHATWRAP_DB);
    }
    if (process.env.CHATWRAP_CONTACTS_DIR) {
      args.push('--contacts-dir', process.env.CHATWRAP_CONTACTS_DIR);
    }
    const ex = spawn('python3', args, {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    activeExtractProc = ex;
    ex.on('exit', (exCode) => {
      if (activeExtractProc === ex) activeExtractProc = null;
      resolve(exCode ?? 1);
    });
    ex.on('error', () => {
      if (activeExtractProc === ex) activeExtractProc = null;
      resolve(1);
    });
  });

  if (!queue) {
    void (async () => {
      const prevSlot = loadPreviousSynthesizedSlot(baseSel?.chat_id, baseSel?.year);
      const exCode = await spawnOne();
      if (runId !== extractRunSeq) return;
      if (exCode !== 0) {
        const curStatus = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json'));
        if (!curStatus || curStatus.phase !== 'error') {
          writeBuildStatusSafe({
            phase: 'error',
            step: 1,
            totalSteps: 5,
            label: 'Local extraction hit a snag — check Messages Full Disk Access or retry from Terminal.',
          });
        }
        maybeScheduleAutoExit();
        return;
      }

      const deltaInfo = prevSlot ? mergePreviousSynthesisOntoRoot(prevSlot) : null;
      lastRootFingerprint = '';
      snapshotRootChat(true);
      lastRootFingerprint = rootDataFingerprint();

      if (wantsAutoSynth) {
        const curStatus = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json')) || {};
        if (deltaInfo && deltaInfo.dirtyMonths.length === 0) {
          writeBuildStatusSafe({
            phase: 'ready',
            step: 5,
            totalSteps: 5,
            progress: 100,
            year: String(baseSel.year || curStatus.year || 2026),
            chatName: curStatus.chatName || undefined,
            isDm: curStatus.isDm,
            label: 'Already up to date — opening Chatwrap!',
          });
          maybeScheduleAutoExit();
          return;
        }
        const synthRes = await runAutoOptionBSynthesis({
          rootDir: ROOT,
          deltaInfo: deltaInfo && deltaInfo.dirtyMonths.length > 0 ? deltaInfo : null,
          onProgress: ({ progress, label }) => {
            if (runId !== extractRunSeq) return;
            writeBuildStatusSafe({
              phase: 'writing_narrative',
              step: 4,
              totalSteps: 5,
              progress,
              year: String(baseSel.year || curStatus.year || 2026),
              chatName: curStatus.chatName || undefined,
              isDm: curStatus.isDm,
              label,
            });
          },
        });
        if (runId !== extractRunSeq) return;
        if (synthRes.ok) {
          lastRootFingerprint = '';
          snapshotRootChat(true);
          lastRootFingerprint = rootDataFingerprint();
          writeBuildStatusSafe({
            phase: 'ready',
            step: 5,
            totalSteps: 5,
            progress: 100,
            year: String(baseSel.year || curStatus.year || 2026),
            chatName: curStatus.chatName || undefined,
            isDm: curStatus.isDm,
            label: 'Stories, photos & principles ready — opening Chatwrap!',
          });
        } else {
          const fallbackMsg = synthRes.reason === 'no_agent_cli'
            ? 'Stats, map & photos ready. No local agent CLI found for Step 4 — open now to explore.'
            : 'Stats, map & photos ready. Semantic synthesis paused (offline or agent busy) — open now to explore.';
          writeBuildStatusSafe({
            phase: 'awaiting_agent',
            step: 4,
            totalSteps: 5,
            progress: 82,
            year: String(baseSel.year || curStatus.year || 2026),
            chatName: curStatus.chatName || undefined,
            isDm: curStatus.isDm,
            label: fallbackMsg,
          });
        }
      }
      maybeScheduleAutoExit();
    })();
    return;
  }

  // Multi-select batch queue: extract each selected chat into its own tab slot sequentially
  void (async () => {
    let builtCount = 0;
    const total = queue.length;
    const totalSteps = wantsAutoSynth ? 5 : 3;
    for (let i = 0; i < total; i++) {
      if (runId !== extractRunSeq) return;
      const item = queue[i];
      const nextSel = {
        ...baseSel,
        chat_id: Number(item.chat_id),
        title: '',
        chat_name: String(item.chat_name || ''),
        is_dm: Boolean(item.is_dm),
        resolved_handles: (item.resolved_handles && typeof item.resolved_handles === 'object') ? item.resolved_handles : {},
      };
      delete nextSel.queue;
      try {
        fs.writeFileSync(selPath, JSON.stringify(nextSel, null, 2) + '\n', { mode: 0o600 });
      } catch {}
      writeBuildStatusSafe({
        phase: 'reading_db',
        step: Math.min(totalSteps - 1, 1 + Math.floor(((i + 0.5) / total) * (totalSteps - 1))),
        totalSteps,
        progress: Math.max(6, Math.min(92, Math.round((i / total) * 90) + 6)),
        year: String(baseSel.year || 2026),
        chatName: item.chat_name || undefined,
        isDm: Boolean(item.is_dm),
        batchIndex: i + 1,
        batchTotal: total,
        label: `Building chat ${i + 1} of ${total}${item.chat_name ? ` (${item.chat_name})` : ''}...`,
      });
      const prevSlot = loadPreviousSynthesizedSlot(item.chat_id, baseSel.year);
      const exCode = await spawnOne();
      if (runId !== extractRunSeq) return;
      if (exCode === 0) {
        const deltaInfo = prevSlot ? mergePreviousSynthesisOntoRoot(prevSlot) : null;
        if (wantsAutoSynth && !(deltaInfo && deltaInfo.dirtyMonths.length === 0)) {
          await runAutoOptionBSynthesis({
            rootDir: ROOT,
            deltaInfo: deltaInfo && deltaInfo.dirtyMonths.length > 0 ? deltaInfo : null,
            onProgress: ({ label }) => {
              if (runId !== extractRunSeq) return;
              writeBuildStatusSafe({
                phase: 'writing_narrative',
                step: 4,
                totalSteps,
                progress: Math.max(12, Math.min(96, Math.round(((i + 0.7) / total) * 92) + 4)),
                year: String(baseSel.year || 2026),
                chatName: item.chat_name || undefined,
                isDm: Boolean(item.is_dm),
                batchIndex: i + 1,
                batchTotal: total,
                label: `Chat ${i + 1}/${total}: ${label}`,
              });
            },
          });
          if (runId !== extractRunSeq) return;
        }
        builtCount += 1;
        lastRootFingerprint = '';
        snapshotRootChat(i === total - 1);
        lastRootFingerprint = rootDataFingerprint();
      }
    }
    if (runId !== extractRunSeq) return;
    if (builtCount > 0) {
      writeBuildStatusSafe({
        phase: 'ready',
        step: totalSteps,
        totalSteps,
        progress: 100,
        year: String(baseSel.year || 2026),
        label: `Built ${builtCount} Chatwrap${builtCount === 1 ? '' : 's'} — opening now!`,
      });
    } else {
      writeBuildStatusSafe({
        phase: 'error',
        step: 1,
        totalSteps,
        label: 'Local extraction hit a snag — check Messages Full Disk Access or retry from Terminal.',
      });
    }
    maybeScheduleAutoExit();
  })();
}

function ensurePickerSession() {
  if (pickerSession && !pickerSession.closed && pickerSession.proc && pickerSession.proc.exitCode === null) {
    return pickerSession.readyPromise;
  }

  // Preserve current finished chat into scratch/chats before opening picker for another chat
  const curStatus = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json'));
  if (!curStatus || !ACTIVE_BUILD_PHASES.has(curStatus.phase)) {
    snapshotRootChat(false);
  }

  const selectScript = path.join(ROOT, 'scripts', 'select-chat.py');
  if (!fs.existsSync(selectScript)) {
    return Promise.reject(Object.assign(new Error('picker_script_missing'), { reason: 'picker_script_missing' }));
  }

  const urlFile = path.join(SCRATCH_DIR, `picker-url-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.txt`);
  try { if (fs.existsSync(urlFile)) fs.unlinkSync(urlFile); } catch {}

  const loadingUrl = `http://${HOST}:${boundPort}/loading.html`;
  const backUrl = `http://${HOST}:${boundPort}/`;
  const spawnArgs = [
    selectScript,
    '--loading-url', loadingUrl,
    '--back-url', backUrl,
    '--base-path', '/picker',
    '--no-open',
    '--url-file', urlFile,
    '--port', '0',
    '--timeout', '600',
  ];
  if (process.env.CHATWRAP_DB) {
    spawnArgs.push('--db', process.env.CHATWRAP_DB);
  }
  if (process.env.CHATWRAP_CONTACTS_DIR) {
    spawnArgs.push('--contacts-dir', process.env.CHATWRAP_CONTACTS_DIR);
  }

  const proc = spawn('python3', spawnArgs, {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  const session = {
    proc,
    port: 0,
    token: '',
    closed: false,
    reason: '',
    readyPromise: null,
  };
  pickerSession = session;

  let stdoutBuf = '';
  proc.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    if (stdoutBuf.length > 65536) stdoutBuf = stdoutBuf.slice(-16384);
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed);
        if (msg && msg.status === 'error' && msg.reason) {
          session.reason = String(msg.reason).slice(0, 64);
        }
      } catch {}
    }
  });

  session.readyPromise = new Promise((resolve, reject) => {
    let settled = false;
    const startedAt = Date.now();
    const finishOk = (port, token) => {
      if (settled) return;
      settled = true;
      session.port = port;
      session.token = token;
      resolve(session);
    };
    const finishErr = (reason) => {
      if (settled) return;
      settled = true;
      session.closed = true;
      if (pickerSession === session) pickerSession = null;
      reject(Object.assign(new Error(reason), { reason }));
    };

    proc.on('error', () => finishErr('picker_spawn_failed'));
    proc.on('exit', (code) => {
      session.closed = true;
      if (pickerSession === session) pickerSession = null;
      try { if (fs.existsSync(urlFile)) fs.unlinkSync(urlFile); } catch {}
      if (!settled) {
        finishErr(session.reason || (code === 0 ? 'picker_exited_early' : 'picker_start_failed'));
      }
      if (code === 0) {
        // Newly selected chat becomes the live build; auto-run deterministic local extraction immediately
        startLocalExtraction();
      }
    });

    const pollUrl = () => {
      if (settled) return;
      if (fs.existsSync(urlFile)) {
        let targetUrl = '';
        try {
          targetUrl = fs.readFileSync(urlFile, 'utf8').trim();
          fs.unlinkSync(urlFile);
        } catch {}
        if (targetUrl.startsWith('http://127.0.0.1:')) {
          try {
            const parsed = new URL(targetUrl);
            const port = Number(parsed.port);
            const token = parsed.searchParams.get('token') || '';
            if (port > 0 && token) {
              finishOk(port, token);
              return;
            }
          } catch {}
        }
      }
      if (Date.now() - startedAt > 8000 || proc.exitCode !== null) {
        try { if (proc.exitCode === null) proc.kill('SIGTERM'); } catch {}
        finishErr(session.reason || 'picker_start_timeout');
        return;
      }
      setTimeout(pollUrl, 45);
    };
    setTimeout(pollUrl, 45);
  });

  return session.readyPromise;
}

function renderPickerErrorPage(reason) {
  let heading = 'Could not open the local chat picker';
  let detail = 'The local server could not start the read-only Messages picker.';
  if (reason === 'chat_db_unreadable' || reason === 'chat_db_permission_denied') {
    heading = 'macOS Messages permission needed';
    detail = 'The local server does not have Full Disk Access to read ~/Library/Messages/chat.db. Grant Full Disk Access to your terminal (or start chatwrap outside a restricted sandbox) and try again.';
  } else if (reason === 'chat_db_not_found') {
    heading = 'Messages database not found';
    detail = 'Could not find ~/Library/Messages/chat.db on this Mac.';
  }
  const cmd = `python3 scripts/select-chat.py --loading-url http://${HOST}:${boundPort}/loading.html`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Chatwrap — Picker Unavailable</title>
  <link rel="icon" href="/assets/xp-chat.svg" type="image/svg+xml">
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 36px 16px; min-height: 100vh;
      font: 13px/1.5 Tahoma, "Segoe UI", -apple-system, sans-serif;
      background: linear-gradient(180deg, #4b8fe2 0%, #86b7f0 55%, #5b9c39 100%);
      color: #162238; display: flex; align-items: flex-start; justify-content: center;
    }
    .win {
      max-width: 520px; width: 100%; background: #ece9d8;
      border: 2px solid #0054e3; border-radius: 8px 8px 4px 4px; overflow: hidden;
      box-shadow: 0 14px 36px rgba(0, 20, 60, 0.38);
    }
    .tb {
      background: linear-gradient(180deg, #3a83f1 0%, #245edb 18%, #1d52c4 86%, #133c9e 100%);
      color: #fff; font-weight: 700; padding: 8px 12px;
      display: flex; align-items: center; justify-content: space-between;
    }
    .body { padding: 16px; }
    h1 { font-size: 16px; margin: 0 0 8px; color: #0a246a; }
    p { margin: 0 0 12px; color: #24324a; }
    .cmd {
      display: block; padding: 8px 10px; background: #fff;
      border: 1px solid #7f9db9; border-radius: 2px;
      font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #0a246a; overflow-x: auto; margin-bottom: 14px;
    }
    .actions { display: flex; gap: 8px; justify-content: flex-end; }
    .xp-btn {
      font: inherit; font-weight: 600; padding: 6px 14px; text-decoration: none;
      background: linear-gradient(180deg, #fff 0%, #e4e0d0 100%);
      border: 1px solid #003c74; border-radius: 3px; color: #162238;
    }
    .xp-btn.primary {
      background: linear-gradient(180deg, #3c8df0 0%, #1d5bc4 100%);
      color: #fff; border-color: #0e3885;
    }
  </style>
</head>
<body>
  <main class="win">
    <header class="tb"><span>Chatwrap — Local Chat Picker</span></header>
    <div class="body">
      <h1>${escapeHtml(heading)}</h1>
      <p>${escapeHtml(detail)}</p>
      <p>You can also run the picker directly in macOS Terminal:</p>
      <code class="cmd">${escapeHtml(cmd)}</code>
      <div class="actions">
        <a class="xp-btn" href="/">← Back to Chatwrap</a>
        <a class="xp-btn primary" href="/picker">Retry Picker</a>
      </div>
    </div>
  </main>
</body>
</html>`;
}

function proxyToPicker(session, method, upstreamPath, reqHeaders, bodyBuf, clientReq = null) {
  return new Promise((resolve, reject) => {
    const headers = {
      Host: `127.0.0.1:${session.port}`,
      Connection: 'close',
    };
    if (reqHeaders['content-type']) headers['Content-Type'] = reqHeaders['content-type'];
    if (bodyBuf && bodyBuf.length) headers['Content-Length'] = String(bodyBuf.length);

    let done = false;
    const onClientClose = () => {
      if (!done) upReq.destroy();
    };
    const upReq = http.request(
      {
        hostname: '127.0.0.1',
        port: session.port,
        method,
        path: upstreamPath,
        headers,
        timeout: 10000,
      },
      (upRes) => {
        const chunks = [];
        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          done = true;
          if (clientReq) clientReq.off('close', onClientClose);
          resolve({
            status: upRes.statusCode || 200,
            headers: upRes.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    if (clientReq) clientReq.on('close', onClientClose);
    upReq.on('timeout', () => {
      upReq.destroy(new Error('picker_proxy_timeout'));
    });
    upReq.on('error', (err) => {
      done = true;
      if (clientReq) clientReq.off('close', onClientClose);
      reject(err);
    });
    if (bodyBuf && bodyBuf.length) upReq.write(bodyBuf);
    upReq.end();
  });
}

async function handlePickerGet(req, res, url) {
  if (!isAllowedHost(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  if (req.method === 'HEAD') {
    const ok = fs.existsSync(path.join(ROOT, 'scripts', 'select-chat.py'));
    if (ok && url.searchParams.get('warm') === '1') {
      ensurePickerSession().catch(() => {});
    }
    res.writeHead(ok ? 200 : 503, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  const yearParam = url.searchParams.get('year');
  const embedParam = url.searchParams.get('embed');
  const attempt = async () => {
    const session = await ensurePickerSession();
    const qs = new URLSearchParams({ token: session.token });
    if (yearParam && /^\d{4}$/.test(yearParam)) qs.set('year', yearParam);
    if (embedParam === '1') qs.set('embed', '1');
    return proxyToPicker(session, 'GET', `/?${qs.toString()}`, req.headers, null, req);
  };
  try {
    let upstream;
    try {
      upstream = await attempt();
    } catch (firstErr) {
      // If a stale picker session closed right as the user navigated Back/Forward, transparently respawn once
      if (firstErr && (firstErr.code === 'ECONNREFUSED' || firstErr.code === 'ECONNRESET')) {
        if (pickerSession) {
          pickerSession.closed = true;
          pickerSession = null;
        }
        upstream = await attempt();
      } else {
        throw firstErr;
      }
    }
    const outHeaders = {
      'Content-Type': upstream.headers['content-type'] || 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    };
    if (upstream.headers.location) outHeaders.Location = upstream.headers.location;
    res.writeHead(upstream.status, outHeaders);
    res.end(req.method === 'HEAD' ? '' : upstream.body);
  } catch (err) {
    const htmlPage = renderPickerErrorPage(err?.reason || '');
    res.writeHead(503, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    });
    res.end(req.method === 'HEAD' ? '' : htmlPage);
  }
}

async function handlePickerPost(req, res, actionPath) {
  if (!isAllowedHost(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  let rawBody;
  try {
    rawBody = await readBodyRaw(req, 16384);
  } catch {
    res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Payload Too Large');
    return;
  }

  // Cancel never fails even if the temporary picker session already closed or timed out
  if (actionPath === '/cancel' && (!pickerSession || pickerSession.closed || pickerSession.proc.exitCode !== null)) {
    res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  const isEmbedPost = /(?:^|&)embed=1(?:&|$)/.test(rawBody.toString('utf8'));
  const embedSuffix = isEmbedPost ? '?embed=1' : '';

  const session = pickerSession;
  if (!session || session.closed || !session.port || session.proc.exitCode !== null) {
    // Handle double-click submit or expired picker cleanly without a broken error page
    const st = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json'));
    const justStarted = actionPath === '/select' && st && (st.phase === 'starting' || st.phase === 'reading_db' || st.phase === 'extracting_media');
    res.writeHead(303, {
      Location: justStarted ? `/loading.html${embedSuffix}` : `/picker${embedSuffix}`,
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  try {
    const upstream = await proxyToPicker(session, 'POST', actionPath, req.headers, rawBody);
    if (upstream.status === 303) {
      session.closed = true;
      if (pickerSession === session) pickerSession = null;
    }
    const outHeaders = {
      'Content-Type': upstream.headers['content-type'] || 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    };
    if (upstream.headers.location) outHeaders.Location = upstream.headers.location;
    res.writeHead(upstream.status, outHeaders);
    res.end(upstream.body);
  } catch {
    if (actionPath === '/cancel') {
      res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    const st = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json'));
    const justStarted = st && (st.phase === 'starting' || st.phase === 'reading_db' || st.phase === 'extracting_media');
    res.writeHead(303, {
      Location: justStarted ? '/loading.html' : '/picker',
      'Cache-Control': 'no-store',
    });
    res.end();
  }
}

function cleanupChildProcesses() {
  stopActiveAgentJob();
  if (pickerSession && pickerSession.proc && pickerSession.proc.exitCode === null) {
    try { pickerSession.proc.kill('SIGTERM'); } catch {}
  }
  if (activeExtractProc && activeExtractProc.exitCode === null) {
    try { activeExtractProc.kill('SIGTERM'); } catch {}
  }
  for (const w of osWatchers) {
    try { w.close(); } catch {}
  }
}
process.on('exit', cleanupChildProcesses);
process.on('SIGINT', () => { cleanupChildProcesses(); process.exit(0); });
process.on('SIGTERM', () => { cleanupChildProcesses(); process.exit(0); });

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${boundPort}`);

  if (req.method === 'POST' && (url.pathname === '/picker/select' || url.pathname === '/picker/cancel')) {
    const actionPath = url.pathname.slice('/picker'.length);
    void handlePickerPost(req, res, actionPath);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/chats/close') {
    if (!isAllowedHost(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_host' }));
      return;
    }
    readBodyJson(req)
      .then((body) => {
        const id = String(body.id || '').trim();
        if (!isValidSlotId(id) || !getSlotDir(id)) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'chat_not_found' }));
          return;
        }
        closedChatIds.add(id);
        if (activeChatId === id) {
          activeChatId = null;
        }
        persistChatTabState();
        const nextState = listSavedChats();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          ok: true,
          closedId: id,
          activeId: nextState.activeId,
          openCount: nextState.chats.length,
        }));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/chats/activate') {
    if (!isAllowedHost(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_host' }));
      return;
    }
    readBodyJson(req)
      .then((body) => {
        const id = String(body.id || '').trim();
        if (!isValidSlotId(id) || !getSlotDir(id)) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'chat_not_found' }));
          return;
        }
        persistActiveChatId(id);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, activeId: id }));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      });
    return;
  }

  if (req.method === 'POST' && (url.pathname === '/api/lifecycle/ping' || url.pathname === '/api/lifecycle/bye')) {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    readBodyJson(req, 2048)
      .catch(() => ({}))
      .then((body) => {
        const tabId = String(body?.tabId || url.searchParams.get('tabId') || '').trim().slice(0, 64);
        if (url.pathname === '/api/lifecycle/ping') {
          touchBrowserClient(tabId || 'default');
        } else {
          if (tabId) activeClientTabs.delete(tabId);
          maybeScheduleAutoExit();
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, tabs: activeClientTabs.size }));
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/chat') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    readBodyJson(req, 8 * 1024 * 1024)
      .then((body) => {
        const slotDir = activeChatId ? getSlotDir(activeChatId) : null;
        return handleAgentChatSSE(req, res, { rootDir: ROOT, activeSlotDir: slotDir, body });
      })
      .catch(() => {
        if (!res.writableEnded) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
        }
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/stop') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    const stopped = stopActiveAgentJob();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, stopped }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/undo') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    readBodyJson(req, 4096)
      .then((body) => {
        const result = undoAgentEdit(body?.undoId);
        res.writeHead(result.ok ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/apply-action') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    readBodyJson(req, 16384)
      .then((body) => {
        const slotDir = activeChatId ? getSlotDir(activeChatId) : null;
        const result = applyAtomicArchiveAction({ rootDir: ROOT, activeSlotDir: slotDir, body });
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/os/open') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    readBodyJson(req, 4096)
      .then((body) => {
        const id = String(body?.id || '').trim();
        if (!id || (id !== 'merlin-dir' && !isValidAppId(id))) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'invalid_app_id' }));
          return;
        }
        broadcastOsEvent('open-app', { id, ts: Date.now() });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, id, notified: osEventClients.size }));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/os/update') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    readBodyJson(req, 4096)
      .then((body) => {
        const result = updateMerlinOs({
          hostDir: ROOT,
          checkOnly: Boolean(body?.checkOnly),
          stash: Boolean(body?.stash),
        });
        if (result.ok && result.status === 'updated') {
          broadcastOsEvent('os-updated', result);
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/os/scaffold') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    readBodyJson(req, 4096)
      .then((body) => {
        const result = scaffoldApp(body?.id, {
          name: body?.name,
          subtitle: body?.subtitle,
        });
        if (result.ok) {
          broadcastOsEvent('apps-changed', getPublicOsStatus({ hostAppDir: ROOT }));
          broadcastOsEvent('open-app', { id: result.id, ts: Date.now() });
        }
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: result.ok, id: result.id || '', error: result.error || '' }));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
      });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  if (url.pathname === '/api/lifecycle/status') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    pruneStaleTabs();
    const body = JSON.stringify({
      ok: true,
      pid: process.pid,
      daemon: IS_DAEMON_CHILD,
      autoExit: AUTO_EXIT_ON_CLOSE,
      tabs: activeClientTabs.size,
      sse: osEventClients.size,
      busy: isServerBusy(),
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : body);
    return;
  }

  // Same-origin local Chat Picker proxy (survives Back/Forward/Refresh; never prints URL or token to stdout)
  if (url.pathname === '/picker' || url.pathname === '/picker/') {
    touchBrowserClient('');
    void handlePickerGet(req, res, url);
    return;
  }

  // Local transcript context lookup for clickable quotes (127.0.0.1 only)
  if (url.pathname === '/api/transcript/context') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    const rawIdx = url.searchParams.get('index');
    const parsedIdx = rawIdx !== null && rawIdx !== '' && /^\d+$/.test(rawIdx) ? Number(rawIdx) : null;
    const result = findTranscriptContext({
      q: url.searchParams.get('q') || '',
      date: url.searchParams.get('date') || '',
      month: url.searchParams.get('month') || '',
      who: url.searchParams.get('who') || '',
      mode: url.searchParams.get('mode') === 'topic' ? 'topic' : 'quote',
      matchOffset: Number(url.searchParams.get('matchOffset') || 0),
      index: parsedIdx,
      before: url.searchParams.has('before') ? Number(url.searchParams.get('before')) : 12,
      after: url.searchParams.has('after') ? Number(url.searchParams.get('after')) : 16,
    });
    const body = JSON.stringify(result);
    res.writeHead(result.ok ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : body);
    return;
  }

  // Local agent companion engine detection (127.0.0.1 only)
  if (url.pathname === '/api/agent/engines') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    detectAgentEngines()
      .then((info) => {
        const slotDir = activeChatId ? getSlotDir(activeChatId) : null;
        const hasExcerpts = Boolean(
          (slotDir && fs.existsSync(path.join(slotDir, 'redacted-excerpts.json'))) ||
          fs.existsSync(path.join(SCRATCH_DIR, 'redacted-excerpts.json'))
        );
        const body = JSON.stringify({
          ok: true,
          hostEngine: info.hostEngine,
          defaultEngine: info.defaultEngine,
          engines: info.engines,
          hasExcerpts,
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? '' : body);
      })
      .catch(() => {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, engines: [], defaultEngine: 'copy' }));
      });
    return;
  }

  // Merlin OS directory & multi-app discovery endpoints (127.0.0.1 only)
  if (url.pathname === '/api/os/status' || url.pathname === '/api/os/apps') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    if (!process.env.MERLIN_HOME && !merlinHomeExists()) {
      const body = JSON.stringify({ ok: true, initialized: false, os: null, apps: [] });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? '' : body);
      return;
    }
    const payload = { initialized: true, ...getPublicOsStatus({ hostAppDir: ROOT }) };
    const body = JSON.stringify(payload);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : body);
    return;
  }

  if (url.pathname === '/api/os/events') {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
    });
    res.write(`event: ready\ndata: ${JSON.stringify(getPublicOsStatus({ hostAppDir: ROOT }))}\n\n`);
    osEventClients.add(res);
    touchBrowserClient('');
    const keepAlive = setInterval(() => {
      try { res.write(': ping\n\n'); } catch {}
    }, 25_000);
    req.on('close', () => {
      clearInterval(keepAlive);
      osEventClients.delete(res);
      maybeScheduleAutoExit();
    });
    return;
  }

  if (url.pathname.startsWith('/apps/')) {
    if (!isTrustedLocalRequest(req, boundPort)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const rest = url.pathname.slice('/apps/'.length);
    const slashIdx = rest.indexOf('/');
    const rawAppId = decodeURIComponent(slashIdx === -1 ? rest : rest.slice(0, slashIdx));
    const subPath = slashIdx === -1 ? '' : decodeURIComponent(rest.slice(slashIdx + 1));
    const resolved = resolveAppAsset(rawAppId, subPath, { hostAppDir: ROOT });
    if (resolved && resolved.forbidden) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    if (!resolved || !resolved.filePath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved.filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Content-Length': String(resolved.stat.size),
    });
    if (req.method === 'HEAD') { res.end(); return; }
    pipeFileSafely(resolved.filePath, res);
    return;
  }

  // Anonymous GitHub latest-commit check (127.0.0.1 only, 1h cache, zero user/chat data sent)
  if (url.pathname === '/api/update-check') {
    const force = url.searchParams.get('force') === '1';
    checkGithubUpdate(force)
      .then((info) => {
        const body = JSON.stringify(info);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? '' : body);
      })
      .catch(() => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, updateAvailable: false }));
      });
    return;
  }

  // Local multi-chat switcher listing (127.0.0.1 only)
  if (url.pathname === '/api/chats') {
    const payload = { ...listSavedChats(), canPick: fs.existsSync(path.join(ROOT, 'scripts', 'select-chat.py')) };
    const body = JSON.stringify(payload);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : body);
    return;
  }

  // Opaque build-progress endpoint for the retro XP loading screen (never exposes raw paths/tokens)
  if (url.pathname === '/api/build-status') {
    let payload = { phase: 'idle', step: 0, totalSteps: 5, label: 'Waiting for selection...' };
    const statusFile = path.join(SCRATCH_DIR, 'build-status.json');
    if (fs.existsSync(statusFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
        const prog = Number(raw.progress);
        const yr = Number(raw.year);
        const chatName = String(raw.chatName || '').trim().slice(0, 64);
        const isDm = Boolean(raw.isDm);
        payload = {
          phase: String(raw.phase || 'working').slice(0, 40),
          step: Number.isFinite(Number(raw.step)) ? Number(raw.step) : 1,
          totalSteps: Number.isFinite(Number(raw.totalSteps)) ? Number(raw.totalSteps) : 5,
          label: String(raw.label || 'Booting up Chatwrap...').slice(0, 160),
          ...(Number.isFinite(prog) && prog >= 0 && prog <= 100 ? { progress: Math.round(prog) } : {}),
          ...(Number.isFinite(yr) && yr >= 2008 && yr <= 2100 ? { year: Math.trunc(yr) } : {}),
          ...(chatName ? { chatName } : {}),
          ...(isDm ? { isDm: true } : {}),
        };
        if (payload.phase === 'ready') {
          syncRootSnapshotIfChanged(true);
        }
      } catch {
        payload = { phase: 'working', step: 1, totalSteps: 5, label: 'Booting up Chatwrap...' };
      }
    }
    const body = JSON.stringify(payload);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? '' : body);
    return;
  }

  // Optional local shareable MP4 detection & Range streaming (checks media/wrapped-film.mp4 and scratch/wrapped-film.mp4)
  if (url.pathname === '/api/share-assets') {
    const filmCandidates = [
      path.join(ROOT, 'media', 'wrapped-film.mp4'),
      path.join(ROOT, 'scratch', 'wrapped-film.mp4'),
    ];
    const found = filmCandidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile());
    const body = JSON.stringify({ hasFilm: Boolean(found), filmUrl: found ? '/api/wrapped-film' : '' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : body);
    return;
  }

  if (url.pathname === '/api/wrapped-film') {
    const filmCandidates = [
      path.join(ROOT, 'media', 'wrapped-film.mp4'),
      path.join(ROOT, 'scratch', 'wrapped-film.mp4'),
    ];
    const filmPath = filmCandidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!filmPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const stat = fs.statSync(filmPath);
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
        if (start <= end && end < stat.size) {
          res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Cache-Control': 'no-store',
          });
          if (req.method === 'HEAD') { res.end(); return; }
          pipeFileSafely(filmPath, res, { start, end });
          return;
        }
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
    }
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(stat.size),
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    pipeFileSafely(filmPath, res);
    return;
  }

  // Optional localhost-only Vault preview manifests (127.0.0.1 only; gracefully empty on static demo)
  if (url.pathname === '/api/local-vault-extended') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : 'null');
    return;
  }

  if (url.pathname === '/api/local-vault-manifest' || url.pathname === '/api/local-link-previews') {
    const fname = url.pathname === '/api/local-vault-manifest' ? 'local-vault-manifest.json' : 'local-link-previews.json';
    const slotDir = activeChatId ? getSlotDir(activeChatId) : null;
    const slotFp = slotDir ? path.join(slotDir, fname) : '';
    const fp = (slotFp && fs.existsSync(slotFp)) ? slotFp : path.join(SCRATCH_DIR, fname);
    let body = '{}';
    if (fs.existsSync(fp)) {
      try { body = fs.readFileSync(fp, 'utf8'); } catch {}
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : body);
    return;
  }

  if (url.pathname.startsWith('/api/local-media/')) {
    const mediaId = url.pathname.slice('/api/local-media/'.length);
    const mediaMap = /^m-\d{4,}$/.test(mediaId) ? getLocalMediaMap() : null;
    const entry = mediaMap ? (mediaMap[mediaId] || null) : null;
    if (!entry || !entry.path || !fs.existsSync(entry.path) || !fs.statSync(entry.path).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    if (url.searchParams.get('poster') === '1' && entry.kind === 'video') {
      generateVideoPoster(entry.path, mediaId)
        .then((posterPath) => {
          const pst = fs.statSync(posterPath);
          res.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': String(pst.size),
            'Cache-Control': 'no-store',
          });
          if (req.method === 'HEAD') { res.end(); return; }
          pipeFileSafely(posterPath, res);
        })
        .catch(() => {
          const posterSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1b2b48"/><stop offset="100%" stop-color="#0d1628"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><text x="160" y="152" text-anchor="middle" fill="#9fb6df" font-family="Tahoma,sans-serif" font-size="11" font-weight="700">LOCAL VIDEO · CLICK TO PLAY</text></svg>`;
          res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(req.method === 'HEAD' ? '' : posterSvg);
        });
      return;
    }
    const stat = fs.statSync(entry.path);
    const mime = entry.mime || MIME[path.extname(entry.path).toLowerCase()] || 'application/octet-stream';
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
        if (start <= end && end < stat.size) {
          res.writeHead(206, {
            'Content-Type': mime,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Cache-Control': 'no-store',
          });
          if (req.method === 'HEAD') { res.end(); return; }
          pipeFileSafely(entry.path, res, { start, end });
          return;
        }
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
    }
    res.writeHead(200, {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(stat.size),
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    pipeFileSafely(entry.path, res);
    return;
  }

  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const full = path.resolve(ROOT, '.' + rel);

  // Strict root containment check
  if (!full.startsWith(ROOT + path.sep) && full !== ROOT) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  // Transparently serve active multi-chat slot data & extracted photos when selected
  let target = full;
  const isDynamicData = rel === '/index.html' || rel === '/data/wrapped-data.json' || rel === '/data/vault-data.json';
  if (rel === '/index.html' || rel === '/loading.html') {
    touchBrowserClient('');
  }
  if (isDynamicData) {
    syncRootSnapshotIfChanged();
  }
  const slotDir = activeChatId ? getSlotDir(activeChatId) : null;
  if (slotDir) {
    if (rel === '/data/wrapped-data.json' || rel === '/data/vault-data.json') {
      const cand = path.join(slotDir, path.basename(rel));
      if (fs.existsSync(cand)) target = cand;
    } else if (rel.startsWith('/media/extracted/')) {
      const sub = rel.slice('/media/extracted/'.length);
      const cand = path.resolve(slotDir, 'media', 'extracted', sub);
      if (cand.startsWith(path.join(slotDir, 'media', 'extracted') + path.sep) && fs.existsSync(cand)) {
        target = cand;
      }
    }
  }
  let targetStat;
  try {
    targetStat = fs.statSync(target);
    if (targetStat.isDirectory()) {
      target = path.join(target, 'index.html');
      targetStat = fs.statSync(target);
    }
    if (!targetStat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const isNoStore = (ext === '.json' && rel.startsWith('/data/')) || ext === '.html';
  const isImmutableCursor = rel.startsWith('/assets/cursors/') && ext === '.png';
  const isCacheableStatic = !isNoStore && !rel.startsWith('/media/extracted/');
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isImmutableCursor
      ? 'public, max-age=31536000, immutable'
      : (isNoStore ? 'no-store' : 'no-cache'),
    'Content-Length': String(targetStat.size),
  };
  if (isCacheableStatic) {
    const etag = `W/"${targetStat.size}-${Math.trunc(targetStat.mtimeMs)}"`;
    headers.ETag = etag;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  pipeFileSafely(target, res);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use on ${HOST}. Try: PORT=${PORT + 1} npm run preview`);
  } else {
    console.error('chatwrap server error:', err?.message || err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  boundPort = (addr && typeof addr === 'object' && addr.port) ? addr.port : PORT;
  if (IS_DAEMON_CHILD) {
    try {
      fs.mkdirSync(SCRATCH_DIR, { recursive: true });
      fs.writeFileSync(PID_FILE, `${process.pid}\n`, { mode: 0o600 });
    } catch {}
  }
  initMerlinOsRuntime(boundPort);
  console.log(`chatwrap preview running at http://${HOST}:${boundPort}/`);
});

process.on('SIGINT', () => shutdownServerCleanly());
process.on('SIGTERM', () => shutdownServerCleanly());
process.on('exit', () => removeOwnPidFile());
