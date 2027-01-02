/* ========================================================================= */
/* CRT GEOMETRIC DEFLECTION WARP & GLASS MICRO-REFRACTION ENGINE             */
/* Pre-bakes a seamless periodic 256x256 displacement PNG once on startup    */
/* and shifts it through a lightweight SVG <feDisplacementMap> so straight   */
/* text, icons, and XP borders subtly breathe like an analog CRT beam        */
/* refracting through curved lead glass (applied to content wrappers, never  */
/* <body>, so position: fixed layers stay viewport-pinned).                  */
/* ========================================================================= */

export const CRT_WARP_DEFAULTS = {
  warpType: 'both',   // 'both' | 'deflect' | 'glass'
  warp: 0,            // off by default so SVG <feDisplacementMap> never tweaks/re-rasterizes on tab switches; opt-in via Merlin Glass tuner
  warpSpeed: 0.55,    // gentle rolling H-sync drift when enabled
};

const TILE = 256;
const SVG_NS = 'http://www.w3.org/2000/svg';
const mapCache = new Map();

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function buildDisplacementTile(type) {
  if (mapCache.has(type)) return mapCache.get(type);
  const canvas = document.createElement('canvas');
  canvas.width = TILE;
  canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(TILE, TILE);
  const d = img.data;
  const TAU = Math.PI * 2;

  for (let y = 0; y < TILE; y++) {
    const ny = y / TILE;
    // Multi-harmonic rolling horizontal H-sync / AC mains deflection wave (periodic in y)
    const hSync =
      Math.sin(ny * TAU * 2.0) * 0.56
      + Math.sin(ny * TAU * 5.0 + 1.35) * 0.28
      + Math.sin(ny * TAU * 11.0 - 0.7) * 0.16;

    for (let x = 0; x < TILE; x++) {
      const nx = x / TILE;
      // Seamless periodic curved-glass / aperture micro-refraction interference
      const glassX =
        Math.sin(nx * TAU * 7.0 + ny * TAU * 3.0) * 0.34
        + Math.cos(nx * TAU * 13.0 - ny * TAU * 9.0 + 0.8) * 0.28
        + Math.sin(nx * TAU * 23.0 + ny * TAU * 17.0 - 1.2) * 0.22
        + Math.cos(nx * TAU * 37.0 + ny * TAU * 29.0) * 0.16;

      const glassY =
        Math.cos(nx * TAU * 6.0 - ny * TAU * 8.0 + 0.5) * 0.36
        + Math.sin(nx * TAU * 15.0 + ny * TAU * 11.0 - 0.9) * 0.30
        + Math.cos(nx * TAU * 27.0 - ny * TAU * 21.0 + 1.7) * 0.20
        + Math.sin(nx * TAU * 39.0 + ny * TAU * 31.0) * 0.14;

      let dx = 0;
      let dy = 0;
      if (type === 'deflect') {
        dx = hSync;
        dy = 0;
      } else if (type === 'glass') {
        dx = glassX * 0.85;
        dy = glassY * 0.65;
      } else {
        // 'both': horizontal H-sync deflection ripple + subtle curved-glass micro-refraction
        dx = hSync * 0.68 + glassX * 0.32;
        dy = glassY * 0.34;
      }

      const i = (y * TILE + x) * 4;
      d[i]     = clampByte(128 + dx * 124); // R -> X displacement
      d[i + 1] = clampByte(128 + dy * 124); // G -> Y displacement
      d[i + 2] = 128;                       // B -> unused
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  mapCache.set(type, url);
  return url;
}

export function initCrtWarp(initial = {}) {
  if (typeof document === 'undefined') return null;
  if (window.__crtWarp) return window.__crtWarp;

  const state = {
    warpType: ['both', 'deflect', 'glass'].includes(initial.warpType) ? initial.warpType : CRT_WARP_DEFAULTS.warpType,
    warp: Number.isFinite(Number(initial.warp)) ? Number(initial.warp) : CRT_WARP_DEFAULTS.warp,
    warpSpeed: Number.isFinite(Number(initial.warpSpeed)) ? Number(initial.warpSpeed) : CRT_WARP_DEFAULTS.warpSpeed,
  };

  // Inject hidden SVG filter once
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;pointer-events:none;';

  const defs = document.createElementNS(SVG_NS, 'defs');
  const filter = document.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', 'crt-warp-filter');
  filter.setAttribute('x', '0');
  filter.setAttribute('y', '0');
  filter.setAttribute('width', '100%');
  filter.setAttribute('height', '100%');
  filter.setAttribute('color-interpolation-filters', 'sRGB');

  const feImg = document.createElementNS(SVG_NS, 'feImage');
  feImg.setAttribute('id', 'crt-warp-img');
  feImg.setAttribute('x', '0');
  feImg.setAttribute('y', '0');
  feImg.setAttribute('width', String(TILE));
  feImg.setAttribute('height', String(TILE));
  feImg.setAttribute('preserveAspectRatio', 'none');
  feImg.setAttribute('result', 'tile');

  const feTile = document.createElementNS(SVG_NS, 'feTile');
  feTile.setAttribute('in', 'tile');
  feTile.setAttribute('result', 'tiled');

  const feDisp = document.createElementNS(SVG_NS, 'feDisplacementMap');
  feDisp.setAttribute('id', 'crt-warp-disp');
  feDisp.setAttribute('in', 'SourceGraphic');
  feDisp.setAttribute('in2', 'tiled');
  feDisp.setAttribute('scale', String(state.warp));
  feDisp.setAttribute('xChannelSelector', 'R');
  feDisp.setAttribute('yChannelSelector', 'G');

  filter.appendChild(feImg);
  filter.appendChild(feTile);
  filter.appendChild(feDisp);
  defs.appendChild(filter);
  svg.appendChild(defs);
  document.body.appendChild(svg);

  let currentTileType = '';
  let rafId = 0;
  let lastTick = 0;
  let phaseY = 0;
  let stepIdx = 0;
  const BOIL_X = [0, -7, 5, -3, 9, -6, 4, -8];
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

  const ensureTile = () => {
    if (currentTileType === state.warpType) return;
    currentTileType = state.warpType;
    const url = buildDisplacementTile(currentTileType);
    if (url) {
      feImg.setAttribute('href', url);
      feImg.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url);
    }
  };

  const syncDom = () => {
    const mode = document.documentElement.dataset.crt || 'on';
    const active = mode !== 'off' && state.warp > 0.001;
    if (active) {
      ensureTile();
      feDisp.setAttribute('scale', state.warp.toFixed(2));
      document.documentElement.dataset.crtWarp = 'on';
    } else {
      delete document.documentElement.dataset.crtWarp;
    }
    maybeSchedule();
  };

  const isWarpSuspended = () => {
    if (document.documentElement.classList.contains('merlin-open')) return true;
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'TEXTAREA' || tag === 'INPUT' || el.isContentEditable;
  };

  const tick = (now) => {
    rafId = 0;
    const mode = document.documentElement.dataset.crt || 'on';
    if (document.hidden || isWarpSuspended() || mode === 'off' || state.warp <= 0.001 || state.warpSpeed <= 0.001 || (reduceMotion && reduceMotion.matches)) {
      return;
    }
    // Gentle analog optical drift (~12-16fps subtle rolling wave, zero glitch)
    const stepMs = Math.max(36, Math.min(220, 72 / state.warpSpeed));
    if (now - lastTick >= stepMs) {
      lastTick = now;
      phaseY = (phaseY + 5 * state.warpSpeed) % TILE;
      stepIdx = (stepIdx + 1) % BOIL_X.length;
      const ox = state.warpType === 'deflect' ? 0 : BOIL_X[stepIdx];
      feImg.setAttribute('x', String(ox));
      feImg.setAttribute('y', String(Math.round(phaseY) - TILE));
    }
    rafId = requestAnimationFrame(tick);
  };

  const maybeSchedule = () => {
    const mode = document.documentElement.dataset.crt || 'on';
    const shouldRun = !document.hidden
      && !isWarpSuspended()
      && mode !== 'off'
      && state.warp > 0.001
      && state.warpSpeed > 0.001
      && !(reduceMotion && reduceMotion.matches);
    if (shouldRun && !rafId) {
      rafId = requestAnimationFrame(tick);
    } else if (!shouldRun && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const modeObs = new MutationObserver(syncDom);
  modeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-crt', 'class'] });
  document.addEventListener('visibilitychange', maybeSchedule);
  document.addEventListener('focusin', maybeSchedule, true);
  document.addEventListener('focusout', () => setTimeout(maybeSchedule, 30), true);
  if (reduceMotion && reduceMotion.addEventListener) {
    reduceMotion.addEventListener('change', maybeSchedule);
  }

  const api = {
    getState: () => ({ ...state }),
    update: (patch = {}) => {
      if (patch.warpType && ['both', 'deflect', 'glass'].includes(patch.warpType)) {
        state.warpType = patch.warpType;
      }
      if (patch.warp !== undefined && Number.isFinite(Number(patch.warp))) {
        state.warp = Math.max(0, Math.min(4.0, Number(patch.warp)));
      }
      if (patch.warpSpeed !== undefined && Number.isFinite(Number(patch.warpSpeed))) {
        state.warpSpeed = Math.max(0, Math.min(2.0, Number(patch.warpSpeed)));
      }
      syncDom();
    },
    reset: () => {
      Object.assign(state, CRT_WARP_DEFAULTS);
      syncDom();
    },
  };

  window.__crtWarp = api;
  syncDom();
  return api;
}
