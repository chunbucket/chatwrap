import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateWrappedBundle } from '../scripts/validate-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTRACT_SCRIPT = path.join(ROOT, 'scripts/extract-chat.py');

function createSyntheticExifJpeg(dstPath, modcacheDir) {
  fs.mkdirSync(modcacheDir, { recursive: true });
  const swiftSrc = `
import Foundation
import ImageIO
import CoreGraphics
import UniformTypeIdentifiers
let imgUrl = URL(fileURLWithPath: CommandLine.arguments[1])
let cs = CGColorSpaceCreateDeviceRGB()
let ctx = CGContext(data: nil, width: 120, height: 80, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
ctx.setFillColor(red: 0.25, green: 0.55, blue: 0.85, alpha: 1.0)
ctx.fill(CGRect(x: 0, y: 0, width: 120, height: 80))
let dest = CGImageDestinationCreateWithURL(imgUrl as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
let gps: [CFString: Any] = [
    kCGImagePropertyGPSLatitude: 37.78411,
    kCGImagePropertyGPSLatitudeRef: "N",
    kCGImagePropertyGPSLongitude: 122.40174,
    kCGImagePropertyGPSLongitudeRef: "W"
]
let exif: [CFString: Any] = [kCGImagePropertyExifUserComment: "SYNTHETIC_EXIF_SECRET_TAG"]
CGImageDestinationAddImage(dest, ctx.makeImage()!, [kCGImagePropertyGPSDictionary: gps, kCGImagePropertyExifDictionary: exif] as CFDictionary)
assert(CGImageDestinationFinalize(dest))
`;
  execFileSync('swift', ['-module-cache-path', modcacheDir, '-e', swiftSrc, dstPath], { stdio: 'pipe' });
}

function createSyntheticExtractionDb(dbPath, { validImgPath, corruptImgPath, missingImgPath, movPath }) {
  const py = `
import sqlite3, sys
db_path, valid_img, corrupt_img, missing_img, mov_path = sys.argv[1:6]
conn = sqlite3.connect(db_path)
c = conn.cursor()
c.executescript("""
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, display_name TEXT);
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
CREATE TABLE message (
  ROWID INTEGER PRIMARY KEY,
  date INTEGER,
  is_from_me INTEGER,
  handle_id INTEGER,
  associated_message_type INTEGER,
  thread_originator_guid TEXT,
  text TEXT,
  attributedBody BLOB
);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, total_bytes INTEGER);
CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);

INSERT INTO chat VALUES (42, 'SYNTHETIC_CHAT_ALPHA');
INSERT INTO handle VALUES (1, '+15550109999');
INSERT INTO handle VALUES (2, 'mock.member@example.org');
INSERT INTO chat_handle_join VALUES (42, 1), (42, 2);
""")

def ts(iso):
    return c.execute("SELECT (strftime('%s', ?) - 978307200) * 1000000000", (iso,)).fetchone()[0]

# Normal text with safe link, sensitive tokenized link, phone, email, denylist term, and local path
msg1_text = (
    "Check https://music.example.org/album and https://docs.google.com/doc?token=secretvalue9999 "
    "call +15550109999 or mock.member@example.org about SYNTHETIC_CODENAME_OMEGA at /Users/example/secret.txt"
)
c.execute(
    "INSERT INTO message VALUES (1001, ?, 1, 0, 0, NULL, ?, NULL)",
    (ts("2026-03-14 12:00:00"), msg1_text),
)

# Tapback (2000 = Love)
c.execute(
    "INSERT INTO message VALUES (1002, ?, 0, 1, 2000, NULL, NULL, NULL)",
    (ts("2026-03-14 12:01:00"),),
)

# Valid NSAttributedString streamtyped blob (inline reply thread)
payload_utf8 = b"Decoded blob mentioning SYNTHETIC_CODENAME_OMEGA"
attr_ok = b"\\x04\\x0bstreamtyped\\x81\\xe8\\x03\\x84\\x01@\\x84\\x84\\x84\\x08NSString\\x01\\x94\\x84\\x01+" + bytes([len(payload_utf8)]) + payload_utf8 + b"\\x86"
c.execute(
    "INSERT INTO message VALUES (1003, ?, 0, 2, 0, 'thread-guid-1', NULL, ?)",
    (ts("2026-05-20 15:00:00"), attr_ok),
)

# Corrupt undecodable attributedBody blob
c.execute(
    "INSERT INTO message VALUES (1004, ?, 0, 1, 0, NULL, NULL, ?)",
    (ts("2026-06-10 10:00:00"), b"\\x00\\x01UNDECODABLE_BINARY_GARBAGE\\xff"),
)

for mid in (1001, 1002, 1003, 1004):
    c.execute("INSERT INTO chat_message_join VALUES (42, ?)", (mid,))

# Attachments: valid EXIF JPEG, corrupt JPEG, missing JPEG, real MOV video, and Apple internal pluginPayloadAttachment
c.execute("INSERT INTO attachment VALUES (201, ?, 'image/jpeg', 12000)", (valid_img,))
c.execute("INSERT INTO attachment VALUES (202, ?, 'image/jpeg', 100)", (corrupt_img,))
c.execute("INSERT INTO attachment VALUES (203, ?, 'image/jpeg', 5000)", (missing_img,))
c.execute("INSERT INTO attachment VALUES (204, ?, 'video/quicktime', 99000)", (mov_path,))
c.execute("INSERT INTO attachment VALUES (205, '/tmp/cache-preview.pluginPayloadAttachment', '', 4200)")

c.execute("INSERT INTO message_attachment_join VALUES (1001, 201)")
c.execute("INSERT INTO message_attachment_join VALUES (1001, 202)")
c.execute("INSERT INTO message_attachment_join VALUES (1003, 203)")
c.execute("INSERT INTO message_attachment_join VALUES (1003, 204)")
c.execute("INSERT INTO message_attachment_join VALUES (1001, 205)")

conn.commit()
conn.close()
`;
  execFileSync('python3', ['-c', py, dbPath, validImgPath, corruptImgPath, missingImgPath, movPath], { stdio: 'pipe' });
}

function assertOpaqueOutput(stdout, stderr, extraForbidden = []) {
  assert.equal(stderr, '', `Expected empty stderr, got: ${stderr}`);
  const forbidden = [
    'SYNTHETIC_CHAT_ALPHA',
    'SYNTHETIC_CODENAME_OMEGA',
    'SYNTHETIC_EXIF_SECRET_TAG',
    'Decoded blob',
    'secretvalue9999',
    'music.example.org',
    'docs.google.com',
    '+15550109999',
    'mock.member@example.org',
    '2026-03-14',
    '2026-05-20',
    '/Users/',
    'private-clip.mov',
    '42',
    ...extraForbidden,
  ];
  for (const token of forbidden) {
    assert.equal(stdout.includes(token), false, `Agent stdout leaked "${token}": ${stdout}`);
  }
}

test('extract-chat.py runs metadata-only by default (Option A), emits opaque status, and produces validator-clean bundle', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-ext-optA-'));
  try {
    const dbPath = path.join(tmpDir, 'chat.db');
    const statePath = path.join(tmpDir, 'chat-selection.json');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/land.geojson'), path.join(outDir, 'data/land.geojson'));

    createSyntheticExtractionDb(dbPath, {
      validImgPath: path.join(tmpDir, 'valid.jpg'),
      corruptImgPath: path.join(tmpDir, 'corrupt.jpg'),
      missingImgPath: path.join(tmpDir, 'missing.jpg'),
      movPath: path.join(tmpDir, 'private-clip.mov'),
    });
    fs.writeFileSync(statePath, JSON.stringify({ chat_id: 42, year: 2026, selected_at: '2026-12-31T00:00:00Z' }));

    const proc = spawnSync(
      'python3',
      [EXTRACT_SCRIPT, '--db', dbPath, '--state', statePath, '--out-dir', outDir, '--title', 'SYNTHETIC DEMO', '--labels', 'A,B,C'],
      { encoding: 'utf8' }
    );
    assert.equal(proc.status, 0, `Expected exit 0, got ${proc.status}. out=${proc.stdout} err=${proc.stderr}`);
    assertOpaqueOutput(proc.stdout, proc.stderr, [tmpDir]);

    const statusObj = JSON.parse(proc.stdout.trim());
    assert.equal(statusObj.status, 'ok');
    assert.equal(statusObj.mode, 'metadata_only');
    assert.equal(statusObj.redactedText, false);
    assert.equal(statusObj.mediaExport, false);
    assert.equal(statusObj.coverage, 'partial');

    // Verify no redacted-excerpts file created in metadata-only mode
    assert.equal(fs.existsSync(path.join(outDir, 'scratch/redacted-excerpts.json')), false);

    // Verify extraction report permissions and honest partial coverage
    const reportPath = path.join(outDir, 'scratch/extraction-report.json');
    assert.equal(fs.statSync(reportPath).mode & 0o777, 0o600);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(report.partialCoverage, true);
    assert.ok(report.partialReasons.includes('text_and_links_omitted_metadata_only_mode'));
    assert.ok(report.partialReasons.includes('media_and_gps_not_exported'));

    // Verify generated data contains zero raw text, filenames, or handles, and validates cleanly
    const wdRaw = fs.readFileSync(path.join(outDir, 'data/wrapped-data.json'), 'utf8');
    const vdRaw = fs.readFileSync(path.join(outDir, 'data/vault-data.json'), 'utf8');
    for (const secret of ['SYNTHETIC_CHAT_ALPHA', 'SYNTHETIC_CODENAME_OMEGA', 'private-clip.mov', '+15550109999', 'mock.member@example.org']) {
      assert.equal((wdRaw + vdRaw).includes(secret), false, `Metadata-only output leaked: ${secret}`);
    }
    const wd = JSON.parse(wdRaw);
    assert.equal(wd.totals.messages, 3);
    assert.equal(wd.totals.tapbacks, 1);
    assert.equal(wd.totals.threads, 1);
    assert.deepEqual(wd.peakMoments, []);
    assert.deepEqual(wd.principles, []);
    assert.equal(wd.landmarks.length, 12);
    assert.equal(wd.landmarks[0].month, '2026-01');
    assert.equal(wd.landmarks[0].quote, '');
    const vdOptA = JSON.parse(vdRaw);
    assert.equal(vdOptA.links.length, 0);
    assert.equal(vdOptA.files.length, 1, 'Apple pluginPayloadAttachment caches must be excluded from vault_files');
    assert.equal(vdOptA.files[0].cat, 'files');
    assert.equal(vdOptA.files[0].ftype, 'VIDEO');
    assert.match(vdOptA.files[0].month, /^\d{4}-\d{2}$/);

    const val = validateWrappedBundle(outDir);
    assert.equal(val.ok, true, `Validation failed: ${val.errors.join('; ')}`);
    assert.ok(val.warnings.some((w) => w.includes('peakMoments is empty')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extract-chat.py requires explicit opt-in for redacted text, strips EXIF & fine GPS on --export-media, and reports honest gaps', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-ext-optB-'));
  try {
    const dbPath = path.join(tmpDir, 'chat.db');
    const statePath = path.join(tmpDir, 'chat-selection.json');
    const outDir = path.join(tmpDir, 'out');
    const denyPath = path.join(tmpDir, 'external-deny.txt');
    const validImg = path.join(tmpDir, 'valid-gps.jpg');
    const corruptImg = path.join(tmpDir, 'corrupt.jpg');
    const missingImg = path.join(tmpDir, 'does-not-exist.jpg');
    const movPath = path.join(tmpDir, 'private-clip.mov');

    fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/land.geojson'), path.join(outDir, 'data/land.geojson'));
    fs.writeFileSync(denyPath, '# external denylist\nSYNTHETIC_CODENAME_OMEGA\n');
    createSyntheticExifJpeg(validImg, path.join(tmpDir, 'swift-modcache'));
    fs.writeFileSync(corruptImg, Buffer.from('not-a-real-jpeg'));
    fs.writeFileSync(movPath, Buffer.from('fake-mov'));

    createSyntheticExtractionDb(dbPath, {
      validImgPath: validImg,
      corruptImgPath: corruptImg,
      missingImgPath: missingImg,
      movPath,
    });
    fs.writeFileSync(statePath, JSON.stringify({ chat_id: 42, year: 2026, selected_at: '2026-12-31T00:00:00Z' }));

    // 1. Fail closed if --include-redacted-text lacks --i-confirm-local-redaction
    const refused = spawnSync(
      'python3',
      [EXTRACT_SCRIPT, '--db', dbPath, '--state', statePath, '--out-dir', outDir, '--include-redacted-text'],
      { encoding: 'utf8' }
    );
    assert.equal(refused.status, 1);
    assert.equal(JSON.parse(refused.stdout.trim()).reason, 'redaction_opt_in_required');
    assert.equal(refused.stderr, '');

    // 2. Full opt-in run with redacted text + EXIF-stripped media export + external denylist
    const proc = spawnSync(
      'python3',
      [
        EXTRACT_SCRIPT,
        '--db', dbPath,
        '--state', statePath,
        '--out-dir', outDir,
        '--title', 'SYNTHETIC OPT B',
        '--labels', 'A,B,C',
        '--denylist', denyPath,
        '--include-redacted-text',
        '--i-confirm-local-redaction',
        '--export-media',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(proc.status, 0, `Expected exit 0, got ${proc.status}. out=${proc.stdout} err=${proc.stderr}`);
    assertOpaqueOutput(proc.stdout, proc.stderr, [tmpDir]);

    const statusObj = JSON.parse(proc.stdout.trim());
    assert.equal(statusObj.status, 'ok');
    assert.equal(statusObj.mode, 'redacted_text_opt_in');
    assert.equal(statusObj.redactedText, true);
    assert.equal(statusObj.mediaExport, true);
    assert.equal(statusObj.coverage, 'partial');

    // Verify exported JPEG exists, resolves offline coarse metro label ("San Francisco"), and has ZERO EXIF/XMP/secret bytes
    const wd = JSON.parse(fs.readFileSync(path.join(outDir, 'data/wrapped-data.json'), 'utf8'));
    assert.equal(wd.photos.length, 1);
    assert.equal(wd.photos[0].month, '2026-03');
    assert.equal(wd.photos[0].city, 'San Francisco');
    assert.equal(wd.photos[0].lat, 37.8);
    assert.equal(wd.photos[0].lon, -122.4);
    assert.equal(wd.worldCities.length, 1);
    assert.equal(wd.worldCities[0].city, 'San Francisco');
    assert.equal(wd.worldCities[0].lat, 37.8);
    assert.equal(wd.worldCities[0].lon, -122.4);

    // Verify build-status.json written with writing_narrative phase for XP loading screen
    const buildStatus = JSON.parse(fs.readFileSync(path.join(outDir, 'scratch/build-status.json'), 'utf8'));
    assert.equal(buildStatus.phase, 'writing_narrative');

    const exportedJpg = fs.readFileSync(path.join(outDir, wd.photos[0].src));
    assert.equal(exportedJpg[0], 0xff);
    assert.equal(exportedJpg[1], 0xd8);
    assert.equal(exportedJpg.includes(Buffer.from('Exif\0\0')), false, 'Exported JPEG must strip Exif marker');
    assert.equal(exportedJpg.includes(Buffer.from('SYNTHETIC_EXIF_SECRET_TAG')), false, 'Exported JPEG must strip EXIF comment');

    // Verify Vault omitted sensitive tokenized Google Docs URL and retained safe URL
    const vd = JSON.parse(fs.readFileSync(path.join(outDir, 'data/vault-data.json'), 'utf8'));
    assert.equal(vd.links.length, 1);
    assert.equal(vd.links[0].url, 'https://music.example.org/album');
    assert.equal(vd.links[0].cat, 'web');
    assert.equal(vd.links[0].month, '2026-03');

    // Verify pre-redacted excerpts file is 0600, decoded attributedBody, photoContext, and redacted all sensitive patterns
    const excerptsPath = path.join(outDir, 'scratch/redacted-excerpts.json');
    assert.equal(fs.statSync(excerptsPath).mode & 0o777, 0o600);
    const excerptsRaw = fs.readFileSync(excerptsPath, 'utf8');
    const excerptsObj = JSON.parse(excerptsRaw);
    assert.ok(Array.isArray(excerptsObj.photoContext), 'photoContext should be exported in Option B');
    assert.equal(excerptsObj.photoContext.length, 1);
    assert.equal(excerptsObj.photoContext[0].src, 'media/extracted/p-0001.jpg');
    assert.equal('_ts' in wd.photos[0], false, 'wrapped-data photos must not leak _ts');
    assert.equal('_mid' in wd.photos[0], false, 'wrapped-data photos must not leak _mid');
    assert.ok(excerptsRaw.includes('Decoded blob mentioning ████'), 'attributedBody should be decoded and denylist-redacted');
    for (const secret of ['+15550109999', 'mock.member@example.org', 'SYNTHETIC_CODENAME_OMEGA', 'secretvalue9999', '/Users/example']) {
      assert.equal(excerptsRaw.includes(secret), false, `redacted-excerpts.json leaked: ${secret}`);
    }

    // Verify honest coverage report
    const report = JSON.parse(fs.readFileSync(path.join(outDir, 'scratch/extraction-report.json'), 'utf8'));
    assert.equal(report.partialCoverage, true);
    assert.equal(report.gaps.undecodedAttributedBodies, 1);
    assert.equal(report.gaps.missingAttachments, 1);
    assert.equal(report.gaps.unsupportedMediaSkipped, 1);
    assert.equal(report.gaps.failedMediaExports, 1);
    assert.equal(report.gaps.omittedSensitiveLinks, 1);
    assert.equal(report.gaps.gpsExtractionStatus, 'ok');
    assert.equal(report.exported.exifStrippedPhotos, 1);

    // Full validator passes including EXIF-free JPEG & external denylist check
    const val = validateWrappedBundle(outDir, { denylistFile: denyPath });
    assert.equal(val.ok, true, `Validation failed: ${val.errors.join('; ')}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extract-chat.py fails closed on missing state, unsupported DB schema, missing chat, and missing attachment schema', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-ext-fail-'));
  try {
    const outDir = path.join(tmpDir, 'out');
    const statePath = path.join(tmpDir, 'chat-selection.json');
    const badDbPath = path.join(tmpDir, 'bad.db');

    // 1. Missing selection state
    const r1 = spawnSync('python3', [EXTRACT_SCRIPT, '--db', badDbPath, '--state', statePath, '--out-dir', outDir], { encoding: 'utf8' });
    assert.equal(r1.status, 1);
    assert.equal(r1.stderr, '');
    assert.equal(JSON.parse(r1.stdout.trim()).reason, 'selection_state_missing');
    assert.equal(r1.stdout.includes(tmpDir), false);

    // 2. Unsupported SQLite schema
    fs.writeFileSync(statePath, JSON.stringify({ chat_id: 42, year: 2026 }));
    execFileSync('python3', ['-c', 'import sqlite3, sys; c=sqlite3.connect(sys.argv[1]); c.execute("CREATE TABLE bogus (id INT)"); c.commit(); c.close()', badDbPath]);
    const r2 = spawnSync('python3', [EXTRACT_SCRIPT, '--db', badDbPath, '--state', statePath, '--out-dir', outDir], { encoding: 'utf8' });
    assert.equal(r2.status, 1);
    assert.equal(r2.stderr, '');
    assert.equal(JSON.parse(r2.stdout.trim()).reason, 'unsupported_db_schema');

    // 3. Valid base schema without chat_id 42 -> chat_not_found
    const minDbPath = path.join(tmpDir, 'min.db');
    execFileSync('python3', ['-c', `
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.executescript("""
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY);
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
CREATE TABLE message (ROWID INTEGER PRIMARY KEY, date INTEGER);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
INSERT INTO chat VALUES (1);
""")
c.commit(); c.close()
`, minDbPath]);
    const r3 = spawnSync('python3', [EXTRACT_SCRIPT, '--db', minDbPath, '--state', statePath, '--out-dir', outDir], { encoding: 'utf8' });
    assert.equal(r3.status, 1);
    assert.equal(r3.stderr, '');
    assert.equal(JSON.parse(r3.stdout.trim()).reason, 'chat_not_found');
    assert.equal(r3.stdout.includes('42'), false);

    // 4. --export-media on DB without attachment tables -> unsupported_attachment_schema
    fs.writeFileSync(statePath, JSON.stringify({ chat_id: 1, year: 2026 }));
    const r4 = spawnSync('python3', [EXTRACT_SCRIPT, '--db', minDbPath, '--state', statePath, '--out-dir', outDir, '--export-media'], { encoding: 'utf8' });
    assert.equal(r4.status, 1);
    assert.equal(r4.stderr, '');
    assert.equal(JSON.parse(r4.stdout.trim()).reason, 'unsupported_attachment_schema');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validate-data.mjs rejects unstripped EXIF JPEGs and fine GPS in worldCities', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-val-exif-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'media'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/land.geojson'), path.join(tmpDir, 'data/land.geojson'));
    const exifJpg = path.join(tmpDir, 'media/unstripped.jpg');
    createSyntheticExifJpeg(exifJpg, path.join(tmpDir, 'swift-modcache'));

    const wd = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/wrapped-data.json'), 'utf8'));
    const vd = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/vault-data.json'), 'utf8'));
    wd.photos[0].src = 'media/unstripped.jpg';
    wd.worldCities[0].lat = 37.78411;
    wd.worldCities[0].lon = -122.40174;
    fs.writeFileSync(path.join(tmpDir, 'data/wrapped-data.json'), JSON.stringify(wd));
    fs.writeFileSync(path.join(tmpDir, 'data/vault-data.json'), JSON.stringify(vd));

    const res = validateWrappedBundle(tmpDir);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('unstripped EXIF/XMP')), 'Should reject unstripped EXIF JPEG');
    assert.ok(res.errors.some((e) => e.includes('finer-than-0.1-deg')), 'Should reject fine GPS in worldCities');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('wrapped.js renders empty peakMoments, empty principles, blank quotes, and missing month photos without throwing', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/wrapped.js'), 'utf8');
  const aimBlock = src.slice(src.indexOf('const aimNextBtn'), src.indexOf('renderAimLog(0);'));
  const prBlock = src.slice(src.indexOf('function renderPrinciples()'), src.indexOf('renderPrinciples();'));
  const lmBlock = src.slice(src.indexOf('function renderLandmarkSlideshow()'), src.indexOf('function jumpToLandmark'));

  const makeEl = () => ({
    innerHTML: '',
    textContent: '',
    disabled: false,
    scrollTop: 0,
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    querySelectorAll() { return []; },
    addEventListener() {},
  });

  // 1. Empty peakMoments -> no NaN/TypeError crash, disables next button
  const aimEls = {
    aimTitleEl: makeEl(), aimSubEl: makeEl(), aimWinTitleEl: makeEl(),
    aimTypingEl: makeEl(), aimTabsEl: makeEl(), aimTransEl: makeEl(), aimAttachEl: makeEl(),
    aimNextBtn: makeEl(),
  };
  const runAim = new Function(
    'peakMoments', 'CHAT_TITLE', 'WRAP_YEAR', 'MEMBER_IDS', 'document', 'colorize', 'esc', 'openViewer',
    'aimTitleEl', 'aimSubEl', 'aimWinTitleEl', 'aimTypingEl', 'aimTabsEl', 'aimTransEl', 'aimAttachEl',
    `let activeAimIdx = 0; ${aimBlock}; renderAimLog(0); return { activeAimIdx, title: aimTitleEl.textContent, trans: aimTransEl.innerHTML, disabled: aimNextBtn.disabled };`
  );
  const aimRes = runAim(
    [], 'DEMO', 2026, ['A', 'B'], { getElementById: () => aimEls.aimNextBtn }, s => s, s => s, () => {},
    aimEls.aimTitleEl, aimEls.aimSubEl, aimEls.aimWinTitleEl, aimEls.aimTypingEl, aimEls.aimTabsEl, aimEls.aimTransEl, aimEls.aimAttachEl
  );
  assert.equal(aimRes.activeAimIdx, 0);
  assert.equal(aimRes.title, 'No highlights added yet');
  assert.equal(aimRes.disabled, true);
  assert.ok(aimRes.trans.includes('No highlight bursts'));

  // 2. Blank quote & missing photo & array cities -> omits quote element, joins cities, renders non-clickable placeholder
  const lmEls = { lmSlideHdr: makeEl(), lmSlideMedia: makeEl(), lmSlideCopy: makeEl(), lmSlideDots: makeEl() };
  const runLm = new Function(
    'landmarks', 'activeLmIdx', 'FULL_MONTHS', 'WRAP_YEAR', 'MEMBER_IDS', 'esc', 'colorize', 'fmtNum', 'openViewer',
    'lmSlideHdr', 'lmSlideMedia', 'lmSlideCopy', 'lmSlideDots',
    `${lmBlock}; renderLandmarkSlideshow(); return { media: lmSlideMedia.innerHTML, copy: lmSlideCopy.innerHTML, role: lmSlideMedia.attrs.role };`
  );
  const lmRes = runLm(
    [{ month: '2026-01', date: '2026-01-15', dateLabel: '2026.01', city: 'Unmapped', cities: ['SF', 'NYC'], title: 'Jan', subtitle: 'Placeholder', quote: '', quoteWho: '', quoteDate: '', photo: '', msgCount: 5 }],
    0, ['January'], 2026, ['A', 'B'], s => s, s => s, n => String(n), () => {},
    lmEls.lmSlideHdr, lmEls.lmSlideMedia, lmEls.lmSlideCopy, lmEls.lmSlideDots
  );
  assert.equal(lmRes.copy.includes('“”'), false, 'Blank quote must not render empty quotation marks');
  assert.equal(lmRes.copy.includes('lm-slide-quote'), false, 'Blank quote must omit quote element');
  assert.ok(lmRes.copy.includes('SF · NYC'), 'Array cities must join with middot');
  assert.ok(lmRes.media.includes('No mapped photo for January'));
  assert.equal(lmRes.role, undefined);

  // 3. Empty principles -> renders empty-state card + disables step-all arrows
  const prEl = makeEl();
  const allPrev = makeEl();
  const allNext = makeEl();
  const runPr = new Function(
    'principles', 'prCiteIdx', 'principlesEl', 'CHAT_TITLE', 'WRAP_YEAR', 'meta', 'data', 'photos', 'membersJoined',
    'esc', 'colorize', 'memberCssKey', 'fmtNum', 'document', 'stepPrinciple', 'stepAllPrinciples', 'updatePrincipleCard',
    `${prBlock}; renderPrinciples(); return { html: principlesEl.innerHTML, prevDis: document.getElementById("pr-all-prev").disabled, nextDis: document.getElementById("pr-all-next").disabled };`
  );
  const prRes = runPr(
    [], [], prEl, 'DEMO', 2026, { closingQuote: 'Done' }, { totals: { messages: 1, tapbacks: 0, threads: 0 } }, [], 'A & B',
    s => s, s => s, s => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '_'), n => String(n),
    { getElementById: id => (id === 'pr-all-prev' ? allPrev : allNext) },
    () => {}, () => {}, () => {}
  );
  assert.ok(prRes.html.includes('No principles added yet'));
  assert.equal(prRes.prevDis, true);
  assert.equal(prRes.nextDis, true);
});

test('extract-chat.py --from-selection honors browser consent, denylist, and build-status transitions and fails closed without consent', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-fromsel-'));
  try {
    const dbPath = path.join(tmpDir, 'chat.db');
    const outDir = path.join(tmpDir, 'out');
    const scratchDir = path.join(outDir, 'scratch');
    fs.mkdirSync(scratchDir, { recursive: true });
    fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/land.geojson'), path.join(outDir, 'data/land.geojson'));

    createSyntheticExtractionDb(dbPath, {
      validImgPath: path.join(tmpDir, 'missing1.jpg'),
      corruptImgPath: path.join(tmpDir, 'missing2.jpg'),
      missingImgPath: path.join(tmpDir, 'missing3.jpg'),
      movPath: path.join(tmpDir, 'private-clip.mov'),
    });

    const statePath = path.join(scratchDir, 'chat-selection.json');
    // 1. Fail closed if mode is full_consented without consent: true
    fs.writeFileSync(statePath, JSON.stringify({ chat_id: 42, year: 2026, mode: 'full_consented', consent: false }));
    const blocked = spawnSync('python3', [EXTRACT_SCRIPT, '--db', dbPath, '--state', statePath, '--out-dir', outDir, '--from-selection'], { encoding: 'utf8' });
    assert.equal(blocked.status, 1);
    assert.equal(JSON.parse(blocked.stdout.trim()).reason, 'redaction_opt_in_required');

    // 2. Succeed with consent: true + local scratch/denylist.txt
    fs.writeFileSync(path.join(scratchDir, 'denylist.txt'), 'SYNTHETIC_CODENAME_OMEGA\n');
    fs.writeFileSync(statePath, JSON.stringify({
      chat_id: 42, year: 2026, mode: 'full_consented', consent: true,
      export_media: false, title: 'WIZARD DEMO', labels: 'X,Y,Z', has_denylist: true,
    }));
    const ok = spawnSync('python3', [EXTRACT_SCRIPT, '--db', dbPath, '--state', statePath, '--out-dir', outDir, '--from-selection'], { encoding: 'utf8' });
    assert.equal(ok.status, 0, `Expected exit 0, got ${ok.status}. out=${ok.stdout} err=${ok.stderr}`);
    assertOpaqueOutput(ok.stdout, ok.stderr, [tmpDir, 'WIZARD DEMO']);
    const wd = JSON.parse(fs.readFileSync(path.join(outDir, 'data/wrapped-data.json'), 'utf8'));
    assert.equal(wd.meta.title, 'WIZARD DEMO');
    assert.deepEqual(wd.meta.members.map(m => m.id), ['X', 'Y', 'Z']);
    const excerpts = fs.readFileSync(path.join(scratchDir, 'redacted-excerpts.json'), 'utf8');
    assert.equal(excerpts.includes('SYNTHETIC_CODENAME_OMEGA'), false);
    const st = JSON.parse(fs.readFileSync(path.join(scratchDir, 'build-status.json'), 'utf8'));
    assert.equal(st.phase, 'writing_narrative');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extract-chat.py resolves real local Contact initials when anonymized and full names when anonymization is disabled', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-contacts-'));
  try {
    const dbPath = path.join(tmpDir, 'chat.db');
    const contactsDir = path.join(tmpDir, 'AddressBook');
    const outDir = path.join(tmpDir, 'out');
    const scratchDir = path.join(outDir, 'scratch');
    fs.mkdirSync(contactsDir, { recursive: true });
    fs.mkdirSync(scratchDir, { recursive: true });
    fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/land.geojson'), path.join(outDir, 'data/land.geojson'));

    createSyntheticExtractionDb(dbPath, {
      validImgPath: path.join(tmpDir, 'missing1.jpg'),
      corruptImgPath: path.join(tmpDir, 'missing2.jpg'),
      missingImgPath: path.join(tmpDir, 'missing3.jpg'),
      movPath: path.join(tmpDir, 'clip.mov'),
    });

    // Synthetic AddressBook-v22.abcddb matching Me + handle 1 (+15550109999) + handle 2 (mock.member@example.org)
    const abPath = path.join(contactsDir, 'AddressBook-v22.abcddb');
    execFileSync('python3', ['-c', `
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.executescript("""
CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZNICKNAME TEXT, ZCONTAINERWHERECONTACTISME INTEGER);
CREATE TABLE ZABCDPHONENUMBER (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZFULLNUMBER TEXT);
CREATE TABLE ZABCDEMAILADDRESS (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZADDRESS TEXT, ZADDRESSNORMALIZED TEXT);
INSERT INTO ZABCDRECORD VALUES (1, 'Elena', 'Park', NULL, 1);
INSERT INTO ZABCDRECORD VALUES (2, 'Jordan', 'Kim', NULL, NULL);
INSERT INTO ZABCDRECORD VALUES (3, 'Kai', 'Rivera', NULL, NULL);
INSERT INTO ZABCDPHONENUMBER VALUES (1, 2, '(555) 010-9999');
INSERT INTO ZABCDEMAILADDRESS VALUES (1, 3, 'Mock.Member@Example.org', 'mock.member@example.org');
""")
c.commit(); c.close()
`, abPath]);

    const statePath = path.join(scratchDir, 'chat-selection.json');

    // 1. Anonymized (default): resolves real first initials ['E', 'J', 'K']
    fs.writeFileSync(statePath, JSON.stringify({
      chat_id: 42, year: 2026, mode: 'metadata_only', consent: false,
      export_media: false, anonymize_initials: true,
    }));
    const rInit = spawnSync('python3', [
      EXTRACT_SCRIPT, '--db', dbPath, '--state', statePath, '--out-dir', outDir,
      '--from-selection', '--contacts-dir', contactsDir,
    ], { encoding: 'utf8' });
    assert.equal(rInit.status, 0, `out=${rInit.stdout} err=${rInit.stderr}`);
    assertOpaqueOutput(rInit.stdout, rInit.stderr, [tmpDir, 'Elena', 'Jordan', 'Kai', 'Park', 'Kim', 'Rivera']);
    const wdInit = JSON.parse(fs.readFileSync(path.join(outDir, 'data/wrapped-data.json'), 'utf8'));
    assert.deepEqual(wdInit.meta.members.map(m => m.id), ['E', 'J', 'K']);

    // 2. Anonymization disabled: resolves full names ['Elena Park', 'Jordan Kim', 'Kai Rivera']
    fs.writeFileSync(statePath, JSON.stringify({
      chat_id: 42, year: 2026, mode: 'metadata_only', consent: false,
      export_media: false, anonymize_initials: false,
    }));
    const rFull = spawnSync('python3', [
      EXTRACT_SCRIPT, '--db', dbPath, '--state', statePath, '--out-dir', outDir,
      '--from-selection', '--contacts-dir', contactsDir,
    ], { encoding: 'utf8' });
    assert.equal(rFull.status, 0, `out=${rFull.stdout} err=${rFull.stderr}`);
    assertOpaqueOutput(rFull.stdout, rFull.stderr, [tmpDir, 'Elena', 'Jordan', 'Kai', 'Park', 'Kim', 'Rivera']);
    const wdFull = JSON.parse(fs.readFileSync(path.join(outDir, 'data/wrapped-data.json'), 'utf8'));
    assert.deepEqual(wdFull.meta.members.map(m => m.id), ['Elena Park', 'Jordan Kim', 'Kai Rivera']);
    const val = validateWrappedBundle(outDir);
    assert.equal(val.ok, true, `Validation failed on full names: ${val.errors.join('; ')}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('search-photos.py ranks topically matched photos above unrelated high-react photos', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'chatwrap-search-photos-'));
  const SEARCH_SCRIPT = path.join(ROOT, 'scripts/search-photos.py');
  try {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'scratch'), { recursive: true });

    const wd = {
      photos: [
        { src: 'media/extracted/p-0001.jpg', date: '2026-04-03', month: '2026-04', who: 'A', city: 'New York City', reacts: 9 },
        { src: 'media/extracted/p-0002.jpg', date: '2026-04-12', month: '2026-04', who: 'B', city: 'Tokyo', reacts: 1 },
        { src: 'media/extracted/p-0003.jpg', date: '2026-04-20', month: '2026-04', who: 'C', city: 'Tokyo', reacts: 3 },
      ],
      landmarks: [
        {
          month: '2026-04',
          date: '2026-04-12',
          city: 'Tokyo',
          title: 'Late Night Ramen Run',
          subtitle: 'B waited 40 minutes for spicy miso broth in Shibuya',
          quote: 'worth every second in the rain',
          quoteWho: 'B',
          quoteDate: '2026-04-12',
          photo: 'media/extracted/p-0001.jpg',
        },
      ],
      peakMoments: [],
    };
    const excerpts = {
      photoContext: [
        {
          src: 'media/extracted/p-0001.jpg',
          date: '2026-04-03',
          month: '2026-04',
          time: '14:05',
          who: 'A',
          city: 'New York City',
          reacts: 9,
          sameMsgText: 'new desk lamp setup finally arrived',
          nearby: ['14:06 C: clean cable management'],
        },
        {
          src: 'media/extracted/p-0002.jpg',
          date: '2026-04-12',
          month: '2026-04',
          time: '23:18',
          who: 'B',
          city: 'Tokyo',
          reacts: 1,
          sameMsgText: 'spicy miso ramen broth worth every second',
          nearby: ['23:15 B: 40 minute line in shibuya rain', '23:20 A: save me a bowl'],
        },
        {
          src: 'media/extracted/p-0003.jpg',
          date: '2026-04-20',
          month: '2026-04',
          time: '09:10',
          who: 'C',
          city: 'Tokyo',
          reacts: 3,
          sameMsgText: 'morning matcha before the train',
          nearby: ['09:12 A: shinkansen window seat'],
        },
      ],
      excerpts: [],
    };
    fs.writeFileSync(path.join(tmpDir, 'data/wrapped-data.json'), JSON.stringify(wd));
    fs.writeFileSync(path.join(tmpDir, 'scratch/redacted-excerpts.json'), JSON.stringify(excerpts));

    const r1 = spawnSync('python3', [
      SEARCH_SCRIPT, '--root', tmpDir, '--month', '2026-04', '--query', 'spicy ramen shibuya broth', '--top', '3',
    ], { encoding: 'utf8' });
    assert.equal(r1.status, 0, `stderr=${r1.stderr} stdout=${r1.stdout}`);
    const j1 = JSON.parse(r1.stdout);
    assert.equal(j1.ok, true);
    assert.equal(j1.candidates[0].src, 'media/extracted/p-0002.jpg', 'Topical ramen photo must outrank higher-react desk lamp photo');

    const r2 = spawnSync('python3', [
      SEARCH_SCRIPT, '--root', tmpDir, '--from-wrapped', '--top', '3',
    ], { encoding: 'utf8' });
    assert.equal(r2.status, 0, `stderr=${r2.stderr} stdout=${r2.stdout}`);
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.ok, true);
    assert.equal(j2.results[0].candidates[0].src, 'media/extracted/p-0002.jpg');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
