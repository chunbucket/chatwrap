/**
 * Pure map camera projection, bounds, and gesture math for the MapQuest Atlas view.
 * - Keeps coarse-location privacy bounds (MIN_ZOOM..MAX_ZOOM, no street-level detail).
 * - Separates continuous macOS trackpad scroll/pinch (immediate, pixel-anchored, soft-clamped)
 *   from discrete notched mouse wheel & button clicks (smooth anchored animation).
 * - Frame-rate-independent animation in log(zoom) + Mercator Y with antimeridian wrapping.
 */

export const MIN_ZOOM = 0.85;
export const MAX_ZOOM = 24.0; // Coarse metro ceiling (~50 mi scale bar on 110m vector basemap; never street-level)
export const CITY_FOCUS_ZOOM = 15.0; // Clear city/metro focus (~70 mi scale bar) when clicking a location pin
export const MIN_LAT = -52;
export const MAX_LAT = 70;
export const MERC_MIN_LAT = -56;
export const MERC_MAX_LAT = 72;

export function mercY(lat) {
  const cl = Math.max(MERC_MIN_LAT, Math.min(MERC_MAX_LAT, lat));
  return Math.log(Math.tan(Math.PI / 4 + (cl * Math.PI) / 360));
}

export function invMercY(my) {
  return (2 * Math.atan(Math.exp(my)) - Math.PI / 2) * (180 / Math.PI);
}

export function normalizeLon(lon) {
  if (lon >= -180 && lon <= 180) return lon === -0 ? 0 : lon;
  let out = ((lon + 180) % 360 + 360) % 360 - 180;
  if (out === -180 && lon > 0) out = 180;
  return out;
}

export function shortestLonDelta(fromLon, toLon) {
  return ((toLon - fromLon + 540) % 360 + 360) % 360 - 180;
}

export function clampCamera(c) {
  c.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number.isFinite(c.zoom) ? c.zoom : MIN_ZOOM));
  c.lat = Math.max(MIN_LAT, Math.min(MAX_LAT, Number.isFinite(c.lat) ? c.lat : 0));
  c.lon = normalizeLon(Number.isFinite(c.lon) ? c.lon : 0);
  return c;
}

export function mapScalePx(zoom, width, height) {
  return (Math.min(width * 0.94, height * 1.65) / (Math.PI * 2)) * zoom;
}

export function projectPoint(cam, lon, lat, width, height) {
  const cx = width * 0.5;
  const cy = height * 0.52;
  const s = mapScalePx(cam.zoom, width, height);
  return [
    cx + ((lon - cam.lon) * Math.PI / 180) * s,
    cy - (mercY(lat) - mercY(cam.lat)) * s,
  ];
}

export function unprojectPoint(cam, x, y, width, height) {
  const cx = width * 0.5;
  const cy = height * 0.52;
  const s = mapScalePx(cam.zoom, width, height);
  const dx = x - cx;
  const dy = y - cy;
  const lon = normalizeLon(cam.lon + (dx / s) * (180 / Math.PI));
  const my = mercY(cam.lat) - dy / s;
  return { lon, lat: invMercY(my), my };
}

/**
 * Compute a new camera zoomed by `factor` while pinning the geographic point
 * currently under (anchorX, anchorY) to the exact same screen pixel.
 */
export function applyAnchoredZoom(cam, factor, anchorX, anchorY, width, height) {
  const oldZ = cam.zoom;
  const newZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldZ * factor));
  if (!Number.isFinite(newZ) || Math.abs(newZ - oldZ) < 1e-6) {
    return { cam: { ...cam }, changed: false, anchor: null };
  }
  const cx = width * 0.5;
  const cy = height * 0.52;
  const sOld = mapScalePx(oldZ, width, height);
  const sNew = mapScalePx(newZ, width, height);
  const dx = anchorX - cx;
  const dy = anchorY - cy;

  const anchorLon = normalizeLon(cam.lon + (dx / sOld) * (180 / Math.PI));
  const anchorMy = mercY(cam.lat) - dy / sOld;

  const next = clampCamera({
    zoom: newZ,
    lon: anchorLon - (dx / sNew) * (180 / Math.PI),
    lat: invMercY(anchorMy + dy / sNew),
  });

  return {
    cam: next,
    changed: true,
    anchor: { x: anchorX, y: anchorY, lon: anchorLon, my: anchorMy },
  };
}

/**
 * Apply screen-space pixel pan delta (dx, dy) to a camera pose.
 */
export function applyScreenPan(cam, dx, dy, width, height) {
  const s = mapScalePx(cam.zoom, width, height);
  if (!Number.isFinite(s) || s <= 0) return { ...cam };
  const dLon = -(dx / s) * (180 / Math.PI);
  const newMy = mercY(cam.lat) + dy / s;
  return clampCamera({
    lon: cam.lon + dLon,
    lat: invMercY(newMy),
    zoom: cam.zoom,
  });
}

/**
 * Normalize and classify a browser WheelEvent into a controlled zoom step.
 * - Trackpad pinch (`ctrlKey: true`): responsive, immediate, cursor-anchored.
 * - Trackpad two-finger scroll (smooth pixel deltas): gentle, soft-clamped against
 *   macOS momentum spikes, immediate & cursor-anchored (no rubbery double-inertia).
 * - Discrete notched mouse wheel: predictable fixed-feel step with smooth anchored animation.
 */
export function classifyWheelGesture(evt, state = {}) {
  const mode = Number(evt.deltaMode || 0);
  const scale = mode === 1 ? 16 : mode === 2 ? 240 : 1;
  const rawDx = Number(evt.deltaX || 0);
  const rawDy = Number(evt.deltaY || 0);
  const dx = rawDx * scale;
  const dy = rawDy * scale;
  const now = Number.isFinite(evt.timeStamp) && evt.timeStamp > 0 ? evt.timeStamp : Date.now();

  if (Math.abs(dy) < 0.01 && Math.abs(dx) < 0.01) {
    return { action: 'ignore', kind: 'noop', factor: 1, immediate: true };
  }

  // 1. Trackpad pinch-to-zoom (macOS / Windows precision touchpad emits wheel + ctrlKey)
  if (evt.ctrlKey) {
    if (Math.abs(dy) < 0.01) return { action: 'ignore', kind: 'pinch', factor: 1, immediate: true };
    const clamped = Math.max(-40, Math.min(40, dy));
    const factor = Math.exp(-clamped * 0.0095);
    return {
      action: 'zoom',
      kind: 'pinch',
      factor,
      immediate: true,
      markTrackpadTs: now,
    };
  }

  // 2. Ignore stray horizontal-dominant two-finger swipes so zoom doesn't wobble sideways
  if (mode === 0 && Math.abs(dx) > Math.abs(dy) * 1.6 && Math.abs(dy) < 6) {
    return { action: 'ignore', kind: 'trackpad_horizontal', factor: 1, immediate: true, markTrackpadTs: now };
  }

  if (Math.abs(dy) < 0.01) {
    return { action: 'ignore', kind: 'noop', factor: 1, immediate: true };
  }

  // 3. Detect notched mouse wheel vs continuous trackpad scroll stream
  const recentTrackpad = state.lastTrackpadTs != null && (now - state.lastTrackpadTs) < 260;
  const absRawDy = Math.abs(rawDy);
  const looksNotchedPixel = mode === 0
    && rawDx === 0
    && Number.isInteger(rawDy)
    && absRawDy >= 48
    && (absRawDy % 40 === 0 || absRawDy % 100 === 0 || absRawDy % 120 === 0);

  const isMouseWheel = mode !== 0 || (!recentTrackpad && looksNotchedPixel);

  if (isMouseWheel) {
    // Predictable ~1.18x per notch, capped at ~1.34x for fast multi-notch rolls
    const notches = Math.max(-2, Math.min(2, dy / 100));
    const factor = Math.pow(1.18, -notches);
    return {
      action: 'zoom',
      kind: 'mouse_wheel',
      factor,
      immediate: false,
    };
  }

  // 4. Continuous trackpad two-finger scroll: smooth soft-clamp resists macOS fling spikes
  const softDy = Math.tanh(dy / 95) * 95;
  const factor = Math.exp(-softDy * 0.00145);
  return {
    action: 'zoom',
    kind: 'trackpad_scroll',
    factor,
    immediate: true,
    markTrackpadTs: now,
  };
}

/**
 * Advance camera toward targetCam using frame-rate-independent exponential smoothing.
 * - When `zoomAnchor` is active, interpolates log(zoom) and solves (lon, lat) analytically
 *   so the cursor-anchored point never arcs sideways during animation.
 * - Otherwise interpolates shortest longitude path, Mercator Y, and log(zoom).
 */
export function stepCameraAnimation(cam, targetCam, dtMs, width, height, zoomAnchor = null) {
  const dtSec = Math.max(0.004, Math.min(0.05, (Number(dtMs) || 16.67) / 1000));
  const alpha = 1 - Math.exp(-13 * dtSec);

  const dLon = shortestLonDelta(cam.lon, targetCam.lon);
  const curMy = mercY(cam.lat);
  const tgtMy = mercY(targetCam.lat);
  const dMy = tgtMy - curMy;
  const curLogZ = Math.log(cam.zoom);
  const tgtLogZ = Math.log(targetCam.zoom);
  const dLogZ = tgtLogZ - curLogZ;

  const done = Math.abs(dLon) < 0.004 && Math.abs(dMy) < 0.00015 && Math.abs(dLogZ) < 0.0008;
  if (done) {
    cam.lon = targetCam.lon;
    cam.lat = targetCam.lat;
    cam.zoom = targetCam.zoom;
    return false;
  }

  if (zoomAnchor && width > 0 && height > 0) {
    const nextZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.exp(curLogZ + dLogZ * alpha)));
    const cx = width * 0.5;
    const cy = height * 0.52;
    const s = mapScalePx(nextZ, width, height);
    const dx = zoomAnchor.x - cx;
    const dy = zoomAnchor.y - cy;
    cam.zoom = nextZ;
    cam.lon = normalizeLon(zoomAnchor.lon - (dx / s) * (180 / Math.PI));
    cam.lat = invMercY(zoomAnchor.my + dy / s);
    clampCamera(cam);
    return true;
  }

  cam.lon = normalizeLon(cam.lon + dLon * alpha);
  cam.lat = invMercY(curMy + dMy * alpha);
  cam.zoom = Math.exp(curLogZ + dLogZ * alpha);
  clampCamera(cam);
  return true;
}

function roundCoarse(v) {
  return Math.round(v * 10) / 10; // ~11 km coarse quantization; preserves coarse-location privacy
}

/**
 * Fit the map camera to the actual available geotagged points for a selected time window.
 * - Quantizes inputs to coarse 0.1 deg before fitting (never fabricates finer coordinates).
 * - Empty/sparse (0 geotagged points) -> neutral fallbackCam (World).
 * - Single spot or tightly overlapping points -> comfortable regional zoom (never street-level).
 * - Multi-city spread -> Mercator bounding box with generous Polaroid padding, capped at maxZoom.
 */
export function fitCameraToPoints(
  points = [],
  width = 900,
  height = 520,
  {
    fallbackCam = { lon: 12, lat: 28, zoom: 1.05 },
    minZoom = 1.05,
    maxZoom = 4.5,
    singleSpotZoom = 3.2,
  } = {},
) {
  const valid = [];
  const spotKeys = new Set();
  for (const p of points) {
    if (p?.lat == null || p?.lon == null || p.lat === '' || p.lon === '') continue;
    const lat = Number(p.lat);
    const lon = Number(p.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -85 || lat > 85 || lon < -180 || lon > 180) continue;
    const cLat = roundCoarse(lat);
    const cLon = roundCoarse(lon);
    valid.push({ lat: cLat, lon: cLon, my: mercY(cLat) });
    spotKeys.add(`${cLat.toFixed(1)},${cLon.toFixed(1)}`);
  }

  if (valid.length === 0) {
    return {
      cam: clampCamera({ ...fallbackCam }),
      mode: 'fallback_empty',
      count: 0,
      distinctSpots: 0,
    };
  }

  let minLon = Infinity, maxLon = -Infinity;
  let minLat = Infinity, maxLat = -Infinity;
  let minMy = Infinity, maxMy = -Infinity;
  for (const pt of valid) {
    if (pt.lon < minLon) minLon = pt.lon;
    if (pt.lon > maxLon) maxLon = pt.lon;
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (pt.my < minMy) minMy = pt.my;
    if (pt.my > maxMy) maxMy = pt.my;
  }

  const spanLon = maxLon - minLon;
  const spanLat = maxLat - minLat;
  const spanMy = maxMy - minMy;

  // Single point or tightly overlapping points in one metro area
  if (spanLon < 1.0 && spanLat < 0.8) {
    const cLon = roundCoarse((minLon + maxLon) * 0.5);
    const cLat = roundCoarse((minLat + maxLat) * 0.5);
    return {
      cam: clampCamera({
        lon: cLon,
        lat: cLat,
        zoom: Math.max(minZoom, Math.min(maxZoom, singleSpotZoom)),
      }),
      mode: 'single_spot',
      count: valid.length,
      distinctSpots: spotKeys.size,
    };
  }

  // Multi-spot Mercator bounding-box fit with generous padding for Polaroid pins above points
  const baseScale = mapScalePx(1, Math.max(240, width), Math.max(180, height));
  const usableW = Math.max(160, width * 0.68);
  const usableH = Math.max(120, height * 0.56);
  const reqLonRad = Math.max(0.06, (spanLon * Math.PI) / 180);
  const reqMy = Math.max(0.05, spanMy);
  const zLon = usableW / (reqLonRad * baseScale);
  const zLat = usableH / (reqMy * baseScale);
  const zoom = Math.round(Math.max(minZoom, Math.min(maxZoom, Math.min(zLon, zLat))) * 100) / 100;

  // Shift center slightly north/upward in Mercator Y so Polaroid frames hanging above top pins stay inside viewport
  const midLon = roundCoarse((minLon + maxLon) * 0.5);
  const padMy = (22 / Math.max(1, baseScale * zoom));
  const midLat = roundCoarse(invMercY((minMy + maxMy) * 0.5 + padMy));

  return {
    cam: clampCamera({ lon: midLon, lat: midLat, zoom }),
    mode: 'fitted',
    count: valid.length,
    distinctSpots: spotKeys.size,
  };
}

function cleanCityLabel(raw) {
  const s = String(raw || '').split(' / ')[0].trim();
  if (!s || /^unknown$/i.test(s)) return 'Area';
  return s;
}

function shortCityLabel(raw) {
  const clean = cleanCityLabel(raw);
  if (/^New York City$/i.test(clean)) return 'NYC';
  if (/^San Francisco$/i.test(clean)) return 'SF';
  if (/^Los Angeles$/i.test(clean)) return 'LA';
  return clean;
}

/**
 * Dynamically cluster geotagged photos in screen-space using coarse 0.1-deg (~11 km) cells.
 * - Preserves coarse-location privacy: co-located items inside a 0.1-deg cell always share
 *   one coarse spot and are never artificially scattered or jittered.
 * - Clusters nearby coarse spots within `radiusPx` at the current camera zoom so zooming in
 *   naturally splits regional groups into individual cities/areas.
 */
export function clusterMapPhotos(photos = [], cam, width = 900, height = 520, { radiusPx = 74 } = {}) {
  // 1. Pre-group into coarse 0.1-deg cells
  const cellMap = new Map();
  for (let i = photos.length - 1; i >= 0; i--) {
    const ph = photos[i];
    if (ph?.lat == null || ph?.lon == null || ph.lat === '' || ph.lon === '') continue;
    const lat = Number(ph.lat);
    const lon = Number(ph.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -85 || lat > 85 || lon < -180 || lon > 180) continue;
    const cLat = roundCoarse(lat);
    const cLon = roundCoarse(lon);
    const key = `${cLat.toFixed(1)},${cLon.toFixed(1)}`;
    let cell = cellMap.get(key);
    if (!cell) {
      cell = { key, cLat, cLon, photos: [], cityCounts: new Map() };
      cellMap.set(key, cell);
    }
    cell.photos.push(ph);
    const city = cleanCityLabel(ph.city);
    cell.cityCounts.set(city, (cell.cityCounts.get(city) || 0) + 1);
  }

  // Sort cells by count descending so major hubs anchor clusters stably across zooms
  const cells = [...cellMap.values()].sort((a, b) => b.photos.length - a.photos.length);

  // 2. Greedy screen-space clustering at current camera zoom
  const clusters = [];
  for (const cell of cells) {
    const [sx, sy] = projectPoint(cam, cell.cLon, cell.cLat, width, height);
    let target = null;
    let bestD = radiusPx;
    for (const cl of clusters) {
      const d = Math.hypot(sx - cl.anchorX, sy - cl.anchorY);
      if (d < bestD) {
        bestD = d;
        target = cl;
      }
    }
    if (!target) {
      target = {
        anchorX: sx,
        anchorY: sy,
        sumLat: 0,
        sumLon: 0,
        weight: 0,
        photos: [],
        spotKeys: new Set(),
        cityCounts: new Map(),
      };
      clusters.push(target);
    }
    const w = cell.photos.length;
    target.sumLat += cell.cLat * w;
    target.sumLon += cell.cLon * w;
    target.weight += w;
    target.spotKeys.add(cell.key);
    for (const ph of cell.photos) target.photos.push(ph);
    for (const [c, cnt] of cell.cityCounts.entries()) {
      target.cityCounts.set(c, (target.cityCounts.get(c) || 0) + cnt);
    }
  }

  // 3. Finalize coarse centroids, labels, and newest-first photo ordering
  return clusters.map(cl => {
    cl.photos.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const lat = roundCoarse(cl.sumLat / cl.weight);
    const lon = roundCoarse(cl.sumLon / cl.weight);
    const [x, y] = projectPoint(cam, lon, lat, width, height);
    const sortedCities = [...cl.cityCounts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
    const primaryCity = sortedCities[0] || 'Area';
    const extraCities = Math.max(0, sortedCities.length - 1);
    const shortPrimary = shortCityLabel(primaryCity);
    const count = cl.photos.length;

    let label;
    if (extraCities > 0) {
      label = `${shortPrimary.slice(0, 8).trim()} +${extraCities}`;
    } else if (count > 1) {
      label = `${shortPrimary.slice(0, 8).trim()} (${count})`;
    } else {
      label = shortPrimary.slice(0, 11).trim();
    }

    let title = primaryCity;
    if (sortedCities.length === 2) title = `${sortedCities[0]} & ${sortedCities[1]}`;
    else if (sortedCities.length >= 3) title = `${sortedCities[0]}, ${sortedCities[1]} +${sortedCities.length - 2} more`;

    return {
      id: `${lat.toFixed(1)},${lon.toFixed(1)}:${cl.spotKeys.size}:${count}`,
      lat,
      lon,
      x,
      y,
      photos: cl.photos,
      latest: cl.photos[0],
      count,
      distinctSpots: cl.spotKeys.size,
      cities: sortedCities,
      label,
      title,
      isGroup: cl.spotKeys.size > 1 || count > 1,
    };
  });
}

/**
 * Decide progressive drill-down behavior when a user clicks a map pin or cluster:
 * - Multi-spot cluster that can separate on zoom -> 'drill' (zoom into area to reveal child pins).
 * - Co-located single spot or cluster already at max separation -> 'inspect' (zoom cleanly into
 *   coarse area if needed AND open the accessible in-map photo tray without fabricating positions).
 */
export function computePinClickAction(cluster, cam, width = 900, height = 520, { radiusPx = 74 } = {}) {
  if (!cluster || !cluster.photos || !cluster.photos.length) {
    return { action: 'noop', cam: { ...cam }, openTray: false };
  }

  // Case 1: Multi-spot cluster — test whether zooming in splits it into distinct child pins
  if (cluster.distinctSpots > 1 && cam.zoom < MAX_ZOOM - 0.15) {
    const fit = fitCameraToPoints(cluster.photos, width, height, {
      minZoom: Math.min(MAX_ZOOM, cam.zoom + 0.5),
      maxZoom: CITY_FOCUS_ZOOM,
      singleSpotZoom: CITY_FOCUS_ZOOM,
    });
    const nextZoom = Math.min(MAX_ZOOM, Math.max(fit.cam.zoom, cam.zoom * 1.85));
    const nextCam = clampCamera({ lon: fit.cam.lon, lat: fit.cam.lat, zoom: nextZoom });
    const splitTest = clusterMapPhotos(cluster.photos, nextCam, width, height, { radiusPx });
    if (splitTest.length > 1) {
      return { action: 'drill', cam: nextCam, openTray: false, expectedChildren: splitTest.length };
    }
    // Even zoomed in, coarse cells remain within one metro cluster -> focus clearly on the city & open tray
    const cityCam = clampCamera({
      lon: cluster.lon,
      lat: cluster.lat,
      zoom: Math.max(cam.zoom, Math.min(MAX_ZOOM, CITY_FOCUS_ZOOM)),
    });
    return { action: 'inspect', cam: cityCam, openTray: true, expectedChildren: splitTest.length };
  }

  // Case 2: Single coarse spot (1 or many co-located photos) or already at MAX_ZOOM
  const targetZoom = Math.max(cam.zoom, Math.min(MAX_ZOOM, CITY_FOCUS_ZOOM));
  const nextCam = clampCamera({ lon: cluster.lon, lat: cluster.lat, zoom: targetZoom });
  return { action: 'inspect', cam: nextCam, openTray: true, expectedChildren: 1 };
}
