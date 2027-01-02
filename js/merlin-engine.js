/* ========================================================================= */
/* MERLIN HIGH-SPEED GENERATIVE OS ENGINE (0ms parametric + 1ms RAM + Tabs)  */
/* Powers instant live desktop styling, adaptive color-family palettes,      */
/* browser-RAM archive queries (photos, stats, vault), optimistic CSS        */
/* shadow patches, and dynamically spawned 07+ native Windows XP tabs.       */
/* ========================================================================= */

const SURFACE_KEY = 'chatwrap-os-surface-v1';
const SHADOW_CSS_KEY = 'chatwrap-shadow-css-v1';
const CRT_KEY = 'chatwrap-live-crt-v2';
const CUSTOM_TABS_KEY = 'chatwrap-custom-tabs-v1';

export const CRT_DEFAULT = { bloom: 1.0, scanlines: 0.45, grain: 0.8, warp: 0 };

export const SURFACE_DEFAULT = {
  active: false,
  hue: 218,
  sat: 78,
  tint: 0,
  mode: 'luna',      // 'luna' | 'classic98' | 'midnight' | 'vapor'
  corners: 'xp',     // 'xp' | 'sharp'
  font: 'tahoma',    // 'tahoma' | 'mono' | 'serif'
  wallpaper: 'bliss',// 'bliss' | 'night' | 'teal98' | 'sunset'
};

export const VIBE_PRESETS = [
  { id: 'luna2001',  label: '2001 Blue',  swatch: '#0054e3', cfg: { active: false, hue: 218, sat: 78, tint: 0,  mode: 'luna',      corners: 'xp',    font: 'tahoma', wallpaper: 'bliss' } },
  { id: 'classic98', label: 'Win98 Teal', swatch: '#008080', cfg: { active: true,  hue: 180, sat: 64, tint: 0,  mode: 'classic98', corners: 'sharp', font: 'tahoma', wallpaper: 'teal98' } },
  { id: 'midnight',  label: 'Cybercafe',  swatch: '#1a2748', cfg: { active: true,  hue: 224, sat: 72, tint: 45, mode: 'midnight',  corners: 'sharp', font: 'mono',   wallpaper: 'night' } },
  { id: 'vapor',     label: 'Sunset',     swatch: '#e0589c', cfg: { active: true,  hue: 328, sat: 76, tint: 34, mode: 'vapor',     corners: 'xp',    font: 'tahoma', wallpaper: 'sunset' } },
  { id: 'olive',     label: 'XP Olive',   swatch: '#6b8e3d', cfg: { active: true,  hue: 92,  sat: 44, tint: 14, mode: 'luna',      corners: 'xp',    font: 'tahoma', wallpaper: 'bliss' } },
  { id: 'sakura',    label: 'Blush',      swatch: '#e57aa6', cfg: { active: true,  hue: 340, sat: 60, tint: 18, mode: 'luna',      corners: 'xp',    font: 'tahoma', wallpaper: 'bliss' } },
];

export const COLOR_FAMILIES = {
  pink: {
    name: 'pink', hue: 334, sat: 72, tint: 22,
    presets: [
      { label: 'Blush',    hue: 344, sat: 56, tint: 16 },
      { label: 'Rose',     hue: 334, sat: 72, tint: 22 },
      { label: 'Hot Pink', hue: 324, sat: 88, tint: 30 },
      { label: 'Berry',    hue: 312, sat: 66, tint: 24 },
    ],
  },
  rose: {
    name: 'rose', hue: 340, sat: 66, tint: 20,
    presets: [
      { label: 'Petal',    hue: 346, sat: 52, tint: 14 },
      { label: 'Rose',     hue: 340, sat: 66, tint: 20 },
      { label: 'Dusty',    hue: 338, sat: 42, tint: 14 },
      { label: 'Magenta',  hue: 326, sat: 84, tint: 28 },
    ],
  },
  green: {
    name: 'green', hue: 136, sat: 54, tint: 16,
    presets: [
      { label: 'Sage',     hue: 144, sat: 36, tint: 12 },
      { label: 'Olive',    hue: 96,  sat: 46, tint: 14 },
      { label: 'Forest',   hue: 148, sat: 62, tint: 22 },
      { label: 'Mint',     hue: 160, sat: 56, tint: 16 },
    ],
  },
  olive: {
    name: 'olive', hue: 94, sat: 46, tint: 14,
    presets: [
      { label: 'XP Olive', hue: 94,  sat: 46, tint: 14 },
      { label: 'Sage',     hue: 142, sat: 34, tint: 12 },
      { label: 'Moss',     hue: 112, sat: 50, tint: 18 },
      { label: 'Forest',   hue: 148, sat: 62, tint: 22 },
    ],
  },
  sage: {
    name: 'sage', hue: 144, sat: 36, tint: 12,
    presets: [
      { label: 'Sage',     hue: 144, sat: 36, tint: 12 },
      { label: 'Mint',     hue: 160, sat: 54, tint: 16 },
      { label: 'Olive',    hue: 96,  sat: 46, tint: 14 },
      { label: 'Pine',     hue: 152, sat: 58, tint: 20 },
    ],
  },
  purple: {
    name: 'purple', hue: 274, sat: 64, tint: 20,
    presets: [
      { label: 'Lavender', hue: 262, sat: 52, tint: 16 },
      { label: 'Violet',   hue: 274, sat: 66, tint: 22 },
      { label: 'Plum',     hue: 292, sat: 54, tint: 22 },
      { label: 'Neon',     hue: 280, sat: 86, tint: 30 },
    ],
  },
  lavender: {
    name: 'lavender', hue: 262, sat: 52, tint: 16,
    presets: [
      { label: 'Soft Lilac', hue: 264, sat: 44, tint: 14 },
      { label: 'Lavender',   hue: 262, sat: 52, tint: 16 },
      { label: 'Periwinkle', hue: 238, sat: 58, tint: 16 },
      { label: 'Violet',     hue: 276, sat: 68, tint: 22 },
    ],
  },
  violet: {
    name: 'violet', hue: 270, sat: 68, tint: 22,
    presets: [
      { label: 'Lavender', hue: 262, sat: 52, tint: 16 },
      { label: 'Violet',   hue: 270, sat: 68, tint: 22 },
      { label: 'Plum',     hue: 292, sat: 54, tint: 22 },
      { label: 'Indigo',   hue: 244, sat: 66, tint: 24 },
    ],
  },
  red: {
    name: 'red', hue: 356, sat: 72, tint: 20,
    presets: [
      { label: 'Coral',   hue: 8,   sat: 76, tint: 16 },
      { label: 'Crimson', hue: 356, sat: 72, tint: 20 },
      { label: 'Cherry',  hue: 348, sat: 80, tint: 24 },
      { label: 'Wine',    hue: 342, sat: 56, tint: 22 },
    ],
  },
  orange: {
    name: 'orange', hue: 24, sat: 80, tint: 18,
    presets: [
      { label: 'Peach',  hue: 18, sat: 66, tint: 14 },
      { label: 'Amber',  hue: 34, sat: 82, tint: 18 },
      { label: 'Burnt',  hue: 20, sat: 74, tint: 20 },
      { label: 'Gold',   hue: 44, sat: 76, tint: 14 },
    ],
  },
  gold: {
    name: 'gold', hue: 40, sat: 74, tint: 16,
    presets: [
      { label: 'Honey',  hue: 42, sat: 68, tint: 14 },
      { label: 'Gold',   hue: 40, sat: 78, tint: 16 },
      { label: 'Amber',  hue: 28, sat: 80, tint: 18 },
      { label: 'Bronze', hue: 30, sat: 54, tint: 18 },
    ],
  },
  teal: {
    name: 'teal', hue: 182, sat: 62, tint: 16,
    presets: [
      { label: 'Aqua',     hue: 188, sat: 66, tint: 16 },
      { label: 'Teal',     hue: 182, sat: 62, tint: 16 },
      { label: 'Win98',    hue: 180, sat: 64, tint: 24 },
      { label: 'Deep Sea', hue: 196, sat: 68, tint: 24 },
    ],
  },
  cyan: {
    name: 'cyan', hue: 192, sat: 72, tint: 16,
    presets: [
      { label: 'Ice',   hue: 198, sat: 64, tint: 14 },
      { label: 'Cyan',  hue: 192, sat: 72, tint: 16 },
      { label: 'Teal',  hue: 180, sat: 62, tint: 18 },
      { label: 'Cobalt',hue: 214, sat: 76, tint: 18 },
    ],
  },
  blue: {
    name: 'blue', hue: 218, sat: 78, tint: 14,
    presets: [
      { label: '2001 Luna', hue: 218, sat: 78, tint: 0  },
      { label: 'Cobalt',    hue: 224, sat: 82, tint: 18 },
      { label: 'Ice Blue',  hue: 204, sat: 66, tint: 14 },
      { label: 'Midnight',  hue: 230, sat: 68, tint: 36 },
    ],
  },
};

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ========================================================================= */
/* 1. PARAMETRIC OS SURFACE CSS GENERATOR (0ms live at 60fps)                */
/* ========================================================================= */

export function getSavedSurface() {
  try {
    const raw = localStorage.getItem(SURFACE_KEY);
    if (raw) return { ...SURFACE_DEFAULT, ...JSON.parse(raw) };
  } catch {}
  return { ...SURFACE_DEFAULT };
}

let lastSurfaceStructureKey = '';

function syncSurfaceVars(cfg) {
  const root = document.documentElement;
  if (!cfg || !cfg.active) {
    for (const k of ['--os-h', '--os-s', '--os-s-hi', '--os-s-lo', '--os-soft-s', '--os-pale-s', '--os-t-top', '--os-t-bot']) {
      root.style.removeProperty(k);
    }
    return;
  }
  const h = ((Number(cfg.hue) % 360) + 360) % 360;
  const s = Math.max(12, Math.min(95, Number(cfg.sat) || 70));
  const t = Math.max(0, Math.min(75, Number(cfg.tint) || 0)) / 100;
  root.style.setProperty('--os-h', String(h));
  root.style.setProperty('--os-s', `${s}%`);
  root.style.setProperty('--os-s-hi', `${Math.min(96, s + 8)}%`);
  root.style.setProperty('--os-s-lo', `${Math.min(95, s + 5)}%`);
  root.style.setProperty('--os-soft-s', `${Math.max(16, Math.round(s * 0.48))}%`);
  root.style.setProperty('--os-pale-s', `${Math.max(12, Math.round(s * 0.34))}%`);
  root.style.setProperty('--os-t-top', (t * 0.78).toFixed(3));
  root.style.setProperty('--os-t-bot', (t * 0.62).toFixed(3));
}

function buildSurfaceCss(cfg) {
  if (!cfg || !cfg.active) return '';
  const mode = cfg.mode || 'luna';
  const sharp = cfg.corners === 'sharp';
  const font = cfg.font || 'tahoma';
  const wp = cfg.wallpaper || 'bliss';
  const hasTint = Number(cfg.tint || 0) > 0.5;

  const isDark = mode === 'midnight';
  const is98 = mode === 'classic98';

  const fontRule = font === 'mono'
    ? `--font-ui: "SF Mono", Menlo, Consolas, monospace; --font-title: "SF Mono", Menlo, Consolas, monospace;`
    : (font === 'serif'
      ? `--font-ui: Georgia, "Times New Roman", serif; --font-title: Georgia, "Times New Roman", serif;`
      : '');

  let wpCss = '';
  if (wp === 'teal98') {
    wpCss = `body { background: #008080 !important; }`;
  } else if (wp === 'night') {
    wpCss = `body { background: linear-gradient(165deg, rgba(10, 16, 36, 0.86) 0%, rgba(16, 28, 56, 0.78) 60%, rgba(8, 22, 34, 0.90) 100%), url('assets/xp-bliss.jpg') center bottom / cover fixed no-repeat !important; }`;
  } else if (wp === 'sunset') {
    wpCss = `body { background: linear-gradient(155deg, rgba(255, 118, 166, 0.52) 0%, rgba(255, 174, 92, 0.44) 55%, rgba(74, 34, 118, 0.52) 100%), url('assets/xp-bliss.jpg') center bottom / cover fixed no-repeat !important; }`;
  } else if (hasTint) {
    wpCss = `body { background: linear-gradient(155deg, hsla(var(--os-h), var(--os-s-hi), 72%, var(--os-t-top)) 0%, hsla(var(--os-h), var(--os-s), 46%, var(--os-t-bot)) 100%), url('assets/xp-bliss.jpg') center bottom / cover fixed no-repeat !important; }`;
  }

  const darkOverrides = isDark ? `
:root {
  --xp-blue: hsl(var(--os-h), var(--os-s), 52%);
  --xp-navy: hsl(var(--os-h), var(--os-s-hi), 76%);
  --xp-beige: #131926;
  --xp-border: #2f3e5c;
  --ink: #e4ecfb;
  --muted: #93a4c4;
}
.xp-window, .viewer-win, .aim-win, .xp-agent-drawer {
  background: #131926 !important;
  color: #e4ecfb !important;
}
.xp-toolbar, .map-controls-bar, .timeline-box, .side-panel, .lm-slideshow, .pr-card, .vault-toolbar, .aim-log-well, .agent-log, .agent-input, .xp-addr-input, .mw-card, .mw-pr-item, .cw-custom-panel {
  background: #1a2233 !important;
  color: #e4ecfb !important;
  border-color: #324466 !important;
}
.xp-tab, .xp-btn, .m-pill, .lm-dot-btn, .agent-chip, .mw-btn, .mw-preset {
  background: linear-gradient(180deg, #24304a 0%, #192236 100%) !important;
  color: #dde7fa !important;
  border-color: #3b4f75 !important;
}
.xp-infobar, .agent-bubble {
  background: #222a3d !important;
  color: #eef3ff !important;
  border-color: #465a80 !important;
}
.agent-bubble::after { border-color: transparent #222a3d transparent transparent !important; }
.agent-bubble::before { border-color: transparent #465a80 transparent transparent !important; }
.agent-body .agent-quote, .mw-pr-quote, .agent-body code {
  background: #121826 !important;
  color: #cddaf5 !important;
  border-color: #35496d !important;
}
.agent-body strong, .mw-title, .mw-pr-rule, .agent-welcome-title { color: #90b8ff !important; }
` : (is98 ? `
:root {
  --xp-blue: #000080;
  --xp-navy: #000060;
  --xp-beige: #c0c0c0;
  --xp-border: #808080;
  --ink: #111111;
  --muted: #404040;
}
.xp-window, .xp-agent-drawer, .viewer-win, .aim-win {
  background: #c0c0c0 !important;
  border: 2px solid #808080 !important;
  box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #404040, 6px 6px 0 rgba(0,0,0,0.28) !important;
}
.xp-titlebar, .viewer-bar, .aim-win-bar, .lm-slide-head, .agent-head {
  background: linear-gradient(90deg, #000080 0%, #1084d0 100%) !important;
}
.xp-taskbar {
  background: #c0c0c0 !important;
  border-top: 2px solid #ffffff !important;
}
.xp-start-btn, .xp-tb-pill, .xp-tray {
  background: #c0c0c0 !important;
  color: #111111 !important;
  text-shadow: none !important;
  border: 2px outset #ffffff !important;
}
.xp-tb-pill.on {
  background: #dfdfdf !important;
  border-style: inset !important;
}
` : `
:root {
  --xp-blue: hsl(var(--os-h), var(--os-s), 48%);
  --xp-navy: hsl(var(--os-h), var(--os-s-lo), 27%);
  --xp-beige: hsl(var(--os-h), var(--os-pale-s), 96%);
  --xp-border: hsl(var(--os-h), var(--os-soft-s), 70%);
}
.xp-titlebar, .viewer-bar, .aim-win-bar, .lm-slide-head, .agent-head {
  background: linear-gradient(180deg,
    hsl(var(--os-h), var(--os-s-hi), 73%) 0%,
    hsl(var(--os-h), var(--os-s), 56%) 14%,
    hsl(var(--os-h), var(--os-s), 47%) 52%,
    hsl(var(--os-h), var(--os-s-lo), 40%) 88%,
    hsl(var(--os-h), var(--os-s-lo), 32%) 100%) !important;
}
.xp-window, .viewer-win, .aim-win, .xp-agent-drawer {
  border-color: hsl(var(--os-h), var(--os-s), 48%) !important;
  box-shadow: 0 14px 36px hsla(var(--os-h), var(--os-s), 16%, 0.36), inset 0 0 0 1px hsl(var(--os-h), var(--os-s-hi), 76%) !important;
}
.xp-btn.on, .lm-dot-btn.on, .xp-agent-toggle, .agent-send-btn, .mw-btn.primary {
  background: linear-gradient(180deg, hsl(var(--os-h), var(--os-s-hi), 68%) 0%, hsl(var(--os-h), var(--os-s), 48%) 62%, hsl(var(--os-h), var(--os-s-lo), 38%) 100%) !important;
  border-color: hsl(var(--os-h), var(--os-s-lo), 27%) !important;
}
.xp-panel-head, .aim-buddy-head, .lm-card-head, .pr-head {
  background: linear-gradient(90deg, #ffffff 0%, hsl(var(--os-h), var(--os-pale-s), 93%) 55%, hsl(var(--os-h), var(--os-soft-s), 86%) 100%) !important;
  border-bottom-color: hsl(var(--os-h), var(--os-soft-s), 74%) !important;
}
.xp-chat-strip, .agent-merlin-stage {
  background: linear-gradient(180deg, hsl(var(--os-h), var(--os-pale-s), 94%) 0%, hsl(var(--os-h), var(--os-soft-s), 87%) 100%) !important;
  border-bottom-color: hsl(var(--os-h), var(--os-soft-s), 72%) !important;
}
.xp-agent-drawer {
  background: hsl(var(--os-h), var(--os-pale-s), 96%) !important;
}
.xp-taskbar {
  background: linear-gradient(180deg,
    hsl(var(--os-h), var(--os-s), 60%) 0%,
    hsl(var(--os-h), var(--os-s-hi), 72%) 8%,
    hsl(var(--os-h), var(--os-s), 48%) 18%,
    hsl(var(--os-h), var(--os-s), 43%) 58%,
    hsl(var(--os-h), var(--os-s-lo), 35%) 92%,
    hsl(var(--os-h), var(--os-s-lo), 28%) 100%) !important;
}
.xp-tb-pill {
  background: linear-gradient(180deg, hsl(var(--os-h), var(--os-s), 60%) 0%, hsl(var(--os-h), var(--os-s), 44%) 100%) !important;
  border-color: hsl(var(--os-h), var(--os-s-lo), 30%) !important;
}
.xp-tb-pill.on {
  background: linear-gradient(180deg, hsl(var(--os-h), var(--os-s-lo), 32%) 0%, hsl(var(--os-h), var(--os-s), 40%) 24%, hsl(var(--os-h), var(--os-s), 44%) 84%, hsl(var(--os-h), var(--os-s-lo), 34%) 100%) !important;
  border-color: hsl(var(--os-h), var(--os-s-lo), 22%) !important;
}
.xp-tray {
  background: linear-gradient(180deg, hsl(var(--os-h), var(--os-s), 66%) 0%, hsl(var(--os-h), var(--os-s-hi), 74%) 12%, hsl(var(--os-h), var(--os-s), 52%) 88%, hsl(var(--os-h), var(--os-s), 42%) 100%) !important;
  border-left-color: hsl(var(--os-h), var(--os-s-lo), 33%) !important;
}
`);

  const sharpCss = sharp ? `
.xp-window, .xp-agent-drawer, .xp-btn, .xp-tab, .xp-tb-pill, .side-panel, .lm-slideshow, .pr-card, .mw-card, .mw-btn, .mw-preset, .agent-chip, .agent-bubble, .xp-agent-toggle, .agent-send-btn {
  border-radius: 0 !important;
}
` : '';

  return `
:root { ${fontRule} }
${wpCss}
${darkOverrides}
${sharpCss}
`;
}

export function applyOsSurface(cfg, persist = false) {
  let styleEl = document.getElementById('chatwrap-live-theme');
  if (!cfg || !cfg.active) {
    styleEl?.remove();
    lastSurfaceStructureKey = '';
    syncSurfaceVars(null);
    if (persist) {
      try { localStorage.removeItem(SURFACE_KEY); } catch {}
    }
    return;
  }
  syncSurfaceVars(cfg);
  // Only re-parse stylesheet when structural mode changes (never during continuous hue/sat/tint slider drags!)
  const structKey = `${cfg.mode || 'luna'}|${cfg.corners || 'xp'}|${cfg.font || 'tahoma'}|${cfg.wallpaper || 'bliss'}|${Number(cfg.tint || 0) > 0.5 ? 1 : 0}`;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'chatwrap-live-theme';
    document.head.appendChild(styleEl);
    lastSurfaceStructureKey = '';
  }
  if (structKey !== lastSurfaceStructureKey) {
    styleEl.textContent = buildSurfaceCss(cfg);
    lastSurfaceStructureKey = structKey;
  }
  if (persist) {
    try { localStorage.setItem(SURFACE_KEY, JSON.stringify(cfg)); } catch {}
  }
}

/* ========================================================================= */
/* 2. OPTIMISTIC SHADOW CSS PATCH (preview novel LLM CSS before keeping)     */
/* ========================================================================= */

export function applyShadowCss(cssText, persist = false) {
  let el = document.getElementById('chatwrap-shadow-patch');
  const clean = String(cssText || '').trim();
  if (!clean) {
    el?.remove();
    if (persist) {
      try { localStorage.removeItem(SHADOW_CSS_KEY); } catch {}
    }
    return;
  }
  if (!el) {
    el = document.createElement('style');
    el.id = 'chatwrap-shadow-patch';
    document.head.appendChild(el);
  }
  el.textContent = clean;
  if (persist) {
    try { localStorage.setItem(SHADOW_CSS_KEY, clean); } catch {}
  }
}

export function getSavedCrt() {
  try {
    const raw = localStorage.getItem(CRT_KEY);
    if (raw) return { ...CRT_DEFAULT, ...JSON.parse(raw) };
  } catch {}
  return { ...CRT_DEFAULT };
}

export function applyLiveCrt(cfg, persist = false) {
  const root = document.documentElement;
  if (!cfg) {
    root.style.removeProperty('--crt-bloom');
    root.style.removeProperty('--crt-scanlines');
    root.style.removeProperty('--crt-grain');
    if (window.__crtWarp) window.__crtWarp.reset();
    if (persist) {
      try { localStorage.removeItem(CRT_KEY); } catch {}
    }
    return;
  }
  root.style.setProperty('--crt-bloom', String(Number(cfg.bloom).toFixed(2)));
  root.style.setProperty('--crt-scanlines', String(Number(cfg.scanlines).toFixed(2)));
  root.style.setProperty('--crt-grain', String(Number(cfg.grain).toFixed(2)));
  if (window.__crtWarp && cfg.warp !== undefined) {
    window.__crtWarp.update({ warp: Number(cfg.warp) });
  }
  if (persist) {
    try { localStorage.setItem(CRT_KEY, JSON.stringify(cfg)); } catch {}
  }
}

/* ========================================================================= */
/* 3. COMPOSABLE GENERATIVE CUSTOM TABS (spawn real 07+ XP tabs from JSON)   */
/* ========================================================================= */

function loadSavedTabs() {
  try {
    const raw = localStorage.getItem(CUSTOM_TABS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCustomTabSpec(spec) {
  const list = loadSavedTabs().filter(t => t.id !== spec.id);
  list.push(spec);
  try { localStorage.setItem(CUSTOM_TABS_KEY, JSON.stringify(list.slice(-4))); } catch {}
}

function deleteSavedTabSpec(id) {
  const list = loadSavedTabs().filter(t => t.id !== id);
  try { localStorage.setItem(CUSTOM_TABS_KEY, JSON.stringify(list)); } catch {}
}

export function removeCustomTab(rawId) {
  const id = `custom-${String(rawId).replace(/^custom-/, '').replace(/[^a-z0-9-]/gi, '')}`;
  document.querySelector(`.xp-tab[data-view="${id}"]`)?.remove();
  document.getElementById(`view-${id}`)?.remove();
  window.__chatwrapApp?.unregisterView?.(id);
  deleteSavedTabSpec(id);
  if (!document.querySelector('.xp-view.active')) {
    window.__chatwrapApp?.switchView?.('map');
  }
}

export function mountCustomTab(rawSpec, { activate = true, persist = false } = {}) {
  const app = window.__chatwrapApp;
  const tabBar = document.querySelector('.xp-jump-tabs');
  const stage = document.querySelector('.xp-stage');
  if (!tabBar || !stage || !rawSpec) return null;

  const cleanSlug = String(rawSpec.id || rawSpec.title || 'custom')
    .toLowerCase()
    .replace(/^custom-/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'custom';
  const viewId = `custom-${cleanSlug}`;
  const title = String(rawSpec.title || '07 Custom').slice(0, 28);
  const subtitle = String(rawSpec.subtitle || 'Built live by Merlin').slice(0, 120);
  const blocks = Array.isArray(rawSpec.blocks) ? rawSpec.blocks : [];

  const normalized = { id: viewId, title, subtitle, blocks };
  if (persist) saveCustomTabSpec(normalized);

  // Replace existing tab/view if same id
  document.querySelector(`.xp-tab[data-view="${viewId}"]`)?.remove();
  document.getElementById(`view-${viewId}`)?.remove();

  // Add real tab button in Explorer toolbar
  const tabBtn = document.createElement('button');
  tabBtn.type = 'button';
  tabBtn.className = 'xp-tab xp-tab-custom';
  tabBtn.dataset.view = viewId;
  tabBtn.setAttribute('role', 'tab');
  tabBtn.setAttribute('aria-selected', 'false');
  tabBtn.innerHTML = `<span>${esc(title)}</span><span class="xp-tab-x" title="Close tab" aria-label="Close tab">×</span>`;
  tabBtn.addEventListener('click', (e) => {
    if (e.target.closest('.xp-tab-x')) {
      e.stopPropagation();
      removeCustomTab(viewId);
      return;
    }
    app?.switchView?.(viewId);
  });
  tabBar.appendChild(tabBtn);

  // Build native XP view section
  const sec = document.createElement('section');
  sec.className = 'xp-view cw-custom-view';
  sec.id = `view-${viewId}`;
  sec.dataset.label = title;

  const isSaved = loadSavedTabs().some(t => t.id === viewId);
  sec.innerHTML = `
    <div class="cw-custom-shell">
      <div class="cw-custom-head">
        <div>
          <h2 class="cw-custom-title">${esc(title)}</h2>
          <div class="cw-custom-sub">${esc(subtitle)}</div>
        </div>
        <div class="cw-custom-head-acts">
          <button type="button" class="xp-btn" data-cw-save>${isSaved ? 'Saved ✓' : 'Save Tab'}</button>
          <button type="button" class="xp-btn" data-cw-close>Close ×</button>
        </div>
      </div>
      <div class="cw-custom-grid" id="cw-grid-${viewId}"></div>
    </div>
  `;

  const grid = sec.querySelector(`#cw-grid-${viewId}`);
  for (const blk of blocks.slice(0, 8)) {
    const panel = document.createElement('div');
    panel.className = `cw-custom-panel ${blk.wide ? 'is-wide' : ''}`;
    if (blk.kind === 'stat-strip' && Array.isArray(blk.items)) {
      panel.classList.add('is-wide');
      panel.innerHTML = `
        ${blk.title ? `<div class="xp-panel-head compact"><span class="xp-panel-title">${esc(blk.title)}</span></div>` : ''}
        <div class="cw-stat-strip">
          ${blk.items.slice(0, 5).map(it => `
            <div class="cw-kpi">
              <div class="cw-kpi-val">${esc(it.value)}</div>
              <div class="cw-kpi-lbl">${esc(it.label)}</div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (blk.kind === 'bar-chart' && Array.isArray(blk.items)) {
      const maxVal = Math.max(1, ...blk.items.map(i => Number(i.value) || 0));
      panel.innerHTML = `
        <div class="xp-panel-head compact"><span class="xp-panel-title">${esc(blk.title || 'Breakdown')}</span></div>
        <div class="cw-bars">
          ${blk.items.slice(0, 10).map(it => {
            const pct = Math.max(4, Math.round(((Number(it.value) || 0) / maxVal) * 100));
            const color = it.color || 'var(--xp-blue, #0054e3)';
            return `
              <div class="cw-bar-row">
                <span class="cw-bar-lbl">${esc(it.label)}</span>
                <div class="cw-bar-track"><div class="cw-bar-fill" style="width:${pct}%;background:${esc(color)}"></div></div>
                <span class="cw-bar-val">${esc(it.display || it.value)}</span>
              </div>
            `;
          }).join('')}
        </div>
      `;
    } else if (blk.kind === 'quote-wall' && Array.isArray(blk.items)) {
      panel.innerHTML = `
        <div class="xp-panel-head compact"><span class="xp-panel-title">${esc(blk.title || 'Receipts')}</span></div>
        <div class="cw-quotes">
          ${blk.items.slice(0, 8).map(q => `
            <div class="cw-quote-item">
              <div class="cw-quote-txt">"${esc(q.quote || q.text || '')}"</div>
              <div class="cw-quote-meta">${esc(q.who || '')}${q.date ? ` · ${esc(q.date)}` : ''}${q.tag ? ` · ${esc(q.tag)}` : ''}</div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (blk.kind === 'photo-collage' && Array.isArray(blk.items)) {
      panel.classList.add('is-wide');
      panel.innerHTML = `
        <div class="xp-panel-head compact"><span class="xp-panel-title">${esc(blk.title || 'Snapshots')}</span></div>
        <div class="cw-collage">
          ${blk.items.slice(0, 8).map(ph => `
            <button type="button" class="cw-ph-card" data-src="${esc(ph.src || '')}">
              <img src="${esc(ph.src || '')}" alt="${esc(ph.caption || '')}" loading="lazy" decoding="async">
              <span>${esc(ph.caption || ph.city || ph.date || '')}</span>
            </button>
          `).join('')}
        </div>
      `;
      panel.querySelectorAll('.cw-ph-card').forEach(btn => {
        btn.addEventListener('click', () => {
          window.__chatwrapApp?.openPhotoBySrc?.(btn.dataset.src);
        });
      });
    } else {
      panel.innerHTML = `
        <div class="xp-panel-head compact"><span class="xp-panel-title">${esc(blk.title || 'Notes')}</span></div>
        <div class="cw-text-body">${esc(blk.text || '')}</div>
      `;
    }
    grid.appendChild(panel);
  }

  sec.querySelector('[data-cw-save]')?.addEventListener('click', (e) => {
    saveCustomTabSpec(normalized);
    e.currentTarget.textContent = 'Saved ✓';
  });
  sec.querySelector('[data-cw-close]')?.addEventListener('click', () => {
    removeCustomTab(viewId);
  });

  stage.appendChild(sec);
  app?.registerView?.(viewId);
  if (activate) app?.switchView?.(viewId);
  return viewId;
}

export function restoreSavedCustomTabs() {
  const saved = loadSavedTabs();
  for (const spec of saved) {
    mountCustomTab(spec, { activate: false, persist: false });
  }
}

/* ========================================================================= */
/* 4. INSTANT 0ms–1ms BROWSER-RAM INTENT ROUTER                              */
/* ========================================================================= */

const MONTH_NAMES = [
  ['jan', 'january', '01'], ['feb', 'february', '02'], ['mar', 'march', '03'],
  ['apr', 'april', '04'],   ['may', 'may', '05'],      ['jun', 'june', '06'],
  ['jul', 'july', '07'],    ['aug', 'august', '08'],   ['sep', 'september', '09'],
  ['oct', 'october', '10'], ['nov', 'november', '11'], ['dec', 'december', '12'],
];

function detectMonthInText(m, year = 2026) {
  const iso = m.match(/\b(20\d{2}-\d{2})\b/);
  if (iso) return { ym: iso[1], idx: Number(iso[1].slice(5, 7)) - 1 };
  for (let i = 0; i < MONTH_NAMES.length; i++) {
    const [short, full, num] = MONTH_NAMES[i];
    if (new RegExp(`\\b(${short}|${full})\\b`).test(m)) {
      return { ym: `${year}-${num}`, idx: i };
    }
  }
  return null;
}

function detectMemberInText(m, members) {
  if (!Array.isArray(members)) return null;
  for (const mem of members) {
    const id = String(mem.id || '').toLowerCase();
    const lbl = String(mem.label || '').toLowerCase();
    if (lbl.length > 1 && new RegExp(`\\b${lbl}\\b`).test(m)) return mem;
    if (id && new RegExp(`\\b${id}('s)?\\b`).test(m)) return mem;
  }
  return null;
}

export async function tryInstantMerlinAction(message, ctx) {
  const raw = String(message || '').trim();
  const m = raw.toLowerCase();
  if (!m || m.length > 160) return null;

  const app = window.__chatwrapApp;
  const data = app?.data;
  const members = app?.members || [];
  const year = ctx?.year || data?.meta?.year || 2026;

  // A. Revert / reset visual theme or shadow patch
  const wantsRevert = /\b(turn it back|change it back|go back to blue|back to blue|original blue|default blue|reset (the )?(color|theme|pink|green|blue|vibe|look|style)|undo (the )?(pink|green|color|theme|style)|hate this|don'?t love this)\b/.test(m);
  if (wantsRevert && !/\b(principle|photo|highlight|tab)\b/.test(m)) {
    applyOsSurface(null, true);
    applyShadowCss('', true);
    return {
      text: 'Done. Put the whole desktop right back to classic 2001 blue. The mixer is right here if you want to dial in a softer tint yourself:',
      widget: { type: 'theme-picker', hue: 218, sat: 78, tint: 0, label: 'Desktop Color Mixer', presets: COLOR_FAMILIES.blue.presets },
      mood: 'Back to classic 2001 blue.',
    };
  }

  // B. Parametric OS Studio: sharp corners, mono font, dark/midnight mode, Win98 Classic, sunset vibe
  const wants98 = /\b(win ?98|windows 98|classic 98|classic gray|classic grey|retro 98|teal desktop)\b/.test(m);
  const wantsDark = /\b(dark mode|midnight|night mode|cybercafe|cyber cafe)\b/.test(m);
  const wantsSharp = /\b(sharp corners|square corners|no rounded|sharp edges|boxy)\b/.test(m);
  const wantsMono = /\b(mono font|monospace|sf mono|terminal font|pixel font)\b/.test(m);
  const wantsVibePicker = /\b(os studio|theme studio|vibe presets|change vibe|restyle)\b/.test(m);

  if ((wants98 || wantsDark || wantsSharp || wantsMono || wantsVibePicker) && !/\b(photo|principle|rule|quote|highlight|tab)\b/.test(m)) {
    const cur = { ...getSavedSurface(), active: true };
    let line = 'Pulled up the OS desktop controls so you can tweak the chrome live:';
    if (wants98) {
      Object.assign(cur, VIBE_PRESETS[1].cfg);
      line = 'Switched the desk over to classic Windows 98 teal & sharp bevels. Tweak or lock it in below:';
    } else if (wantsDark) {
      Object.assign(cur, VIBE_PRESETS[2].cfg);
      line = 'Dimmed the room into midnight cybercafe mode. Slide anything you want below:';
    } else {
      if (wantsSharp) { cur.corners = 'sharp'; line = 'Squared off every window corner on the desktop. Tune the rest right here:'; }
      if (wantsMono) { cur.font = 'mono'; line = 'Switched the OS chrome over to monospace. Tune the rest right here:'; }
    }
    applyOsSurface(cur, false);
    return {
      text: line,
      widget: { type: 'os-studio', surface: cur },
      mood: 'Tweak the desktop chrome live, then hit Apply.',
    };
  }

  // C. Pure color / shade tweak (with color-family adaptive presets!)
  const foundColorKey = Object.keys(COLOR_FAMILIES).find(k => new RegExp(`\\b${k}\\b`).test(m));
  const hasColorIntent = /\b(make it|make the|turn it|change (the )?(color|colour|theme|desktop|ui)|try|tint|theme|color|colour|shade|hue|pastel)\b/.test(m);
  const nonVisualTopic = /\b(photo|pic|picture|principle|rule|quote|highlight|burst|month|map|tab|caption|leaderboard|vault|link|spotify|text|msg)\b/.test(m);

  if (!nonVisualTopic && (foundColorKey || (hasColorIntent && /\b(color|colour|theme|shade|hue|pastel)\b/.test(m)))) {
    const fam = foundColorKey ? COLOR_FAMILIES[foundColorKey] : COLOR_FAMILIES.pink;
    const isPastel = /\b(soft|pastel|light|subtle|blush|pale)\b/.test(m);
    const cur = {
      ...getSavedSurface(),
      active: true,
      mode: 'luna',
      hue: fam.hue,
      sat: isPastel ? Math.max(36, fam.sat - 18) : fam.sat,
      tint: isPastel ? 12 : fam.tint,
    };
    applyOsSurface(cur, false);
    return {
      text: `Yes! Slide around to find the exact ${fam.name} you want. The desktop updates live as you drag, then hit Apply to keep it:`,
      widget: {
        type: 'theme-picker',
        hue: cur.hue,
        sat: cur.sat,
        tint: cur.tint,
        presets: fam.presets,
        label: `Dial in your ${fam.name}`,
      },
      mood: 'Slide until the shade feels right, then hit Apply.',
    };
  }

  // D. Pure CRT / monitor optics tweak
  const hasCrtIntent = /\b(crt|glow|bloom|scanline|scanlines|grain|shimmer|warp|monitor glass|tube)\b/.test(m);
  if (!nonVisualTopic && hasCrtIntent) {
    const cur = getSavedCrt();
    if (/\b(soft|less|lower|down|calm|reduce|lighter|subtle)\b/.test(m)) {
      if (/\b(glow|bloom)\b/.test(m)) cur.bloom = Math.max(0.2, +(cur.bloom - 0.35).toFixed(2));
      else if (/\bscanline/.test(m)) cur.scanlines = Math.max(0.1, +(cur.scanlines - 0.2).toFixed(2));
      else if (/\bgrain\b/.test(m)) cur.grain = Math.max(0.2, +(cur.grain - 0.3).toFixed(2));
      else { cur.bloom = 0.65; cur.scanlines = 0.30; }
      applyLiveCrt(cur, false);
    } else if (/\b(more|boost|higher|up|stronger|heavy)\b/.test(m)) {
      if (/\b(glow|bloom)\b/.test(m)) cur.bloom = Math.min(1.6, +(cur.bloom + 0.3).toFixed(2));
      else if (/\bscanline/.test(m)) cur.scanlines = Math.min(1.0, +(cur.scanlines + 0.2).toFixed(2));
      else if (/\bgrain\b/.test(m)) cur.grain = Math.min(1.2, +(cur.grain + 0.25).toFixed(2));
      applyLiveCrt(cur, false);
    } else if (/\b(reset|default|original)\b/.test(m)) {
      applyLiveCrt(null, true);
    }
    return {
      text: 'Sure thing. Pulled the monitor dials forward so you can tune the glass live:',
      widget: { type: 'crt-tuner', ...cur },
      mood: 'Slide the glass dials until it sits right.',
    };
  }

  // E. Instant Navigation (0ms)
  const navVerb = /^(go to|open|jump to|show me|switch to|take me to)\b/.test(m);
  if (navVerb) {
    const viewMap = [
      [/\b(map|timeline|atlas)\b/, 'map', '01 Map'],
      [/\b(photos?|gallery|camera roll)\b/, 'photos', '02 Photos'],
      [/\b(vault|links?|files?)\b/, 'vault', '03 Vault'],
      [/\b(highlights?|aim|bursts?)\b/, 'aim', '04 Highlights'],
      [/\b(principles?|rules?|wall)\b/, 'principles', '05 Principles'],
      [/\b(share|studio|video|movie)\b/, 'share', '06 Share'],
    ];
    const moMatch = detectMonthInText(m, year);
    for (const [re, vid, label] of viewMap) {
      if (re.test(m)) {
        app?.switchView?.(vid);
        if (moMatch && vid === 'map') {
          setTimeout(() => document.querySelectorAll('.m-pill')[moMatch.idx]?.click(), 70);
        }
        return {
          text: moMatch && vid === 'map' ? `Jumped straight to ${moMatch.ym} on the map.` : `Opened ${label}.`,
          mood: `Now in ${label}.`,
        };
      }
    }
    if (moMatch) {
      app?.switchView?.('map');
      setTimeout(() => document.querySelectorAll('.m-pill')[moMatch.idx]?.click(), 70);
      return {
        text: `Jumped the map straight to ${moMatch.ym}.`,
        mood: `Looking at ${moMatch.ym}.`,
      };
    }
  }

  // F. Instant Browser-RAM Photo Picker / Hero Photo Swap (1ms)
  if (data && Array.isArray(data.photos) && data.photos.length) {
    const wantsPhotoSwap = /\b(swap|change|replace|pick|choose)\b/.test(m) && /\b(photo|pic|picture|shot|image)\b/.test(m);
    const wantsPhotoBrowse = /\b(show|find|pull|see)\b/.test(m) && /\b(photos?|pics?|pictures?|shots?)\b/.test(m);
    if (wantsPhotoSwap || wantsPhotoBrowse) {
      const moObj = detectMonthInText(m, year);
      const targetYm = moObj ? moObj.ym : (wantsPhotoSwap && ctx?.activeMonth ? ctx.activeMonth : '');
      const mem = detectMemberInText(m, members);
      const cityHit = (data.worldCities || []).find(c => m.includes(String(c.city || '').toLowerCase()));

      let pool = data.photos.slice();
      if (targetYm) pool = pool.filter(p => String(p.date || '').startsWith(targetYm) || p.month === targetYm);
      if (mem) pool = pool.filter(p => String(p.who || '').toLowerCase() === mem.id.toLowerCase());
      if (cityHit) pool = pool.filter(p => String(p.city || '').toLowerCase() === cityHit.city.toLowerCase());
      if (!pool.length) pool = data.photos.slice();

      // Deduplicate by src so every thumbnail is distinct, prioritize highest reacts
      pool.sort((a, b) => (Number(b.reacts) || 0) - (Number(a.reacts) || 0));
      const unique = [];
      const seenSrc = new Set();
      for (const p of pool) {
        if (!p.src || seenSrc.has(p.src)) continue;
        seenSrc.add(p.src);
        unique.push({ src: p.src, caption: p.caption || p.city || p.date, date: p.date || '', city: p.city || '', who: p.who || '' });
        if (unique.length >= 6) break;
      }

      if (unique.length) {
        const scopeDesc = [
          mem ? `${mem.label}'s` : '',
          cityHit ? cityHit.city : '',
          targetYm || '',
        ].filter(Boolean).join(' ');
        const swapMonth = targetYm || ctx?.activeMonth || `${year}-01`;
        return {
          text: wantsPhotoSwap
            ? `Pulled ${unique.length} shots from ${swapMonth}. Click any photo to lock it in as the hero shot instantly:`
            : `Pulled ${unique.length} top ${scopeDesc || 'archive'} shots straight from the box. Click one to use it for ${swapMonth}:`,
          widget: { type: 'photo-picker', month: swapMonth, items: unique, directApply: true },
          mood: 'Click any shot to pin it live.',
        };
      }
    }
  }

  // G. Instant Browser-RAM Stats / Leaderboard / Head-to-Head + Spawnable Custom Tab (1ms)
  if (data && Array.isArray(data.daily) && data.daily.length) {
    const wantsStats = /\b(who (texted|talked|sent)|most messages|leaderboard|busiest day|busiest month|compare|head[- ]to[- ]head|stats|tally)\b/.test(m);
    const wantsTab = /\b(add a tab|new tab|make a tab|build a tab|create a tab|tab for)\b/.test(m);

    if (wantsStats && !wantsTab) {
      const counts = members.map(mem => {
        let sum = 0;
        for (const d of data.daily) sum += Number(d[mem.id] || 0);
        return { label: mem.label, value: sum, color: mem.color };
      }).sort((a, b) => b.value - a.value);

      const busiest = data.daily.reduce((best, d) => (Number(d.total || 0) > Number(best.total || 0) ? d : best), data.daily[0]);
      const totalMsgs = data.totals?.messages || counts.reduce((s, x) => s + x.value, 0);
      const top = counts[0];

      const customTabSpec = {
        id: 'stats-board',
        title: '07 Stats',
        subtitle: `${data.meta?.title || 'Archive'} ${year} — live breakdown built by Merlin`,
        blocks: [
          {
            kind: 'stat-strip',
            items: [
              { label: 'TOTAL TEXTS', value: Number(totalMsgs).toLocaleString() },
              { label: 'TOP TALKER', value: `${top?.label || '—'} (${top?.value?.toLocaleString() || 0})` },
              { label: 'BUSIEST DAY', value: `${busiest.date} (${busiest.total})` },
              { label: 'CITIES', value: String((data.worldCities || []).length) },
            ],
          },
          { kind: 'bar-chart', title: 'Messages by Member', items: counts.map(c => ({ ...c, display: c.value.toLocaleString() })) },
          {
            kind: 'bar-chart',
            title: 'Top Cities by Photos',
            items: (data.worldCities || []).slice(0, 6).map(c => ({ label: c.city, value: c.count, display: `${c.count} shots` })),
          },
        ],
      };

      return {
        text: `${top?.label || 'Top member'} leads the year with ${top?.value?.toLocaleString() || 0} texts. Busiest single day was ${busiest.date} (${busiest.total} messages).`,
        widget: {
          type: 'stat-card',
          title: `${year} Tally Sheet`,
          bars: counts,
          foot: `Busiest day: ${busiest.date} (${busiest.total} texts)`,
          spawnTab: customTabSpec,
        },
        mood: 'Pulled straight from the tally sheet.',
      };
    }

    // Instant Vault Filter (1ms)
    const wantsVault = /\b(vault|links?|spotify|music|maps|youtube|letterboxd|saved)\b/.test(m) && /\b(show|find|filter|pull|what|list)\b/.test(m);
    if (wantsVault) {
      await app?.ensureVaultLoaded?.();
      const vd = app?.getVault?.();
      const links = vd?.links || [];
      if (links.length) {
        const mem = detectMemberInText(m, members);
        const terms = m.replace(/\b(show|find|filter|pull|what|list|me|the|all|our|in|from|vault|links?|saved|of)\b/g, '').trim().split(/\s+/).filter(w => w.length >= 3);
        let hits = links.filter(lk => {
          if (mem && String(lk.who || '').toLowerCase() !== mem.id.toLowerCase()) return false;
          if (!terms.length) return true;
          const hay = `${lk.cat || ''} ${lk.dom || ''} ${lk.note || ''} ${lk.url || ''}`.toLowerCase();
          return terms.some(t => hay.includes(t));
        });
        if (!hits.length) hits = links.slice(0, 5);
        return {
          text: `Found ${hits.length} link${hits.length === 1 ? '' : 's'} sitting in the Vault:`,
          widget: {
            type: 'vault-list',
            items: hits.slice(0, 5).map(lk => ({
              dom: lk.dom || '',
              note: lk.note || lk.url || '',
              who: lk.who || '',
              date: lk.date || '',
              url: lk.url || '',
            })),
          },
          mood: 'Pulled right out of the Vault.',
        };
      }
    }
  }

  return null;
}

/* ========================================================================= */
/* 5. BOOT RESTORE (re-apply saved theme, shadow CSS, CRT, and custom tabs)  */
/* ========================================================================= */

export function bootMerlinEngine() {
  const savedSurface = getSavedSurface();
  if (savedSurface.active) applyOsSurface(savedSurface, false);

  try {
    const savedShadow = localStorage.getItem(SHADOW_CSS_KEY);
    if (savedShadow) applyShadowCss(savedShadow, false);
  } catch {}

  try {
    const savedCrt = localStorage.getItem(CRT_KEY);
    if (savedCrt) applyLiveCrt(JSON.parse(savedCrt), false);
  } catch {}

  // Restore saved custom tabs once wrapped.js has registered window.__chatwrapApp
  const waitRestore = (tries = 0) => {
    if (window.__chatwrapApp) {
      restoreSavedCustomTabs();
    } else if (tries < 25) {
      setTimeout(() => waitRestore(tries + 1), 80);
    }
  };
  waitRestore();
}
