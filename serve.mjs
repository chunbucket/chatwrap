#!/usr/bin/env node
/**
 * Zero-dependency localhost static server for chatwrap.
 * Binds strictly to 127.0.0.1 (never exposes your local archive to LAN/WAN).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4740);
const HOST = '127.0.0.1';
const POSTER_CACHE_DIR = path.join(ROOT, 'scratch', 'video-posters');
const posterInFlight = new Map();
const MAX_POSTER_JOBS = 3;
let activePosterJobs = 0;
const posterQueue = [];
let mediaMapCache = { key: '', data: null };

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
  const mapFile = path.join(ROOT, 'scratch', 'local-media-map.json');
  if (!fs.existsSync(mapFile)) {
    mediaMapCache = { key: '', data: null };
    return null;
  }
  try {
    const st = fs.statSync(mapFile);
    const key = `${st.size}:${Math.trunc(st.mtimeMs)}`;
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

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  // Opaque build-progress endpoint for the retro XP loading screen (never exposes chat data/paths)
  if (url.pathname === '/api/build-status') {
    let payload = { phase: 'idle', step: 0, totalSteps: 5, label: 'Waiting for selection...' };
    const statusFile = path.join(ROOT, 'scratch', 'build-status.json');
    if (fs.existsSync(statusFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
        const prog = Number(raw.progress);
        const yr = Number(raw.year);
        payload = {
          phase: String(raw.phase || 'working').slice(0, 40),
          step: Number.isFinite(Number(raw.step)) ? Number(raw.step) : 1,
          totalSteps: Number.isFinite(Number(raw.totalSteps)) ? Number(raw.totalSteps) : 5,
          label: String(raw.label || 'Building your Wrapped...').slice(0, 160),
          ...(Number.isFinite(prog) && prog >= 0 && prog <= 100 ? { progress: Math.round(prog) } : {}),
          ...(Number.isFinite(yr) && yr >= 2008 && yr <= 2100 ? { year: Math.trunc(yr) } : {}),
        };
      } catch {
        payload = { phase: 'working', step: 1, totalSteps: 5, label: 'Building your Wrapped...' };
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
    const fp = path.join(ROOT, 'scratch', fname);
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

  let target = full;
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
