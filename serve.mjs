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

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4740);
const HOST = '127.0.0.1';
const SCRATCH_DIR = path.join(ROOT, 'scratch');
const CHATS_DIR = path.join(SCRATCH_DIR, 'chats');
const ACTIVE_CHAT_FILE = path.join(CHATS_DIR, 'active.json');
const POSTER_CACHE_DIR = path.join(SCRATCH_DIR, 'video-posters');
const posterInFlight = new Map();
const MAX_POSTER_JOBS = 3;
let activePosterJobs = 0;
const posterQueue = [];
let mediaMapCache = { key: '', data: null };
let activeChatId = null;
let lastRootFingerprint = '';
let activePickerProc = null;

function slugifyId(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'chat';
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
  if (!sel && title === 'SUNSET CLUB' && existingSlots.length > 0) {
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

  for (const extra of ['local-vault-manifest.json', 'local-link-previews.json', 'local-media-map.json']) {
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

function syncRootSnapshotIfChanged() {
  const fp = rootDataFingerprint();
  if (fp === lastRootFingerprint) return;
  const prevFp = lastRootFingerprint;
  lastRootFingerprint = fp;
  const status = readJsonSafe(path.join(SCRATCH_DIR, 'build-status.json'));
  const newlyFinished = Boolean(prevFp) && (!status || status.phase === 'ready' || status.phase === 'writing_narrative');
  snapshotRootChat(newlyFinished);
}

function listSavedChats() {
  syncRootSnapshotIfChanged();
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

function readBodyJson(req, maxBytes = 8192) {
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
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function launchLocalPickerRedirect(res) {
  // Preserve current chat into scratch/chats before opening picker for another chat
  snapshotRootChat(false);
  if (activePickerProc && !activePickerProc.killed) {
    try { activePickerProc.kill('SIGTERM'); } catch {}
    activePickerProc = null;
  }
  const urlFile = path.join(SCRATCH_DIR, `picker-url-${process.pid}-${Date.now()}.txt`);
  try { if (fs.existsSync(urlFile)) fs.unlinkSync(urlFile); } catch {}

  const selectScript = path.join(ROOT, 'scripts', 'select-chat.py');
  const extractScript = path.join(ROOT, 'scripts', 'extract-chat.py');
  const loadingUrl = `http://${HOST}:${PORT}/loading.html`;
  const backUrl = `http://${HOST}:${PORT}/`;

  const proc = spawn(
    'python3',
    [
      selectScript,
      '--loading-url', loadingUrl,
      '--back-url', backUrl,
      '--no-open',
      '--url-file', urlFile,
      '--port', '0',
      '--timeout', '600',
    ],
    { cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore'] }
  );
  activePickerProc = proc;

  proc.on('exit', (code) => {
    if (activePickerProc === proc) activePickerProc = null;
    try { if (fs.existsSync(urlFile)) fs.unlinkSync(urlFile); } catch {}
    if (code === 0 && fs.existsSync(extractScript)) {
      // Newly selected chat becomes the live build; auto-run deterministic local extraction immediately
      persistActiveChatId(null);
      const ex = spawn('python3', [extractScript, '--from-selection'], {
        cwd: ROOT,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      ex.on('exit', () => {
        lastRootFingerprint = '';
        syncRootSnapshotIfChanged();
      });
    }
  });

  const startedAt = Date.now();
  const waitForUrl = () => {
    if (fs.existsSync(urlFile)) {
      let targetUrl = '';
      try {
        targetUrl = fs.readFileSync(urlFile, 'utf8').trim();
        fs.unlinkSync(urlFile);
      } catch {}
      if (targetUrl.startsWith('http://127.0.0.1:')) {
        res.writeHead(302, { Location: targetUrl, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
    }
    if (Date.now() - startedAt > 5000 || proc.exitCode !== null) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Could not start local chat picker. Run python3 scripts/select-chat.py in Terminal.');
      return;
    }
    setTimeout(waitForUrl, 60);
  };
  setTimeout(waitForUrl, 60);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (req.method === 'POST' && url.pathname === '/api/chats/activate') {
    const hostHdr = String(req.headers.host || '').toLowerCase();
    if (hostHdr !== `127.0.0.1:${PORT}` && hostHdr !== `localhost:${PORT}`) {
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

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  // Same-tab local Chat Picker redirect (never prints URL or token to stdout)
  if (url.pathname === '/picker') {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    launchLocalPickerRedirect(res);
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
          label: String(raw.label || 'Booting up chatwrap...').slice(0, 160),
          ...(Number.isFinite(prog) && prog >= 0 && prog <= 100 ? { progress: Math.round(prog) } : {}),
          ...(Number.isFinite(yr) && yr >= 2008 && yr <= 2100 ? { year: Math.trunc(yr) } : {}),
          ...(chatName ? { chatName } : {}),
          ...(isDm ? { isDm: true } : {}),
        };
        if (payload.phase === 'ready') {
          syncRootSnapshotIfChanged();
        }
      } catch {
        payload = { phase: 'working', step: 1, totalSteps: 5, label: 'Booting up chatwrap...' };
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
  if ((rel === '/index.html') && activePickerProc && !activePickerProc.killed) {
    try { activePickerProc.kill('SIGTERM'); } catch {}
    activePickerProc = null;
  }
  const full = path.resolve(ROOT, '.' + rel);

  // Strict root containment check
  if (!full.startsWith(ROOT + path.sep) && full !== ROOT) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  // Transparently serve active multi-chat slot data & extracted photos when selected
  let target = full;
  syncRootSnapshotIfChanged();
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
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const isJsonData = ext === '.json' && rel.startsWith('/data/');
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isJsonData ? 'no-store' : 'no-cache',
  });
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
  console.log(`chatwrap preview running at http://${HOST}:${PORT}/`);
});
