// Low-poly vehicle and pedestrian models, built from simple solids at real size (metres), facing
// +x with the wheels on y = 0. Each vertex carries a colour, a tint flag (1 = takes the per-instance
// colour, so one model serves cars of every paint colour) and a glow flag (head and tail lights
// that light up at night).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { facadeUniforms } from './buildings.js';

const GLASS = 0x3b4b5e, TYRE = 0x161616, RIM = 0xb9bec4, TRIM = 0x2a2d31;
const HEAD = 0xfff4d6, TAIL = 0xd21f1f, SKIN = 0xc68e6a;

// One solid: colour, and whether it takes the instance colour or glows at night.
function part(geo, hex, { tint = 0, glow = 0 } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.clearGroups();
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(n).fill(tint), 1));
  g.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
  return g;
}

// A side profile (x along the car, y up) extruded across its width, centred on z = 0.
function profile(points, width, bevel = 0.04) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 4,
  });
  return geo.translate(0, 0, -(width - bevel * 2) / 2);
}

const box = (w, h, d, x, y, z, rz = 0) => new THREE.BoxGeometry(w, h, d).rotateZ(rz).translate(x, y, z);

function wheels(parts, xs, r, w, track) {
  for (const x of xs) {
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.CylinderGeometry(r, r, w, 14).rotateX(Math.PI / 2).translate(x, r, s * track), TYRE));
      parts.push(part(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w + 0.02, 10).rotateX(Math.PI / 2).translate(x, r, s * track), RIM));
    }
  }
}

function lights(parts, front, rear, y, h, track, w = 0.32) {
  for (const s of [-1, 1]) {
    parts.push(part(box(0.06, h, w, front, y, s * track), HEAD, { glow: 1 }));
    parts.push(part(box(0.06, h, w, rear, y, s * track), TAIL, { glow: 0.8 }));
  }
}

// Four-door saloon, about 4.6 m.
function sedan() {
  const p = [];
  p.push(part(profile([[-2.3, 0.28], [2.28, 0.28], [2.33, 0.6], [2.2, 0.8], [1.05, 0.95], [-1.7, 0.97], [-2.28, 0.9], [-2.35, 0.55]], 1.78), 0xffffff, { tint: 1 }));
  p.push(part(profile([[1.05, 0.93], [0.36, 1.38], [-0.86, 1.4], [-1.68, 0.95]], 1.52, 0.03), GLASS));
  p.push(part(box(1.16, 0.06, 1.5, -0.25, 1.42, 0), 0xffffff, { tint: 1 }));
  p.push(part(box(0.08, 0.16, 1.5, 2.33, 0.4, 0), TRIM));
  wheels(p, [1.4, -1.42], 0.33, 0.24, 0.78);
  lights(p, 2.34, -2.36, 0.72, 0.12, 0.62);
  return mergeGeometries(p);
}

// Small five-door hatchback, about 3.9 m: the most common car on Malaysian roads.
function hatchback() {
  const p = [];
  p.push(part(profile([[-1.95, 0.28], [1.9, 0.28], [1.96, 0.6], [1.8, 0.82], [0.9, 0.96], [-1.9, 0.98], [-1.99, 0.6]], 1.7), 0xffffff, { tint: 1 }));
  p.push(part(profile([[0.9, 0.94], [0.28, 1.47], [-1.5, 1.5], [-1.92, 0.96]], 1.48, 0.03), GLASS));
  p.push(part(box(1.72, 0.06, 1.46, -0.62, 1.51, 0), 0xffffff, { tint: 1 }));
  p.push(part(box(0.08, 0.16, 1.44, 1.95, 0.4, 0), TRIM));
  wheels(p, [1.2, -1.25], 0.31, 0.22, 0.74);
  lights(p, 1.97, -2.0, 0.75, 0.13, 0.58, 0.28);
  return mergeGeometries(p);
}

// Motorcycle with rider, about 2 m.
function motorbike() {
  const p = [];
  for (const x of [0.68, -0.68]) {
    p.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.1, 14).rotateX(Math.PI / 2).translate(x, 0.3, 0), TYRE));
    p.push(part(new THREE.CylinderGeometry(0.15, 0.15, 0.12, 8).rotateX(Math.PI / 2).translate(x, 0.3, 0), RIM));
  }
  p.push(part(profile([[-0.75, 0.42], [0.55, 0.42], [0.72, 0.68], [0.45, 0.85], [-0.2, 0.78], [-0.8, 0.7]], 0.32, 0.03), 0xffffff, { tint: 1 }));
  p.push(part(box(0.7, 0.1, 0.28, -0.25, 0.86, 0), TRIM));
  p.push(part(box(0.06, 0.5, 0.06, 0.6, 0.95, 0, -0.35), TRIM));
  p.push(part(box(0.05, 0.05, 0.62, 0.48, 1.18, 0), TRIM));
  p.push(part(box(0.06, 0.1, 0.14, 0.76, 0.78, 0), HEAD, { glow: 1 }));
  p.push(part(box(0.05, 0.07, 0.12, -0.82, 0.74, 0), TAIL, { glow: 0.8 }));
  // Rider: legs, torso leaning forward, arms to the bars, helmet in the bike's colour.
  p.push(part(box(0.5, 0.14, 0.34, -0.05, 0.95, 0), 0x2b3440));
  p.push(part(box(0.26, 0.58, 0.4, -0.08, 1.3, 0, -0.3), 0x3f5a78));
  p.push(part(box(0.5, 0.09, 0.08, 0.22, 1.36, 0.2, -0.25), 0x3f5a78));
  p.push(part(box(0.5, 0.09, 0.08, 0.22, 1.36, -0.2, -0.25), 0x3f5a78));
  p.push(part(new THREE.SphereGeometry(0.15, 10, 8).translate(0.14, 1.72, 0), 0xffffff, { tint: 1 }));
  return mergeGeometries(p);
}

// Twelve-metre city bus: window band, windscreen, destination sign, roof air-conditioning.
function bus() {
  const p = [];
  p.push(part(profile([[-6, 0.58], [6, 0.58], [6.05, 0.7], [6.05, 2.95], [5.9, 3.15], [-5.9, 3.15], [-6.05, 2.95], [-6.05, 0.7]], 2.5, 0.06), 0xffffff, { tint: 1 }));
  // Side windows as separate panes, so the body colour shows as pillars between them.
  for (let x = -5.35; x < 4.6; x += 1.42) p.push(part(box(1.26, 1.15, 2.53, x + 0.63, 1.97, 0), GLASS));
  p.push(part(box(11.9, 0.16, 2.52, 0, 1.2, 0), 0x777777, { tint: 1 })); // livery stripe, a darker shade
  p.push(part(box(0.1, 0.3, 2.4, 6.07, 0.72, 0), TRIM));
  p.push(part(box(0.1, 0.3, 2.4, -6.07, 0.72, 0), TRIM));
  p.push(part(box(0.06, 1.75, 2.3, 6.06, 1.95, 0), GLASS));
  p.push(part(box(0.06, 0.8, 1.9, -6.06, 2.25, 0), GLASS));
  p.push(part(box(0.07, 0.22, 1.6, 6.07, 2.95, 0), 0xffb000, { glow: 0.6 }));
  p.push(part(box(3.2, 0.3, 1.7, -1.5, 3.3, 0), 0xd8dce0));
  p.push(part(box(0.9, 1.6, 0.04, 4.6, 1.15, 1.27), GLASS)); // front door, kerb side
  wheels(p, [3.85, -2.9], 0.5, 0.3, 1.08);
  lights(p, 6.07, -6.07, 0.95, 0.22, 0.95, 0.3);
  return mergeGeometries(p);
}

// Pedestrian, 1.7 m: shirt in the instance colour.
function walker() {
  const p = [];
  p.push(part(box(0.18, 0.82, 0.14, 0, 0.41, 0.1), 0x2e3540));
  p.push(part(box(0.18, 0.82, 0.14, 0, 0.41, -0.1), 0x2e3540));
  p.push(part(box(0.26, 0.6, 0.44, 0, 1.12, 0), 0xffffff, { tint: 1 }));
  p.push(part(box(0.12, 0.56, 0.1, 0, 1.12, 0.28), 0xffffff, { tint: 1 }));
  p.push(part(box(0.12, 0.56, 0.1, 0, 1.12, -0.28), 0xffffff, { tint: 1 }));
  p.push(part(new THREE.SphereGeometry(0.12, 10, 8).translate(0, 1.56, 0), SKIN));
  return mergeGeometries(p);
}

const BUILDERS = { sedan, hatchback, motorbike, bus, walker };
export const VEHICLE_KINDS = Object.keys(BUILDERS);

// A fresh geometry each call, so a disposed world never takes another's buffers with it.
export const vehicleGeometry = (kind) => BUILDERS[kind]();

// Standard material where the instance colour only reaches tinted parts and lights glow at night
// (lit = false for parked cars, whose lights stay off).
export function vehicleMaterial({ lit = true } = {}) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.15 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = facadeUniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float tint;\nattribute float glow;\nvarying float vGlow;')
      .replace('vColor.xyz *= instanceColor.xyz;', 'vColor.xyz *= mix( vec3( 1.0 ), instanceColor.xyz, tint );')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow;\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * vGlow * ${lit ? '(0.25 + 2.5 * uNight)' : '0.0'};`);
  };
  mat.customProgramCacheKey = () => (lit ? 'vehicle' : 'vehicle-parked');
  return mat;
}

// Paint colours seen on Malaysian roads, most common first.
export const CAR_COLOURS = [0xf2f2f0, 0xf2f2f0, 0xb8bcc2, 0xb8bcc2, 0x1e2124, 0x5a5f66, 0xa8231d, 0x2b4f8c, 0x7a5c3a];
export const SHIRT_COLOURS = [0x3f7fbf, 0xe0e0e0, 0xd65a3a, 0x3e8e5a, 0xe8b830, 0x7b4fa8, 0x2b2b2b];
export const BUS_COLOUR = 0xd8302f;
