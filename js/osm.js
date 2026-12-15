// OpenStreetMap download (Overpass API) and conversion to local-metre features.
import { cacheGet, cachePut } from './cache.js';

// The main server is the only reliable one but returns 502/504/429 under load, so it is retried.
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const ATTEMPT_TIMEOUT_MS = 150000;

const ROAD_WIDTH = {
  motorway: 16, trunk: 14, primary: 11, secondary: 9, tertiary: 8,
  motorway_link: 7, trunk_link: 7, primary_link: 7, secondary_link: 6, tertiary_link: 6,
  unclassified: 6, residential: 6, living_street: 5, service: 4, pedestrian: 4,
  track: 3, footway: 2, path: 1.5, cycleway: 2, steps: 2,
};
const WATERWAY_WIDTH = { river: 14, canal: 10, stream: 3, drain: 2, ditch: 1.5 };
const RAIL = new Set(['rail', 'light_rail', 'monorail', 'narrow_gauge', 'tram']);

const RES = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'apartments', 'residential',
  'bungalow', 'dormitory', 'farm', 'cabin', 'static_caravan']);
const COM = new Set(['commercial', 'office', 'retail', 'supermarket', 'hotel', 'kiosk', 'shop', 'mall']);
const IND = new Set(['industrial', 'warehouse', 'factory', 'manufacture', 'storage_tank', 'hangar', 'service']);
const CIVIC = new Set(['school', 'university', 'college', 'kindergarten', 'hospital', 'public', 'civic',
  'government', 'church', 'mosque', 'temple', 'chapel', 'cathedral', 'train_station', 'transportation',
  'fire_station', 'library', 'museum', 'stadium', 'sports_hall', 'sports_centre', 'grandstand']);
const MINOR = new Set(['garage', 'garages', 'shed', 'roof', 'carport', 'hut', 'toilets', 'container']);

const SERVICES = new Set(['restaurant', 'cafe', 'fast_food', 'food_court', 'school', 'kindergarten', 'college',
  'university', 'clinic', 'hospital', 'doctors', 'pharmacy', 'bank', 'library', 'marketplace', 'place_of_worship',
  'community_centre', 'post_office']);

export function emptyFeatures() {
  return { buildings: [], lines: [], areas: [], trees: [], pois: [], coast: [], names: [], crossings: [] };
}

// A feature's name as tagged, with its English and Malay forms where mapped, so labels can follow
// the language toggle.
function nameOf(t) {
  const name = t.name ?? t['name:en'] ?? t['name:ms'];
  return name ? { name, en: t['name:en'], ms: t['name:ms'] } : null;
}

// What a named point is, for its label's colour and rank.
const FOOD = new Set(['restaurant', 'cafe', 'fast_food', 'food_court', 'bar', 'pub', 'ice_cream']);
const HEALTH = new Set(['hospital', 'clinic', 'doctors', 'dentist', 'pharmacy']);
const EDU = new Set(['school', 'kindergarten', 'college', 'university', 'library']);
function nameKind(t) {
  if (poiKind(t) === 'transit') return 'transit';
  if (t.tourism || t.historic) return 'tourism';
  if (t.amenity === 'place_of_worship') return 'worship';
  if (HEALTH.has(t.amenity) || t.healthcare) return 'health';
  if (EDU.has(t.amenity)) return 'edu';
  if (FOOD.has(t.amenity)) return 'food';
  if (t.shop || ['marketplace', 'bank', 'post_office'].includes(t.amenity)) return 'shop';
  if (t.leisure) return 'leisure';
  if (t.office) return 'office';
  return t.amenity ? 'civic' : null;
}

function poiKind(t) {
  if (t.highway === 'bus_stop' || ['station', 'halt', 'tram_stop'].includes(t.railway) || t.public_transport === 'station') return 'transit';
  if (t.shop || SERVICES.has(t.amenity)) return 'amenity';
  return null;
}

export async function fetchOSM(bbox, onStatus) {
  const b = [bbox.s, bbox.w, bbox.n, bbox.e].map((v) => v.toFixed(6)).join(',');
  const query = `[out:json][timeout:90][bbox:${b}];
(
  way["building"];
  relation["type"="multipolygon"]["building"];
  way["building:part"];
  relation["type"="multipolygon"]["building:part"];
  way["highway"];
  way["railway"];
  way["waterway"];
  way["natural"="coastline"];
  way["natural"~"^(water|wood|scrub|grassland|heath|beach|sand|bare_rock|scree|wetland|glacier)$"];
  relation["type"="multipolygon"]["natural"~"^(water|wood|scrub|grassland|beach|sand|bare_rock|wetland|glacier)$"];
  way["landuse"];
  relation["type"="multipolygon"]["landuse"];
  way["leisure"~"^(park|garden|pitch|golf_course|playground|recreation_ground|swimming_pool)$"];
  relation["type"="multipolygon"]["leisure"~"^(park|garden|golf_course|swimming_pool)$"];
  way["barrier"~"^(fence|wall|hedge|retaining_wall)$"];
  node["highway"="crossing"];
  way["amenity"="parking"];
  node["natural"="tree"];
  node["shop"];
  node["amenity"~"^(${[...SERVICES].join('|')})$"];
  node["highway"="bus_stop"];
  node["railway"~"^(station|halt|tram_stop)$"];
  node["public_transport"="station"];
  node["name"]["amenity"];
  node["name"]["tourism"];
  node["name"]["historic"];
  node["name"]["leisure"];
  node["name"]["office"];
);
out geom qt;`;
  // Overpass is often slow (30 s+ queues), so finished downloads are kept in the Cache API.
  // Bump v when the query changes so old cached answers are not reused.
  const cacheKey = `https://realterra.cache/osm?v=6&bbox=${b}`;
  const hit = await cacheGet(cacheKey).catch(() => null);
  if (hit) {
    onStatus?.('from cache');
    return JSON.parse(hit);
  }

  let lastErr;
  for (const [attempt, url] of ENDPOINTS.entries()) {
    const host = new URL(url).host;
    if (attempt > 0) {
      onStatus?.(`${lastErr?.message ?? 'failed'}, retrying`);
      await new Promise((r) => setTimeout(r, 3000));
    }
    const started = performance.now();
    const timer = setInterval(() => {
      onStatus?.(`waiting for ${host} · ${Math.round((performance.now() - started) / 1000)} s`);
    }, 1000);
    try {
      onStatus?.(`waiting for ${host}`);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`${host} returned ${res.status}`);
      const text = await res.text();
      cachePut(cacheKey, text).catch(() => {});
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
    } finally {
      clearInterval(timer);
    }
  }
  throw lastErr;
}

export function parseOSM(json, frame) {
  const h = frame.size / 2;
  const f = emptyFeatures();
  const parts = [];
  const local = (geom) => geom.filter(Boolean).map((p) => frame.toLocal(p.lon, p.lat));
  for (const el of json.elements || []) {
    const t = el.tags || {};
    if (el.type === 'node') {
      const [x, z] = frame.toLocal(el.lon, el.lat);
      if (Math.abs(x) >= h || Math.abs(z) >= h) continue;
      const kind = poiKind(t);
      const name = nameOf(t), named = name && nameKind(t);
      if (named && f.names.length < 8000) f.names.push({ x, z, kind: named, ...name });
      if (t.highway === 'crossing' && f.crossings.length < 5000) f.crossings.push([x, z]);
      if (kind) { if (f.pois.length < 8000) f.pois.push({ x, z, kind }); }
      else if (t.natural === 'tree' && f.trees.length < 15000) f.trees.push([x, z]);
    } else if (el.type === 'way' && el.geometry) {
      const pts = local(el.geometry);
      const closed = pts.length > 3 && samePt(pts[0], pts[pts.length - 1]);
      if (t.building && t.building !== 'no') {
        if (closed) addBuilding(f, pts, t, el.id, h);
        continue;
      }
      if (t['building:part'] && t['building:part'] !== 'no') {
        if (closed) addPart(parts, pts, t, el.id);
        continue;
      }
      // Coastlines keep their direction: by OSM convention land is on the left, sea on the right.
      if (t.natural === 'coastline') {
        f.coast.push(pts);
        continue;
      }
      const line = lineKind(t);
      if (line) for (const piece of clipPolyline(pts, h)) f.lines.push({ ...line, pts: piece });
      const kind = areaKind(t);
      if (kind && closed) f.areas.push({ kind, detail: areaDetail(t), outers: [pts], inners: [] });
    } else if (el.type === 'relation' && el.members) {
      const ways = el.members.filter((m) => m.type === 'way' && m.geometry);
      const outers = joinWays(ways.filter((m) => m.role !== 'inner').map((m) => local(m.geometry)));
      if (t.building) {
        for (const r of outers) addBuilding(f, r, t, el.id, h);
        continue;
      }
      if (t['building:part']) {
        for (const r of outers) addPart(parts, r, t, el.id);
        continue;
      }
      const kind = areaKind(t);
      if (!kind) continue;
      const inners = joinWays(ways.filter((m) => m.role === 'inner').map((m) => local(m.geometry)));
      f.areas.push({ kind, detail: areaDetail(t), outers, inners });
    }
  }
  attachParts(f, parts, h);
  if (f.buildings.length > 25000) f.buildings.length = 25000;
  return f;
}

// Simple 3D Buildings: an outline with building:part children is drawn as its parts instead.
// Parts with no outline around them become buildings of their own.
function attachParts(f, parts, h) {
  for (const p of parts) {
    const host = f.buildings.find((b) => p.cx >= b.minX && p.cx <= b.maxX && p.cz >= b.minZ && p.cz <= b.maxZ
      && pointInRing([p.cx, p.cz], b.ring));
    if (host) host.parts.push(p);
    else if (Math.abs(p.cx) < h && Math.abs(p.cz) < h) {
      f.buildings.push({ ...p, cat: 'other', parts: [] });
    }
  }
  for (const b of f.buildings) {
    if (b.parts.length && !b.heightTagged) b.height = Math.max(...b.parts.map((p) => p.height));
  }
}

// Who may use a road and how: one-way direction (1 along the way, -1 against it, 0 both), lane
// count, and whether cars and pedestrians are allowed. Motorways and roundabouts are one-way unless
// tagged otherwise; footways, paths, cycleways and steps carry no cars; motorways carry no walkers.
const DRIVE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link',
  'primary_link', 'secondary_link', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service']);
const NO_FOOT = new Set(['motorway', 'motorway_link']);
const DEFAULT_LANES = { motorway: 4, trunk: 4, primary: 4, motorway_link: 1, trunk_link: 1, primary_link: 1 };

function roadRules(t, lanes) {
  let oneway = ['yes', 'true', '1'].includes(t.oneway) ? 1 : ['-1', 'reverse'].includes(t.oneway) ? -1 : 0;
  if (!oneway && t.oneway !== 'no' && (t.highway === 'motorway' || t.highway === 'motorway_link'
    || t.junction === 'roundabout' || t.junction === 'circular')) oneway = 1;
  const closed = (v) => v === 'no' || v === 'private';
  const car = DRIVE.has(t.highway) && t.access !== 'no' && !closed(t.motor_vehicle) && t.motorcar !== 'no';
  const foot = t.foot === 'yes' || t.foot === 'designated'
    || (!NO_FOOT.has(t.highway) && t.foot !== 'no' && t.access !== 'no');
  const n = lanes > 0 ? Math.round(lanes) : oneway ? (t.highway === 'motorway' ? 2 : 1) : (DEFAULT_LANES[t.highway] ?? 2);
  return { oneway, lanes: Math.max(1, n), car, foot };
}

function lineKind(t) {
  const bridge = !!t.bridge && t.bridge !== 'no';
  const tunnel = !!t.tunnel && t.tunnel !== 'no';
  if (tunnel) return null;
  if (t.highway && t.area !== 'yes' && ROAD_WIDTH[t.highway]) {
    const lanes = parseFloat(t.lanes);
    const width = Math.max(ROAD_WIDTH[t.highway], lanes > 0 ? lanes * 3.3 : 0);
    // Unnamed roads with a route number (e.g. E20, FT2) are labelled with it.
    const name = nameOf(t) ?? (t.ref ? { name: t.ref } : null);
    const covered = t.covered === 'yes' && !bridge;
    return { type: 'road', cls: t.highway, width, bridge, name, covered, sidewalk: t.sidewalk ?? t['sidewalk:both'], ...roadRules(t, lanes) };
  }
  if (BARRIER[t.barrier]) return { type: 'barrier', cls: t.barrier, width: BARRIER[t.barrier], bridge: false };
  if (t.railway && RAIL.has(t.railway)) return { type: 'rail', cls: t.railway, width: 3.4, bridge };
  if (t.waterway && WATERWAY_WIDTH[t.waterway]) {
    return { type: 'waterway', cls: t.waterway, width: WATERWAY_WIDTH[t.waterway], bridge: false };
  }
  return null;
}

// Thickness in metres of fences, walls and hedges.
const BARRIER = { fence: 0.06, wall: 0.25, retaining_wall: 0.3, hedge: 0.9 };

// The sport played on a pitch, or how a car park is built (surface, multi-storey, underground).
function areaDetail(t) {
  return t.sport ?? t.parking ?? null;
}

function areaKind(t) {
  if (t.leisure === 'swimming_pool') return 'pool';
  if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin') return 'water';
  if (t.natural === 'glacier') return 'glacier';
  if (t.landuse === 'forest' || t.natural === 'wood') return 'forest';
  if (t.natural === 'scrub' || t.natural === 'heath') return 'scrub';
  if (t.natural === 'wetland') return 'wetland';
  if (t.natural === 'beach' || t.natural === 'sand') return 'sand';
  if (t.natural === 'bare_rock' || t.natural === 'scree' || t.landuse === 'quarry') return 'rock';
  if (t.natural === 'grassland') return 'grass';
  if (t.leisure === 'pitch') return 'pitch';
  if (['park', 'garden', 'playground', 'recreation_ground', 'golf_course'].includes(t.leisure)) return 'park';
  if (t.amenity === 'parking') return 'parking';
  switch (t.landuse) {
    case 'grass': case 'meadow': case 'village_green': case 'recreation_ground': return 'grass';
    case 'cemetery': return 'cemetery';
    case 'farmland': case 'farmyard': case 'orchard': case 'vineyard': case 'plant_nursery': return 'farm';
    case 'residential': return 'residential';
    case 'commercial': case 'retail': return 'commercial';
    case 'industrial': case 'railway': case 'port': return 'industrial';
    case 'construction': case 'brownfield': case 'greenfield': return 'construction';
  }
  return null;
}

function buildingCat(type) {
  if (RES.has(type)) return 'res';
  if (COM.has(type)) return 'com';
  if (IND.has(type)) return 'ind';
  if (CIVIC.has(type)) return 'civic';
  if (MINOR.has(type)) return 'minor';
  return 'other';
}

function hash01(n) {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function buildingHeight(t, area, id, cat) {
  const tagged = parseFloat(t.height);
  if (tagged > 0) return Math.min(tagged, 900);
  const levels = parseFloat(t['building:levels']);
  if (levels > 0) return levels * 3.2 + 1;
  const r = hash01(id);
  switch (cat) {
    case 'res': return t.building === 'apartments' ? 15 + r * 15 : 5 + r * 3;
    case 'com': return 10 + r * 15;
    case 'ind': return 8 + r * 4;
    case 'civic': return 10 + r * 8;
    case 'minor': return 3;
    default: return Math.min(6 + r * 5 + Math.sqrt(area) * 0.05, 20);
  }
}

const HOUSES = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'farm', 'cabin']);
const ROOF_ALIASES = {
  flat: 'flat', gabled: 'gabled', hipped: 'hipped', pyramidal: 'pyramidal', skillion: 'skillion',
  dome: 'dome', onion: 'dome', round: 'gabled', gambrel: 'gabled', saltbox: 'gabled',
  mansard: 'hipped', 'half-hipped': 'hipped', side_hipped: 'hipped', cone: 'pyramidal',
};

// Ring in counter-clockwise order with its centroid and bounds, or null if degenerate.
function prepRing(pts) {
  const ring = samePt(pts[0], pts[pts.length - 1]) ? pts.slice(0, -1) : pts.slice();
  if (ring.length < 3) return null;
  const signed = ringArea(ring);
  if (Math.abs(signed) < 4) return null;
  if (signed < 0) ring.reverse();
  let cx = 0, cz = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of ring) {
    cx += x; cz += z;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { ring, area: Math.abs(signed), cx: cx / ring.length, cz: cz / ring.length, minX, maxX, minZ, maxZ };
}

// Shape tags shared by outlines and parts: heights, roof, colours.
function shapeTags(t, id, area, cat, isHouse) {
  const tagged = parseFloat(t.height) > 0;
  const minLevel = parseFloat(t['building:min_level']);
  let shape = ROOF_ALIASES[t['roof:shape']] ?? null;
  // Untagged small houses get a pitched roof: most real ones have one.
  if (!shape && isHouse && area < 400) shape = hash01(id + 7) < 0.6 ? 'hipped' : 'gabled';
  const roofLevels = parseFloat(t['roof:levels']);
  return {
    height: buildingHeight(t, area, id, cat),
    heightTagged: tagged,
    minHeight: parseFloat(t.min_height) || (minLevel > 0 ? minLevel * 3.2 : 0),
    roof: {
      shape: shape ?? 'flat',
      height: parseFloat(t['roof:height']) || (roofLevels > 0 ? roofLevels * 3 : 0),
      colour: t['roof:colour'] ?? t['roof:color'] ?? null,
      direction: parseFloat(t['roof:direction']),
      across: t['roof:orientation'] === 'across',
    },
    colour: t['building:colour'] ?? t['building:color'] ?? null,
  };
}

function addBuilding(f, pts, t, id, h) {
  const r = prepRing(pts);
  if (!r || Math.abs(r.cx) > h || Math.abs(r.cz) > h) return;
  const cat = buildingCat(t.building);
  f.buildings.push({ ...r, id, cat, parts: [], name: nameOf(t), ...shapeTags(t, id, r.area, cat, HOUSES.has(t.building)) });
}

function addPart(parts, pts, t, id) {
  const r = prepRing(pts);
  if (r) parts.push({ ...r, id, ...shapeTags(t, id, r.area, 'other', false) });
}

function samePt(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
}

// Stitches multipolygon member ways into rings by matching endpoints.
function joinWays(ways) {
  const pool = ways.filter((w) => w.length > 1).map((w) => w.slice());
  const rings = [];
  while (pool.length) {
    let cur = pool.pop();
    while (!samePt(cur[0], cur[cur.length - 1])) {
      const end = cur[cur.length - 1];
      const idx = pool.findIndex((w) => samePt(w[0], end) || samePt(w[w.length - 1], end));
      if (idx < 0) break;
      const w = pool.splice(idx, 1)[0];
      if (!samePt(w[0], end)) w.reverse();
      cur = cur.concat(w.slice(1));
    }
    if (cur.length >= 3) rings.push(cur);
  }
  return rings;
}

// Liang-Barsky clip of one segment to the square [-h, h]^2.
function clipSegment(p, q, h) {
  let t0 = 0, t1 = 1;
  const dx = q[0] - p[0], dz = q[1] - p[1];
  const P = [-dx, dx, -dz, dz];
  const Q = [p[0] + h, h - p[0], p[1] + h, h - p[1]];
  for (let k = 0; k < 4; k++) {
    if (P[k] === 0) {
      if (Q[k] < 0) return null;
    } else {
      const r = Q[k] / P[k];
      if (P[k] < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
  }
  return [[p[0] + t0 * dx, p[1] + t0 * dz], [p[0] + t1 * dx, p[1] + t1 * dz]];
}

export function clipPolyline(pts, h) {
  const out = [];
  let cur = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = clipSegment(pts[i], pts[i + 1], h);
    if (!seg) {
      if (cur) out.push(cur);
      cur = null;
      continue;
    }
    if (cur && samePt(cur[cur.length - 1], seg[0])) cur.push(seg[1]);
    else {
      if (cur) out.push(cur);
      cur = [seg[0], seg[1]];
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Sutherland-Hodgman clip of a polygon ring to the square [-h, h]^2.
export function clipRing(ring, h) {
  const cut = (a, b, axis, v) => {
    const t = (v - a[axis]) / (b[axis] - a[axis]);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const edges = [[0, -h, 1], [0, h, -1], [1, -h, 1], [1, h, -1]];
  let out = ring;
  for (const [axis, v, sign] of edges) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const cur = src[i], prev = src[(i + src.length - 1) % src.length];
      const ci = (cur[axis] - v) * sign >= 0, pi = (prev[axis] - v) * sign >= 0;
      if (ci) {
        if (!pi) out.push(cut(prev, cur, axis, v));
        out.push(cur);
      } else if (pi) {
        out.push(cut(prev, cur, axis, v));
      }
    }
    if (!out.length) break;
  }
  return out;
}

export function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < (xj - xi) * (p[1] - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}
