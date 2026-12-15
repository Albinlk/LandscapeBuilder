// Planning layer modelled on MIT Media Lab's CityScope: a grid of land-use "bricks" laid over the
// real city, live indicators (density, diversity, proximity...), a commute model, and colour-coded
// overlays projected onto the ground.
import { mulberry32, POP_PER_M2, JOBS_PER_M2, floorArea } from './world.js';
import { t } from './i18n.js';

export const G = 40; // grid cells per side

// Brick types. Floors is the default "brick variable" the player can change.
// `letter` marks hint cells on the ground.
export const TYPOLOGIES = {
  housing: { label: 'Housing', letter: 'H', color: '#f2c14e', cat: 'res', floors: 4, coverage: 0.5, ground: '#d9d2c3' },
  tower: { label: 'Res. tower', letter: 'T', color: '#ec7a2f', cat: 'res', floors: 24, coverage: 0.25, ground: '#d9d2c3' },
  office: { label: 'Office', letter: 'O', color: '#3d8bfd', cat: 'office', floors: 12, coverage: 0.45, ground: '#d2d4d8' },
  amenity: { label: 'Shops & services', letter: 'S', color: '#d63aa8', cat: 'amenity', floors: 2, coverage: 0.6, ground: '#ddd0d6' },
  park: { label: 'Park', letter: 'P', color: '#3fbf5a', ground: '#7fc25e' },
  transit: { label: 'Transit hub', letter: 'B', color: '#8e6cf0', ground: '#d0c9e0' },
};

export const INDICATORS = [
  { id: 'density', label: 'Density', short: 'Density' },
  { id: 'diversity', label: 'Land-use diversity', short: 'Diversity' },
  { id: 'proximity', label: 'Proximity (15-min city)', short: 'Proximity' },
  { id: 'green', label: 'Green space', short: 'Green' },
  { id: 'balance', label: 'Jobs–housing balance', short: 'Balance' },
  { id: 'mobility', label: 'Sustainable mobility', short: 'Mobility' },
];

const GREEN_KINDS = ['park', 'grass', 'forest', 'cemetery', 'pitch', 'scrub'];
const ENERGY_KWH_PER_M2 = { res: 110, other: 150, com: 250, amenity: 250, office: 200, ind: 180, civic: 160 };
const WORKER_SHARE = 0.55; // residents who commute to a job
const TRIP_SAMPLE = 600;
const OVERLAY_PX = 2048;

const RAMPS = {
  density: ['#313695', '#4575b4', '#74add1', '#fee090', '#f46d43', '#a50026'],
  access: ['#d7191c', '#fdae61', '#ffffbf', '#a6d96a', '#1a9641'],
  diversity: ['#440154', '#3b528b', '#21908d', '#5dc963', '#fde725'],
  canopy: ['#f4e6c8', '#c7e3a0', '#7fc25e', '#3f9a42', '#1d6b2e'],
  heat: ['#2c7bb6', '#abd9e9', '#ffffbf', '#fdae61', '#d7191c'],
};

const hexRGB = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
const RAMP_RGB = Object.fromEntries(Object.entries(RAMPS).map(([k, v]) => [k, v.map(hexRGB)]));

function ramp(name, t, alpha) {
  const stops = RAMP_RGB[name];
  const s = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(s)), f = s - i;
  const rgb = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
  return `rgba(${rgb.join(',')},${alpha})`;
}

function withAlpha(hex, alpha) {
  return `rgba(${hexRGB(hex).join(',')},${alpha})`;
}

// Full credit within a 500 m walk, fading to nothing at 1.5 km.
const reach = (d) => (d <= 500 ? 1 : Math.max(0, 1 - (d - 500) / 1000));

// Transit service levels. A stop's level (0..1) comes from how often it is served; map stops
// without timetables count as 1. Distances are found per band, so the best stop in reach wins.
const SERVICE_BANDS = [1, 0.75, 0.5, 0.25, 0.1];

// Neighbour steps on the grid, paired so the opposite of step k is k ^ 1.
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

// Walking distance in metres from every cell to the nearest source cell: Dijkstra over the
// cell links from walkLinks(), so rivers, rail and motorways are crossed only where a path does.
function walkField(isSource, links, cell) {
  const n = G * G, d = new Float32Array(n).fill(1e9);
  const cost = DIRS.map(([i, j]) => (i && j ? cell * Math.SQRT2 : cell));
  // Binary heap with lazy deletion; each link pushes at most once per settled cell.
  const hc = new Int32Array(n * 9), hd = new Float32Array(n * 9);
  let size = 0;
  const push = (c, v) => {
    let i = size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hd[p] <= v) break;
      hc[i] = hc[p];
      hd[i] = hd[p];
      i = p;
    }
    hc[i] = c;
    hd[i] = v;
  };
  const pop = () => {
    const c = hc[0], lc = hc[--size], lv = hd[size];
    let i = 0;
    for (;;) {
      let k = 2 * i + 1;
      if (k >= size) break;
      if (k + 1 < size && hd[k + 1] < hd[k]) k++;
      if (hd[k] >= lv) break;
      hc[i] = hc[k];
      hd[i] = hd[k];
      i = k;
    }
    hc[i] = lc;
    hd[i] = lv;
    return c;
  };
  for (let c = 0; c < n; c++) if (isSource(c)) { d[c] = 0; push(c, 0); }
  const done = new Uint8Array(n);
  while (size) {
    const c = pop();
    if (done[c]) continue;
    done[c] = 1;
    const L = links[c], i = c % G, j = (c - i) / G;
    for (let k = 0; k < 8; k++) {
      if (!(L & (1 << k))) continue;
      const b = (j + DIRS[k][1]) * G + i + DIRS[k][0], v = d[c] + cost[k];
      if (v < d[b]) { d[b] = v; push(b, v); }
    }
  }
  return d;
}

// Mean of `values` over the people worst off: the lowest-valued cells holding `share` of the total
// weight (residents), a cell split where the share runs out. Equity checks compare it with the mean.
export function lowestShare(values, weights, share = 0.2) {
  const order = Array.from(values.keys()).filter((c) => weights[c] > 0).sort((a, b) => values[a] - values[b]);
  let total = 0;
  for (const c of order) total += weights[c];
  let left = total * share, sum = 0;
  for (const c of order) {
    if (left <= 0) break;
    const w = Math.min(left, weights[c]);
    sum += values[c] * w;
    left -= w;
  }
  return total ? sum / (total * share) : 0;
}

// Summed-area table so any window sum costs four lookups.
function summed(a) {
  const W = G + 1, s = new Float64Array(W * W);
  for (let j = 0; j < G; j++) {
    for (let i = 0; i < G; i++) s[(j + 1) * W + i + 1] = a[j * G + i] + s[j * W + i + 1] + s[(j + 1) * W + i] - s[j * W + i];
  }
  return s;
}

function windowSum(s, i0, j0, i1, j1) {
  const W = G + 1;
  return s[(j1 + 1) * W + i1 + 1] - s[j0 * W + i1 + 1] - s[(j1 + 1) * W + i0] + s[j0 * W + i0];
}

export class Planner {
  constructor(world) {
    this.world = world;
    this.cell = world.S / G;
    this.tiles = new Map();
    this.greenBase = this.rasterArea(GREEN_KINDS);
    this.batch = false;
    this.initialInputs = this.inputs = this.gather();
    Object.assign(this, this.evaluate(this.initialInputs));
    this.baseline = { ...this.scores };
    // The real city as loaded; plan comparisons always measure against this.
    this.initial = { scores: { ...this.scores }, summary: { ...this.summary }, grid: this.grid };
  }

  // Bricks as plain data: [cell, type, floors] triples, enough to rebuild a plan.
  snapshot() {
    return [...this.tiles].map(([c, t]) => [c, t.type, t.floors ?? 0]);
  }

  // Replaces every brick with the given snapshot (an empty list restores the real city).
  load(bricks) {
    this.batch = true;
    for (const c of [...this.tiles.keys()]) this.erase(c);
    for (const [c, type, floors] of bricks) {
      if (c >= 0 && c < G * G && TYPOLOGIES[type]) this.paint(c, type, floors);
    }
    this.batch = false;
    this.world.refreshGround();
    this.world.updateFlood();
    this.compute();
  }

  cellAt(x, z) {
    const h = this.world.h;
    const i = Math.floor((x + h) / this.cell), j = Math.floor((z + h) / this.cell);
    return i < 0 || j < 0 || i >= G || j >= G ? -1 : j * G + i;
  }

  center(c) {
    const h = this.world.h;
    return [-h + ((c % G) + 0.5) * this.cell, -h + (Math.floor(c / G) + 0.5) * this.cell];
  }

  cellRect(c) {
    const [x, z] = this.center(c), s = this.cell / 2;
    return [x - s, z - s, x + s, z + s];
  }

  // Square metres per cell covered by OSM areas of the given kinds (parks and grass, water...).
  rasterArea(kinds) {
    const { S, osm } = this.world;
    const SS = 8, M = G * SS;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = M;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(M / S, 0, 0, M / S, M / 2, M / 2);
    for (const a of osm.areas) {
      if (!kinds.includes(a.kind)) continue;
      ctx.beginPath();
      for (const r of [...a.outers, ...a.inners]) {
        ctx.moveTo(r[0][0], r[0][1]);
        for (const p of r) ctx.lineTo(p[0], p[1]);
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
    const data = ctx.getImageData(0, 0, M, M).data;
    const green = new Float32Array(G * G), px = (S / M) ** 2;
    for (let y = 0; y < M; y++) {
      for (let x = 0; x < M; x++) {
        if (data[(y * M + x) * 4 + 3] > 127) green[Math.floor(y / SS) * G + Math.floor(x / SS)] += px;
      }
    }
    return green;
  }

  // Which neighbours each cell can be walked to, as a bit per DIRS step. Cells link where a
  // walkable road or path runs from one into the other, and across open ground where neither
  // holds a barrier: water, the sea, rail, a river or a motorway (bridges excepted).
  // shortcut: distances step from cell centre to cell centre (50 m on a 2 km map), not along the
  // exact path; route on the agents' walk graph if scores need finer detail.
  walkLinks() {
    const w = this.world;
    if (this.walk?.version === w.linesVersion) return this.walk.links;
    const n = G * G, cell = this.cell, links = new Uint8Array(n), blocked = new Uint8Array(n);
    const link = (a, b) => {
      const di = (b % G) - (a % G), dj = Math.floor(b / G) - Math.floor(a / G);
      const k = DIRS.findIndex(([i, j]) => i === di && j === dj);
      if (k < 0) return;
      links[a] |= 1 << k;
      links[b] |= 1 << (k ^ 1);
    };
    const water = this.rasterArea(['water']);
    const wet = (c) => water[c] > cell * cell * 0.3 || (w.hasSea && w.heightAt(...this.center(c)) < 0);
    for (let c = 0; c < n; c++) blocked[c] = wet(c) ? 2 : 0;
    // Follows a line in quarter-cell steps, calling f(previous cell, cell) on each cell change.
    const trace = (pts, f) => {
      let prev = -1;
      for (let i = 1; i < pts.length; i++) {
        const [x0, z0] = pts[i - 1], [x1, z1] = pts[i];
        const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (cell / 4)));
        for (let s = i === 1 ? 0 : 1; s <= steps; s++) {
          const c = this.cellAt(x0 + ((x1 - x0) * s) / steps, z0 + ((z1 - z0) * s) / steps);
          if (c !== prev) f(prev, c);
          prev = c;
        }
      }
    };
    for (const L of w.osm.lines) {
      if (L.type === 'road' && L.foot) trace(L.pts, (a, b) => { if (a >= 0 && b >= 0) link(a, b); });
      else if (!L.bridge && (L.type === 'rail' || L.type === 'waterway' || L.type === 'road')) {
        trace(L.pts, (a, b) => { if (b >= 0 && !blocked[b]) blocked[b] = 1; });
      }
    }
    const open = (i, j) => i >= 0 && j >= 0 && i < G && j < G && !blocked[j * G + i];
    for (let c = 0; c < n; c++) {
      const i = c % G, j = (c - i) / G;
      if (!open(i, j)) continue;
      for (const [di, dj] of DIRS) {
        if (open(i + di, j + dj) && open(i + di, j) && open(i, j + dj)) link(c, (j + dj) * G + i + di);
      }
    }
    // A dry cell left with no link (a barrier but no path) joins one linked neighbour, so the
    // people in it are not cut off, without opening a way across the barrier.
    for (let c = 0; c < n; c++) {
      if (links[c] || blocked[c] === 2) continue;
      const i = c % G, j = (c - i) / G;
      const k = DIRS.findIndex(([di, dj]) => {
        const b = (j + dj) * G + i + di;
        return i + di >= 0 && j + dj >= 0 && i + di < G && j + dj < G && links[b];
      });
      if (k >= 0) link(c, (j + DIRS[k][1]) * G + i + DIRS[k][0]);
    }
    this.walk = { version: w.linesVersion, links, blocked };
    return links;
  }

  // ---------- bricks ----------

  paint(c, type, floors) {
    const prev = this.tiles.get(c);
    if (prev && prev.type === type && prev.floors === floors) return false;
    if (prev) this.erase(c);
    const w = this.world, t = TYPOLOGIES[type];
    const tile = { type, floors, removed: [], trees: [], planted: [], block: null };
    for (const b of w.buildings) {
      if (!b.alive || this.cellAt(b.cx, b.cz) !== c) continue;
      w.removeBuilding(b);
      if (!b.mesh) tile.removed.push(b);
    }
    for (let i = 0; i < w.treeCount; i++) {
      if (w.treeAlive[i] && this.cellAt(w.treeX[i], w.treeZ[i]) === c) {
        w.setTreeAlive(i, false);
        tile.trees.push(i);
      }
    }
    const [x, z] = this.center(c);
    if (type === 'park') {
      const rand = mulberry32(c + 1);
      const n = Math.max(3, Math.min(30, Math.round(this.cell ** 2 / 180)));
      for (let k = 0; k < n; k++) {
        const i = w.addTree(x + (rand() - 0.5) * this.cell * 0.9, z + (rand() - 0.5) * this.cell * 0.9);
        if (i >= 0) tile.planted.push(i);
      }
    } else if (type === 'transit') {
      tile.block = w.addBlock({ x, z, w: this.cell * 0.4, d: this.cell * 0.22, h: 6, cat: 'transit', color: t.color, tile: true });
    } else {
      const side = this.cell * Math.sqrt(t.coverage);
      tile.block = w.addBlock({ x, z, w: side, d: side, h: floors * 3.2, cat: t.cat, color: t.color, tile: true });
    }
    w.flushBuildings();
    w.flushTrees();
    w.paintCell(c, this.cellRect(c), t.ground, !this.batch);
    this.tiles.set(c, tile);
    return true;
  }

  // Removes a brick and brings back the real buildings and trees it replaced.
  erase(c) {
    const tile = this.tiles.get(c);
    if (!tile) return false;
    const w = this.world;
    if (tile.block?.alive) w.removeBuilding(tile.block);
    for (const b of tile.removed) w.restoreBuilding(b);
    for (const i of tile.trees) w.setTreeAlive(i, true);
    for (const i of tile.planted) w.setTreeAlive(i, false);
    w.flushBuildings();
    w.flushTrees();
    w.paintCell(c, this.cellRect(c), null, !this.batch);
    this.tiles.delete(c);
    if (!this.batch) w.updateFlood();
    return true;
  }

  // ---------- indicators ----------

  compute() {
    this.inputs = this.gather();
    Object.assign(this, this.evaluate(this.inputs));
  }

  // Scores and totals if bricks of `type` (with `floors`) were laid on `cells` now, without
  // touching the world. 'erase' puts back the real city's inputs in those cells.
  preview(cells, type, floors) {
    const a = Object.fromEntries(Object.entries(this.inputs).map(([k, v]) => [k, v.slice()]));
    for (const c of cells) {
      if (type === 'erase') for (const k of Object.keys(a)) a[k][c] = this.initialInputs[k][c];
      else this.applyBrick(a, c, type, floors);
    }
    const { scores, summary } = this.evaluate(a);
    return { scores, summary };
  }

  // Paints (or erases) many cells as one change, refreshing the ground once at the end.
  paintMany(cells, type, floors) {
    this.batch = true;
    let changed = false;
    for (const c of cells) changed = (type === 'erase' ? this.erase(c) : this.paint(c, type, floors)) || changed;
    this.batch = false;
    this.world.refreshGround();
    this.world.updateFlood();
    return changed;
  }

  // Per-cell inputs from the live world: people, jobs, floor area by use, green, transit, energy.
  gather() {
    const w = this.world, n = G * G, cellArea = this.cell ** 2;
    const res = new Float32Array(n), jobs = new Float32Array(n), energy = new Float32Array(n);
    const house = new Float32Array(n), work = new Float32Array(n), amen = new Float32Array(n);
    // transit: best service level of any stop or hub in the cell (0 = none).
    const green = Float32Array.from(this.greenBase), transit = new Float32Array(n);
    for (const b of w.buildings) {
      if (!b.alive) continue;
      const c = this.cellAt(b.cx, b.cz);
      if (c < 0) continue;
      const gfa = floorArea(b);
      res[c] += gfa * (POP_PER_M2[b.cat] ?? 0);
      jobs[c] += gfa * (JOBS_PER_M2[b.cat] ?? 0);
      energy[c] += gfa * (ENERGY_KWH_PER_M2[b.cat] ?? 0);
      if (b.cat === 'res') house[c] += gfa;
      else if (b.cat === 'office' || b.cat === 'ind') work[c] += gfa;
      else if (b.cat === 'com' || b.cat === 'amenity' || b.cat === 'civic') amen[c] += gfa;
      else if (b.cat === 'other') { house[c] += gfa / 2; work[c] += gfa / 2; }
    }
    // Stops stay when a brick is laid over them: a station keeps running under new buildings.
    // Timetabled stops (data.gov.my) replace the map's stops where a feed covers the area.
    const timetabled = w.transit?.stops.length > 0;
    for (const p of w.osm.pois) {
      const c = this.cellAt(p.x, p.z);
      if (c < 0) continue;
      if (p.kind === 'transit') { if (!timetabled) transit[c] = 1; } else if (!this.tiles.has(c)) amen[c] += 300; // a mapped shop or service counts like a small shopfront
    }
    if (timetabled) {
      for (const s of w.transit.stops) {
        const c = this.cellAt(s.x, s.z);
        if (c >= 0 && s.q > transit[c]) transit[c] = s.q;
      }
    }
    for (const [c, t] of this.tiles) {
      green[c] = t.type === 'park' ? cellArea * 0.9 : 0;
      if (t.type === 'transit') transit[c] = 1;
    }
    return { res, jobs, house, work, amen, green, transit, energy };
  }

  // Same effect on the inputs as paint(): the cell's buildings, shops and green give way to the brick.
  applyBrick(a, c, type, floors) {
    for (const k of Object.keys(a)) if (k !== 'transit') a[k][c] = 0;
    const t = TYPOLOGIES[type], cellArea = this.cell ** 2;
    if (type === 'park') a.green[c] = cellArea * 0.9;
    else if (type === 'transit') a.transit[c] = 1;
    else {
      const gfa = t.coverage * cellArea * floors;
      a.res[c] = gfa * (POP_PER_M2[t.cat] ?? 0);
      a.jobs[c] = gfa * (JOBS_PER_M2[t.cat] ?? 0);
      a.energy[c] = gfa * (ENERGY_KWH_PER_M2[t.cat] ?? 0);
      if (t.cat === 'res') a.house[c] = gfa;
      else if (t.cat === 'office') a.work[c] = gfa;
      else a.amen[c] = gfa;
    }
  }

  // Scores bricks laid on the real city as loaded, without touching the 3D world.
  simulate(bricks) {
    const a = Object.fromEntries(Object.entries(this.initialInputs).map(([k, v]) => [k, v.slice()]));
    for (const [c, type, floors] of bricks) this.applyBrick(a, c, type, floors);
    return { ...this.evaluate(a), bricks: bricks.length };
  }

  // Scores a set of per-cell inputs. Pure, so it serves both the live city and simulated plans.
  evaluate(a) {
    const w = this.world, n = G * G, cellArea = this.cell ** 2;
    const { res, jobs, house, work, amen, green, transit } = a;
    const links = this.walkLinks();
    const field = (isSource) => walkField(isSource, links, this.cell);
    const dist = {
      amenity: field((c) => amen[c] > 0),
      park: field((c) => green[c] >= Math.min(2000, cellArea * 0.4)),
      transit: field((c) => transit[c] >= SERVICE_BANDS[SERVICE_BANDS.length - 1]),
      jobs: field((c) => jobs[c] >= 20),
    };
    // transitLevel: service level reachable on foot (fading with distance, like the other
    // amenities); transitNear: best service level within a 500 m walk, used for mode choice.
    const transitLevel = new Float32Array(n), transitNear = new Float32Array(n);
    SERVICE_BANDS.forEach((band, k) => {
      const d = k === SERVICE_BANDS.length - 1 ? dist.transit : field((c) => transit[c] >= band);
      for (let c = 0; c < n; c++) {
        const v = band * reach(d[c]);
        if (v > transitLevel[c]) transitLevel[c] = v;
        if (d[c] <= 500 && band > transitNear[c]) transitNear[c] = band;
      }
    });
    const access = new Float32Array(n);
    for (let c = 0; c < n; c++) {
      access[c] = (reach(dist.amenity[c]) + reach(dist.park[c]) + transitLevel[c] + reach(dist.jobs[c])) / 4;
    }

    // Shannon entropy of housing / work / amenity / green within ~400 m, normalised to 0..1.
    const R = Math.max(1, Math.round(400 / this.cell));
    const tables = [house, work, amen, green].map(summed);
    const diversity = new Float32Array(n);
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const i0 = Math.max(0, i - R), i1 = Math.min(G - 1, i + R), j0 = Math.max(0, j - R), j1 = Math.min(G - 1, j + R);
        const v = tables.map((s) => windowSum(s, i0, j0, i1, j1));
        const tot = v[0] + v[1] + v[2] + v[3];
        if (tot <= 0) continue;
        let H = 0;
        for (const x of v) if (x > 0) H -= (x / tot) * Math.log(x / tot);
        diversity[j * G + i] = H / Math.log(4);
      }
    }

    const grid = { ...a, access, diversity, dist, transitLevel, transitNear };

    let totRes = 0, totJobs = 0, totGreen = 0, energy = 0, divW = 0, divS = 0, prox = 0;
    for (let c = 0; c < n; c++) {
      totRes += res[c];
      totJobs += jobs[c];
      totGreen += green[c];
      energy += a.energy[c];
      divW += res[c] + jobs[c];
      divS += (res[c] + jobs[c]) * diversity[c];
      prox += res[c] * access[c];
    }
    const ha = w.S ** 2 / 1e4;
    const densityV = (totRes + totJobs) / ha;
    const workers = totRes * WORKER_SHARE;
    const ratio = (totJobs + 1) / (workers + 1);
    const trips = this.commute(grid, totRes, totJobs);
    const modes = { walk: 0, transit: 0, car: 0 };
    let km = 0, carKm = 0;
    for (const t of trips) {
      modes[t.mode]++;
      km += t.d;
      if (t.mode === 'car') carKm += t.d;
    }
    const nT = trips.length || 1;
    const sustainable = (modes.walk + modes.transit) / nT;

    const scores = {
      density: Math.min(1, densityV / 250),
      diversity: divW ? divS / divW : 0,
      proximity: totRes ? prox / totRes : 0,
      green: totRes >= 1 ? Math.min(1, totGreen / totRes / 9) : Math.min(1, totGreen / w.S ** 2 / 0.2),
      balance: totRes + totJobs < 1 ? 0 : Math.max(0, 1 - Math.abs(Math.log2(ratio)) / 2.5),
      mobility: trips.length ? sustainable : 0,
    };
    const metrics = {
      density: t('metric.density', { v: Math.round(densityV) }),
      diversity: t('metric.diversity'),
      proximity: t('metric.proximity'),
      green: totRes >= 1 ? t('metric.greenPer', { v: (totGreen / totRes).toFixed(1) }) : t('metric.greenHa', { v: Math.round(totGreen / 1e4) }),
      balance: t('metric.balance', { v: ratio.toFixed(2) }),
      mobility: t('metric.mobility', { v: Math.round(sustainable * 100) }),
    };
    const commuters = workers + Math.max(0, totJobs - workers);
    const carKmDay = (carKm / nT) * commuters * 2 / 1000;
    const summary = {
      residents: totRes,
      jobs: totJobs,
      commuters,
      walk: modes.walk / nT,
      transit: modes.transit / nT,
      car: modes.car / nT,
      avgKm: km / nT / 1000,
      carKmDay,
      co2Day: carKmDay * 0.17 / 1000, // tonnes, ~170 g CO2 per car-km
      energyGWh: energy / 1e6,
      greenHa: totGreen / 1e4,
      // Proximity of the fifth of residents with the poorest access (0..1, like the score).
      proxLow: totRes ? lowestShare(access, res) : 0,
    };
    return { grid, trips, scores, metrics, summary };
  }

  // How far each score moves when one assumption is 20% lower or higher: the live inputs are
  // scaled and scored again. Returns [{ id, spread: { indicator: largest change, 0..1 } }].
  sensitivity() {
    const tests = {
      res: ['res'],
      jobs: ['jobs'],
      floors: ['res', 'jobs', 'house', 'work', 'amen', 'energy'],
      green: ['green'],
    };
    return Object.entries(tests).map(([id, keys]) => {
      const spread = {};
      for (const f of [0.8, 1.2]) {
        const a = { ...this.inputs };
        for (const k of keys) a[k] = this.inputs[k].map((v) => v * f);
        const { scores } = this.evaluate(a);
        for (const { id: ind } of INDICATORS) spread[ind] = Math.max(spread[ind] ?? 0, Math.abs(scores[ind] - this.scores[ind]));
      }
      return { id, spread };
    });
  }

  // Samples home-to-work trips. Resident workers pick jobs by a gravity model; those the area
  // cannot employ leave through the nearest edge. Jobs the residents cannot fill are taken by
  // in-commuters arriving from beyond the map edge.
  commute(grid, totRes, totJobs) {
    const { res, jobs, transitNear } = grid;
    const workers = totRes * WORKER_SHARE;
    const inbound = Math.max(0, totJobs - workers);
    const trips = [];
    if (workers + inbound < 1) return trips;
    const rand = mulberry32(7);
    const n = G * G, cell = this.cell, h = this.world.h;
    const cum = new Float64Array(n);
    let acc = 0;
    for (let c = 0; c < n; c++) cum[c] = acc += res[c];
    const jobCells = [];
    for (let c = 0; c < n; c++) if (jobs[c] > 0) jobCells.push(c);
    const jobXZ = jobCells.map((c) => this.center(c));
    const weights = new Float64Array(jobCells.length);
    const internal = workers > 0 ? Math.min(1, totJobs / workers) : 0;
    const nearestExit = (x, z) => [[-h, z, x + h], [h, z, h - x], [x, -h, z + h], [x, h, h - z]]
      .reduce((a, b) => (b[2] < a[2] ? b : a));

    for (let k = 0; k < TRIP_SAMPLE; k++) {
      if (rand() * (workers + inbound) < inbound) {
        let pickW = rand() * totJobs, q = 0;
        while (q < jobCells.length - 1 && (pickW -= jobs[jobCells[q]]) > 0) q++;
        const dc = jobCells[q];
        const dx = jobXZ[q][0] + (rand() - 0.5) * cell, dz = jobXZ[q][1] + (rand() - 0.5) * cell;
        const e = nearestExit(dx, dz);
        // About half live near a line; fewer use it when the service is thin.
        const served = transitNear[dc] > 0 && rand() < 0.5 * transitNear[dc];
        trips.push({ ox: e[0], oz: e[1], dx, dz, d: e[2] * 1.3 + 6000, mode: served ? 'transit' : 'car' });
        continue;
      }
      const r = rand() * acc;
      let lo = 0, hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      const o = lo;
      const [cx, cz] = this.center(o);
      const ox = cx + (rand() - 0.5) * cell, oz = cz + (rand() - 0.5) * cell;
      let dx, dz, d, dc = -1;
      if (jobCells.length && rand() < internal) {
        let sum = 0;
        for (let q = 0; q < jobCells.length; q++) {
          sum += weights[q] = jobs[jobCells[q]] * Math.exp(-Math.hypot(jobXZ[q][0] - ox, jobXZ[q][1] - oz) / 1500);
        }
        let pickW = rand() * sum, q = 0;
        while (q < jobCells.length - 1 && (pickW -= weights[q]) > 0) q++;
        dc = jobCells[q];
        dx = jobXZ[q][0] + (rand() - 0.5) * cell;
        dz = jobXZ[q][1] + (rand() - 0.5) * cell;
        d = Math.hypot(dx - ox, dz - oz) * 1.3;
      } else {
        const e = nearestExit(ox, oz);
        dx = e[0];
        dz = e[1];
        d = e[2] * 1.3 + 6000; // the job is somewhere beyond the map
      }
      // Transit when both ends are near a stop, more likely the more often it runs.
      const qo = transitNear[o], qd = dc >= 0 ? transitNear[dc] : qo;
      const p = Math.sqrt(qo * qd);
      const mode = d <= 1200 ? 'walk' : p >= 1 || (p > 0 && rand() < p) ? 'transit' : 'car';
      trips.push({ ox, oz, dx, dz, d, mode });
    }
    return trips;
  }

  // ---------- projection overlay ----------

  // hints: optional [cell, type, floors] bricks to outline, e.g. from a mission's witness plan.
  drawOverlay(mode, showGrid, agents, hints = null) {
    const W = OVERLAY_PX, px = W / G;
    if (!this.overlay) {
      this.overlay = document.createElement('canvas');
      this.overlay.width = this.overlay.height = W;
    }
    const ctx = this.overlay.getContext('2d');
    ctx.clearRect(0, 0, W, W);
    const g = this.grid, haCell = this.cell ** 2 / 1e4;
    for (let c = 0; c < G * G; c++) {
      let fill = null;
      if (mode === 'landuse') fill = this.landUseColor(c);
      else if (mode === 'density') {
        const v = (g.res[c] + g.jobs[c]) / haCell;
        if (v > 1) fill = ramp('density', Math.log10(v) / 3.3, 0.8);
      } else if (mode === 'access') fill = ramp('access', g.access[c], 0.7);
      else if (mode === 'diversity' && g.house[c] + g.work[c] + g.amen[c] > 0) fill = ramp('diversity', g.diversity[c], 0.75);
      else if (mode === 'canopy' && this.greenGrid?.land[c]) fill = ramp('canopy', this.greenGrid.canopy[c] / 0.5, 0.75);
      else if (mode === 'heat' && this.greenGrid?.land[c]) fill = ramp('heat', this.greenGrid.heat[c], 0.7);
      else if (mode === 'transit' && g.transitLevel[c] > 0.02) fill = ramp('access', g.transitLevel[c], 0.65);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect((c % G) * px, Math.floor(c / G) * px, px + 0.5, px + 0.5);
      }
    }
    if (mode === 'traffic') agents?.drawLoads(ctx, W / this.world.S, this.world.h);
    if (mode === 'transit') this.drawStops(ctx, W / this.world.S);
    if (hints?.length) {
      ctx.lineWidth = 6;
      ctx.setLineDash([14, 8]);
      ctx.font = `bold ${Math.round(px * 0.45)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const [c, type] of hints) {
        const t = TYPOLOGIES[type], x = (c % G) * px, y = Math.floor(c / G) * px;
        ctx.fillStyle = withAlpha(t.color, 0.45);
        ctx.fillRect(x, y, px, px);
        ctx.strokeStyle = t.color;
        ctx.strokeRect(x + 3, y + 3, px - 6, px - 6);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(t.letter, x + px / 2, y + px / 2 + 1);
      }
      ctx.setLineDash([]);
    }
    if (showGrid) {
      ctx.strokeStyle = 'rgba(20, 24, 30, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let k = 0; k <= G; k++) {
        ctx.moveTo(k * px, 0);
        ctx.lineTo(k * px, W);
        ctx.moveTo(0, k * px);
        ctx.lineTo(W, k * px);
      }
      ctx.stroke();
    }
    return this.overlay;
  }

  // Stops as dots sized by how often they are served; rail stations get a white ring.
  drawStops(ctx, k) {
    const h = this.world.h;
    const stops = this.world.transit?.stops.length
      ? this.world.transit.stops
      : this.world.osm.pois.filter((p) => p.kind === 'transit').map((p) => ({ ...p, q: 1, rail: false }));
    for (const s of stops) {
      const x = (s.x + h) * k, y = (s.z + h) * k;
      const r = (s.rail ? 9 : 4) + s.q * 6;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = ramp('access', s.q, 0.95);
      ctx.fill();
      ctx.lineWidth = s.rail ? 4 : 1.5;
      ctx.strokeStyle = s.rail ? '#ffffff' : 'rgba(20, 24, 30, 0.7)';
      ctx.stroke();
    }
  }

  landUseColor(c) {
    const tile = this.tiles.get(c);
    if (tile) return withAlpha(TYPOLOGIES[tile.type].color, 0.9);
    const g = this.grid, cellArea = this.cell ** 2;
    if (g.transit[c]) return withAlpha(TYPOLOGIES.transit.color, 0.8);
    const options = [
      [g.house[c], TYPOLOGIES.housing.color],
      [g.work[c], TYPOLOGIES.office.color],
      [g.amen[c], TYPOLOGIES.amenity.color],
      [g.green[c] * 0.5, TYPOLOGIES.park.color],
    ];
    const best = options.reduce((a, b) => (b[0] > a[0] ? b : a));
    if (best[0] <= 0) return null;
    const intensity = Math.min(1, (g.house[c] + g.work[c] + g.amen[c]) / (cellArea * 1.5) + g.green[c] / cellArea);
    return withAlpha(best[1], 0.25 + 0.55 * intensity);
  }
}
