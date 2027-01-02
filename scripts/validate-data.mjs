#!/usr/bin/env node
/**
 * Schema & privacy-lint validator for data/wrapped-data.json and data/vault-data.json.
 * - Checks required UI contract fields, coarse 0.1-deg GPS enforcement, local media paths,
 *   and generic PII/secret/local-path heuristics.
 * - Optionally loads a user-supplied private denylist file OUTSIDE the repo via:
 *     WRAPPED_DENYLIST_FILE=/path/to/private-denylist.txt npm run validate
 *   (one term per line; blank lines and # comments are ignored).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PHONE_RE = /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LOCAL_PATH_RE = /(?:(?<![A-Za-z0-9._-])\/(?:Users|home)\/[A-Za-z0-9._-]+|C:\\Users\\|file:\/\/)/g;
const SECRET_RE = /(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{20,}|(?:api[_-]?key|token|password|secret)=[^\s&"']{8,})/gi;

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function loadExternalDenylist(denylistFile = process.env.WRAPPED_DENYLIST_FILE) {
  if (!denylistFile) return [];
  const full = path.resolve(denylistFile);
  if (!fs.existsSync(full)) {
    throw new Error(`WRAPPED_DENYLIST_FILE not found: ${full}`);
  }
  return fs.readFileSync(full, 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
}

export function validateWrappedBundle(rootDir = ROOT, { denylistFile = process.env.WRAPPED_DENYLIST_FILE } = {}) {
  const errors = [];
  const warnings = [];

  const wdPath = path.join(rootDir, 'data', 'wrapped-data.json');
  const vdPath = path.join(rootDir, 'data', 'vault-data.json');
  const geoPath = path.join(rootDir, 'data', 'land.geojson');

  for (const p of [wdPath, vdPath, geoPath]) {
    if (!fs.existsSync(p)) errors.push(`Missing required data file: ${path.relative(rootDir, p)}`);
  }
  if (errors.length) return { ok: false, errors, warnings };

  const wd = JSON.parse(fs.readFileSync(wdPath, 'utf8'));
  const vd = JSON.parse(fs.readFileSync(vdPath, 'utf8'));

  // 1. Validate wrapped-data.json contract
  if (!wd.meta || typeof wd.meta !== 'object') {
    errors.push('wrapped-data.json missing meta object (title, year, members)');
  } else {
    if (!wd.meta.title) errors.push('meta.title is required');
    if (!Number.isInteger(wd.meta.year)) errors.push('meta.year must be an integer');
    if (!Array.isArray(wd.meta.members) || wd.meta.members.length < 2) {
      errors.push('meta.members must contain at least 2 anonymized members');
    }
  }

  for (const key of ['totals', 'daily', 'monthlySummaries', 'worldCities', 'travelArcs', 'landmarks', 'peakMoments', 'principles', 'photos']) {
    if (wd[key] == null) errors.push(`wrapped-data.json missing required key: ${key}`);
  }

  const isAllTime = wd.meta?.scope === 'all_time';
  if (Array.isArray(wd.monthlySummaries)) {
    if (isAllTime) {
      if (wd.monthlySummaries.length < 1) errors.push('monthlySummaries must have at least 1 entry in all_time mode');
    } else if (wd.monthlySummaries.length !== 12) {
      errors.push(`monthlySummaries must have 12 entries (found ${wd.monthlySummaries.length})`);
    }
  }
  if (Array.isArray(wd.landmarks)) {
    if (isAllTime) {
      if (wd.landmarks.length < 1) errors.push('landmarks must have at least 1 entry in all_time mode');
      if (Array.isArray(wd.monthlySummaries) && wd.landmarks.length !== wd.monthlySummaries.length) {
        errors.push(`landmarks (${wd.landmarks.length}) and monthlySummaries (${wd.monthlySummaries.length}) must have matching lengths`);
      }
    } else if (wd.landmarks.length !== 12) {
      errors.push(`landmarks must have 12 month-by-month entries Jan..Dec (found ${wd.landmarks.length})`);
    }
  }
  if (!Array.isArray(wd.peakMoments)) {
    errors.push('peakMoments must be an array');
  } else if (wd.peakMoments.length === 0) {
    warnings.push('peakMoments is empty (expected for metadata-only Option A bundles; UI renders an empty state)');
  }
  if (!Array.isArray(wd.principles)) {
    errors.push('principles must be an array');
  } else if (wd.principles.length === 0) {
    warnings.push('principles is empty (expected for metadata-only Option A bundles; UI renders an empty state)');
  }

  // 2. Enforce coarse 0.1-deg GPS privacy, local media existence, and EXIF-free JPEGs
  let fineGpsCount = 0;
  let missingMediaCount = 0;
  let unstrippedExifCount = 0;
  const checkedMediaFiles = new Set();
  const checkCoarse = (v) => Math.abs(Math.round(v * 10) / 10 - v) < 1e-6;

  function hasJpegExifOrXmp(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== '.jpg' && ext !== '.jpeg') return false;
    const buf = fs.readFileSync(filePath);
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return false;
    const sosIdx = buf.indexOf(Buffer.from([0xff, 0xda]));
    const header = sosIdx !== -1 ? buf.subarray(0, sosIdx) : buf;
    return header.includes(Buffer.from('Exif\0\0')) || header.includes(Buffer.from('http://ns.adobe.com/xap'));
  }

  function checkLocalMediaRef(relSrc) {
    if (!relSrc || /^https?:\/\//i.test(relSrc)) return;
    const full = path.resolve(rootDir, relSrc);
    if (checkedMediaFiles.has(full)) return;
    checkedMediaFiles.add(full);
    if (!fs.existsSync(full)) {
      missingMediaCount++;
      return;
    }
    if (hasJpegExifOrXmp(full)) {
      unstrippedExifCount++;
    }
  }

  for (const ph of wd.photos || []) {
    if (ph.lat != null && ph.lon != null) {
      if (!checkCoarse(Number(ph.lat)) || !checkCoarse(Number(ph.lon))) fineGpsCount++;
    }
    checkLocalMediaRef(ph.src);
  }
  for (const wc of wd.worldCities || []) {
    if (wc.lat != null && wc.lon != null) {
      if (!checkCoarse(Number(wc.lat)) || !checkCoarse(Number(wc.lon))) fineGpsCount++;
    }
  }
  for (const arc of wd.travelArcs || []) {
    for (const [la, lo] of [[arc.lat1, arc.lon1], [arc.lat2, arc.lon2]]) {
      if (la != null && lo != null && (!checkCoarse(Number(la)) || !checkCoarse(Number(lo)))) fineGpsCount++;
    }
  }
  for (const lm of wd.landmarks || []) {
    checkLocalMediaRef(lm.photo);
    if (Array.isArray(lm.chapters)) {
      for (const ch of lm.chapters) {
        if (ch?.photo) checkLocalMediaRef(ch.photo);
        if (Array.isArray(ch?.photoSrcs)) {
          for (const s of ch.photoSrcs) checkLocalMediaRef(s);
        }
      }
    }
  }
  if (fineGpsCount > 0) {
    errors.push(`Found ${fineGpsCount} coordinate(s) with finer-than-0.1-deg GPS precision (quantize to 0.1 deg for coarse privacy)`);
  }
  if (missingMediaCount > 0) {
    errors.push(`Found ${missingMediaCount} missing local media file reference(s)`);
  }
  if (unstrippedExifCount > 0) {
    errors.push(`Found ${unstrippedExifCount} local JPEG file(s) with unstripped EXIF/XMP metadata`);
  }
  if (Array.isArray(wd.photos) && wd.photos.length === 0) {
    warnings.push('photos is empty (no exported display photos in this bundle)');
  }

  // 3. Validate vault-data.json contract
  if (!vd.stats || !Array.isArray(vd.links) || !Array.isArray(vd.files)) {
    errors.push('vault-data.json must contain stats, links[], and files[]');
  }

  // 4. Generic privacy, local-path & secret lint (non-exhaustive regex heuristics)
  const denylistTerms = loadExternalDenylist(denylistFile);
  const denylistRe = denylistTerms.length
    ? new RegExp(`\\b(${denylistTerms.map(escapeRegExp).join('|')})\\b`, 'gi')
    : null;

  for (const [label, obj] of [['wrapped-data.json', wd], ['vault-data.json', vd]]) {
    const raw = JSON.stringify(obj);
    const phones = raw.match(PHONE_RE) || [];
    const emails = raw.match(EMAIL_RE) || [];
    const secrets = raw.match(SECRET_RE) || [];
    const localPaths = raw.match(LOCAL_PATH_RE) || [];
    if (phones.length) errors.push(`${label}: detected ${phones.length} phone-number-like string(s)`);
    if (emails.length) errors.push(`${label}: detected ${emails.length} email-like string(s)`);
    if (secrets.length) errors.push(`${label}: detected ${secrets.length} potential secret/token pattern(s)`);
    if (localPaths.length) errors.push(`${label}: detected ${localPaths.length} local filesystem path string(s)`);
    if (denylistRe) {
      const hits = raw.match(denylistRe) || [];
      if (hits.length) errors.push(`${label}: matched ${hits.length} term(s) from external WRAPPED_DENYLIST_FILE`);
    }
  }

  if (fs.existsSync(path.join(rootDir, '.vercel'))) {
    warnings.push('.vercel directory present (remove or keep gitignored before sharing publicly)');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      title: wd.meta?.title,
      year: wd.meta?.year,
      members: (wd.meta?.members || []).map(m => m.id),
      dailyCount: (wd.daily || []).length,
      landmarksCount: (wd.landmarks || []).length,
      photosCount: (wd.photos || []).length,
      peakMomentsCount: (wd.peakMoments || []).length,
      principlesCount: (wd.principles || []).length,
      vaultLinksCount: (vd.links || []).length,
      vaultFilesCount: (vd.files || []).length,
      denylistTermsChecked: denylistTerms.length,
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = validateWrappedBundle(ROOT);
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}
