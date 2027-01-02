#!/usr/bin/env node
/**
 * Zero-dependency CLI for managing the local ~/Merlin/ OS directory & apps.
 *
 * Usage:
 *   node scripts/merlin-ctl.mjs status
 *   node scripts/merlin-ctl.mjs init [--host-dir <dir>] [--port 4740] [--os-repo <url>]
 *   node scripts/merlin-ctl.mjs update-os [--check-only] [--stash] [--host-dir <dir>]
 *   node scripts/merlin-ctl.mjs register <app-dir> [--host] [--port 4740]
 *   node scripts/merlin-ctl.mjs sync-and-register <app-dir> [--stash]
 *   node scripts/merlin-ctl.mjs list
 *   node scripts/merlin-ctl.mjs scaffold <app-id> [--name "App Name"] [--subtitle "..."]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ensureMerlinHome,
  getPublicOsStatus,
  registerApp,
  scaffoldApp,
  updateMerlinOs,
} from './merlin-os.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { cmd: pos[0] || 'status', args: pos.slice(1), flags };
}

const { cmd, args, flags } = parseArgs(process.argv.slice(2));
const merlinHome = typeof flags.home === 'string' ? flags.home : undefined;

if (cmd === 'status' || cmd === 'list') {
  const status = getPublicOsStatus({ merlinHome, hostAppDir: ROOT });
  process.stdout.write(JSON.stringify(status, null, 2) + '\n');
  process.exit(0);
}

if (cmd === 'init') {
  const hostDir = typeof flags['host-dir'] === 'string' ? path.resolve(flags['host-dir']) : ROOT;
  const port = flags.port ? Number(flags.port) : 4740;
  ensureMerlinHome(merlinHome);
  const res = registerApp(hostDir, { merlinHome, port, isHost: true });
  process.stdout.write(JSON.stringify({ ok: res.ok, os: getPublicOsStatus({ merlinHome, hostAppDir: hostDir }).os }) + '\n');
  process.exit(res.ok ? 0 : 1);
}

if (cmd === 'update-os') {
  const hostDir = typeof flags['host-dir'] === 'string' ? path.resolve(flags['host-dir']) : undefined;
  const result = updateMerlinOs({
    merlinHome,
    hostDir,
    branch: typeof flags.branch === 'string' ? flags.branch : undefined,
    remote: typeof flags.remote === 'string' ? flags.remote : 'origin',
    checkOnly: Boolean(flags['check-only']),
    stash: Boolean(flags.stash),
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  process.exit(result.ok || result.status === 'dirty_worktree' || result.status === 'fetch_failed' ? 0 : 1);
}

if (cmd === 'register') {
  const targetDir = args[0] ? path.resolve(args[0]) : ROOT;
  const isHost = Boolean(flags.host);
  const port = flags.port ? Number(flags.port) : undefined;
  const res = registerApp(targetDir, { merlinHome, port, isHost });
  process.stdout.write(JSON.stringify({ ok: res.ok, id: res.id || '', error: res.error || '' }) + '\n');
  process.exit(res.ok ? 0 : 1);
}

if (cmd === 'sync-and-register') {
  const targetDir = args[0] ? path.resolve(args[0]) : ROOT;
  const osUpdate = updateMerlinOs({
    merlinHome,
    hostDir: typeof flags['host-dir'] === 'string' ? path.resolve(flags['host-dir']) : undefined,
    branch: typeof flags.branch === 'string' ? flags.branch : undefined,
    remote: typeof flags.remote === 'string' ? flags.remote : 'origin',
    stash: Boolean(flags.stash),
  });
  const reg = registerApp(targetDir, { merlinHome });
  process.stdout.write(JSON.stringify({
    ok: reg.ok,
    id: reg.id || '',
    error: reg.error || '',
    osUpdate,
  }, null, 2) + '\n');
  process.exit(reg.ok ? 0 : 1);
}

if (cmd === 'scaffold') {
  const id = args[0];
  if (!id) {
    process.stderr.write('Usage: node scripts/merlin-ctl.mjs scaffold <app-id> [--name "..."] [--subtitle "..."]\n');
    process.exit(1);
  }
  const res = scaffoldApp(id, {
    merlinHome,
    name: typeof flags.name === 'string' ? flags.name : undefined,
    subtitle: typeof flags.subtitle === 'string' ? flags.subtitle : undefined,
  });
  process.stdout.write(JSON.stringify({ ok: res.ok, id: res.id || '', error: res.error || '' }) + '\n');
  process.exit(res.ok ? 0 : 1);
}

process.stderr.write(`Unknown command: ${cmd}\n`);
process.exit(1);
