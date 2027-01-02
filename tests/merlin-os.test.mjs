import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  discoverApps,
  ensureMerlinHome,
  getPublicOsStatus,
  registerApp,
  resolveAppAsset,
  scaffoldApp,
  updateMerlinOs,
} from '../scripts/merlin-os.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempMerlin() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'merlin-os-test-'));
}

test('ensureMerlinHome initializes canonical apps/, vault/, shared/, and os.json', () => {
  const merlinHome = makeTempMerlin();
  try {
    const env = ensureMerlinHome(merlinHome);
    assert.ok(fs.existsSync(env.appsDir));
    assert.ok(fs.existsSync(env.vaultDir));
    assert.ok(fs.existsSync(env.sharedDir));
    assert.ok(fs.existsSync(env.osFile));
    const parsed = JSON.parse(fs.readFileSync(env.osFile, 'utf8'));
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.port, 4740);
  } finally {
    fs.rmSync(merlinHome, { recursive: true, force: true });
  }
});

test('registerApp, scaffoldApp, and discoverApps coexist cleanly and never leak absolute paths', () => {
  const merlinHome = makeTempMerlin();
  try {
    const hostReg = registerApp(ROOT, { merlinHome, port: 4740, isHost: true });
    assert.equal(hostReg.ok, true);
    assert.equal(hostReg.id, 'chatwrap');

    const scaf = scaffoldApp('rabbithole', {
      merlinHome,
      name: 'RabbitHole',
      subtitle: '1999 Encarta Browser Spiral Explorer',
    });
    assert.equal(scaf.ok, true);
    assert.equal(scaf.id, 'rabbithole');
    assert.ok(fs.existsSync(path.join(merlinHome, 'apps', 'rabbithole', 'manifest.json')));
    assert.ok(fs.existsSync(path.join(merlinHome, 'vault', 'rabbithole')));

    // Also drop an unregistered folder directly into ~/Merlin/apps/ to verify auto-discovery
    const dropDir = path.join(merlinHome, 'apps', 'crate-dig');
    fs.mkdirSync(dropDir, { recursive: true });
    fs.writeFileSync(path.join(dropDir, 'index.html'), '<h1>Crate Dig</h1>', 'utf8');

    const status = getPublicOsStatus({ merlinHome, hostAppDir: ROOT });
    assert.equal(status.ok, true);
    const ids = status.apps.map(a => a.id);
    assert.deepEqual(ids, ['chatwrap', 'crate-dig', 'rabbithole']);
    assert.equal(status.apps[0].isHost, true);
    assert.equal(status.apps[2].entryUrl, '/apps/rabbithole/index.html');

    // Public payload must never leak local absolute paths
    const serialized = JSON.stringify(status);
    assert.equal(serialized.includes(merlinHome), false, 'Public OS status must not expose raw merlinHome path');
    assert.equal(serialized.includes(ROOT), false, 'Public OS status must not expose raw ROOT path');
  } finally {
    fs.rmSync(merlinHome, { recursive: true, force: true });
  }
});

test('resolveAppAsset serves app files and blocks traversal and sensitive paths', () => {
  const merlinHome = makeTempMerlin();
  try {
    scaffoldApp('brain-dump', { merlinHome, name: 'Brain Dump' });
    const appDir = path.join(merlinHome, 'apps', 'brain-dump');
    fs.mkdirSync(path.join(appDir, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'scratch', 'secret.json'), '{"secret":true}');
    fs.writeFileSync(path.join(appDir, '.env'), 'SECRET=1');

    const ok = resolveAppAsset('brain-dump', 'index.html', { merlinHome, hostAppDir: ROOT });
    assert.ok(ok && ok.filePath && ok.filePath.endsWith('index.html'));

    const blockedScratch = resolveAppAsset('brain-dump', 'scratch/secret.json', { merlinHome, hostAppDir: ROOT });
    assert.equal(blockedScratch?.forbidden, true);

    const blockedEnv = resolveAppAsset('brain-dump', '.env', { merlinHome, hostAppDir: ROOT });
    assert.equal(blockedEnv?.forbidden, true);

    const blockedDotDot = resolveAppAsset('brain-dump', '../../os.json', { merlinHome, hostAppDir: ROOT });
    assert.equal(blockedDotDot?.forbidden, true);

    const { apps } = discoverApps({ merlinHome, hostAppDir: ROOT });
    assert.ok(apps.some(a => a.id === 'brain-dump'));
  } finally {
    fs.rmSync(merlinHome, { recursive: true, force: true });
  }
});

test('merlin-ctl.mjs CLI initializes, scaffolds, and reports status cleanly', () => {
  const merlinHome = makeTempMerlin();
  try {
    const ctl = path.join(ROOT, 'scripts', 'merlin-ctl.mjs');
    const initOut = JSON.parse(execFileSync('node', [ctl, 'init', '--home', merlinHome, '--host-dir', ROOT], { encoding: 'utf8' }));
    assert.equal(initOut.ok, true);

    const scafOut = JSON.parse(execFileSync('node', [ctl, 'scaffold', 'rolodex', '--home', merlinHome, '--name', 'Rolodex'], { encoding: 'utf8' }));
    assert.equal(scafOut.ok, true);
    assert.equal(scafOut.id, 'rolodex');

    const statusOut = JSON.parse(execFileSync('node', [ctl, 'status', '--home', merlinHome], { encoding: 'utf8' }));
    assert.equal(statusOut.ok, true);
    assert.ok(statusOut.apps.some(a => a.id === 'chatwrap'));
    assert.ok(statusOut.apps.some(a => a.id === 'rolodex'));
  } finally {
    fs.rmSync(merlinHome, { recursive: true, force: true });
  }
});

test('updateMerlinOs & sync-and-register pull upstream OS UX updates safely without clobbering dirty edits', () => {
  const tmpBase = makeTempMerlin();
  try {
    const bareRepo = path.join(tmpBase, 'remote.git');
    const authorRepo = path.join(tmpBase, 'author');
    const hostRepo = path.join(tmpBase, 'host');
    const merlinHome = path.join(tmpBase, 'Merlin');
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.org',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.org',
    };
    const git = (cwd, args) => execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe' });

    fs.mkdirSync(bareRepo, { recursive: true });
    git(bareRepo, ['init', '--bare', '--initial-branch=main']);

    // Author pushes v1 of Merlin OS
    fs.mkdirSync(path.join(authorRepo, 'styles'), { recursive: true });
    git(authorRepo, ['init', '--initial-branch=main']);
    fs.writeFileSync(path.join(authorRepo, 'index.html'), '<h1>v1</h1>');
    fs.writeFileSync(path.join(authorRepo, 'manifest.json'), JSON.stringify({ id: 'chatwrap', name: 'Chatwrap', entry: 'index.html' }));
    fs.writeFileSync(path.join(authorRepo, 'styles', 'os-shell.css'), '/* v1 */');
    git(authorRepo, ['add', '.']);
    git(authorRepo, ['commit', '-m', 'Initial Merlin OS v1']);
    git(authorRepo, ['remote', 'add', 'origin', bareRepo]);
    git(authorRepo, ['push', '-u', 'origin', 'main']);

    // User clones v1 and registers it
    git(tmpBase, ['clone', bareRepo, hostRepo]);
    registerApp(hostRepo, { merlinHome, port: 4740, isHost: true });

    // Up to date check
    const upToDate = updateMerlinOs({ merlinHome, hostDir: hostRepo });
    assert.equal(upToDate.ok, true);
    assert.equal(upToDate.status, 'up_to_date');

    // Author pushes a higher-level UX vibe update (styles/os-shell.css)
    fs.writeFileSync(path.join(authorRepo, 'styles', 'os-shell.css'), '/* v2 vibe upgrade */');
    git(authorRepo, ['add', 'styles/os-shell.css']);
    git(authorRepo, ['commit', '-m', 'Upgrade Merlin OS vibe']);
    git(authorRepo, ['push', 'origin', 'main']);

    // If user has unsaved tracked edits, updater refuses to clobber
    fs.writeFileSync(path.join(hostRepo, 'index.html'), '<h1>local edit</h1>');
    const blocked = updateMerlinOs({ merlinHome, hostDir: hostRepo });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 'dirty_worktree');
    assert.ok(blocked.incomingUxFiles.includes('styles/os-shell.css'));

    // Revert local edit, then run sync-and-register for a new sequel app
    git(hostRepo, ['checkout', '--', 'index.html']);
    const sequelDir = path.join(merlinHome, 'apps', 'simdev');
    fs.mkdirSync(sequelDir, { recursive: true });
    fs.writeFileSync(path.join(sequelDir, 'index.html'), '<h1>SimDev</h1>');
    fs.writeFileSync(path.join(sequelDir, 'manifest.json'), JSON.stringify({ id: 'simdev', name: 'SimDev', entry: 'index.html' }));

    const ctl = path.join(ROOT, 'scripts', 'merlin-ctl.mjs');
    const syncOut = JSON.parse(execFileSync('node', [ctl, 'sync-and-register', sequelDir, '--home', merlinHome], { encoding: 'utf8' }));
    assert.equal(syncOut.ok, true);
    assert.equal(syncOut.id, 'simdev');
    assert.equal(syncOut.osUpdate.ok, true);
    assert.equal(syncOut.osUpdate.status, 'updated');
    assert.equal(syncOut.osUpdate.uxUpdated, true);
    assert.ok(syncOut.osUpdate.updatedUxFiles.includes('styles/os-shell.css'));
    assert.equal(fs.readFileSync(path.join(hostRepo, 'styles', 'os-shell.css'), 'utf8'), '/* v2 vibe upgrade */');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
