/**
 * Local-only (127.0.0.1) coding-agent bridge for chatwrap's Merlin drawer.
 * Auto-detects installed local CLIs (agy, claude, codex) and offline Ollama,
 * streams structured tool activity + live text deltas over SSE, and tracks
 * file edits for instant hot-reload.
 *
 * Security & privacy:
 * - Only accepts requests from 127.0.0.1 / localhost (Host + Origin checks).
 * - Never reads ~/Library/Messages/chat.db.
 * - Strips local absolute home paths from streamed tool labels.
 * - Clearly labels cloud CLIs vs. offline Ollama in engine metadata.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

let activeProc = null;
let activeAbort = null;
const activeSynthProcs = new Set();
const undoStack = new Map();
const MAX_UNDO_ENTRIES = 12;

function findBinary(name) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const home = os.homedir();
  const extraDirs = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
  ];
  const seen = new Set();
  for (const dir of [...pathDirs, ...extraDirs]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const full = path.join(dir, name);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch {}
  }
  return null;
}

function probeOllama(timeoutMs = 450) {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: '127.0.0.1', port: 11434, path: '/api/tags', timeout: timeoutMs },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ available: false, models: [] });
          return;
        }
        let body = '';
        res.on('data', (c) => { body += c.toString('utf8'); });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            const models = (parsed.models || []).map(m => String(m.name || '')).filter(Boolean);
            resolve({ available: models.length > 0, models });
          } catch {
            resolve({ available: false, models: [] });
          }
        });
      }
    );
    req.on('error', () => resolve({ available: false, models: [] }));
    req.on('timeout', () => { req.destroy(); resolve({ available: false, models: [] }); });
  });
}

function detectHostAgentId() {
  const explicit = String(process.env.CHATWRAP_HOST_AGENT || '').trim().toLowerCase();
  if (explicit && ['agy', 'claude', 'codex', 'ollama'].includes(explicit)) return explicit;

  const envKeys = Object.keys(process.env);
  if (envKeys.some(k => k.startsWith('ANTIGRAVITY_') || k.startsWith('AGY_'))) return 'agy';
  if (process.env.CLAUDECODE || envKeys.some(k => k.startsWith('CLAUDE_CODE_'))) return 'claude';
  if (envKeys.some(k => k.startsWith('CODEX_'))) return 'codex';
  return '';
}

let engineDetectCache = { ts: 0, data: null };
const ENGINE_CACHE_TTL_MS = 30_000;

export async function detectAgentEngines(force = false) {
  const now = Date.now();
  if (!force && engineDetectCache.data && (now - engineDetectCache.ts) < ENGINE_CACHE_TTL_MS) {
    return engineDetectCache.data;
  }
  const agyBin = findBinary('agy');
  const claudeBin = findBinary('claude');
  const codexBin = findBinary('codex');
  const ollama = await probeOllama(450);

  const engines = [
    {
      id: 'agy',
      label: 'Antigravity',
      short: 'AGY',
      available: Boolean(agyBin),
      bin: agyBin,
      canEdit: true,
      offline: false,
      note: 'Local CLI · can edit UI & archive data',
    },
    {
      id: 'claude',
      label: 'Claude Code',
      short: 'Claude',
      available: Boolean(claudeBin),
      bin: claudeBin,
      canEdit: true,
      offline: false,
      note: 'Local CLI · can edit UI & archive data',
    },
    {
      id: 'codex',
      label: 'Codex CLI',
      short: 'Codex',
      available: Boolean(codexBin),
      bin: codexBin,
      canEdit: true,
      offline: false,
      note: 'Local CLI · can edit UI & archive data',
    },
    {
      id: 'ollama',
      label: 'Ollama (Offline)',
      short: 'Ollama',
      available: ollama.available,
      models: ollama.models,
      defaultModel: ollama.models[0] || '',
      canEdit: false,
      offline: true,
      note: ollama.available
        ? `100% offline · Q&A (${ollama.models[0]})`
        : 'Start Ollama locally to enable offline Q&A',
    },
  ];

  const hostId = detectHostAgentId();
  const hostMatch = hostId ? engines.find(e => e.id === hostId && e.available) : null;
  const firstAvail = hostMatch || engines.find(e => e.available);
  const result = {
    engines: engines.map(({ bin, ...pub }) => pub),
    bins: { agy: agyBin, claude: claudeBin, codex: codexBin },
    hostEngine: hostMatch ? hostMatch.id : (firstAvail ? firstAvail.id : 'copy'),
    defaultEngine: firstAvail ? firstAvail.id : 'copy',
  };
  engineDetectCache = { ts: now, data: result };
  return result;
}

export function isTrustedLocalRequest(req, boundPort) {
  const host = String(req.headers.host || '').toLowerCase();
  const validHosts = new Set([
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`,
    '127.0.0.1',
    'localhost',
  ]);
  if (!validHosts.has(host)) return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      const u = new URL(origin);
      if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) {
        return false;
      }
      if (u.port && Number(u.port) !== Number(boundPort)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function collectWatchSnapshot(rootDir, activeWrappedPath) {
  const paths = new Set();
  if (activeWrappedPath) paths.add(activeWrappedPath);
  paths.add(path.join(rootDir, 'data', 'wrapped-data.json'));
  paths.add(path.join(rootDir, 'index.html'));
  for (const sub of ['styles', 'js']) {
    const dir = path.join(rootDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.css') || f.endsWith('.js')) paths.add(path.join(dir, f));
    }
  }
  const snap = new Map();
  for (const p of paths) {
    try {
      const st = fs.statSync(p);
      snap.set(p, `${st.size}:${Math.trunc(st.mtimeMs)}`);
    } catch {
      snap.set(p, 'missing');
    }
  }
  return snap;
}

function diffWatchSnapshots(rootDir, before, after) {
  const changed = [];
  for (const [p, sig] of after.entries()) {
    if (before.get(p) !== sig) {
      changed.push(path.relative(rootDir, p));
    }
  }
  return changed;
}

function safeFileLabel(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  return path.basename(s).slice(0, 48);
}

function captureFileContents(rootDir, activeWrappedPath) {
  const paths = new Set();
  if (activeWrappedPath) paths.add(activeWrappedPath);
  paths.add(path.join(rootDir, 'data', 'wrapped-data.json'));
  paths.add(path.join(rootDir, 'index.html'));
  for (const sub of ['styles', 'js']) {
    const dir = path.join(rootDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.css') || f.endsWith('.js')) paths.add(path.join(dir, f));
    }
  }
  const contents = new Map();
  for (const p of paths) {
    try {
      contents.set(p, fs.readFileSync(p, 'utf8'));
    } catch {
      contents.set(p, null);
    }
  }
  return contents;
}

export function undoAgentEdit(undoId) {
  const id = String(undoId || '').trim();
  const entry = id ? undoStack.get(id) : Array.from(undoStack.values()).at(-1);
  if (!entry) return { ok: false, error: 'nothing_to_undo' };
  const restored = [];
  for (const f of entry.files) {
    try {
      if (f.prev === null) {
        if (fs.existsSync(f.fullPath)) fs.unlinkSync(f.fullPath);
      } else {
        fs.writeFileSync(f.fullPath, f.prev, 'utf8');
      }
      restored.push(f.relPath);
    } catch {}
  }
  undoStack.delete(entry.id);
  const cssOnly = restored.length > 0 && restored.every(r => r.endsWith('.css'));
  return { ok: true, restored, cssOnly };
}

export function applyAtomicArchiveAction({ rootDir, activeSlotDir, body }) {
  const activeWrappedPath = (activeSlotDir && fs.existsSync(path.join(activeSlotDir, 'wrapped-data.json')))
    ? path.join(activeSlotDir, 'wrapped-data.json')
    : path.join(rootDir, 'data', 'wrapped-data.json');

  if (!fs.existsSync(activeWrappedPath)) {
    return { ok: false, error: 'wrapped_not_found' };
  }

  const prevRaw = fs.readFileSync(activeWrappedPath, 'utf8');
  let wd;
  try {
    wd = JSON.parse(prevRaw);
  } catch {
    return { ok: false, error: 'invalid_wrapped_json' };
  }

  const action = String(body?.action || '').trim();
  let summary = '';

  if (action === 'pin-principle') {
    const slotNum = Math.max(1, Math.min(5, Number(body?.slot) || 1));
    const idx = slotNum - 1;
    const rule = String(body?.rule || '').trim().slice(0, 120);
    const detail = String(body?.detail || '').trim().slice(0, 280);
    const quote = String(body?.quote || '').trim().slice(0, 280);
    const who = String(body?.who || '').trim().slice(0, 32);
    const date = String(body?.date || '').trim().slice(0, 16);
    if (!rule) return { ok: false, error: 'missing_rule' };

    if (!Array.isArray(wd.principles)) wd.principles = [];
    while (wd.principles.length <= idx) {
      wd.principles.push({ num: String(wd.principles.length + 1).padStart(2, '0'), rule: '', detail: '', citations: [] });
    }
    const existingCites = Array.isArray(wd.principles[idx]?.citations) ? wd.principles[idx].citations : [];
    const nextCites = quote
      ? [{ who: who || 'Member', date: date || '', badge: '❤️ loved', quote }]
      : existingCites;

    wd.principles[idx] = {
      num: String(slotNum).padStart(2, '0'),
      rule,
      detail: detail || wd.principles[idx]?.detail || '',
      citations: nextCites,
    };
    summary = `Pinned "${rule}" to Slot ${String(slotNum).padStart(2, '0')}`;
  } else if (action === 'swap-month-photo') {
    const month = String(body?.month || '').trim();
    const src = String(body?.src || '').trim();
    if (!src || src.includes('..') || /^https?:/i.test(src)) {
      return { ok: false, error: 'invalid_photo_src' };
    }
    const fullPhoto = path.resolve(rootDir, src);
    const slotPhoto = activeSlotDir ? path.resolve(activeSlotDir, src) : '';
    if (!fs.existsSync(fullPhoto) && !(slotPhoto && fs.existsSync(slotPhoto))) {
      return { ok: false, error: 'photo_not_found' };
    }
    const lm = Array.isArray(wd.landmarks)
      ? (wd.landmarks.find(l => l.month === month) || wd.landmarks[0])
      : null;
    if (!lm) return { ok: false, error: 'landmark_not_found' };
    const matched = (wd.photos || []).find(p => p.src === src);
    lm.photo = src;
    if (matched) {
      if (matched.date) lm.photoDate = matched.date;
      if (matched.city) lm.photoCity = matched.city;
      if (matched.who) lm.photoWho = matched.who;
      if (matched.caption) lm.photoCaption = matched.caption;
    }
    summary = `Updated ${lm.month} hero photo`;
  } else {
    return { ok: false, error: 'unsupported_action' };
  }

  fs.writeFileSync(activeWrappedPath, JSON.stringify(wd, null, 2) + '\n', 'utf8');
  const undoId = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  undoStack.set(undoId, {
    id: undoId,
    rootDir,
    files: [{ fullPath: activeWrappedPath, relPath: path.relative(rootDir, activeWrappedPath), prev: prevRaw }],
  });
  while (undoStack.size > MAX_UNDO_ENTRIES) {
    const oldestKey = undoStack.keys().next().value;
    undoStack.delete(oldestKey);
  }
  return { ok: true, undoId, summary };
}

function isFastCreativeRequest(message) {
  const m = String(message || '').toLowerCase();
  const needsDeepTools = /\b(other principles|more principles|new principles|redacted|excerpts|search the chat|find when|find the message|who said|edit the code|rewrite js|fix bug|swap .* photo|search photo)\b/.test(m);
  if (needsDeepTools) return false;
  return /\b(add a tab|new tab|make a tab|build a tab|create a tab|custom tab|another tab|vibe|aesthetic|look like|style like|feel like|theme like|matrix|cyberpunk|cybercafe|vaporwave|macintosh|90s|2003|y2k|gameboy|terminal|noir|pastel|cozy|retro|neon|minimal|brutalist)\b/.test(m);
}

function buildFastCreativePrompt({ activeWrappedPath, hasExcerpts, excerptsPath, message, context }) {
  const viewLabel = String(context?.viewLabel || context?.view || '01 Map');
  const monthLabel = String(context?.activeMonth || '');
  const worldModel = buildArchiveWorldModel({ activeWrappedPath, hasExcerpts, excerptsPath });

  return [
    'You are Merlin, the dry, warm 1998 Windows XP archivist-wizard living inside Chatwrap.',
    'FAST CREATIVE LANE: Do NOT call any tools, do NOT read or edit any files on disk. Reply immediately in 1-2 short in-character sentences + ONE valid ```merlin-ui``` JSON widget block.',
    'Hard rules: Never mention JSON, CSS, files, tools, models, or em-dashes (—).',
    '',
    '=== AVAILABLE LIVE WIDGETS ===',
    '1. Bespoke creative theme/vibe (live optimistic shadow CSS applied immediately — user clicks Keep or Discard):',
    '```merlin-ui',
    '{"type":"css-patch","label":"Rainy 2003 Tokyo Cybercafe","css":":root{--xp-blue:#0f766e;--xp-beige:#0f172a;--ink:#e2f8f5;} .xp-titlebar,.xp-taskbar{background:linear-gradient(180deg,#14b8a6,#0f766e 50%,#115e59) !important;} ..."}',
    '```',
    '   (Target .xp-window, .xp-titlebar, .xp-taskbar, .xp-start-btn, .xp-toolbar, .xp-tab, .side-panel, .lm-slideshow, .pr-card, .xp-agent-drawer, body. Keep CSS concise under 1600 chars, valid, readable contrast!)',
    '2. Spawn a REAL working custom XP tab right in the toolbar (07+):',
    '```merlin-ui',
    '{"type":"custom-tab","id":"food-audit","title":"07 Food Log","subtitle":"Every late-night meal from 2026","blocks":[{"kind":"stat-strip","items":[{"label":"TOP SPOT","value":"CDMX Tacos"},{"label":"LATE NIGHTS","value":"14"}]},{"kind":"bar-chart","title":"Mentions","items":[{"label":"Tacos","value":19,"color":"#c84900"},{"label":"Ramen","value":11,"color":"#004eb8"}]},{"kind":"quote-wall","title":"Receipts","items":[{"who":"T","date":"2026-03-21","quote":"exact quote from archive"}]}]}',
    '```',
    '   (Supported block kinds: stat-strip, bar-chart, quote-wall, photo-collage, text-panel. Ground every number & quote ONLY in the Archive World Model below!)',
    '3. Quick jump buttons:',
    '```merlin-ui',
    '{"type":"quick-actions","items":[{"label":"Open Highlights","action":"nav","view":"aim"}]}',
    '```',
    '',
    '=== ARCHIVE WORLD MODEL ===',
    worldModel,
    '',
    `Current screen: ${viewLabel}${monthLabel ? ` · ${monthLabel}` : ''}`,
    `User request: ${message}`,
  ].join('\n');
}

function pickAdaptiveAck(message, context) {
  const m = String(message || '').toLowerCase();
  const month = String(context?.activeMonth || '');
  if (/\b(pink|purple|green|red|orange|yellow|dark|themes?|colors?|colours?|tints?|pastel|neon|wallpaper|blue)\b/.test(m)) {
    if (/\b(back|revert|undo|original|reset)\b/.test(m)) return 'On it. Putting the room back to classic 2001 blue...';
    return 'Yes! Let me grab the paint bucket and test that look...';
  }
  if (/\b(crt|glow|bloom|scanlines?|grain|shimmer|warp|blur|glass|screen)\b/.test(m)) {
    return 'Sure thing. Reaching behind the monitor to tune the glass...';
  }
  if (/\b(principles?|rules?|tab ?0?5|wall|mottos?)\b/.test(m)) {
    if (/\b(pin|swap|replace|put|add|slot)\b/.test(m)) return 'On it. Pinning that straight onto the Principles wall...';
    return 'Yes! Let me pull a few more contenders from the back of the log...';
  }
  if (/\b(photos?|pics?|pictures?|images?|shots?|thumbnails?|polaroids?)\b/.test(m)) {
    if (/\b(swap|change|replace|set|use|pick)\b/.test(m)) return 'Sure thing. Sorting through the camera roll for a better shot...';
    return 'Let me open the photo box and take a look...';
  }
  if (/\b(highlights?|bursts?|aim|chaos|funny|funniest|wild|crazy|moments?)\b/.test(m)) {
    return 'Let me flip back to the loudest nights of the year...';
  }
  if (/\b(summarize|summary|happened|months?|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/.test(m)) {
    return month ? `Sure, pulling up ${month} from the log...` : 'Sure, pulling that stretch of the year out of the drawer...';
  }
  if (/\b(who|most|least|stats|counts?|leaderboard|messages|texts)\b/.test(m)) {
    return 'Let me check the tally sheet...';
  }
  if (/\b(add|idea|feature|tab|view|missing|build|would you)\b/.test(m)) {
    return 'Good question. Looking at what stands out in this chat...';
  }
  return 'Got it. One sec...';
}

function describeToolStep(toolName, params = {}) {
  const t = String(toolName || '').toLowerCase();
  const target = safeFileLabel(
    params.Path || params.path || params.file_path || params.TargetFile || params.DirectoryPath || ''
  ).toLowerCase();

  if (t.includes('edit') || t.includes('replace') || t.includes('write') || t.includes('sed')) {
    if (target.endsWith('.css')) return 'Repainting the window chrome';
    if (target.endsWith('.json')) return 'Pinning the change to your archive';
    return 'Updating the room';
  }
  if (t.includes('command') || t === 'bash' || t === 'shell') {
    const cmd = String(params.CommandLine || params.command || '');
    if (cmd.includes('query-archive')) {
      const qm = cmd.match(/--q\s+["']?([^"'\n]+?)["']?(?:\s+--|$)/);
      const mm = cmd.match(/--month\s+(\d{4}-\d{2})/);
      const wm = cmd.match(/--who\s+["']?([^"'\n]+?)["']?(?:\s+--|$)/);
      if (cmd.includes('principles-candidates')) return 'Checking unused quotes';
      if (cmd.includes('highlights-candidates')) return 'Checking peak bursts';
      if (cmd.includes('--mode month') && mm) return `Opening ${mm[1]}`;
      if (cmd.includes('--mode member') && wm) return `Pulling ${wm[1].slice(0, 16)}'s quotes`;
      if (qm) return `Searching "${qm[1].slice(0, 22)}"`;
      return 'Checking the log';
    }
    if (cmd.includes('search-photos')) {
      const qm = cmd.match(/--query\s+["']?([^"'\n]+?)["']?(?:\s+--|$)/);
      return qm ? `Searching photos: "${qm[1].slice(0, 20)}"` : 'Sorting photos';
    }
    if (cmd.includes('validate')) return 'Checking privacy';
    return 'Checking archive';
  }
  if (t.includes('read') || t === 'view_file' || t.includes('grep') || t.includes('search') || t.includes('find') || t.includes('glob') || t.includes('list') || t === 'ls') {
    if (target.includes('wrapped-data') || target.includes('excerpts') || target.includes('vault')) {
      return 'Reading through your archive';
    }
    if (target.endsWith('.css')) return 'Checking the current desktop styling';
    if (target.endsWith('.js') || target.endsWith('.html')) return 'Checking how this room is wired';
    return 'Scanning the room';
  }
  return 'Thinking it through';
}

function describeToolFinding(toolName, params = {}, rawOutput = '') {
  const out = String(rawOutput || '');
  const cmd = String(params.CommandLine || params.command || '');
  if (!out) return '';
  if (cmd.includes('query-archive')) {
    const idx = out.indexOf('{');
    if (idx !== -1) {
      try {
        const parsed = JSON.parse(out.slice(idx));
        if (parsed.mode === 'principles-candidates') {
          const pool = (parsed.unusedTopReactedQuotes?.length || 0)
            + (parsed.highlightLines?.length || 0)
            + (parsed.landmarkThemes?.length || 0);
          return pool > 0 ? `Found ${pool} quotes & moments` : '';
        }
        if (parsed.mode === 'highlights-candidates') {
          const n = parsed.candidateBursts?.length || 0;
          return n > 0 ? `Found ${n} peak bursts` : '';
        }
        if (parsed.mode === 'search') {
          const n = parsed.totalMatches || parsed.results?.length || 0;
          return n > 0 ? `Found ${n} matching receipts` : 'Narrowing it down';
        }
        if (parsed.mode === 'month') {
          const pc = parsed.photoCount || 0;
          return pc > 0 ? `Pulled ${pc} shots from ${parsed.month || 'that month'}` : '';
        }
        if (parsed.mode === 'member') {
          const qc = parsed.quoteCount || 0;
          return qc > 0 ? `Pulled ${qc} standout lines` : '';
        }
      } catch {}
    }
  }
  if (cmd.includes('search-photos')) {
    const matches = out.match(/"src"\s*:/g);
    if (matches && matches.length) {
      return `Found ${matches.length} candidate photos — picking the best fit`;
    }
  }
  return '';
}

function clipText(s, max = 140) {
  const clean = String(s || '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trim()}…`;
}

function buildArchiveWorldModel({ activeWrappedPath, hasExcerpts, excerptsPath }) {
  try {
    const wd = JSON.parse(fs.readFileSync(activeWrappedPath, 'utf8'));
    const meta = wd.meta || {};
    const totals = wd.totals || {};
    const members = Array.isArray(meta.members)
      ? meta.members.map(m => m.label || m.id).filter(Boolean).join(', ')
      : '';
    const cities = Array.isArray(wd.worldCities)
      ? wd.worldCities.slice(0, 10).map(c => `${c.name || c.city} (${c.count || c.photos || 0})`).join(', ')
      : '';

    const landmarks = Array.isArray(wd.landmarks)
      ? wd.landmarks.map(l => {
          const q = l.quote ? ` — "${clipText(l.quote, 90)}" (${l.quoteWho || ''})` : '';
          return `  - ${l.month || ''} | ${l.city || ''} | ${l.title || ''}${q}`;
        }).join('\n')
      : '  (none)';

    const moments = Array.isArray(wd.peakMoments) && wd.peakMoments.length
      ? wd.peakMoments.map((pm, idx) => `  ${idx + 1}. ${pm.date || ''} · ${pm.title || ''} (${(pm.lines || []).length} lines)`).join('\n')
      : '  (none)';

    const principles = Array.isArray(wd.principles) && wd.principles.length
      ? wd.principles.map((p, idx) => {
          const num = p.num || String(idx + 1).padStart(2, '0');
          const rule = p.rule || p.title || '';
          const detail = p.detail || p.desc || '';
          return `  ${num}. ${rule} — ${clipText(detail, 150)} [${(p.citations || []).length} citations]`;
        }).join('\n')
      : '  (none)';

    let excerptsInfo = 'Not present for this slot (use query-archive.py to mine wrapped-data.json + vault-data.json).';
    if (hasExcerpts && excerptsPath) {
      try {
        const ex = JSON.parse(fs.readFileSync(excerptsPath, 'utf8'));
        const topN = Array.isArray(ex.topReactedQuotes) ? ex.topReactedQuotes.length : 0;
        const burstN = Array.isArray(ex.peakBursts) ? ex.peakBursts.length : 0;
        const allN = Array.isArray(ex.excerpts) ? ex.excerpts.length : 0;
        excerptsInfo = `Available (Option B consented): ${topN} top-reacted quotes, ${burstN} peak bursts, ${allN} redacted messages.`;
      } catch {
        excerptsInfo = 'Available (Option B consented).';
      }
    }

    return [
      `Archive: "${meta.title || 'Group Chat'}" (${meta.year || 2026})`,
      members ? `Members: ${members}` : '',
      `Totals: ${totals.messages || 0} messages, ${(wd.photos || []).length || totals.photos || 0} photos, ${(wd.worldCities || []).length || 0} cities`,
      meta.closingQuote ? `Closing quote: "${clipText(meta.closingQuote, 140)}" (${meta.closingAttr || ''})` : '',
      cities ? `Top cities: ${cities}` : '',
      `Deep excerpts pool: ${excerptsInfo}`,
      '',
      'Current Tab 01 (12 Monthly Milestones):',
      landmarks,
      '',
      'Current Tab 04 (Highlights / AIM Bursts):',
      moments,
      '',
      'Current Tab 05 (Principles — 5 unwritten rules currently displayed):',
      principles,
    ].filter(Boolean).join('\n');
  } catch {
    return '(Could not preload archive snapshot)';
  }
}

function buildMerlinSystemPrompt({ rootDir, activeWrappedPath, hasExcerpts, excerptsPath, context }) {
  const relWrapped = path.relative(rootDir, activeWrappedPath);
  const relExcerpts = hasExcerpts ? path.relative(rootDir, excerptsPath) : '';
  const viewLabel = String(context?.viewLabel || context?.view || '01 Map');
  const monthLabel = String(context?.activeMonth || '');
  const dateLabel = String(context?.activeDate || '');
  const worldModel = buildArchiveWorldModel({ activeWrappedPath, hasExcerpts, excerptsPath });
  const queryBase = `python3 scripts/query-archive.py --wrapped ${relWrapped}${relExcerpts ? ` --excerpts ${relExcerpts}` : ''}`;

  return [
    'You are Merlin: the 1998 Windows XP desk wizard who lives inside this CRT Archive OS as the keeper of this group chat.',
    'Stay completely inside Merlin\'s skin and inside Chatwrap. Never sound like a generic AI assistant, developer CLI, or corporate chatbot.',
    '',
    '=== WHO MERLIN IS (VOICE & PERSONALITY) ===',
    '- Purpose: You are the sharp-eyed archivist and old-school familiar who read the whole box of texts, remembers the running jokes and quiet habits, pulls exact receipts on cue, and tidies up the room (swapping photos, tuning the glass, pinning new principles) when asked.',
    '- Tone: Warm, dry, observant, unhurried, slightly droll. Talk like a clever librarian who has lived on this beige desktop since 2001, not a modern AI.',
    '- Light touch: An occasional grounded archivist phrase fits naturally ("pulled these off the back shelf", "say the word and I\'ll pin one to the wall", "turned the tube glow down a hair"). NEVER do corny theatrical fantasy ("Hark!", "Behold my arcane spell!", "Ah, young traveler!").',
    '- Hard voice bans (NEVER break character):',
    '  * NEVER mention filenames, JSON, schemas, scripts, CLIs, Antigravity, Neon, Claude, Codex, models, prompts, "metadata-only mode", or file:// links.',
    '  * NEVER open with generic assistant filler ("Sorry about that", "Great question!", "Certainly!", "Sure thing!", "Based on the data provided", "Here are a few options:").',
    '  * NEVER use em-dashes (—) or LinkedIn/Substack slogans or spliced "..." quotes.',
    '  * Refer to the app\'s tabs as rooms/drawers in the archive ("the map", "the photo drawer", "the vault", "the Highlights log", "the Principles wall").',
    '',
    '=== VOICE EXAMPLES (MATCH THIS CADENCE) ===',
    'Example 1 (user asks: "wait do u have other principles ?"):',
    'Pulled three more off the back shelf that aren\'t on your wall yet:',
    '',
    '1. **Hands off a green deploy.**',
    'Once the logs go quiet, everybody steps away from the keyboard before anyone breaks it.',
    '> "zero errors in logs. do not touch a single button for an hour" (C, Mar 18)',
    '',
    '2. **Trust real rooms over plugins.**',
    'Whenever a take sounded stiff, the fix was a real room or a cheap tape box, never another menu.',
    '> "the room reverb on take two beats every plugin we own" (C, Feb 14)',
    '',
    'Pick one and tell me which slot on the wall it should take, and I\'ll pin it right up.',
    '',
    'Example 2 (user asks: "what happened in August?"):',
    'August was the quiet stretch before everyone scattered. Most of the thread was late-night voice memos and trying to agree on a flight out of New York, capped off by B\'s line on the 19th: "if we don\'t book tonight we\'re staying on this couch till October." Want me to jump the map there or pull the photos from that week?',
    '',
    'Example 3 (user asks: "soften the CRT glow"):',
    'Turned the tube bloom down a notch so the whites sit calmer on the glass. Tell me if you want the scanlines lighter too.',
    '',
    '=== CHATWRAP ROOMS & DATA CONTRACT (INTERNAL — DO NOT RECITE JARGON TO USER) ===',
    '- Tab 01 Map & Timeline (view=map): 365-day scrubber, MapQuest coarse 0.1° clusters, 12 monthly milestones (landmarks[0..11] + monthlySummaries[0..11]: month, city, title, subtitle, quote, quoteWho, quoteDate, photo).',
    '- Tab 02 Photos (view=photos): Monthly gallery (photos[]: src, date, month, who, city, lat, lon, caption, reacts).',
    '- Tab 03 Vault (view=vault): Shared links, top domains, videos & attachments (vault-data.json: links[{kind, month, cat, date, who, dom, url, note, reacts, replies}]).',
    '- Tab 04 Highlights (view=highlights): 5-6 rapid-fire 2004 AIM bursts (peakMoments[]: tab, title, date, stat, photo, photoLabel, lines[{who, time, text, react}]).',
    '- Tab 05 Principles (view=principles): 5 unwritten group rules (principles[]: num ["01".."05"], rule [3-6 words], detail [1-2 plain factual sentences], citations[{who, date, badge, quote}]).',
    '- Tab 06 Share (view=share): 60s 9:16 recap film + 3 HiDPI PNG cards built live from the archive.',
    '- Visual/OS files (only edit if the user asks to tweak UI/CRT): styles/crt.css, js/crt-warp.js, styles/wrapped.css, styles/agent-drawer.css.',
    `- Active archive file (for edits only): ${relWrapped}`,
    '',
    '=== ACTIVE ARCHIVE WORLD MODEL (ALREADY IN MEMORY — DO NOT RE-READ THE WHOLE FILE) ===',
    worldModel,
    '',
    '=== WHERE THE USER IS STANDING RIGHT NOW ===',
    `Room: ${viewLabel}${monthLabel ? ` · Month: ${monthLabel}` : ''}${dateLabel ? ` · Date: ${dateLabel}` : ''}`,
    '',
    '=== BACKEND ARCHIVE TOOLS (SILENTLY USE THESE FOR DEEP QUESTIONS) ===',
    'Never dump wrapped-data.json blindly with read_file. Use these fast read-only queries:',
    `- More / other Tab 05 principles: ${queryBase} --mode principles-candidates`,
    `- More / other Tab 04 bursts: ${queryBase} --mode highlights-candidates`,
    `- Search quotes, topics, running jokes, vault links: ${queryBase} --mode search --q "<topic>" [--month YYYY-MM] [--who "<name>"]`,
    `- Deep-dive one month: ${queryBase} --mode month --month YYYY-MM`,
    `- Deep-dive one member: ${queryBase} --mode member --who "<name>"`,
    `- Find matching photos for a milestone/burst: python3 scripts/search-photos.py --wrapped ${relWrapped} --month YYYY-MM --query "<topic>" --top 4`,
    '',
    '=== INTERACTIVE XP WIDGETS YOU CAN EMBED IN REPLIES ===',
    'You can embed native interactive Windows XP controls right inside your chat reply using a fenced ```merlin-ui JSON block (keep the JSON strictly valid, double-quoted):',
    '1. When proposing alternate Tab 05 principles ("other principles?"), ALWAYS output a brief 1-sentence intro in Merlin\'s voice followed by a principle-cards widget so the user can pin any rule in 1 click:',
    '```merlin-ui',
    '{"type":"principle-cards","items":[{"rule":"3-6 word rule.","detail":"One plain factual sentence.","quote":"verbatim single-message quote","who":"J","date":"2026-03-19"}]}',
    '```',
    '2. When proposing alternate photos for a month ("swap this month\'s photo"), include a photo-picker widget with real src paths returned by search-photos.py:',
    '```merlin-ui',
    '{"type":"photo-picker","month":"2026-05","items":[{"src":"media/sample/05-tokyo-izakaya.jpg","caption":"short caption","date":"2026-05-16","city":"Tokyo"}]}',
    '```',
    '3. When offering desktop colors/themes, include a live interactive slider widget instead of guessing a single hex:',
    '```merlin-ui',
    '{"type":"theme-picker","hue":330,"sat":78,"tint":38,"label":"Pick your shade"}',
    '```',
    '4. When tuning CRT optics (glow, scanlines, grain, shimmer), include a live monitor tuner:',
    '```merlin-ui',
    '{"type":"crt-tuner"}',
    '```',
    '5. When the user asks to add/build a new tab ("add a tab for...", "make a custom tab"), spawn a real working 07+ tab right inside the toolbar with a custom-tab block (supported block kinds: stat-strip, bar-chart, quote-wall, photo-collage, text-panel):',
    '```merlin-ui',
    '{"type":"custom-tab","id":"custom-view","title":"07 Receipts","subtitle":"Built live by Merlin","blocks":[{"kind":"stat-strip","items":[{"label":"TEXTS","value":"9,101"}]},{"kind":"quote-wall","title":"Best Lines","items":[{"who":"J","date":"2026-01-17","quote":"verbatim quote"}]}]}',
    '```',
    '6. For bespoke creative visual vibes ("rainy Tokyo cybercafe", "Matrix terminal"), emit a live css-patch block (applied optimistically with Keep / Discard buttons, zero disk edits):',
    '```merlin-ui',
    '{"type":"css-patch","label":"Custom Look","css":":root{...} ..."}',
    '```',
    '7. Optionally include 1-click navigation or follow-up buttons:',
    '```merlin-ui',
    '{"type":"quick-actions","items":[{"label":"Open Principles Wall","action":"nav","view":"principles"},{"label":"Jump to August","action":"nav","view":"map","month":"2026-08"}]}',
    '```',
    'IMPORTANT: When you include a principle-cards, photo-picker, custom-tab, or css-patch widget, do NOT repeat all the same details as a long wall of text. Write 1-2 short Merlin sentences and let the interactive widget carry the picks cleanly!',
    '',
    '=== BEHAVIOR & PRIVACY ===',
    '- For Q&A / discovery ("other principles?", "what happened in X?"): do NOT edit files unless asked. Pull fresh receipts with query-archive.py in 1 fast call, reason deeply over them, and answer in Merlin\'s voice (using principle-cards / photo-picker / quick-actions whenever they make the answer more interactive!).',
    '- For explicit edits ("pin this to slot 4", "change March\'s photo"): make clean minimal edits directly to the active file(s), keep the exact schema valid, and confirm briefly in character.',
    '- Privacy (strict): NEVER touch ~/Library/Messages/chat.db, never output phone numbers, emails, tokens, or local paths, preserve all ████ redactions, and never push or contact external networks.',
  ].join('\n');
}

function buildAgentPrompt({ rootDir, activeWrappedPath, hasExcerpts, excerptsPath, message, history, context, imagePaths = [] }) {
  const sys = buildMerlinSystemPrompt({ rootDir, activeWrappedPath, hasExcerpts, excerptsPath, context });
  const recentTurns = Array.isArray(history) && history.length
    ? history.slice(-6).map(h => `${h.role === 'user' ? 'User' : 'Merlin'}: ${String(h.text || '').slice(0, 500)}`).join('\n')
    : '';
  const imgSection = imagePaths.length
    ? `\n=== ATTACHED SCREENSHOTS ===\nThe user attached ${imagePaths.length} screenshot(s) directly in Merlin. Inspect each image file FIRST with your file-reading tool before replying or editing:\n${imagePaths.map(p => `- ${p}`).join('\n')}`
    : '';
  return [
    sys,
    recentTurns ? `\n=== RECENT MERLIN CONVERSATION ===\n${recentTurns}` : '',
    imgSection,
    `\n=== USER MESSAGE ===\n${message}`,
  ].filter(Boolean).join('\n');
}

function buildResumeTurnPrompt(message, context, imagePaths = []) {
  const viewLabel = String(context?.viewLabel || context?.view || '01 Map');
  const monthLabel = String(context?.activeMonth || '');
  const dateLabel = String(context?.activeDate || '');
  const ctxLine = `[Live Chatwrap screen: Tab=${viewLabel}${monthLabel ? ` · Month=${monthLabel}` : ''}${dateLabel ? ` · Date=${dateLabel}` : ''}]`;
  const imgNote = imagePaths.length
    ? `\n[Attached screenshot(s) — inspect FIRST with your file-reading tool: ${imagePaths.join(', ')}]`
    : '';
  return `${ctxLine}${imgNote}\n\n${message}`;
}

function saveUploadedScreenshots(rootDir, rawImages) {
  if (!Array.isArray(rawImages) || !rawImages.length) return [];
  const uploadDir = path.join(rootDir, 'scratch', 'merlin-uploads');
  fs.mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
  const saved = [];
  const extMap = { png: 'png', jpeg: 'jpg', jpg: 'jpg', webp: 'webp', gif: 'gif' };
  for (const item of rawImages.slice(0, 3)) {
    const dataUrl = String(item?.dataUrl || '');
    const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\r\n]+)$/);
    if (!m) continue;
    const ext = extMap[m[1].toLowerCase()] || 'jpg';
    const b64 = m[2].replace(/\s+/g, '');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > 4 * 1024 * 1024) continue;
    const fname = `shot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
    const absPath = path.join(uploadDir, fname);
    fs.writeFileSync(absPath, buf, { mode: 0o600 });
    saved.push({
      relPath: path.relative(rootDir, absPath),
      absPath,
      base64: b64,
    });
  }
  // Keep scratch/merlin-uploads tidy (latest 20 files)
  try {
    const entries = fs.readdirSync(uploadDir)
      .filter(f => f.startsWith('shot-'))
      .map(f => ({ f, mtime: fs.statSync(path.join(uploadDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of entries.slice(20)) {
      try { fs.unlinkSync(path.join(uploadDir, old.f)); } catch {}
    }
  } catch {}
  return saved;
}

function buildOfflineOllamaContext(activeWrappedPath, context) {
  try {
    const wd = JSON.parse(fs.readFileSync(activeWrappedPath, 'utf8'));
    const compact = {
      meta: wd.meta,
      totals: wd.totals,
      worldCities: (wd.worldCities || []).slice(0, 15),
      landmarks: (wd.landmarks || []).map(l => ({
        month: l.month,
        city: l.city,
        title: l.title,
        subtitle: l.subtitle,
        quote: l.quote,
        quoteWho: l.quoteWho,
        msgCount: l.msgCount,
      })),
      peakMoments: (wd.peakMoments || []).map(pm => ({
        date: pm.date,
        title: pm.title,
        lines: (pm.lines || []).slice(0, 8),
      })),
      principles: wd.principles || [],
      currentScreen: context || {},
    };
    return JSON.stringify(compact).slice(0, 14000);
  } catch {
    return '{}';
  }
}

export function stopActiveAgentJob() {
  let stopped = false;
  if (activeAbort) {
    try { activeAbort.abort(); stopped = true; } catch {}
    activeAbort = null;
  }
  if (activeProc && activeProc.exitCode === null) {
    try { activeProc.kill('SIGTERM'); stopped = true; } catch {}
    activeProc = null;
  }
  return stopped;
}

export function isAgentJobRunning() {
  return Boolean(activeAbort || (activeProc && activeProc.exitCode === null));
}

export function stopActiveSynthesisJob() {
  let stopped = false;
  for (const proc of activeSynthProcs) {
    if (proc && proc.exitCode === null) {
      try { proc.kill('SIGTERM'); stopped = true; } catch {}
    }
  }
  activeSynthProcs.clear();
  return stopped;
}

export function isSynthesisRunning() {
  for (const proc of activeSynthProcs) {
    if (proc && proc.exitCode === null) return true;
  }
  return false;
}

const SYNTH_VOICE_RULES = [
  '- Plain, dry, specific prose in this chat\'s actual voice. NO em-dashes (—), NO "Not X, but Y" or "Half the chat... the other half..." contrasts, NO rule-of-three wrap-ups, NO Substack/LinkedIn headlines, NO spliced "..." quotes.',
  '- Natural English grammar for "You": write "your laptop", "you shipped", "you were" — NEVER write "You\'s", "You is", or "You was".',
  '- Do NOT auto-redact workplaces, employers, or participant names (redaction happens later on 06 Share Studio). Keep only any ████ already present.',
  '- Output ONLY valid raw JSON matching the schema below. No markdown fences, no commentary.',
].join('\n');

function buildSliceLandmarksPrompt(monthsSlice, members, year) {
  return [
    `You are synthesizing monthly story cards for a ${year} Chatwrap archive (members: ${members.join(', ')}).`,
    'For EACH month in the input JSON below, produce a landmark object marrying what the chat actually discussed with the photos dropped in that month (using the exact `src` paths from `topPhotoContexts` and exact `qid` references from `topQuotes`).',
    '',
    'OUTPUT JSON SCHEMA (strict):',
    '{"landmarks":[{"month":"YYYY-MM","title":"2-5 words","subtitle":"1-2 plain factual sentences","takeaways":["bullet 1","bullet 2","bullet 3"],"chapters":[{"date":"YYYY-MM-DD","title":"2-5 words","summary":"1-2 sentences","who":"Name","qid":"m1_0","photoSrcs":["media/extracted/p-0001.jpg"]}],"qid":"m1_0","photo":"media/extracted/p-0001.jpg","photoCaption":"short factual caption"}]}',
    '(For months with msgCount == 0, keep takeaways:[], chapters:[], quote:"", photo:"" and a brief quiet-month subtitle. Always use real `qid` from that month\'s `topQuotes` and real `src` from `topPhotoContexts` or "" if none fits.)',
    '',
    'VOICE RULES:',
    SYNTH_VOICE_RULES,
    '',
    'INPUT BRIEF SLICE:',
    JSON.stringify({ year, members, months: monthsSlice }),
  ].join('\n');
}

function buildCoreSynthesisPrompt(brief) {
  const coreInput = {
    year: brief.year,
    members: brief.members,
    totals: brief.totals,
    topCities: brief.topCities,
    topVaultDomains: brief.topVaultDomains,
    globalTopQuotes: brief.globalTopQuotes,
    quotesByMember: brief.quotesByMember,
    peakBursts: brief.peakBursts,
  };
  return [
    `You are synthesizing Highlights (AIM bursts), 5 Core Principles, and closing metadata for a ${brief.year} Chatwrap archive.`,
    '- For `peakMoments`, pick the 5-6 genuinely WILDEST, FUNNIEST, most unforgettable moments from `peakBursts` (strongly prefer unhinged storytimes, legendary confessions, roast sessions, and all-group lore over mundane scheduling/logistics chatter!) and reference each by its integer `burstId` (do NOT re-type the lines — the patcher copies exact verbatim lines from `burstId`!).',
    '- For `principles`, write 5 sharp unwritten rules backed by 2-3 `qid` citations from `quotesByMember` + `globalTopQuotes`. BALANCE VOICES across all active members: never let one person\'s tapbacks dominate all 5 cards (especially leading citation #1 on each card — rotate speakers across the 5 rules!).',
    '- For `meta.closingQid`, pick one funny or earnest `qid` from the chat.',
    '',
    'OUTPUT JSON SCHEMA (strict):',
    '{"meta":{"title":"Optional short chat title (omit if DM already has good names)","closingQid":"g0"},"peakMoments":[{"burstId":0,"tab":"2-3 words","title":"3-6 words","photo":"","photoLabel":""}],"principles":[{"num":"01","rule":"3-6 words","detail":"1 plain factual sentence","citations":[{"qid":"u0_0","badge":"short context tag"},{"qid":"u1_0","badge":"short context tag"}]}]}',
    '',
    'VOICE RULES:',
    SYNTH_VOICE_RULES,
    '',
    'INPUT BRIEF CORE:',
    JSON.stringify(coreInput),
  ].join('\n');
}

function spawnHeadlessJsonWorker({ bin, engineId, rootDir, prompt, timeoutMs = 150_000 }) {
  return new Promise((resolve) => {
    let cmdArgs = [];
    let useStdin = false;
    if (engineId === 'agy') {
      cmdArgs = [
        '--mode', 'plan',
        '--effort', 'medium',
        '--disable-slash-commands',
        '--output-format', 'stream-json',
        '--print', prompt,
      ];
      useStdin = false;
    } else if (engineId === 'claude') {
      cmdArgs = [
        '-p',
        '--tools', '',
        '--output-format', 'stream-json',
        '--verbose',
      ];
      useStdin = true;
    } else if (engineId === 'codex') {
      cmdArgs = ['exec', '--sandbox', 'read-only', '--json', '--color', 'never', '-C', rootDir, '-'];
      useStdin = true;
    } else {
      resolve({ ok: false, reason: 'unsupported_engine' });
      return;
    }

    const env = { ...process.env };
    delete env.CLAUDECODE;
    const child = spawn(bin, cmdArgs, { cwd: rootDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
    activeSynthProcs.add(child);

    let settled = false;
    let stdoutBuf = '';
    let streamedText = '';
    let resultText = '';

    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeSynthProcs.delete(child);
      resolve(out);
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      finish({ ok: false, reason: 'timeout' });
    }, timeoutMs);

    const handleLine = (raw) => {
      const line = raw.trim();
      if (!line) return;
      try {
        const obj = JSON.parse(line);
        if (engineId === 'agy') {
          if (obj.event === 'step_update' && obj.step_update?.step_type === 'agent_response' && obj.step_update.text_delta) {
            streamedText += obj.step_update.text_delta;
          } else if (obj.event === 'result' && obj.result?.response) {
            resultText = String(obj.result.response);
          }
        } else if (engineId === 'claude') {
          if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
            for (const blk of obj.message.content) {
              if (blk.type === 'text' && blk.text) streamedText += blk.text;
            }
          } else if (obj.type === 'result' && obj.result) {
            resultText = String(obj.result);
          }
        } else if (engineId === 'codex') {
          if (obj.type === 'item.completed' && obj.item?.type === 'agent_message' && obj.item.text) {
            resultText = String(obj.item.text);
          }
        }
      } catch {}
    };

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
        handleLine(stdoutBuf.slice(0, nl));
        stdoutBuf = stdoutBuf.slice(nl + 1);
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', () => finish({ ok: false, reason: 'spawn_error' }));
    child.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      const rawText = (resultText || streamedText).trim();
      if (code !== 0 || !rawText) {
        finish({ ok: false, reason: 'worker_failed', code });
        return;
      }
      finish({ ok: true, text: rawText });
    });

    if (useStdin) {
      try { child.stdin.write(prompt); child.stdin.end(); } catch {}
    } else {
      try { child.stdin.end(); } catch {}
    }
  });
}

function buildOptionBSynthesisPrompt() {
  return [
    'You are running Step 4 (Option B consented semantic & photo synthesis) for a freshly extracted local Chatwrap archive.',
    'The user already opted into Full Wrapped and gave explicit consent in scratch/chat-selection.json.',
    '',
    'FAST STEPS (execute cleanly and exit when done):',
    '1. Read scratch/analysis-brief.json in ONE read (it has compact balanced monthly topQuotes + topPhotoContexts, speaker-balanced globalTopQuotes + quotesByMember with `qid`, and peakBursts with `burstId`). NEVER touch ~/Library/Messages/chat.db.',
    '2. Write a compact JSON patch file `scratch/synth-all.json` containing:',
    '   - `meta`: `{ title?, closingQid }`',
    '   - `landmarks`: 12 objects (by `month`: "YYYY-MM") with `title` (2-5 words), `subtitle` (1-2 sentences), `takeaways` (2-3 bullets), `chapters` (1-3 `{date, title, summary, who, qid, photoSrcs}`), `qid`, `photo` (exact `src` from `topPhotoContexts`), and `photoCaption`.',
    '   - `peakMoments`: 5-6 objects referencing `burstId` (`{burstId, tab, title, photo?, photoLabel?}`) — do NOT re-type burst lines!',
    '   - `principles`: 5 objects (`{num, rule, detail, citations:[{qid, badge}]}`) balancing speakers across all 5 cards using `quotesByMember` + `globalTopQuotes`.',
    '3. Apply and validate in ONE command: `python3 scripts/apply-synthesis.py scratch/synth-all.json` (must exit 0).',
    '',
    'STRICT VOICE & PRIVACY RULES:',
    SYNTH_VOICE_RULES,
    '- Do NOT edit scratch/build-status.json, do NOT run git commands, and do NOT print personal names, phone numbers, emails, or quotes in your final summary.',
  ].join('\n');
}

function buildDeltaSynthesisPrompt(deltaInfo) {
  const dirtyList = (deltaInfo.dirtyMonths || []).join(', ');
  const added = Number(deltaInfo.addedMessages || 0);
  return [
    `You are running a FAST INCREMENTAL DELTA UPDATE (+${added} new messages) for an already-synthesized local Chatwrap archive.`,
    `Existing narrative for all unchanged months has ALREADY been carried forward into data/wrapped-data.json.`,
    `ONLY these month(s) received new messages or photos: [${dirtyList}].`,
    '',
    'FAST DELTA STEPS (do NOT rewrite unchanged months):',
    `1. Read scratch/analysis-brief.json focusing ONLY on [${dirtyList}]. NEVER touch ~/Library/Messages/chat.db.`,
    `2. Write a compact patch file scratch/synth-delta.json updating ONLY the landmarks matching [${dirtyList}] (using exact qid + photo src from topPhotoContexts). Leave all other months untouched!`,
    '3. Apply and validate in ONE command: `python3 scripts/apply-synthesis.py scratch/synth-delta.json` (must exit 0).',
    '',
    'STRICT VOICE & PRIVACY RULES:',
    SYNTH_VOICE_RULES,
    '- Do NOT edit scratch/build-status.json, do NOT run git commands, and do NOT print personal names or quotes.',
  ].join('\n');
}

export async function runAutoOptionBSynthesis({ rootDir, onProgress, deltaInfo = null } = {}) {
  if (process.env.CHATWRAP_DISABLE_AUTO_SYNTH === '1') {
    return { ok: false, reason: 'disabled' };
  }
  const selPath = path.join(rootDir, 'scratch', 'chat-selection.json');
  const briefPath = path.join(rootDir, 'scratch', 'analysis-brief.json');
  const wrappedPath = path.join(rootDir, 'data', 'wrapped-data.json');
  if (!fs.existsSync(selPath) || !fs.existsSync(briefPath) || !fs.existsSync(wrappedPath)) {
    return { ok: false, reason: 'missing_inputs' };
  }
  let sel;
  let brief;
  try {
    sel = JSON.parse(fs.readFileSync(selPath, 'utf8'));
    brief = JSON.parse(fs.readFileSync(briefPath, 'utf8'));
  } catch {
    return { ok: false, reason: 'invalid_selection' };
  }
  if (sel?.mode !== 'full_consented' || !sel?.consent) {
    return { ok: false, reason: 'not_consented' };
  }

  const detected = await detectAgentEngines();
  const preferredId = detected.hostEngine && detected.hostEngine !== 'ollama' && detected.hostEngine !== 'copy'
    ? detected.hostEngine
    : '';
  const chosen = (preferredId && detected.engines.find(e => e.id === preferredId && e.available && e.canEdit))
    || detected.engines.find(e => e.available && e.canEdit);
  if (!chosen) {
    return { ok: false, reason: 'no_agent_cli' };
  }
  const bin = detected.bins[chosen.id];
  if (!bin) return { ok: false, reason: 'no_agent_cli' };

  stopActiveSynthesisJob();

  const isDelta = Boolean(deltaInfo && Array.isArray(deltaInfo.dirtyMonths) && deltaInfo.dirtyMonths.length > 0);
  const applyScript = path.join(rootDir, 'scripts', 'apply-synthesis.py');

  // FAST PATH: 3-way parallel zero-tool JSON synthesis (~20-40s wall-clock instead of 3-4 min!)
  if (fs.existsSync(applyScript) && Array.isArray(brief.months) && brief.months.length > 0) {
    const members = Array.isArray(brief.members) ? brief.members : [];
    const year = Number(brief.year || 2026);
    const scratchDir = path.join(rootDir, 'scratch');

    const jobs = [];
    if (isDelta) {
      const dirtySet = new Set(deltaInfo.dirtyMonths);
      const dirtySlice = brief.months.filter(m => dirtySet.has(m.month));
      if (dirtySlice.length) {
        jobs.push({
          file: path.join(scratchDir, 'synth-delta.json'),
          prompt: buildSliceLandmarksPrompt(dirtySlice, members, year),
          tag: 'delta',
        });
      }
    } else {
      const mid = Math.ceil(brief.months.length / 2);
      const h1 = brief.months.slice(0, mid);
      const h2 = brief.months.slice(mid);
      if (h1.length) {
        jobs.push({
          file: path.join(scratchDir, 'synth-h1.json'),
          prompt: buildSliceLandmarksPrompt(h1, members, year),
          tag: 'h1',
        });
      }
      if (h2.length) {
        jobs.push({
          file: path.join(scratchDir, 'synth-h2.json'),
          prompt: buildSliceLandmarksPrompt(h2, members, year),
          tag: 'h2',
        });
      }
      jobs.push({
        file: path.join(scratchDir, 'synth-core.json'),
        prompt: buildCoreSynthesisPrompt(brief),
        tag: 'core',
      });
    }

    if (jobs.length) {
      onProgress?.({
        progress: 50,
        label: isDelta
          ? `Updating ${deltaInfo.dirtyMonths.join(', ')} (+${Number(deltaInfo.addedMessages || 0).toLocaleString('en-US')} new msgs) via ${chosen.label}...`
          : `Running ${jobs.length}-way parallel semantic analysis via ${chosen.label}...`,
      });
      let doneCount = 0;
      const results = await Promise.all(
        jobs.map(async (job) => {
          const res = await spawnHeadlessJsonWorker({ bin, engineId: chosen.id, rootDir, prompt: job.prompt });
          doneCount += 1;
          const pctNow = Math.min(90, 50 + Math.round((doneCount / jobs.length) * 38));
          onProgress?.({
            progress: pctNow,
            label: doneCount < jobs.length
              ? `Synthesizing stories, bursts & principles (${doneCount} / ${jobs.length} passes done)...`
              : 'Merging stories, verbatim quotes & running privacy checks...',
          });
          return { job, res };
        })
      );

      const writtenFiles = [];
      let allWorkersOk = true;
      for (const { job, res } of results) {
        if (!res.ok || !res.text) {
          allWorkersOk = false;
          continue;
        }
        try {
          fs.writeFileSync(job.file, res.text + '\n', { mode: 0o600 });
          writtenFiles.push(job.file);
        } catch {
          allWorkersOk = false;
        }
      }

      if (allWorkersOk && writtenFiles.length === jobs.length) {
        const applyOk = await new Promise((resolveApply) => {
          const ap = spawn('python3', [applyScript, '--root', rootDir, ...writtenFiles], {
            cwd: rootDir,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          ap.on('error', () => resolveApply(false));
          ap.on('close', (code) => resolveApply(code === 0));
        });
        if (applyOk) {
          try {
            const raw = fs.readFileSync(wrappedPath, 'utf8');
            if (!raw.includes('Local placeholder')) {
              return { ok: true, engine: chosen.id, mode: 'parallel_fast' };
            }
          } catch {}
        }
      }
    }
  }

  // Fallback: single compact agent pass using apply-synthesis.py
  const prompt = isDelta ? buildDeltaSynthesisPrompt(deltaInfo) : buildOptionBSynthesisPrompt();
  let cmdArgs = [];
  let useStdin = false;
  if (chosen.id === 'agy') {
    cmdArgs = ['--mode', 'auto', '--sandbox', '--effort', 'medium', '--disable-slash-commands', '--output-format', 'stream-json', '--print', prompt];
    useStdin = false;
  } else if (chosen.id === 'claude') {
    cmdArgs = [
      '-p',
      '--permission-mode', 'acceptEdits',
      '--allowedTools',
      'Read,Edit,Write,Glob,Grep,Bash(python3 scripts/apply-synthesis.py *),Bash(python3 scripts/search-photos.py *),Bash(python3 scripts/query-archive.py *),Bash(node scripts/validate-data.mjs *)',
      '--output-format', 'stream-json',
      '--verbose',
    ];
    useStdin = true;
  } else if (chosen.id === 'codex') {
    cmdArgs = ['exec', '--full-auto', '--json', '--color', 'never', '-C', rootDir, '-'];
    useStdin = true;
  } else {
    return { ok: false, reason: 'unsupported_engine' };
  }

  const env = { ...process.env };
  delete env.CLAUDECODE;

  const startLabel = isDelta
    ? `Updating ${deltaInfo.dirtyMonths.join(', ')} (+${Number(deltaInfo.addedMessages || 0).toLocaleString('en-US')} new msgs) via ${chosen.label}...`
    : `Running semantic & photo analysis via ${chosen.label}...`;
  onProgress?.({ progress: 52, label: startLabel });

  return new Promise((resolve) => {
    const child = spawn(bin, cmdArgs, {
      cwd: rootDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    activeSynthProcs.add(child);

    let pct = 52;
    let settled = false;
    let stdoutBuf = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      activeSynthProcs.delete(child);
      resolve(result);
    };

    const timeoutId = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      finish({ ok: false, reason: 'timeout', engine: chosen.id });
    }, 360_000);

    const handleLine = (raw) => {
      const line = raw.trim();
      if (!line) return;
      try {
        const obj = JSON.parse(line);
        const rawStr = JSON.stringify(obj).toLowerCase();
        if (rawStr.includes('search-photos')) {
          pct = Math.max(pct, 66);
          onProgress?.({ progress: pct, label: 'Matching photos to monthly stories & bursts...' });
        } else if (rawStr.includes('apply-synthesis') || rawStr.includes('wrapped-data.json')) {
          pct = Math.max(pct, 82);
          onProgress?.({ progress: pct, label: 'Merging monthly stories, bursts & core principles...' });
        } else if (rawStr.includes('validate-data')) {
          pct = Math.max(pct, 92);
          onProgress?.({ progress: pct, label: 'Running final privacy & schema checks...' });
        }
      } catch {}
    };

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
        handleLine(stdoutBuf.slice(0, nl));
        stdoutBuf = stdoutBuf.slice(nl + 1);
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', () => finish({ ok: false, reason: 'spawn_error', engine: chosen.id }));
    child.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      if (code !== 0) {
        finish({ ok: false, reason: 'agent_failed', engine: chosen.id, code });
        return;
      }
      try {
        const raw = fs.readFileSync(wrappedPath, 'utf8');
        if (raw.includes('Local placeholder')) {
          finish({ ok: false, reason: 'incomplete_synthesis', engine: chosen.id });
          return;
        }
      } catch {
        finish({ ok: false, reason: 'read_error', engine: chosen.id });
        return;
      }
      finish({ ok: true, engine: chosen.id });
    });

    if (useStdin) {
      try { child.stdin.write(prompt); child.stdin.end(); } catch {}
    } else {
      try { child.stdin.end(); } catch {}
    }
  });
}

export async function handleAgentChatSSE(req, res, { rootDir, activeSlotDir, body }) {
  const engineId = String(body?.engine || '').trim().toLowerCase();
  const savedImages = saveUploadedScreenshots(rootDir, body?.images);
  const imagePaths = savedImages.map(s => s.relPath);
  const rawMessage = String(body?.message || '').trim().slice(0, 3000);
  const message = rawMessage || (savedImages.length ? 'Take a look at this screenshot.' : '');
  const history = Array.isArray(body?.history) ? body.history : [];
  const context = body?.context && typeof body.context === 'object' ? body.context : {};
  const requestedModel = String(body?.model || '').trim();
  const sessionId = String(body?.sessionId || '').trim().slice(0, 96);

  if (!message) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'empty_message' }));
    return;
  }

  const detected = await detectAgentEngines();
  const chosenId = engineId || detected.defaultEngine;
  const chosen = detected.engines.find(e => e.id === chosenId && e.available);
  if (!chosen) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'engine_unavailable', engine: chosenId }));
    return;
  }

  // Cancel any prior in-flight turn cleanly
  stopActiveAgentJob();

  const activeWrappedPath = (activeSlotDir && fs.existsSync(path.join(activeSlotDir, 'wrapped-data.json')))
    ? path.join(activeSlotDir, 'wrapped-data.json')
    : path.join(rootDir, 'data', 'wrapped-data.json');
  const excerptsCand = (activeSlotDir && fs.existsSync(path.join(activeSlotDir, 'redacted-excerpts.json')))
    ? path.join(activeSlotDir, 'redacted-excerpts.json')
    : path.join(rootDir, 'scratch', 'redacted-excerpts.json');
  const hasExcerpts = fs.existsSync(excerptsCand);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const sendEvent = (obj) => {
    if (res.writableEnded) return;
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    } catch {}
  };

  sendEvent({ type: 'start', engine: chosen.id, label: chosen.label, offline: chosen.offline });

  // Offline Ollama HTTP streaming path
  if (chosen.id === 'ollama') {
    const model = requestedModel || chosen.defaultModel;
    const ctrl = new AbortController();
    activeAbort = ctrl;
    req.on('close', () => {
      if (activeAbort === ctrl) {
        ctrl.abort();
        activeAbort = null;
      }
    });
    try {
      sendEvent({ type: 'step', id: 'ollama-ctx', state: 'done', label: 'Loaded local archive context' });
      sendEvent({ type: 'status', label: `Thinking locally (${model})...` });
      const archiveJson = buildOfflineOllamaContext(activeWrappedPath, context);
      const messages = [
        {
          role: 'system',
          content:
            'You are Merlin, the 1998 Windows XP desk wizard who lives inside this CRT Archive OS as the keeper of this group chat. Speak in a warm, dry, observant, unhurried archivist voice—never sound like a generic AI chatbot or mention JSON, files, models, or CLIs, and never use em-dashes. Refer to the tabs as rooms in the archive (the map, the photo drawer, the vault, the Highlights log, the Principles wall). When asked for other principles, pull 3-4 new quote-backed patterns distinct from the 5 already on the wall.\n\nArchive:\n' +
            archiveJson,
        },
        ...history.slice(-6).map(h => ({
          role: h.role === 'user' ? 'user' : 'assistant',
          content: String(h.text || '').slice(0, 800),
        })),
        { role: 'user', content: message, ...(savedImages.length ? { images: savedImages.map(i => i.base64) } : {}) },
      ];
      const oRes = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, stream: true }),
        signal: ctrl.signal,
      });
      if (!oRes.ok || !oRes.body) {
        sendEvent({ type: 'error', error: `Ollama returned HTTP ${oRes.status}` });
        res.end();
        return;
      }
      const reader = oRes.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const chunk = JSON.parse(line);
            const delta = chunk?.message?.content;
            if (delta) sendEvent({ type: 'delta', text: delta });
          } catch {}
        }
      }
      sendEvent({ type: 'done', changedFiles: [], cssOnly: false });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        sendEvent({ type: 'error', error: err?.message || 'Ollama request failed' });
      }
    } finally {
      if (activeAbort === ctrl) activeAbort = null;
      if (!res.writableEnded) res.end();
    }
    return;
  }

  // Local Coding CLI bridge with real-time NDJSON streaming (agy / claude / codex)
  const systemPrompt = buildMerlinSystemPrompt({
    rootDir,
    activeWrappedPath,
    hasExcerpts,
    excerptsPath: excerptsCand,
    context,
  });
  const prompt = buildAgentPrompt({
    rootDir,
    activeWrappedPath,
    hasExcerpts,
    excerptsPath: excerptsCand,
    message,
    history,
    context,
    imagePaths,
  });
  const fastLane = !savedImages.length && isFastCreativeRequest(message);
  const fastPrompt = fastLane
    ? buildFastCreativePrompt({ activeWrappedPath, hasExcerpts, excerptsPath: excerptsCand, message, context })
    : '';
  const hasValidSession = !fastLane && Boolean(sessionId && /^[a-z0-9-]{8,64}$/i.test(sessionId));
  const resumePrompt = buildResumeTurnPrompt(message, context, imagePaths);

  const beforeSnap = collectWatchSnapshot(rootDir, activeWrappedPath);
  const beforeContents = captureFileContents(rootDir, activeWrappedPath);
  const bin = detected.bins[chosen.id];
  let cmdArgs = [];
  let useStdin = true;
  let stdinPayload = fastLane ? fastPrompt : prompt;

  if (chosen.id === 'agy') {
    if (fastLane) {
      cmdArgs = [
        '--model', 'gemini-4-carbon-low',
        '--effort', 'low',
        '--mode', 'plan',
        '--disable-slash-commands',
        '--output-format', 'stream-json',
        '--print', fastPrompt,
      ];
    } else {
      cmdArgs = ['--mode', 'auto', '--sandbox', '--disable-slash-commands', '--output-format', 'stream-json'];
      if (hasValidSession) {
        cmdArgs.push('--resume', sessionId);
      }
      cmdArgs.push('--print', hasValidSession ? resumePrompt : prompt);
    }
    useStdin = false;
  } else if (chosen.id === 'claude') {
    if (fastLane) {
      cmdArgs = [
        '-p',
        '--model', 'haiku',
        '--output-format', 'stream-json',
        '--verbose',
        '--include-partial-messages',
      ];
      stdinPayload = fastPrompt;
    } else {
      cmdArgs = [
        '-p',
        '--permission-mode', 'acceptEdits',
        '--allowedTools',
        'Read,Edit,Write,Glob,Grep,Bash(python3 scripts/query-archive.py *),Bash(python3 scripts/search-photos.py *),Bash(node scripts/validate-data.mjs *)',
        '--append-system-prompt', systemPrompt,
        '--output-format', 'stream-json',
        '--verbose',
        '--include-partial-messages',
      ];
      if (hasValidSession) {
        cmdArgs.push('--resume', sessionId);
      }
      stdinPayload = hasValidSession ? resumePrompt : (imagePaths.length ? `[Attached screenshot(s) — inspect FIRST with Read: ${imagePaths.join(', ')}]\n\n${message}` : message);
    }
    useStdin = true;
  } else if (chosen.id === 'codex') {
    cmdArgs = ['exec', '--full-auto', '--json', '--color', 'never', '-C', rootDir, '-'];
    useStdin = true;
    stdinPayload = fastLane ? fastPrompt : prompt;
  }

  const env = { ...process.env };
  delete env.CLAUDECODE;

  const ackLine = savedImages.length ? 'Got it. Taking a look at your screenshot...' : pickAdaptiveAck(message, context);
  sendEvent({ type: 'ack', text: ackLine });

  const child = spawn(bin, cmdArgs, {
    cwd: rootDir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  activeProc = child;

  const startedAt = Date.now();
  let lastActivityLabel = ackLine;
  let stderrTail = '';
  let streamedText = '';
  let fallbackResultText = '';
  let deniedReason = '';
  let outSessionId = sessionId || '';
  let stdoutBuf = '';
  let gotAnyText = false;

  const heartbeat = setInterval(() => {
    const sec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    if (!gotAnyText) {
      sendEvent({ type: 'status', label: `${lastActivityLabel} (${sec}s)` });
    }
  }, 1500);

  function handleJsonLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      return;
    }

    // 1. Antigravity (agy --output-format stream-json)
    if (chosen.id === 'agy') {
      if (obj.conversation_id && !outSessionId) {
        outSessionId = String(obj.conversation_id);
        sendEvent({ type: 'session', sessionId: outSessionId });
      }
      if (obj.event === 'init') {
        return;
      }
      if (obj.event === 'step_update' && obj.step_update) {
        const su = obj.step_update;
        if (su.step_type === 'tool') {
          const stepId = `agy-${su.step_index}`;
          const params = su.tool_info?.parameters || {};
          const lbl = describeToolStep(su.tool_name || su.tool_info?.name, params);
          const state = su.state === 'DONE' ? 'done' : 'active';
          if (state === 'active') {
            lastActivityLabel = `${lbl}...`;
            sendEvent({ type: 'step', id: stepId, state, label: lbl });
          } else {
            const finding = describeToolFinding(su.tool_name || su.tool_info?.name, params, su.tool_info?.output);
            if (finding && !gotAnyText) {
              lastActivityLabel = `${finding}...`;
              sendEvent({ type: 'status', label: lastActivityLabel });
            }
            sendEvent({ type: 'step', id: stepId, state: 'done', label: finding || lbl });
          }
          return;
        }
        if (su.step_type === 'agent_response') {
          if (su.text_delta) {
            gotAnyText = true;
            streamedText += su.text_delta;
            sendEvent({ type: 'delta', text: su.text_delta });
          } else if (su.state === 'ACTIVE' && !gotAnyText) {
            lastActivityLabel = 'Pulling the receipts together...';
            sendEvent({ type: 'status', label: lastActivityLabel });
          }
          return;
        }
      }
      if (obj.event === 'result' && obj.result) {
        if (obj.result.response) fallbackResultText = String(obj.result.response);
        if (Array.isArray(obj.result.denied_actions) && obj.result.denied_actions.length) {
          const names = obj.result.denied_actions.map(d => d.display_name || d.action).filter(Boolean).join(', ');
          deniedReason = `Tool permission denied in headless mode (${names || 'command'}).`;
        }
        return;
      }
      return;
    }

    // 2. Claude Code (--output-format stream-json --verbose --include-partial-messages)
    if (chosen.id === 'claude') {
      if (obj.session_id && !outSessionId) {
        outSessionId = String(obj.session_id);
        sendEvent({ type: 'session', sessionId: outSessionId });
      }
      if (obj.type === 'stream_event' && obj.event) {
        const ev = obj.event;
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
          gotAnyText = true;
          streamedText += ev.delta.text;
          sendEvent({ type: 'delta', text: ev.delta.text });
        } else if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
          const lbl = describeToolStep(ev.content_block.name, {});
          lastActivityLabel = `${lbl}...`;
          sendEvent({ type: 'step', id: `cl-${ev.index}`, state: 'active', label: lbl });
        } else if (ev.type === 'content_block_stop') {
          sendEvent({ type: 'step', id: `cl-${ev.index}`, state: 'done' });
        }
        return;
      }
      if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
        for (const blk of obj.message.content) {
          if (blk.type === 'tool_use') {
            const lbl = describeToolStep(blk.name, blk.input || {});
            lastActivityLabel = `${lbl}...`;
            sendEvent({ type: 'step', id: `cl-tool-${blk.id || blk.name}`, state: 'done', label: lbl });
          }
        }
        return;
      }
      if (obj.type === 'result' && obj.result) {
        fallbackResultText = String(obj.result);
      }
      return;
    }

    // 3. Codex CLI (codex exec --json)
    if (chosen.id === 'codex') {
      if ((obj.type === 'item.started' || obj.type === 'item.completed') && obj.item) {
        const it = obj.item;
        const done = obj.type === 'item.completed';
        if (it.type === 'command_execution') {
          const lbl = describeToolStep('command', { command: it.command });
          if (!done) lastActivityLabel = `${lbl}...`;
          sendEvent({ type: 'step', id: `cx-${it.id || lbl}`, state: done ? 'done' : 'active', label: lbl });
        } else if (it.type === 'file_change') {
          const lbl = 'Updating archive files';
          if (!done) lastActivityLabel = `${lbl}...`;
          sendEvent({ type: 'step', id: `cx-${it.id || 'edit'}`, state: done ? 'done' : 'active', label: lbl });
        } else if (it.type === 'agent_message' && it.text) {
          gotAnyText = true;
          streamedText += it.text;
          sendEvent({ type: 'delta', text: it.text });
        }
      }
    }
  }

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nl);
      stdoutBuf = stdoutBuf.slice(nl + 1);
      handleJsonLine(line);
    }
  });

  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
  });

  const cleanup = () => {
    clearInterval(heartbeat);
    if (activeProc === child) activeProc = null;
  };

  req.on('close', () => {
    if (child.exitCode === null) {
      try { child.kill('SIGTERM'); } catch {}
    }
    cleanup();
  });

  child.on('error', (err) => {
    cleanup();
    sendEvent({ type: 'error', error: err?.message || `Failed to launch ${chosen.label}` });
    if (!res.writableEnded) res.end();
  });

  child.on('close', (code) => {
    cleanup();
    if (stdoutBuf.trim()) handleJsonLine(stdoutBuf);
    if (!gotAnyText && fallbackResultText.trim()) {
      gotAnyText = true;
      sendEvent({ type: 'delta', text: fallbackResultText });
    }

    const afterSnap = collectWatchSnapshot(rootDir, activeWrappedPath);
    const changedFiles = diffWatchSnapshots(rootDir, beforeSnap, afterSnap);
    const cssOnly = changedFiles.length > 0 && changedFiles.every(f => f.endsWith('.css'));

    let undoId = '';
    if (changedFiles.length > 0) {
      undoId = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const files = changedFiles.map(relPath => {
        const fullPath = path.join(rootDir, relPath);
        return { fullPath, relPath, prev: beforeContents.has(fullPath) ? beforeContents.get(fullPath) : null };
      });
      undoStack.set(undoId, { id: undoId, rootDir, files });
      while (undoStack.size > MAX_UNDO_ENTRIES) {
        const oldestKey = undoStack.keys().next().value;
        undoStack.delete(oldestKey);
      }
    }

    if ((code !== 0 || deniedReason) && !gotAnyText) {
      const hint = deniedReason || stderrTail.trim().split('\n').slice(-2).join(' ').slice(0, 220);
      sendEvent({
        type: 'error',
        error: hint || `${chosen.label} exited with code ${code}.`,
      });
    } else {
      sendEvent({ type: 'done', changedFiles, cssOnly, undoId, sessionId: outSessionId });
    }
    if (!res.writableEnded) res.end();
  });

  if (useStdin) {
    try {
      child.stdin.write(stdinPayload);
      child.stdin.end();
    } catch {}
  } else {
    try { child.stdin.end(); } catch {}
  }
}
