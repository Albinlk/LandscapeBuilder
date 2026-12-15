// Workshop play, after the Dream Garden Game (Kokroko et al., 2026): a Dream round with no scores
// or budget, a Reality round with trade-offs, "why" questions and rankings on saving, a
// presentation mode and a gallery for showing plans to a group.
import { el, openModal } from './ui.js';
import { t, onLang } from './i18n.js';
import { SPECIES, COVERS, REASONS, reasonById, YARD_CELL, speciesIndex } from './species.js';
import { INDICATORS } from './planner.js';
import { heatDelta, gfmt } from './greening.js';

const $ = (id) => document.getElementById(id);
const BRICK_ICON = { housing: '🏘️', tower: '🏢', office: '🏬', amenity: '🛍️', park: '🏞️', transit: '🚉' };
const COST_SHARE = 0.6, COST_FLOOR = 50000; // Reality budget: 60% of the Dream's greening cost
const WATER_SHARE = 0.6, WATER_FLOOR = 2; // and of its irrigation water, m³ a day

let app = null;

// ---------- plan items: what a player placed, for ranking ----------

export function itemLabel(id) {
  const [kind, key] = id.split(':');
  return t(`${kind}.${key}`);
}

export function itemIcon(id) {
  const [kind, key] = id.split(':');
  if (kind === 'brick') return BRICK_ICON[key] ?? '▪️';
  if (kind === 'sp') return SPECIES[speciesIndex(key)]?.icon ?? '🌳';
  return COVERS.find((c) => c.id === key)?.icon ?? '▫️';
}

const itemAmount = (it) => (it.id.startsWith('cover:') ? `${it.n} m²` : `× ${it.n}`);

// Bricks by type, planted trees and shrubs by species, yard covers by area.
export function planItems(world, planner) {
  const items = new Map();
  const add = (id, n) => items.set(id, (items.get(id) ?? 0) + n);
  const brickTrees = new Set();
  for (const tile of planner.tiles.values()) {
    add(`brick:${tile.type}`, 1);
    tile.planted.forEach((i) => brickTrees.add(i));
  }
  for (let i = world.treeCount0; i < world.treeCount; i++) {
    if (world.treeAlive[i] && !brickTrees.has(i)) add(`sp:${SPECIES[world.treeSpecies[i]].id}`, 1);
  }
  for (const c of world.covers.values()) add(`cover:${COVERS[c].id}`, YARD_CELL * YARD_CELL);
  return [...items].map(([id, n]) => ({ id, n })).sort((a, b) => b.n - a.n);
}

// ---------- "why" questions ----------

// Tap-to-rank chips: the first tap is number 1, the next number 2, and so on; tapping again unranks.
function rankChips(options, ranked, max, onChange) {
  const wrap = el('div', { class: 'rank-chips' });
  const render = () => wrap.replaceChildren(...options.map((o) => {
    const r = ranked.indexOf(o.id);
    return el('button', {
      type: 'button',
      class: `chip${r >= 0 ? ' on' : ''}`,
      'aria-pressed': String(r >= 0),
      onclick: () => {
        if (r >= 0) ranked.splice(r, 1);
        else if (ranked.length < max) ranked.push(o.id);
        render();
        onChange?.();
      },
    },
    el('span', { class: 'rank-n', text: r >= 0 ? String(r + 1) : '' }),
    el('span', { class: 'chip-icon', text: o.icon, 'aria-hidden': 'true' }),
    el('span', { text: o.label }),
    o.sub ? el('small', { text: o.sub }) : null);
  }));
  render();
  return wrap;
}

const reasonOptions = (ids) => ids.map((id) => ({ id, icon: reasonById[id].icon, label: t(`reason.${id}`) }));

// Asks why the player made these choices. With items, the player first ranks their top five
// items, then gives reasons for each, then ranks the reasons. Resolves to the answers, to null
// when skipped, or to false when the dialog is closed (nothing should be saved).
export function askWhy({ title, items = null }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const ranked = [], perItem = {}, reasons = [];
    let note = '';
    const skip = { label: t('why.skip'), onClick: () => done(null) };

    const stepItems = () => openModal({
      title,
      body: el('div', {},
        el('p', { class: 'step-kicker', text: t('why.step', { n: 1, of: 3 }) }),
        el('p', { class: 'big-q', text: t('why.rankItems') }),
        el('p', { class: 'muted small', text: t('why.tapOrder') }),
        rankChips(items.map((it) => ({ id: it.id, icon: itemIcon(it.id), label: itemLabel(it.id), sub: itemAmount(it) })), ranked, 5)),
      actions: [skip, { label: t('ui.next'), primary: true, onClick: () => { (ranked.length ? stepPerItem : stepReasons)(); return false; } }],
      onClose: () => done(false),
    });

    const stepPerItem = () => openModal({
      title,
      body: el('div', {},
        el('p', { class: 'step-kicker', text: t('why.step', { n: 2, of: 3 }) }),
        el('p', { class: 'big-q', text: t('why.perItem') }),
        ...ranked.map((id, k) => {
          perItem[id] ??= [];
          return el('div', { class: 'why-item' },
            el('div', { class: 'why-item-head' }, el('b', { text: `${k + 1}.` }), ` ${itemIcon(id)} ${itemLabel(id)}`),
            rankChips(reasonOptions(REASONS.map((r) => r.id)), perItem[id], 3));
        })),
      actions: [
        { label: t('ui.back'), onClick: () => { stepItems(); return false; } },
        { label: t('ui.next'), primary: true, onClick: () => { stepReasons(); return false; } },
      ],
      wide: true,
      onClose: () => done(false),
    });

    const stepReasons = () => {
      const chosen = [...new Set(ranked.flatMap((id) => perItem[id] ?? []))];
      const pool = chosen.length ? chosen : REASONS.map((r) => r.id);
      for (let k = reasons.length - 1; k >= 0; k--) if (!pool.includes(reasons[k])) reasons.splice(k, 1);
      const area = el('textarea', { rows: 3, maxLength: 500, placeholder: t('why.notePh'), oninput: (e) => { note = e.target.value; } });
      area.value = note;
      openModal({
        title,
        body: el('div', {},
          items ? el('p', { class: 'step-kicker', text: t('why.step', { n: 3, of: 3 }) }) : null,
          el('p', { class: 'big-q', text: chosen.length ? t('why.rankReasons') : t('why.pickReasons') }),
          el('p', { class: 'muted small', text: t('why.tapOrder') }),
          rankChips(reasonOptions(pool), reasons, chosen.length ? pool.length : 3),
          el('label', { class: 'note-label' }, t('why.note'), area)),
        actions: [
          items ? { label: t('ui.back'), onClick: () => { (ranked.length ? stepPerItem : stepItems)(); return false; } } : skip,
          {
            label: t('why.save'),
            primary: true,
            onClick: () => done({
              items: ranked.map((id) => ({ id, reasons: perItem[id] ?? [] })),
              reasons: reasons.slice(),
              note: note.trim(),
            }),
          },
        ],
        onClose: () => done(false),
      });
    };

    if (items?.length) stepItems();
    else stepReasons();
  });
}

export function whyChips(why, max = 3) {
  const wrap = el('span', { class: 'why-chips' });
  for (const id of (why?.reasons ?? []).slice(0, max)) {
    wrap.append(el('span', { class: 'why-chip', title: t(`reason.${id}`) }, reasonById[id]?.icon ?? '', ' ', t(`reason.${id}`)));
  }
  return wrap;
}

// ---------- Dream and Reality rounds ----------

const round = { kind: null, startedAt: 0, minutes: 0, tick: null, warned: false, dream: null, budget: null };

export const roundKind = () => round.kind;

function confirmReset(message, onYes) {
  if (!app.hasUnsaved()) return onYes();
  openModal({
    title: t('ui.areYouSure'),
    body: el('p', { text: message }),
    actions: [{ label: t('ui.cancel') }, { label: t('ui.continue'), primary: true, onClick: onYes }],
  });
}

function startDream() {
  confirmReset(t('round.resetWarn'), () => {
    if (app.missionActive()) app.abandonMission();
    app.resetToReal();
    beginRound('dream');
    openModal({
      title: t('round.dreamTitle'),
      body: el('div', { class: 'intro-icons' },
        el('p', { class: 'big-q', text: t('round.dreamIntro') }),
        el('ul', { class: 'icon-list' },
          el('li', {}, el('span', { text: '🌳' }), t('round.dreamTip1')),
          el('li', {}, el('span', { text: '🏡' }), t('round.dreamTip2')),
          el('li', {}, el('span', { text: '🙈' }), t('round.dreamTip3')))),
      actions: [{ label: t('round.go'), primary: true }],
    });
  });
}

function latestDream() {
  return round.dream ?? [...app.plans.list].reverse().find((p) => p.round === 'dream') ?? null;
}

function startReality() {
  const dream = latestDream();
  if (!dream) return app.toast(t('round.needDream'));
  confirmReset(t('round.realityWarn'), () => {
    if (app.missionActive()) app.abandonMission();
    app.switchPlan(dream, { force: true });
    const g = dream.greening ?? app.greening();
    round.dream = dream;
    round.budget = {
      cost: Math.max(COST_FLOOR, g.cost * COST_SHARE),
      water: Math.max(WATER_FLOOR, g.waterM3 * WATER_SHARE),
    };
    beginRound('reality');
    openModal({
      title: t('round.realityTitle'),
      body: el('div', {},
        el('p', { class: 'big-q', text: t('round.realityIntro') }),
        el('ul', { class: 'icon-list' },
          el('li', {}, el('span', { text: '💰' }), t('rc.cost', { v: gfmt.rm(round.budget.cost) })),
          el('li', {}, el('span', { text: '💧' }), t('rc.water', { v: gfmt.m3(round.budget.water) })),
          el('li', {}, el('span', { text: '🌳' }), t('rc.canopy')),
          el('li', {}, el('span', { text: '🌧️' }), t('rc.runoff')),
          el('li', {}, el('span', { text: '📊' }), t('rc.scores')))),
      actions: [{ label: t('round.go'), primary: true }],
    });
  });
}

function beginRound(kind) {
  Object.assign(round, { kind, startedAt: Date.now(), minutes: +$('roundTimer').value || 0, warned: false });
  document.body.classList.toggle('dream', kind === 'dream');
  if (kind === 'dream') {
    app.setOverlayMode('off');
    if (!$('tabMissions').hidden) app.setTab('workshop'); // the Missions tab is hidden while dreaming
  }
  clearInterval(round.tick);
  round.tick = setInterval(updateKicker, 1000);
  app.setSheet(false);
  app.log('round_start', { round: kind, minutes: round.minutes });
  update();
}

function endRound() {
  if (!round.kind) return;
  app.log('round_end', { round: round.kind, seconds: Math.round((Date.now() - round.startedAt) / 1000) });
  clearInterval(round.tick);
  round.kind = null;
  document.body.classList.remove('dream');
  update();
}

// Reality checks: the Dream has to fit a greening budget and still work for the city.
function realityChecks() {
  const g = app.greening(), base = app.greenBase(), p = app.planner;
  const ok = INDICATORS.filter((a) => p.scores[a.id] >= p.initial.scores[a.id] - 0.05).length;
  return [
    { id: 'cost', icon: '💰', label: t('rc.cost', { v: gfmt.rm(round.budget.cost) }), value: gfmt.rm(g.cost), met: g.cost <= round.budget.cost },
    { id: 'water', icon: '💧', label: t('rc.water', { v: gfmt.m3(round.budget.water) }), value: gfmt.m3(g.waterM3), met: g.waterM3 <= round.budget.water },
    { id: 'canopy', icon: '🌳', label: t('rc.canopy'), value: gfmt.pct(g.canopyPct), met: g.canopyPct >= base.canopyPct - 0.05 },
    { id: 'runoff', icon: '🌧️', label: t('rc.runoff'), value: gfmt.m3(g.runoffM3), met: g.runoffM3 <= base.runoffM3 * 1.001 },
    { id: 'scores', icon: '📊', label: t('rc.scores'), value: `${ok} / ${INDICATORS.length}`, met: ok === INDICATORS.length },
  ];
}

function clock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function updateKicker() {
  if (!round.kind) return;
  const used = Date.now() - round.startedAt;
  let time = clock(used);
  if (round.minutes) {
    const left = round.minutes * 60000 - used;
    time = left > 0 ? t('round.left', { t: clock(left) }) : t('round.timeUp');
    if (left <= 0 && !round.warned) {
      round.warned = true;
      app.toast(t('round.timeUpToast'));
    }
  }
  $('rhudKicker').textContent = `${t(`round.${round.kind}`)} · ${time}`;
}

// Redraws the round tracker and the Workshop tab; called after every scoring change.
export function update() {
  if (!app?.planner) return;
  $('roundHud').hidden = !round.kind;
  $('dreamBtn').disabled = !!round.kind;
  $('realityBtn').disabled = !!round.kind || !latestDream();
  const pair = lastPair();
  $('roundCompareBtn').disabled = !pair;
  if (!round.kind) return;
  updateKicker();
  $('rhudTitle').textContent = t(`round.${round.kind}Title`);
  $('rhudText').textContent = t(`round.${round.kind}Hud`);
  $('rhudFinish').textContent = t('round.finish');
  $('rhudClose').textContent = t('round.abandon');
  const checks = round.kind === 'reality' ? realityChecks() : [];
  $('rhudChecks').replaceChildren(...checks.map((c) => el('li', { class: c.met ? 'met' : '' },
    el('span', { class: 'tick', text: c.met ? '✓' : '○' }),
    el('span', {}, `${c.icon} ${c.label}`),
    el('span', { class: 'val', text: c.value }))));
}

async function finishRound() {
  const kind = round.kind;
  if (!kind) return;
  const items = planItems(app.world, app.planner);
  const why = await askWhy({ title: t(`round.${kind}WhyTitle`), items });
  if (why === false) return;
  const extra = { why, round: kind, items };
  if (kind === 'reality') extra.checks = Object.fromEntries(realityChecks().map((c) => [c.id, c.met]));
  const plan = app.savePlan(app.uniqueName(t(`round.${kind}`)), extra);
  if (why) app.log('ranking', { round: kind, plan: plan.name, items: why.items, reasons: why.reasons, note: why.note });
  endRound();
  if (kind === 'dream') {
    round.dream = plan;
    openModal({
      title: t('round.dreamSaved'),
      body: el('p', { class: 'big-q', text: t('round.nextReality') }),
      actions: [{ label: t('ui.later') }, { label: t('ws.startReality'), primary: true, onClick: () => { startReality(); return false; } }],
    });
  } else {
    compareRounds(round.dream ?? latestDream(), plan);
  }
}

function abandonRound() {
  openModal({
    title: t('round.abandonQ'),
    body: el('p', { text: t('round.abandonText') }),
    actions: [{ label: t('ui.cancel') }, { label: t('round.abandon'), danger: true, onClick: endRound }],
  });
}

// The most recent Reality plan and the Dream it came from.
function lastPair() {
  const list = app.plans.list;
  const reality = [...list].reverse().find((p) => p.round === 'reality');
  const dream = reality && ([...list].reverse().find((p) => p.round === 'dream' && p.saved <= reality.saved) ?? null);
  return reality && dream ? [dream, reality] : null;
}

function compareRounds(dream, reality) {
  if (!dream || !reality) return app.toast(t('round.needBoth'));
  const p = app.planner, base = app.greenBase();
  const cols = [
    { label: t('plans.real'), g: base, scores: p.initial.scores, items: [] },
    { label: dream.name, g: dream.greening, scores: dream.scores, items: dream.items ?? [] },
    { label: reality.name, g: reality.greening, scores: reality.scores, items: reality.items ?? [] },
  ];
  const num = (f) => (c) => (c.g ? f(c.g) : '–');
  const rows = [
    [t('g.newTrees'), num((g) => g.newTrees)],
    [t('g.newShrubs'), num((g) => g.newShrubs)],
    [t('g.covers'), num((g) => `${Math.round(g.coverM2)} m²`)],
    [t('g.cost'), num((g) => gfmt.rm(g.cost))],
    [t('g.water'), num((g) => `${gfmt.m3(g.waterM3)}/${t('u.day')}`)],
    [t('g.canopy'), num((g) => gfmt.pct(g.canopyPct))],
    [t('g.paved'), num((g) => gfmt.pct(g.pavedPct))],
    [t('g.heat'), num((g) => gfmt.dT(heatDelta(g, base)))],
    [t('g.runoff'), num((g) => gfmt.m3(g.runoffM3))],
    ...INDICATORS.map((a) => [t(`ind.${a.id}.short`), (c) => Math.round(c.scores[a.id] * 100)]),
  ];
  const table = el('table', { class: 'cmp-table' },
    el('thead', {}, el('tr', {}, el('th'), ...cols.map((c) => el('th', { text: c.label })))),
    el('tbody', {}, ...rows.map(([label, f]) => el('tr', {}, el('td', { text: label }), ...cols.map((c) => el('td', { text: String(f(c)) }))))));
  const dIds = new Set(cols[1].items.map((i) => i.id)), rIds = new Set(cols[2].items.map((i) => i.id));
  const list = (ids) => (ids.length
    ? el('div', { class: 'item-list' }, ...ids.map((id) => el('span', { class: 'why-chip' }, `${itemIcon(id)} ${itemLabel(id)}`)))
    : el('p', { class: 'muted small', text: '–' }));
  const kept = [...dIds].filter((id) => rIds.has(id)), dropped = [...dIds].filter((id) => !rIds.has(id)), added = [...rIds].filter((id) => !dIds.has(id));
  const why = (plan) => el('div', { class: 'why-block' },
    el('b', { text: plan.name }),
    plan.why?.reasons?.length ? whyChips(plan.why, 5) : el('span', { class: 'muted small', text: ` ${t('why.none')}` }),
    plan.why?.items?.length ? el('ol', { class: 'top-items' }, ...plan.why.items.map((it) => el('li', { text: `${itemIcon(it.id)} ${itemLabel(it.id)}` }))) : null,
    plan.why?.note ? el('p', { class: 'muted small', text: `“${plan.why.note}”` }) : null);
  const checks = reality.checks
    ? el('ul', { class: 'icon-list' }, ...Object.entries(reality.checks).map(([id, met]) => el('li', {}, el('span', { text: met ? '✅' : '❌' }), t(`rc.short.${id}`))))
    : null;
  openModal({
    title: t('cmp.title'),
    wide: true,
    body: el('div', {},
      el('div', { class: 'compare-wrap' }, table),
      el('h3', { text: t('cmp.kept') }), list(kept),
      el('h3', { text: t('cmp.dropped') }), list(dropped),
      el('h3', { text: t('cmp.added') }), list(added),
      checks ? el('h3', { text: t('cmp.checks') }) : null, checks,
      el('h3', { text: t('cmp.reasons') }), why(dream), why(reality)),
    actions: [
      { label: t('cmp.radar'), onClick: () => { app.pin(dream.name); app.setTab('plan'); } },
      { label: t('ui.close'), primary: true },
    ],
  });
  app.log('compare_rounds', { dream: dream.name, reality: reality.name, kept, dropped, added });
}

// ---------- presentation and gallery ----------

const pres = { i: 0, on: false };

function presentAt(i) {
  const list = app.plans.list;
  if (!list.length) return app.toast(t('pres.none'));
  pres.i = (i + list.length) % list.length;
  const plan = list[pres.i];
  app.switchPlan(plan, { force: true });
  const g = app.greening(), base = app.greenBase();
  $('presKicker').textContent = `${t('pres.of', { n: pres.i + 1, of: list.length })}${plan.round ? ` · ${t(`round.${plan.round}`)}` : ''}`;
  $('presTitle').textContent = plan.name;
  $('presWhy').replaceChildren(whyChips(plan.why, 3),
    ...(plan.why?.items ?? []).slice(0, 3).map((it, k) => el('span', { class: 'pres-item', text: `${k + 1}. ${itemIcon(it.id)} ${itemLabel(it.id)}` })));
  $('presStats').textContent = [
    `🌳 ${gfmt.pct(g.canopyPct)}`,
    `🌡️ ${gfmt.dT(heatDelta(g, base))}`,
    `🌧️ ${gfmt.m3(g.runoffM3)}`,
    `💧 ${gfmt.m3(g.waterM3)}/${t('u.day')}`,
  ].join('  ·  ');
}

function startPresent(i = 0) {
  if (!app.plans.list.length) return app.toast(t('pres.none'));
  const go = () => {
    pres.on = true;
    document.body.classList.add('presenting');
    $('presentBar').hidden = false;
    app.setSheet(false);
    app.setTool('orbit');
    app.controls.autoRotate = true;
    app.controls.autoRotateSpeed = 0.5;
    presentAt(i);
    app.log('present', { plans: app.plans.list.length });
  };
  if (round.kind) return app.toast(t('pres.inRound'));
  confirmReset(t('pres.warn'), go);
}

function exitPresent() {
  pres.on = false;
  document.body.classList.remove('presenting');
  $('presentBar').hidden = true;
  app.controls.autoRotate = false;
}

function openGallery() {
  const list = app.plans.list;
  if (!list.length) return app.toast(t('pres.none'));
  const close = openModal({
    title: t('gal.title'),
    wide: true,
    body: el('div', { class: 'gallery' }, ...list.map((plan, i) => el('button', {
      class: 'card',
      onclick: () => {
        close();
        if (pres.on) presentAt(i);
        else startPresent(i);
      },
    },
    plan.thumb ? el('img', { src: plan.thumb, alt: '' }) : el('div', { class: 'thumb-empty', text: '🗺️' }),
    el('div', { class: 'card-body' },
      el('strong', { text: plan.name }),
      plan.round ? el('span', { class: `badge badge-${plan.round}`, text: t(`round.${plan.round}`) }) : null,
      whyChips(plan.why, 3),
      plan.greening ? el('small', { class: 'muted', text: `🌳 ${gfmt.pct(plan.greening.canopyPct)} · 🌧️ ${gfmt.m3(plan.greening.runoffM3)}` }) : null)))),
  });
}

// ---------- setup ----------

export function initWorkshop(appApi) {
  app = appApi;
  $('dreamBtn').onclick = startDream;
  $('realityBtn').onclick = startReality;
  $('roundCompareBtn').onclick = () => {
    const pair = lastPair();
    if (pair) compareRounds(...pair);
  };
  $('rhudFinish').onclick = finishRound;
  $('rhudClose').onclick = abandonRound;
  $('presentBtn').onclick = () => startPresent(0);
  $('galleryBtn').onclick = openGallery;
  $('presPrev').onclick = () => presentAt(pres.i - 1);
  $('presNext').onclick = () => presentAt(pres.i + 1);
  $('presGallery').onclick = openGallery;
  $('presExit').onclick = exitPresent;
  window.addEventListener('keydown', (e) => {
    if (!pres.on || e.target.closest?.('input, textarea, select')) return;
    if (e.key === 'ArrowRight') presentAt(pres.i + 1);
    else if (e.key === 'ArrowLeft') presentAt(pres.i - 1);
    else if (e.key === 'Escape') exitPresent();
    else return;
    e.stopImmediatePropagation();
  }, true);
  onLang(() => {
    update();
    if (pres.on) presentAt(pres.i);
  });
}

// Called when the world is replaced: rounds and presentations belong to one place.
export function resetWorkshop() {
  endRound();
  round.dream = null;
  if (pres.on) exitPresent();
}

export const presenting = () => pres.on;
