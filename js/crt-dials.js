/* ========================================================================= */
/* CRT OPTICS TUNING DIALS (Dev / Calibration Utility)                       */
/* Self-contained module: comment out the single <script src="js/crt-dials.js">
 * tag in index.html to ship cleanly with zero leftover DOM or styles.       */
/* ========================================================================= */

const STORAGE_KEY = 'chatwrap-crt-dials-v1';

const DEFAULTS = {
  grainShape: 'mask',
  grain: 0.8,
  grainScale: 0.35,
  motion: 1.05,
  scanlines: 0.45,
  bloom: 1.0,
  chroma: 0.55,
  glare: 1.0,
  vignette: 1.0,
  dust: 0.6,
  punch: 2.0,
  warpType: 'both',
  warp: 0.35,
  warpSpeed: 0.55,
};

const SLIDERS = [
  { key: 'warp',       label: 'Optical Warp', min: 0,    max: 4.0, step: 0.1,  fmt: v => `${v.toFixed(1)}px` },
  { key: 'warpSpeed',  label: 'Warp Motion',  min: 0,    max: 2.0, step: 0.05, fmt: v => (v <= 0.001 ? 'still' : `${v.toFixed(2)}x`) },
  { key: 'grain',      label: 'CRT Grain',    min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
  { key: 'grainScale', label: 'Grain Size',   min: 0.35, max: 2.0, step: 0.05, fmt: v => `${v.toFixed(2)}x` },
  { key: 'motion',     label: 'Grain Motion', min: 0,    max: 2.0, step: 0.05, fmt: v => (v <= 0.001 ? 'still' : `${v.toFixed(2)}x`) },
  { key: 'scanlines',  label: 'Scanlines',    min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
  { key: 'bloom',      label: 'Phosphor Glow',min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
  { key: 'chroma',     label: 'RGB Chroma',   min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
  { key: 'glare',      label: 'Glass Glare',  min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
  { key: 'vignette',   label: 'Tube Vignette',min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
  { key: 'dust',       label: 'Glass Dust',   min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
  { key: 'punch',      label: 'Color Punch',  min: 0,    max: 2.0, step: 0.05, fmt: v => v.toFixed(2) },
];

const WARP_TYPES = [
  { id: 'both',    label: 'Both' },
  { id: 'deflect', label: 'H-Sync' },
  { id: 'glass',   label: 'Glass' },
];

const SHAPES = [
  { id: 'phosphor', label: 'Phosphor' },
  { id: 'aperture', label: 'Aperture' },
  { id: 'mask',     label: 'Mask' },
  { id: 'film',     label: 'Film' },
];

const MODES = [
  { id: 'on',   label: 'CRT' },
  { id: 'deep', label: 'CRT+' },
  { id: 'off',  label: 'LCD' },
];

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    const out = { ...DEFAULTS };
    if (SHAPES.some(s => s.id === parsed.grainShape)) out.grainShape = parsed.grainShape;
    if (WARP_TYPES.some(w => w.id === parsed.warpType)) out.warpType = parsed.warpType;
    for (const s of SLIDERS) {
      const n = Number(parsed[s.key]);
      if (Number.isFinite(n)) out[s.key] = Math.min(s.max, Math.max(s.min, n));
    }
    return out;
  } catch {
    return { ...DEFAULTS };
  }
}

function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

function applyOptics(state) {
  const root = document.documentElement;
  root.style.setProperty('--crt-grain', String(state.grain));
  root.style.setProperty('--crt-grain-scale', String(state.grainScale));
  root.style.setProperty('--crt-scanlines', String(state.scanlines));
  root.style.setProperty('--crt-bloom', String(state.bloom));
  root.style.setProperty('--crt-chroma', String(state.chroma));
  root.style.setProperty('--crt-glare', String(state.glare));
  root.style.setProperty('--crt-vignette', String(state.vignette));
  root.style.setProperty('--crt-dust', String(state.dust));
  root.style.setProperty('--crt-punch', String(state.punch));

  if (state.motion <= 0.001) {
    root.dataset.crtMotion = 'off';
  } else {
    delete root.dataset.crtMotion;
    const grainDur = (0.54 / state.motion).toFixed(3);
    const scanDur = (0.52 / state.motion).toFixed(3);
    root.style.setProperty('--crt-grain-dur', `${grainDur}s`);
    root.style.setProperty('--crt-scan-dur', `${scanDur}s`);
  }

  if (state.grainShape === 'mask') {
    delete root.dataset.crtGrain;
  } else {
    root.dataset.crtGrain = state.grainShape;
  }

  if (window.__crtWarp) {
    window.__crtWarp.update({
      warpType: state.warpType,
      warp: state.warp,
      warpSpeed: state.warpSpeed,
    });
  }
}

function injectStyles() {
  if (document.getElementById('crt-dials-style')) return;
  const style = document.createElement('style');
  style.id = 'crt-dials-style';
  style.textContent = `
    .crt-dials-win {
      position: fixed;
      right: 16px;
      bottom: 46px;
      width: 282px;
      z-index: 9996;
      background: #ece9d8;
      border: 2px solid #0054e3;
      border-radius: 6px 6px 3px 3px;
      box-shadow:
        0 12px 34px rgba(0, 14, 48, 0.55),
        inset 0 1px 0 rgba(255, 255, 255, 0.72);
      font: 400 11px/1.3 Tahoma, "Trebuchet MS", sans-serif;
      color: #1c1c1c;
      user-select: none;
    }
    .crt-dials-win[hidden] {
      display: none !important;
    }
    .crt-dials-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 7px 5px 9px;
      background: linear-gradient(180deg, #3288ff 0%, #0959db 14%, #0054e3 84%, #003da8 100%);
      color: #ffffff;
      font: 700 11px/1 Tahoma, sans-serif;
      text-shadow: 1px 1px 1px rgba(0, 20, 68, 0.85);
      border-radius: 4px 4px 0 0;
      cursor: grab;
    }
    .crt-dials-bar:active {
      cursor: grabbing;
    }
    .crt-dials-bar-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
    }
    .crt-dials-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #6bf26b;
      box-shadow: 0 0 6px #6bf26b;
      flex: none;
    }
    .crt-dials-close {
      appearance: none;
      width: 18px;
      height: 18px;
      padding: 0;
      border-radius: 3px;
      border: 1px solid rgba(255, 255, 255, 0.75);
      background: linear-gradient(180deg, #f07b65 0%, #d4381f 55%, #b5240e 100%);
      color: #ffffff;
      font: 700 11px/1 Tahoma, sans-serif;
      cursor: pointer;
    }
    .crt-dials-close:hover {
      filter: brightness(1.08);
    }
    .crt-dials-body {
      padding: 8px 10px 9px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .crt-dials-group {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .crt-dials-lbl {
      font-size: 10.5px;
      color: #2c2c2c;
      white-space: nowrap;
    }
    .crt-dials-seg {
      display: inline-flex;
      gap: 2px;
      background: #d8d4c3;
      padding: 2px;
      border-radius: 3px;
      border: 1px solid #a8a493;
    }
    .crt-dials-seg button {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: #222;
      font: 700 10px/1 Tahoma, sans-serif;
      padding: 3px 6px;
      border-radius: 2px;
      cursor: pointer;
    }
    .crt-dials-seg button:hover {
      background: rgba(255, 255, 255, 0.65);
    }
    .crt-dials-seg button.on {
      background: linear-gradient(180deg, #3c8bff 0%, #105fd6 100%);
      color: #ffffff;
      border-color: #0b48a8;
      text-shadow: 0 1px 0 rgba(0, 20, 68, 0.55);
    }
    .crt-dials-sep {
      height: 1px;
      background: linear-gradient(90deg, rgba(160, 155, 138, 0.25), rgba(160, 155, 138, 0.9), rgba(160, 155, 138, 0.25));
      margin: 2px 0;
    }
    .crt-dials-row {
      display: grid;
      grid-template-columns: 78px 1fr 38px;
      align-items: center;
      gap: 7px;
    }
    .crt-dials-row label {
      font-size: 10.5px;
      color: #222;
      cursor: pointer;
      white-space: nowrap;
    }
    .crt-dials-row input[type="range"] {
      width: 100%;
      margin: 0;
      accent-color: #0054e3;
      cursor: pointer;
      height: 14px;
    }
    .crt-dials-row output {
      font: 700 10px/1 "SF Mono", Menlo, Consolas, monospace;
      color: #003c9d;
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .crt-dials-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-top: 3px;
      padding-top: 6px;
      border-top: 1px solid #cbc6b2;
    }
    .crt-dials-btn {
      appearance: none;
      flex: 1;
      height: 23px;
      padding: 0 8px;
      border-radius: 3px;
      border: 1px solid #7f9db9;
      background: linear-gradient(180deg, #ffffff 0%, #ece9d8 85%, #d6d0bc 100%);
      color: #111;
      font: 700 10.5px/1 Tahoma, sans-serif;
      cursor: pointer;
    }
    .crt-dials-btn:hover {
      border-color: #0054e3;
      background: linear-gradient(180deg, #ffffff 0%, #f4f1e4 80%, #dfdac6 100%);
    }
    .crt-dials-btn.primary {
      border-color: #003c9d;
      background: linear-gradient(180deg, #4b96ff 0%, #1665de 80%, #0d4fb8 100%);
      color: #ffffff;
      text-shadow: 0 1px 0 rgba(0, 20, 68, 0.55);
    }
    .crt-dials-btn.primary:hover {
      filter: brightness(1.06);
    }
    .crt-dials-hint {
      font-size: 9.5px;
      color: #5e5b52;
      text-align: center;
      margin-top: -1px;
    }
    .xp-dials-tray-btn {
      appearance: none;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      height: 20px;
      padding: 0 6px;
      border-radius: 3px;
      border: 1px solid rgba(255, 255, 255, 0.34);
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.22) 0%, rgba(10, 62, 138, 0.32) 100%);
      color: #ffffff;
      font: 700 10px/1 Tahoma, sans-serif;
      letter-spacing: 0.02em;
      text-shadow: 0 1px 1px rgba(0, 24, 68, 0.7);
    }
    .xp-dials-tray-btn:hover,
    .xp-dials-tray-btn[aria-pressed="true"] {
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.38) 0%, rgba(18, 92, 192, 0.48) 100%);
      border-color: rgba(255, 255, 255, 0.7);
    }
  `;
  document.head.appendChild(style);
}

function setCrtMode(mode) {
  const valid = ['on', 'deep', 'off'].includes(mode) ? mode : 'on';
  const labels = { on: 'CRT', deep: 'CRT+', off: 'LCD' };
  document.documentElement.dataset.crt = valid;
  try { localStorage.setItem('chatwrap-crt', valid); } catch {}
  const trayBtn = document.getElementById('btn-crt-toggle');
  const trayLbl = document.getElementById('crt-toggle-lbl');
  if (trayBtn) {
    trayBtn.dataset.mode = valid;
    trayBtn.setAttribute('aria-pressed', String(valid !== 'off'));
  }
  if (trayLbl) trayLbl.textContent = labels[valid];
}

function mountDials() {
  injectStyles();
  const state = loadState();
  applyOptics(state);

  const panel = document.createElement('aside');
  panel.className = 'crt-dials-win';
  panel.id = 'crt-dials-panel';
  panel.setAttribute('aria-label', 'CRT Optics Tuning Dials');

  const sliderRowsHtml = SLIDERS.map(s => `
    <div class="crt-dials-row">
      <label for="crt-dial-${s.key}" title="Double-click to reset to 1.00">${s.label}</label>
      <input type="range" id="crt-dial-${s.key}" data-key="${s.key}" min="${s.min}" max="${s.max}" step="${s.step}" value="${state[s.key]}">
      <output id="crt-out-${s.key}">${s.fmt(state[s.key])}</output>
    </div>
  `).join('');

  panel.innerHTML = `
    <div class="crt-dials-bar" id="crt-dials-bar">
      <span class="crt-dials-bar-title">
        <span class="crt-dials-dot" aria-hidden="true"></span>
        <span>CRT Monitor Dials</span>
      </span>
      <button type="button" class="crt-dials-close" id="crt-dials-close" title="Hide dials (toggle in taskbar)">×</button>
    </div>
    <div class="crt-dials-body">
      <div class="crt-dials-group">
        <span class="crt-dials-lbl">Tube Mode</span>
        <div class="crt-dials-seg" role="group" aria-label="CRT tube mode">
          ${MODES.map(m => `<button type="button" data-crt-mode="${m.id}">${m.label}</button>`).join('')}
        </div>
      </div>
      <div class="crt-dials-group">
        <span class="crt-dials-lbl">Grain Type</span>
        <div class="crt-dials-seg" role="group" aria-label="CRT grain texture">
          ${SHAPES.map(s => `<button type="button" data-crt-shape="${s.id}">${s.label}</button>`).join('')}
        </div>
      </div>
      <div class="crt-dials-group">
        <span class="crt-dials-lbl">Warp Type</span>
        <div class="crt-dials-seg" role="group" aria-label="CRT geometric warp type">
          ${WARP_TYPES.map(w => `<button type="button" data-crt-warp-type="${w.id}">${w.label}</button>`).join('')}
        </div>
      </div>
      <div class="crt-dials-sep"></div>
      ${sliderRowsHtml}
      <div class="crt-dials-foot">
        <button type="button" class="crt-dials-btn" id="crt-dials-reset">Reset</button>
        <button type="button" class="crt-dials-btn primary" id="crt-dials-copy">Copy Preset</button>
      </div>
      <div class="crt-dials-hint">Drag titlebar to move · Double-click label to reset</div>
    </div>
  `;
  document.body.appendChild(panel);

  // Add a compact "Dials" toggle button in the XP System Tray next to CRT
  let trayToggle = null;
  const crtTrayBtn = document.getElementById('btn-crt-toggle');
  if (crtTrayBtn && crtTrayBtn.parentElement) {
    trayToggle = document.createElement('button');
    trayToggle.type = 'button';
    trayToggle.className = 'xp-dials-tray-btn';
    trayToggle.id = 'btn-crt-dials';
    trayToggle.textContent = 'Dials';
    trayToggle.title = 'Show / hide CRT tuning dials';
    trayToggle.setAttribute('aria-pressed', 'true');
    crtTrayBtn.insertAdjacentElement('afterend', trayToggle);
  }

  const syncModeButtons = () => {
    const cur = document.documentElement.dataset.crt || 'on';
    panel.querySelectorAll('[data-crt-mode]').forEach(btn => {
      const on = btn.dataset.crtMode === cur;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  };

  const syncShapeButtons = () => {
    panel.querySelectorAll('[data-crt-shape]').forEach(btn => {
      const on = btn.dataset.crtShape === state.grainShape;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  };

  const syncWarpButtons = () => {
    panel.querySelectorAll('[data-crt-warp-type]').forEach(btn => {
      const on = btn.dataset.crtWarpType === state.warpType;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  };

  const syncAllSliders = () => {
    for (const s of SLIDERS) {
      const input = panel.querySelector(`#crt-dial-${s.key}`);
      const out = panel.querySelector(`#crt-out-${s.key}`);
      if (input) input.value = String(state[s.key]);
      if (out) out.textContent = s.fmt(state[s.key]);
    }
  };

  syncModeButtons();
  syncShapeButtons();
  syncWarpButtons();
  // Ensure warp engine picks up saved dials if wrapped.js initializes slightly after us
  requestAnimationFrame(() => applyOptics(state));

  // Keep mode buttons synced if the user clicks the XP Tray CRT toggle directly
  const modeObs = new MutationObserver(syncModeButtons);
  modeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-crt'] });

  panel.querySelectorAll('[data-crt-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      setCrtMode(btn.dataset.crtMode);
      syncModeButtons();
    });
  });

  panel.querySelectorAll('[data-crt-shape]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.grainShape = btn.dataset.crtShape;
      applyOptics(state);
      saveState(state);
      syncShapeButtons();
    });
  });

  panel.querySelectorAll('[data-crt-warp-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.warpType = btn.dataset.crtWarpType;
      applyOptics(state);
      saveState(state);
      syncWarpButtons();
    });
  });

  for (const s of SLIDERS) {
    const input = panel.querySelector(`#crt-dial-${s.key}`);
    const out = panel.querySelector(`#crt-out-${s.key}`);
    const lbl = panel.querySelector(`label[for="crt-dial-${s.key}"]`);
    if (input) {
      input.addEventListener('input', () => {
        const val = Number(input.value);
        state[s.key] = val;
        if (out) out.textContent = s.fmt(val);
        applyOptics(state);
        saveState(state);
      });
    }
    if (lbl) {
      lbl.addEventListener('dblclick', () => {
        state[s.key] = DEFAULTS[s.key];
        if (input) input.value = String(state[s.key]);
        if (out) out.textContent = s.fmt(state[s.key]);
        applyOptics(state);
        saveState(state);
      });
    }
  }

  panel.querySelector('#crt-dials-reset').addEventListener('click', () => {
    Object.assign(state, DEFAULTS);
    applyOptics(state);
    saveState(state);
    syncShapeButtons();
    syncWarpButtons();
    syncAllSliders();
  });

  const copyBtn = panel.querySelector('#crt-dials-copy');
  copyBtn.addEventListener('click', async () => {
    const snapshot = {
      mode: document.documentElement.dataset.crt || 'on',
      ...state,
    };
    const text = JSON.stringify(snapshot);
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = 'Copied!';
    } catch {
      window.prompt('Copy CRT preset JSON:', text);
      copyBtn.textContent = 'Ready';
    }
    setTimeout(() => { copyBtn.textContent = 'Copy Preset'; }, 1400);
  });

  const setOpen = (open) => {
    panel.hidden = !open;
    if (trayToggle) trayToggle.setAttribute('aria-pressed', String(open));
  };

  panel.querySelector('#crt-dials-close').addEventListener('click', () => setOpen(false));
  if (trayToggle) {
    trayToggle.addEventListener('click', () => setOpen(panel.hidden));
  }

  // Draggable titlebar so you can move the dials out of the way of any view
  const bar = panel.querySelector('#crt-dials-bar');
  let drag = null;
  bar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const rect = panel.getBoundingClientRect();
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    bar.setPointerCapture(e.pointerId);
  });
  bar.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const maxX = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
    const maxY = Math.max(8, window.innerHeight - panel.offsetHeight - 40);
    const x = Math.min(maxX, Math.max(8, e.clientX - drag.dx));
    const y = Math.min(maxY, Math.max(8, e.clientY - drag.dy));
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  });
  const endDrag = () => { drag = null; };
  bar.addEventListener('pointerup', endDrag);
  bar.addEventListener('pointercancel', endDrag);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountDials, { once: true });
} else {
  mountDials();
}
