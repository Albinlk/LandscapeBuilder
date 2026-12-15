// Agent-based commute view: sampled trips are routed over the real OSM road network with A* and
// animated as pedestrians, buses, cars and motorcycles, and their routes are summed into per-road
// traffic loads.
//
// Vehicles use the drive network (roads open to cars, one-way rules respected) and keep to their
// side of the road in a lane: the left in countries that drive on the left. Pedestrians use the
// walk network (footways, paths and the pavements of ordinary roads, never motorways). Each agent
// drives a loop, out to work and back home, so nobody reverses down a one-way street, and slows
// behind the vehicle ahead instead of passing through it.
import * as THREE from 'three';
import { vehicleGeometry, vehicleMaterial, VEHICLE_KINDS, CAR_COLOURS, SHIRT_COLOURS, BUS_COLOUR } from './vehicles.js';

const MAX_AGENTS = 240;
const BUCKET = 60; // metres, spatial hash for nearest-node lookup
const TIME_SCALE = 4; // the animation runs this many times faster than real time
const WALK_KMH = 5 * 1.6; // walkers a little faster than real so they are seen to move
const ROAD_KMH = {
  motorway: 90, trunk: 70, primary: 55, secondary: 45, tertiary: 40, motorway_link: 50, trunk_link: 45,
  primary_link: 40, secondary_link: 35, tertiary_link: 30, unclassified: 35, residential: 30, living_street: 15, service: 15,
};
const MODE_SPEED = { car: 1, motorbike: 1.05, bus: 0.8 }; // buses stop often
const LENGTH = { sedan: 4.6, hatchback: 3.9, motorbike: 2, bus: 12, walker: 0.5 };
const DENSE = 6; // metres between path points, so vehicles follow the terrain and road heights
const SIDEWALK = 0.9; // metres beyond the kerb
const TURN_RATE = 9; // how quickly the heading follows the road (per second)
const FOLLOW_GAP = 2.5; // metres kept to the vehicle ahead
const CELL = 25; // spatial hash for car-following

// Countries that drive on the left, roughly by area: UK and Ireland, Cyprus and Malta, South and
// Southeast Asia (India, Pakistan, Sri Lanka, Bangladesh, Nepal, Thailand, Malaysia, Singapore,
// Brunei, Indonesia), Hong Kong and Macau, Japan, Australia, New Zealand, southern and East Africa.
const LEFT_HAND = [
  [49.8, -11, 61, 2], [34.5, 32.2, 35.8, 34.7], [35.7, 14.1, 36.1, 14.6], [5.8, 60.8, 37, 92.7], [5.5, 92.7, 20.5, 105.7],
  [-11.2, 95, 7.5, 141.2], [22.1, 113.8, 22.6, 114.5], [24, 122.9, 46, 146], [-44, 112, -10, 154], [-47.5, 166, -34, 179],
  [-35, 11.5, -17, 41], [-12, 29, 5, 42],
];
export const drivesOnLeft = (lat, lon) => LEFT_HAND.some(([s, w, n, e]) => lat >= s && lat <= n && lon >= w && lon <= e);

class MinHeap {
  constructor() {
    this.k = [];
    this.v = [];
  }

  get size() {
    return this.k.length;
  }

  push(key, val) {
    const { k, v } = this;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }

  pop() {
    const { k, v } = this;
    const top = v[0];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Largest strongly connected component of a directed graph (Kosaraju, without recursion).
// adj[n] lists [to, segment, direction, cost] entries. Returns a 0/1 mark per node.
function largestComponent(adj, n) {
  const order = [], seen = new Uint8Array(n);
  for (let r = 0; r < n; r++) {
    if (seen[r] || !adj[r].length) continue;
    const stack = [r], pos = [0];
    seen[r] = 1;
    while (stack.length) {
      const v = stack[stack.length - 1], k = pos[pos.length - 1];
      if (k < adj[v].length) {
        pos[pos.length - 1] = k + 4;
        const m = adj[v][k];
        if (!seen[m]) {
          seen[m] = 1;
          stack.push(m);
          pos.push(0);
        }
      } else {
        order.push(v);
        stack.pop();
        pos.pop();
      }
    }
  }
  const rev = Array.from({ length: n }, () => []);
  for (let v = 0; v < n; v++) for (let k = 0; k < adj[v].length; k += 4) rev[adj[v][k]].push(v);
  const comp = new Int32Array(n).fill(-1);
  let best = -1, bestSize = 0, c = 0;
  for (let i = order.length - 1; i >= 0; i--) {
    const r = order[i];
    if (comp[r] >= 0) continue;
    let size = 0;
    const stack = [r];
    comp[r] = c;
    while (stack.length) {
      const v = stack.pop();
      size++;
      for (const m of rev[v]) {
        if (comp[m] < 0) {
          comp[m] = c;
          stack.push(m);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = c;
    }
    c++;
  }
  return Uint8Array.from(comp, (x) => (x === best ? 1 : 0));
}

export class Agents {
  constructor(world) {
    this.world = world;
    this.version = -1;
    this.list = [];
    this.queue = [];
    this.loads = null;
    this.leftHand = drivesOnLeft(world.frame.lat, world.frame.lon);
    // One instanced mesh per model; `mesh` is their group, so callers can hide them together.
    this.mesh = new THREE.Group();
    const mat = vehicleMaterial();
    this.models = Object.fromEntries(VEHICLE_KINDS.map((kind) => {
      const m = new THREE.InstancedMesh(vehicleGeometry(kind), mat, MAX_AGENTS);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = true;
      this.mesh.add(m);
      return [kind, m];
    }));
    world.group.add(this.mesh);
  }

  // Which model and paint an agent gets. Car trips are mostly cars, with motorcycles as common
  // as they are on Malaysian roads; choices are fixed by the agent's number so they do not flicker.
  look(mode, i) {
    const r = (i * 0.754877666) % 1;
    if (mode === 'walk') return ['walker', SHIRT_COLOURS[i % SHIRT_COLOURS.length]];
    if (mode === 'transit') return ['bus', BUS_COLOUR];
    const kind = r < 0.22 ? 'motorbike' : r < 0.6 ? 'hatchback' : 'sedan';
    return [kind, CAR_COLOURS[(i * 7) % CAR_COLOURS.length]];
  }

  // ---------- networks ----------

  // OSM ways share nodes at junctions, so equal coordinates join the network. Every road piece
  // between two points is a segment; the drive and walk graphs list which segments each mode may
  // use and in which direction.
  ensureGraph() {
    if (this.version === this.world.linesVersion) return;
    this.version = this.world.linesVersion;
    const w = this.world;
    const ids = new Map();
    const xs = [], zs = [];
    const node = (p) => {
      const key = `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
      let n = ids.get(key);
      if (n === undefined) {
        n = xs.length;
        ids.set(key, n);
        xs.push(p[0]);
        zs.push(p[1]);
      }
      return n;
    };
    const segs = [];
    w.osm.lines.forEach((L, li) => {
      if (L.type !== 'road') return;
      const lift = w.lineStyle(L).lift;
      for (let i = 1; i < L.pts.length; i++) {
        const a = node(L.pts[i - 1]), b = node(L.pts[i]);
        if (a === b) continue;
        segs.push({
          a, b, len: Math.hypot(xs[b] - xs[a], zs[b] - zs[a]), li, pi: i - 1, lift,
          w: L.width, lanes: L.lanes ?? 2, oneway: L.oneway ?? 0, bridge: !!L.bridge,
          car: L.car ?? true, foot: L.foot ?? true, kmh: ROAD_KMH[L.cls] ?? 30,
        });
      }
    });
    const n = xs.length;
    const drive = Array.from({ length: n }, () => []), walk = Array.from({ length: n }, () => []);
    segs.forEach((s, k) => {
      // Entries are [to, segment, direction, cost]: drive cost is travel time, walk cost distance.
      if (s.car) {
        const t = s.len / s.kmh;
        if (s.oneway >= 0) drive[s.a].push(s.b, k, 1, t);
        if (s.oneway <= 0) drive[s.b].push(s.a, k, -1, t);
      }
      if (s.foot) {
        walk[s.a].push(s.b, k, 1, s.len);
        walk[s.b].push(s.a, k, -1, s.len);
      }
    });
    // Trips start and end only in the largest part of each network where every node can reach
    // every other, so a route out always has a route back (roads cut at the map edge and one-way
    // stubs would otherwise strand agents).
    const buckets = (adj) => {
      const keep = largestComponent(adj, n);
      const map = new Map();
      for (let i = 0; i < n; i++) {
        if (!keep[i]) continue;
        const key = `${Math.floor(xs[i] / BUCKET)},${Math.floor(zs[i] / BUCKET)}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(i);
      }
      return map;
    };
    Object.assign(this, {
      xs, zs, segs,
      graphs: {
        drive: { adj: drive, buckets: buckets(drive), maxSpeed: Math.max(...Object.values(ROAD_KMH)) },
        walk: { adj: walk, buckets: buckets(walk), maxSpeed: 1 },
      },
      g: new Float64Array(n), came: new Int32Array(n), cameSeg: new Int32Array(n), cameDir: new Int8Array(n),
      seen: new Uint32Array(n), closed: new Uint32Array(n), run: 0,
    });
  }

  // Road height at a bridge's vertices, as the road ribbons are drawn: a straight deck between
  // the two ends, never below the ground under it.
  bridgeHeights(L, lift) {
    const w = this.world, pts = L.pts;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[cum.length - 1] || 1;
    const yA = w.yAt(pts[0][0], pts[0][1]), yB = w.yAt(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    return Float32Array.from(pts, ([x, z], i) => Math.max(yA + (yB - yA) * cum[i] / total + 1.2, w.yAt(x, z)) + lift);
  }

  nearest(x, z, graph) {
    const bx = Math.floor(x / BUCKET), bz = Math.floor(z / BUCKET);
    let best = -1, bd = Infinity;
    for (let r = 0; r <= 8; r++) {
      for (let i = -r; i <= r; i++) {
        for (let j = -r; j <= r; j++) {
          if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
          for (const n of graph.buckets.get(`${bx + i},${bz + j}`) ?? []) {
            const d = Math.hypot(this.xs[n] - x, this.zs[n] - z);
            if (d < bd) { bd = d; best = n; }
          }
        }
      }
      if (best >= 0 && bd < r * BUCKET) break;
    }
    return best;
  }

  // A* over one network; returns the route as [segment, direction] steps, or null.
  route(s, t, graph) {
    const { xs, zs, g, came, cameSeg, cameDir, seen, closed } = this;
    const { adj, maxSpeed } = graph;
    const run = ++this.run;
    const heur = (n) => Math.hypot(xs[n] - xs[t], zs[n] - zs[t]) / maxSpeed;
    const heap = new MinHeap();
    seen[s] = run;
    g[s] = 0;
    came[s] = -1;
    heap.push(heur(s), s);
    for (let iter = 0; heap.size && iter < 60000; iter++) {
      const n = heap.pop();
      if (n === t) {
        const steps = [];
        for (let m = t; came[m] !== -1; m = came[m]) steps.push([cameSeg[m], cameDir[m]]);
        return steps.reverse();
      }
      if (closed[n] === run) continue;
      closed[n] = run;
      const a = adj[n];
      for (let k = 0; k < a.length; k += 4) {
        const m = a[k], ng = g[n] + a[k + 3];
        if (seen[m] !== run || ng < g[m]) {
          seen[m] = run;
          g[m] = ng;
          came[m] = n;
          cameSeg[m] = a[k + 1];
          cameDir[m] = a[k + 2];
          heap.push(ng + heur(m), m);
        }
      }
    }
    return null;
  }

  // ---------- paths ----------

  // How far from a segment's centre line an agent travels, towards its kerb side. Vehicles use a
  // lane on their side of the road (the kerb lane for buses and motorcycles); walkers use the
  // pavement, or the middle of a footway.
  laneOffset(seg, agent) {
    if (agent.kind === 'walker') return seg.car ? (seg.w / 2 + SIDEWALK) * agent.side : 0;
    const total = Math.max(1, seg.lanes);
    const mine = seg.oneway ? total : Math.max(1, Math.round(total / 2));
    const laneW = seg.w / (seg.oneway ? total : Math.max(2, total));
    const k = Math.min(agent.lane, mine - 1);
    const kerbHug = agent.kind === 'motorbike' ? laneW * 0.25 : 0;
    return seg.oneway ? seg.w / 2 - laneW * (k + 0.5) + kerbHug : Math.max(laneW / 2, seg.w / 2 - laneW * (k + 0.5)) + kerbHug;
  }

  // Road surface height under a point on a segment's centre line.
  roadY(step, cx, cz) {
    const seg = this.segs[step.seg];
    const w = this.world;
    const ys = seg.bridge ? this.lineY.get(seg.li) : null;
    if (ys) {
      const L = w.osm.lines[seg.li];
      const [ax, az] = L.pts[seg.pi], [bx, bz] = L.pts[seg.pi + 1];
      const len2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
      const u = Math.min(1, Math.max(0, ((cx - ax) * (bx - ax) + (cz - az) * (bz - az)) / len2));
      return ys[seg.pi] + (ys[seg.pi + 1] - ys[seg.pi]) * u + 0.05;
    }
    const ox = step.nx * seg.w / 2, oz = step.nz * seg.w / 2;
    return Math.max(w.yAt(cx, cz), w.yAt(cx + ox, cz + oz), w.yAt(cx - ox, cz - oz)) + seg.lift + 0.05;
  }

  // Turns route steps into a closed loop of points in the agent's lane, joined at corners, every
  // few metres, with heights, headings and speed limits ready for the animation.
  buildPath(route, agent) {
    const { xs, zs, segs } = this;
    const kerb = agent.kind === 'walker' || this.leftHand ? 1 : -1;
    const steps = route.map(([si, dir]) => {
      const s = segs[si];
      const [a, b] = dir > 0 ? [s.a, s.b] : [s.b, s.a];
      const dx = (xs[b] - xs[a]) / s.len, dz = (zs[b] - zs[a]) / s.len;
      // Left of the direction of travel, seen from above (x east, z south); right where traffic keeps right.
      const nx = dz * kerb, nz = -dx * kerb;
      return { seg: si, a, b, dx, dz, nx, nz, off: this.laneOffset(s, agent) };
    });
    // Corners: where the offset lines of two steps meet, or both ends when that is far away.
    const pts = []; // [x, z, step]
    steps.forEach((st, i) => {
      const ax = xs[st.a] + st.nx * st.off, az = zs[st.a] + st.nz * st.off;
      if (i === 0) {
        pts.push([ax, az, 0]);
        return;
      }
      const pv = steps[i - 1];
      const bx = xs[pv.b] + pv.nx * pv.off, bz = zs[pv.b] + pv.nz * pv.off;
      const cross = pv.dx * st.dz - pv.dz * st.dx;
      if (Math.abs(cross) < 0.05) {
        pts.push([(ax + bx) / 2, (az + bz) / 2, i]);
        return;
      }
      const t = ((ax - bx) * st.dz - (az - bz) * st.dx) / cross;
      const ix = bx + pv.dx * t, iz = bz + pv.dz * t;
      if (Math.hypot(ix - bx, iz - bz) > Math.max(4, 2 * Math.max(Math.abs(st.off), Math.abs(pv.off)))) {
        pts.push([bx, bz, i - 1], [ax, az, i]);
      } else pts.push([ix, iz, i]);
    });
    const last = steps[steps.length - 1];
    pts.push([xs[last.b] + last.nx * last.off, zs[last.b] + last.nz * last.off, steps.length - 1]);

    // Every few metres, ending back at the start (a turn at home closes the loop).
    const X = [], Z = [], S = [];
    for (let i = 0; i < pts.length; i++) {
      const [x0, z0, s0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length];
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / DENSE));
      for (let k = 0; k < n; k++) {
        X.push(x0 + (x1 - x0) * k / n);
        Z.push(z0 + (z1 - z0) * k / n);
        S.push(s0);
      }
    }
    X.push(pts[0][0]);
    Z.push(pts[0][1]);
    S.push(0);
    const N = X.length;
    const path = {
      steps, x: Float32Array.from(X), z: Float32Array.from(Z), step: Uint32Array.from(S),
      y: new Float32Array(N), cum: new Float32Array(N), yaw: new Float32Array(N), speed: new Float32Array(N),
    };
    const modeK = MODE_SPEED[agent.kind === 'bus' || agent.kind === 'motorbike' ? agent.kind : 'car'];
    for (let i = 0; i < N; i++) {
      if (i) path.cum[i] = path.cum[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]);
      const j = i < N - 1 ? i : i - 1; // heading of the piece starting here
      path.yaw[i] = Math.atan2(-(Z[j + 1] - Z[j]), X[j + 1] - X[j]);
      const kmh = agent.kind === 'walker' ? WALK_KMH : segs[steps[S[i]].seg].kmh * modeK;
      path.speed[i] = (kmh / 3.6) * TIME_SCALE;
    }
    this.placeHeights(path);
    return path;
  }

  placeHeights(path) {
    for (let i = 0; i < path.x.length; i++) {
      const st = path.steps[path.step[i]];
      // The height comes from the centre line point beside this lane point.
      path.y[i] = this.roadY(st, path.x[i] - st.nx * st.off, path.z[i] - st.nz * st.off);
    }
  }

  // Bridge deck heights by line, redone whenever the terrain under them may have changed.
  measureBridges() {
    this.lineY = new Map();
    this.world.osm.lines.forEach((L, li) => {
      if (L.type === 'road' && L.bridge) this.lineY.set(li, this.bridgeHeights(L, this.world.lineStyle(L).lift));
    });
  }

  // After the terrain or the height exaggeration changes.
  rebase() {
    if (!this.segs) return;
    this.measureBridges();
    for (const a of this.list) this.placeHeights(a.path);
  }

  // ---------- trips ----------

  setTrips(trips) {
    this.ensureGraph();
    this.measureBridges();
    this.queue = trips.slice(0, MAX_AGENTS);
    this.list = [];
    this.loads = new Float32Array(this.segs.length);
    for (const m of Object.values(this.models)) m.count = 0;
    this.settled = false;
    this.spawned = 0;
  }

  // Routes one trip out and back on its network. Trips with no route there are left out rather
  // than drawn across fields and buildings.
  spawn(trip) {
    const i = this.spawned++;
    if (!this.segs.length) return;
    const walk = trip.mode === 'walk';
    const graph = this.graphs[walk ? 'walk' : 'drive'];
    const s = this.nearest(trip.ox, trip.oz, graph), t = this.nearest(trip.dx, trip.dz, graph);
    if (s < 0 || t < 0 || s === t) return;
    const out = this.route(s, t, graph);
    if (!out?.length) return;
    // Walkers simply come back the same way; vehicles need a route that obeys one-way streets.
    const back = walk ? out.slice().reverse().map(([seg, dir]) => [seg, -dir]) : this.route(t, s, graph);
    if (!back?.length) return;
    if (!walk) for (const [seg] of out) this.loads[seg]++;
    const [kind, colour] = this.look(trip.mode, i);
    const agent = {
      kind, mode: trip.mode,
      side: (i * 0.618) % 1 < 0.5 ? 1 : -1, // which pavement a walker uses
      lane: kind === 'bus' || kind === 'motorbike' ? 0 : Math.floor(((i * 0.414) % 1) * 3),
    };
    const path = this.buildPath(out.concat(back), agent);
    const total = path.cum[path.cum.length - 1];
    if (!(total > 1)) return;
    const model = this.models[kind];
    const slot = model.count++;
    Object.assign(agent, {
      path, total, model, slot, len: LENGTH[kind], vary: 0.85 + ((i * 0.37) % 0.3),
      t: ((i * 0.6180339) % 1) * total, idx: 0, v: 0,
    });
    while (agent.idx < path.cum.length - 2 && path.cum[agent.idx + 1] <= agent.t) agent.idx++;
    agent.yaw = path.yaw[agent.idx];
    agent.x = path.x[agent.idx];
    agent.z = path.z[agent.idx];
    this.list.push(agent);
    model.setColorAt(slot, _c.setHex(colour));
    model.instanceColor.needsUpdate = true;
  }

  // ---------- animation ----------

  // Routes queued trips within a small time budget, then moves everyone. Returns true the frame
  // the last queued trip is routed, so the caller can redraw the traffic overlay once.
  update(dt) {
    let justSettled = false;
    if (this.queue.length) {
      const start = performance.now();
      while (this.queue.length && performance.now() - start < 6) this.spawn(this.queue.shift());
      if (!this.queue.length) justSettled = true;
    }
    const k = Math.max(1, this.world.S / 2000); // real size; doubled on 4 km maps to stay visible
    const hash = this.followHash();
    const turn = 1 - Math.exp(-TURN_RATE * dt);
    for (const a of this.list) {
      const p = a.path;
      let v = p.speed[a.idx] * a.vary;
      if (a.kind !== 'walker') v *= this.followFactor(a, hash, k);
      a.v = v;
      a.t += v * dt;
      if (a.t >= a.total) {
        a.t -= a.total;
        a.idx = 0;
      }
      while (a.idx < p.cum.length - 2 && p.cum[a.idx + 1] <= a.t) a.idx++;
      const i = a.idx;
      const f = (a.t - p.cum[i]) / ((p.cum[i + 1] - p.cum[i]) || 1);
      a.x = p.x[i] + (p.x[i + 1] - p.x[i]) * f;
      a.z = p.z[i] + (p.z[i + 1] - p.z[i]) * f;
      a.yaw += wrapAngle(p.yaw[i] - a.yaw) * turn;
      _q.setFromAxisAngle(_up, a.yaw);
      _p.set(a.x, p.y[i] + (p.y[i + 1] - p.y[i]) * f, a.z);
      _s.setScalar(k);
      a.model.setMatrixAt(a.slot, _m.compose(_p, _q, _s));
    }
    for (const m of Object.values(this.models)) m.instanceMatrix.needsUpdate = true;
    return justSettled;
  }

  // Vehicles by grid cell, from where they were last frame.
  followHash() {
    const hash = new Map();
    for (const a of this.list) {
      if (a.kind === 'walker') continue;
      const key = Math.floor(a.x / CELL) * 73856093 ^ Math.floor(a.z / CELL);
      let list = hash.get(key);
      if (!list) hash.set(key, (list = []));
      list.push(a);
    }
    return hash;
  }

  // 0..1: how much of its speed a vehicle keeps behind the nearest vehicle ahead in its lane.
  followFactor(a, hash, k) {
    const hx = Math.cos(a.yaw), hz = -Math.sin(a.yaw);
    const cx = Math.floor(a.x / CELL), cz = Math.floor(a.z / CELL);
    let factor = 1;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const b of hash.get((cx + i) * 73856093 ^ (cz + j)) ?? []) {
          if (b === a) continue;
          const dx = b.x - a.x, dz = b.z - a.z;
          const ahead = dx * hx + dz * hz;
          if (ahead <= 0) continue;
          if (Math.abs(dx * hz - dz * hx) > 1.6 * k) continue; // another lane
          if (Math.cos(b.yaw - a.yaw) < 0.7) continue; // crossing or oncoming
          const gap = ahead - (a.len + b.len) * k / 2 - FOLLOW_GAP * k;
          factor = Math.min(factor, Math.max(0, gap / (8 * k)));
        }
      }
    }
    return factor;
  }

  drawLoads(ctx, k, h) {
    if (!this.loads) return;
    const { xs, zs, segs, loads } = this;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(30, 34, 40, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const s of segs) {
      if (!s.car) continue;
      ctx.moveTo((xs[s.a] + h) * k, (zs[s.a] + h) * k);
      ctx.lineTo((xs[s.b] + h) * k, (zs[s.b] + h) * k);
    }
    ctx.stroke();
    let max = 0;
    for (const v of loads) if (v > max) max = v;
    if (!max) return;
    segs.forEach((s, e) => {
      if (!loads[e]) return;
      const t = loads[e] / max;
      ctx.strokeStyle = `hsl(${Math.round(120 * (1 - t))}, 85%, 48%)`;
      ctx.lineWidth = 3 + 10 * Math.sqrt(t);
      ctx.beginPath();
      ctx.moveTo((xs[s.a] + h) * k, (zs[s.a] + h) * k);
      ctx.lineTo((xs[s.b] + h) * k, (zs[s.b] + h) * k);
      ctx.stroke();
    });
  }
}
