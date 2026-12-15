// The 3D world: terrain block, ground texture, water, buildings, roads and trees, plus edit operations.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mirrorUniforms } from './mirror.js';
import { clipRing, pointInRing, ringArea } from './osm.js';
import { Emitter, emitSolid, emitShopfront, facadeStyle, facadeMaterial, addBoxFacade, parseColour, facadeUniforms } from './buildings.js';
import { TREE_KINDS, SPECIES, AUTO_SPECIES, COVERS, YARD_CELL, YARD_CELLS } from './species.js';
import {
  SURFACE, SIDEWALK, CAR_ROAD, GROUND_NOISE, surfaceMask, builtUp, paintSurroundings, applySurfaceClasses,
  groundDetail, ruleTrees, Dressing, roadIndex,
} from './surroundings.js';

const TEX = 2048;
const TREE_EXTRA = 8000; // room for player-planted trees
const MAX_SCATTER = 22000; // trees generated from forest and park areas

export const BUILD_TYPES = {
  house: { label: 'House', w: 10, d: 12, h: 6, cat: 'res', color: 0xeadfcc },
  shop: { label: 'Shop', w: 18, d: 22, h: 9, cat: 'com', color: 0xc8d4de },
  apartment: { label: 'Apartment', w: 22, d: 40, h: 45, cat: 'res', color: 0xe6d8c3 },
  office: { label: 'Office tower', w: 34, d: 34, h: 160, cat: 'office', color: 0x9fb6c8 },
  factory: { label: 'Factory', w: 50, d: 70, h: 12, cat: 'ind', color: 0xcfc9bd },
};

// Ground colour and paint order for land-use areas.
const AREA_STYLE = {
  residential: ['#d8cfc0', 1], commercial: ['#dccac4', 1], industrial: ['#cdc6cf', 1],
  construction: ['#c9b99a', 1], farm: ['#c3c07c', 1],
  grass: ['#9cc46b', 2], park: ['#8cc067', 2], cemetery: ['#a9c08f', 2],
  scrub: ['#87a35e', 3], wetland: ['#86a895', 3], sand: ['#e6d6a2', 3], rock: ['#a39d93', 3], glacier: ['#eef4f7', 3],
  forest: ['#4c7b3b', 4], pitch: ['#7cbf63', 5], parking: ['#b9b6b0', 5], pool: ['#e3ded3', 5], water: ['#3f7396', 6],
};

// [wall, flat roof] colours per building category; pitched roofs use PITCHED_ROOFS.
const BUILDING_STYLE = {
  res: [0xeadfcc, 0x9e9890],
  com: [0xc8d4de, 0x8d99a6],
  ind: [0xcfc9bd, 0x9b968d],
  civic: [0xf0e6d0, 0x8f9488],
  minor: [0xd6d1c8, 0x8f8a82],
  other: [0xdedad2, 0xa9a49b],
};
// Ripple normals from the three.js examples, loaded once and shared by every world.
const WATER_NORMALS = new THREE.TextureLoader().load(
  'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r169/examples/textures/waternormals.jpg',
);
WATER_NORMALS.wrapS = WATER_NORMALS.wrapT = THREE.RepeatWrapping;
WATER_NORMALS.repeat.set(1 / 28, 1 / 28);
const PITCHED_ROOFS =['#a4513b', '#8e4a36', '#b0623f', '#7a3f32', '#5f5a57', '#9c5a3c'];
// Rough floor area per resident and per job, shared by the stats panel and the planning dashboard.
export const POP_PER_M2 = { res: 1 / 40, other: 1 / 90 };
// Usable floor area. OSM buildings carry it from their solids (set when built); boxes placed in
// game are one solid. Drawn height is not used: it includes roofs and spires.
export function floorArea(b) {
  return b.gfa ?? b.area * Math.max(1, Math.round(b.height / 3.2));
}

function solidFloorArea(s) {
  const storeys = Math.max(1, Math.round((s.height - (s.minHeight || 0)) / 3.2));
  return s.area * storeys;
}

// Parts often overlap (each tier mapped from the ground up), so summing them counts floors twice.
// Sample the footprint on a 2 m grid and count the union of the parts' height ranges per point.
function partsFloorArea(parts) {
  const STEP = 2;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of parts) {
    x0 = Math.min(x0, p.minX); x1 = Math.max(x1, p.maxX); z0 = Math.min(z0, p.minZ); z1 = Math.max(z1, p.maxZ);
  }
  let total = 0;
  for (let z = z0 + STEP / 2; z < z1; z += STEP) {
    for (let x = x0 + STEP / 2; x < x1; x += STEP) {
      const spans = [];
      for (const p of parts) {
        if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ || !pointInRing([x, z], p.ring)) continue;
        spans.push([p.minHeight || 0, p.height]);
      }
      if (!spans.length) continue;
      spans.sort((a, b) => a[0] - b[0]);
      let covered = 0, [s0, s1] = spans[0];
      for (const [a, b] of spans.slice(1)) {
        if (a > s1) { covered += s1 - s0; [s0, s1] = [a, b]; } else s1 = Math.max(s1, b);
      }
      covered += s1 - s0;
      total += STEP * STEP * Math.max(1, Math.round(covered / 3.2));
    }
  }
  return total;
}

export const JOBS_PER_M2 ={ com: 1 / 25, office: 1 / 20, amenity: 1 / 40, ind: 1 / 60, civic: 1 / 40, other: 1 / 150 };
const FLOOD = new THREE.Color(0x2f7fe0);

const ROAD_COLOR = {
  motorway: 0x55595f, trunk: 0x55595f, primary: 0x5f6369, secondary: 0x676b70, tertiary: 0x6d7075,
  footway: 0xc4b79d, path: 0xb9a988, steps: 0xc4b79d, cycleway: 0xa9b2ba, track: 0xa8916f, pedestrian: 0xcfc8bb,
};
// Streetlight spacing (m) and night glow by road class; unlisted classes (tracks, footpaths) stay dark.
const LAMP_SPACING = {
  motorway: 45, trunk: 40, primary: 35, secondary: 35, tertiary: 38,
  motorway_link: 40, trunk_link: 40, primary_link: 35, secondary_link: 35, tertiary_link: 38,
  unclassified: 45, residential: 40, living_street: 35, service: 55, pedestrian: 25,
};
const LAMP_GLOW = { motorway: 1, trunk: 1, primary: 1, secondary: 0.9, service: 0.5, pedestrian: 0.6 };
const MAX_LAMPS = 8000;

// Road ribbons with light pools under the streetlights at night. The `lamp` attribute holds
// (metres along the road, lamp spacing, glow strength, road length) and `mark` holds (metres
// across from the centre line, half width, lanes, surface): 0 plain, 1 asphalt, 2 two-way and
// 3 one-way asphalt with lane markings, 4 paving slabs.
function roadMaterial() {
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
  });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = facadeUniforms.uNight;
    shader.uniforms.uWet = facadeUniforms.uWet;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 lamp;\nattribute vec4 mark;\nvarying vec4 vLamp;\nvarying vec4 vMark;\nvarying vec2 vRoad;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLamp = lamp;\nvMark = mark;\nvRoad = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec4 vLamp;\nvarying vec4 vMark;\nvarying vec2 vRoad;\nuniform float uNight;\nuniform float uWet;\nfloat wetPatch = 0.0;\n${GROUND_NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float code = vMark.w;
          float px = length(fwidth(vRoad));
          float fine = 1.0 - smoothstep(0.05, 0.25, px);
          float big = rtNoise(vRoad * 0.08) - 0.5, grain = rtNoise(vRoad * 9.0) - 0.5;
          if (code > 0.5 && code < 3.5) diffuseColor.rgb *= 1.0 + grain * 0.12 * fine + big * 0.1;
          // In the rain the surface darkens, most in puddles where it sits lowest.
          wetPatch = uWet * (0.55 + 0.45 * smoothstep(0.45, 0.7, rtNoise(vRoad * 0.22)));
          diffuseColor.rgb *= 1.0 - 0.35 * wetPatch;
          if (code > 3.5) {
            vec2 f = abs(fract(vRoad / 0.5) - 0.5) * 0.5;
            float joint = 1.0 - smoothstep(0.01, 0.01 + px * 0.6, 0.25 - max(f.x, f.y));
            diffuseColor.rgb *= 1.0 + ((rtHash(floor(vRoad / 0.5)) - 0.5) * 0.08 - joint * 0.2) * fine + big * 0.05;
          }
          // Lane markings: centre line (dashed, solid on four lanes and more), dashed lane lines and
          // solid edge lines on wide roads; faded where pixels get too coarse and near road ends.
          float near = 1.0 - smoothstep(0.2, 0.5, px);
          if (code > 1.5 && code < 3.5 && near > 0.0) {
            float a = vMark.x, hw = vMark.y, lanes = max(vMark.z, 1.0), s = vLamp.x;
            float lw = 0.075, aa = max(fwidth(a), 1e-4), m = 0.0;
            if (code < 2.5) {
              float dash = lanes >= 4.0 ? 1.0 : step(fract(s / 9.0), 0.33);
              m = max(m, (1.0 - smoothstep(lw, lw + aa, abs(a))) * dash);
              float nd = max(1.0, floor(lanes * 0.5));
              if (nd > 1.5) {
                float L = hw / nd, q = abs(a) / L, k = floor(q + 0.5);
                if (k >= 1.0 && k <= nd - 1.0) m = max(m, (1.0 - smoothstep(lw, lw + aa, abs(q - k) * L)) * step(fract(s / 12.0), 0.25));
              }
            } else {
              float L = 2.0 * hw / lanes, q = (a + hw) / L, k = floor(q + 0.5);
              if (k >= 1.0 && k <= lanes - 1.0) m = max(m, (1.0 - smoothstep(lw, lw + aa, abs(q - k) * L)) * step(fract(s / 12.0), 0.25));
            }
            if (hw >= 4.0) m = max(m, 1.0 - smoothstep(lw, lw + aa, abs(abs(a) - (hw - 0.35))));
            m *= near * smoothstep(4.0, 9.0, min(s, vLamp.w - s));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9), m * 0.9);
          }
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.18, wetPatch);')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (vLamp.z > 0.0) {
          float pool = pow(0.5 + 0.5 * cos(6.2831853 * (vLamp.x / vLamp.y - 0.5)), 8.0);
          totalEmissiveRadiance += uNight * vLamp.z * vec3(1.0, 0.72, 0.42) * (0.02 + 0.42 * pool);
        }`);
  };
  m.customProgramCacheKey = () => 'road';
  return m;
}

// Water surface: a second, larger ripple layer drifting the other way breaks up the tiling of the
// first; mapped water (shore = true) turns greener in the shallows and gets foam along the banks.
function waterShader(world, shore) {
  return (shader) => {
    Object.assign(shader.uniforms, mirrorUniforms);
    shader.uniforms.uWaterTime = world.waterTime;
    shader.uniforms.uShoreTex = { value: world.shoreTex };
    shader.uniforms.uS = { value: world.S };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWaterXZ;\nvarying float vWaterY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvec4 waterW = modelMatrix * vec4(transformed, 1.0);\nvWaterXZ = waterW.xz;\nvWaterY = waterW.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vWaterXZ;
        varying float vWaterY;
        uniform float uWaterTime;
        uniform sampler2D uMirror;
        uniform mat4 uMirrorMatrix;
        uniform float uMirrorY;
        uniform float uMirrorOn;
        uniform float uS;
        uniform sampler2D uShoreTex;
        float foam = 0.0;
        ${GROUND_NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${shore ? `{
          float shoreD = texture2D(uShoreTex, vWaterXZ / uS + 0.5).r * 20.0;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.36, 0.33), (1.0 - smoothstep(0.0, 9.0, shoreD)) * 0.6);
          float wob = rtNoise(vWaterXZ * 0.5 + vec2(uWaterTime * 0.12, -uWaterTime * 0.08)) - 0.5;
          float lace = smoothstep(0.35, 0.75, rtNoise(vWaterXZ * 2.2 - uWaterTime * 0.2));
          foam = (1.0 - smoothstep(0.3, 2.0, shoreD + wob * 1.4)) * (0.45 + 0.55 * lace);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.9), foam * 0.8);
          diffuseColor.a = mix(diffuseColor.a, 1.0, foam * 0.8);
        }` : ''}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.85, foam);')
      .replace('#include <normal_fragment_maps>', `
        vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
        vec3 mapN2 = texture2D(normalMap, vNormalMapUv * 0.37 + vec2(0.31, 0.77) + uWaterTime * vec2(-0.004, 0.006)).xyz * 2.0 - 1.0;
        mapN = vec3(mapN.xy + mapN2.xy, mapN.z * mapN2.z);
        mapN.xy *= normalScale * (1.0 - foam);
        normal = normalize(tbn * mapN);`)
      // Mirror reflection, where this water lies in the mirrored plane: stronger at grazing angles
      // (Fresnel), wobbled by the ripples, none on foam.
      .replace('#include <opaque_fragment>', `
        if (uMirrorOn > 0.5 && abs(vWaterY - uMirrorY) < 0.3) {
          vec4 mc = uMirrorMatrix * vec4(vWaterXZ.x, vWaterY, vWaterXZ.y, 1.0);
          vec3 mirrored = texture2D(uMirror, mc.xy / mc.w + mapN.xy * 0.025).rgb;
          float fres = 0.02 + 0.98 * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 5.0);
          outgoingLight = mix(outgoingLight, mirrored, clamp(max(fres, 0.15), 0.0, 0.85) * (1.0 - foam));
        }
        #include <opaque_fragment>`);
  };
}

const TREE_NEAR = 350; // metres from the camera within which trees are drawn in full detail
// How big a new planting is `years` after planting, as a share of its grown size. Illustrative
// rates: shrubs fill out in about three years, trees in about twenty.
const SHRUB_KIND = TREE_KINDS.indexOf('shrub');
const grownShare = (years = 20, shrub = false) => Math.min(1, shrub ? 0.4 + 0.2 * years : 0.25 + 0.0375 * years);
const TREE_BAND = 60; // the last metres of that, where full and simple trees dissolve into each other
// Screen-door fade between the two tree levels: each pixel shows one level or the other, so the
// switch at TREE_NEAR is a gradual dissolve, not a pop. vTreeFade runs from 0 (near) to 1 (far).
const TREE_FADE_UNIFORMS = 'uniform vec2 uNearCenter;\nuniform float uNearR;\nuniform float uNearBand;\nvarying float vTreeFade;\n';
const TREE_FADE_VS = /* glsl */ `
  vTreeFade = 1.0;
  #ifdef USE_INSTANCING
    vTreeFade = smoothstep(uNearR - uNearBand, uNearR, distance(vec2(instanceMatrix[3].x, instanceMatrix[3].z), uNearCenter));
  #endif`;
const treeFadeFs = (far) => /* glsl */ `
  float treeDither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (${far ? 'treeDither >= vTreeFade' : 'treeDither < vTreeFade'}) discard;`;

const ROAD_RANK ={ motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2 };
const KERB = 0.15; // pavement height above the road, metres
const TILES = 8; // roads are drawn in TILES × TILES squares, rebuilt separately after edits
const KERB_C = new THREE.Color(0xd5d1c8), WALK_C = new THREE.Color(0xbdb8ae);
const DRAIN_C = new THREE.Color(0xa8a49b), DRAIN_WATER_C = new THREE.Color(0x3d5a5c);

// Bounds of a line with room for its pavements, cached per line object.
const lineBoxes = new WeakMap();
function lineBox(L) {
  let b = lineBoxes.get(L);
  if (!b) {
    const m = L.width / 2 + 6;
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, z] of L.pts) {
      b[0] = Math.min(b[0], x - m); b[1] = Math.min(b[1], z - m); b[2] = Math.max(b[2], x + m); b[3] = Math.max(b[3], z + m);
    }
    lineBoxes.set(L, b);
  }
  return b;
}
const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

// Surface code for the road shader (see roadMaterial).
function surfaceCode(L) {
  if (L.type !== 'road') return 0;
  if (L.cls === 'footway' || L.cls === 'pedestrian' || L.cls === 'steps') return 4;
  if (!CAR_ROAD.has(L.cls)) return 0;
  if (L.cls === 'service' || L.width < 5.5) return 1;
  return L.oneway ? 3 : 2;
}

const GROUND = {
  grassLow: [0.55, 0.67, 0.39], grassHigh: [0.43, 0.54, 0.32], rock: [0.56, 0.53, 0.49],
  snow: [0.95, 0.96, 0.98], sand: [0.86, 0.8, 0.62], seabedShallow: [0.55, 0.62, 0.55], seabedDeep: [0.25, 0.36, 0.4],
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Priority-flood (Barnes et al. 2014): raises every closed depression to its spill height.
// Terrain tiles contain bogus pits, some over 100 m deep in flat cities. Real basins up to
// `keep` metres deep are left alone; open sea stays because it drains off the map edge.
function fillSinks(elev, N, keep = 3) {
  const filled = Float32Array.from(elev);
  const seen = new Uint8Array(N * N);
  const heap = new Int32Array(N * N);
  let size = 0;
  const less = (a, b) => filled[heap[a]] < filled[heap[b]];
  const swap = (a, b) => { const t = heap[a]; heap[a] = heap[b]; heap[b] = t; };
  const push = (k) => {
    seen[k] = 1;
    let i = size++;
    heap[i] = k;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(i, p)) break;
      swap(i, p);
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    heap[0] = heap[--size];
    let i = 0;
    for (;;) {
      const l = i * 2 + 1, r = l + 1;
      let m = i;
      if (l < size && less(l, m)) m = l;
      if (r < size && less(r, m)) m = r;
      if (m === i) break;
      swap(i, m);
      i = m;
    }
    return top;
  };
  for (let i = 0; i < N; i++) {
    push(i);
    push((N - 1) * N + i);
  }
  for (let j = 1; j < N - 1; j++) {
    push(j * N);
    push(j * N + N - 1);
  }
  while (size) {
    const c = pop();
    const i = c % N, j = (c - i) / N;
    for (const n of [i > 0 ? c - 1 : -1, i < N - 1 ? c + 1 : -1, j > 0 ? c - N : -1, j < N - 1 ? c + N : -1]) {
      if (n < 0 || seen[n]) continue;
      if (filled[n] < filled[c]) filled[n] = filled[c];
      push(n);
    }
  }
  for (let k = 0; k < elev.length; k++) if (filled[k] - elev[k] > keep) elev[k] = filled[k];
}

function trace(ctx, ring) {
  ctx.moveTo(ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]);
  ctx.closePath();
}

function cloneCanvas(c) {
  const o = document.createElement('canvas');
  o.width = c.width;
  o.height = c.height;
  o.getContext('2d').drawImage(c, 0, 0);
  return o;
}

function makeTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// Ray vs axis-aligned box; returns [tEnter, tExit] or null.
function slab(o, d, x0, y0, z0, x1, y1, z1) {
  let tmin = 0, tmax = Infinity;
  const axis = (oa, da, a0, a1) => {
    if (Math.abs(da) < 1e-12) return oa >= a0 && oa <= a1;
    let ta = (a0 - oa) / da, tb = (a1 - oa) / da;
    if (ta > tb) [ta, tb] = [tb, ta];
    if (ta > tmin) tmin = ta;
    if (tb < tmax) tmax = tb;
    return tmin <= tmax;
  };
  if (!axis(o.x, d.x, x0, x1) || !axis(o.y, d.y, y0, y1) || !axis(o.z, d.z, z0, z1)) return null;
  return [tmin, tmax];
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

function paintGeometry(geo, hex) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

// Low-poly tree models, about 8–10 m tall at scale 1.
// Tree shapes. The simple form, for trees beyond the near radius, keeps each kind's outline and
// colours with about a quarter of the triangles: three-sided open trunks, single-level crowns,
// fewer fronds, no fruit.
function treeGeometry(kind, simple = false) {
  const parts = [];
  const add = (geo, hex) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.clearGroups();
    parts.push(paintGeometry(g, hex));
  };
  const trunk = (r0, r1, h, seg) => new THREE.CylinderGeometry(r0, r1, h, simple ? 3 : seg, 1, simple).translate(0, h / 2, 0);
  const ball = (r, detail) => new THREE.IcosahedronGeometry(r, simple ? 0 : detail);
  if (kind === 'conifer') {
    add(trunk(0.3, 0.45, 2.6, 5), 0x6b4a30);
    add(new THREE.ConeGeometry(2.6, 7, simple ? 5 : 7, 1, simple).translate(0, 6, 0), 0x2f6a3a);
  } else if (kind === 'palm') {
    add(trunk(0.22, 0.32, 9, 6), 0x8a6d4b);
    // Drooping fronds radiating from the crown, plus a coconut cluster.
    const fronds = simple ? 4 : 7;
    for (let k = 0; k < fronds; k++) {
      add(new THREE.BoxGeometry(simple ? 1.3 : 0.9, 0.08, 4.4).translate(0, 0, 2.2).rotateX(0.45)
        .rotateY((k * 2 * Math.PI) / fronds).translate(0, 9, 0), 0x4b8a36);
    }
    if (!simple) add(new THREE.IcosahedronGeometry(0.55, 0).translate(0, 8.7, 0), 0x6b5a2a);
  } else if (kind === 'shrub') {
    // A garden shrub, about 1.5 m: a squat crown on a stub.
    add(trunk(0.08, 0.12, 0.4, 5), 0x5e4630);
    add(ball(0.9, 1).scale(1, 0.75, 1).translate(0, 0.95, 0), 0x4e8a3a);
  } else if (kind === 'fruit') {
    // Orchard tree: low rounded crown with fruit showing.
    add(trunk(0.25, 0.38, 2.2, 5), 0x6b4a30);
    add(ball(2.6, 1).scale(1, 0.8, 1).translate(0, 4, 0), 0x3f7f35);
    for (let k = 0; k < (simple ? 0 : 6); k++) {
      const a = k * 1.05;
      add(new THREE.IcosahedronGeometry(0.28, 0).translate(Math.cos(a) * 2.2, 3.3 + (k % 3) * 0.5, Math.sin(a) * 2.2), 0xe08a2a);
    }
  } else if (kind === 'flowering') {
    // Flowering shade tree (angsana, yellow flame, cherry): green crown capped with blossom.
    add(trunk(0.35, 0.55, 3.2, 6), 0x5e4630);
    add(ball(1, 1).scale(4.2, 2.2, 4.2).translate(0, 5.2, 0), 0x47823a);
    add(new THREE.IcosahedronGeometry(1, 0).scale(3.4, 1.2, 3.4).translate(0, 6.6, 0), 0xf2c230);
  } else if (kind === 'raintree') {
    // Rain tree (Samanea saman): short trunk under a wide, flat umbrella canopy.
    add(trunk(0.45, 0.7, 4, 6), 0x5e4630);
    add(ball(1, 1).scale(6.5, 2.3, 6.5).translate(0, 5.6, 0), 0x3d7a32);
    if (!simple) add(new THREE.IcosahedronGeometry(1, 0).scale(3.5, 1.6, 3.5).translate(1.5, 7.2, -1), 0x467f37);
  } else {
    add(trunk(0.3, 0.45, 2.6, 5), 0x6b4a30);
    add(new THREE.IcosahedronGeometry(3, 0).translate(0, 5.2, 0), 0x4f8a3c);
  }
  return mergeGeometries(parts);
}

// Share of each species by climate band and setting ('street' = OSM tree nodes, 'park' also
// covers player planting). Tropical highlands lose their palms and rain trees.
function treeMix(lat, elevation, source) {
  const a = Math.abs(lat);
  let mix;
  if (a < 23.5) {
    mix = source === 'forest' ? { broadleaf: 0.55, raintree: 0.35, palm: 0.1 }
      : source === 'scrub' ? { broadleaf: 0.6, palm: 0.4 }
        : { palm: 0.4, raintree: 0.4, broadleaf: 0.2 };
    if (source === 'garden') mix = { fruit: 0.3, palm: 0.3, flowering: 0.2, broadleaf: 0.2 };
    if (elevation > 1800) mix = { broadleaf: 0.5, conifer: 0.5 };
  } else if (a < 35) {
    mix = source === 'forest' ? { broadleaf: 0.6, conifer: 0.35, palm: 0.05 } : { broadleaf: 0.5, palm: 0.25, conifer: 0.25 };
  } else if (a < 55) {
    mix = source === 'garden' ? { broadleaf: 0.45, fruit: 0.25, conifer: 0.3 } : { broadleaf: 0.55, conifer: 0.45 };
  } else {
    mix = { conifer: 0.85, broadleaf: 0.15 };
  }
  return mix;
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

export class World {
  constructor(scene, frame, elev, osm) {
    this.scene = scene;
    this.frame = frame;
    this.osm = osm;
    this.S = frame.size;
    this.h = this.S / 2;
    this.N = Math.round(Math.sqrt(elev.length));
    this.sp = this.S / (this.N - 1);
    this.elev = elev;
    this.exag = 1;
    this.layers = { lines: true };
    this.buildVersion = 0; // bumped whenever a building is added, removed or restored
    this.changes = []; // rectangles where roads or buildings changed, newest last
    this.changeSeq = 0; // count of all changes logged
    this.dirtyRect = 'all'; // area whose roads need rebuilding: [x0, z0, x1, z1], 'all' or null
    this.linesVersion = 0;
    this.rand = mulberry32((Math.round(frame.lat * 1e4) * 73856093) ^ Math.round(frame.lon * 1e4));
    this.group = new THREE.Group();
    scene.add(this.group);

    fillSinks(elev, this.N);
    this.flattenUnderBuildings();
    this.applyCoast();
    this.carveWater();
    let lo = Infinity, hi = -Infinity;
    for (const v of elev) { if (v < lo) lo = v; if (v > hi) hi = v; }
    this.minElev = lo;
    this.maxElev = hi;
    this.hiElev = hi;
    this.elev0 = elev.slice(); // terrain as loaded; plans store their edits relative to it
    // The block's floor sits a little below the lowest point; y = 0 there.
    this.floor = lo - Math.max(15, (hi - lo) * 0.08);
    this.base = this.floor;
    this.hasSea = lo < -1;
    this.waterLevel = this.hasSea ? 0 : this.floor;

    this.buildTerrain();
    this.paintGround();
    this.buildWater();
    this.buildBuildings();
    this.buildLines();
    this.buildTrees();
    this.updateFlood();
    // The city as loaded, so plans can store player edits as differences from it.
    this.osmCount = this.buildings.length;
    this.treeCount0 = this.treeCount;
    this.lines0 = this.osm.lines;
    this.roadCuts = []; // bulldozer circles applied to the roads, in order
    this.dress = new Dressing(this);
    this.group.add(this.dress.group, this.dress.shrubGroup);
    this.dress.rebuild(this.surfaceMask);
    this.dressLines = this.osm.lines.filter((L) => L.type === 'barrier' || L.covered);
  }

  // ---------- height queries ----------

  heightAt(x, z) {
    const { N, sp, h, elev } = this;
    const fx = Math.min(Math.max((x + h) / sp, 0), N - 1.0001);
    const fz = Math.min(Math.max((z + h) / sp, 0), N - 1.0001);
    const i = Math.floor(fx), j = Math.floor(fz);
    const tx = fx - i, tz = fz - j, k = j * N + i;
    return (elev[k] * (1 - tx) + elev[k + 1] * tx) * (1 - tz) + (elev[k + N] * (1 - tx) + elev[k + N + 1] * tx) * tz;
  }

  yOf(metres) {
    return (metres - this.base) * this.exag;
  }

  yAt(x, z) {
    return this.yOf(this.heightAt(x, z));
  }

  // Height of the drawn terrain surface: the mesh splits each grid cell into two triangles, which
  // differs from the smooth bilinear yAt by up to tens of centimetres on slopes. Ground markings
  // use this so they neither float nor sink.
  surfaceAt(x, z) {
    const { N, sp, h, elev } = this;
    const fx = Math.min(Math.max((x + h) / sp, 0), N - 1.0001);
    const fz = Math.min(Math.max((z + h) / sp, 0), N - 1.0001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, k = j * N + i;
    const a = elev[k], d = elev[k + 1], b = elev[k + N], c = elev[k + N + 1];
    return this.yOf(tx + tz <= 1 ? a + (d - a) * tx + (b - a) * tz : c + (b - c) * (1 - tx) + (d - c) * (1 - tz));
  }

  footprintBase(ring) {
    let m = Infinity;
    for (const [x, z] of ring) m = Math.min(m, this.heightAt(x, z));
    // On a mapped coast, buildings over water (stilt houses, piers) stand at the waterline.
    return this.seaCells ? Math.max(m, 0.4) : m;
  }

  // Elevation tiles partly come from surface models, so large buildings show up as hills under
  // themselves. Cells under (and just around) taller footprints are re-estimated from the
  // surrounding ground by relaxing them toward their neighbours' average (a Laplace fill).
  flattenUnderBuildings() {
    const { N, sp, h, elev } = this;
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(1 / sp, 0, 0, 1 / sp, h / sp + 0.5, h / sp + 0.5);
    ctx.lineWidth = sp * 3; // about 1.5 cells of margin around each footprint
    ctx.lineJoin = 'round';
    let any = false;
    for (const b of this.osm.buildings) {
      if (b.height < 10) continue;
      ctx.beginPath();
      trace(ctx, b.ring);
      ctx.fill();
      ctx.stroke();
      any = true;
    }
    if (!any) return;
    const data = ctx.getImageData(0, 0, N, N).data;
    const cells = [];
    for (let j = 1; j < N - 1; j++) {
      for (let i = 1; i < N - 1; i++) if (data[(j * N + i) * 4 + 3] > 40) cells.push(j * N + i);
    }
    for (let it = 0; it < 300; it++) {
      for (const k of cells) elev[k] = (elev[k - 1] + elev[k + 1] + elev[k - N] + elev[k + N]) / 4;
    }
  }

  // OSM coastlines (land on the left of their direction, sea on the right) become a sea mask on
  // the height grid: sea cells sink below 0 m and deepen offshore, land cells stay above the
  // waterline. Elevation tiles alone are unreliable here: many coasts read as flat 0 m.
  applyCoast() {
    const lines = this.osm.coast ?? [];
    if (!lines.length) return;
    const { N, sp, h, elev } = this;
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(1 / sp, 0, 0, 1 / sp, h / sp + 0.5, h / sp + 0.5);
    ctx.lineWidth = sp * 1.6;
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const pts of lines) {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (const p of pts) ctx.lineTo(p[0], p[1]);
      ctx.stroke();
    }
    const data = ctx.getImageData(0, 0, N, N).data;
    // Label the regions the coastline splits the square into (-1 = coastline itself).
    const region = new Int32Array(N * N);
    for (let k = 0; k < region.length; k++) if (data[k * 4 + 3] > 0) region[k] = -1;
    const queue = new Int32Array(N * N);
    const neighbours = (k) => {
      const i = k % N;
      return [i > 0 ? k - 1 : -1, i < N - 1 ? k + 1 : -1, k >= N ? k - N : -1, k + N < N * N ? k + N : -1];
    };
    let regions = 0;
    for (let s = 0; s < region.length; s++) {
      if (region[s]) continue;
      regions++;
      let head = 0, tail = 0;
      queue[tail++] = s;
      region[s] = regions;
      while (head < tail) {
        for (const n of neighbours(queue[head++])) {
          if (n >= 0 && !region[n]) { region[n] = regions; queue[tail++] = n; }
        }
      }
    }

    // Each coastline segment votes: the cell just to its right is sea, just to its left is land.
    // Jetties and narrow inlets put a few samples on the wrong side, so regions go by majority.
    const toCell = (x, z) => {
      const i = Math.round((x + h) / sp), j = Math.round((z + h) / sp);
      return i < 0 || j < 0 || i >= N || j >= N ? -1 : j * N + i;
    };
    const votes = new Float32Array(regions + 1); // positive = sea
    for (const pts of lines) {
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1], b = pts[k];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-6) continue;
        const rx = -(b[1] - a[1]) / len, rz = (b[0] - a[0]) / len; // right-hand side, x east / z south
        for (const t of [0.25, 0.5, 0.75]) {
          const mx = a[0] + (b[0] - a[0]) * t, mz = a[1] + (b[1] - a[1]) * t, off = sp * 2.2;
          const s = toCell(mx + rx * off, mz + rz * off), l = toCell(mx - rx * off, mz - rz * off);
          if (s >= 0 && region[s] > 0) votes[region[s]]++;
          if (l >= 0 && region[l] > 0) votes[region[l]]--;
        }
      }
    }
    const isSea = (k) => region[k] > 0 && votes[region[k]] > 0;

    // Distance offshore, in cells, from a breadth-first sweep starting at the shore.
    const dist = new Int32Array(N * N).fill(-1);
    let head = 0, tail = 0;
    for (let k = 0; k < region.length; k++) {
      if (isSea(k) && neighbours(k).some((n) => n >= 0 && !isSea(n))) { dist[k] = 0; queue[tail++] = k; }
    }
    while (head < tail) {
      const k = queue[head++];
      for (const n of neighbours(k)) {
        if (n >= 0 && dist[n] < 0 && isSea(n)) { dist[n] = dist[k] + 1; queue[tail++] = n; }
      }
    }
    if (!tail) return;
    for (let k = 0; k < region.length; k++) {
      if (isSea(k)) elev[k] = Math.min(elev[k], -1.5 - Math.min(25, dist[k] * sp * 0.03));
      else if (elev[k] < 0.4) elev[k] = 0.4;
    }
    this.seaCells = tail;
  }

  // ---------- water carving ----------

  // Lakes and river areas get a flat surface; the terrain inside is pushed below it so it shows.
  carveWater() {
    const { N, sp, h } = this;
    this.waterBodies = [];
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    for (const a of this.osm.areas) {
      if (a.kind !== 'water') continue;
      const outers = a.outers.map((r) => clipRing(r, h)).filter((r) => r.length >= 3);
      if (!outers.length) continue;
      const inners = a.inners.map((r) => clipRing(r, h)).filter((r) => r.length >= 3);

      const samples = [];
      for (const r of outers) {
        for (let i = 0; i < r.length; i++) {
          const p = r[i], q = r[(i + 1) % r.length];
          const steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / sp));
          for (let s = 0; s < steps; s++) {
            const t = s / steps;
            samples.push(this.heightAt(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t));
          }
        }
      }
      samples.sort((x, y) => x - y);
      const surface = samples[Math.floor(samples.length * 0.25)];

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, N, N);
      ctx.setTransform(1 / sp, 0, 0, 1 / sp, h / sp + 0.5, h / sp + 0.5);
      ctx.beginPath();
      for (const r of outers) trace(ctx, r);
      for (const r of inners) trace(ctx, r);
      ctx.fill('evenodd');
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const r of outers) for (const [x, z] of r) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
      const i0 = Math.max(0, Math.floor((x0 + h) / sp) - 1), i1 = Math.min(N - 1, Math.ceil((x1 + h) / sp) + 1);
      const j0 = Math.max(0, Math.floor((z0 + h) / sp) - 1), j1 = Math.min(N - 1, Math.ceil((z1 + h) / sp) + 1);
      const w = i1 - i0 + 1, hh = j1 - j0 + 1;
      const data = ctx.getImageData(i0, j0, w, hh).data;
      for (let jj = 0; jj < hh; jj++) {
        for (let ii = 0; ii < w; ii++) {
          if (data[(jj * w + ii) * 4 + 3] < 100) continue;
          const k = (j0 + jj) * N + i0 + ii;
          this.elev[k] = Math.min(this.elev[k], surface - 1.5);
        }
      }
      this.waterBodies.push({ outers, inners, surface });
    }
  }

  // ---------- terrain ----------

  buildTerrain() {
    const { S, N } = this;
    this.terrainGeo = new THREE.PlaneGeometry(S, S, N - 1, N - 1).rotateX(-Math.PI / 2);
    this.terrainMat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
    groundDetail(this.terrainMat);
    this.terrain = new THREE.Mesh(this.terrainGeo, this.terrainMat);
    this.terrain.receiveShadow = true;
    this.terrain.castShadow = true;
    this.terrain.frustumCulled = false;
    this.group.add(this.terrain);

    // Earth-coloured walls around the edge make the area read as a diorama block.
    const edge = [];
    for (let i = 0; i < N; i++) edge.push(i);
    for (let j = 1; j < N; j++) edge.push(j * N + N - 1);
    for (let i = N - 2; i >= 0; i--) edge.push((N - 1) * N + i);
    for (let j = N - 2; j >= 0; j--) edge.push(j * N);
    this.skirtEdge = edge;
    const M = edge.length;
    const pos = new Float32Array(M * 2 * 3);
    const col = new Float32Array(M * 2 * 3);
    const top = new THREE.Color(0x6d5640), bottom = new THREE.Color(0x3a2e24);
    const idx = [];
    for (let k = 0; k < M; k++) {
      col.set([top.r, top.g, top.b, bottom.r, bottom.g, bottom.b], k * 6);
      if (k < M - 1) {
        const a = k * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.skirtGeo = new THREE.BufferGeometry();
    this.skirtGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.skirtGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.skirtGeo.setIndex(idx);
    const skirt = new THREE.Mesh(this.skirtGeo, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 1, side: THREE.DoubleSide,
    }));
    skirt.frustumCulled = false;
    this.group.add(skirt);
    this.updateTerrain();
  }

  // Refits the terrain mesh to the heights, in full or within [i0, i1, j0, j1] grid cells (a
  // sculpt stroke touches a few hundred of the 66,000 vertices). Normals come straight from the
  // height grid, which matches what computeVertexNormals gives on a regular grid.
  updateTerrain(cells = null) {
    const { elev, N, sp } = this;
    const pos = this.terrainGeo.attributes.position;
    if (!this.terrainGeo.attributes.normal) this.terrainGeo.computeVertexNormals();
    const nor = this.terrainGeo.attributes.normal;
    const [i0, i1, j0, j1] = cells
      ? [Math.max(0, cells[0] - 1), Math.min(N - 1, cells[1] + 1), Math.max(0, cells[2] - 1), Math.min(N - 1, cells[3] + 1)]
      : [0, N - 1, 0, N - 1];
    const p = pos.array, nr = nor.array, e = this.exag;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) p[(j * N + i) * 3 + 1] = this.yOf(elev[j * N + i]);
    }
    for (let j = j0; j <= j1; j++) {
      const ju = Math.max(0, j - 1), jd = Math.min(N - 1, j + 1);
      for (let i = i0; i <= i1; i++) {
        const il = Math.max(0, i - 1), ir = Math.min(N - 1, i + 1);
        const gx = (elev[j * N + ir] - elev[j * N + il]) * e / ((ir - il) * sp);
        const gz = (elev[jd * N + i] - elev[ju * N + i]) * e / ((jd - ju) * sp);
        const inv = 1 / Math.sqrt(gx * gx + 1 + gz * gz), k = (j * N + i) * 3;
        nr[k] = -gx * inv; nr[k + 1] = inv; nr[k + 2] = -gz * inv;
      }
    }
    pos.clearUpdateRanges();
    nor.clearUpdateRanges();
    pos.addUpdateRange(j0 * N * 3, (j1 - j0 + 1) * N * 3);
    nor.addUpdateRange(j0 * N * 3, (j1 - j0 + 1) * N * 3);
    pos.needsUpdate = nor.needsUpdate = true;
    this.terrainGeo.boundingSphere = null;

    if (cells && i0 > 0 && j0 > 0 && i1 < N - 1 && j1 < N - 1) return;
    const sk = this.skirtGeo.attributes.position;
    this.skirtEdge.forEach((g, k) => {
      sk.setXYZ(k * 2, pos.getX(g), pos.getY(g), pos.getZ(g));
      sk.setXYZ(k * 2 + 1, pos.getX(g), 0, pos.getZ(g));
    });
    sk.needsUpdate = true;
    this.skirtGeo.computeVertexNormals();
  }

  // Grid cells whose height differs from `target`, as [i0, i1, j0, j1], or null.
  diffCells(target) {
    const { N, elev } = this;
    let i0 = N, i1 = -1, j0 = N, j1 = -1;
    for (let k = 0; k < elev.length; k++) {
      if (elev[k] === target[k]) continue;
      const i = k % N, j = (k - i) / N;
      if (i < i0) i0 = i;
      if (i > i1) i1 = i;
      if (j < j0) j0 = j;
      if (j > j1) j1 = j;
    }
    return i1 < 0 ? null : [i0, i1, j0, j1];
  }

  // Marks roads (and what stands on the ground) in a rectangle, in metres, for rebuilding.
  markDirty(x0, z0, x1, z1) {
    const r = this.dirtyRect;
    if (r === 'all') return;
    this.dirtyRect = r ? [Math.min(r[0], x0), Math.min(r[1], z0), Math.max(r[2], x1), Math.max(r[3], z1)] : [x0, z0, x1, z1];
  }

  // Logs where roads or buildings changed ('all' when unknown), for the rasters kept from them.
  logChange(rect) {
    this.changes.push(rect);
    this.changeSeq++;
    if (this.changes.length > 256) this.changes.shift();
  }

  // Union of the changes logged after `seq`: a rectangle, 'all', or null when none.
  changesSince(seq) {
    const n = this.changeSeq - seq;
    if (n <= 0) return null;
    if (n > this.changes.length) return 'all';
    let r = null;
    for (const c of this.changes.slice(-n)) {
      if (c === 'all') return 'all';
      r = r ? [Math.min(r[0], c[0]), Math.min(r[1], c[1]), Math.max(r[2], c[2]), Math.max(r[3], c[3])] : c.slice();
    }
    return r;
  }

  markCells([i0, i1, j0, j1]) {
    const { sp, h } = this;
    this.markDirty(-h + (i0 - 1) * sp, -h + (j0 - 1) * sp, -h + (i1 + 1) * sp, -h + (j1 + 1) * sp);
  }

  paintGround() {
    const { S, h, sp } = this;
    const B = 512;
    const base = document.createElement('canvas');
    base.width = base.height = B;
    const bctx = base.getContext('2d');
    const img = bctx.createImageData(B, B);
    const d = img.data;
    const snowLine = 5000 - 45 * Math.abs(this.frame.lat);
    const lo = Math.max(this.minElev, 0);
    const range = Math.max(1, this.maxElev - lo);
    for (let py = 0; py < B; py++) {
      for (let px = 0; px < B; px++) {
        const x = -h + (px + 0.5) * S / B, z = -h + (py + 0.5) * S / B;
        const e = this.heightAt(x, z);
        const gx = this.heightAt(x + sp, z) - this.heightAt(x - sp, z);
        const gz = this.heightAt(x, z + sp) - this.heightAt(x, z - sp);
        const slope = Math.hypot(gx, gz) / (2 * sp);
        let c;
        if (this.hasSea && e < 0) c = mix(GROUND.seabedShallow, GROUND.seabedDeep, clamp01(-e / 25));
        else if (this.hasSea && e < 2) c = GROUND.sand;
        else {
          c = mix(GROUND.grassLow, GROUND.grassHigh, clamp01((e - lo) / range));
          c = mix(c, GROUND.rock, smooth(0.5, 1.1, slope));
          if (e > snowLine) c = mix(c, GROUND.snow, smooth(snowLine, snowLine + 250, e) * (1 - smooth(1, 1.6, slope)));
        }
        const n = (this.rand() - 0.5) * 0.04;
        const o = (py * B + px) * 4;
        d[o] = 255 * clamp01(c[0] + n);
        d[o + 1] = 255 * clamp01(c[1] + n);
        d[o + 2] = 255 * clamp01(c[2] + n);
        d[o + 3] = 255;
      }
    }
    bctx.putImageData(img, 0, 0);

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = TEX;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(base, 0, 0, TEX, TEX);
    ctx.setTransform(TEX / S, 0, 0, TEX / S, TEX / 2, TEX / 2);
    const areas = this.osm.areas
      .filter((a) => AREA_STYLE[a.kind])
      .sort((a, b) => AREA_STYLE[a.kind][1] - AREA_STYLE[b.kind][1]);
    for (const a of areas) {
      ctx.globalAlpha = a.kind === 'water' ? 1 : 0.85;
      ctx.fillStyle = AREA_STYLE[a.kind][0];
      ctx.beginPath();
      for (const r of a.outers) trace(ctx, r);
      for (const r of a.inners) trace(ctx, r);
      ctx.fill('evenodd');
    }
    ctx.globalAlpha = 1;
    // Surface classes (grass, paving, asphalt, plain) for the terrain shader, kept in the alpha.
    const cls = document.createElement('canvas');
    cls.width = cls.height = TEX;
    const cctx = cls.getContext('2d', { willReadFrequently: true });
    cctx.fillStyle = `rgb(${SURFACE.natural},${SURFACE.natural},${SURFACE.natural})`;
    cctx.fillRect(0, 0, TEX, TEX);
    cctx.setTransform(TEX / S, 0, 0, TEX / S, TEX / 2, TEX / 2);
    paintSurroundings(ctx, cctx, this);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    applySurfaceClasses(canvas, cls);

    // Ground layers (map, satellite) are kept with pristine copies so planning cells can be
    // painted and later restored; the terrain shows a composite of the layer plus any overlay.
    this.groundCanvas = { map: canvas };
    this.groundOrig = { map: cloneCanvas(canvas) };
    this.groundPaint = new Map();
    this.covers = new Map(); // yard cover cells, 'ix,iz' -> index into COVERS
    this.groundMode = 'map';
    this.overlay = null;
    this.compCanvas = document.createElement('canvas');
    this.compCanvas.width = this.compCanvas.height = TEX;
    this.groundTex = makeTexture(this.compCanvas);
    this.terrainMat.map = this.groundTex;
    this.terrainMat.needsUpdate = true;
    this.refreshGround();
  }

  refreshGround() {
    this.groundVersion = (this.groundVersion ?? 0) + 1; // close-up grass rebuilds when this changes
    const ctx = this.compCanvas.getContext('2d');
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, TEX, TEX);
    ctx.drawImage(this.groundCanvas[this.groundMode] ?? this.groundCanvas.map, 0, 0, TEX, TEX);
    if (this.overlay) {
      ctx.globalAlpha = 0.75;
      ctx.drawImage(this.overlay, 0, 0, TEX, TEX);
      ctx.globalAlpha = 1;
    }
    this.groundTex.needsUpdate = true;
  }

  setSatellite(canvas) {
    this.groundCanvas.satellite = canvas;
    this.groundOrig.satellite = cloneCanvas(canvas);
    for (const p of this.groundPaint.values()) this.applyPaint('satellite', p.rect, p.color);
    if (this.groundMode === 'satellite') this.refreshGround();
  }

  setGroundMode(mode) {
    this.groundMode = this.groundCanvas[mode] ? mode : 'map';
    // Photos are darker than the painted map once lit and tone mapped.
    this.terrainMat.color.setScalar(this.groundMode === 'satellite' ? 1.5 : 1);
    this.refreshGround();
  }

  setOverlay(canvas) {
    this.overlay = canvas;
    this.refreshGround();
  }

  // Paints (or with color = null, restores) a ground rectangle on every ground layer.
  // Batch callers pass refresh = false and call refreshGround() once at the end.
  paintCell(key, rect, color, refresh = true) {
    if (color) this.groundPaint.set(key, { rect, color });
    else this.groundPaint.delete(key);
    for (const mode of Object.keys(this.groundCanvas)) this.applyPaint(mode, rect, color);
    if (refresh) this.refreshGround();
  }

  applyPaint(mode, [x0, z0, x1, z1], color) {
    const k = TEX / this.S;
    const sx = (x0 + this.h) * k, sy = (z0 + this.h) * k, sw = (x1 - x0) * k, sh = (z1 - z0) * k;
    const ctx = this.groundCanvas[mode].getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (color) {
      ctx.fillStyle = color;
      ctx.fillRect(sx, sy, sw, sh);
    } else {
      ctx.clearRect(sx, sy, sw, sh);
      ctx.drawImage(this.groundOrig[mode], sx, sy, sw, sh, sx, sy, sw, sh);
    }
  }

  // ---------- water ----------

  buildWater() {
    // Smooth, sky-reflecting surface with a drifting ripple normal map (UVs are in metres).
    this.waterNormals = WATER_NORMALS;
    this.waterMat = new THREE.MeshStandardMaterial({
      color: 0x1d4f6c, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.9,
      normalMap: this.waterNormals, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.4,
    });
    this.waterTime = { value: 0 };
    this.shoreTex = this.shoreField();
    this.waterMat.onBeforeCompile = waterShader(this, true);
    this.waterMat.customProgramCacheKey = () => 'water-shore';
    for (const wb of this.waterBodies) {
      const shapes = wb.outers.map((r) => {
        const s = new THREE.Shape(r.map(([x, z]) => new THREE.Vector2(x, -z)));
        s.holes = wb.inners
          .filter((q) => pointInRing(q[0], r))
          .map((q) => new THREE.Path(q.map(([x, z]) => new THREE.Vector2(x, -z))));
        return s;
      });
      wb.mesh = new THREE.Mesh(new THREE.ShapeGeometry(shapes).rotateX(-Math.PI / 2), this.waterMat);
      wb.mesh.position.y = this.yOf(wb.surface) + 0.05;
      wb.mesh.receiveShadow = true;
      this.group.add(wb.mesh);
    }
    // Sea / flood volume: a box from the floor up to the water level.
    const seaMat = this.waterMat.clone();
    seaMat.opacity = 0.8;
    // A flood or the sea has no mapped shore, so it gets the ripples but no foam.
    seaMat.onBeforeCompile = waterShader(this, false);
    seaMat.customProgramCacheKey = () => 'water-open';
    const seaGeo = new THREE.BoxGeometry(this.S - 0.5, 1, this.S - 0.5).translate(0, 0.5, 0);
    const sp = seaGeo.attributes.position, uv = seaGeo.attributes.uv;
    for (let i = 0; i < sp.count; i++) uv.setXY(i, sp.getX(i), -sp.getZ(i) + sp.getY(i) * 7);
    this.sea = new THREE.Mesh(seaGeo, seaMat);
    this.sea.receiveShadow = true;
    this.group.add(this.sea);
    this.setWaterLevel(this.waterLevel);
  }

  // Distance from each point of the mapped water to its nearest shore, as a texture over the whole
  // block (0..20 m in 0..1), for shallow colour and foam along the banks. Two-pass chamfer
  // distance on a raster of the water areas.
  shoreField() {
    const S = this.S, R = S > 2500 ? 2048 : 1024, ps = S / R;
    const c = document.createElement('canvas');
    c.width = c.height = R;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(1 / ps, 0, 0, 1 / ps, R / 2, R / 2);
    ctx.fillStyle = '#fff';
    for (const wb of this.waterBodies) {
      ctx.beginPath();
      for (const r of [...wb.outers, ...wb.inners]) {
        r.forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
    const img = ctx.getImageData(0, 0, R, R).data;
    const d = new Float32Array(R * R);
    for (let i = 0; i < R * R; i++) d[i] = img[i * 4 + 3] > 127 ? 1e9 : 0;
    const D = Math.SQRT2;
    for (let j = 0; j < R; j++) {
      for (let i = 0; i < R; i++) {
        const k = j * R + i;
        if (!d[k]) continue;
        if (i > 0) d[k] = Math.min(d[k], d[k - 1] + 1);
        if (j > 0) {
          d[k] = Math.min(d[k], d[k - R] + 1);
          if (i > 0) d[k] = Math.min(d[k], d[k - R - 1] + D);
          if (i < R - 1) d[k] = Math.min(d[k], d[k - R + 1] + D);
        }
      }
    }
    for (let j = R - 1; j >= 0; j--) {
      for (let i = R - 1; i >= 0; i--) {
        const k = j * R + i;
        if (!d[k]) continue;
        if (i < R - 1) d[k] = Math.min(d[k], d[k + 1] + 1);
        if (j < R - 1) {
          d[k] = Math.min(d[k], d[k + R] + 1);
          if (i < R - 1) d[k] = Math.min(d[k], d[k + R + 1] + D);
          if (i > 0) d[k] = Math.min(d[k], d[k + R - 1] + D);
        }
      }
    }
    const out = new Uint8Array(R * R);
    for (let k = 0; k < R * R; k++) out[k] = Math.min(255, Math.round((d[k] * ps / 20) * 255));
    const tex = new THREE.DataTexture(out, R, R, THREE.RedFormat, THREE.UnsignedByteType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  setWaterLevel(metres) {
    this.waterLevel = metres;
    const y = this.yOf(metres);
    this.sea.visible = y > 0.05;
    this.sea.scale.y = Math.max(y, 0.01);
    this.updateFlood();
  }

  // ---------- buildings ----------

  buildBuildings() {
    const em = new Emitter();
    const wallC = new THREE.Color(), roofC = new THREE.Color();
    // Shops in built-up streets get a five-foot way and signboards on their street sides.
    const nearestRoad = roadIndex(this.osm.lines), urban = builtUp(this);
    this.buildings = [];
    for (const s of this.osm.buildings) {
      const baseM = this.footprintBase(s.ring);
      const y0 = this.yOf(baseM);
      const [wallHex, roofHex] = BUILDING_STYLE[s.cat];
      const tint = 0.9 + (s.id % 97) / 97 * 0.2;
      const start = em.count;
      em.maxY = y0;
      // An outline with building:part children is drawn as its parts.
      for (const solid of s.parts?.length ? s.parts : [s]) {
        const wall = parseColour(solid.colour) ?? wallC.setHex(wallHex).multiplyScalar(tint).clone();
        const pitched = solid.roof.shape !== 'flat';
        const roof = parseColour(solid.roof.colour)
          ?? (pitched ? roofC.set(PITCHED_ROOFS[s.id % PITCHED_ROOFS.length]) : roofC.setHex(roofHex)).clone().multiplyScalar(tint);
        emitSolid(em, solid, y0, wall, roof, facadeStyle(s.cat, solid.height));
      }
      if (s.cat === 'com' && !s.parts?.length && s.area < 6000 && urban(s.cx, s.cz)) emitShopfront(em, s.ring, y0, s.height, nearestRoad, s.id);
      const b = {
        ring: s.ring, area: s.area, height: Math.max(em.maxY - y0, 1), cat: s.cat, cx: s.cx, cz: s.cz,
        gfa: s.parts?.length ? partsFloorArea(s.parts) : solidFloorArea(s),
        base: baseM, y: y0, y0, start, count: em.count - start, alive: true, flooded: false,
      };
      this.setBounds(b);
      this.buildings.push(b);
    }
    const pos = new Float32Array(em.pos), col = new Float32Array(em.col);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(em.nor), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('facade', new THREE.BufferAttribute(new Float32Array(em.fac), 3));
    this.bPos = pos;
    this.bPos0 = pos.slice(); // original shapes, for restoring bulldozed buildings
    this.bCol = col;
    this.bBaseCol = col.slice();
    this.buildingMesh = new THREE.Mesh(geo, facadeMaterial({ vertexColors: true, roughness: 0.85 }));
    this.buildingMesh.castShadow = true;
    this.buildingMesh.receiveShadow = true;
    this.buildingMesh.frustumCulled = false;
    this.group.add(this.buildingMesh);
    this.userGroup = new THREE.Group();
    this.group.add(this.userGroup);
  }

  setBounds(b) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of b.ring) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    Object.assign(b, { minX: x0, maxX: x1, minZ: z0, maxZ: z1, rad: Math.hypot(x1 - x0, z1 - z0) / 2 });
  }

  boxRing(x, z, w, d, rot) {
    const c = Math.cos(rot), s = Math.sin(rot);
    const ring = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]
      .map(([px, pz]) => [x + px * c + pz * s, z - px * s + pz * c]);
    if (ringArea(ring) < 0) ring.reverse();
    return ring;
  }

  // A player building; refused (false) where it would overlap a building, road or water.
  addBuilding(x, z, type, rot) {
    const t = BUILD_TYPES[type];
    return !!this.placeBlock({ x, z, w: t.w, d: t.d, h: t.h, cat: t.cat, color: t.color, rot });
  }

  // A box building from a spec ({ x, z, w, d, h, cat, color, rot }) where it fits; the new
  // building, or null.
  placeBlock(spec) {
    if (!this.canPlace(this.boxRing(spec.x, spec.z, spec.w, spec.d, spec.rot ?? 0))) return null;
    return this.addBlock(spec);
  }

  // A box building placed by the player or the planning grid. Returns null if it would leave the area.
  addBlock({ x, z, w, d, h, cat, color, rot = 0, tile = false }) {
    const ring = this.boxRing(x, z, w, d, rot);
    if (ring.some(([px, pz]) => Math.abs(px) > this.h || Math.abs(pz) > this.h)) return null;
    const base = this.footprintBase(ring);
    const col = new THREE.Color(color);
    const mesh = new THREE.Mesh(
      addBoxFacade(new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), cat === 'transit' ? 0 : facadeStyle(cat, h)),
      facadeMaterial({ color: col, roughness: 0.8 }),
    );
    mesh.position.set(x, this.yOf(base), z);
    mesh.rotation.y = rot;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.userGroup.add(mesh);
    const b = {
      ring, area: w * d, height: h, cat, cx: x, cz: z, tile,
      base, y: mesh.position.y, alive: true, flooded: false, mesh, color: col,
      spec: { x, z, w, d, h, cat, color: col.getHex(), rot }, // enough to rebuild it from a plan
    };
    this.setBounds(b);
    this.buildings.push(b);
    this.buildVersion++;
    this.logChange([b.minX, b.minZ, b.maxX, b.maxZ]);
    this.updateFlood();
    return b;
  }

  restoreBuilding(b) {
    if (b.alive) return;
    this.shrubsDirty = true;
    this.buildVersion++;
    this.logChange([b.minX, b.minZ, b.maxX, b.maxZ]);
    if (b.mesh) {
      b.alive = true;
      this.userGroup.add(b.mesh);
      this.rebase(b);
      return;
    }
    b.alive = true;
    b.base = this.footprintBase(b.ring);
    b.y = this.yOf(b.base);
    const dy = b.y - b.y0, p = this.bPos, p0 = this.bPos0;
    for (let k = b.start * 3; k < (b.start + b.count) * 3; k += 3) {
      p[k] = p0[k];
      p[k + 1] = p0[k + 1] + dy;
      p[k + 2] = p0[k + 2];
    }
    this.bPosDirty = true;
  }

  rebase(b) {
    const base = this.footprintBase(b.ring);
    const y = this.yOf(base);
    const dy = y - b.y;
    b.base = base;
    if (Math.abs(dy) < 1e-4) return;
    b.y = y;
    if (b.mesh) {
      b.mesh.position.y = y;
      return;
    }
    const p = this.bPos;
    for (let k = b.start; k < b.start + b.count; k++) p[k * 3 + 1] += dy;
    this.bPosDirty = true;
  }

  flushBuildings() {
    if (!this.bPosDirty) return;
    this.buildingMesh.geometry.attributes.position.needsUpdate = true;
    this.bPosDirty = false;
  }

  removeBuilding(b) {
    b.alive = false;
    this.shrubsDirty = true;
    this.buildVersion++;
    this.logChange([b.minX, b.minZ, b.maxX, b.maxZ]);
    if (b.mesh) {
      this.userGroup.remove(b.mesh); // kept, not disposed, so undo can bring it back
      return;
    }
    // Collapse the building's triangles to a point so they no longer draw.
    const p = this.bPos;
    for (let k = b.start; k < b.start + b.count; k++) {
      p[k * 3] = b.cx; p[k * 3 + 1] = b.y; p[k * 3 + 2] = b.cz;
    }
    this.bPosDirty = true;
  }

  pickBuilding(ray) {
    const o = ray.origin, d = ray.direction;
    let best = null;
    for (const b of this.buildings) {
      if (!b.alive) continue;
      const span = slab(o, d, b.minX, b.y, b.minZ, b.maxX, b.y + b.height, b.maxZ);
      if (!span || (best && span[0] > best.distance)) continue;
      for (let s = 0; s <= 12; s++) {
        const t = span[0] + (span[1] - span[0]) * s / 12;
        const x = o.x + d.x * t, z = o.z + d.z * t;
        if (pointInRing([x, z], b.ring)) {
          if (!best || t < best.distance) best = { distance: t, point: new THREE.Vector3(x, o.y + d.y * t, z), building: b };
          break;
        }
      }
    }
    return best;
  }

  updateFlood() {
    if (!this.buildings) return;
    const lvl = this.waterLevel;
    let changed = false;
    for (const b of this.buildings) {
      const f = b.alive && b.base < lvl - 0.05;
      if (f === b.flooded) continue;
      b.flooded = f;
      if (b.mesh) {
        b.mesh.material.color.copy(b.color);
        if (f) b.mesh.material.color.lerp(FLOOD, 0.55);
        continue;
      }
      changed = true;
      const c = this.bCol, base = this.bBaseCol;
      for (let k = b.start * 3; k < (b.start + b.count) * 3; k += 3) {
        for (let ch = 0; ch < 3; ch++) {
          const fc = ch === 0 ? FLOOD.r : ch === 1 ? FLOOD.g : FLOOD.b;
          c[k + ch] = f ? base[k + ch] * 0.45 + fc * 0.55 : base[k + ch];
        }
      }
    }
    if (changed) this.buildingMesh.geometry.attributes.color.needsUpdate = true;
  }

  // ---------- roads, rails, waterways ----------

  lineStyle(L) {
    if (L.type === 'waterway') return { hex: 0x3f7fa8, lift: 0.25 };
    if (L.type === 'rail') return { hex: 0x5c534c, lift: 0.9 };
    return { hex: ROAD_COLOR[L.cls] ?? 0x74777c, lift: 0.45 + (ROAD_RANK[L.cls] ?? 1) * 0.06 };
  }

  // Streetlight poles and heads; heads glow with the night uniform.
  ensureLamps() {
    if (this.lampPoles) return;
    const pole = mergeGeometries([
      new THREE.CylinderGeometry(0.1, 0.15, 8, 5).translate(0, 4, 0).toNonIndexed(),
      new THREE.BoxGeometry(1.7, 0.1, 0.1).translate(0.85, 7.95, 0).toNonIndexed(),
    ].map((g) => { g.clearGroups(); return g; }));
    this.lampPoles = new THREE.InstancedMesh(pole, new THREE.MeshStandardMaterial({ color: 0x4a4d52, roughness: 0.6, metalness: 0.4 }), MAX_LAMPS);
    this.lampHeadMat = new THREE.MeshStandardMaterial({ color: 0x2e2e2e, emissive: 0xffc98a, emissiveIntensity: 0 });
    this.lampHeads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.75, 0.18, 0.4).translate(1.6, 7.85, 0), this.lampHeadMat, MAX_LAMPS);
    for (const m of [this.lampPoles, this.lampHeads]) {
      m.frustumCulled = false;
      m.count = 0;
      this.group.add(m);
    }
  }

  setNight(v) {
    if (this.lampHeadMat) this.lampHeadMat.emissiveIntensity = 7 * v;
  }

  // Roads, rails and waterways, drawn in tiles so an edit rebuilds only the tiles it touches: those
  // in the dirty rectangle and those whose set of lines changed (the bulldozer splits lines). A
  // line belongs to the tile of its first point.
  buildLines() {
    this.lineMat ??= roadMaterial();
    this.ensureLamps();
    if (!this.lines) {
      this.lines = new THREE.Group();
      this.lines.visible = this.layers.lines;
      this.group.add(this.lines);
      this.lineTiles = new Map();
      this.crossOwner = new Map(); // crossing index -> tile that drew it
    }
    // What already covers the ground, so pavements stop at junctions, drains and buildings. It only
    // changes with the roads and buildings, not with heights.
    const mask = this.currentMask();
    const all = this.dirtyRect === 'all' || !this.lineTiles.size;
    const rect = all ? null : this.dirtyRect;

    const T = this.S / TILES, groups = new Map();
    for (const L of this.osm.lines) {
      if (L.type === 'barrier' || L.pts.length < 2) continue;
      const i = Math.min(TILES - 1, Math.max(0, Math.floor((L.pts[0][0] + this.h) / T)));
      const j = Math.min(TILES - 1, Math.max(0, Math.floor((L.pts[0][1] + this.h) / T)));
      const k = j * TILES + i;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(L);
    }
    const ctx = { mask, urban: builtUp(this), crossGrid: this.crossingGrid() };
    for (const k of new Set([...groups.keys(), ...this.lineTiles.keys()])) {
      const lines = groups.get(k) ?? [];
      const old = this.lineTiles.get(k);
      const same = old && old.lines.length === lines.length && old.lines.every((L, i) => L === lines[i]);
      if (all || !same || (rect && lines.some((L) => overlaps(lineBox(L), rect)))) this.buildTile(k, lines, ctx);
    }

    this.placeLamps();

    // Fences, walls and covered walkways come from the lines, so a change to those lays out the
    // dressing again; anything else only moves it onto the new ground (and clears bulldozed cars).
    if (this.dress) {
      const own = this.osm.lines.filter((L) => L.type === 'barrier' || L.covered);
      const same = this.dressLines && own.length === this.dressLines.length && own.every((L, i) => L === this.dressLines[i]);
      if (!same) this.dress.rebuild(mask);
      else this.dress.drape(rect);
      this.dressLines = own;
    }
    this.dirtyRect = null;
    this.shrubsDirty = false;
    this.linesDirty = false;
    this.lastLineBuild = performance.now();
  }

  // Notes each vertex's ground and bridge deck heights in metres (deck NaN off bridges) and its
  // fixed lift above them.
  keepHeights(mesh, hm) {
    const a = mesh.geometry.attributes.position.array;
    const h = Float32Array.from(hm), lift = new Float32Array(h.length / 2);
    for (let v = 0; v < lift.length; v++) lift[v] = a[v * 3 + 1] - this.roadBase(h[v * 2], h[v * 2 + 1]);
    mesh.userData.hm = h;
    mesh.userData.lift = lift;
  }

  // A road's height before its lift: the ground, or a bridge deck where that is higher.
  roadBase(ground, deck) {
    const g = this.yOf(ground);
    return Number.isNaN(deck) ? g : Math.max(this.yOf(deck) + 1.2, g);
  }

  // After a height exaggeration change: roads move to the new heights, streetlights follow.
  rescaleLines() {
    for (const t of this.lineTiles.values()) {
      for (const m of t.meshes) {
        const { hm, lift } = m.userData, attr = m.geometry.attributes.position, a = attr.array;
        for (let v = 0; v < lift.length; v++) a[v * 3 + 1] = this.roadBase(hm[v * 2], hm[v * 2 + 1]) + lift[v];
        attr.needsUpdate = true;
        m.geometry.computeBoundingSphere();
      }
    }
    this.placeLamps();
  }

  placeLamps() {
    let n = 0;
    for (const t of this.lineTiles.values()) {
      for (const [x, z, dx, dz] of t.lamps) {
        if (n >= MAX_LAMPS) break;
        _q.setFromAxisAngle(_up, Math.atan2(-dz, dx)); // arm (+x) points at the road
        _p.set(x, this.yAt(x, z), z);
        _s.set(1, 1, 1);
        _m.compose(_p, _q, _s);
        this.lampPoles.setMatrixAt(n, _m);
        this.lampHeads.setMatrixAt(n, _m);
        n++;
      }
    }
    this.lampPoles.count = this.lampHeads.count = n;
    this.lampPoles.instanceMatrix.needsUpdate = this.lampHeads.instanceMatrix.needsUpdate = true;
    this.lampPoles.visible = this.lampHeads.visible = this.layers.lines;
  }

  // The surface mask with every logged road and building change drawn in.
  currentMask() {
    const changed = this.surfaceMask ? this.changesSince(this.maskSeq) : 'all';
    if (changed === 'all') this.surfaceMask = surfaceMask(this);
    else if (changed) this.surfaceMask.update(changed);
    this.maskSeq = this.changeSeq;
    return this.surfaceMask;
  }

  // Whether open ground is at (x, z): not a building, car road, rail, water or pool.
  isOpen(x, z) {
    return Math.abs(x) < this.h && Math.abs(z) < this.h && this.currentMask().at(x, z) < 100
      && this.heightAt(x, z) >= this.waterLevel;
  }

  // Whether a footprint fits: inside the area and clear of buildings, car roads, rail and water.
  // Points on a grid inside the outline are checked, kept 0.75 m in from its edges so neighbours
  // may touch.
  canPlace(ring) {
    if (ring.some(([x, z]) => Math.abs(x) > this.h || Math.abs(z) > this.h)) return false;
    const mask = this.currentMask();
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    const step = Math.max(1.5, Math.max(x1 - x0, z1 - z0) / 24);
    const inset = (x, z) => ring.every((p, i) => {
      const q = ring[(i + 1) % ring.length], len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return Math.abs((q[0] - p[0]) * (z - p[1]) - (q[1] - p[1]) * (x - p[0])) / len > 0.75;
    });
    for (let z = z0 + step / 2; z < z1; z += step) {
      for (let x = x0 + step / 2; x < x1; x += step) {
        if (!pointInRing([x, z], ring) || !inset(x, z)) continue;
        if (mask.at(x, z) > 128 || this.heightAt(x, z) < this.waterLevel) return false;
      }
    }
    return true;
  }

  // Nearest car road to (x, z) within maxD of its edge (see roadIndex), rebuilt when roads change.
  nearestRoad(x, z, maxD) {
    if (this.roadIndexLines !== this.osm.lines) {
      this.roadIndexFn = roadIndex(this.osm.lines);
      this.roadIndexLines = this.osm.lines;
    }
    return this.roadIndexFn(x, z, maxD);
  }

  // Mapped crossings bucketed in 10 m cells; fixed for the world's life.
  crossingGrid() {
    if (this.crossGrid) return this.crossGrid;
    this.crossGrid = new Map();
    (this.osm.crossings ?? []).forEach(([x, z], i) => {
      const k = `${Math.floor(x / 10)},${Math.floor(z / 10)}`;
      if (!this.crossGrid.has(k)) this.crossGrid.set(k, []);
      this.crossGrid.get(k).push(i);
    });
    return this.crossGrid;
  }

  buildTile(k, lines, ctx) {
    const old = this.lineTiles.get(k);
    if (old) {
      for (const m of old.meshes) {
        this.lines.remove(m);
        m.geometry.dispose();
      }
      for (const ci of old.crossings) this.crossOwner.delete(ci);
      this.lineTiles.delete(k);
    }
    if (!lines.length) return;
    const out = { pos: [], col: [], nor: [], idx: [], lamp: [], mark: [], hm: [], zebra: [], zebraHm: [], lamps: [], crossings: [], tile: k };
    for (const L of lines) this.emitLine(L, out, ctx);
    const meshes = [];
    if (out.idx.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(out.nor, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(out.col, 3));
      geo.setAttribute('lamp', new THREE.Float32BufferAttribute(out.lamp, 4));
      geo.setAttribute('mark', new THREE.Float32BufferAttribute(out.mark, 4));
      geo.setIndex(out.idx);
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.lineMat);
      mesh.receiveShadow = true;
      this.keepHeights(mesh, out.hm);
      meshes.push(mesh);
    }
    if (out.zebra.length) {
      const zg = new THREE.BufferGeometry();
      zg.setAttribute('position', new THREE.Float32BufferAttribute(out.zebra, 3));
      zg.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(out.zebra.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
      zg.computeBoundingSphere();
      this.crossMat ??= new THREE.MeshStandardMaterial({
        color: 0xeeeeea, roughness: 0.7, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
      });
      const mesh = new THREE.Mesh(zg, this.crossMat);
      mesh.receiveShadow = true;
      this.keepHeights(mesh, out.zebraHm);
      meshes.push(mesh);
    }
    for (const m of meshes) this.lines.add(m);
    this.lineTiles.set(k, { lines, meshes, lamps: out.lamps, crossings: out.crossings });
  }

  // Appends one line's ribbon, pavements, kerbs, crossings and streetlight spots to `out`.
  emitLine(L, out, { mask, urban, crossGrid }) {
    const pts = resample(L.pts, this.sp * 0.5);
    const n = pts.length;
    if (n < 2) return;
    const style = this.lineStyle(L);
    const colour = new THREE.Color(style.hex);
    const half = L.width / 2;
    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[n - 1] || 1;
    const hA = this.heightAt(pts[0][0], pts[0][1]), hB = this.heightAt(pts[n - 1][0], pts[n - 1][1]);
    const spacing = L.type === 'road' ? LAMP_SPACING[L.cls] ?? 0 : 0;
    const glow = spacing ? LAMP_GLOW[L.cls] ?? 0.7 : 0;
    if (spacing) {
      // Lamps sit mid-way between spacing marks, alternating sides of the road.
      const kerbside = half + (L.car && SIDEWALK[L.cls] ? 0.4 : 1.1);
      let seg = 0;
      for (let k = 0, u = spacing / 2; u < total; k++, u += spacing) {
        while (seg < n - 2 && cum[seg + 1] < u) seg++;
        const a = pts[seg], b = pts[seg + 1];
        const len = (cum[seg + 1] - cum[seg]) || 1, t = (u - cum[seg]) / len;
        const dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
        const side = k % 2 ? 1 : -1;
        const nx = -dz * side, nz = dx * side;
        const x = a[0] + (b[0] - a[0]) * t + nx * kerbside, z = a[1] + (b[1] - a[1]) * t + nz * kerbside;
        if (Math.abs(x) <= this.h && Math.abs(z) <= this.h) out.lamps.push([x, z, -nx, -nz]);
      }
    }
    // Direction and road surface height at each point.
    const dirX = new Float32Array(n), dirZ = new Float32Array(n), ys = new Float32Array(n);
    const hm = new Float32Array(n), dm = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const [x, z] = pts[i];
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(n - 1, i + 1)];
      let dx = p1[0] - p0[0], dz = p1[1] - p0[1];
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
      const ox = -dz * half, oz = dx * half;
      dirX[i] = dx;
      dirZ[i] = dz;
      // The ground (or deck) height in metres is kept per vertex, so a change of height
      // exaggeration rescales the road without rebuilding it: y = yOf(hm) + a constant.
      const gm = Math.max(this.heightAt(x, z), this.heightAt(x + ox, z + oz), this.heightAt(x - ox, z - oz));
      const bm = hA + (hB - hA) * cum[i] / total;
      const deck = L.bridge && this.yOf(bm) + 1.2 > this.yOf(gm);
      hm[i] = gm;
      dm[i] = L.bridge ? bm : NaN;
      ys[i] = (deck ? this.yOf(bm) + 1.2 : this.yOf(gm)) + style.lift;
    }
    const { pos, nor, col, idx, lamp, mark } = out;
    const lanes = L.lanes ?? 0;
    const vtx = (x, y, z, nx, ny, nz, c, i, across, code) => {
      out.hm.push(hm[i], dm[i]);
      pos.push(x, y, z);
      nor.push(nx, ny, nz);
      col.push(c.r, c.g, c.b);
      lamp.push(cum[i], spacing || 1, glow, total);
      mark.push(across, half, lanes, code);
      return pos.length / 3 - 1;
    };
    // A strip between offsets o0 and o1 (positive = right of the way's direction), raised dy;
    // points failing `ok` break the strip.
    const ribbon = (o0, o1, dy, c, code, ok = null) => {
      let prev = -1;
      for (let i = 0; i < n; i++) {
        if (ok && !ok[i]) { prev = -1; continue; }
        const [x, z] = pts[i], dx = dirX[i], dz = dirZ[i];
        const a = vtx(x - dz * o0, ys[i] + dy, z + dx * o0, 0, 1, 0, c, i, o0, code);
        vtx(x - dz * o1, ys[i] + dy, z + dx * o1, 0, 1, 0, c, i, o1, code);
        if (prev >= 0) idx.push(prev, a, prev + 1, prev + 1, a, a + 1);
        prev = a;
      }
    };
    // The kerb: an upright face at offset o, from the road up to the pavement.
    const kerb = (o, side, ok) => {
      let prev = -1;
      for (let i = 0; i < n; i++) {
        if (!ok[i]) { prev = -1; continue; }
        const [x, z] = pts[i], dx = dirX[i], dz = dirZ[i];
        const nx = dz * side, nz = -dx * side;
        const a = vtx(x - dz * o, ys[i], z + dx * o, nx, 0, nz, KERB_C, i, 0, 0);
        vtx(x - dz * o, ys[i] + KERB, z + dx * o, nx, 0, nz, KERB_C, i, 0, 0);
        if (prev >= 0) idx.push(prev, a, prev + 1, prev + 1, a, a + 1);
        prev = a;
      }
    };

    if (L.type === 'waterway' && (L.cls === 'drain' || L.cls === 'ditch')) {
      // Monsoon drains: a concrete channel with dark water down the middle.
      ribbon(half + 0.4, -half - 0.4, 0, DRAIN_C, 0);
      ribbon(half * 0.55, -half * 0.55, 0.03, DRAIN_WATER_C, 0);
    } else {
      ribbon(half, -half, 0, colour, surfaceCode(L));
    }

    // Pavements with a raised kerb along town roads: as tagged, or on both sides where the road
    // runs through a built-up area. They stop where another road, a drain or a building is.
    const sw = SIDEWALK[L.cls];
    if (L.type === 'road' && L.car && sw) {
      const tag = L.sidewalk;
      const sides = tag === 'both' || tag === 'yes' ? [1, -1] : tag === 'right' ? [1] : tag === 'left' ? [-1]
        : tag || L.bridge ? [] : [1, -1];
      for (const side of sides) {
        const o = side * (half + sw * 0.6);
        const ok = pts.map(([x, z], i) => (tag || urban(x, z)) && mask.at(x - dirZ[i] * o, z + dirX[i] * o) < 160);
        ribbon(side * half, side * (half + sw), KERB, WALK_C, 4, ok);
        kerb(side * half, side, ok);
      }
    }

    // Zebra crossings where a crossing is mapped on the road; each is drawn by one tile only.
    if (L.type === 'road' && L.car && !L.bridge && crossGrid.size) {
      const crossings = this.osm.crossings;
      for (let i = 0; i < n; i++) {
        const [x, z] = pts[i];
        const gx = Math.floor(x / 10), gz = Math.floor(z / 10);
        for (let a = gx - 1; a <= gx + 1; a++) {
          for (let b = gz - 1; b <= gz + 1; b++) {
            for (const ci of crossGrid.get(`${a},${b}`) ?? []) {
              if (this.crossOwner.has(ci)) continue;
              const [cx, cz] = crossings[ci];
              if (Math.hypot(cx - x, cz - z) > Math.max(this.sp * 0.3, 1.5)) continue;
              this.crossOwner.set(ci, out.tile);
              out.crossings.push(ci);
              const dx = dirX[i], dz = dirZ[i], nx = -dz, nz = dx, y = ys[i] + 0.02;
              for (let o = -half + 0.7; o <= half - 0.6; o += 1) {
                for (const [oo, l] of [[o - 0.25, -1.5], [o + 0.25, -1.5], [o + 0.25, 1.5], [o - 0.25, -1.5], [o + 0.25, 1.5], [o - 0.25, 1.5]]) {
                  out.zebra.push(cx + nx * oo + dx * l, y, cz + nz * oo + dz * l);
                  out.zebraHm.push(hm[i], dm[i]);
                }
              }
            }
          }
        }
      }
    }
  }

  // Splits roads and rails where the bulldozer passes.
  cutLines(cx, cz, r) {
    const r2 = r * r;
    const out = [];
    let changed = false;
    for (const L of this.osm.lines) {
      if (L.type === 'waterway') { out.push(L); continue; }
      let near = false;
      for (let i = 1; i < L.pts.length && !near; i++) {
        const a = L.pts[i - 1], b = L.pts[i];
        if (Math.min(a[0], b[0]) - r < cx && Math.max(a[0], b[0]) + r > cx
          && Math.min(a[1], b[1]) - r < cz && Math.max(a[1], b[1]) + r > cz) near = true;
      }
      if (!near) { out.push(L); continue; }
      const pts = resample(L.pts, 3);
      const pieces = [];
      let run = [];
      for (const p of pts) {
        if ((p[0] - cx) ** 2 + (p[1] - cz) ** 2 < r2) {
          if (run.length > 1) pieces.push(run);
          run = [];
        } else run.push(p);
      }
      if (run.length > 1) pieces.push(run);
      if (pieces.length === 1 && pieces[0].length === pts.length) { out.push(L); continue; }
      changed = true;
      for (const piece of pieces) out.push({ ...L, pts: piece });
    }
    if (changed) {
      this.roadCuts.push([cx, cz, r].map((v) => Math.round(v * 100) / 100));
      this.osm.lines = out;
      this.linesDirty = true;
      this.linesVersion++;
      this.markDirty(cx - r, cz - r, cx + r, cz + r);
      this.logChange([cx - r - 20, cz - r - 20, cx + r + 20, cz + r + 20]);
    }
  }

  // ---------- trees ----------

  buildTrees() {
    const { S, h } = this;
    const pts = this.osm.trees.map(([x, z]) => [x, z, 'street']);
    const M = 512, scale = M / S;
    const c = document.createElement('canvas');
    c.width = c.height = M;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const mask = (kinds) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, M, M);
      ctx.setTransform(scale, 0, 0, scale, M / 2, M / 2);
      for (const a of this.osm.areas) {
        if (!kinds.includes(a.kind)) continue;
        ctx.beginPath();
        for (const r of [...a.outers, ...a.inners]) trace(ctx, r);
        ctx.fill('evenodd');
      }
      return ctx.getImageData(0, 0, M, M).data;
    };
    const scatter = (data, spacing, keep, source) => {
      for (let z = -h; z < h; z += spacing) {
        for (let x = -h; x < h; x += spacing) {
          const jx = x + this.rand() * spacing, jz = z + this.rand() * spacing;
          const px = Math.floor((jx + h) * scale), py = Math.floor((jz + h) * scale);
          if (px < 0 || py < 0 || px >= M || py >= M) continue;
          if (data[(py * M + px) * 4 + 3] > 127 && this.rand() < keep) pts.push([jx, jz, source]);
        }
      }
    };
    const forest = mask(['forest']);
    let covered = 0;
    for (let i = 3; i < forest.length; i += 4) if (forest[i] > 127) covered++;
    const forestArea = covered / (M * M) * S * S;
    scatter(forest, Math.max(9, Math.sqrt(forestArea / MAX_SCATTER)), 1, 'forest');
    scatter(mask(['park', 'cemetery']), 24, 0.55, 'park');
    scatter(mask(['scrub']), 18, 0.5, 'scrub');
    pts.push(...ruleTrees(this, this.surfaceMask, this.rand));
    // Nothing grows in mapped water or below the water line, whichever area it was scattered in
    // (parks and forests are often mapped right over their lakes).
    const wet = this.waterBodies.map((wb) => {
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const r of wb.outers) for (const [x, z] of r) {
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], z); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], z);
      }
      return { wb, box };
    });
    const dry = ([x, z]) => this.heightAt(x, z) > this.waterLevel && !wet.some(({ wb, box }) =>
      x >= box[0] && x <= box[2] && z >= box[1] && z <= box[3]
      && wb.outers.some((r) => pointInRing([x, z], r)) && !wb.inners.some((r) => pointInRing([x, z], r)));
    const keep = pts.filter(dry);

    const cap = keep.length + TREE_EXTRA;
    this.treeCap = cap;
    this.treeX = new Float32Array(cap);
    this.treeZ = new Float32Array(cap);
    this.treeS = new Float32Array(cap);
    this.treeAlive = new Uint8Array(cap);
    this.treeKind = new Uint8Array(cap);
    this.treeSpecies = new Uint8Array(cap);
    this.treeSlot = new Uint32Array(cap);
    this.treeCount = 0;
    this.treesAlive = 0;
    // One instanced mesh per species, gathered in a group so the layer toggle hides them together.
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
    // Crowns sway in the wind: the higher a vertex, the further it moves, each tree on its own beat.
    this.wind = { value: 0 };
    this.treeLod = { center: { value: new THREE.Vector2(1e9, 1e9) }, radius: { value: 0 }, band: { value: TREE_BAND }, x: 1e9, z: 1e9 };
    const fadeUniforms = (shader) => {
      shader.uniforms.uNearCenter = this.treeLod.center;
      shader.uniforms.uNearR = this.treeLod.radius;
      shader.uniforms.uNearBand = this.treeLod.band;
    };
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWind = this.wind;
      fadeUniforms(shader);
      shader.fragmentShader = TREE_FADE_UNIFORMS + shader.fragmentShader.replace('void main() {', `void main() {${treeFadeFs(false)}`);
      shader.vertexShader = 'uniform float uWind;\n' + TREE_FADE_UNIFORMS + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>${TREE_FADE_VS}
        #ifdef USE_INSTANCING
          float phase = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
          float bend = 0.012 * pow(max(position.y - 1.0, 0.0), 1.5);
          transformed.x += bend * (sin(uWind * 1.7 + phase) + 0.4 * sin(uWind * 3.9 + phase * 2.0));
          transformed.z += bend * 0.6 * sin(uWind * 1.3 + phase * 1.4);
        #endif`);
    };
    this.trees = new THREE.Group();
    this.kindCount = TREE_KINDS.map(() => 0);
    // Two levels of detail. treeMeshes hold every tree (slot per tree) in the simple form and
    // collapse those within the near radius; treeNear hold copies of just the near trees in full
    // detail, refilled by updateTreeLod as the camera moves.
    // Simple trees fully inside the near radius collapse to nothing. In the fade band they dissolve
    // on screen (farMat) but stay whole in the shadow map, where the full trees add theirs too.
    const collapse = (shader) => {
      fadeUniforms(shader);
      shader.vertexShader = TREE_FADE_UNIFORMS + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>${TREE_FADE_VS}
        #ifdef USE_INSTANCING
          if (distance(vec2(instanceMatrix[3].x, instanceMatrix[3].z), uNearCenter) < uNearR - uNearBand) transformed = vec3(0.0);
        #endif`);
    };
    const farMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
    farMat.onBeforeCompile = (shader) => {
      collapse(shader);
      shader.fragmentShader = TREE_FADE_UNIFORMS + shader.fragmentShader.replace('void main() {', `void main() {${treeFadeFs(true)}`);
    };
    farMat.customProgramCacheKey = () => 'tree-far';
    const farDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    farDepth.onBeforeCompile = collapse;
    farDepth.customProgramCacheKey = () => 'tree-far-depth';
    const tree = (geo, material) => {
      const m = new THREE.InstancedMesh(geo, material, cap);
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.count = 0;
      this.trees.add(m);
      return m;
    };
    this.treeMeshes = TREE_KINDS.map((kind) => {
      const m = tree(treeGeometry(kind, true), farMat);
      m.customDepthMaterial = farDepth;
      return m;
    });
    this.treeNear = TREE_KINDS.map((kind) => {
      const m = tree(treeGeometry(kind), mat);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      return m;
    });
    this.treesChanged = true;
    for (const [x, z, source] of keep) this.addTree(x, z, source);
    this.flushTrees();
    this.group.add(this.trees);
  }

  flushTrees() {
    for (const m of this.treeMeshes) m.instanceMatrix.needsUpdate = true;
  }

  pickTreeKind(x, z, source) {
    const mix = treeMix(this.frame.lat, this.heightAt(x, z), source);
    let r = this.rand();
    for (const [kind, share] of Object.entries(mix)) {
      if ((r -= share) <= 0) return TREE_KINDS.indexOf(kind);
    }
    return 0;
  }

  // Returns the new tree's index, or -1 when the instance buffer is full. A species (index into
  // SPECIES) fixes the shape and size; without one the local climate mix picks a shape.
  addTree(x, z, source = 'park', forcedKind = null, species = null) {
    if (this.treeCount >= this.treeCap) return -1;
    const i = this.treeCount++;
    const sp = species === null ? null : SPECIES[species];
    const kind = sp ? sp.kind : forcedKind ?? this.pickTreeKind(x, z, source);
    const mesh = this.treeMeshes[kind];
    this.treeX[i] = x;
    this.treeZ[i] = z;
    this.treeS[i] = (0.7 + this.rand() * 0.6) * (sp?.scale ?? 1);
    this.treeAlive[i] = 1;
    this.treeKind[i] = kind;
    this.treeSpecies[i] = sp ? species : AUTO_SPECIES[kind] ?? AUTO_SPECIES[0];
    this.treeSlot[i] = this.kindCount[kind]++;
    this.treesAlive++;
    mesh.count = this.kindCount[kind];
    this.placeTree(i);
    const v = 0.82 + this.rand() * 0.32;
    mesh.setColorAt(this.treeSlot[i], _c.setRGB(v * (0.94 + this.rand() * 0.1), v, v * (0.9 + this.rand() * 0.1)));
    mesh.instanceColor.needsUpdate = true;
    return i;
  }

  setTreeAlive(i, alive) {
    if (!!this.treeAlive[i] === alive) return;
    this.treeAlive[i] = alive ? 1 : 0;
    this.treesAlive += alive ? 1 : -1;
    this.placeTree(i);
  }

  // New plantings drawn this many years after planting (20 = grown). The picture only: canopy
  // and the other greening figures count grown trees.
  setGrowth(years) {
    this.growthYears = years;
    for (let i = this.treeCount0; i < this.treeCount; i++) this.placeTree(i);
    this.flushTrees();
  }

  placeTree(i) {
    const s = this.treeAlive[i] ? this.treeS[i] * (i >= this.treeCount0 ? grownShare(this.growthYears, this.treeKind[i] === SHRUB_KIND) : 1) : 0;
    _q.setFromAxisAngle(_up, (i * 2.399) % (Math.PI * 2));
    _p.set(this.treeX[i], this.yAt(this.treeX[i], this.treeZ[i]) - 0.3, this.treeZ[i]);
    _s.set(s, s, s);
    this.treeMeshes[this.treeKind[i]].setMatrixAt(this.treeSlot[i], _m.compose(_p, _q, _s));
    this.treesChanged = true;
  }

  // The fade follows the eye every frame. The full-detail copies are refilled only when the eye
  // has moved a sixth of the radius, or trees changed, so they reach that much past the radius.
  // Returns true when refilled, so shadows are redrawn.
  updateTreeLod(eye) {
    const L = this.treeLod;
    if (!this.treeNear) return false;
    L.center.value.set(eye.x, eye.z);
    if (!this.treesChanged && Math.hypot(eye.x - L.x, eye.z - L.z) < TREE_NEAR / 6) return false;
    this.treesChanged = false;
    L.x = eye.x;
    L.z = eye.z;
    const reach = (TREE_NEAR * 7) / 6;
    const counts = TREE_KINDS.map(() => 0);
    for (let i = 0; i < this.treeCount; i++) {
      if (!this.treeAlive[i]) continue;
      const dx = this.treeX[i] - eye.x, dz = this.treeZ[i] - eye.z;
      if (dx * dx + dz * dz >= reach * reach) continue;
      const k = this.treeKind[i], slot = this.treeSlot[i], far = this.treeMeshes[k], near = this.treeNear[k];
      const n = counts[k]++;
      near.instanceMatrix.array.set(far.instanceMatrix.array.subarray(slot * 16, slot * 16 + 16), n * 16);
      near.instanceColor.array.set(far.instanceColor.array.subarray(slot * 3, slot * 3 + 3), n * 3);
    }
    this.treeNear.forEach((m, k) => {
      m.count = counts[k];
      m.instanceMatrix.needsUpdate = true;
      m.instanceColor.needsUpdate = true;
    });
    L.radius.value = TREE_NEAR;
    return true;
  }

  // ---------- player edits ----------

  sculpt(mode, cx, cz, r, strength, dt, target) {
    const { N, sp, h, elev } = this;
    const i0 = Math.max(0, Math.floor((cx - r + h) / sp)), i1 = Math.min(N - 1, Math.ceil((cx + r + h) / sp));
    const j0 = Math.max(0, Math.floor((cz - r + h) / sp)), j1 = Math.min(N - 1, Math.ceil((cz + r + h) / sp));
    if (i0 > i1 || j0 > j1) return;
    const rate = strength * 4 * dt;
    const k = Math.min(1, strength * dt * 1.5);
    const src = mode === 'smooth' ? elev.slice() : null;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(-h + i * sp - cx, -h + j * sp - cz);
        if (d >= r) continue;
        const t = 1 - d / r, f = t * t * (3 - 2 * t);
        const idx = j * N + i;
        let v = elev[idx];
        if (mode === 'raise') v += rate * f;
        else if (mode === 'lower') v -= rate * f;
        else if (mode === 'flatten') v += (target - v) * k * f;
        else {
          const avg = (src[j * N + Math.max(0, i - 1)] + src[j * N + Math.min(N - 1, i + 1)]
            + src[Math.max(0, j - 1) * N + i] + src[Math.min(N - 1, j + 1) * N + i]) / 4;
          v += (avg - v) * k * f;
        }
        elev[idx] = Math.max(v, this.floor + 0.5);
        if (elev[idx] > this.hiElev) this.hiElev = elev[idx];
      }
    }
    this.updateTerrain([i0, i1, j0, j1]);
    this.markCells([i0, i1, j0, j1]);
    this.refreshNear(cx, cz, r);
    this.edited = true;
  }

  refreshNear(cx, cz, r) {
    for (const b of this.buildings) {
      if (b.alive && Math.hypot(b.cx - cx, b.cz - cz) < r + b.rad) this.rebase(b);
    }
    this.flushBuildings();
    for (let i = 0; i < this.treeCount; i++) {
      if (this.treeAlive[i] && Math.abs(this.treeX[i] - cx) < r && Math.abs(this.treeZ[i] - cz) < r) this.placeTree(i);
    }
    this.flushTrees();
  }

  // species: index into SPECIES, or null for the local mix.
  plant(cx, cz, r, count, species = null) {
    // New trees keep most of their grown crown clear of trees already there.
    const gap = (species === null ? 3 : SPECIES[species].canopy) * 0.8;
    for (let n = 0; n < count; n++) {
      const a = this.rand() * Math.PI * 2, d = Math.sqrt(this.rand()) * r;
      const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
      if (!this.isOpen(x, z)) continue; // not on roads, in buildings or in water
      let crowded = false;
      for (let i = 0; i < this.treeCount && !crowded; i++) {
        crowded = this.treeAlive[i] === 1 && Math.abs(this.treeX[i] - x) < gap && Math.abs(this.treeZ[i] - z) < gap
          && Math.hypot(this.treeX[i] - x, this.treeZ[i] - z) < gap;
      }
      if (crowded) continue;
      if (this.addTree(x, z, 'park', null, species) < 0) return false;
    }
    this.flushTrees();
    return true;
  }

  // Removes trees and shrubs within r of a point; returns how many went.
  clearTrees(cx, cz, r) {
    let n = 0;
    for (let i = 0; i < this.treeCount; i++) {
      if (this.treeAlive[i] && Math.hypot(this.treeX[i] - cx, this.treeZ[i] - cz) < r) {
        this.setTreeAlive(i, false);
        n++;
      }
    }
    if (n) this.flushTrees();
    return n;
  }

  // ---------- yard covers ----------

  // Yard covers sit on a 2 m grid anchored at the area's north-west corner.
  coverCellAt(x, z) {
    return [Math.floor((x + this.h) / YARD_CELL), Math.floor((z + this.h) / YARD_CELL)];
  }

  coverRect(ix, iz) {
    const x0 = -this.h + ix * YARD_CELL, z0 = -this.h + iz * YARD_CELL;
    return [x0, z0, x0 + YARD_CELL, z0 + YARD_CELL];
  }

  // cover: index into COVERS, or null to clear. Returns true when something changed.
  setCover(ix, iz, cover, refresh = true) {
    const key = `${ix},${iz}`;
    if ((this.covers.get(key) ?? null) === cover) return false;
    if (cover === null) this.covers.delete(key);
    else this.covers.set(key, cover);
    this.paintCell(`y${key}`, this.coverRect(ix, iz), cover === null ? null : COVERS[cover].color, refresh);
    return true;
  }

  // Grid lines over the yard being edited (null hides them), draped on the ground.
  showYard(yard) {
    if (this.yardLines) {
      this.group.remove(this.yardLines);
      this.yardLines.geometry.dispose();
      this.yardLines = null;
    }
    if (!yard) return;
    const pos = [];
    const [x0, z0] = this.coverRect(yard.ix, yard.iz);
    const nx = yard.nx ?? YARD_CELLS, nz = yard.nz ?? YARD_CELLS;
    const y = (x, z) => this.yAt(x, z) + 0.25;
    for (let k = 0; k <= nx; k++) {
      const off = k * YARD_CELL;
      for (let s = 0; s < nz * YARD_CELL; s += 1) pos.push(x0 + off, y(x0 + off, z0 + s), z0 + s, x0 + off, y(x0 + off, z0 + s + 1), z0 + s + 1);
    }
    for (let k = 0; k <= nz; k++) {
      const off = k * YARD_CELL;
      for (let s = 0; s < nx * YARD_CELL; s += 1) pos.push(x0 + s, y(x0 + s, z0 + off), z0 + off, x0 + s + 1, y(x0 + s + 1, z0 + off), z0 + off);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.yardLines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 }));
    this.yardLines.renderOrder = 4;
    this.group.add(this.yardLines);
  }

  bulldoze(cx, cz, r, hitBuilding) {
    if (hitBuilding?.alive) this.removeBuilding(hitBuilding);
    for (const b of this.buildings) {
      if (b.alive && (Math.hypot(b.cx - cx, b.cz - cz) < r || pointInRing([cx, cz], b.ring))) this.removeBuilding(b);
    }
    this.flushBuildings();
    let hitTree = false;
    for (let i = 0; i < this.treeCount; i++) {
      if (this.treeAlive[i] && Math.hypot(this.treeX[i] - cx, this.treeZ[i] - cz) < r) {
        this.setTreeAlive(i, false);
        hitTree = true;
      }
    }
    if (hitTree) this.flushTrees();
    this.cutLines(cx, cz, r);
  }

  // Called after a stroke ends.
  finishEdit() {
    if (this.edited || this.linesDirty) this.buildLines();
    this.edited = false;
    this.updateFlood();
  }

  tick(now) {
    if (this.linesDirty && now - this.lastLineBuild > 200) this.buildLines();
    else if (this.shrubsDirty && this.dress) {
      this.dress.refreshShrubs(this.surfaceMask, (x, z) => this.roadCuts.some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) < r));
      this.shrubsDirty = false;
    }
    this.waterNormals.offset.set(now * 2.2e-5, Math.sin(now * 1.3e-4) * 0.08 + now * 1.1e-5);
    if (this.waterTime) this.waterTime.value = now / 1000;
    if (this.wind) this.wind.value = now / 1000;
  }

  setExaggeration(e) {
    this.exag = e;
    this.updateTerrain();
    for (const b of this.buildings) if (b.alive) this.rebase(b);
    this.flushBuildings();
    for (let i = 0; i < this.treeCount; i++) this.placeTree(i);
    this.flushTrees();
    for (const w of this.waterBodies) w.mesh.position.y = this.yOf(w.surface) + 0.05;
    this.setWaterLevel(this.waterLevel);
    this.rescaleLines();
    this.dress.drape(null);
  }

  setLayer(name, visible) {
    if (name === 'buildings') {
      this.buildingMesh.visible = visible;
      this.userGroup.visible = visible;
    } else if (name === 'lines') {
      this.layers.lines = visible;
      this.lines.visible = visible;
      this.lampPoles.visible = this.lampHeads.visible = visible;
      this.dress.group.visible = visible;
    } else if (name === 'trees') {
      this.trees.visible = visible;
      this.dress.shrubGroup.visible = visible;
    }
  }

  stats() {
    let pop = 0, jobs = 0, count = 0, flooded = 0, atRisk = 0;
    for (const b of this.buildings) {
      if (!b.alive) continue;
      count++;
      const gfa = floorArea(b);
      const p = gfa * (POP_PER_M2[b.cat] ?? 0);
      pop += p;
      jobs += gfa * (JOBS_PER_M2[b.cat] ?? 0);
      if (b.flooded) {
        flooded++;
        atRisk += p;
      }
    }
    return { pop, jobs, buildings: count, trees: this.treesAlive, flooded, atRisk };
  }

  // ---------- picking ----------

  // Marches the ray across the height field; far cheaper than testing 130k triangles.
  raycastTerrain(ray) {
    const o = ray.origin, d = ray.direction, h = this.h;
    // A NaN ray (e.g. from a zero-size canvas) would never satisfy the loop's exit tests.
    if (!Number.isFinite(o.x + o.y + o.z + d.x + d.y + d.z)) return null;
    const span = slab(o, d, -h, -1, -h, h, this.yOf(this.hiElev) + 1, h);
    if (!span || !Number.isFinite(span[1])) return null;
    const step = this.sp * 0.5;
    const below = (t) => o.y + d.y * t <= this.yAt(o.x + d.x * t, o.z + d.z * t);
    let prev = span[0];
    for (let t = span[0]; ; t += step) {
      const tt = Math.min(t, span[1]);
      if (below(tt)) {
        let lo = prev, hi = tt;
        for (let k = 0; k < 12; k++) {
          const m = (lo + hi) / 2;
          if (below(m)) hi = m;
          else lo = m;
        }
        return { distance: hi, point: new THREE.Vector3(o.x + d.x * hi, o.y + d.y * hi, o.z + d.z * hi) };
      }
      prev = tt;
      if (tt >= span[1]) return null;
    }
  }

  // ---------- undo support ----------

  // Everything an edit can change. Terrain heights are copied only when asked (sculpt strokes),
  // since they are the one large piece. Road arrays are replaced, never mutated, so a reference is enough.
  capture(withTerrain) {
    return {
      elev: withTerrain ? this.elev.slice() : null,
      alive: Uint8Array.from(this.buildings, (b) => (b.alive ? 1 : 0)),
      trees: this.treeAlive.slice(0, this.treeCount),
      lines: this.osm.lines,
      cuts: this.roadCuts.slice(),
      paint: new Map(this.groundPaint),
      covers: new Map(this.covers),
    };
  }

  // Build, Plant and Bulldoze edits relative to the city as loaded, leaving out anything a planning
  // brick did (bricks are stored separately). OSM buildings and trees are referred to by index, so
  // the counts are kept to detect a different download of the same place. Null when nothing changed.
  editsSnapshot(tiles) {
    const brickBuildings = new Set(), brickTrees = new Set();
    for (const t of tiles.values()) {
      t.removed.forEach((b) => brickBuildings.add(b));
      if (t.block) brickBuildings.add(t.block);
      t.trees.forEach((i) => brickTrees.add(i));
      t.planted.forEach((i) => brickTrees.add(i));
    }
    const removed = [], built = [], treesRemoved = [], planted = [];
    this.buildings.forEach((b, i) => {
      if (brickBuildings.has(b)) return;
      if (i < this.osmCount && !b.alive) removed.push(i);
      else if (i >= this.osmCount && b.alive && !b.tile) built.push({ ...b.spec });
    });
    const r2 = (v) => Math.round(v * 100) / 100;
    for (let i = 0; i < this.treeCount; i++) {
      if (brickTrees.has(i)) continue;
      if (i < this.treeCount0 && !this.treeAlive[i]) treesRemoved.push(i);
      else if (i >= this.treeCount0 && this.treeAlive[i]) planted.push([r2(this.treeX[i]), r2(this.treeZ[i]), this.treeKind[i], this.treeSpecies[i]]);
    }
    const cuts = this.roadCuts.map((c) => c.slice());
    const covers = [...this.covers].map(([key, c]) => [...key.split(',').map(Number), c]);
    if (!removed.length && !built.length && !treesRemoved.length && !planted.length && !cuts.length && !covers.length) return null;
    return { buildings: this.osmCount, trees: this.treeCount0, removed, built, treesRemoved, planted, cuts, covers };
  }

  // Back to the city as loaded. Bricks must be erased first.
  resetEdits() {
    this.buildings.forEach((b, i) => {
      if (i < this.osmCount) { if (!b.alive) this.restoreBuilding(b); } else if (b.alive) this.removeBuilding(b);
    });
    for (let i = 0; i < this.treeCount; i++) this.setTreeAlive(i, i < this.treeCount0);
    if (this.osm.lines !== this.lines0) {
      this.osm.lines = this.lines0;
      this.linesVersion++;
      this.linesDirty = true;
      this.logChange('all');
    }
    this.roadCuts = [];
    for (const key of [...this.covers.keys()]) this.setCover(...key.split(',').map(Number), null, false);
    this.refreshGround();
    this.flushBuildings();
    this.flushTrees();
  }

  // Replays a snapshot on top of resetEdits(). Returns false if index-based parts were skipped
  // because the OSM download differs from the one the plan was made on.
  applyEdits(e) {
    if (!e) return true;
    let exact = true;
    if (e.buildings === this.osmCount) {
      for (const i of e.removed) if (this.buildings[i]?.alive) this.removeBuilding(this.buildings[i]);
    } else exact = !e.removed.length;
    for (const spec of e.built) this.addBlock(spec);
    if (e.trees === this.treeCount0) {
      for (const i of e.treesRemoved) if (i < this.treeCount) this.setTreeAlive(i, false);
    } else exact = exact && !e.treesRemoved.length;
    // Saves from before the plant palette have no species: the shape is kept, the species is generic.
    for (const [x, z, kind, sp] of e.planted) this.addTree(x, z, 'park', kind, SPECIES[sp]?.kind === kind ? sp : null);
    for (const [x, z, r] of e.cuts) this.cutLines(x, z, r);
    for (const [ix, iz, c] of e.covers ?? []) this.setCover(ix, iz, c, false);
    if (e.covers?.length) this.refreshGround();
    this.flushBuildings();
    this.flushTrees();
    return exact;
  }

  static validEdits(e) {
    const nums = (a, n, m = n) => Array.isArray(a) && a.every((v) => Array.isArray(v) && v.length >= n && v.length <= m && v.every(Number.isFinite));
    const ints = (a) => Array.isArray(a) && a.every((v) => Number.isInteger(v) && v >= 0);
    const cover = ([ix, iz, c]) => [ix, iz, c].every(Number.isInteger) && ix >= 0 && iz >= 0 && c >= 0 && c < COVERS.length;
    return e && Number.isInteger(e.buildings) && Number.isInteger(e.trees) && ints(e.removed) && ints(e.treesRemoved)
      && nums(e.planted, 3, 4) && e.planted.every(([, , k]) => Number.isInteger(k) && k >= 0 && k < TREE_KINDS.length)
      && (e.covers === undefined || (nums(e.covers, 3) && e.covers.every(cover)))
      && nums(e.cuts, 3) && Array.isArray(e.built) && e.built.every((s) => s && typeof s.cat === 'string'
        && ['x', 'z', 'w', 'd', 'h', 'color', 'rot'].every((k) => Number.isFinite(s[k])) && s.w > 0 && s.d > 0 && s.h > 0);
  }

  // Terrain edits as runs of consecutive changed cells, in centimetres:
  // { N, runs: [[firstCell, [dz, dz, ...]], ...] }, or null when the terrain is untouched.
  terrainDiff() {
    const { elev, elev0, N } = this;
    const runs = [];
    let run = null;
    for (let k = 0; k < elev.length; k++) {
      const d = Math.round((elev[k] - elev0[k]) * 100);
      if (!d) { run = null; continue; }
      if (!run) runs.push((run = [k, []]));
      run[1].push(d);
    }
    return runs.length ? { N, runs } : null;
  }

  static validTerrainDiff(diff, N) {
    return diff && diff.N === N && Array.isArray(diff.runs) && diff.runs.every(([start, dz]) =>
      Number.isInteger(start) && start >= 0 && Array.isArray(dz) && start + dz.length <= N * N
      && dz.every((v) => Number.isFinite(v) && Math.abs(v) < 1e6));
  }

  // Sets the terrain to the loaded heights plus `diff` (null = as loaded) and refits everything on it.
  applyTerrainDiff(diff) {
    const target = this.elev0.slice();
    if (World.validTerrainDiff(diff, this.N)) {
      for (const [start, dz] of diff.runs) dz.forEach((d, i) => { target[start + i] += d / 100; });
    }
    const cells = this.diffCells(target);
    if (!cells) return;
    this.elev.set(target);
    this.hiElev = this.elev.reduce((m, v) => (v > m ? v : m), -Infinity);
    this.updateTerrain(cells);
    this.markCells(cells);
    for (const b of this.buildings) if (b.alive) this.rebase(b);
    this.flushBuildings();
    for (let i = 0; i < this.treeCount; i++) this.placeTree(i);
    this.flushTrees();
    this.edited = true;
    this.finishEdit();
  }

  restore(s) {
    if (s.elev) {
      const cells = this.diffCells(s.elev);
      if (cells) {
        this.elev.set(s.elev);
        this.hiElev = this.elev.reduce((m, v) => (v > m ? v : m), -Infinity);
        this.updateTerrain(cells);
        this.markCells(cells);
        this.edited = true;
      }
    }
    this.buildings.forEach((b, i) => {
      const want = i < s.alive.length && s.alive[i] === 1;
      if (want && !b.alive) this.restoreBuilding(b);
      else if (!want && b.alive) this.removeBuilding(b);
      else if (want && s.elev) this.rebase(b);
    });
    this.flushBuildings();
    for (let i = 0; i < this.treeCount; i++) {
      const want = i < s.trees.length && s.trees[i] === 1;
      if (!!this.treeAlive[i] !== want) this.setTreeAlive(i, want);
      else if (s.elev) this.placeTree(i);
    }
    this.flushTrees();
    this.roadCuts = s.cuts.slice();
    if (this.osm.lines !== s.lines) {
      this.osm.lines = s.lines;
      this.linesVersion++;
      this.linesDirty = true;
      this.logChange('all');
    }
    this.covers = new Map(s.covers);
    for (const [key, p] of this.groundPaint) if (!s.paint.has(key)) this.paintCell(key, p.rect, null, false);
    for (const [key, p] of s.paint) if (this.groundPaint.get(key)?.color !== p.color) this.paintCell(key, p.rect, p.color, false);
    this.refreshGround();
    this.finishEdit();
  }

  dispose() {
    for (const b of this.buildings) {
      if (b.mesh && !b.alive) {
        b.mesh.geometry.dispose();
        b.mesh.material.dispose();
      }
    }
    this.scene.remove(this.group);
    this.group.traverse((o) => {
      o.geometry?.dispose();
      if (o.material) [].concat(o.material).forEach((m) => m.dispose());
    });
    this.groundTex.dispose();
  }
}
