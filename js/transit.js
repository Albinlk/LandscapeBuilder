// Public transport from Malaysia's open data portal (data.gov.my): GTFS timetables published by
// Prasarana, KTMB and myBAS give the stops in an area and how often they are served in the
// weekday morning peak; daily ridership per line; and live bus positions (GTFS-realtime).
// Places outside these feeds keep the OpenStreetMap stops.
import { unzipSync, strFromU8 } from 'fflate';
import { cacheGet, cachePut } from './cache.js';
import { apiFetch, cachedJSON } from './datagov.js';

const API = 'https://api.data.gov.my';
const RIDERSHIP_API = `${API}/data-catalogue/?id=ridership_headline&sort=-date&limit=1`;
const RIDERSHIP_URL = 'https://storage.data.gov.my/transportation/ridership_headline.csv'; // fallback
const KV = [2.6, 100.95, 3.6, 102.0]; // Klang Valley, as [south, west, north, east]
const prasarana = (c) => `${API}/gtfs-static/prasarana?category=${c}`;
const prasaranaLive = (c) => `${API}/gtfs-realtime/vehicle-position/prasarana?category=${c}`;
const mybas = (id, bbox) => ({ id, url: `${API}/gtfs-static/${id}`, live: `${API}/gtfs-realtime/vehicle-position/${id}`, bbox });

// bbox picks which feeds to download for a place; stops are then clipped to the area itself.
export const FEEDS = [
  { id: 'rapid-rail-kl', url: prasarana('rapid-rail-kl'), bbox: KV, rail: true },
  { id: 'rapid-bus-kl', url: prasarana('rapid-bus-kl'), live: prasaranaLive('rapid-bus-kl'), bbox: KV, ridership: 'bus_rkl' },
  { id: 'rapid-bus-mrtfeeder', url: prasarana('rapid-bus-mrtfeeder'), live: prasaranaLive('rapid-bus-mrtfeeder'), bbox: KV, ridership: 'bus_rkl' },
  { id: 'rapid-bus-penang', url: prasarana('rapid-bus-penang'), live: prasaranaLive('rapid-bus-penang'), bbox: [5.1, 100.1, 5.75, 100.65], ridership: 'bus_rpn' },
  { id: 'ktmb', url: `${API}/gtfs-static/ktmb`, bbox: [1.2, 99.6, 6.8, 104.6], rail: true },
  mybas('mybas-johor', [1.25, 103.35, 1.85, 104.15]),
  mybas('mybas-melaka', [2.0, 102.0, 2.5, 102.5]),
  mybas('mybas-ipoh', [4.35, 100.9, 4.9, 101.3]),
  mybas('mybas-seremban-a', [2.5, 101.7, 3.0, 102.15]),
  mybas('mybas-seremban-b', [2.5, 101.7, 3.0, 102.15]),
  mybas('mybas-alor-setar', [5.85, 100.15, 6.4, 100.65]),
  mybas('mybas-kangar', [6.25, 100.05, 6.75, 100.45]),
  mybas('mybas-kota-bharu', [5.85, 102.05, 6.3, 102.5]),
  mybas('mybas-kuala-terengganu', [5.1, 102.9, 5.55, 103.3]),
  mybas('mybas-kuching', [1.3, 110.1, 1.8, 110.6]),
];

// Rail lines in the daily ridership file. The Ampang and Sri Petaling lines share one count, as do
// the Klang Valley Komuter lines; bus feeds report one count for the whole network.
const LINE_RIDERSHIP = {
  AG: 'rail_lrt_ampang', PH: 'rail_lrt_ampang', KJ: 'rail_lrt_kj', KGL: 'rail_mrt_kajang', PYL: 'rail_mrt_pjy',
  MR: 'rail_monorail', SA: 'rail_lrt_shah_alam', KC05_KB18: 'rail_komuter', KA15_KD19: 'rail_komuter',
  '100_47300': 'rail_komuter_utara', '100_9000': 'rail_komuter_utara', ETS: 'rail_ets', SH: 'rail_intercity',
  ERT: 'rail_intercity', ST: 'rail_tebrau',
};

const PEAK = [7 * 3600, 9 * 3600]; // weekday morning peak, seconds after midnight
const FULL_SERVICE = 12; // departures an hour (both directions) that count as frequent service
const CACHE_VERSION = 1;
const STALE_MS = 7 * 24 * 3600e3; // timetables are re-downloaded after a week
const FETCH_TIMEOUT_MS = 60000;

// ---------- CSV ----------

function splitLine(line) {
  if (!line.includes('"')) return line.split(',');
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

// Rows of a CSV file with a column lookup; null when the file is missing.
function table(files, name) {
  const raw = files[name];
  if (!raw) return null;
  const lines = strFromU8(raw).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  const head = splitLine(lines[0]).map((h) => h.trim());
  const col = Object.fromEntries(head.map((h, i) => [h, i]));
  return { col, rows: lines.slice(1).map(splitLine) };
}

const seconds = (t) => {
  const [h, m, s] = (t ?? '').trim().split(':').map(Number);
  return Number.isFinite(h) ? h * 3600 + (m || 0) * 60 + (s || 0) : NaN;
};

// ---------- timetable summary ----------

// Reduces a GTFS zip to what the model needs: every stop with its peak departures an hour, its
// routes, and whether it is a rail station.
function summarise(feed, zip) {
  const want = ['stops.txt', 'routes.txt', 'trips.txt', 'stop_times.txt', 'frequencies.txt', 'calendar.txt'];
  const files = unzipSync(zip, { filter: (f) => want.includes(f.name) });
  const stopsT = table(files, 'stops.txt'), routesT = table(files, 'routes.txt');
  const tripsT = table(files, 'trips.txt'), timesT = table(files, 'stop_times.txt');
  const freqT = table(files, 'frequencies.txt'), calT = table(files, 'calendar.txt');
  if (!stopsT || !timesT) throw new Error(`${feed.id}: no stops or stop times`);

  // Services that run on a weekday. Dates are ignored: some feeds keep expired calendars.
  let weekday = null;
  if (calT && calT.col.monday !== undefined) {
    weekday = new Set(calT.rows.filter((r) => r[calT.col.monday]?.trim() === '1').map((r) => r[calT.col.service_id].trim()));
  }
  const routes = {};
  for (const r of routesT?.rows ?? []) {
    const c = routesT.col;
    routes[r[c.route_id].trim()] = {
      name: (r[c.route_short_name] || r[c.route_long_name] || '').trim(),
      long: (r[c.route_long_name] ?? '').trim(),
      color: (r[c.route_color] ?? '').trim(),
      rail: feed.rail || ['0', '1', '2', '12'].includes((r[c.route_type] ?? '').trim()) && (r[c.category] ?? '').trim() !== 'BRT',
    };
  }
  const trips = new Map(); // weekday trips -> route
  const offDays = new Set(); // trips that only run at weekends
  for (const r of tripsT?.rows ?? []) {
    const c = tripsT.col;
    const id = r[c.trip_id].trim();
    if (weekday && !weekday.has(r[c.service_id]?.trim())) offDays.add(id);
    else trips.set(id, r[c.route_id].trim());
  }
  // Frequency-based trips: departures inside the peak window, from each headway period.
  const freq = new Map();
  for (const r of freqT?.rows ?? []) {
    const c = freqT.col;
    const a = Math.max(PEAK[0], seconds(r[c.start_time])), b = Math.min(PEAK[1], seconds(r[c.end_time]));
    const head = Number(r[c.headway_secs]);
    if (b > a && head > 0) {
      const id = r[c.trip_id].trim();
      freq.set(id, (freq.get(id) ?? 0) + (b - a) / head);
    }
  }
  const perStop = new Map(); // stop_id -> { n: departures in window, routes: Set }
  const c = timesT.col;
  const timeCol = c.departure_time ?? c.arrival_time;
  for (const r of timesT.rows) {
    const trip = r[c.trip_id]?.trim();
    if (offDays.has(trip)) continue;
    const route = trips.get(trip) ?? r[c.route_id]?.trim() ?? '';
    const stop = r[c.stop_id]?.trim();
    let e = perStop.get(stop);
    if (!e) perStop.set(stop, (e = { n: 0, routes: new Set() }));
    e.routes.add(route);
    if (freq.has(trip)) e.n += freq.get(trip);
    else {
      const t = seconds(r[timeCol]);
      if (t >= PEAK[0] && t < PEAK[1]) e.n += 1;
    }
  }
  const sc = stopsT.col;
  const stops = [];
  for (const r of stopsT.rows) {
    const id = r[sc.stop_id]?.trim();
    const lat = Number(r[sc.stop_lat]), lon = Number(r[sc.stop_lon]);
    const e = perStop.get(id);
    if (!e || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const rs = [...e.routes];
    const rail = rs.some((x) => routes[x]?.rail ?? !!feed.rail);
    stops.push([id, (r[sc.stop_name] ?? '').trim(), lat, lon, Math.round((e.n / ((PEAK[1] - PEAK[0]) / 3600)) * 10) / 10, rail ? 1 : 0, rs]);
  }
  return { v: CACHE_VERSION, feed: feed.id, at: Date.now(), routes, stops };
}

// API calls share the data.gov.my rate limiter; other hosts are fetched directly.
async function fetchBytes(url) {
  if (url.startsWith(API)) return apiFetch(url, 'bytes');
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

// A feed's summary: from the cache when fresh, else downloaded; a stale copy beats none.
async function feedSummary(feed, onStatus) {
  const key = `https://realterra.cache/gtfs?v=${CACHE_VERSION}&feed=${feed.id}`;
  let cached = null;
  try { cached = JSON.parse(await cacheGet(key)); } catch { /* none */ }
  if (cached?.v === CACHE_VERSION && Date.now() - cached.at < STALE_MS) return cached;
  try {
    onStatus?.(feed.id);
    const sum = summarise(feed, await fetchBytes(feed.url));
    cachePut(key, JSON.stringify(sum)).catch(() => {});
    return sum;
  } catch (err) {
    if (cached?.v === CACHE_VERSION) return cached;
    throw err;
  }
}

const overlaps = ([s, w, n, e], b) => b.s < n && b.n > s && b.w < e && b.e > w;

// Latest day of daily ridership: { date, counts: { column: riders } }. One row from the API,
// or the last line of the full file if the API is busy.
async function latestRidership() {
  return cachedJSON('https://realterra.cache/ridership-latest', 12 * 3600e3, async () => {
    try {
      const [row] = await apiFetch(RIDERSHIP_API);
      const { date, ...rest } = row;
      return { date, counts: Object.fromEntries(Object.entries(rest).filter(([, v]) => Number.isFinite(v))) };
    } catch (err) {
      console.warn('Ridership API unavailable, using the file', err);
      const lines = strFromU8(await fetchBytes(RIDERSHIP_URL)).trim().split(/\r?\n/);
      const head = lines[0].split(','), last = lines[lines.length - 1].split(',');
      const counts = {};
      head.forEach((h, i) => { if (i && last[i] !== '') counts[h] = Number(last[i]); });
      return { date: last[0], counts };
    }
  });
}

// Stops, lines and ridership for one place, or null where no feed covers it.
// Stops are { x, z, name, perHour, q, rail, routes }; q is 0..1 service level for the model.
export async function loadTransit(frame, onStatus) {
  const feeds = FEEDS.filter((f) => overlaps(f.bbox, frame.bbox));
  if (!feeds.length) return null;
  const h = frame.size / 2;
  const stops = [], lines = new Map(), used = [];
  let failed = 0;
  for (const feed of feeds) {
    let sum;
    try {
      sum = await feedSummary(feed, onStatus);
    } catch (err) {
      console.warn('Transit feed unavailable', feed.id, err);
      failed++;
      continue;
    }
    let any = false;
    for (const [id, name, lat, lon, perHour, rail, routes] of sum.stops) {
      const [x, z] = frame.toLocal(lon, lat);
      if (Math.abs(x) > h || Math.abs(z) > h) continue;
      any = true;
      stops.push({ id, feed: feed.id, name, x, z, perHour, rail: !!rail, routes, q: Math.min(1, perHour / FULL_SERVICE) });
      for (const r of routes) {
        const info = sum.routes[r] ?? { name: r, color: '', rail: !!rail };
        if (!lines.has(`${feed.id}:${r}`)) lines.set(`${feed.id}:${r}`, { id: r, feed: feed.id, ...info, ridershipKey: LINE_RIDERSHIP[r] ?? feed.ridership ?? null });
      }
    }
    if (any) used.push(feed);
  }
  if (!used.length && failed === feeds.length) throw new Error('timetables unavailable');
  let ridership = null;
  if (used.length) {
    try { ridership = await latestRidership(); } catch (err) { console.warn('Ridership unavailable', err); }
  }
  return { stops, lines: [...lines.values()], feeds: used, ridership, failed };
}

// ---------- live vehicle positions (GTFS-realtime protobuf) ----------

// Just enough protobuf to read FeedMessage > FeedEntity > VehiclePosition.
function fields(buf, start, end, onField) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = start;
  const varint = () => {
    let v = 0, mul = 1, b;
    do {
      b = buf[p++];
      v += (b & 127) * mul;
      mul *= 128;
    } while (b & 128 && p < end);
    return v;
  };
  while (p < end) {
    const tag = varint();
    const field = Math.floor(tag / 8), type = tag & 7;
    if (type === 0) onField(field, 'varint', varint());
    else if (type === 1) { onField(field, 'fixed64', view.getFloat64(p, true)); p += 8; } else if (type === 2) {
      const len = varint();
      onField(field, 'bytes', [p, p + len]);
      p += len;
    } else if (type === 5) { onField(field, 'fixed32', view.getFloat32(p, true)); p += 4; } else break; // groups: not used by GTFS-rt
  }
}

const text = (buf, [a, b]) => new TextDecoder().decode(buf.subarray(a, b));

export function decodeVehicles(buf) {
  const out = [];
  fields(buf, 0, buf.length, (f, type, v) => {
    if (f !== 2 || type !== 'bytes') return; // FeedEntity
    let veh = null, entityId = '';
    fields(buf, v[0], v[1], (ef, et, ev) => {
      if (ef === 1 && et === 'bytes') entityId = text(buf, ev);
      if (ef !== 4 || et !== 'bytes') return; // VehiclePosition
      veh = { id: '', route: '', trip: '', lat: NaN, lon: NaN, bearing: NaN, speed: NaN, time: 0, label: '' };
      fields(buf, ev[0], ev[1], (vf, vt, vv) => {
        if (vf === 1 && vt === 'bytes') {
          fields(buf, vv[0], vv[1], (tf, tt, tv) => {
            if (tf === 1 && tt === 'bytes') veh.trip = text(buf, tv);
            if (tf === 5 && tt === 'bytes') veh.route = text(buf, tv);
          });
        } else if (vf === 2 && vt === 'bytes') {
          fields(buf, vv[0], vv[1], (pf, pt, pv) => {
            if (pt !== 'fixed32') return;
            if (pf === 1) veh.lat = pv;
            else if (pf === 2) veh.lon = pv;
            else if (pf === 3) veh.bearing = pv;
            else if (pf === 5) veh.speed = pv;
          });
        } else if (vf === 5 && vt === 'varint') veh.time = vv;
        else if (vf === 8 && vt === 'bytes') {
          fields(buf, vv[0], vv[1], (df, dt, dv) => {
            if (df === 1 && dt === 'bytes') veh.id = text(buf, dv);
            if (df === 2 && dt === 'bytes') veh.label = text(buf, dv);
          });
        }
      });
    });
    if (veh && Number.isFinite(veh.lat) && Number.isFinite(veh.lon)) {
      veh.id ||= entityId;
      out.push(veh);
    }
  });
  return out;
}

// Polls the live feeds that cover a place. onUpdate gets vehicles inside the area as
// { key, x, z, bearing, route, time } plus the poll time. The realtime API allows 4 requests a
// minute, so feeds are polled once a minute, and less often after the API says it is busy.
const LIVE_MS = 60000, LIVE_MAX_MS = 5 * 60000;

export class LiveVehicles {
  constructor(feeds, frame, onUpdate, periodMs = LIVE_MS) {
    Object.assign(this, { feeds: feeds.filter((f) => f.live).slice(0, 3), frame, onUpdate, periodMs, timer: null, stopped: true });
  }

  get available() {
    return this.feeds.length > 0;
  }

  start() {
    if (!this.available || !this.stopped) return;
    this.stopped = false;
    this.poll();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async poll() {
    const h = this.frame.size / 2;
    const list = [];
    let ok = 0, busy = false;
    await Promise.all(this.feeds.map(async (feed) => {
      try {
        const vs = decodeVehicles(await fetchBytes(feed.live));
        ok++;
        for (const v of vs) {
          const [x, z] = this.frame.toLocal(v.lon, v.lat);
          if (Math.abs(x) > h || Math.abs(z) > h) continue;
          list.push({ key: `${feed.id}:${v.id}`, feed: feed.id, x, z, bearing: v.bearing, route: v.route, time: v.time });
        }
      } catch (err) {
        if (err.status === 429) busy = true;
        console.warn('Live positions unavailable', feed.id, err);
      }
    }));
    if (this.stopped) return;
    this.periodMs = busy ? Math.min(LIVE_MAX_MS, this.periodMs * 2) : LIVE_MS;
    this.onUpdate(list, { at: Date.now(), ok: ok > 0, next: this.periodMs });
    this.timer = setTimeout(() => this.poll(), this.periodMs);
  }
}
