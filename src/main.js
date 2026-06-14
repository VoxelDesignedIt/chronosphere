import Globe from "globe.gl";
import { THEMES } from "./themes.js";
import { rgba, hex, hueFor, eventColor, eventSwatch } from "./colors.js";

/* ---------------- Snapshot manifest (matches data/years/*.geojson) ---------------- */
const YEARS = [
  { id: "bc3000", year: -3000 }, { id: "bc2000", year: -2000 },
  { id: "bc1000", year: -1000 }, { id: "bc500", year: -500 },
  { id: "bc323", year: -323 }, { id: "bc200", year: -200 },
  { id: "bc1", year: -1 }, { id: "100", year: 100 },
  { id: "400", year: 400 }, { id: "600", year: 600 },
  { id: "800", year: 800 }, { id: "1000", year: 1000 },
  { id: "1279", year: 1279 }, { id: "1492", year: 1492 },
  { id: "1600", year: 1600 }, { id: "1715", year: 1715 },
  { id: "1815", year: 1815 }, { id: "1914", year: 1914 },
  { id: "1945", year: 1945 }, { id: "2010", year: 2010 },
];
const N = YEARS.length;
const TICK_LABEL = { "-3000": "3000 BCE", "-500": "500 BCE", "-1": "1 CE", "1000": "1000", "1492": "1492", "1815": "1815", "2010": "2010" };

/* ---------------- State ---------------- */
const state = {
  theme: THEMES.realistic,
  themeName: "realistic",
  mode: "empires",
  snapshots: [],          // array of feature-arrays
  history: { eras: [], civs: [], oldest: [] },
  countries: [],          // fact dossiers (data/countries.json)
  peoples: [],            // ancient peoples & cultures (data/peoples.json)
  index: 0,
  progress: 0,
  playing: false,
  speed: 1,
  rotate: true,
  hoverPoly: null,
  firstRender: true,
  fillOpacity: 0.62,      // how opaque the territory fills are (slider-controlled)
  morphAlpha: 1,          // crossfade envelope during era transitions (ink-bleed)
  scrubbing: false,       // true while dragging the timeline (skip the slow morph)
};

/* ---------------- DOM ---------------- */
const $ = (id) => document.getElementById(id);
const els = {
  globe: $("globe"), loader: $("loader"), loaderFill: $("loaderFill"), loaderStatus: $("loaderStatus"),
  eraKicker: $("eraKicker"), eraTitle: $("eraTitle"), eraSummary: $("eraSummary"),
  eraPowers: $("eraPowers"), eraEvents: $("eraEvents"), eventCount: $("eventCount"),
  detailPanel: $("detailPanel"), detailBody: $("detailBody"), detailClose: $("detailClose"),
  eraPanel: $("eraPanel"), eraCollapse: $("eraCollapse"),
  slider: $("slider"), ticks: $("ticks"), yearBig: $("yearBig"), yearEra: $("yearEra"),
  playBtn: $("playBtn"), speed: $("speed"), rotateBtn: $("rotateBtn"), hint: $("hint"),
  opacity: $("opacity"),
};

/* ---------------- Helpers ---------------- */
const fmtYear = (y) => (y < 0 ? `${Math.abs(Math.round(y))} BCE` : `${Math.round(y)} CE`);
const sovereignOf = (d) => d?.properties?.SUBJECTO || d?.properties?.NAME || "Unclaimed";
const nameOf = (d) => d?.properties?.NAME || "Unknown";
const lerp = (a, b, t) => a + (b - a) * t;

// Word-boundary-aware match: true when a word in one string starts with the other.
// Handles inflections (russia↔russian, mongol↔mongols) without false hits like
// "america" inside "mesoamerican".
const _esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function fuzzyHit(target, key) {
  if (!target || !key) return false;
  const a = target.toLowerCase(), b = key.toLowerCase();
  return new RegExp("(^|[^a-z0-9])" + _esc(b)).test(a) || new RegExp("(^|[^a-z0-9])" + _esc(a)).test(b);
}

// Live fill colors — alpha = user opacity × morph envelope, so opacity drags and
// the ink-bleed crossfade both work by simply re-evaluating these accessors.
function capAlpha() { return Math.max(0, Math.min(1, state.fillOpacity * state.morphAlpha)); }
function capColorOf(d) {
  const p = state.theme.pal, hue = hueFor(sovereignOf(d)), a = capAlpha();
  return d === state.hoverPoly
    ? rgba(hue, p.capS + 12, Math.min(p.capL + 16, 90), Math.min(a + 0.3, 1))
    : rgba(hue, p.capS, p.capL, a);
}
function sideColorOf(d) { const p = state.theme.pal; return rgba(hueFor(sovereignOf(d)), p.sideS, p.sideL, capAlpha() * 0.9); }
function strokeColorOf(d) { const p = state.theme.pal; return rgba(hueFor(sovereignOf(d)), p.strokeS, p.strokeL, p.strokeA * state.morphAlpha); }
function swatchOf(d) { const p = state.theme.pal; return hex(hueFor(sovereignOf(d)), p.capS, Math.min(p.capL + 8, 70)); }
function altOf(d) { return d === state.hoverPoly ? state.theme.polygonAltitudeHover : state.theme.polygonAltitude; }
function refreshPolyColors() {
  if (world) world.polygonCapColor(capColorOf).polygonSideColor(sideColorOf).polygonStrokeColor(strokeColorOf);
}

function polyCentroid(geom) {
  let x = 0, y = 0, n = 0;
  const add = (ring) => { for (const p of ring) { x += p[0]; y += p[1]; n++; } };
  if (!geom) return { lat: 0, lng: 0 };
  if (geom.type === "Polygon") geom.coordinates.forEach(add);
  else if (geom.type === "MultiPolygon") geom.coordinates.forEach((poly) => poly.forEach(add));
  return n ? { lng: x / n, lat: y / n } : { lat: 0, lng: 0 };
}

/* Geometry normalization: the conic-polygon geometry used for the caps fills the
   region to one side of each ring, so rings must be wound consistently —
   exterior CLOCKWISE, holes COUNTER-CLOCKWISE — or a country's fill balloons to
   cover the whole globe. The source data is inconsistently wound, so we rewind. */
const DEG = Math.PI / 180;
// Signed spherical area (steradians). Its sign encodes ring winding correctly even
// for polygons that cross the antimeridian or enclose a pole — a planar shoelace
// gets those wrong, which makes the conic-polygon fill balloon to the whole globe.
function sphericalArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n - 1; i++) {
    const p = ring[i], q = ring[i + 1];
    a += (q[0] - p[0]) * DEG * (2 + Math.sin(p[1] * DEG) + Math.sin(q[1] * DEG));
  }
  return a / 2;
}
function ringOk(ring) {
  if (!ring || ring.length < 4) return false;
  for (const p of ring) {
    if (!p || !isFinite(p[0]) || !isFinite(p[1]) || Math.abs(p[0]) > 180.001 || Math.abs(p[1]) > 90.001) return false;
  }
  return true;
}
// Validate + rewind one polygon's rings; returns rings or null if the exterior is degenerate.
function cleanPolygon(rings) {
  if (!rings || !rings.length || !ringOk(rings[0])) return null;
  const kept = [rings[0], ...rings.slice(1).filter(ringOk)];
  return kept.map((ring, idx) => {
    const wantPos = idx === 0; // exterior +spherical-area, holes −
    return (sphericalArea(ring) > 0) !== wantPos ? ring.slice().reverse() : ring;
  });
}
function processFeatures(features) {
  const out = [];
  for (const f of features) {
    if (!f.properties || !f.properties.NAME) continue; // drop unnamed regions (Antarctica / ocean artifacts)
    const g = f.geometry;
    if (!g) continue;
    let geometry = null;
    if (g.type === "Polygon") {
      const r = cleanPolygon(g.coordinates);
      if (r) geometry = { type: "Polygon", coordinates: r };
    } else if (g.type === "MultiPolygon") {
      const polys = g.coordinates.map(cleanPolygon).filter(Boolean);
      if (polys.length) geometry = { type: "MultiPolygon", coordinates: polys };
    }
    if (geometry) out.push({ type: "Feature", properties: f.properties, geometry });
  }
  return out;
}

let parchmentURL = null;
function makeParchmentURL() {
  const c = document.createElement("canvas");
  c.width = c.height = 1024;
  const g = c.getContext("2d");
  g.fillStyle = "#ddcaa0"; g.fillRect(0, 0, 1024, 1024);
  // mottled stains
  for (let i = 0; i < 1400; i++) {
    const r = 20 + Math.random() * 120;
    const x = Math.random() * 1024, y = Math.random() * 1024;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const tone = Math.random() > 0.5 ? "120,90,50" : "200,180,130";
    grd.addColorStop(0, `rgba(${tone},${0.015 + Math.random() * 0.03})`);
    grd.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grd; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  // speckle
  for (let i = 0; i < 60000; i++) {
    g.fillStyle = `rgba(80,55,25,${Math.random() * 0.05})`;
    g.fillRect(Math.random() * 1024, Math.random() * 1024, 1, 1);
  }
  return c.toDataURL("image/png");
}

/* ---------------- Globe ---------------- */
let world;
function initGlobe() {
  parchmentURL = makeParchmentURL();

  world = Globe()(els.globe)
    .width(window.innerWidth).height(window.innerHeight)
    .showGraticules(true)
    .polygonsTransitionDuration(0)
    .polygonCapColor(capColorOf)
    .polygonSideColor(sideColorOf)
    .polygonStrokeColor(strokeColorOf)
    .polygonAltitude(altOf)
    .polygonLabel((d) => tooltipHTML(d))
    .onPolygonHover(onHover)
    .onPolygonClick((d) => openCountry(d))
    // event pulses
    .ringColor((d) => (t) => eventColor(d.type, state.theme.ringColorAlpha * (1 - t)))
    .ringMaxRadius(5).ringPropagationSpeed(2.2).ringRepeatPeriod(1300)
    .ringLat((d) => d.lat).ringLng((d) => d.lng)
    // conquest / migration arcs
    .arcColor((d) => [eventColor(d.type, 0.05), eventColor(d.type, 0.95)])
    .arcStroke(0.7).arcDashLength(0.4).arcDashGap(0.18).arcDashAnimateTime(2600)
    .arcAltitudeAutoScale(0.5)
    .arcStartLat((d) => d.sLat).arcStartLng((d) => d.sLng)
    .arcEndLat((d) => d.eLat).arcEndLng((d) => d.eLng)
    // clickable event markers
    .pointLat((d) => d.lat).pointLng((d) => d.lng)
    .pointColor((d) => eventSwatch(d.type)).pointAltitude(0.03).pointRadius(0.5)
    .pointLabel((d) => d._ev ? `<div style="font:600 12px sans-serif;color:#fff">${d._ev.name}</div>` : "")
    .onPointClick((d) => d._ev && openEvent(d._ev))
    // civ / nation labels (clickable)
    .labelLat((d) => d.lat).labelLng((d) => d.lon)
    .labelText((d) => d._kind === "nation" ? d.name : (d.shortName || d.name))
    .labelColor((d) => d._kind === "nation" ? "#ffd166" : (d.color || "#22d3ee"))
    .labelSize(1.1).labelDotRadius(0.5).labelResolution(2).labelAltitude(0.012)
    .onLabelClick((d) => (d._kind === "nation" ? openNation(d) : openCiv(d)));

  const ctr = world.controls();
  ctr.autoRotate = state.rotate;
  ctr.autoRotateSpeed = 0.32;
  ctr.enableDamping = true; ctr.dampingFactor = 0.12;
  ctr.minDistance = 130; ctr.maxDistance = 520;

  world.pointOfView({ lat: 22, lng: 14, altitude: 3.4 }, 0);
  sizeGlobe();
  window.addEventListener("resize", sizeGlobe);
  if (window.ResizeObserver) new ResizeObserver(sizeGlobe).observe(els.globe);
}

function sizeGlobe() {
  if (!world) return;
  const w = els.globe.clientWidth || window.innerWidth || 1280;
  const h = els.globe.clientHeight || window.innerHeight || 800;
  world.width(w).height(h);
}

function tooltipHTML(d) {
  const sov = sovereignOf(d), nm = nameOf(d);
  const sw = swatchOf(d);
  const sub = sov !== nm ? `<div style="opacity:.7;font-size:11px">⤷ part of ${sov}</div>` : "";
  return `<div class="globe-tooltip" style="background:rgba(8,12,24,.9);color:#eaf2ff;padding:8px 11px;border-radius:8px;border:1px solid rgba(120,160,220,.3);font-size:13px">
    <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${sw};margin-right:6px"></span><b>${nm}</b>${sub}
    <div style="opacity:.5;font-size:10px;margin-top:3px">click to explore</div></div>`;
}

function onHover(d) {
  if (state.morphAlpha < 1) return; // ignore hover mid-crossfade
  state.hoverPoly = d || null;
  world.polygonsTransitionDuration(220);
  refreshPolyColors();
  world.polygonAltitude(altOf);
}

/* ---------------- Theme ---------------- */
function applyTheme(name) {
  const t = THEMES[name];
  state.theme = t; state.themeName = name;
  document.documentElement.dataset.theme = name;
  document.body.dataset.theme = name;
  if (t.fillOpacity != null) { state.fillOpacity = t.fillOpacity; if (els.opacity) els.opacity.value = t.fillOpacity; }

  world.backgroundColor(t.background);
  world.backgroundImageUrl(t.backgroundImage || null);
  world.showAtmosphere(true).atmosphereColor(t.atmosphere).atmosphereAltitude(t.atmosphereAltitude);

  const img = name === "parchment" ? parchmentURL : t.globeImage;
  world.globeImageUrl(img || null);
  world.bumpImageUrl(t.bumpImage || null);

  const mat = world.globeMaterial();
  if (mat) {
    // globe.gl's material can ship without a .color (multi-instance quirk); mint one from emissive's ctor.
    const C = (mat.emissive && mat.emissive.constructor) || (mat.color && mat.color.constructor);
    const setCol = (prop, val) => { if (mat[prop] && mat[prop].set) mat[prop].set(val); else if (C) mat[prop] = new C(val); };
    setCol("color", t.globeColor);
    setCol("emissive", t.emissive);
    mat.emissiveIntensity = t.emissiveIntensity;
    setCol("specular", name === "realistic" ? "#22324f" : "#000000");
    mat.shininess = name === "realistic" ? 12 : 5;
    mat.needsUpdate = true;
  }

  // theme lighting — globe.gl's defaults are tuned bright for the blue-marble; dim for neon/parchment
  for (const l of world.scene().children) {
    if (l.type === "AmbientLight" && t.ambient != null) l.intensity = t.ambient;
    else if (l.type === "DirectionalLight" && t.directional != null) l.intensity = t.directional;
  }

  world.polygonsTransitionDuration(0);
  refreshPolyColors(); // colors depend on theme palette + opacity

  // sync theme buttons
  document.querySelectorAll('#themeSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === name));
  renderMarkers();
}

/* ---------------- Snapshot / index ---------------- */
function swapSnapshot(idx) {
  world.polygonsTransitionDuration(0);
  world.polygonsData(state.snapshots[idx] || []);
  refreshPolyColors();
  renderEra();
  renderMarkers();
}

let morphReq = null;
// Ink-bleed crossfade: the old map dissolves toward the Earth, the geometry swaps
// while invisible, then the new map bleeds in. No rising/sinking plates, just color.
function morphTo(idx) {
  if (morphReq) { // already mid-morph (fast play / quick steps): snap, don't stack fades
    cancelAnimationFrame(morphReq); morphReq = null; state.morphAlpha = 1; swapSnapshot(idx); return;
  }
  state.hoverPoly = null;
  const OUT = 420, IN = 720;
  const t0 = performance.now();
  let swapped = false;
  const step = (now) => {
    const e = now - t0;
    if (e < OUT) {
      state.morphAlpha = 1 - e / OUT;              // dissolve current toward the Earth
      refreshPolyColors();
      morphReq = requestAnimationFrame(step);
    } else if (!swapped) {
      state.morphAlpha = 0; swapSnapshot(idx); swapped = true; // swap while fully transparent
      morphReq = requestAnimationFrame(step);
    } else if (e < OUT + IN) {
      const k = (e - OUT) / IN;
      state.morphAlpha = 1 - Math.pow(1 - k, 3);    // ease-out bleed-in
      refreshPolyColors();
      morphReq = requestAnimationFrame(step);
    } else {
      state.morphAlpha = 1; refreshPolyColors(); morphReq = null;
    }
  };
  morphReq = requestAnimationFrame(step);
}

function setIndex(idx, animate = true) {
  idx = Math.max(0, Math.min(N - 1, idx));
  const changed = idx !== state.index || state.firstRender;
  state.index = idx;
  if (!changed) return;
  if (state.firstRender || !animate || state.scrubbing) {
    if (morphReq) { cancelAnimationFrame(morphReq); morphReq = null; }
    state.morphAlpha = 1;
    swapSnapshot(idx);
    state.firstRender = false;
  } else {
    morphTo(idx);
  }
}

function setProgress(p) {
  state.progress = Math.max(0, Math.min(N - 1, p));
  els.slider.value = state.progress;
  const lo = Math.floor(state.progress), hi = Math.min(N - 1, Math.ceil(state.progress)), frac = state.progress - lo;
  const yr = lerp(YEARS[lo].year, YEARS[hi].year, frac);
  els.yearBig.textContent = fmtYear(yr);
  const era = eraFor(Math.round(state.progress));
  els.yearEra.textContent = era ? "· " + era.title : "";
  document.querySelectorAll(".tick").forEach((tk, i) => tk.classList.toggle("active", i === Math.round(state.progress)));
  setIndex(Math.round(state.progress));
}

/* ---------------- Era panel ---------------- */
const eraFor = (idx) => state.history.eras.find((e) => e.year === YEARS[idx]?.year);
const civsActiveAt = (year) => state.history.civs.filter((c) => year >= c.founded && year <= (c.ended ?? 3000));

function renderEra() {
  const idx = state.index;
  const era = eraFor(idx);
  const year = YEARS[idx].year;
  if (!era) {
    els.eraKicker.textContent = fmtYear(year);
    els.eraTitle.textContent = "The World in " + fmtYear(year);
    els.eraSummary.textContent = state.history.eras.length ? "No record for this era yet." : "Loading the historical record…";
    els.eraPowers.innerHTML = ""; els.eraEvents.innerHTML = ""; els.eventCount.textContent = "";
    renderCivSection([]);
    return;
  }
  els.eraKicker.textContent = fmtYear(year);
  els.eraTitle.textContent = era.title;
  els.eraSummary.textContent = era.summary;
  els.eraSummary.classList.add("clamp");
  els.eraPowers.innerHTML = (era.dominantPowers || []).map((p) => {
    const sw = hex(hueFor(p), state.theme.pal.capS, 60);
    return `<span class="chip"><span class="dot" style="background:${sw}"></span>${p}</span>`;
  }).join("");

  const evs = (era.events || []).slice().sort((a, b) => a.startYear - b.startYear);
  els.eventCount.textContent = evs.length ? `(${evs.length})` : "";
  els.eraEvents.innerHTML = evs.map((e, i) => {
    const yr = e.endYear && e.endYear !== e.startYear ? `${fmtYear(e.startYear)}–${fmtYear(e.endYear)}` : fmtYear(e.startYear);
    return `<button class="event" data-ev="${i}" style="--ev-color:${eventSwatch(e.type)}">
      <div class="event-head"><span class="event-name">${e.name}</span><span class="event-yr">${yr}</span></div>
      <div class="event-type">${e.type}</div>
      <div class="event-out">${e.outcome}</div></button>`;
  }).join("");
  els.eraEvents.querySelectorAll(".event").forEach((b) =>
    b.addEventListener("click", () => openEvent(evs[+b.dataset.ev])));

  renderCivSection(civsActiveAt(year));
}

let civSection;
function renderCivSection(civs) {
  if (!civSection) {
    civSection = document.createElement("div");
    civSection.className = "era-section";
    els.eraEvents.closest("#eraPanel").appendChild(civSection);
  }
  if (!civs.length) { civSection.innerHTML = ""; return; }
  civSection.innerHTML = `<div class="era-label">Civilizations Alive Now</div>
    <div class="chips">${civs.map((c) => `<span class="chip civ-chip" data-civ="${c.name}" style="cursor:pointer">
      <span class="dot" style="background:${c.color}"></span>${c.shortName || c.name}</span>`).join("")}</div>`;
  civSection.querySelectorAll(".civ-chip").forEach((ch) =>
    ch.addEventListener("click", () => openCiv(state.history.civs.find((c) => c.name === ch.dataset.civ))));
}

/* ---------------- Markers / events layer ---------------- */
const finite = (n) => typeof n === "number" && isFinite(n);

function renderMarkers() {
  if (!world) return;
  const idx = state.index, year = YEARS[idx].year, era = eraFor(idx);

  if (state.mode === "oldest") {
    world.ringsData([]).arcsData([]).pointsData([]);
    world.labelsData(state.history.oldest.filter((n) => finite(n.lat) && finite(n.lon)).map((n) => ({ ...n, _kind: "nation" })));
    return;
  }

  // empires mode: event pulses + conquest arcs + clickable points; civ labels
  const evs = (era ? era.events || [] : []).filter((e) => finite(e.lat) && finite(e.lon));
  world.ringsData(evs.map((e) => ({ lat: e.lat, lng: e.lon, type: e.type })));
  world.arcsData(evs.filter((e) => finite(e.fromLat) && finite(e.fromLon) && finite(e.toLat) && finite(e.toLon)).map((e) => ({
    sLat: e.fromLat, sLng: e.fromLon, eLat: e.toLat, eLng: e.toLon, type: e.type,
  })));
  world.pointsData(evs.map((e) => ({ lat: e.lat, lng: e.lon, type: e.type, _ev: e })));
  world.labelsData(civsActiveAt(year).filter((c) => finite(c.lat) && finite(c.lon)).map((c) => ({ ...c, _kind: "civ" })));
}

/* ---------------- Detail panel ---------------- */
function showDetail(html) {
  els.detailBody.innerHTML = html;
  els.detailPanel.classList.remove("hidden");
}
function setRotate(on) {
  state.rotate = on;
  if (world) world.controls().autoRotate = on;
  els.rotateBtn.classList.toggle("active", on);
}
function flyTo(lat, lng, altitude = 1.7) {
  setRotate(false); // hold the view while exploring a selection
  world.pointOfView({ lat, lng, altitude }, 1100);
}

function matchCiv(d) {
  const names = [sovereignOf(d), nameOf(d)];
  return state.history.civs.find((c) => {
    const keys = [c.name, c.shortName].filter(Boolean);
    return keys.some((k) => names.some((n) => fuzzyHit(n, k)));
  });
}

// --- live area of the drawn territory (this year) ---
function geoAreaSqMi(geom) {
  if (!geom) return 0;
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
  let st = 0;
  for (const poly of polys) for (const ring of poly) st += sphericalArea(ring); // exterior +, holes −
  return Math.abs(st) * 6371 * 6371 * 0.386102; // steradians → km² → sq mi
}
const fmtArea = (sqmi) => (sqmi >= 1 ? Math.round(sqmi).toLocaleString() + " sq mi" : "—");
const fmtNum = (n) => (!n ? "—" : n >= 1e9 ? (n / 1e9).toFixed(2) + " B" : n >= 1e6 ? (n / 1e6).toFixed(1) + " M" : Math.round(n).toLocaleString());

// --- match a clicked polity to a curated dossier ---
let countryIndex = null;
function buildCountryIndex() {
  countryIndex = (state.countries || []).map((c) => ({
    c, keys: [c.name, ...(c.aliases || [])].map((s) => (s || "").toLowerCase()).filter((s) => s.length >= 4),
  }));
}
function matchCountry(nm, sov) {
  if (!countryIndex) buildCountryIndex();
  const tryMatch = (target) => {
    if (!target) return null;
    const t = target.toLowerCase();
    let best = null, bestLen = 0;
    for (const { c, keys } of countryIndex) for (const k of keys) {
      if (fuzzyHit(t, k) && k.length > bestLen) { best = c; bestLen = k.length; }
    }
    return best;
  };
  return tryMatch(nm) || tryMatch(sov); // the clicked polity's own name wins over its overlord
}

// --- ancient peoples & cultures ---
let peopleIndex = null;
function buildPeopleIndex() {
  peopleIndex = (state.peoples || []).map((p) => ({
    p, keys: [p.name, ...(p.aliases || [])].map((s) => (s || "").toLowerCase()).filter((s) => s.length >= 4),
  }));
}
function matchPeople(nm, sov) {
  if (!peopleIndex) buildPeopleIndex();
  const tryMatch = (target) => {
    if (!target) return null;
    const t = target.toLowerCase();
    let best = null, bestLen = 0;
    for (const { p, keys } of peopleIndex) for (const k of keys) {
      if (fuzzyHit(t, k) && k.length > bestLen) { best = p; bestLen = k.length; }
    }
    return best;
  };
  return tryMatch(nm) || tryMatch(sov);
}

// Rough region label from a centroid, for the geo-fallback overview.
function regionLabel(lat, lng) {
  const inB = (la1, la2, lo1, lo2) => lat >= la1 && lat <= la2 && lng >= lo1 && lng <= lo2;
  if (inB(-48, -9, 110, 156)) return "Aboriginal Australia";
  if (lat > 60) return "the Arctic";
  if (inB(-56, 13, -82, -34)) return (lng >= -80 && lng <= -62 && lat >= -40 && lat <= 2) ? "the Andes" : "South America";
  if (inB(7, 33, -118, -58)) return "Mesoamerica & the Caribbean";
  if (inB(13, 72, -170, -52)) return "North America";
  if (inB(12, 40, 33, 63)) return "the Near East & Arabia";
  if (inB(17, 37, -18, 36)) return "North Africa & the Sahara";
  if (inB(-36, 17, -18, 52)) return "Sub-Saharan Africa";
  if (inB(35, 72, -25, 45)) return "Europe";
  if (inB(38, 56, 45, 120)) return "the Eurasian steppe";
  if (inB(50, 75, 55, 180)) return "Siberia";
  if (inB(5, 36, 66, 92)) return "South Asia";
  if (inB(-11, 30, 92, 142)) return "Southeast Asia";
  if (inB(20, 52, 98, 146)) return "East Asia";
  if (lng >= 150 || lng <= -150) return "the Pacific islands";
  return "this part of the world";
}
function subsistenceType(name) {
  const n = (name || "").toLowerCase();
  if (/hunter|gather|forager|fisher|shellfish|marine mammal|bison/.test(n)) return "foragers";
  if (/pastoral|herder|nomad/.test(n)) return "pastoralists";
  if (/farmer|cereal|agricultur/.test(n)) return "farmers";
  if (/culture|complex|focus|phase|tradition|ware|pottery|burials|mound/.test(n)) return "culture";
  if (/kingdom|empire|sultanate|dynasty|caliphate|confeder|city-state|republic/.test(n)) return "state";
  return "people";
}
// Build a meaningful overview for any uncurated polity, from its name + place + era.
function generatePeople(name, geom, year) {
  const c = polyCentroid(geom), region = regionLabel(c.lat, c.lng), t = subsistenceType(name);
  const era = year < 0 ? `around ${Math.abs(year)} BCE` : `around ${year} CE`;
  let who, distinct, values;
  if (t === "foragers") {
    who = `A mobile foraging people of ${region}, living by hunting, fishing, and gathering wild foods ${era}.`;
    distinct = `Rather than cities, kings, or standing armies, they lived in small, mobile kin-bands that moved with the seasons — a way of life far older than any empire on this map.`;
    values = `Their real wealth was knowledge — of animals, plants, water, and the turning year — and most such societies prized sharing, egalitarian kinship, and a deep bond with the land.`;
  } else if (t === "pastoralists") {
    who = `A herding people of ${region}, living off their livestock ${era}.`;
    distinct = `They followed grass and water with their herds instead of farming fixed fields, which gave them mobility, reach, and a fierce independence from settled states.`;
    values = `They prized their animals as wealth and identity, kinship and hospitality, and the freedom of open country.`;
  } else if (t === "farmers") {
    who = `A farming society of ${region}, working the land ${era}.`;
    distinct = `By settling to plant and harvest, they built villages, stored surplus, and grew the denser populations from which towns, crafts, and chiefs would later rise.`;
    values = `They prized fertile land, the cycle of planting and harvest, ancestral ties to place, and communal labor.`;
  } else if (t === "culture") {
    who = `An archaeological culture of ${region}, known mainly through what it left in the ground ${era}.`;
    distinct = `We know them not from their own writing but from their pottery, tools, burials, and settlements — the fingerprints of a people whose name and language are often lost.`;
    values = `What survives speaks of skilled craft, exchange with neighbors, and evident care for their dead.`;
  } else if (t === "state") {
    who = `A kingdom or organized polity of ${region}, holding territory ${era}.`;
    distinct = `Unlike the mobile peoples around them, they concentrated power under rulers, with defined borders, tribute or taxes, and the trappings of a state.`;
    values = `They prized dynasty and legitimacy, control of trade and land, and the prestige of monuments and courts.`;
  } else {
    who = `A people of ${region}, present on the map ${era}.`;
    distinct = `They held their own territory and identity among the shifting patchwork of peoples and powers of their time.`;
    values = `Like their neighbors, they prized kinship, their land, and their own customs and beliefs.`;
  }
  return { name, region, period: "", who, distinct, values, fact: null, color: hex(hueFor(name), 50, 52) };
}

const looseMatch = (name, other) => { if (!name || !other) return false; const a = name.toLowerCase(), b = other.toLowerCase(); return a.includes(b) || b.includes(a); };
function eraWarsFor(nm, sov) {
  const era = eraFor(state.index);
  if (!era) return [];
  const keys = [nm, sov].filter(Boolean);
  return (era.events || []).filter((e) => (e.aggressor || e.defender) &&
    keys.some((k) => looseMatch(k, e.aggressor) || looseMatch(k, e.defender)));
}

function openCountry(d) {
  if (!d) return;
  const sov = sovereignOf(d), nm = nameOf(d);
  const civ = matchCiv(d);
  const cn = matchCountry(nm, sov);
  const year = YEARS[state.index].year;
  const area = geoAreaSqMi(d.geometry);
  const wars = eraWarsFor(nm, sov);

  // Not a modern country or a deep-dive civ → a people / culture overview
  if (!civ && !cn) {
    const pe = matchPeople(nm, sov) || generatePeople(nm, d.geometry, year);
    renderPeopleCard(pe, nm, sov, d, area, year, wars);
    return;
  }

  const sw = (civ && civ.color) || (cn && cn.color) || swatchOf(d);

  const facts = [["Area · " + fmtYear(year), fmtArea(area)]];
  if (cn) {
    facts.push(["Established", cn.established != null ? fmtYear(cn.established) : "—"]);
    if (cn.capital) facts.push(["Capital", cn.capital]);
    if (cn.government) facts.push(["Government", cn.government]);
    if (cn.population) facts.push([cn.status === "historical" ? "Peak pop." : "Population", fmtNum(cn.population)]);
    if (cn.areaSqMi && cn.status === "historical") facts.push(["Peak extent", fmtArea(cn.areaSqMi)]);
  }
  const subject = sov !== nm && !looseMatch(nm, sov); // ignore short-form sovereigns (e.g. "Russian Empire" / "Russia")
  const subline = subject ? `Subject to <b>${sov}</b>`
    : cn ? (cn.status === "historical" ? "Historical state" : "Sovereign state") : "Independent polity";
  const kicker = (cn && cn.region) || fmtYear(year);

  let html = `<div class="d-flag" style="background:${sw}"></div>
    <div class="d-kicker">${kicker}</div>
    <h2 class="d-title">${nm}</h2>
    <div class="d-sub">${subline}</div>
    <div class="qf-grid">${facts.map(([k, v]) => `<div class="qf"><span class="qf-k">${k}</span><span class="qf-v">${v}</span></div>`).join("")}</div>`;

  if (cn) {
    html += `<div class="d-block"><h4>Military record</h4>
      <p><span class="stat">${cn.notableWars ?? "—"}</span> major wars · <span class="stat win">${cn.warsWon ?? "—"}</span> won</p>
      ${cn.warRecord ? `<p class="dim-p">${cn.warRecord}</p>` : ""}
      ${cn.establishedNote ? `<p class="dim-p">Established ${fmtYear(cn.established)} — ${cn.establishedNote}</p>` : ""}</div>`;
  }
  if (wars.length) {
    html += `<div class="d-block"><h4>Conflicts around ${fmtYear(year)}</h4><ul class="d-list">${
      wars.map((w) => `<li><b>${w.name}</b> — ${w.outcome}</li>`).join("")}</ul></div>`;
  }
  if (cn && cn.coolFacts && cn.coolFacts.length) {
    html += `<div class="d-block"><h4>Did you know</h4><ul class="d-list">${cn.coolFacts.map((f) => `<li>${f}</li>`).join("")}</ul></div>`;
  }
  if (civ) {
    html += `<div class="d-divider"></div>
      <div class="d-block"><h4>Values &amp; Government</h4><p>${civ.values}</p></div>
      <div class="d-block"><h4>Beliefs</h4><p>${civ.beliefs}</p></div>
      <div class="d-block"><h4>Architecture — and why</h4><p>${civ.architecture}</p></div>
      <div class="d-block dim"><h4>Legacy</h4><p>${civ.legacy}</p></div>`;
  }
  showDetail(html);
  const ctr = polyCentroid(d.geometry);
  const alt = area > 4e6 ? 2.7 : area > 8e5 ? 2.5 : area > 1e5 ? 2.35 : 2.25; // keep the whole globe framed between the panels
  flyTo(ctr.lat, ctr.lng, alt);
}

// Overview card for a people / culture (curated entry or geo-generated)
function renderPeopleCard(p, nm, sov, d, area, year, wars) {
  const subject = sov !== nm && !looseMatch(nm, sov);
  const subline = subject ? `Subject to <b>${sov}</b>` : "People &amp; culture";
  const kicker = [p.region, p.period].filter(Boolean).join(" · ") || fmtYear(year);
  let html = `<div class="d-flag" style="background:${p.color || swatchOf(d)}"></div>
    <div class="d-kicker">${kicker}</div>
    <h2 class="d-title">${nm}</h2>
    <div class="d-sub">${subline}</div>
    <div class="qf-grid">
      <div class="qf"><span class="qf-k">Area · ${fmtYear(year)}</span><span class="qf-v">${fmtArea(area)}</span></div>
      ${p.period ? `<div class="qf"><span class="qf-k">Era</span><span class="qf-v" style="font-size:13px;line-height:1.2">${p.period}</span></div>` : ""}
    </div>
    <div class="d-block"><h4>Who they were</h4><p>${p.who}</p></div>
    <div class="d-block"><h4>What set them apart</h4><p>${p.distinct}</p></div>
    <div class="d-block"><h4>What they valued</h4><p>${p.values}</p></div>`;
  if (p.fact) html += `<div class="d-block dim"><h4>Did you know</h4><p>${p.fact}</p></div>`;
  if (wars.length) html += `<div class="d-block"><h4>Conflicts around ${fmtYear(year)}</h4><ul class="d-list">${
    wars.map((w) => `<li><b>${w.name}</b> — ${w.outcome}</li>`).join("")}</ul></div>`;
  showDetail(html);
  const ctr = polyCentroid(d.geometry);
  const alt = area > 4e6 ? 2.7 : area > 8e5 ? 2.5 : area > 1e5 ? 2.35 : 2.25;
  flyTo(ctr.lat, ctr.lng, alt);
}

function openCiv(c) {
  if (!c) return;
  const span = `${fmtYear(c.founded)} – ${c.ended == null ? "present" : fmtYear(c.ended)}`;
  showDetail(`<div class="d-flag" style="background:${c.color}"></div>
    <div class="d-kicker">${c.region}</div>
    <h2 class="d-title">${c.name}</h2>
    <div class="d-sub">${span}</div>
    <div class="d-meta">
      <div><span class="k">Founded</span><span class="v">${fmtYear(c.founded)}</span></div>
      <div><span class="k">Peak</span><span class="v">${fmtYear(c.peak)}</span></div>
      <div><span class="k">Fell</span><span class="v">${c.ended == null ? "—" : fmtYear(c.ended)}</span></div>
    </div>
    <div class="d-block"><h4>Values &amp; Government</h4><p>${c.values}</p></div>
    <div class="d-block"><h4>Beliefs</h4><p>${c.beliefs}</p></div>
    <div class="d-block"><h4>Architecture — and why</h4><p>${c.architecture}</p></div>
    <div class="d-block"><h4>Achievements</h4><ul class="d-list">${(c.achievements || []).map((a) => `<li>${a}</li>`).join("")}</ul></div>
    <div class="d-block dim"><h4>Legacy</h4><p>${c.legacy}</p></div>`);
  flyTo(c.lat, c.lon, 1.7);
}

function openEvent(e) {
  if (!e) return;
  const yr = e.endYear && e.endYear !== e.startYear ? `${fmtYear(e.startYear)} – ${fmtYear(e.endYear)}` : fmtYear(e.startYear);
  const sides = (e.aggressor || e.defender)
    ? `<div class="d-meta"><div><span class="k">Aggressor</span><span class="v">${e.aggressor || "—"}</span></div><div><span class="k">Against</span><span class="v">${e.defender || "—"}</span></div></div>` : "";
  showDetail(`<div class="d-flag" style="background:${eventSwatch(e.type)}"></div>
    <div class="d-kicker">${e.type} · ${yr}</div>
    <h2 class="d-title">${e.name}</h2>${sides}
    <div class="d-block"><h4>What happened</h4><p>${e.outcome}</p></div>`);
  flyTo(e.lat, e.lon, 1.6);
}

function openNation(nat) {
  showDetail(`<div class="d-flag" style="background:#ffd166"></div>
    <div class="d-kicker">Among the oldest nations on Earth</div>
    <h2 class="d-title">${nat.name}</h2>
    <div class="d-sub">Capital: ${nat.capital}</div>
    <div class="d-meta"><div><span class="k">Continuous since</span><span class="v">${fmtYear(nat.foundedYear)}</span></div></div>
    <div class="d-block"><h4>The claim</h4><p>${nat.claim}</p></div>
    <div class="d-block dim"><h4>Did you know</h4><p>${nat.funFact}</p></div>`);
  flyTo(nat.lat, nat.lon, 1.7);
}

/* ---------------- Timeline playback ---------------- */
let lastT = 0;
function tick(ts) {
  requestAnimationFrame(tick);
  const dt = lastT ? (ts - lastT) / 1000 : 0; lastT = ts;
  if (state.playing) {
    let p = state.progress + dt * 0.5 * state.speed; // ~2s per snapshot at 1x
    if (p >= N - 1) { p = N - 1; state.playing = false; els.playBtn.textContent = "▶"; }
    setProgress(p);
  }
}

function buildTicks() {
  els.ticks.innerHTML = "";
  YEARS.forEach((y, i) => {
    const tk = document.createElement("div");
    tk.className = "tick";
    tk.style.left = (i / (N - 1)) * 100 + "%";
    tk.textContent = TICK_LABEL[String(y.year)] || "";
    tk.addEventListener("click", () => { stopPlay(); state.scrubbing = false; setProgress(i); });
    els.ticks.appendChild(tk);
  });
}

function animateTo(targetIdx) {
  const start = state.progress, dur = 700, t0 = performance.now();
  function step(t) {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    setProgress(lerp(start, targetIdx, e));
    if (k < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function stopPlay() { state.playing = false; els.playBtn.textContent = "▶"; }

/* ---------------- UI wiring ---------------- */
let scrubT = null;
function wireUI() {
  els.slider.addEventListener("input", () => {
    stopPlay(); state.scrubbing = true; setProgress(parseFloat(els.slider.value)); hideHint();
    clearTimeout(scrubT); scrubT = setTimeout(() => { state.scrubbing = false; }, 220);
  });
  els.opacity.addEventListener("input", () => {
    state.fillOpacity = parseFloat(els.opacity.value);
    if (world) world.polygonsTransitionDuration(0);
    refreshPolyColors();
  });
  els.playBtn.addEventListener("click", () => {
    state.playing = !state.playing;
    els.playBtn.textContent = state.playing ? "❚❚" : "▶";
    if (state.playing && state.progress >= N - 1) setProgress(0);
    hideHint();
  });
  els.speed.addEventListener("input", () => (state.speed = parseFloat(els.speed.value)));
  els.rotateBtn.addEventListener("click", () => setRotate(!state.rotate));
  els.rotateBtn.classList.toggle("active", state.rotate);

  document.querySelectorAll("#themeSeg .seg-btn").forEach((b) =>
    b.addEventListener("click", () => applyTheme(b.dataset.theme)));
  document.querySelectorAll("#modeSeg .seg-btn").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("#modeSeg .seg-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.mode = b.dataset.mode;
      renderMarkers();
      if (state.mode === "oldest") flyTo(25, 20, 2.6);
    }));

  els.detailClose.addEventListener("click", () => { els.detailPanel.classList.add("hidden"); setRotate(true); });
  els.eraSummary.addEventListener("click", () => els.eraSummary.classList.toggle("clamp"));
  els.eraCollapse.addEventListener("click", () => els.eraPanel.classList.toggle("collapsed"));
}
let hintTimer;
function hideHint() { els.hint.classList.add("gone"); }

/* ---------------- Load ---------------- */
async function loadData() {
  let done = 0;
  const bump = (msg) => { done++; els.loaderFill.style.width = (done / (N + 1)) * 100 + "%"; if (msg) els.loaderStatus.textContent = msg; };
  const STATUS = ["Charting Bronze-Age kingdoms…", "Tracing empires across the steppe…", "Drawing the ancient seas…", "Following the silk roads…", "Mapping the age of sail…", "Assembling the modern world…"];
  const tasks = YEARS.map((y, i) =>
    fetch(`data/years/${y.id}.geojson`).then((r) => r.json()).then((g) => { bump(STATUS[i % STATUS.length]); return processFeatures(g.features); }));
  state.snapshots = await Promise.all(tasks);
  try {
    const r = await fetch("data/history.json");
    if (r.ok) state.history = await r.json();
  } catch (_) {}
  try {
    const r = await fetch("data/countries.json");
    if (r.ok) state.countries = await r.json();
  } catch (_) {}
  try {
    const r = await fetch("data/peoples.json");
    if (r.ok) state.peoples = await r.json();
  } catch (_) {}
  bump("Spinning up the globe…");
}

async function main() {
  buildTicks();
  await loadData();
  initGlobe();
  wireUI();
  window.__cs = {
    get world() { return world; }, state, sizeGlobe, applyTheme, setProgress,
    openCountry, openCiv, openEvent, openNation,
    render: () => { if (!world) return; world.controls().update(); world.camera().updateMatrixWorld(true); world.scene().updateMatrixWorld(true); world.renderer().render(world.scene(), world.camera()); },
  };
  applyTheme("realistic");
  setIndex(0, false);
  setProgress(0);
  requestAnimationFrame(tick);
  setTimeout(() => { els.loader.classList.add("done"); world.pointOfView({ lat: 22, lng: 14, altitude: 2.6 }, 2600); }, 350);
  hintTimer = setTimeout(hideHint, 9000);
}
main();
