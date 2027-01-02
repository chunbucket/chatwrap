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
  isTrustedLocalRequest,
  stopActiveAgentJob,
  undoAgentEdit,
} from './scripts/agent-bridge.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4740);
const HOST = '127.0.0.1';
const SCRATCH_DIR = path.join(ROOT, 'scratch');
const CHATS_DIR = path.join(SCRATCH_DIR, 'chats');
const ACTIVE_CHAT_FILE = path.join(CHATS_DIR, 'active.json');
const POSTER_CACHE_DIR = path.join(SCRATCH_DIR, 'video-posters');
const ACTIVE_BUILD_PHASES = new Set(['starting', 'reading_db', 'extracting_media', 'redacting', 'validating', 'error']);
const posterInFlight = new Map();
const MAX_POSTER_JOBS = 3;
let activePosterJobs = 0;
const posterQueue = [];
let mediaMapCache = { key: '', data: null };
let activeChatId = null;
let lastRootFingerprint = '';
let lastSnapshotCheckMs = 0;
let pickerSession = null;
let activeExtractProc = null;
let extractRunSeq = 0;
let boundPort = PORT;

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
  if (saved && isValidSlotId(saved.activeId) && getSlotDir(saved.activeId)) {
    activeChatId = saved.activeId;
  } else {
    activeChatId = null;
  }
}

function persistActiveChatId(id) {
  activeChatId = id;
  mediaMapCache = { key: '', data: null };
  try {
    fs.mkdirSync(CHATS_DIR, { recursive: true });
    fs.writeFileSync(ACTIVE_CHAT_FILE, JSON.stringify({ activeId: id || null }, null, 2) + '\n', { mode: 0o600 });
  } catch {}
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
  // Avoid creating a synthetic placeholder slot once real local chats exist
  const existingSlots = fs.existsSync(CHATS_DIR)
    ? fs.readdirSync(CHATS_DIR).filter(name => isValidSlotId(name) && fs.existsSync(path.join(CHATS_DIR, name, 'wrapped-data.json')))
    : [];
  const isSyntheticDemo = title === 'WAGMI' || title === 'SUNSET CLUB' || String(wd.meta.subtitle || '').includes('Synthetic Demo');
  if (isSyntheticDemo && existingSlots.length > 0) {
    return null;
  }

  const slotId = sel && Number.isFinite(Number(sel.chat_id))
    ? `chat-${Math.trunc(Number(sel.chat_id))}-${year}`
    : `${slugifyId(title)}-${year}`;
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

  const metaSummary = {
    id: slotId,
    title,
    year,
    members: Array.isArray(wd.meta.members) ? wd.meta.members.map(m => String(m.label || m.id || '')).filter(Boolean) : [],
    messages: Number(wd.totals?.messages || 0),
    photos: Array.isArray(wd.photos) ? wd.photos.length : Number(wd.totals?.photos || 0),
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
          year: Number(wd.meta.year || 2026),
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
  if (activeChatId && !filtered.some(c => c.id === activeChatId)) {
    persistActiveChatId(filtered[0]?.id || null);
  } else if (!activeChatId && filtered.length) {
    persistActiveChatId(filtered[0].id);
  }
  return { activeId: activeChatId, chats: filtered };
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

function startLocalExtraction() {
  const extractScript = path.join(ROOT, 'scripts', 'extract-chat.py');
  if (!fs.existsSync(extractScript)) return;

  if (activeExtractProc && activeExtractProc.exitCode === null && !activeExtractProc.killed) {
    try { activeExtractProc.kill('SIGTERM'); } catch {}
  }
  const runId = ++extractRunSeq;
  const selPath = path.join(SCRATCH_DIR, 'chat-selection.json');
  const baseSel = readJsonSafe(selPath);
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
    void spawnOne().then((exCode) => {
      if (runId !== extractRunSeq) return;
      if (exCode === 0) {
        lastRootFingerprint = '';
        snapshotRootChat(true);
        lastRootFingerprint = rootDataFingerprint();
      } else {
        const curStatus = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json'));
        if (!curStatus || curStatus.phase !== 'error') {
          writeBuildStatusSafe({
            phase: 'error',
            step: 1,
            totalSteps: 5,
            label: 'Local extraction hit a snag — check Messages Full Disk Access or retry from Terminal.',
          });
        }
      }
    });
    return;
  }

  // Multi-select batch queue: extract each selected chat into its own tab slot sequentially
  void (async () => {
    let builtCount = 0;
    const total = queue.length;
    const totalSteps = baseSel.mode === 'full_consented' ? 5 : 3;
    for (let i = 0; i < total; i++) {
      if (runId !== extractRunSeq) return;
      const item = queue[i];
      const nextSel = {
        ...baseSel,
        chat_id: Number(item.chat_id),
        title: '',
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
        year: Number(baseSel.year || 2026),
        chatName: item.chat_name || undefined,
        isDm: Boolean(item.is_dm),
        batchIndex: i + 1,
        batchTotal: total,
        label: `Building chat ${i + 1} of ${total}${item.chat_name ? ` (${item.chat_name})` : ''}...`,
      });
      const exCode = await spawnOne();
      if (runId !== extractRunSeq) return;
      if (exCode === 0) {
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
        year: Number(baseSel.year || 2026),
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

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  // Same-origin local Chat Picker proxy (survives Back/Forward/Refresh; never prints URL or token to stdout)
  if (url.pathname === '/picker' || url.pathname === '/picker/') {
    void handlePickerGet(req, res, url);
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
  const isCacheableStatic = !isNoStore && !rel.startsWith('/media/extracted/');
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isNoStore ? 'no-store' : 'no-cache',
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
  console.log(`chatwrap preview running at http://${HOST}:${boundPort}/`);
});
