// Grass tufts on lawns and fields near the point being looked at, where the ground texture (about
// a metre a pixel) looks flat close up. Rebuilt when that point moves or the ground changes, and
// hidden from further away. Tufts sit on a jittered grid fixed to the world, so a rebuild doesn't
// shuffle them.
import * as THREE from 'three';
import { SURFACE } from './surroundings.js';

const RADIUS = 45; // metres around the point looked at
const STEP = 0.6; // grid spacing, metres
const SHOW_WITHIN = 160; // camera distance to that point, metres
const REBUILD_AFTER = 12; // metres the point may move before the tufts are rebuilt
const MAX = Math.ceil((Math.PI * RADIUS * RADIUS) / (STEP * STEP));

// Seven thin blades leaning out from the centre, darker at the root. Normals point up so the tuft
// is lit like the lawn under it rather than like seven tiny walls.
function tuftGeometry() {
  const pos = [], col = [];
  for (let k = 0; k < 7; k++) {
    const a = k * 2.4 + 0.3, lean = 0.08 + (k % 3) * 0.05, h = 0.28 + (k % 4) * 0.06, w = 0.035;
    const ox = Math.cos(a), oz = Math.sin(a);
    const bx = ox * 0.06, bz = oz * 0.06, px = -oz * w, pz = ox * w;
    pos.push(bx - px, 0, bz - pz, bx + px, 0, bz + pz, bx + ox * lean, h, bz + oz * lean);
    col.push(0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 1, 1, 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  return geo;
}

// Repeatable 0..1 value for a grid point.
function hash(a, b, k) {
  let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(k, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _c = new THREE.Color(), _up = new THREE.Vector3(0, 1, 0);

export class Grass {
  constructor(world) {
    this.world = world;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
    // Blades sway with the same wind as the trees.
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWind = world.wind;
      shader.vertexShader = 'uniform float uWind;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        float phase = instanceMatrix[3].x * 0.9 + instanceMatrix[3].z * 0.7;
        float bend = position.y * position.y * 0.35;
        transformed.x += bend * (sin(uWind * 2.1 + phase) * 0.5 + 0.3);
        transformed.z += bend * 0.4 * sin(uWind * 1.7 + phase * 1.3);`);
    };
    mat.customProgramCacheKey = () => 'grass';
    this.mesh = new THREE.InstancedMesh(tuftGeometry(), mat, MAX);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.density = 1; // share of grid points with a tuft; 0 turns grass off
    this.center = null;
  }

  update(eye, target) {
    const on = this.density > 0 && eye.distanceTo(target) < SHOW_WITHIN;
    this.mesh.visible = on;
    if (!on) return;
    const w = this.world;
    if (this.center && Math.hypot(target.x - this.center[0], target.z - this.center[1]) < REBUILD_AFTER
      && this.version === w.groundVersion && this.exag === w.exag && this.built === this.density) return;
    this.build(target.x, target.z);
  }

  build(cx, cz) {
    const w = this.world, S = w.S, h = S / 2;
    this.center = [cx, cz];
    this.version = w.groundVersion;
    this.exag = w.exag;
    this.built = this.density;
    // Read the ground colours and surface classes around the point in one go.
    const cv = w.groundCanvas.map, T = cv.width, ps = S / T;
    const i0 = Math.max(0, Math.floor((cx - RADIUS + h) / ps)), j0 = Math.max(0, Math.floor((cz - RADIUS + h) / ps));
    const i1 = Math.min(T, Math.ceil((cx + RADIUS + h) / ps) + 1), j1 = Math.min(T, Math.ceil((cz + RADIUS + h) / ps) + 1);
    let n = 0;
    if (i1 > i0 && j1 > j0) {
      const iw = i1 - i0;
      const img = cv.getContext('2d').getImageData(i0, j0, iw, j1 - j0).data;
      const g0 = Math.ceil((cx - RADIUS) / STEP), g1 = Math.floor((cx + RADIUS) / STEP);
      const k0 = Math.ceil((cz - RADIUS) / STEP), k1 = Math.floor((cz + RADIUS) / STEP);
      for (let gz = k0; gz <= k1; gz++) {
        for (let gx = g0; gx <= g1; gx++) {
          if (hash(gx, gz, 4) > this.density) continue;
          const x = (gx + hash(gx, gz, 1) - 0.5) * STEP, z = (gz + hash(gx, gz, 2) - 0.5) * STEP;
          const d = Math.hypot(x - cx, z - cz);
          if (d > RADIUS || Math.abs(x) > h - 1 || Math.abs(z) > h - 1) continue;
          const pi = Math.floor((x + h) / ps) - i0, pj = Math.floor((z + h) / ps) - j0;
          if (pi < 0 || pj < 0 || pi >= iw || pj >= j1 - j0) continue;
          const o = (pj * iw + pi) * 4;
          const r = img[o], g = img[o + 1], b = img[o + 2];
          // Natural ground that is green: lawns, fields, parks. Not soil, paving or water.
          if (img[o + 3] < SURFACE.natural - 5 || g < r * 1.05 || g < b * 1.15) continue;
          const v = hash(gx, gz, 3);
          const s = (0.7 + v * 0.6) * (1 - THREE.MathUtils.smoothstep(d, RADIUS * 0.75, RADIUS));
          _p.set(x, w.yAt(x, z) - 0.03, z);
          _q.setFromAxisAngle(_up, v * Math.PI * 2);
          _s.set(s, s * (0.8 + hash(gx, gz, 5) * 0.5), s);
          this.mesh.setMatrixAt(n, _m.compose(_p, _q, _s));
          this.mesh.setColorAt(n, _c.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace).multiplyScalar(0.85 + v * 0.3));
          n++;
        }
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
