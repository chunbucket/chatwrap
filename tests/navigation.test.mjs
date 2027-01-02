import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createSyntheticChatDb(dbPath) {
  const py = `
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
c = conn.cursor()
c.executescript("""
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, display_name TEXT, chat_identifier TEXT);
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
CREATE TABLE message (
  ROWID INTEGER PRIMARY KEY,
  date INTEGER,
  is_from_me INTEGER,
  handle_id INTEGER,
  associated_message_type INTEGER,
  associated_message_guid TEXT,
  guid TEXT,
  thread_originator_guid TEXT,
  text TEXT,
  attributedBody BLOB,
  payload_data BLOB
);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, total_bytes INTEGER);
CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);

INSERT INTO chat VALUES (42, 'SYNTHETIC_CHAT_ALPHA', 'chat42');
INSERT INTO chat VALUES (99, 'SYNTHETIC_CHAT_BETA', 'chat99');
INSERT INTO handle VALUES (1, '+15550109999');
INSERT INTO handle VALUES (2, 'mock.member@example.org');
INSERT INTO handle VALUES (3, '+15550108888');
INSERT INTO chat_handle_join VALUES (42, 1), (42, 2);
INSERT INTO chat_handle_join VALUES (99, 1), (99, 2), (99, 3);

INSERT INTO message VALUES (1001, (strftime('%s','2026-03-14 12:00:00') - 978307200) * 1000000000, 1, 0, 0, NULL, 'g1', NULL, 'SYNTHETIC_MSG_1', NULL, NULL);
INSERT INTO message VALUES (1002, (strftime('%s','2026-06-20 15:30:00') - 978307200) * 1000000000, 0, 1, 0, NULL, 'g2', NULL, 'SYNTHETIC_MSG_2', NULL, NULL);
INSERT INTO message VALUES (1003, (strftime('%s','2026-08-05 09:00:00') - 978307200) * 1000000000, 0, 2, 0, NULL, 'g3', NULL, 'SYNTHETIC_MSG_3', NULL, NULL);
INSERT INTO chat_message_join VALUES (42, 1001), (42, 1002), (99, 1003);
""")
conn.commit()
conn.close()
`;
  execFileSync('python3', ['-c', py, dbPath], { stdio: 'pipe' });
}

function createIsolatedAppDir(tmpDir) {
  fs.mkdirSync(path.join(tmpDir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
  for (const rel of ['serve.mjs', 'index.html', 'loading.html']) {
    fs.copyFileSync(path.join(ROOT, rel), path.join(tmpDir, rel));
  }
  for (const scriptName of ['select-chat.py', 'extract-chat.py', 'agent-bridge.mjs', 'merlin-os.mjs']) {
    const src = path.join(ROOT, 'scripts', scriptName);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmpDir, 'scripts', scriptName));
  }
  fs.copyFileSync(path.join(ROOT, 'data', 'land.geojson'), path.join(tmpDir, 'data', 'land.geojson'));
  // Minimal starter wrapped-data & vault-data
  const starterWrapped = {
    meta: { title: 'STARTER CHAT', year: 2026, members: [{ id: 'A' }, { id: 'B' }] },
    totals: { messages: 1, tapbacks: 0, threads: 0, photos: 0 },
    daily: [{ date: '2026-01-01', total: 1, A: 1, B: 0 }],
    monthlySummaries: Array(12).fill(''),
    dailyLocs: [],
    worldCities: [],
    travelArcs: [],
    landmarks: Array.from({ length: 12 }, (_, i) => ({
      month: `2026-${String(i + 1).padStart(2, '0')}`,
      date: `2026-${String(i + 1).padStart(2, '0')}-15`,
      dateLabel: `2026.${String(i + 1).padStart(2, '0')}`,
      city: 'Unmapped',
      cities: '',
      title: `Month ${i + 1}`,
      subtitle: '',
      quote: '',
      quoteWho: '',
      quoteDate: '',
      photo: '',
      msgCount: 0,
      photoDate: '',
      photoCity: '',
      photoWho: '',
      photoCaption: '',
    })),
    peakMoments: [],
    principles: [],
    photos: [],
  };
  const starterVault = {
    stats: { totalLinks: 0, totalFiles: 0, pdfCount: 0, audioCount: 0, cadCount: 0, videoCount: 0, topDomains: [], catCounts: {} },
    links: [],
    files: [],
  };
  fs.writeFileSync(path.join(tmpDir, 'data', 'wrapped-data.json'), JSON.stringify(starterWrapped));
  fs.writeFileSync(path.join(tmpDir, 'data', 'vault-data.json'), JSON.stringify(starterVault));
}

function startServer(appDir, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [path.join(appDir, 'serve.mjs')], {
      cwd: appDir,
      env: { ...process.env, PORT: '0', CHATWRAP_DISABLE_AUTO_SYNTH: '1', MERLIN_DISABLE_OS: '1', ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { proc.kill('SIGTERM'); } catch {}
      reject(new Error(`Server failed to start. stdout=${out} stderr=${err}`));
    }, 8000);
    proc.stdout.on('data', (d) => {
      out += d.toString('utf8');
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, port: Number(m[1]), getOutput: () => out + err });
      }
    });
    proc.stderr.on('data', (d) => { err += d.toString('utf8'); });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}). stdout=${out} stderr=${err}`));
    });
  });
}

function httpReq({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Host: `127.0.0.1:${port}`, ...headers };
    if (body != null) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
      reqHeaders['Content-Length'] = String(buf.length);
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders, timeout: 10000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

function extractHiddenToken(html) {
  const m = html.match(/name="token"\s+value="([^"]+)"/);
  return m ? m[1] : '';
}

test('serve.mjs same-origin /picker survives back/forward, concurrent loads, year switches, cancel, double-submit, and extraction', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-nav-ok-'));
  const lockedContacts = path.join(tmpDir, 'locked-contacts');
  fs.mkdirSync(lockedContacts, { mode: 0o000 });
  const dbPath = path.join(tmpDir, 'synthetic-chat.db');
  createIsolatedAppDir(tmpDir);
  createSyntheticChatDb(dbPath);

  const srv = await startServer(tmpDir, {
    CHATWRAP_DB: dbPath,
    CHATWRAP_CONTACTS_DIR: lockedContacts,
  });

  try {
    // 1. Host header guard on /picker
    const badHost = await httpReq({ port: srv.port, reqPath: '/picker', headers: { Host: `evil.example:${srv.port}` } });
    assert.equal(badHost.status, 403);

    // 2. Concurrent GET /picker requests (simulating double-click or browser prefetch) both succeed on same origin
    const [p1, p2] = await Promise.all([
      httpReq({ port: srv.port, reqPath: '/picker' }),
      httpReq({ port: srv.port, reqPath: '/picker' }),
    ]);
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.ok(p1.headers['cache-control'].includes('no-store'));
    assert.ok(p1.body.includes('SYNTHETIC_CHAT_ALPHA'));
    assert.ok(p1.body.includes('action="/picker/select"'));
    assert.ok(p1.body.includes('formaction="/picker/cancel"'));
    assert.ok(p1.body.includes('pageshow'), 'Picker must guard against bfcache stale form');

    // 3. Year switch via GET /picker?year=2025 then back to 2026
    const y2025 = await httpReq({ port: srv.port, reqPath: '/picker?year=2025' });
    assert.equal(y2025.status, 200);
    assert.ok(y2025.body.includes('No chats with messages found for 2025'));
    const y2026 = await httpReq({ port: srv.port, reqPath: '/picker?year=2026' });
    assert.equal(y2026.status, 200);
    assert.ok(y2026.body.includes('SYNTHETIC_CHAT_ALPHA'));
    const tok1 = extractHiddenToken(y2026.body);
    assert.ok(tok1.length >= 24);

    // 4. Cancel redirects cleanly to / AND subsequent Cancel (stale tab) still redirects cleanly to /
    const cancel1 = await httpReq({
      port: srv.port,
      method: 'POST',
      reqPath: '/picker/cancel',
      body: new URLSearchParams({ token: tok1 }).toString(),
    });
    assert.equal(cancel1.status, 303);
    assert.equal(cancel1.headers.location, `http://127.0.0.1:${srv.port}/`);

    const staleCancel = await httpReq({
      port: srv.port,
      method: 'POST',
      reqPath: '/picker/cancel',
      body: new URLSearchParams({ token: tok1 }).toString(),
    });
    assert.equal(staleCancel.status, 303);
    assert.equal(staleCancel.headers.location, '/');

    // 5. Navigate back to /picker immediately after cancel -> seamlessly respawns a fresh picker!
    const pAfterCancel = await httpReq({ port: srv.port, reqPath: '/picker' });
    assert.equal(pAfterCancel.status, 200);
    const tok2 = extractHiddenToken(pAfterCancel.body);
    assert.ok(tok2.length >= 24 && tok2 !== tok1);

    // 6. Select chat 42 in metadata_only mode -> 303 to /loading.html
    const sel1 = await httpReq({
      port: srv.port,
      method: 'POST',
      reqPath: '/picker/select',
      body: new URLSearchParams({
        token: tok2,
        year: '2026',
        chat_id: '42',
        mode: 'metadata_only',
      }).toString(),
    });
    assert.equal(sel1.status, 303);
    assert.equal(sel1.headers.location, `http://127.0.0.1:${srv.port}/loading.html`);

    // 7. Simulated double-click submit right after session closed never returns 500
    const dupSubmit = await httpReq({
      port: srv.port,
      method: 'POST',
      reqPath: '/picker/select',
      body: new URLSearchParams({
        token: tok2,
        year: '2026',
        chat_id: '42',
        mode: 'metadata_only',
      }).toString(),
    });
    assert.equal(dupSubmit.status, 303);
    assert.ok(
      dupSubmit.headers.location === '/loading.html' || dupSubmit.headers.location === '/picker',
      `Unexpected duplicate submit redirect: ${dupSubmit.headers.location}`
    );

    // 8. Browser Back to /picker right after submitting still returns 200 OK (no dead ephemeral port!)
    const pBack = await httpReq({ port: srv.port, reqPath: '/picker' });
    assert.equal(pBack.status, 200);
    assert.ok(pBack.body.includes('SYNTHETIC_CHAT_BETA'));

    // 9. Wait for automatic background extraction to finish and flip build-status to ready
    let statusObj = null;
    for (let i = 0; i < 40; i++) {
      const r = await httpReq({ port: srv.port, reqPath: '/api/build-status' });
      statusObj = JSON.parse(r.body);
      if (statusObj.phase === 'ready') break;
      await new Promise((r2) => setTimeout(r2, 150));
    }
    assert.equal(statusObj.phase, 'ready', `Expected ready, got ${JSON.stringify(statusObj)}`);

    // 10. Saved chats list activates chat-42-2026 automatically without corrupting starter slot
    const chatsResp = await httpReq({ port: srv.port, reqPath: '/api/chats' });
    const chatsInfo = JSON.parse(chatsResp.body);
    assert.equal(chatsInfo.activeId, 'chat-42-2026');
    assert.ok(chatsInfo.chats.some((c) => c.id === 'chat-42-2026'));

    // 11. Zero token leakage in server stdout/stderr
    const srvOut = srv.getOutput();
    assert.equal(srvOut.includes(tok1), false);
    assert.equal(srvOut.includes(tok2), false);
    assert.equal(srvOut.includes('SYNTHETIC_CHAT_ALPHA'), false);
  } finally {
    try { srv.proc.kill('SIGTERM'); } catch {}
    try { fs.chmodSync(lockedContacts, 0o700); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('serve.mjs renders clean Windows XP recovery page when chat.db is unavailable (never raw 500 text)', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-nav-err-'));
  createIsolatedAppDir(tmpDir);
  const srv = await startServer(tmpDir, {
    CHATWRAP_DB: path.join(tmpDir, 'nonexistent-chat.db'),
  });
  try {
    const resp = await httpReq({ port: srv.port, reqPath: '/picker' });
    assert.equal(resp.status, 503);
    assert.ok(resp.headers['content-type'].includes('text/html'));
    assert.ok(resp.body.includes('Messages database not found'));
    assert.ok(resp.body.includes('href="/"'));
    assert.ok(resp.body.includes('href="/picker"'));
    assert.ok(resp.body.includes('python3 scripts/select-chat.py'));
  } finally {
    try { srv.proc.kill('SIGTERM'); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('serve.mjs local agent bridge exposes engine detection and enforces strict localhost Origin/CSRF guards', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-nav-agent-'));
  createIsolatedAppDir(tmpDir);
  const srv = await startServer(tmpDir);
  try {
    // Trusted localhost engine probe succeeds
    const eng = await httpReq({ port: srv.port, reqPath: '/api/agent/engines' });
    assert.equal(eng.status, 200);
    const parsed = JSON.parse(eng.body);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.engines.map(e => e.id), ['agy', 'claude', 'codex', 'ollama']);

    // Cross-origin CSRF attempts must be rejected with 403
    const evilEng = await httpReq({
      port: srv.port,
      reqPath: '/api/agent/engines',
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilEng.status, 403);

    const evilChat = await httpReq({
      port: srv.port,
      method: 'POST',
      reqPath: '/api/agent/chat',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ engine: 'claude', message: 'hi' }),
    });
    assert.equal(evilChat.status, 403);

    // Empty message on trusted localhost returns 400 cleanly
    const emptyChat = await httpReq({
      port: srv.port,
      method: 'POST',
      reqPath: '/api/agent/chat',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${srv.port}` },
      body: JSON.stringify({ engine: 'claude', message: '   ' }),
    });
    assert.equal(emptyChat.status, 400);

    // Stop endpoint works on trusted localhost and rejects evil origin
    const stopOk = await httpReq({
      port: srv.port,
      method: 'POST',
      reqPath: '/api/agent/stop',
      headers: { Origin: `http://127.0.0.1:${srv.port}` },
    });
    assert.equal(stopOk.status, 200);
    assert.equal(JSON.parse(stopOk.body).ok, true);
  } finally {
    try { srv.proc.kill('SIGTERM'); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scripts/query-archive.py returns structured principles candidates, month, and search results', () => {
  const script = path.join(ROOT, 'scripts', 'query-archive.py');
  const wrapped = path.join(ROOT, 'data', 'wrapped-data.json');

  const cand = JSON.parse(
    execFileSync('python3', [script, '--wrapped', wrapped, '--mode', 'principles-candidates'], { encoding: 'utf8' })
  );
  assert.equal(cand.ok, true);
  assert.equal(cand.existingPrinciples.length, 5);
  assert.ok(cand.existingPrinciples[0].rule.length > 5);
  assert.ok(cand.landmarkThemes.length === 12);
  assert.ok(cand.highlightLines.length > 0);

  const srch = JSON.parse(
    execFileSync('python3', [script, '--wrapped', wrapped, '--mode', 'search', '--q', 'tokyo'], { encoding: 'utf8' })
  );
  assert.equal(srch.ok, true);
  assert.ok(srch.results.length > 0);
});

test('serve.mjs --daemon survives launcher exit, survives reload, and auto-exits when last browser tab closes', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-daemon-'));
  createIsolatedAppDir(tmpDir);
  // Pick a free ephemeral port
  const freePort = await new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });

  const env = {
    ...process.env,
    PORT: String(freePort),
    CHATWRAP_IDLE_GRACE_MS: '450',
    CHATWRAP_DISABLE_AUTO_SYNTH: '1',
    MERLIN_DISABLE_OS: '1',
  };

  try {
    const out = execFileSync('node', [path.join(tmpDir, 'serve.mjs'), '--daemon'], {
      cwd: tmpDir,
      env,
      encoding: 'utf8',
    });
    assert.ok(out.includes(`http://127.0.0.1:${freePort}/`));

    const pidPath = path.join(tmpDir, 'scratch', 'serve.pid');
    assert.ok(fs.existsSync(pidPath), 'Daemon must write scratch/serve.pid');
    const pid = Number(fs.readFileSync(pidPath, 'utf8').trim());
    assert.ok(pid > 1);

    // Status endpoint reports daemon + autoExit enabled
    const st1 = await httpReq({ port: freePort, reqPath: '/api/lifecycle/status' });
    assert.equal(st1.status, 200);
    const stJson = JSON.parse(st1.body);
    assert.equal(stJson.daemon, true);
    assert.equal(stJson.autoExit, true);
    assert.equal(stJson.pid, pid);

    // Open tab 1 and simulate a reload (bye followed immediately by ping within grace window)
    await httpReq({
      port: freePort,
      method: 'POST',
      reqPath: '/api/lifecycle/ping',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${freePort}` },
      body: JSON.stringify({ tabId: 'tab-1' }),
    });
    await httpReq({
      port: freePort,
      method: 'POST',
      reqPath: '/api/lifecycle/bye',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${freePort}` },
      body: JSON.stringify({ tabId: 'tab-1' }),
    });
    await new Promise(r => setTimeout(r, 150));
    await httpReq({
      port: freePort,
      method: 'POST',
      reqPath: '/api/lifecycle/ping',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${freePort}` },
      body: JSON.stringify({ tabId: 'tab-2' }),
    });
    await new Promise(r => setTimeout(r, 450));
    const stStillAlive = await httpReq({ port: freePort, reqPath: '/api/lifecycle/status' });
    assert.equal(stStillAlive.status, 200, 'Daemon must survive a normal page reload');

    // Now close the last tab (tab-2) and verify daemon exits cleanly after grace period
    await httpReq({
      port: freePort,
      method: 'POST',
      reqPath: '/api/lifecycle/bye',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${freePort}` },
      body: JSON.stringify({ tabId: 'tab-2' }),
    });

    let exited = false;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
        await new Promise(r => setTimeout(r, 100));
      } catch {
        exited = true;
        break;
      }
    }
    assert.equal(exited, true, 'Daemon must exit automatically after the last browser tab closes');
    assert.equal(fs.existsSync(pidPath), false, 'Daemon must clean up scratch/serve.pid on exit');
  } finally {
    try {
      execFileSync('node', [path.join(tmpDir, 'serve.mjs'), '--stop'], { cwd: tmpDir, stdio: 'ignore' });
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
