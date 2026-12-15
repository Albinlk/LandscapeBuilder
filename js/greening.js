// Greening indicators: tree canopy cover, paved ground, an estimate of afternoon heat, storm
// runoff, irrigation water and the cost of new planting. All rough planning numbers.
import { SPECIES, COVERS, YARD_CELL } from './species.js';
import { G, TYPOLOGIES } from './planner.js';
import { coverRaster } from './surroundings.js';

const R = 256; // raster cells per side
const STORM_M = 0.05; // design storm: 50 mm of rain in an hour
const RUNOFF_PAVED = 0.9, RUNOFF_OPEN = 0.25; // rational-method coefficients
// Textbook rational-method ranges (pavement 0.70–0.95, lawns and soil 0.10–0.35), for the spread.
const RUNOFF_PAVED_RANGE = [0.7, 0.95], RUNOFF_OPEN_RANGE = [0.1, 0.35];
const INTERCEPTION = 0.15; // share of rain a full canopy holds back
export const CANOPY_TARGET = 30; // % canopy per neighbourhood, from the 3-30-300 rule
// Afternoon air temperature, °C per percentage point: more canopy cools, more paving warms.
const COOL_PER_PCT = 0.06, WARM_PER_PCT = 0.04;
// Placeholder spread of about ±50% on each coefficient until they are calibrated (future work M1).
const COOL_RANGE = [0.03, 0.1], WARM_RANGE = [0.02, 0.06];
// Carbon in urban trees per m² of tree cover: 7.69 kg C stored, 0.28 kg C a year gross
// sequestration (Nowak et al. 2013, US national averages; tropical figures would be higher).
const CO2_PER_C = 44 / 12, C_STORED = 7.69, C_PER_YEAR = 0.28;
// Ringgit a year to look after a plant after its first two years (placeholders): pruning and
// inspection for trees, less for palms, trimming for shrubs; parks per m².
const CARE_TREE = 60, CARE_PALM = 40, CARE_SHRUB = 5, PARK_CARE = 3;
const LIFE_YEARS = 20;
// Habitat: raster cells at least this share under canopy. Patches closer than about 30 m count as
// one, as birds and insects cross gaps that small.
const HABITAT_CANOPY = 0.3, HABITAT_GAP_CELLS = 2;
const PARK_WATER = 0.5, PARK_COST = 40; // per m² of a new park brick: litres a day, ringgit

// Water areas and sea, as a fraction of each raster cell. Fixed for a world, so it is cached on it.
function waterMask(world) {
  if (world.greenWater) return world.greenWater;
  const { S, h, osm } = world;
  const c = document.createElement('canvas');
  c.width = c.height = R;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(R / S, 0, 0, R / S, R / 2, R / 2);
  ctx.fillStyle = '#000';
  for (const a of osm.areas) {
    if (a.kind !== 'water') continue;
    ctx.beginPath();
    for (const r of [...a.outers, ...a.inners]) {
      ctx.moveTo(r[0][0], r[0][1]);
      for (const p of r) ctx.lineTo(p[0], p[1]);
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
  const data = ctx.getImageData(0, 0, R, R).data;
  const mask = new Float32Array(R * R);
  const cs = S / R;
  for (let k = 0; k < R * R; k++) {
    mask[k] = data[k * 4 + 3] / 255;
    if (world.hasSea && world.heightAt(-h + ((k % R) + 0.5) * cs, -h + (Math.floor(k / R) + 0.5) * cs) < 0) mask[k] = 1;
  }
  world.greenWater = mask;
  return mask;
}

// Buildings, parking and the road and rail ribbons, as a fraction of each raster cell. Kept on
// the world and redrawn only where roads or buildings changed; callers get their own copy.
function pavedRaster(world) {
  let g = world.greenPaved;
  const changed = g ? world.changesSince(g.seq) : 'all';
  if (changed === 'all') g = world.greenPaved = coverRaster(world, R, PAVED);
  else if (changed) g.update(changed);
  g.seq = world.changeSeq;
  return Float32Array.from(g.data, (v) => v / 255);
}
const PAVED = { lines: (L) => L.type !== 'waterway' && L.type !== 'barrier', areas: new Set(['parking']) };

// Planning cell under each raster cell (-1 outside the grid); fixed for a planner.
function rasterCells(world, planner) {
  if (planner.rasterCells) return planner.rasterCells;
  const { S, h } = world, cs = S / R;
  const cells = new Int32Array(R * R);
  for (let k = 0; k < R * R; k++) cells[k] = planner.cellAt(-h + ((k % R) + 0.5) * cs, -h + (Math.floor(k / R) + 0.5) * cs);
  planner.rasterCells = cells;
  return cells;
}

// A brick replaces its cell: buildings at their coverage, plus yards, paths and parking.
function brickPaved(type) {
  if (type === 'park') return 0.05;
  if (type === 'transit') return 0.8;
  const cov = TYPOLOGIES[type].coverage;
  return cov + 0.35 * (1 - cov);
}

export function measureGreening(world, planner) {
  const { S, h } = world;
  const cs = S / R, cellArea = cs * cs;
  const water = waterMask(world);
  const paved = pavedRaster(world);

  const cellOf = planner ? rasterCells(world, planner) : null;
  // Brick cells take their brick's paved share instead of whatever the raster drew.
  if (planner?.tiles.size) {
    for (let k = 0; k < R * R; k++) {
      const c = cellOf[k];
      const tile = c >= 0 ? planner.tiles.get(c) : null;
      if (tile) paved[k] = brickPaved(tile.type);
    }
  }

  // Canopy: each crown's area lands in the cell under the trunk, or spreads over the cells
  // it covers when it is wider than a cell.
  const canopy = new Float32Array(R * R);
  let newTrees = 0, newShrubs = 0, shade = 0, food = 0, nativeYes = 0, nativeKnown = 0, waterL = 0, cost = 0, careYr = 0;
  for (let i = 0; i < world.treeCount; i++) {
    if (!world.treeAlive[i]) continue;
    const sp = SPECIES[world.treeSpecies[i]];
    const r = sp.canopy * world.treeS[i] / (sp.scale ?? 1);
    const x = world.treeX[i], z = world.treeZ[i];
    if (r < cs * 0.75) {
      const ci = Math.floor((x + h) / cs), cj = Math.floor((z + h) / cs);
      if (ci >= 0 && cj >= 0 && ci < R && cj < R) canopy[cj * R + ci] += Math.PI * r * r;
    } else {
      const i0 = Math.max(0, Math.floor((x - r + h) / cs)), i1 = Math.min(R - 1, Math.floor((x + r + h) / cs));
      const j0 = Math.max(0, Math.floor((z - r + h) / cs)), j1 = Math.min(R - 1, Math.floor((z + r + h) / cs));
      for (let j = j0; j <= j1; j++) {
        for (let k = i0; k <= i1; k++) {
          if (Math.hypot(-h + (k + 0.5) * cs - x, -h + (j + 0.5) * cs - z) < r) canopy[j * R + k] += cellArea;
        }
      }
    }
    if (i < world.treeCount0) continue;
    // Planting since the city was loaded: by the player, a park brick, or a plan.
    if (sp.kind === 4) newShrubs++;
    else newTrees++;
    if (sp.shade >= 2) shade++;
    if (sp.food) food++;
    if (sp.native !== null) {
      nativeKnown++;
      if (sp.native) nativeYes++;
    }
    waterL += sp.water;
    cost += sp.cost;
    careYr += sp.kind === 4 ? CARE_SHRUB : sp.kind === 2 ? CARE_PALM : CARE_TREE;
  }

  // Runoff = Cp × runPaved + Co × runOpen + runFixed, so the spread can use other coefficients.
  let land = 0, pavedArea = 0, canopyArea = 0, runPaved = 0, runOpen = 0, runFixed = 0;
  const habitat = new Uint8Array(R * R);
  const gCanopy = new Float32Array(G * G), gPaved = new Float32Array(G * G), gLand = new Float32Array(G * G);
  for (let k = 0; k < R * R; k++) {
    const l = (1 - water[k]) * cellArea;
    if (l <= 0) continue;
    const pv = Math.min(1, paved[k]), cf = Math.min(1, canopy[k] / cellArea);
    land += l;
    pavedArea += pv * l;
    canopyArea += cf * l;
    const held = (1 - INTERCEPTION * cf) * l * STORM_M;
    runPaved += pv * held;
    runOpen += (1 - pv) * held;
    if (cf >= HABITAT_CANOPY) habitat[k] = 1;
    if (planner) {
      const c = cellOf[k];
      if (c >= 0) {
        gLand[c] += l;
        gPaved[c] += pv * l;
        gCanopy[c] += cf * l;
      }
    }
  }

  // Yard covers replace the ground under them, cell by cell.
  let coverM2 = 0;
  const yardArea = YARD_CELL * YARD_CELL;
  for (const [key, ci] of world.covers) {
    const [ix, iz] = key.split(',').map(Number);
    const x = -h + (ix + 0.5) * YARD_CELL, z = -h + (iz + 0.5) * YARD_CELL;
    const k = Math.min(R - 1, Math.floor((z + h) / cs)) * R + Math.min(R - 1, Math.floor((x + h) / cs));
    const cv = COVERS[ci], pv = Math.min(1, paved[k]);
    const isPaved = cv.id === 'paving' ? 1 : 0;
    pavedArea += (isPaved - pv) * yardArea;
    runFixed += cv.runoff * yardArea * STORM_M;
    runPaved -= pv * yardArea * STORM_M;
    runOpen -= (1 - pv) * yardArea * STORM_M;
    waterL += cv.water * yardArea;
    cost += cv.cost * yardArea;
    careYr += cv.care * yardArea;
    coverM2 += yardArea;
  }
  for (const t of planner?.tiles.values() ?? []) {
    if (t.type !== 'park') continue;
    const a = planner.cell ** 2 * 0.9;
    waterL += a * PARK_WATER;
    cost += a * PARK_COST;
    careYr += a * PARK_CARE;
  }

  for (let c = 0; c < G * G; c++) {
    gCanopy[c] = gLand[c] ? gCanopy[c] / gLand[c] : 0;
    gPaved[c] = gLand[c] ? gPaved[c] / gLand[c] : 0;
  }
  land = Math.max(land, 1);
  const runoffAt = (cp, co) => Math.max(0, cp * runPaved + co * runOpen + runFixed);
  return {
    canopyPct: (canopyArea / land) * 100,
    pavedPct: (Math.max(0, pavedArea) / land) * 100,
    runoffM3: runoffAt(RUNOFF_PAVED, RUNOFF_OPEN),
    runoffRange: [runoffAt(RUNOFF_PAVED_RANGE[0], RUNOFF_OPEN_RANGE[0]), runoffAt(RUNOFF_PAVED_RANGE[1], RUNOFF_OPEN_RANGE[1])],
    waterM3: waterL / 1000,
    cost,
    careYr,
    cost20: cost + careYr * (LIFE_YEARS - 2),
    co2StoredT: (canopyArea * C_STORED * CO2_PER_C) / 1000,
    co2YearT: (canopyArea * C_PER_YEAR * CO2_PER_C) / 1000,
    ...habitatPatches(habitat, cellArea, land),
    newTrees, newShrubs, shade, food, coverM2,
    nativePct: nativeKnown ? (nativeYes / nativeKnown) * 100 : null,
    grid: { canopy: gCanopy, paved: gPaved, land: gLand },
  };
}

// Habitat patches: 8-connected groups of habitat cells, joining patches less than about
// 2 × HABITAT_GAP_CELLS cells apart. Effective mesh size (Jaeger 2000) is ΣA² / land: the size of
// patch a random point sits in, so it falls when habitat is lost or broken up.
function habitatPatches(habitat, cellArea, land) {
  const near = new Uint8Array(R * R), g = HABITAT_GAP_CELLS;
  for (let k = 0; k < R * R; k++) {
    if (!habitat[k]) continue;
    const i = k % R, j = (k - i) / R;
    for (let y = Math.max(0, j - g); y <= Math.min(R - 1, j + g); y++) {
      for (let x = Math.max(0, i - g); x <= Math.min(R - 1, i + g); x++) near[y * R + x] = 1;
    }
  }
  const seen = new Uint8Array(R * R), stack = [];
  let sumSq = 0, largest = 0, patches = 0;
  for (let k0 = 0; k0 < R * R; k0++) {
    if (!near[k0] || seen[k0]) continue;
    let area = 0;
    seen[k0] = 1;
    stack.push(k0);
    while (stack.length) {
      const k = stack.pop(), i = k % R, j = (k - i) / R;
      if (habitat[k]) area += cellArea;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const x = i + di, y = j + dj, b = y * R + x;
          if (x < 0 || y < 0 || x >= R || y >= R || !near[b] || seen[b]) continue;
          seen[b] = 1;
          stack.push(b);
        }
      }
    }
    patches++;
    sumSq += area * area;
    largest = Math.max(largest, area);
  }
  return { habitatPatches: patches, habitatLargestHa: largest / 1e4, meshHa: sumSq / land / 1e4 };
}

// Estimated change in afternoon air temperature against a baseline, °C.
export function heatDelta(g, base, cool = COOL_PER_PCT, warm = WARM_PER_PCT) {
  return -cool * (g.canopyPct - base.canopyPct) + warm * (g.pavedPct - base.pavedPct);
}

// [lowest, highest] heat change over the placeholder coefficient ranges.
export function heatRange(g, base) {
  const v = COOL_RANGE.flatMap((c) => WARM_RANGE.map((w) => heatDelta(g, base, c, w)));
  return [Math.min(...v), Math.max(...v)];
}

// Afternoon heat of each planning cell against the area as a whole, °C: the same coefficients as
// heatDelta, applied to the cell's own canopy and paving.
export function cellHeat(grid, g) {
  return Float32Array.from(grid.canopy, (cf, c) => heatDelta({ canopyPct: cf * 100, pavedPct: grid.paved[c] * 100 }, g));
}

// 0..1 heat index per planning cell for the overlay: paving warms, canopy cools.
export function heatIndex(grid, c) {
  return Math.min(1, Math.max(0, 0.5 + (WARM_PER_PCT * grid.paved[c] - COOL_PER_PCT * grid.canopy[c]) * 100 / 6));
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export const gfmt = {
  pct: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`,
  dT: (v) => `${v > 0.005 ? '+' : v < -0.005 ? '−' : '±'}${Math.abs(v).toFixed(1)} °C`,
  m3: (v) => `${compact.format(v)} m³`,
  rm: (v) => `RM ${compact.format(v)}`,
  tonnes: (v) => `${compact.format(v)} t`,
  ha: (v) => `${v < 10 ? v.toFixed(1) : compact.format(v)} ha`,
};

// Plain numbers kept with a saved plan (the per-cell grids are recomputed when needed).
export function greeningSummary(g) {
  const { grid, ...rest } = g;
  return rest;
}
