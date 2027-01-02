/* Hardware-composited Windows XP Luna Cursor Overlay.
 *
 * Root-cause fix (same pattern as ency.world's reticle.js):
 * On macOS (Safari & Chrome), CSS `cursor: url(...)` flickers back to the native
 * macOS arrow whenever the pointer crosses cursor-type boundaries, <canvas>
 * layers, position:fixed chrome, backdrop-filter, or mouse-focus events.
 *
 * Instead, when a fine pointer is present, we apply ONE uniform
 * `cursor: none !important` rule across the entire document (zero cursor-type
 * boundaries) and render a pre-decoded, GPU-composited `translate3d` sprite
 * overlay synced to requestAnimationFrame. */

const CURSORS = [
  { id: 'arrow',    src: 'assets/cursors/arrow.png',    hx: 1,  hy: 1  },
  { id: 'hand',     src: 'assets/cursors/hand.png',     hx: 6,  hy: 1  },
  { id: 'text',     src: 'assets/cursors/text.png',     hx: 8,  hy: 10 },
  { id: 'move',     src: 'assets/cursors/move.png',     hx: 11, hy: 11 },
  { id: 'ns',       src: 'assets/cursors/ns.png',       hx: 11, hy: 11 },
  { id: 'ew',       src: 'assets/cursors/ew.png',       hx: 11, hy: 11 },
  { id: 'nwse',     src: 'assets/cursors/nwse.png',     hx: 11, hy: 11 },
  { id: 'nesw',     src: 'assets/cursors/nesw.png',     hx: 11, hy: 11 },
  { id: 'progress', src: 'assets/cursors/progress.png', hx: 1,  hy: 1  },
  { id: 'wait',     src: 'assets/cursors/wait.png',     hx: 10, hy: 11 },
  { id: 'no',       src: 'assets/cursors/no.png',       hx: 10, hy: 10 },
];

const CURSOR_MAP = new Map(CURSORS.map(c => [c.id, c]));

// Native OS popup/iframe surfaces where we yield cleanly back to the child/OS cursor
const YIELD_NATIVE_SEL = 'select, iframe';

const TEXT_SEL =
  'input[type="text"], input[type="search"], input[type="url"], input[type="email"], ' +
  'input[type="password"], input[type="number"], input:not([type]), textarea, [contenteditable="true"], ' +
  '.xp-addr-search, .agent-input, .vault-search, .picker-search, .merlin-app-textarea';

const HAND_SEL =
  'a, button, summary, label, [role="button"], [role="tab"], [role="menuitem"], ' +
  'input[type="checkbox"], input[type="radio"], input[type="range"], ' +
  '.xp-desk-icon, .xp-cap, .xp-btn, .xp-tab, .xp-chat-tab, .xp-chat-tab-x, .xp-chat-action, .xp-chat-add, ' +
  '.xp-green-dot, .xp-start-btn, .xp-tb-pill, .xp-tray-update, .xp-ub-close, .xp-agent-toggle, ' +
  '.lm-arrow-btn, .lm-slide-media, .lm-tl-photo, .lm-tl-card, .lm-tl-strip-thumb, .lm-tl-item, .lm-tl-date-btn, ' +
  '.p-tile, .rail-mo, .aim-tab, .aim-attach, .aim-buddy-btn, .pr-btn, .pr-dot, ' +
  '.vg-card.is-clickable, .vg-thumb, .vg-media-btn, .vg-fetch-btn, .vg-audio-vis, .vault-row.is-previewable, ' +
  '.share-card-stage, .share-film-overlay, .share-film-canvas, ' +
  '.agent-mini-btn, .agent-close-btn, .agent-chip, .agent-send-btn, .agent-copy-btn, .agent-attach-btn, .agent-attach-rm, ' +
  '.agent-merlin-avatar, .agent-head-ico, .mw-btn, .mw-preset, .mw-seg, .mw-swatch, .mw-shot, ' +
  '.xp-addr-input, .xp-addr-res, .xp-date-jump, .xp-sm-item, .xp-sm-util, .xp-sm-chat, .xp-sm-foot-btn, ' +
  '.xp-exp-navbtn, .xp-task-link, .xp-tile, button.lb-row, .row, .mode, .is-ctx-quote, .is-ctx-ref, [data-ctx-quote], [data-ctx-ref]';

const DISABLED_SEL = 'button:disabled, [aria-disabled="true"], .xp-btn:disabled, .agent-send-btn:disabled';

const PREVENT_FOCUS_RESET_SEL =
  'a, button, [role="button"], [role="tab"], [role="menuitem"], ' +
  '.xp-desk-icon, .xp-cap, .xp-btn, .xp-tab, .xp-chat-tab, .xp-start-btn, .xp-tb-pill, ' +
  '.xp-sm-item, .xp-sm-util, .xp-tile, .xp-task-link, .p-tile, .lm-arrow-btn, .pr-btn, .pr-dot';

let mounted = false;

function resolveCursorKind(target) {
  const body = document.body;
  if (!body) return 'arrow';

  // 1. Locked modal drag / resize states always win across the whole desktop
  if (body.classList.contains('win-resizing')) {
    const dir = body.dataset.resizeDir || '';
    if (dir === 'n' || dir === 's') return 'ns';
    if (dir === 'e' || dir === 'w') return 'ew';
    if (dir === 'nw' || dir === 'se') return 'nwse';
    if (dir === 'ne' || dir === 'sw') return 'nesw';
  }
  if (body.classList.contains('win-dragging') || document.querySelector('.xp-agent-drawer.is-dragging')) {
    return 'arrow';
  }

  const node = target instanceof Element ? target : null;
  if (!node) {
    return body.classList.contains('xp-loading-busy') ? 'progress' : 'arrow';
  }

  // 2. Window resize handles (main window + Merlin OS windows)
  const rh = node.closest('.xp-resize-h, .merlin-resize-se');
  if (rh) {
    if (rh.classList.contains('merlin-resize-se')) return 'nwse';
    const d = rh.dataset.dir || '';
    if (d === 'n' || d === 's') return 'ns';
    if (d === 'e' || d === 'w') return 'ew';
    if (d === 'nw' || d === 'se') return 'nwse';
    if (d === 'ne' || d === 'sw') return 'nesw';
  }

  // 3. Caption buttons inside titlebars get hand; the titlebar itself stays XP arrow
  if (node.closest('.xp-cap')) return 'hand';
  if (node.closest('.xp-titlebar, .merlin-win-bar, .agent-head')) {
    if (node.closest('button, .agent-head-ico')) return 'hand';
    return 'arrow';
  }

  // 4. Waiting / disabled controls
  if (node.closest('.vg-fetch-btn:disabled')) return 'wait';
  if (node.closest(DISABLED_SEL)) return 'no';

  // 5. Special canvases (MapQuest, waveform scrubber, 3D STL)
  const mapCv = node.closest('#map-canvas');
  if (mapCv) {
    if (mapCv.classList.contains('is-panning')) return 'move';
    if (mapCv.classList.contains('is-pin-hover')) return 'hand';
    return 'arrow';
  }
  if (node.closest('#wave-canvas')) return 'ew';
  if (node.closest('.vg-stl-stage canvas, .vm-stl-stage canvas, .vp-stl-canvas')) return 'move';

  // 6. Text inputs (classic Windows XP I-Beam)
  if (node.closest(TEXT_SEL)) return 'text';

  // 7. Interactive controls (classic Windows XP Pointing Hand)
  if (node.closest(HAND_SEL)) return 'hand';

  // 8. Background loading state
  if (body.classList.contains('xp-loading-busy')) return 'progress';

  return 'arrow';
}

export function mountXpCursor() {
  if (mounted) return;
  if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
  if (window.matchMedia?.('(forced-colors: active)').matches) return;
  mounted = true;

  const el = document.createElement('div');
  el.id = 'xp-cursor';
  el.setAttribute('aria-hidden', 'true');

  // Pre-mount all 11 tiny 32x32 sprites inside the GPU layer so switching shapes is 0ms with zero re-decode
  const imgs = new Map();
  for (const c of CURSORS) {
    const im = document.createElement('img');
    im.src = new URL(`../${c.src}`, import.meta.url).href;
    im.alt = '';
    im.width = 32;
    im.height = 32;
    im.decoding = 'sync';
    im.draggable = false;
    im.className = `xp-cur-img${c.id === 'arrow' ? ' on' : ''}`;
    im.dataset.cur = c.id;
    im.style.transform = `translate3d(${-c.hx}px, ${-c.hy}px, 0)`;
    el.appendChild(im);
    imgs.set(c.id, im);
  }
  document.body.appendChild(el);

  const root = document.documentElement;
  root.classList.add('has-xp-cursor');

  let visible = false;
  let curKind = 'arrow';
  let lastX = -100;
  let lastY = -100;
  let raf = 0;

  const paint = () => {
    raf = 0;
    el.style.transform = `translate3d(${lastX}px, ${lastY}px, 0)`;
  };

  const schedulePaint = () => {
    if (!raf) raf = requestAnimationFrame(paint);
  };

  const show = (on) => {
    if (visible === on) return;
    visible = on;
    el.classList.toggle('on', on);
  };

  const setKind = (next) => {
    if (next === curKind) return;
    const prevImg = imgs.get(curKind);
    const nextImg = imgs.get(next);
    if (!nextImg) return;
    if (prevImg) prevImg.classList.remove('on');
    nextImg.classList.add('on');
    curKind = next;
  };

  const syncTarget = (target) => {
    const node = target instanceof Element ? target : null;
    if (node && node.closest(YIELD_NATIVE_SEL)) {
      show(false);
      return;
    }
    show(true);
    setKind(resolveCursorKind(node));
  };

  const notifyParentIfEmbedded = () => {
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ type: 'xp-cursor:hide' }, location.origin);
      } catch {}
    }
  };

  const onMove = (e) => {
    if (e.pointerType === 'touch') {
      show(false);
      root.classList.remove('has-xp-cursor');
      return;
    }
    if (!root.classList.contains('has-xp-cursor')) root.classList.add('has-xp-cursor');
    notifyParentIfEmbedded();
    lastX = e.clientX;
    lastY = e.clientY;
    schedulePaint();
    syncTarget(e.target);
  };

  window.addEventListener('pointermove', onMove, { passive: true, capture: true });
  window.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const node = e.target instanceof Element ? e.target : null;
    if (node && node.closest(YIELD_NATIVE_SEL)) {
      show(false);
    }
  }, { passive: true, capture: true });
  window.addEventListener('pointerout', (e) => {
    if (!e.relatedTarget) show(false);
  }, { passive: true });
  window.addEventListener('message', (e) => {
    if (e.origin === location.origin && e.data?.type === 'xp-cursor:hide') {
      show(false);
    }
  });

  // Prevent mouse-down on buttons/links from triggering macOS mouse-focus NSCursor resets
  // while leaving text inputs, selects, window drag bars, and canvas interactions untouched.
  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const node = e.target instanceof Element ? e.target : null;
    if (!node || node.closest(YIELD_NATIVE_SEL) || node.closest(TEXT_SEL)) return;
    if (node.closest(PREVENT_FOCUS_RESET_SEL)) {
      e.preventDefault();
    }
  });

  window.addEventListener('dragstart', (e) => {
    const node = e.target instanceof Element ? e.target : null;
    if (node && node.closest('a, img') && !node.closest(YIELD_NATIVE_SEL) && !node.closest(TEXT_SEL)) {
      e.preventDefault();
    }
  });

  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    lastX = e.clientX;
    lastY = e.clientY;
    schedulePaint();
    syncTarget(e.target);
  }, { passive: true, capture: true });

  window.addEventListener('pointerup', () => {
    if (visible && lastX >= 0) syncTarget(document.elementFromPoint(lastX, lastY));
  }, { passive: true, capture: true });

  root.addEventListener('pointerleave', () => show(false), { passive: true });
  window.addEventListener('blur', () => show(false));

  // Re-evaluate cursor when #map-canvas toggles is-pin-hover / is-panning or body toggles drag/resize/loading
  const recheckAtLastPoint = () => {
    if (!visible || lastX < 0) return;
    syncTarget(document.elementFromPoint(lastX, lastY));
  };
  const bodyObs = new MutationObserver(recheckAtLastPoint);
  bodyObs.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-resize-dir'] });

  const mapCv = document.getElementById('map-canvas');
  if (mapCv) {
    const mapObs = new MutationObserver(recheckAtLastPoint);
    mapObs.observe(mapCv, { attributes: true, attributeFilter: ['class'] });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => mountXpCursor(), { once: true });
} else {
  mountXpCursor();
}
