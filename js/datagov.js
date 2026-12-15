// Malaysia's open data API (api.data.gov.my, documented at developer.data.gov.my): weather
// forecasts and warnings from MET Malaysia, and household income by district from DOSM.
// Each API family allows 4 requests a minute per client, so every call goes through a small
// queue, and answers are cached for as long as the data stays current.
import { cacheGet, cachePut } from './cache.js';

const API = 'https://api.data.gov.my';
const PER_MINUTE = 4;
const RETRY_MS = 20000;
const TIMEOUT_MS = 60000;

// ---------- rate-limited fetch ----------

const windows = new Map(); // API family -> start times of recent requests

// gtfs-static, gtfs-realtime, weather, data-catalogue, opendosm.
const family = (url) => new URL(url).pathname.split('/').filter(Boolean)[0] ?? '';

async function slot(fam) {
  for (;;) {
    const now = Date.now();
    const recent = (windows.get(fam) ?? []).filter((t) => now - t < 60000);
    windows.set(fam, recent);
    if (recent.length < PER_MINUTE) {
      recent.push(now);
      return;
    }
    await new Promise((r) => setTimeout(r, 60000 - (now - recent[0]) + 50));
  }
}

// GET with the per-family limit; a 429 waits and tries once more. type: 'json' or 'bytes'.
export async function apiFetch(url, type = 'json') {
  const fam = family(url);
  for (let attempt = 0; ; attempt++) {
    await slot(fam);
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 429 && attempt === 0) {
      const wait = Number(res.headers.get('Retry-After')) * 1000 || RETRY_MS;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) {
      const err = new Error(`${new URL(url).host} returned ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return type === 'bytes' ? new Uint8Array(await res.arrayBuffer()) : res.json();
  }
}

// JSON kept for maxAgeMs; a stale copy is used when the API cannot be reached.
export async function cachedJSON(key, maxAgeMs, load) {
  let hit = null;
  try { hit = JSON.parse(await cacheGet(key)); } catch { /* none */ }
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.data;
  try {
    const data = await load();
    cachePut(key, JSON.stringify({ at: Date.now(), data })).catch(() => {});
    return data;
  } catch (err) {
    if (hit) return hit.data;
    throw err;
  }
}

// ---------- where is this place? ----------

// ISO 3166-2:MY codes, named as in MET forecasts and in DOSM district tables.
const STATES = {
  'MY-01': ['Johor'], 'MY-02': ['Kedah'], 'MY-03': ['Kelantan'], 'MY-04': ['Melaka'], 'MY-05': ['Negeri Sembilan'],
  'MY-06': ['Pahang'], 'MY-07': ['Pulau Pinang', 'Penang'], 'MY-08': ['Perak'], 'MY-09': ['Perlis'], 'MY-10': ['Selangor'],
  'MY-11': ['Terengganu'], 'MY-12': ['Sabah'], 'MY-13': ['Sarawak'], 'MY-14': ['WP Kuala Lumpur', 'Kuala Lumpur'],
  'MY-15': ['WP Labuan', 'Labuan'], 'MY-16': ['WP Putrajaya', 'Putrajaya'],
};
// Federal territories and Perlis have no districts; DOSM lists them under these names.
const DOSM_DISTRICT = { 'MY-14': 'W.P. Kuala Lumpur', 'MY-15': 'W.P. Labuan', 'MY-16': 'W.P. Putrajaya', 'MY-09': 'Perlis' };

const norm = (s) => (s ?? '').toLowerCase().replace(/[^a-z]/g, '');

// Town, district and state names around a point (Nominatim, OpenStreetMap's geocoder).
async function placeNames(lat, lon) {
  const key = `https://realterra.cache/reverse?v=2&lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`;
  return cachedJSON(key, 90 * 24 * 3600e3, async () => {
    // Malay names, as MET and DOSM use them (Timur Laut, not North-East).
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&addressdetails=1&accept-language=ms&lat=${lat}&lon=${lon}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Place lookup failed (${res.status})`);
    const a = (await res.json()).address ?? {};
    const iso = a['ISO3166-2-lvl4'] ?? '';
    return {
      country: a.country_code ?? '',
      local: [a.quarter, a.suburb, a.neighbourhood, a.city_district, a.town, a.city, a.municipality, a.village].filter(Boolean),
      district: a.district ?? a.county ?? '',
      state: STATES[iso]?.[0] ?? a.state ?? '',
      stateAliases: STATES[iso] ?? (a.state ? [a.state] : []),
      dosmDistrict: DOSM_DISTRICT[iso] ?? a.district ?? a.county ?? '',
    };
  });
}

// ---------- weather ----------

// The 7-day forecast for every location, refreshed every three hours.
async function allForecasts() {
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // Malaysian date
  const slotKey = `${today}-${Math.floor(new Date().getUTCHours() / 3)}`;
  return cachedJSON(`https://realterra.cache/forecast?slot=${slotKey}`, 3 * 3600e3,
    () => apiFetch(`${API}/weather/forecast/?date_start=${today}@date&limit=5000`));
}

// Town first, then district, then state: the most local forecast MET publishes for the place.
function pickLocation(rows, place) {
  const locs = new Map();
  for (const r of rows) locs.set(r.location.location_id, r.location.location_name);
  const find = (prefixes, names) => {
    for (const name of names) {
      for (const [id, n] of locs) if (prefixes.some((p) => id.startsWith(p)) && norm(n) === norm(name)) return { id, name: n };
    }
    return null;
  };
  return find(['Tn'], place.local) ?? find(['Ds', 'Dv'], [place.district, ...place.local]) ?? find(['St'], place.stateAliases);
}

// MET forecast phrases are Malay; English is built from their parts.
const BASE = [['tiada hujan', 'No rain'], ['mendung', 'Cloudy'], ['ribut petir', 'Thunderstorms'], ['hujan', 'Rain'], ['berjerebu', 'Hazy']];
const EXTENT = [['di satu dua tempat', 'isolated'], ['di beberapa tempat', 'scattered'], ['di kebanyakan tempat', 'widespread'], ['menyeluruh', 'general']];
const AREA = [['di kawasan pantai', 'coastal areas'], ['di kawasan pedalaman', 'inland areas']];
const WHEN = { pagi: 'morning', petang: 'afternoon', malam: 'night', 'sepanjang hari': 'all day' };

export function forecastText(phrase, lang) {
  if (lang === 'ms' || !phrase) return phrase ?? '';
  const p = phrase.toLowerCase();
  const base = BASE.find(([k]) => p.startsWith(k));
  if (!base) return phrase;
  const extent = EXTENT.find(([k]) => p.includes(k));
  const area = AREA.find(([k]) => p.includes(k));
  let s = extent ? `${extent[1][0].toUpperCase()}${extent[1].slice(1)} ${base[1].toLowerCase()}` : base[1];
  if (area) s += `, ${area[1]}`;
  return s;
}

export function whenText(when, lang) {
  if (lang === 'ms' || !when) return when ?? '';
  return when.toLowerCase().split(' dan ').map((w) => WHEN[w.trim()] ?? w).join(' and ');
}

export function forecastIcon(phrase) {
  const p = (phrase ?? '').toLowerCase();
  if (p.startsWith('ribut petir')) return '⛈️';
  if (p.startsWith('hujan')) return /menyeluruh|kebanyakan/.test(p) || p === 'hujan' ? '🌧️' : '🌦️';
  if (p.startsWith('berjerebu')) return '🌫️';
  if (p.startsWith('mendung')) return '☁️';
  return '☀️';
}

// How a forecast phrase looks overhead: the share of sky under cloud, how grey the cloud is, how
// thick the haze is (times normal), a yellow-grey haze tint for smoke haze (jerebu), how hard it
// rains (share of drops, 0..1) and whether there is lightning.
export function forecastSky(phrase) {
  const p = (phrase ?? '').toLowerCase();
  const extent = /menyeluruh|kebanyakan/.test(p) ? 1 : /beberapa/.test(p) ? 0.6 : /satu dua/.test(p) ? 0.3 : 1;
  if (p.startsWith('ribut petir')) return { cover: 0.6 + 0.35 * extent, grey: 0.45 + 0.4 * extent, haze: 1.6, tint: 0, rain: 0.4 + 0.6 * extent, storm: true };
  if (p.startsWith('hujan')) return { cover: 0.55 + 0.4 * extent, grey: 0.3 + 0.4 * extent, haze: 1.5, tint: 0, rain: 0.3 + 0.7 * extent, storm: false };
  if (p.startsWith('mendung')) return { cover: 0.85, grey: 0.35, haze: 1.2, tint: 0, rain: 0, storm: false };
  if (p.startsWith('berjerebu')) return { cover: 0.2, grey: 0.15, haze: 3, tint: 1, rain: 0, storm: false };
  if (p.startsWith('tiada hujan')) return { cover: 0.35, grey: 0, haze: 1, tint: 0, rain: 0, storm: false };
  return null;
}

// Warnings that are in force now and name the place's state, newest first. Marine warnings
// (strong winds and rough seas) name states by their waters, so inland places skip them.
const MARINE = /seas|laut/i;
async function activeWarnings(place, coastal) {
  const list = await cachedJSON('https://realterra.cache/warnings', 20 * 60e3,
    () => apiFetch(`${API}/weather/warning/?sort=-warning_issue__issued&limit=40`));
  const now = Date.now();
  const names = place.stateAliases.map((s) => s.replace(/^WP\s+/i, '').toLowerCase());
  const seen = new Set();
  return list.filter((w) => {
    if (!w.valid_from || !w.valid_to) return false;
    const from = Date.parse(`${w.valid_from}+08:00`), to = Date.parse(`${w.valid_to}+08:00`);
    if (!(from <= now && now <= to)) return false;
    if (!coastal && MARINE.test(`${w.warning_issue?.title_en ?? ''} ${w.warning_issue?.title_bm ?? ''}`)) return false;
    const text = `${w.text_en ?? ''} ${w.text_bm ?? ''}`.toLowerCase();
    if (!names.some((n) => n && text.includes(n))) return false;
    const key = w.warning_issue?.title_en ?? w.heading_en;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------- household income ----------

async function districtIncome(place) {
  if (!place.dosmDistrict) return null;
  const key = `https://realterra.cache/income?d=${encodeURIComponent(place.dosmDistrict)}`;
  const rows = await cachedJSON(key, 30 * 24 * 3600e3, () => apiFetch(
    `${API}/opendosm/?id=hh_income_district&ifilter=${encodeURIComponent(place.dosmDistrict)}@district&sort=-date&limit=1`));
  const r = rows?.[0];
  return r ? { district: r.district, state: r.state, year: r.date.slice(0, 4), median: r.income_median, mean: r.income_mean } : null;
}

// ---------- everything for one place ----------

// Local conditions for a place in Malaysia, or null elsewhere. Each part may be null on its own.
// coastal: the area touches the sea, so marine warnings apply.
export async function loadLocal(frame, { coastal = false } = {}) {
  const place = await placeNames(frame.lat, frame.lon);
  if (place.country !== 'my') return null;
  const [forecast, warnings, income] = await Promise.all([
    allForecasts().then((rows) => {
      const loc = pickLocation(rows, place);
      if (!loc) return null;
      const days = rows.filter((r) => r.location.location_id === loc.id).sort((a, b) => a.date.localeCompare(b.date));
      return { location: loc, days };
    }).catch((err) => { console.warn('Forecast unavailable', err); return null; }),
    activeWarnings(place, coastal).catch((err) => { console.warn('Warnings unavailable', err); return null; }),
    districtIncome(place).catch((err) => { console.warn('Income unavailable', err); return null; }),
  ]);
  return { place, forecast, warnings, income, at: Date.now() };
}
