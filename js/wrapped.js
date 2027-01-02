import { WORLD_CAMERA } from './map-filters.js?v=8';
import { initShareView, resetShareView } from './share.js?v=16';
import { initCrtWarp } from './crt-warp.js?v=8';
import {
  applyAnchoredZoom,
  applyScreenPan,
  clampCamera,
  classifyWheelGesture,
  clusterMapPhotos,
  computePinClickAction,
  fitCameraToPoints,
  mapScalePx,
  mercY,
  projectPoint,
  stepCameraAnimation,
} from './map-gestures.js?v=8';

const DEFAULT_PALETTE = ['#c84900', '#004eb8', '#6a24d6', '#137a46', '#b8254b', '#0e7488', '#8a4b08', '#2f5d9f', '#7c2d73', '#1f7a68'];
let COLORS = {};
let MEMBER_IDS = [];
let CHAT_TITLE = 'Group Chat';
let WRAP_YEAR = 2026;
const FONT_UI = 'Tahoma, "Trebuchet MS", sans-serif';
const FONT_TITLE = '"Trebuchet MS", Tahoma, sans-serif';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const VIEW_ORDER = ['map', 'photos', 'vault', 'aim', 'principles', 'share'];

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function memberCssKey(id) {
  return String(id ?? '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function escRedact(s) {
  return esc(s).replace(/█+/g, m => `<span class="redacted-bar" aria-label="redacted">${m}</span>`);
}

function fixSecondPersonGrammar(s) {
  return String(s ?? '')
    .replace(/\bYou['’]s\b/g, (m, offset, str) => {
      const before = str.slice(0, offset).trimEnd();
      const atStart = !before || /[.!?:—(\n]$/.test(before);
      return atStart ? 'Your' : 'your';
    })
    .replace(/\bYou\s+(is|was|has)\b/g, (m, verb, offset, str) => {
      const before = str.slice(0, offset).trimEnd();
      const atStart = !before || /[.!?:—(\n]$/.test(before);
      const map = { is: 'are', was: 'were', has: 'have' };
      return `${atStart ? 'You' : 'you'} ${map[verb] || verb}`;
    });
}

function colorize(s) {
  const out = escRedact(fixSecondPersonGrammar(s));
  if (!MEMBER_IDS.length) return out;
  const sortedIds = [...MEMBER_IDS].sort((a, b) => b.length - a.length);
  const pat = new RegExp(`(?<!-)\\b(${sortedIds.map(escapeRegExp).join('|')})(['’]s)?\\b(?!-factor)`, 'g');
  return out.replace(pat, (m, ch, poss, offset, str) => {
    // Avoid highlighting ordinary English words "A", "I", or "You" when followed by a lowercase word (e.g. "You should...")
    if ((ch === 'A' || ch === 'I' || ch === 'You') && !poss) {
      const after = str.slice(offset + m.length);
      if (/^\s+[a-z]/.test(after)) return m;
    }
    return `<strong class="c-${memberCssKey(ch)}">${esc(ch)}${poss || ''}</strong>`;
  });
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

// Local daemon tab-presence heartbeat (lets `serve.mjs --daemon` shut down cleanly when the last browser tab closes)
(function initLocalTabLifecycle() {
  if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
  const tabId = `cw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const ping = () => {
    fetch('/api/lifecycle/ping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tabId }),
      keepalive: true,
    }).catch(() => {});
  };
  const bye = () => {
    const payload = JSON.stringify({ tabId });
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/lifecycle/bye', new Blob([payload], { type: 'application/json' }));
    } else {
      fetch('/api/lifecycle/bye', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(() => {});
    }
  };
  ping();
  const iv = setInterval(ping, 5000);
  window.addEventListener('pagehide', () => { clearInterval(iv); bye(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) ping(); });
})();

function dayOfYear(iso) {
  const d = new Date(iso + 'T12:00:00');
  const start = new Date(`${WRAP_YEAR}-01-01T12:00:00`);
  return Math.max(0, Math.min(365, Math.round((d - start) / 86400000)));
}

function injectMemberStyles(members) {
  document.getElementById('dynamic-member-styles')?.remove();
  const styleEl = document.createElement('style');
  styleEl.id = 'dynamic-member-styles';
  styleEl.textContent = members.map(m => {
    const id = memberCssKey(m.id);
    const col = m.color || '#004eb8';
    return `
      .c-${id} { color: ${col}; font-weight: 700; }
      .lb-badge.m-${id}, .p-tile-who.m-${id} { background: ${col}; }
      .lb-fill.m-${id} { background: linear-gradient(180deg, color-mix(in srgb, ${col} 62%, white) 0%, ${col} 60%, color-mix(in srgb, ${col} 78%, black) 100%); }
      .aim-handle.m-${id} { color: ${col}; }
    `;
  }).join('\n');
  document.head.appendChild(styleEl);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
}

function initCrtOptics() {
  document.documentElement.dataset.crt = 'on';
  initCrtWarp();
}

function startClock() {
  const el = document.getElementById('xp-clock');
  const tick = () => {
    const d = new Date();
    const h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    el.textContent = `${h % 12 || 12}:${m} ${h >= 12 ? 'PM' : 'AM'}`;
  };
  tick();
  setInterval(tick, 15000);
}

function initWindowControls() {
  const wrap = document.getElementById('xp-desktop-wrap');
  const titlebar = document.getElementById('xp-titlebar');
  const minBtn = document.getElementById('btn-win-min');
  const maxBtn = document.getElementById('btn-win-max');
  const clsBtn = document.getElementById('btn-win-cls');
  const tbApp = document.getElementById('xp-tb-app');
  const deskIcon = document.getElementById('xp-desk-chatwrap');
  const startBtn = document.querySelector('.xp-start-btn');
  if (!wrap) return;

  let winState = 'normal'; // 'normal' | 'minimized' | 'closed'
  let maximized = false;
  let winDx = 0;
  let winDy = 0;
  let customW = null;
  let customH = null;
  const TASKBAR_H = 34;
  const TITLEBAR_H = 30;
  const MIN_WIN_W = 720;
  const MIN_WIN_H = 460;
  const MIN_VISIBLE_X = 160;

  const applyWinGeometry = () => {
    const isMax = maximized && winState === 'normal';
    if (isMax) {
      wrap.style.transform = '';
      wrap.style.width = '';
      wrap.style.height = '';
      wrap.style.maxWidth = '';
      return;
    }
    if (customW != null) {
      wrap.style.width = `${Math.round(customW)}px`;
      wrap.style.maxWidth = 'none';
    } else {
      wrap.style.width = '';
      wrap.style.maxWidth = '';
    }
    if (customH != null) {
      wrap.style.height = `${Math.round(customH)}px`;
    } else {
      wrap.style.height = '';
    }
    if (winDx !== 0 || winDy !== 0) {
      wrap.style.transform = `translate3d(${Math.round(winDx)}px, ${Math.round(winDy)}px, 0)`;
    } else {
      wrap.style.transform = '';
    }
  };

  const clampWinOffset = () => {
    if (maximized || winState !== 'normal') return;
    const rect = wrap.getBoundingClientRect();
    const baseLeft = rect.left - winDx;
    const baseTop = rect.top - winDy;
    const minDx = (MIN_VISIBLE_X - rect.width) - baseLeft;
    const maxDx = (window.innerWidth - MIN_VISIBLE_X) - baseLeft;
    const minDy = -baseTop;
    const maxDy = Math.max(minDy, (window.innerHeight - TASKBAR_H - TITLEBAR_H) - baseTop);
    winDx = Math.max(minDx, Math.min(maxDx, winDx));
    winDy = Math.max(minDy, Math.min(maxDy, winDy));
    applyWinGeometry();
  };

  const sync = (triggerResize = false) => {
    const isMax = maximized && winState === 'normal';
    wrap.classList.toggle('is-minimized', winState === 'minimized');
    wrap.classList.toggle('is-closed', winState === 'closed');
    wrap.classList.toggle('is-maximized', isMax);
    document.body.classList.toggle('win-maximized', isMax);
    applyWinGeometry();
    if (maxBtn) {
      maxBtn.classList.toggle('is-restorable', maximized);
      maxBtn.setAttribute('aria-pressed', String(maximized));
      maxBtn.title = maximized ? 'Restore Down' : 'Maximize';
      maxBtn.setAttribute('aria-label', maximized ? 'Restore window' : 'Maximize window');
    }
    if (tbApp) {
      tbApp.hidden = winState === 'closed';
      const active = winState === 'normal';
      tbApp.classList.toggle('on', active);
      tbApp.setAttribute('aria-pressed', String(active));
    }
    if (triggerResize && winState === 'normal') {
      setTimeout(() => { window.dispatchEvent(new Event('resize')); }, 160);
    }
  };

  minBtn?.addEventListener('click', () => {
    winState = 'minimized';
    sync(false);
  });

  const toggleMaximize = () => {
    if (winState !== 'normal') winState = 'normal';
    maximized = !maximized;
    sync(true);
  };
  maxBtn?.addEventListener('click', toggleMaximize);
  titlebar?.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    toggleMaximize();
  });

  // Draggable Windows XP Titlebar (with authentic tear-off from maximized)
  let dragState = null;
  titlebar?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('button, a, input')) return;
    if (winState !== 'normal') return;
    const rect = wrap.getBoundingClientRect();
    dragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startDx: winDx,
      startDy: winDy,
      baseLeft: rect.left - winDx,
      baseTop: rect.top - winDy,
      winW: rect.width,
      startedMax: maximized,
      toreOff: false,
      active: false,
    };
    try { titlebar.setPointerCapture(e.pointerId); } catch {}
  });
  titlebar?.addEventListener('pointermove', (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const rawDx = e.clientX - dragState.startX;
    const rawDy = e.clientY - dragState.startY;
    if (!dragState.active) {
      const thresh = dragState.startedMax ? 6 : 3;
      if (Math.hypot(rawDx, rawDy) < thresh) return;
      if (dragState.startedMax) {
        const rx = e.clientX / Math.max(1, window.innerWidth);
        maximized = false;
        winDx = 0;
        winDy = 0;
        sync(false);
        const restored = wrap.getBoundingClientRect();
        dragState.baseLeft = restored.left;
        dragState.baseTop = restored.top;
        dragState.winW = restored.width;
        dragState.startDx = (e.clientX - rx * restored.width) - restored.left;
        dragState.startDy = (e.clientY - 15) - restored.top;
        dragState.startX = e.clientX;
        dragState.startY = e.clientY;
        dragState.startedMax = false;
        dragState.toreOff = true;
      }
      dragState.active = true;
      wrap.classList.add('is-dragging');
      document.body.classList.add('win-dragging');
      deskIcon?.classList.remove('selected');
    }
    const nextDx = dragState.startDx + (e.clientX - dragState.startX);
    const nextDy = dragState.startDy + (e.clientY - dragState.startY);
    const minDx = (MIN_VISIBLE_X - dragState.winW) - dragState.baseLeft;
    const maxDx = (window.innerWidth - MIN_VISIBLE_X) - dragState.baseLeft;
    const minDy = -dragState.baseTop;
    const maxDy = Math.max(minDy, (window.innerHeight - TASKBAR_H - TITLEBAR_H) - dragState.baseTop);
    winDx = Math.max(minDx, Math.min(maxDx, nextDx));
    winDy = Math.max(minDy, Math.min(maxDy, nextDy));
    applyWinGeometry();
  });
  const endWindowDrag = (e) => {
    if (!dragState || (e && e.pointerId !== dragState.pointerId)) return;
    const wasTornOff = dragState.toreOff;
    try { titlebar?.releasePointerCapture(dragState.pointerId); } catch {}
    dragState = null;
    wrap.classList.remove('is-dragging');
    document.body.classList.remove('win-dragging');
    if (wasTornOff) window.dispatchEvent(new Event('resize'));
  };
  titlebar?.addEventListener('pointerup', endWindowDrag);
  titlebar?.addEventListener('pointercancel', endWindowDrag);

  // Authentic Windows XP Edge & Corner Resizing
  let resizeState = null;
  let resizeRaf = 0;
  wrap.querySelectorAll('.xp-resize-h').forEach(handle => {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || maximized || winState !== 'normal') return;
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      resizeState = {
        handle,
        dir: handle.dataset.dir || '',
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startW: rect.width,
        startH: rect.height,
        startLeft: rect.left,
        startTop: rect.top,
      };
      wrap.classList.add('is-resizing');
      document.body.classList.add('win-resizing');
      document.body.dataset.resizeDir = handle.dataset.dir || '';
      try { handle.setPointerCapture(e.pointerId); } catch {}
    });
    handle.addEventListener('pointermove', (e) => {
      if (!resizeState || e.pointerId !== resizeState.pointerId) return;
      const { dir, startX, startY, startW, startH, startLeft, startTop } = resizeState;
      const dmx = e.clientX - startX;
      const dmy = e.clientY - startY;
      const maxW = Math.max(MIN_WIN_W, window.innerWidth - 12);
      const maxH = Math.max(MIN_WIN_H, window.innerHeight - TASKBAR_H - 8);
      let nextW = startW;
      let nextH = startH;
      let targetLeft = startLeft;
      let targetTop = startTop;

      if (dir.includes('e')) {
        nextW = Math.max(MIN_WIN_W, Math.min(maxW, startW + dmx));
      }
      if (dir.includes('w')) {
        nextW = Math.max(MIN_WIN_W, Math.min(maxW, startW - dmx));
        targetLeft = startLeft + (startW - nextW);
      }
      if (dir.includes('s')) {
        nextH = Math.max(MIN_WIN_H, Math.min(maxH, startH + dmy));
      }
      if (dir.includes('n')) {
        const clampedH = Math.max(MIN_WIN_H, Math.min(maxH, startH - dmy));
        const candTop = startTop + (startH - clampedH);
        if (candTop < 0) {
          targetTop = 0;
          nextH = Math.max(MIN_WIN_H, Math.min(maxH, startTop + startH));
        } else {
          targetTop = candTop;
          nextH = clampedH;
        }
      }

      customW = nextW;
      customH = nextH;
      applyWinGeometry();
      const after = wrap.getBoundingClientRect();
      const newBaseLeft = after.left - winDx;
      const newBaseTop = after.top - winDy;
      winDx = targetLeft - newBaseLeft;
      winDy = Math.max(-newBaseTop, targetTop - newBaseTop);
      applyWinGeometry();

      if (!resizeRaf) {
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          window.dispatchEvent(new Event('resize'));
        });
      }
    });
    const endResize = (e) => {
      if (!resizeState || (e && e.pointerId !== resizeState.pointerId)) return;
      try { resizeState.handle.releasePointerCapture(resizeState.pointerId); } catch {}
      resizeState = null;
      wrap.classList.remove('is-resizing');
      document.body.classList.remove('win-resizing');
      delete document.body.dataset.resizeDir;
      if (resizeRaf) { cancelAnimationFrame(resizeRaf); resizeRaf = 0; }
      clampWinOffset();
      window.dispatchEvent(new Event('resize'));
    };
    handle.addEventListener('pointerup', endResize);
    handle.addEventListener('pointercancel', endResize);
  });

  window.addEventListener('resize', () => {
    if (!resizeState && !dragState && !maximized && (winDx !== 0 || winDy !== 0)) {
      clampWinOffset();
    }
  });

  clsBtn?.addEventListener('click', () => {
    winState = 'closed';
    maximized = false;
    winDx = 0;
    winDy = 0;
    customW = null;
    customH = null;
    sync(false);
  });

  tbApp?.addEventListener('click', () => {
    winState = winState === 'normal' ? 'minimized' : 'normal';
    sync(winState === 'normal');
  });

  deskIcon?.addEventListener('click', () => {
    if (winState !== 'normal') {
      winState = 'normal';
      sync(true);
    } else {
      deskIcon.classList.add('selected');
      syncInactiveChrome();
    }
  });
  deskIcon?.addEventListener('dblclick', () => {
    winState = 'normal';
    deskIcon.classList.remove('selected');
    sync(true);
    syncInactiveChrome();
  });

  // Authentic Windows XP 2-Column Start Menu + Keyboard Shortcuts Dialog + Inactive Titlebar Dimming
  const mainWin = document.getElementById('main-window');
  const startMenu = document.getElementById('xp-start-menu');
  const shortcutsModal = document.getElementById('shortcuts-modal');
  const closeShortcuts = () => {
    if (shortcutsModal) shortcutsModal.hidden = true;
    syncInactiveChrome();
  };
  const openShortcuts = () => {
    if (shortcutsModal) shortcutsModal.hidden = false;
    syncInactiveChrome();
  };
  document.getElementById('shortcuts-close')?.addEventListener('click', closeShortcuts);
  document.getElementById('shortcuts-ok')?.addEventListener('click', closeShortcuts);
  shortcutsModal?.addEventListener('click', (e) => { if (e.target === shortcutsModal) closeShortcuts(); });

  const syncInactiveChrome = () => {
    if (!mainWin) return;
    const modalOpen = ['photo-viewer', 'vault-modal', 'photos-help-modal', 'shortcuts-modal', 'quote-context-modal']
      .some(id => { const el = document.getElementById(id); return el && !el.hidden; });
    const menuOpen = Boolean(startMenu && !startMenu.hidden);
    const deskSel = Boolean(deskIcon && deskIcon.classList.contains('selected'));
    mainWin.classList.toggle('is-inactive', modalOpen || menuOpen || deskSel);
  };

  const modalObs = new MutationObserver(syncInactiveChrome);
  ['photo-viewer', 'vault-modal', 'photos-help-modal', 'shortcuts-modal', 'quote-context-modal', 'xp-start-menu'].forEach(id => {
    const el = document.getElementById(id);
    if (el) modalObs.observe(el, { attributes: true, attributeFilter: ['hidden'] });
  });

  const setStartMenuOpen = (open) => {
    if (!startMenu || !startBtn) return;
    startMenu.hidden = !open;
    startBtn.classList.toggle('on', open);
    startBtn.setAttribute('aria-expanded', String(open));
    syncInactiveChrome();
  };

  startBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!startMenu) {
      if (winState !== 'normal') { winState = 'normal'; sync(true); }
      return;
    }
    setStartMenuOpen(startMenu.hidden);
  });

  startMenu?.addEventListener('click', (e) => {
    const appBtn = e.target.closest('[data-sm-app]');
    if (!appBtn) return;
    const appId = appBtn.dataset.smApp;
    setStartMenuOpen(false);
    if (appId === 'chatwrap') {
      if (winState !== 'normal') { winState = 'normal'; sync(true); }
      document.getElementById('xp-tb-app')?.click();
    } else if (appId === 'merlin') {
      if (window.__merlinOs?.openMerlinApp) {
        window.__merlinOs.openMerlinApp();
      } else {
        if (winState !== 'normal') { winState = 'normal'; sync(true); }
        document.getElementById('btn-agent-drawer')?.click();
      }
    } else if (appId === 'my-computer') {
      if (window.__merlinOs?.openMyComputer) {
        window.__merlinOs.openMyComputer();
      }
    } else if (window.__merlinOs?.openApp) {
      window.__merlinOs.openApp(appId);
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (deskIcon && !e.target.closest('#xp-desk-chatwrap')) {
      if (deskIcon.classList.contains('selected')) {
        deskIcon.classList.remove('selected');
        syncInactiveChrome();
      }
    }
    if (startMenu && !startMenu.hidden && !e.target.closest('#xp-start-menu, #xp-start-btn')) {
      setStartMenuOpen(false);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (startMenu && !startMenu.hidden) {
        setStartMenuOpen(false);
        return;
      }
      if (shortcutsModal && !shortcutsModal.hidden) {
        closeShortcuts();
      }
    }
  });

  sync(false);
  syncInactiveChrome();
}

let cachedLandGeo = null;
let pristineStageHtml = '';
let activeAppAbort = null;
let activeCleanupFns = [];
let chatSwitchSeq = 0;
let captureActiveChatState = null;

const CHAT_STATE_KEY = 'cw-chat-view-states-v1';
const chatViewStates = new Map();
try {
  const raw = sessionStorage.getItem(CHAT_STATE_KEY);
  if (raw) {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (k && v && typeof v === 'object') chatViewStates.set(k, v);
      }
    }
  }
} catch {}

function saveChatViewState(chatId, st) {
  if (!chatId || !st) return;
  chatViewStates.set(chatId, st);
  try {
    sessionStorage.setItem(CHAT_STATE_KEY, JSON.stringify(Object.fromEntries(chatViewStates)));
  } catch {}
}

function loadChatViewState(chatId) {
  return (chatId && chatViewStates.get(chatId)) || null;
}

function teardownChatSession() {
  if (typeof captureActiveChatState === 'function') {
    try { captureActiveChatState(); } catch {}
    captureActiveChatState = null;
  }
  if (activeAppAbort) {
    try { activeAppAbort.abort(); } catch {}
    activeAppAbort = null;
  }
  const fns = activeCleanupFns;
  activeCleanupFns = [];
  for (const fn of fns) {
    try { fn(); } catch {}
  }
  resetShareView();
  const pv = document.getElementById('photo-viewer');
  if (pv) pv.hidden = true;
  const vm = document.getElementById('vault-modal');
  if (vm) vm.hidden = true;
  const phHelp = document.getElementById('photos-help-modal');
  if (phHelp) phHelp.hidden = true;
  const mainWin = document.getElementById('main-window');
  if (mainWin) mainWin.classList.remove('is-picker-home');
  const stage = document.querySelector('.xp-stage');
  if (stage && pristineStageHtml) {
    stage.innerHTML = pristineStageHtml;
  }
}

function initUpdateChecker() {
  if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
  const btn = document.getElementById('xp-update-btn');
  const balloon = document.getElementById('xp-update-balloon');
  const bodyEl = document.getElementById('xp-ub-body');
  const closeBtn = document.getElementById('xp-ub-close');
  const copyBtn = document.getElementById('xp-ub-copy');
  const linkEl = document.getElementById('xp-ub-link');
  if (!btn || !balloon) return;

  const DISMISS_KEY = 'chatwrap-dismissed-update-sha';
  let latestSha = '';

  const alignBalloonTail = () => {
    if (balloon.hidden || btn.hidden) return;
    const br = btn.getBoundingClientRect();
    const bl = balloon.getBoundingClientRect();
    if (!br.width || !bl.width) return;
    const fromRight = Math.max(18, Math.min(bl.width - 28, Math.round(bl.right - (br.left + br.width * 0.5) - 5)));
    balloon.style.setProperty('--ub-tail-right', `${fromRight}px`);
  };

  const showUpdate = (info, autoPop = true) => {
    latestSha = String(info.remoteSha || '');
    btn.hidden = false;
    const shortSha = info.remoteShort ? `<code>${esc(info.remoteShort)}</code>` : '';
    const subj = info.remoteSubject ? ` — ${esc(info.remoteSubject)}` : '';
    if (bodyEl) {
      bodyEl.innerHTML = `A newer Chatwrap build is on GitHub ${shortSha}${subj}. Run <code>git pull origin main</code> to update.`;
    }
    if (linkEl && info.repoUrl) linkEl.href = info.repoUrl;
    let dismissedSha = '';
    try { dismissedSha = localStorage.getItem(DISMISS_KEY) || ''; } catch {}
    if (autoPop && (!latestSha || dismissedSha !== latestSha)) {
      balloon.hidden = false;
      requestAnimationFrame(alignBalloonTail);
    }
  };

  btn.addEventListener('click', () => {
    balloon.hidden = !balloon.hidden;
    if (!balloon.hidden) requestAnimationFrame(alignBalloonTail);
  });
  closeBtn?.addEventListener('click', () => {
    balloon.hidden = true;
    if (latestSha) {
      try { localStorage.setItem(DISMISS_KEY, latestSha); } catch {}
    }
  });
  copyBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText('git pull origin main');
      const prev = copyBtn.textContent;
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = prev; }, 1500);
    } catch {
      window.prompt('Run in your chatwrap folder:', 'git pull origin main');
    }
  });

  if (new URLSearchParams(location.search).get('preview-update') === '1') {
    showUpdate({
      remoteSha: 'preview-demo',
      remoteShort: 'a4c9f12',
      remoteSubject: 'Latest Archive OS & Merlin improvements',
      repoUrl: 'https://github.com/chunbucket/chatwrap',
    }, true);
    return;
  }

  // Check quietly after initial render so startup stays instant
  setTimeout(() => {
    fetch('/api/update-check', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(info => {
        if (info && info.ok && info.updateAvailable) {
          showUpdate(info, true);
        }
      })
      .catch(() => {});
  }, 900);
}

const preloadedCursorImgs = [];
function preloadXpCursors() {
  if (preloadedCursorImgs.length) return;
  for (const name of ['arrow', 'hand', 'text', 'move', 'ns', 'ew', 'nwse', 'nesw', 'progress', 'wait', 'no']) {
    const im = new Image();
    im.src = `assets/cursors/${name}.png`;
    preloadedCursorImgs.push(im);
  }
}

async function boot() {
  preloadXpCursors();
  initCrtOptics();
  initWindowControls();
  startClock();
  initUpdateChecker();
  const stageEl = document.querySelector('.xp-stage');
  if (stageEl && !pristineStageHtml) pristineStageHtml = stageEl.innerHTML;
  cachedLandGeo = await fetch('data/land.geojson').then(r => r.json());
  await mountChatSession();
}

async function mountChatSession({ chatId = null, preserveView = null } = {}) {
  const mySeq = ++chatSwitchSeq;
  const data = await fetch('data/wrapped-data.json', { cache: 'no-store' }).then(r => r.json());
  if (mySeq !== chatSwitchSeq) return;
  const landGeo = cachedLandGeo;
  let currentChatKey = chatId || '';
  const restored = currentChatKey ? loadChatViewState(currentChatKey) : null;

  const abortCtrl = new AbortController();
  activeAppAbort = abortCtrl;
  const sig = abortCtrl.signal;
  const on = (el, ev, fn, opts) => {
    if (!el) return;
    const o = typeof opts === 'object' && opts !== null
      ? { ...opts, signal: sig }
      : (opts ? { capture: true, signal: sig } : { signal: sig });
    el.addEventListener(ev, fn, o);
  };
  const onCleanup = (fn) => { activeCleanupFns.push(fn); };

  const daily = data.daily || [];
  const meta = data.meta || {};
  CHAT_TITLE = meta.title || 'Group Chat';
  WRAP_YEAR = Number(meta.year || (daily[0]?.date ? daily[0].date.slice(0, 4) : 2026));
  const spanYears = [...new Set(daily.map(d => String(d.date || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y)))].sort();
  const IS_ALL_TIME = meta.scope === 'all_time' || spanYears.length > 1;
  const YEAR_LABEL = meta.yearLabel || (IS_ALL_TIME && spanYears.length > 1 ? `${spanYears[0]}–${spanYears[spanYears.length - 1]}` : String(WRAP_YEAR));
  const dateIdxMap = new Map(daily.map((d, i) => [d.date, i]));
  const dayIndexForDate = (iso) => {
    if (!daily.length) return 0;
    const clean = String(iso || '').slice(0, 10);
    if (dateIdxMap.has(clean)) return dateIdxMap.get(clean);
    if (!IS_ALL_TIME) return Math.max(0, Math.min(daily.length - 1, dayOfYear(clean)));
    let lo = 0, hi = daily.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((daily[mid].date || '') < clean) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const inferredIds = Object.keys(daily[0] || {}).filter(k => k !== 'date' && k !== 'total');
  const members = (Array.isArray(meta.members) && meta.members.length)
    ? meta.members.map((m, i) => ({
        id: String(m.id || m.label || `M${i + 1}`),
        label: String(m.label || m.id || `M${i + 1}`),
        color: m.color || DEFAULT_PALETTE[i % DEFAULT_PALETTE.length],
      }))
    : (inferredIds.length ? inferredIds : ['A', 'B', 'C']).map((id, i) => ({
        id,
        label: id,
        color: DEFAULT_PALETTE[i % DEFAULT_PALETTE.length],
      }));
  MEMBER_IDS = members.map(m => m.id);
  COLORS = Object.fromEntries(members.map(m => [m.id, m.color]));
  injectMemberStyles(members);

  const photos = (data.photos || []).map((p, i) => ({ ...p, idx: i, dayIdx: dayIndexForDate(p.date) }));
  const landmarks = (data.landmarks || []).map(l => ({ ...l, dayIdx: dayIndexForDate(l.date) }));
  const arcs = (data.travelArcs || []).map(a => ({ ...a, dayIdx: dayIndexForDate(a.date) }));
  const peakMoments = data.peakMoments || [];
  const principles = data.principles || [];

  // Reversible time-only preview: underlying geotagged locations stay intact for
  // time-window framing without rendering location-filter buttons.
  let mapTimeScope = 'month'; // 'month' | 'ytd'
  let lastFittedMonthKey = '';

  // Hydrate dynamic chrome & member filter buttons from data.meta
  const membersJoined = MEMBER_IDS.length > 6
    ? `${MEMBER_IDS.length} members`
    : (MEMBER_IDS.length > 1
      ? `${MEMBER_IDS.slice(0, -1).join(', ')} & ${MEMBER_IDS[MEMBER_IDS.length - 1]}`
      : (MEMBER_IDS[0] || ''));
  document.title = `Chatwrap — ${CHAT_TITLE} ${WRAP_YEAR}`;
  const winTitleEl = document.getElementById('xp-window-title');
  if (winTitleEl) winTitleEl.textContent = 'Chatwrap';
  const tbAppLbl = document.getElementById('xp-tb-app-label');
  const tbAppBtn = document.getElementById('xp-tb-app');
  if (tbAppLbl) tbAppLbl.textContent = `Chatwrap — ${CHAT_TITLE}`;
  if (tbAppBtn) tbAppBtn.title = `Chatwrap — ${CHAT_TITLE} ${WRAP_YEAR}`;
  const msgTapTotal = Number(data.totals?.messages || 0) + Number(data.totals?.tapbacks || 0);
  const tbMsgEl = document.getElementById('tb-msg-count');
  if (tbMsgEl) tbMsgEl.textContent = `${fmtNum(msgTapTotal)} msgs & tapbacks`;
  const odoTapEl = document.getElementById('odo-tapbacks');
  if (odoTapEl) odoTapEl.textContent = `(${fmtNum(msgTapTotal)} w/ tapbacks)`;
  const trayMemEl = document.getElementById('xp-tray-members');
  if (trayMemEl) trayMemEl.textContent = MEMBER_IDS.join(' · ');
  const addrInit = document.getElementById('xp-addr-text');
  if (addrInit) addrInit.textContent = `${CHAT_TITLE} ${WRAP_YEAR} \\ 01 Map & Timeline`;

  // Hydrate local multi-chat tabs & Back-to-Picker controls when running on local serve.mjs
  if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
    const stripInit = document.getElementById('xp-chat-strip');
    try {
      if (stripInit && sessionStorage.getItem('cw-chat-strip-vis') === '1') stripInit.hidden = false;
    } catch {}
    fetch('/api/chats', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(info => {
        if (sig.aborted || !info || !Array.isArray(info.chats)) return;
        if (info.activeId) currentChatKey = info.activeId;
        const stripEl = document.getElementById('xp-chat-strip');
        const tabsEl = document.getElementById('xp-chat-tabs');
        const backBtn = document.getElementById('btn-pick-chat');
        const addBtn = document.getElementById('btn-add-chat');
        if (!stripEl || !tabsEl) return;
        if (backBtn) backBtn.hidden = !info.canPick;
        if (addBtn) addBtn.hidden = !info.canPick;
        if (info.canPick) {
          let warmedPicker = false;
          const warmPicker = () => {
            if (warmedPicker) return;
            warmedPicker = true;
            fetch('/picker?warm=1', { method: 'HEAD', cache: 'no-store' }).catch(() => {});
          };
          [backBtn, addBtn].filter(Boolean).forEach(el => {
            on(el, 'pointerenter', warmPicker, { once: true, passive: true });
            on(el, 'focus', warmPicker, { once: true });
            on(el, 'click', (e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              if (pickerInlineOpen && el === backBtn) {
                closeInlinePicker();
              } else {
                openInlinePicker();
              }
            });
          });
        }
        tabsEl.innerHTML = info.chats.map(c => {
          const isOn = c.id === info.activeId;
          const isDmChat = Array.isArray(c.members) && c.members.length <= 2;
          const tabIcon = isDmChat ? 'assets/xp-buddy-pair.svg' : 'assets/xp-friends.svg';
          const sub = c.messages ? `${fmtNum(c.messages)} msgs` : '';
          return `<div class="xp-chat-tab${isOn ? ' on' : ''}" data-chat-id="${esc(c.id)}" role="tab" tabindex="0" aria-selected="${isOn ? 'true' : 'false'}" title="${esc(c.title)} ${esc(c.year)}${sub ? ' · ' + sub : ''}">
            <img class="xp-chat-tab-ico" src="${tabIcon}" alt="" width="14" height="14">
            <span class="xp-chat-tab-name">${esc(c.title)}</span>
            <span class="xp-chat-tab-yr">${esc(c.year)}</span>
            <button type="button" class="xp-chat-tab-x" data-close-chat-id="${esc(c.id)}" title="Close tab (keeps saved analysis)" aria-label="Close ${esc(c.title)} tab">&times;</button>
          </div>`;
        }).join('');
        tabsEl.querySelectorAll('.xp-chat-tab-x').forEach(xBtn => {
          on(xBtn, 'click', async (e) => {
            e.stopPropagation();
            const closeId = xBtn.dataset.closeChatId;
            if (!closeId) return;
            xBtn.disabled = true;
            try {
              const resp = await fetch('/api/chats/close', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: closeId }),
              });
              if (resp.ok) {
                const res = await resp.json();
                const tabEl = xBtn.closest('.xp-chat-tab');
                tabEl?.remove();
                if (closeId === info.activeId) {
                  if (res.activeId) {
                    teardownChatSession();
                    await mountChatSession({ chatId: res.activeId });
                  } else {
                    openInlinePicker();
                  }
                }
                return;
              }
            } catch {}
            xBtn.disabled = false;
          });
        });
        tabsEl.querySelectorAll('.xp-chat-tab').forEach(btn => {
          const activateThisTab = async () => {
            const targetId = btn.dataset.chatId;
            if (!targetId) return;
            if (targetId === info.activeId) {
              if (pickerInlineOpen) closeInlinePicker();
              return;
            }
            if (info.activeId) currentChatKey = info.activeId;
            tabsEl.querySelectorAll('.xp-chat-tab').forEach(b => {
              const isTarget = b === btn;
              b.classList.toggle('on', isTarget);
              b.setAttribute('aria-selected', String(isTarget));
            });
            if (mainWinEl) mainWinEl.classList.remove('is-picker-home');
            btn.classList.add('is-busy');
            try {
              const resp = await fetch('/api/chats/activate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: targetId }),
              });
              if (resp.ok) {
                teardownChatSession();
                await mountChatSession({ chatId: targetId });
                return;
              }
            } catch {}
            btn.classList.remove('is-busy');
          };
          on(btn, 'click', (e) => {
            if (e.target.closest('.xp-chat-tab-x')) return;
            void activateThisTab();
          });
          on(btn, 'keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void activateThisTab();
            }
          });
        });
        if (info.chats.length === 0 && info.canPick) {
          openInlinePicker();
        }
        const showStrip = Boolean(info.canPick || info.chats.length > 1);
        stripEl.hidden = !showStrip;
        try { sessionStorage.setItem('cw-chat-strip-vis', showStrip ? '1' : '0'); } catch {}
      })
      .catch(() => {});
  }

  document.getElementById('tb-photo-count').textContent = `${photos.length} photos`;
  document.getElementById('tab-photos-lbl').textContent = `02 Photos (${photos.length})`;
  const tbPhotosPill = document.getElementById('tb-photos-pill');
  if (tbPhotosPill) tbPhotosPill.textContent = `02 Photos (${photos.length})`;

  const photoSenders = new Set(photos.map(p => p.who).filter(Boolean));
  const filterMembers = members.length > 8
    ? members.filter(m => photoSenders.has(m.id))
    : members;
  const memberFilterHtml = `<button type="button" class="xp-btn on" data-who="all">All</button>` +
    filterMembers.map(m => `<button type="button" class="xp-btn" data-who="${esc(m.id)}"><span class="c-${memberCssKey(m.id)}">${esc(m.label)}</span></button>`).join('');
  const photoWhoEl = document.getElementById('photo-who-filters');
  if (photoWhoEl) photoWhoEl.innerHTML = memberFilterHtml;
  const vaultWhoEl = document.getElementById('vault-who');
  if (vaultWhoEl) vaultWhoEl.innerHTML = memberFilterHtml;

  // Cumulative message arrays (supports any 2-6+ members dynamically)
  const cumTotal = [];
  const cumBy = Object.fromEntries(MEMBER_IDS.map(id => [id, []]));
  const runningBy = Object.fromEntries(MEMBER_IDS.map(id => [id, 0]));
  let acc = 0;
  for (const d of daily) {
    acc += Number(d.total || 0);
    cumTotal.push(acc);
    for (const id of MEMBER_IDS) {
      runningBy[id] += Number(d[id] || 0);
      cumBy[id].push(runningBy[id]);
    }
  }
  const maxDailyTotal = Math.max(20, ...daily.map(d => Number(d.total || 0)));

  // Hydrate AIM Buddy List & chrome from actual totals
  const aimWarnEl = document.getElementById('aim-warn-lbl');
  if (aimWarnEl) aimWarnEl.textContent = `Warning Level: 0% · ${MEMBER_IDS.length} buddies online`;
  const aimBuddyHead = document.getElementById('aim-buddy-head');
  if (aimBuddyHead) aimBuddyHead.textContent = `Buddy List — ${CHAT_TITLE} (${MEMBER_IDS.length}/${MEMBER_IDS.length})`;
  const aimBuddyList = document.getElementById('aim-buddy-list');
  let aimFilterWho = null;
  function renderAimBuddyList() {
    if (!aimBuddyList) return;
    const sortedMems = [...MEMBER_IDS].sort((a, b) => (runningBy[b] || 0) - (runningBy[a] || 0));
    aimBuddyList.innerHTML = sortedMems.map(id => {
      const sel = aimFilterWho === id;
      const dim = aimFilterWho && !sel;
      return `<button type="button" class="aim-buddy-btn${sel ? ' is-selected' : ''}${dim ? ' is-dimmed' : ''}" data-buddy="${esc(id)}" title="Click to highlight ${esc(id)}'s lines (click again to clear)"><span class="b-dot"></span><strong class="c-${memberCssKey(id)}">${esc(id)}</strong> <span class="b-stat">${fmtNum(runningBy[id] || 0)} msgs</span></button>`;
    }).join('');
  }
  renderAimBuddyList();
  aimBuddyList?.addEventListener('click', (e) => {
    const btn = e.target.closest('.aim-buddy-btn');
    if (!btn) return;
    const who = btn.dataset.buddy;
    aimFilterWho = aimFilterWho === who ? null : who;
    renderAimBuddyList();
    renderAimLog(activeAimIdx);
  });
  const aimComposeBox = document.getElementById('aim-compose-box');
  if (aimComposeBox) aimComposeBox.innerHTML = `Type message to ${esc(CHAT_TITLE)}...<span class="aim-cursor">|</span>`;

  // Lazy image cache for MapQuest Polaroids (DO NOT eagerly preload 997 photos on boot!)
  const imgCache = new Map();
  const getImg = src => {
    if (!src) return null;
    if (!imgCache.has(src)) {
      const im = new Image();
      im.onload = () => { if (!sig.aborted) scheduleMapDraw(); };
      im.src = src;
      imgCache.set(src, im);
    }
    return imgCache.get(src);
  };
  onCleanup(() => {
    for (const im of imgCache.values()) {
      im.onload = null;
      im.onerror = null;
    }
    imgCache.clear();
  });
  // Preload the 12 monthly breakdown hero photos
  landmarks.forEach(l => { if (l.photo) getImg(l.photo); });

  // App state (starts on January 2026 in sync across map, timeline & breakdown — zero autoplay!)
  let activeView = 'map';
  let lastContentView = 'map';
  let pickerInlineOpen = false;
  const firstActiveLm = landmarks.findIndex(lm => Number(lm.msgCount || 0) > 0 || Boolean(lm.photo));
  let activeLmIdx = firstActiveLm >= 0 ? firstActiveLm : 0;
  let currentDay = landmarks[activeLmIdx] ? landmarks[activeLmIdx].dayIdx : 0;
  let tourPlaying = false;
  let mapFilterWho = null;
  let photoFilterWho = 'all';
  let photoDensity = 'medium';
  let activeAimIdx = 0;
  let mapHitPins = [];

  const cam = { lon: 12, lat: 28, zoom: 1.05 };
  const targetCam = { lon: 12, lat: 28, zoom: 1.05 };

  // DOM refs
  const addrEl = document.getElementById('xp-addr-text');
  const mapStageWrap = document.getElementById('map-stage-wrap');
  const mapCv = document.getElementById('map-canvas');
  const mapCtx = mapCv.getContext('2d');
  const mapBackBtn = document.getElementById('map-drill-back');
  const mapAreaTray = document.getElementById('map-area-tray');
  const mapTrayTitle = document.getElementById('map-tray-title');
  const mapTraySub = document.getElementById('map-tray-sub');
  const mapTrayStrip = document.getElementById('map-tray-strip');
  const mapTrayBackBtn = document.getElementById('map-tray-back');
  const mapTrayCloseBtn = document.getElementById('map-tray-close');
  const waveCv = document.getElementById('wave-canvas');
  const waveCtx = waveCv.getContext('2d');
  const daySlider = document.getElementById('day-slider');
  const odoTotal = document.getElementById('odo-total');
  const odoPace = document.getElementById('odo-pace');
  const mapDateBadge = document.getElementById('map-date-badge');
  const lbBars = document.getElementById('lb-bars');
  const summaryTxt = document.getElementById('month-summary-text');
  const monthPills = document.getElementById('month-pills');
  const tourBtn = document.getElementById('btn-tour');

  // Unified Key Moments Slideshow DOM refs
  const lmSlideshowEl = document.getElementById('landmark-slideshow');
  const lmSlideHdr = document.getElementById('lm-slide-hdr');
  const lmSlideMedia = document.getElementById('lm-slide-media');
  const lmSlideCopy = document.getElementById('lm-slide-copy');
  const lmSlideDots = document.getElementById('lm-slide-dots');
  const lmMoreMeta = document.getElementById('lm-more-meta');
  const lmMoreBtn = document.getElementById('lm-more-btn');
  const lmTimelineEl = document.getElementById('lm-month-timeline');
  const lmTlBackBtn = document.getElementById('lm-tl-back');
  const lmTlMeta = document.getElementById('lm-tl-meta');
  const lmTlScroll = document.getElementById('lm-tl-scroll');

  let lmTimelineOpen = false;
  let lastRenderedLmMetaKey = '';
  let lastRenderedLmTimelineKey = '';
  let vaultAllItems = [];

  daySlider.max = String(daily.length - 1);
  daySlider.value = String(currentDay);

  // ── Single-Viewport Instant View Switcher ──────────────────────
  const mainWinEl = document.getElementById('main-window');
  const pickerFrameEl = document.getElementById('picker-frame');
  const pickBtnEl = document.getElementById('btn-pick-chat');
  const addChatBtnEl = document.getElementById('btn-add-chat');

  function openInlinePicker() {
    if (!pickerFrameEl) {
      window.location.href = '/picker';
      return;
    }
    if (!pickerInlineOpen && VIEW_ORDER.includes(activeView)) {
      lastContentView = activeView;
    }
    pickerInlineOpen = true;
    activeView = 'picker';
    stopVaultAutoScroll();
    if (mainWinEl) mainWinEl.classList.add('is-picker-home');
    document.querySelectorAll('.xp-view').forEach(v => {
      v.classList.toggle('active', v.id === 'view-picker');
    });
    document.querySelectorAll('.xp-tab').forEach(t => {
      t.classList.remove('on');
      t.setAttribute('aria-selected', 'false');
    });
    if (pickBtnEl) pickBtnEl.classList.add('on');
    if (addChatBtnEl) addChatBtnEl.classList.add('on');
    if (addrEl) addrEl.textContent = 'Chatwrap \\ Pick a Chat';
    pickerFrameEl.src = `/picker?embed=1&_t=${Date.now()}`;
  }

  function closeInlinePicker() {
    if (!pickerInlineOpen) return;
    pickerInlineOpen = false;
    if (mainWinEl) mainWinEl.classList.remove('is-picker-home');
    if (pickBtnEl) pickBtnEl.classList.remove('on');
    if (addChatBtnEl) addChatBtnEl.classList.remove('on');
    switchView(VIEW_ORDER.includes(lastContentView) ? lastContentView : 'map');
  }

  on(window, 'message', (e) => {
    if (e.origin !== window.location.origin || !e.data || typeof e.data !== 'object') return;
    if (e.data.type === 'chatwrap-picker-cancel') {
      closeInlinePicker();
    } else if (e.data.type === 'chatwrap-build-ready') {
      teardownChatSession();
      void mountChatSession({ preserveView: 'map' });
    } else if (e.data.type === 'chatwrap-reopen-slots' && Array.isArray(e.data.ids) && e.data.ids.length) {
      const ids = e.data.ids.filter(Boolean);
      void (async () => {
        for (const sid of [...ids].reverse()) {
          try {
            await fetch('/api/chats/activate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: sid }),
            });
          } catch {}
        }
        pickerInlineOpen = false;
        if (mainWinEl) mainWinEl.classList.remove('is-picker-home');
        teardownChatSession();
        await mountChatSession({ chatId: ids[0], preserveView: 'map' });
      })();
    }
  });

  // ── Authentic Windows XP Explorer Back / Forward History Stack ──
  const navPrevBtn = document.getElementById('btn-view-prev');
  const navNextBtn = document.getElementById('btn-view-next');
  const navBackStack = [];
  const navForwardStack = [];
  let isRestoringNav = false;

  function describeNavPoint(pt) {
    const viewNames = { map: '01 Map', photos: '02 Photos', vault: '03 Vault', aim: '04 Highlights', principles: '05 Principles', share: '06 Share', picker: 'Pick a Chat' };
    let lbl = viewNames[pt.view] || pt.view;
    if (pt.view === 'map' && pt.lmTimelineOpen) {
      const lm = landmarks[pt.activeLmIdx];
      const mo = lm?.monthLabel || MONTHS[pt.activeLmIdx] || '';
      lbl = mo ? `01 Map (${mo} timeline)` : '01 Map (timeline)';
    } else if (pt.view === 'vault' && pt.vaultQuery) {
      lbl = `03 Vault ("${pt.vaultQuery.slice(0, 18)}")`;
    } else if (pt.view === 'aim' && peakMoments[pt.activeAimIdx]?.tab) {
      lbl = `04 Highlights (${peakMoments[pt.activeAimIdx].tab})`;
    }
    return lbl;
  }

  function captureNavPoint() {
    const pt = {
      view: pickerInlineOpen ? 'picker' : activeView,
      currentDay,
      activeLmIdx,
      mapTimeScope,
      lmTimelineOpen,
      lmTimelineScrollTop: lmTlScroll ? lmTlScroll.scrollTop : 0,
      activeAimIdx,
      vaultCat,
      vaultWho,
      vaultMonth,
      vaultDom,
      vaultQuery,
      vaultSort,
      vaultViewMode,
      vaultScrollTop: vaultWrapEl ? vaultWrapEl.scrollTop : 0,
      photosScrollTop: photosScroll ? photosScroll.scrollTop : 0,
    };
    pt.label = describeNavPoint(pt);
    return pt;
  }

  function navPointsEqual(a, b) {
    if (!a || !b) return false;
    return a.view === b.view
      && a.currentDay === b.currentDay
      && a.lmTimelineOpen === b.lmTimelineOpen
      && a.activeAimIdx === b.activeAimIdx
      && a.vaultCat === b.vaultCat
      && a.vaultMonth === b.vaultMonth
      && a.vaultDom === b.vaultDom
      && a.vaultQuery === b.vaultQuery;
  }

  function syncNavArrows() {
    if (navPrevBtn) {
      const top = navBackStack[navBackStack.length - 1];
      navPrevBtn.disabled = !top;
      navPrevBtn.title = top ? `Back to ${top.label} (Alt+←)` : 'Back';
    }
    if (navNextBtn) {
      const top = navForwardStack[navForwardStack.length - 1];
      navNextBtn.disabled = !top;
      navNextBtn.title = top ? `Forward to ${top.label} (Alt+→)` : 'Forward';
    }
  }

  function pushNavHistory() {
    if (isRestoringNav) return;
    const pt = captureNavPoint();
    const prev = navBackStack[navBackStack.length - 1];
    if (navPointsEqual(prev, pt)) {
      if (prev) {
        prev.lmTimelineScrollTop = pt.lmTimelineScrollTop;
        prev.vaultScrollTop = pt.vaultScrollTop;
        prev.photosScrollTop = pt.photosScrollTop;
      }
      syncNavArrows();
      return;
    }
    navBackStack.push(pt);
    if (navBackStack.length > 40) navBackStack.shift();
    navForwardStack.length = 0;
    syncNavArrows();
  }

  function restoreNavPoint(pt) {
    if (!pt) return;
    isRestoringNav = true;
    try {
      if (pt.view === 'picker') {
        openInlinePicker({ recordHistory: false });
        return;
      }
      if (typeof pt.currentDay === 'number' && daily.length) {
        currentDay = Math.max(0, Math.min(daily.length - 1, Math.floor(pt.currentDay)));
        daySlider.value = String(currentDay);
      }
      if (pt.mapTimeScope === 'month' || pt.mapTimeScope === 'ytd') {
        mapTimeScope = pt.mapTimeScope;
        document.querySelectorAll('#time-scope-pills button').forEach(b => {
          const isOn = b.dataset.scope === mapTimeScope;
          b.classList.toggle('on', isOn);
          b.setAttribute('aria-pressed', String(isOn));
        });
      }
      vaultCat = pt.vaultCat || 'all';
      vaultWho = pt.vaultWho || 'all';
      vaultMonth = pt.vaultMonth || 'all';
      vaultDom = pt.vaultDom || '';
      vaultQuery = pt.vaultQuery || '';
      if (vaultSearchEl) vaultSearchEl.value = vaultQuery;
      vaultSort = pt.vaultSort || 'top';
      if (vaultSortEl) vaultSortEl.value = vaultSort;
      vaultViewMode = pt.vaultViewMode || 'gallery';
      document.querySelectorAll('#vault-view-toggle button').forEach(b => b.classList.toggle('on', b.dataset.mode === vaultViewMode));
      document.querySelectorAll('#vault-who button').forEach(b => b.classList.toggle('on', b.dataset.who === vaultWho));

      if (typeof pt.activeAimIdx === 'number' && peakMoments.length) {
        renderAimLog(pt.activeAimIdx);
      }

      switchView(pt.view, { recordHistory: false });

      if (pt.view === 'map') {
        updateTelemetry();
        drawWave();
        fitMapToSelectedTime({ snap: true });
        setLmTimelineOpen(Boolean(pt.lmTimelineOpen), { recordHistory: false });
        if (pt.lmTimelineOpen && lmTlScroll) {
          const targetTop = pt.lmTimelineScrollTop || 0;
          requestAnimationFrame(() => { if (!sig.aborted && lmTlScroll) lmTlScroll.scrollTop = targetTop; });
        }
      } else if (pt.view === 'vault') {
        void ensureVaultLoaded().then(() => {
          if (sig.aborted) return;
          vaultRendered = true;
          renderVaultSidebar();
          renderVaultList();
          const targetTop = pt.vaultScrollTop || 0;
          requestAnimationFrame(() => { if (!sig.aborted && vaultWrapEl) vaultWrapEl.scrollTop = targetTop; });
        });
      } else if (pt.view === 'photos' && photosScroll) {
        const targetTop = pt.photosScrollTop || 0;
        requestAnimationFrame(() => { if (!sig.aborted && photosScroll) photosScroll.scrollTop = targetTop; });
      }
    } finally {
      isRestoringNav = false;
      syncNavArrows();
    }
  }

  function navigateBack() {
    if (!navBackStack.length) return;
    const prev = navBackStack.pop();
    navForwardStack.push(captureNavPoint());
    restoreNavPoint(prev);
  }

  function navigateForward() {
    if (!navForwardStack.length) return;
    const next = navForwardStack.pop();
    navBackStack.push(captureNavPoint());
    restoreNavPoint(next);
  }

  function switchView(viewId, { recordHistory = true } = {}) {
    if (!VIEW_ORDER.includes(viewId)) return;
    if (recordHistory && !isRestoringNav && (pickerInlineOpen || activeView !== viewId)) {
      pushNavHistory();
    }
    pickerInlineOpen = false;
    if (mainWinEl) mainWinEl.classList.remove('is-picker-home');
    if (pickBtnEl) pickBtnEl.classList.remove('on');
    if (addChatBtnEl) addChatBtnEl.classList.remove('on');
    activeView = viewId;
    lastContentView = viewId;
    document.querySelectorAll('.xp-view').forEach(v => {
      const isMe = v.id === `view-${viewId}`;
      v.classList.toggle('active', isMe);
      if (isMe) {
        v.scrollTop = 0;
        if (addrEl) addrEl.textContent = `${CHAT_TITLE} ${YEAR_LABEL} \\ ${v.dataset.label}`;
      }
    });
    document.querySelectorAll('.xp-tab').forEach(t => {
      const on = t.dataset.view === viewId;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.xp-tb-pill[data-view]').forEach(p => {
      p.classList.toggle('on', p.dataset.view === viewId);
    });
    const stageEl = document.querySelector('.xp-stage');
    if (stageEl) stageEl.scrollTop = 0;
    if (viewId !== 'vault') {
      stopVaultAutoScroll();
    }
    if (viewId === 'map') {
      syncMapSize();
      drawWave();
    } else if (viewId === 'photos') {
      ensurePhotosRendered();
      requestAnimationFrame(updateActiveRailMonth);
    } else if (viewId === 'vault') {
      void ensureVaultLoaded().then(() => {
        if (sig.aborted) return;
        ensureVaultRendered();
        requestAnimationFrame(syncAllGalleryMasonry);
      });
    } else if (viewId === 'share') {
      initShareView({
        data,
        landGeo,
        members,
        colors: COLORS,
        chatTitle: CHAT_TITLE,
        year: YEAR_LABEL,
        openViewer,
      });
    }
    syncNavArrows();
  }

  document.querySelectorAll('[data-view]').forEach(el => {
    on(el, 'click', () => switchView(el.dataset.view));
  });

  // Expose read-only in-memory archive & view hooks for Merlin's 0ms actions, Start Menu & custom tabs
  let openAddressSearchFn = () => {};
  window.__chatwrapApp = {
    data,
    members,
    photos,
    landmarks,
    getVault: () => vaultData,
    ensureVaultLoaded: () => ensureVaultLoaded(),
    switchView: (id) => switchView(id),
    openInlinePicker: () => openInlinePicker(),
    openAddressSearch: () => openAddressSearchFn(),
    jumpToDateOnMap: (iso) => jumpToDateOnMap(iso),
    navigateBack: () => navigateBack(),
    navigateForward: () => navigateForward(),
    registerView: (id) => { if (id && !VIEW_ORDER.includes(id)) VIEW_ORDER.push(id); },
    unregisterView: (id) => { const idx = VIEW_ORDER.indexOf(id); if (idx !== -1) VIEW_ORDER.splice(idx, 1); },
    openPhotoBySrc: (src) => {
      const idx = photos.findIndex(p => p.src === src);
      if (idx !== -1) openViewer(idx);
    },
  };
  on(navPrevBtn, 'click', navigateBack);
  on(navNextBtn, 'click', navigateForward);
  syncNavArrows();

  // ── Windows Picture & Fax Viewer Lightbox (+ Show on Map!) ─────
  const viewerEl = document.getElementById('photo-viewer');
  const viewerTitle = document.getElementById('viewer-title');
  const viewerStage = document.getElementById('viewer-stage');
  const viewerMeta = document.getElementById('viewer-meta');
  const viewerCount = document.getElementById('viewer-count');
  const viewerShowMap = document.getElementById('viewer-show-map');
  let viewerIdx = 0;
  let viewerScope = null;
  let viewerCurrentPhoto = null;

  function openViewer(idxOrObj, scopePhotos = null) {
    viewerScope = Array.isArray(scopePhotos) && scopePhotos.length ? scopePhotos : null;
    let ph = null;
    if (viewerScope && typeof idxOrObj === 'number') {
      const sIdx = viewerScope.findIndex(p => p.idx === idxOrObj);
      viewerIdx = sIdx >= 0 ? sIdx : 0;
      ph = viewerScope[viewerIdx];
      viewerCount.textContent = `${viewerIdx + 1} / ${viewerScope.length}`;
    } else if (typeof idxOrObj === 'number') {
      viewerIdx = (idxOrObj + photos.length) % photos.length;
      ph = photos[viewerIdx];
      viewerCount.textContent = `${viewerIdx + 1} / ${photos.length}`;
    } else {
      const found = photos.findIndex(p => p.src === idxOrObj.src);
      viewerIdx = found >= 0 ? found : 0;
      ph = found >= 0 ? { ...photos[found], ...idxOrObj } : idxOrObj;
      viewerCount.textContent = found >= 0 ? `${found + 1} / ${photos.length}` : 'attached photo';
    }
    viewerCurrentPhoto = ph;
    viewerShowMap.hidden = !(ph && ph.date);
    viewerTitle.textContent = `Windows Picture and Fax Viewer — ${ph.city || `${CHAT_TITLE} ${WRAP_YEAR}`} (${ph.date})`;
    viewerStage.innerHTML = `<img src="${esc(ph.src)}" alt="${esc(ph.city || `${WRAP_YEAR} photo`)}">`;
    const cap = ph.caption ? colorize(ph.caption) : `${esc(ph.city || String(WRAP_YEAR))} · geotagged photo`;
    const whoId = ph.who || MEMBER_IDS[0] || 'A';
    viewerMeta.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:10px;margin-bottom:3px;">
        <strong style="color:#003399;">${esc(ph.city || `${CHAT_TITLE} ${WRAP_YEAR}`)}</strong>
        <span style="color:#4c5664;font-size:11px;">${esc(ph.date)} · sent by <strong class="c-${memberCssKey(whoId)}">${esc(whoId)}</strong></span>
      </div>
      <div>${cap}</div>
    `;
    viewerEl.hidden = false;
  }
  function closeViewer() { viewerEl.hidden = true; viewerScope = null; }

  function stepViewer(delta) {
    if (viewerScope && viewerScope.length) {
      const next = (viewerIdx + delta + viewerScope.length) % viewerScope.length;
      openViewer(viewerScope[next].idx, viewerScope);
    } else {
      openViewer(viewerIdx + delta);
    }
  }

  on(document.getElementById('viewer-close'), 'click', closeViewer);
  on(viewerEl, 'click', e => { if (e.target === viewerEl) closeViewer(); });
  on(document.getElementById('viewer-prev'), 'click', () => stepViewer(-1));
  on(document.getElementById('viewer-next'), 'click', () => stepViewer(1));
  on(document.getElementById('viewer-in-chat'), 'click', () => {
    const ph = viewerCurrentPhoto;
    closeViewer();
    if (!ph) return;
    const cap = (!isGenericCaption(ph.context) ? ph.context : (!isGenericCaption(ph.caption) ? ph.caption : '')) || '';
    openQuoteContext({
      quote: cap,
      date: ph.date || '',
      month: ph.month || String(ph.date || '').slice(0, 7),
      who: ph.who || '',
      mode: cap ? 'topic' : 'quote',
    });
  });
  on(viewerShowMap, 'click', () => {
    const ph = viewerCurrentPhoto;
    closeViewer();
    if (!ph) return;
    switchView('map');
    stopTour();
    setDay(dayOfYear(ph.date), false);
    if (ph.lon != null && ph.lat != null) {
      setTargetCamera({ lon: ph.lon, lat: ph.lat, zoom: 12.0 });
    } else {
      fitMapToSelectedTime();
    }
  });

  // ── Responsive MapQuest Canvas Sizing ──────────────────────────
  let mapCssW = 860, mapCssH = 480;
  function syncMapSize() {
    const rect = mapCv.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    mapCssW = rect.width;
    mapCssH = rect.height;
    const pw = Math.round(mapCssW * dpr);
    const ph = Math.round(mapCssH * dpr);
    if (mapCv.width !== pw || mapCv.height !== ph) {
      mapCv.width = pw;
      mapCv.height = ph;
    }
    mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scheduleMapDraw();
  }
  const ro = new ResizeObserver(() => { if (activeView === 'map') syncMapSize(); });
  ro.observe(mapStageWrap);
  onCleanup(() => ro.disconnect());

  // ── Month-by-Month Breakdown Renderer (Jan - Dec 2026) ─────────
  function fmtShortDay(isoDate) {
    if (!isoDate || isoDate.length < 10) return isoDate || '';
    const mo = Math.max(0, Math.min(11, parseInt(isoDate.slice(5, 7), 10) - 1));
    const day = parseInt(isoDate.slice(8, 10), 10);
    return `${MONTHS[mo]} ${day}`;
  }

  function isGenericCaption(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return !s || s === 'unmapped' || s === 'unmapped photo' || s === 'photo' || /^unmapped\s+photo/.test(s);
  }

  function cleanCityLabel(city) {
    const c = String(city || '').split(' / ')[0].trim();
    return (!c || /^unmapped$/i.test(c)) ? '' : c;
  }

  function buildMonthTimelineGroups(mIdx) {
    const lm = landmarks[mIdx];
    const moKey = lm?.monthKey || (lm?.date ? String(lm.date).slice(0, 7) : `${WRAP_YEAR}-${String(mIdx + 1).padStart(2, '0')}`);
    const items = [];
    const seenQuotes = new Set();
    const chapterPhotoSrcs = new Set();

    const monthPhotos = photos.filter(p => (p.month || (p.date || '').slice(0, 7)) === moKey);
    const photoBySrc = new Map(monthPhotos.map(p => [p.src, p]));

    // 1. Key Semantic Chat Landmarks / Chapters (marrying real conversation narrative + matching photos)
    const chapters = Array.isArray(lm?.chapters) ? lm.chapters : [];
    for (const ch of chapters) {
      if (!ch || !ch.title) continue;
      const srcs = Array.isArray(ch.photoSrcs) ? ch.photoSrcs.filter(Boolean) : (ch.photo ? [ch.photo] : []);
      const matchedPhotos = srcs.map(s => photoBySrc.get(s) || photos.find(p => p.src === s)).filter(Boolean);
      matchedPhotos.forEach(p => chapterPhotoSrcs.add(p.src));
      if (ch.quote) seenQuotes.add(String(ch.quote).trim().toLowerCase());
      items.push({
        kind: 'chapter',
        date: ch.date || lm?.date || `${moKey}-15`,
        priority: 0,
        chapter: ch,
        photos: matchedPhotos,
        monthPhotos,
      });
    }

    // 2. Remaining photos for the month (grouped into clean photo-drop strips per day+sender when uncaptioned/multi-shot!)
    const ungroupedPhotos = monthPhotos.filter(p => !chapterPhotoSrcs.has(p.src));
    const photoDayBuckets = new Map();
    for (const ph of ungroupedPhotos) {
      const dt = ph.date || `${moKey}-01`;
      const who = ph.who || MEMBER_IDS[0] || 'A';
      const key = `${dt}::${who}`;
      if (!photoDayBuckets.has(key)) photoDayBuckets.set(key, []);
      photoDayBuckets.get(key).push(ph);
    }
    for (const list of photoDayBuckets.values()) {
      const hasDistinctCaptions = list.length <= 2 && list.every(p => !isGenericCaption(p.caption || p.context));
      if (list.length >= 2 && !hasDistinctCaptions) {
        const lead = list.find(p => !isGenericCaption(p.context || p.caption)) || list[0];
        const totalReacts = list.reduce((s, p) => s + Number(p.reacts || 0), 0);
        items.push({
          kind: 'photo-strip',
          date: lead.date || `${moKey}-01`,
          priority: 2,
          who: lead.who || MEMBER_IDS[0] || 'A',
          city: cleanCityLabel(lead.city),
          context: !isGenericCaption(lead.context) ? lead.context : (!isGenericCaption(lead.caption) ? lead.caption : ''),
          reacts: totalReacts,
          photos: list,
          monthPhotos,
        });
      } else {
        for (const ph of list) {
          items.push({
            kind: 'photo',
            date: ph.date || `${moKey}-01`,
            priority: 2,
            photo: ph,
            monthPhotos,
          });
        }
      }
    }

    for (let ai = 0; ai < peakMoments.length; ai++) {
      const pm = peakMoments[ai];
      if ((pm.date || '').startsWith(moKey)) {
        items.push({
          kind: 'burst',
          date: pm.date,
          priority: 1,
          aimIdx: ai,
          moment: pm,
        });
      }
    }

    for (let pi = 0; pi < principles.length; pi++) {
      const pr = principles[pi];
      const cites = Array.isArray(pr.citations) ? pr.citations : [];
      for (const c of cites) {
        if ((c.date || '').startsWith(moKey) && c.quote) {
          const norm = String(c.quote).trim().toLowerCase();
          if (seenQuotes.has(norm)) continue;
          seenQuotes.add(norm);
          items.push({
            kind: 'quote',
            date: c.date,
            priority: 3,
            who: c.who,
            quote: c.quote,
            badge: c.badge || `Principle ${pr.num || pi + 1}`,
            principleIdx: pi,
          });
        }
      }
    }

    if (lm && lm.quote) {
      const cleanQ = String(lm.quote).trim().replace(/^["“]+|["”]+$/g, '');
      const norm = cleanQ.toLowerCase();
      if (cleanQ && !seenQuotes.has(norm)) {
        seenQuotes.add(norm);
        items.push({
          kind: 'quote',
          date: lm.quoteDate || lm.date || `${moKey}-15`,
          priority: 3,
          who: lm.quoteWho || '',
          quote: cleanQ,
          badge: 'Top quote',
          principleIdx: -1,
        });
      }
    }

    const monthVault = vaultAllItems
      .filter(it => !it.isPrivateLocal && (it.month || (it.date || '').slice(0, 7)) === moKey)
      .sort((a, b) => (b.reacts || 0) - (a.reacts || 0) || (a.date || '').localeCompare(b.date || ''))
      .slice(0, 12);
    for (const it of monthVault) {
      items.push({
        kind: 'vault',
        date: it.date || `${moKey}-15`,
        priority: 4,
        item: it,
      });
    }

    // Add busiest chat days from daily[] so every month has an honest chronological pulse
    const coveredDates = new Set(items.map(x => x.date));
    const monthDays = daily
      .map((d, idx) => ({ d, idx }))
      .filter(x => (x.d.date || '').startsWith(moKey) && Number(x.d.total || 0) > 0);
    const rankedDays = [...monthDays].sort((a, b) => (b.d.total || 0) - (a.d.total || 0));
    const maxDayItems = items.length === 0 ? 8 : 3;
    let addedDays = 0;
    for (const { d, idx } of rankedDays) {
      if (addedDays >= maxDayItems) break;
      if (items.length > 0 && coveredDates.has(d.date)) continue;
      items.push({
        kind: 'day',
        date: d.date,
        priority: 5,
        dayIdx: idx,
        dayRow: d,
      });
      coveredDates.add(d.date);
      addedDays += 1;
    }

    items.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.priority - b.priority);

    // Group chronologically by date so each active day gets one clean node on the rail
    const dayVolMap = new Map(monthDays.map(x => [x.d.date, Number(x.d.total || 0)]));
    const groupMap = new Map();
    for (const it of items) {
      if (!groupMap.has(it.date)) {
        groupMap.set(it.date, {
          date: it.date,
          dayIdx: dayIndexForDate(it.date),
          dayVol: dayVolMap.get(it.date) || 0,
          items: [],
        });
      }
      groupMap.get(it.date).items.push(it);
    }

    const groups = [...groupMap.values()];
    return {
      moKey,
      groups,
      totalItems: items.length,
      photoCount: monthPhotos.length,
      burstCount: items.filter(x => x.kind === 'burst').length,
      vaultCount: monthVault.length,
    };
  }

  function syncTimelineActiveDay() {
    if (!lmTimelineOpen || !lmTlScroll) return;
    const curDate = daily[Math.max(0, Math.min(daily.length - 1, Math.floor(currentDay)))]?.date || '';
    lmTlScroll.querySelectorAll('.lm-tl-day').forEach(el => {
      el.classList.toggle('is-current-day', el.dataset.date === curDate);
    });
  }

  function renderMonthTimeline(mIdx, { resetScroll = false } = {}) {
    if (!lmTimelineEl || !lmTlScroll) return;
    const lm = landmarks[mIdx];
    const moName = lm?.dateLabel || lm?.monthLabel || FULL_MONTHS[mIdx] || '';
    const built = buildMonthTimelineGroups(mIdx);
    const curDate = daily[Math.max(0, Math.min(daily.length - 1, Math.floor(currentDay)))]?.date || '';

    const metaBits = [];
    if (lm && lm.msgCount) metaBits.push(`${fmtNum(lm.msgCount)} texts`);
    if (built.photoCount) metaBits.push(`${built.photoCount} photo${built.photoCount === 1 ? '' : 's'}`);
    metaBits.push(`${built.totalItems} moment${built.totalItems === 1 ? '' : 's'}`);
    if (lmTlMeta) lmTlMeta.textContent = metaBits.join(' · ');

    const takeaways = Array.isArray(lm?.takeaways) ? lm.takeaways.filter(Boolean) : [];
    const takeawaysHtml = takeaways.length ? `
      <div class="lm-tl-takeaways">
        <div class="lm-tl-tk-head">Key Takeaways · ${esc(moName)}</div>
        <ul class="lm-tl-tk-list">
          ${takeaways.map(t => `<li class="is-ctx-ref" role="button" tabindex="0" title="Click to read this moment in the chat" data-ctx-ref="${esc(String(t).trim())}" data-ctx-month="${esc(built.moKey || '')}" data-ctx-mode="topic">${colorize(t)}</li>`).join('')}
        </ul>
      </div>
    ` : (lm?.summary ? `
      <div class="lm-tl-takeaways">
        <div class="lm-tl-tk-head">Month Summary · ${esc(moName)}</div>
        <p class="lm-tl-tk-p is-ctx-ref" role="button" tabindex="0" title="Click to read this moment in the chat" data-ctx-ref="${esc(String(lm.summary).trim())}" data-ctx-month="${esc(built.moKey || '')}" data-ctx-mode="topic">${colorize(lm.summary)}</p>
      </div>
    ` : '');

    if (!built.groups.length && !takeawaysHtml) {
      lmTlScroll.innerHTML = `<div class="lm-tl-empty">No messages, photos, or links recorded in ${esc(moName)}.</div>`;
      return;
    }

    const flatItems = [];
    const html = `${takeawaysHtml}<div class="lm-tl-list">${built.groups.map(g => {
      const leadKind = g.items.some(x => x.kind === 'chapter') ? 'chapter'
        : g.items.some(x => x.kind === 'burst') ? 'burst'
        : g.items.some(x => x.kind === 'photo' || x.kind === 'photo-strip') ? 'photo'
        : g.items.some(x => x.kind === 'quote') ? 'quote'
        : g.items.some(x => x.kind === 'vault') ? 'vault' : 'day';
      const isCur = g.date === curDate;
      const rowsHtml = g.items.map(it => {
        const itemId = flatItems.length;
        flatItems.push(it);
        if (it.kind === 'chapter') {
          const ch = it.chapter;
          const strip = it.photos.length ? `
            <div class="lm-tl-strip">
              ${it.photos.slice(0, 6).map(ph => `
                <button type="button" class="lm-tl-strip-thumb" data-photo-idx="${ph.idx}" title="${esc(ph.caption || ch.title)}">
                  <img src="${esc(ph.src)}" alt="${esc(ch.title)}" loading="lazy" decoding="async">
                  ${ph.reacts >= 1 ? `<span class="lm-tl-strip-rx">❤️ ${ph.reacts}</span>` : ''}
                </button>
              `).join('')}
            </div>
          ` : '';
          return `
            <div class="lm-tl-chapter" data-tl-id="${itemId}">
              <div class="lm-tl-line1">
                <span class="lm-tl-kind chapter">Landmark</span>
                <span class="lm-tl-ch-title">${colorize(ch.title)}</span>
                ${ch.who ? `<span class="c-${memberCssKey(ch.who)}">${esc(ch.who)}</span>` : ''}
                ${ch.reactCount ? `<span class="lm-tl-react">❤️ ${ch.reactCount}</span>` : ''}
              </div>
              ${ch.summary ? `<div class="lm-tl-ch-sum is-ctx-ref" role="button" tabindex="0" title="Click to read this moment in the chat" data-ctx-ref="${esc(`${ch.title || ''} ${ch.summary}`.trim())}" data-ctx-date="${esc(ch.date || g.date || '')}" data-ctx-month="${esc(built.moKey || '')}" data-ctx-who="${esc(ch.who || '')}" data-ctx-mode="topic">${colorize(ch.summary)}</div>` : ''}
              ${ch.quote ? (() => {
                const cq = String(ch.quote).trim().replace(/^["“]+|["”]+$/g, '');
                const qWho = ch.quoteWho || ch.who || '';
                const qAttr = qWho ? `<span class="lm-tl-quote-attr">— <strong class="c-${memberCssKey(qWho)}">${esc(qWho)}</strong></span>` : '';
                return `<div class="lm-tl-quote-box is-ctx-quote" role="button" tabindex="0" title="Click to read surrounding conversation" data-ctx-quote="${esc(cq)}" data-ctx-date="${esc(ch.date || g.date || '')}" data-ctx-who="${esc(qWho)}"><span class="lm-tl-quote-txt">“${colorize(cq)}” ${qAttr}</span><span class="ctx-hover-pill" aria-hidden="true">View chat ↗</span></div>`;
              })() : ''}
              ${strip}
            </div>
          `;
        }
        if (it.kind === 'photo-strip') {
          const headLbl = it.city
            ? `${esc(it.city)} · ${it.photos.length} photos`
            : `${it.photos.length} photos shared`;
          return `
            <div class="lm-tl-strip-card" data-tl-id="${itemId}">
              <div class="lm-tl-line1">
                <span class="lm-tl-kind photo-k">Photos</span>
                <span>${headLbl}</span>
                <span class="c-${memberCssKey(it.who)}">${esc(it.who)}</span>
                ${it.reacts >= 1 ? `<span class="lm-tl-react">❤️ ${it.reacts}</span>` : ''}
              </div>
              ${it.context ? `<div class="lm-tl-text is-ctx-ref" role="button" tabindex="0" title="Click to read surrounding conversation" data-ctx-quote="${esc(it.context)}" data-ctx-date="${esc(g.date || '')}" data-ctx-who="${esc(it.who || '')}">${colorize(it.context)}</div>` : ''}
              <div class="lm-tl-strip">
                ${it.photos.slice(0, 8).map(ph => `
                  <button type="button" class="lm-tl-strip-thumb" data-photo-idx="${ph.idx}" title="${esc(!isGenericCaption(ph.caption) ? ph.caption : `${it.who} · ${g.date}`)}">
                    <img src="${esc(ph.src)}" alt="${esc(it.city || 'Photo')}" loading="lazy" decoding="async">
                    ${ph.reacts >= 1 ? `<span class="lm-tl-strip-rx">❤️ ${ph.reacts}</span>` : ''}
                  </button>
                `).join('')}
                ${it.photos.length > 8 ? `<span class="lm-tl-strip-more">+${it.photos.length - 8}</span>` : ''}
              </div>
            </div>
          `;
        }
        if (it.kind === 'photo') {
          const ph = it.photo;
          const city = cleanCityLabel(ph.city);
          const who = ph.who || MEMBER_IDS[0] || 'A';
          const realCap = !isGenericCaption(ph.caption) ? ph.caption : (!isGenericCaption(ph.context) ? ph.context : '');
          const head = city || 'Photo';
          return `
            <button type="button" class="lm-tl-item" data-tl-id="${itemId}" aria-label="View photo from ${esc(who)} on ${esc(g.date)}">
              <div class="lm-tl-body">
                <div class="lm-tl-line1">
                  <span>${esc(head)}</span>
                  <span class="c-${memberCssKey(who)}">${esc(who)}</span>
                  ${ph.reacts >= 1 ? `<span class="lm-tl-react">❤️ ${ph.reacts}</span>` : ''}
                </div>
                ${realCap ? `<div class="lm-tl-text">${colorize(realCap)}</div>` : ''}
              </div>
              <img class="lm-tl-thumb" src="${esc(ph.src)}" alt="${esc(head)}" loading="lazy" decoding="async">
            </button>
          `;
        }
        if (it.kind === 'burst') {
          const pm = it.moment;
          const firstLine = pm.lines && pm.lines[0] ? `${pm.lines[0].who}: ${pm.lines[0].text}` : '';
          return `
            <button type="button" class="lm-tl-item" data-tl-id="${itemId}" aria-label="Open highlight burst ${esc(pm.title)}">
              <div class="lm-tl-body">
                <div class="lm-tl-line1">
                  <span class="lm-tl-kind burst">AIM</span>
                  <span>${colorize(pm.title)}</span>
                </div>
                ${firstLine ? `<div class="lm-tl-text">${colorize(firstLine)}</div>` : ''}
                <div class="lm-tl-sub">${colorize(pm.stat || 'Open highlight log →')}</div>
              </div>
            </button>
          `;
        }
        if (it.kind === 'quote') {
          const qText = String(it.quote || '').trim().replace(/^["“]+|["”]+$/g, '');
          return `
            <button type="button" class="lm-tl-item" data-tl-id="${itemId}" aria-label="Quote on ${esc(g.date)}">
              <div class="lm-tl-body">
                <div class="lm-tl-line1">
                  <span class="lm-tl-kind quote">${esc(it.badge)}</span>
                  ${it.who ? `<span class="c-${memberCssKey(it.who)}">${esc(it.who)}</span>` : ''}
                </div>
                <div class="lm-tl-quote-box is-ctx-quote"><span class="lm-tl-quote-txt">“${colorize(qText)}”${it.who ? ` <span class="lm-tl-quote-attr">— <strong class="c-${memberCssKey(it.who)}">${esc(it.who)}</strong></span>` : ''}</span><span class="ctx-hover-pill" aria-hidden="true">View chat ↗</span></div>
              </div>
            </button>
          `;
        }
        if (it.kind === 'vault') {
          const vit = it.item;
          const isFile = vit.kind === 'file';
          const pv = (!vit.isPrivateLocal && !isFile) ? (localLinkPreviews[vit.url] || vit.preview || null) : null;
          const label = isFile ? (vit.name || 'File') : (pv?.siteName || vit.dom || vit.url || 'Link');
          const subTitle = !isFile && pv?.title ? pv.title : (vit.note || '');
          const who = vit.who || MEMBER_IDS[0] || 'A';
          return `
            <button type="button" class="lm-tl-item" data-tl-id="${itemId}" aria-label="Open ${esc(label)} in Vault">
              <div class="lm-tl-body">
                <div class="lm-tl-line1">
                  <span class="lm-tl-kind vault">${isFile ? 'File' : 'Link'}</span>
                  <span>${esc(label)}</span>
                  <span class="c-${memberCssKey(who)}">${esc(who)}</span>
                  ${vit.reacts >= 1 ? `<span class="lm-tl-react">❤️ ${vit.reacts}</span>` : ''}
                </div>
                ${subTitle ? `<div class="lm-tl-text">${colorize(subTitle)}</div>` : ''}
              </div>
            </button>
          `;
        }
        // Peak chat day row (total is already shown on the date header right)
        const dRow = it.dayRow;
        const topMembers = MEMBER_IDS
          .map(id => ({ id, n: Number(dRow[id] || 0) }))
          .filter(x => x.n > 0)
          .sort((a, b) => b.n - a.n)
          .slice(0, 3)
          .map(x => `${x.id} ${x.n}`)
          .join(' · ');
        return `
          <button type="button" class="lm-tl-item" data-tl-id="${itemId}" aria-label="Jump timeline to ${esc(g.date)} (${fmtNum(dRow.total)} texts)">
            <div class="lm-tl-body">
              <div class="lm-tl-line1">
                <span class="lm-tl-kind day">Peak day</span>
                <span class="lm-tl-sub">${esc(topMembers || `${fmtNum(dRow.total)} texts`)}</span>
              </div>
            </div>
          </button>
        `;
      }).join('');

      return `
        <div class="lm-tl-day dot-${leadKind} ${isCur ? 'is-current-day' : ''}" data-date="${esc(g.date)}">
          <span class="lm-tl-dot" aria-hidden="true"></span>
          <div class="lm-tl-day-hdr">
            <button type="button" class="lm-tl-date-btn" data-day-idx="${g.dayIdx}" title="Scrub map & waveform to ${esc(g.date)}">${esc(fmtShortDay(g.date))}</button>
            ${g.dayVol > 0 ? `<span class="lm-tl-day-vol">${fmtNum(g.dayVol)} texts</span>` : ''}
          </div>
          <div class="lm-tl-items">${rowsHtml}</div>
        </div>
      `;
    }).join('')}</div>`;

    lmTlScroll.innerHTML = html;
    if (resetScroll) lmTlScroll.scrollTop = 0;

    lmTlScroll.querySelectorAll('.lm-tl-date-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        stopTour();
        setDay(Number(btn.dataset.dayIdx), false);
      });
    });

    lmTlScroll.querySelectorAll('.lm-tl-strip-thumb[data-photo-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pIdx = Number(btn.dataset.photoIdx);
        const ph = photos[pIdx];
        if (!ph) return;
        stopTour();
        setDay(ph.dayIdx, false);
        if (ph.lon != null && ph.lat != null) {
          setTargetCamera({ lon: ph.lon, lat: ph.lat, zoom: Math.max(cam.zoom, 9.5) });
        }
        openViewer(ph.idx, photos.filter(p => (p.month || (p.date || '').slice(0, 7)) === built.moKey));
      });
    });

    lmTlScroll.querySelectorAll('.lm-tl-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const it = flatItems[Number(btn.dataset.tlId)];
        if (!it) return;
        stopTour();
        if (it.kind === 'photo') {
          setDay(it.photo.dayIdx, false);
          if (it.photo.lon != null && it.photo.lat != null) {
            setTargetCamera({ lon: it.photo.lon, lat: it.photo.lat, zoom: Math.max(cam.zoom, 9.5) });
          }
          openViewer(it.photo.idx, it.monthPhotos);
        } else if (it.kind === 'burst') {
          pushNavHistory();
          renderAimLog(it.aimIdx);
          switchView('aim', { recordHistory: false });
        } else if (it.kind === 'quote') {
          openQuoteContext({
            quote: String(it.quote || '').trim().replace(/^["“]+|["”]+$/g, ''),
            date: it.date || '',
            who: it.who || '',
          });
        } else if (it.kind === 'vault') {
          const vit = it.item || {};
          const isFile = vit.kind === 'file';
          const canOpenUrl = !isFile && !vit.isPrivateLocal && vit.url && /^https?:\/\//i.test(vit.url);
          const qVal = vit.url || vit.note || vit.name || '';
          openQuoteContext({
            quote: qVal,
            date: vit.date || it.date || '',
            month: built.moKey || '',
            who: vit.who || '',
            mode: vit.url ? 'quote' : 'topic',
            linkUrl: canOpenUrl ? vit.url : '',
          });
        } else if (it.kind === 'day') {
          setDay(it.dayIdx, true);
        }
      });
    });
  }

  function setLmTimelineOpen(open, { recordHistory = true } = {}) {
    const next = Boolean(open);
    if (recordHistory && !isRestoringNav && next !== lmTimelineOpen) {
      pushNavHistory();
    }
    lmTimelineOpen = next;
    if (lmSlideshowEl) lmSlideshowEl.classList.toggle('is-timeline', lmTimelineOpen);
    if (lmTimelineEl) lmTimelineEl.hidden = !lmTimelineOpen;
    if (lmMoreBtn) lmMoreBtn.setAttribute('aria-expanded', String(lmTimelineOpen));
    if (lmTimelineOpen) {
      lastRenderedLmTimelineKey = '';
      renderMonthTimeline(activeLmIdx, { resetScroll: true });
      lastRenderedLmTimelineKey = `${activeLmIdx}:${vaultAllItems.length}`;
    }
    syncNavArrows();
  }

  if (lmMoreBtn) lmMoreBtn.addEventListener('click', () => setLmTimelineOpen(true));
  if (lmTlBackBtn) lmTlBackBtn.addEventListener('click', () => setLmTimelineOpen(false));

  function renderLandmarkSlideshow() {
    const lm = landmarks[activeLmIdx];
    if (!lm) return;
    const moName = FULL_MONTHS[activeLmIdx] || lm.dateLabel || lm.date;
    lmSlideHdr.textContent = `${moName} ${WRAP_YEAR}  ·  ${activeLmIdx + 1} / ${landmarks.length}`;

    const phDate = lm.photoDate || lm.date;
    const phCity = lm.photoCity || lm.city;
    const phWho = lm.photoWho || MEMBER_IDS[0] || 'A';
    if (lm.photo) {
      lmSlideMedia.innerHTML = `
        <img src="${esc(lm.photo)}" alt="${esc(moName)} photo from ${esc(phCity)}">
        <span class="lm-slide-badge">${esc(phDate)} · ${esc(phCity)} · ${esc(phWho)}</span>
        <span class="lm-slide-zoom">Click to enlarge</span>
      `;
      lmSlideMedia.setAttribute('role', 'button');
      lmSlideMedia.setAttribute('tabindex', '0');
      lmSlideMedia.setAttribute('aria-label', `Enlarge ${moName} ${WRAP_YEAR} photo from ${phCity}`);
      const openMonthPhoto = () => {
        openViewer({
          src: lm.photo, date: phDate, city: phCity, who: phWho,
          caption: lm.photoCaption ? `${lm.photoCaption} (${moName} ${WRAP_YEAR})` : `${moName} ${WRAP_YEAR} — ${lm.title}`,
        });
      };
      lmSlideMedia.onclick = openMonthPhoto;
      lmSlideMedia.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMonthPhoto(); }
      };
    } else {
      lmSlideMedia.innerHTML = `
        <div class="lm-slide-empty" style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;padding:12px;text-align:center;font-size:11px;color:#4d5970;background:#ece9d8;">
          No mapped photo for ${esc(moName)}
        </div>
      `;
      lmSlideMedia.removeAttribute('role');
      lmSlideMedia.removeAttribute('tabindex');
      lmSlideMedia.removeAttribute('aria-label');
      lmSlideMedia.onclick = null;
      lmSlideMedia.onkeydown = null;
    }

    const metaParts = [];
    if (lm.msgCount) metaParts.push(`${fmtNum(lm.msgCount)} texts`);
    const citiesLabel = Array.isArray(lm.cities) ? lm.cities.filter(Boolean).join(' · ') : (lm.cities || '');
    if (citiesLabel) metaParts.push(citiesLabel);
    else if (lm.city) metaParts.push(lm.city);

    const cleanQuote = String(lm.quote || '').trim().replace(/^"|"$/g, '');
    lmSlideCopy.innerHTML = `
      <h3 class="lm-slide-title">${colorize(lm.title)}</h3>
      <div class="lm-slide-meta">${esc(metaParts.join(' · '))}</div>
      <p class="lm-slide-sub is-ctx-ref" role="button" tabindex="0" title="Click to read this moment in the chat" data-ctx-ref="${esc(`${lm.title || ''} ${lm.subtitle || ''}`.trim())}" data-ctx-month="${esc(lm.month || '')}" data-ctx-mode="topic">${colorize(lm.subtitle)}</p>
      ${cleanQuote ? `
      <p class="lm-slide-quote is-ctx-quote" role="button" tabindex="0" title="Click to read surrounding conversation" data-ctx-quote="${esc(cleanQuote)}" data-ctx-date="${esc(lm.quoteDate || lm.date || '')}" data-ctx-who="${esc(lm.quoteWho || '')}">
        “${colorize(cleanQuote)}”
        ${lm.quoteWho ? `<span class="lm-slide-quote-attr">— <strong class="c-${memberCssKey(lm.quoteWho)}">${esc(lm.quoteWho)}</strong> (${esc(lm.quoteDate || lm.date)})</span>` : ''}
      </p>` : ''}
    `;
    lmSlideCopy.scrollTop = 0;

    lmSlideDots.querySelectorAll('.lm-dot-btn').forEach((btn, i) => {
      const on = i === activeLmIdx;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  function jumpToLandmark(idx) {
    stopTour();
    activeLmIdx = (idx + landmarks.length) % landmarks.length;
    const lm = landmarks[activeLmIdx];
    setDay(lm.dayIdx, true);
    renderLandmarkSlideshow();
    syncLandmarkTimelineUI();
  }

  function syncLandmarkTimelineUI() {
    const metaKey = `${activeLmIdx}:${vaultAllItems.length}`;
    if (lmMoreMeta && metaKey !== lastRenderedLmMetaKey) {
      lastRenderedLmMetaKey = metaKey;
      const built = buildMonthTimelineGroups(activeLmIdx);
      const bits = [];
      if (built.photoCount) bits.push(`${built.photoCount} photo${built.photoCount === 1 ? '' : 's'}`);
      if (built.burstCount) bits.push(`${built.burstCount} burst${built.burstCount === 1 ? '' : 's'}`);
      if (built.vaultCount) bits.push(`${built.vaultCount} link${built.vaultCount === 1 ? '' : 's'}`);
      lmMoreMeta.textContent = bits.length
        ? `${MONTHS[activeLmIdx]} timeline · ${bits.join(' · ')}`
        : `${MONTHS[activeLmIdx]} timeline · ${built.totalItems} day${built.totalItems === 1 ? '' : 's'}`;
    }
    if (lmTimelineOpen) {
      const tlKey = `${activeLmIdx}:${vaultAllItems.length}`;
      if (tlKey !== lastRenderedLmTimelineKey) {
        lastRenderedLmTimelineKey = tlKey;
        renderMonthTimeline(activeLmIdx, { resetScroll: true });
      } else {
        syncTimelineActiveDay();
      }
    }
  }

  document.getElementById('lm-prev').addEventListener('click', () => jumpToLandmark(activeLmIdx - 1));
  document.getElementById('lm-next').addEventListener('click', () => jumpToLandmark(activeLmIdx + 1));

  lmSlideDots.innerHTML = landmarks.map((l, i) => {
    const mIdx = Math.max(0, Math.min(11, parseInt(l.date.slice(5, 7), 10) - 1));
    return `<button type="button" class="lm-dot-btn" data-idx="${i}" aria-pressed="false" title="${esc(FULL_MONTHS[mIdx])} ${WRAP_YEAR} — ${esc(l.title)}">${MONTHS[mIdx]}</button>`;
  }).join('');
  lmSlideDots.querySelectorAll('.lm-dot-btn').forEach(btn => {
    btn.addEventListener('click', () => jumpToLandmark(Number(btn.dataset.idx)));
  });

  // ── Odometer, Leaderboard, Monthly Summary ─────────────────────
  function updateTelemetry() {
    const dIdx = Math.max(0, Math.min(daily.length - 1, Math.floor(currentDay)));
    const d = daily[dIdx];
    const tot = cumTotal[dIdx] || 0;
    const avg = Math.round(tot / Math.max(1, dIdx + 1));
    odoTotal.textContent = fmtNum(tot);
    odoPace.textContent = `+${fmtNum(d.total)} ON ${d.date.slice(5)} · ${avg}/DAY`;
    mapDateBadge.textContent = dIdx === daily.length - 1 ? `${d.date.replace(/-/g, '.')} · Full Year` : d.date.replace(/-/g, '.');

    const allRows = MEMBER_IDS.map(w => ({ who: w, val: (cumBy[w] && cumBy[w][dIdx]) || 0 })).sort((a, b) => b.val - a.val);
    const rows = MEMBER_IDS.length > 8 ? allRows.filter(r => r.val > 0).slice(0, 12) : allRows;
    const maxV = Math.max(1, (rows[0] && rows[0].val) || 1);
    lbBars.innerHTML = rows.map((r, i) => {
      const pct = Math.round((r.val / Math.max(1, tot)) * 100);
      const wPct = Math.max(3, (r.val / maxV) * 100).toFixed(1);
      const sel = mapFilterWho === r.who;
      const dim = mapFilterWho && !sel;
      return `
        <button type="button" class="lb-row${sel ? ' is-selected' : ''}${dim ? ' is-dimmed' : ''}" data-who="${esc(r.who)}" aria-pressed="${sel ? 'true' : 'false'}" title="${sel ? `Showing ${esc(r.who)} — click to show everyone` : `Filter map & waveform to ${esc(r.who)}`}">
          <span class="lb-rank">#${i + 1}</span>
          <span class="lb-badge m-${memberCssKey(r.who)}" title="${esc(r.who)}">${esc(r.who)}</span>
          <div class="lb-track"><div class="lb-fill m-${memberCssKey(r.who)}" style="width:${wPct}%"></div></div>
          <span class="lb-num">${fmtNum(r.val)}</span>
          <span class="lb-pct">${pct}%</span>
        </button>
      `;
    }).join('');

    const mIdx = Math.max(0, Math.min(11, parseInt(d.date.slice(5, 7), 10) - 1));
    summaryTxt.innerHTML = colorize(data.monthlySummaries[mIdx] || '');
    monthPills.querySelectorAll('button').forEach((b, i) => {
      const on = i === mIdx;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });

    if (mIdx < landmarks.length) {
      activeLmIdx = mIdx;
    }
    renderLandmarkSlideshow();
    syncLandmarkTimelineUI();
  }

  // ── MapQuest Atlas Renderer ────────────────────────────────────
  let animHandle = 0;
  let lastMapFrameTs = 0;
  let activeZoomAnchor = null;

  function scheduleMapDraw() {
    if (!animHandle) animHandle = requestAnimationFrame(renderMapFrame);
  }
  function setTargetCamera(pose, zoomAnchor = null) {
    targetCam.lon = pose.lon; targetCam.lat = pose.lat; targetCam.zoom = pose.zoom;
    clampCamera(targetCam);
    activeZoomAnchor = zoomAnchor;
    scheduleMapDraw();
  }
  function snapCamera(pose) {
    cam.lon = pose.lon; cam.lat = pose.lat; cam.zoom = pose.zoom;
    clampCamera(cam);
    targetCam.lon = cam.lon; targetCam.lat = cam.lat; targetCam.zoom = cam.zoom;
    activeZoomAnchor = null;
    scheduleMapDraw();
  }

  function renderMapFrame(ts = performance.now()) {
    animHandle = 0;
    const dtMs = lastMapFrameTs ? (ts - lastMapFrameTs) : 16.67;
    lastMapFrameTs = ts;
    const W = mapCssW, H = mapCssH;
    const ctx = mapCtx;

    const animating = stepCameraAnimation(cam, targetCam, dtMs, W, H, activeZoomAnchor);
    if (animating) {
      animHandle = requestAnimationFrame(renderMapFrame);
    } else {
      activeZoomAnchor = null;
      lastMapFrameTs = 0;
    }

    const bg = ctx.createRadialGradient(W * 0.5, H * 0.3, 30, W * 0.5, H * 0.5, Math.max(W, H) * 0.8);
    bg.addColorStop(0, '#62c4fb'); bg.addColorStop(0.55, '#2b8ee0'); bg.addColorStop(1, '#145eb0');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    const proj = (lon, lat) => projectPoint(cam, lon, lat, W, H);

    // Adaptive graticule (30 deg world -> 5 deg regional -> 1 deg city focus) for honest scale feedback
    ctx.save();
    const gridStep = cam.zoom >= 13 ? 1 : cam.zoom >= 6 ? 5 : 30;
    ctx.strokeStyle = gridStep === 1 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.20)';
    ctx.lineWidth = 1;
    ctx.setLineDash(gridStep === 1 ? [2, 5] : [4, 6]);
    const minVisLon = Math.floor((cam.lon - 180 / Math.max(0.8, cam.zoom)) / gridStep) * gridStep;
    const maxVisLon = Math.ceil((cam.lon + 180 / Math.max(0.8, cam.zoom)) / gridStep) * gridStep;
    for (let lo = Math.max(-180, minVisLon); lo <= Math.min(180, maxVisLon); lo += gridStep) {
      const [gx] = proj(lo, 0);
      if (gx > 0 && gx < W) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
    }
    const minVisLat = Math.max(-55, Math.floor((cam.lat - 70 / Math.max(0.8, cam.zoom)) / gridStep) * gridStep);
    const maxVisLat = Math.min(72, Math.ceil((cam.lat + 70 / Math.max(0.8, cam.zoom)) / gridStep) * gridStep);
    for (let la = minVisLat; la <= maxVisLat; la += gridStep) {
      const [, gy] = proj(cam.lon, la);
      if (gy > 0 && gy < H) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }
    }
    ctx.setLineDash([]);
    ctx.restore();

    // MapQuest continents
    if (landGeo?.features) {
      const landG = ctx.createLinearGradient(0, 0, 0, H);
      landG.addColorStop(0, '#eef7df'); landG.addColorStop(0.55, '#e2f1cd'); landG.addColorStop(1, '#f4ebd0');
      const traceAll = () => {
        for (const feat of landGeo.features) {
          const g = feat.geometry; if (!g) continue;
          const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
          for (const poly of polys) {
            const ring = poly[0];
            if (!ring || ring.length < 3 || ring[0][1] < -60) continue;
            ctx.beginPath();
            for (let i = 0; i < ring.length; i++) {
              const [x, y] = proj(ring[i][0], ring[i][1]);
              if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.closePath(); ctx.fill(); ctx.stroke();
          }
        }
      };
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.fillStyle = 'transparent'; ctx.strokeStyle = 'rgba(140, 236, 255, 0.42)'; ctx.lineWidth = 7;
      traceAll();
      ctx.fillStyle = landG; ctx.strokeStyle = 'rgba(54, 118, 68, 0.85)'; ctx.lineWidth = 1.3;
      traceAll();
      ctx.restore();
    }

    const activeMoKey = getActiveMonthKey();
    const visiblePhotos = getVisibleTimePhotos();

    // Flight arcs (scoped to selected month or year-to-date)
    for (const a of arcs) {
      if (mapTimeScope === 'month') {
        if (!a.date || !a.date.startsWith(activeMoKey)) continue;
      } else if (a.dayIdx > currentDay) {
        continue;
      }
      const fresh = mapTimeScope === 'month' || (currentDay - a.dayIdx) < 25;
      const [x1, y1] = proj(a.lon1, a.lat1);
      const [x2, y2] = proj(a.lon2, a.lat2);
      const dist = Math.hypot(x2 - x1, y2 - y1);
      if (dist < 6) continue;
      const cx = (x1 + x2) * 0.5, cy = (y1 + y2) * 0.5 - Math.min(115, dist * 0.25);
      ctx.save();
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo(cx, cy, x2, y2);
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.globalAlpha = fresh ? 0.8 : 0.25; ctx.lineWidth = fresh ? 4.4 : 2.2;
      ctx.stroke();
      ctx.strokeStyle = COLORS[a.who] || '#0054e3'; ctx.globalAlpha = fresh ? 0.96 : 0.48; ctx.lineWidth = fresh ? 2.5 : 1.4;
      if (!fresh) ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Dynamic screen-space clustering on coarse 0.1-deg spots (splits cleanly as user zooms in!)
    const clusterRadius = W < 460 ? 58 : 74;
    const clusters = clusterMapPhotos(visiblePhotos, cam, W, H, { radiusPx: clusterRadius });

    // City / coarse-spot dots
    if (mapTimeScope === 'month') {
      for (const cl of clusters) {
        if (cl.x < 12 || cl.x > W - 12 || cl.y < 12 || cl.y > H - 12) continue;
        ctx.fillStyle = '#0f3664';
        ctx.beginPath(); ctx.arc(cl.x, cl.y, 2.8, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.1; ctx.stroke();
      }
    } else {
      for (const c of data.worldCities) {
        if (dayOfYear(c.firstDate) > currentDay) continue;
        const [x, y] = proj(c.lon, c.lat);
        if (x < 12 || x > W - 12 || y < 12 || y > H - 12) continue;
        ctx.fillStyle = '#0f3664';
        ctx.beginPath(); ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.1; ctx.stroke();
      }
    }

    // Clickable Polaroid Pins & Stacked Cluster Cards (clicking drills into area instead of jumping to viewer)
    mapHitPins = [];
    const visibleClusters = clusters.filter(cl => cl.x >= -20 && cl.x <= W + 20 && cl.y >= -20 && cl.y <= H + 20).slice(0, 18);
    const sz = W < 460 ? 44 : 58;
    const boxes = [];
    for (let i = 0; i < visibleClusters.length; i++) {
      const cl = visibleClusters[i];
      const ph = cl.latest;
      const im = getImg(ph.src);
      const px = cl.x, py = cl.y;
      if (px < sz * 0.65 || px > W - sz * 0.65 || py < sz + 24 || py > H - 18) continue;
      const fw = sz + 8, fh = sz + 20;
      const fx = px - fw * 0.5, fy = py - fh - 9;
      const b = { x1: fx - 3, y1: fy - 3, x2: fx + fw + 3, y2: fy + fh + 3 };
      if (boxes.some(o => !(b.x2 < o.x1 || b.x1 > o.x2 || b.y2 < o.y1 || b.y1 > o.y2))) continue;
      boxes.push(b);

      ctx.save();
      // Subtle coarse-area halo at deeper city zoom so approximate (~11 km) scale is visually honest
      if (cam.zoom >= 10 && activeTrayClusterId && activeTrayClusterId === cl.id) {
        const haloR = Math.max(12, Math.min(34, mapScalePx(cam.zoom, W, H) * (0.14 * Math.PI / 180)));
        ctx.fillStyle = 'rgba(0, 84, 227, 0.14)';
        ctx.strokeStyle = 'rgba(0, 84, 227, 0.48)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.arc(px, py, haloR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py - 10); ctx.stroke();
      ctx.fillStyle = COLORS[ph.who] || '#0054e3';
      ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.4; ctx.stroke();

      // Subtle stacked Polaroid silhouette behind multi-photo / multi-area groups
      if (cl.isGroup) {
        ctx.fillStyle = '#e7eef8';
        ctx.strokeStyle = '#6f8fb0'; ctx.lineWidth = 1.1;
        roundRect(ctx, fx + 3, fy - 3, fw, fh, 3);
        ctx.fill(); ctx.stroke();
      }

      ctx.shadowColor = 'rgba(0,22,60,0.36)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3;
      roundRect(ctx, fx, fy, fw, fh, 3);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = (activeTrayClusterId && activeTrayClusterId === cl.id) ? '#0054e3' : '#6f8fb0';
      ctx.lineWidth = (activeTrayClusterId && activeTrayClusterId === cl.id) ? 2.2 : 1.3;
      ctx.stroke();

      const ix = fx + 4, iy = fy + 4;
      ctx.save(); ctx.beginPath(); ctx.rect(ix, iy, sz, sz); ctx.clip();
      if (im && im.complete && im.naturalWidth > 0) {
        const ar = im.naturalWidth / im.naturalHeight;
        let dw = sz, dh = sz, dx = ix, dy = iy;
        if (ar > 1) { dw = sz * ar; dx = ix - (dw - sz) * 0.5; }
        else { dh = sz / ar; dy = iy - (dh - sz) * 0.5; }
        ctx.drawImage(im, dx, dy, dw, dh);
      } else {
        ctx.fillStyle = '#dce8f8';
        ctx.fillRect(ix, iy, sz, sz);
      }
      ctx.restore();

      // Crisp count pill in top-right corner when grouped
      if (cl.count > 1) {
        const badgeTxt = String(cl.count);
        ctx.font = `700 9px ${FONT_UI}`;
        const bw = Math.max(17, ctx.measureText(badgeTxt).width + 8);
        roundRect(ctx, fx + fw - bw + 3, fy - 5, bw, 15, 7);
        ctx.fillStyle = cl.distinctSpots > 1 ? '#0054e3' : '#183b75';
        ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(badgeTxt, fx + fw - bw * 0.5 + 3, fy + 2.5);
      }

      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#18283e'; ctx.font = `700 9.5px ${FONT_UI}`;
      ctx.fillText(cl.label, fx + fw * 0.5, fy + fh - 7);
      ctx.restore();

      mapHitPins.push({ x: fx, y: fy, w: fw, h: fh, cluster: cl });
    }

    // Sparse-time fallback notice when selected time window has 0 geotagged items
    if (visiblePhotos.length === 0) {
      const moIdx = Math.max(0, Math.min(11, parseInt(activeMoKey.slice(5, 7), 10) - 1));
      const msg = mapTimeScope === 'month'
        ? `No geotagged photos in ${FULL_MONTHS[moIdx]} ${WRAP_YEAR} — world overview`
        : 'No geotagged photos in selected range — world overview';
      ctx.save();
      ctx.font = `700 11px ${FONT_UI}`;
      const tw = Math.min(W - 40, ctx.measureText(msg).width + 24);
      const bx = (W - tw) * 0.5;
      const by = H - 56;
      roundRect(ctx, bx, by, tw, 24, 3);
      ctx.fillStyle = 'rgba(255, 255, 225, 0.94)'; ctx.fill();
      ctx.strokeStyle = '#b99d40'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.fillStyle = '#18283e'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(msg, W * 0.5, by + 12);
      ctx.restore();
    }

    // MapQuest Badge + True Latitude-Adjusted Scale Bar (top-left) & Compass Rose (top-right)
    const curScalePx = Math.max(1, mapScalePx(cam.zoom, W, H));
    const scaleMiles = Math.max(
      1,
      Math.round((50 / curScalePx) * (180 / Math.PI) * 69.05 * Math.max(0.25, Math.cos((cam.lat * Math.PI) / 180))),
    );
    const coarseNote = cam.zoom >= 12 ? ' · approx. area' : '';
    const badgeW = cam.zoom >= 12 ? 196 : 148;
    ctx.save();
    roundRect(ctx, 10, 10, badgeW, 36, 3);
    ctx.fillStyle = 'rgba(255,255,225,0.93)'; ctx.fill();
    ctx.strokeStyle = '#b99d40'; ctx.lineWidth = 1.3; ctx.stroke();
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillStyle = '#003399'; ctx.font = `700 12px ${FONT_TITLE}`;
    ctx.fillText('MapQuest® Atlas', 18, 15);
    ctx.fillStyle = '#18283e'; ctx.fillRect(18, 33, 25, 4);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(43, 33, 25, 4);
    ctx.strokeStyle = '#18283e'; ctx.lineWidth = 1; ctx.strokeRect(18, 33, 50, 4);
    ctx.fillStyle = '#33465c'; ctx.font = `700 9.5px ${FONT_UI}`;
    ctx.fillText(`${fmtNum(scaleMiles)} mi${coarseNote}`, 74, 30);

    const rCx = W - 34, rCy = 34;
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.beginPath(); ctx.arc(rCx, rCy, 21, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#1c4c8c'; ctx.lineWidth = 1.4; ctx.stroke();
    ctx.fillStyle = '#c84900';
    ctx.beginPath(); ctx.moveTo(rCx, rCy - 13); ctx.lineTo(rCx + 3.5, rCy); ctx.lineTo(rCx - 3.5, rCy); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#1c4c8c';
    ctx.beginPath(); ctx.moveTo(rCx, rCy + 13); ctx.lineTo(rCx + 3.5, rCy); ctx.lineTo(rCx - 3.5, rCy); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(rCx + 12, rCy); ctx.lineTo(rCx, rCy - 3); ctx.lineTo(rCx, rCy + 3); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(rCx - 12, rCy); ctx.lineTo(rCx, rCy - 3); ctx.lineTo(rCx, rCy + 3); ctx.closePath(); ctx.fill();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#c84900'; ctx.font = `700 9px ${FONT_UI}`;
    ctx.fillText('N', rCx, rCy - 16);
    ctx.restore();
  }

  // Interactive Drag-to-Pan, Trackpad/Wheel Zoom, Touch Pinch & Progressive Pin Drill-Down!
  const activePointers = new Map();
  let mapDragMoved = 0;
  let lastPinchDist = 0;
  let lastPinchMidX = 0;
  let lastPinchMidY = 0;
  let wheelGestureState = { lastTrackpadTs: null };
  let mapDrillStack = [];
  let activeTrayClusterId = null;
  let activeTrayPhotos = [];

  function syncDrillBackUI() {
    const hasBack = mapDrillStack.length > 0;
    if (mapBackBtn) mapBackBtn.hidden = !hasBack;
    if (mapTrayBackBtn) mapTrayBackBtn.hidden = true; // Single unambiguous ← Back on the map stage
  }

  function closeAreaTray({ keepStack = true } = {}) {
    activeTrayClusterId = null;
    activeTrayPhotos = [];
    if (mapAreaTray) mapAreaTray.hidden = true;
    if (!keepStack) mapDrillStack = [];
    syncDrillBackUI();
    scheduleMapDraw();
  }

  function openAreaTray(title, clusterPhotos, clusterId = null) {
    activeTrayClusterId = clusterId;
    activeTrayPhotos = clusterPhotos || [];
    if (!mapAreaTray || !activeTrayPhotos.length) {
      closeAreaTray();
      return;
    }
    const moIdx = Math.max(0, Math.min(11, parseInt(getActiveMonthKey().slice(5, 7), 10) - 1));
    const periodLbl = mapTimeScope === 'month' ? `${FULL_MONTHS[moIdx]} ${WRAP_YEAR}` : `${WRAP_YEAR} YTD`;
    mapTrayTitle.textContent = title;
    mapTraySub.textContent = `${activeTrayPhotos.length} photo${activeTrayPhotos.length === 1 ? '' : 's'} · ${periodLbl} · click any photo to open`;
    mapTrayStrip.innerHTML = activeTrayPhotos.map((ph, idx) => `
      <button type="button" class="map-tray-item" role="listitem" data-tray-idx="${idx}" aria-label="View photo from ${esc(ph.city || title)} on ${esc(ph.date)} by ${esc(ph.who || 'G')}">
        <img src="${esc(ph.src)}" alt="${esc(ph.city || title)} (${esc(ph.date)})" loading="lazy">
        <span class="map-tray-meta">${esc((ph.date || '').slice(5))} · <strong class="c-${memberCssKey(ph.who || 'G')}">${esc(ph.who || 'G')}</strong></span>
      </button>
    `).join('');
    mapTrayStrip.scrollLeft = 0;
    mapTrayStrip.querySelectorAll('.map-tray-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = activeTrayPhotos[Number(btn.dataset.trayIdx)];
        if (p) openViewer(p.idx, activeTrayPhotos);
      });
    });
    mapAreaTray.hidden = false;
    syncDrillBackUI();
    requestAnimationFrame(() => syncMapSize());
  }

  function stepMapDrillBack() {
    stopTour();
    const prev = mapDrillStack.pop();
    closeAreaTray({ keepStack: true });
    if (prev) {
      setTargetCamera(prev);
    } else {
      fitMapToSelectedTime();
    }
    syncDrillBackUI();
  }

  function handlePinClick(cluster) {
    if (!cluster) return;
    stopTour();
    // Clicking an already-focused single-photo pin while its tray is open opens the full photo directly
    if (cluster.count === 1 && activeTrayClusterId === cluster.id && mapAreaTray && !mapAreaTray.hidden) {
      openViewer(cluster.latest.idx, cluster.photos);
      return;
    }
    const radiusPx = mapCssW < 460 ? 58 : 74;
    const plan = computePinClickAction(cluster, cam, mapCssW, mapCssH, { radiusPx });
    if (plan.action === 'noop') return;

    const movedSignificantly = Math.abs(plan.cam.zoom - cam.zoom) > 0.15
      || Math.hypot(plan.cam.lon - cam.lon, plan.cam.lat - cam.lat) > 0.25;
    if (movedSignificantly) {
      mapDrillStack.push({ lon: cam.lon, lat: cam.lat, zoom: cam.zoom });
      if (mapDrillStack.length > 8) mapDrillStack.shift();
      setTargetCamera(plan.cam);
    }

    if (plan.openTray) {
      openAreaTray(cluster.title, cluster.photos, cluster.id);
    } else {
      closeAreaTray({ keepStack: true });
    }
    syncDrillBackUI();
  }

  if (mapBackBtn) mapBackBtn.addEventListener('click', stepMapDrillBack);
  if (mapTrayBackBtn) mapTrayBackBtn.addEventListener('click', stepMapDrillBack);
  if (mapTrayCloseBtn) mapTrayCloseBtn.addEventListener('click', () => closeAreaTray({ keepStack: true }));

  mapCv.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      // Keyboard-accessible drill-down: inspect all visible mapped photos in current viewport
      const vis = getVisibleTimePhotos().filter(ph => {
        const [px, py] = projectPoint(cam, ph.lon, ph.lat, mapCssW, mapCssH);
        return px >= 0 && px <= mapCssW && py >= 0 && py <= mapCssH;
      });
      if (vis.length) {
        const cities = [...new Set(vis.map(p => (p.city || '').split(' / ')[0]).filter(Boolean))];
        const title = cities.length === 1 ? cities[0] : `${cities.slice(0, 2).join(' & ')}${cities.length > 2 ? ` +${cities.length - 2} more` : ''}`;
        openAreaTray(title || 'Visible Map Area', vis, null);
        const firstBtn = mapTrayStrip.querySelector('button');
        if (firstBtn) firstBtn.focus();
      }
    } else if (e.key === 'Backspace' && mapDrillStack.length > 0) {
      e.preventDefault();
      stepMapDrillBack();
    }
  });

  function clearCamPresetButtons() {
    // Time-only mode keeps the active time scope intact during free pan/zoom
  }

  function zoomMapBy(factor, anchorX = mapCssW * 0.5, anchorY = mapCssH * 0.52, { immediate = false } = {}) {
    stopTour();
    clearCamPresetButtons();
    const base = immediate ? cam : targetCam;
    const res = applyAnchoredZoom(base, factor, anchorX, anchorY, mapCssW, mapCssH);
    if (!res.changed) return;
    if (immediate) {
      snapCamera(res.cam);
    } else {
      setTargetCamera(res.cam, res.anchor);
    }
  }

  mapCv.addEventListener('wheel', e => {
    e.preventDefault();
    const g = classifyWheelGesture(e, wheelGestureState);
    if (g.markTrackpadTs != null) wheelGestureState.lastTrackpadTs = g.markTrackpadTs;
    if (g.action !== 'zoom') return;
    const r = mapCv.getBoundingClientRect();
    zoomMapBy(g.factor, e.clientX - r.left, e.clientY - r.top, { immediate: g.immediate });
  }, { passive: false });

  function getPinchMetrics() {
    const pts = [...activePointers.values()];
    const [a, b] = pts;
    return {
      dist: Math.hypot(b.x - a.x, b.y - a.y),
      midX: (a.x + b.x) * 0.5,
      midY: (a.y + b.y) * 0.5,
    };
  }

  mapCv.addEventListener('pointerdown', e => {
    const r = mapCv.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    activePointers.set(e.pointerId, { x, y });
    if (activePointers.size === 1) {
      mapDragMoved = 0;
    } else if (activePointers.size === 2) {
      mapDragMoved = 999; // Suppress Polaroid click after multi-touch pinch
      const pm = getPinchMetrics();
      lastPinchDist = pm.dist;
      lastPinchMidX = pm.midX;
      lastPinchMidY = pm.midY;
    }
    try { mapCv.setPointerCapture(e.pointerId); } catch {}
    mapCv.classList.add('is-panning');
    mapCv.classList.remove('is-pin-hover');
  });

  mapCv.addEventListener('pointermove', e => {
    const r = mapCv.getBoundingClientRect();
    const cx = e.clientX - r.left, cy = e.clientY - r.top;

    if (activePointers.has(e.pointerId)) {
      const prev = activePointers.get(e.pointerId);
      const dx = cx - prev.x;
      const dy = cy - prev.y;
      activePointers.set(e.pointerId, { x: cx, y: cy });

      if (activePointers.size === 2) {
        const pm = getPinchMetrics();
        if (lastPinchDist > 8 && pm.dist > 8) {
          stopTour();
          clearCamPresetButtons();
          let next = applyScreenPan(cam, pm.midX - lastPinchMidX, pm.midY - lastPinchMidY, mapCssW, mapCssH);
          const factor = pm.dist / lastPinchDist;
          const zoomed = applyAnchoredZoom(next, factor, pm.midX, pm.midY, mapCssW, mapCssH);
          if (zoomed.changed) next = zoomed.cam;
          snapCamera(next);
        }
        lastPinchDist = pm.dist;
        lastPinchMidX = pm.midX;
        lastPinchMidY = pm.midY;
        return;
      }

      if (activePointers.size === 1) {
        mapDragMoved += Math.hypot(dx, dy);
        if (mapDragMoved >= 4) {
          stopTour();
          clearCamPresetButtons();
          snapCamera(applyScreenPan(cam, dx, dy, mapCssW, mapCssH));
        }
      }
      return;
    }

    const hit = mapHitPins.some(p => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h);
    mapCv.classList.toggle('is-pin-hover', hit);
  });

  const finishMapDrag = e => {
    if (!activePointers.has(e.pointerId)) return;
    const wasSingleClick = activePointers.size === 1 && mapDragMoved < 6;
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) lastPinchDist = 0;

    const r = mapCv.getBoundingClientRect();
    const cx = e.clientX - r.left, cy = e.clientY - r.top;
    const hit = mapHitPins.some(p => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h);
    mapCv.classList.toggle('is-panning', activePointers.size > 0);
    mapCv.classList.toggle('is-pin-hover', activePointers.size === 0 && hit);
    if (wasSingleClick) {
      for (let i = mapHitPins.length - 1; i >= 0; i--) {
        const p = mapHitPins[i];
        if (cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h) {
          handlePinClick(p.cluster);
          return;
        }
      }
    }
  };
  mapCv.addEventListener('pointerup', finishMapDrag);
  mapCv.addEventListener('pointercancel', e => {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) lastPinchDist = 0;
    if (activePointers.size === 0) mapCv.classList.remove('is-panning');
  });

  document.getElementById('map-zoom-in').addEventListener('click', () => zoomMapBy(1.45));
  document.getElementById('map-zoom-out').addEventListener('click', () => zoomMapBy(1 / 1.45));
  document.getElementById('map-zoom-reset').addEventListener('click', () => {
    stopTour();
    closeAreaTray({ keepStack: false });
    fitMapToSelectedTime();
  });

  // Read-only camera & pin telemetry for local automated QA verification
  window.__wrappedMapCamera = {
    getCamera: () => ({ ...cam }),
    getTargetCamera: () => ({ ...targetCam }),
    getTimeScope: () => mapTimeScope,
    getVisibleCount: () => getVisibleTimePhotos().length,
    getHitPins: () => mapHitPins.map(p => ({
      x: p.x, y: p.y, w: p.w, h: p.h,
      cx: p.x + p.w * 0.5, cy: p.y + p.h * 0.5,
      id: p.cluster.id, label: p.cluster.label, title: p.cluster.title,
      count: p.cluster.count, distinctSpots: p.cluster.distinctSpots, isGroup: p.cluster.isGroup,
    })),
    getDrillDepth: () => mapDrillStack.length,
    isTrayOpen: () => Boolean(mapAreaTray && !mapAreaTray.hidden),
    project: (lon, lat) => projectPoint(cam, lon, lat, mapCssW, mapCssH),
  };

  // ── 365-Day Interactive Waveform ───────────────────────────────
  function drawWave() {
    const W = waveCv.width, H = waveCv.height;
    const ctx = waveCtx;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    const padL = 6, padR = 6, top = 4, bot = H - 14, pw = W - padL - padR, ph = bot - top;
    ctx.strokeStyle = '#c4d4e8'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, bot); ctx.lineTo(W - padR, bot); ctx.stroke();

    const barW = Math.max(1.5, pw / daily.length - 0.35);
    for (let i = 0; i < daily.length; i++) {
      const d = daily[i], x = padL + (i / (daily.length - 1)) * pw;
      const past = i <= currentDay;
      let y = bot;
      for (const who of MEMBER_IDS) {
        const v = d[who] || 0; if (!v) continue;
        const bh = (v / maxDailyTotal) * ph; y -= bh;
        ctx.fillStyle = COLORS[who] || '#0054e3';
        if (mapFilterWho) {
          ctx.globalAlpha = who === mapFilterWho ? (past ? 0.98 : 0.42) : 0.12;
        } else {
          ctx.globalAlpha = past ? 0.92 : 0.22;
        }
        ctx.fillRect(x - barW * 0.5, y, barW, Math.max(1, bh));
      }
    }
    ctx.globalAlpha = 1;
    ctx.font = `700 9.5px ${FONT_UI}`; ctx.fillStyle = '#4c5664'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    if (IS_ALL_TIME && spanYears.length > 1) {
      for (const yr of spanYears) {
        const yIdx = dayIndexForDate(`${yr}-01-01`);
        const mx = padL + (yIdx / Math.max(1, daily.length - 1)) * pw;
        ctx.fillText(yr, mx + 2, bot + 2);
      }
    } else {
      for (let m = 0; m < 12; m++) {
        const mx = padL + (dayOfYear(`${WRAP_YEAR}-${String(m + 1).padStart(2, '0')}-01`) / Math.max(1, daily.length - 1)) * pw;
        ctx.fillText(MONTHS[m], mx + 2, bot + 2);
      }
    }
    const px = padL + (currentDay / (daily.length - 1)) * pw;
    ctx.strokeStyle = '#0054e3'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(px, top - 2); ctx.lineTo(px, bot + 2); ctx.stroke();
  }

  function getActiveMonthKey() {
    const dIdx = Math.max(0, Math.min(daily.length - 1, Math.floor(currentDay)));
    return (daily[dIdx]?.date || `${WRAP_YEAR}-01-15`).slice(0, 7);
  }

  function getVisibleTimePhotos() {
    const activeMo = getActiveMonthKey();
    const whoOk = p => !mapFilterWho || p.who === mapFilterWho;
    if (mapTimeScope === 'month') {
      return photos.filter(p => p.lat != null && p.lon != null && whoOk(p) && (p.month || (p.date || '').slice(0, 7)) === activeMo);
    }
    return photos.filter(p => p.lat != null && p.lon != null && whoOk(p) && p.dayIdx <= currentDay);
  }

  lbBars.addEventListener('click', (e) => {
    const row = e.target.closest('.lb-row[data-who]');
    if (!row) return;
    const who = row.dataset.who;
    mapFilterWho = mapFilterWho === who ? null : who;
    closeAreaTray({ keepStack: false });
    updateTelemetry();
    drawWave();
    fitMapToSelectedTime();
    scheduleMapDraw();
  });

  function jumpToDateOnMap(isoDate) {
    if (!isoDate || !daily.length) return;
    const clean = String(isoDate).slice(0, 10);
    let idx = daily.findIndex(d => d.date === clean);
    if (idx < 0) idx = dayOfYear(clean);
    idx = Math.max(0, Math.min(daily.length - 1, idx));
    stopTour();
    closeAreaTray({ keepStack: false });
    mapTimeScope = 'month';
    document.querySelectorAll('#time-scope-pills button').forEach(b => {
      const isOn = b.dataset.scope === 'month';
      b.classList.toggle('on', isOn);
      b.setAttribute('aria-pressed', String(isOn));
    });
    switchView('map');
    setDay(idx, true);
    fitMapToSelectedTime();
  }

  function fitMapToSelectedTime({ snap = false } = {}) {
    const activeMo = getActiveMonthKey();
    lastFittedMonthKey = `${mapTimeScope}:${activeMo}`;
    const fit = fitCameraToPoints(getVisibleTimePhotos(), mapCssW, mapCssH, {
      fallbackCam: WORLD_CAMERA,
      minZoom: 1.05,
      maxZoom: 7.5,
      singleSpotZoom: 7.5,
    });
    if (snap) snapCamera(fit.cam);
    else setTargetCamera(fit.cam);
    return fit;
  }

  function setDay(dayVal, syncCam = false) {
    const prevMo = getActiveMonthKey();
    currentDay = Math.max(0, Math.min(daily.length - 1, Math.round(dayVal)));
    daySlider.value = String(currentDay);
    updateTelemetry();
    drawWave();
    if (getActiveMonthKey() !== prevMo) {
      closeAreaTray({ keepStack: false });
    }
    if (syncCam) {
      const scopeMoKey = `${mapTimeScope}:${getActiveMonthKey()}`;
      if (!tourPlaying || scopeMoKey !== lastFittedMonthKey) {
        fitMapToSelectedTime();
      } else {
        scheduleMapDraw();
      }
    } else {
      scheduleMapDraw();
    }
  }

  daySlider.addEventListener('input', () => { stopTour(); setDay(Number(daySlider.value), true); });
  let waveDrag = false;
  const scrubWave = e => {
    const r = waveCv.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    setDay(frac * (daily.length - 1), true);
  };
  waveCv.addEventListener('pointerdown', e => { stopTour(); waveDrag = true; waveCv.setPointerCapture(e.pointerId); scrubWave(e); });
  waveCv.addEventListener('pointermove', e => { if (waveDrag) scrubWave(e); });
  waveCv.addEventListener('pointerup', () => { waveDrag = false; });

  const timeScopeEl = document.getElementById('time-scope-pills');
  function setMapTimeScope(scope) {
    if (scope !== 'month' && scope !== 'ytd') return;
    mapTimeScope = scope;
    closeAreaTray({ keepStack: false });
    if (timeScopeEl) {
      timeScopeEl.querySelectorAll('button').forEach(b => {
        const on = b.dataset.scope === scope;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
    }
    fitMapToSelectedTime();
  }
  if (timeScopeEl) {
    timeScopeEl.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        stopTour();
        setMapTimeScope(btn.dataset.scope);
      });
    });
  }

  // Optional Play Tour toggle (OFF by default)
  let tourTimer = 0;
  function stopTour() {
    tourPlaying = false;
    clearInterval(tourTimer);
    tourBtn.textContent = 'Play Tour';
    tourBtn.classList.remove('on');
  }
  const firstActiveDayIdx = Math.max(0, daily.findIndex(d => Number(d.total || 0) > 0));
  tourBtn.addEventListener('click', () => {
    if (tourPlaying) { stopTour(); return; }
    tourPlaying = true;
    tourBtn.textContent = 'Pause Tour';
    tourBtn.classList.add('on');
    if (currentDay >= daily.length - 2) currentDay = firstActiveDayIdx;
    fitMapToSelectedTime();
    tourTimer = setInterval(() => {
      if (currentDay >= daily.length - 1) { stopTour(); return; }
      setDay(currentDay + 2, true);
    }, 90);
  });

  if (IS_ALL_TIME && spanYears.length > 1) {
    const scrubEdges = document.querySelectorAll('.scrub-edge');
    if (scrubEdges[0] && daily[0]?.date) scrubEdges[0].textContent = daily[0].date.slice(0, 7);
    if (scrubEdges[1] && daily[daily.length - 1]?.date) scrubEdges[1].textContent = daily[daily.length - 1].date.slice(0, 7);
    monthPills.innerHTML = spanYears.map(yr => `<button type="button" class="xp-btn" data-yr="${yr}" aria-pressed="false">${yr}</button>`).join('');
    monthPills.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        stopTour();
        const yr = btn.dataset.yr;
        const firstActiveInYr = daily.findIndex(d => (d.date || '').startsWith(yr) && Number(d.total || 0) > 0);
        setDay(firstActiveInYr >= 0 ? firstActiveInYr : dayIndexForDate(`${yr}-01-01`), true);
      });
    });
  } else {
    monthPills.innerHTML = MONTHS.map((m, i) => `<button type="button" class="xp-btn" data-m="${i}" aria-pressed="false">${m}</button>`).join('');
    monthPills.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        stopTour();
        const m = Number(btn.dataset.m);
        const lm = landmarks[m];
        setDay(lm ? lm.dayIdx : dayOfYear(`${WRAP_YEAR}-${String(m + 1).padStart(2, '0')}-15`), true);
      });
    });
  }

  // ── View 02: Apple Photos-Style 2026 Timeline + Scrubber Rail ──
  const photosScroll = document.getElementById('photos-scroll');
  const photosBody = document.getElementById('photos-timeline-body');
  const photosCountLbl = document.getElementById('photos-count-lbl');
  const railEl = document.getElementById('photos-rail');
  const railTrack = document.getElementById('rail-track');
  const railTooltip = document.getElementById('rail-tooltip');

  let monthMetaMap = {};
  let photosRendered = false;

  photosBody.addEventListener('click', (e) => {
    const btn = e.target.closest('.p-tile');
    if (btn) openViewer(Number(btn.dataset.idx));
  });

  function ensurePhotosRendered() {
    if (!photosRendered) {
      photosRendered = true;
      renderPhotosTimeline();
    }
  }

  function renderPhotosTimeline() {
    photosRendered = true;
    const filtered = photos.filter(p => {
      if (photoFilterWho !== 'all' && p.who !== photoFilterWho) return false;
      return true;
    });

    // Group chronologically by month (Jan -> Dec, or all YYYY-MM in All Time wraps)
    const byMo = new Map();
    if (IS_ALL_TIME) {
      for (const p of filtered) {
        const mk = p.month || (p.date || '').slice(0, 7);
        if (!mk) continue;
        if (!byMo.has(mk)) byMo.set(mk, []);
        byMo.get(mk).push(p);
      }
    } else {
      for (let m = 1; m <= 12; m++) byMo.set(`${WRAP_YEAR}-${String(m).padStart(2, '0')}`, []);
      for (const p of filtered) {
        const mk = p.month || (p.date || '').slice(0, 7);
        if (byMo.has(mk)) byMo.get(mk).push(p);
      }
    }

    const activeMonths = [];
    monthMetaMap = {};
    let html = '';
    const orderedKeys = IS_ALL_TIME ? [...byMo.keys()].sort() : [...byMo.keys()];

    for (const moKey of orderedKeys) {
      const list = byMo.get(moKey) || [];
      if (!list.length) continue;
      activeMonths.push(moKey);
      const yrStr = moKey.slice(0, 4);
      const m = Math.max(0, Math.min(11, parseInt(moKey.slice(5, 7), 10) - 1));

      // Compute top mapped places in this month (ranked by photo count, neutral fallback)
      const cityCount = new Map();
      for (const p of list) {
        const c = (p.city || 'Unmapped').split(' / ')[0].replace(/^New York City$/i, 'NYC');
        if (c === 'Transit' || c === 'Unmapped') continue;
        cityCount.set(c, (cityCount.get(c) || 0) + 1);
      }
      const sortedCities = [...cityCount.entries()]
        .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
        .slice(0, 4)
        .map(x => x[0]);
      const citiesStr = sortedCities.join(' · ') || 'Camera roll';
      monthMetaMap[moKey] = { label: `${FULL_MONTHS[m]} ${yrStr}`, cities: citiesStr, count: list.length };

      // Pick up to 2 editorial 2x2 hero shots per month (highest-reacted, then mapped photos)
      const heroSet = new Set();
      if (list.length >= 6) {
        const ranked = [...list].sort((a, b) => {
          const sa = (a.reacts || 0) * 10 + (a.city && a.city !== 'Unmapped' ? 2 : 0);
          const sb = (b.reacts || 0) * 10 + (b.city && b.city !== 'Unmapped' ? 2 : 0);
          return sb - sa;
        });
        heroSet.add(ranked[0].idx);
        if (list.length >= 24 && ranked[1]) heroSet.add(ranked[1].idx);
      }

      html += `
        <section class="photo-month-sec" id="mo-${moKey}" data-mo="${moKey}">
          <header class="photo-month-hdr">
            <div class="pm-hdr-left">
              <span class="pm-hdr-title">${FULL_MONTHS[m]} ${yrStr}</span>
              <span class="pm-hdr-cities">${esc(citiesStr)}</span>
            </div>
            <div class="pm-hdr-right">
              <span class="pm-hdr-cnt">${list.length} photo${list.length === 1 ? '' : 's'}</span>
            </div>
          </header>
          <div class="photo-bento-grid">
            ${list.map(p => {
              const isHero = heroSet.has(p.idx);
              const rawCity = (p.city || '').split(' / ')[0].replace(/^New York City$/i, 'NYC');
              const cShort = (!rawCity || /^unmapped$/i.test(rawCity)) ? '' : rawCity;
              const dtShort = `${MONTHS[m]} ${parseInt(p.date.slice(8, 10), 10)}`;
              return `
                <button type="button" class="p-tile ${isHero ? 'hero-tile' : ''}" data-idx="${p.idx}">
                  <img src="${esc(p.src)}" alt="${esc(cShort || dtShort)}" loading="lazy" decoding="async">
                  ${p.reacts >= 1 ? `<span class="p-tile-react">❤️ ${p.reacts}</span>` : ''}
                  <span class="p-tile-scrim">
                    <span class="p-tile-loc">${esc(cShort ? `${dtShort} · ${cShort}` : dtShort)}</span>
                    <span class="p-tile-who m-${memberCssKey(p.who)}">${esc(p.who)}</span>
                  </span>
                </button>
              `;
            }).join('')}
          </div>
        </section>
      `;
    }

    photosBody.innerHTML = html || '<div style="padding:36px;text-align:center;color:#4c5664;">No photos match this filter.</div>';
    photosCountLbl.textContent = `${filtered.length} photos · ${activeMonths.length} month${activeMonths.length === 1 ? '' : 's'}`;

    // Build right-edge Apple Photos-style scrubber rail (Jan..Dec or Years for All Time)
    if (IS_ALL_TIME && spanYears.length > 1) {
      railTrack.innerHTML = spanYears.map(yr => {
        const firstMo = activeMonths.find(k => k.startsWith(yr)) || `${yr}-01`;
        const has = activeMonths.some(k => k.startsWith(yr));
        return `<button type="button" class="rail-mo ${has ? '' : 'empty'}" data-mo="${firstMo}">${yr}</button>`;
      }).join('');
    } else {
      railTrack.innerHTML = MONTHS.map((m, i) => {
        const moKey = `${WRAP_YEAR}-${String(i + 1).padStart(2, '0')}`;
        const has = Boolean(monthMetaMap[moKey]);
        return `<button type="button" class="rail-mo ${has ? '' : 'empty'}" data-mo="${moKey}">${m}</button>`;
      }).join('');
    }

    updateActiveRailMonth();
  }

  function scrollToMonth(moKey, instant = false) {
    const target = document.getElementById(`mo-${moKey}`);
    if (!target) return;
    photosScroll.scrollTo({
      top: target.offsetTop,
      behavior: instant ? 'auto' : 'smooth',
    });
  }

  function updateActiveRailMonth() {
    const secs = photosBody.querySelectorAll('.photo-month-sec');
    if (!secs.length) return;
    const st = photosScroll.scrollTop + 48;
    let curMo = secs[0].dataset.mo;
    for (const s of secs) {
      if (s.offsetTop <= st) curMo = s.dataset.mo;
      else break;
    }
    railTrack.querySelectorAll('.rail-mo').forEach(b => b.classList.toggle('on', b.dataset.mo === curMo));
  }
  photosScroll.addEventListener('scroll', updateActiveRailMonth, { passive: true });

  // Interactive hover + click + drag scrubbing along the right-edge rail!
  let railDragging = false;
  function handleRailPointer(e, doScroll) {
    const r = railEl.getBoundingClientRect();
    const relY = Math.max(0, Math.min(r.height - 1, e.clientY - r.top));
    const mIdx = Math.min(11, Math.max(0, Math.floor((relY / r.height) * 12)));
    const moKey = `${WRAP_YEAR}-${String(mIdx + 1).padStart(2, '0')}`;
    const meta = monthMetaMap[moKey];
    if (meta) {
      railTooltip.hidden = false;
      railTooltip.style.top = `${Math.max(24, Math.min(r.height - 24, relY))}px`;
      railTooltip.innerHTML = `${esc(meta.label)} (${meta.count})<small>${esc(meta.cities)}</small>`;
      if (doScroll) scrollToMonth(moKey, railDragging);
    } else {
      railTooltip.hidden = true;
    }
  }
  railEl.addEventListener('pointermove', e => handleRailPointer(e, railDragging));
  railEl.addEventListener('pointerdown', e => {
    railDragging = true;
    railEl.setPointerCapture(e.pointerId);
    handleRailPointer(e, true);
  });
  railEl.addEventListener('pointerup', () => { railDragging = false; });
  railEl.addEventListener('pointerleave', () => { if (!railDragging) railTooltip.hidden = true; });

  // Sender and Density Zoom controls
  document.querySelectorAll('#photo-who-filters button[data-who]').forEach(btn => {
    btn.addEventListener('click', () => {
      photoFilterWho = btn.dataset.who;
      document.querySelectorAll('#photo-who-filters button[data-who]').forEach(b => b.classList.toggle('on', b === btn));
      photosRendered = true;
      renderPhotosTimeline();
    });
  });
  document.querySelectorAll('#photo-density button').forEach(btn => {
    btn.addEventListener('click', () => {
      photoDensity = btn.dataset.dens;
      document.querySelectorAll('#photo-density button').forEach(b => b.classList.toggle('on', b === btn));
      photosScroll.classList.remove('dens-large', 'dens-medium', 'dens-dense');
      photosScroll.classList.add(`dens-${photoDensity}`);
    });
  });
  const photosHelpBtn = document.getElementById('photos-help-btn');
  const photosHelpModal = document.getElementById('photos-help-modal');
  const closePhotosHelp = () => { if (photosHelpModal) photosHelpModal.hidden = true; };
  if (photosHelpBtn && photosHelpModal) {
    photosHelpBtn.addEventListener('click', () => { photosHelpModal.hidden = false; });
    on(document.getElementById('photos-help-close'), 'click', closePhotosHelp);
    on(document.getElementById('photos-help-ok'), 'click', closePhotosHelp);
    on(photosHelpModal, 'click', e => { if (e.target === photosHelpModal) closePhotosHelp(); });
  }
  // Defer building full Photos DOM until 02 Photos is opened (keeps boot & chat switches instant)
  if (photosCountLbl) photosCountLbl.textContent = `${photos.length} photo${photos.length === 1 ? '' : 's'}`;

  // ── View 03: 2004 AOL / AIM Highlights ─────────────────────────
  const aimTabsEl = document.getElementById('aim-tabs');
  const aimTitleEl = document.getElementById('aim-log-title');
  const aimSubEl = document.getElementById('aim-log-sub');
  const aimWinTitleEl = document.getElementById('aim-win-title');
  const aimTransEl = document.getElementById('aim-transcript');
  const aimAttachEl = document.getElementById('aim-attach');
  const aimTypingEl = document.getElementById('aim-typing');

  const aimNextBtn = document.getElementById('aim-next-btn');

  function renderAimLog(idx) {
    if (!peakMoments.length) {
      activeAimIdx = 0;
      aimTitleEl.textContent = 'No highlights added yet';
      aimSubEl.textContent = 'Metadata-only mode — edit data/wrapped-data.json locally or add approved excerpts';
      aimWinTitleEl.textContent = `${CHAT_TITLE} — Highlights — Instant Message`;
      aimTypingEl.textContent = '0 highlight logs loaded';
      aimTabsEl.innerHTML = '';
      aimTransEl.innerHTML = `
        <div class="aim-sys">*** No highlight bursts in this archive yet.</div>
        <div class="aim-sys">*** Edit <code>data/wrapped-data.json</code> locally on disk (or run Option B after explicit consent) to populate <code>peakMoments[]</code>.</div>
      `;
      aimAttachEl.innerHTML = '';
      aimAttachEl.hidden = true;
      if (aimNextBtn) aimNextBtn.disabled = true;
      return;
    }
    if (aimNextBtn) aimNextBtn.disabled = false;
    activeAimIdx = ((idx % peakMoments.length) + peakMoments.length) % peakMoments.length;
    const m = peakMoments[activeAimIdx];
    aimTitleEl.innerHTML = colorize(m.title);
    aimSubEl.innerHTML = `<button type="button" class="xp-date-jump" data-jump-date="${esc(m.date)}" title="Jump to ${esc(m.date)} on 01 Map &amp; Timeline">${esc(m.date)}</button> · ${colorize(m.stat)}`;
    aimWinTitleEl.textContent = `${CHAT_TITLE} — ${m.title} — Instant Message`;
    const lastWho = m.lines[m.lines.length - 1]?.who || MEMBER_IDS[0] || 'A';
    aimTypingEl.textContent = aimFilterWho
      ? `Highlighting ${aimFilterWho} in room · click buddy again to clear`
      : `${lastWho === 'You' ? 'You were' : `${lastWho} was`} last active in room`;

    aimTabsEl.innerHTML = peakMoments.map((mo, i) => `
      <button type="button" class="aim-tab ${i === activeAimIdx ? 'on' : ''}" data-idx="${i}" role="tab" aria-selected="${i === activeAimIdx}">
        ${esc(mo.tab)}
      </button>
    `).join('');
    aimTabsEl.querySelectorAll('.aim-tab').forEach(b => {
      b.addEventListener('click', () => renderAimLog(Number(b.dataset.idx)));
    });

    const lines = Array.isArray(m.lines) ? m.lines : [];
    const isGroup = MEMBER_IDS.length > 2;
    const firstQuote = lines[0]?.text || m.title || '';
    const firstWho = lines[0]?.who || '';
    let lastTime = '';
    const bubbleParts = [];

    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const prev = i > 0 ? lines[i - 1] : null;
      const next = i < lines.length - 1 ? lines[i + 1] : null;
      const curT = String(ln.time || '').trim();
      const showTime = Boolean(curT && (i === 0 || (lastTime && curT !== lastTime && Math.abs((timeToMin(curT) ?? 0) - (timeToMin(lastTime) ?? 0)) >= 5)));
      if (showTime) {
        bubbleParts.push(`<div class="qctx-time-div">${esc(curT)}</div>`);
      }
      if (curT) lastTime = curT;

      const me = isSelfSender(ln.who);
      const prevSame = Boolean(prev && !showTime && prev.who === ln.who);
      const nextT = next ? String(next.time || '').trim() : '';
      const nextGap = Boolean(next && curT && nextT && curT !== nextT && Math.abs((timeToMin(nextT) ?? 0) - (timeToMin(curT) ?? 0)) >= 5);
      const nextSame = Boolean(next && !nextGap && next.who === ln.who);
      const showSender = !me && !prevSame && (isGroup || Boolean(ln.who));
      const hi = aimFilterWho && ln.who === aimFilterWho;
      const dim = aimFilterWho && ln.who !== aimFilterWho;
      const rx = ln.react ? `<span class="qctx-rx">${esc(ln.react)}</span>` : '';
      const whoCls = ln.who ? `c-${memberCssKey(ln.who)}` : '';
      const rowCls = [
        'qctx-line',
        me ? 'is-me' : 'is-them',
        prevSame ? 'cont-prev' : 'grp-start',
        nextSame ? 'cont-next' : 'grp-end',
        rx ? 'has-rx' : '',
        hi ? 'is-hi' : '',
        dim ? 'is-dim' : '',
      ].filter(Boolean).join(' ');
      const cleanLine = String(ln.text || '').trim();
      bubbleParts.push(`<div class="${rowCls}">${showSender ? `<div class="qctx-sender ${whoCls}">${esc(ln.who)}</div>` : ''}<div class="qctx-bubble-row"><div class="qctx-bubble aim-ctx-bubble" role="button" tabindex="0" title="${esc(`${ln.who || ''} · ${m.date || ''} ${curT} — click to read surrounding thread`.trim())}" data-ctx-quote="${esc(cleanLine)}" data-ctx-date="${esc(m.date || '')}" data-ctx-who="${esc(ln.who || '')}"><span class="qctx-text">${formatQctxBubbleText(cleanLine)}</span>${rx}</div></div></div>`);
    }

    aimTransEl.innerHTML = `
      <div class="aim-sys">
        <span>*** Topic: "${colorize(m.title)}" (${esc(m.date)})</span>
        <button type="button" class="xp-btn aim-open-ctx-btn" data-ctx-quote="${esc(firstQuote)}" data-ctx-date="${esc(m.date || '')}" data-ctx-who="${esc(firstWho)}">View full thread ↗</button>
      </div>
      <div class="qctx-lines aim-bubble-list">${bubbleParts.join('')}</div>
    `;

    if (m.photo) {
      aimAttachEl.hidden = false;
      aimAttachEl.innerHTML = `
        <div class="aim-attach-card" id="aim-inline-pic" role="button" tabindex="0">
          <div class="aim-attach-tag">AIM Direct Image (click to enlarge)</div>
          <img src="${esc(m.photo)}" alt="${esc(m.photoLabel || m.title)}">
          <div class="aim-attach-name">${esc(m.photoLabel || `photo_${WRAP_YEAR}.jpg`)}</div>
          <div class="aim-attach-cap">Attached from ${WRAP_YEAR} camera roll · ${esc(m.date)}</div>
        </div>
      `;
      const openAimPhoto = () => {
        openViewer({
          src: m.photo, date: m.date, city: m.title, who: m.lines[0]?.who || MEMBER_IDS[0] || 'A',
          caption: `${m.photoLabel || ''} · ${m.stat}`,
        });
      };
      const picEl = aimAttachEl.querySelector('#aim-inline-pic');
      picEl.addEventListener('click', openAimPhoto);
      picEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openAimPhoto();
        }
      });
    } else {
      aimAttachEl.innerHTML = '';
      aimAttachEl.hidden = true;
    }
  }
  if (aimNextBtn) aimNextBtn.addEventListener('click', () => { if (peakMoments.length) renderAimLog(activeAimIdx + 1); });
  aimSubEl?.addEventListener('click', (e) => {
    const jb = e.target.closest('.xp-date-jump[data-jump-date]');
    if (jb) jumpToDateOnMap(jb.dataset.jumpDate);
  });
  renderAimLog(0);

  const initHash = (location.hash || '').replace(/^#/, '').toLowerCase();
  if (initHash && VIEW_ORDER.includes(initHash) && initHash !== 'map') {
    requestAnimationFrame(() => switchView(initHash));
  }

  // ── View 05: Core Principles (All 5 Rules on 1 Page · Zero-Bounce In-Place Flip!) ──
  const principlesEl = document.getElementById('principles-list');
  const prCiteIdx = principles.map(() => 0);

  function updatePrincipleCard(pi) {
    const card = principlesEl.querySelector(`.pr-card[data-pi="${pi}"]`);
    const p = principles[pi];
    if (!card || !p) return;
    const cites = p.citations || [];
    const ci = prCiteIdx[pi] % Math.max(1, cites.length);
    const c = cites[ci];

    const counterEl = card.querySelector('.pr-counter');
    if (counterEl) counterEl.textContent = `${ci + 1} / ${cites.length}`;

    const boxEl = card.querySelector('.pr-cite-box');
    if (boxEl && c) {
      boxEl.classList.toggle('alt', ci % 2 === 1);
      const topEl = boxEl.querySelector('.pr-cite-top');
      if (topEl) {
        topEl.innerHTML = `
          <span><button type="button" class="xp-date-jump c-${memberCssKey(c.who)}" data-jump-date="${esc(c.date)}" title="Jump to ${esc(c.date)} on 01 Map &amp; Timeline">[${esc(c.date)}]</button> &nbsp; <strong class="c-${memberCssKey(c.who)}">${esc(c.who)}:</strong></span>
          <span class="pr-cite-badge">${esc(c.badge)}</span>
        `;
      }
      const qEl = boxEl.querySelector('.pr-cite-q');
      if (qEl) {
        const cleanQ = String(c.quote || '').trim().replace(/^["“]+|["”]+$/g, '');
        qEl.innerHTML = `“${colorize(cleanQ)}”`;
        qEl.dataset.ctxQuote = cleanQ;
        qEl.dataset.ctxDate = c.date || '';
        qEl.dataset.ctxWho = c.who || '';
      }
      boxEl.querySelectorAll('.pr-dot[data-di]').forEach(dot => {
        dot.classList.toggle('on', Number(dot.dataset.di) === ci);
      });
    }
  }

  function stepPrinciple(pi, delta) {
    const len = (principles[pi]?.citations || []).length || 1;
    prCiteIdx[pi] = (prCiteIdx[pi] + delta + len) % len;
    updatePrincipleCard(pi);
  }
  function stepAllPrinciples(delta) {
    for (let i = 0; i < prCiteIdx.length; i++) {
      const len = (principles[i]?.citations || []).length || 1;
      prCiteIdx[i] = (prCiteIdx[i] + delta + len) % len;
      updatePrincipleCard(i);
    }
  }

  function renderPrinciples() {
    const emptyPrinciplesCard = !principles.length ? `
      <article class="pr-card">
        <div class="pr-head">
          <span class="pr-title">00 &nbsp; No principles added yet</span>
          <span class="pr-counter">0 / 0</span>
        </div>
        <div class="pr-body">
          <p class="pr-detail">Metadata-only mode keeps raw message text out of agent context. Edit <code>data/wrapped-data.json</code> locally on disk (or use Option B after explicit consent) to populate <code>principles[]</code>.</p>
        </div>
      </article>
    ` : '';
    principlesEl.innerHTML = emptyPrinciplesCard + principles.map((p, pi) => {
      const cites = p.citations || [];
      const ci = prCiteIdx[pi] % Math.max(1, cites.length);
      const c = cites[ci];
      const altCls = ci % 2 === 1 ? 'alt' : '';
      return `
        <article class="pr-card" data-pi="${pi}">
          <div class="pr-head">
            <span class="pr-title">${esc(p.num)} &nbsp; ${colorize(p.rule)}</span>
            <span class="pr-counter">${ci + 1} / ${cites.length}</span>
          </div>
          <div class="pr-body">
            <p class="pr-detail">${colorize(p.detail)}</p>
            ${c ? `
              <div class="pr-cite-box ${altCls}">
                <div class="pr-cite-top">
                  <span><button type="button" class="xp-date-jump c-${memberCssKey(c.who)}" data-jump-date="${esc(c.date)}" title="Jump to ${esc(c.date)} on 01 Map &amp; Timeline">[${esc(c.date)}]</button> &nbsp; <strong class="c-${memberCssKey(c.who)}">${esc(c.who)}:</strong></span>
                  <span class="pr-cite-badge">${esc(c.badge)}</span>
                </div>
                <div class="pr-cite-q is-ctx-quote" role="button" tabindex="0" title="Click to read surrounding conversation" data-ctx-quote="${esc(String(c.quote || '').trim().replace(/^["“]+|["”]+$/g, ''))}" data-ctx-date="${esc(c.date || '')}" data-ctx-who="${esc(c.who || '')}">“${colorize(String(c.quote || '').trim().replace(/^["“]+|["”]+$/g, ''))}”</div>
                <div class="pr-cite-foot">
                  <div class="pr-dots">
                    ${cites.map((_, di) => `<button type="button" class="pr-dot ${di === ci ? 'on' : ''}" data-pi="${pi}" data-di="${di}" aria-label="Example ${di + 1}"></button>`).join('')}
                  </div>
                  <div class="pr-arrows">
                    <button type="button" class="pr-arr" data-pi="${pi}" data-dir="-1" aria-label="Previous example">◀</button>
                    <button type="button" class="pr-arr" data-pi="${pi}" data-dir="1" aria-label="Next example">▶</button>
                  </div>
                </div>
              </div>
            ` : ''}
          </div>
        </article>
      `;
    }).join('') + `
      <article class="pr-card closing-card">
        <div class="pr-head">
          <span class="pr-title">${esc(CHAT_TITLE)} // ${WRAP_YEAR} — End of Log</span>
          <div class="pr-arrows">
            <button type="button" class="pr-arr" id="pr-all-prev" title="Previous examples (←)" aria-label="Previous all">◀</button>
            <button type="button" class="pr-arr" id="pr-all-next" title="Next examples (→)" aria-label="Next all">▶</button>
          </div>
        </div>
        <div class="pr-body">
          <blockquote class="closing-quote is-ctx-quote" role="button" tabindex="0" title="Click to read surrounding conversation" data-ctx-quote="${esc(String(meta.closingQuote || '').trim().replace(/^["“]+|["”]+$/g, ''))}" data-ctx-date="" data-ctx-who="${esc(String(meta.closingAttr || '').split('·')[0].trim())}">
            “${colorize(meta.closingQuote || 'Same room next year.')}”
          </blockquote>
          ${meta.closingAttr ? `<div class="closing-attr">${colorize(meta.closingAttr)}</div>` : ''}
          <div class="closing-stats">
            ${fmtNum(data.totals?.messages || 0)} texts · ${fmtNum(data.totals?.tapbacks || 0)} tapbacks · ${fmtNum(data.totals?.threads || 0)} inline threads · ${photos.length} photos · ${esc(membersJoined)}
          </div>
        </div>
      </article>
    `;

    principlesEl.querySelectorAll('.pr-arr[data-pi]').forEach(btn => {
      btn.addEventListener('click', () => stepPrinciple(Number(btn.dataset.pi), Number(btn.dataset.dir)));
    });
    principlesEl.querySelectorAll('.pr-dot[data-pi]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pi = Number(btn.dataset.pi);
        prCiteIdx[pi] = Number(btn.dataset.di);
        updatePrincipleCard(pi);
      });
    });
    const allPrev = document.getElementById('pr-all-prev');
    const allNext = document.getElementById('pr-all-next');
    if (allPrev) {
      allPrev.disabled = !principles.length;
      allPrev.addEventListener('click', () => { if (principles.length) stepAllPrinciples(-1); });
    }
    if (allNext) {
      allNext.disabled = !principles.length;
      allNext.addEventListener('click', () => { if (principles.length) stepAllPrinciples(1); });
    }
  }
  renderPrinciples();
  principlesEl?.addEventListener('click', (e) => {
    const jb = e.target.closest('.xp-date-jump[data-jump-date]');
    if (jb) jumpToDateOnMap(jb.dataset.jumpDate);
  });

  // ── View 03: Vault (Visual Gallery + Inline Playback + Wide XP Lightbox) ──
  const vaultSearchEl = document.getElementById('vault-search');
  const vaultSortEl = document.getElementById('vault-sort');
  const vaultCatsEl = document.getElementById('vault-cats');
  const vaultDomsEl = document.getElementById('vault-domains');
  const vaultMonthsEl = document.getElementById('vault-months');
  const vaultWrapEl = document.getElementById('vault-list-wrap');
  const vaultListEl = document.getElementById('vault-list');
  const vaultMatchEl = document.getElementById('vault-match-cnt');
  const vaultClearDomBtn = document.getElementById('vault-clear-dom');
  const autoScrollBtn = document.getElementById('btn-vault-autoscroll');
  const autoScrollStatusEl = document.getElementById('vault-autoscroll-status');
  const vaultModalEl = document.getElementById('vault-modal');
  const vmTitleEl = document.getElementById('vm-title');
  const vmExtLinkEl = document.getElementById('vm-ext-link');
  const vmBodyEl = document.getElementById('vm-body');
  const vmFootEl = document.getElementById('vm-foot');
  const vmCountEl = document.getElementById('vm-count');

  let vaultData = null;
  let vaultFilteredItems = [];
  let localVaultManifest = {};
  let localVaultExtended = null;
  let localLinkPreviews = {};
  let unavailableKeys = new Set();

  const CLIENT_PRIV_RE = Array.isArray(meta.privateTerms) && meta.privateTerms.length
    ? new RegExp(`(${meta.privateTerms.map(escapeRegExp).join('|')})`, 'i')
    : null;
  const CLIENT_TOKEN_RE = /(?:^|[?&])(token|access_token|auth|key|api_key|apikey|secret|sig|signature|password|passwd|session|sid|jwt|code|invite|magic|reset|verify|private|bearer)=/i;
  const CLIENT_SENSITIVE_HOST_RE = /(^|\.)(mail\.google\.com|accounts\.|login\.|signin\.|auth\.|docs\.google\.com|drive\.google\.com|dropbox\.com|icloud\.com|notion\.so|figma\.com|linear\.app|slack\.com|discord\.com|venmo\.com|paypal\.com|stripe\.com|chase\.com|mercury\.com|fidelity\.com|calendar\.google\.com|localhost|local|internal)$/i;

  function isSafeOnDemandPreviewUrl(rawUrl) {
    if (!rawUrl || (CLIENT_PRIV_RE && CLIENT_PRIV_RE.test(rawUrl)) || CLIENT_TOKEN_RE.test(rawUrl)) return false;
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      if (u.username || u.password) return false;
      const h = (u.hostname || '').toLowerCase();
      if (!h || !h.includes('.') || /^[\d.]+$/.test(h) || CLIENT_SENSITIVE_HOST_RE.test(h)) return false;
      return true;
    } catch {
      return false;
    }
  }
  let vaultCat = 'all';
  let vaultWho = 'all';
  let vaultMonth = 'all';
  let vaultDom = '';
  let vaultQuery = '';
  let vaultSort = 'top';
  let vaultViewMode = 'gallery';
  let vaultLimit = 60;
  let modalItems = [];
  let modalIdx = 0;
  const stlCleanups = new Set();
  let modalStlCleanup = null;

  // Opt-in Vault Auto-Scroll (readable pace, stops at end, respects reduced motion, yields to manual interaction)
  const AUTO_SCROLL_PX_PER_SEC = 68;
  const reducedMotionMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  let vaultAutoScrolling = false;
  let vaultAutoScrollRaf = 0;
  let vaultAutoScrollLastTs = 0;
  let vaultAutoScrollCarry = 0;

  function announceAutoScroll(msg) {
    if (autoScrollStatusEl && msg) autoScrollStatusEl.textContent = msg;
  }

  function syncAutoScrollBtn() {
    if (!autoScrollBtn) return;
    if (reducedMotionMQ.matches) {
      autoScrollBtn.classList.remove('on');
      autoScrollBtn.setAttribute('aria-pressed', 'false');
      autoScrollBtn.setAttribute('aria-disabled', 'true');
      autoScrollBtn.textContent = '▶ Auto-Scroll';
      autoScrollBtn.title = 'Auto-scroll disabled while Reduce Motion is enabled';
      return;
    }
    autoScrollBtn.removeAttribute('aria-disabled');
    autoScrollBtn.classList.toggle('on', vaultAutoScrolling);
    autoScrollBtn.setAttribute('aria-pressed', String(vaultAutoScrolling));
    autoScrollBtn.textContent = vaultAutoScrolling ? '⏸ Pause Scroll' : '▶ Auto-Scroll';
    autoScrollBtn.title = vaultAutoScrolling ? 'Pause Vault auto-scroll' : 'Auto-scroll Vault content at a readable pace';
  }

  function getVaultScrollTarget() {
    if (vaultWrapEl && vaultWrapEl.scrollHeight > vaultWrapEl.clientHeight + 4) {
      return { el: vaultWrapEl, isDoc: false };
    }
    return { el: document.scrollingElement || document.documentElement, isDoc: true };
  }

  function stopVaultAutoScroll(reason = '') {
    if (vaultAutoScrollRaf) {
      cancelAnimationFrame(vaultAutoScrollRaf);
      vaultAutoScrollRaf = 0;
    }
    const wasOn = vaultAutoScrolling;
    vaultAutoScrolling = false;
    vaultAutoScrollLastTs = 0;
    vaultAutoScrollCarry = 0;
    syncAutoScrollBtn();
    if (wasOn && reason) announceAutoScroll(reason);
  }

  function stepVaultAutoScroll(ts) {
    if (!vaultAutoScrolling) return;
    if (reducedMotionMQ.matches || activeView !== 'vault' || document.hidden || !vaultModalEl.hidden || !viewerEl.hidden) {
      stopVaultAutoScroll('Auto-scroll paused.');
      return;
    }
    const { el, isDoc } = getVaultScrollTarget();
    const viewH = isDoc ? window.innerHeight : el.clientHeight;
    const maxScroll = Math.max(0, el.scrollHeight - viewH);
    if (maxScroll <= 2) {
      stopVaultAutoScroll('Reached end of Vault.');
      return;
    }
    if (!vaultAutoScrollLastTs) vaultAutoScrollLastTs = ts;
    const dt = Math.min(0.05, Math.max(0, (ts - vaultAutoScrollLastTs) / 1000));
    vaultAutoScrollLastTs = ts;
    vaultAutoScrollCarry += AUTO_SCROLL_PX_PER_SEC * dt;
    const stepPx = Math.floor(vaultAutoScrollCarry);
    if (stepPx >= 1) {
      vaultAutoScrollCarry -= stepPx;
      el.scrollTop = Math.min(maxScroll, el.scrollTop + stepPx);
    }
    if (el.scrollTop >= maxScroll - 1) {
      stopVaultAutoScroll('Reached end of Vault.');
      return;
    }
    vaultAutoScrollRaf = requestAnimationFrame(stepVaultAutoScroll);
  }

  function startVaultAutoScroll() {
    if (reducedMotionMQ.matches) {
      syncAutoScrollBtn();
      announceAutoScroll('Auto-scroll is unavailable while Reduce Motion is enabled.');
      return;
    }
    if (activeView !== 'vault' || !vaultModalEl.hidden || !viewerEl.hidden) return;
    const { el, isDoc } = getVaultScrollTarget();
    const viewH = isDoc ? window.innerHeight : el.clientHeight;
    const maxScroll = Math.max(0, el.scrollHeight - viewH);
    if (maxScroll <= 2) {
      announceAutoScroll('Vault content already fits in view.');
      return;
    }
    if (el.scrollTop >= maxScroll - 2) {
      el.scrollTop = 0;
    }
    vaultAutoScrolling = true;
    vaultAutoScrollLastTs = 0;
    vaultAutoScrollCarry = 0;
    syncAutoScrollBtn();
    announceAutoScroll('Auto-scroll started.');
    vaultAutoScrollRaf = requestAnimationFrame(stepVaultAutoScroll);
  }

  if (autoScrollBtn) {
    syncAutoScrollBtn();
    autoScrollBtn.addEventListener('click', () => {
      if (vaultAutoScrolling) stopVaultAutoScroll('Auto-scroll paused.');
      else startVaultAutoScroll();
    });
  }
  on(reducedMotionMQ, 'change', () => {
    if (reducedMotionMQ.matches && vaultAutoScrolling) {
      stopVaultAutoScroll('Auto-scroll paused for Reduce Motion.');
    } else {
      syncAutoScrollBtn();
    }
  });
  on(document, 'visibilitychange', () => {
    if (document.hidden && vaultAutoScrolling) stopVaultAutoScroll('Auto-scroll paused.');
  });

  // Yield immediately to manual wheel, touch, or pointer interaction
  const yieldAutoScroll = reason => {
    if (vaultAutoScrolling) stopVaultAutoScroll(reason);
  };
  if (vaultWrapEl) {
    vaultWrapEl.addEventListener('wheel', () => yieldAutoScroll('Auto-scroll paused on manual scroll.'), { passive: true });
    vaultWrapEl.addEventListener('touchstart', () => yieldAutoScroll('Auto-scroll paused on touch.'), { passive: true });
    vaultWrapEl.addEventListener('pointerdown', () => yieldAutoScroll('Auto-scroll paused on interaction.'), { passive: true });
  }
  on(window, 'wheel', () => yieldAutoScroll('Auto-scroll paused on manual scroll.'), { passive: true });
  on(window, 'touchstart', e => {
    if (autoScrollBtn && autoScrollBtn.contains(e.target)) return;
    yieldAutoScroll('Auto-scroll paused on touch.');
  }, { passive: true });

  function syncMasonrySpan(el) {
    if (!el || vaultViewMode !== 'gallery') return;
    const h = el.getBoundingClientRect().height;
    if (h <= 0) return;
    const gap = window.innerWidth <= 960 ? 8 : 12;
    el.style.gridRowEnd = `span ${Math.ceil((h + gap) / 4)}`;
  }

  const galleryMasonryRO = new ResizeObserver(entries => {
    if (vaultViewMode !== 'gallery') return;
    for (const entry of entries) {
      syncMasonrySpan(entry.target);
    }
  });
  onCleanup(() => {
    galleryMasonryRO.disconnect();
    stopVaultAutoScroll();
    clearGalleryStls();
    if (modalStlCleanup) { try { modalStlCleanup(); } catch {} modalStlCleanup = null; }
  });

  function syncAllGalleryMasonry() {
    if (vaultViewMode !== 'gallery') return;
    for (const child of vaultListEl.children) {
      syncMasonrySpan(child);
    }
  }

  function fmtBytes(b) {
    if (!b) return '';
    if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
    if (b >= 1024) return `${Math.round(b / 1024)} KB`;
    return `${b} B`;
  }

  function vaultFileKey(it) {
    return `${it.date}|${it.who}|${it.name || ''}|${it.bytes || 0}`;
  }

  function parseEmbedInfo(url) {
    if (!url) return null;
    const sp = /open\.spotify\.com\/(?:intl-[a-z]+\/)?(track|album|playlist|episode)\/([A-Za-z0-9]+)/i.exec(url);
    if (sp) return { type: 'spotify', kind: sp[1].toLowerCase(), id: sp[2] };
    const yt = /(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i.exec(url);
    if (yt) return { type: 'youtube', id: yt[1] };
    return null;
  }

  function getPreviewSpec(it) {
    if (it.unavailable) {
      return { mode: 'unavailable', reason: it.unavailReason || null };
    }
    if (it.isPrivateLocal) {
      if (it.kind === 'link') return null; // NEVER auto-fetch or embed private URLs
      if (it.privType === 'CONTACT') return { mode: 'vcard', url: it.localUrl };
      return { mode: 'image', url: it.localUrl, thumb: it.thumbUrl || null };
    }
    if (it.kind === 'media') {
      const mode = it.cat === 'videos' ? 'video' : it.cat === 'gifs' ? 'gif' : 'image';
      return { mode, url: it.localUrl, thumb: it.thumbUrl || null };
    }
    if (it.kind === 'file') {
      const key = vaultFileKey(it);
      const m = localVaultManifest[key];
      if (m) return { mode: m.kind, url: m.url, thumb: m.thumb || null };
      if (unavailableKeys.has(key)) return { mode: 'unavailable', reason: null };
      return null;
    }
    if (it.preview && typeof it.preview === 'object') {
      return null;
    }
    const emb = parseEmbedInfo(it.url);
    if (emb) return { mode: emb.type, ...emb, url: it.url };
    return null;
  }

  function pauseOtherMedia(exceptEl = null) {
    document.querySelectorAll('#view-vault video, #view-vault audio, #vault-modal video, #vault-modal audio').forEach(el => {
      if (el !== exceptEl && !el.paused) {
        try { el.pause(); } catch {}
      }
    });
  }

  function clearGalleryStls() {
    for (const fn of stlCleanups) {
      try { fn(); } catch {}
    }
    stlCleanups.clear();
  }

  function stopModalStl() {
    if (modalStlCleanup) {
      try { modalStlCleanup(); } catch {}
      modalStlCleanup = null;
    }
  }

  function parseSTL(buffer) {
    const dv = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    let isBinary = false;
    if (buffer.byteLength > 84) {
      const triCount = dv.getUint32(80, true);
      if (84 + triCount * 50 === buffer.byteLength) isBinary = true;
    }
    const tris = [];
    if (isBinary) {
      const triCount = dv.getUint32(80, true);
      const step = Math.max(1, Math.floor(triCount / 8500));
      for (let i = 0; i < triCount; i += step) {
        const off = 84 + i * 50;
        const nx = dv.getFloat32(off, true);
        const ny = dv.getFloat32(off + 4, true);
        const nz = dv.getFloat32(off + 8, true);
        const ax = dv.getFloat32(off + 12, true), ay = dv.getFloat32(off + 16, true), az = dv.getFloat32(off + 20, true);
        const bx = dv.getFloat32(off + 24, true), by = dv.getFloat32(off + 28, true), bz = dv.getFloat32(off + 32, true);
        const cx = dv.getFloat32(off + 36, true), cy = dv.getFloat32(off + 40, true), cz = dv.getFloat32(off + 44, true);
        tris.push([ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz]);
      }
      return { tris, totalTris: triCount, sampled: step > 1 };
    }
    // ASCII STL fallback
    const text = new TextDecoder('utf-8').decode(bytes);
    const vRe = /vertex\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/g;
    const verts = [];
    let m;
    while ((m = vRe.exec(text)) !== null) {
      verts.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
    }
    const totalTris = Math.floor(verts.length / 9);
    const step = Math.max(1, Math.floor(totalTris / 8500));
    for (let i = 0; i < totalTris; i += step) {
      const k = i * 9;
      const ax = verts[k], ay = verts[k + 1], az = verts[k + 2];
      const bx = verts[k + 3], by = verts[k + 4], bz = verts[k + 5];
      const cx = verts[k + 6], cy = verts[k + 7], cz = verts[k + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      tris.push([ax, ay, az, bx, by, bz, cx, cy, cz, nx / len, ny / len, nz / len]);
    }
    return { tris, totalTris, sampled: step > 1 };
  }

  function mountStlViewer(canvas, url, statusEl, metaEl, controls = {}) {
    let destroyed = false;
    let rafId = 0;
    let rotY = 0.55;
    let rotX = -0.42;
    let zoom = 1.0;
    let autoSpin = true;
    let wireframe = false;
    let mesh = null;
    let visible = true;

    const ctx2 = canvas.getContext('2d');
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(180, Math.round(rect.width));
      const h = Math.max(140, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    };

    const drawMesh = () => {
      if (destroyed) return;
      const { w, h } = resize();
      ctx2.clearRect(0, 0, w, h);
      if (!mesh) return;

      const cy = Math.cos(rotY), sy = Math.sin(rotY);
      const cx = Math.cos(rotX), sx = Math.sin(rotX);
      const scale = Math.min(w, h) * 0.38 * zoom;
      const ox = w * 0.5, oy = h * 0.5;
      const tris = mesh.tris;
      const proj = new Array(tris.length);
      let count = 0;

      const lx = 0.42, ly = -0.58, lz = 0.70;
      const rx = -0.55, ry = 0.30, rz = 0.78;

      for (let i = 0; i < tris.length; i++) {
        const t = tris[i];
        const nx1 = t[9] * cy + t[11] * sy;
        const nz1 = -t[9] * sy + t[11] * cy;
        const ny2 = t[10] * cx - nz1 * sx;
        const nz2 = t[10] * sx + nz1 * cx;

        const ax1 = t[0] * cy + t[2] * sy, az1 = -t[0] * sy + t[2] * cy;
        const ay2 = t[1] * cx - az1 * sx, az2 = t[1] * sx + az1 * cx;

        const bx1 = t[3] * cy + t[5] * sy, bz1 = -t[3] * sy + t[5] * cy;
        const by2 = t[4] * cx - bz1 * sx, bz2 = t[4] * sx + bz1 * cx;

        const cx1 = t[6] * cy + t[8] * sy, cz1 = -t[6] * sy + t[8] * cy;
        const cy2 = t[7] * cx - cz1 * sx, cz2 = t[7] * sx + cz1 * cx;

        const avgZ = (az2 + bz2 + cz2) / 3;
        const pA = 3.6 / (3.6 - az2 * 0.55);
        const pB = 3.6 / (3.6 - bz2 * 0.55);
        const pC = 3.6 / (3.6 - cz2 * 0.55);

        const diff = Math.max(0, Math.abs(nx1 * lx + ny2 * ly + nz2 * lz));
        const rim = Math.max(0, Math.abs(nx1 * rx + ny2 * ry + nz2 * rz));
        const shade = Math.min(1, 0.20 + diff * 0.68 + rim * 0.22);

        proj[count++] = {
          z: avgZ,
          ax: ox + ax1 * scale * pA, ay: oy - ay2 * scale * pA,
          bx: ox + bx1 * scale * pB, by: oy - by2 * scale * pB,
          cx: ox + cx1 * scale * pC, cy: oy - cy2 * scale * pC,
          shade,
        };
      }

      proj.length = count;
      proj.sort((a, b) => a.z - b.z);

      for (let i = 0; i < count; i++) {
        const p = proj[i];
        ctx2.beginPath();
        ctx2.moveTo(p.ax, p.ay);
        ctx2.lineTo(p.bx, p.by);
        ctx2.lineTo(p.cx, p.cy);
        ctx2.closePath();
        if (wireframe) {
          ctx2.strokeStyle = `rgba(125, 218, 255, ${(0.28 + p.shade * 0.55).toFixed(2)})`;
          ctx2.lineWidth = 0.7;
          ctx2.stroke();
        } else {
          const r = Math.round(115 + p.shade * 125);
          const g = Math.round(145 + p.shade * 102);
          const b = Math.round(188 + p.shade * 64);
          ctx2.fillStyle = `rgb(${r},${g},${b})`;
          ctx2.fill();
        }
      }
    };

    const tick = () => {
      if (destroyed) return;
      if (visible && mesh) {
        if (autoSpin) rotY += 0.0085;
        drawMesh();
      }
      rafId = requestAnimationFrame(tick);
    };

    const io = new IntersectionObserver(entries => {
      visible = entries.some(en => en.isIntersecting);
    }, { threshold: 0.05 });
    io.observe(canvas);

    let dragging = false, lx = 0, ly = 0;
    const onDown = e => {
      dragging = true; lx = e.clientX; ly = e.clientY;
      autoSpin = false;
      if (controls.spinBtn) controls.spinBtn.textContent = '▶ Spin';
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = e => {
      if (!dragging) return;
      rotY += (e.clientX - lx) * 0.012;
      rotX = Math.max(-1.45, Math.min(1.45, rotX + (e.clientY - ly) * 0.012));
      lx = e.clientX; ly = e.clientY;
      drawMesh();
    };
    const onUp = () => { dragging = false; };
    const onWheel = e => {
      if (!controls.allowWheel) return;
      e.preventDefault();
      zoom = Math.max(0.45, Math.min(2.8, zoom * (e.deltaY < 0 ? 1.1 : 0.91)));
      drawMesh();
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    if (controls.allowWheel) canvas.addEventListener('wheel', onWheel, { passive: false });

    if (controls.spinBtn) {
      controls.spinBtn.addEventListener('click', () => {
        autoSpin = !autoSpin;
        controls.spinBtn.textContent = autoSpin ? '⏸ Spin' : '▶ Spin';
      });
    }
    if (controls.wireBtn) {
      controls.wireBtn.addEventListener('click', () => {
        wireframe = !wireframe;
        controls.wireBtn.classList.toggle('on', wireframe);
        drawMesh();
      });
    }
    if (controls.resetBtn) {
      controls.resetBtn.addEventListener('click', () => {
        rotY = 0.55; rotX = -0.42; zoom = 1.0; autoSpin = true;
        if (controls.spinBtn) controls.spinBtn.textContent = '⏸ Spin';
        drawMesh();
      });
    }

    const cleanup = () => {
      destroyed = true;
      cancelAnimationFrame(rafId);
      io.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      if (controls.allowWheel) canvas.removeEventListener('wheel', onWheel);
    };

    fetch(url).then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.arrayBuffer();
    }).then(buf => {
      if (destroyed) return;
      const parsed = parseSTL(buf);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const t of parsed.tris) {
        for (let k = 0; k < 9; k += 3) {
          if (t[k] < minX) minX = t[k]; if (t[k] > maxX) maxX = t[k];
          if (t[k + 1] < minY) minY = t[k + 1]; if (t[k + 1] > maxY) maxY = t[k + 1];
          if (t[k + 2] < minZ) minZ = t[k + 2]; if (t[k + 2] > maxZ) maxZ = t[k + 2];
        }
      }
      const cx0 = (minX + maxX) / 2, cy0 = (minY + maxY) / 2, cz0 = (minZ + maxZ) / 2;
      const maxSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
      const inv = 2 / maxSpan;
      for (const t of parsed.tris) {
        for (let k = 0; k < 9; k += 3) {
          t[k] = (t[k] - cx0) * inv;
          t[k + 1] = (t[k + 1] - cy0) * inv;
          t[k + 2] = (t[k + 2] - cz0) * inv;
        }
      }
      mesh = parsed;
      if (statusEl) statusEl.textContent = `${fmtNum(parsed.totalTris)} triangles · Drag to spin`;
      if (metaEl) metaEl.textContent = `${(maxX - minX).toFixed(1)}×${(maxY - minY).toFixed(1)}×${(maxZ - minZ).toFixed(1)} mm`;
      tick();
    }).catch(err => {
      if (!destroyed && statusEl) statusEl.textContent = `Could not load STL: ${err.message}`;
    });

    return cleanup;
  }

  function closeVaultModal() {
    stopModalStl();
    pauseOtherMedia(null);
    vmBodyEl.innerHTML = '';
    vaultModalEl.hidden = true;
  }

  function openVaultModal(it, listForNav = null) {
    stopVaultAutoScroll();
    stopModalStl();
    const spec = getPreviewSpec(it);
    if (!spec) return;
    pauseOtherMedia(null);

    if (listForNav) {
      modalItems = listForNav.filter(x => {
        const s = getPreviewSpec(x);
        return s && s.mode !== 'spotify' && s.mode !== 'youtube';
      });
      modalIdx = Math.max(0, modalItems.findIndex(x => x._vid === it._vid));
    }

    const isFile = it.kind === 'file';
    const isMedia = it.kind === 'media';
    const mediaLabel = isMedia
      ? (it.mtype === 'VIDEO' ? `Video (${it.ext})` : it.mtype === 'GIF' ? 'Animated GIF' : `Image (${it.ext})`)
      : '';
    const displayName = isFile ? it.name : isMedia ? mediaLabel : it.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 62);
    const metaHtml = `
      <div class="vp-meta-card">
        <div class="vp-item-title">${isFile ? colorize(it.name) : esc(displayName)}${it.dupCount > 1 ? `<span class="vault-dup-chip">×${it.dupCount}</span>` : ''}${it.isArchive ? `<span class="vault-arch-chip">PRE-${WRAP_YEAR}</span>` : ''}</div>
        <div class="vp-item-meta">
          <span class="p-tile-who m-${memberCssKey(it.who)}">${esc(it.who)}</span>
          <span>${esc(it.date)}</span>
          ${isFile ? `<span>· ${esc(it.ftype)} · ${fmtBytes(it.bytes)}</span>` : isMedia ? `<span>· ${esc(it.mtype)}${it.bytes ? ` · ${fmtBytes(it.bytes)}` : ''}</span>` : `<span>· ${esc(it.dom)}</span>`}
          ${it.reacts ? `<span>· ❤️ ${it.reacts}</span>` : ''}
          ${it.replies ? `<span>· 💬 ${it.replies}</span>` : ''}
        </div>
        ${it.note ? `<div class="vp-item-note">${colorize(it.note)}</div>` : ''}
      </div>
    `;

    vmFootEl.hidden = modalItems.length <= 1;
    vmCountEl.textContent = `${modalIdx + 1} / ${modalItems.length}`;
    vaultModalEl.hidden = false;

    if (spec.mode === 'unavailable') {
      const uType = isFile ? it.ftype : it.mtype;
      vmTitleEl.textContent = `Unavailable Locally — ${uType}`;
      vmExtLinkEl.hidden = true;
      const reasonTxt = spec.reason || `This ${uType} attachment is recorded in the chat history (${fmtBytes(it.bytes) || 'size unknown'}), but the raw file was not downloaded to this Mac's Messages attachment cache.`;
      vmBodyEl.innerHTML = `
        ${metaHtml}
        <div class="vp-unavail-box">
          <div class="vp-unavail-title">Attachment unavailable on local disk</div>
          <div>${esc(reasonTxt)}</div>
          <div>Its metadata, timestamp, sender, and chat context are preserved here without fabricating missing files.</div>
        </div>
      `;
      return;
    }

    if (spec.mode === 'vcard') {
      vmTitleEl.textContent = `Contact Card (.vcf) — Local Only (${it.date})`;
      vmExtLinkEl.href = spec.url;
      vmExtLinkEl.textContent = 'Download .vcf ↗';
      vmExtLinkEl.hidden = false;
      vmBodyEl.innerHTML = `
        ${metaHtml}
        <pre class="vm-vcard-pre" id="vm-vcard-pre">Loading local contact card...</pre>
      `;
      fetch(spec.url).then(r => (r.ok ? r.text() : 'Unable to read local contact card.')).then(txt => {
        const pre = document.getElementById('vm-vcard-pre');
        if (pre) pre.textContent = txt.slice(0, 6000);
      }).catch(() => {
        const pre = document.getElementById('vm-vcard-pre');
        if (pre) pre.textContent = 'Unable to read local contact card.';
      });
      return;
    }

    if (spec.mode === 'pdf') {
      vmTitleEl.textContent = `PDF Reader — ${it.name}`;
      vmExtLinkEl.href = spec.url;
      vmExtLinkEl.textContent = 'Open Tab ↗';
      vmExtLinkEl.hidden = false;
      vmBodyEl.innerHTML = `
        ${metaHtml}
        <iframe class="vm-pdf-frame" src="${esc(spec.url)}#toolbar=1&navpanes=0&view=FitH" title="${esc(it.name)}"></iframe>
      `;
      return;
    }

    if (spec.mode === 'image' || spec.mode === 'gif') {
      const isGif = spec.mode === 'gif';
      vmTitleEl.textContent = isGif ? `Animated GIF — ${it.date}` : `Windows Picture and Fax Viewer — ${it.date}`;
      vmExtLinkEl.href = spec.url;
      vmExtLinkEl.textContent = isGif ? 'Open GIF ↗' : 'Full Image ↗';
      vmExtLinkEl.hidden = false;
      vmBodyEl.innerHTML = `
        <div class="vm-img-stage">
          <img src="${esc(spec.url)}" alt="${esc(displayName)}">
        </div>
        ${metaHtml}
      `;
      return;
    }

    if (spec.mode === 'video') {
      vmTitleEl.textContent = `Windows Media Player 9 — Video (${it.date})`;
      vmExtLinkEl.href = spec.url;
      vmExtLinkEl.textContent = 'Raw Video ↗';
      vmExtLinkEl.hidden = false;
      vmBodyEl.innerHTML = `
        <div class="vm-img-stage">
          <video id="vm-video-el" controls autoplay playsinline src="${esc(spec.url)}"></video>
        </div>
        ${metaHtml}
      `;
      document.getElementById('vm-video-el')?.play().catch(() => {});
      return;
    }

    if (spec.mode === 'audio') {
      vmTitleEl.textContent = `Windows Media Player 9 — ${it.name}`;
      vmExtLinkEl.href = spec.url;
      vmExtLinkEl.textContent = 'Raw Audio ↗';
      vmExtLinkEl.hidden = false;
      const eqDelays = [0.05, 0.24, 0.12, 0.36, 0.18, 0.42, 0.08, 0.29, 0.15, 0.33, 0.21, 0.10, 0.38, 0.26];
      vmBodyEl.innerHTML = `
        ${metaHtml}
        <div class="vp-wmp-wrap">
          <div class="vp-wmp-deck" id="vm-wmp-deck">
            <div class="vp-wmp-screen">
              <div class="vp-wmp-bars">${eqDelays.map(d => `<span class="vp-wmp-bar" style="animation-delay:${d}s;"></span>`).join('')}</div>
              <div class="vp-wmp-track">${esc(it.name)}</div>
              <div class="vp-wmp-sub">${esc(it.who)} · ${esc(it.date)} · ${fmtBytes(it.bytes)}</div>
            </div>
            <audio class="vp-wmp-audio" id="vm-audio-el" controls autoplay src="${esc(spec.url)}"></audio>
          </div>
        </div>
      `;
      const dk = document.getElementById('vm-wmp-deck');
      const au = document.getElementById('vm-audio-el');
      if (au && dk) {
        au.addEventListener('play', () => dk.classList.add('playing'));
        au.addEventListener('pause', () => dk.classList.remove('playing'));
        au.addEventListener('ended', () => dk.classList.remove('playing'));
        au.play().catch(() => {});
      }
      return;
    }

    if (spec.mode === 'stl') {
      vmTitleEl.textContent = `3D CAD Viewer — ${it.name}`;
      vmExtLinkEl.href = spec.url;
      vmExtLinkEl.textContent = 'Download STL ↗';
      vmExtLinkEl.hidden = false;
      vmBodyEl.innerHTML = `
        ${metaHtml}
        <div class="vm-stl-stage">
          <canvas id="vm-stl-canvas"></canvas>
          <div class="vp-stl-status" id="vm-stl-status">Loading 3D mesh...</div>
          <div class="vp-stl-hint">Drag to rotate · Scroll to zoom</div>
        </div>
        <div class="vp-stl-bar">
          <div class="vp-stl-bar-btns">
            <button type="button" class="xp-btn" id="vm-stl-spin">⏸ Spin</button>
            <button type="button" class="xp-btn" id="vm-stl-wire">Wireframe</button>
            <button type="button" class="xp-btn" id="vm-stl-reset">Reset</button>
          </div>
          <span class="vp-stl-meta" id="vm-stl-meta">${fmtBytes(it.bytes)}</span>
        </div>
      `;
      modalStlCleanup = mountStlViewer(
        document.getElementById('vm-stl-canvas'),
        spec.url,
        document.getElementById('vm-stl-status'),
        document.getElementById('vm-stl-meta'),
        {
          allowWheel: true,
          spinBtn: document.getElementById('vm-stl-spin'),
          wireBtn: document.getElementById('vm-stl-wire'),
          resetBtn: document.getElementById('vm-stl-reset'),
        }
      );
    }
  }

  function stepVaultModal(delta) {
    if (!modalItems.length) return;
    modalIdx = (modalIdx + delta + modalItems.length) % modalItems.length;
    openVaultModal(modalItems[modalIdx]);
  }

  on(document.getElementById('vm-close'), 'click', closeVaultModal);
  on(document.getElementById('vm-prev'), 'click', () => stepVaultModal(-1));
  on(document.getElementById('vm-next'), 'click', () => stepVaultModal(1));
  on(vaultModalEl, 'click', e => { if (e.target === vaultModalEl) closeVaultModal(); });

  function badgeForVault(it) {
    if (it.isPrivateLocal) {
      return { lbl: it.privType || 'PRIVATE', cls: 'unavail' };
    }
    if (it.unavailable) {
      return { lbl: it.mtype || it.ftype || 'FILE', cls: 'unavail' };
    }
    if (it.kind === 'media') {
      if (it.cat === 'videos') return { lbl: 'VIDEO', cls: 'video' };
      if (it.cat === 'gifs') return { lbl: 'GIF', cls: 'gif' };
      return { lbl: it.ext || 'IMAGE', cls: 'image' };
    }
    if (it.kind === 'file') {
      if (unavailableKeys.has(vaultFileKey(it))) return { lbl: it.ftype, cls: 'unavail' };
      const cls = it.ftype === 'PDF' ? 'pdf' : it.ftype === '3D CAD' ? 'cad' : it.ftype === 'AUDIO' ? 'audio' : it.ftype === 'FILE' ? 'image' : 'voice';
      return { lbl: it.ftype, cls };
    }
    const d = it.dom || '';
    if (d.includes('spotify')) return { lbl: 'SPOTIFY', cls: 'music' };
    if (d.includes('soundcloud') || d.includes('ra.co')) return { lbl: 'MUSIC', cls: 'music' };
    if (d.includes('partiful')) return { lbl: 'PARTIFUL', cls: 'events' };
    if (d.includes('luma')) return { lbl: 'LUMA', cls: 'events' };
    if (d.includes('maps.')) return { lbl: 'MAPS', cls: 'events' };
    if (d === 'x.com' || d === 'twitter.com') return { lbl: 'X.COM', cls: '' };
    if (d.includes('instagram')) return { lbl: 'IG', cls: '' };
    if (d.includes('youtube') || d.includes('youtu.be')) return { lbl: 'YOUTUBE', cls: '' };
    if (d.includes('tiktok')) return { lbl: 'TIKTOK', cls: '' };
    if (d.includes('reddit')) return { lbl: 'REDDIT', cls: '' };
    if (d.includes('github')) return { lbl: 'GITHUB', cls: '' };
    return { lbl: (it.cat || 'WEB').toUpperCase(), cls: it.cat === 'music' ? 'music' : it.cat === 'events' ? 'events' : '' };
  }

  function renderVaultSidebar() {
    if (!vaultData) return;
    const st = vaultData.stats;
    const countCat = id => {
      if (id === 'all') return vaultAllItems.filter(x => !x.isPrivateLocal).length;
      if (id === 'private') return vaultAllItems.filter(x => x.isPrivateLocal).length;
      if (id === 'archive') return vaultAllItems.filter(x => !x.isPrivateLocal && x.isArchive).length;
      if (id === 'unavail') return vaultAllItems.filter(x => !x.isPrivateLocal && (x.unavailable || (x.kind === 'file' && unavailableKeys.has(vaultFileKey(x))))).length;
      return vaultAllItems.filter(x => !x.isPrivateLocal && x.cat === id).length;
    };

    const cats = [
      ['all',    'All Content',       countCat('all')],
      ['files',  'Docs, Audio & CAD', countCat('files')],
    ];
    if (localVaultExtended) {
      cats.push(['__div__', 'Localhost Media', 0]);
      cats.push(['videos',  'Videos',           countCat('videos')]);
      cats.push(['gifs',    'GIFs',             countCat('gifs')]);
      cats.push(['images',  'Extra Images',     countCat('images')]);
      cats.push(['archive', `Pre-${WRAP_YEAR} Archive`, countCat('archive')]);
      if (countCat('unavail') > 0) cats.push(['unavail', 'Unavailable Locally', countCat('unavail')]);
      if (countCat('private') > 0) {
        cats.push(['__div__', '127.0.0.1 Only', 0]);
        cats.push(['private', 'Private (Local Only)', countCat('private')]);
      }
      cats.push(['__div__', 'Link Folders', 0]);
    }
    cats.push(
      ['music',  'Music & Sets',      countCat('music')],
      ['events', 'Parties & Spots',   countCat('events')],
      ['social', 'Social & Video',    countCat('social')],
      ['tech',   'Tech & Builds',     countCat('tech')],
      ['web',    'Web & Gear',        countCat('web')]
    );

    vaultCatsEl.innerHTML = cats.map(([id, lbl, cnt]) => {
      if (id === '__div__') return `<div class="vault-cat-divider">${lbl}</div>`;
      return `
        <button type="button" class="vault-cat-btn ${vaultCat === id ? 'on' : ''}" data-cat="${id}">
          <span>${lbl}</span>
          <span class="vault-cat-cnt">${fmtNum(cnt)}</span>
        </button>
      `;
    }).join('');
    vaultCatsEl.querySelectorAll('.vault-cat-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        stopVaultAutoScroll();
        vaultCat = btn.dataset.cat;
        vaultDom = '';
        vaultLimit = 60;
        if (vaultWrapEl) vaultWrapEl.scrollTop = 0;
        renderVaultSidebar();
        renderVaultList();
      });
    });

    vaultClearDomBtn.hidden = !vaultDom;
    const normTopDoms = (st.topDomains || []).map(item => Array.isArray(item) ? item : [item?.dom, item?.count]).filter(([d]) => Boolean(d));
    vaultDomsEl.innerHTML = normTopDoms.map(([dom, cnt]) => `
      <button type="button" class="vault-dom-pill ${vaultDom === dom ? 'on' : ''}" data-dom="${esc(dom)}">${esc(dom)} (${cnt})</button>
    `).join('');
    vaultDomsEl.querySelectorAll('.vault-dom-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        stopVaultAutoScroll();
        const nextDom = vaultDom === btn.dataset.dom ? '' : btn.dataset.dom;
        vaultDom = nextDom;
        if (vaultDom) {
          // If the active folder cannot contain this domain (e.g. Videos, Extra Images, Files, Private, or a different link folder),
          // switch directly to All Content while preserving compatible filters (sender, month, search, sort, layout).
          const catCompatible = vaultCat === 'all'
            || (vaultCat === 'archive' && vaultAllItems.some(x => !x.isPrivateLocal && x.isArchive && x.dom === vaultDom))
            || (vaultCat !== 'private' && vaultCat !== 'unavail' && vaultAllItems.some(x => !x.isPrivateLocal && x.cat === vaultCat && x.dom === vaultDom));
          if (!catCompatible) vaultCat = 'all';
        }
        vaultLimit = 60;
        if (vaultWrapEl) vaultWrapEl.scrollTop = 0;
        renderVaultSidebar();
        renderVaultList();
      });
    });

    const hasOlder = vaultAllItems.some(x => x.isArchive);
    vaultMonthsEl.innerHTML = `<button type="button" class="xp-btn ${vaultMonth === 'all' ? 'on' : ''}" data-mo="all">All</button>` +
      (IS_ALL_TIME && spanYears.length > 1
        ? spanYears.map(yr => `<button type="button" class="xp-btn ${vaultMonth === yr ? 'on' : ''}" data-mo="${yr}">${yr}</button>`).join('')
        : MONTHS.map((m, i) => {
            const key = `${WRAP_YEAR}-${String(i + 1).padStart(2, '0')}`;
            return `<button type="button" class="xp-btn ${vaultMonth === key ? 'on' : ''}" data-mo="${key}">${m}</button>`;
          }).join('')) +
      (hasOlder ? `<button type="button" class="xp-btn ${vaultMonth === 'older' ? 'on' : ''}" data-mo="older">Older</button>` : '');
    vaultMonthsEl.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        stopVaultAutoScroll();
        vaultMonth = btn.dataset.mo;
        vaultLimit = 60;
        if (vaultWrapEl) vaultWrapEl.scrollTop = 0;
        renderVaultSidebar();
        renderVaultList();
      });
    });
  }

  function renderGalleryCard(it) {
    const spec = getPreviewSpec(it);
    const mode = spec?.mode || 'link';
    const isFile = it.kind === 'file';
    const isMedia = it.kind === 'media';
    const isUnavail = mode === 'unavailable';

    const reactPill = (it.reacts || it.replies)
      ? `<span class="vg-react-chip">${it.reacts ? `❤️ ${it.reacts}` : ''}${it.reacts && it.replies ? ' · ' : ''}${it.replies ? `💬 ${it.replies}` : ''}</span>`
      : '';
    const extraTags = `${it.dupCount > 1 ? `<span class="vault-dup-chip">×${it.dupCount}</span>` : ''}${it.isArchive ? `<span class="vault-arch-chip">PRE-${WRAP_YEAR}</span>` : ''}`;
    const pvForFoot = (!it.isPrivateLocal && !isFile && mode === 'link') ? (localLinkPreviews[it.url] || it.preview || null) : null;
    const footHtml = `
      <div class="vg-foot">
        <div class="vg-foot-left">
          <span class="p-tile-who m-${memberCssKey(it.who)}">${esc(it.who)}</span>
          <span>${esc(it.date)}</span>
          ${extraTags}
        </div>
        <div class="vg-foot-right">
          ${it.bytes ? `<span>${fmtBytes(it.bytes)}</span>` : ''}
          ${(mode === 'audio' || (mode === 'link' && !pvForFoot?.image) || mode === 'spotify' || mode === 'unavailable') && reactPill ? reactPill : ''}
        </div>
      </div>
    `;

    if (isUnavail) {
      const label = isFile ? it.name : `${it.mtype || 'Media'} (${it.ext || 'FILE'})`;
      return `
        <article class="vg-card is-unavail" data-vid="${it._vid}">
          <div class="vg-unavail-stage">
            <span class="vault-unavail-chip" style="margin-left:0;">Unavailable locally</span>
            <div class="vg-title" style="white-space:normal;">${isFile ? colorize(label) : esc(label)}</div>
            <div class="vg-unavail-msg">${esc(spec.reason || 'Not downloaded in local Messages cache')}</div>
          </div>
          <div class="vg-meta">
            ${it.note ? `<div class="vg-note">${colorize(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'vcard') {
      return `
        <article class="vg-card is-private" data-vid="${it._vid}">
          <div class="vg-vcard-stage">
            <span class="vg-priv-pill">LOCAL ONLY · CONTACT CARD</span>
            <div class="vg-title">Contact Card (.vcf · ${fmtBytes(it.bytes)})</div>
            <div class="vg-vcard-actions">
              <button type="button" class="xp-btn" data-act="modal">Inspect .vcf</button>
              <a class="xp-btn" href="${esc(spec.url)}" download="contact.vcf" style="text-decoration:none;">Download .vcf</a>
            </div>
          </div>
          <div class="vg-meta">
            ${it.note ? `<div class="vg-note">${esc(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'image' || mode === 'gif') {
      const src = spec.thumb || spec.url;
      const tag = it.isPrivateLocal ? 'LOCAL ONLY' : (mode === 'gif' ? 'GIF' : (it.ext || 'PNG'));
      return `
        <article class="vg-card vg-media ${it.isPrivateLocal ? 'is-private' : ''}" data-vid="${it._vid}">
          <div class="vg-stage img-stage" data-act="modal">
            <img src="${esc(src)}" alt="" loading="lazy" decoding="async">
            <span class="vg-corner-tag ${mode === 'gif' ? 'gif' : ''}">${esc(tag)}</span>
            <div class="vg-corner-right">${reactPill}</div>
          </div>
          <div class="vg-meta">
            ${it.note ? `<div class="vg-note">${it.isPrivateLocal ? esc(it.note) : colorize(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'video') {
      return `
        <article class="vg-card vg-video" data-vid="${it._vid}" data-video-url="${esc(spec.url)}">
          <div class="vg-stage" data-act="play-video">
            <img src="${esc(spec.url)}?poster=1" alt="" loading="lazy" decoding="async">
            <div class="vg-play-overlay"><span class="vg-play-orb" aria-label="Play video">▶</span></div>
            <span class="vg-corner-tag">${esc(it.ext || 'VIDEO')}</span>
            <div class="vg-corner-right">
              ${reactPill}
              <button type="button" class="vg-expand-btn" data-act="modal" title="Open large player">⤢</button>
            </div>
          </div>
          <div class="vg-meta">
            ${it.note ? `<div class="vg-note">${colorize(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'audio') {
      const eqDelays = [0.05, 0.24, 0.12, 0.36, 0.18, 0.42, 0.08, 0.29, 0.15, 0.33, 0.21];
      return `
        <article class="vg-card vg-audio" data-vid="${it._vid}">
          <div class="vg-wmp-stage">
            <div class="vg-wmp-head">
              <span>WMP 9 · ${esc(it.ftype)}</span>
              <span>${fmtBytes(it.bytes)}</span>
            </div>
            <div class="vg-wmp-vis" data-act="toggle-audio" title="Click to play / pause">
              <div class="vg-wmp-eq">${eqDelays.map(d => `<span style="animation-delay:${d}s;"></span>`).join('')}</div>
              <div class="vg-wmp-title">${esc(it.name)}</div>
            </div>
            <audio class="vg-wmp-audio" controls preload="none" src="${esc(spec.url)}"></audio>
          </div>
          <div class="vg-meta">
            ${it.note ? `<div class="vg-note">${colorize(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'pdf') {
      return `
        <article class="vg-card vg-pdf" data-vid="${it._vid}">
          <div class="vg-stage tall pdf-stage" data-act="modal">
            ${spec.thumb ? `<img src="${esc(spec.thumb)}" alt="" loading="lazy">` : `<div class="vp-empty" style="text-align:center;">PDF Document</div>`}
            <span class="vg-corner-tag pdf">PDF</span>
            <div class="vg-corner-right">${reactPill}</div>
          </div>
          <div class="vg-meta">
            <div class="vg-title" title="${esc(it.name)}">${colorize(it.name)}</div>
            ${it.note ? `<div class="vg-note">${colorize(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'stl') {
      return `
        <article class="vg-card vg-stl" data-vid="${it._vid}" data-stl-url="${esc(spec.url)}">
          <div class="vg-stl-stage">
            <canvas class="vg-stl-cv"></canvas>
            <span class="vg-corner-tag cad">3D CAD</span>
            <div class="vg-corner-right">
              <button type="button" class="vg-expand-btn" data-act="modal" title="Expand 3D viewer">⤢</button>
            </div>
            <div class="vg-stl-ctrls">
              <button type="button" class="vg-expand-btn vg-stl-wire">Wire</button>
              <span class="vg-stl-dim">Drag to spin</span>
            </div>
          </div>
          <div class="vg-meta">
            <div class="vg-title" title="${esc(it.name)}">${colorize(it.name)}</div>
            ${it.note ? `<div class="vg-note">${colorize(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'youtube') {
      const thumb = `https://i.ytimg.com/vi/${esc(spec.id)}/hqdefault.jpg`;
      return `
        <article class="vg-card vg-youtube" data-vid="${it._vid}" data-yt-id="${esc(spec.id)}">
          <div class="vg-stage wide" data-act="play-yt">
            <img src="${thumb}" alt="" loading="lazy">
            <div class="vg-play-overlay"><span class="vg-play-orb yt" aria-label="Play YouTube video">▶</span></div>
            <span class="vg-corner-tag">YOUTUBE</span>
            <div class="vg-corner-right">
              ${reactPill}
              <a class="vg-expand-btn" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" title="Open on YouTube">↗</a>
            </div>
          </div>
          <div class="vg-meta">
            ${it.note ? `<div class="vg-note">${colorize(it.note)}</div>` : `<div class="vg-title">${esc(it.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 46))}</div>`}
            ${footHtml}
          </div>
        </article>
      `;
    }

    if (mode === 'spotify') {
      return `
        <article class="vg-card vg-spotify" data-vid="${it._vid}">
          <div class="vg-sp-stage mounted">
            <iframe src="https://open.spotify.com/embed/${esc(spec.kind)}/${esc(spec.id)}?utm_source=generator" height="152" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" title="Spotify"></iframe>
          </div>
          <div class="vg-meta">
            ${it.note ? `<div class="vg-note">${colorize(it.note)}</div>` : ''}
            ${footHtml}
          </div>
        </article>
      `;
    }

    // Rich Site Preview or Clean Bookmark Card (never auto-fetch/embed private, sensitive, or tokenized URLs!)
    const b = badgeForVault(it);
    const pv = (!it.isPrivateLocal && !isFile) ? (localLinkPreviews[it.url] || it.preview || null) : null;
    const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    const canOnDemandFetch = Boolean(isLocalHost && localVaultExtended && !it.isPrivateLocal && !isFile && !pv && isSafeOnDemandPreviewUrl(it.url));

    if (pv && pv.image) {
      return `
        <article class="vg-card vg-link vg-link-rich" data-vid="${it._vid}">
          <a class="vg-stage link-stage" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" style="display:block;text-decoration:none;">
            <img src="${esc(pv.image)}" alt="" loading="lazy" decoding="async" onerror="this.closest('.vg-stage').style.display='none'">
            <span class="vg-corner-tag">${esc(pv.siteName || it.dom)}</span>
            <div class="vg-corner-right">${reactPill}</div>
          </a>
          <div class="vg-link-body">
            ${pv.title ? `<a class="vg-link-title" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${escRedact(pv.title)}</a>` : ''}
            ${pv.summary ? `<div class="vg-link-summary">${escRedact(pv.summary)}</div>` : ''}
            ${it.note ? `<div class="vg-link-quote is-ctx-quote" role="button" tabindex="0" title="Click to read surrounding conversation" data-ctx-quote="${esc(it.note)}" data-ctx-date="${esc(it.date || '')}" data-ctx-who="${esc(it.who || '')}">${colorize(it.note)}</div>` : ''}
          </div>
          <div class="vg-meta">${footHtml}</div>
        </article>
      `;
    }

    return `
      <article class="vg-card vg-link ${it.isPrivateLocal ? 'is-private' : ''}" data-vid="${it._vid}">
        <div class="vg-link-head">
          <div class="vg-link-head-left">
            ${pv && pv.icon ? `<img class="vg-link-icon" src="${esc(pv.icon)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
            <span class="vg-link-dom">${esc(isFile ? it.ftype : (pv?.siteName || it.dom))}</span>
          </div>
          ${it.isPrivateLocal
            ? '<span class="vg-priv-pill">LOCAL ONLY</span>'
            : canOnDemandFetch
              ? `<button type="button" class="vg-fetch-btn" data-act="fetch-preview" title="Fetch safe direct preview">Preview</button>`
              : `<span class="vault-badge ${b.cls}" style="width:auto;padding:2px 6px;">${esc(b.lbl)}</span>`}
        </div>
        <div class="vg-link-body">
          ${pv && pv.title ? `<a class="vg-link-title" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${escRedact(pv.title)}</a>` : ''}
          ${pv && pv.summary ? `<div class="vg-link-summary">${escRedact(pv.summary)}</div>` : ''}
          ${it.note ? `<div class="vg-link-quote is-ctx-quote" role="button" tabindex="0" title="Click to read surrounding conversation" data-ctx-quote="${esc(it.note)}" data-ctx-date="${esc(it.date || '')}" data-ctx-who="${esc(it.who || '')}">${it.isPrivateLocal ? esc(it.note) : colorize(it.note)}</div>` : ''}
          ${isFile
            ? `<div class="vg-title" style="white-space:normal;">${escRedact(it.name)}</div>`
            : `<a class="vg-link-url" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 74))}${it.url.length > 84 ? '…' : ''}</a>`}
        </div>
        <div class="vg-meta">${footHtml}</div>
      </article>
    `;
  }

  function renderVaultList() {
    if (!vaultData) return;
    clearGalleryStls();
    galleryMasonryRO.disconnect();
    const q = vaultQuery.trim().toLowerCase();
    let list = vaultAllItems.filter(it => {
      if (vaultCat === 'private') {
        if (!it.isPrivateLocal) return false;
      } else {
        // Keep privacy-excluded records strictly isolated inside Private (Local Only)
        if (it.isPrivateLocal) return false;
        if (vaultCat === 'archive') {
          if (!it.isArchive) return false;
        } else if (vaultCat === 'unavail') {
          if (!(it.unavailable || (it.kind === 'file' && unavailableKeys.has(vaultFileKey(it))))) return false;
        } else if (vaultCat !== 'all' && it.cat !== vaultCat) {
          return false;
        }
      }
      if (vaultWho !== 'all' && it.who !== vaultWho) return false;
      if (vaultMonth === 'older') {
        if (!it.isArchive) return false;
      } else if (vaultMonth !== 'all') {
        const im = it.month || (it.date || '').slice(0, 7);
        if (vaultMonth.length === 4 ? !im.startsWith(vaultMonth) : im !== vaultMonth) return false;
      }
      if (vaultDom && it.dom !== vaultDom) return false;
      if (q) {
        const pvQ = (!it.isPrivateLocal && it.kind !== 'file') ? (localLinkPreviews[it.url] || it.preview || null) : null;
        const hay = `${it.name || ''} ${it.url || ''} ${it.dom || ''} ${it.note || ''} ${pvQ?.title || ''} ${pvQ?.summary || ''} ${pvQ?.siteName || ''} ${it.ftype || ''} ${it.mtype || ''} ${it.ext || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const isItemUnavail = x => (x.unavailable || (x.kind === 'file' && unavailableKeys.has(vaultFileKey(x)))) ? 1 : 0;
    const unavailCmp = (a, b) => (vaultCat === 'unavail' ? 0 : (isItemUnavail(a) - isItemUnavail(b)));

    if (vaultSort === 'top') {
      list.sort((a, b) =>
        unavailCmp(a, b)
        || ((b.reacts * 3 + b.replies * 2 + (b.kind === 'file' ? 2 : 0)) - (a.reacts * 3 + a.replies * 2 + (a.kind === 'file' ? 2 : 0)))
        || b.date.localeCompare(a.date)
      );
    } else if (vaultSort === 'newest') {
      list.sort((a, b) => unavailCmp(a, b) || b.date.localeCompare(a.date));
    } else {
      list.sort((a, b) => unavailCmp(a, b) || a.date.localeCompare(b.date));
    }

    vaultFilteredItems = list;
    vaultMatchEl.textContent = fmtNum(list.length);
    vaultListEl.className = vaultViewMode === 'gallery' ? 'vault-gallery' : 'vault-list';

    if (!list.length) {
      vaultListEl.innerHTML = '<div class="vault-empty">No items match this filter.</div>';
      return;
    }

    const slice = list.slice(0, vaultLimit);
    const moreHtml = list.length > vaultLimit ? `
      <div class="vault-more-wrap">
        <button type="button" class="xp-btn" id="vault-load-more">Show more (${fmtNum(list.length - vaultLimit)} remaining)</button>
      </div>
    ` : '';

    const privBannerHtml = vaultCat === 'private' ? `
      <div class="vault-priv-banner">
        <span><strong>Localhost Only (127.0.0.1) — Private Archive:</strong> Excluded from deployable files. Links are rendered as static text only and are never auto-fetched or embedded.</span>
        <span class="vg-priv-pill">${fmtNum(list.length)} PRIVATE RECORDS</span>
      </div>
    ` : '';

    if (vaultViewMode === 'gallery') {
      vaultListEl.innerHTML = privBannerHtml + slice.map(renderGalleryCard).join('') + moreHtml;

      // Observe every child for tight row-span masonry (zero vertical holes beside tall cards, preserving readable order!)
      for (const child of vaultListEl.children) {
        galleryMasonryRO.observe(child);
        syncMasonrySpan(child);
      }

      // Wire direct inline playback & lightbox triggers right on the gallery cards!
      vaultListEl.querySelectorAll('.vg-card').forEach(card => {
        const it = vaultAllItems.find(x => x._vid === Number(card.dataset.vid));
        if (!it) return;

        // Inline Video play right on card thumbnail (mounts <video> on click to avoid GPU layer blowout!)
        const vidStage = card.querySelector('[data-act="play-video"]');
        if (vidStage && card.dataset.videoUrl) {
          vidStage.addEventListener('click', e => {
            if (e.target.closest('[data-act="modal"]')) return;
            const url = card.dataset.videoUrl;
            const expBtn = vidStage.querySelector('[data-act="modal"]');
            vidStage.innerHTML = `<video class="live-playing" controls autoplay playsinline src="${esc(url)}"></video>`;
            if (expBtn) {
              const wrap = document.createElement('div');
              wrap.className = 'vg-corner-right';
              wrap.appendChild(expBtn);
              vidStage.appendChild(wrap);
            }
            const video = vidStage.querySelector('video');
            if (!video) return;
            pauseOtherMedia(video);
            video.play().catch(() => {});
            card.classList.add('is-playing');
            video.addEventListener('pause', () => card.classList.remove('is-playing'));
            video.addEventListener('play', () => { pauseOtherMedia(video); card.classList.add('is-playing'); });
          }, { once: true });
        }

        // Inline Audio / Voice WMP9 card playback
        const audioEl = card.querySelector('audio.vg-wmp-audio');
        const visEl = card.querySelector('[data-act="toggle-audio"]');
        if (audioEl) {
          audioEl.addEventListener('play', () => { pauseOtherMedia(audioEl); card.classList.add('is-playing'); });
          audioEl.addEventListener('pause', () => card.classList.remove('is-playing'));
          audioEl.addEventListener('ended', () => card.classList.remove('is-playing'));
          if (visEl) {
            visEl.addEventListener('click', () => {
              if (audioEl.paused) audioEl.play().catch(() => {});
              else audioEl.pause();
            });
          }
        }

        // Inline YouTube thumbnail -> live iframe swap
        const ytStage = card.querySelector('[data-act="play-yt"]');
        if (ytStage) {
          ytStage.addEventListener('click', e => {
            if (e.target.closest('a')) return;
            pauseOtherMedia(null);
            const id = card.dataset.ytId;
            ytStage.innerHTML = `<iframe src="https://www.youtube.com/embed/${esc(id)}?autoplay=1&rel=0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen title="YouTube"></iframe>`;
            card.classList.add('is-playing');
          }, { once: true });
        }

        // Live Interactive 3D STL directly on the card!
        if (card.dataset.stlUrl) {
          const cv = card.querySelector('.vg-stl-cv');
          const wireBtn = card.querySelector('.vg-stl-wire');
          const dimEl = card.querySelector('.vg-stl-dim');
          if (cv) {
            const clean = mountStlViewer(cv, card.dataset.stlUrl, null, dimEl, { wireBtn, allowWheel: false });
            stlCleanups.add(clean);
          }
        }

        // Safe on-demand direct link preview (never auto-fetched, never available on private/tokenized URLs)
        const fetchBtn = card.querySelector('[data-act="fetch-preview"]');
        if (fetchBtn && !it.isPrivateLocal && isSafeOnDemandPreviewUrl(it.url)) {
          fetchBtn.addEventListener('click', async e => {
            e.stopPropagation();
            fetchBtn.disabled = true;
            fetchBtn.textContent = 'Loading…';
            try {
              const res = await fetch(`/api/local-link-preview?url=${encodeURIComponent(it.url)}`);
              const data = await res.json();
              if (data && !data.error && !data.blocked && (data.title || data.summary || data.image)) {
                localLinkPreviews[it.url] = data;
                const tmp = document.createElement('div');
                tmp.innerHTML = renderGalleryCard(it).trim();
                const freshCard = tmp.firstElementChild;
                if (freshCard) {
                  galleryMasonryRO.unobserve(card);
                  card.replaceWith(freshCard);
                  galleryMasonryRO.observe(freshCard);
                  syncMasonrySpan(freshCard);
                }
              } else {
                fetchBtn.textContent = data?.blocked ? 'Blocked' : 'No preview';
              }
            } catch {
              fetchBtn.textContent = 'Unavailable';
            }
          });
        }

        // Wide XP Lightbox modal trigger (Images, GIFs, PDFs, Expand buttons, Unavailable details)
        card.querySelectorAll('[data-act="modal"]').forEach(btn => {
          btn.addEventListener('click', e => {
            e.stopPropagation();
            openVaultModal(it, vaultFilteredItems);
          });
        });
        if (card.classList.contains('is-unavail')) {
          card.classList.add('is-clickable');
          card.addEventListener('click', () => openVaultModal(it, vaultFilteredItems));
        }
      });
    } else {
      // Compact List mode
      vaultListEl.innerHTML = privBannerHtml + slice.map(it => {
        const b = badgeForVault(it);
        const isFile = it.kind === 'file';
        const isMedia = it.kind === 'media';
        const spec = getPreviewSpec(it);
        const isUnavail = spec?.mode === 'unavailable';
        const isPrev = Boolean(spec);
        const playLbl = !spec || isUnavail ? ''
          : spec.mode === 'audio' ? '▶ Play'
          : spec.mode === 'video' ? '▶ Play'
          : spec.mode === 'pdf' ? 'Read PDF'
          : spec.mode === 'stl' ? '3D View'
          : spec.mode === 'gif' ? 'View GIF'
          : spec.mode === 'image' ? 'View'
          : '';

        let leftHtml;
        if (spec && spec.thumb && isFile && spec.mode === 'pdf') {
          leftHtml = `<div class="vault-left-col"><div class="vault-pdf-thumb"><img src="${esc(spec.thumb)}" alt="" loading="lazy"><span class="vault-pdf-tag">PDF</span></div></div>`;
        } else if (spec && spec.thumb && (isMedia || spec.mode === 'image')) {
          const tagTxt = isMedia ? (it.mtype === 'GIF' ? 'GIF' : it.ext) : 'PNG';
          leftHtml = `<div class="vault-left-col"><div class="vault-media-thumb"><img src="${esc(spec.thumb)}" alt="" loading="lazy" decoding="async"><span class="vault-media-tag">${esc(tagTxt)}</span></div></div>`;
        } else {
          leftHtml = `<div class="vault-left-col"><span class="vault-badge ${b.cls}">${esc(b.lbl)}</span></div>`;
        }

        const extraBadges = `${it.dupCount > 1 ? `<span class="vault-dup-chip">×${it.dupCount}</span>` : ''}${it.isArchive ? `<span class="vault-arch-chip">PRE-${WRAP_YEAR}</span>` : ''}${isUnavail ? '<span class="vault-unavail-chip">Unavailable locally</span>' : ''}`;
        let titleHtml;
        if (isFile) {
          titleHtml = `<div class="vault-filename">${colorize(it.name)}${playLbl ? `<span class="vault-play-chip">${playLbl}</span>` : ''}${extraBadges}</div>`;
        } else if (isMedia) {
          const mTitle = it.mtype === 'VIDEO' ? `Video (${it.ext})` : it.mtype === 'GIF' ? 'Animated GIF' : `Image (${it.ext})`;
          titleHtml = `<div class="vault-filename">${esc(mTitle)}${playLbl ? `<span class="vault-play-chip">${playLbl}</span>` : ''}${extraBadges}</div>`;
        } else {
          titleHtml = `<a class="vault-link" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 88))}${it.url.length > 98 ? '…' : ''}</a>${extraBadges}`;
        }

        const subMeta = isFile
          ? `${esc(it.ftype)} · ${fmtBytes(it.bytes)} · ${isUnavail ? 'not downloaded on local disk' : isPrev ? 'click to open' : 'local archive only'}`
          : isMedia
            ? `${esc(it.mtype)}${it.bytes ? ` · ${fmtBytes(it.bytes)}` : ''} · ${isUnavail ? 'not downloaded on local disk' : `local media${it.dupCount > 1 ? ` · ${it.dupCount} copies merged` : ''}`}`
            : `${esc(it.dom)}`;

        return `
          <div class="vault-row ${isFile ? 'is-file' : ''} ${isUnavail ? 'is-unavail' : ''} ${isPrev && it.kind !== 'link' ? 'is-previewable' : ''}" data-vid="${it._vid}">
            ${leftHtml}
            <div class="vault-main">
              ${titleHtml}
              ${it.note ? `<div class="vault-note">${colorize(it.note)}</div>` : ''}
              <div class="vault-submeta">${subMeta}</div>
            </div>
            <div class="vault-right">
              <div class="vault-dt-who">
                <span>${esc(it.date)}</span>
                <span class="p-tile-who m-${memberCssKey(it.who)}">${esc(it.who)}</span>
              </div>
              <div class="vault-pills">
                ${it.reacts ? `<span class="vault-pill">❤️ ${it.reacts}</span>` : ''}
                ${it.replies ? `<span class="vault-pill rep">💬 ${it.replies}</span>` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('') + moreHtml;

      vaultListEl.querySelectorAll('.vault-row.is-previewable').forEach(row => {
        row.addEventListener('click', () => {
          const it = vaultAllItems.find(x => x._vid === Number(row.dataset.vid));
          if (it) openVaultModal(it, vaultFilteredItems);
        });
      });
    }

    const moreBtn = document.getElementById('vault-load-more');
    if (moreBtn) {
      moreBtn.addEventListener('click', () => {
        vaultLimit += 80;
        renderVaultList();
      });
    }
  }

  let vaultLoadPromise = null;
  let vaultRendered = false;

  function ensureVaultRendered() {
    if (!vaultRendered && vaultData) {
      vaultRendered = true;
      renderVaultSidebar();
      renderVaultList();
    }
  }

  async function ensureVaultLoaded() {
    if (vaultData) return;
    if (vaultLoadPromise) return vaultLoadPromise;
    vaultLoadPromise = (async () => {
      try {
        const isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
        const [vd, manifest, extData, linkPreviews] = await Promise.all([
          fetch('data/vault-data.json', { cache: 'no-store' }).then(r => r.json()),
          isLocal ? fetch('/api/local-vault-manifest', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})) : Promise.resolve({}),
          isLocal ? fetch('/api/local-vault-extended', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null),
          isLocal ? fetch('/api/local-link-previews', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})) : Promise.resolve({}),
        ]);
        if (sig.aborted) return;
        vaultData = vd;
        localVaultManifest = manifest || {};
        localVaultExtended = extData || null;
        localLinkPreviews = linkPreviews || {};
        unavailableKeys = new Set((extData && extData.unavailableVaultKeys) || []);
        const combined = [
          ...(vaultData.files || []),
          ...((extData && extData.extraFiles) || []),
          ...(vaultData.links || []),
          ...((extData && extData.extraLinks) || []),
          ...((extData && extData.extraMedia) || []),
          ...((extData && extData.unavailableMedia) || []),
          ...((extData && extData.privateLocalItems) || []),
        ];
        vaultAllItems = combined.map((it, i) => ({ ...it, _vid: i + 1 }));

        const totalFmt = fmtNum(vaultAllItems.length);
        const tbVault = document.querySelector('.xp-tb-pill[data-view="vault"]');
        const titleVault = document.getElementById('tb-vault-count');
        if (tbVault) tbVault.textContent = `03 Vault (${totalFmt})`;
        if (titleVault) {
          titleVault.textContent = extData ? `${totalFmt} vault items` : `${totalFmt} links & files`;
        }
        vaultSearchEl.placeholder = extData
          ? `Search ${totalFmt} links, PDFs, audio, videos, GIFs, images, or notes...`
          : `Search ${totalFmt} links, PDFs, audio demos, domains, or chat notes...`;

        if (activeView === 'vault') {
          vaultRendered = true;
          renderVaultSidebar();
          renderVaultList();
        }
        syncLandmarkTimelineUI();
      } catch (err) {
        if (!sig.aborted && vaultListEl) {
          vaultListEl.innerHTML = `<div class="vault-empty">Could not load vault data: ${esc(err.message)}</div>`;
        }
      }
    })();
    return vaultLoadPromise;
  }

  vaultSearchEl.addEventListener('input', () => { stopVaultAutoScroll(); vaultQuery = vaultSearchEl.value; vaultLimit = 60; if (vaultWrapEl) vaultWrapEl.scrollTop = 0; renderVaultList(); });
  vaultSortEl.addEventListener('change', () => { stopVaultAutoScroll(); vaultSort = vaultSortEl.value; vaultLimit = 60; if (vaultWrapEl) vaultWrapEl.scrollTop = 0; renderVaultList(); });
  vaultClearDomBtn.addEventListener('click', () => { stopVaultAutoScroll(); vaultDom = ''; if (vaultWrapEl) vaultWrapEl.scrollTop = 0; renderVaultSidebar(); renderVaultList(); });
  document.querySelectorAll('#vault-view-toggle button').forEach(btn => {
    btn.addEventListener('click', () => {
      stopVaultAutoScroll();
      vaultViewMode = btn.dataset.mode;
      document.querySelectorAll('#vault-view-toggle button').forEach(b => b.classList.toggle('on', b === btn));
      if (vaultWrapEl) vaultWrapEl.scrollTop = 0;
      renderVaultList();
    });
  });
  document.querySelectorAll('#vault-who button').forEach(btn => {
    btn.addEventListener('click', () => {
      stopVaultAutoScroll();
      vaultWho = btn.dataset.who;
      document.querySelectorAll('#vault-who button').forEach(b => b.classList.toggle('on', b === btn));
      vaultLimit = 60;
      if (vaultWrapEl) vaultWrapEl.scrollTop = 0;
      renderVaultList();
    });
  });

  // ── Interactive XP Explorer Address Bar Instant Archive Search (/) ──
  const addrSearchEl = document.getElementById('xp-addr-search');
  const addrKbdEl = document.getElementById('xp-addr-kbd');
  const addrResultsEl = document.getElementById('xp-addr-results');
  let addrSearchOpen = false;
  let addrMatches = [];
  let addrSelIdx = 0;

  function buildAddressMatches(rawQ) {
    const q = String(rawQ || '').trim().toLowerCase();
    const out = [];
    if (!q) {
      // Quick jump defaults when empty: months/cities + top highlights
      landmarks.slice(0, 4).forEach((lm, idx) => {
        if (!lm.title) return;
        out.push({
          kind: 'Map',
          title: `${lm.monthLabel || MONTHS[idx]} — ${lm.title}`,
          sub: lm.city || '',
          run: () => { switchView('map'); jumpToLandmark(idx); },
        });
      });
      peakMoments.slice(0, 3).forEach((pm, idx) => {
        out.push({
          kind: 'AIM',
          title: pm.title,
          sub: pm.date || '',
          run: () => { switchView('aim'); renderAimLog(idx); },
        });
      });
      return out.slice(0, 8);
    }

    // 1. Months & Cities (landmarks + worldCities)
    landmarks.forEach((lm, idx) => {
      const hay = `${lm.monthLabel || ''} ${FULL_MONTHS[idx] || ''} ${lm.title || ''} ${lm.city || ''} ${lm.summary || ''} ${lm.quote || ''}`.toLowerCase();
      if (hay.includes(q)) {
        out.push({
          kind: 'Map',
          title: `${lm.monthLabel || FULL_MONTHS[idx]} — ${lm.title || lm.city || ''}`,
          sub: lm.city || lm.date || '',
          run: () => { switchView('map'); jumpToLandmark(idx); },
        });
      }
    });
    (data.worldCities || []).forEach(c => {
      if (out.length >= 12) return;
      if (String(c.name || '').toLowerCase().includes(q) && !out.some(x => x.kind === 'Map' && x.sub === c.name)) {
        out.push({
          kind: 'City',
          title: c.name,
          sub: `${c.count || 0} mapped photos`,
          run: () => {
            switchView('map');
            mapTimeScope = 'ytd';
            document.querySelectorAll('#time-scope-pills button').forEach(b => {
              const isOn = b.dataset.scope === 'ytd';
              b.classList.toggle('on', isOn);
              b.setAttribute('aria-pressed', String(isOn));
            });
            setDay(daily.length - 1, false);
            setTargetCamera({ lon: c.lon, lat: c.lat, zoom: 7.2 });
          },
        });
      }
    });

    // 2. Highlights
    peakMoments.forEach((pm, idx) => {
      const linesTxt = (pm.lines || []).map(l => `${l.who} ${l.text}`).join(' ');
      if (`${pm.title} ${pm.tab} ${pm.date} ${linesTxt}`.toLowerCase().includes(q)) {
        out.push({
          kind: 'AIM',
          title: pm.title,
          sub: `${pm.date || ''} · ${pm.stat || ''}`,
          run: () => { switchView('aim'); renderAimLog(idx); },
        });
      }
    });

    // 3. Principles
    principles.forEach((pr, idx) => {
      const citesTxt = (pr.citations || []).map(c => `${c.who} ${c.quote}`).join(' ');
      if (`${pr.rule} ${pr.detail} ${citesTxt}`.toLowerCase().includes(q)) {
        out.push({
          kind: 'Rule',
          title: `${pr.num} · ${pr.rule}`,
          sub: pr.detail || '',
          run: () => { switchView('principles'); },
        });
      }
    });

    // 4. Vault links & files
    let vaultHits = 0;
    for (const it of vaultAllItems) {
      if (it.isPrivateLocal || vaultHits >= 4) continue;
      const pv = localLinkPreviews[it.url] || it.preview || null;
      const hay = `${it.name || ''} ${it.dom || ''} ${it.note || ''} ${pv?.title || ''} ${pv?.siteName || ''} ${pv?.summary || ''}`.toLowerCase();
      if (hay.includes(q)) {
        vaultHits++;
        out.push({
          kind: 'Vault',
          title: pv?.title || it.name || it.dom || it.url,
          sub: `${pv?.siteName || it.dom || it.ftype || ''} · ${it.date || ''}`,
          run: () => {
            vaultQuery = rawQ.trim();
            if (vaultSearchEl) vaultSearchEl.value = vaultQuery;
            vaultCat = 'all';
            vaultDom = '';
            switchView('vault');
            void ensureVaultLoaded().then(() => {
              if (sig.aborted) return;
              vaultRendered = true;
              renderVaultSidebar();
              renderVaultList();
            });
          },
        });
      }
    }

    // 5. Photos
    let photoHits = 0;
    for (let i = 0; i < photos.length; i++) {
      if (photoHits >= 4) break;
      const ph = photos[i];
      if (`${ph.city || ''} ${ph.caption || ''} ${ph.who || ''} ${ph.date || ''}`.toLowerCase().includes(q)) {
        photoHits++;
        out.push({
          kind: 'Photo',
          title: ph.caption || ph.city || `Photo · ${ph.date}`,
          sub: `${ph.who || ''} · ${ph.date || ''}${ph.city ? ' · ' + ph.city : ''}`,
          run: () => openViewer(i),
        });
      }
    }

    return out.slice(0, 10);
  }

  function renderAddressResults() {
    if (!addrResultsEl || !addrSearchEl) return;
    addrMatches = buildAddressMatches(addrSearchEl.value);
    addrSelIdx = Math.max(0, Math.min(addrSelIdx, Math.max(0, addrMatches.length - 1)));
    if (!addrMatches.length) {
      addrResultsEl.innerHTML = `<div class="xp-addr-empty">No matches for "${esc(addrSearchEl.value.trim())}"</div>`;
      addrResultsEl.hidden = false;
      return;
    }
    addrResultsEl.innerHTML = addrMatches.map((m, i) => `
      <button type="button" class="xp-addr-res${i === addrSelIdx ? ' on' : ''}" data-ri="${i}" role="option" aria-selected="${i === addrSelIdx}">
        <span class="xp-addr-tag k-${m.kind.toLowerCase()}">${esc(m.kind)}</span>
        <span class="xp-addr-res-txt">
          <strong>${esc(m.title)}</strong>
          ${m.sub ? `<small>${esc(m.sub)}</small>` : ''}
        </span>
      </button>
    `).join('');
    addrResultsEl.hidden = false;
  }

  function openAddressSearch() {
    if (!addrSearchEl || !addrEl) return;
    addrSearchOpen = true;
    addrEl.hidden = true;
    if (addrKbdEl) addrKbdEl.hidden = true;
    addrSearchEl.hidden = false;
    addrSearchEl.value = '';
    addrSelIdx = 0;
    addrSearchEl.focus();
    renderAddressResults();
  }

  function closeAddressSearch() {
    if (!addrSearchOpen) return;
    addrSearchOpen = false;
    if (addrSearchEl) addrSearchEl.hidden = true;
    if (addrResultsEl) addrResultsEl.hidden = true;
    if (addrEl) addrEl.hidden = false;
    if (addrKbdEl) addrKbdEl.hidden = false;
  }
  openAddressSearchFn = openAddressSearch;

  on(addrEl, 'click', openAddressSearch);
  on(addrSearchEl, 'input', () => { addrSelIdx = 0; renderAddressResults(); });
  on(addrSearchEl, 'keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAddressSearch();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (addrMatches.length) { addrSelIdx = (addrSelIdx + 1) % addrMatches.length; renderAddressResults(); }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (addrMatches.length) { addrSelIdx = (addrSelIdx - 1 + addrMatches.length) % addrMatches.length; renderAddressResults(); }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = addrMatches[addrSelIdx];
      closeAddressSearch();
      if (pick) pick.run();
    }
  });
  on(addrResultsEl, 'pointerdown', (e) => {
    const btn = e.target.closest('.xp-addr-res[data-ri]');
    if (!btn) return;
    e.preventDefault();
    const pick = addrMatches[Number(btn.dataset.ri)];
    closeAddressSearch();
    if (pick) pick.run();
  });
  on(document, 'pointerdown', (e) => {
    if (addrSearchOpen && !e.target.closest('#xp-address-bar')) {
      closeAddressSearch();
    }
  });

  // Clickable Quote → Instant Message Context Popup (real surrounding messages + earlier/later pagination)
  const qctxModal = document.getElementById('quote-context-modal');
  const qctxTitleEl = document.getElementById('qctx-title');
  const qctxMetaEl = document.getElementById('qctx-meta');
  const qctxRangeEl = document.getElementById('qctx-range');
  const qctxScrollEl = document.getElementById('qctx-scroll');
  const qctxLinesEl = document.getElementById('qctx-lines');
  const qctxEarlierWrap = document.getElementById('qctx-earlier-wrap');
  const qctxLaterWrap = document.getElementById('qctx-later-wrap');
  const qctxEarlierBtn = document.getElementById('qctx-load-earlier');
  const qctxLaterBtn = document.getElementById('qctx-load-later');
  const qctxJumpMapBtn = document.getElementById('qctx-jump-map');
  const qctxOpenLinkEl = document.getElementById('qctx-open-link');
  const qctxNextMatchBtn = document.getElementById('qctx-next-match');
  const qctxStatusEl = document.getElementById('qctx-status');
  const qctxCloseBtn = document.getElementById('qctx-close');
  const qctxOkBtn = document.getElementById('qctx-ok');

  let qctxState = {
    lines: [],
    matchIndex: -1,
    startIndex: 0,
    endIndex: 0,
    total: 0,
    hasEarlier: false,
    hasLater: false,
    anchorDate: '',
    altMatches: [],
    matchOffset: 0,
    lastQuery: null,
    loading: false,
    reqSeq: 0,
  };

  function closeQuoteContext() {
    if (qctxModal) qctxModal.hidden = true;
    qctxState.reqSeq += 1;
    qctxState.loading = false;
  }

  function formatQctxDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
    const d = new Date(`${iso}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }

  function timeToMin(hhmm) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  function isSelfSender(who) {
    const w = String(who || '').trim();
    if (!w) return false;
    if (w.toLowerCase() === 'you') return true;
    const hasYouMember = MEMBER_IDS.some(id => String(id).toLowerCase() === 'you');
    return !hasYouMember && MEMBER_IDS.length > 0 && w === MEMBER_IDS[0];
  }

  function formatQctxBubbleText(raw) {
    const safe = escRedact(String(raw || '').trim());
    return safe.replace(/https?:\/\/[^\s<>"']+/gi, (u) => {
      const clean = u.replace(/[.,!?;:)\]]+$/, '');
      const trail = u.slice(clean.length);
      return `<a class="qctx-link" href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>${trail}`;
    });
  }

  function renderQctxLines({ scrollToMatch = false, preserveFromBottom = false } = {}) {
    if (!qctxLinesEl) return;
    const prevHeight = qctxScrollEl ? qctxScrollEl.scrollHeight : 0;
    const prevTop = qctxScrollEl ? qctxScrollEl.scrollTop : 0;

    const lines = qctxState.lines;
    const isGroup = MEMBER_IDS.length > 2;
    let lastDate = '';
    let lastMin = null;
    const parts = [];

    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const prev = i > 0 ? lines[i - 1] : null;
      const next = i < lines.length - 1 ? lines[i + 1] : null;
      const curMin = timeToMin(ln.time);
      const dateChanged = Boolean(ln.date && ln.date !== lastDate);
      const timeGap = !dateChanged && curMin !== null && lastMin !== null && (curMin - lastMin) >= 20;

      if (dateChanged) {
        lastDate = ln.date;
        const lbl = ln.time ? `${formatQctxDate(ln.date)} · ${ln.time}` : formatQctxDate(ln.date);
        parts.push(`<div class="qctx-date-div">${esc(lbl)}</div>`);
      } else if (timeGap) {
        parts.push(`<div class="qctx-time-div">${esc(ln.time)}</div>`);
      }
      if (curMin !== null) lastMin = curMin;

      const me = isSelfSender(ln.who);
      const prevSame = Boolean(
        prev && !dateChanged && !timeGap &&
        prev.who === ln.who && prev.date === ln.date
      );
      const nextMin = next ? timeToMin(next.time) : null;
      const nextGap = Boolean(next && (
        (next.date && next.date !== ln.date) ||
        (curMin !== null && nextMin !== null && (nextMin - curMin) >= 20)
      ));
      const nextSame = Boolean(next && !nextGap && next.who === ln.who);

      const showSender = !me && !prevSame && (isGroup || Boolean(ln.who));
      const rx = ln.reactLabel
        ? `<span class="qctx-rx">${esc(ln.reactLabel)}</span>`
        : (ln.reacts > 0 ? `<span class="qctx-rx">❤️ ${ln.reacts}</span>` : '');
      const whoCls = ln.who ? `c-${memberCssKey(ln.who)}` : '';
      const rowClasses = [
        'qctx-line',
        me ? 'is-me' : 'is-them',
        prevSame ? 'cont-prev' : 'grp-start',
        nextSame ? 'cont-next' : 'grp-end',
        ln.isMatch ? 'is-match' : '',
        rx ? 'has-rx' : '',
      ].filter(Boolean).join(' ');

      parts.push(`<div class="${rowClasses}" data-idx="${ln.index}">${showSender ? `<div class="qctx-sender ${whoCls}">${esc(ln.who)}</div>` : ''}<div class="qctx-bubble-row"><div class="qctx-bubble" title="${esc(`${ln.who || ''} · ${ln.date || ''} ${ln.time || ''}`.trim())}">${ln.isMatch ? '<span class="qctx-match-tag">Quoted</span>' : ''}<span class="qctx-text">${formatQctxBubbleText(ln.text)}</span>${rx}</div></div></div>`);
    }
    qctxLinesEl.innerHTML = parts.join('');
    if (qctxEarlierWrap) qctxEarlierWrap.hidden = !qctxState.hasEarlier;
    if (qctxLaterWrap) qctxLaterWrap.hidden = !qctxState.hasLater;
    if (qctxRangeEl && qctxState.total > 0) {
      qctxRangeEl.textContent = `Showing ${qctxState.lines.length} of ${fmtNum(qctxState.total)} msgs`;
    }

    if (qctxScrollEl) {
      if (preserveFromBottom) {
        const delta = qctxScrollEl.scrollHeight - prevHeight;
        qctxScrollEl.scrollTop = prevTop + delta;
      } else if (scrollToMatch) {
        requestAnimationFrame(() => {
          const matchEl = qctxLinesEl.querySelector('.qctx-line.is-match');
          if (matchEl) {
            matchEl.scrollIntoView({ block: 'center', behavior: 'instant' });
          } else {
            qctxScrollEl.scrollTop = 0;
          }
        });
      }
    }
  }

  function findPeakMomentFallback(quote, date) {
    const cleanQ = String(quote || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanQ) return null;
    for (const pm of peakMoments) {
      if (!pm || !Array.isArray(pm.lines)) continue;
      const idx = pm.lines.findIndex(l => {
        const nt = String(l.text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        return nt === cleanQ || (cleanQ.length >= 6 && nt.includes(cleanQ));
      });
      if (idx >= 0) {
        return {
          anchorDate: pm.date || date || '',
          anchorTime: pm.lines[idx]?.time || '',
          lines: pm.lines.map((l, i) => ({
            index: i,
            date: pm.date || date || '',
            time: l.time || '',
            who: l.who || '',
            text: l.text || '',
            reacts: 0,
            reactLabel: l.react || '',
            isMatch: i === idx,
          })),
        };
      }
    }
    return null;
  }

  async function openQuoteContext({ quote = '', date = '', month = '', who = '', mode = 'quote', matchOffset = 0, linkUrl = '' } = {}) {
    if (!qctxModal || !qctxLinesEl) return;
    const cleanQ = String(quote || '').trim().replace(/^["“]+|["”]+$/g, '');
    if (!cleanQ && !date) return;

    const seq = ++qctxState.reqSeq;
    qctxState = {
      lines: [],
      matchIndex: -1,
      startIndex: 0,
      endIndex: 0,
      total: 0,
      hasEarlier: false,
      hasLater: false,
      anchorDate: date || '',
      altMatches: [],
      matchOffset: Number(matchOffset) || 0,
      lastQuery: { quote: cleanQ, date, month, who, mode, linkUrl },
      loading: true,
      reqSeq: seq,
    };

    if (qctxTitleEl) qctxTitleEl.textContent = `${CHAT_TITLE} — Chat Context`;
    if (qctxMetaEl) qctxMetaEl.textContent = date ? `${formatQctxDate(date)}${who ? ` · ${who}` : ''}` : (who || 'Conversation log');
    if (qctxRangeEl) qctxRangeEl.textContent = '';
    if (qctxNextMatchBtn) qctxNextMatchBtn.hidden = true;
    if (qctxOpenLinkEl) {
      if (linkUrl && /^https?:\/\//i.test(linkUrl)) {
        qctxOpenLinkEl.href = linkUrl;
        qctxOpenLinkEl.hidden = false;
      } else {
        qctxOpenLinkEl.hidden = true;
      }
    }
    if (qctxStatusEl) qctxStatusEl.textContent = 'Looking up surrounding messages...';
    if (qctxEarlierWrap) qctxEarlierWrap.hidden = true;
    if (qctxLaterWrap) qctxLaterWrap.hidden = true;
    if (qctxJumpMapBtn) qctxJumpMapBtn.hidden = !date;
    qctxLinesEl.innerHTML = `<div class="qctx-empty">Loading surrounding messages...</div>`;
    qctxModal.hidden = false;

    const isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    let resData = null;
    if (isLocal) {
      try {
        const params = new URLSearchParams({ q: cleanQ, before: '14', after: '18', mode });
        if (date) params.set('date', date);
        if (month) params.set('month', month);
        if (who) params.set('who', who);
        if (matchOffset) params.set('matchOffset', String(matchOffset));
        const r = await fetch(`/api/transcript/context?${params.toString()}`, { cache: 'no-store' });
        if (r.ok) resData = await r.json();
      } catch {}
    }
    if (sig.aborted || qctxState.reqSeq !== seq) return;
    qctxState.loading = false;

    if (resData && resData.ok && Array.isArray(resData.lines) && resData.lines.length) {
      qctxState.lines = resData.lines;
      qctxState.matchIndex = resData.matchIndex;
      qctxState.startIndex = resData.startIndex;
      qctxState.endIndex = resData.endIndex;
      qctxState.total = resData.total;
      qctxState.hasEarlier = Boolean(resData.hasEarlier);
      qctxState.hasLater = Boolean(resData.hasLater);
      qctxState.anchorDate = resData.anchorDate || date || '';
      qctxState.altMatches = Array.isArray(resData.altMatches) ? resData.altMatches : [];
      if (qctxTitleEl) {
        const when = qctxState.anchorDate ? ` — ${formatQctxDate(qctxState.anchorDate)}${resData.anchorTime ? ` · ${resData.anchorTime}` : ''}` : '';
        qctxTitleEl.textContent = `${CHAT_TITLE}${when}`;
      }
      if (qctxMetaEl) qctxMetaEl.textContent = mode === 'topic' ? 'Matched conversation moment' : 'Highlighted message in surrounding thread';
      if (qctxNextMatchBtn) {
        const nAlt = qctxState.altMatches.length;
        if (nAlt > 1) {
          const curSlot = ((qctxState.matchOffset % nAlt) + nAlt) % nAlt;
          qctxNextMatchBtn.textContent = `Next moment (${curSlot + 1}/${nAlt}) →`;
          qctxNextMatchBtn.hidden = false;
        } else {
          qctxNextMatchBtn.hidden = true;
        }
      }
      if (qctxStatusEl) qctxStatusEl.textContent = `Message #${fmtNum(resData.matchIndex + 1)} of ${fmtNum(resData.total)}`;
      if (qctxJumpMapBtn) qctxJumpMapBtn.hidden = !qctxState.anchorDate;
      renderQctxLines({ scrollToMatch: true });
      return;
    }

    // Fallback for static web demos or Option A: check peakMoments[]
    const pmHit = findPeakMomentFallback(cleanQ, date);
    if (pmHit) {
      qctxState.lines = pmHit.lines;
      qctxState.total = pmHit.lines.length;
      qctxState.anchorDate = pmHit.anchorDate;
      if (qctxTitleEl) qctxTitleEl.textContent = `${CHAT_TITLE}${pmHit.anchorDate ? ` — ${formatQctxDate(pmHit.anchorDate)}` : ''}`;
      if (qctxMetaEl) qctxMetaEl.textContent = 'From captured AIM highlight burst';
      if (qctxStatusEl) qctxStatusEl.textContent = `${pmHit.lines.length} lines`;
      if (qctxJumpMapBtn) qctxJumpMapBtn.hidden = !pmHit.anchorDate;
      renderQctxLines({ scrollToMatch: true });
      return;
    }

    if (qctxMetaEl) qctxMetaEl.textContent = date ? formatQctxDate(date) : 'Quote excerpt';
    if (qctxStatusEl) qctxStatusEl.textContent = isLocal ? 'Full transcript unavailable for this slot' : 'Full chat log stays local on your Mac';
    qctxLinesEl.innerHTML = `
      <div class="qctx-empty">
        <blockquote>“${colorize(cleanQ)}”</blockquote>
        <div>${who ? `<strong class="c-${memberCssKey(who)}">${esc(who)}</strong>` : ''}${date ? ` · ${esc(formatQctxDate(date))}` : ''}</div>
      </div>
    `;
  }

  async function loadMoreQctx(direction) {
    if (qctxState.loading || qctxState.total <= 0) return;
    const isEarlier = direction === 'earlier';
    if (isEarlier && !qctxState.hasEarlier) return;
    if (!isEarlier && !qctxState.hasLater) return;

    const seq = qctxState.reqSeq;
    qctxState.loading = true;
    const btn = isEarlier ? qctxEarlierBtn : qctxLaterBtn;
    const prevLbl = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Loading...'; }

    try {
      const targetIdx = isEarlier
        ? Math.max(0, qctxState.startIndex - 1)
        : Math.min(qctxState.total - 1, qctxState.endIndex + 1);
      const params = new URLSearchParams({
        index: String(targetIdx),
        before: isEarlier ? '14' : '0',
        after: isEarlier ? '0' : '14',
      });
      const r = await fetch(`/api/transcript/context?${params.toString()}`, { cache: 'no-store' });
      if (r.ok && !sig.aborted && qctxState.reqSeq === seq) {
        const resData = await r.json();
        if (resData?.ok && Array.isArray(resData.lines)) {
          const added = resData.lines.map(l => ({ ...l, isMatch: l.index === qctxState.matchIndex }));
          if (isEarlier) {
            const existing = new Set(qctxState.lines.map(l => l.index));
            const fresh = added.filter(l => !existing.has(l.index));
            qctxState.lines = [...fresh, ...qctxState.lines];
            qctxState.startIndex = Math.min(qctxState.startIndex, resData.startIndex);
            qctxState.hasEarlier = qctxState.startIndex > 0;
            renderQctxLines({ preserveFromBottom: true });
          } else {
            const existing = new Set(qctxState.lines.map(l => l.index));
            const fresh = added.filter(l => !existing.has(l.index));
            qctxState.lines = [...qctxState.lines, ...fresh];
            qctxState.endIndex = Math.max(qctxState.endIndex, resData.endIndex);
            qctxState.hasLater = qctxState.endIndex < qctxState.total - 1;
            renderQctxLines();
          }
        }
      }
    } catch {}
    if (btn) { btn.disabled = false; btn.textContent = prevLbl; }
    qctxState.loading = false;
  }

  on(qctxCloseBtn, 'click', closeQuoteContext);
  on(qctxOkBtn, 'click', closeQuoteContext);
  on(qctxModal, 'click', (e) => { if (e.target === qctxModal) closeQuoteContext(); });
  on(qctxEarlierBtn, 'click', () => loadMoreQctx('earlier'));
  on(qctxLaterBtn, 'click', () => loadMoreQctx('later'));
  on(qctxNextMatchBtn, 'click', () => {
    if (!qctxState.lastQuery || qctxState.altMatches.length <= 1) return;
    openQuoteContext({
      ...qctxState.lastQuery,
      matchOffset: qctxState.matchOffset + 1,
    });
  });
  on(qctxJumpMapBtn, 'click', () => {
    const dt = qctxState.anchorDate;
    closeQuoteContext();
    if (dt) jumpToDateOnMap(dt);
  });

  // Delegated click + keyboard activation for any [data-ctx-quote] or [data-ctx-ref] across Map, Vault & Principles
  function openFromCtxEl(el) {
    if (!el) return;
    if (el.dataset.ctxQuote) {
      openQuoteContext({
        quote: el.dataset.ctxQuote || '',
        date: el.dataset.ctxDate || '',
        month: el.dataset.ctxMonth || '',
        who: el.dataset.ctxWho || '',
        mode: 'quote',
      });
    } else if (el.dataset.ctxRef) {
      openQuoteContext({
        quote: el.dataset.ctxRef || '',
        date: el.dataset.ctxDate || '',
        month: el.dataset.ctxMonth || '',
        who: el.dataset.ctxWho || '',
        mode: el.dataset.ctxMode || 'topic',
      });
    }
  }
  on(document, 'click', (e) => {
    const qEl = e.target instanceof Element ? e.target.closest('[data-ctx-quote], [data-ctx-ref]') : null;
    if (!qEl) return;
    if (e.target.closest('a, button.xp-date-jump')) return;
    e.stopPropagation();
    openFromCtxEl(qEl);
  });
  on(document, 'keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const qEl = e.target instanceof Element ? e.target.closest('[data-ctx-quote], [data-ctx-ref]') : null;
    if (!qEl) return;
    e.preventDefault();
    openFromCtxEl(qEl);
  });

  // Global keyboard shortcuts (1-6 views, / search, ←/→ for viewer / vault modal / map slideshow / principles!)
  on(window, 'keydown', e => {
    if (addrSearchOpen) {
      if (e.key === 'Escape') closeAddressSearch();
      return;
    }
    if (qctxModal && !qctxModal.hidden) {
      if (e.key === 'Escape') closeQuoteContext();
      return;
    }
    if (vaultAutoScrolling && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Escape', ' '].includes(e.key)) {
      stopVaultAutoScroll('Auto-scroll paused.');
      if (e.key === 'Escape') return;
    }
    if (photosHelpModal && !photosHelpModal.hidden) {
      if (e.key === 'Escape') closePhotosHelp();
      return;
    }
    if (!vaultModalEl.hidden) {
      if (e.key === 'Escape') closeVaultModal();
      else if (e.key === 'ArrowLeft') stepVaultModal(-1);
      else if (e.key === 'ArrowRight') stepVaultModal(1);
      return;
    }
    if (!viewerEl.hidden) {
      if (e.key === 'Escape') closeViewer();
      else if (e.key === 'ArrowLeft') stepViewer(-1);
      else if (e.key === 'ArrowRight') stepViewer(1);
      return;
    }
    if (pickerInlineOpen && e.key === 'Escape') {
      closeInlinePicker();
      return;
    }
    if (activeView === 'map' && mapAreaTray && !mapAreaTray.hidden && e.key === 'Escape') {
      closeAreaTray({ keepStack: true });
      return;
    }
    if (activeView === 'map' && lmTimelineOpen && e.key === 'Escape') {
      setLmTimelineOpen(false);
      return;
    }
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      openAddressSearch();
      return;
    }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); navigateBack(); return; }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); navigateForward(); return; }
    if (e.key === '1') switchView('map');
    else if (e.key === '2') switchView('photos');
    else if (e.key === '3') switchView('vault');
    else if (e.key === '4') switchView('aim');
    else if (e.key === '5') switchView('principles');
    else if (e.key === '6') switchView('share');
    else if (e.key === 'ArrowLeft') {
      if (activeView === 'principles') stepAllPrinciples(-1);
      else if (activeView === 'map') jumpToLandmark(activeLmIdx - 1);
      else if (activeView === 'aim') renderAimLog(activeAimIdx - 1);
    } else if (e.key === 'ArrowRight') {
      if (activeView === 'principles') stepAllPrinciples(1);
      else if (activeView === 'map') jumpToLandmark(activeLmIdx + 1);
      else if (activeView === 'aim') renderAimLog(activeAimIdx + 1);
    } else if (activeView === 'map' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomMapBy(1.35); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomMapBy(1 / 1.35); }
      else if (e.key === '0') { e.preventDefault(); stopTour(); closeAreaTray({ keepStack: false }); fitMapToSelectedTime(); }
    }
  });

  onCleanup(() => {
    stopTour();
    if (animHandle) { cancelAnimationFrame(animHandle); animHandle = 0; }
    captureActiveChatState = null;
  });

  // Register live per-chat workspace state snapshotter (plain data only — zero DOM refs)
  captureActiveChatState = () => {
    if (!currentChatKey) return;
    const savedView = pickerInlineOpen
      ? (VIEW_ORDER.includes(lastContentView) ? lastContentView : 'map')
      : (VIEW_ORDER.includes(activeView) ? activeView : 'map');
    saveChatViewState(currentChatKey, {
      view: savedView,
      currentDay,
      mapTimeScope,
      mapFilterWho,
      lmTimelineOpen,
      photoFilterWho,
      photoDensity,
      photosScrollTop: photosScroll ? photosScroll.scrollTop : 0,
      vaultCat,
      vaultWho,
      vaultMonth,
      vaultDom,
      vaultQuery,
      vaultSort,
      vaultViewMode,
      vaultScrollTop: vaultWrapEl ? vaultWrapEl.scrollTop : 0,
      activeAimIdx,
      aimFilterWho,
      prCiteIdx: [...prCiteIdx],
    });
  };

  // Restore this chat tab's own independent workspace state (new/unvisited tabs start on 01 Map)
  if (restored) {
    if (typeof restored.currentDay === 'number' && daily.length) {
      currentDay = Math.max(0, Math.min(daily.length - 1, Math.floor(restored.currentDay)));
      daySlider.value = String(currentDay);
    }
    if (restored.mapTimeScope === 'month' || restored.mapTimeScope === 'ytd') {
      mapTimeScope = restored.mapTimeScope;
      document.querySelectorAll('#time-scope-pills button').forEach(b => {
        const isOn = b.dataset.scope === mapTimeScope;
        b.classList.toggle('on', isOn);
        b.setAttribute('aria-pressed', String(isOn));
      });
    }
    if (restored.mapFilterWho && MEMBER_IDS.includes(restored.mapFilterWho)) {
      mapFilterWho = restored.mapFilterWho;
    }
    if (restored.photoFilterWho && (restored.photoFilterWho === 'all' || MEMBER_IDS.includes(restored.photoFilterWho))) {
      photoFilterWho = restored.photoFilterWho;
      document.querySelectorAll('#photo-who-filters button[data-who]').forEach(b => b.classList.toggle('on', b.dataset.who === photoFilterWho));
    }
    if (['large', 'medium', 'dense'].includes(restored.photoDensity)) {
      photoDensity = restored.photoDensity;
      document.querySelectorAll('#photo-density button').forEach(b => b.classList.toggle('on', b.dataset.dens === photoDensity));
      photosScroll.classList.remove('dens-large', 'dens-medium', 'dens-dense');
      photosScroll.classList.add(`dens-${photoDensity}`);
    }
    if (typeof restored.vaultCat === 'string') vaultCat = restored.vaultCat;
    if (restored.vaultWho && (restored.vaultWho === 'all' || MEMBER_IDS.includes(restored.vaultWho))) {
      vaultWho = restored.vaultWho;
      document.querySelectorAll('#vault-who button').forEach(b => b.classList.toggle('on', b.dataset.who === vaultWho));
    }
    if (typeof restored.vaultMonth === 'string') vaultMonth = restored.vaultMonth;
    if (typeof restored.vaultDom === 'string') vaultDom = restored.vaultDom;
    if (typeof restored.vaultQuery === 'string') {
      vaultQuery = restored.vaultQuery;
      if (vaultSearchEl) vaultSearchEl.value = vaultQuery;
    }
    if (['top', 'newest', 'oldest'].includes(restored.vaultSort)) {
      vaultSort = restored.vaultSort;
      if (vaultSortEl) vaultSortEl.value = vaultSort;
    }
    if (restored.vaultViewMode === 'gallery' || restored.vaultViewMode === 'list') {
      vaultViewMode = restored.vaultViewMode;
      document.querySelectorAll('#vault-view-toggle button').forEach(b => b.classList.toggle('on', b.dataset.mode === vaultViewMode));
    }
    if (restored.aimFilterWho && MEMBER_IDS.includes(restored.aimFilterWho)) {
      aimFilterWho = restored.aimFilterWho;
      renderAimBuddyList();
    }
    if (typeof restored.activeAimIdx === 'number' && peakMoments.length) {
      renderAimLog(restored.activeAimIdx);
    }
    if (Array.isArray(restored.prCiteIdx) && restored.prCiteIdx.length === prCiteIdx.length) {
      for (let i = 0; i < prCiteIdx.length; i++) {
        prCiteIdx[i] = Number(restored.prCiteIdx[i] || 0);
        updatePrincipleCard(i);
      }
    }
  }

  // Initial render (fit cleanly to selected month's actual available geotagged content)
  updateTelemetry();
  if (restored?.lmTimelineOpen) setLmTimelineOpen(true);
  syncMapSize();
  fitMapToSelectedTime({ snap: true });
  drawWave();

  const targetView = (restored && VIEW_ORDER.includes(restored.view))
    ? restored.view
    : (preserveView && VIEW_ORDER.includes(preserveView) ? preserveView : 'map');
  if (targetView !== 'map') {
    switchView(targetView);
    if (targetView === 'photos' && restored?.photosScrollTop) {
      requestAnimationFrame(() => { if (!sig.aborted && photosScroll) photosScroll.scrollTop = restored.photosScrollTop; });
    } else if (targetView === 'vault' && restored?.vaultScrollTop) {
      void ensureVaultLoaded().then(() => {
        if (sig.aborted) return;
        requestAnimationFrame(() => { if (!sig.aborted && vaultWrapEl) vaultWrapEl.scrollTop = restored.vaultScrollTop; });
      });
    }
  }
  void ensureVaultLoaded();
  window.dispatchEvent(new CustomEvent('chatwrap:chat-switched'));
}

boot().catch(err => {
  console.error('chatwrap init failed:', err);
});
