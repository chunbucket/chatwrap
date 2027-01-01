/**
 * 06 Share — Zero-dependency Share Studio for chatwrap.
 * - Renders 3 crisp HiDPI downloadable PNG graphics (4:5 Portrait or 16:9 Wide):
 *     1) Year Receipt (Stats, 365-day waveform & member leaderboard)
 *     2) Atlas & Camera Roll (Projected MapQuest map + top Polaroid strip)
 *     3) Group Manifesto (Core Principles + closing quote)
 * - Plays & exports a 5-chapter 1280x720 animated XP/MapQuest/AIM Wrapped Movie
 *   (or plays a pre-rendered local MP4 via /api/wrapped-film if present).
 */

const FILM_W = 1280;
const FILM_H = 720;
const FILM_DURATION = 28; // seconds
const CHAPTERS = [
  { id: 'intro', label: '01 · Title Card', start: 0, end: 4.8 },
  { id: 'stats', label: '02 · Year in Numbers', start: 4.8, end: 10.6 },
  { id: 'atlas', label: '03 · Atlas & Camera Roll', start: 10.6, end: 17.8 },
  { id: 'aim', label: '04 · Highlights & Rules', start: 17.8, end: 23.8 },
  { id: 'outro', label: '05 · Closing Receipt', start: 23.8, end: 28.0 },
];

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t) {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutQuad(t) {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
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

function drawBlissBackdrop(ctx, w, h, blissImg) {
  if (blissImg && blissImg.complete && blissImg.naturalWidth) {
    drawCoverImage(ctx, blissImg, 0, 0, w, h, 1.04, 0.5);
    const veil = ctx.createLinearGradient(0, 0, 0, h);
    veil.addColorStop(0, 'rgba(15, 55, 130, 0.24)');
    veil.addColorStop(0.65, 'rgba(18, 46, 98, 0.14)');
    veil.addColorStop(1, 'rgba(15, 42, 22, 0.32)');
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, w, h);
    return;
  }
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#2c75d8');
  sky.addColorStop(0.56, '#8fc3f7');
  sky.addColorStop(0.72, '#69a942');
  sky.addColorStop(1, '#3d7c27');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
}

function drawXpFrame(ctx, x, y, w, h, title, rightText = '') {
  ctx.save();
  ctx.shadowColor = 'rgba(0, 18, 56, 0.34)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 12;
  drawRoundRect(ctx, x, y, w, h, 10);
  ctx.fillStyle = '#ece9d8';
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundRect(ctx, x, y, w, h, 10);
  ctx.clip();

  // XP Luna blue title bar
  const tbH = Math.max(38, Math.round(h * 0.068));
  const tbGrad = ctx.createLinearGradient(x, y, x, y + tbH);
  tbGrad.addColorStop(0, '#3e8af5');
  tbGrad.addColorStop(0.18, '#235dd9');
  tbGrad.addColorStop(0.84, '#1b4ec0');
  tbGrad.addColorStop(1, '#133a98');
  ctx.fillStyle = tbGrad;
  ctx.fillRect(x, y, w, tbH);

  // Gloss top hairline
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(x, y + 1, w, 2);

  // Right meta + XP window buttons
  const btnSz = Math.round(tbH * 0.54);
  const btnY = y + Math.round((tbH - btnSz) / 2);
  const closeX = x + w - btnSz - 10;
  const maxX = closeX - btnSz - 5;
  const minX = maxX - btnSz - 5;

  const drawCap = (bx, bg1, bg2, sym) => {
    const g = ctx.createLinearGradient(bx, btnY, bx, btnY + btnSz);
    g.addColorStop(0, bg1);
    g.addColorStop(1, bg2);
    drawRoundRect(ctx, bx, btnY, btnSz, btnSz, 3);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(btnSz * 0.62)}px Tahoma, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(sym, bx + btnSz / 2, btnY + btnSz / 2 + 0.5);
  };
  drawCap(minX, '#4e91f7', '#1a4fb8', '–');
  drawCap(maxX, '#4e91f7', '#1a4fb8', '□');
  drawCap(closeX, '#f1755d', '#c5321a', '×');

  let rightW = 0;
  if (rightText) {
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.font = `700 ${Math.round(tbH * 0.34)}px Tahoma, sans-serif`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    rightW = ctx.measureText(rightText).width + 20;
    ctx.fillText(rightText, minX - 14, y + tbH / 2 + 1);
  }

  // Title text (ellipsized cleanly so it never collides with rightText or caption buttons)
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(tbH * 0.42)}px "Trebuchet MS", Tahoma, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const maxTitleW = Math.max(80, (minX - rightW - 24) - (x + 16));
  let safeTitle = String(title || '');
  while (safeTitle.length > 6 && ctx.measureText(safeTitle).width > maxTitleW) {
    safeTitle = safeTitle.slice(0, -2) + '…';
  }
  ctx.fillText(safeTitle, x + 16, y + tbH / 2 + 1);

  ctx.restore();

  // Outer XP blue border
  drawRoundRect(ctx, x, y, w, h, 10);
  ctx.strokeStyle = '#0054e3';
  ctx.lineWidth = 3;
  ctx.stroke();

  return { bodyX: x + 18, bodyY: y + tbH + 16, bodyW: w - 36, bodyH: h - tbH - 32, tbH };
}

function drawLandGeo(ctx, landGeo, x, y, w, h, bounds) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Classic MapQuest ocean
  const sea = ctx.createLinearGradient(x, y, x, y + h);
  sea.addColorStop(0, '#c6def7');
  sea.addColorStop(1, '#b5d3f2');
  ctx.fillStyle = sea;
  ctx.fillRect(x, y, w, h);

  // Subtle graticule
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 1;
  for (let gx = 1; gx < 6; gx++) {
    const px = x + (w * gx) / 6;
    ctx.beginPath(); ctx.moveTo(px, y); ctx.lineTo(px, y + h); ctx.stroke();
  }
  for (let gy = 1; gy < 4; gy++) {
    const py = y + (h * gy) / 4;
    ctx.beginPath(); ctx.moveTo(x, py); ctx.lineTo(x + w, py); ctx.stroke();
  }

  const merc = (lat) => {
    const cl = Math.max(-78, Math.min(78, lat));
    const r = (cl * Math.PI) / 180;
    return Math.log(Math.tan(Math.PI / 4 + r / 2));
  };

  const lonMin = bounds.lonMin;
  const lonMax = bounds.lonMax;
  const myMin = merc(bounds.latMin);
  const myMax = merc(bounds.latMax);
  const proj = (lon, lat) => [
    x + ((lon - lonMin) / Math.max(0.001, lonMax - lonMin)) * w,
    y + (1 - (merc(lat) - myMin) / Math.max(0.001, myMax - myMin)) * h,
  ];

  // Draw landmass polygons
  ctx.fillStyle = '#efe8cf';
  ctx.strokeStyle = '#b9ad84';
  ctx.lineWidth = 1.1;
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

  ctx.restore();
  return proj;
}

function computeMapBounds(worldCities, aspectRatio) {
  const pts = (worldCities || []).filter(c => Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon)));
  if (!pts.length) {
    return { lonMin: -135, lonMax: 145, latMin: -35, latMax: 65 };
  }
  let minLat = Math.min(...pts.map(p => Number(p.lat)));
  let maxLat = Math.max(...pts.map(p => Number(p.lat)));
  let minLon = Math.min(...pts.map(p => Number(p.lon)));
  let maxLon = Math.max(...pts.map(p => Number(p.lon)));
  const spanLat = Math.max(12, (maxLat - minLat) * 1.45);
  const spanLon = Math.max(22, (maxLon - minLon) * 1.45);
  const cLat = (minLat + maxLat) / 2;
  const cLon = (minLon + maxLon) / 2;
  const adjLon = Math.max(spanLon, spanLat * aspectRatio * 1.18);
  const adjLat = Math.max(spanLat, (adjLon / Math.max(0.6, aspectRatio)) * 0.72);
  return {
    lonMin: Math.max(-175, cLon - adjLon / 2),
    lonMax: Math.min(175, cLon + adjLon / 2),
    latMin: Math.max(-58, cLat - adjLat / 2),
    latMax: Math.min(72, cLat + adjLat / 2),
  };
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

function pickHighlightPhotos(data, maxCount = 6) {
  const out = [];
  const seen = new Set();
  for (const lm of data.landmarks || []) {
    if (lm.photo && !seen.has(lm.photo)) {
      seen.add(lm.photo);
      out.push({
        src: lm.photo,
        date: lm.photoDate || lm.date || '',
        city: lm.photoCity || lm.city || '',
        title: lm.title || '',
        who: lm.photoWho || '',
      });
    }
  }
  for (const ph of data.photos || []) {
    if (out.length >= maxCount) break;
    if (ph.src && !seen.has(ph.src)) {
      seen.add(ph.src);
      out.push({
        src: ph.src,
        date: ph.date || '',
        city: ph.city || '',
        title: ph.city || ph.date || '',
        who: ph.who || '',
      });
    }
  }
  return out.slice(0, maxCount);
}

function summarizeCities(worldCities) {
  const byName = new Map();
  for (const c of worldCities || []) {
    const nm = String(c.city || c.name || '').trim();
    if (!nm || nm === 'Unmapped') continue;
    const prev = byName.get(nm);
    if (!prev) {
      byName.set(nm, { name: nm, lat: Number(c.lat), lon: Number(c.lon), count: Number(c.count || 1) });
    } else {
      prev.count += Number(c.count || 1);
    }
  }
  return [...byName.values()].sort((a, b) => b.count - a.count);
}

function computeStats(data, members, colors) {
  const daily = data.daily || [];
  const totals = data.totals || {};
  const byWho = {};
  for (const m of members) byWho[m.id] = 0;
  let maxDay = { date: '', total: 0 };
  const monthTotals = new Array(12).fill(0);
  for (const d of daily) {
    const t = Number(d.total || 0);
    if (t > maxDay.total) maxDay = { date: d.date, total: t };
    const mo = Number((d.date || '').slice(5, 7)) - 1;
    if (mo >= 0 && mo < 12) monthTotals[mo] += t;
    for (const m of members) {
      byWho[m.id] = (byWho[m.id] || 0) + Number(d[m.id] || 0);
    }
  }
  const FULL_MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  let peakMoIdx = 0;
  for (let i = 1; i < 12; i++) {
    if (monthTotals[i] > monthTotals[peakMoIdx]) peakMoIdx = i;
  }
  const leaderboard = members
    .map(m => ({ id: m.id, label: m.label || m.id, count: byWho[m.id] || 0, color: colors[m.id] || m.color || '#004eb8' }))
    .sort((a, b) => b.count - a.count);

  const activeDays = daily.filter(d => Number(d.total || 0) > 0).length;
  return {
    messages: Number(totals.messages || 0),
    tapbacks: Number(totals.tapbacks || 0),
    threads: Number(totals.threads || 0),
    photos: Number(totals.photos || (data.photos || []).length),
    activeDays,
    maxDay,
    peakMonthName: FULL_MONTHS[peakMoIdx],
    peakMonthCount: monthTotals[peakMoIdx],
    leaderboard,
  };
}

// =========================================================================
// 3 SHAREABLE GRAPHICS RENDERERS (4:5 Portrait 1080x1350 or 16:9 1280x720)
// =========================================================================

function renderGraphicStats(canvas, ctx, state, format) {
  const W = format === 'wide' ? 1280 : 1080;
  const H = format === 'wide' ? 720 : 1350;
  canvas.width = W;
  canvas.height = H;
  const { data, stats, chatTitle, year, blissImg } = state;

  drawBlissBackdrop(ctx, W, H, blissImg);
  const pad = format === 'wide' ? 32 : 42;
  const { bodyX, bodyY, bodyW, bodyH } = drawXpFrame(
    ctx, pad, pad, W - pad * 2, H - pad * 2,
    `${chatTitle} ${year} — Year Receipt`,
    'chatwrap'
  );

  // Header band inside XP window
  ctx.fillStyle = '#0a246a';
  ctx.font = `800 ${format === 'wide' ? 40 : 50}px "Trebuchet MS", Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`${chatTitle}`, bodyX + 6, bodyY + 2);

  ctx.fillStyle = '#4e5d75';
  ctx.font = `700 ${format === 'wide' ? 17 : 21}px Tahoma, sans-serif`;
  const memSummary = stats.leaderboard.length > 6
    ? `${stats.leaderboard.length} members · ${year} Archive`
    : `${stats.leaderboard.map(m => m.label).join(' · ')}  |  ${year} Archive`;
  ctx.fillText(memSummary, bodyX + 6, bodyY + (format === 'wide' ? 50 : 62));

  // Big 3 metrics strip (clean recessed XP box)
  const statTop = bodyY + (format === 'wide' ? 88 : 110);
  const statH = format === 'wide' ? 102 : 142;
  drawRoundRect(ctx, bodyX, statTop, bodyW, statH, 6);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#9db4d2';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const metrics = [
    { val: fmtNum(stats.messages), lbl: 'MESSAGES SENT', col: '#0a246a' },
    { val: fmtNum(stats.tapbacks), lbl: 'TAPBACKS', col: '#c84900' },
    { val: fmtNum(stats.photos), lbl: 'CAMERA ROLL PHOTOS', col: '#137a46' },
  ];
  const colW = bodyW / 3;
  metrics.forEach((m, idx) => {
    const cx = bodyX + colW * idx + colW / 2;
    if (idx > 0) {
      ctx.strokeStyle = '#dde5f0';
      ctx.beginPath();
      ctx.moveTo(bodyX + colW * idx, statTop + 18);
      ctx.lineTo(bodyX + colW * idx, statTop + statH - 18);
      ctx.stroke();
    }
    ctx.fillStyle = m.col;
    ctx.font = `800 ${format === 'wide' ? 38 : 50}px "Trebuchet MS", Tahoma, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(m.val, cx, statTop + statH * 0.43);
    ctx.fillStyle = '#5c6b82';
    ctx.font = `700 ${format === 'wide' ? 12 : 14}px Tahoma, sans-serif`;
    ctx.fillText(m.lbl, cx, statTop + statH * 0.78);
  });

  // 365-Day Waveform Panel
  const waveTop = statTop + statH + (format === 'wide' ? 18 : 28);
  const waveH = format === 'wide' ? 132 : 210;
  drawRoundRect(ctx, bodyX, waveTop, bodyW, waveH, 6);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#9db4d2';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#0a246a';
  ctx.font = `700 ${format === 'wide' ? 14 : 17}px Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`365-DAY ACTIVITY WAVEFORM`, bodyX + 16, waveTop + 13);
  ctx.fillStyle = '#c84900';
  ctx.textAlign = 'right';
  ctx.fillText(`Peak Month: ${stats.peakMonthName} (${fmtNum(stats.peakMonthCount)} msgs)`, bodyX + bodyW - 16, waveTop + 13);

  const daily = data.daily || [];
  const maxD = Math.max(1, ...daily.map(d => Number(d.total || 0)));
  const plotX = bodyX + 16;
  const plotY = waveTop + (format === 'wide' ? 42 : 52);
  const plotW = bodyW - 32;
  const plotH = waveH - (format === 'wide' ? 66 : 86);
  const barStep = plotW / Math.max(1, daily.length);
  for (let i = 0; i < daily.length; i++) {
    const v = Number(daily[i].total || 0);
    if (!v) continue;
    const bh = Math.max(2, (v / maxD) * plotH);
    const ratio = v / maxD;
    ctx.fillStyle = ratio > 0.6 ? '#c84900' : (ratio > 0.25 ? '#1d5bc4' : '#6c97d6');
    ctx.fillRect(plotX + i * barStep, plotY + plotH - bh, Math.max(1.5, barStep - 0.5), bh);
  }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  ctx.fillStyle = '#607087';
  ctx.font = `700 ${format === 'wide' ? 11 : 13}px Tahoma, sans-serif`;
  ctx.textAlign = 'center';
  for (let m = 0; m < 12; m++) {
    ctx.fillText(MONTHS[m], plotX + ((m + 0.5) / 12) * plotW, plotY + plotH + 8);
  }

  // Leaderboard Panel
  const lbTop = waveTop + waveH + (format === 'wide' ? 18 : 28);
  const footerH = format === 'wide' ? 28 : 42;
  const lbH = Math.max(120, (bodyY + bodyH - footerH) - lbTop);
  drawRoundRect(ctx, bodyX, lbTop, bodyW, lbH, 6);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#9db4d2';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#0a246a';
  ctx.font = `700 ${format === 'wide' ? 14 : 17}px Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('LEADERBOARD', bodyX + 16, lbTop + 14);
  ctx.fillStyle = '#5c6b82';
  ctx.textAlign = 'right';
  ctx.fillText(`${stats.activeDays} active days in ${year}`, bodyX + bodyW - 16, lbTop + 14);

  const maxRows = format === 'wide' ? 4 : 7;
  const topRows = stats.leaderboard.filter(r => r.count > 0).slice(0, maxRows);
  const maxC = Math.max(1, topRows[0]?.count || 1);
  const rowAreaTop = lbTop + (format === 'wide' ? 42 : 52);
  const rowH = Math.min(format === 'wide' ? 36 : 56, (lbH - (format === 'wide' ? 54 : 68)) / Math.max(1, topRows.length));

  topRows.forEach((r, idx) => {
    const ry = rowAreaTop + idx * rowH;
    const midY = ry + rowH * 0.45;
    const pct = Math.round((r.count / Math.max(1, stats.messages)) * 100);

    // Rank + color badge
    ctx.fillStyle = '#5c6b82';
    ctx.font = `700 ${format === 'wide' ? 13 : 16}px Tahoma, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`#${idx + 1}`, bodyX + 18, midY);

    const badgeW = Math.min(130, Math.max(30, ctx.measureText(r.label).width + 18));
    const badgeH = format === 'wide' ? 24 : 30;
    drawRoundRect(ctx, bodyX + 54, midY - badgeH / 2, badgeW, badgeH, 4);
    ctx.fillStyle = r.color;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${format === 'wide' ? 13 : 16}px Tahoma, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(r.label.slice(0, 14), bodyX + 54 + badgeW / 2, midY + 0.5);

    const trackX = bodyX + 54 + badgeW + 14;
    const numColW = format === 'wide' ? 115 : 140;
    const trackW = Math.max(80, bodyX + bodyW - numColW - trackX);
    const trackH = format === 'wide' ? 14 : 18;
    drawRoundRect(ctx, trackX, midY - trackH / 2, trackW, trackH, 3);
    ctx.fillStyle = '#eef3fa';
    ctx.fill();
    drawRoundRect(ctx, trackX, midY - trackH / 2, Math.max(8, (r.count / maxC) * trackW), trackH, 3);
    ctx.fillStyle = r.color;
    ctx.fill();

    ctx.fillStyle = '#162238';
    ctx.font = `700 ${format === 'wide' ? 13 : 16}px Tahoma, sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText(`${fmtNum(r.count)} (${pct}%)`, bodyX + bodyW - 18, midY);
  });

  // Footer
  ctx.fillStyle = '#4e5d75';
  ctx.font = `700 ${format === 'wide' ? 12 : 14}px Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`Peak Day: ${stats.maxDay.date || year} (${fmtNum(stats.maxDay.total)} msgs)`, bodyX + 4, bodyY + bodyH);
  ctx.textAlign = 'right';
  ctx.fillText('github.com/chunbucket/chatwrap', bodyX + bodyW - 4, bodyY + bodyH);
}

function renderGraphicAtlas(canvas, ctx, state, format) {
  const W = format === 'wide' ? 1280 : 1080;
  const H = format === 'wide' ? 720 : 1350;
  canvas.width = W;
  canvas.height = H;
  const { data, landGeo, cities, photoAssets, chatTitle, year, blissImg } = state;

  drawBlissBackdrop(ctx, W, H, blissImg);
  const pad = format === 'wide' ? 32 : 42;
  const { bodyX, bodyY, bodyW, bodyH } = drawXpFrame(
    ctx, pad, pad, W - pad * 2, H - pad * 2,
    `${chatTitle} ${year} · Atlas`,
    `${cities.length || 1} ${cities.length === 1 ? 'spot' : 'places'}`
  );

  ctx.fillStyle = '#0a246a';
  ctx.font = `800 ${format === 'wide' ? 32 : 44}px "Trebuchet MS", Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('Where We Went', bodyX + 4, bodyY);

  const cityListStr = cities.length
    ? cities.slice(0, 6).map(c => c.name).join(' · ')
    : `${fmtNum((data.photos || []).length)} camera roll moments from ${year}`;
  ctx.fillStyle = '#4e5d75';
  ctx.font = `700 ${format === 'wide' ? 15 : 19}px Tahoma, sans-serif`;
  ctx.fillText(cityListStr, bodyX + 4, bodyY + (format === 'wide' ? 40 : 54));

  const contentTop = bodyY + (format === 'wide' ? 72 : 94);
  const footerH = format === 'wide' ? 28 : 38;
  const contentH = bodyY + bodyH - footerH - contentTop;

  let mapX, mapY, mapW, mapH, stripX, stripY, stripW, stripH;
  if (format === 'wide') {
    mapX = bodyX; mapY = contentTop; mapW = Math.round(bodyW * 0.57); mapH = contentH;
    stripX = mapX + mapW + 16; stripY = contentTop; stripW = bodyW - mapW - 16; stripH = contentH;
  } else {
    mapX = bodyX; mapY = contentTop; mapW = bodyW; mapH = Math.round(contentH * 0.53);
    stripX = bodyX; stripY = mapY + mapH + 20; stripW = bodyW; stripH = contentH - mapH - 20;
  }

  // Projected MapQuest map
  const bounds = computeMapBounds(data.worldCities, mapW / Math.max(1, mapH));
  const proj = drawLandGeo(ctx, landGeo, mapX, mapY, mapW, mapH, bounds);
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 2;
  ctx.strokeRect(mapX, mapY, mapW, mapH);

  // Draw travel connectors + numbered pins
  const pinPts = cities.slice(0, 7).map((c, idx) => {
    const [px, py] = proj(c.lon, c.lat);
    return { ...c, px, py, idx: idx + 1 };
  });
  if (pinPts.length > 1) {
    ctx.save();
    ctx.strokeStyle = 'rgba(200, 73, 0, 0.58)';
    ctx.lineWidth = 2.4;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    pinPts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py)));
    ctx.stroke();
    ctx.restore();
  }
  for (const p of pinPts) {
    if (p.px < mapX + 12 || p.px > mapX + mapW - 12 || p.py < mapY + 12 || p.py > mapY + mapH - 12) continue;
    ctx.beginPath();
    ctx.arc(p.px, p.py, 11, 0, Math.PI * 2);
    ctx.fillStyle = '#c84900';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 11px Tahoma, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(p.idx), p.px, p.py + 0.5);

    // Label pill
    ctx.font = `700 ${format === 'wide' ? 12 : 14}px Tahoma, sans-serif`;
    const lblW = ctx.measureText(p.name).width + 14;
    const lx = Math.min(mapX + mapW - lblW - 8, Math.max(mapX + 8, p.px - lblW / 2));
    const ly = p.py + 15 + 22 < mapY + mapH ? p.py + 15 : p.py - 36;
    drawRoundRect(ctx, lx, ly, lblW, 22, 4);
    ctx.fillStyle = 'rgba(10, 36, 106, 0.88)';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.name, lx + lblW / 2, ly + 11.5);
  }

  // Polaroid photo strip (2x2 grid)
  const picks = photoAssets.slice(0, 4);
  const gap = 12;
  const cols = 2;
  const rows = 2;
  const cw = (stripW - gap) / cols;
  const ch = (stripH - gap) / rows;
  for (let i = 0; i < 4; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const px = stripX + col * (cw + gap);
    const py = stripY + row * (ch + gap);
    drawRoundRect(ctx, px, py, cw, ch, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#9db4d2';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const p = picks[i];
    const imgPad = 8;
    const capH = 26;
    if (p && p.img) {
      drawCoverImage(ctx, p.img, px + imgPad, py + imgPad, cw - imgPad * 2, ch - imgPad * 2 - capH, 1.0, 0.35);
      ctx.fillStyle = '#24324a';
      ctx.font = `700 ${format === 'wide' ? 11 : 13}px Tahoma, sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const cap = [p.date ? p.date.slice(5) : '', p.city && p.city !== 'Unmapped' ? p.city : ''].filter(Boolean).join(' · ') || `${year}`;
      ctx.fillText(cap.slice(0, 24), px + imgPad + 2, py + ch - capH / 2 - 2);
    } else {
      ctx.fillStyle = '#eef3fa';
      ctx.fillRect(px + imgPad, py + imgPad, cw - imgPad * 2, ch - imgPad * 2 - capH);
      ctx.fillStyle = '#7c8ca3';
      ctx.font = '700 12px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${chatTitle} · ${year}`, px + cw / 2, py + (ch - capH) / 2);
    }
  }

  ctx.fillStyle = '#4e5d75';
  ctx.font = `700 ${format === 'wide' ? 12 : 14}px Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`Coarse 0.1° EXIF-stripped atlas · ${fmtNum((data.photos || []).length)} photos`, bodyX + 4, bodyY + bodyH);
  ctx.textAlign = 'right';
  ctx.fillText('github.com/chunbucket/chatwrap', bodyX + bodyW - 4, bodyY + bodyH);
}

function renderGraphicManifesto(canvas, ctx, state, format) {
  const W = format === 'wide' ? 1280 : 1080;
  const H = format === 'wide' ? 720 : 1350;
  canvas.width = W;
  canvas.height = H;
  const { data, stats, chatTitle, year, blissImg } = state;

  drawBlissBackdrop(ctx, W, H, blissImg);
  const pad = format === 'wide' ? 32 : 42;
  const { bodyX, bodyY, bodyW, bodyH } = drawXpFrame(
    ctx, pad, pad, W - pad * 2, H - pad * 2,
    `${chatTitle} ${year} · Rules`,
    '05 Principles'
  );

  ctx.fillStyle = '#0a246a';
  ctx.font = `800 ${format === 'wide' ? 34 : 46}px "Trebuchet MS", Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('Unwritten Rules of the Chat', bodyX + 4, bodyY);

  const principles = (data.principles || []).slice(0, 5);
  const quoteText = (data.meta && data.meta.closingQuote) || `${fmtNum(stats.messages)} messages logged in ${year}.`;
  const quoteAttr = (data.meta && data.meta.closingAttr) || `${chatTitle} · ${year}`;

  const topY = bodyY + (format === 'wide' ? 52 : 70);
  const footerH = format === 'wide' ? 28 : 38;
  const availH = bodyY + bodyH - footerH - topY;

  if (format === 'wide') {
    const leftW = Math.round(bodyW * 0.6);
    const rightX = bodyX + leftW + 18;
    const rightW = bodyW - leftW - 18;

    // 5 crisp rule rows
    const rowH = Math.floor(availH / Math.max(1, principles.length || 1));
    if (principles.length) {
      principles.forEach((p, i) => {
        const ry = topY + i * rowH;
        drawRoundRect(ctx, bodyX, ry, leftW, rowH - 8, 5);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#9db4d2';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.fillStyle = '#c84900';
        ctx.font = '800 18px Tahoma, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(String(p.num || `0${i + 1}`), bodyX + 14, ry + 13);

        ctx.fillStyle = '#0a246a';
        ctx.font = '800 17px "Trebuchet MS", Tahoma, sans-serif';
        ctx.fillText(String(p.rule || '').slice(0, 48), bodyX + 50, ry + 13);

        ctx.fillStyle = '#47576e';
        ctx.font = '400 13px Tahoma, sans-serif';
        const dLines = wrapLines(ctx, p.detail || '', leftW - 64, 2);
        dLines.forEach((ln, li) => ctx.fillText(ln, bodyX + 50, ry + 38 + li * 17));
      });
    } else {
      drawRoundRect(ctx, bodyX, topY, leftW, availH, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.fillStyle = '#4e5d75';
      ctx.font = '700 18px Tahoma, sans-serif';
      ctx.fillText('Metadata-only archive — add principles in data/wrapped-data.json', bodyX + 20, topY + 24);
    }

    // Right yellow XP closing receipt card
    drawRoundRect(ctx, rightX, topY, rightW, availH - 8, 6);
    ctx.fillStyle = '#ffffe1';
    ctx.fill();
    ctx.strokeStyle = '#c8b45c';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#7a5c00';
    ctx.font = '800 13px Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('QUOTE OF THE YEAR', rightX + 22, topY + 22);

    ctx.fillStyle = '#122038';
    ctx.font = '800 26px "Trebuchet MS", Tahoma, sans-serif';
    const qLines = wrapLines(ctx, `“${quoteText}”`, rightW - 44, 7);
    qLines.forEach((ln, li) => ctx.fillText(ln, rightX + 22, topY + 58 + li * 34));

    ctx.fillStyle = '#c84900';
    ctx.font = '700 15px Tahoma, sans-serif';
    ctx.fillText(quoteAttr, rightX + 22, topY + availH - 58);
  } else {
    // Portrait 4:5 layout: Principles stack on top, big yellow Quote Receipt below
    const quoteH = 310;
    const listH = availH - quoteH - 22;
    const rowH = Math.floor(listH / Math.max(1, principles.length || 1));

    if (principles.length) {
      principles.forEach((p, i) => {
        const ry = topY + i * rowH;
        drawRoundRect(ctx, bodyX, ry, bodyW, rowH - 12, 6);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#9db4d2';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#c84900';
        ctx.font = '800 24px Tahoma, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(String(p.num || `0${i + 1}`), bodyX + 20, ry + 18);

        ctx.fillStyle = '#0a246a';
        ctx.font = '800 24px "Trebuchet MS", Tahoma, sans-serif';
        ctx.fillText(String(p.rule || '').slice(0, 44), bodyX + 68, ry + 18);

        ctx.fillStyle = '#47576e';
        ctx.font = '400 17px Tahoma, sans-serif';
        const dLines = wrapLines(ctx, p.detail || '', bodyW - 88, 2);
        dLines.forEach((ln, li) => ctx.fillText(ln, bodyX + 68, ry + 54 + li * 23));
      });
    } else {
      drawRoundRect(ctx, bodyX, topY, bodyW, listH, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.fillStyle = '#4e5d75';
      ctx.font = '700 20px Tahoma, sans-serif';
      ctx.fillText('Metadata-only archive — add principles in data/wrapped-data.json', bodyX + 24, topY + 28);
    }

    const qY = topY + listH + 14;
    drawRoundRect(ctx, bodyX, qY, bodyW, quoteH, 8);
    ctx.fillStyle = '#ffffe1';
    ctx.fill();
    ctx.strokeStyle = '#c8b45c';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.fillStyle = '#7a5c00';
    ctx.font = '800 15px Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('END OF LOG — QUOTE OF THE YEAR', bodyX + 26, qY + 24);

    ctx.fillStyle = '#122038';
    ctx.font = '800 32px "Trebuchet MS", Tahoma, sans-serif';
    const qLines = wrapLines(ctx, `“${quoteText}”`, bodyW - 52, 4);
    qLines.forEach((ln, li) => ctx.fillText(ln, bodyX + 26, qY + 62 + li * 42));

    ctx.fillStyle = '#c84900';
    ctx.font = '700 18px Tahoma, sans-serif';
    ctx.fillText(quoteAttr, bodyX + 26, qY + quoteH - 46);
  }

  ctx.fillStyle = '#4e5d75';
  ctx.font = `700 ${format === 'wide' ? 12 : 14}px Tahoma, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${fmtNum(stats.messages)} msgs · ${fmtNum(stats.tapbacks)} tapbacks · ${fmtNum(stats.photos)} photos`, bodyX + 4, bodyY + bodyH);
  ctx.textAlign = 'right';
  ctx.fillText('github.com/chunbucket/chatwrap', bodyX + bodyW - 4, bodyY + bodyH);
}

// =========================================================================
// 5-CHAPTER 1280x720 ANIMATED WRAPPED MOVIE RENDERER
// =========================================================================

function drawMovieFrame(ctx, t, state) {
  const { data, stats, landGeo, cities, photoAssets, chatTitle, year, blissImg } = state;
  const W = FILM_W;
  const H = FILM_H;

  drawBlissBackdrop(ctx, W, H, blissImg);

  // Subtle top cinematic film pill
  const ch = CHAPTERS.find(c => t >= c.start && t < c.end) || CHAPTERS[CHAPTERS.length - 1];
  const localT = clamp01((t - ch.start) / Math.max(0.001, ch.end - ch.start));

  // Soft cross-fade near chapter boundaries (keep intro visible right at t=0 so resting poster is crisp!)
  const fadeIn = ch.id === 'intro' ? 1 : clamp01((t - ch.start) / 0.35);
  const fadeOut = ch.id === 'outro' ? 1 : clamp01((ch.end - t) / 0.3);
  const alpha = Math.min(fadeIn, fadeOut);

  ctx.save();
  ctx.globalAlpha = alpha;

  if (ch.id === 'intro') {
    const drop = (1 - easeOutCubic(clamp01(localT * 2.2))) * 36;
    const winW = 860;
    const winH = 440;
    const wx = (W - winW) / 2;
    const wy = (H - winH) / 2 + drop;
    const { bodyX, bodyY, bodyW } = drawXpFrame(ctx, wx, wy, winW, winH, `${chatTitle} — ${year} Interactive Wrapped`, '127.0.0.1');

    ctx.fillStyle = '#0a246a';
    ctx.font = '800 66px "Trebuchet MS", Tahoma, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(chatTitle, wx + winW / 2, bodyY + 34);

    ctx.fillStyle = '#c84900';
    ctx.font = '800 28px "Trebuchet MS", Tahoma, sans-serif';
    ctx.fillText(`${year} WRAPPED`, wx + winW / 2, bodyY + 114);

    // Animated counters
    const cntProg = easeOutCubic(clamp01((localT - 0.18) / 0.55));
    const pills = [
      `${fmtNum(Math.round(stats.messages * cntProg))} texts`,
      `${fmtNum(Math.round(stats.tapbacks * cntProg))} tapbacks`,
      `${fmtNum(Math.round(stats.photos * cntProg))} photos`,
    ];
    const pillY = bodyY + 188;
    const pillW = 220;
    const gap = 24;
    const startX = wx + (winW - (pillW * 3 + gap * 2)) / 2;
    pills.forEach((txt, i) => {
      const px = startX + i * (pillW + gap);
      drawRoundRect(ctx, px, pillY, pillW, 64, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#9db4d2';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = i === 1 ? '#c84900' : (i === 2 ? '#137a46' : '#0a246a');
      ctx.font = '800 24px "Trebuchet MS", Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, px + pillW / 2, pillY + 33);
    });

    // Member badges row
    const shown = stats.leaderboard.slice(0, 8);
    ctx.font = '700 16px Tahoma, sans-serif';
    const bText = stats.leaderboard.length > 8
      ? `${stats.leaderboard.length} members in chat`
      : shown.map(m => m.label).join('  ·  ');
    ctx.fillStyle = '#4a5a72';
    ctx.textAlign = 'center';
    ctx.fillText(bText, wx + winW / 2, bodyY + 296);
  } else if (ch.id === 'stats') {
    const pad = 44;
    const { bodyX, bodyY, bodyW, bodyH } = drawXpFrame(ctx, pad, pad, W - pad * 2, H - pad * 2, `${chatTitle} ${year} — 365-Day Activity & Leaderboard`, ch.label);

    // Animated waveform sweep
    const sweep = easeInOutQuad(clamp01(localT * 1.45));
    const daily = data.daily || [];
    const maxD = Math.max(1, ...daily.map(d => Number(d.total || 0)));
    const wX = bodyX;
    const wY = bodyY + 6;
    const wW = bodyW;
    const wH = 200;
    drawRoundRect(ctx, wX, wY, wW, wH, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#9db4d2';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#0a246a';
    ctx.font = '700 16px Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`365-DAY WAVEFORM  ·  PEAK MONTH: ${stats.peakMonthName.toUpperCase()} (${fmtNum(stats.peakMonthCount)} MSGS)`, wX + 16, wY + 14);

    const plotX = wX + 18;
    const plotY = wY + 46;
    const plotW = wW - 36;
    const plotH = 122;
    const drawnDays = Math.floor(daily.length * sweep);
    const barStep = plotW / Math.max(1, daily.length);
    for (let i = 0; i < drawnDays; i++) {
      const v = Number(daily[i].total || 0);
      if (!v) continue;
      const bh = Math.max(2, (v / maxD) * plotH);
      ctx.fillStyle = (v / maxD) > 0.6 ? '#c84900' : ((v / maxD) > 0.25 ? '#1d5bc4' : '#6c97d6');
      ctx.fillRect(plotX + i * barStep, plotY + plotH - bh, Math.max(2, barStep - 0.5), bh);
    }

    // Animated leaderboard bars
    const lbY = wY + wH + 20;
    const lbH = bodyY + bodyH - lbY;
    drawRoundRect(ctx, bodyX, lbY, bodyW, lbH, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#9db4d2';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const rows = stats.leaderboard.filter(r => r.count > 0).slice(0, 6);
    const maxC = Math.max(1, rows[0]?.count || 1);
    const barProg = easeOutCubic(clamp01((localT - 0.12) / 0.62));
    const rh = Math.min(48, (lbH - 36) / Math.max(1, rows.length));
    rows.forEach((r, idx) => {
      const ry = lbY + 18 + idx * rh;
      const midY = ry + rh / 2;
      ctx.fillStyle = '#5c6b82';
      ctx.font = '700 15px Tahoma, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`#${idx + 1}`, bodyX + 18, midY);

      const bw = Math.min(140, Math.max(32, ctx.measureText(r.label).width + 20));
      drawRoundRect(ctx, bodyX + 54, midY - 13, bw, 26, 4);
      ctx.fillStyle = r.color;
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(r.label.slice(0, 14), bodyX + 54 + bw / 2, midY + 0.5);

      const tx = bodyX + 54 + bw + 16;
      const tw = bodyX + bodyW - 140 - tx;
      drawRoundRect(ctx, tx, midY - 8, tw, 16, 3);
      ctx.fillStyle = '#eef3fa';
      ctx.fill();
      drawRoundRect(ctx, tx, midY - 8, Math.max(6, (r.count / maxC) * tw * barProg), 16, 3);
      ctx.fillStyle = r.color;
      ctx.fill();

      ctx.fillStyle = '#162238';
      ctx.textAlign = 'right';
      ctx.fillText(fmtNum(Math.round(r.count * barProg)), bodyX + bodyW - 20, midY);
    });
  } else if (ch.id === 'atlas') {
    const pad = 44;
    const { bodyX, bodyY, bodyW, bodyH } = drawXpFrame(ctx, pad, pad, W - pad * 2, H - pad * 2, `${chatTitle} ${year} — MapQuest Atlas & Camera Roll`, ch.label);
    const mapW = Math.round(bodyW * 0.55);
    const bounds = computeMapBounds(data.worldCities, mapW / Math.max(1, bodyH));
    const proj = drawLandGeo(ctx, landGeo, bodyX, bodyY, mapW, bodyH, bounds);
    ctx.strokeStyle = '#7f9db9';
    ctx.lineWidth = 2;
    ctx.strokeRect(bodyX, bodyY, mapW, bodyH);

    // Animate city pins popping in sequentially
    const pinPts = cities.slice(0, 7).map((c, i) => {
      const [px, py] = proj(c.lon, c.lat);
      return { ...c, px, py, i };
    });
    pinPts.forEach((p, idx) => {
      const pop = easeOutCubic(clamp01((localT - idx * 0.1) / 0.18));
      if (pop <= 0) return;
      if (p.px < bodyX + 12 || p.px > bodyX + mapW - 12 || p.py < bodyY + 12 || p.py > bodyY + bodyH - 12) return;
      ctx.beginPath();
      ctx.arc(p.px, p.py, 11 * pop, 0, Math.PI * 2);
      ctx.fillStyle = '#c84900';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.font = '700 13px Tahoma, sans-serif';
      const lw = ctx.measureText(p.name).width + 14;
      const lx = Math.min(bodyX + mapW - lw - 8, Math.max(bodyX + 8, p.px - lw / 2));
      const ly = p.py + 16 + 22 < bodyY + bodyH ? p.py + 16 : p.py - 36;
      drawRoundRect(ctx, lx, ly, lw, 22, 4);
      ctx.fillStyle = 'rgba(10, 36, 106, 0.9)';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.name, lx + lw / 2, ly + 11);
    });

    // Right: animated Polaroid photo showcase with gentle Ken Burns zoom
    const rightX = bodyX + mapW + 20;
    const rightW = bodyW - mapW - 20;
    drawRoundRect(ctx, rightX, bodyY, rightW, bodyH, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#9db4d2';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const validPhotos = photoAssets.filter(p => p.img);
    if (validPhotos.length) {
      const slot = Math.min(validPhotos.length - 1, Math.floor(localT * validPhotos.length));
      const slotLocal = (localT * validPhotos.length) - slot;
      const cur = validPhotos[slot];
      const kbZoom = 1.0 + 0.08 * clamp01(slotLocal);
      drawCoverImage(ctx, cur.img, rightX + 14, bodyY + 14, rightW - 28, bodyH - 84, kbZoom, 0.35);

      ctx.fillStyle = '#0a246a';
      ctx.font = '800 20px "Trebuchet MS", Tahoma, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(String(cur.title || cur.city || `${year} Camera Roll`).slice(0, 34), rightX + 16, bodyY + bodyH - 58);
      ctx.fillStyle = '#5c6b82';
      ctx.font = '700 14px Tahoma, sans-serif';
      ctx.fillText([cur.date, cur.city && cur.city !== 'Unmapped' ? cur.city : ''].filter(Boolean).join(' · '), rightX + 16, bodyY + bodyH - 31);
    } else {
      ctx.fillStyle = '#4e5d75';
      ctx.font = '700 18px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${fmtNum(stats.photos)} moments from ${year}`, rightX + rightW / 2, bodyY + bodyH / 2);
    }
  } else if (ch.id === 'aim') {
    const pad = 44;
    const { bodyX, bodyY, bodyW, bodyH } = drawXpFrame(ctx, pad, pad, W - pad * 2, H - pad * 2, `${chatTitle} — 2004 AIM Highlights & Core Principles`, ch.label);
    const leftW = Math.round(bodyW * 0.54);
    const rightX = bodyX + leftW + 18;
    const rightW = bodyW - leftW - 18;

    // Left: 2004 AIM Chatroom lines typing in
    drawRoundRect(ctx, bodyX, bodyY, leftW, bodyH, 5);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#7f9db9';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const peak = (data.peakMoments || [])[0];
    ctx.fillStyle = '#0a246a';
    ctx.font = '800 18px "Trebuchet MS", Tahoma, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(peak ? `${peak.title} (${peak.date})` : '2004 AIM Highlights', bodyX + 16, bodyY + 14);

    if (peak && Array.isArray(peak.lines)) {
      const shownLines = peak.lines.slice(0, 8);
      const visibleCount = Math.max(1, Math.ceil(clamp01(localT * 1.45) * shownLines.length));
      let cy = bodyY + 52;
      for (let i = 0; i < visibleCount; i++) {
        const ln = shownLines[i];
        const col = (state.colors && state.colors[ln.who]) || '#004eb8';
        ctx.fillStyle = col;
        ctx.font = '800 15px Tahoma, sans-serif';
        ctx.fillText(`${ln.who}:`, bodyX + 16, cy);
        const nameW = Math.min(120, ctx.measureText(`${ln.who}: `).width + 6);
        ctx.fillStyle = '#162238';
        ctx.font = '400 15px Tahoma, sans-serif';
        const wrapped = wrapLines(ctx, `${ln.text}${ln.react ? `  [${ln.react}]` : ''}`, leftW - nameW - 34, 2);
        wrapped.forEach((wln, wi) => ctx.fillText(wln, bodyX + 16 + nameW, cy + wi * 20));
        cy += wrapped.length * 20 + 14;
        if (cy > bodyY + bodyH - 28) break;
      }
    }

    // Right: Core Principles card reveal
    drawRoundRect(ctx, rightX, bodyY, rightW, bodyH, 5);
    ctx.fillStyle = '#f8f6ec';
    ctx.fill();
    ctx.strokeStyle = '#9db4d2';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.fillStyle = '#c84900';
    ctx.font = '800 15px Tahoma, sans-serif';
    ctx.fillText('CORE PRINCIPLES', rightX + 18, bodyY + 16);

    const prs = (data.principles || []).slice(0, 5);
    const visPrs = Math.max(1, Math.ceil(clamp01((localT - 0.1) * 1.5) * Math.max(1, prs.length)));
    prs.slice(0, visPrs).forEach((p, idx) => {
      const py = bodyY + 50 + idx * 88;
      drawRoundRect(ctx, rightX + 14, py, rightW - 28, 76, 4);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#cfdbed';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = '#0a246a';
      ctx.font = '800 16px "Trebuchet MS", Tahoma, sans-serif';
      ctx.fillText(`${p.num || `0${idx + 1}`}  ${String(p.rule || '').slice(0, 36)}`, rightX + 26, py + 12);
      ctx.fillStyle = '#4e5d75';
      ctx.font = '400 13px Tahoma, sans-serif';
      const dl = wrapLines(ctx, p.detail || '', rightW - 52, 2);
      dl.forEach((d, di) => ctx.fillText(d, rightX + 26, py + 36 + di * 16));
    });
  } else {
    // Outro closing receipt card
    const winW = 940;
    const winH = 440;
    const wx = (W - winW) / 2;
    const wy = (H - winH) / 2;
    const { bodyX, bodyY, bodyW, bodyH } = drawXpFrame(ctx, wx, wy, winW, winH, `${chatTitle} // ${year} — End of Log`, 'chatwrap');

    drawRoundRect(ctx, bodyX, bodyY + 8, bodyW, bodyH - 54, 6);
    ctx.fillStyle = '#ffffe1';
    ctx.fill();
    ctx.strokeStyle = '#c8b45c';
    ctx.lineWidth = 2;
    ctx.stroke();

    const quote = (data.meta && data.meta.closingQuote) || `${fmtNum(stats.messages)} messages logged in ${year}.`;
    const attr = (data.meta && data.meta.closingAttr) || `${chatTitle} · ${year}`;
    ctx.fillStyle = '#101c30';
    ctx.font = '800 34px "Trebuchet MS", Tahoma, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const ql = wrapLines(ctx, `“${quote}”`, bodyW - 76, 4);
    const qStartY = bodyY + 56 + Math.max(0, (4 - ql.length) * 18);
    ql.forEach((ln, i) => ctx.fillText(ln, wx + winW / 2, qStartY + i * 44));

    ctx.fillStyle = '#c84900';
    ctx.font = '800 20px Tahoma, sans-serif';
    ctx.fillText(attr, wx + winW / 2, bodyY + bodyH - 86);

    ctx.fillStyle = '#4e5d75';
    ctx.font = '700 15px Tahoma, sans-serif';
    ctx.fillText(
      `${fmtNum(stats.messages)} texts · ${fmtNum(stats.tapbacks)} tapbacks · ${fmtNum(stats.photos)} photos · github.com/chunbucket/chatwrap`,
      wx + winW / 2,
      bodyY + bodyH - 22
    );
  }

  ctx.restore();

  // Bottom progress bar on film
  ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
  ctx.fillRect(0, H - 5, W, 5);
  ctx.fillStyle = '#34d058';
  ctx.fillRect(0, H - 5, W * clamp01(t / FILM_DURATION), 5);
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
  const chapterBtns = [...document.querySelectorAll('#share-chapters [data-chap]')];
  const fmtBtns = [...document.querySelectorAll('#share-fmt-toggle [data-fmt]')];

  const cardCanvases = [
    document.getElementById('share-card-1'),
    document.getElementById('share-card-2'),
    document.getElementById('share-card-3'),
  ];
  const cardMeta = [
    { key: 'receipt', title: '01 · Year Receipt', render: renderGraphicStats },
    { key: 'atlas', title: '02 · Atlas & Camera Roll', render: renderGraphicAtlas },
    { key: 'manifesto', title: '03 · Unwritten Rules', render: renderGraphicManifesto },
  ];

  const stats = computeStats(data, members, colors);
  const cities = summarizeCities(data.worldCities);
  const rawPhotoPicks = pickHighlightPhotos(data, 6);
  const slug = slugify(`${chatTitle}-${year}`);

  const state = {
    data,
    landGeo,
    members,
    colors,
    stats,
    cities,
    chatTitle,
    year,
    blissImg: null,
    photoAssets: rawPhotoPicks.map(p => ({ ...p, img: null })),
  };

  let cardFormat = 'portrait'; // 'portrait' | 'wide'
  let playing = false;
  let recording = false;
  let currentTime = 3.6; // crisp settled title-card poster frame (100% counters) before pressing Play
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
      const ctx = cv.getContext('2d');
      cardMeta[i].render(cv, ctx, state, cardFormat);
      cv.closest('.share-card')?.classList.toggle('is-wide', cardFormat === 'wide');
    });
  }

  function renderCurrentMovieFrame() {
    if (!fctx) return;
    drawMovieFrame(fctx, currentTime, state);
    if (filmScrub) filmScrub.value = String(Math.round((currentTime / FILM_DURATION) * 1000));
    if (filmTimeEl) filmTimeEl.textContent = `${fmtClock(currentTime)} / ${fmtClock(FILM_DURATION)}`;
    const ch = CHAPTERS.find(c => currentTime >= c.start && currentTime < c.end) || CHAPTERS[CHAPTERS.length - 1];
    if (filmChapEl) filmChapEl.textContent = ch.label;
    chapterBtns.forEach(b => b.classList.toggle('on', b.dataset.chap === ch.id));
  }

  function syncPlayBtn() {
    if (filmPlayBtn) filmPlayBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
    if (filmOverlay) filmOverlay.hidden = playing || useLocalMp4;
  }

  function stepMovie(now) {
    if (!playing) return;
    if (!lastFrameMs) lastFrameMs = now;
    const dt = Math.min(0.1, (now - lastFrameMs) / 1000);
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
      filmModeToggle.textContent = useLocalMp4 ? 'Switch to Live Reel' : 'Play Rendered MP4';
    }
    syncPlayBtn();
    if (!useLocalMp4) renderCurrentMovieFrame();
  }

  // Export live 1280x720 Canvas movie locally via MediaRecorder
  async function exportCanvasMovie() {
    if (recording || !filmCanvas || typeof MediaRecorder === 'undefined' || !filmCanvas.captureStream) {
      if (filmStatusEl) filmStatusEl.textContent = 'Browser video recording unavailable here — use PNG graphics or render MP4 locally.';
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
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_500_000 }) : new MediaRecorder(stream);
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };

    const donePromise = new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: mime || 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slug}-wrapped.${ext}`;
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
      if (filmStatusEl) filmStatusEl.textContent = `Recording local video (${fmtClock(currentTime)} / ${fmtClock(FILM_DURATION)})...`;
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
    if (filmStatusEl) filmStatusEl.textContent = `Saved ${slug}-wrapped.${ext} locally.`;
  }

  // Controls wiring
  const isPosterRest = () => !playing && Math.abs(currentTime - 3.6) < 0.05;
  if (filmPlayBtn) {
    filmPlayBtn.addEventListener('click', () => (playing ? pauseMovie() : startMovie(isPosterRest())));
  }
  if (filmOverlay) {
    filmOverlay.addEventListener('click', () => startMovie(isPosterRest()));
  }
  if (filmCanvas) {
    filmCanvas.addEventListener('click', () => (playing ? pauseMovie() : startMovie(isPosterRest())));
  }
  if (filmReplayBtn) {
    filmReplayBtn.addEventListener('click', () => startMovie(true));
  }
  chapterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      if (recording || useLocalMp4) return;
      const target = CHAPTERS.find(c => c.id === btn.dataset.chap);
      if (!target) return;
      currentTime = target.start + 0.8;
      renderCurrentMovieFrame();
    });
  });
  if (filmScrub) {
    filmScrub.addEventListener('input', () => {
      if (recording) return;
      pauseMovie();
      currentTime = (Number(filmScrub.value) / 1000) * FILM_DURATION;
      renderCurrentMovieFrame();
    });
  }
  if (filmExportBtn) {
    filmExportBtn.addEventListener('click', () => { void exportCanvasMovie(); });
  }
  if (filmModeToggle) {
    filmModeToggle.addEventListener('click', () => applyFilmMode(!useLocalMp4));
  }

  fmtBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      cardFormat = btn.dataset.fmt === 'wide' ? 'wide' : 'portrait';
      fmtBtns.forEach(b => {
        const on = b === btn;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
      renderAllCards();
    });
  });

  // Download PNG, Copy PNG, & Lightbox expand for each of the 3 graphics
  rootEl.querySelectorAll('.share-card').forEach((cardEl, idx) => {
    const cv = cardCanvases[idx];
    const meta = cardMeta[idx];
    if (!cv || !meta) return;

    const dlBtn = cardEl.querySelector('[data-share-act="download"]');
    const cpBtn = cardEl.querySelector('[data-share-act="copy"]');
    const stageEl = cardEl.querySelector('.share-card-stage');

    if (dlBtn) {
      dlBtn.addEventListener('click', () => {
        const url = cv.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slug}-${meta.key}-${cardFormat}.png`;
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
        // Graceful fallback: download PNG if clipboard image write is unavailable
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
          caption: `${chatTitle} ${year} — ${meta.title} (${cardFormat === 'wide' ? '1280×720' : '1080×1350'} PNG)`,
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

  // Initial synchronous render with vector fallback, then sharpen once Bliss + photos load
  renderAllCards();
  renderCurrentMovieFrame();

  Promise.all([
    loadImgAsync('assets/xp-bliss.jpg'),
    ...state.photoAssets.map(p => loadImgAsync(p.src)),
  ]).then(([bliss, ...imgs]) => {
    state.blissImg = bliss;
    imgs.forEach((im, i) => { state.photoAssets[i].img = im; });
    renderAllCards();
    renderCurrentMovieFrame();
  });

  // Check if a pre-rendered local MP4 film is available (e.g. media/wrapped-film.mp4 or scratch/wrapped-film.mp4)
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
