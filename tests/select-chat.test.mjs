import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELECT_SCRIPT = path.join(ROOT, 'scripts/select-chat.py');
const LIST_SCRIPT = path.join(ROOT, 'scripts/list-chats.py');

function createSyntheticChatDb(dbPath) {
  const py = `
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
c = conn.cursor()
c.executescript("""
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, display_name TEXT);
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
CREATE TABLE message (ROWID INTEGER PRIMARY KEY, date INTEGER, text TEXT);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);

INSERT INTO chat VALUES (42, 'SYNTHETIC_CHAT_ALPHA');
INSERT INTO chat VALUES (99, 'SYNTHETIC_CHAT_BETA');
INSERT INTO handle VALUES (1, '+15550109999');
INSERT INTO handle VALUES (2, 'mock.member@example.org');
INSERT INTO handle VALUES (3, '+15550108888');
INSERT INTO chat_handle_join VALUES (42, 1), (42, 2);
INSERT INTO chat_handle_join VALUES (99, 1), (99, 2), (99, 3);

-- Apple CoreData epoch nanoseconds for 2026-03-14 and 2026-11-22 UTC
INSERT INTO message VALUES (1001, (strftime('%s','2026-03-14 12:00:00') - 978307200) * 1000000000, 'SYNTHETIC_SECRET_MSG_ONE');
INSERT INTO message VALUES (1002, (strftime('%s','2026-11-22 15:30:00') - 978307200) * 1000000000, 'SYNTHETIC_SECRET_MSG_TWO');
INSERT INTO message VALUES (1003, (strftime('%s','2026-06-05 09:00:00') - 978307200) * 1000000000, 'SYNTHETIC_SECRET_MSG_THREE');
INSERT INTO chat_message_join VALUES (42, 1001), (42, 1002), (99, 1003);
""")
conn.commit()
conn.close()
`;
  execFileSync('python3', ['-c', py, dbPath], { stdio: 'pipe' });
}

function assertNoLeakage(combinedOutput, extraForbidden = []) {
  const forbidden = [
    'http://',
    'https://',
    '127.0.0.1',
    'localhost',
    'token=',
    '"url"',
    'SYNTHETIC_CHAT_ALPHA',
    'SYNTHETIC_CHAT_BETA',
    'SYNTHETIC_SECRET_MSG',
    '+15550109999',
    'mock.member@example.org',
    '2026-03-14',
    '2026-11-22',
    '"chat_id"',
    '/Users/',
    ...extraForbidden,
  ];
  for (const item of forbidden) {
    assert.equal(
      combinedOutput.includes(item),
      false,
      `Output leaked forbidden token/URL/identifier "${item}":\n${combinedOutput}`
    );
  }
}

/**
 * Runs select-chat.py's exact main() inside a Python subprocess with launch_browser
 * replaced by an in-test browser harness (never printing URL/token to stdout/stderr).
 * Captured browser events/assertions are written to an out-of-band report file.
 */
function runChooserWithMockBrowser({ dbPath, statePath, reportPath, mode }) {
  const driver = `
import importlib.util, json, pathlib, sys, threading, urllib.error, urllib.parse, urllib.request

script_path, db_path, state_path, report_path, mode = sys.argv[1:6]
spec = importlib.util.spec_from_file_location("select_chat", script_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

report = {}

def mock_launch_browser(url):
    parsed = urllib.parse.urlparse(url)
    token = urllib.parse.parse_qs(parsed.query).get("token", [""])[0]
    report["captured_token"] = token
    report["captured_port"] = parsed.port

    if mode == "open_fail":
        return False

    def act():
        try:
            base = f"http://127.0.0.1:{parsed.port}"
            # 1. Verify bad token is rejected with 403
            try:
                urllib.request.urlopen(f"{base}/?token=wrong", timeout=5)
                report["bad_token_status"] = 200
            except urllib.error.HTTPError as e:
                report["bad_token_status"] = e.code

            # 2. Verify valid browser GET renders synthetic chats without message text/phones
            with urllib.request.urlopen(url, timeout=5) as resp:
                report["get_status"] = resp.status
                body = resp.read().decode("utf-8")
                report["has_alpha"] = "SYNTHETIC_CHAT_ALPHA" in body
                report["has_beta"] = "SYNTHETIC_CHAT_BETA" in body
                report["has_secret_msg"] = "SYNTHETIC_SECRET_MSG" in body
                report["has_phone"] = "+15550109999" in body

            # 3. Perform select or cancel POST
            if mode == "select":
                data = urllib.parse.urlencode({"token": token, "year": "2026", "chat_id": "42"}).encode("utf-8")
                req = urllib.request.Request(f"{base}/select", data=data, method="POST")
            else:
                data = urllib.parse.urlencode({"token": token}).encode("utf-8")
                req = urllib.request.Request(f"{base}/cancel", data=data, method="POST")
            with urllib.request.urlopen(req, timeout=5) as resp:
                report["post_status"] = resp.status
                report["post_html"] = resp.read().decode("utf-8")
        except Exception as exc:
            report["act_error"] = repr(exc)

    threading.Thread(target=act, daemon=True).start()
    return True

mod.launch_browser = mock_launch_browser
try:
    mod.main(["--db", db_path, "--year", "2026", "--state", state_path, "--port", "0", "--timeout", "5"])
finally:
    pathlib.Path(report_path).write_text(json.dumps(report), encoding="utf-8")
`;

  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', driver, SELECT_SCRIPT, dbPath, statePath, reportPath, mode], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('exit', (code) => {
      const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : {};
      resolve({ code, stdout, stderr, report });
    });
  });
}

test('list-chats.py refuses to leak chat metadata to stdout by default', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-list-'));
  try {
    const dbPath = path.join(tmpDir, 'synthetic-chat.db');
    createSyntheticChatDb(dbPath);
    let exitCode = 0;
    let stdout = '';
    let stderr = '';
    try {
      stdout = execFileSync('python3', [LIST_SCRIPT, '--db', dbPath, '--year', '2026'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      exitCode = err.status;
      stdout = err.stdout || '';
      stderr = err.stderr || '';
    }
    assert.equal(exitCode, 2, 'list-chats.py must exit 2 without --show-metadata');
    assertNoLeakage(stdout + '\n' + stderr, ['42', '99']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('select-chat.py opens browser directly, writes 0600 state, and emits zero URL/token/identifiers to stdout/stderr on success', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-select-ok-'));
  try {
    const dbPath = path.join(tmpDir, 'synthetic-chat.db');
    const statePath = path.join(tmpDir, 'scratch', 'chat-selection.json');
    const reportPath = path.join(tmpDir, 'report.json');
    createSyntheticChatDb(dbPath);

    const { code, stdout, stderr, report } = await runChooserWithMockBrowser({
      dbPath,
      statePath,
      reportPath,
      mode: 'select',
    });

    assert.equal(code, 0, `Expected exit 0, got ${code}. stderr=${stderr}`);
    assert.equal(stderr, '', 'stderr must be empty on success');
    assert.equal(report.bad_token_status, 403);
    assert.equal(report.get_status, 200);
    assert.equal(report.has_alpha, true);
    assert.equal(report.has_beta, true);
    assert.equal(report.has_secret_msg, false);
    assert.equal(report.has_phone, false);
    assert.equal(report.post_status, 200);
    assert.ok(report.post_html.includes('Selection Saved Locally'));
    assert.ok(report.captured_token && report.captured_token.length >= 24);

    // Opaque status lines only
    const lines = stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines, [
      { status: 'ready' },
      { status: 'selected', stateFile: 'chat-selection.json', mode: 'metadata_only', exportMedia: false, hasDenylist: false },
    ]);

    // Zero URL, port, token, or chat metadata in stdout/stderr
    assertNoLeakage(stdout + '\n' + stderr, [
      report.captured_token,
      String(report.captured_port),
      '42',
      '99',
    ]);

    // Ignored local state file has 0600 permissions and only chat_id/year/selected_at
    assert.ok(fs.existsSync(statePath));
    assert.equal(fs.statSync(statePath).mode & 0o777, 0o600);
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(saved.chat_id, 42);
    assert.equal(saved.year, 2026);
    assert.equal('name' in saved, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('select-chat.py fails safely on browser-open failure with opaque retry status and zero token/URL leakage', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-select-fail-'));
  try {
    const dbPath = path.join(tmpDir, 'synthetic-chat.db');
    const statePath = path.join(tmpDir, 'scratch', 'chat-selection.json');
    const reportPath = path.join(tmpDir, 'report.json');
    createSyntheticChatDb(dbPath);

    const { code, stdout, stderr, report } = await runChooserWithMockBrowser({
      dbPath,
      statePath,
      reportPath,
      mode: 'open_fail',
    });

    assert.equal(code, 4, `Expected exit 4 on browser_open_failed, got ${code}. stderr=${stderr}`);
    assert.equal(stderr, '', 'stderr must be empty on browser_open_failed');
    assert.equal(fs.existsSync(statePath), false, 'Must not write selection state on browser_open_failed');

    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.status, 'error');
    assert.equal(parsed.reason, 'browser_open_failed');
    assert.ok(parsed.retry.includes('python3 scripts/select-chat.py'));

    // Zero URL, port, token, or chat metadata leaked on failure
    assertNoLeakage(stdout + '\n' + stderr, [
      report.captured_token,
      String(report.captured_port),
      '42',
      '99',
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('select-chat.py handles cancel and missing DB without leaking URLs, tokens, paths, or metadata', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-cancel-'));
  try {
    // 1. Missing DB via real CLI entrypoint
    let missCode = 0;
    let missOut = '';
    try {
      missOut = execFileSync(
        'python3',
        [SELECT_SCRIPT, '--db', path.join(tmpDir, 'nonexistent.db')],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch (err) {
      missCode = err.status;
      missOut = (err.stdout || '') + (err.stderr || '');
    }
    assert.equal(missCode, 1);
    assert.equal(JSON.parse(missOut.trim()).reason, 'chat_db_not_found');
    assertNoLeakage(missOut, [tmpDir]);

    // 2. Cancel flow
    const dbPath = path.join(tmpDir, 'synthetic-chat.db');
    const statePath = path.join(tmpDir, 'scratch', 'chat-selection.json');
    const reportPath = path.join(tmpDir, 'report.json');
    createSyntheticChatDb(dbPath);

    const { code, stdout, stderr, report } = await runChooserWithMockBrowser({
      dbPath,
      statePath,
      reportPath,
      mode: 'cancel',
    });
    assert.equal(code, 2);
    assert.equal(stderr, '');
    assert.equal(fs.existsSync(statePath), false, 'Cancel must not create selection state file');
    const lines = stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines, [{ status: 'ready' }, { status: 'cancelled' }]);
    assertNoLeakage(stdout + '\n' + stderr, [
      report.captured_token,
      String(report.captured_port),
      '42',
      '99',
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('select-chat.py returns HTTP 303 + Connection: close with full body when --loading-url is set (no Safari connection drop)', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-303-'));
  try {
    const dbPath = path.join(tmpDir, 'synthetic-chat.db');
    const statePath = path.join(tmpDir, 'scratch', 'chat-selection.json');
    const reportPath = path.join(tmpDir, 'report.json');
    createSyntheticChatDb(dbPath);

    const driver = `
import http.client, importlib.util, json, pathlib, sys, threading, urllib.parse

script_path, db_path, state_path, report_path = sys.argv[1:5]
spec = importlib.util.spec_from_file_location("select_chat", script_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

report = {}

def mock_launch_browser(url):
    parsed = urllib.parse.urlparse(url)
    token = urllib.parse.parse_qs(parsed.query).get("token", [""])[0]
    report["captured_token"] = token
    report["captured_port"] = parsed.port

    def act():
        try:
            conn = http.client.HTTPConnection("127.0.0.1", parsed.port, timeout=5)
            body = urllib.parse.urlencode({
                "token": token,
                "year": "2026",
                "chat_id": "42",
                "mode": "full_consented",
                "consent": "yes",
                "export_media": "yes",
                "anonymize_initials_present": "1",
                "labels": "Alex, Sam",
            })
            conn.request("POST", "/select", body=body, headers={"Content-Type": "application/x-www-form-urlencoded"})
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            report["status"] = resp.status
            report["location"] = resp.getheader("Location")
            report["connection"] = (resp.getheader("Connection") or "").lower()
            report["body_len"] = len(raw)
            conn.close()
        except Exception as exc:
            report["act_error"] = repr(exc)

    threading.Thread(target=act, daemon=True).start()
    return True

mod.launch_browser = mock_launch_browser
try:
    mod.main([
        "--db", db_path,
        "--year", "2026",
        "--state", state_path,
        "--port", "0",
        "--timeout", "5",
        "--loading-url", "http://127.0.0.1:4740/loading.html",
    ])
finally:
    pathlib.Path(report_path).write_text(json.dumps(report), encoding="utf-8")
`;

    const res = await new Promise((resolve, reject) => {
      const child = spawn('python3', ['-c', driver, SELECT_SCRIPT, dbPath, statePath, reportPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      child.on('error', reject);
      child.on('exit', (code) => {
        const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : {};
        resolve({ code, stdout, stderr, report });
      });
    });

    assert.equal(res.code, 0, `Expected exit 0, got ${res.code}. stderr=${res.stderr}`);
    assert.equal(res.report.act_error, undefined);
    assert.equal(res.report.status, 303);
    assert.equal(res.report.location, 'http://127.0.0.1:4740/loading.html');
    assert.equal(res.report.connection, 'close');
    assert.ok(res.report.body_len > 100);
    // Also verify unchecked anonymize_initials preserves custom labels
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(saved.anonymize_initials, false);
    assert.equal(saved.labels, 'Alex,Sam');
    assertNoLeakage(res.stdout + '\n' + res.stderr, [res.report.captured_token, String(res.report.captured_port), '42', 'Alex', 'Sam']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('select-chat.py resolves local Contact names for DMs and unnamed groups and records chatName in build-status.json without stdout leakage', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-select-contacts-'));
  try {
    const dbPath = path.join(tmpDir, 'synthetic-chat.db');
    const abPath = path.join(tmpDir, 'AddressBook-v22.abcddb');
    const statePath = path.join(tmpDir, 'scratch', 'chat-selection.json');
    const statusPath = path.join(tmpDir, 'scratch', 'build-status.json');
    const reportPath = path.join(tmpDir, 'report.json');

    const setupPy = `
import sqlite3, sys
db_path, ab_path = sys.argv[1:3]
conn = sqlite3.connect(db_path)
conn.executescript("""
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, display_name TEXT, chat_identifier TEXT);
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
CREATE TABLE message (ROWID INTEGER PRIMARY KEY, date INTEGER, text TEXT);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);

INSERT INTO chat VALUES (10, '', '+15550101111');
INSERT INTO chat VALUES (20, '', 'chat123456');
INSERT INTO handle VALUES (1, '+15550101111');
INSERT INTO handle VALUES (2, 'sam.park@example.org');
INSERT INTO chat_handle_join VALUES (10, 1);
INSERT INTO chat_handle_join VALUES (20, 1), (20, 2);

INSERT INTO message VALUES (101, (strftime('%s','2026-04-10 12:00:00') - 978307200) * 1000000000, 'DM_MSG');
INSERT INTO message VALUES (102, (strftime('%s','2026-05-10 12:00:00') - 978307200) * 1000000000, 'GRP_MSG');
INSERT INTO chat_message_join VALUES (10, 101), (20, 102);
""")
conn.commit()
conn.close()

ab = sqlite3.connect(ab_path)
ab.executescript("""
CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZNICKNAME TEXT);
CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT);
CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESSNORMALIZED TEXT);
INSERT INTO ZABCDRECORD VALUES (1, 'Alex', 'Rivera', NULL);
INSERT INTO ZABCDRECORD VALUES (2, 'Sam', 'Park', NULL);
INSERT INTO ZABCDPHONENUMBER VALUES (1, '(555) 010-1111');
INSERT INTO ZABCDEMAILADDRESS VALUES (2, 'sam.park@example.org');
""")
ab.commit()
ab.close()
`;
    execFileSync('python3', ['-c', setupPy, dbPath, abPath], { stdio: 'pipe' });

    const driver = `
import importlib.util, json, pathlib, sys, threading, urllib.parse, urllib.request
script_path, db_path, ab_path, state_path, report_path = sys.argv[1:6]
spec = importlib.util.spec_from_file_location("select_chat", script_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
report = {}

def mock_launch_browser(url):
    parsed = urllib.parse.urlparse(url)
    token = urllib.parse.parse_qs(parsed.query).get("token", [""])[0]
    report["captured_token"] = token
    report["captured_port"] = parsed.port
    def act():
        try:
            with urllib.request.urlopen(url, timeout=5) as resp:
                html_body = resp.read().decode("utf-8")
                report["has_dm_name"] = "Alex Rivera" in html_body
                report["has_dm_pill"] = 'class="dm-pill">DM<' in html_body
                report["has_group_names"] = "Alex &amp; Sam" in html_body
                report["has_raw_phone"] = "5550101111" in html_body
                report["has_raw_email"] = "sam.park@example.org" in html_body
            data = urllib.parse.urlencode({"token": token, "year": "2026", "chat_id": "10", "label_self_as_you_present": "1", "label_self_as_you": "yes"}).encode("utf-8")
            req = urllib.request.Request(f"http://127.0.0.1:{parsed.port}/select", data=data, method="POST")
            with urllib.request.urlopen(req, timeout=5) as resp:
                report["post_status"] = resp.status
        except Exception as exc:
            report["act_error"] = repr(exc)
    threading.Thread(target=act, daemon=True).start()
    return True

mod.launch_browser = mock_launch_browser
try:
    mod.main(["--db", db_path, "--contacts-dir", ab_path, "--year", "2026", "--state", state_path, "--port", "0", "--timeout", "5"])
finally:
    pathlib.Path(report_path).write_text(json.dumps(report), encoding="utf-8")
`;

    const res = await new Promise((resolve, reject) => {
      const child = spawn('python3', ['-c', driver, SELECT_SCRIPT, dbPath, abPath, statePath, reportPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      child.on('error', reject);
      child.on('exit', (code) => {
        const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : {};
        resolve({ code, stdout, stderr, report });
      });
    });

    assert.equal(res.code, 0, `Expected exit 0, got ${res.code}. stderr=${res.stderr}`);
    assert.equal(res.report.act_error, undefined);
    assert.equal(res.report.has_dm_name, true, 'DM should resolve local Contact full name');
    assert.equal(res.report.has_dm_pill, true, 'DM should display DM badge');
    assert.equal(res.report.has_group_names, true, 'Unnamed group should display resolved first names');
    assert.equal(res.report.has_raw_phone, false, 'Raw phone must not appear in HTML');
    assert.equal(res.report.has_raw_email, false, 'Raw email must not appear in HTML');
    assert.equal(res.report.post_status, 200);

    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(saved.label_self_as_you, true, 'chat-selection.json should record label_self_as_you=true when checked');
    const status = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    assert.equal(status.chatName, 'Alex Rivera', 'build-status.json should record chatName for Booting up your chat with "<person>"');
    assert.equal(status.isDm, true, 'build-status.json should record isDm=true for DM chats');
    assertNoLeakage(res.stdout + '\n' + res.stderr, [res.report.captured_token, String(res.report.captured_port), 'Alex Rivera', 'Sam Park', '5550101111']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
