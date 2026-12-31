import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_ZOOM,
  MAX_ZOOM,
  CITY_FOCUS_ZOOM,
  MIN_LAT,
  MAX_LAT,
  applyAnchoredZoom,
  applyScreenPan,
  clampCamera,
  classifyWheelGesture,
  clusterMapPhotos,
  computePinClickAction,
  fitCameraToPoints,
  projectPoint,
  unprojectPoint,
  stepCameraAnimation,
  shortestLonDelta,
} from '../js/map-gestures.js';

const W = 900;
const H = 520;

test('clampCamera enforces coarse zoom, latitude, and wrapped longitude bounds', () => {
  const c1 = clampCamera({ lon: 200, lat: 85, zoom: 99 });
  assert.equal(c1.zoom, MAX_ZOOM);
  assert.equal(c1.lat, MAX_LAT);
  assert.equal(c1.lon, -160);

  const c2 = clampCamera({ lon: -220, lat: -80, zoom: 0.1 });
  assert.equal(c2.zoom, MIN_ZOOM);
  assert.equal(c2.lat, MIN_LAT);
  assert.equal(c2.lon, 140);

  const c3 = clampCamera({ lon: NaN, lat: Infinity, zoom: -5 });
  assert.equal(c3.zoom, MIN_ZOOM);
  assert.equal(c3.lat, 0);
  assert.equal(c3.lon, 0);
});

test('applyAnchoredZoom keeps cursor point pixel-locked across multi-step zooms', () => {
  let cam = { lon: 12, lat: 28, zoom: 1.05 };
  const ax = 260;
  const ay = 195;
  const beforeGeo = unprojectPoint(cam, ax, ay, W, H);

  for (let i = 0; i < 12; i++) {
    const res = applyAnchoredZoom(cam, 1.12, ax, ay, W, H);
    assert.equal(res.changed, true);
    cam = res.cam;
    const [px, py] = projectPoint(cam, beforeGeo.lon, beforeGeo.lat, W, H);
    assert.ok(Math.abs(px - ax) < 0.05, `x drifted by ${Math.abs(px - ax)}px at step ${i}`);
    assert.ok(Math.abs(py - ay) < 0.05, `y drifted by ${Math.abs(py - ay)}px at step ${i}`);
  }
  assert.ok(cam.zoom > 3.5 && cam.zoom <= MAX_ZOOM);
});

test('applyAnchoredZoom respects MIN_ZOOM and MAX_ZOOM caps cleanly', () => {
  const atMin = applyAnchoredZoom({ lon: 0, lat: 20, zoom: MIN_ZOOM }, 0.5, 450, 260, W, H);
  assert.equal(atMin.changed, false);
  assert.equal(atMin.cam.zoom, MIN_ZOOM);

  const atMax = applyAnchoredZoom({ lon: 0, lat: 20, zoom: MAX_ZOOM }, 1.5, 450, 260, W, H);
  assert.equal(atMax.changed, false);
  assert.equal(atMax.cam.zoom, MAX_ZOOM);
});

test('classifyWheelGesture distinguishes trackpad scroll, pinch, horizontal noise, and mouse wheel', () => {
  const state = { lastTrackpadTs: null };

  // Smooth trackpad two-finger scroll
  const tp = classifyWheelGesture({ deltaMode: 0, deltaX: 0, deltaY: -18, ctrlKey: false, timeStamp: 1000 }, state);
  assert.equal(tp.action, 'zoom');
  assert.equal(tp.kind, 'trackpad_scroll');
  assert.equal(tp.immediate, true);
  assert.ok(tp.factor > 1.01 && tp.factor < 1.05);
  state.lastTrackpadTs = tp.markTrackpadTs;

  // High-velocity trackpad momentum spike shortly after stays soft-clamped trackpad (never jumps wildly)
  const spike = classifyWheelGesture({ deltaMode: 0, deltaX: 0, deltaY: -240, ctrlKey: false, timeStamp: 1060 }, state);
  assert.equal(spike.kind, 'trackpad_scroll');
  assert.equal(spike.immediate, true);
  assert.ok(spike.factor > 1.10 && spike.factor <= 1.16, `spike factor ${spike.factor} out of smooth bounds`);

  // Stray horizontal trackpad swipe does not trigger unintended zoom
  const horiz = classifyWheelGesture({ deltaMode: 0, deltaX: 28, deltaY: 2, ctrlKey: false, timeStamp: 1090 }, state);
  assert.equal(horiz.action, 'ignore');
  assert.equal(horiz.kind, 'trackpad_horizontal');

  // Trackpad pinch (ctrlKey)
  const pinch = classifyWheelGesture({ deltaMode: 0, deltaX: 0, deltaY: -12, ctrlKey: true, timeStamp: 1120 }, state);
  assert.equal(pinch.action, 'zoom');
  assert.equal(pinch.kind, 'pinch');
  assert.equal(pinch.immediate, true);
  assert.ok(pinch.factor > 1.08 && pinch.factor < 1.18);

  // Discrete notched mouse wheel (after idle gap)
  const wheelPixel = classifyWheelGesture({ deltaMode: 0, deltaX: 0, deltaY: -100, ctrlKey: false, timeStamp: 2000 }, state);
  assert.equal(wheelPixel.action, 'zoom');
  assert.equal(wheelPixel.kind, 'mouse_wheel');
  assert.equal(wheelPixel.immediate, false);
  assert.ok(Math.abs(wheelPixel.factor - 1.18) < 0.01);

  // DOM_DELTA_LINE mouse wheel (e.g. Firefox)
  const wheelLine = classifyWheelGesture({ deltaMode: 1, deltaX: 0, deltaY: 3, ctrlKey: false, timeStamp: 2200 }, state);
  assert.equal(wheelLine.action, 'zoom');
  assert.equal(wheelLine.kind, 'mouse_wheel');
  assert.equal(wheelLine.immediate, false);
  assert.ok(wheelLine.factor < 1 && wheelLine.factor > 0.85);
});

test('stepCameraAnimation keeps anchored mouse-wheel/button zooms pixel-locked on every frame', () => {
  const cam = { lon: 12, lat: 28, zoom: 1.2 };
  const ax = 220;
  const ay = 180;
  const startGeo = unprojectPoint(cam, ax, ay, W, H);
  const res = applyAnchoredZoom(cam, 1.45, ax, ay, W, H);
  const target = res.cam;
  const anchor = res.anchor;

  let steps = 0;
  while (stepCameraAnimation(cam, target, 16.67, W, H, anchor) && steps < 120) {
    steps++;
    const [px, py] = projectPoint(cam, startGeo.lon, startGeo.lat, W, H);
    assert.ok(Math.abs(px - ax) < 0.1, `animated x drifted by ${Math.abs(px - ax)}px on frame ${steps}`);
    assert.ok(Math.abs(py - ay) < 0.1, `animated y drifted by ${Math.abs(py - ay)}px on frame ${steps}`);
  }
  assert.ok(steps > 1 && steps < 100);
  assert.ok(Math.abs(cam.zoom - target.zoom) < 1e-4);
});

test('stepCameraAnimation takes shortest longitude path across antimeridian', () => {
  assert.equal(shortestLonDelta(175, -175), 10);
  assert.equal(shortestLonDelta(-175, 175), -10);

  const cam = { lon: 175, lat: 20, zoom: 2.0 };
  const target = { lon: -175, lat: 20, zoom: 2.0 };
  stepCameraAnimation(cam, target, 16.67, W, H, null);
  assert.ok(cam.lon > 175 || cam.lon < -175, `expected crossing antimeridian, got lon=${cam.lon}`);
});

test('applyScreenPan moves camera inversely to drag vector and stays clamped', () => {
  const start = { lon: 0, lat: 20, zoom: 2.0 };
  const panned = applyScreenPan(start, 60, 40, W, H);
  assert.ok(panned.lon < start.lon, 'dragging right should shift camera west');
  assert.ok(panned.lat > start.lat, 'dragging down should shift camera north');

  const extreme = applyScreenPan(start, 0, 50000, W, H);
  assert.equal(extreme.lat, MAX_LAT);
});

test('fitCameraToPoints handles empty/sparse, overlapping single-spot, and multi-city windows without fabricating coordinates', () => {
  // Empty / missing coords -> neutral World fallback
  const empty = fitCameraToPoints([{ lat: null, lon: null }, { lat: NaN, lon: 10 }], W, H);
  assert.equal(empty.mode, 'fallback_empty');
  assert.equal(empty.count, 0);
  assert.equal(empty.cam.zoom, 1.05);

  // Overlapping points at one spot -> coarse 0.1-deg center, comfortable metro zoom (<= 4.5, never street-level)
  const overlapping = Array.from({ length: 25 }, () => ({ lat: 35.6762, lon: 139.6503 }));
  const overlapFit = fitCameraToPoints(overlapping, W, H);
  assert.equal(overlapFit.mode, 'single_spot');
  assert.equal(overlapFit.count, 25);
  assert.equal(overlapFit.distinctSpots, 1);
  assert.equal(overlapFit.cam.lat, 35.7);
  assert.equal(overlapFit.cam.lon, 139.7);
  assert.equal(overlapFit.cam.zoom, 3.2);

  // Multi-city month (e.g. NYC + LA) -> fits both points comfortably inside viewport
  const coastToCoast = [
    { lat: 40.71, lon: -74.01 },
    { lat: 34.05, lon: -118.24 },
  ];
  const usFit = fitCameraToPoints(coastToCoast, W, H);
  assert.equal(usFit.mode, 'fitted');
  assert.ok(usFit.cam.zoom > 1.8 && usFit.cam.zoom <= 4.5, `unexpected US zoom ${usFit.cam.zoom}`);
  for (const pt of coastToCoast) {
    const [px, py] = projectPoint(usFit.cam, pt.lon, pt.lat, W, H);
    assert.ok(px > 60 && px < W - 60, `point x=${px} clipped`);
    assert.ok(py > 80 && py < H - 40, `point y=${py} clipped`);
  }

  // Global multi-continent spread -> zooms out cleanly to frame all points
  const globalSpread = [
    { lat: 40.7, lon: -74.0 },
    { lat: 48.8, lon: 2.3 },
    { lat: 35.7, lon: 139.7 },
    { lat: -33.9, lon: 151.2 },
  ];
  const globalFit = fitCameraToPoints(globalSpread, W, H);
  assert.equal(globalFit.mode, 'fitted');
  assert.ok(globalFit.cam.zoom >= 1.05 && globalFit.cam.zoom <= 1.8, `unexpected global zoom ${globalFit.cam.zoom}`);
});

test('clusterMapPhotos groups regional spots at low zoom and splits them on drill-down without scattering co-located items', () => {
  const europePhotos = [
    { lat: 48.856, lon: 2.352, city: 'Paris', date: '2026-06-10', who: 'G', idx: 1 },
    { lat: 48.861, lon: 2.354, city: 'Paris', date: '2026-06-11', who: 'K', idx: 2 },
    { lat: 52.370, lon: 4.895, city: 'Amsterdam', date: '2026-06-12', who: 'N', idx: 3 },
    { lat: 41.387, lon: 2.168, city: 'Barcelona', date: '2026-06-14', who: 'G', idx: 4 },
    { lat: 38.722, lon: -9.139, city: 'Lisbon', date: '2026-06-15', who: 'G', idx: 5 },
  ];

  // At global World zoom, nearby Western European cities merge into a regional cluster
  const worldCam = { lon: 12, lat: 28, zoom: 1.05 };
  const worldClusters = clusterMapPhotos(europePhotos, worldCam, W, H, { radiusPx: 74 });
  assert.equal(worldClusters.length, 1, 'Expected Western Europe to cluster into 1 pin at World zoom');
  assert.equal(worldClusters[0].count, 5);
  assert.equal(worldClusters[0].distinctSpots, 4);
  assert.equal(worldClusters[0].isGroup, true);

  // Clicking the regional cluster chooses progressive 'drill' (not opening tray yet) and splits into child pins
  const plan = computePinClickAction(worldClusters[0], worldCam, W, H, { radiusPx: 74 });
  assert.equal(plan.action, 'drill');
  assert.equal(plan.openTray, false);
  assert.ok(plan.cam.zoom > worldCam.zoom * 1.5);
  assert.ok(plan.cam.zoom <= MAX_ZOOM);

  const drilledClusters = clusterMapPhotos(europePhotos, plan.cam, W, H, { radiusPx: 74 });
  assert.ok(drilledClusters.length >= 3, `Expected child pins to separate after drill-down, got ${drilledClusters.length}`);

  // Genuinely co-located photos (same coarse 0.1-deg cell) NEVER scatter even at MAX_ZOOM
  const colocated = Array.from({ length: 18 }, (_, i) => ({
    lat: 48.856 + (i % 3) * 0.002,
    lon: 2.352 + (i % 3) * 0.002,
    city: 'Paris',
    date: `2026-06-${String((i % 20) + 1).padStart(2, '0')}`,
    who: 'G',
    idx: i,
  }));
  const maxCam = { lon: 2.4, lat: 48.9, zoom: MAX_ZOOM };
  const colocatedClusters = clusterMapPhotos(colocated, maxCam, W, H, { radiusPx: 74 });
  assert.equal(colocatedClusters.length, 1, 'Co-located items inside one coarse 0.1-deg cell must never scatter');
  assert.equal(colocatedClusters[0].distinctSpots, 1);

  const inspectPlan = computePinClickAction(colocatedClusters[0], { lon: 2.4, lat: 48.9, zoom: 2.2 }, W, H);
  assert.equal(inspectPlan.action, 'inspect');
  assert.equal(inspectPlan.openTray, true);
  assert.equal(inspectPlan.cam.zoom, CITY_FOCUS_ZOOM, 'Single coarse spot auto-drill should focus cleanly at CITY_FOCUS_ZOOM');
  assert.ok(inspectPlan.cam.zoom <= MAX_ZOOM);

  // San Francisco click from coast-to-coast regional view (~4.5x) must zoom in substantially to city focus
  const sfPhotos = [
    { lat: 37.784, lon: -122.402, city: 'San Francisco', date: '2026-03-09', who: 'K', idx: 10 },
    { lat: 37.792, lon: -122.393, city: 'San Francisco', date: '2026-03-11', who: 'K', idx: 11 },
  ];
  const sfClusters = clusterMapPhotos(sfPhotos, { lon: -98, lat: 39, zoom: 4.5 }, W, H);
  assert.equal(sfClusters.length, 1);
  assert.equal(sfClusters[0].label, 'SF (2)');
  const sfPlan = computePinClickAction(sfClusters[0], { lon: -98, lat: 39, zoom: 4.5 }, W, H);
  assert.equal(sfPlan.action, 'inspect');
  assert.equal(sfPlan.openTray, true);
  assert.equal(sfPlan.cam.zoom, CITY_FOCUS_ZOOM);
  assert.ok(sfPlan.cam.zoom >= 4.5 * 3, 'Clicking SF from continental view should zoom in at least 3x closer');
});
