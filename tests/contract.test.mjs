import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateWrappedBundle } from '../scripts/validate-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(path.relative(ROOT, full));
  }
  return out;
}

test('synthetic fixture bundle passes schema and coarse-privacy validation', () => {
  const res = validateWrappedBundle(ROOT);
  assert.equal(res.ok, true, `Validation errors: ${res.errors.join('; ')}`);
  assert.equal(res.summary.title, 'SUNSET CLUB');
  assert.equal(res.summary.year, 2026);
  assert.deepEqual(res.summary.members, ['A', 'B', 'C']);
  assert.equal(res.summary.landmarksCount, 12);
  assert.ok(res.summary.photosCount >= 30);
  assert.ok(res.summary.vaultLinksCount >= 10);
});

test('package excludes Finder metadata, deploy configs, local paths, and personal brand marks', () => {
  const allFiles = walkFiles(ROOT);
  assert.equal(allFiles.some(f => path.basename(f) === '.DS_Store'), false, 'No .DS_Store files allowed in package');
  assert.equal(fs.existsSync(path.join(ROOT, '.vercel')), false, '.vercel must not be in shareable candidate');
  assert.equal(fs.existsSync(path.join(ROOT, 'assets/mark.svg')), false, 'Personal brand mark must not be in shareable candidate');

  const filesToScan = [
    'index.html',
    'README.md',
    'PROMPT.md',
    'SCHEMA.md',
    'package.json',
    'serve.mjs',
    'js/wrapped.js',
    'js/map-gestures.js',
    'data/wrapped-data.json',
    'data/vault-data.json',
  ];
  const localPathRe = /(?:\/Users\/|\/home\/|C:\\Users\\|file:\/\/)/;
  for (const rel of filesToScan) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(content.match(localPathRe), null, `Unexpected local path in ${rel}`);
  }
});

test('README.md, PROMPT.md, package.json, and LICENSE stay aligned with chatwrap repo contract', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'chatwrap');
  assert.equal(pkg.license, 'MIT');
  assert.ok(fs.existsSync(path.join(ROOT, 'LICENSE')), 'MIT LICENSE file must exist');

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const prompt = fs.readFileSync(path.join(ROOT, 'PROMPT.md'), 'utf8');
  const expectedRefs = [
    'Clone https://github.com/chunbucket/chatwrap',
    'cloud-backed',
    'Option A',
    'Option B',
    'README.md',
    'SCHEMA.md',
    'index.html',
    'loading.html',
    'serve.mjs',
    'js/wrapped.js',
    'js/map-gestures.js',
    'scripts/select-chat.py',
    'scripts/extract-chat.py',
    'scratch/chat-selection.json',
    'scratch/build-status.json',
    'scratch/extraction-report.json',
    'browser_open_failed',
    '--from-selection',
    'scripts/extract-gps.swift',
    'scripts/validate-data.mjs',
    'WRAPPED_DENYLIST_FILE',
    'Selected Month',
    'Year to Date',
    'Area Photo Tray',
    '0.1°',
    'npm run validate',
    'npm start',
  ];
  for (const [docName, content] of [['README.md', readme], ['PROMPT.md', prompt]]) {
    assert.equal(content.includes('<YOUR_PUBLIC_GITHUB_REPO_URL>'), false, `${docName} must not contain placeholder repo URL`);
    assert.equal(/provisional|not created yet/i.test(content), false, `${docName} must not contain leftover provisional URL wording`);
    assert.equal(content.includes('100% local'), false, `${docName} must not overclaim 100% local when cloud-backed agents may transmit context`);
    for (const ref of expectedRefs) {
      assert.ok(content.includes(ref), `${docName} missing aligned reference: ${ref}`);
    }
  }
  assert.equal(pkg.description.includes('100% local'), false, 'package.json description must not overclaim 100% local');

  // Verify the copyable fenced prompt block in README.md and PROMPT.md stay byte-identical
  const extractPromptBlock = (doc) => {
    const m = doc.match(/```text\n([\s\S]*?)\n```/);
    assert.ok(m, 'Missing ```text prompt block');
    return m[1];
  };
  assert.equal(extractPromptBlock(readme), extractPromptBlock(prompt), 'README.md and PROMPT.md prompt blocks must stay identical');
  for (const rel of ['loading.html', 'serve.mjs', 'scripts/select-chat.py', 'scripts/extract-chat.py', 'scripts/list-chats.py', 'scripts/extract-gps.swift', 'scripts/validate-data.mjs', 'SCHEMA.md', 'LICENSE']) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Referenced path missing: ${rel}`);
  }
});

test('validator rejects fine GPS, local paths, mock PII/tokens, and optional external denylist matches', () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'wrapped-contract-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/land.geojson'), path.join(tmpDir, 'data/land.geojson'));
    const wd = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/wrapped-data.json'), 'utf8'));
    const vd = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/vault-data.json'), 'utf8'));
    wd.photos[0].lat = 37.78411;
    wd.photos[0].lon = -122.40174;
    wd.landmarks[0].subtitle = 'Synthetic leak check mentioning SYNTHETIC_CODENAME_ALPHA from /Users/example/private';
    vd.links[0].note = 'synthetic mock 555-019-2834 and token=mocktokenvalue9999';
    fs.writeFileSync(path.join(tmpDir, 'data/wrapped-data.json'), JSON.stringify(wd));
    fs.writeFileSync(path.join(tmpDir, 'data/vault-data.json'), JSON.stringify(vd));

    const denyFile = path.join(tmpDir, 'external-denylist.txt');
    fs.writeFileSync(denyFile, '# Synthetic external denylist fixture\nSYNTHETIC_CODENAME_ALPHA\n');

    const res = validateWrappedBundle(tmpDir, { denylistFile: denyFile });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some(e => e.includes('finer-than-0.1-deg')), 'Should flag fine GPS');
    assert.ok(res.errors.some(e => e.includes('phone-number-like')), 'Should flag phone numbers');
    assert.ok(res.errors.some(e => e.includes('secret/token')), 'Should flag secret/token patterns');
    assert.ok(res.errors.some(e => e.includes('local filesystem path')), 'Should flag local paths');
    assert.ok(res.errors.some(e => e.includes('WRAPPED_DENYLIST_FILE')), 'Should flag external denylist terms');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
