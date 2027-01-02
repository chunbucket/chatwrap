/* ========================================================================= */
/* MERLIN OS SHELL (127.0.0.1 only; gracefully inert on static web demos)    */
/* Provides:                                                                 */
/*   - Authentic Windows XP "My Computer" Explorer window                    */
/*   - Standalone "Merlin" OS Agent app window (OS-wide wizard + widgets)    */
/*   - Sandboxed XP iframe windows for sequel apps in ~/Merlin/apps/         */
/*   - Desktop icons, Taskbar pills, Start Menu items & live SSE sync        */
/* ========================================================================= */

import {
  COLOR_FAMILIES,
  CRT_DEFAULT,
  VIBE_PRESETS,
  applyLiveCrt,
  applyOsSurface,
  applyShadowCss,
  getSavedCrt,
  getSavedSurface,
  tryInstantMerlinAction,
} from './merlin-engine.js?v=8';

let osState = { os: null, apps: [] };
let zCounter = 70;
const openWindows = new Map(); // appId -> { el, pill, app }

let myCompWinEl = null;
let myCompPillEl = null;
let myCompSelected = null;

let merlinAppWinEl = null;
let merlinAppPillEl = null;
let merlinAppHistory = [];
let merlinAppAbort = null;
let merlinAppEngine = 'agy';
let merlinAppModel = '';

let osLayerEl = null;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isLocalHost() {
  return location.hostname === '127.0.0.1' || location.hostname === 'localhost';
}

function ensureLayer() {
  if (osLayerEl) return osLayerEl;
  osLayerEl = document.createElement('div');
  osLayerEl.className = 'merlin-os-layer';
  osLayerEl.id = 'merlin-os-layer';
  document.body.appendChild(osLayerEl);
  return osLayerEl;
}

function focusHostChatwrap() {
  const mainWin = document.getElementById('xp-desktop-wrap');
  const mainPill = document.getElementById('xp-tb-app');
  if (mainWin) {
    mainWin.classList.remove('win-minimized', 'win-closed');
    mainWin.hidden = false;
  }
  for (const [, entry] of openWindows) {
    entry.el.classList.add('is-inactive');
    entry.pill?.classList.remove('on');
    entry.pill?.setAttribute('aria-pressed', 'false');
  }
  for (const [el, pill] of [[myCompWinEl, myCompPillEl], [merlinAppWinEl, merlinAppPillEl]]) {
    if (el) el.classList.add('is-inactive');
    if (pill) {
      pill.classList.remove('on');
      pill.setAttribute('aria-pressed', 'false');
    }
  }
  if (mainPill) {
    mainPill.classList.add('on');
    mainPill.setAttribute('aria-pressed', 'true');
  }
}

function bringMerlinWindowToFront(id) {
  const mainPill = document.getElementById('xp-tb-app');
  if (mainPill) {
    mainPill.classList.remove('on');
    mainPill.setAttribute('aria-pressed', 'false');
  }
  zCounter += 1;

  for (const [winId, entry] of openWindows) {
    const active = winId === id;
    entry.el.classList.toggle('is-inactive', !active);
    if (active) {
      entry.el.hidden = false;
      entry.el.style.zIndex = String(zCounter);
    }
    entry.pill?.classList.toggle('on', active);
    entry.pill?.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  const builtins = [
    ['my-computer', myCompWinEl, myCompPillEl],
    ['merlin-app', merlinAppWinEl, merlinAppPillEl],
  ];
  for (const [key, el, pill] of builtins) {
    const active = id === key;
    if (el) {
      el.classList.toggle('is-inactive', !active);
      if (active) {
        el.hidden = false;
        el.style.zIndex = String(zCounter);
      }
    }
    if (pill) {
      pill.classList.toggle('on', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }
}

function makeWindowInteractive(winEl, barEl, winId) {
  let drag = null;
  barEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    bringMerlinWindowToFront(winId);
    if (winEl.classList.contains('is-max')) return;
    const rect = winEl.getBoundingClientRect();
    drag = { sx: e.clientX, sy: e.clientY, left: rect.left, top: rect.top };
    barEl.setPointerCapture?.(e.pointerId);
  });
  barEl.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const nx = Math.max(8, Math.min(window.innerWidth - 160, drag.left + (e.clientX - drag.sx)));
    const ny = Math.max(8, Math.min(window.innerHeight - 90, drag.top + (e.clientY - drag.sy)));
    winEl.style.left = `${nx}px`;
    winEl.style.top = `${ny}px`;
  });
  barEl.addEventListener('pointerup', () => { drag = null; });
  barEl.addEventListener('pointercancel', () => { drag = null; });
  barEl.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    winEl.classList.toggle('is-max');
  });
  winEl.addEventListener('pointerdown', () => bringMerlinWindowToFront(winId));

  const resizer = winEl.querySelector('.merlin-resize-se');
  if (resizer) {
    let rdrag = null;
    resizer.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      bringMerlinWindowToFront(winId);
      if (winEl.classList.contains('is-max')) return;
      const rect = winEl.getBoundingClientRect();
      rdrag = { sx: e.clientX, sy: e.clientY, w: rect.width, h: rect.height };
      resizer.setPointerCapture?.(e.pointerId);
    });
    resizer.addEventListener('pointermove', (e) => {
      if (!rdrag) return;
      const nw = Math.max(460, Math.min(window.innerWidth - 20, rdrag.w + (e.clientX - rdrag.sx)));
      const nh = Math.max(340, Math.min(window.innerHeight - 56, rdrag.h + (e.clientY - rdrag.sy)));
      winEl.style.width = `${nw}px`;
      winEl.style.height = `${nh}px`;
    });
    resizer.addEventListener('pointerup', () => { rdrag = null; });
    resizer.addEventListener('pointercancel', () => { rdrag = null; });
  }
}

function addTaskbarPill({ id, label, icon, onClick }) {
  const tb = document.querySelector('.xp-tb-items');
  if (!tb) return null;
  const existing = tb.querySelector(`.xp-tb-pill[data-merlin-id="${CSS.escape(id)}"]`);
  if (existing) return existing;
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'xp-tb-pill is-merlin-pill';
  pill.dataset.merlinId = id;
  pill.title = label;
  pill.innerHTML = `<img src="${esc(icon)}" alt="" width="16" height="16"><span>${esc(label)}</span>`;
  pill.addEventListener('click', onClick);
  tb.appendChild(pill);
  return pill;
}

/* ========================================================================= */
/* 1. FAITHFUL WINDOWS XP "MY COMPUTER" WINDOW                               */
/* ========================================================================= */

function setMyCompDetails(title, typeLabel, extra = '') {
  if (!myCompWinEl) return;
  const box = myCompWinEl.querySelector('#xp-mc-details');
  if (!box) return;
  box.innerHTML = `
    <div class="xp-details-title">${esc(title)}</div>
    <div class="xp-details-sub">${esc(typeLabel)}</div>
    ${extra ? `<div class="xp-details-sub">${esc(extra)}</div>` : ''}
  `;
}

function renderMyComputer() {
  if (!myCompWinEl) return;
  const stage = myCompWinEl.querySelector('#xp-mc-stage');
  const countEl = myCompWinEl.querySelector('#xp-mc-count');
  if (!stage) return;

  const apps = osState.apps || [];
  const installedTiles = [
    ...apps.map(a => ({
      key: `app:${a.id}`,
      name: a.name,
      sub: a.subtitle || 'Application',
      icon: a.iconUrl || 'assets/xp-computer.svg',
      type: 'Application',
      onOpen: () => openAppById(a.id),
    })),
    {
      key: 'builtin:merlin',
      name: 'Merlin',
      sub: 'OS Agent',
      icon: 'assets/xp-merlin.png',
      type: 'Application',
      onOpen: () => openMerlinApp(),
    },
  ];

  if (countEl) countEl.textContent = `${installedTiles.length} ${installedTiles.length === 1 ? 'app' : 'apps'}`;

  stage.innerHTML = `
    <div id="xp-mc-notice" class="xp-exp-notice" hidden></div>
    <div>
      <div class="xp-group-hdr">Apps</div>
      <div class="xp-tile-grid" id="xp-mc-apps-grid"></div>
    </div>
  `;

  const appsGrid = stage.querySelector('#xp-mc-apps-grid');
  installedTiles.forEach((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `xp-tile${myCompSelected === item.key ? ' is-selected' : ''}`;
    btn.innerHTML = `
      <img src="${esc(item.icon)}" alt="">
      <div class="xp-tile-txt">
        <div class="xp-tile-name">${esc(item.name)}</div>
        <div class="xp-tile-sub">${esc(item.sub)}</div>
      </div>
    `;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      myCompSelected = item.key;
      stage.querySelectorAll('.xp-tile').forEach(t => t.classList.toggle('is-selected', t === btn));
      setMyCompDetails(item.name, item.type, item.sub);
    });
    btn.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      item.onOpen();
    });
    appsGrid.appendChild(btn);
  });

  if (!myCompSelected) {
    setMyCompDetails('My Computer', 'System Folder', 'Local · 127.0.0.1');
  }
}

export function openMyComputer() {
  if (!myCompWinEl) {
    const layer = ensureLayer();
    const w = Math.min(680, Math.max(480, window.innerWidth - 96));
    const h = Math.min(430, Math.max(340, window.innerHeight - 130));
    const left = Math.max(28, Math.round((window.innerWidth - w) / 2) - 24);
    const top = Math.max(24, Math.round((window.innerHeight - h - 40) / 2) - 12);

    const win = document.createElement('section');
    win.className = 'merlin-win';
    win.id = 'xp-my-computer-window';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', 'My Computer');
    win.style.cssText = `width:${w}px;height:${h}px;left:${left}px;top:${top}px;`;
    win.innerHTML = `
      <header class="merlin-win-bar">
        <div class="merlin-win-left">
          <img src="assets/xp-computer.svg" alt="">
          <span class="merlin-win-title" id="xp-mc-title">My Computer</span>
        </div>
        <div class="xp-caption-btns">
          <button type="button" class="xp-cap xp-min" data-act="min" title="Minimize"></button>
          <button type="button" class="xp-cap xp-max" data-act="max" title="Maximize"></button>
          <button type="button" class="xp-cap xp-cls" data-act="close" title="Close"></button>
        </div>
      </header>
      <div class="xp-exp-addrbar">
        <span>Address</span>
        <div class="xp-exp-addrbox">
          <img id="xp-mc-addr-icon" src="assets/xp-computer.svg" alt="">
          <span id="xp-mc-addr-text">My Computer</span>
        </div>
        <button type="button" class="xp-exp-navbtn" id="xp-mc-refresh">
          <span>Refresh</span>
        </button>
      </div>
      <div class="xp-exp-body">
        <aside class="xp-exp-sidebar">
          <div class="xp-task-card">
            <div class="xp-task-head">System Tasks</div>
            <div class="xp-task-body">
              <button type="button" class="xp-task-link" id="xp-mc-update">
                <img src="assets/xp-update.svg" alt=""><span>Check for updates</span>
              </button>
            </div>
          </div>
          <div class="xp-task-card">
            <div class="xp-task-head">Details</div>
            <div class="xp-task-body" id="xp-mc-details"></div>
          </div>
        </aside>
        <div class="xp-exp-stage" id="xp-mc-stage"></div>
      </div>
      <div class="xp-exp-status">
        <span id="xp-mc-count">0 apps</span>
        <span id="xp-mc-zone">My Computer</span>
      </div>
      <div class="merlin-resize-se" aria-hidden="true"></div>
    `;

    layer.appendChild(win);
    myCompWinEl = win;
    makeWindowInteractive(win, win.querySelector('.merlin-win-bar'), 'my-computer');

    win.querySelector('[data-act="min"]').addEventListener('click', () => {
      win.hidden = true;
      myCompPillEl?.classList.remove('on');
    });
    win.querySelector('[data-act="max"]').addEventListener('click', () => win.classList.toggle('is-max'));
    win.querySelector('[data-act="close"]').addEventListener('click', () => {
      win.hidden = true;
      myCompPillEl?.remove();
      myCompPillEl = null;
      focusHostChatwrap();
    });

    win.querySelector('#xp-mc-refresh').addEventListener('click', () => refreshOsState());
    win.querySelector('#xp-mc-stage').addEventListener('click', () => {
      myCompSelected = null;
      win.querySelectorAll('.xp-tile').forEach(t => t.classList.remove('is-selected'));
      setMyCompDetails('My Computer', 'System Folder', 'Local · 127.0.0.1');
    });

    win.querySelector('#xp-mc-update').addEventListener('click', async () => {
      const notice = win.querySelector('#xp-mc-notice');
      if (notice) { notice.hidden = false; notice.textContent = 'Checking for Merlin OS updates...'; }
      try {
        const resp = await fetch('/api/os/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const res = await resp.json();
        if (notice) {
          if (res.status === 'updated') {
            notice.textContent = `Updated Merlin OS (${res.fromSha} → ${res.toSha}). Refreshing...`;
            setTimeout(() => location.reload(), 700);
          } else if (res.status === 'up_to_date') {
            notice.textContent = `Merlin OS is up to date (${res.localSha || 'latest'}).`;
          } else if (res.status === 'dirty_worktree') {
            notice.textContent = 'Update ready, but local OS files have unsaved changes.';
          } else {
            notice.textContent = 'Could not reach upstream repo right now.';
          }
        }
      } catch {
        if (notice) notice.textContent = 'Could not reach local OS server.';
      }
    });
  }

  myCompPillEl = addTaskbarPill({
    id: 'my-computer',
    label: 'My Computer',
    icon: 'assets/xp-computer.svg',
    onClick: () => {
      if (myCompWinEl && !myCompWinEl.hidden && !myCompWinEl.classList.contains('is-inactive')) {
        myCompWinEl.hidden = true;
        myCompPillEl?.classList.remove('on');
      } else {
        openMyComputer();
      }
    },
  });

  renderMyComputer();
  bringMerlinWindowToFront('my-computer');
}

/* ========================================================================= */
/* 2. STANDALONE "MERLIN" OS AGENT APP WINDOW                                */
/* ========================================================================= */

function buildOsWidget(spec, onSay) {
  const card = document.createElement('div');
  card.className = 'mw-card';

  if (spec.type === 'theme-picker') {
    const state = {
      ...getSavedSurface(),
      active: true,
      mode: 'luna',
      hue: Number.isFinite(Number(spec.hue)) ? Number(spec.hue) : 218,
      sat: Number.isFinite(Number(spec.sat)) ? Number(spec.sat) : 72,
      tint: Number.isFinite(Number(spec.tint)) ? Number(spec.tint) : 16,
    };
    const presets = Array.isArray(spec.presets) && spec.presets.length ? spec.presets : COLOR_FAMILIES.blue.presets;
    card.innerHTML = `
      <div class="mw-head">
        <span class="mw-title">${esc(spec.label || 'Desktop Color Mixer')}</span>
        <span class="mw-swatch-preview" style="background:hsl(${state.hue},${state.sat}%,50%)"></span>
      </div>
      <div class="mw-presets">
        ${presets.map((p, i) => `
          <button type="button" class="mw-preset" data-pi="${i}">
            <span class="mw-dot" style="background:hsl(${p.hue},${p.sat}%,52%)"></span>
            <span>${esc(p.label)}</span>
          </button>
        `).join('')}
      </div>
      <label class="mw-slider-row"><span class="mw-lbl">Shade</span><input type="range" class="mw-range mw-hue-track" data-k="hue" min="0" max="360" value="${state.hue}"></label>
      <label class="mw-slider-row"><span class="mw-lbl">Intensity</span><input type="range" class="mw-range" data-k="sat" min="20" max="95" value="${state.sat}"></label>
      <label class="mw-slider-row"><span class="mw-lbl">Sky Tint</span><input type="range" class="mw-range" data-k="tint" min="0" max="60" value="${state.tint}"></label>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="reset">2001 Blue</button>
        <button type="button" class="mw-btn primary" data-act="apply">Apply Shade</button>
      </div>
    `;
    const dot = card.querySelector('.mw-swatch-preview');
    const hueIn = card.querySelector('input[data-k="hue"]');
    const satIn = card.querySelector('input[data-k="sat"]');
    const tintIn = card.querySelector('input[data-k="tint"]');
    const sync = () => {
      state.hue = Number(hueIn.value);
      state.sat = Number(satIn.value);
      state.tint = Number(tintIn.value);
      if (dot) dot.style.background = `hsl(${state.hue},${state.sat}%,50%)`;
      applyOsSurface(state, false);
    };
    [hueIn, satIn, tintIn].forEach(el => el.addEventListener('input', sync));
    card.querySelectorAll('[data-pi]').forEach(b => b.addEventListener('click', () => {
      const p = presets[Number(b.dataset.pi)];
      if (!p) return;
      hueIn.value = String(p.hue);
      satIn.value = String(p.sat);
      tintIn.value = String(p.tint);
      sync();
    }));
    card.querySelector('[data-act="apply"]').addEventListener('click', (e) => {
      applyOsSurface(state, true);
      e.currentTarget.textContent = 'Applied ✓';
      onSay?.('Locked that shade across the whole OS.');
    });
    card.querySelector('[data-act="reset"]').addEventListener('click', () => {
      applyOsSurface(null, true);
      applyShadowCss('', true);
      onSay?.('Back to classic 2001 Luna Blue.');
    });
    return card;
  }

  if (spec.type === 'os-studio') {
    const state = { ...getSavedSurface(), ...(spec.surface || {}), active: true };
    card.innerHTML = `
      <div class="mw-head"><span class="mw-title">OS Chrome Studio</span></div>
      <div class="mw-presets">
        ${VIBE_PRESETS.map((v, i) => `
          <button type="button" class="mw-preset" data-vi="${i}">
            <span class="mw-dot" style="background:${esc(v.swatch)}"></span>
            <span>${esc(v.label)}</span>
          </button>
        `).join('')}
      </div>
      <div class="mw-seg-row">
        <span class="mw-lbl">Corners</span>
        <div class="mw-segs">
          <button type="button" class="mw-seg${state.corners === 'xp' ? ' on' : ''}" data-corners="xp">XP</button>
          <button type="button" class="mw-seg${state.corners === 'sharp' ? ' on' : ''}" data-corners="sharp">Sharp</button>
        </div>
      </div>
      <div class="mw-seg-row">
        <span class="mw-lbl">Font</span>
        <div class="mw-segs">
          <button type="button" class="mw-seg${state.font === 'tahoma' ? ' on' : ''}" data-font="tahoma">Tahoma</button>
          <button type="button" class="mw-seg${state.font === 'mono' ? ' on' : ''}" data-font="mono">Mono</button>
          <button type="button" class="mw-seg${state.font === 'serif' ? ' on' : ''}" data-font="serif">Serif</button>
        </div>
      </div>
      <label class="mw-slider-row"><span class="mw-lbl">Hue</span><input type="range" class="mw-range mw-hue-track" data-k="hue" min="0" max="360" value="${state.hue}"></label>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="reset">Reset 2001</button>
        <button type="button" class="mw-btn primary" data-act="apply">Save Vibe</button>
      </div>
    `;
    const hueIn = card.querySelector('input[data-k="hue"]');
    const syncSegs = () => {
      card.querySelectorAll('[data-corners]').forEach(b => b.classList.toggle('on', b.dataset.corners === state.corners));
      card.querySelectorAll('[data-font]').forEach(b => b.classList.toggle('on', b.dataset.font === state.font));
    };
    const push = () => { state.active = true; applyOsSurface(state, false); syncSegs(); };
    hueIn.addEventListener('input', () => { state.hue = Number(hueIn.value); push(); });
    card.querySelectorAll('[data-corners]').forEach(b => b.addEventListener('click', () => { state.corners = b.dataset.corners; push(); }));
    card.querySelectorAll('[data-font]').forEach(b => b.addEventListener('click', () => { state.font = b.dataset.font; push(); }));
    card.querySelectorAll('[data-vi]').forEach(b => b.addEventListener('click', () => {
      const p = VIBE_PRESETS[Number(b.dataset.vi)];
      if (!p) return;
      Object.assign(state, p.cfg);
      hueIn.value = String(state.hue);
      applyOsSurface(state.active ? state : null, false);
      syncSegs();
    }));
    card.querySelector('[data-act="apply"]').addEventListener('click', (e) => {
      applyOsSurface(state.active ? state : null, true);
      e.currentTarget.textContent = 'Saved ✓';
      onSay?.('Saved that desktop vibe.');
    });
    card.querySelector('[data-act="reset"]').addEventListener('click', () => {
      applyOsSurface(null, true);
      applyShadowCss('', true);
      onSay?.('Reset back to classic 2001 XP.');
    });
    return card;
  }

  if (spec.type === 'crt-dials') {
    const crt = { ...CRT_DEFAULT, ...getSavedCrt() };
    card.innerHTML = `
      <div class="mw-head"><span class="mw-title">CRT Monitor Optics</span></div>
      <label class="mw-slider-row"><span class="mw-lbl">Bloom</span><input type="range" class="mw-range" data-k="bloom" min="0" max="2" step="0.05" value="${crt.bloom}"></label>
      <label class="mw-slider-row"><span class="mw-lbl">Scanlines</span><input type="range" class="mw-range" data-k="scanlines" min="0" max="1" step="0.05" value="${crt.scanlines}"></label>
      <label class="mw-slider-row"><span class="mw-lbl">Grain</span><input type="range" class="mw-range" data-k="grain" min="0" max="1.5" step="0.05" value="${crt.grain}"></label>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="reset">Reset CRT</button>
        <button type="button" class="mw-btn primary" data-act="apply">Save CRT</button>
      </div>
    `;
    const sync = () => {
      crt.bloom = Number(card.querySelector('[data-k="bloom"]').value);
      crt.scanlines = Number(card.querySelector('[data-k="scanlines"]').value);
      crt.grain = Number(card.querySelector('[data-k="grain"]').value);
      applyLiveCrt(crt, false);
    };
    card.querySelectorAll('input[type="range"]').forEach(el => el.addEventListener('input', sync));
    card.querySelector('[data-act="apply"]').addEventListener('click', (e) => {
      applyLiveCrt(crt, true);
      e.currentTarget.textContent = 'Saved ✓';
      onSay?.('Locked in those CRT tubes.');
    });
    card.querySelector('[data-act="reset"]').addEventListener('click', () => {
      applyLiveCrt(CRT_DEFAULT, true);
      onSay?.('CRT optics back to factory defaults.');
    });
    return card;
  }

  return null;
}

function setMerlinAppSay(text, thinking = false) {
  if (!merlinAppWinEl) return;
  const hero = merlinAppWinEl.querySelector('#merlin-app-hero');
  const say = merlinAppWinEl.querySelector('#merlin-hero-say');
  if (hero) hero.classList.toggle('is-thinking', Boolean(thinking));
  if (say && text) say.textContent = text;
}

function renderMerlinAppLog() {
  if (!merlinAppWinEl) return;
  const log = merlinAppWinEl.querySelector('#merlin-app-log');
  if (!log) return;

  if (merlinAppHistory.length === 0) {
    log.innerHTML = `
      <div class="merlin-app-welcome">
        <h3>Merlin OS Agent</h3>
        <p>Play with the whole desktop, restyle the OS chrome, tune the CRT monitor, or ask me to build and install a new app right into <strong>My Computer</strong>.</p>
        <div class="merlin-starter-row">
          <button type="button" class="xp-btn" data-mstarter="Restyle the whole OS">Restyle the whole OS</button>
          <button type="button" class="xp-btn" data-mstarter="Switch to Windows 98 teal">Win98 Teal</button>
          <button type="button" class="xp-btn" data-mstarter="Open CRT monitor dials">Tune CRT Screen</button>
          <button type="button" class="xp-btn" data-mstarter="Build a new Merlin OS app in ~/Merlin/apps/ for ">Build a New App</button>
        </div>
      </div>
    `;
    log.querySelectorAll('[data-mstarter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = btn.dataset.mstarter || '';
        if (prompt.endsWith(' ')) {
          const inp = merlinAppWinEl.querySelector('#merlin-app-input');
          if (inp) { inp.value = prompt; inp.focus(); }
        } else {
          sendMerlinAppMessage(prompt);
        }
      });
    });
    return;
  }

  log.innerHTML = '';
  for (const msg of merlinAppHistory) {
    const row = document.createElement('div');
    row.className = `merlin-msg is-${msg.role}`;
    if (msg.text) {
      const bub = document.createElement('div');
      bub.className = 'merlin-msg-bubble';
      bub.textContent = msg.text;
      row.appendChild(bub);
    } else if (msg.status) {
      const st = document.createElement('div');
      st.className = 'merlin-msg-status';
      st.textContent = msg.status;
      row.appendChild(st);
    }
    if (msg.widget) {
      const wrap = document.createElement('div');
      wrap.className = 'merlin-msg-widgets';
      const node = buildOsWidget(msg.widget, (s) => setMerlinAppSay(s, false));
      if (node) {
        wrap.appendChild(node);
        row.appendChild(wrap);
      }
    }
    log.appendChild(row);
  }
  log.scrollTop = log.scrollHeight;
}

async function detectMerlinAppEngine() {
  try {
    const resp = await fetch('/api/agent/engines', { cache: 'no-store' });
    if (!resp.ok) return;
    const json = await resp.json();
    if (json?.defaultEngine && json.defaultEngine !== 'copy') {
      merlinAppEngine = json.defaultEngine;
      const eng = (json.engines || []).find(e => e.id === merlinAppEngine);
      merlinAppModel = eng?.defaultModel || '';
      const engLbl = merlinAppWinEl?.querySelector('#merlin-app-engine-lbl');
      if (engLbl && eng) engLbl.textContent = `Engine: ${eng.label}`;
    }
  } catch {}
}

async function sendMerlinAppMessage(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return;

  merlinAppHistory.push({ role: 'user', text });
  const inp = merlinAppWinEl?.querySelector('#merlin-app-input');
  if (inp) inp.value = '';

  // Fast OS-level triggers (0ms)
  if (/\b(crt|scanline|phosphor|bloom|tube|screen optics)\b/i.test(text)) {
    merlinAppHistory.push({
      role: 'assistant',
      text: 'Pulled up the CRT monitor optics right here. Slide anything to tune the glass live:',
      widget: { type: 'crt-dials' },
    });
    setMerlinAppSay('Dialing in the CRT tubes.', false);
    renderMerlinAppLog();
    return;
  }

  const instant = await tryInstantMerlinAction(text, { view: 'merlin-os', year: 2026 });
  if (instant && instant.widget && ['theme-picker', 'os-studio'].includes(instant.widget.type)) {
    merlinAppHistory.push({ role: 'assistant', text: instant.text, widget: instant.widget });
    setMerlinAppSay(instant.mood || 'Updated the desktop live.', false);
    renderMerlinAppLog();
    return;
  }

  // Otherwise stream through the real local agent bridge (/api/agent/chat)
  const assistantMsg = { role: 'assistant', text: '', status: 'Thinking across Merlin OS...' };
  merlinAppHistory.push(assistantMsg);
  renderMerlinAppLog();
  setMerlinAppSay('Working on that...', true);

  if (merlinAppAbort) merlinAppAbort.abort();
  merlinAppAbort = new AbortController();
  const sendBtn = merlinAppWinEl?.querySelector('#merlin-app-send');
  if (sendBtn) sendBtn.textContent = 'Stop';

  try {
    const resp = await fetch('/api/agent/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        engine: merlinAppEngine,
        model: merlinAppModel,
        message: text,
        history: merlinAppHistory.slice(-8, -1).map(m => ({ role: m.role, text: m.text || '' })),
        context: {
          view: 'merlin-os',
          viewLabel: 'Merlin OS',
          installedApps: (osState.apps || []).map(a => a.id),
        },
      }),
      signal: merlinAppAbort.signal,
    });

    if (!resp.ok || !resp.body) {
      assistantMsg.status = '';
      assistantMsg.text = `Could not reach local agent bridge (HTTP ${resp.status}).`;
      setMerlinAppSay('Hit a snag talking to the local CLI.', false);
      renderMerlinAppLog();
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buf.indexOf('\n\n')) !== -1) {
        const frame = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const line = frame.split('\n').find(l => l.startsWith('data:'));
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (ev.type === 'delta' && ev.text) {
          assistantMsg.status = '';
          assistantMsg.text += ev.text;
          renderMerlinAppLog();
        } else if ((ev.type === 'step' || ev.type === 'status') && ev.label && !assistantMsg.text) {
          assistantMsg.status = ev.label;
          setMerlinAppSay(ev.label, true);
          renderMerlinAppLog();
        } else if (ev.type === 'error' && ev.error) {
          assistantMsg.status = '';
          assistantMsg.text = ev.error;
          renderMerlinAppLog();
        }
      }
    }
    setMerlinAppSay('Ready when you are.', false);
  } catch (err) {
    if (err?.name !== 'AbortError') {
      assistantMsg.status = '';
      assistantMsg.text = 'Stopped or lost connection to local agent.';
      renderMerlinAppLog();
    }
    setMerlinAppSay('Standing by.', false);
  } finally {
    merlinAppAbort = null;
    if (sendBtn) sendBtn.textContent = 'Send';
  }
}

export function openMerlinApp(prefillOrSend = '') {
  if (!merlinAppWinEl) {
    const layer = ensureLayer();
    const w = Math.min(780, Math.max(540, window.innerWidth - 96));
    const h = Math.min(560, Math.max(420, window.innerHeight - 110));
    const left = Math.max(32, Math.round((window.innerWidth - w) / 2) + 20);
    const top = Math.max(24, Math.round((window.innerHeight - h - 40) / 2) + 12);

    const win = document.createElement('section');
    win.className = 'merlin-win';
    win.id = 'xp-merlin-app-window';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', 'Merlin');
    win.style.cssText = `width:${w}px;height:${h}px;left:${left}px;top:${top}px;`;
    win.innerHTML = `
      <header class="merlin-win-bar">
        <div class="merlin-win-left">
          <img src="assets/xp-merlin.png" alt="">
          <span class="merlin-win-title">Merlin — OS Agent</span>
        </div>
        <div class="xp-caption-btns">
          <button type="button" class="xp-cap xp-min" data-act="min" title="Minimize"></button>
          <button type="button" class="xp-cap xp-max" data-act="max" title="Maximize"></button>
          <button type="button" class="xp-cap xp-cls" data-act="close" title="Close"></button>
        </div>
      </header>
      <div class="merlin-app-body">
        <aside class="merlin-app-side">
          <div class="merlin-app-hero" id="merlin-app-hero">
            <img src="assets/xp-merlin.png" alt="Merlin">
            <div class="merlin-hero-say" id="merlin-hero-say">What should we tinker with on the OS?</div>
          </div>
          <div class="xp-task-card">
            <div class="xp-task-head">Desktop &amp; Vibe</div>
            <div class="xp-task-body">
              <button type="button" class="xp-task-link" data-mact="os-studio">OS Chrome Studio</button>
              <button type="button" class="xp-task-link" data-mact="color">Desktop Color Mixer</button>
              <button type="button" class="xp-task-link" data-mact="crt">CRT Monitor Optics</button>
            </div>
          </div>
          <div class="xp-task-card">
            <div class="xp-task-head">Whole OS</div>
            <div class="xp-task-body">
              <button type="button" class="xp-task-link" data-mact="build-app">+ Build a new app...</button>
              <button type="button" class="xp-task-link" data-mact="my-computer">Open My Computer</button>
              <button type="button" class="xp-task-link" data-mact="chatwrap">Open Chatwrap</button>
              <button type="button" class="xp-task-link" data-mact="clear">Clear conversation</button>
            </div>
          </div>
        </aside>
        <div class="merlin-app-main">
          <div class="merlin-app-log" id="merlin-app-log" role="log" aria-live="polite"></div>
          <div class="merlin-app-compose">
            <div class="merlin-app-inputrow">
              <textarea id="merlin-app-input" class="merlin-app-textarea" placeholder="Ask Merlin to restyle the OS, tune CRT, or build a new app... (Enter to send)"></textarea>
              <button type="button" class="xp-btn on" id="merlin-app-send">Send</button>
            </div>
            <div class="merlin-app-foot">
              <span id="merlin-app-engine-lbl">Local OS Wizard · 127.0.0.1</span>
              <span>Shift+Enter for new line</span>
            </div>
          </div>
        </div>
      </div>
      <div class="merlin-resize-se" aria-hidden="true"></div>
    `;

    layer.appendChild(win);
    merlinAppWinEl = win;
    makeWindowInteractive(win, win.querySelector('.merlin-win-bar'), 'merlin-app');

    win.querySelector('[data-act="min"]').addEventListener('click', () => {
      win.hidden = true;
      merlinAppPillEl?.classList.remove('on');
    });
    win.querySelector('[data-act="max"]').addEventListener('click', () => win.classList.toggle('is-max'));
    win.querySelector('[data-act="close"]').addEventListener('click', () => {
      win.hidden = true;
      merlinAppPillEl?.remove();
      merlinAppPillEl = null;
      focusHostChatwrap();
    });

    const inputEl = win.querySelector('#merlin-app-input');
    const sendBtn = win.querySelector('#merlin-app-send');
    const submit = () => {
      if (merlinAppAbort) {
        merlinAppAbort.abort();
        fetch('/api/agent/stop', { method: 'POST' }).catch(() => {});
        return;
      }
      sendMerlinAppMessage(inputEl.value);
    };
    sendBtn.addEventListener('click', submit);
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submit();
      }
    });

    win.querySelectorAll('[data-mact]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.mact;
        if (act === 'os-studio') sendMerlinAppMessage('Restyle the whole OS');
        else if (act === 'color') sendMerlinAppMessage('Change the desktop color');
        else if (act === 'crt') sendMerlinAppMessage('Open CRT monitor dials');
        else if (act === 'my-computer') openMyComputer();
        else if (act === 'chatwrap') focusHostChatwrap();
        else if (act === 'clear') {
          merlinAppHistory = [];
          setMerlinAppSay('Fresh slate. What next?', false);
          renderMerlinAppLog();
        } else if (act === 'build-app') {
          inputEl.value = 'Build a new standalone Merlin OS app inside ~/Merlin/apps/ with a manifest.json and XP UI for ';
          inputEl.focus();
        }
      });
    });

    detectMerlinAppEngine();
    renderMerlinAppLog();
  }

  merlinAppPillEl = addTaskbarPill({
    id: 'merlin-app',
    label: 'Merlin',
    icon: 'assets/xp-merlin.png',
    onClick: () => {
      if (merlinAppWinEl && !merlinAppWinEl.hidden && !merlinAppWinEl.classList.contains('is-inactive')) {
        merlinAppWinEl.hidden = true;
        merlinAppPillEl?.classList.remove('on');
      } else {
        openMerlinApp();
      }
    },
  });

  bringMerlinWindowToFront('merlin-app');
  if (prefillOrSend) {
    sendMerlinAppMessage(prefillOrSend);
  }
}

/* ========================================================================= */
/* 3. SANDBOXED SIBLING APP WINDOWS & DESKTOP / START MENU SYNC              */
/* ========================================================================= */

export function openAppById(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return;
  if (cleanId === 'my-computer' || cleanId === 'merlin-dir') {
    openMyComputer();
    return;
  }
  if (cleanId === 'merlin' || cleanId === 'merlin-app') {
    openMerlinApp();
    return;
  }
  const app = (osState.apps || []).find(a => a.id === cleanId);
  if (!app) return;
  if (app.isHost) {
    focusHostChatwrap();
    return;
  }

  let entry = openWindows.get(app.id);
  if (!entry) {
    const layer = ensureLayer();
    const prefW = Number(app.window?.width) || 1040;
    const prefH = Number(app.window?.height) || 700;
    const w = Math.min(prefW, window.innerWidth - 48);
    const h = Math.min(prefH, window.innerHeight - 76);
    const offset = (openWindows.size % 5) * 24;
    const left = Math.max(24, Math.round((window.innerWidth - w) / 2) + offset);
    const top = Math.max(18, Math.round((window.innerHeight - h - 36) / 2) + offset);

    const win = document.createElement('section');
    win.className = `merlin-win${app.window?.maximized ? ' is-max' : ''}`;
    win.dataset.appId = app.id;
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', app.name);
    win.style.cssText = `width:${w}px;height:${h}px;left:${left}px;top:${top}px;`;
    win.innerHTML = `
      <header class="merlin-win-bar">
        <div class="merlin-win-left">
          <img src="${esc(app.iconUrl || 'assets/xp-computer.svg')}" alt="">
          <span class="merlin-win-title">${esc(app.name)}</span>
        </div>
        <div class="xp-caption-btns">
          <button type="button" class="xp-cap xp-min" data-act="min" title="Minimize"></button>
          <button type="button" class="xp-cap xp-max" data-act="max" title="Maximize"></button>
          <button type="button" class="xp-cap xp-cls" data-act="close" title="Close"></button>
        </div>
      </header>
      <iframe class="merlin-app-frame" src="${esc(app.entryUrl)}" title="${esc(app.name)}" sandbox="allow-scripts allow-forms allow-downloads"></iframe>
      <div class="merlin-resize-se" aria-hidden="true"></div>
    `;
    layer.appendChild(win);

    const pill = addTaskbarPill({
      id: app.id,
      label: app.name,
      icon: app.iconUrl || 'assets/xp-computer.svg',
      onClick: () => {
        if (!win.hidden && !win.classList.contains('is-inactive')) {
          win.hidden = true;
          pill?.classList.remove('on');
        } else {
          bringMerlinWindowToFront(app.id);
        }
      },
    });

    makeWindowInteractive(win, win.querySelector('.merlin-win-bar'), app.id);

    win.querySelector('[data-act="min"]').addEventListener('click', () => {
      win.hidden = true;
      pill?.classList.remove('on');
    });
    win.querySelector('[data-act="max"]').addEventListener('click', () => win.classList.toggle('is-max'));
    win.querySelector('[data-act="close"]').addEventListener('click', () => {
      win.remove();
      pill?.remove();
      openWindows.delete(app.id);
      focusHostChatwrap();
    });

    entry = { el: win, pill, app };
    openWindows.set(app.id, entry);
  }

  bringMerlinWindowToFront(app.id);
}

function syncDesktopAndStartMenu() {
  const desk = document.querySelector('.xp-desktop-icons');
  if (desk) {
    desk.querySelectorAll('[data-merlin-desk]').forEach(el => el.remove());

    // 1. Classic Windows XP "My Computer" icon
    const mcBtn = document.createElement('button');
    mcBtn.type = 'button';
    mcBtn.className = 'xp-desk-icon';
    mcBtn.dataset.merlinDesk = 'my-computer';
    mcBtn.title = 'My Computer';
    mcBtn.innerHTML = `<img src="assets/xp-computer.svg" alt="" width="44" height="44"><span>My Computer</span>`;
    mcBtn.addEventListener('click', () => openMyComputer());
    mcBtn.addEventListener('dblclick', () => openMyComputer());
    desk.appendChild(mcBtn);

    // 2. Standalone "Merlin" OS Agent App icon
    const merlinBtn = document.createElement('button');
    merlinBtn.type = 'button';
    merlinBtn.className = 'xp-desk-icon';
    merlinBtn.dataset.merlinDesk = 'merlin-app';
    merlinBtn.title = 'Merlin — OS Agent';
    merlinBtn.innerHTML = `<img src="assets/xp-merlin.png" alt="" width="44" height="44"><span>Merlin</span>`;
    merlinBtn.addEventListener('click', () => openMerlinApp());
    merlinBtn.addEventListener('dblclick', () => openMerlinApp());
    desk.appendChild(merlinBtn);

    // 3. Any installed sequel apps in ~/Merlin/apps/
    for (const app of (osState.apps || [])) {
      if (app.isHost) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'xp-desk-icon';
      btn.dataset.merlinDesk = app.id;
      btn.title = `Open ${app.name}`;
      btn.innerHTML = `<img src="${esc(app.iconUrl || 'assets/xp-computer.svg')}" alt="" width="44" height="44"><span>${esc(app.name)}</span>`;
      btn.addEventListener('click', () => openAppById(app.id));
      btn.addEventListener('dblclick', () => openAppById(app.id));
      desk.appendChild(btn);
    }
  }

  // Append any extra installed sequel apps to the Start Menu left column
  const smApps = document.getElementById('xp-sm-apps');
  if (smApps) {
    smApps.querySelectorAll('[data-merlin-sm]').forEach(el => el.remove());
    for (const app of (osState.apps || [])) {
      if (app.isHost) continue;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'xp-sm-item';
      item.dataset.merlinSm = '1';
      item.dataset.smApp = app.id;
      item.setAttribute('role', 'menuitem');
      item.innerHTML = `<img class="xp-sm-app-ico" src="${esc(app.iconUrl || 'assets/xp-computer.svg')}" alt="" width="28" height="28"><span><strong>${esc(app.name)}</strong></span>`;
      smApps.appendChild(item);
    }
  }

  renderMyComputer();
}

async function refreshOsState() {
  try {
    const resp = await fetch('/api/os/status', { cache: 'no-store' });
    if (!resp.ok) return false;
    const json = await resp.json();
    if (!json || !json.ok || json.initialized === false) return false;
    osState = { os: json.os || null, apps: Array.isArray(json.apps) ? json.apps : [] };
    syncDesktopAndStartMenu();
    return true;
  } catch {
    return false;
  }
}

function connectOsEvents() {
  if (typeof EventSource !== 'function') return;
  try {
    const es = new EventSource('/api/os/events');
    es.addEventListener('apps-changed', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data && data.ok) {
          osState = { os: data.os || null, apps: Array.isArray(data.apps) ? data.apps : [] };
          syncDesktopAndStartMenu();
        }
      } catch {}
    });
    es.addEventListener('open-app', async (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data?.id) {
          await refreshOsState();
          openAppById(data.id);
        }
      } catch {}
    });
    es.addEventListener('os-updated', () => {
      location.reload();
    });
  } catch {}
}

async function bootMerlinOsShell() {
  if (!isLocalHost()) return;
  const ok = await refreshOsState();
  if (!ok) return;

  document.getElementById('xp-tb-app')?.addEventListener('click', () => focusHostChatwrap());
  document.getElementById('xp-desk-chatwrap')?.addEventListener('click', () => focusHostChatwrap());

  connectOsEvents();

  const params = new URLSearchParams(location.search);
  const openTarget = params.get('open');
  if (openTarget) {
    openAppById(openTarget);
  }
}

window.__merlinOs = {
  refresh: refreshOsState,
  openMyComputer,
  openDirectory: openMyComputer,
  openMerlinApp,
  openApp: openAppById,
  getState: () => osState,
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootMerlinOsShell, { once: true });
} else {
  bootMerlinOsShell();
}
