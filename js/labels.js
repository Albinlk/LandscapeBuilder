// Map labels: building, place and road names from OpenStreetMap, drawn as HTML over the 3D view.
// Each update projects the names near the camera, ranks them by importance and distance, and
// places them greedily so none overlap, as a web map does. Road names turn to follow their road.
import * as THREE from 'three';
import { getLang } from './i18n.js';
import { pointInRing } from './osm.js';

const ROAD_SPACING = 350; // metres between repeats of one road's name
const SAME_NAME_PX = 260; // the same name is not shown twice closer than this on screen
const CELL = 80; // metres, grid of buildings for the line-of-sight test
const SIGHT_STEP = 12; // metres between line-of-sight samples
const POINT_FONT = '600 12px system-ui, sans-serif';
const ROAD_FONT = '500 11px system-ui, sans-serif';

// Rank (higher wins a contested spot) and the furthest distance in metres a label shows from.
const ROAD = {
  motorway: [90, 4500], trunk: [85, 4000], primary: [75, 3200], secondary: [65, 2400], tertiary: [55, 1700],
  motorway_link: [35, 700], trunk_link: [35, 700], primary_link: [30, 600], secondary_link: [30, 500], tertiary_link: [30, 500],
  residential: [40, 900], unclassified: [40, 900], living_street: [30, 600], pedestrian: [30, 600],
  service: [15, 400], footway: [10, 350], path: [10, 350], cycleway: [10, 350], steps: [5, 250], track: [10, 400],
};
const PLACE = {
  transit: [60, 1400], tourism: [55, 1200], health: [50, 1000], edu: [45, 900], worship: [45, 900],
  leisure: [35, 700], civic: [35, 700], shop: [25, 500], food: [25, 450], office: [20, 450],
};

const _v = new THREE.Vector3();
const ctx = document.createElement('canvas').getContext('2d');

function textWidth(text, font) {
  ctx.font = font;
  return ctx.measureText(text).width;
}

function pickName(n) {
  return (getLang() === 'ms' ? n.ms : n.en) || n.name;
}

// Point on a polyline at distance s along it, with the direction there.
function along(pts, cum, s) {
  let i = 1;
  while (i < pts.length - 1 && cum[i] < s) i++;
  const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
  const len = cum[i] - cum[i - 1] || 1, f = Math.min(Math.max((s - cum[i - 1]) / len, 0), 1);
  return [ax + (bx - ax) * f, az + (bz - az) * f, (bx - ax) / len, (bz - az) / len];
}

export class Labels {
  constructor(world, root) {
    this.world = world;
    this.root = root;
    this.visible = true;
    this.items = [];
    this.free = [];
    this.lastCam = new Float32Array(32);
    this.lastAt = 0;
    this.max = 70;
    this.buildPoints();
    this.buildRoads();
    this.buildGrid();
    this.relabel();
  }

  // Named buildings sit on their roofs; named places sit just above the ground.
  buildPoints() {
    const w = this.world;
    this.points = [];
    w.osm.buildings.forEach((s, i) => {
      if (!s.name || i >= w.osmCount) return;
      const b = w.buildings[i];
      // Big and tall buildings are landmarks: they rank higher and show from further away.
      const size = Math.sqrt(b.area) + b.height;
      this.points.push({
        kind: 'building', cls: b.cat, names: s.name, x: b.cx, z: b.cz, b,
        rank: Math.min(80, 30 + size * 0.15), range: Math.min(3500, 500 + size * 12),
      });
    });
    for (const p of w.osm.names) {
      const [rank, range] = PLACE[p.kind];
      this.points.push({ kind: 'place', cls: p.kind, names: p, x: p.x, z: p.z, rank, range });
    }
  }

  // Each named road gets its name every ROAD_SPACING metres along it, on pieces long enough to read.
  buildRoads() {
    const placed = new Map();
    this.roads = [];
    for (const L of this.world.osm.lines) {
      if (L.type !== 'road' || !L.name) continue;
      const pts = L.pts, cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      const total = cum[cum.length - 1];
      if (total < 40) continue;
      const key = L.name.name;
      const near = placed.get(key) ?? [];
      placed.set(key, near);
      const n = Math.max(1, Math.floor(total / ROAD_SPACING));
      for (let k = 0; k < n; k++) {
        const [x, z, dx, dz] = along(pts, cum, (k + 0.5) * total / n);
        if (near.some(([px, pz]) => Math.hypot(px - x, pz - z) < ROAD_SPACING * 0.6)) continue;
        near.push([x, z]);
        const [rank, range] = ROAD[L.cls] ?? [10, 400];
        this.roads.push({ kind: 'road', cls: L.cls, names: L.name, x, z, dx, dz, bridge: L.bridge, rank, range });
      }
    }
    this.roadsVersion = this.world.linesVersion;
  }

  // Buildings tall enough to hide a label, bucketed by the grid cells they cover.
  buildGrid() {
    this.grid = new Map();
    for (const b of this.world.buildings) {
      if (b.height < 6) continue;
      for (let i = Math.floor(b.minX / CELL); i <= Math.floor(b.maxX / CELL); i++) {
        for (let j = Math.floor(b.minZ / CELL); j <= Math.floor(b.maxZ / CELL); j++) {
          const k = i * 65536 + j;
          const list = this.grid.get(k);
          if (list) list.push(b);
          else this.grid.set(k, [b]);
        }
      }
    }
  }

  // Whether a building stands between a label and the camera. Samples the sight line until it
  // rises above every roof.
  hidden(c, cam, top) {
    const dx = cam.x - c.x, dy = cam.y - c.y, dz = cam.z - c.z;
    const n = Math.ceil(Math.hypot(dx, dy, dz) / SIGHT_STEP);
    for (let k = 1; k <= n; k++) {
      const t = k / n, y = c.y + dy * t;
      if (y > top) return false;
      const x = c.x + dx * t, z = c.z + dz * t;
      const list = this.grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL));
      if (!list) continue;
      for (const b of list) {
        if (b.alive && y < b.y + b.height && y > b.y && x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ
          && pointInRing([x, z], b.ring)) return true;
      }
    }
    return false;
  }

  // Sets each label's text for the current language and measures it.
  relabel() {
    this.release();
    for (const c of this.points) {
      c.text = pickName(c.names);
      c.w = textWidth(c.text, POINT_FONT) + 14;
    }
    for (const c of this.roads) {
      c.text = pickName(c.names);
      c.w = textWidth(c.text, ROAD_FONT) + 6;
    }
    this.lastAt = 0;
  }

  setVisible(v) {
    this.visible = v;
    this.root.hidden = !v;
    if (!v) this.release();
    this.lastAt = 0;
  }

  release() {
    for (const c of this.items) {
      c.el.hidden = true;
      this.free.push(c.el);
      c.el = null;
    }
    this.items = [];
  }

  element(c) {
    const el = this.free.pop() ?? this.root.appendChild(document.createElement('div'));
    el.className = `lbl lbl-${c.kind} k-${c.cls}`;
    el.textContent = c.text;
    el.hidden = false;
    return el;
  }

  // Redraws when the camera has moved, and twice a second otherwise (buildings may be bulldozed).
  update(camera, now) {
    if (!this.visible) return;
    if (this.world.linesVersion !== this.roadsVersion) {
      this.release();
      this.buildRoads();
      this.relabel();
    }
    camera.updateMatrixWorld();
    const key = this.lastCam, m = camera.matrixWorld.elements, p = camera.projectionMatrix.elements;
    let moved = false;
    for (let i = 0; i < 16; i++) {
      if (key[i] !== m[i] || key[16 + i] !== p[i]) moved = true;
      key[i] = m[i];
      key[16 + i] = p[i];
    }
    if (!moved && now - this.lastAt < 500) return;
    this.lastAt = now;
    this.place(camera);
  }

  place(camera) {
    const w = this.world, W = innerWidth, H = innerHeight;
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    const max = W < 700 ? 35 : this.max;
    const cand = [];
    const consider = (c, y) => {
      const d = Math.hypot(c.x - cx, y - cy, c.z - cz);
      if (d > c.range) return false;
      _v.set(c.x, y, c.z).project(camera);
      if (_v.z > 1 || Math.abs(_v.x) > 1.05 || Math.abs(_v.y) > 1.05) return false;
      c.y = y;
      c.sx = (_v.x + 1) / 2 * W;
      c.sy = (1 - _v.y) / 2 * H;
      // Labels already on screen keep their place unless something clearly more important comes.
      c.score = c.rank * (1 - 0.6 * d / c.range) + (c.el ? 8 : 0);
      cand.push(c);
      return true;
    };
    for (const c of this.points) {
      if (Math.abs(c.x - cx) > c.range || Math.abs(c.z - cz) > c.range) continue;
      if (c.b && !c.b.alive) continue;
      consider(c, c.b ? c.b.y + c.b.height + 2 : w.yAt(c.x, c.z) + 3);
    }
    for (const c of this.roads) {
      if (Math.abs(c.x - cx) > c.range || Math.abs(c.z - cz) > c.range) continue;
      const y = w.yAt(c.x, c.z) + 1;
      if (!consider(c, y)) continue;
      // The road's direction on screen, kept upright.
      _v.set(c.x + c.dx * 20, y, c.z + c.dz * 20).project(camera);
      const ex = (_v.x + 1) / 2 * W - c.sx, ey = (1 - _v.y) / 2 * H - c.sy;
      let a = Math.atan2(ey, ex);
      if (a > Math.PI / 2) a -= Math.PI;
      else if (a < -Math.PI / 2) a += Math.PI;
      c.angle = a;
      // A road seen end-on is too foreshortened to carry its name.
      c.score = Math.hypot(ex, ey) < 6 ? -1 : c.score;
    }
    cand.sort((a, b) => b.score - a.score);
    let top = -Infinity;
    for (const b of w.buildings) if (b.alive && b.y + b.height > top) top = b.y + b.height;

    const boxes = [], byText = new Map(), shown = new Set();
    for (const c of cand) {
      if (shown.size >= max || c.score < 0) break;
      let x0, y0, x1, y1;
      if (c.kind === 'road') {
        const cos = Math.abs(Math.cos(c.angle)), sin = Math.abs(Math.sin(c.angle));
        const hw = (c.w * cos + 14 * sin) / 2, hh = (c.w * sin + 14 * cos) / 2;
        x0 = c.sx - hw; x1 = c.sx + hw; y0 = c.sy - hh; y1 = c.sy + hh;
      } else {
        x0 = c.sx - c.w / 2; x1 = c.sx + c.w / 2; y0 = c.sy - 18; y1 = c.sy;
      }
      if (x0 < 0 || x1 > W || y0 < 0 || y1 > H) continue; // cut off at the screen edge
      if (boxes.some((b) => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1])) continue;
      const same = byText.get(c.text);
      if (same?.some(([sx, sy]) => Math.hypot(sx - c.sx, sy - c.sy) < SAME_NAME_PX)) continue;
      if (this.hidden(c, camera.position, top)) continue;
      boxes.push([x0 - 3, y0 - 2, x1 + 3, y1 + 2]);
      byText.set(c.text, [...(same ?? []), [c.sx, c.sy]]);
      shown.add(c);
    }

    const keep = [];
    for (const c of this.items) {
      if (shown.has(c)) keep.push(c);
      else {
        c.el.hidden = true;
        this.free.push(c.el);
        c.el = null;
      }
    }
    for (const c of shown) {
      if (!c.el) {
        c.el = this.element(c);
        keep.push(c);
      }
      c.el.style.transform = c.kind === 'road'
        ? `translate(${c.sx.toFixed(1)}px, ${c.sy.toFixed(1)}px) translate(-50%, -50%) rotate(${c.angle.toFixed(3)}rad)`
        : `translate(${c.sx.toFixed(1)}px, ${c.sy.toFixed(1)}px) translate(-50%, -100%)`;
    }
    this.items = keep;
  }

  dispose() {
    this.release();
    this.root.replaceChildren();
  }
}
