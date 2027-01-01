/**
 * 06 Share — 9:16 Vertical Windows XP Recap Movie + 3 Matching Share Graphics.
 * Matches the classic vertical Windows XP Bliss / Taskbar / MapQuest / 2004 AIM /
 * Core Principles recap film aesthetic, generated live from wrapped-data.json.
 */

const FILM_W = 720;
const FILM_H = 1280;
const CARD_W = 1080;
const CARD_H = 1920;
const FILM_DURATION = 42; // seconds

const ACTS = [
  { id: 'map', label: '01 · Messages, Map & Photos', start: 0, end: 22.0 },
  { id: 'aim', label: '02 · 2004 AIM Highlights', start: 22.0, end: 33.0 },
  { id: 'principles', label: '03 · Core Principles', start: 33.0, end: 42.0 },
];

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_INITIAL = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t) {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(t) {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function fmtClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function slugify(s) {
  return String(s || 'chatwrap')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'chatwrap';
}

function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}

function wrapLines(ctx, text, maxW, maxLines = 4) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxW) {
      cur = test;
    } else {
      if (cur) lines.push(cur);
      cur = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length + 2) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/[.,;:\s]*$/, '') + '…';
  }
  return lines;
}

function drawTextWithRedactions(ctx, text, x, y, color, font) {
  ctx.font = font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const parts = String(text || '').split(/(█+)/g);
  let cx = x;
  const fh = parseInt(font.match(/(\d+)px/)?.[1] || '14', 10);
  for (const part of parts) {
    if (!part) continue;
    if (/^█+$/.test(part)) {
      const rw = Math.max(24, ctx.measureText(part).width);
      ctx.fillStyle = '#0e141f';
      ctx.fillRect(cx + 1, y + 1, rw - 2, fh + 1);
      cx += rw;
    } else {
      ctx.fillStyle = color;
      ctx.fillText(part, cx, y);
      cx += ctx.measureText(part).width;
    }
  }
}

function drawCoverImage(ctx, img, x, y, w, h, zoom = 1.0, focusY = 0.35) {
  if (!img || !img.complete || !img.naturalWidth) {
    ctx.fillStyle = '#dce6f4';
    ctx.fillRect(x, y, w, h);
    return;
  }
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const scale = Math.max(w / iw, h / ih) * zoom;
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = x + (w - dw) / 2;
  const dy = y + (h - dh) * focusY;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function loadImgAsync(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = src;
  });
}

// =========================================================================
// AUTHENTIC WINDOWS XP DESKTOP + WINDOW + TASKBAR CHROME (720x1280 space)
// =========================================================================

function drawXpDesktopShell(ctx, title, subLeft, subRight, taskbarLabel, blissImg, aimIconImg, xpFlagImg) {
  const W = FILM_W;
  const H = FILM_H;

  // 1. Classic Bliss wallpaper
  if (blissImg && blissImg.complete && blissImg.naturalWidth) {
    drawCoverImage(ctx, blissImg, 0, 0, W, H, 1.02, 0.5);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#2e77da');
    g.addColorStop(0.58, '#95c9f9');
    g.addColorStop(0.7, '#67ab3f');
    g.addColorStop(1, '#3b7b25');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // 2. Classic Windows XP Blue Taskbar at bottom (H=44)
  const taskH = 44;
  const taskY = H - taskH;
  const tbGrad = ctx.createLinearGradient(0, taskY, 0, H);
  tbGrad.addColorStop(0, '#3d8cf7');
  tbGrad.addColorStop(0.12, '#245edb');
  tbGrad.addColorStop(0.85, '#1949b5');
  tbGrad.addColorStop(1, '#12378f');
  ctx.fillStyle = tbGrad;
  ctx.fillRect(0, taskY, W, taskH);

  // Green Start button
  const startGrad = ctx.createLinearGradient(0, taskY, 0, H);
  startGrad.addColorStop(0, '#62c455');
  startGrad.addColorStop(0.2, '#3ea838');
  startGrad.addColorStop(0.85, '#2b8a25');
  startGrad.addColorStop(1, '#1f6c1c');
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, taskY);
  ctx.lineTo(106, taskY);
  ctx.quadraticCurveTo(122, taskY + taskH / 2, 106, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = startGrad;
  ctx.fill();
  ctx.restore();

  if (xpFlagImg && xpFlagImg.complete && xpFlagImg.naturalWidth) {
    ctx.drawImage(xpFlagImg, 14, taskY + 11, 22, 22);
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = 'italic 800 20px "Trebuchet MS", Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('start', 43, taskY + taskH / 2 + 1);

  // Active Taskbar Window Pill
  drawRoundRect(ctx, 130, taskY + 7, 198, taskH - 14, 4);
  ctx.fillStyle = '#18429e';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 1;
  ctx.stroke();
  if (aimIconImg && aimIconImg.complete && aimIconImg.naturalWidth) {
    ctx.drawImage(aimIconImg, 138, taskY + 13, 18, 18);
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 13px Tahoma, sans-serif';
  ctx.fillText(String(taskbarLabel || 'CHATWRAP').slice(0, 22), 162, taskY + taskH / 2 + 0.5);

  // System tray clock
  const trayW = 104;
  const trayGrad = ctx.createLinearGradient(0, taskY, 0, H);
  trayGrad.addColorStop(0, '#1995ee');
  trayGrad.addColorStop(1, '#106ec8');
  ctx.fillStyle = trayGrad;
  ctx.fillRect(W - trayW, taskY + 1, trayW, taskH - 1);
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  ctx.font = '700 13px Tahoma, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('5:18 PM', W - trayW / 2 + 6, taskY + taskH / 2 + 0.5);

  // 3. Main Vertical XP Window (inset nicely over Bliss)
  const wx = 26;
  const wy = 24;
  const ww = W - 52;
  const wh = H - taskH - 44;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 18, 56, 0.36)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundRect(ctx, wx, wy, ww, wh, 9);
  ctx.fillStyle = '#ece9d8';
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundRect(ctx, wx, wy, ww, wh, 9);
  ctx.clip();

  // XP Titlebar
  const titleH = 38;
  const tGrad = ctx.createLinearGradient(wx, wy, wx, wy + titleH);
  tGrad.addColorStop(0, '#3e8af5');
  tGrad.addColorStop(0.18, '#235dd9');
  tGrad.addColorStop(0.84, '#1b4ec0');
  tGrad.addColorStop(1, '#133a98');
  ctx.fillStyle = tGrad;
  ctx.fillRect(wx, wy, ww, titleH);
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(wx, wy + 1, ww, 2);

  if (aimIconImg && aimIconImg.complete && aimIconImg.naturalWidth) {
    ctx.drawImage(aimIconImg, wx + 12, wy + 10, 18, 18);
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 15px "Trebuchet MS", Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(title || '').slice(0, 52), wx + 36, wy + titleH / 2 + 1);

  // Caption buttons
  const capSz = 22;
  const capY = wy + 8;
  const closeX = wx + ww - capSz - 8;
  const maxX = closeX - capSz - 4;
  const minX = maxX - capSz - 4;
  const drawCap = (bx, c1, c2, sym) => {
    const cg = ctx.createLinearGradient(bx, capY, bx, capY + capSz);
    cg.addColorStop(0, c1);
    cg.addColorStop(1, c2);
    drawRoundRect(ctx, bx, capY, capSz, capSz, 3);
    ctx.fillStyle = cg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 13px Tahoma, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(sym, bx + capSz / 2, capY + capSz / 2 + 0.5);
  };
  drawCap(minX, '#4e91f7', '#1a4fb8', '–');
  drawCap(maxX, '#4e91f7', '#1a4fb8', '□');
  drawCap(closeX, '#f1755d', '#c5321a', '×');

  // Sub-header bar (globe + breadcrumb + date/page pill)
  const subY = wy + titleH;
  const subH = 30;
  ctx.fillStyle = '#f5f3e8';
  ctx.fillRect(wx, subY, ww, subH);
  ctx.strokeStyle = '#c8c3ae';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(wx, subY + subH);
  ctx.lineTo(wx + ww, subY + subH);
  ctx.stroke();

  // Tiny blue globe dot
  ctx.beginPath();
  ctx.arc(wx + 20, subY + subH / 2, 6.5, 0, Math.PI * 2);
  ctx.fillStyle = '#2c76db';
  ctx.fill();
  ctx.strokeStyle = '#b9dcff';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.fillStyle = '#2d4163';
  ctx.font = '700 12px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(subLeft, wx + 34, subY + subH / 2 + 0.5);

  if (subRight) {
    ctx.font = '700 11.5px Tahoma, sans-serif';
    const rw = ctx.measureText(subRight).width + 16;
    drawRoundRect(ctx, wx + ww - rw - 10, subY + 5, rw, 20, 3);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#9ab3d4';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#0a246a';
    ctx.textAlign = 'center';
    ctx.fillText(subRight, wx + ww - rw / 2 - 10, subY + 15.5);
  }

  ctx.restore();

  // Outer XP blue border
  drawRoundRect(ctx, wx, wy, ww, wh, 9);
  ctx.strokeStyle = '#0054e3';
  ctx.lineWidth = 3;
  ctx.stroke();

  return {
    x: wx + 12,
    y: wy + titleH + subH + 10,
    w: ww - 24,
    h: wh - titleH - subH - 22,
    winX: wx,
    winW: ww,
  };
}

// =========================================================================
// MAPQUEST PROJECTION HELPER
// =========================================================================

function mercY(lat) {
  const cl = Math.max(-78, Math.min(78, lat));
  const r = (cl * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + r / 2));
}

function drawMapQuest(ctx, landGeo, x, y, w, h, cam) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  const sea = ctx.createLinearGradient(x, y, x, y + h);
  sea.addColorStop(0, '#c6dff8');
  sea.addColorStop(1, '#b1d0f1');
  ctx.fillStyle = sea;
  ctx.fillRect(x, y, w, h);

  // Graticule
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 1;
  for (let gx = 1; gx < 5; gx++) {
    ctx.beginPath(); ctx.moveTo(x + (w * gx) / 5, y); ctx.lineTo(x + (w * gx) / 5, y + h); ctx.stroke();
  }
  for (let gy = 1; gy < 4; gy++) {
    ctx.beginPath(); ctx.moveTo(x, y + (h * gy) / 4); ctx.lineTo(x + w, y + (h * gy) / 4); ctx.stroke();
  }

  const scale = (w / 360) * cam.zoom;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const camMy = mercY(cam.lat);
  const proj = (lon, lat) => [
    cx + (lon - cam.lon) * scale,
    cy - (mercY(lat) - camMy) * (scale * (180 / Math.PI)),
  ];

  ctx.fillStyle = '#efe7cb';
  ctx.strokeStyle = '#b9ad84';
  ctx.lineWidth = 1.05;
  const feats = (landGeo && landGeo.features) || [];
  for (const f of feats) {
    const geom = f.geometry;
    if (!geom) continue;
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : (geom.type === 'MultiPolygon' ? geom.coordinates : []);
    for (const poly of polys) {
      ctx.beginPath();
      for (const ring of poly) {
        for (let i = 0; i < ring.length; i++) {
          const [px, py] = proj(ring[i][0], ring[i][1]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();
    }
  }

  // Compass rose in top-right (signature MapQuest detail!)
  const rx = x + w - 28;
  const ry = y + 28;
  ctx.beginPath();
  ctx.arc(rx, ry, 15, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fill();
  ctx.strokeStyle = '#7c98be';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = '#0a246a';
  ctx.font = '800 10px Tahoma, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', rx, ry - 7);
  ctx.beginPath();
  ctx.moveTo(rx, ry - 2); ctx.lineTo(rx - 4, ry + 7); ctx.lineTo(rx + 4, ry + 7); ctx.closePath();
  ctx.fillStyle = '#c84900';
  ctx.fill();

  ctx.restore();
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);
  return proj;
}

// =========================================================================
// PART 1: MESSAGES, MAP & PHOTOS (matches 00:00-00:29 of reference film!)
// =========================================================================

function drawPart1MapFrame(ctx, state, progress01, opts = {}) {
  const { data, landGeo, members, colors, chatTitle, year, blissImg, aimIconImg, xpFlagImg, imgBySrc, activeDaySpan } = state;
  const daily = data.daily || [];
  const startIdx = activeDaySpan.start;
  const endIdx = activeDaySpan.end;
  const dayIdx = Math.max(0, Math.min(daily.length - 1, Math.round(startIdx + (endIdx - startIdx) * clamp01(progress01))));
  const curDay = daily[dayIdx] || { date: `${year}-12-31`, total: 0 };
  const dateDot = String(curDay.date || `${year}-12-31`).replace(/^20/, '').replace(/-/g, '.');

  const body = drawXpDesktopShell(
    ctx,
    `${chatTitle} ${year} — Messages, Map & Photos`,
    `${chatTitle} ${year}  |  Messages, Map & Photos`,
    dateDot,
    `${chatTitle} — ${year}`,
    blissImg, aimIconImg, xpFlagImg
  );

  // Compute cumulative totals up to dayIdx
  let cumTot = 0;
  const cumBy = {};
  for (const m of members) cumBy[m.id] = 0;
  for (let i = 0; i <= dayIdx; i++) {
    const d = daily[i];
    cumTot += Number(d.total || 0);
    for (const m of members) cumBy[m.id] += Number(d[m.id] || 0);
  }
  const activeSpanSoFar = Math.max(1, dayIdx - startIdx + 1);
  const avgPerDay = Math.round(cumTot / activeSpanSoFar);

  // 1. TOP STATS PANEL (Giant Blue Total Messages + Top 3-4 Leaderboard Bars)
  const topMembers = members
    .map(m => ({ id: m.id, label: m.label || m.id, val: cumBy[m.id] || 0, color: colors[m.id] || m.color || '#004eb8' }))
    .sort((a, b) => b.val - a.val)
    .slice(0, 4);
  const statsH = 54 + Math.max(2, topMembers.length) * 32 + 10;

  drawRoundRect(ctx, body.x, body.y, body.w, statsH, 5);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#9db4d2';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Giant blue message counter
  ctx.fillStyle = '#0a246a';
  ctx.font = '800 38px "Trebuchet MS", Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const totStr = fmtNum(cumTot);
  ctx.fillText(totStr, body.x + 14, body.y + 8);
  const totW = ctx.measureText(totStr).width;

  ctx.fillStyle = '#607089';
  ctx.font = '700 11px Tahoma, sans-serif';
  ctx.fillText('TOTAL MESSAGES', body.x + 22 + totW, body.y + 24);

  // Right today / avg readout
  ctx.fillStyle = '#c84900';
  ctx.font = '700 12px Tahoma, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`+${fmtNum(curDay.total || 0)} TODAY  /  ${fmtNum(avgPerDay)}/DAY AVG`, body.x + body.w - 14, body.y + 23);

  // Leaderboard rows (#1, #2, #3...)
  const maxVal = Math.max(1, topMembers[0]?.val || 1);
  topMembers.forEach((m, idx) => {
    const ry = body.y + 54 + idx * 32;
    const midY = ry + 13;
    const pct = Math.round((m.val / Math.max(1, cumTot)) * 100);

    ctx.fillStyle = '#5c6b82';
    ctx.font = '700 12px Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`#${idx + 1}`, body.x + 14, midY);

    const bw = Math.min(96, Math.max(24, ctx.measureText(m.label).width + 14));
    drawRoundRect(ctx, body.x + 40, midY - 10, bw, 20, 3);
    ctx.fillStyle = m.color;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 11.5px Tahoma, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(m.label.slice(0, 12), body.x + 40 + bw / 2, midY + 0.5);

    const tx = body.x + 40 + bw + 10;
    const tw = Math.max(100, body.x + body.w - 118 - tx);
    drawRoundRect(ctx, tx, midY - 6, tw, 12, 2);
    ctx.fillStyle = '#eef3fa';
    ctx.fill();
    drawRoundRect(ctx, tx, midY - 6, Math.max(5, (m.val / maxVal) * tw), 12, 2);
    ctx.fillStyle = m.color;
    ctx.fill();

    ctx.fillStyle = '#122038';
    ctx.font = '700 12.5px Tahoma, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(fmtNum(m.val), body.x + body.w - 50, midY);

    ctx.fillStyle = '#5c6b82';
    ctx.font = '700 11px Tahoma, sans-serif';
    ctx.fillText(`${pct}%`, body.x + body.w - 14, midY);
  });

  // 2. LIGHT-BLUE MONTHLY SUMMARY BANNER
  const curMoIdx = Math.max(0, Math.min(11, Number((curDay.date || `${year}-01-01`).slice(5, 7)) - 1));
  const curLm = (data.landmarks || [])[curMoIdx] || {};
  const bannerY = body.y + statsH + 8;
  const bannerH = 44;
  drawRoundRect(ctx, body.x, bannerY, body.w, bannerH, 4);
  ctx.fillStyle = '#e7f1ff';
  ctx.fill();
  ctx.strokeStyle = '#9bbce6';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const bannerRaw = (data.monthlySummaries && data.monthlySummaries[curMoIdx])
    || `${MONTHS_SHORT[curMoIdx]} · ${curLm.title || ''} ${curLm.subtitle || ''}`;
  ctx.font = '700 12px Tahoma, sans-serif';
  const bLines = wrapLines(ctx, bannerRaw, body.w - 22, 2);
  bLines.forEach((ln, li) => {
    drawTextWithRedactions(ctx, ln, body.x + 11, bannerY + 8 + li * 16, '#122b52', '700 12px Tahoma, sans-serif');
  });

  // 3. BOTTOM SECTIONS (Filmstrip + 12-Month Stacked Bar Chart)
  const chartH = 126;
  const chartY = body.y + body.h - chartH;
  const stripH = 122;
  const stripY = chartY - stripH - 8;

  // 4. CENTER INTERACTIVE MAPQUEST ATLAS (fills between banner & filmstrip!)
  const mapY = bannerY + bannerH + 8;
  const mapH = Math.max(240, stripY - mapY - 8);

  // Determine dynamic camera based on cities visible up to curDay
  const allMapped = (data.photos || []).filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)));
  const visMapped = allMapped.filter(p => (p.date || '') <= (curDay.date || ''));
  const citySpots = state.citySpots;

  // Smooth camera target: overview for static poster or world beats, zoom into active city during landmarks
  let cam = state.overviewCam;
  let activeCardLm = null;
  if (!opts.staticPoster && state.featuredLandmarks.length) {
    // Show pop-up event cards for active landmark windows
    for (const flm of state.featuredLandmarks) {
      if (Math.abs(dayIdx - flm.dayIdx) <= 14) {
        activeCardLm = flm;
        if (flm.lat != null && flm.lon != null) {
          const blend = 1 - Math.abs(dayIdx - flm.dayIdx) / 14;
          const ease = easeInOutCubic(Math.min(1, blend * 1.8));
          cam = {
            lon: state.overviewCam.lon + (flm.lon - state.overviewCam.lon) * ease,
            lat: state.overviewCam.lat + (flm.lat - state.overviewCam.lat) * ease,
            zoom: state.overviewCam.zoom + (Math.max(state.overviewCam.zoom * 1.9, 3.2) - state.overviewCam.zoom) * ease,
          };
        }
        break;
      }
    }
  } else if (opts.staticPoster && state.featuredLandmarks.length) {
    activeCardLm = state.featuredLandmarks[state.featuredLandmarks.length - 1];
  }

  const proj = drawMapQuest(ctx, landGeo, body.x, mapY, body.w, mapH, cam);

  // Draw dashed curved travel arcs between visited spots
  const visCities = citySpots.filter(c => (c.firstDate || '') <= (curDay.date || ''));
  if (visCities.length > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(body.x, mapY, body.w, mapH);
    ctx.clip();
    for (let i = 1; i < visCities.length; i++) {
      const [x1, y1] = proj(visCities[i - 1].lon, visCities[i - 1].lat);
      const [x2, y2] = proj(visCities[i].lon, visCities[i].lat);
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 - Math.min(48, Math.hypot(x2 - x1, y2 - y1) * 0.22);
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(0, 78, 184, 0.72)' : 'rgba(200, 73, 0, 0.75)';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(mx, my, x2, y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Draw Polaroid photo pins on mapped cities
  ctx.save();
  ctx.beginPath();
  ctx.rect(body.x, mapY, body.w, mapH);
  ctx.clip();
  const drawnPins = [];
  for (const spot of visCities.slice(0, 6)) {
    const [px, py] = proj(spot.lon, spot.lat);
    if (px < body.x + 18 || px > body.x + body.w - 18 || py < mapY + 18 || py > mapY + mapH - 18) continue;
    // Avoid overlapping Polaroid cards
    const tooClose = drawnPins.some(o => Math.abs(o.x - px) < 76 && Math.abs(o.y - py) < 82);
    // Pin dot
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#c84900';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();

    if (!tooClose) {
      drawnPins.push({ x: px, y: py });
      const cardW = 66;
      const cardH = 72;
      const cx = Math.min(body.x + body.w - cardW - 8, Math.max(body.x + 8, px - cardW / 2));
      const cy = Math.max(mapY + 8, py - cardH - 10);
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.28)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 3;
      drawRoundRect(ctx, cx, cy, cardW, cardH, 3);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = '#9db4d2';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(cx, cy, cardW, cardH);

      const pImg = spot.photo ? imgBySrc.get(spot.photo) : null;
      drawCoverImage(ctx, pImg, cx + 4, cy + 4, cardW - 8, cardH - 22, 1.0, 0.32);

      ctx.fillStyle = '#0a246a';
      ctx.font = '700 9.5px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const pinLbl = String(spot.name || '')
        .replace(/^New York City$/i, 'New York')
        .replace(/^San Francisco$/i, 'SF')
        .slice(0, 12);
      ctx.fillText(pinLbl, cx + cardW / 2, cy + cardH - 9);
    }
  }
  ctx.restore();

  // Pop-up Event Card over bottom of map (classic blue XP bar + photo + quote!)
  if (activeCardLm) {
    const ecH = 128;
    const ecW = body.w - 22;
    const ecX = body.x + 11;
    const ecY = mapY + mapH - ecH - 10;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 18, 56, 0.34)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    drawRoundRect(ctx, ecX, ecY, ecW, ecH, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundRect(ctx, ecX, ecY, ecW, ecH, 6);
    ctx.clip();
    const hdrGrad = ctx.createLinearGradient(ecX, ecY, ecX, ecY + 24);
    hdrGrad.addColorStop(0, '#3a84f0');
    hdrGrad.addColorStop(1, '#1d52c4');
    ctx.fillStyle = hdrGrad;
    ctx.fillRect(ecX, ecY, ecW, 24);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 11px Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const ecHdr = `${activeCardLm.dateLabel || activeCardLm.month} · ${activeCardLm.city && activeCardLm.city !== 'Unmapped' ? activeCardLm.city : chatTitle}`;
    ctx.fillText(ecHdr, ecX + 10, ecY + 12.5);
    ctx.restore();

    drawRoundRect(ctx, ecX, ecY, ecW, ecH, 6);
    ctx.strokeStyle = '#0054e3';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const thumbSz = 88;
    const thumbX = ecX + 10;
    const thumbY = ecY + 32;
    const eImg = activeCardLm.photo ? imgBySrc.get(activeCardLm.photo) : null;
    if (eImg) {
      drawCoverImage(ctx, eImg, thumbX, thumbY, thumbSz, thumbSz, 1.0, 0.32);
      ctx.strokeStyle = '#9db4d2';
      ctx.strokeRect(thumbX, thumbY, thumbSz, thumbSz);
    }

    const tx = eImg ? thumbX + thumbSz + 12 : ecX + 12;
    const tw = ecX + ecW - tx - 10;
    ctx.fillStyle = '#0a246a';
    ctx.font = '800 15px "Trebuchet MS", Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(String(activeCardLm.title || '').slice(0, 42), tx, ecY + 32);

    ctx.font = '400 11.5px Tahoma, sans-serif';
    const subLines = wrapLines(ctx, activeCardLm.subtitle || '', tw, 2);
    subLines.forEach((sl, si) => {
      drawTextWithRedactions(ctx, sl, tx, ecY + 52 + si * 15, '#3b4b63', '400 11.5px Tahoma, sans-serif');
    });

    if (activeCardLm.quote) {
      ctx.fillStyle = '#122038';
      ctx.font = 'italic 700 11.5px Tahoma, sans-serif';
      const ql = wrapLines(ctx, `“${activeCardLm.quote}”`, tw, 2);
      ql.forEach((q, qi) => ctx.fillText(q, tx, ecY + 86 + qi * 14));
    }
  }

  // 5. MY PICTURES — FILMSTRIP
  drawRoundRect(ctx, body.x, stripY, body.w, stripH, 4);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#9db4d2';
  ctx.lineWidth = 1.3;
  ctx.stroke();

  const fHdrH = 22;
  ctx.fillStyle = '#dce8f8';
  ctx.fillRect(body.x + 1, stripY + 1, body.w - 2, fHdrH);
  ctx.fillStyle = '#0a246a';
  ctx.font = '700 11px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`My Pictures — ${year} Filmstrip`, body.x + 10, stripY + fHdrH / 2 + 1);
  ctx.fillStyle = '#5c6b82';
  ctx.textAlign = 'right';
  ctx.fillText(`${fmtNum((data.photos || []).length)} photos`, body.x + body.w - 10, stripY + fHdrH / 2 + 1);

  const filmPhotos = state.filmstripPhotos;
  const slotCount = 6;
  const slotGap = 8;
  const slotW = (body.w - 16 - slotGap * (slotCount - 1)) / slotCount;
  const slotH = stripH - fHdrH - 14;
  const maxOffset = Math.max(0, filmPhotos.length - slotCount);
  const startSlot = opts.staticPoster ? 0 : Math.floor(maxOffset * clamp01(progress01));

  for (let i = 0; i < slotCount; i++) {
    const sx = body.x + 8 + i * (slotW + slotGap);
    const sy = stripY + fHdrH + 7;
    const ph = filmPhotos[startSlot + i];
    ctx.fillStyle = '#f4f6fa';
    ctx.fillRect(sx, sy, slotW, slotH);
    ctx.strokeStyle = '#c5d3e5';
    ctx.lineWidth = 1;
    ctx.strokeRect(sx, sy, slotW, slotH);
    if (ph) {
      const im = imgBySrc.get(ph.src);
      drawCoverImage(ctx, im, sx + 2, sy + 2, slotW - 4, slotH - 18, 1.0, 0.32);
      ctx.fillStyle = '#2d3f5a';
      ctx.font = '700 9.5px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const moLbl = MONTHS_SHORT[Math.max(0, Math.min(11, Number((ph.date || '').slice(5, 7)) - 1))] || '';
      const cLbl = ph.city && ph.city !== 'Unmapped'
        ? ph.city
            .replace(/^New York City$/i, 'NYC')
            .replace(/^Los Angeles$/i, 'LA')
            .replace(/^San Francisco$/i, 'SF')
        : '';
      ctx.fillText([moLbl, cLbl].filter(Boolean).join(' · ').slice(0, 13), sx + slotW / 2, sy + slotH - 8);
    }
  }

  // 6. BOTTOM 12-MONTH STACKED DAILY ACTIVITY CHART (J F M A M J J A S O N D)
  drawRoundRect(ctx, body.x, chartY, body.w, chartH, 4);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#9db4d2';
  ctx.lineWidth = 1.3;
  ctx.stroke();

  const maxDayTotal = Math.max(1, ...daily.map(d => Number(d.total || 0)));
  const cPadX = 14;
  const cPlotX = body.x + cPadX;
  const cPlotY = chartY + 12;
  const cPlotW = body.w - cPadX * 2;
  const cPlotH = chartH - 34;

  // Baseline
  ctx.strokeStyle = '#d3dfee';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cPlotX, cPlotY + cPlotH);
  ctx.lineTo(cPlotX + cPlotW, cPlotY + cPlotH);
  ctx.stroke();

  const stepW = cPlotW / Math.max(1, daily.length);
  for (let i = 0; i <= dayIdx; i++) {
    const d = daily[i];
    const tot = Number(d.total || 0);
    if (!tot) continue;
    const totalH = Math.max(2, (tot / maxDayTotal) * cPlotH);
    let curY = cPlotY + cPlotH;
    for (const m of members.slice(0, 6)) {
      const mv = Number(d[m.id] || 0);
      if (!mv) continue;
      const mh = (mv / tot) * totalH;
      ctx.fillStyle = colors[m.id] || m.color || '#004eb8';
      ctx.fillRect(cPlotX + i * stepW, curY - mh, Math.max(1.5, stepW - 0.4), mh);
      curY -= mh;
    }
  }

  // Playhead line
  if (!opts.staticPoster) {
    const headX = cPlotX + dayIdx * stepW;
    ctx.strokeStyle = '#c84900';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(headX, cPlotY);
    ctx.lineTo(headX, cPlotY + cPlotH);
    ctx.stroke();
  }

  ctx.fillStyle = '#55657d';
  ctx.font = '700 11px Tahoma, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let m = 0; m < 12; m++) {
    ctx.fillText(MONTHS_INITIAL[m], cPlotX + ((m + 0.5) / 12) * cPlotW, cPlotY + cPlotH + 6);
  }
}

// =========================================================================
// PART 2: 2004 AOL INSTANT MESSENGER HIGHLIGHTS (matches 00:30-00:43!)
// =========================================================================

function drawPart2AimFrame(ctx, state, localT, opts = {}) {
  const { data, colors, chatTitle, year, blissImg, aimIconImg, xpFlagImg, imgBySrc } = state;
  const peaks = (data.peakMoments || []).slice(0, 5);
  const peakIdx = opts.staticPoster
    ? 0
    : Math.min(Math.max(0, peaks.length - 1), Math.floor(clamp01(localT) * Math.max(1, peaks.length)));
  const peak = peaks[peakIdx];
  const slotLocal = opts.staticPoster
    ? 1
    : (clamp01(localT) * Math.max(1, peaks.length)) - peakIdx;

  const body = drawXpDesktopShell(
    ctx,
    `AOL Instant Messenger — ${peak ? peak.title : 'Highlights'}`,
    `${chatTitle} ${year}  |  Highlights`,
    peaks.length ? `0${peakIdx + 1} / 0${peaks.length}` : '00 / 00',
    `${chatTitle} — ${year}`,
    blissImg, aimIconImg, xpFlagImg
  );

  // Header card
  ctx.fillStyle = '#0a246a';
  ctx.font = '800 26px "Trebuchet MS", Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(peak ? String(peak.title).slice(0, 38) : '2004 AIM Highlights', body.x + 2, body.y + 2);

  ctx.fillStyle = '#4e5d75';
  ctx.font = '700 12.5px Tahoma, sans-serif';
  ctx.fillText(peak ? `${peak.date}  ·  ${peak.stat}` : 'Metadata-only mode — add peakMoments in data/wrapped-data.json', body.x + 2, body.y + 34);

  // 5-Tab Bar
  const tabY = body.y + 58;
  const tabH = 26;
  if (peaks.length) {
    const gap = 5;
    const tw = (body.w - gap * (peaks.length - 1)) / peaks.length;
    peaks.forEach((p, idx) => {
      const tx = body.x + idx * (tw + gap);
      const isOn = idx === peakIdx;
      drawRoundRect(ctx, tx, tabY, tw, tabH, 3);
      ctx.fillStyle = isOn ? '#1e57c8' : '#e6e2d3';
      ctx.fill();
      ctx.strokeStyle = isOn ? '#0e3885' : '#9aaac0';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = isOn ? '#ffffff' : '#24324a';
      ctx.font = '700 10.5px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(p.tab || `Log #0${idx + 1}`).slice(0, 14), tx + tw / 2, tabY + tabH / 2 + 0.5);
    });
  }

  // Inner AIM Instant Message Window
  const aimY = tabY + tabH + 10;
  const footH = 40;
  const aimH = body.y + body.h - footH - aimY;
  drawRoundRect(ctx, body.x, aimY, body.w, aimH, 5);
  ctx.fillStyle = '#ece9d8';
  ctx.fill();
  ctx.strokeStyle = '#0054e3';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Mini AIM blue bar
  const abGrad = ctx.createLinearGradient(body.x, aimY, body.x, aimY + 26);
  abGrad.addColorStop(0, '#3e8af5');
  abGrad.addColorStop(1, '#1849b4');
  ctx.fillStyle = abGrad;
  ctx.fillRect(body.x + 1, aimY + 1, body.w - 2, 26);
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 12px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${chatTitle} — Instant Message`, body.x + 12, aimY + 14);

  // Menu bar (File Edit Insert People | Warning Level: 0%)
  ctx.fillStyle = '#ece9d8';
  ctx.fillRect(body.x + 1, aimY + 27, body.w - 2, 22);
  ctx.fillStyle = '#2d3b50';
  ctx.font = '400 11px Tahoma, sans-serif';
  ctx.fillText('File    Edit    Insert    People', body.x + 10, aimY + 38);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#5c6b82';
  ctx.fillText(`Warning Level: 0%  ·  ${state.members.length} online`, body.x + body.w - 10, aimY + 38);

  // White transcript pane
  const paneX = body.x + 10;
  const paneY = aimY + 52;
  const paneW = body.w - 20;
  const composeH = 112;
  const paneH = aimH - 52 - composeH - 8;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(paneX, paneY, paneW, paneH);
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(paneX, paneY, paneW, paneH);

  ctx.save();
  ctx.beginPath();
  ctx.rect(paneX + 2, paneY + 2, paneW - 4, paneH - 4);
  ctx.clip();

  let cy = paneY + 14;
  ctx.fillStyle = '#6c7a90';
  ctx.font = 'italic 700 13px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(peak ? `*** Topic: "${peak.title}" (${peak.date})` : '*** No highlight logs in this archive yet.', paneX + 14, cy);
  cy += 30;

  if (peak && Array.isArray(peak.lines)) {
    const imgCardH = peak.photo ? 204 : 0;
    const maxLines = peak.photo ? 9 : 13;
    const allLines = peak.lines.slice(0, maxLines);
    const visCount = opts.staticPoster ? allLines.length : Math.max(1, Math.ceil(clamp01(slotLocal * 1.4) * allLines.length));

    for (let i = 0; i < visCount; i++) {
      const ln = allLines[i];
      const col = colors[ln.who] || '#004eb8';
      ctx.fillStyle = col;
      ctx.font = '800 16px Tahoma, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`${ln.who}:`, paneX + 14, cy);

      ctx.fillStyle = '#8b97a8';
      ctx.font = '400 11px Tahoma, sans-serif';
      ctx.fillText(ln.time || '', paneX + 14, cy + 20);

      const textX = paneX + 90;
      const reactW = ln.react ? 60 : 10;
      const textW = paneW - 102 - reactW;
      ctx.font = '400 16px Tahoma, sans-serif';
      const wrapped = wrapLines(ctx, ln.text || '', textW, 2);
      wrapped.forEach((wln, wi) => {
        drawTextWithRedactions(ctx, wln, textX, cy + wi * 22, '#121d2e', '400 16px Tahoma, sans-serif');
      });

      if (ln.react) {
        drawRoundRect(ctx, paneX + paneW - 60, cy, 48, 24, 3);
        ctx.fillStyle = '#ffffe1';
        ctx.fill();
        ctx.strokeStyle = '#d3c27a';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#332800';
        ctx.font = '700 13px Tahoma, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(ln.react).slice(0, 6), paneX + paneW - 36, cy + 12.5);
      }

      cy += Math.max(42, wrapped.length * 22 + 18);
      if (cy > paneY + paneH - (peak.photo ? imgCardH + 22 : 24)) break;
    }

    // AIM Direct Image card (pops in once lines finish!)
    if (peak.photo && (opts.staticPoster || slotLocal > 0.38)) {
      const pImg = imgBySrc.get(peak.photo);
      const cardW = paneW - 28;
      const cardH = imgCardH;
      const cardY = Math.min(paneY + paneH - cardH - 14, Math.max(cy + 10, paneY + paneH - cardH - 44));
      drawRoundRect(ctx, paneX + 14, cardY, cardW, cardH, 4);
      ctx.fillStyle = '#f8fbff';
      ctx.fill();
      ctx.strokeStyle = '#9bb6d9';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      drawCoverImage(ctx, pImg, paneX + 26, cardY + 14, 224, cardH - 28, 1.0, 0.32);
      ctx.strokeStyle = '#9db4d2';
      ctx.strokeRect(paneX + 26, cardY + 14, 224, cardH - 28);

      const infoX = paneX + 266;
      const infoW = paneX + 14 + cardW - infoX - 14;
      ctx.fillStyle = '#0a246a';
      ctx.font = '800 13px Tahoma, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('AIM Direct Image', infoX, cardY + 28);
      ctx.fillStyle = '#1d52c4';
      ctx.font = '700 14.5px Tahoma, sans-serif';
      const lblLines = wrapLines(ctx, String(peak.photoLabel || `photo_${year}.jpg`), infoW, 2);
      lblLines.forEach((ll, li) => ctx.fillText(ll, infoX, cardY + 54 + li * 20));
      ctx.fillStyle = '#5c6b82';
      ctx.font = '400 12.5px Tahoma, sans-serif';
      ctx.fillText(`Attached from ${year} camera roll`, infoX, cardY + 106);
      ctx.fillText(String(peak.date || ''), infoX, cardY + 128);
      if (peak.stat) {
        ctx.fillStyle = '#c84900';
        ctx.font = '700 12px Tahoma, sans-serif';
        ctx.fillText(String(peak.stat).slice(0, 32), infoX, cardY + 156);
      }
    }
  }
  ctx.restore();

  // AIM Formatting toolbar + compose box + Send button
  const fmtY = paneY + paneH + 6;
  ctx.fillStyle = '#2d3b50';
  ctx.font = '700 12px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('A   B   I   U   Link   😊', paneX + 4, fmtY + 10);

  const boxY = fmtY + 24;
  const boxH = 68;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(paneX, boxY, paneW - 96, boxH);
  ctx.strokeStyle = '#7f9db9';
  ctx.strokeRect(paneX, boxY, paneW - 96, boxH);
  ctx.fillStyle = '#7c8a9e';
  ctx.font = '400 12.5px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`Type message to ${chatTitle}...`, paneX + 10, boxY + 10);

  drawRoundRect(ctx, paneX + paneW - 86, boxY, 86, boxH, 4);
  const sGrad = ctx.createLinearGradient(0, boxY, 0, boxY + boxH);
  sGrad.addColorStop(0, '#ffffff');
  sGrad.addColorStop(1, '#ddd9c7');
  ctx.fillStyle = sGrad;
  ctx.fill();
  ctx.strokeStyle = '#003c74';
  ctx.stroke();
  ctx.fillStyle = '#0a246a';
  ctx.font = '800 14px Tahoma, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Send', paneX + paneW - 43, boxY + boxH / 2);

  // Bottom Log progress footer
  const ftY = aimY + aimH + 10;
  ctx.fillStyle = '#1f3354';
  ctx.font = '700 11px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(peak ? `${String(peak.title).toUpperCase().slice(0, 36)} — LOG ${peakIdx + 1} OF ${peaks.length}` : 'HIGHLIGHTS', body.x + 2, ftY);

  drawRoundRect(ctx, body.x, ftY + 18, body.w, 10, 3);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#9aaac0';
  ctx.stroke();
  drawRoundRect(ctx, body.x + 2, ftY + 20, Math.max(12, (body.w - 4) * ((peakIdx + clamp01(slotLocal)) / Math.max(1, peaks.length))), 6, 2);
  ctx.fillStyle = '#245edb';
  ctx.fill();
}

// =========================================================================
// PART 3: CORE PRINCIPLES FLIPPING RECEIPTS 1/4 -> 4/4 (matches 00:44-00:55!)
// =========================================================================

function drawPart3PrinciplesFrame(ctx, state, localT, opts = {}) {
  const { data, colors, chatTitle, year, blissImg, aimIconImg, xpFlagImg } = state;
  const principles = (data.principles || []).slice(0, 5);
  const receiptStep = opts.staticPoster ? 0 : Math.min(3, Math.floor(clamp01(localT) * 4));
  const totalReceipts = principles.reduce((acc, p) => acc + (p.citations ? p.citations.length : 0), 0);

  const body = drawXpDesktopShell(
    ctx,
    `${chatTitle} ${year} — Core Principles`,
    `${chatTitle} ${year}  |  Core Principles`,
    `05 · PRINCIPLES`,
    `${chatTitle} — ${year}`,
    blissImg, aimIconImg, xpFlagImg
  );

  ctx.fillStyle = '#0a246a';
  ctx.font = '800 32px "Trebuchet MS", Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('Core Principles', body.x + 2, body.y + 2);

  ctx.fillStyle = '#4e5d75';
  ctx.font = '700 12.5px Tahoma, sans-serif';
  ctx.fillText(
    `${principles.length} rules we lived in ${year} · flipping through ${totalReceipts} real chat receipts`,
    body.x + 2,
    body.y + 40
  );

  const listY = body.y + 66;
  const listH = body.y + body.h - listY;

  if (!principles.length) {
    drawRoundRect(ctx, body.x, listY, body.w, 160, 5);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#9db4d2';
    ctx.stroke();
    ctx.fillStyle = '#4e5d75';
    ctx.font = '700 14px Tahoma, sans-serif';
    ctx.fillText('Metadata-only archive — add principles in data/wrapped-data.json', body.x + 16, listY + 24);
    return;
  }

  const gap = 12;
  const cardH = Math.floor((listH - gap * (principles.length - 1)) / principles.length);

  principles.forEach((p, idx) => {
    const cy = listY + idx * (cardH + gap);
    drawRoundRect(ctx, body.x, cy, body.w, cardH, 5);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#9db4d2';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Soft top tint header bar
    const hBarH = 34;
    ctx.fillStyle = '#eef4fc';
    ctx.fillRect(body.x + 1, cy + 1, body.w - 2, hBarH);
    ctx.strokeStyle = '#d3e0f2';
    ctx.beginPath();
    ctx.moveTo(body.x + 1, cy + hBarH);
    ctx.lineTo(body.x + body.w - 1, cy + hBarH);
    ctx.stroke();

    ctx.fillStyle = '#c84900';
    ctx.font = '800 16px Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(p.num || `0${idx + 1}`), body.x + 12, cy + hBarH / 2 + 1);

    ctx.fillStyle = '#0a246a';
    ctx.font = '800 17.5px "Trebuchet MS", Tahoma, sans-serif';
    ctx.fillText(String(p.rule || '').slice(0, 42), body.x + 44, cy + hBarH / 2 + 1);

    const cites = p.citations || [];
    const ci = cites.length ? receiptStep % cites.length : 0;
    const c = cites[ci];

    // Right 1/4 counter + dots
    ctx.fillStyle = '#3b5785';
    ctx.font = '700 12px Tahoma, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(cites.length ? `${ci + 1} / ${cites.length}` : '0 / 0', body.x + body.w - 12, cy + hBarH / 2 + 1);

    // Detail sentence
    ctx.font = '400 13.5px Tahoma, sans-serif';
    const dLines = wrapLines(ctx, p.detail || '', body.w - 26, 2);
    dLines.forEach((dl, di) => {
      drawTextWithRedactions(ctx, dl, body.x + 12, cy + hBarH + 8 + di * 17, '#394860', '400 13.5px Tahoma, sans-serif');
    });

    // Receipt box (classic XP cream/yellow highlight box!)
    if (c) {
      const boxY = cy + hBarH + (dLines.length > 1 ? 47 : 32);
      const boxH = Math.max(66, cy + cardH - boxY - 10);
      drawRoundRect(ctx, body.x + 10, boxY, body.w - 20, boxH, 4);
      ctx.fillStyle = ci % 2 === 1 ? '#f4f8ff' : '#ffffe1';
      ctx.fill();
      ctx.strokeStyle = ci % 2 === 1 ? '#b7cbe8' : '#d6c474';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const whoCol = colors[c.who] || '#004eb8';
      ctx.fillStyle = whoCol;
      ctx.font = '800 12.5px Tahoma, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`[${c.date || year}]  ${c.who}:`, body.x + 20, boxY + 10);

      if (c.badge) {
        ctx.fillStyle = '#7a5c00';
        ctx.font = '700 12px Tahoma, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(String(c.badge), body.x + body.w - 20, boxY + 10);
      }

      const cleanQ = String(c.quote || '').trim().replace(/^["“]+|["”]+$/g, '');
      ctx.font = '700 14.5px "Trebuchet MS", Tahoma, sans-serif';
      const qLines = wrapLines(ctx, `“${cleanQ}”`, body.w - 42, 2);
      qLines.forEach((ql, qi) => {
        drawTextWithRedactions(ctx, ql, body.x + 20, boxY + 32 + qi * 19, '#101d32', '700 14.5px "Trebuchet MS", Tahoma, sans-serif');
      });
    }
  });
}

// =========================================================================
// UNIFIED MOVIE + 3 GRAPHICS DISPATCHER
// =========================================================================

function drawMovieAt(ctx, t, state) {
  const act = ACTS.find(a => t >= a.start && t < a.end) || ACTS[ACTS.length - 1];
  const localT = clamp01((t - act.start) / Math.max(0.001, act.end - act.start));

  if (act.id === 'map') {
    drawPart1MapFrame(ctx, state, localT, { staticPoster: false });
  } else if (act.id === 'aim') {
    drawPart2AimFrame(ctx, state, localT, { staticPoster: false });
  } else {
    drawPart3PrinciplesFrame(ctx, state, localT, { staticPoster: false });
  }

  // Subtle green progress hairline at very bottom
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(0, FILM_H - 4, FILM_W, 4);
  ctx.fillStyle = '#40d85e';
  ctx.fillRect(0, FILM_H - 4, FILM_W * clamp01(t / FILM_DURATION), 4);
}

function renderHiDpiCard(canvas, drawFn) {
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(CARD_W / FILM_W, CARD_H / FILM_H);
  drawFn(ctx);
  ctx.restore();
}

function buildShareState({ data, landGeo, members, colors, chatTitle, year }) {
  const daily = data.daily || [];
  let firstActive = daily.findIndex(d => Number(d.total || 0) > 0);
  let lastActive = daily.length - 1;
  for (let i = daily.length - 1; i >= 0; i--) {
    if (Number(daily[i].total || 0) > 0) { lastActive = i; break; }
  }
  if (firstActive < 0) firstActive = 0;
  if (lastActive <= firstActive) lastActive = Math.max(firstActive, daily.length - 1);

  // Deduplicated mapped city spots with representative photo & firstDate
  const byCity = new Map();
  for (const ph of data.photos || []) {
    if (!Number.isFinite(Number(ph.lat)) || !Number.isFinite(Number(ph.lon))) continue;
    const nm = String(ph.city || '').trim();
    if (!nm || nm === 'Unmapped') continue;
    const prev = byCity.get(nm);
    if (!prev) {
      byCity.set(nm, {
        name: nm,
        lat: Number(ph.lat),
        lon: Number(ph.lon),
        firstDate: ph.date || `${year}-01-01`,
        photo: ph.src || '',
        count: 1,
      });
    } else {
      prev.count++;
      if ((ph.date || '') < prev.firstDate) prev.firstDate = ph.date;
      if (!prev.photo && ph.src) prev.photo = ph.src;
    }
  }
  const citySpots = [...byCity.values()].sort((a, b) => a.firstDate.localeCompare(b.firstDate));

  // Overview camera framing all cities cleanly
  let overviewCam = { lon: -40, lat: 30, zoom: 1.35 };
  if (citySpots.length) {
    const lons = citySpots.map(c => c.lon);
    const lats = citySpots.map(c => c.lat);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const spanLon = Math.max(24, (maxLon - minLon) * 1.45);
    const spanLat = Math.max(18, (maxLat - minLat) * 1.65);
    const zLon = 360 / spanLon;
    const zLat = 160 / spanLat;
    overviewCam = {
      lon: (minLon + maxLon) / 2,
      lat: (minLat + maxLat) / 2,
      zoom: Math.max(1.05, Math.min(4.8, Math.min(zLon, zLat))),
    };
  }

  // Pick up to 5 featured monthly landmarks that have real activity & quotes
  const dateToIdx = new Map(daily.map((d, i) => [d.date, i]));
  const featuredLandmarks = (data.landmarks || [])
    .filter(lm => Number(lm.msgCount || 0) > 0 && (lm.quote || lm.photo))
    .map(lm => {
      const midDate = lm.photoDate || lm.quoteDate || lm.date || `${lm.month}-15`;
      const idx = dateToIdx.get(midDate) ?? Math.min(daily.length - 1, Math.max(0, (Number((lm.month || '2026-01').slice(5, 7)) - 1) * 30 + 14));
      const spot = citySpots.find(s => s.name === lm.city || s.name === lm.photoCity);
      return { ...lm, dayIdx: idx, lat: spot?.lat ?? null, lon: spot?.lon ?? null };
    });

  // Pick diverse photos for the filmstrip (up to 18)
  const filmstripPhotos = [];
  const seenSrc = new Set();
  const allP = data.photos || [];
  const step = Math.max(1, Math.floor(allP.length / 18));
  for (let i = 0; i < allP.length && filmstripPhotos.length < 18; i += step) {
    if (allP[i].src && !seenSrc.has(allP[i].src)) {
      seenSrc.add(allP[i].src);
      filmstripPhotos.push(allP[i]);
    }
  }

  // Collect all unique photo srcs we need to preload
  const neededSrcs = new Set();
  filmstripPhotos.forEach(p => { if (p.src) neededSrcs.add(p.src); });
  citySpots.forEach(c => { if (c.photo) neededSrcs.add(c.photo); });
  featuredLandmarks.forEach(l => { if (l.photo) neededSrcs.add(l.photo); });
  (data.peakMoments || []).forEach(pk => { if (pk.photo) neededSrcs.add(pk.photo); });

  return {
    data,
    landGeo,
    members,
    colors,
    chatTitle,
    year,
    activeDaySpan: { start: firstActive, end: lastActive },
    citySpots,
    overviewCam,
    featuredLandmarks,
    filmstripPhotos,
    neededSrcs: [...neededSrcs],
    imgBySrc: new Map(),
    blissImg: null,
    aimIconImg: null,
    xpFlagImg: null,
  };
}

// =========================================================================
// PUBLIC INITIALIZER FOR VIEW 06: SHARE
// =========================================================================

export function initShareView({ data, landGeo, members, colors, chatTitle, year, openViewer }) {
  const rootEl = document.getElementById('view-share');
  if (!rootEl || rootEl.dataset.initialized === '1') return;
  rootEl.dataset.initialized = '1';

  const filmCanvas = document.getElementById('share-film-canvas');
  const filmOverlay = document.getElementById('share-film-overlay');
  const filmVideo = document.getElementById('share-film-video');
  const filmPlayBtn = document.getElementById('share-film-play');
  const filmReplayBtn = document.getElementById('share-film-replay');
  const filmScrub = document.getElementById('share-film-scrub');
  const filmTimeEl = document.getElementById('share-film-time');
  const filmChapEl = document.getElementById('share-film-chapter');
  const filmExportBtn = document.getElementById('share-film-export');
  const filmDownloadLink = document.getElementById('share-film-download');
  const filmModeToggle = document.getElementById('share-film-mode');
  const filmStatusEl = document.getElementById('share-film-status');
  const actBtns = [...document.querySelectorAll('#share-chapters [data-chap]')];

  const cardCanvases = [
    document.getElementById('share-card-1'),
    document.getElementById('share-card-2'),
    document.getElementById('share-card-3'),
  ];
  const cardMeta = [
    { key: 'map-stats', title: '01 · Map & Stats', draw: (ctx) => drawPart1MapFrame(ctx, state, 1.0, { staticPoster: true }) },
    { key: 'aim-highlight', title: '02 · 2004 AIM Log', draw: (ctx) => drawPart2AimFrame(ctx, state, 0.0, { staticPoster: true }) },
    { key: 'core-principles', title: '03 · Core Principles', draw: (ctx) => drawPart3PrinciplesFrame(ctx, state, 0.0, { staticPoster: true }) },
  ];

  const state = buildShareState({ data, landGeo, members, colors, chatTitle, year });
  const slug = slugify(`${chatTitle}-${year}`);

  let playing = false;
  let recording = false;
  let currentTime = 16.5; // dynamic late-year resting poster frame with populated map, filmstrip & chart
  let lastFrameMs = 0;
  let rafId = 0;
  let useLocalMp4 = false;
  let localFilmUrl = '';

  const fctx = filmCanvas ? filmCanvas.getContext('2d') : null;
  if (filmCanvas) {
    filmCanvas.width = FILM_W;
    filmCanvas.height = FILM_H;
  }

  function renderAllCards() {
    cardCanvases.forEach((cv, i) => {
      if (!cv) return;
      renderHiDpiCard(cv, cardMeta[i].draw);
    });
  }

  function renderCurrentMovieFrame() {
    if (!fctx) return;
    drawMovieAt(fctx, currentTime, state);
    if (filmScrub) filmScrub.value = String(Math.round((currentTime / FILM_DURATION) * 1000));
    if (filmTimeEl) filmTimeEl.textContent = `${fmtClock(currentTime)} / ${fmtClock(FILM_DURATION)}`;
    const act = ACTS.find(a => currentTime >= a.start && currentTime < a.end) || ACTS[ACTS.length - 1];
    if (filmChapEl) filmChapEl.textContent = act.label;
    actBtns.forEach(b => b.classList.toggle('on', b.dataset.chap === act.id));
  }

  function syncPlayBtn() {
    if (filmPlayBtn) filmPlayBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
    if (filmOverlay) filmOverlay.hidden = playing || useLocalMp4;
  }

  function stepMovie(now) {
    if (!playing) return;
    if (!lastFrameMs) lastFrameMs = now;
    const dt = Math.min(0.08, (now - lastFrameMs) / 1000);
    lastFrameMs = now;
    currentTime += dt;
    if (currentTime >= FILM_DURATION) {
      currentTime = FILM_DURATION;
      renderCurrentMovieFrame();
      playing = false;
      syncPlayBtn();
      return;
    }
    renderCurrentMovieFrame();
    rafId = requestAnimationFrame(stepMovie);
  }

  function startMovie(fromStart = false) {
    if (useLocalMp4 && filmVideo) {
      if (fromStart) filmVideo.currentTime = 0;
      filmVideo.play().catch(() => {});
      return;
    }
    if (fromStart || currentTime >= FILM_DURATION - 0.05) currentTime = 0;
    if (playing) return;
    playing = true;
    lastFrameMs = 0;
    syncPlayBtn();
    rafId = requestAnimationFrame(stepMovie);
  }

  function pauseMovie() {
    playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    syncPlayBtn();
  }

  function applyFilmMode(useMp4) {
    useLocalMp4 = Boolean(useMp4 && localFilmUrl);
    const canvasCtrls = document.getElementById('share-canvas-ctrls');
    const chaptersBar = document.getElementById('share-chapters');
    if (filmCanvas) filmCanvas.hidden = useLocalMp4;
    if (filmVideo) {
      filmVideo.hidden = !useLocalMp4;
      if (useLocalMp4 && filmVideo.src !== new URL(localFilmUrl, location.href).href) {
        filmVideo.src = localFilmUrl;
      } else if (!useLocalMp4) {
        filmVideo.pause();
      }
    }
    if (canvasCtrls) canvasCtrls.hidden = useLocalMp4;
    if (chaptersBar) chaptersBar.hidden = useLocalMp4;
    if (filmDownloadLink) {
      filmDownloadLink.hidden = !useLocalMp4;
      if (useLocalMp4) {
        filmDownloadLink.href = localFilmUrl;
        filmDownloadLink.download = `${slug}-film.mp4`;
      }
    }
    if (filmExportBtn) filmExportBtn.hidden = useLocalMp4;
    if (filmModeToggle) {
      filmModeToggle.hidden = !localFilmUrl;
      filmModeToggle.textContent = useLocalMp4 ? 'Live 9:16 Reel' : 'Rendered MP4';
    }
    syncPlayBtn();
    if (!useLocalMp4) renderCurrentMovieFrame();
  }

  async function exportCanvasMovie() {
    if (recording || !filmCanvas || typeof MediaRecorder === 'undefined' || !filmCanvas.captureStream) {
      if (filmStatusEl) filmStatusEl.textContent = 'Browser video export unavailable here — download PNGs or render MP4 locally.';
      return;
    }
    recording = true;
    pauseMovie();
    if (filmExportBtn) {
      filmExportBtn.disabled = true;
      filmExportBtn.textContent = 'Recording...';
    }
    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mime = mimeCandidates.find(m => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    const ext = mime.includes('mp4') ? 'mp4' : 'webm';
    const stream = filmCanvas.captureStream(30);
    const chunks = [];
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 }) : new MediaRecorder(stream);
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };

    const donePromise = new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: mime || 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slug}-9x16-wrapped.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        resolve();
      };
    });

    currentTime = 0;
    renderCurrentMovieFrame();
    rec.start(250);
    playing = true;
    lastFrameMs = 0;
    syncPlayBtn();

    const recTick = (now) => {
      if (!recording) return;
      if (!lastFrameMs) lastFrameMs = now;
      const dt = Math.min(0.06, (now - lastFrameMs) / 1000);
      lastFrameMs = now;
      currentTime += dt;
      renderCurrentMovieFrame();
      if (filmStatusEl) filmStatusEl.textContent = `Recording 9:16 movie (${fmtClock(currentTime)} / ${fmtClock(FILM_DURATION)})...`;
      if (currentTime >= FILM_DURATION) {
        currentTime = FILM_DURATION;
        renderCurrentMovieFrame();
        playing = false;
        syncPlayBtn();
        rec.stop();
        return;
      }
      requestAnimationFrame(recTick);
    };
    requestAnimationFrame(recTick);
    await donePromise;
    recording = false;
    if (filmExportBtn) {
      filmExportBtn.disabled = false;
      filmExportBtn.textContent = 'Export Video';
    }
    if (filmStatusEl) filmStatusEl.textContent = `Saved ${slug}-9x16-wrapped.${ext} locally.`;
  }

  const isPosterRest = () => !playing && Math.abs(currentTime - 16.5) < 0.05;
  if (filmPlayBtn) filmPlayBtn.addEventListener('click', () => (playing ? pauseMovie() : startMovie(isPosterRest())));
  if (filmOverlay) filmOverlay.addEventListener('click', () => startMovie(isPosterRest()));
  if (filmCanvas) filmCanvas.addEventListener('click', () => (playing ? pauseMovie() : startMovie(isPosterRest())));
  if (filmReplayBtn) filmReplayBtn.addEventListener('click', () => startMovie(true));
  if (filmScrub) {
    filmScrub.addEventListener('input', () => {
      if (recording) return;
      pauseMovie();
      currentTime = (Number(filmScrub.value) / 1000) * FILM_DURATION;
      renderCurrentMovieFrame();
    });
  }
  if (filmExportBtn) filmExportBtn.addEventListener('click', () => { void exportCanvasMovie(); });
  if (filmModeToggle) filmModeToggle.addEventListener('click', () => applyFilmMode(!useLocalMp4));

  actBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      if (recording || useLocalMp4) return;
      const target = ACTS.find(a => a.id === btn.dataset.chap);
      if (!target) return;
      currentTime = target.start + (target.id === 'map' ? 10 : 1.5);
      renderCurrentMovieFrame();
    });
  });

  // Download 1080x1920 PNG, Copy PNG, & Lightbox expand for all 3 graphics
  rootEl.querySelectorAll('.share-card').forEach((cardEl, idx) => {
    const cv = cardCanvases[idx];
    const meta = cardMeta[idx];
    if (!cv || !meta) return;
    const dlBtn = cardEl.querySelector('[data-share-act="download"]');
    const cpBtn = cardEl.querySelector('[data-share-act="copy"]');
    const stageEl = cardEl.querySelector('.share-card-stage');

    if (dlBtn) {
      dlBtn.addEventListener('click', () => {
        const a = document.createElement('a');
        a.href = cv.toDataURL('image/png');
        a.download = `${slug}-${meta.key}-9x16.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      });
    }
    if (cpBtn) {
      cpBtn.addEventListener('click', async () => {
        try {
          const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
          if (blob && navigator.clipboard && window.ClipboardItem) {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            const prev = cpBtn.textContent;
            cpBtn.textContent = 'Copied!';
            setTimeout(() => { cpBtn.textContent = prev; }, 1400);
            return;
          }
        } catch {}
        dlBtn?.click();
      });
    }
    if (stageEl && typeof openViewer === 'function') {
      const openFull = () => {
        openViewer({
          src: cv.toDataURL('image/png'),
          date: String(year),
          city: meta.title,
          who: members[0]?.id || '',
          caption: `${chatTitle} ${year} — ${meta.title} (1080×1920 PNG)`,
        });
      };
      stageEl.addEventListener('click', openFull);
      stageEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openFull();
        }
      });
    }
  });

  // Render immediately, then crisp up once Bliss, XP icons, and photos load
  renderAllCards();
  renderCurrentMovieFrame();

  Promise.all([
    loadImgAsync('assets/xp-bliss.jpg'),
    loadImgAsync('assets/aim-runner.svg'),
    loadImgAsync('assets/xp-flag.svg'),
    ...state.neededSrcs.map(src => loadImgAsync(src).then(img => [src, img])),
  ]).then(([bliss, aimIcon, xpFlag, ...photoPairs]) => {
    state.blissImg = bliss;
    state.aimIconImg = aimIcon;
    state.xpFlagImg = xpFlag;
    for (const [src, img] of photoPairs) {
      if (img) state.imgBySrc.set(src, img);
    }
    renderAllCards();
    renderCurrentMovieFrame();
  });

  const metaFilm = data.meta && data.meta.filmUrl ? String(data.meta.filmUrl) : '';
  if (metaFilm) {
    localFilmUrl = metaFilm;
    applyFilmMode(true);
  } else if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
    fetch('/api/share-assets', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(info => {
        if (info && info.hasFilm && info.filmUrl) {
          localFilmUrl = info.filmUrl;
          applyFilmMode(true);
        }
      })
      .catch(() => {});
  }
}
