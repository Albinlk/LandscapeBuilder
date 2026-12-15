// What lies around the buildings: paving, gardens and driveways painted on the ground, close-up
// ground detail, trees along streets and in gardens, shrubs against walls, car park bays with
// parked cars, pitch markings, fences, walls and hedges, swimming pools and covered walkways.
// OpenStreetMap rarely maps these, so most are placed by rule from the buildings, roads and areas
// it does map; fences, pools, pitches and covered walkways come from the map where present.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pointInRing } from './osm.js';
import { vehicleGeometry, vehicleMaterial, CAR_COLOURS } from './vehicles.js';

// Surface classes, stored in the ground texture's alpha so the terrain shader knows what detail
// to add: grass or soil, paving slabs, asphalt, or none (water, painted courts).
export const SURFACE = { natural: 255, paving: 217, asphalt: 178, plain: 140 };

const HOUSE_AREA = 300; // m²; smaller residential buildings are treated as houses with gardens
const PAVING = '#cdc7bb', CONCRETE = '#c2beb5', DRIVE = '#bdb8ae', LAWN = '#8fbd63', ASPHALT = '#8e8c88';
const COURT = { tennis: '#4a8a6a', basketball: '#b8693f', badminton: '#3f6f9a', volleyball: '#3f6f9a', netball: '#3f6f9a',
  futsal: '#3f6f9a', multi: '#3f6f9a', table_tennis: '#3f6f9a', sepak_takraw: '#3f6f9a' };
const FIELD = new Set(['soccer', 'football', 'rugby', 'rugby_union', 'hockey', 'field_hockey', 'cricket', 'american_football']);
const UNMARKED_PARKING = new Set(['multi-storey', 'underground', 'rooftop', 'garage_boxes', 'carports']);
const MAX_SHRUBS = 20000, MAX_CARS = 4000;
const CAR_CHUNK = 200; // metres; parked cars are grouped in squares this size
const CAR_DETAIL = 450; // metres; further away, parked cars are drawn as plain boxes

const CAR_ROAD = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link',
  'primary_link', 'secondary_link', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service']);
// Roads that get pavements in built-up areas, and their width in metres.
const SIDEWALK = { trunk: 2.5, primary: 2.5, secondary: 2.5, tertiary: 2, unclassified: 1.8, residential: 1.8, living_street: 1.5 };
// Roads lined with street trees in built-up areas.
const TREE_ROADS = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'trunk']);

// ---------- shared geometry helpers ----------

// Oriented frame of a ring along its longest edge: origin, unit axes u (along) and v (across), and
// the ring's extent in that frame.
function frameOf(ring) {
  let best = 0, ux = 1, uz = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > best) { best = len; ux = (b[0] - a[0]) / len; uz = (b[1] - a[1]) / len; }
  }
  const vx = -uz, vz = ux;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, z] of ring) {
    const u = x * ux + z * uz, v = x * vx + z * vz;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  // Points are rebuilt as u * U + v * V.
  return { ux, uz, vx, vz, u0, u1, v0, v1, at: (u, v) => [u * ux + v * vx, u * uz + v * vz] };
}

function ringLength(ring) {
  let n = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    n += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return n;
}

// Points every `step` metres round a counter-clockwise ring, pushed `out` metres outwards.
function aroundRing(ring, step, out, cb) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) continue;
    const dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
    // Outward normal of a counter-clockwise ring (x east, z south) points to the right of travel.
    const nx = dz, nz = -dx;
    for (let s = step / 2; s < len; s += step) cb(a[0] + dx * s + nx * out, a[1] + dz * s + nz * out, nx, nz);
  }
}

function signedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

// Collects triangles with colours and normals for one merged mesh.
class Mesher {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.col = [];
  }

  tri(a, b, c, n, colour) {
    this.pos.push(...a, ...b, ...c);
    for (let k = 0; k < 3; k++) {
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(colour.r, colour.g, colour.b);
    }
  }

  // Quad a-b-c-d in order; the normal is given.
  quad(a, b, c, d, n, colour) {
    this.tri(a, b, c, n, colour);
    this.tri(a, c, d, n, colour);
  }

  // Flat strip on the ground from p to q, `w` wide, at heights from `y`.
  flat(p, q, w, y, colour) {
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1e-3) return;
    const ox = -(q[1] - p[1]) / len * w / 2, oz = (q[0] - p[0]) / len * w / 2;
    const yp = y(p[0], p[1]), yq = y(q[0], q[1]);
    this.quad([p[0] + ox, yp, p[1] + oz], [q[0] + ox, yq, q[1] + oz], [q[0] - ox, yq, q[1] - oz], [p[0] - ox, yp, p[1] - oz], [0, 1, 0], colour);
  }

  // A line on the ground split into pieces so it follows the terrain.
  line(p, q, w, y, colour, piece = 3) {
    const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / piece));
    for (let k = 0; k < n; k++) {
      const a = [p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n];
      const b = [p[0] + (q[0] - p[0]) * (k + 1) / n, p[1] + (q[1] - p[1]) * (k + 1) / n];
      this.flat(a, b, w, y, colour);
    }
  }

  // Upright box between two ground points: thickness t, from height y0 to y1 above each end.
  wall(p, q, t, y0, y1, colour, top = colour) {
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1e-3) return;
    const nx = -(q[1] - p[1]) / len, nz = (q[0] - p[0]) / len;
    const ox = nx * t / 2, oz = nz * t / 2;
    const [pb, pt] = y0(p), [qb, qt] = y1(q);
    const P = (pt0, s, yv) => [pt0[0] + ox * s, yv, pt0[1] + oz * s];
    this.quad(P(p, 1, pb), P(q, 1, qb), P(q, 1, qt), P(p, 1, pt), [nx, 0, nz], colour);
    this.quad(P(q, -1, qb), P(p, -1, pb), P(p, -1, pt), P(q, -1, qt), [-nx, 0, -nz], colour);
    this.quad(P(p, 1, pt), P(q, 1, qt), P(q, -1, qt), P(p, -1, pt), [0, 1, 0], top);
  }

  // Axis-aligned box centred at (x, z), from y0 up h.
  post(x, z, w, y0, h, colour) {
    const a = w / 2, y1 = y0 + h;
    const c = (dx, dz, yy) => [x + dx, yy, z + dz];
    this.quad(c(-a, a, y0), c(a, a, y0), c(a, a, y1), c(-a, a, y1), [0, 0, 1], colour);
    this.quad(c(a, -a, y0), c(-a, -a, y0), c(-a, -a, y1), c(a, -a, y1), [0, 0, -1], colour);
    this.quad(c(a, a, y0), c(a, -a, y0), c(a, -a, y1), c(a, a, y1), [1, 0, 0], colour);
    this.quad(c(-a, -a, y0), c(-a, a, y0), c(-a, a, y1), c(-a, -a, y1), [-1, 0, 0], colour);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

// ---------- what covers the ground ----------

// Draws what covers the ground into a canvas set up in metres: the lines `lines` accepts, alive
// buildings and the areas of the kinds listed. With a rectangle, only what overlaps it (the
// caller clips).
export function drawCover(ctx, world, rect, { lines = maskLine, areas = MASK_AREAS } = {}) {
  const hit = (x0, z0, x1, z1) => !rect || (x0 < rect[2] && x1 > rect[0] && z0 < rect[3] && z1 > rect[1]);
  ctx.fillStyle = ctx.strokeStyle = '#000';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const L of world.osm.lines) {
    if (L.pts.length < 2 || !lines(L)) continue;
    if (rect) {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const [x, z] of L.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      if (!hit(x0 - L.width, z0 - L.width, x1 + L.width, z1 + L.width)) continue;
    }
    ctx.lineWidth = L.width;
    ctx.beginPath();
    ctx.moveTo(L.pts[0][0], L.pts[0][1]);
    for (const p of L.pts) ctx.lineTo(p[0], p[1]);
    ctx.stroke();
  }
  ctx.beginPath();
  for (const b of world.buildings) {
    if (!b.alive || !hit(b.minX, b.minZ, b.maxX, b.maxZ)) continue;
    ctx.moveTo(b.ring[0][0], b.ring[0][1]);
    for (const p of b.ring) ctx.lineTo(p[0], p[1]);
    ctx.closePath();
  }
  for (const a of world.osm.areas) {
    if (!areas.has(a.kind)) continue;
    for (const r of a.outers) {
      ctx.moveTo(r[0][0], r[0][1]);
      for (const p of r) ctx.lineTo(p[0], p[1]);
      ctx.closePath();
    }
  }
  ctx.fill('nonzero');
}
const maskLine = (L) => L.type !== 'barrier' && !(L.type === 'road' && !CAR_ROAD.has(L.cls));
const MASK_AREAS = new Set(['water', 'pool']);

// A square raster (n cells a side) of what drawCover draws, as coverage 0-255 per cell.
// update(rect) redraws just a rectangle after the bulldozer or a new building.
export function coverRaster(world, n, opts) {
  const { S } = world;
  const ps = S / n, h = S / 2;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const data = new Uint8Array(n * n);
  const read = (i0, j0, w, hh) => {
    const img = ctx.getImageData(i0, j0, w, hh).data;
    for (let j = 0; j < hh; j++) for (let i = 0; i < w; i++) data[(j0 + j) * n + i0 + i] = img[(j * w + i) * 4 + 3];
  };
  ctx.setTransform(1 / ps, 0, 0, 1 / ps, n / 2, n / 2);
  drawCover(ctx, world, null, opts);
  read(0, 0, n, n);
  return {
    data,
    at(x, z) {
      const i = Math.floor((x + h) / ps), j = Math.floor((z + h) / ps);
      return i < 0 || j < 0 || i >= n || j >= n ? 255 : data[j * n + i];
    },
    update(rect) {
      const i0 = Math.max(0, Math.floor((rect[0] + h) / ps) - 2), j0 = Math.max(0, Math.floor((rect[1] + h) / ps) - 2);
      const i1 = Math.min(n, Math.ceil((rect[2] + h) / ps) + 2), j1 = Math.min(n, Math.ceil((rect[3] + h) / ps) + 2);
      if (i1 <= i0 || j1 <= j0) return;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(i0, j0, i1 - i0, j1 - j0);
      ctx.beginPath();
      ctx.rect(i0, j0, i1 - i0, j1 - j0);
      ctx.clip();
      ctx.setTransform(1 / ps, 0, 0, 1 / ps, n / 2, n / 2);
      drawCover(ctx, world, [-h + i0 * ps, -h + j0 * ps, -h + i1 * ps, -h + j1 * ps], opts);
      ctx.restore();
      read(i0, j0, i1 - i0, j1 - j0);
    },
  };
}

// The ground taken by buildings, car roads, rail and water, at about 1 m per cell, used to keep
// pavements, trees, shrubs and parked cars off them.
export function surfaceMask(world) {
  const mask = coverRaster(world, Math.min(2048, Math.ceil(world.S)));
  // Free when nothing is within r metres (checked at the point and four around it).
  mask.free = (x, z, r = 0) => {
    if (mask.at(x, z) > 40) return false;
    return !r || (mask.at(x + r, z) <= 40 && mask.at(x - r, z) <= 40 && mask.at(x, z + r) <= 40 && mask.at(x, z - r) <= 40);
  };
  return mask;
}

// Built-up places: cells of 60 m with enough buildings around them for pavements and street trees.
export function builtUp(world) {
  const CELL = 60, h = world.S / 2, n = Math.ceil(world.S / CELL);
  const count = new Uint16Array(n * n);
  for (const b of world.osm.buildings) {
    const i = Math.floor((b.cx + h) / CELL), j = Math.floor((b.cz + h) / CELL);
    if (i >= 0 && j >= 0 && i < n && j < n) count[j * n + i]++;
  }
  return (x, z) => {
    const i = Math.floor((x + h) / CELL), j = Math.floor((z + h) / CELL);
    let sum = 0;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const a = i + di, b = j + dj;
        if (a >= 0 && b >= 0 && a < n && b < n) sum += count[b * n + a];
      }
    }
    return sum >= 6;
  };
}

// Nearest point on a car road to (x, z), from a grid of road segments: [x, z, half width,
// direction x, direction z, line], or null when none is within maxD of the road's edge.
export function roadIndex(lines) {
  const CELL = 50, grid = new Map();
  for (const L of lines) {
    if (L.type !== 'road' || !CAR_ROAD.has(L.cls) || L.cls === 'motorway' || L.cls === 'motorway_link') continue;
    for (let i = 1; i < L.pts.length; i++) {
      const a = L.pts[i - 1], b = L.pts[i];
      const i0 = Math.floor(Math.min(a[0], b[0]) / CELL), i1 = Math.floor(Math.max(a[0], b[0]) / CELL);
      const j0 = Math.floor(Math.min(a[1], b[1]) / CELL), j1 = Math.floor(Math.max(a[1], b[1]) / CELL);
      for (let gi = i0; gi <= i1; gi++) {
        for (let gj = j0; gj <= j1; gj++) {
          const k = gi * 100003 + gj;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push([a, b, L.width / 2, L]);
        }
      }
    }
  }
  return (x, z, maxD) => {
    let best = null, bd = maxD;
    const r = Math.ceil(maxD / CELL);
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    for (let gi = ci - r; gi <= ci + r; gi++) {
      for (let gj = cj - r; gj <= cj + r; gj++) {
        for (const [a, b, half, L] of grid.get(gi * 100003 + gj) ?? []) {
          const dx = b[0] - a[0], dz = b[1] - a[1];
          const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
          const px = a[0] + dx * t, pz = a[1] + dz * t;
          const d = Math.hypot(px - x, pz - z) - half;
          const len = Math.hypot(dx, dz) || 1;
          if (d < bd) { bd = d; best = [px, pz, half, dx / len, dz / len, L]; }
        }
      }
    }
    return best;
  };
}

function trace(ctx, ring) {
  ctx.moveTo(ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]);
  ctx.closePath();
}

// Paints car parks, paved forecourts, house gardens and driveways, pool surrounds, courts and
// mown pitches on the ground canvas, and the surface class of each into its alpha. `ctx` already
// draws in metres; `cls` is a second canvas of the same size for the classes.
export function paintSurroundings(ctx, cls, world) {
  const { osm } = world;
  const both = (fn) => { fn(ctx, false); fn(cls, true); };
  const grey = (v) => `rgb(${v},${v},${v})`;
  const nearestRoad = roadIndex(osm.lines);
  const areas = (kind) => osm.areas.filter((a) => a.kind === kind);

  // Surface car parks are asphalt; decks and basements show nothing at ground level.
  for (const a of areas('parking')) {
    if (UNMARKED_PARKING.has(a.detail)) continue;
    both((c, isCls) => {
      c.fillStyle = isCls ? grey(SURFACE.asphalt) : ASPHALT;
      c.beginPath();
      for (const r of a.outers) trace(c, r);
      for (const r of a.inners) trace(c, r);
      c.fill('evenodd');
    });
  }

  // Around each building: a garden with a paved porch and driveway for houses, a paved forecourt
  // and path to the road for everything else.
  for (const b of osm.buildings) {
    if (b.cat === 'minor') continue;
    const house = b.cat === 'res' && b.area < HOUSE_AREA;
    const road = nearestRoad(b.cx, b.cz, house ? 30 : 60);
    both((c, isCls) => {
      c.lineJoin = 'round';
      c.lineCap = 'round';
      if (house) {
        c.strokeStyle = isCls ? grey(SURFACE.natural) : LAWN;
        c.lineWidth = 9;
        c.beginPath();
        trace(c, b.ring);
        c.stroke();
      }
      const apron = house ? 1.4 : Math.min(8, Math.max(3, Math.sqrt(b.area) * 0.12));
      c.fillStyle = c.strokeStyle = isCls ? grey(SURFACE.paving) : b.cat === 'ind' ? CONCRETE : PAVING;
      c.lineWidth = apron * 2;
      c.beginPath();
      trace(c, b.ring);
      c.fill();
      c.stroke();
      if (road) {
        c.strokeStyle = isCls ? grey(SURFACE.paving) : house ? DRIVE : PAVING;
        c.lineWidth = house ? 3 : 4;
        c.beginPath();
        c.moveTo(b.cx, b.cz);
        c.lineTo(road[0], road[1]);
        c.stroke();
      }
    });
  }

  // Pool surrounds (the water itself is a mesh).
  for (const a of areas('pool')) {
    both((c, isCls) => {
      c.fillStyle = c.strokeStyle = isCls ? grey(SURFACE.paving) : '#e3ded3';
      c.lineWidth = 3;
      c.beginPath();
      for (const r of a.outers) trace(c, r);
      c.fill();
      c.stroke();
    });
  }

  // Courts are painted; grass pitches get mowing stripes along their length.
  for (const a of areas('pitch')) {
    const ring = a.outers[0];
    if (!ring || ring.length < 3) continue;
    const court = COURT[a.detail];
    if (court) {
      both((c, isCls) => {
        c.fillStyle = isCls ? grey(SURFACE.plain) : court;
        c.beginPath();
        trace(c, ring);
        c.fill();
      });
      continue;
    }
    const f = frameOf(ring);
    const width = 5;
    ctx.save();
    ctx.beginPath();
    trace(ctx, ring);
    ctx.clip();
    ctx.fillStyle = '#6fb257';
    for (let u = f.u0, k = 0; u < f.u1; u += width, k++) {
      if (k % 2) continue;
      const p = [f.at(u, f.v0), f.at(u + width, f.v0), f.at(u + width, f.v1), f.at(u, f.v1)];
      ctx.beginPath();
      trace(ctx, p);
      ctx.fill();
    }
    ctx.restore();
  }

  // Water goes back on top of anything that spilled over it.
  for (const a of areas('water')) {
    both((c, isCls) => {
      c.fillStyle = isCls ? grey(SURFACE.plain) : '#3f7396';
      c.beginPath();
      for (const r of a.outers) trace(c, r);
      for (const r of a.inners) trace(c, r);
      c.fill('evenodd');
    });
  }
}

// Writes the class canvas into the ground canvas's alpha channel.
export function applySurfaceClasses(ground, cls) {
  const g = ground.getContext('2d'), c = cls.getContext('2d');
  const img = g.getImageData(0, 0, ground.width, ground.height);
  const k = c.getImageData(0, 0, cls.width, cls.height).data;
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = k[i - 1];
  g.putImageData(img, 0, 0);
}

// ---------- close-up ground detail ----------

const NOISE = `
float rtHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float rtNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(rtHash(i), rtHash(i + vec2(1.0, 0.0)), u.x), mix(rtHash(i + vec2(0.0, 1.0)), rtHash(i + vec2(1.0, 1.0)), u.x), u.y);
}`;
export const GROUND_NOISE = NOISE;

// Adds detail the ground texture is too coarse to hold (it has about 1 m per pixel): mottled grass
// with fine blades, paving slab joints, asphalt grain. It fades out with distance, and the
// surface class comes from the texture's alpha.
export function groundDetail(mat) {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGround;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGround = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGround;\n${NOISE}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
{
  float surf = sampledDiffuseColor.a;
  diffuseColor.a = opacity;
  vec2 p = vGround.xz;
  float px = length(fwidth(p));
  float fade = 1.0 - smoothstep(0.4, 1.6, px);
  float fine = 1.0 - smoothstep(0.04, 0.2, px);
  vec3 c = diffuseColor.rgb;
  float wNat = smoothstep(0.93, 0.99, surf);
  float wPave = 1.0 - smoothstep(0.05, 0.08, abs(surf - ${(SURFACE.paving / 255).toFixed(3)}));
  float wAsph = 1.0 - smoothstep(0.05, 0.08, abs(surf - ${(SURFACE.asphalt / 255).toFixed(3)}));
  float green = smoothstep(0.0, 0.05, c.g - max(c.r, c.b));
  float big = rtNoise(p * 0.07) - 0.5, mid = rtNoise(p * 0.55) - 0.5, small = rtNoise(p * 4.0) - 0.5;
  float grain = rtNoise(p * 9.0) - 0.5;
  // Grass: patches of lighter and darker turf, then blades close up. Bare ground: soil speckle.
  float nat = green * (big * 0.22 + mid * 0.14 + small * 0.16 * fine) + (1.0 - green) * (big * 0.08 + small * 0.1 * fine);
  vec3 tint = vec3(1.0 + nat * 0.6, 1.0 + nat, 1.0 + nat * 0.5);
  // Paving: 0.6 m slabs, each a slightly different shade, with dark joints.
  vec2 cell = floor(p / 0.6), f = abs(fract(p / 0.6) - 0.5) * 0.6;
  float joint = 1.0 - smoothstep(0.012, 0.012 + px * 0.6, 0.3 - max(f.x, f.y));
  float slab = (rtHash(cell) - 0.5) * 0.08 + grain * 0.05;
  float pave = slab * fine - joint * 0.22 * fine + big * 0.05;
  // Asphalt: grain, and wide oil and wear stains.
  float asph = grain * 0.12 * fine + big * 0.1 + mid * 0.05;
  vec3 shade = mix(vec3(1.0), tint, wNat) * (1.0 + pave * wPave + asph * wAsph);
  diffuseColor.rgb = mix(c, c * shade, fade);
}
#endif`);
  };
  mat.customProgramCacheKey = () => 'ground-detail';
}

// ---------- trees placed by rule ----------

// Trees OSM leaves out: along streets in built-up areas, in house gardens, round large buildings
// and along car park edges. Returns [x, z, source] in a fixed order, so the same place always
// gets the same trees (saved plans refer to trees by index).
export function ruleTrees(world, mask, rand, limit = 9000) {
  const out = [];
  const { osm, h } = world;
  const urban = builtUp(world);
  const ok = (x, z, r) => Math.abs(x) < h - 2 && Math.abs(z) < h - 2 && mask.free(x, z, r)
    && world.heightAt(x, z) > world.waterLevel + 0.3;
  const crossCells = new Set((osm.crossings ?? []).map(([x, z]) => `${Math.round(x / 10)},${Math.round(z / 10)}`));
  const nearCrossing = (x, z) => crossCells.has(`${Math.round(x / 10)},${Math.round(z / 10)}`);

  for (const L of osm.lines) {
    if (out.length >= limit) break;
    if (L.type !== 'road' || !TREE_ROADS.has(L.cls) || L.bridge) continue;
    const verge = L.width / 2 + (SIDEWALK[L.cls] ?? 0) + 1.3;
    let along = 0;
    for (let i = 1; i < L.pts.length; i++) {
      const a = L.pts[i - 1], b = L.pts[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-3) continue;
      const dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
      for (let s = (12 - (along % 12)) % 12; s < len; s += 12) {
        const x0 = a[0] + dx * s, z0 = a[1] + dz * s;
        if (!urban(x0, z0) || nearCrossing(x0, z0)) continue;
        for (const side of [1, -1]) {
          if (rand() > 0.7) continue;
          const j = (rand() - 0.5) * 3;
          const x = x0 - dz * verge * side + dx * j, z = z0 + dx * verge * side + dz * j;
          if (ok(x, z, 2)) out.push([x, z, 'street']);
        }
      }
      along += len;
    }
  }

  for (const b of osm.buildings) {
    if (out.length >= limit) break;
    if (b.cat === 'minor') continue;
    if (b.cat === 'res' && b.area < HOUSE_AREA) {
      if (rand() > 0.55) continue;
      const r = Math.sqrt(b.area) / 2 + 3 + rand() * 4, t = rand() * Math.PI * 2;
      const x = b.cx + Math.cos(t) * r, z = b.cz + Math.sin(t) * r;
      if (ok(x, z, 1.5)) out.push([x, z, 'garden']);
    } else if (b.area > 600) {
      const ring = signedArea(b.ring) < 0 ? b.ring.slice().reverse() : b.ring;
      aroundRing(ring, 16, 7, (x, z) => {
        if (rand() < 0.45 && ok(x, z, 2.5)) out.push([x, z, 'garden']);
      });
    }
  }

  for (const a of osm.areas) {
    if (out.length >= limit) break;
    if (a.kind !== 'parking' || UNMARKED_PARKING.has(a.detail)) continue;
    for (const r of a.outers) {
      if (Math.abs(signedArea(r)) < 400) continue;
      const ring = signedArea(r) < 0 ? r.slice().reverse() : r;
      aroundRing(ring, 10, 1.6, (x, z) => {
        if (rand() < 0.5 && ok(x, z, 1.5)) out.push([x, z, 'street']);
      });
    }
  }
  return out.slice(0, limit);
}

// ---------- dressing: shrubs, car parks, pitches, barriers, pools, covered walkways ----------

const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0), _c = new THREE.Color();
const C = (hex) => new THREE.Color(hex);
const WHITE = C(0xf2f2ee), WALL = C(0xd8d2c6), WALL_TOP = C(0xc9c2b4), HEDGE = C(0x4a7a37), HEDGE_TOP = C(0x5a8c42);
const POST = C(0x5b6064), ROOF = C(0x8c9196), ROOF_POST = C(0xbcb6aa), COPING = C(0xe9e4d9);

function shrubGeometry() {
  return new THREE.IcosahedronGeometry(0.75, 0).scale(1, 0.7, 1).translate(0, 0.45, 0);
}

export class Dressing {
  constructor(world) {
    this.world = world;
    this.group = new THREE.Group(); // shown with the roads layer
    this.shrubGroup = new THREE.Group(); // shown with the trees layer
    this.decalMat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
    });
    this.solidMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    this.fenceMat = new THREE.MeshStandardMaterial({ color: 0x7c8186, roughness: 0.6, metalness: 0.3, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
    this.poolMat = new THREE.MeshStandardMaterial({ color: 0x2fb2c8, roughness: 0.06, metalness: 0, envMapIntensity: 1.2 });
    this.shrubs = new THREE.InstancedMesh(shrubGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.9 }), MAX_SHRUBS);
    this.shrubs.receiveShadow = true;
    this.shrubs.frustumCulled = false;
    this.shrubs.count = 0;
    this.shrubGroup.add(this.shrubs);
    // Parked cars: full models in squares near the camera, and every car as a plain box (hidden
    // inside the model when that is drawn) so car parks still look full from afar.
    this.carMat = vehicleMaterial({ lit: false });
    this.carGeos = { hatchback: vehicleGeometry('hatchback'), sedan: vehicleGeometry('sedan') };
    this.farCars = new THREE.InstancedMesh(new THREE.BoxGeometry(3.6, 1, 1.55).translate(0, 0.8, 0),
      new THREE.MeshStandardMaterial({ roughness: 0.5 }), MAX_CARS);
    this.farCars.castShadow = true;
    this.farCars.frustumCulled = false;
    this.farCars.count = 0;
    this.group.add(this.farCars);
    this.carChunks = [];
    this.carList = [];
    this.meshes = [];
    this.placeShrubs();
  }

  // Shrub spots along the walls of houses and public buildings, fixed for the world's life.
  placeShrubs() {
    const w = this.world, rand = mulberry(7);
    this.shrubSpots = [];
    w.buildings.forEach((b, bi) => {
      if (bi >= w.osmCount || !['res', 'civic', 'com', 'other'].includes(b.cat) || b.area < 40 || b.area > 20000) return;
      const keep = b.cat === 'res' ? 0.55 : 0.35;
      const ring = signedArea(b.ring) < 0 ? b.ring.slice().reverse() : b.ring;
      aroundRing(ring, 2.3, 1.1, (x, z) => {
        if (this.shrubSpots.length < MAX_SHRUBS && rand() < keep) this.shrubSpots.push({ x, z, b, s: 0.7 + rand() * 0.6, k: rand() });
      });
    });
  }

  // Rebuilds everything on the current terrain; called whenever the roads are rebuilt.
  rebuild(mask) {
    for (const m of this.meshes) {
      this.group.remove(m);
      m.geometry.dispose();
    }
    this.meshes = [];
    for (const c of this.carChunks) {
      this.group.remove(c.mesh);
      c.mesh.dispose();
    }
    this.carChunks = [];
    const w = this.world;
    const cut = (x, z) => w.roadCuts.some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) < r);
    const ground = (x, z) => w.surfaceAt(x, z);
    this.refreshShrubs(mask, cut);
    const decals = new Mesher(), solids = new Mesher(), fences = new Mesher();
    this.carParks(decals, mask, cut, ground);
    this.pitches(decals, ground);
    this.barriers(solids, fences, ground);
    this.walkways(solids, ground);
    this.add(decals, this.decalMat, false);
    this.add(solids, this.solidMat, true);
    this.add(fences, this.fenceMat, false);
    this.pools();
  }

  add(mesher, mat, shadow) {
    if (!mesher.pos.length) return;
    this.keep(new THREE.Mesh(mesher.geometry(), mat), shadow);
  }

  // Adds a ground-standing mesh, noting each vertex's height above the terrain so drape() can move
  // it onto new ground without laying it out again.
  keep(mesh, shadow) {
    const a = mesh.geometry.attributes.position.array, off = new Float32Array(a.length / 3);
    for (let v = 0; v < off.length; v++) off[v] = a[v * 3 + 1] - this.world.surfaceAt(a[v * 3], a[v * 3 + 2]);
    mesh.userData.off = off;
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.meshes.push(mesh);
  }

  // Moves everything in the rectangle [x0, z0, x1, z1] (all, when null) onto the current terrain:
  // after sculpting or a height exaggeration change, nothing needs laying out again.
  drape(rect) {
    const w = this.world;
    const inside = rect ? (x, z) => x >= rect[0] && x <= rect[2] && z >= rect[1] && z <= rect[3] : () => true;
    for (const m of this.meshes) {
      const off = m.userData.off, attr = m.geometry.attributes.position, a = attr.array;
      let moved = false;
      for (let v = 0; v < off.length; v++) {
        const x = a[v * 3], z = a[v * 3 + 2];
        if (!inside(x, z)) continue;
        a[v * 3 + 1] = w.surfaceAt(x, z) + off[v];
        moved = true;
      }
      if (moved) attr.needsUpdate = true;
    }
    const cut = (x, z) => w.roadCuts.some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) < r);
    const touched = new Set(), gone = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const car of this.carList) {
      if (!inside(car.x, car.z)) continue;
      car.matrix.elements[13] = w.surfaceAt(car.x, car.z);
      // Cars where the bulldozer has been are cleared.
      const m = cut(car.x, car.z) ? gone : car.matrix;
      this.farCars.setMatrixAt(car.far, m);
      car.chunk.setMatrixAt(car.slot, m);
      touched.add(car.chunk);
    }
    if (touched.size) this.farCars.instanceMatrix.needsUpdate = true;
    for (const m of touched) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
    this.refreshShrubs(w.surfaceMask, cut);
  }

  // Shrubs of bulldozed buildings, or on ground since covered, are hidden.
  refreshShrubs(mask, cut = () => false) {
    const w = this.world;
    let n = 0;
    for (const s of this.shrubSpots) {
      if (!s.b.alive || cut(s.x, s.z) || (mask && mask.at(s.x, s.z) > 160)) continue;
      _q.setFromAxisAngle(_up, s.k * 6.28);
      _p.set(s.x, w.surfaceAt(s.x, s.z) - 0.1, s.z);
      _s.setScalar(s.s);
      this.shrubs.setMatrixAt(n, _m.compose(_p, _q, _s));
      // Mostly greens; one in five flowers (bougainvillea, hibiscus, ixora).
      const flower = s.k > 0.8 ? [0xd94f9b, 0xe0453a, 0xf08a2a, 0xf2f2f0][Math.floor(s.k * 97) % 4] : null;
      this.shrubs.setColorAt(n, _c.setHex(flower ?? [0x4e8a3a, 0x3f7a35, 0x5d9442, 0x6a8f3c][Math.floor(s.k * 53) % 4]));
      n++;
    }
    this.shrubs.count = n;
    this.shrubs.instanceMatrix.needsUpdate = true;
    if (this.shrubs.instanceColor) this.shrubs.instanceColor.needsUpdate = true;
  }

  // Bays in rows of 5 m with 6 m aisles, laid along the car park's longest side, about
  // two-thirds taken by parked cars.
  carParks(m, mask, cut, ground) {
    const w = this.world, rand = mulberry(11);
    const cars = [];
    const y = (x, z) => ground(x, z) + 0.04;
    for (const a of w.osm.areas) {
      if (a.kind !== 'parking' || UNMARKED_PARKING.has(a.detail)) continue;
      for (const ring of a.outers) {
        if (Math.abs(signedArea(ring)) < 150) continue;
        const f = frameOf(ring);
        const inside = (u, v) => {
          const p = f.at(u, v);
          return pointInRing(p, ring) && !a.inners.some((r) => pointInRing(p, r)) && mask.at(p[0], p[1]) < 40 && !cut(p[0], p[1]);
        };
        for (let v = f.v0 + 0.5; v + 5 <= f.v1; v += 16) {
          for (const [rv, facing] of [[v, 1], [v + 11, -1]]) {
            if (rv + 5 > f.v1) continue;
            for (let u = f.u0 + 0.5; u + 2.5 <= f.u1; u += 2.5) {
              if (!inside(u + 1.25, rv + 0.5) || !inside(u + 1.25, rv + 4.5) || !inside(u + 0.1, rv + 2.5) || !inside(u + 2.4, rv + 2.5)) continue;
              for (const eu of [u, u + 2.5]) m.flat(f.at(eu, rv), f.at(eu, rv + 5), 0.12, y, WHITE);
              if (rand() > 0.65 || cars.length >= MAX_CARS) continue;
              const kind = rand() < 0.7 ? 'hatchback' : 'sedan';
              const [x, z] = f.at(u + 1.25, rv + 2.5);
              // Cars face +x; nose into the bay, away from the aisle.
              const dx = -f.vx * facing, dz = -f.vz * facing;
              _q.setFromAxisAngle(_up, Math.atan2(-dz, dx));
              _p.set(x, ground(x, z), z);
              _s.setScalar(1);
              cars.push({ kind, x, z, matrix: _m.compose(_p, _q, _s).clone(), colour: CAR_COLOURS[Math.floor(rand() * CAR_COLOURS.length)] });
            }
          }
        }
      }
    }
    const chunks = new Map();
    cars.forEach((car, i) => {
      this.farCars.setMatrixAt(i, car.matrix);
      this.farCars.setColorAt(i, _c.setHex(car.colour));
      const key = `${Math.floor(car.x / CAR_CHUNK)},${Math.floor(car.z / CAR_CHUNK)},${car.kind}`;
      if (!chunks.has(key)) chunks.set(key, []);
      chunks.get(key).push(car);
    });
    this.farCars.count = cars.length;
    this.farCars.instanceMatrix.needsUpdate = true;
    if (this.farCars.instanceColor) this.farCars.instanceColor.needsUpdate = true;
    cars.forEach((car, i) => { car.far = i; });
    this.carList = cars;
    for (const [key, list] of chunks) {
      const [i, j, kind] = key.split(',');
      const mesh = new THREE.InstancedMesh(this.carGeos[kind], this.carMat, list.length);
      list.forEach((car, k) => {
        mesh.setMatrixAt(k, car.matrix);
        mesh.setColorAt(k, _c.setHex(car.colour));
        car.chunk = mesh;
        car.slot = k;
      });
      mesh.castShadow = true;
      mesh.computeBoundingSphere();
      mesh.visible = false;
      this.group.add(mesh);
      this.carChunks.push({ mesh, x: (+i + 0.5) * CAR_CHUNK, z: (+j + 0.5) * CAR_CHUNK });
    }
  }

  // Full car models only in the squares near the camera.
  // Shows detailed cars near the eye. Returns true when any chunk changed, so shadows are redrawn.
  update(eye) {
    const reach = CAR_DETAIL + CAR_CHUNK * 0.71;
    let changed = false;
    for (const c of this.carChunks) {
      const show = Math.hypot(c.x - eye.x, c.z - eye.z) < reach && eye.y < 900;
      if (c.mesh.visible !== show) {
        c.mesh.visible = show;
        changed = true;
      }
    }
    return changed;
  }

  // White lines: touchlines, halfway line, centre circle and penalty areas on grass pitches;
  // outline and centre line on courts.
  pitches(m, ground) {
    const y = (x, z) => ground(x, z) + 0.04;
    for (const a of this.world.osm.areas) {
      if (a.kind !== 'pitch' || !a.outers[0] || a.outers[0].length < 3) continue;
      const f = frameOf(a.outers[0]);
      const field = FIELD.has(a.detail) || !COURT[a.detail];
      const inset = field ? 1.5 : 0.6;
      const u0 = f.u0 + inset, u1 = f.u1 - inset, v0 = f.v0 + inset, v1 = f.v1 - inset;
      if (u1 - u0 < 8 || v1 - v0 < 5) continue;
      const lw = field ? 0.12 : 0.06;
      const seg = (ua, va, ub, vb) => m.line(f.at(ua, va), f.at(ub, vb), lw, y, WHITE);
      seg(u0, v0, u1, v0); seg(u1, v0, u1, v1); seg(u1, v1, u0, v1); seg(u0, v1, u0, v0);
      const um = (u0 + u1) / 2, vm = (v0 + v1) / 2, width = v1 - v0, length = u1 - u0;
      seg(um, v0, um, v1);
      const r = field ? Math.min(9.15, width * 0.13) : Math.min(1.8, width * 0.12);
      if (field || a.detail === 'basketball') {
        for (let k = 0; k < 24; k++) {
          const t0 = k / 24 * Math.PI * 2, t1 = (k + 1) / 24 * Math.PI * 2;
          seg(um + Math.cos(t0) * r, vm + Math.sin(t0) * r, um + Math.cos(t1) * r, vm + Math.sin(t1) * r);
        }
      }
      if (field && length > 50) {
        const depth = Math.min(16.5, length * 0.16), half = Math.min(20.15, width * 0.3);
        for (const [ue, dir] of [[u0, 1], [u1, -1]]) {
          seg(ue, vm - half, ue + dir * depth, vm - half);
          seg(ue + dir * depth, vm - half, ue + dir * depth, vm + half);
          seg(ue + dir * depth, vm + half, ue, vm + half);
        }
      }
    }
  }

  // Walls, hedges and fences from the map, standing on the terrain.
  barriers(solid, fence, ground) {
    for (const L of this.world.osm.lines) {
      if (L.type !== 'barrier') continue;
      const pts = resample(L.pts, 2.5);
      const kind = L.cls;
      const height = kind === 'hedge' ? 1.3 : kind === 'retaining_wall' ? 1.0 : kind === 'wall' ? 1.8 : 1.6;
      const at = (p) => { const g = ground(p[0], p[1]); return [g - 0.3, g + height]; };
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i];
        if (kind === 'fence') {
          solid.post(q[0], q[1], 0.07, ground(q[0], q[1]) - 0.2, height + 0.2, POST);
          fence.wall(p, q, 0.02, at, at, POST);
          solid.wall(p, q, 0.04, (s) => [ground(s[0], s[1]) + height - 0.05, ground(s[0], s[1]) + height],
            (s) => [ground(s[0], s[1]) + height - 0.05, ground(s[0], s[1]) + height], POST);
          if (i === 1) solid.post(p[0], p[1], 0.07, ground(p[0], p[1]) - 0.2, height + 0.2, POST);
        } else if (kind === 'hedge') {
          solid.wall(p, q, L.width, at, at, HEDGE, HEDGE_TOP);
        } else {
          solid.wall(p, q, L.width, at, at, WALL, WALL_TOP);
        }
      }
    }
  }

  // Roofs on posts over footways mapped as covered (common on campuses and at stations).
  walkways(m, ground) {
    for (const L of this.world.osm.lines) {
      if (L.type !== 'road' || !L.covered || CAR_ROAD.has(L.cls)) continue;
      const pts = resample(L.pts, 4);
      const half = Math.max(L.width / 2, 1.25) + 0.35;
      const at = (p) => { const g = ground(p[0], p[1]); return [g + 2.6, g + 2.75]; };
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i];
        m.wall(p, q, half * 2 + 0.6, at, at, ROOF);
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        const nx = -(q[1] - p[1]) / len, nz = (q[0] - p[0]) / len;
        for (const s of [1, -1]) {
          const x = q[0] + nx * half * s, z = q[1] + nz * half * s;
          m.post(x, z, 0.12, ground(x, z) - 0.2, 2.85, ROOF_POST);
        }
      }
    }
  }

  // Pool water just below the surround, a little inside the mapped outline.
  pools() {
    const w = this.world;
    const water = [], coping = new Mesher();
    for (const a of w.osm.areas) {
      if (a.kind !== 'pool') continue;
      for (const r of a.outers) {
        if (r.length < 3) continue;
        let cx = 0, cz = 0;
        for (const [x, z] of r) { cx += x; cz += z; }
        cx /= r.length; cz /= r.length;
        // Pools inside a building outline are indoors or on a podium roof: not drawn.
        if (w.buildings.some((b) => b.alive && b.height > 4 && cx > b.minX && cx < b.maxX && cz > b.minZ && cz < b.maxZ && pointInRing([cx, cz], b.ring))) continue;
        const size = Math.sqrt(Math.abs(signedArea(r)));
        const k = Math.max(0.5, 1 - 1.2 / Math.max(size, 1));
        const shape = new THREE.Shape(r.map(([x, z]) => new THREE.Vector2(cx + (x - cx) * k, -(cz + (z - cz) * k))));
        water.push(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2).translate(0, w.surfaceAt(cx, cz) + 0.06, 0));
        const ring = r.map(([x, z]) => [cx + (x - cx) * k, cz + (z - cz) * k]);
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i], q = ring[(i + 1) % ring.length];
          coping.wall(p, q, 0.3, (s) => [w.surfaceAt(s[0], s[1]) - 0.1, w.surfaceAt(s[0], s[1]) + 0.12],
            (s) => [w.surfaceAt(s[0], s[1]) - 0.1, w.surfaceAt(s[0], s[1]) + 0.12], COPING);
        }
      }
    }
    this.add(coping, this.solidMat, false);
    if (!water.length) return;
    const mesh = new THREE.Mesh(mergeGeometries(water), this.poolMat);
    water.forEach((g) => g.dispose());
    this.keep(mesh, false);
  }

  dispose() {
    for (const m of this.meshes) m.geometry.dispose();
    this.shrubs.geometry.dispose();
    this.shrubs.material.dispose();
    for (const g of Object.values(this.carGeos)) g.dispose();
    for (const mat of [this.decalMat, this.solidMat, this.fenceMat, this.poolMat, this.carMat]) mat.dispose();
  }
}

function resample(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step);
    for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}

// Small seeded generator, so dressing is the same each time a place loads.
function mulberry(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export { SIDEWALK, CAR_ROAD, ringLength };
