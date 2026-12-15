// The neighbourhood game: residents ask for things, a council budget pays for them, storm and
// heatwave days test the design, and a short campaign ends with a proposal for the council.
// Everything is worked out from the same models as the Dashboard; the ringgit rates for
// buildings and demolition are placeholders, like the planting costs.
import * as THREE from 'three';
import { G, lowestShare } from './planner.js';
import { cellHeat, heatDelta, gfmt } from './greening.js';
import { SPECIES } from './species.js';
import { t } from './i18n.js';
import { el, openModal } from './ui.js';

// Ringgit per planning brick at its default height (parks are priced by the greening model),
// per m² of floor for placed buildings, and per demolished building.
const BRICK_COST = { housing: 3e6, tower: 2e7, office: 1.5e7, amenity: 1.5e6, transit: 5e5 };
const BRICK_FLOORS = { housing: 4, tower: 24, office: 12, amenity: 2 };
const BUILD_PER_M2 = 1500, DEMOLISH = 50000, FLOOR_M = 3.2;

// Campaign levels: how many residents to help, the budget, and whether the storm test must pass.
const LEVELS = [
  { id: 'street', requests: 1, budget: 2e6 },
  { id: 'neighbours', requests: 3, budget: 5e6 },
  { id: 'district', requests: 6, budget: 1e7, storm: true },
];
const SHADE_GAIN = 0.06; // six points more canopy over the 3 × 3 cells round a home
const WALK_M = 500;
const PEOPLE = [['👵', 'Mak Cik Aminah'], ['👴', 'Uncle Lim'], ['👩', 'Kak Siti'], ['👨', 'Encik Raju'],
  ['🧑‍🎓', 'Aiman'], ['👩‍🦱', 'Puan Mei Ling'], ['👨‍🦳', 'Pak Hassan'], ['👩‍🏫', 'Cikgu Devi']];
const BADGES = ['firstTree', 'grove', 'native', 'cool', 'sponge', 'storm', 'thrifty', 'neighbours', 'council'];
const ICON = { shade: '🌳', park: '🏞️', shop: '🛒', bus: '🚌' };

let app = null;
export const marks = new THREE.Group(); // a marker over each resident's home
const game = { active: false, level: 0, requests: [], stars: [], stormOk: false, prev: null, years: null };
let store = { level: 0, stars: [], badges: {} };
let muted = false;
try { muted = localStorage.getItem('realterra.mute') === '1'; } catch { /* stays on */ }

const $ = (id) => document.getElementById(id);
const key = () => { const p = app.place(); return `realterra.game.${p.lat},${p.lon},${p.size}`; };
const save = () => { try { localStorage.setItem(key(), JSON.stringify(store)); } catch { /* this session only */ } };

// ---------- residents' requests ----------

function near(c, r = 1) {
  const ci = c % G, cj = Math.floor(c / G), out = [];
  for (let dj = -r; dj <= r; dj++) {
    for (let di = -r; di <= r; di++) {
      const i = ci + di, j = cj + dj;
      if (i >= 0 && j >= 0 && i < G && j < G) out.push(j * G + i);
    }
  }
  return out;
}
const canopyRound = (grid, c) => { const n = near(c); return n.reduce((s, k) => s + grid.canopy[k], 0) / n.length; };

// Up to six requests from the real city: the hottest homes, and the most people without a park,
// shops or a frequent stop within a walk. Homes are kept apart so the requests cover the map.
function makeRequests() {
  const p = app.planner, g = p.initial.grid, base = app.greenBase();
  const heat = cellHeat(base.grid, base);
  const homes = Array.from({ length: G * G }, (_, c) => c).filter((c) => g.res[c] > 20);
  const top = (score, ok) => homes.filter(ok).sort((a, b) => score(b) - score(a));
  const lists = {
    shade: top((c) => g.res[c] * Math.max(0.1, heat[c] + 1), (c) => canopyRound(base.grid, c) < 0.25),
    park: top((c) => g.res[c], (c) => g.dist.park[c] > WALK_M),
    shop: top((c) => g.res[c], (c) => g.dist.amenity[c] > WALK_M),
    bus: top((c) => g.res[c], (c) => g.transitNear[c] < 0.5),
  };
  const used = [], out = [];
  const apart = (c) => used.every((u) => Math.hypot((c % G) - (u % G), Math.floor(c / G) - Math.floor(u / G)) >= 5);
  for (const kind of ['shade', 'park', 'shade', 'shop', 'bus', 'park']) {
    const c = lists[kind].find(apart);
    if (c === undefined) continue;
    used.push(c);
    const [icon, name] = PEOPLE[out.length % PEOPLE.length];
    out.push({ id: `${kind}${c}`, kind, cell: c, icon, name, base: kind === 'shade' ? canopyRound(base.grid, c) : 0, progress: 0, met: false });
  }
  return out;
}

function checkRequest(r) {
  const g = app.planner.grid;
  let progress;
  if (r.kind === 'shade') progress = (canopyRound(app.greening().grid, r.cell) - r.base) / SHADE_GAIN;
  else if (r.kind === 'bus') progress = g.transitNear[r.cell] / 0.5;
  else {
    const d = g.dist[r.kind === 'park' ? 'park' : 'amenity'][r.cell];
    progress = d <= WALK_M ? 1 : WALK_M / d;
  }
  r.progress = Math.min(1, Math.max(0, progress));
  r.met = r.progress >= 1;
}

function buildMarks() {
  marks.clear();
  if (!game.active) return;
  for (const r of active()) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d');
    x.fillStyle = r.met ? '#3fbf5a' : '#ffb000';
    x.beginPath();
    x.arc(64, 64, 60, 0, Math.PI * 2);
    x.fill();
    x.font = '72px sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(r.met ? '😊' : r.icon, 64, 70);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, sizeAttenuation: false }));
    const [px, pz] = app.planner.center(r.cell);
    s.position.set(px, app.world.yAt(px, pz) + 22, pz);
    s.scale.setScalar(0.07);
    s.renderOrder = 5;
    marks.add(s);
  }
}

// ---------- budget ----------

export function spent() {
  const w = app.world, p = app.planner;
  let total = app.greening().cost;
  for (const [, type, floors] of p.snapshot()) {
    if (BRICK_COST[type]) total += BRICK_COST[type] * (BRICK_FLOORS[type] ? Math.max(1, floors) / BRICK_FLOORS[type] : 1);
  }
  const e = w.editsSnapshot(p.tiles);
  if (e) {
    total += e.removed.length * DEMOLISH;
    for (const s of e.built) total += s.w * s.d * Math.max(1, Math.round(s.h / FLOOR_M)) * BUILD_PER_M2;
  }
  return total;
}

// ---------- state ----------

const level = () => LEVELS[Math.min(game.level, LEVELS.length - 1)];
const active = () => game.requests.slice(0, level().requests);
const finished = () => store.level >= LEVELS.length;

function happiness(over) {
  const a = active();
  const mean = a.length ? a.reduce((s, r) => s + r.progress, 0) / a.length : 0;
  return Math.max(0, Math.round(40 + 60 * mean - (over ? 30 : 0)));
}

function snapshotNow() {
  const g = app.greening(), cost = spent(), lv = level();
  return { cost, over: cost > lv.budget, canopy: g.canopyPct, happy: happiness(cost > lv.budget), met: active().filter((r) => r.met).length };
}

function award(id) {
  if (store.badges[id]) return;
  store.badges[id] = Date.now();
  save();
  app.toast(t('gm.badgeWon', { name: t(`bd.${id}`) }));
  beep(true);
  app.log('badge', { id });
}

function checkBadges(now) {
  const g = app.greening(), b = app.greenBase();
  if (g.newTrees >= 1) award('firstTree');
  if (g.newTrees >= 100) award('grove');
  if (g.newTrees >= 20 && g.nativePct !== null && g.nativePct >= 80) award('native');
  if (heatDelta(g, b) <= -0.3) award('cool');
  if (g.runoffM3 <= b.runoffM3 * 0.97) award('sponge');
  if (now.met && now.met === active().length) award('neighbours');
}

// Called after every edit, once the models have run.
export function gameUpdate() {
  if (!app?.planner || !app.greening()) return;
  if (!game.active) return render();
  for (const r of game.requests) checkRequest(r);
  const now = snapshotNow(), prev = game.prev;
  if (prev) feedback(prev, now);
  game.prev = now;
  checkBadges(now);
  buildMarks();
  render();
  const lv = level();
  if (!finished() && game.level === store.level && now.met === active().length && now.met > 0 && !now.over && (!lv.storm || game.stormOk)) winLevel(now);
}

function winLevel(now) {
  const lv = level(), share = now.cost / lv.budget;
  const stars = share <= 0.5 ? 3 : share <= 0.75 ? 2 : 1;
  store.stars[game.level] = Math.max(store.stars[game.level] ?? 0, stars);
  store.level = game.level + 1;
  save();
  if (share <= 0.5) award('thrifty');
  beep(true);
  app.log('level_won', { level: lv.id, stars, cost: Math.round(now.cost) });
  const last = store.level >= LEVELS.length;
  openModal({
    title: t('gm.levelWon', { name: t(`lv.${lv.id}`) }),
    body: [
      el('p', { class: 'game-stars', text: '★'.repeat(stars) + '☆'.repeat(3 - stars) }),
      el('p', { text: t('gm.wonText', { spent: gfmt.rm(now.cost), budget: gfmt.rm(lv.budget), n: now.met }) }),
      el('p', { class: 'muted small', text: t(last ? 'gm.wonLast' : 'gm.wonNext') }),
    ],
    actions: last
      ? [{ label: t('gm.proposal'), primary: true, onClick: () => { setTimeout(proposal, 0); } }]
      : [{ label: t('gm.nextLevel'), primary: true, onClick: () => { game.level = store.level; game.stormOk = false; app.renderPalette(); gameUpdate(); } }],
  });
  app.renderPalette();
}

// The last step of the campaign: the design summed up for the council.
function proposal() {
  award('council');
  const g = app.greening(), b = app.greenBase(), now = snapshotNow();
  const rows = [
    [t('gm.pRequests'), `${now.met} / ${active().length}`],
    [t('gm.pSpent'), gfmt.rm(now.cost)],
    [t('gm.pTrees'), String(g.newTrees)],
    [t('gm.pCanopy'), `${gfmt.pct(b.canopyPct)} → ${gfmt.pct(g.canopyPct)}`],
    [t('gm.pHeat'), gfmt.dT(heatDelta(g, b))],
    [t('gm.pRunoff'), `${gfmt.m3(b.runoffM3)} → ${gfmt.m3(g.runoffM3)}`],
    [t('gm.pStars'), `${store.stars.reduce((s, v) => s + (v ?? 0), 0)} / ${LEVELS.length * 3}`],
  ];
  openModal({
    title: t('gm.proposalTitle', { place: app.place().name }),
    body: [
      el('p', { text: t('gm.proposalIntro') }),
      el('dl', { class: 'stats' }, rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])),
      el('p', { class: 'muted small', text: t('gm.proposalNote') }),
    ],
    actions: [
      { label: t('gm.pCompare'), onClick: () => { setTimeout(() => $('compareBtn').click(), 0); } },
      { label: t('gm.pPhoto'), onClick: () => { setTimeout(() => $('photoBtn').click(), 0); } },
      { label: t('gm.copyResult'), primary: true, onClick: () => { copyText(resultText()); return false; } },
    ],
  });
  app.log('proposal');
}

// ---------- instant feedback ----------

const pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
window.addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, { passive: true });

function feedback(prev, now) {
  const parts = [];
  const dc = now.canopy - prev.canopy, dm = now.cost - prev.cost, dh = now.happy - prev.happy;
  if (Math.abs(dc) >= 0.01) parts.push([`${dc > 0 ? '+' : '−'}${Math.abs(dc).toFixed(2)}% ${t('gm.shade')}`, dc > 0]);
  if (Math.abs(dm) >= 50) parts.push([`${dm > 0 ? '−' : '+'}${gfmt.rm(Math.abs(dm))}`, dm < 0]);
  if (dh) parts.push([`${dh > 0 ? '+' : '−'}${Math.abs(dh)} 😊`, dh > 0]);
  if (!parts.length) return;
  const pop = el('div', { class: 'game-pop', style: `left:${pointer.x}px;top:${pointer.y}px` },
    parts.map(([text, good]) => el('span', { class: good ? 'good' : 'bad', text })));
  document.body.append(pop);
  setTimeout(() => pop.remove(), 1400);
  if (now.met > prev.met) beep(true);
  else if (now.over && !prev.over) beep(false);
}

let audio = null;
function beep(good) {
  if (muted) return;
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain(), t0 = audio.currentTime;
    o.frequency.setValueAtTime(good ? 520 : 220, t0);
    o.frequency.exponentialRampToValueAtTime(good ? 880 : 150, t0 + 0.18);
    g.gain.setValueAtTime(0.08, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.25);
    o.connect(g).connect(audio.destination);
    o.start(t0);
    o.stop(t0 + 0.26);
  } catch { /* no sound on this device */ }
}

// ---------- test days ----------

// A storm: the water rises from the lowest homes by up to 1.5 m, scaled by the plan's runoff
// against the real city's, while it rains. Passes when no more buildings flood than in the real
// city under the same storm. An illustration, like the bathtub flood it is built on.
function stormTest() {
  const w = app.world, g = app.greening(), b = app.greenBase();
  let low = Infinity;
  w.buildings.forEach((bd, i) => { if (i < w.osmCount && bd.base < low) low = bd.base; });
  if (!Number.isFinite(low)) return;
  const start = Math.max(w.waterLevel, low - 0.5), ratio = b.runoffM3 ? g.runoffM3 / b.runoffM3 : 1;
  const peak = start + 1.5 * ratio, basePeak = start + 1.5;
  const baseCount = w.buildings.filter((bd, i) => i < w.osmCount && bd.base < basePeak - 0.05).length;
  const before = w.waterLevel;
  app.storm(true);
  game.anim = {
    t0: performance.now(), ms: 6000,
    step: (k) => app.setWater(start + (peak - start) * Math.min(1, k * 1.6)),
    done: () => {
      const count = w.stats().flooded;
      app.setWater(before);
      app.storm(false);
      const ok = count <= baseCount;
      game.stormOk = ok;
      if (ok) award('storm');
      beep(ok);
      app.log('storm_test', { flooded: count, base: baseCount });
      openModal({
        title: t('gm.stormTitle'),
        body: [
          el('p', { class: ok ? 'good' : 'bad', text: t(ok ? 'gm.stormPass' : 'gm.stormFail', { n: count, base: baseCount }) }),
          el('p', { class: 'muted small', text: t('gm.stormNote', { pct: Math.round((ratio - 1) * 100) }) }),
        ],
        actions: [{ label: t('ui.close'), primary: true }],
      });
      gameUpdate();
    },
  };
}

// A heatwave afternoon: the heat overlay at 15:00, and how the hottest fifth of residents fare.
function heatTest() {
  const g = app.greening(), b = app.greenBase(), res = app.planner.grid.res, res0 = app.planner.initial.grid.res;
  const hot = (gr, base, r) => -lowestShare(cellHeat(gr.grid, base).map((v) => -v), r);
  const now = hot(g, b, res), was = hot(b, b, res0), area = heatDelta(g, b);
  const overlay = app.overlay(), time = app.timeOfDay();
  app.setOverlayMode('heat');
  app.setTimeOfDay(15);
  const ok = now <= was + 0.05 && area <= 0.05;
  const restore = () => { app.setOverlayMode(overlay); app.setTimeOfDay(time); };
  beep(ok);
  app.log('heat_test', { hottest: now, was });
  openModal({
    title: t('gm.heatTitle'),
    body: [
      el('p', { class: ok ? 'good' : 'bad', text: t(ok ? 'gm.heatPass' : 'gm.heatFail', { now: gfmt.dT(now), was: gfmt.dT(was) }) }),
      el('p', { text: t('gm.heatArea', { v: gfmt.dT(area) }) }),
      el('p', { class: 'muted small', text: t('gm.heatNote') }),
    ],
    actions: [{ label: t('ui.close'), primary: true, onClick: restore }],
    onClose: restore,
  });
}

// Twenty years in eight seconds: new plantings grow, and their share of the canopy with them.
function playYears() {
  const g = app.greening(), b = app.greenBase();
  game.anim = {
    t0: performance.now(), ms: 8000,
    step: (k) => {
      const years = 20 * k, share = Math.min(1, 0.25 + 0.0375 * years);
      app.setGrowthYears(years);
      $('gameYear').hidden = false;
      $('gameYear').textContent = t('gm.year', { n: Math.round(years), canopy: gfmt.pct(b.canopyPct + (g.canopyPct - b.canopyPct) * share * share) });
    },
    done: () => {
      app.endGrowth();
      setTimeout(() => { $('gameYear').hidden = true; }, 2500);
    },
  };
  app.log('play_years');
}

// Steps a running animation (storm or years). True while one runs, so frames keep coming.
export function gameTick(now) {
  const a = game.anim;
  if (!a) return false;
  const k = Math.min(1, (now - a.t0) / a.ms);
  a.step(k);
  if (k >= 1) {
    game.anim = null;
    a.done();
  }
  return true;
}

// ---------- unlocks ----------

// In a game, the big shade trees wait for the first level and fruit trees for the second.
export function locked(i) {
  if (!game.active || i === null) return false;
  const s = SPECIES[i];
  return (s.cost >= 800 && store.level < 1) || (s.food && s.canopy >= 4 && store.level < 2);
}

// ---------- challenge codes ----------

const b64 = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));

export function challengeCode() {
  const p = app.place();
  return `RT-${b64(JSON.stringify([p.lat, p.lon, p.size, p.name]))}`;
}

function readCode(code) {
  try {
    const [lat, lon, size, name] = JSON.parse(unb64(code.trim().replace(/^RT-/i, '')));
    if (![lat, lon, size].every(Number.isFinite) || Math.abs(lat) > 85 || Math.abs(lon) > 180 || ![500, 1000, 2000, 4000].includes(size)) return null;
    return { lat, lon, size, name: String(name ?? '').slice(0, 60) || 'Challenge' };
  } catch {
    return null;
  }
}

function resultText() {
  const now = snapshotNow();
  return t('gm.result', {
    code: challengeCode(), place: app.place().name, level: Math.min(store.level, LEVELS.length), levels: LEVELS.length,
    stars: store.stars.reduce((s, v) => s + (v ?? 0), 0), spent: gfmt.rm(now.cost), happy: now.happy,
  });
}

function copyText(text) {
  const done = () => app.toast(t('gm.copied'));
  // Without clipboard access (http on a LAN), the text is shown to copy by hand.
  const manual = () => openModal({ title: t('gm.copyTitle'), body: [el('textarea', { class: 'game-copy', readonly: true, text })], actions: [{ label: t('ui.close'), primary: true }] });
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, manual);
  else manual();
}

// ---------- panel ----------

function start() {
  if (app.missionActive()) return app.toast(t('gm.noMission'));
  if (!game.requests.length) return app.toast(t('gm.noRequests'));
  if (app.hasUnsaved() && !game.armed) {
    game.armed = true;
    return app.toast(t('gm.resetWarn'));
  }
  game.armed = false;
  app.resetToReal();
  Object.assign(game, { active: true, level: Math.min(store.level, LEVELS.length - 1), stormOk: false, prev: null });
  for (const r of game.requests) checkRequest(r);
  game.prev = snapshotNow();
  app.renderPalette();
  app.log('game_start', { level: level().id });
  gameUpdate();
}

function stop() {
  game.active = false;
  marks.clear();
  app.renderPalette();
  render();
}

export const gameActive = () => game.active;

function render() {
  const box = $('gamePanel');
  if (!box || !app?.planner) return;
  const kids = [];
  const starsTotal = store.stars.reduce((s, v) => s + (v ?? 0), 0);
  if (!game.active) {
    kids.push(
      el('p', { class: 'muted small', text: t(game.requests.length ? 'gm.intro' : 'gm.noRequests') }),
      el('button', { type: 'button', class: 'wide big', disabled: !game.requests.length, onclick: start },
        `🎮 ${t(store.level ? 'gm.continue' : 'gm.start')}`),
      store.level ? el('p', { class: 'muted small', text: t('gm.progress', { level: Math.min(store.level, LEVELS.length), levels: LEVELS.length, stars: starsTotal }) }) : null,
    );
  } else {
    const lv = level(), now = game.prev ?? snapshotNow();
    const share = Math.min(1, now.cost / lv.budget);
    kids.push(
      el('div', { class: 'game-head' },
        el('strong', { text: `${t('gm.level', { n: game.level + 1 })}: ${t(`lv.${lv.id}`)}` }),
        el('span', { class: 'game-happy', title: t('gm.happyTip'), text: `${now.happy >= 80 ? '😀' : now.happy >= 55 ? '🙂' : '😟'} ${now.happy}` })),
      el('div', { class: `game-bar${now.over ? ' over' : ''}`, title: t('gm.budgetTip') }, el('i', { style: `width:${share * 100}%` })),
      el('p', { class: `small ${now.over ? 'bad' : 'muted'}`, text: t(now.over ? 'gm.over' : 'gm.spent', { spent: gfmt.rm(now.cost), budget: gfmt.rm(lv.budget) }) }),
      el('ul', { class: 'game-requests' }, active().map((r) => el('li', { class: r.met ? 'met' : null },
        el('button', { type: 'button', class: 'game-go', title: t('gm.show'), onclick: () => app.fly(...app.planner.center(r.cell)) }, r.met ? '😊' : r.icon),
        el('div', {},
          el('strong', { text: `${r.name} ${ICON[r.kind]}` }),
          el('p', { class: 'small', text: t(r.met ? 'rq.thanks' : `rq.${r.kind}`) }),
          el('div', { class: 'game-bar thin' }, el('i', { style: `width:${r.progress * 100}%` })))))),
      lv.storm ? el('p', { class: `small ${game.stormOk ? 'good' : 'muted'}`, text: t(game.stormOk ? 'gm.stormDone' : 'gm.stormNeeded') }) : null,
      el('div', { class: 'game-actions' },
        el('button', { type: 'button', onclick: stormTest, title: t('gm.stormTip') }, `🌧️ ${t('gm.storm')}`),
        el('button', { type: 'button', onclick: heatTest, title: t('gm.heatTip') }, `🥵 ${t('gm.heat')}`),
        el('button', { type: 'button', onclick: playYears, title: t('gm.yearsTip') }, `▶ ${t('gm.years')}`)),
      el('div', { class: 'game-actions' },
        finished() ? el('button', { type: 'button', onclick: proposal }, `📜 ${t('gm.proposal')}`) : null,
        el('button', { type: 'button', onclick: stop }, t('gm.stop')),
        el('button', { type: 'button', 'aria-pressed': String(!muted), title: t('gm.sound'), onclick: () => {
          muted = !muted;
          try { localStorage.setItem('realterra.mute', muted ? '1' : '0'); } catch { /* this session only */ }
          render();
        } }, muted ? '🔇' : '🔊')),
    );
  }
  kids.push(
    el('h3', { text: t('gm.badges') }),
    el('div', { class: 'game-badges' }, BADGES.map((id) => el('span', { class: store.badges[id] ? 'won' : null, title: t(`bd.${id}Tip`), text: t(`bd.${id}`) }))),
    el('h3', { text: t('gm.challenge') }),
    el('p', { class: 'muted small', text: t('gm.challengeIntro') }),
    el('div', { class: 'game-actions' },
      el('button', { type: 'button', onclick: () => copyText(challengeCode()) }, t('gm.copyCode')),
      el('button', { type: 'button', onclick: () => copyText(resultText()) }, t('gm.copyResult'))),
    el('form', { class: 'game-code', onsubmit: (e) => {
      e.preventDefault();
      const p = readCode(e.target.elements.code.value);
      if (!p) return app.toast(t('gm.badCode'));
      app.log('challenge_open');
      app.openPlace(p);
    } },
    el('input', { name: 'code', type: 'text', placeholder: t('gm.codePh'), 'aria-label': t('gm.codePh'), autocomplete: 'off' }),
    el('button', { type: 'submit' }, t('gm.open'))),
  );
  box.replaceChildren(...kids.filter(Boolean));
}

// A new place: its own saved progress and a fresh set of requests.
export function gameReset() {
  Object.assign(game, { active: false, level: 0, requests: [], stormOk: false, prev: null, anim: null, armed: false });
  marks.clear();
  store = { level: 0, stars: [], badges: {} };
  try {
    const s = JSON.parse(localStorage.getItem(key()) ?? 'null');
    if (s && Number.isInteger(s.level) && Array.isArray(s.stars) && s.badges) store = s;
  } catch { /* start afresh */ }
  game.requests = makeRequests();
  render();
}

export function initGame(a) {
  app = a;
}
export const renderGame = render;
