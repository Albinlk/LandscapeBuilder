// Building geometry with roof shapes (Simple 3D Buildings tags), and a facade material that draws
// procedural windows from a per-vertex "facade" attribute: (metres along the wall, metres above
// the building's ground, window style). Style 0 means no windows (roofs).
import * as THREE from 'three';

const NOFAC = [0, 0, 0];

// Window styles: 1 apartments/civic, 2 glass office/retail, 3 industrial, 4 house.
export function facadeStyle(cat, height) {
  if (cat === 'com' || cat === 'office' || cat === 'amenity') return 2;
  if (cat === 'ind') return 3;
  if (cat === 'minor') return 3;
  if (cat === 'res') return height > 12 ? 1 : 4;
  if (cat === 'civic') return 1;
  return height > 15 ? 1 : 4;
}

// Collects flat-shaded triangles with colours and facade data.
export class Emitter {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.fac = [];
    this.maxY = -Infinity;
  }

  get count() {
    return this.pos.length / 3;
  }

  tri(a, b, c, color, fa = NOFAC, fb = NOFAC, fc = NOFAC) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    for (const [p, f] of [[a, fa], [b, fb], [c, fc]]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.col.push(color.r, color.g, color.b);
      this.fac.push(f[0], f[1], f[2]);
      if (p[1] > this.maxY) this.maxY = p[1];
    }
  }

  // A roof triangle, wound so it faces up.
  roofTri(a, b, c, color) {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny < 0) this.tri(a, c, b, color);
    else this.tri(a, b, c, color);
  }
}

function triangulate(ring) {
  return THREE.ShapeUtils.triangulateShape(ring.map(([x, z]) => new THREE.Vector2(x, z)), []);
}

// Minimum-area rectangle aligned with one of the ring's edges.
function orientedBox(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], c = ring[(i + 1) % ring.length];
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (len < 1e-6) continue;
    const ux = (c[0] - a[0]) / len, uz = (c[1] - a[1]) / len;
    let u0 = Infinity, u1 = -Infinity, w0 = Infinity, w1 = -Infinity;
    for (const [x, z] of ring) {
      const u = x * ux + z * uz, w = -x * uz + z * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); w0 = Math.min(w0, w); w1 = Math.max(w1, w);
    }
    const area = (u1 - u0) * (w1 - w0);
    if (!best || area < best.area) best = { ux, uz, u0, u1, w0, w1, area };
  }
  const { ux, uz, u0, u1, w0, w1 } = best;
  const cu = (u0 + u1) / 2, cw = (w0 + w1) / 2;
  const center = [cu * ux - cw * uz, cu * uz + cw * ux];
  const lu = u1 - u0, lw = w1 - w0;
  // Ridge runs along the long side.
  const along = lu >= lw ? [ux, uz] : [-uz, ux];
  return { center, along, across: [-along[1], along[0]], long: Math.max(lu, lw), short: Math.min(lu, lw), area: best.area };
}

function centroid(ring) {
  let x = 0, z = 0;
  for (const p of ring) { x += p[0]; z += p[1]; }
  return [x / ring.length, z / ring.length];
}

function walls(em, ring, tops, yBottom, groundY, color, style) {
  let u = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], c = ring[(i + 1) % ring.length];
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const ta = tops[i], tc = tops[(i + 1) % ring.length];
    const A0 = [a[0], yBottom, a[1]], A1 = [a[0], ta, a[1]], C1 = [c[0], tc, c[1]], C0 = [c[0], yBottom, c[1]];
    const f = (uu, y) => [uu, y - groundY, style];
    em.tri(A0, A1, C1, color, f(u, yBottom), f(u, ta), f(u + len, tc));
    em.tri(A0, C1, C0, color, f(u, yBottom), f(u + len, tc), f(u + len, yBottom));
    u += len;
  }
}

function flatCap(em, ring, heightAt, color) {
  for (const [i, j, k] of triangulate(ring)) {
    const p = (q) => [ring[q][0], heightAt(ring[q]), ring[q][1]];
    em.roofTri(p(i), p(j), p(k), color);
  }
}

// Shophouse fronts on walls that face a street: a covered five-foot way (kaki lima) under a slab
// on posts, and a row of signboards above it. Emitted with the building, so bulldozing, restoring
// and terrain edits move them with it. `road` is roadIndex() from surroundings.js.
const SIGNS = [0xc8302c, 0xf2c230, 0x2a62b0, 0x2f8f4e, 0xf4f1ea, 0xe0702a, 0x7a2f8f].map((h) => new THREE.Color(h));
const KAKI_LIMA = new THREE.Color(0xb9b4aa), POST = new THREE.Color(0xd8d2c6);
export function emitShopfront(em, ring, y0, height, road, seed) {
  if (height < 6 || ring.length < 4) return;
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  const ccw = area > 0;
  let k = seed;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], c = ring[(i + 1) % ring.length];
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (len < 5) continue;
    const ux = (c[0] - a[0]) / len, uz = (c[1] - a[1]) / len;
    const nx = ccw ? uz : -uz, nz = ccw ? -ux : ux; // outward
    const mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2;
    // A street in front, running along the wall.
    const r = road(mx + nx * 2, mz + nz * 2, 12);
    if (!r || (r[0] - mx) * nx + (r[1] - mz) * nz < 2 || Math.abs(ux * r[3] + uz * r[4]) < 0.85) continue;
    const at = (u, v, y) => [a[0] + ux * u + nx * v, y, a[1] + uz * u + nz * v];
    const box = (u0, u1, v0, v1, ya, yb, color) => {
      const P = (u, v, y) => at(u, v, y);
      const face = (p, q, r2, s2, want) => {
        // Wound so the emitter's normal points `want` (u, v or y axis, signed).
        const n = [(q[1] - p[1]) * (r2[2] - p[2]) - (q[2] - p[2]) * (r2[1] - p[1]),
          (q[2] - p[2]) * (r2[0] - p[0]) - (q[0] - p[0]) * (r2[2] - p[2]),
          (q[0] - p[0]) * (r2[1] - p[1]) - (q[1] - p[1]) * (r2[0] - p[0])];
        if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) { em.tri(p, s2, r2, color); em.tri(p, r2, q, color); }
        else { em.tri(p, q, r2, color); em.tri(p, r2, s2, color); }
      };
      const U = [ux, 0, uz], V = [nx, 0, nz], Y = [0, 1, 0], neg = (d) => d.map((x) => -x);
      face(P(u0, v1, ya), P(u1, v1, ya), P(u1, v1, yb), P(u0, v1, yb), V);
      face(P(u1, v0, ya), P(u0, v0, ya), P(u0, v0, yb), P(u1, v0, yb), neg(V));
      face(P(u1, v1, ya), P(u1, v0, ya), P(u1, v0, yb), P(u1, v1, yb), U);
      face(P(u0, v0, ya), P(u0, v1, ya), P(u0, v1, yb), P(u0, v0, yb), neg(U));
      face(P(u0, v0, yb), P(u0, v1, yb), P(u1, v1, yb), P(u1, v0, yb), Y);
      face(P(u0, v1, ya), P(u0, v0, ya), P(u1, v0, ya), P(u1, v1, ya), neg(Y));
    };
    const depth = 2, slab = y0 + 3.2;
    box(0, len, 0, depth, slab, slab + 0.2, KAKI_LIMA);
    const posts = Math.max(1, Math.round(len / 4));
    for (let p = 0; p <= posts; p++) {
      const u = Math.min(len - 0.15, Math.max(0.15, (p / posts) * len));
      box(u - 0.13, u + 0.13, depth - 0.3, depth - 0.04, y0 - 0.5, slab, POST);
    }
    // One signboard per shop unit of about 5.5 m.
    const units = Math.max(1, Math.round(len / 5.5)), w = len / units;
    for (let s = 0; s < units; s++) {
      k = (k * 1103515245 + 12345) & 0x7fffffff;
      box(s * w + 0.3, (s + 1) * w - 0.3, 0.02, 0.14, slab + 0.45, slab + 1.25, SIGNS[k % SIGNS.length]);
    }
  }
}

const DEFAULT_PITCH = { gabled: 0.35, hipped: 0.35, pyramidal: 0.45, dome: 0.5, skillion: 0.15 };

// One solid: walls from its minimum height to the eaves, then the roof.
// `heightTagged` means `height` already includes the roof, as OSM specifies.
export function emitSolid(em, s, groundY, wallColor, roofColor, style) {
  const ring = s.ring;
  const shape = s.roof.shape;
  const box = shape === 'flat' ? null : orientedBox(ring);
  const yBottom = groundY + (s.minHeight || 0);
  let roofH = shape === 'flat' ? 0 : s.roof.height || Math.min(box.short * DEFAULT_PITCH[shape], shape === 'dome' ? 40 : 8);
  let wallTop;
  if (s.heightTagged) {
    roofH = Math.min(roofH, Math.max(0, s.height - (s.minHeight || 0) - 2));
    wallTop = groundY + s.height - roofH;
  } else {
    wallTop = groundY + s.height;
  }
  const top = wallTop + roofH;

  if (shape === 'gabled') {
    gabled(em, ring, box, yBottom, groundY, wallTop, roofH, wallColor, roofColor, style);
    return;
  }
  if (shape === 'hipped') {
    let area = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    if (Math.abs(area / 2) / box.area < 0.8) {
      // Not rectangular enough for a clean hip: a gable reads better.
      gabled(em, ring, box, yBottom, groundY, wallTop, roofH, wallColor, roofColor, style);
      return;
    }
    walls(em, ring, ring.map(() => wallTop), yBottom, groundY, wallColor, style);
    hipped(em, box, wallTop, roofH, roofColor);
    return;
  }
  if (shape === 'skillion') {
    const d = Number.isFinite(s.roof.direction)
      ? [Math.sin((s.roof.direction * Math.PI) / 180), -Math.cos((s.roof.direction * Math.PI) / 180)]
      : box.across;
    let lo = Infinity, hi = -Infinity;
    for (const [x, z] of ring) { const t = x * d[0] + z * d[1]; lo = Math.min(lo, t); hi = Math.max(hi, t); }
    const h = (p) => wallTop + roofH * (1 - (p[0] * d[0] + p[1] * d[1] - lo) / Math.max(hi - lo, 1e-6));
    walls(em, ring, ring.map(h), yBottom, groundY, wallColor, style);
    flatCap(em, ring, h, roofColor);
    return;
  }
  walls(em, ring, ring.map(() => wallTop), yBottom, groundY, wallColor, style);
  if (shape === 'pyramidal') {
    const [cx, cz] = centroid(ring);
    const apex = [cx, top, cz];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], c = ring[(i + 1) % ring.length];
      em.roofTri([a[0], wallTop, a[1]], [c[0], wallTop, c[1]], apex, roofColor);
    }
  } else if (shape === 'dome') {
    const [cx, cz] = centroid(ring);
    const K = 7;
    const level = (k) => {
      const t = (k / K) * (Math.PI / 2), s = Math.cos(t);
      return ring.map(([x, z]) => [cx + (x - cx) * s, wallTop + roofH * Math.sin(t), cz + (z - cz) * s]);
    };
    let lower = level(0);
    for (let k = 1; k <= K; k++) {
      const upper = level(k);
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        em.roofTri(lower[i], lower[j], upper[j], roofColor);
        em.roofTri(lower[i], upper[j], upper[i], roofColor);
      }
      lower = upper;
    }
  } else {
    flatCap(em, ring, () => wallTop, roofColor);
  }
}

// Gable roof over any footprint: the ridge runs along the long axis through the box centre; each
// side of the ridge is a plane, so splitting the footprint along the ridge gives two flat roofs.
function gabled(em, ring, box, yBottom, groundY, wallTop, roofH, wallColor, roofColor, style) {
  const [ax, az] = box.across, [cx, cz] = box.center;
  const d = (p) => (p[0] - cx) * ax + (p[1] - cz) * az;
  const withRidge = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], c = ring[(i + 1) % ring.length];
    withRidge.push(a);
    const da = d(a), dc = d(c);
    if (da * dc < 0) {
      const t = da / (da - dc);
      withRidge.push([a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t]);
    }
  }
  let maxD = 0;
  for (const p of withRidge) maxD = Math.max(maxD, Math.abs(d(p)));
  maxD = Math.max(maxD, 1e-6);
  const h = (p) => wallTop + roofH * (1 - Math.abs(d(p)) / maxD);
  walls(em, withRidge, withRidge.map(h), yBottom, groundY, wallColor, style);
  for (const side of [1, -1]) {
    const half = withRidge.filter((p) => side * d(p) >= -1e-6);
    if (half.length >= 3) flatCap(em, half, h, roofColor);
  }
}

// Hip roof over the bounding rectangle: two trapezoids and two triangles meeting at a ridge.
function hipped(em, box, wallTop, roofH, color) {
  const [rx, rz] = box.along, [px, pz] = box.across, [cx, cz] = box.center;
  const L = box.long / 2, W = box.short / 2, rl = Math.max(0, L - W);
  const pt = (a, b, y) => [cx + rx * a + px * b, y, cz + rz * a + pz * b];
  const c1 = pt(L, W, wallTop), c2 = pt(-L, W, wallTop), c3 = pt(-L, -W, wallTop), c4 = pt(L, -W, wallTop);
  const r1 = pt(rl, 0, wallTop + roofH), r2 = pt(-rl, 0, wallTop + roofH);
  em.roofTri(c1, c2, r2, color);
  em.roofTri(c1, r2, r1, color);
  em.roofTri(c3, c4, r1, color);
  em.roofTri(c3, r1, r2, color);
  em.roofTri(c4, c1, r1, color);
  em.roofTri(c2, c3, r2, color);
}

// Box mesh facade data for player-placed and planning-grid blocks.
export function addBoxFacade(geo, style) {
  const p = geo.attributes.position, n = geo.attributes.normal;
  const fac = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    if (Math.abs(n.getY(i)) > 0.5) continue;
    const u = Math.abs(n.getX(i)) > 0.5 ? p.getZ(i) : p.getX(i);
    fac.set([u + 500, p.getY(i), style], i * 3);
  }
  geo.setAttribute('facade', new THREE.BufferAttribute(fac, 3));
  return geo;
}

// Shared so the day/night cycle can light windows on every facade at once.
// uWet (0..1) darkens and glosses roofs and roads in the rain.
export const facadeUniforms = { uNight: { value: 0 }, uWet: { value: 0 } };

export function facadeMaterial(params) {
  const m = new THREE.MeshStandardMaterial(params);
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = facadeUniforms.uNight;
    shader.uniforms.uWet = facadeUniforms.uWet;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 facade;\nvarying vec3 vFacade;\nvarying vec3 vWorld;\nvarying float vUp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFacade = facade;\nvUp = objectNormal.y;\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vFacade;
        varying vec3 vWorld;
        varying float vUp;
        uniform float uNight;
        uniform float uWet;
        float fHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float fNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(fHash(i), fHash(i + vec2(1.0, 0.0)), f.x), mix(fHash(i + vec2(0.0, 1.0)), fHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }`)
      .replace('#include <clipping_planes_fragment>', 'float winMask = 0.0;\nfloat winRnd = 0.0;\nfloat winFar = 0.0;\n#include <clipping_planes_fragment>')
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vUp < 0.5) {
          // Walls: plaster tone drifting across the wall, rain streaks, and splash-back grime at the
          // foot. The fine detail fades out with distance so it doesn't shimmer.
          vec2 fp = vFacade.xy;
          float near = clamp(1.5 - max(fwidth(fp.x), fwidth(fp.y)) * 4.0, 0.0, 1.0);
          float tone = 0.94 + 0.12 * fNoise(fp * 0.18 + vec2(vFacade.z * 3.1, 0.0));
          float streak = smoothstep(0.55, 0.85, fNoise(vec2(fp.x * 1.7, 13.0)))
            * smoothstep(0.35, 0.8, fNoise(vec2(fp.x * 0.6, fp.y * 0.12))) * near;
          float foot = mix(0.78, 1.0, smoothstep(0.0, 1.6, fp.y));
          diffuseColor.rgb *= tone * foot * (1.0 - 0.22 * streak);
        } else {
          // Roofs: weathering stains, and on pitched roofs tile courses, which run level, so they
          // follow height. Each course is darker along its lower edge, under the next row.
          float near = clamp(1.5 - max(fwidth(vWorld.x), fwidth(vWorld.z)) * 3.0, 0.0, 1.0);
          float stain = fNoise(vWorld.xz * 0.25) * 0.6 + fNoise(vWorld.xz * 1.1) * 0.4 * near;
          diffuseColor.rgb *= (0.88 + 0.2 * stain) * (1.0 - 0.25 * uWet);
          if (vUp < 0.97) {
            float c = vWorld.y / sqrt(max(1.0 - vUp * vUp, 0.0025)) / 0.32;
            float cf = clamp(1.5 - fwidth(c) * 3.0, 0.0, 1.0);
            diffuseColor.rgb *= mix(0.95, mix(0.78, 1.0, smoothstep(0.0, 0.3, fract(c))), cf);
          }
        }
        if (vFacade.z > 0.5) {
          float st = vFacade.z;
          vec2 cell = st < 1.5 ? vec2(3.4, 3.2) : st < 2.5 ? vec2(1.8, 3.6) : st < 3.5 ? vec2(7.0, 4.5) : vec2(3.2, 3.0);
          vec2 size = st < 1.5 ? vec2(0.5, 0.48) : st < 2.5 ? vec2(0.88, 0.74) : st < 3.5 ? vec2(0.55, 0.28) : vec2(0.42, 0.42);
          vec2 g = vec2(vFacade.x, vFacade.y - 0.8) / cell;
          vec2 f = fract(g) - vec2(0.5, 0.55);
          vec2 w = fwidth(g);
          vec2 edge = smoothstep(size * 0.5 + w, size * 0.5 - w, abs(f));
          float fade = clamp(1.5 - max(w.x, w.y) * 3.0, 0.0, 1.0);
          winRnd = fract(sin(dot(floor(g), vec2(12.9898, 78.233)) + st * 7.13) * 43758.5453);
          winMask = edge.x * edge.y * step(0.0, g.y) * fade;
          vec3 glass = mix(vec3(0.07, 0.10, 0.14), vec3(0.20, 0.26, 0.32), winRnd);
          diffuseColor.rgb = mix(diffuseColor.rgb, glass, winMask);
          // Far away the grid would shimmer, so it fades to the facade's average tone.
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, glass, size.x * size.y * 0.7), 1.0 - fade);
          // ...and at night it glows with the average share of lit windows.
          winFar = (1.0 - fade) * size.x * size.y * 0.16 * step(1.0, vFacade.y);
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.12, winMask);\nif (vUp >= 0.5) roughnessFactor = mix(roughnessFactor, 0.35, uWet);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.5, winMask);')
      .replace('#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += (winMask * step(0.45, winRnd) + winFar) * uNight * vec3(1.0, 0.78, 0.45);');
  };
  m.customProgramCacheKey = () => 'facade';
  return m;
}

// Validates OSM colour tags (CSS names or hex) without three.js console warnings.
const colourCache = new Map();
const probe = document.createElement('canvas').getContext('2d');
export function parseColour(str) {
  if (!str) return null;
  if (!colourCache.has(str)) {
    probe.fillStyle = '#010203';
    probe.fillStyle = str.trim();
    colourCache.set(str, probe.fillStyle === '#010203' ? null : probe.fillStyle);
  }
  const css = colourCache.get(str);
  return css ? new THREE.Color(css) : null;
}
