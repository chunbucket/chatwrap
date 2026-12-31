/**
 * Offline adaptive map filter derivation from coarse group photo/location metadata.
 * - Zero hard-coded city assumptions; works for any geography.
 * - Never equates a visit with a verified home or exposes precise individual locations.
 * - Falls back neutrally to Auto + World when location evidence is sparse or ambiguous.
 */

export const WORLD_CAMERA = Object.freeze({ lon: 12, lat: 28, zoom: 1.05 });
export const MAX_DERIVED_PILLS = 2; // Keep filter row visibly sparse: Auto + World + at most 2 top hubs/regions (max 4 pills total)

export const MACRO_REGIONS = Object.freeze([
  {
    id: 'north_america',
    label: 'North America',
    shortLabel: 'N. America',
    defaultCam: { lon: -96, lat: 38, zoom: 2.35 },
    match: (lat, lon) => lat >= 14 && lat <= 72 && lon >= -168 && lon <= -52,
  },
  {
    id: 'europe',
    label: 'Europe',
    shortLabel: 'Europe',
    defaultCam: { lon: 12, lat: 48, zoom: 2.45 },
    match: (lat, lon) => lat >= 34 && lat <= 72 && lon >= -25 && lon <= 45,
  },
  {
    id: 'asia',
    label: 'Asia',
    shortLabel: 'Asia',
    defaultCam: { lon: 108, lat: 28, zoom: 2.25 },
    match: (lat, lon) => lat >= -10 && lat <= 68 && lon > 45 && lon <= 155,
  },
  {
    id: 'latin_america',
    label: 'Latin America',
    shortLabel: 'LatAm',
    defaultCam: { lon: -66, lat: -14, zoom: 2.05 },
    match: (lat, lon) => lat >= -56 && lat < 14 && lon >= -118 && lon <= -32,
  },
  {
    id: 'africa',
    label: 'Africa',
    shortLabel: 'Africa',
    defaultCam: { lon: 18, lat: 4, zoom: 2.1 },
    match: (lat, lon) => lat >= -36 && lat < 34 && lon >= -20 && lon <= 52,
  },
  {
    id: 'oceania',
    label: 'Oceania',
    shortLabel: 'Oceania',
    defaultCam: { lon: 142, lat: -26, zoom: 2.4 },
    match: (lat, lon) => lat >= -50 && lat < -10 && lon >= 110 && lon <= 180,
  },
]);

function roundCoarse(v) {
  return Math.round(v * 10) / 10; // ~11 km coarse quantization; never street-level
}

function cleanPlaceLabel(raw) {
  const base = String(raw || '').split(' / ')[0].trim();
  if (!base || /^unknown$|^transit$/i.test(base)) return '';
  if (base.length > 12 && /\s+City$/i.test(base)) {
    return base.replace(/\s+City$/i, '').trim();
  }
  return base;
}

function slugId(prefix, label) {
  const s = String(label || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return `${prefix}_${s || 'area'}`;
}

export function classifyMacroRegion(lat, lon) {
  for (const r of MACRO_REGIONS) {
    if (r.match(lat, lon)) return r;
  }
  return null;
}

function fitCoarseCamera(lats, lons, fallbackCam, { minZoom = 1.65, maxZoom = 3.25 } = {}) {
  if (!lats.length) return { ...fallbackCam };
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const cLat = roundCoarse((minLat + maxLat) / 2);
  const cLon = roundCoarse((minLon + maxLon) / 2);
  const spanLon = Math.max(8, maxLon - minLon);
  const spanLat = Math.max(6, maxLat - minLat);
  const zLon = 140 / spanLon;
  const zLat = 82 / spanLat;
  const zoom = Math.round(Math.max(minZoom, Math.min(maxZoom, Math.min(zLon, zLat))) * 100) / 100;
  return { lon: cLon, lat: cLat, zoom };
}

/**
 * Derive adaptive coarse map filters from a group's geotagged items.
 *
 * Inference thresholds:
 * - Minimum dataset support: >= 8 valid geotagged items; otherwise neutral Auto + World fallback.
 * - Recurrent metro/place hub (NOT equated to a verified home):
 *   Coarse ~0.65° (~70 km) cluster with >= 12 items, >= 25% of geotagged items,
 *   >= 3 distinct months, and (if dataset has >= 2 senders) >= 2 distinct senders.
 *   Camera zoom is capped at 4.5x (~metro scale, never street-level).
 * - Active macro-region:
 *   Continent/macro-region with >= 15 items, >= 15% share, (>= 2 distinct clusters or >= 2 months),
 *   and NOT already mostly covered (>= 65%) by promoted hub(s) in the same region.
 * - Total pills are capped at 4 (Auto, World, plus at most 2 top data-derived hubs/regions);
 *   ordinary manual pan/zoom handles exploring any other area without a crowded filter bar.
 */
export function buildAdaptiveMapFilters(photos = []) {
  const valid = [];
  const allSenders = new Set();

  for (const p of photos) {
    const lat = Number(p?.lat);
    const lon = Number(p?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -85 || lat > 85 || lon < -180 || lon > 180) continue;
    if (p?.who) allSenders.add(String(p.who));
    valid.push({
      lat: roundCoarse(lat),
      lon: roundCoarse(lon),
      city: cleanPlaceLabel(p?.city),
      month: String(p?.month || (p?.date || '').slice(0, 7) || ''),
      day: String(p?.date || '').slice(0, 10),
      who: String(p?.who || ''),
    });
  }

  const totalGeotagged = valid.length;
  const multiSenderDataset = allSenders.size >= 2;
  const cameras = { world: { ...WORLD_CAMERA } };
  for (const r of MACRO_REGIONS) {
    cameras[r.id] = { ...r.defaultCam };
  }
  const primary = [
    { id: 'auto', label: 'Auto', kind: 'auto', title: 'Follow active month or timeline selection' },
    { id: 'world', label: 'World', kind: 'world', title: 'Global overview' },
  ];

  if (totalGeotagged < 8) {
    return {
      mode: 'fallback_insufficient_data',
      totalGeotagged,
      primary,
      cameras,
      defaultPreset: 'world',
      inferenceSummary: 'Insufficient geotagged data (< 8 items); using neutral World/Auto defaults.',
    };
  }

  // 1. Coarse spatial clustering (~0.65° radius ≈ 70 km) using already-quantized points
  const clusters = [];
  for (const pt of valid) {
    let best = null;
    let bestD = 0.65;
    for (const cl of clusters) {
      const d = Math.hypot(pt.lat - cl.lat, pt.lon - cl.lon);
      if (d <= bestD) {
        bestD = d;
        best = cl;
      }
    }
    if (!best) {
      best = {
        lat: pt.lat,
        lon: pt.lon,
        sumLat: 0,
        sumLon: 0,
        count: 0,
        cityVotes: new Map(),
        months: new Set(),
        days: new Set(),
        senders: new Set(),
      };
      clusters.push(best);
    }
    best.count += 1;
    best.sumLat += pt.lat;
    best.sumLon += pt.lon;
    best.lat = roundCoarse(best.sumLat / best.count);
    best.lon = roundCoarse(best.sumLon / best.count);
    if (pt.city) best.cityVotes.set(pt.city, (best.cityVotes.get(pt.city) || 0) + 1);
    if (pt.month) best.months.add(pt.month);
    if (pt.day) best.days.add(pt.day);
    if (pt.who) best.senders.add(pt.who);
  }

  for (const cl of clusters) {
    const topCity = [...cl.cityVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const reg = classifyMacroRegion(cl.lat, cl.lon);
    cl.label = topCity || (reg ? `${reg.shortLabel} Area` : 'Active Area');
    cl.regionId = reg?.id || null;
    cl.share = cl.count / totalGeotagged;
    cl.id = slugId('hub', cl.label);
  }
  clusters.sort((a, b) => b.count - a.count);

  // Deduplicate cluster IDs if two distant areas share a fallback name
  const usedIds = new Set(['auto', 'world', ...MACRO_REGIONS.map(r => r.id)]);
  for (const cl of clusters) {
    let cid = cl.id;
    let n = 2;
    while (usedIds.has(cid)) cid = `${cl.id}_${n++}`;
    cl.id = cid;
    usedIds.add(cid);
  }

  // 2. Promote up to 2 recurrent metro hubs (strong multi-month group evidence only)
  const hubs = clusters.filter(cl =>
    cl.count >= 12
    && cl.share >= 0.25
    && cl.months.size >= 3
    && (!multiSenderDataset || cl.senders.size >= 2)
  ).slice(0, 2);

  for (const h of hubs) {
    cameras[h.id] = { lon: h.lon, lat: h.lat, zoom: 4.5 };
    primary.push({
      id: h.id,
      label: h.label,
      kind: 'hub',
      count: h.count,
      months: h.months.size,
      title: `Most active area (${h.count} geotagged items across ${h.months.size} months)`,
    });
  }

  // 3. Aggregate macro-regions from the group's points (for fitted cameras & non-redundant region pills)
  const byRegion = new Map();
  for (const pt of valid) {
    const reg = classifyMacroRegion(pt.lat, pt.lon);
    if (!reg) continue;
    let st = byRegion.get(reg.id);
    if (!st) {
      st = { reg, count: 0, lats: [], lons: [], months: new Set(), days: new Set(), clusterIds: new Set() };
      byRegion.set(reg.id, st);
    }
    st.count += 1;
    st.lats.push(pt.lat);
    st.lons.push(pt.lon);
    if (pt.month) st.months.add(pt.month);
    if (pt.day) st.days.add(pt.day);
  }
  for (const cl of clusters) {
    if (cl.regionId && byRegion.has(cl.regionId)) {
      byRegion.get(cl.regionId).clusterIds.add(cl.id);
    }
  }

  for (const st of byRegion.values()) {
    cameras[st.reg.id] = fitCoarseCamera(st.lats, st.lons, st.reg.defaultCam, { minZoom: 1.7, maxZoom: 3.1 });
  }

  // Promote distinct, non-redundant macro-regions up to MAX_DERIVED_PILLS total derived pills
  const activeRegions = [...byRegion.values()]
    .filter(st => {
      const share = st.count / totalGeotagged;
      const multiSpread = st.clusterIds.size >= 2 || st.months.size >= 2;
      const coveredByHubs = hubs
        .filter(h => h.regionId === st.reg.id)
        .reduce((sum, h) => sum + h.count, 0);
      const redundantWithHub = coveredByHubs > 0 && (
        coveredByHubs / st.count >= 0.65 || (st.count - coveredByHubs) < 10
      );
      return st.count >= 15 && share >= 0.15 && multiSpread && !redundantWithHub;
    })
    .sort((a, b) => b.count - a.count);

  for (const st of activeRegions) {
    if (primary.length >= 2 + MAX_DERIVED_PILLS) break;
    const useShort = st.reg.label.length > 10;
    primary.push({
      id: st.reg.id,
      label: useShort ? st.reg.shortLabel : st.reg.label,
      kind: 'region',
      count: st.count,
      title: `${st.reg.label} (${st.count} geotagged items across ${st.clusterIds.size} area${st.clusterIds.size === 1 ? '' : 's'})`,
    });
  }

  const derivedCount = primary.length - 2;
  return {
    mode: derivedCount > 0 ? 'adaptive' : 'fallback_ambiguous',
    totalGeotagged,
    primary,
    cameras,
    defaultPreset: 'world',
    inferenceSummary: derivedCount > 0
      ? `Derived ${hubs.length} recurrent area(s) and ${primary.filter(p => p.kind === 'region').length} active region(s) from ${totalGeotagged} geotagged items.`
      : `No recurrent hub or multi-spread region met evidence thresholds (${totalGeotagged} items); showing neutral Auto/World pills.`,
  };
}
