/**
 * 06 Share — Original 9:16 Windows XP / MapQuest / 2004 AIM Recap Film + 3 Share Graphics.
 * Ported directly from the original 60-second 1080x1920 Luna/Aero film engine,
 * generalized to work smoothly for any group chat in data/wrapped-data.json.
 */

const CW = 1080;
const CH = 1920;
const WIN_X = 24;
const WIN_Y = 20;
const WIN_W = 1032;
const WIN_H = 1836;
const CX = WIN_X + 26;
const CW_IN = WIN_W - 52;

const FILM_DURATION = 60;
const ACT1_END = 34;
const ACT2_END = 48;

const ACTS = [
  { id: 'map', label: '01 · Messages, Map & Photos', start: 0, end: ACT1_END },
  { id: 'aim', label: '02 · 2004 AIM Highlights', start: ACT1_END, end: ACT2_END },
  { id: 'principles', label: '03 · Core Principles', start: ACT2_END, end: FILM_DURATION },
];

const FONT_TITLE = '"Trebuchet MS", Tahoma, sans-serif';
const FONT_UI = 'Tahoma, "Trebuchet MS", sans-serif';
const MOS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MOS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
const easeInOut = (t) => {
  const u = clamp01(t);
  return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
};
const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');
const roundCoarse = (v) => Math.round(Number(v) * 10) / 10;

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

function mercY(lat) {
  const cl = Math.max(-56, Math.min(72, lat));
  return Math.log(Math.tan(Math.PI / 4 + (cl * Math.PI) / 360));
}

function dayOfYear(iso, year) {
  const s = String(iso || `${year}-01-01`).slice(0, 10);
  const d = new Date(`${s}T12:00:00`);
  const start = new Date(`${year}-01-01T12:00:00`);
  if (Number.isNaN(d.getTime()) || Number.isNaN(start.getTime())) return 0;
  return Math.max(0, Math.min(365, Math.round((d - start) / 86400000)));
}

function hexToRgb(hex) {
  const m = String(hex || '#004eb8').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return [0, 78, 184];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixHex(hex, targetRgb, t) {
  const [r, g, b] = hexToRgb(hex);
  const mr = Math.round(r + (targetRgb[0] - r) * t);
  const mg = Math.round(g + (targetRgb[1] - g) * t);
  const mb = Math.round(b + (targetRgb[2] - b) * t);
  return `rgb(${mr}, ${mg}, ${mb})`;
}

function derivePalette(hex) {
  return {
    ink: hex || '#004eb8',
    soft: mixHex(hex || '#004eb8', [255, 255, 255], 0.90),
    gel: [
      mixHex(hex || '#004eb8', [255, 255, 255], 0.42),
      hex || '#004eb8',
      mixHex(hex || '#004eb8', [10, 20, 44], 0.24),
    ],
  };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const [tl, tr, br, bl] = Array.isArray(r) ? r : [r, r, r, r];
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

function wrapLines(ctx, text, maxW) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxW && cur) {
      out.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function shortCity(name) {
  return String(name || '')
    .split(' / ')[0]
    .replace(/^New York City$/i, 'NYC')
    .replace(/^San Francisco$/i, 'SF')
    .replace(/^Los Angeles$/i, 'LA')
    .replace(/^Washington, D\.C\.$/i, 'DC')
    .replace(/^Hudson Valley$/i, 'Beacon');
}

function drawCenteredText(ctx, text, x, centerY) {
  const prevBase = ctx.textBaseline;
  ctx.textBaseline = 'alphabetic';
  const str = String(text ?? '');
  const m = ctx.measureText(str);
  const asc = Number.isFinite(m.actualBoundingBoxAscent) ? m.actualBoundingBoxAscent : 0;
  const desc = Number.isFinite(m.actualBoundingBoxDescent) ? m.actualBoundingBoxDescent : 0;
  const y = (asc || desc) ? centerY + (asc - desc) * 0.5 : centerY;
  ctx.fillText(str, x, y);
  ctx.textBaseline = prevBase;
}

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = src;
  });
}

// =========================================================================
// AUTHENTIC WINDOWS XP LUNA / AERO DRAWING PRIMITIVES (from original film)
// =========================================================================

function buildDesktopBackdropCache(blissImg, chatTitle, year, aimRunImg, xpFlagImg) {
  const off = document.createElement('canvas');
  off.width = CW;
  off.height = CH;
  const ctx = off.getContext('2d');

  // 1. Authentic Windows XP Bliss Photograph
  if (blissImg && blissImg.complete && blissImg.naturalWidth > 0) {
    const iw = blissImg.naturalWidth;
    const ih = blissImg.naturalHeight;
    const scale = Math.max(CW / iw, CH / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(blissImg, (CW - dw) * 0.5, CH - dh, dw, dh);
  } else {
    const sky = ctx.createLinearGradient(0, 0, 0, CH);
    sky.addColorStop(0, '#1c63c2');
    sky.addColorStop(0.68, '#7ab8f5');
    sky.addColorStop(0.70, '#5ea826');
    sky.addColorStop(1, '#2b7012');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, CW, CH);
  }

  // 2. Exact Windows XP Luna Blue Taskbar (46px tall)
  const tbH = 46;
  const tbY = CH - tbH;
  const tbG = ctx.createLinearGradient(0, tbY, 0, CH);
  tbG.addColorStop(0, '#3168d5');
  tbG.addColorStop(0.08, '#4993e6');
  tbG.addColorStop(0.18, '#245edb');
  tbG.addColorStop(0.55, '#2157d5');
  tbG.addColorStop(0.90, '#1941a5');
  tbG.addColorStop(1, '#14368a');
  ctx.fillStyle = tbG;
  ctx.fillRect(0, tbY, CW, tbH);

  // Curved Glossy Green XP "start" Pill Button
  const stW = 152;
  ctx.save();
  roundRectPath(ctx, -10, tbY, stW + 10, tbH, [0, 15, 15, 0]);
  ctx.clip();
  const stG = ctx.createLinearGradient(0, tbY, 0, CH);
  stG.addColorStop(0, '#8ae474');
  stG.addColorStop(0.14, '#4eb63e');
  stG.addColorStop(0.54, '#3c9c2d');
  stG.addColorStop(0.88, '#2f8821');
  stG.addColorStop(1, '#246f18');
  ctx.fillStyle = stG;
  ctx.fillRect(0, tbY, stW, tbH);
  ctx.restore();

  if (xpFlagImg && xpFlagImg.complete && xpFlagImg.naturalWidth > 0) {
    ctx.drawImage(xpFlagImg, 14, tbY + Math.round((tbH - 28) / 2), 28, 28);
  }
  const tbMidY = tbY + tbH / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(8, 52, 4, 0.85)';
  ctx.shadowBlur = 2;
  ctx.shadowOffsetX = 1;
  ctx.shadowOffsetY = 1;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = `italic 700 24px ${FONT_TITLE}`;
  drawCenteredText(ctx, 'start', 48, tbMidY);
  ctx.restore();

  // Pressed dark-blue taskbar window pill with AIM Running Man
  const pillLabel = `${chatTitle} — ${year}`.slice(0, 26);
  ctx.font = `700 16px ${FONT_UI}`;
  const pillW = Math.max(230, Math.min(340, ctx.measureText(pillLabel).width + 66));
  const pillY = tbY + 6;
  const pillH = tbH - 12;
  const pillMidY = pillY + pillH / 2;
  roundRectPath(ctx, stW + 14, pillY, pillW, pillH, 4);
  const pillG = ctx.createLinearGradient(0, pillY, 0, pillY + pillH);
  pillG.addColorStop(0, '#163fa3');
  pillG.addColorStop(1, '#245cd0');
  ctx.fillStyle = pillG;
  ctx.fill();
  ctx.strokeStyle = '#0d2b74';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (aimRunImg && aimRunImg.complete && aimRunImg.naturalWidth > 0) {
    ctx.drawImage(aimRunImg, stW + 24, Math.round(pillMidY - 11), 22, 22);
  }
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  drawCenteredText(ctx, pillLabel, stW + 52, pillMidY);

  // Authentic Sky-Blue XP System Tray on far right
  const trW = 140;
  const trG = ctx.createLinearGradient(0, tbY, 0, CH);
  trG.addColorStop(0, '#35aef9');
  trG.addColorStop(0.16, '#128ee8');
  trG.addColorStop(1, '#0b6bc2');
  ctx.fillStyle = trG;
  ctx.fillRect(CW - trW, tbY, trW, tbH);
  ctx.fillStyle = '#6ec9ff';
  ctx.fillRect(CW - trW, tbY, 2, tbH);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.font = `400 16px ${FONT_UI}`;
  drawCenteredText(ctx, '5:18 PM', CW - trW / 2, tbMidY);

  return off;
}

function drawAeroGelBar(ctx, x, y, w, h, frac, gelColors, segmented = false) {
  roundRectPath(ctx, x, y, w, h, 3);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = segmented ? '#686868' : '#7f9db9';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const innerW = Math.max(8, Math.round((w - 6) * clamp01(frac)));
  if (segmented) {
    const g = ctx.createLinearGradient(0, y + 2, 0, y + h - 2);
    g.addColorStop(0, '#acedad');
    g.addColorStop(0.14, '#7be47d');
    g.addColorStop(0.28, '#4cda50');
    g.addColorStop(0.42, '#2ed330');
    g.addColorStop(0.57, '#42d845');
    g.addColorStop(0.71, '#76e275');
    g.addColorStop(0.85, '#8fe791');
    g.addColorStop(1, '#d8f9d8');
    ctx.fillStyle = g;
    for (let bx = x + 3; bx < x + 3 + innerW; bx += 14) {
      const bw = Math.min(10, x + 3 + innerW - bx);
      if (bw > 1) ctx.fillRect(bx, y + 2.5, bw, h - 5);
    }
  } else {
    const g = ctx.createLinearGradient(0, y + 2, 0, y + h - 2);
    g.addColorStop(0, gelColors[0]);
    g.addColorStop(0.45, gelColors[1]);
    g.addColorStop(1, gelColors[2]);
    ctx.fillStyle = g;
    ctx.fillRect(x + 2, y + 2, innerW + 2, h - 4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.30)';
    ctx.fillRect(x + 2, y + 2, innerW + 2, (h - 4) * 0.4);
  }
}

function drawVistaAvatarTile(ctx, x, y, sz, label, gelColors) {
  roundRectPath(ctx, x, y, sz, sz, 4);
  const bg = ctx.createLinearGradient(0, y, 0, y + sz);
  bg.addColorStop(0, gelColors[0]);
  bg.addColorStop(1, gelColors[2]);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  const glyph = String(label || '?').trim();
  const short = glyph.length <= 3 ? glyph : glyph.slice(0, 1).toUpperCase();
  const scale = short.length >= 3 ? 0.36 : (short.length === 2 ? 0.44 : 0.54);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(sz * scale)}px ${FONT_UI}`;
  ctx.fillText(short, x + sz / 2, y + sz / 2 + 1);
}

function drawAeroWindow(ctx, state, x, y, w, h, title, breadcrumbText, rightTag) {
  // Soft drop shadow + authentic Luna blue border frame
  ctx.save();
  ctx.shadowColor = 'rgba(0, 16, 56, 0.44)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 9;
  roundRectPath(ctx, x, y, w, h, [12, 12, 3, 3]);
  ctx.fillStyle = '#0855dd';
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, x, y, w, h, [12, 12, 3, 3]);
  ctx.strokeStyle = '#00138c';
  ctx.lineWidth = 2;
  ctx.stroke();
  roundRectPath(ctx, x + 2, y + 2, w - 4, h - 4, [10, 10, 2, 2]);
  ctx.strokeStyle = '#166aee';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Exact Luna.msstyles Glossy Glass Titlebar (56px)
  const tbH = 56;
  ctx.save();
  roundRectPath(ctx, x + 1, y + 1, w - 2, tbH, [11, 11, 0, 0]);
  ctx.clip();
  const tbG = ctx.createLinearGradient(0, y, 0, y + tbH);
  tbG.addColorStop(0, '#0997ff');
  tbG.addColorStop(0.08, '#0053ee');
  tbG.addColorStop(0.40, '#0050ee');
  tbG.addColorStop(0.88, '#0066ff');
  tbG.addColorStop(0.95, '#005bff');
  tbG.addColorStop(1, '#003dd7');
  ctx.fillStyle = tbG;
  ctx.fillRect(x, y, w, tbH);
  ctx.restore();

  if (state.chatIconImg && state.chatIconImg.complete && state.chatIconImg.naturalWidth > 0) {
    ctx.drawImage(state.chatIconImg, x + 14, y + 13, 30, 30);
  } else if (state.aimRunImg && state.aimRunImg.complete && state.aimRunImg.naturalWidth > 0) {
    ctx.drawImage(state.aimRunImg, x + 14, y + 13, 30, 30);
  }

  ctx.save();
  ctx.shadowColor = '#0f1089';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 1.5;
  ctx.shadowOffsetY = 1.5;
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 22px ${FONT_TITLE}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(title || '').slice(0, 56), x + 52, y + tbH / 2 + 1);
  ctx.restore();

  // Real extracted Luna SVG glass caption buttons
  const btnSz = 34;
  const gap = 4;
  const btnY = y + Math.round((tbH - btnSz) / 2);
  const clsX = x + w - 12 - btnSz;
  const maxX = clsX - gap - btnSz;
  const minX = maxX - gap - btnSz;
  for (const [bx, img] of [[minX, state.xpMinImg], [maxX, state.xpMaxImg], [clsX, state.xpClsImg]]) {
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, bx, btnY, btnSz, btnSz);
    }
  }

  // Warm Classic Windows XP Luna Interior Chrome (#ECE9D8)
  const paneX = x + 6;
  const paneY = y + tbH;
  const paneW = w - 12;
  const paneH = h - tbH - 6;
  ctx.fillStyle = '#ece9d8';
  ctx.fillRect(paneX, paneY, paneW, paneH);

  // Authentic Windows XP Explorer Toolbar
  const mbH = 44;
  const mbG = ctx.createLinearGradient(0, paneY, 0, paneY + mbH);
  mbG.addColorStop(0, '#faf9f4');
  mbG.addColorStop(0.65, '#ece9d8');
  mbG.addColorStop(1, '#dfdac6');
  ctx.fillStyle = mbG;
  ctx.fillRect(paneX, paneY, paneW, mbH);
  ctx.fillStyle = '#aca899';
  ctx.fillRect(paneX, paneY + mbH - 1.5, paneW, 1.5);

  const navY = paneY + mbH / 2;
  for (const [nx, glyph] of [[paneX + 24, '◀'], [paneX + 56, '▶']]) {
    const ng = ctx.createRadialGradient(nx - 4, navY - 5, 2, nx, navY, 13.5);
    ng.addColorStop(0, '#b6f59e');
    ng.addColorStop(0.48, '#44b232');
    ng.addColorStop(1, '#267d18');
    ctx.fillStyle = ng;
    ctx.beginPath();
    ctx.arc(nx, navY, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1b5c12';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 12px ${FONT_UI}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph, nx + (glyph === '◀' ? -1 : 1), navY + 0.5);
  }

  // Right XP Orange-Topped Active Tab Pill
  ctx.font = `700 15px ${FONT_UI}`;
  const pillW = Math.max(114, Math.ceil(ctx.measureText(String(rightTag || '')).width) + 28);
  const pillH = 28;
  const pillX = paneX + paneW - pillW - 12;
  const pillY = navY - pillH / 2;

  // White XP Address Bar
  const bcX = paneX + 82;
  const bcW = Math.max(120, pillX - bcX - 10);
  const bcH = 28;
  const bcY = navY - bcH / 2;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(bcX, bcY, bcW, bcH);
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(bcX, bcY, bcW, bcH);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#142238';
  ctx.font = `400 16px ${FONT_UI}`;
  drawCenteredText(ctx, String(breadcrumbText || '').slice(0, 64), bcX + 12, navY);

  roundRectPath(ctx, pillX, pillY, pillW, pillH, 3);
  ctx.fillStyle = '#fcfcfe';
  ctx.fill();
  ctx.strokeStyle = '#919b9c';
  ctx.lineWidth = 1.3;
  ctx.stroke();
  ctx.fillStyle = '#e68b2c';
  ctx.fillRect(pillX + 1, pillY + 1, pillW - 2, 2);
  ctx.fillStyle = '#ffc73c';
  ctx.fillRect(pillX + 1, pillY + 3, pillW - 2, 2.5);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#003399';
  ctx.font = `700 15px ${FONT_UI}`;
  drawCenteredText(ctx, String(rightTag || ''), pillX + pillW / 2, navY + 1);

  return { paneX, paneY, paneW, paneH, contentTop: paneY + mbH };
}

function drawAeroStatusBar(ctx, paneX, sbY, paneW, sbH, footerText, rightText) {
  ctx.fillStyle = '#ece9d8';
  ctx.fillRect(paneX, sbY, paneW, sbH);
  ctx.fillStyle = '#aca899';
  ctx.fillRect(paneX, sbY, paneW, 1.5);

  const lW = Math.round(paneW * 0.72);
  ctx.strokeStyle = '#cbc6b2';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(paneX + 8, sbY + 5, lW, sbH - 10);
  ctx.strokeRect(paneX + lW + 14, sbY + 5, paneW - lW - 22, sbH - 10);

  const oy = sbY + sbH / 2;
  ctx.fillStyle = '#3ca818';
  ctx.beginPath();
  ctx.arc(paneX + 22, oy, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#1b5c12';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#1a2230';
  ctx.font = `400 15.5px ${FONT_UI}`;
  drawCenteredText(ctx, footerText, paneX + 36, oy);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#003399';
  ctx.font = `700 15px ${FONT_UI}`;
  drawCenteredText(ctx, rightText, paneX + paneW - 18, oy);
}

function drawAeroChartWell(ctx, x, y, w, h) {
  roundRectPath(ctx, x, y, w, h, 10);
  const bg = ctx.createLinearGradient(0, y, 0, y + h);
  bg.addColorStop(0, '#ffffff');
  bg.addColorStop(1, '#e8f4fd');
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = '#92b8de';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawAeroOceanWell(ctx, x, y, w, h) {
  roundRectPath(ctx, x, y, w, h, 10);
  const bg = ctx.createRadialGradient(x + w * 0.5, y + h * 0.28, 40, x + w * 0.5, y + h * 0.5, h * 0.78);
  bg.addColorStop(0, '#62c4fb');
  bg.addColorStop(0.55, '#2b8ee0');
  bg.addColorStop(1, '#1562b6');
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = '#5a9ed6';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawXpTaskPanel(ctx, x, y, w, h, headerLeft, headerRight = '') {
  const hdrH = 46;
  roundRectPath(ctx, x, y, w, h, [6, 6, 2, 2]);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.save();
  roundRectPath(ctx, x + 1, y + 1, w - 2, hdrH, [5, 5, 0, 0]);
  ctx.clip();
  const hg = ctx.createLinearGradient(x, y, x + w, y);
  hg.addColorStop(0, '#ffffff');
  hg.addColorStop(0.55, '#dce8fc');
  hg.addColorStop(1, '#bdd4f7');
  ctx.fillStyle = hg;
  ctx.fillRect(x + 1, y + 1, w - 2, hdrH);
  ctx.restore();

  ctx.strokeStyle = '#9bb6de';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x + 1, y + hdrH);
  ctx.lineTo(x + w - 1, y + hdrH);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#003399';
  ctx.font = `700 25px ${FONT_UI}`;
  ctx.fillText(String(headerLeft || '').slice(0, 48), x + 20, y + hdrH * 0.5 + 1);

  const cx = x + w - 28;
  const cy = y + hdrH * 0.5;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx, cy, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#8aa8d6';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#215dc6';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 14px ${FONT_UI}`;
  ctx.fillText('«', cx, cy - 0.5);

  if (headerRight) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#335790';
    ctx.font = `700 16px ${FONT_UI}`;
    ctx.fillText(headerRight, cx - 22, cy + 1);
  }
  return { bodyY: y + hdrH, bodyH: h - hdrH };
}

function drawColoredLine(ctx, state, line, x, y, baseColor, baseFont, boldFont) {
  const str = String(line || '');
  const parts = state.tokenRegex ? str.split(state.tokenRegex) : str.split(/(█+)/g);
  let cx = x;
  ctx.textAlign = 'left';
  const fMatch = String(baseFont || '').match(/(\d+(?:\.\d+)?)px/);
  const fSize = fMatch ? parseFloat(fMatch[1]) : 20;

  for (let idx = 0; idx < parts.length; idx++) {
    const part = parts[idx];
    if (!part) continue;
    if (/^█+$/.test(part)) {
      ctx.font = baseFont;
      const bw = Math.max(24, ctx.measureText(part).width * 0.78);
      const bh = Math.round(fSize * 0.92);
      const by = ctx.textBaseline === 'middle' ? (y - bh * 0.5) : (y + Math.round(fSize * 0.08));
      ctx.fillStyle = '#101620';
      roundRectPath(ctx, cx + 1, by, bw, bh, 2);
      ctx.fill();
      cx += bw + 3;
      continue;
    }
    const baseTok = part.replace(/['’]s$/, '');
    let tokColor = state.tokenColorMap.get(baseTok);
    // Avoid highlighting English "A", "I", or "You" followed by lowercase prose
    if (tokColor && (baseTok === 'A' || baseTok === 'I' || baseTok === 'You') && part === baseTok) {
      const nextPart = parts[idx + 1] || '';
      if (/^\s+[a-z]/.test(nextPart)) tokColor = null;
    }
    ctx.font = tokColor ? (boldFont || baseFont) : baseFont;
    ctx.fillStyle = tokColor || baseColor;
    ctx.fillText(part, cx, y);
    cx += ctx.measureText(part).width;
  }
  ctx.font = baseFont;
  ctx.fillStyle = baseColor;
}

// =========================================================================
// STATE & PRECOMPUTATION (Precomputed Mercator rings + auto flight arcs)
// =========================================================================

function precomputeLandRings(landGeo) {
  const rings = [];
  if (!landGeo || !Array.isArray(landGeo.features)) return rings;
  for (const feat of landGeo.features) {
    const g = feat.geometry;
    if (!g) continue;
    const polys = g.type === 'Polygon' ? [g.coordinates] : (g.type === 'MultiPolygon' ? g.coordinates : []);
    for (const poly of polys) {
      const ring = poly[0];
      if (!ring || ring.length < 3 || ring[0][1] < -60) continue;
      const flat = new Float32Array(ring.length * 2);
      for (let i = 0; i < ring.length; i++) {
        flat[i * 2] = ring[i][0];
        flat[i * 2 + 1] = mercY(ring[i][1]);
      }
      rings.push(flat);
    }
  }
  return rings;
}

function buildShareState({ data, landGeo, members, colors, chatTitle, year }) {
  const daily = Array.isArray(data.daily) ? data.daily : [];
  const totalMessages = Number(data.totals?.messages || daily.reduce((s, d) => s + Number(d.total || 0), 0));

  // Member palettes & lookup maps
  const paletteById = {};
  const tokenColorMap = new Map();
  const escapedTokens = [];
  for (const m of members) {
    const hex = colors[m.id] || m.color || '#004eb8';
    paletteById[m.id] = derivePalette(hex);
    for (const tok of [m.id, m.label]) {
      const t = String(tok || '').trim();
      if (t && !tokenColorMap.has(t)) {
        tokenColorMap.set(t, hex);
        escapedTokens.push(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      }
    }
  }
  escapedTokens.sort((a, b) => b.length - a.length);
  const tokenRegex = escapedTokens.length
    ? new RegExp(`(\\b(?:${escapedTokens.join('|')})(?:['’]s)?\\b|█+)`, 'g')
    : /(█+)/g;

  // Cumulative totals per day
  const cumTotal = [];
  const cumBy = {};
  for (const m of members) cumBy[m.id] = [];
  let acc = 0;
  const accM = {};
  for (const m of members) accM[m.id] = 0;
  let maxDayTotal = 1;
  for (const d of daily) {
    const dtot = Number(d.total || 0);
    if (dtot > maxDayTotal) maxDayTotal = dtot;
    acc += dtot;
    cumTotal.push(acc);
    for (const m of members) {
      accM[m.id] += Number(d[m.id] || 0);
      cumBy[m.id].push(accM[m.id]);
    }
  }

  // Top 3 members for the racing leaderboard (exact 3-row visual density of original film)
  const raceMembers = [...members]
    .sort((a, b) => (accM[b.id] || 0) - (accM[a.id] || 0))
    .slice(0, 3);
  const lbSpring = {};
  raceMembers.forEach((m, idx) => {
    lbSpring[m.id] = { rankY: idx, val: 0, bar: 0 };
  });

  // Landmarks (ensure 12 months cleanly aligned)
  const rawLandmarks = Array.isArray(data.landmarks) ? data.landmarks : [];
  const landmarks = [];
  for (let i = 0; i < 12; i++) {
    const mm = String(i + 1).padStart(2, '0');
    const found = rawLandmarks.find((l) => String(l.date || '').startsWith(`${year}-${mm}`)) || rawLandmarks[i];
    if (found) {
      landmarks.push({
        ...found,
        mIdx: i,
        dayIdx: dayOfYear(found.date || `${year}-${mm}-15`, year),
      });
    } else {
      landmarks.push({
        date: `${year}-${mm}-15`,
        title: `${FULL_MOS[i]} ${year}`,
        subtitle: (data.monthlySummaries && data.monthlySummaries[i]) || '',
        city: '',
        quote: '',
        quoteWho: '',
        photo: '',
        mIdx: i,
        dayIdx: dayOfYear(`${year}-${mm}-15`, year),
      });
    }
  }

  // Photos
  const allPhotos = (Array.isArray(data.photos) ? data.photos : []).map((p, i) => ({
    ...p,
    month: p.month || String(p.date || `${year}-01-01`).slice(0, 7),
    lat: p.lat != null && Number.isFinite(Number(p.lat)) ? roundCoarse(p.lat) : null,
    lon: p.lon != null && Number.isFinite(Number(p.lon)) ? roundCoarse(p.lon) : null,
    dayIdx: dayOfYear(p.date || `${year}-01-01`, year),
    tilt: (((i * 7 + (p.src ? p.src.length : 1)) % 9) - 4) * 0.02,
  })).sort((a, b) => a.dayIdx - b.dayIdx);
  const geoPhotos = allPhotos.filter((p) => p.lat != null && p.lon != null);

  // Flight arcs: use data.travelArcs when present, otherwise derive chronological city hops from geoPhotos!
  let arcs = (Array.isArray(data.travelArcs) ? data.travelArcs : [])
    .filter((a) => Number.isFinite(Number(a.lat1)) && Number.isFinite(Number(a.lon1)) && Number.isFinite(Number(a.lat2)) && Number.isFinite(Number(a.lon2)))
    .map((a) => ({
      ...a,
      lat1: roundCoarse(a.lat1),
      lon1: roundCoarse(a.lon1),
      lat2: roundCoarse(a.lat2),
      lon2: roundCoarse(a.lon2),
      dayIdx: dayOfYear(a.date || `${year}-01-01`, year),
    }));

  if (!arcs.length && geoPhotos.length > 1) {
    let prev = geoPhotos[0];
    for (let i = 1; i < geoPhotos.length; i++) {
      const cur = geoPhotos[i];
      const dist = Math.hypot(cur.lat - prev.lat, cur.lon - prev.lon);
      if (dist >= 1.8) {
        arcs.push({
          who: cur.who || members[0]?.id || '',
          date: cur.date,
          from: prev.city || '',
          to: cur.city || '',
          lat1: prev.lat,
          lon1: prev.lon,
          lat2: cur.lat,
          lon2: cur.lon,
          dayIdx: cur.dayIdx,
        });
        prev = cur;
        if (arcs.length >= 22) break;
      }
    }
  }

  // Smooth camera waypoints per month (exact algorithm from original film!)
  const fallbackCenter = geoPhotos.length
    ? {
        lon: roundCoarse(geoPhotos.reduce((s, p) => s + p.lon, 0) / geoPhotos.length),
        lat: roundCoarse(geoPhotos.reduce((s, p) => s + p.lat, 0) / geoPhotos.length),
        zoom: 1.8,
      }
    : { lon: -42, lat: 34, zoom: 1.25 };

  let lastValidCam = { ...fallbackCenter };
  const monthCameras = landmarks.map((_, i) => {
    const mm = String(i + 1).padStart(2, '0');
    const moPts = geoPhotos.filter((p) => p.month === `${year}-${mm}`);
    if (!moPts.length) return { ...lastValidCam };
    const lons = moPts.map((p) => p.lon);
    const lats = moPts.map((p) => p.lat);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const spanLon = maxLon - minLon;
    const spanLat = maxLat - minLat;
    let cam;
    if (spanLon < 1.2 && spanLat < 1.2) {
      cam = {
        lon: roundCoarse((minLon + maxLon) * 0.5),
        lat: roundCoarse((minLat + maxLat) * 0.5 - 1.2),
        zoom: 3.1,
      };
    } else {
      const zLon = 185 / Math.max(24, spanLon);
      const zLat = 95 / Math.max(18, spanLat);
      cam = {
        lon: roundCoarse((minLon + maxLon) * 0.5),
        lat: roundCoarse((minLat + maxLat) * 0.5 - 2.5),
        zoom: Math.max(1.06, Math.min(2.85, Math.min(zLon, zLat))),
      };
    }
    lastValidCam = cam;
    return cam;
  });

  // Overview camera for static Share Graphic 01 (frames all mapped spots cleanly)
  let overviewCam = { ...fallbackCenter };
  if (geoPhotos.length) {
    const lons = geoPhotos.map((p) => p.lon);
    const lats = geoPhotos.map((p) => p.lat);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const spanLon = Math.max(24, maxLon - minLon);
    const spanLat = Math.max(18, maxLat - minLat);
    overviewCam = {
      lon: roundCoarse((minLon + maxLon) * 0.5),
      lat: roundCoarse((minLat + maxLat) * 0.5 - 3.0),
      zoom: Math.max(1.06, Math.min(2.8, Math.min(195 / spanLon, 98 / spanLat))),
    };
  }

  // Filmstrip balanced subset (up to 160 photos across all months)
  const filmstripPhotos = [];
  const step = Math.max(1, Math.floor(allPhotos.length / 160));
  for (let i = 0; i < allPhotos.length; i += step) filmstripPhotos.push(allPhotos[i]);

  // Preload list (landmarks, highlights, filmstrip, and one photo per city per month)
  const preloadSet = new Set();
  for (const l of landmarks) if (l.photo) preloadSet.add(l.photo);
  for (const pm of (data.peakMoments || [])) if (pm.photo) preloadSet.add(pm.photo);
  for (const p of filmstripPhotos) if (p.src) preloadSet.add(p.src);
  const seenMoCity = new Set();
  for (const p of geoPhotos) {
    const k = `${p.month}:${p.city || ''}`;
    if (!seenMoCity.has(k)) {
      seenMoCity.add(k);
      if (p.src) preloadSet.add(p.src);
    }
  }

  // Active months (skip empty 0-message/0-photo lead-in months on partial-year chats!)
  const activeMonths = [];
  for (let m = 0; m < 12; m++) {
    const mm = `${year}-${String(m + 1).padStart(2, '0')}`;
    const hasMsgs = daily.some((d) => String(d.date || '').startsWith(mm) && Number(d.total || 0) > 0);
    const hasPhotos = allPhotos.some((p) => p.month === mm);
    if (hasMsgs || hasPhotos) activeMonths.push(m);
  }
  const timelineMonths = activeMonths.length ? activeMonths : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

  // Pick the richest active month for the static Share Graphic 01 card
  let bestPosterMonth = timelineMonths[timelineMonths.length - 1];
  for (let idx = timelineMonths.length - 1; idx >= 0; idx--) {
    const i = timelineMonths[idx];
    if (landmarks[i] && (landmarks[i].photo || landmarks[i].quote)) {
      bestPosterMonth = i;
      break;
    }
  }

  return {
    data,
    members,
    raceMembers,
    colors,
    paletteById,
    tokenColorMap,
    tokenRegex,
    chatTitle,
    year,
    totalMessages,
    daily,
    maxDayTotal,
    cumTotal,
    cumBy,
    lbSpring,
    landmarks,
    timelineMonths,
    monthlySummaries: Array.isArray(data.monthlySummaries) ? data.monthlySummaries : [],
    allPhotos,
    geoPhotos,
    filmstripPhotos,
    arcs,
    peakMoments: Array.isArray(data.peakMoments) ? data.peakMoments.slice(0, 5) : [],
    principles: Array.isArray(data.principles) ? data.principles.slice(0, 5) : [],
    monthCameras,
    overviewCam,
    bestPosterMonth,
    landRings: precomputeLandRings(landGeo),
    preloadSrcs: [...preloadSet],
    imgCache: new Map(),
    blissImg: null,
    xpMinImg: null,
    xpMaxImg: null,
    xpClsImg: null,
    aimRunImg: null,
    chatIconImg: null,
    xpFlagImg: null,
    desktopCache: null,
  };
}

// =========================================================================
// ACT 01: MESSAGES, MAP & PHOTOS (0:00 -> 0:34, exact original flow!)
// =========================================================================

function sampleAct1(state, localT) {
  const { daily, monthCameras, timelineMonths, year } = state;
  const count = timelineMonths.length;
  const u = clamp01(localT / ACT1_END);
  const segFloat = u * count;
  const slotIdx = Math.min(count - 1, Math.floor(segFloat));
  const mIdx = timelineMonths[slotIdx];
  const prevMIdx = slotIdx === 0 ? mIdx : timelineMonths[slotIdx - 1];
  const inMo = clamp01(segFloat - slotIdx);
  const prevCam = monthCameras[prevMIdx];
  const curCam = monthCameras[mIdx];
  const travelFrac = 0.28;
  const k = inMo < travelFrac ? easeInOut(inMo / travelFrac) : 1;
  const lonJump = Math.abs(curCam.lon - prevCam.lon);
  const arcDip = (inMo < travelFrac && lonJump > 30)
    ? Math.sin((inMo / travelFrac) * Math.PI) * Math.min(0.85, lonJump / 110)
    : 0;

  const moStartDay = dayOfYear(`${year}-${String(mIdx + 1).padStart(2, '0')}-01`, year);
  const moEndDay = mIdx < 11
    ? dayOfYear(`${year}-${String(mIdx + 2).padStart(2, '0')}-01`, year) - 1
    : Math.max(0, daily.length - 1);
  const dayPos = moStartDay + (moEndDay - moStartDay) * inMo;
  const cardAlpha = inMo < 0.10
    ? easeOutCubic(inMo / 0.10)
    : (inMo > 0.92 && slotIdx < count - 1 ? Math.max(0, (1 - inMo) / 0.08) : 1);

  return {
    mIdx,
    inMo,
    dayPos,
    cardAlpha,
    cam: {
      lon: prevCam.lon + (curCam.lon - prevCam.lon) * k,
      lat: prevCam.lat + (curCam.lat - prevCam.lat) * k,
      zoom: Math.max(1.04, prevCam.zoom + (curCam.zoom - prevCam.zoom) * k - arcDip),
    },
  };
}

function resolveMilestonePhoto(state, lm, activeMoKey) {
  if (!lm) return null;
  const { allPhotos, year } = state;
  const moPhotos = allPhotos.filter((p) => p.month === activeMoKey && p.src);
  if (lm.photo) {
    // Keep explicit landmark photo when it already belongs to this month and matches the milestone city/caption
    const exactPh = moPhotos.find((p) => p.src === lm.photo);
    const lmCity = String(lm.city || '').trim().toLowerCase();
    const hasCustomCaption = Boolean(String(lm.photoCaption || '').trim());
    if (hasCustomCaption || !moPhotos.length || !lmCity || lmCity === 'unmapped') {
      return lm.photo;
    }
    if (exactPh && String(exactPh.city || '').trim().toLowerCase() === lmCity) {
      return lm.photo;
    }
    // Otherwise prefer a same-month photo that matches both the milestone city and closest date
    const anchorDay = dayOfYear(lm.quoteDate || lm.date || `${activeMoKey}-15`, year);
    const cityMatches = moPhotos.filter((p) => String(p.city || '').trim().toLowerCase() === lmCity);
    if (cityMatches.length) {
      cityMatches.sort((a, b) => (
        Math.abs(a.dayIdx - anchorDay) - Math.abs(b.dayIdx - anchorDay)
        || (b.reacts || 0) - (a.reacts || 0)
      ));
      return cityMatches[0].src;
    }
    return lm.photo;
  }
  if (!moPhotos.length) return null;
  const anchorDay = dayOfYear(lm.quoteDate || lm.date || `${activeMoKey}-15`, year);
  const lmCity = String(lm.city || '').trim().toLowerCase();
  const ranked = [...moPhotos].sort((a, b) => {
    const aCity = lmCity && lmCity !== 'unmapped' && String(a.city || '').trim().toLowerCase() === lmCity ? 0 : 1;
    const bCity = lmCity && lmCity !== 'unmapped' && String(b.city || '').trim().toLowerCase() === lmCity ? 0 : 1;
    if (aCity !== bCity) return aCity - bCity;
    return Math.abs(a.dayIdx - anchorDay) - Math.abs(b.dayIdx - anchorDay) || (b.reacts || 0) - (a.reacts || 0);
  });
  return ranked[0].src;
}

function computeFilmstripScrollX(filmstripPhotos, activeMoKey, inMo, stepW, vpW, staticPoster) {
  const totalW = filmstripPhotos.length * stepW;
  const maxScroll = Math.max(0, totalW - vpW);
  if (maxScroll <= 0 || !filmstripPhotos.length) return 0;

  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = 0; i < filmstripPhotos.length; i++) {
    if (filmstripPhotos[i].month === activeMoKey) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }
  if (firstIdx === -1) {
    // Fallback: align to the closest preceding photo in chronological order
    let nearest = 0;
    for (let i = 0; i < filmstripPhotos.length; i++) {
      if (String(filmstripPhotos[i].month || '') <= activeMoKey) nearest = i;
      else break;
    }
    firstIdx = nearest;
    lastIdx = nearest;
  }
  const startScroll = Math.max(0, Math.min(maxScroll, firstIdx * stepW - 12));
  const endScroll = Math.max(startScroll, Math.min(maxScroll, (lastIdx + 1) * stepW - vpW + 12));
  return staticPoster ? startScroll : (startScroll + (endScroll - startScroll) * clamp01(inMo));
}

function drawWindowFrame(ctx, state, title, breadcrumb, rightDate, progress01) {
  if (state.desktopCache) {
    ctx.drawImage(state.desktopCache, 0, 0);
  } else {
    ctx.fillStyle = '#245edb';
    ctx.fillRect(0, 0, CW, CH);
  }
  const { contentTop } = drawAeroWindow(ctx, state, WIN_X, WIN_Y, WIN_W, WIN_H, title, breadcrumb, rightDate);
  drawAeroGelBar(ctx, CX, contentTop + 14, CW_IN, 16, progress01, ['#7ce068', '#3ca62c', '#267d18'], true);
  drawAeroStatusBar(
    ctx,
    WIN_X + 6,
    WIN_Y + WIN_H - 46,
    WIN_W - 12,
    40,
    `100% local · ${fmtNum(state.allPhotos.length)} photos · ${fmtNum(state.totalMessages)} texts`,
    `${state.chatTitle} · ${state.year}`
  );
  ctx.textBaseline = 'top';
}

function drawLeaderboard(ctx, state, dIdx, dt, topY, snap = false) {
  const { raceMembers, cumBy, paletteById, lbSpring } = state;
  if (!raceMembers.length) return;

  const liveRows = raceMembers.map((m) => ({
    id: m.id,
    label: m.label || m.id,
    val: (cumBy[m.id] && cumBy[m.id][dIdx]) || 0,
  }));
  const sorted = [...liveRows].sort((a, b) => b.val - a.val);
  const leaderVal = Math.max(1, sorted[0].val);
  const totalVal = Math.max(1, liveRows.reduce((s, r) => s + r.val, 0));

  const lbEase = snap ? 1 : Math.min(1, dt * 11);
  const valEase = snap ? 1 : Math.min(1, dt * 18);
  sorted.forEach((row, rankIdx) => {
    const sp = lbSpring[row.id];
    if (!sp) return;
    sp.rankY += (rankIdx - sp.rankY) * lbEase;
    sp.val += (row.val - sp.val) * valEase;
    sp.bar += (row.val / leaderVal - sp.bar) * lbEase;
  });

  const hasLongNames = raceMembers.some((m) => String(m.label || m.id).length > 3);
  const rowH = 52;
  const rowStep = 59;
  const lbBarX = CX + (hasLongNames ? 216 : 136);
  const lbBarW = CX + CW_IN - 208 - lbBarX;

  for (const row of liveRows) {
    const sp = lbSpring[row.id];
    if (!sp) continue;
    const pal = paletteById[row.id] || derivePalette('#004eb8');
    const ry = topY + sp.rankY * rowStep;
    const rankNum = Math.round(sp.rankY) + 1;
    const sharePct = Math.round((row.val / totalVal) * 100);

    roundRectPath(ctx, CX, ry, CW_IN, rowH, 4);
    ctx.fillStyle = rankNum === 1 ? pal.soft : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = rankNum === 1 ? pal.ink : '#7f9db9';
    ctx.lineWidth = rankNum === 1 ? 2 : 1.5;
    ctx.stroke();

    const cy = ry + rowH / 2;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 18px ${FONT_UI}`;
    ctx.fillStyle = rankNum === 1 ? '#003399' : '#586474';
    ctx.fillText(`#${rankNum}`, CX + 18, cy);

    drawVistaAvatarTile(ctx, CX + 62, cy - 17, 34, row.label, pal.gel);
    if (hasLongNames) {
      ctx.fillStyle = pal.ink;
      ctx.font = `700 17px ${FONT_UI}`;
      ctx.fillText(String(row.label).slice(0, 10), CX + 106, cy);
    }

    drawAeroGelBar(ctx, lbBarX, cy - 9, Math.max(120, lbBarW), 18, sp.bar, pal.gel);

    ctx.textAlign = 'right';
    ctx.font = `700 21px ${FONT_UI}`;
    ctx.fillStyle = '#003399';
    ctx.fillText(fmtNum(Math.round(sp.val)), CX + CW_IN - 84, cy);

    ctx.font = `700 17px ${FONT_UI}`;
    ctx.fillStyle = '#4c5664';
    ctx.fillText(`${sharePct}%`, CX + CW_IN - 18, cy);
  }
  ctx.textBaseline = 'top';
}

function drawAct1(ctx, state, localT, dt, opts = {}) {
  const staticPoster = Boolean(opts.staticPoster);
  const { daily, cumTotal, landmarks, monthlySummaries, landRings, arcs, geoPhotos, allPhotos, filmstripPhotos, imgCache, colors, chatTitle, year } = state;

  let mIdx;
  let inMo;
  let dayPos;
  let cardAlpha;
  let cam;

  if (staticPoster) {
    mIdx = state.bestPosterMonth;
    inMo = 0;
    dayPos = Math.max(0, daily.length - 1);
    cardAlpha = 1;
    cam = state.overviewCam;
  } else {
    const sample = sampleAct1(state, localT);
    mIdx = sample.mIdx;
    inMo = sample.inMo;
    dayPos = sample.dayPos;
    cardAlpha = sample.cardAlpha;
    cam = sample.cam;
  }

  const dIdx = Math.max(0, Math.min(Math.max(0, daily.length - 1), Math.floor(dayPos)));
  const curDay = daily[dIdx] || { date: `${year}-12-31`, total: 0 };
  const lm = landmarks[mIdx];

  drawWindowFrame(
    ctx,
    state,
    `${chatTitle} ${year} — Messages, Map & Photos`,
    `${chatTitle} ${year}  \\  Messages, Map & Photos`,
    String(curDay.date || `${year}-12-31`).replace(/-/g, '.'),
    staticPoster ? 1 : localT / FILM_DURATION
  );

  // Giant Odometer + Daily Burst Readout
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#003399';
  ctx.font = `700 46px ${FONT_UI}`;
  const msgStr = fmtNum(cumTotal[dIdx] || 0);
  ctx.fillText(msgStr, CX, 190);
  const msgW = ctx.measureText(msgStr).width;
  ctx.fillStyle = '#4c5664';
  ctx.font = `700 18px ${FONT_UI}`;
  ctx.fillText('TOTAL MESSAGES', CX + msgW + 14, 214);

  const avgPerDay = Math.round((cumTotal[dIdx] || 0) / Math.max(1, dIdx + 1));
  ctx.textAlign = 'right';
  ctx.fillStyle = Number(curDay.total || 0) >= Math.max(25, avgPerDay * 2) ? '#c84900' : '#003399';
  ctx.font = `700 20px ${FONT_UI}`;
  ctx.fillText(`+${fmtNum(curDay.total || 0)} TODAY  ·  ${fmtNum(avgPerDay)}/DAY AVG`, CX + CW_IN, 212);

  drawLeaderboard(ctx, state, dIdx, dt, 246, staticPoster || opts.snapSprings);

  // Classic XP Yellow Monthly Summary Strip
  const sumY = 428;
  const sumH = 56;
  ctx.fillStyle = '#ffffe1';
  ctx.fillRect(CX, sumY, CW_IN, sumH);
  ctx.strokeStyle = '#9c9874';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(CX, sumY, CW_IN, sumH);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1;
  ctx.strokeRect(CX + 1, sumY + 1, CW_IN - 2, sumH - 2);

  ctx.fillStyle = '#1c63d8';
  ctx.beginPath();
  ctx.arc(CX + 22, sumY + sumH / 2, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 14px Georgia, serif';
  ctx.fillText('i', CX + 22, sumY + sumH / 2 + 0.5);

  const sumFont = `700 17.5px ${FONT_UI}`;
  ctx.font = sumFont;
  const sumRaw = monthlySummaries[mIdx] || `${FULL_MOS[mIdx]} ${year} — ${lm ? lm.title : ''}`;
  const allSumLines = wrapLines(ctx, sumRaw, CW_IN - 56);
  const sumLines = allSumLines.slice(0, 2);
  if (allSumLines.length > 2 && sumLines[1]) {
    let trimmed = sumLines[1].replace(/[\s,.;:-]+$/, '');
    while (trimmed.length > 8 && ctx.measureText(`${trimmed}…`).width > CW_IN - 56) {
      trimmed = trimmed.replace(/\s+\S*$/, '') || trimmed.slice(0, -1);
    }
    sumLines[1] = `${trimmed}…`;
  }
  if (sumLines.length === 1) {
    drawColoredLine(ctx, state, sumLines[0], CX + 44, sumY + sumH / 2, '#141d2a', sumFont, sumFont);
  } else if (sumLines.length >= 2) {
    drawColoredLine(ctx, state, sumLines[0], CX + 44, sumY + sumH / 2 - 11, '#141d2a', sumFont, sumFont);
    drawColoredLine(ctx, state, sumLines[1], CX + 44, sumY + sumH / 2 + 11, '#141d2a', sumFont, sumFont);
  }
  ctx.textBaseline = 'top';

  // Radiant Cerulean-Aqua MapQuest Ocean Well
  const mapX = CX;
  const mapY = 494;
  const mapW = CW_IN;
  const mapH = 886;
  drawAeroOceanWell(ctx, mapX, mapY, mapW, mapH);

  const MAP_CX = mapX + mapW * 0.5;
  const MAP_CY = mapY + mapH * 0.36;
  const scalePx = ((mapW * 0.94) / (Math.PI * 2)) * cam.zoom;
  const camMercY = mercY(cam.lat);
  const radScale = (Math.PI / 180) * scalePx;
  const proj = (lon, lat) => [
    MAP_CX + (lon - cam.lon) * radScale,
    MAP_CY - (mercY(lat) - camMercY) * scalePx,
  ];

  ctx.save();
  roundRectPath(ctx, mapX + 2, mapY + 2, mapW - 4, mapH - 4, 8);
  ctx.clip();

  // Graticule
  ctx.strokeStyle = 'rgba(255,255,255,0.20)';
  ctx.lineWidth = 1.1;
  ctx.setLineDash([4, 6]);
  for (let lo = -180; lo <= 180; lo += 30) {
    const gx = MAP_CX + (lo - cam.lon) * radScale;
    if (gx > mapX && gx < mapX + mapW) {
      ctx.beginPath();
      ctx.moveTo(gx, mapY);
      ctx.lineTo(gx, mapY + mapH);
      ctx.stroke();
    }
  }
  for (let la = -30; la <= 60; la += 30) {
    const gy = MAP_CY - (mercY(la) - camMercY) * scalePx;
    if (gy > mapY && gy < mapY + mapH) {
      ctx.beginPath();
      ctx.moveTo(mapX, gy);
      ctx.lineTo(mapX + mapW, gy);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);

  // MapQuest Continents (fast precomputed Mercator rings + coastal glow!)
  if (landRings.length) {
    const landGrad = ctx.createLinearGradient(mapX, mapY, mapX, mapY + mapH);
    landGrad.addColorStop(0, '#eef7df');
    landGrad.addColorStop(0.55, '#e2f1cd');
    landGrad.addColorStop(1, '#f4ebd0');

    const tracePath = () => {
      ctx.beginPath();
      for (let r = 0; r < landRings.length; r++) {
        const flat = landRings[r];
        for (let i = 0; i < flat.length; i += 2) {
          const x = MAP_CX + (flat[i] - cam.lon) * radScale;
          const y = MAP_CY - (flat[i + 1] - camMercY) * scalePx;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      }
    };

    ctx.save();
    ctx.lineJoin = 'round';
    tracePath();
    ctx.strokeStyle = 'rgba(140,236,255,0.44)';
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.fillStyle = landGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(54,118,68,0.85)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  }

  // Flight Arcs + Animated Airplane
  for (const a of arcs) {
    if (!staticPoster && a.dayIdx > dayPos) continue;
    const age = staticPoster ? 12 : (dayPos - a.dayIdx);
    const prog = staticPoster ? 1 : Math.min(1, (age + 0.8) / 4.0);
    const [x1, y1] = proj(a.lon1, a.lat1);
    const [x2, y2] = proj(a.lon2, a.lat2);
    const dist = Math.hypot(x2 - x1, y2 - y1);
    if (dist < 6) continue;
    const ctrlX = (x1 + x2) * 0.5;
    const ctrlY = (y1 + y2) * 0.5 - Math.min(155, dist * 0.26);
    const fresh = staticPoster || age < 26;
    const arcColor = colors[a.who] || '#0054e3';

    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.globalAlpha = fresh ? 0.82 : 0.22;
    ctx.lineWidth = fresh ? 5.6 : 2.8;
    ctx.beginPath();
    for (let s = 0; s <= 22; s++) {
      const u = (s / 22) * prog;
      const px = (1 - u) * (1 - u) * x1 + 2 * (1 - u) * u * ctrlX + u * u * x2;
      const py = (1 - u) * (1 - u) * y1 + 2 * (1 - u) * u * ctrlY + u * u * y2;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.strokeStyle = arcColor;
    ctx.globalAlpha = fresh ? 0.96 : 0.45;
    ctx.lineWidth = fresh ? 3.4 : 1.8;
    if (!fresh) ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (!staticPoster && (prog < 0.99 || age < 8)) {
      const u = prog;
      const hx = (1 - u) * (1 - u) * x1 + 2 * (1 - u) * u * ctrlX + u * u * x2;
      const hy = (1 - u) * (1 - u) * y1 + 2 * (1 - u) * u * ctrlY + u * u * y2;
      const ang = Math.atan2(
        2 * (1 - u) * (ctrlY - y1) + 2 * u * (y2 - ctrlY),
        2 * (1 - u) * (ctrlX - x1) + 2 * u * (x2 - ctrlX)
      );
      ctx.translate(hx, hy);
      ctx.rotate(ang);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = arcColor;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(11, 0); ctx.lineTo(2, -3); ctx.lineTo(-4, -10); ctx.lineTo(-6, -10);
      ctx.lineTo(-3, -2.5); ctx.lineTo(-10, -2); ctx.lineTo(-12, -5); ctx.lineTo(-11, 0);
      ctx.lineTo(-12, 5); ctx.lineTo(-10, 2); ctx.lineTo(-3, 2.5); ctx.lineTo(-6, 10);
      ctx.lineTo(-4, 10); ctx.lineTo(2, 3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Tilted Polaroid Photo Pins (synced to the active milestone month & photo during the film!)
  const activeMoKey = `${year}-${String(mIdx + 1).padStart(2, '0')}`;
  const milestonePhotoSrc = resolveMilestonePhoto(state, lm, activeMoKey);
  const seenCities = new Map();
  const collectPins = (restrictMonth) => {
    for (let i = geoPhotos.length - 1; i >= 0; i--) {
      const p = geoPhotos[i];
      if (restrictMonth && p.month !== activeMoKey) continue;
      if (!restrictMonth && !staticPoster && p.dayIdx > dayPos) continue;
      const ck = p.city || `${p.lat},${p.lon}`;
      if (!seenCities.has(ck)) {
        seenCities.set(ck, { ph: p, count: 1 });
      } else {
        const entry = seenCities.get(ck);
        entry.count++;
        if (milestonePhotoSrc && p.src === milestonePhotoSrc) {
          entry.ph = p;
        }
      }
    }
  };
  if (staticPoster) {
    collectPins(false);
  } else {
    collectPins(true);
    if (!seenCities.size) collectPins(false);
  }
  const lmCityKey = String(lm?.city || '').trim().toLowerCase();
  const orderedPins = [...seenCities.values()].sort((a, b) => {
    const aIsLm = lmCityKey && String(a.ph.city || '').trim().toLowerCase() === lmCityKey ? 0 : 1;
    const bIsLm = lmCityKey && String(b.ph.city || '').trim().toLowerCase() === lmCityKey ? 0 : 1;
    if (aIsLm !== bIsLm) return aIsLm - bIsLm;
    return b.count - a.count;
  });

  const pinBoxes = [];
  for (const { ph, count } of orderedPins.slice(0, 8)) {
    const im = imgCache.get(ph.src);
    const [px, py] = proj(ph.lon, ph.lat);
    if (px < mapX + 60 || px > mapX + mapW - 60 || py < mapY + 110 || py > mapY + mapH - 295) continue;
    const sz = 92;
    const fw = sz + 14;
    const fh = sz + 26;
    const fx = px - fw * 0.5;
    const fy = py - fh - 12;
    const b = { x1: fx - 6, y1: fy - 6, x2: fx + fw + 6, y2: fy + fh + 6 };
    if (pinBoxes.some((o) => !(b.x2 < o.x1 || b.x1 > o.x2 || b.y2 < o.y1 || b.y1 > o.y2))) continue;
    pinBoxes.push(b);

    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px, py - 14);
    ctx.stroke();

    ctx.fillStyle = colors[ph.who] || '#0054e3';
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.translate(px, fy + fh * 0.5);
    ctx.rotate(ph.tilt);
    ctx.shadowColor = 'rgba(0,22,60,0.40)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    roundRectPath(ctx, -fw * 0.5, -fh * 0.5, fw, fh, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = '#6f8fb0';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const ix = -sz * 0.5;
    const iy = -fh * 0.5 + 6;
    ctx.save();
    roundRectPath(ctx, ix, iy, sz, sz, 2);
    ctx.clip();
    if (im && im.complete && im.naturalWidth > 0) {
      const ar = im.naturalWidth / im.naturalHeight;
      let dw = sz;
      let dh = sz;
      let dx = ix;
      let dy = iy;
      if (ar > 1) { dw = sz * ar; dx = ix - (dw - sz) * 0.5; }
      else { dh = sz / ar; dy = iy - (dh - sz) * 0.5; }
      ctx.drawImage(im, dx, dy, dw, dh);
    } else {
      ctx.fillStyle = '#dce8f8';
      ctx.fillRect(ix, iy, sz, sz);
    }
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#18283e';
    ctx.font = `700 11.5px ${FONT_UI}`;
    const cShort = shortCity(ph.city || 'Spot');
    ctx.fillText(count > 1 ? `${cShort.slice(0, 8)} (${count})` : cShort.slice(0, 12), 0, fh * 0.5 - 8);
    ctx.restore();
  }

  // Vintage MapQuest® Atlas Badge + Scale Bar + Compass Rose
  const scaleMiles = Math.max(
    1,
    Math.round((68 / scalePx) * (180 / Math.PI) * 69.05 * Math.max(0.25, Math.cos((cam.lat * Math.PI) / 180)))
  );
  ctx.save();
  roundRectPath(ctx, mapX + 16, mapY + 14, 186, 42, 4);
  ctx.fillStyle = 'rgba(255,255,225,0.93)';
  ctx.fill();
  ctx.strokeStyle = '#b99d40';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#003399';
  ctx.font = `700 14.5px ${FONT_TITLE}`;
  ctx.fillText('MapQuest® Atlas', mapX + 26, mapY + 20);
  ctx.fillStyle = '#18283e';
  ctx.fillRect(mapX + 26, mapY + 41, 34, 5);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(mapX + 60, mapY + 41, 34, 5);
  ctx.strokeStyle = '#18283e';
  ctx.lineWidth = 1;
  ctx.strokeRect(mapX + 26, mapY + 41, 68, 5);
  ctx.fillStyle = '#33465c';
  ctx.font = `700 11px ${FONT_UI}`;
  ctx.fillText(`${fmtNum(scaleMiles)} mi`, mapX + 101, mapY + 38);

  const rCx = mapX + mapW - 50;
  const rCy = mapY + 50;
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.beginPath();
  ctx.arc(rCx, rCy, 28, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#1c4c8c';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.fillStyle = '#c84900';
  ctx.beginPath();
  ctx.moveTo(rCx, rCy - 18); ctx.lineTo(rCx + 5, rCy); ctx.lineTo(rCx - 5, rCy); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#1c4c8c';
  ctx.beginPath();
  ctx.moveTo(rCx, rCy + 18); ctx.lineTo(rCx + 5, rCy); ctx.lineTo(rCx - 5, rCy); ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(rCx + 16, rCy); ctx.lineTo(rCx, rCy - 4); ctx.lineTo(rCx, rCy + 4); ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(rCx - 16, rCy); ctx.lineTo(rCx, rCy - 4); ctx.lineTo(rCx, rCy + 4); ctx.closePath(); ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#c84900';
  ctx.font = `700 11px ${FONT_UI}`;
  ctx.fillText('N', rCx, rCy - 22);
  ctx.restore();

  // Floating Monthly Breakdown Mini XP Pop-Up Card
  if (lm && cardAlpha > 0.02) {
    ctx.save();
    ctx.globalAlpha = cardAlpha;
    const cardX = mapX + 20;
    const cardW = mapW - 40;
    const cardH = 266;
    const cardY = mapY + mapH - cardH - 18 + (1 - cardAlpha) * 14;

    ctx.save();
    ctx.shadowColor = 'rgba(0,18,56,0.48)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 6;
    roundRectPath(ctx, cardX, cardY, cardW, cardH, [8, 8, 3, 3]);
    ctx.fillStyle = '#0054e3';
    ctx.fill();
    ctx.restore();

    const cTbH = 36;
    ctx.save();
    roundRectPath(ctx, cardX + 1, cardY + 1, cardW - 2, cTbH, [7, 7, 0, 0]);
    ctx.clip();
    const cG = ctx.createLinearGradient(0, cardY, 0, cardY + cTbH);
    cG.addColorStop(0, '#489cff');
    cG.addColorStop(0.5, '#0054e3');
    cG.addColorStop(1, '#0038a8');
    ctx.fillStyle = cG;
    ctx.fillRect(cardX, cardY, cardW, cTbH);
    ctx.restore();

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 16px ${FONT_TITLE}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const rawLoc = lm.cities || lm.city || '';
    const locLabel = (rawLoc && rawLoc !== 'Unmapped') ? rawLoc : chatTitle;
    ctx.fillText(`${FULL_MOS[mIdx]} ${year}  ·  ${locLabel}  (${mIdx + 1} / 12)`, cardX + 14, cardY + cTbH / 2 + 1);

    const bX = cardX + 4;
    const bY = cardY + cTbH;
    const bW = cardW - 8;
    const bH = cardH - cTbH - 4;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(bX, bY, bW, bH);
    ctx.strokeStyle = '#7f9db9';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(bX, bY, bW, bH);

    let textX = bX + 18;
    let textW = bW - 36;
    const im = milestonePhotoSrc ? imgCache.get(milestonePhotoSrc) : null;
    if (im && im.complete && im.naturalWidth > 0) {
      const ps = bH - 22;
      const px = bX + 12;
      const py = bY + 11;
      ctx.save();
      roundRectPath(ctx, px, py, ps, ps, 6);
      ctx.clip();
      const ar = im.naturalWidth / im.naturalHeight;
      let dw = ps;
      let dh = ps;
      let dx = px;
      let dy = py;
      if (ar > 1) { dw = ps * ar; dx = px - (dw - ps) * 0.5; }
      else { dh = ps / ar; dy = py - (dh - ps) * 0.5; }
      ctx.drawImage(im, dx, dy, dw, dh);
      ctx.restore();
      roundRectPath(ctx, px, py, ps, ps, 6);
      ctx.strokeStyle = '#9ec0e0';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      textX = px + ps + 18;
      textW = bW - (textX - bX) - 16;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const titleFont = `700 23.5px ${FONT_UI}`;
    ctx.font = titleFont;
    const tLines = wrapLines(ctx, lm.title || '', textW).slice(0, 2);
    tLines.forEach((ln, i) => drawColoredLine(ctx, state, ln, textX, bY + 12 + i * 28, '#003399', titleFont, titleFont));

    const ySub = bY + 16 + tLines.length * 28;
    const subFont = `400 17.5px ${FONT_UI}`;
    const subBold = `700 17.5px ${FONT_UI}`;
    ctx.font = subFont;
    const sLines = wrapLines(ctx, lm.subtitle || '', textW).slice(0, 3);
    sLines.forEach((ln, i) => drawColoredLine(ctx, state, ln, textX, ySub + i * 22, '#3a4a5e', subFont, subBold));

    if (lm.quote) {
      const yQ = Math.min(bY + bH - 48, ySub + sLines.length * 22 + 8);
      const qFont = `italic 700 17px ${FONT_UI}`;
      ctx.font = qFont;
      const qStr = `“${String(lm.quote).replace(/^["“]+|["”]+$/g, '')}”${lm.quoteWho ? ` — ${lm.quoteWho}` : ''}`;
      wrapLines(ctx, qStr, textW).slice(0, 2).forEach((ln, i) => drawColoredLine(ctx, state, ln, textX, yQ + i * 21, '#141d2a', qFont, qFont));
    }
    ctx.restore();
  }
  ctx.restore(); // end map clip

  // My Pictures — Smoothly Scrolling Filmstrip
  const fsY = 1392;
  const fsH = 152;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(CX, fsY, CW_IN, fsH);
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 1.8;
  ctx.strokeRect(CX, fsY, CW_IN, fsH);

  const hdrH = 26;
  const hg = ctx.createLinearGradient(CX, fsY, CX + CW_IN, fsY);
  hg.addColorStop(0, '#d6e4fb');
  hg.addColorStop(0.6, '#eaf2ff');
  hg.addColorStop(1, '#ffffff');
  ctx.fillStyle = hg;
  ctx.fillRect(CX + 1, fsY + 1, CW_IN - 2, hdrH);
  ctx.strokeStyle = '#b4c9e8';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(CX + 1, fsY + hdrH);
  ctx.lineTo(CX + CW_IN - 1, fsY + hdrH);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#003399';
  ctx.font = `700 13.5px ${FONT_UI}`;
  ctx.fillText(`My Pictures — ${year} Filmstrip`, CX + 12, fsY + hdrH * 0.5);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#4c5664';
  ctx.font = `400 13px ${FONT_UI}`;
  ctx.fillText(`${fmtNum(allPhotos.length)} photos · 12 months`, CX + CW_IN - 12, fsY + hdrH * 0.5);

  const vpX = CX + 4;
  const vpY = fsY + hdrH + 4;
  const vpW = CW_IN - 8;
  const vpH = fsH - hdrH - 8;
  ctx.save();
  ctx.beginPath();
  ctx.rect(vpX, vpY, vpW, vpH);
  ctx.clip();

  const tileW = 112;
  const tileH = vpH - 4;
  const imgH = tileH - 20;
  const gap = 10;
  const stepW = tileW + gap;
  const scrollX = computeFilmstripScrollX(filmstripPhotos, activeMoKey, inMo, stepW, vpW, staticPoster);
  const startIdx = Math.max(0, Math.floor(scrollX / stepW) - 1);
  const endIdx = Math.min(filmstripPhotos.length - 1, startIdx + Math.ceil(vpW / stepW) + 2);

  for (let i = startIdx; i <= endIdx; i++) {
    const mp = filmstripPhotos[i];
    const tx = vpX + i * stepW - scrollX;
    const ty = vpY + 2;
    const isCur = mp.month === activeMoKey;
    ctx.fillStyle = isCur ? '#e8f1ff' : '#f7f7f2';
    ctx.fillRect(tx, ty, tileW, tileH);
    ctx.strokeStyle = isCur ? '#316ac5' : '#c5c2b2';
    ctx.lineWidth = isCur ? 2 : 1.2;
    ctx.strokeRect(tx, ty, tileW, tileH);

    const im = imgCache.get(mp.src);
    if (im && im.complete && im.naturalWidth > 0) {
      const ix = tx + 4;
      const iy = ty + 4;
      const iw = tileW - 8;
      const ih = imgH - 4;
      ctx.save();
      ctx.beginPath();
      ctx.rect(ix, iy, iw, ih);
      ctx.clip();
      const ar = im.naturalWidth / im.naturalHeight;
      let dw = iw;
      let dh = ih;
      let dx = ix;
      let dy = iy;
      if (ar > iw / ih) { dw = ih * ar; dx = ix - (dw - iw) * 0.5; }
      else { dh = iw / ar; dy = iy - (dh - ih) * 0.5; }
      ctx.drawImage(im, dx, dy, dw, dh);
      ctx.restore();
    }

    const pMo = Math.max(0, Math.min(11, parseInt(String(mp.date || `${year}-01-01`).slice(5, 7), 10) - 1));
    const cShort = mp.city && mp.city !== 'Unmapped' ? shortCity(mp.city).slice(0, 8) : '';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isCur ? '#003399' : '#333f50';
    ctx.font = `${isCur ? '700' : '400'} 11.5px ${FONT_UI}`;
    ctx.fillText(cShort ? `${MOS_SHORT[pMo]} · ${cShort}` : MOS_SHORT[pMo], tx + tileW * 0.5, ty + tileH - 9);
  }
  ctx.restore();

  // 365-Day Stacked Waveform Scrubber
  const wX = CX;
  const wY = 1556;
  const wW = CW_IN;
  const wH = 198;
  drawAeroChartWell(ctx, wX, wY, wW, wH);

  const plotX = wX + 18;
  const plotW = wW - 36;
  const plotTop = wY + 18;
  const plotBot = wY + wH - 38;
  const plotH = plotBot - plotTop;
  ctx.strokeStyle = '#a4c4e4';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(plotX, plotBot);
  ctx.lineTo(plotX + plotW, plotBot);
  ctx.stroke();

  const barW = Math.max(1.8, plotW / Math.max(1, daily.length) - 0.5);
  const scaleMax = Math.max(1, state.maxDayTotal * 1.05);
  for (let i = 0; i < daily.length; i++) {
    const d = daily[i];
    const bx = plotX + (i / Math.max(1, daily.length - 1)) * plotW;
    const past = staticPoster || i <= dayPos;
    let accY = plotBot;
    for (const m of state.members.slice(0, 6)) {
      const v = Number(d[m.id] || 0);
      if (!v) continue;
      const bh = (v / scaleMax) * plotH;
      accY -= bh;
      ctx.fillStyle = colors[m.id] || m.color || '#0054e3';
      ctx.globalAlpha = past ? 0.92 : 0.22;
      ctx.fillRect(bx - barW * 0.5, accY, barW, Math.max(1.5, bh));
    }
  }
  ctx.globalAlpha = 1;

  ctx.font = `700 16px ${FONT_UI}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#4c5664';
  for (let m = 0; m < 12; m++) {
    const mx = plotX + (dayOfYear(`${year}-${String(m + 1).padStart(2, '0')}-01`, year) / Math.max(1, daily.length - 1)) * plotW;
    ctx.fillText(MOS_SHORT[m][0], mx + 2, plotBot + 10);
  }

  if (!staticPoster) {
    const phX = plotX + (dayPos / Math.max(1, daily.length - 1)) * plotW;
    ctx.strokeStyle = '#0054e3';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(phX, plotTop - 4);
    ctx.lineTo(phX, plotBot + 4);
    ctx.stroke();
  }
}

// =========================================================================
// ACT 02: 2004 AOL INSTANT MESSENGER HIGHLIGHTS (0:34 -> 0:48)
// =========================================================================

function drawAct2(ctx, state, localT, opts = {}) {
  const staticPoster = Boolean(opts.staticPoster);
  const { peakMoments, colors, imgCache, chatTitle, year, aimRunImg, members } = state;
  const totalSec = ACT2_END - ACT1_END;
  const perSlot = totalSec / Math.max(1, peakMoments.length);
  const idx = staticPoster
    ? 0
    : Math.min(Math.max(0, peakMoments.length - 1), Math.floor(Math.max(0, localT) / perSlot));
  const slotT = staticPoster ? perSlot : Math.max(0, localT - idx * perSlot);
  const m = peakMoments[idx];

  drawWindowFrame(
    ctx,
    state,
    `AOL Instant Messenger — ${m ? m.title : 'Highlights'}`,
    `${chatTitle} ${year}  \\  Highlights`,
    peakMoments.length ? `0${idx + 1} / 0${peakMoments.length}` : '00 / 00',
    staticPoster ? 1 : (ACT1_END + localT) / FILM_DURATION
  );

  const padX = CX;
  const cardW = CW_IN;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const logTitleFont = `700 40px ${FONT_UI}`;
  drawColoredLine(ctx, state, m ? m.title : '2004 AIM Highlights', padX, 194, '#003399', logTitleFont, logTitleFont);
  drawColoredLine(
    ctx,
    state,
    m ? `${m.date}  ·  ${m.stat}` : 'Metadata-only mode — add peakMoments in data/wrapped-data.json',
    padX,
    246,
    '#4c5664',
    `400 20px ${FONT_UI}`,
    `700 20px ${FONT_UI}`
  );

  // 5 Orange-Topped XP Folder Tabs
  if (peakMoments.length) {
    const pillGap = 6;
    const pillW = (cardW - pillGap * (peakMoments.length - 1)) / peakMoments.length;
    peakMoments.forEach((mo, i) => {
      const px = padX + i * (pillW + pillGap);
      const py = 284;
      const isCur = i === idx;
      roundRectPath(ctx, px, py, pillW, 34, [4, 4, 0, 0]);
      ctx.fillStyle = isCur ? '#ffffff' : '#e6e4d5';
      ctx.fill();
      ctx.strokeStyle = isCur ? '#0054e3' : '#9a9684';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      if (isCur) {
        ctx.fillStyle = '#ff9c1a';
        ctx.fillRect(px + 1, py + 1, pillW - 2, 4);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isCur ? '#003399' : '#4a4a4a';
      ctx.font = `700 15.5px ${FONT_UI}`;
      ctx.fillText(String(mo.tab || `Log #${i + 1}`).slice(0, 14), px + pillW * 0.5, py + 19);
    });
  }

  // Solid 2004 AIM Window
  const winX = padX;
  const winY = 322;
  const winW = cardW;
  const winH = 1284;
  const tbH = 46;
  ctx.save();
  ctx.shadowColor = 'rgba(0,22,68,0.28)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  roundRectPath(ctx, winX, winY, winW, winH, [8, 8, 3, 3]);
  ctx.fillStyle = '#0054e3';
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, winX + 1, winY + 1, winW - 2, tbH, [7, 7, 0, 0]);
  ctx.clip();
  const tbG = ctx.createLinearGradient(0, winY, 0, winY + tbH);
  tbG.addColorStop(0, '#4ca0ff');
  tbG.addColorStop(0.5, '#0054e3');
  tbG.addColorStop(1, '#0038a8');
  ctx.fillStyle = tbG;
  ctx.fillRect(winX, winY, winW, tbH);
  ctx.restore();

  if (aimRunImg && aimRunImg.complete && aimRunImg.naturalWidth > 0) {
    ctx.drawImage(aimRunImg, winX + 14, winY + 9, 28, 28);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 21px ${FONT_TITLE}`;
  ctx.fillText(`${chatTitle} — ${m ? m.title : 'Instant Message'}`.slice(0, 52), winX + 50, winY + tbH * 0.5);

  const bodyX = winX + 5;
  const bodyY = winY + tbH;
  const bodyW = winW - 10;
  const bodyH = winH - tbH - 5;
  const menuH = 34;
  ctx.fillStyle = '#ece9d8';
  ctx.fillRect(bodyX, bodyY, bodyW, bodyH);
  ctx.strokeStyle = '#c4c0b0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bodyX, bodyY + menuH);
  ctx.lineTo(bodyX + bodyW, bodyY + menuH);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#111111';
  ctx.font = `400 17px ${FONT_UI}`;
  ctx.fillText('File     Edit     Insert     People', bodyX + 16, bodyY + menuH * 0.5);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#4c5664';
  ctx.font = `700 16px ${FONT_UI}`;
  ctx.fillText(`Warning Level: 0%   ·   ${members.length} online`, bodyX + bodyW - 16, bodyY + menuH * 0.5);

  const chatX = bodyX + 12;
  const chatY = bodyY + menuH + 10;
  const chatW = bodyW - 24;
  const chatH = 928;
  const sbW = 28;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(chatX, chatY, chatW, chatH);
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 2;
  ctx.strokeRect(chatX, chatY, chatW, chatH);

  // Authentic XP Scrollbar gliding down
  const sbX = chatX + chatW - sbW - 2;
  ctx.fillStyle = '#f3f1e6';
  ctx.fillRect(sbX, chatY + 2, sbW, chatH - 4);
  const thumbH = 190;
  const thumbY = chatY + sbW + 8 + Math.min(1, slotT / (perSlot * 0.7)) * (chatH - sbW * 2 - thumbH - 16);
  roundRectPath(ctx, sbX + 2, thumbY, sbW - 4, thumbH, 3);
  ctx.fillStyle = '#b6d2fa';
  ctx.fill();
  ctx.strokeStyle = '#6f93c7';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const innerX = chatX + 22;
  const innerW = chatW - sbW - 44;
  let curY = chatY + 18;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#6c7a8c';
  ctx.font = `italic 400 18px ${FONT_UI}`;
  ctx.fillText(m ? `*** Topic: "${m.title}" (${m.date})` : '*** No highlight logs in this archive yet.', innerX, curY);
  curY += 34;
  ctx.strokeStyle = '#e6ecf5';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(innerX, curY - 6);
  ctx.lineTo(innerX + innerW, curY - 6);
  ctx.stroke();

  const lines = (m && Array.isArray(m.lines)) ? m.lines : [];
  const hasPhoto = Boolean(m && m.photo && imgCache.get(m.photo));
  const stopY = chatY + chatH - (hasPhoto ? 250 : 28);

  lines.forEach((ln, li) => {
    if (curY > stopY) return;
    const appear = staticPoster ? 1 : easeOutCubic(Math.min(1, Math.max(0, (slotT - li * 0.14) / 0.18)));
    if (appear <= 0.01) return;
    const col = colors[ln.who] || '#003399';
    ctx.save();
    ctx.globalAlpha = appear;

    const bodyFont = `400 25px ${FONT_UI}`;
    const bodyBold = `700 25px ${FONT_UI}`;
    let reactReserve = 6;
    if (ln.react) {
      ctx.font = `700 21px ${FONT_UI}`;
      reactReserve = ctx.measureText(String(ln.react)).width + 30;
    }
    ctx.font = `700 26px ${FONT_UI}`;
    const whoStr = `${String(ln.who || '').slice(0, 12)}:`;
    const prefixW = Math.max(122, Math.min(200, Math.ceil(ctx.measureText(whoStr).width) + 22));
    ctx.font = bodyFont;
    const msgLines = wrapLines(ctx, ln.text || '', innerW - prefixW - reactReserve).slice(0, 3);
    const rowH = Math.max(52, 14 + msgLines.length * 31);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = col;
    ctx.font = `700 26px ${FONT_UI}`;
    ctx.fillText(whoStr, innerX, curY + 2);
    if (ln.time) {
      ctx.fillStyle = '#7d8a99';
      ctx.font = `400 14.5px ${FONT_UI}`;
      ctx.fillText(`(${ln.time})`, innerX, curY + 32);
    }
    msgLines.forEach((ml, k) => drawColoredLine(ctx, state, ml, innerX + prefixW, curY + 2 + k * 31, '#101822', bodyFont, bodyBold));

    if (ln.react) {
      ctx.font = `700 21px ${FONT_UI}`;
      const rw = ctx.measureText(String(ln.react)).width + 18;
      const rx = innerX + innerW - rw;
      roundRectPath(ctx, rx, curY + 2, rw, 32, 4);
      ctx.fillStyle = '#ffffe1';
      ctx.fill();
      ctx.strokeStyle = '#d4b850';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#003399';
      ctx.fillText(String(ln.react), rx + rw * 0.5, curY + 18);
    }

    ctx.strokeStyle = '#edf2f8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(innerX, curY + rowH + 4);
    ctx.lineTo(innerX + innerW, curY + rowH + 4);
    ctx.stroke();
    ctx.restore();
    curY += rowH + 8;
  });

  // Attached Topical Photo inside bottom of chat pane
  const im = m && m.photo ? imgCache.get(m.photo) : null;
  const availH = (chatY + chatH - 14) - curY;
  if (im && im.complete && im.naturalWidth > 0 && availH >= 140) {
    const pRev = staticPoster ? 1 : easeOutCubic(Math.min(1, Math.max(0, (slotT - 0.35) / 0.25)));
    if (pRev > 0.01) {
      const boxH = Math.min(266, availH - 6);
      const boxY = chatY + chatH - boxH - 14;
      const imgBoxW = Math.min(330, Math.round(boxH * 1.25));
      ctx.save();
      ctx.globalAlpha = pRev;
      ctx.fillStyle = '#f4f7fc';
      ctx.fillRect(innerX, boxY, innerW, boxH);
      ctx.strokeStyle = '#9bb6d9';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(innerX, boxY, innerW, boxH);

      const px = innerX + 10;
      const py = boxY + 10;
      const pw = imgBoxW;
      const ph = boxH - 20;
      ctx.save();
      ctx.beginPath();
      ctx.rect(px, py, pw, ph);
      ctx.clip();
      const ar = im.naturalWidth / im.naturalHeight;
      let dw = pw;
      let dh = ph;
      let dx = px;
      let dy = py;
      if (ar > pw / ph) { dw = ph * ar; dx = px - (dw - pw) * 0.5; }
      else { dh = pw / ar; dy = py - (dh - ph) * 0.5; }
      ctx.drawImage(im, dx, dy, dw, dh);
      ctx.restore();
      ctx.strokeStyle = '#6f8fb0';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(px, py, pw, ph);

      const tx = px + pw + 20;
      const tw = innerW - pw - 42;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#003399';
      ctx.font = `700 18px ${FONT_UI}`;
      ctx.fillText('AIM Direct Image', tx, py + 8);
      ctx.fillStyle = '#18283e';
      ctx.font = `700 20px ${FONT_UI}`;
      ctx.fillText(String(m.photoLabel || `photo_${year}.jpg`).slice(0, 30), tx, py + 38);
      ctx.fillStyle = '#4c5664';
      ctx.font = `400 18px ${FONT_UI}`;
      wrapLines(ctx, `Attached from ${year} camera roll · ${m.date}`, tw).slice(0, 3).forEach((cl, k) => ctx.fillText(cl, tx, py + 74 + k * 24));
      ctx.restore();
    }
  }

  // AIM Formatting Bar + Compose Box
  const fmtY = chatY + chatH + 10;
  const fmtH = 42;
  ctx.fillStyle = '#ece9d8';
  ctx.fillRect(chatX, fmtY, chatW, fmtH);
  ctx.strokeStyle = '#c4c0b0';
  ctx.lineWidth = 1;
  ctx.strokeRect(chatX, fmtY, chatW, fmtH);

  let fx = chatX + 12;
  ['A', 'A', 'B', 'I', 'U', 'Link', '😊'].forEach((ft, ti) => {
    const bw = ft.length > 1 ? 54 : 36;
    roundRectPath(ctx, fx, fmtY + 5, bw, 32, 3);
    ctx.fillStyle = '#f8f7f2';
    ctx.fill();
    ctx.strokeStyle = '#a6a291';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ti === 0 ? '#003399' : ti === 1 ? '#c84900' : '#111111';
    ctx.font = `${ft === 'I' ? 'italic ' : ''}${ft === 'B' || ti < 2 ? '700' : '400'} 17px ${FONT_UI}`;
    ctx.fillText(ft, fx + bw * 0.5, fmtY + 21);
    fx += bw + 8;
  });

  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#4c5664';
  ctx.font = `italic 400 17px ${FONT_UI}`;
  const lastWho = (lines[Math.min(Math.max(0, lines.length - 1), Math.floor(slotT / 0.35))]?.who) || (members[0]?.label || 'Buddy');
  ctx.fillText(`${lastWho} is typing a message...`, chatX + chatW - 14, fmtY + 21);

  const compY = fmtY + fmtH + 10;
  const compH = 114;
  const sendW = 132;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(chatX, compY, chatW - sendW - 12, compH);
  ctx.strokeStyle = '#7f9db9';
  ctx.lineWidth = 2;
  ctx.strokeRect(chatX, compY, chatW - sendW - 12, compH);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#5c6b7c';
  ctx.font = `400 20px ${FONT_UI}`;
  const caret = (!staticPoster && Math.floor(localT * 3) % 2 === 0) ? '|' : '';
  ctx.fillText(`Type message to ${chatTitle}...${caret}`, chatX + 16, compY + 16);

  const sBtnX = chatX + chatW - sendW;
  roundRectPath(ctx, sBtnX, compY, sendW, compH, 4);
  const sbG = ctx.createLinearGradient(0, compY, 0, compY + compH);
  sbG.addColorStop(0, '#ffffff');
  sbG.addColorStop(0.55, '#ece9d8');
  sbG.addColorStop(1, '#d4d0c0');
  ctx.fillStyle = sbG;
  ctx.fill();
  ctx.strokeStyle = '#003c74';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#003399';
  ctx.font = `700 24px ${FONT_UI}`;
  ctx.fillText('Send', sBtnX + sendW * 0.5, compY + compH * 0.5);

  // Bottom slot progress bar
  const pBarY = 1624;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#4c5664';
  ctx.font = `700 18px ${FONT_UI}`;
  drawColoredLine(
    ctx,
    state,
    m ? `${String(m.title).toUpperCase().slice(0, 42)}  ·  LOG ${idx + 1} OF ${peakMoments.length}` : 'HIGHLIGHTS',
    padX,
    pBarY,
    '#4c5664',
    `700 18px ${FONT_UI}`,
    `700 18px ${FONT_UI}`
  );
  drawAeroGelBar(ctx, padX, pBarY + 28, cardW, 18, staticPoster ? 1 : clamp01(slotT / perSlot), ['#68b4ff', '#1c72e8', '#0048b8'], false);
}

// =========================================================================
// ACT 03: CORE PRINCIPLES — XP TASK PANELS FLIPPING RECEIPTS (0:48 -> 1:00)
// =========================================================================

function drawAct3(ctx, state, localT, opts = {}) {
  const staticPoster = Boolean(opts.staticPoster);
  const { principles, colors, chatTitle, year } = state;
  const totalSec = FILM_DURATION - ACT2_END;
  const totalReceipts = principles.reduce((acc, p) => acc + (p.citations ? p.citations.length : 0), 0);

  drawWindowFrame(
    ctx,
    state,
    `${chatTitle} ${year} — Core Principles`,
    `${chatTitle} ${year}  \\  Core Principles`,
    '03 · PRINCIPLES',
    staticPoster ? 1 : (ACT2_END + localT) / FILM_DURATION
  );

  const padX = CX;
  const cardW = CW_IN;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#003399';
  ctx.font = `700 44px ${FONT_UI}`;
  ctx.fillText('Core Principles', padX, 192);
  ctx.fillStyle = '#4c5664';
  ctx.font = `400 20px ${FONT_UI}`;
  ctx.fillText(`${principles.length} rules we lived by in ${year}  ·  flipping through ${totalReceipts} real chat receipts`, padX, 244);

  const startY = 282;
  const availH = WIN_Y + WIN_H - 58 - startY;
  const gap = 12;
  const rowH = principles.length ? Math.min(286, Math.floor((availH - gap * (principles.length - 1)) / principles.length)) : 200;

  if (!principles.length) {
    drawXpTaskPanel(ctx, padX, startY, cardW, 180, '01   Core Principles', '0 / 0');
    ctx.fillStyle = '#4c5664';
    ctx.font = `400 20px ${FONT_UI}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('Metadata-only archive — add principles in data/wrapped-data.json', padX + 20, startY + 76);
    return;
  }

  principles.forEach((p, i) => {
    const reveal = staticPoster ? 1 : easeOutCubic(Math.min(1, Math.max(0, (localT - i * 0.12) / 0.30)));
    if (reveal <= 0.01) return;
    const y = startY + i * (rowH + gap) + (1 - reveal) * 12;
    const cites = p.citations || [];
    const slotDur = (totalSec - 0.8) / Math.max(1, cites.length);
    const shiftedT = Math.max(0, localT - i * 0.14);
    const ci = staticPoster ? 0 : Math.min(Math.max(0, cites.length - 1), Math.floor(shiftedT / slotDur));
    const c = cites[ci];
    const flipAnim = (staticPoster || ci === 0) ? 1 : easeOutCubic(Math.min(1, (shiftedT - ci * slotDur) / 0.22));

    ctx.save();
    ctx.globalAlpha = reveal;
    const { bodyY } = drawXpTaskPanel(ctx, padX, y, cardW, rowH, `${p.num || `0${i + 1}`}   ${p.rule || ''}`, cites.length ? `${ci + 1} / ${cites.length}` : '0 / 0');

    const tx = padX + 20;
    const tw = cardW - 40;
    const detFont = `400 20px ${FONT_UI}`;
    const detBold = `700 20px ${FONT_UI}`;
    ctx.font = detFont;
    const dLines = wrapLines(ctx, p.detail || '', tw).slice(0, 2);
    dLines.forEach((ln, k) => drawColoredLine(ctx, state, ln, tx, bodyY + 11 + k * 26, '#243448', detFont, detBold));

    if (c) {
      const boxTop = bodyY + 15 + dLines.length * 26 + 6;
      const boxH = Math.max(82, (y + rowH - 12) - boxTop);
      const isYellow = ci % 2 === 0;
      ctx.save();
      ctx.beginPath();
      ctx.rect(tx - 2, boxTop - 2, tw + 4, boxH + 4);
      ctx.clip();
      ctx.globalAlpha = reveal * (0.28 + 0.72 * flipAnim);
      const cy = boxTop + (1 - flipAnim) * 20;
      ctx.fillStyle = isYellow ? '#ffffe1' : '#f4f8ff';
      ctx.fillRect(tx, cy, tw, boxH);
      ctx.strokeStyle = isYellow ? '#c4b054' : '#9bb6de';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(tx, cy, tw, boxH);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = colors[c.who] || '#003399';
      ctx.font = `700 17.5px ${FONT_UI}`;
      ctx.fillText(`[${c.date || year}]  ${c.who}:`, tx + 14, cy + 10);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#003399';
      ctx.font = `700 16.5px ${FONT_UI}`;
      ctx.fillText(String(c.badge || ''), tx + tw - 14, cy + 11);

      const qFont = `700 22px ${FONT_UI}`;
      ctx.font = qFont;
      const cleanQ = String(c.quote || '').trim().replace(/^["“]+|["”]+$/g, '');
      wrapLines(ctx, `“${cleanQ}”`, tw - 82).slice(0, 3).forEach((ln, k) => {
        drawColoredLine(ctx, state, ln, tx + 14, cy + 37 + k * 26, '#121c2a', qFont, qFont);
      });

      const dotGap = 13;
      const dotsStartX = tx + tw - 16 - (cites.length - 1) * dotGap;
      const dotY = cy + boxH - 13;
      for (let d = 0; d < cites.length; d++) {
        ctx.fillStyle = d === ci ? '#0054e3' : '#b8c8df';
        ctx.beginPath();
        ctx.arc(dotsStartX + d * dotGap, dotY, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  });
}

// =========================================================================
// UNIFIED MOVIE + 3 GRAPHICS MOUNT
// =========================================================================

function drawMovieAt(ctx, state, t, dt, snapSprings = false) {
  if (t < ACT1_END) {
    drawAct1(ctx, state, t, dt, { staticPoster: false, snapSprings });
  } else if (t < ACT2_END) {
    drawAct2(ctx, state, t - ACT1_END, { staticPoster: false });
  } else {
    drawAct3(ctx, state, t - ACT2_END, { staticPoster: false });
  }
}

let shareController = null;

export function resetShareView() {
  if (shareController && typeof shareController.destroy === 'function') {
    try { shareController.destroy(); } catch {}
  }
  shareController = null;
}

export function initShareView({ data, landGeo, members, colors, chatTitle, year, openViewer }) {
  const rootEl = document.getElementById('view-share');
  if (!rootEl) return;
  if (shareController) {
    shareController.onActivate();
    return;
  }
  shareController = mountShareStudio({ rootEl, data, landGeo, members, colors, chatTitle, year, openViewer });
}

function escapeShareRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toMemberInitial(label, usedSet) {
  const clean = String(label || '').trim();
  if (!clean || clean.toLowerCase() === 'you' || clean.length <= 2) return clean || 'A';
  const letters = clean.replace(/[^A-Za-z]/g, '');
  const base = (letters[0] || clean[0] || 'A').toUpperCase();
  if (!usedSet.has(base)) {
    usedSet.add(base);
    return base;
  }
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const two = (parts[0][0] + parts[1][0]).toUpperCase();
    if (!usedSet.has(two)) {
      usedSet.add(two);
      return two;
    }
  }
  let n = 2;
  while (usedSet.has(`${base}${n}`)) n++;
  const out = `${base}${n}`;
  usedSet.add(out);
  return out;
}

function buildRedactedShareBundle({ data, members, colors, chatTitle, anonymizeInitials, customTerms }) {
  const terms = String(customTerms || '')
    .split(',')
    .map(t => t.trim())
    .filter(t => t.length >= 2);
  if (!anonymizeInitials && !terms.length) {
    return { data, members, colors, chatTitle };
  }

  const used = new Set();
  const idToNew = new Map();
  const nameReplacements = [];
  const nextMembers = (members || []).map((m) => {
    if (!anonymizeInitials) return { ...m };
    const origId = String(m.id || '');
    const origLabel = String(m.label || origId);
    const nextLabel = toMemberInitial(origLabel, used);
    idToNew.set(origId, nextLabel);
    if (origLabel && origLabel !== nextLabel && origLabel.length > 1) {
      nameReplacements.push([origLabel, nextLabel]);
      const firstWord = origLabel.split(/\s+/)[0];
      if (firstWord && firstWord.length >= 3 && firstWord !== origLabel && firstWord.toLowerCase() !== 'you') {
        nameReplacements.push([firstWord, nextLabel]);
      }
    }
    return { ...m, id: nextLabel, label: nextLabel };
  });

  const nextColors = {};
  for (const m of (members || [])) {
    const origId = String(m.id || '');
    const mapped = idToNew.get(origId) || origId;
    if (colors && colors[origId]) nextColors[mapped] = colors[origId];
  }
  if (colors) {
    for (const [k, v] of Object.entries(colors)) {
      const mapped = idToNew.get(k) || k;
      if (!nextColors[mapped]) nextColors[mapped] = v;
    }
  }

  nameReplacements.sort((a, b) => b[0].length - a[0].length);
  const nameRegexes = nameReplacements.map(([from, to]) => [
    new RegExp(`\\b${escapeShareRegExp(from)}\\b`, 'gi'),
    to,
  ]);
  const termRegexes = [...terms]
    .sort((a, b) => b.length - a.length)
    .map(t => new RegExp(`\\b${escapeShareRegExp(t)}\\b`, 'gi'));

  const scrubText = (val) => {
    if (typeof val !== 'string' || !val) return val;
    let out = val;
    for (const [re, to] of nameRegexes) out = out.replace(re, to);
    for (const re of termRegexes) out = out.replace(re, '████');
    return out;
  };
  const mapWho = (w) => {
    const s = String(w || '');
    return idToNew.get(s) || scrubText(s);
  };

  const nextDaily = (data.daily || []).map((row) => {
    if (!anonymizeInitials) return row;
    const out = { ...row };
    for (const [origId, nextId] of idToNew.entries()) {
      if (origId !== nextId && Object.prototype.hasOwnProperty.call(row, origId)) {
        out[nextId] = row[origId];
        delete out[origId];
      }
    }
    return out;
  });

  const nextPhotos = (data.photos || []).map(p => ({
    ...p,
    who: mapWho(p.who),
    caption: scrubText(p.caption),
    context: scrubText(p.context),
  }));

  const nextLandmarks = (data.landmarks || []).map(l => ({
    ...l,
    title: scrubText(l.title),
    subtitle: scrubText(l.subtitle),
    quote: scrubText(l.quote),
    quoteWho: mapWho(l.quoteWho),
    photoWho: mapWho(l.photoWho),
    photoCaption: scrubText(l.photoCaption),
  }));

  const nextMoments = (data.peakMoments || []).map(pm => ({
    ...pm,
    tab: scrubText(pm.tab),
    title: scrubText(pm.title),
    photoLabel: scrubText(pm.photoLabel),
    lines: (pm.lines || []).map(ln => ({
      ...ln,
      who: mapWho(ln.who),
      text: scrubText(ln.text),
    })),
  }));

  const nextPrinciples = (data.principles || []).map(pr => ({
    ...pr,
    rule: scrubText(pr.rule),
    detail: scrubText(pr.detail),
    citations: (pr.citations || []).map(c => ({
      ...c,
      who: mapWho(c.who),
      quote: scrubText(c.quote),
    })),
  }));

  const nextMeta = {
    ...(data.meta || {}),
    title: scrubText(data.meta?.title || chatTitle),
    closingQuote: scrubText(data.meta?.closingQuote || ''),
    closingAttr: scrubText(data.meta?.closingAttr || ''),
    members: nextMembers,
  };

  return {
    data: {
      ...data,
      meta: nextMeta,
      daily: nextDaily,
      photos: nextPhotos,
      landmarks: nextLandmarks,
      peakMoments: nextMoments,
      principles: nextPrinciples,
    },
    members: nextMembers,
    colors: nextColors,
    chatTitle: scrubText(chatTitle),
  };
}

export function mountShareStudio({ rootEl, data, landGeo, members, colors, chatTitle, year, openViewer }) {
  if (!rootEl) return;
  let destroyed = false;
  const ac = new AbortController();
  const on = (el, ev, fn, opts) => {
    if (el) el.addEventListener(ev, fn, { ...(opts || {}), signal: ac.signal });
  };

  let state = buildShareState({ data, landGeo, members, colors, chatTitle, year });
  const slug = slugify(`${chatTitle}-${year}`);

  const redactInitialsChk = document.getElementById('share-redact-initials');
  const redactWordsInput = document.getElementById('share-redact-words');
  if (redactInitialsChk) redactInitialsChk.checked = false;
  if (redactWordsInput) redactWordsInput.value = '';

  function rebuildShareWithRedaction() {
    if (destroyed) return;
    const prevBliss = state.blissImg;
    const prevMin = state.xpMinImg;
    const prevMax = state.xpMaxImg;
    const prevCls = state.xpClsImg;
    const prevAim = state.aimRunImg;
    const prevChatIcon = state.chatIconImg;
    const prevFlag = state.xpFlagImg;
    const prevImgCache = state.imgCache;

    const bundle = buildRedactedShareBundle({
      data,
      members,
      colors,
      chatTitle,
      anonymizeInitials: Boolean(redactInitialsChk?.checked),
      customTerms: redactWordsInput?.value || '',
    });
    state = buildShareState({
      data: bundle.data,
      landGeo,
      members: bundle.members,
      colors: bundle.colors,
      chatTitle: bundle.chatTitle,
      year,
    });
    state.blissImg = prevBliss;
    state.xpMinImg = prevMin;
    state.xpMaxImg = prevMax;
    state.xpClsImg = prevCls;
    state.aimRunImg = prevAim;
    state.chatIconImg = prevChatIcon;
    state.xpFlagImg = prevFlag;
    state.imgCache = prevImgCache;
    state.desktopCache = buildDesktopBackdropCache(prevBliss, bundle.chatTitle, year, prevChatIcon || prevAim, prevFlag);
    if (useLocalMp4 && (redactInitialsChk?.checked || (redactWordsInput?.value || '').trim())) {
      applyFilmMode(false);
    }
    renderAllCards();
    renderCurrentMovieFrame(1 / 30, true);
  }

  on(redactInitialsChk, 'change', rebuildShareWithRedaction);
  let redactTimer = 0;
  on(redactWordsInput, 'input', () => {
    clearTimeout(redactTimer);
    redactTimer = setTimeout(rebuildShareWithRedaction, 160);
  });

  const filmCanvas = document.getElementById('share-film-canvas');
  const filmVideo = document.getElementById('share-film-video');
  const filmOverlay = document.getElementById('share-film-overlay');
  const filmPlayBtn = document.getElementById('share-film-play');
  const filmReplayBtn = document.getElementById('share-film-replay');
  const filmScrub = document.getElementById('share-film-scrub');
  const filmTimeEl = document.getElementById('share-film-time');
  const filmChapEl = document.getElementById('share-film-chapter');
  const filmStatusEl = document.getElementById('share-film-status');
  const filmExportBtn = document.getElementById('share-film-export');
  const filmDownloadLink = document.getElementById('share-film-download');
  const filmModeToggle = document.getElementById('share-film-mode');
  const actBtns = [...rootEl.querySelectorAll('#share-chapters [data-chap]')];

  const cardCanvases = [
    document.getElementById('share-card-1'),
    document.getElementById('share-card-2'),
    document.getElementById('share-card-3'),
  ];
  const cardMeta = [
    { key: 'map-stats', title: '01 · Map & Stats', draw: (ctx) => drawAct1(ctx, state, ACT1_END, 1 / 30, { staticPoster: true, snapSprings: true }) },
    { key: 'aim-log', title: '02 · 2004 AIM Log', draw: (ctx) => drawAct2(ctx, state, 0, { staticPoster: true }) },
    { key: 'core-principles', title: '03 · Core Principles', draw: (ctx) => drawAct3(ctx, state, 0, { staticPoster: true }) },
  ];

  if (filmCanvas) {
    filmCanvas.width = CW;
    filmCanvas.height = CH;
  }
  const fctx = filmCanvas ? filmCanvas.getContext('2d') : null;

  const prefersReduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  let playing = false;
  let recording = false;
  let useLocalMp4 = false;
  let localFilmUrl = '';
  let currentTime = 0.6;
  let rafId = 0;
  let lastFrameMs = 0;

  function renderAllCards() {
    cardCanvases.forEach((cv, i) => {
      if (!cv || !cardMeta[i]) return;
      cv.width = CW;
      cv.height = CH;
      const cctx = cv.getContext('2d');
      cardMeta[i].draw(cctx);
    });
  }

  function renderCurrentMovieFrame(dt = 1 / 60, snapSprings = false) {
    if (!fctx) return;
    drawMovieAt(fctx, state, currentTime, dt, snapSprings);
    if (filmScrub) filmScrub.value = String(Math.round((currentTime / FILM_DURATION) * 1000));
    if (filmTimeEl) filmTimeEl.textContent = `${fmtClock(currentTime)} / ${fmtClock(FILM_DURATION)}`;
    const act = ACTS.find((a) => currentTime >= a.start && currentTime < a.end) || ACTS[ACTS.length - 1];
    if (filmChapEl) filmChapEl.textContent = act.label;
    actBtns.forEach((b) => b.classList.toggle('on', b.dataset.chap === act.id));
  }

  function syncPlayBtn() {
    if (filmPlayBtn) filmPlayBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
    if (filmOverlay) filmOverlay.hidden = playing || useLocalMp4;
  }

  function stepMovie(now) {
    if (!playing) return;
    if (!rootEl.classList.contains('active')) {
      pauseMovie();
      return;
    }
    if (!lastFrameMs) lastFrameMs = now;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
    lastFrameMs = now;
    currentTime += dt;
    if (currentTime >= FILM_DURATION) {
      currentTime = 0;
      renderCurrentMovieFrame(dt, true);
    } else {
      renderCurrentMovieFrame(dt, false);
    }
    rafId = requestAnimationFrame(stepMovie);
  }

  function startMovie(fromStart = false) {
    if (useLocalMp4 && filmVideo) {
      if (fromStart) filmVideo.currentTime = 0;
      filmVideo.play().catch(() => {});
      return;
    }
    if (fromStart || currentTime >= FILM_DURATION - 0.05) {
      currentTime = 0;
      renderCurrentMovieFrame(1 / 60, true);
    }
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
    if (!useLocalMp4) renderCurrentMovieFrame(1 / 60, true);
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
    const mime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    const ext = mime.includes('mp4') ? 'mp4' : 'webm';
    const stream = filmCanvas.captureStream(30);
    const chunks = [];
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_500_000 }) : new MediaRecorder(stream);
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };

    const donePromise = new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: mime || 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slug}-9x16-chatwrap.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        resolve();
      };
    });

    currentTime = 0;
    renderCurrentMovieFrame(1 / 30, true);
    rec.start(250);
    playing = true;
    lastFrameMs = 0;
    syncPlayBtn();

    const recTick = (now) => {
      if (!recording) return;
      if (!lastFrameMs) lastFrameMs = now;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
      lastFrameMs = now;
      currentTime += dt;
      renderCurrentMovieFrame(dt, false);
      if (filmStatusEl) filmStatusEl.textContent = `Recording 9:16 movie (${fmtClock(currentTime)} / ${fmtClock(FILM_DURATION)})...`;
      if (currentTime >= FILM_DURATION) {
        currentTime = FILM_DURATION;
        renderCurrentMovieFrame(dt, false);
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
    if (filmStatusEl) filmStatusEl.textContent = `Saved ${slug}-9x16-chatwrap.${ext} locally.`;
  }

  if (filmPlayBtn) filmPlayBtn.addEventListener('click', () => (playing ? pauseMovie() : startMovie(false)));
  if (filmOverlay) filmOverlay.addEventListener('click', () => startMovie(false));
  if (filmCanvas) filmCanvas.addEventListener('click', () => (playing ? pauseMovie() : startMovie(false)));
  if (filmReplayBtn) filmReplayBtn.addEventListener('click', () => startMovie(true));

  if (filmScrub) {
    filmScrub.addEventListener('input', () => {
      if (recording) return;
      pauseMovie();
      currentTime = (Number(filmScrub.value) / 1000) * FILM_DURATION;
      renderCurrentMovieFrame(1 / 30, true);
    });
  }
  if (filmExportBtn) filmExportBtn.addEventListener('click', () => { void exportCanvasMovie(); });
  if (filmModeToggle) filmModeToggle.addEventListener('click', () => applyFilmMode(!useLocalMp4));

  actBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (recording || useLocalMp4) return;
      const target = ACTS.find((a) => a.id === btn.dataset.chap);
      if (!target) return;
      currentTime = target.start + 0.05;
      renderCurrentMovieFrame(1 / 30, true);
      if (!prefersReduced) startMovie(false);
    });
  });

  // Auto-play smoothly whenever #view-share becomes active, pause when leaving tab
  const obs = new MutationObserver(() => {
    if (rootEl.classList.contains('active')) {
      if (!useLocalMp4 && !prefersReduced && !playing && !recording) startMovie(false);
    } else if (playing && !recording) {
      pauseMovie();
    }
  });
  obs.observe(rootEl, { attributes: true, attributeFilter: ['class'] });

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
          const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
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

  // Initial immediate draw, then crisp full redraw + cached Bliss desktop once assets finish loading
  state.desktopCache = buildDesktopBackdropCache(null, chatTitle, year, null, null);
  renderAllCards();
  renderCurrentMovieFrame(1 / 30, true);

  Promise.all([
    loadImage('assets/xp-bliss.jpg'),
    loadImage('assets/xp-min.svg'),
    loadImage('assets/xp-max.svg'),
    loadImage('assets/xp-close.svg'),
    loadImage('assets/aim-runner.svg'),
    loadImage('assets/chatwrap-icon.svg'),
    loadImage('assets/start-logo.svg'),
    ...state.preloadSrcs.map((src) => loadImage(src).then((img) => [src, img])),
  ]).then(([bliss, xpMin, xpMax, xpCls, aimRun, chatIcon, xpFlag, ...photoPairs]) => {
    if (destroyed) return;
    state.blissImg = bliss;
    state.xpMinImg = xpMin;
    state.xpMaxImg = xpMax;
    state.xpClsImg = xpCls;
    state.aimRunImg = aimRun;
    state.chatIconImg = chatIcon;
    state.xpFlagImg = xpFlag;
    for (const [src, img] of photoPairs) {
      if (img) state.imgCache.set(src, img);
    }
    state.desktopCache = buildDesktopBackdropCache(bliss, chatTitle, year, chatIcon || aimRun, xpFlag);
    renderAllCards();
    renderCurrentMovieFrame(1 / 30, true);
    if (rootEl.classList.contains('active') && !useLocalMp4 && !prefersReduced && !playing) {
      startMovie(false);
    }
  });

  const metaFilm = data.meta && data.meta.filmUrl ? String(data.meta.filmUrl) : '';
  if (metaFilm) {
    localFilmUrl = metaFilm;
    applyFilmMode(true);
  } else if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
    fetch('/api/share-assets', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => {
        if (destroyed) return;
        if (info && info.hasFilm && info.filmUrl) {
          localFilmUrl = info.filmUrl;
          applyFilmMode(true);
        }
      })
      .catch(() => {});
  }

  return {
    onActivate() {
      if (!useLocalMp4 && !prefersReduced && !playing && !recording) startMovie(false);
    },
    destroy() {
      destroyed = true;
      clearTimeout(redactTimer);
      try { ac.abort(); } catch {}
      try { pauseMovie(); } catch {}
      try { filmVideo?.pause?.(); } catch {}
      try { obs.disconnect(); } catch {}
      try { state.imgCache.clear(); } catch {}
      state.desktopCache = null;
    },
  };
}
