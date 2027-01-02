/* ========================================================================= */
/* CHATWRAP MERLIN COMPANION DRAWER (127.0.0.1 only)                         */
/* Powered by a 3-tier speed engine:                                         */
/*   Tier 0 (0ms-1ms): Parametric OS Surface, CRT Glass, Browser-RAM stats,  */
/*                     photo picker, vault filter, instant navigation.       */
/*   Tier 1 (~1-3s):   Fast Flash Creative Lane (optimistic CSS shadow       */
/*                     patches + dynamically spawned 07+ XP custom tabs).    */
/*   Tier 2 (Deep):    Full tool-using local agent + 5ms atomic apply/Undo.  */
/* ========================================================================= */

import {
  COLOR_FAMILIES,
  CRT_DEFAULT,
  VIBE_PRESETS,
  applyLiveCrt,
  applyOsSurface,
  applyShadowCss,
  bootMerlinEngine,
  getSavedCrt,
  getSavedSurface,
  mountCustomTab,
  removeCustomTab,
  tryInstantMerlinAction,
} from './merlin-engine.js?v=8';

const RESTORE_KEY = 'chatwrap-agent-restore-v1';
const MERLIN_POS_KEY = 'chatwrap-merlin-pos-v1';

const STARTER_CHIPS = [
  'Do you have other principles?',
  'Make the desktop green',
  'Who texted the most?',
  "Swap this month's photo",
];

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function nowTime() {
  const d = new Date();
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h % 12 || 12}:${m}`;
}

function readScreenContext() {
  const activeTab = document.querySelector('.xp-tab.on');
  const view = activeTab?.dataset?.view || 'map';
  const viewLabel = activeTab?.textContent?.replace(/×$/, '').trim() || '01 Map';
  const dateBadge = document.getElementById('map-date-badge')?.textContent?.trim() || '';
  const activeMonth = dateBadge ? dateBadge.slice(0, 7).replace('.', '-') : '';
  const activeDate = dateBadge ? dateBadge.replaceAll('.', '-') : '';
  const addrText = document.getElementById('xp-addr-text')?.textContent || '';
  const titlePart = addrText.split('\\')[0]?.trim() || document.title.replace(/^chatwrap\s*[—-]\s*/i, '').trim() || 'Group Chat';
  const yrMatch = titlePart.match(/\b(20\d{2})\b/);
  const year = yrMatch ? Number(yrMatch[1]) : 2026;
  const chatTitle = titlePart.replace(/\b20\d{2}\b/, '').trim() || titlePart;
  return { view, viewLabel, activeMonth, activeDate, chatTitle, year };
}

function storageKeyForChat(ctx) {
  return `chatwrap-agent-history-v3:${ctx.chatTitle}:${ctx.year}`;
}

function hotSwapStylesheets() {
  const stamp = Date.now();
  document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
    const href = link.getAttribute('href');
    if (!href || href.startsWith('http')) return;
    const clean = href.split('?')[0];
    link.setAttribute('href', `${clean}?hot=${stamp}`);
  });
}

function localAdaptiveAck(message, context) {
  const m = String(message || '').toLowerCase();
  if (/\b(principles?|rules?|tab ?0?5|wall)\b/.test(m)) {
    return /\b(pin|swap|replace|put|add|slot)\b/.test(m)
      ? 'On it. Pinning that onto the Principles wall...'
      : 'Yes! Pulling a few more contenders from the log...';
  }
  if (/\b(add a tab|new tab|make a tab|build a tab|create a tab|custom tab|another tab)\b/.test(m)) {
    return 'On it. Putting a fresh XP tab together...';
  }
  if (/\b(vibe|aesthetic|look like|style like|feel like|matrix|cyberpunk|cybercafe|vaporwave|macintosh|90s|2003|y2k|gameboy|noir)\b/.test(m)) {
    return 'On it. Painting a live preview for you...';
  }
  if (/\b(photos?|pics?|pictures?|images?|shots?)\b/.test(m)) {
    return 'Sure thing. Sorting through the camera roll...';
  }
  if (/\b(highlights?|bursts?|aim|funny|funniest|chaos)\b/.test(m)) {
    return 'Flipping back to the loudest nights...';
  }
  if (/\b(summarize|summary|happened|months?)\b/.test(m)) {
    return context?.activeMonth
      ? `Sure, pulling up ${context.activeMonth} from the log...`
      : 'Sure, pulling that stretch out of the drawer...';
  }
  if (/\b(add|idea|feature|tab|view|missing|build|would you)\b/.test(m)) {
    return 'Good question. Looking at what stands out here...';
  }
  return 'Got it. One sec...';
}

/* ========================================================================= */
/* MARKDOWN + GENERATIVE ```merlin-ui``` PARSER & WIDGET MOUNTING            */
/* ========================================================================= */

function formatInline(raw) {
  let s = String(raw || '').replace(/\[([^\]]+)\]\(file:\/\/[^)]+\)/g, '$1');
  s = esc(s);
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  return s;
}

function formatProseHtml(raw) {
  const lines = String(raw ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push('<div class="agent-sp"></div>');
    } else if (/^###?\s+/.test(trimmed)) {
      out.push(`<div class="agent-h">${formatInline(trimmed.replace(/^#{1,4}\s+/, ''))}</div>`);
    } else if (/^>\s?/.test(trimmed)) {
      out.push(`<div class="agent-quote">${formatInline(trimmed.replace(/^>\s?/, ''))}</div>`);
    } else if (/^[-*•]\s+/.test(trimmed)) {
      out.push(`<div class="agent-li"><span class="agent-li-dot">•</span><span>${formatInline(trimmed.replace(/^[-*•]\s+/, ''))}</span></div>`);
    } else if (/^\d+[.)]\s+/.test(trimmed)) {
      const m = /^(\d+[.)])\s+(.*)$/.exec(trimmed);
      out.push(`<div class="agent-li"><span class="agent-li-num">${esc(m[1])}</span><span>${formatInline(m[2])}</span></div>`);
    } else {
      out.push(`<div class="agent-p">${formatInline(line)}</div>`);
    }
  }
  return out.join('');
}

function parseMerlinContent(rawText) {
  const str = String(rawText || '');
  const widgets = [];
  let pendingWidget = false;

  let cleaned = str.replace(/```merlin-ui\s*([\s\S]*?)```/g, (_, jsonBody) => {
    try {
      const parsed = JSON.parse(jsonBody.trim());
      if (parsed && typeof parsed === 'object' && parsed.type) {
        widgets.push(parsed);
        return '';
      }
    } catch {}
    return '';
  });

  const openIdx = cleaned.indexOf('```merlin-ui');
  if (openIdx !== -1) {
    cleaned = cleaned.slice(0, openIdx);
    pendingWidget = true;
  }

  return { prose: cleaned.trim(), widgets, pendingWidget };
}

function buildWidgetNode(spec, { onSendPrompt, onMood, onAtomicAction, autoMountLive = false }) {
  const card = document.createElement('div');
  card.className = 'mw-card';

  // 1. Live Color / Shade Picker (with color-family presets)
  if (spec.type === 'theme-picker') {
    const state = {
      ...getSavedSurface(),
      active: true,
      mode: 'luna',
      hue: Number.isFinite(Number(spec.hue)) ? Number(spec.hue) : 334,
      sat: Number.isFinite(Number(spec.sat)) ? Number(spec.sat) : 72,
      tint: Number.isFinite(Number(spec.tint)) ? Number(spec.tint) : 20,
    };
    const presets = Array.isArray(spec.presets) && spec.presets.length
      ? spec.presets
      : COLOR_FAMILIES.pink.presets;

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
      <label class="mw-slider-row">
        <span class="mw-lbl">Shade</span>
        <input type="range" class="mw-range mw-hue-track" data-k="hue" min="0" max="360" value="${state.hue}">
      </label>
      <label class="mw-slider-row">
        <span class="mw-lbl">Intensity</span>
        <input type="range" class="mw-range" data-k="sat" min="20" max="95" value="${state.sat}">
      </label>
      <label class="mw-slider-row">
        <span class="mw-lbl">Sky Tint</span>
        <input type="range" class="mw-range" data-k="tint" min="0" max="60" value="${state.tint}">
      </label>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="reset">2001 Blue</button>
        <button type="button" class="mw-btn primary" data-act="apply">Apply Shade</button>
      </div>
    `;

    const previewDot = card.querySelector('.mw-swatch-preview');
    const hueIn = card.querySelector('input[data-k="hue"]');
    const satIn = card.querySelector('input[data-k="sat"]');
    const tintIn = card.querySelector('input[data-k="tint"]');

    let sliderRaf = 0;
    const syncLive = () => {
      state.hue = Number(hueIn.value);
      state.sat = Number(satIn.value);
      state.tint = Number(tintIn.value);
      if (sliderRaf) return;
      sliderRaf = requestAnimationFrame(() => {
        sliderRaf = 0;
        if (previewDot) previewDot.style.background = `hsl(${state.hue},${state.sat}%,50%)`;
        applyOsSurface(state, false);
      });
    };

    [hueIn, satIn, tintIn].forEach(el => el.addEventListener('input', syncLive));
    card.querySelectorAll('.mw-preset').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = presets[Number(btn.dataset.pi)];
        if (!p) return;
        hueIn.value = String(p.hue);
        satIn.value = String(p.sat);
        tintIn.value = String(p.tint);
        syncLive();
      });
    });

    card.querySelector('[data-act="apply"]').addEventListener('click', (e) => {
      applyOsSurface(state, true);
      const b = e.currentTarget;
      b.textContent = 'Applied ✓';
      onMood?.('Locked that shade in.');
      setTimeout(() => { b.textContent = 'Apply Shade'; }, 1500);
    });
    card.querySelector('[data-act="reset"]').addEventListener('click', () => {
      applyOsSurface(null, true);
      applyShadowCss('', true);
      hueIn.value = '218';
      satIn.value = '78';
      tintIn.value = '0';
      if (previewDot) previewDot.style.background = '#0054e3';
      onMood?.('Back to classic 2001 Luna Blue.');
    });
    return card;
  }

  // 2. Full Parametric OS Studio (Vibe Presets + Corners + Font + Wallpaper + Hue)
  if (spec.type === 'os-studio') {
    const state = { ...getSavedSurface(), ...(spec.surface || {}), active: true };
    card.innerHTML = `
      <div class="mw-head"><span class="mw-title">Archive OS Chrome Studio</span></div>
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
      <label class="mw-slider-row">
        <span class="mw-lbl">Hue</span>
        <input type="range" class="mw-range mw-hue-track" data-k="hue" min="0" max="360" value="${state.hue}">
      </label>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="reset">Reset 2001</button>
        <button type="button" class="mw-btn primary" data-act="apply">Apply Chrome</button>
      </div>
    `;
    const hueIn = card.querySelector('input[data-k="hue"]');
    const syncSegs = () => {
      card.querySelectorAll('[data-corners]').forEach(b => b.classList.toggle('on', b.dataset.corners === state.corners));
      card.querySelectorAll('[data-font]').forEach(b => b.classList.toggle('on', b.dataset.font === state.font));
    };
    const push = () => {
      state.active = true;
      applyOsSurface(state, false);
      syncSegs();
    };
    let hueRaf = 0;
    hueIn.addEventListener('input', () => {
      state.hue = Number(hueIn.value);
      if (hueRaf) return;
      hueRaf = requestAnimationFrame(() => { hueRaf = 0; push(); });
    });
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
      onMood?.('Desktop chrome saved.');
      setTimeout(() => { e.currentTarget.textContent = 'Apply Chrome'; }, 1500);
    });
    card.querySelector('[data-act="reset"]').addEventListener('click', () => {
      applyOsSurface(null, true);
      applyShadowCss('', true);
      onMood?.('Reset to classic 2001 XP.');
    });
    return card;
  }

  // 3. Optimistic Shadow CSS Patch (instant live preview of bespoke LLM aesthetics)
  if (spec.type === 'css-patch' && spec.css) {
    if (autoMountLive) applyShadowCss(spec.css, false);
    card.innerHTML = `
      <div class="mw-head">
        <span class="mw-title">${esc(spec.label || 'Live Custom Look')}</span>
        <span class="mw-live-badge">LIVE PREVIEW</span>
      </div>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="discard">Discard</button>
        <button type="button" class="mw-btn primary" data-act="keep">Keep Look</button>
      </div>
    `;
    card.querySelector('[data-act="keep"]').addEventListener('click', (e) => {
      applyShadowCss(spec.css, true);
      e.currentTarget.textContent = 'Kept ✓';
      onMood?.('Locked in that custom look.');
    });
    card.querySelector('[data-act="discard"]').addEventListener('click', () => {
      applyShadowCss('', true);
      onMood?.('Discarded preview, back to your normal desktop.');
    });
    return card;
  }

  // 4. Generative Composable Custom Tab (07+ native XP tab)
  if (spec.type === 'custom-tab' && Array.isArray(spec.blocks)) {
    let viewId = '';
    if (autoMountLive) {
      viewId = mountCustomTab(spec, { activate: true, persist: false }) || '';
    }
    card.innerHTML = `
      <div class="mw-head">
        <span class="mw-title">${esc(spec.title || '07 Custom Tab')}</span>
        <span class="mw-live-badge">NEW TAB</span>
      </div>
      <div class="mw-pr-detail">${esc(spec.subtitle || 'Mounted live in your Explorer toolbar.')}</div>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="close">Close Tab</button>
        <button type="button" class="mw-btn" data-act="open">Open Tab</button>
        <button type="button" class="mw-btn primary" data-act="save">Save Tab</button>
      </div>
    `;
    card.querySelector('[data-act="open"]').addEventListener('click', () => {
      viewId = mountCustomTab(spec, { activate: true, persist: false }) || viewId;
    });
    card.querySelector('[data-act="save"]').addEventListener('click', (e) => {
      viewId = mountCustomTab(spec, { activate: true, persist: true }) || viewId;
      e.currentTarget.textContent = 'Saved ✓';
      onMood?.(`Saved ${spec.title || 'custom tab'} to your toolbar.`);
    });
    card.querySelector('[data-act="close"]').addEventListener('click', () => {
      removeCustomTab(viewId || spec.id || spec.title);
      onMood?.('Closed custom tab.');
    });
    return card;
  }

  // 5. Live CRT Glass Tuner
  if (spec.type === 'crt-tuner') {
    const cur = {
      bloom: Number.isFinite(Number(spec.bloom)) ? Number(spec.bloom) : getSavedCrt().bloom,
      scanlines: Number.isFinite(Number(spec.scanlines)) ? Number(spec.scanlines) : getSavedCrt().scanlines,
      grain: Number.isFinite(Number(spec.grain)) ? Number(spec.grain) : getSavedCrt().grain,
      warp: Number.isFinite(Number(spec.warp)) ? Number(spec.warp) : getSavedCrt().warp,
    };
    card.innerHTML = `
      <div class="mw-head"><span class="mw-title">Monitor Glass Controls</span></div>
      <label class="mw-slider-row"><span class="mw-lbl">Glow</span><input type="range" class="mw-range" data-k="bloom" min="0" max="1.6" step="0.05" value="${cur.bloom}"></label>
      <label class="mw-slider-row"><span class="mw-lbl">Scanlines</span><input type="range" class="mw-range" data-k="scanlines" min="0" max="1" step="0.05" value="${cur.scanlines}"></label>
      <label class="mw-slider-row"><span class="mw-lbl">Grain</span><input type="range" class="mw-range" data-k="grain" min="0" max="1.2" step="0.05" value="${cur.grain}"></label>
      <label class="mw-slider-row"><span class="mw-lbl">Shimmer</span><input type="range" class="mw-range" data-k="warp" min="0" max="1.1" step="0.05" value="${cur.warp}"></label>
      <div class="mw-actions">
        <button type="button" class="mw-btn" data-act="reset">Default</button>
        <button type="button" class="mw-btn primary" data-act="save">Save Glass</button>
      </div>
    `;
    const inputs = [...card.querySelectorAll('input[data-k]')];
    let crtRaf = 0;
    const sync = () => {
      for (const el of inputs) cur[el.dataset.k] = Number(el.value);
      if (crtRaf) return;
      crtRaf = requestAnimationFrame(() => {
        crtRaf = 0;
        applyLiveCrt(cur, false);
      });
    };
    inputs.forEach(el => el.addEventListener('input', sync));
    card.querySelector('[data-act="save"]').addEventListener('click', (e) => {
      applyLiveCrt(cur, true);
      e.currentTarget.textContent = 'Saved ✓';
      onMood?.('Glass tuning saved.');
      setTimeout(() => { e.currentTarget.textContent = 'Save Glass'; }, 1500);
    });
    card.querySelector('[data-act="reset"]').addEventListener('click', () => {
      applyLiveCrt(null, true);
      for (const el of inputs) el.value = String(CRT_DEFAULT[el.dataset.k]);
      onMood?.('Monitor glass reset to default.');
    });
    return card;
  }

  // 6. Interactive Principle Swapper Cards (5ms atomic Pin to Tab 05!)
  if (spec.type === 'principle-cards' && Array.isArray(spec.items)) {
    card.className = 'mw-list';
    spec.items.slice(0, 5).forEach((item, idx) => {
      const el = document.createElement('div');
      el.className = 'mw-pr-item';
      const defaultSlot = String((idx % 5) + 1).padStart(2, '0');
      el.innerHTML = `
        <div class="mw-pr-rule">${esc(item.rule || item.title || '')}</div>
        ${item.detail ? `<div class="mw-pr-detail">${esc(item.detail)}</div>` : ''}
        ${item.quote ? `<div class="mw-pr-quote">"${esc(item.quote)}" <span>(${esc(item.who || '')}${item.date ? `, ${esc(item.date)}` : ''})</span></div>` : ''}
        <div class="mw-pr-foot">
          <select class="mw-slot-sel" aria-label="Target slot">
            ${['01', '02', '03', '04', '05'].map(s => `<option value="${s}"${s === defaultSlot ? ' selected' : ''}>Slot ${s}</option>`).join('')}
          </select>
          <button type="button" class="mw-btn primary mw-pin-btn">Pin to Wall</button>
        </div>
      `;
      el.querySelector('.mw-pin-btn').addEventListener('click', (e) => {
        const slot = Number(el.querySelector('.mw-slot-sel').value);
        onAtomicAction?.({
          action: 'pin-principle',
          slot,
          rule: item.rule || item.title || '',
          detail: item.detail || '',
          quote: item.quote || '',
          who: item.who || '',
          date: item.date || '',
        }, e.currentTarget, 'principles');
      });
      card.appendChild(el);
    });
    return card;
  }

  // 7. Interactive Photo Strip Picker (5ms atomic hero photo swap!)
  if (spec.type === 'photo-picker' && Array.isArray(spec.items)) {
    card.innerHTML = `
      <div class="mw-head"><span class="mw-title">Pick a shot${spec.month ? ` · ${esc(spec.month)}` : ''}</span></div>
      <div class="mw-photo-grid">
        ${spec.items.slice(0, 6).map((ph, i) => `
          <button type="button" class="mw-photo-tile" data-idx="${i}" title="Set as hero photo">
            <img src="${esc(ph.src || '')}" alt="${esc(ph.caption || '')}" loading="lazy" decoding="async">
            <span class="mw-photo-cap">${esc(ph.caption || ph.city || ph.date || 'Use photo')}</span>
          </button>
        `).join('')}
      </div>
    `;
    card.querySelectorAll('.mw-photo-tile').forEach(btn => {
      btn.addEventListener('click', () => {
        const ph = spec.items[Number(btn.dataset.idx)];
        if (!ph) return;
        const mo = spec.month || (ph.date ? ph.date.slice(0, 7) : '');
        onAtomicAction?.({ action: 'swap-month-photo', month: mo, src: ph.src }, btn, 'map');
      });
    });
    return card;
  }

  // 8. Instant Browser-RAM Stat Card (+ 1-click Open as 07 Stats Tab!)
  if (spec.type === 'stat-card' && Array.isArray(spec.bars)) {
    const maxV = Math.max(1, ...spec.bars.map(b => Number(b.value) || 0));
    card.innerHTML = `
      <div class="mw-head"><span class="mw-title">${esc(spec.title || 'Stats')}</span></div>
      <div class="mw-bars">
        ${spec.bars.slice(0, 6).map(b => {
          const pct = Math.max(6, Math.round(((Number(b.value) || 0) / maxV) * 100));
          return `
            <div class="mw-bar-row">
              <span class="mw-bar-who">${esc(b.label)}</span>
              <div class="mw-bar-track"><div class="mw-bar-fill" style="width:${pct}%;background:${esc(b.color || '#0054e3')}"></div></div>
              <span class="mw-bar-num">${esc(Number(b.value || 0).toLocaleString())}</span>
            </div>
          `;
        }).join('')}
      </div>
      ${spec.foot ? `<div class="mw-stat-foot">${esc(spec.foot)}</div>` : ''}
      ${spec.spawnTab ? `<div class="mw-actions"><button type="button" class="mw-btn primary" data-act="spawn">Open as 07 Tab</button></div>` : ''}
    `;
    card.querySelector('[data-act="spawn"]')?.addEventListener('click', () => {
      mountCustomTab(spec.spawnTab, { activate: true, persist: false });
      onMood?.('Spawned 07 Stats right in your toolbar.');
    });
    return card;
  }

  // 9. Instant Vault Links Card
  if (spec.type === 'vault-list' && Array.isArray(spec.items)) {
    card.innerHTML = `
      <div class="mw-head"><span class="mw-title">Vault Matches</span></div>
      <div class="mw-vault-items">
        ${spec.items.map(it => `
          <div class="mw-vault-row">
            <div class="mw-vault-note">${esc(it.note)}</div>
            <div class="mw-vault-meta">${esc(it.dom)}${it.who ? ` · ${esc(it.who)}` : ''}${it.date ? ` · ${esc(it.date)}` : ''}</div>
          </div>
        `).join('')}
      </div>
      <div class="mw-actions"><button type="button" class="mw-btn primary" data-act="vault">Open 03 Vault</button></div>
    `;
    card.querySelector('[data-act="vault"]')?.addEventListener('click', () => {
      window.__chatwrapApp?.switchView?.('vault');
    });
    return card;
  }

  // 10. Quick Navigation / Follow-Up Actions
  if (spec.type === 'quick-actions' && Array.isArray(spec.items)) {
    card.className = 'mw-quick-row';
    spec.items.slice(0, 4).forEach(act => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mw-btn';
      btn.textContent = String(act.label || 'Go');
      btn.addEventListener('click', () => {
        if (act.action === 'nav') {
          if (act.view) window.__chatwrapApp?.switchView?.(act.view);
          if (act.month && /^\d{4}-\d{2}$/.test(act.month)) {
            const moNum = Number(act.month.slice(5, 7)) - 1;
            setTimeout(() => { document.querySelectorAll('.m-pill')[moNum]?.click(); }, 90);
          }
        } else if (act.prompt) {
          onSendPrompt?.(act.prompt);
        }
      });
      card.appendChild(btn);
    });
    return card;
  }

  return null;
}

/* ========================================================================= */
/* MAIN DRAWER INITIALIZATION                                                */
/* ========================================================================= */

async function initAgentDrawer() {
  bootMerlinEngine();
  if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;

  const toggleBtn = document.getElementById('btn-agent-drawer');
  const drawer = document.getElementById('xp-agent-drawer');
  if (!toggleBtn || !drawer) return;

  let engineInfo = null;
  try {
    const r = await fetch('/api/agent/engines', { cache: 'no-store' });
    if (!r.ok) return;
    engineInfo = await r.json();
    if (!engineInfo || !engineInfo.ok) return;
  } catch {
    return;
  }

  toggleBtn.hidden = false;

  const merlinStage = document.getElementById('agent-merlin-stage');
  const bubbleTextEl = document.getElementById('agent-bubble-text');
  const ctxTextEl = document.getElementById('agent-ctx-text');
  const logEl = document.getElementById('agent-log');
  const inputEl = document.getElementById('agent-input');
  const sendBtn = document.getElementById('agent-send-btn');
  const copyBtn = document.getElementById('agent-copy-btn');
  const attachBtn = document.getElementById('agent-attach-btn');
  const fileInput = document.getElementById('agent-file-input');
  const attachTray = document.getElementById('agent-attach-tray');
  const dropOverlay = document.getElementById('agent-drop-overlay');
  const hintEl = document.getElementById('agent-compose-hint');
  const clearBtn = document.getElementById('agent-clear-btn');
  const closeBtn = document.getElementById('agent-close-btn');

  const engines = Array.isArray(engineInfo.engines) ? engineInfo.engines : [];
  const selectedEngine = engineInfo.hostEngine || engineInfo.defaultEngine || 'copy';
  const hostEng = engines.find(e => e.id === selectedEngine);

  if (selectedEngine === 'copy') {
    if (copyBtn) copyBtn.hidden = false;
    if (hintEl) hintEl.hidden = true;
  }

  let history = [];
  let pendingImages = [];
  let streaming = false;
  let abortCtrl = null;
  let activeSessionId = '';
  let activeMsgNode = null;
  let paintScheduled = false;

  const loadHistory = () => {
    try {
      const key = storageKeyForChat(readScreenContext());
      const raw = localStorage.getItem(key);
      history = raw ? JSON.parse(raw).slice(-30) : [];
    } catch {
      history = [];
    }
  };

  const saveHistory = () => {
    try {
      const key = storageKeyForChat(readScreenContext());
      const compact = history.slice(-30).map(m => {
        if (!Array.isArray(m.images) || !m.images.length) return m;
        return {
          ...m,
          images: m.images.map(im => ({ name: im.name || 'screenshot', previewUrl: im.previewUrl || '' })).filter(im => im.previewUrl),
        };
      });
      localStorage.setItem(key, JSON.stringify(compact));
    } catch {}
  };

  const compressImageFile = (file) => new Promise((resolve) => {
    if (!file || !String(file.type || '').startsWith('image/')) { resolve(null); return; }
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (!rawUrl.startsWith('data:image/')) { resolve(null); return; }
      const img = new Image();
      img.onerror = () => resolve({ name: file.name || 'screenshot.png', dataUrl: rawUrl, previewUrl: rawUrl });
      img.onload = () => {
        const makeScaled = (maxEdge, quality) => {
          const w = img.naturalWidth || img.width || 1;
          const h = img.naturalHeight || img.height || 1;
          const scale = Math.min(1, maxEdge / Math.max(w, h));
          const cw = Math.max(1, Math.round(w * scale));
          const ch = Math.max(1, Math.round(h * scale));
          const cv = document.createElement('canvas');
          cv.width = cw;
          cv.height = ch;
          const ctx = cv.getContext('2d');
          if (!ctx) return rawUrl;
          ctx.drawImage(img, 0, 0, cw, ch);
          return cv.toDataURL('image/jpeg', quality);
        };
        const dataUrl = (rawUrl.length > 750000 || Math.max(img.naturalWidth, img.naturalHeight) > 1400)
          ? makeScaled(1400, 0.86)
          : rawUrl;
        const previewUrl = makeScaled(220, 0.72);
        resolve({ name: file.name || 'screenshot.png', dataUrl, previewUrl });
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });

  const renderAttachTray = () => {
    if (!attachTray) return;
    if (!pendingImages.length) {
      attachTray.hidden = true;
      attachTray.innerHTML = '';
      return;
    }
    attachTray.hidden = false;
    attachTray.innerHTML = '';
    pendingImages.forEach((im, idx) => {
      const chip = document.createElement('div');
      chip.className = 'agent-attach-chip';
      chip.title = im.name || 'Picture';
      const img = document.createElement('img');
      img.src = im.previewUrl || im.dataUrl;
      img.alt = im.name || 'Attached picture';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'agent-attach-rm';
      rm.textContent = '×';
      rm.setAttribute('aria-label', 'Remove picture');
      rm.addEventListener('click', () => {
        pendingImages.splice(idx, 1);
        renderAttachTray();
      });
      chip.appendChild(img);
      chip.appendChild(rm);
      attachTray.appendChild(chip);
    });
  };

  const addImageFiles = async (fileList) => {
    const files = [...(fileList || [])].filter(f => f && String(f.type || '').startsWith('image/'));
    if (!files.length) return;
    const slotsLeft = Math.max(0, 3 - pendingImages.length);
    for (const f of files.slice(0, slotsLeft)) {
      const item = await compressImageFile(f);
      if (item) pendingImages.push(item);
    }
    renderAttachTray();
    inputEl?.focus();
  };

  const setMerlinMood = (casting, line) => {
    if (merlinStage) merlinStage.classList.toggle('is-casting', Boolean(casting));
    if (bubbleTextEl && line) bubbleTextEl.textContent = line;
  };

  const syncContextBar = () => {
    if (!ctxTextEl) return;
    const c = readScreenContext();
    const parts = [c.viewLabel];
    if (c.activeMonth) parts.push(c.activeMonth);
    ctxTextEl.textContent = parts.join(' · ');
  };

  const triggerUndo = async (undoId, btnEl) => {
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Undoing...'; }
    try {
      const r = await fetch('/api/agent/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ undoId }),
      });
      const res = await r.json();
      if (res.ok) {
        if (btnEl) btnEl.textContent = 'Reverted ✓';
        if (res.cssOnly) {
          hotSwapStylesheets();
          setMerlinMood(false, 'Reverted the room right back.');
        } else {
          setMerlinMood(false, 'Reverted. Refreshing the room...');
          try {
            sessionStorage.setItem(RESTORE_KEY, JSON.stringify({
              open: true,
              view: readScreenContext().view,
              day: document.getElementById('day-slider')?.value || '',
            }));
          } catch {}
          setTimeout(() => { location.reload(); }, 420);
        }
      } else if (btnEl) {
        btnEl.textContent = 'Expired';
      }
    } catch {
      if (btnEl) { btnEl.disabled = false; btnEl.textContent = '↶ Undo'; }
    }
  };

  const triggerAtomicAction = async (payload, btnEl, targetView) => {
    const origTxt = btnEl?.textContent || '';
    if (btnEl) btnEl.disabled = true;
    try {
      const r = await fetch('/api/agent/apply-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const res = await r.json();
      if (res.ok) {
        history.push({
          role: 'assistant',
          text: `${res.summary || 'Updated archive'}. Refreshing the room now.`,
          changedFiles: ['data/wrapped-data.json'],
          undoId: res.undoId || '',
          time: nowTime(),
        });
        saveHistory();
        setMerlinMood(false, `${res.summary || 'Done'}. Refreshing...`);
        try {
          sessionStorage.setItem(RESTORE_KEY, JSON.stringify({
            open: true,
            view: targetView || readScreenContext().view,
            day: document.getElementById('day-slider')?.value || '',
          }));
        } catch {}
        setTimeout(() => { location.reload(); }, 260);
      } else {
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt; }
        setMerlinMood(false, 'Could not apply that change.');
      }
    } catch {
      if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt; }
    }
  };

  const hydrateMessageNode = (node, m, { autoMountLive = false } = {}) => {
    const roleClass = m.error ? 'error' : (m.role === 'user' ? 'user' : 'assistant');
    node.className = `agent-msg ${roleClass}`;
    node.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'agent-msg-head';
    head.innerHTML = `<span class="agent-who">${m.role === 'user' ? 'You' : 'Merlin'}</span><span class="agent-time">${esc(m.time || '')}</span>`;
    node.appendChild(head);

    if (m.ack && !m.text && !m.error) {
      const ackEl = document.createElement('div');
      ackEl.className = 'agent-ack';
      ackEl.textContent = m.ack;
      node.appendChild(ackEl);
    }

    const parsed = m.role === 'assistant' && !m.error ? parseMerlinContent(m.text) : { prose: m.text || '', widgets: [], pendingWidget: false };
    const allWidgets = [...parsed.widgets, ...(Array.isArray(m.widgets) ? m.widgets : [])];

    if (parsed.prose) {
      const bodyEl = document.createElement('div');
      bodyEl.className = 'agent-body';
      bodyEl.innerHTML = formatProseHtml(parsed.prose);
      node.appendChild(bodyEl);
    }

    if (Array.isArray(m.images) && m.images.length) {
      const shotsWrap = document.createElement('div');
      shotsWrap.className = 'agent-msg-shots';
      for (const im of m.images) {
        const src = im.previewUrl || im.dataUrl;
        if (!src) continue;
        const img = document.createElement('img');
        img.className = 'agent-msg-shot';
        img.src = src;
        img.alt = im.name || 'Screenshot';
        shotsWrap.appendChild(img);
      }
      if (shotsWrap.childNodes.length) node.appendChild(shotsWrap);
    }

    if (allWidgets.length) {
      const wWrap = document.createElement('div');
      wWrap.className = 'agent-widgets';
      for (const spec of allWidgets) {
        const wNode = buildWidgetNode(spec, {
          autoMountLive,
          onSendPrompt: (p) => {
            if (inputEl) inputEl.value = p;
            void submitMessage();
          },
          onMood: (line) => setMerlinMood(false, line),
          onAtomicAction: (payload, btnEl, targetView) => { void triggerAtomicAction(payload, btnEl, targetView); },
        });
        if (wNode) wWrap.appendChild(wNode);
      }
      if (wWrap.childNodes.length) node.appendChild(wWrap);
    }

    const statusText = m.status || (parsed.pendingWidget ? 'Building interactive controls...' : '');
    if (statusText) {
      const stEl = document.createElement('div');
      stEl.className = 'agent-status-line';
      stEl.innerHTML = `<span class="agent-pulse-dot"></span><span>${esc(statusText)}</span>`;
      node.appendChild(stEl);
    }

    if (Array.isArray(m.changedFiles) && m.changedFiles.length) {
      const chEl = document.createElement('div');
      chEl.className = 'agent-changes';
      const label = m.changedFiles.every(f => f.endsWith('.css'))
        ? 'Updated room styling'
        : 'Updated archive';
      chEl.innerHTML = `<span class="agent-change-pill">✓ ${esc(label)}</span>`;
      if (m.undoId) {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'agent-undo-btn';
        undoBtn.textContent = '↶ Undo';
        undoBtn.addEventListener('click', () => { void triggerUndo(m.undoId, undoBtn); });
        chEl.appendChild(undoBtn);
      }
      node.appendChild(chEl);
    }
  };

  const renderLogFull = () => {
    if (!logEl) return;
    activeMsgNode = null;
    if (!history.length) {
      logEl.innerHTML = `
        <div class="agent-welcome">
          <div class="agent-welcome-title">From the stacks</div>
          <p class="agent-welcome-sub">Try one of these, or ask me whatever is on your mind.</p>
          <div class="agent-chips">
            ${STARTER_CHIPS.map(c => `<button type="button" class="agent-chip" data-chip="${esc(c)}">${esc(c)}</button>`).join('')}
          </div>
        </div>
      `;
      logEl.querySelectorAll('[data-chip]').forEach(btn => {
        btn.addEventListener('click', () => {
          if (inputEl) inputEl.value = btn.dataset.chip || '';
          void submitMessage();
        });
      });
      return;
    }
    logEl.innerHTML = '';
    for (const m of history) {
      const node = document.createElement('div');
      hydrateMessageNode(node, m, { autoMountLive: false });
      logEl.appendChild(node);
      activeMsgNode = node;
    }
    logEl.scrollTop = logEl.scrollHeight;
  };

  const paintActiveMsg = (m, opts = {}) => {
    if (!activeMsgNode || !logEl) return;
    if (paintScheduled && !opts.immediate) return;
    paintScheduled = true;
    requestAnimationFrame(() => {
      paintScheduled = false;
      if (!activeMsgNode) return;
      hydrateMessageNode(activeMsgNode, m, opts);
      logEl.scrollTop = logEl.scrollHeight;
    });
  };

  let closeWarpTimer = 0;
  const setOpen = (open) => {
    clearTimeout(closeWarpTimer);
    drawer.setAttribute('aria-hidden', String(!open));
    toggleBtn.classList.toggle('on', open);
    toggleBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      document.documentElement.classList.add('merlin-open');
      syncContextBar();
      loadHistory();
      renderLogFull();
      // Start slide-in on the next frame so the compositor layer never cancels the transition
      requestAnimationFrame(() => {
        drawer.classList.add('open');
      });
      setTimeout(() => { inputEl?.focus(); }, 240);
    } else {
      // Keep merlin-open during the full 240ms slide-out so the reverse animation plays smoothly
      drawer.classList.remove('open');
      closeWarpTimer = setTimeout(() => {
        if (!drawer.classList.contains('open')) {
          document.documentElement.classList.remove('merlin-open');
        }
      }, 260);
    }
  };

  const setStreaming = (on) => {
    streaming = on;
    if (sendBtn) {
      sendBtn.textContent = on ? 'Stop' : 'Send';
      sendBtn.classList.toggle('is-stop', on);
    }
  };

  const copyPromptWithContext = async () => {
    const c = readScreenContext();
    const draft = (inputEl?.value || '').trim() || 'Tweak this view...';
    const text = `[Chatwrap context: "${c.chatTitle}" (${c.year}) · tab=${c.viewLabel}${c.activeMonth ? ` · month=${c.activeMonth}` : ''}]\n${draft}`;
    try {
      await navigator.clipboard.writeText(text);
      const orig = copyBtn.textContent;
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = orig; }, 1400);
    } catch {
      window.prompt('Copy prompt with context:', text);
    }
  };

  const submitMessage = async () => {
    if (streaming) {
      if (abortCtrl) abortCtrl.abort();
      fetch('/api/agent/stop', { method: 'POST' }).catch(() => {});
      setStreaming(false);
      return;
    }
    const rawText = (inputEl?.value || '').trim();
    const attached = pendingImages.slice(0, 3);
    if (!rawText && !attached.length) return;
    const text = rawText || 'Take a look at this picture.';

    if (selectedEngine === 'copy') {
      await copyPromptWithContext();
      return;
    }

    const ctx = readScreenContext();

    // Tier 0 (0ms-1ms): Parametric OS Surface, CRT Glass, Browser-RAM archive actions (bypass when screenshots attached!)
    if (!attached.length) {
      const instant = await tryInstantMerlinAction(text, ctx);
      if (instant) {
        history.push({ role: 'user', text, time: nowTime() });
        history.push({
          role: 'assistant',
          text: instant.text,
          widgets: instant.widget ? [instant.widget] : [],
          time: nowTime(),
        });
        if (inputEl) inputEl.value = '';
        saveHistory();
        renderLogFull();
        setMerlinMood(false, instant.mood || 'All set.');
        return;
      }
    }

    const prevHistory = history.slice(-6).map(m => ({ role: m.role, text: m.text }));
    const initialAck = attached.length ? 'Got it. Taking a look at your picture...' : localAdaptiveAck(text, ctx);

    history.push({
      role: 'user',
      text,
      images: attached.map(im => ({ name: im.name, previewUrl: im.previewUrl })),
      time: nowTime(),
    });
    const assistantMsg = {
      role: 'assistant',
      ack: initialAck,
      text: '',
      status: '',
      changedFiles: [],
      undoId: '',
      time: nowTime(),
    };
    history.push(assistantMsg);
    pendingImages = [];
    renderAttachTray();
    if (inputEl) inputEl.value = '';
    saveHistory();
    renderLogFull();
    setStreaming(true);
    setMerlinMood(true, initialAck);

    abortCtrl = new AbortController();
    try {
      const resp = await fetch('/api/agent/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: selectedEngine,
          model: hostEng?.defaultModel || '',
          sessionId: (selectedEngine === 'agy' || selectedEngine === 'claude') ? activeSessionId : '',
          message: text,
          images: attached.map(im => ({ name: im.name, dataUrl: im.dataUrl })),
          history: prevHistory,
          context: ctx,
        }),
        signal: abortCtrl.signal,
      });

      if (!resp.ok || !resp.body) {
        const errJson = await resp.json().catch(() => ({}));
        assistantMsg.error = true;
        assistantMsg.ack = '';
        assistantMsg.status = '';
        assistantMsg.text = errJson.error || `Request failed (HTTP ${resp.status})`;
        saveHistory();
        hydrateMessageNode(activeMsgNode, assistantMsg);
        setStreaming(false);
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
          if (ev.type === 'session' && ev.sessionId) {
            activeSessionId = ev.sessionId;
          } else if (ev.type === 'ack' && ev.text && !assistantMsg.text) {
            assistantMsg.ack = ev.text;
            setMerlinMood(true, ev.text);
            paintActiveMsg(assistantMsg);
          } else if (ev.type === 'step') {
            if (ev.label && !assistantMsg.text) {
              const nextLbl = ev.label.endsWith('...') ? ev.label : `${ev.label}...`;
              if (assistantMsg.status !== nextLbl) {
                assistantMsg.status = nextLbl;
                setMerlinMood(true, nextLbl);
                paintActiveMsg(assistantMsg);
              }
            }
          } else if (ev.type === 'delta' && ev.text) {
            assistantMsg.ack = '';
            assistantMsg.status = '';
            assistantMsg.text += ev.text;
            setMerlinMood(true, 'Jotting that down...');
            paintActiveMsg(assistantMsg);
          } else if (ev.type === 'status' && ev.label) {
            if (!assistantMsg.text) {
              const cleanLbl = String(ev.label).replace(/\s*\(\d+s\)$/, '');
              if (cleanLbl !== assistantMsg.ack && assistantMsg.status !== cleanLbl) {
                assistantMsg.status = cleanLbl;
                setMerlinMood(true, cleanLbl);
                paintActiveMsg(assistantMsg);
              }
            }
          } else if (ev.type === 'error') {
            assistantMsg.error = true;
            assistantMsg.ack = '';
            assistantMsg.status = '';
            assistantMsg.text = ev.error || 'Merlin hit a snag.';
            hydrateMessageNode(activeMsgNode, assistantMsg);
          } else if (ev.type === 'done') {
            if (ev.sessionId) activeSessionId = ev.sessionId;
            assistantMsg.ack = '';
            assistantMsg.status = '';
            if (ev.undoId) assistantMsg.undoId = ev.undoId;
            if (!assistantMsg.text.trim()) {
              assistantMsg.text = ev.changedFiles?.length ? 'Updated the room.' : 'All set.';
            }
            if (Array.isArray(ev.changedFiles) && ev.changedFiles.length) {
              assistantMsg.changedFiles = ev.changedFiles;
              saveHistory();
              if (ev.cssOnly) {
                hotSwapStylesheets();
                setMerlinMood(false, 'Updated the room live. Hit Undo if you want it back.');
                hydrateMessageNode(activeMsgNode, assistantMsg, { autoMountLive: true });
              } else {
                assistantMsg.status = 'Refreshing the room...';
                setMerlinMood(false, 'Pinned that to the archive. Refreshing...');
                hydrateMessageNode(activeMsgNode, assistantMsg, { autoMountLive: false });
                try {
                  sessionStorage.setItem(RESTORE_KEY, JSON.stringify({
                    open: true,
                    view: readScreenContext().view,
                    day: document.getElementById('day-slider')?.value || '',
                  }));
                } catch {}
                setTimeout(() => { location.reload(); }, 550);
              }
            } else {
              setMerlinMood(false, 'All set. What else is in the box?');
              hydrateMessageNode(activeMsgNode, assistantMsg, { autoMountLive: true });
            }
          }
        }
      }
      saveHistory();
      if (activeMsgNode) hydrateMessageNode(activeMsgNode, assistantMsg, { autoMountLive: false });
    } catch (err) {
      if (err?.name === 'AbortError') {
        assistantMsg.status = 'Paused.';
        setMerlinMood(false, 'Paused. What next?');
      } else {
        assistantMsg.error = true;
        assistantMsg.ack = '';
        assistantMsg.status = '';
        assistantMsg.text = err?.message || 'Lost connection to Merlin.';
        setMerlinMood(false, 'Hit a snag. Check below.');
      }
      saveHistory();
      if (activeMsgNode) hydrateMessageNode(activeMsgNode, assistantMsg, { autoMountLive: false });
    } finally {
      abortCtrl = null;
      setStreaming(false);
      if (merlinStage) merlinStage.classList.remove('is-casting');
    }
  };

  syncContextBar();

  // Interactive Microsoft-Agent-style click reaction on Merlin's wizard sprite
  const merlinAvatarEl = document.getElementById('agent-merlin-avatar');
  const merlinBubbleWrap = document.getElementById('agent-merlin-bubble');
  const merlinHeadIcon = drawer.querySelector('.agent-head-left img');
  if (merlinAvatarEl) {
    merlinAvatarEl.setAttribute('role', 'button');
    merlinAvatarEl.setAttribute('tabindex', '0');
    merlinAvatarEl.title = 'Click Merlin';
    let pokeTimes = [];
    let pokeIdx = 0;
    let pokeTimer = 0;
    let audioCtx = null;

    const playMerlinChime = (annoyed = false) => {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        const now = audioCtx.currentTime;
        const notes = annoyed ? [330, 277] : [587.3, 880, 1174.7];
        notes.forEach((freq, i) => {
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = annoyed ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(freq, now + i * 0.055);
          gain.gain.setValueAtTime(0.0001, now + i * 0.055);
          gain.gain.linearRampToValueAtTime(0.028, now + i * 0.055 + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.055 + 0.14);
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start(now + i * 0.055);
          osc.stop(now + i * 0.055 + 0.16);
        });
      } catch {}
    };

    const spawnSparkles = (annoyed = false) => {
      if (!merlinStage) return;
      const glyphs = annoyed ? ['!', '?', '✦'] : ['✦', '✧', '⋆', '★'];
      const count = annoyed ? 2 : 4;
      for (let i = 0; i < count; i++) {
        const sp = document.createElement('span');
        sp.className = 'merlin-sparkle';
        sp.textContent = glyphs[Math.floor(Math.random() * glyphs.length)];
        sp.style.left = `${14 + Math.round(Math.random() * 34)}px`;
        sp.style.top = `${10 + Math.round(Math.random() * 24)}px`;
        sp.style.setProperty('--sx', `${Math.round((Math.random() - 0.35) * 32)}px`);
        sp.style.setProperty('--sy', `${-10 - Math.round(Math.random() * 18)}px`);
        merlinStage.appendChild(sp);
        setTimeout(() => sp.remove(), 600);
      }
    };

    const triggerMerlinPoke = () => {
      const now = Date.now();
      pokeTimes = pokeTimes.filter(t => now - t < 6000);
      pokeTimes.push(now);
      const annoyed = pokeTimes.length >= 4;
      const anims = annoyed
        ? ['is-poke-grumble']
        : ['is-poke-hop', 'is-poke-spin', 'is-poke-tip', 'is-poke-hop'];
      const cls = anims[pokeIdx % anims.length];
      merlinAvatarEl.classList.remove('is-poke-hop', 'is-poke-spin', 'is-poke-grumble', 'is-poke-tip');
      void merlinAvatarEl.offsetWidth;
      merlinAvatarEl.classList.add(cls);
      if (merlinBubbleWrap) {
        merlinBubbleWrap.classList.remove('is-popping');
        void merlinBubbleWrap.offsetWidth;
        merlinBubbleWrap.classList.add('is-popping');
      }
      clearTimeout(pokeTimer);
      pokeTimer = setTimeout(() => {
        merlinAvatarEl.classList.remove('is-poke-hop', 'is-poke-spin', 'is-poke-grumble', 'is-poke-tip');
      }, 560);

      spawnSparkles(annoyed);
      playMerlinChime(annoyed);

      if (!streaming) {
        const ctx = readScreenContext();
        const viewQuips = {
          map: 'Easy on the hat. Click any pin or ask me which month went off the rails.',
          photos: 'Watch the beard. Ask me what was happening right before any photo.',
          vault: 'Hands off the sleeves. Want me to dig up a link from the stacks?',
          aim: 'Careful, the robe is dry-clean only. Want me to pull another burst?',
          principles: 'Poke me once more and I am adding a sixth rule to the list.',
          share: 'Ready to roll tape whenever you are.',
        };
        const normalQuips = [
          viewQuips[ctx.view] || 'Yes, yes, I am awake. What are we looking for?',
          'Mind the pointy hat. Try me on a month, a quote, or a UI tweak.',
          'At your service. Drop a picture in here or ask me to switch the vibe.',
          'Still here. Give me a topic and I will pull the receipts.',
        ];
        const annoyedQuips = [
          'Alright, alright—the hat is not a doorbell.',
          'I survived Windows ME. A little clicking will not rattle me.',
          'You know I can actually answer questions too, right?',
        ];
        const pool = annoyed ? annoyedQuips : normalQuips;
        const line = pool[pokeIdx % pool.length];
        setMerlinMood(false, line);
      }
      pokeIdx += 1;
    };

    merlinAvatarEl.addEventListener('click', triggerMerlinPoke);
    merlinAvatarEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerMerlinPoke();
      }
    });
    merlinHeadIcon?.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerMerlinPoke();
    });
  }

  // GPU-composited titlebar drag (clamped inside .xp-body-split; double-click snaps home)
  const headEl = drawer.querySelector('.agent-head');
  let posX = 0;
  let posY = 0;
  const clampMerlinPos = (x, y) => {
    const parent = drawer.parentElement;
    if (!parent) return { x: 0, y: 0 };
    const pw = parent.clientWidth;
    const ph = parent.clientHeight;
    const dw = drawer.offsetWidth || 326;
    const dh = drawer.offsetHeight || 478;
    const minX = Math.min(0, -(pw - dw - 16));
    const maxY = Math.max(0, ph - dh - 16);
    return {
      x: Math.max(minX, Math.min(0, Math.round(x))),
      y: Math.max(0, Math.min(maxY, Math.round(y))),
    };
  };
  const applyMerlinPos = (x, y, persist = false) => {
    const c = clampMerlinPos(x, y);
    posX = c.x;
    posY = c.y;
    drawer.style.setProperty('--merlin-x', `${posX}px`);
    drawer.style.setProperty('--merlin-y', `${posY}px`);
    if (persist) {
      try { localStorage.setItem(MERLIN_POS_KEY, JSON.stringify({ x: posX, y: posY })); } catch {}
    }
  };
  try {
    const savedPos = JSON.parse(localStorage.getItem(MERLIN_POS_KEY) || 'null');
    if (savedPos && Number.isFinite(savedPos.x) && Number.isFinite(savedPos.y)) {
      applyMerlinPos(savedPos.x, savedPos.y, false);
    }
  } catch {}
  window.addEventListener('resize', () => {
    if (posX !== 0 || posY !== 0) applyMerlinPos(posX, posY, false);
  });

  if (headEl) {
    headEl.title = 'Drag to move Merlin · Double-click to snap back';
    let dragging = false;
    let startClientX = 0;
    let startClientY = 0;
    let baseX = 0;
    let baseY = 0;
    let dragRaf = 0;
    let nextX = 0;
    let nextY = 0;

    headEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      dragging = true;
      startClientX = e.clientX;
      startClientY = e.clientY;
      baseX = posX;
      baseY = posY;
      drawer.classList.add('is-dragging');
      try { headEl.setPointerCapture(e.pointerId); } catch {}
      e.preventDefault();
    });
    headEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      nextX = baseX + (e.clientX - startClientX);
      nextY = baseY + (e.clientY - startClientY);
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        applyMerlinPos(nextX, nextY, false);
      });
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
      drawer.classList.remove('is-dragging');
      try { headEl.releasePointerCapture(e.pointerId); } catch {}
      applyMerlinPos(posX, posY, true);
    };
    headEl.addEventListener('pointerup', endDrag);
    headEl.addEventListener('pointercancel', endDrag);
    headEl.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      applyMerlinPos(0, 0, true);
    });
  }

  toggleBtn.addEventListener('click', () => setOpen(!drawer.classList.contains('open')));
  closeBtn?.addEventListener('click', () => setOpen(false));
  clearBtn?.addEventListener('click', () => {
    history = [];
    activeSessionId = '';
    saveHistory();
    renderLogFull();
    setMerlinMood(false, 'Ask me about the year, pull a receipt, or have me tidy up the room.');
  });
  sendBtn?.addEventListener('click', () => { void submitMessage(); });
  copyBtn?.addEventListener('click', () => { void copyPromptWithContext(); });
  attachBtn?.addEventListener('click', () => { fileInput?.click(); });
  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) void addImageFiles(fileInput.files);
    fileInput.value = '';
  });

  // Drag & drop screenshots anywhere onto the Merlin drawer
  let dragDepth = 0;
  const hasDraggedFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  drawer.addEventListener('dragenter', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    if (dropOverlay) dropOverlay.hidden = false;
  });
  drawer.addEventListener('dragover', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  drawer.addEventListener('dragleave', (e) => {
    if (!hasDraggedFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && dropOverlay) dropOverlay.hidden = true;
  });
  drawer.addEventListener('drop', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    if (dropOverlay) dropOverlay.hidden = true;
    const files = e.dataTransfer?.files;
    if (files?.length) void addImageFiles(files);
  });

  // Paste screenshots (Cmd+V) directly into Merlin input
  const handlePasteImage = (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgFiles = items.filter(it => it.kind === 'file' && String(it.type || '').startsWith('image/')).map(it => it.getAsFile()).filter(Boolean);
    if (imgFiles.length) {
      e.preventDefault();
      void addImageFiles(imgFiles);
    }
  };
  inputEl?.addEventListener('paste', handlePasteImage);

  inputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitMessage();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      setOpen(!drawer.classList.contains('open'));
    }
  });

  document.addEventListener('click', (e) => {
    if (e.target.closest?.('.xp-tab, .m-pill, .xp-green-dot')) {
      setTimeout(syncContextBar, 60);
    }
  });
  window.addEventListener('chatwrap:chat-switched', () => {
    activeSessionId = '';
    syncContextBar();
    loadHistory();
    if (drawer.classList.contains('open')) renderLogFull();
  });
  document.getElementById('day-slider')?.addEventListener('input', syncContextBar);

  try {
    const rawRestore = sessionStorage.getItem(RESTORE_KEY);
    if (rawRestore) {
      sessionStorage.removeItem(RESTORE_KEY);
      const r = JSON.parse(rawRestore);
      if (r.view) {
        setTimeout(() => {
          window.__chatwrapApp?.switchView?.(r.view);
          if (r.day && r.view === 'map') {
            const sl = document.getElementById('day-slider');
            if (sl) {
              sl.value = r.day;
              sl.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
        }, 120);
      }
      if (r.open) setOpen(true);
    }
  } catch {}
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { void initAgentDrawer(); }, { once: true });
} else {
  void initAgentDrawer();
}
