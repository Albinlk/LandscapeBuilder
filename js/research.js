// Research sessions: consent, an anonymous log of what each participant does, a post-session
// survey (System Usability Scale plus engagement items), data export, and a facilitator
// dashboard that merges sessions from several devices. Nothing leaves the browser until a file is
// exported, and no names are asked for.
import { el, openModal, download, csv } from './ui.js';
import { t, getLang } from './i18n.js';
import { REASONS, reasonById } from './species.js';
import { INDICATORS } from './planner.js';
import { itemIcon, itemLabel } from './workshop.js';
import { gfmt } from './greening.js';
import { STUDY, CONSENT_VERSION, missingStudyFields } from './study.js';

const $ = (id) => document.getElementById(id);
const STORE = 'realterra.research.sessions';
const CURRENT = 'realterra.research.current';
const FILE = 'realterra-sessions';
const SUS = 10, ENG = 4;
const AGES = ['u18', '18', '30', '45', '60', 'na'];
const YARDS = ['own', 'shared', 'none', 'na'];

let app = null;
let session = null;
let saveTimer = null;
let warnedStorage = false;

function readAll() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return Array.isArray(list) ? list.filter(validSession) : [];
  } catch {
    return [];
  }
}

function writeAll(list) {
  try {
    localStorage.setItem(STORE, JSON.stringify(list));
    if (session) localStorage.setItem(CURRENT, session.id);
    else localStorage.removeItem(CURRENT);
  } catch {
    if (!warnedStorage) app.toast(t('rs.storageFull'));
    warnedStorage = true;
  }
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!session) return;
  const list = readAll().filter((s) => s.id !== session.id);
  list.push(session);
  writeAll(list);
  renderStatus();
}

const persistSoon = () => {
  if (!saveTimer) saveTimer = setTimeout(persist, 1000);
};

const validSession = (s) => s && typeof s.id === 'string' && typeof s.participant === 'string' && Array.isArray(s.events);

function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `P-${Array.from({ length: 4 }, () => abc[Math.floor(Math.random() * abc.length)]).join('')}`;
}

// ---------- logging ----------

export function log(type, data = {}) {
  if (!session) return;
  session.events.push({ t: Date.now() - session.startedAt, type, ...data });
  persistSoon();
}

// A saved plan's numbers and answers, kept with the session (thumbnails stay out).
export function recordPlan(plan) {
  if (!session) return;
  const { name, round, scores, summary, greening, why, items, checks, saved } = plan;
  session.plans = session.plans.filter((p) => p.name !== name);
  session.plans.push({
    name, round: round ?? null, saved, scores, greening: greening ?? null, why: why ?? null, items: items ?? [], checks: checks ?? null,
    residents: Math.round(summary.residents), jobs: Math.round(summary.jobs), bricks: plan.bricks.length,
  });
  log('save_plan', { plan: name, round: round ?? null });
}

export const active = () => !!session;

// ---------- consent ----------

function startConsent() {
  if (session) return app.toast(t('rs.already'));
  const code = el('input', { type: 'text', value: newCode(), maxLength: 16, 'aria-label': t('rs.code') });
  const group = el('input', { type: 'text', maxLength: 32, placeholder: t('rs.groupPh'), 'aria-label': t('rs.group') });
  const age = el('select', { 'aria-label': t('rs.age') }, ...AGES.map((a) => el('option', { value: a, text: t(`rs.age.${a}`) })));
  age.value = 'na';
  const yard = el('select', { 'aria-label': t('rs.yard') }, ...YARDS.map((a) => el('option', { value: a, text: t(`rs.yard.${a}`) })));
  yard.value = 'na';
  const agree = el('input', { type: 'checkbox' });
  const audio = el('input', { type: 'checkbox' });
  const guardian = el('input', { type: 'checkbox' });
  const guardianRow = el('label', { class: 'check-row', hidden: true }, guardian, t('rs.guardian'));
  age.onchange = () => { guardianRow.hidden = age.value !== 'u18'; };
  const start = () => {
    if (!agree.checked) {
      app.toast(t('rs.mustAgree'));
      return false;
    }
    if (age.value === 'u18' && !guardian.checked) {
      app.toast(t('rs.mustGuardian'));
      return false;
    }
    const now = Date.now();
    const place = app.place();
    session = {
      format: FILE,
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      participant: code.value.trim().slice(0, 16) || newCode(),
      group: group.value.trim().slice(0, 32),
      lang: getLang(),
      age: age.value,
      yard: yard.value,
      consentAt: new Date(now).toISOString(),
      demo: !!STUDY.demo,
      consentVersion: CONSENT_VERSION,
      ethicsRef: STUDY.demo ? '' : STUDY.ethicsRef,
      audioConsent: !STUDY.demo && audio.checked,
      startedAt: now,
      endedAt: null,
      place,
      device: matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse',
      events: [],
      plans: [],
      survey: null,
    };
    log('session_start', { place: place.name });
    persist();
    renderStatus();
    app.toast(t('rs.started', { code: session.participant }));
    return true;
  };
  // Blank study details show as a visible gap, and the facilitator gets a warning above the text.
  // A concept demo says so plainly and leaves out the study-only details.
  const demo = !!STUDY.demo;
  const fill = (v) => String(v ?? '').trim() || t('rs.blank');
  const missing = missingStudyFields();
  const info = (demo
    ? [
      ['🧭', 'do', { min: STUDY.minutes }],
      ['📝', 'what'],
      ['🕶️', 'anon'],
      ['💻', 'demoKeep'],
      ['🙋', 'voluntary'],
      ['🗑️', 'demoWithdraw'],
      ['✍️', 'names'],
    ]
    : [
      ['🧭', 'do', { min: STUDY.minutes }],
      ['📝', 'what'],
      ['🕶️', 'anon'],
      ['🔒', 'keep', { years: STUDY.retentionYears, storage: fill(STUDY.storage) }],
      ['🙋', 'voluntary'],
      STUDY.reward ? ['🎁', 'reward', { reward: STUDY.reward }] : null,
      ['🗑️', 'withdraw', { date: fill(STUDY.withdrawBy) }],
      ['⚖️', 'risks'],
      ['✍️', 'names'],
    ]).filter(Boolean);
  openModal({
    title: t(demo ? 'rs.demoTitle' : 'rs.consentTitle'),
    wide: true,
    body: el('div', { class: 'consent' },
      missing.length ? el('p', { class: 'consent-warn', text: t('rs.missing', { fields: missing.join(', ') }) }) : null,
      demo ? el('p', { class: 'consent-demo', text: t('rs.demoNotice') }) : null,
      demo
        ? el('p', { class: 'big-q', text: t('rs.demoLead') })
        : el('p', { class: 'big-q', text: STUDY.title.trim() ? `${STUDY.title.trim()}. ${t('rs.consentLead')}` : t('rs.consentLead') }),
      demo ? null : el('dl', { class: 'stats consent-who' },
        el('dt', { text: t('rs.who') }), el('dd', { text: `${fill(STUDY.researcher)}, ${fill(STUDY.institution)}` }),
        el('dt', { text: t('rs.contact') }), el('dd', { text: fill(STUDY.contact) }),
        el('dt', { text: t('rs.ethics') }), el('dd', { text: fill(STUDY.ethicsRef) })),
      el('ul', { class: 'icon-list' },
        ...info.map(([icon, k, vars]) => el('li', {}, el('span', { text: icon }), t(`rs.info.${k}`, vars)))),
      el('div', { class: 'form-grid' },
        el('label', {}, t('rs.code'), code),
        el('label', {}, t('rs.group'), group),
        el('label', {}, t('rs.age'), age),
        el('label', {}, t('rs.yard'), yard)),
      el('label', { class: 'check-row' }, agree, t(demo ? 'rs.demoAgree' : 'rs.agree')),
      demo ? null : el('label', { class: 'check-row' }, audio, t('rs.audio')),
      guardianRow,
      demo ? null : el('p', { class: 'muted small', text: t('rs.paperForm') })),
    actions: [
      { label: t('rs.decline'), onClick: () => app.toast(t('rs.declined')) },
      { label: t('rs.start'), primary: true, onClick: start },
    ],
  });
}

// ---------- survey ----------

function likert(name, value, onPick) {
  const wrap = el('div', { class: 'likert', role: 'radiogroup', 'aria-label': name });
  const render = () => wrap.replaceChildren(...[1, 2, 3, 4, 5].map((v) => el('button', {
    type: 'button',
    class: value() === v ? 'on' : '',
    title: t(`sv.scale${v}`),
    'aria-label': t(`sv.scale${v}`),
    'aria-pressed': String(value() === v),
    text: ['😠', '🙁', '😐', '🙂', '😄'][v - 1],
    onclick: () => { onPick(v); render(); },
  })));
  render();
  return wrap;
}

// SUS: odd items score (answer − 1), even items (5 − answer); the sum times 2.5 gives 0–100.
export function susScore(answers) {
  if (!Array.isArray(answers) || answers.length !== SUS || answers.some((v) => !(v >= 1 && v <= 5))) return null;
  return answers.reduce((s, v, i) => s + (i % 2 === 0 ? v - 1 : 5 - v), 0) * 2.5;
}

function openSurvey() {
  if (!session) return app.toast(t('rs.noSession'));
  const ans = { sus: Array(SUS).fill(0), eng: Array(ENG).fill(0) };
  const open1 = el('textarea', { rows: 2, maxLength: 600 });
  const open2 = el('textarea', { rows: 2, maxLength: 600 });
  const row = (key, arr, i) => el('div', { class: 'sv-row' },
    el('p', { text: `${i + 1}. ${t(`${key}${i + 1}`)}` }),
    likert(t(`${key}${i + 1}`), () => arr[i], (v) => { arr[i] = v; }));
  const submit = () => {
    const missing = ans.sus.filter((v) => !v).length + ans.eng.filter((v) => !v).length;
    if (missing) {
      app.toast(t('sv.missing', { n: missing }));
      return false;
    }
    session.survey = { sus: ans.sus, eng: ans.eng, susScore: susScore(ans.sus), open1: open1.value.trim(), open2: open2.value.trim(), at: Date.now() - session.startedAt };
    session.endedAt = Date.now();
    log('survey', { susScore: session.survey.susScore });
    persist();
    renderStatus();
    thanks();
    return false;
  };
  openModal({
    title: t('sv.title'),
    wide: true,
    body: el('div', { class: 'survey' },
      el('p', { class: 'muted', text: t('sv.lead') }),
      el('div', { class: 'likert-key small muted' }, ...[1, 3, 5].map((v) => el('span', { text: `${['😠', '😐', '😄'][(v - 1) / 2]} ${t(`sv.scale${v}`)}` }))),
      el('h3', { text: t('sv.partA') }),
      ...ans.sus.map((_, i) => row('sv.sus', ans.sus, i)),
      el('h3', { text: t('sv.partB') }),
      ...ans.eng.map((_, i) => row('sv.eng', ans.eng, i)),
      el('h3', { text: t('sv.partC') }),
      el('p', { class: 'consent-note small', text: t('sv.noNames') }),
      el('label', {}, t('sv.open1'), open1),
      el('label', {}, t('sv.open2'), open2)),
    actions: [{ label: t('ui.cancel') }, { label: t('sv.submit'), primary: true, onClick: submit }],
  });
}

function thanks() {
  openModal({
    title: t('sv.thanksTitle'),
    body: el('div', {},
      el('p', { class: 'big-q', text: t('sv.thanks', { code: session.participant }) }),
      el('p', { class: 'muted small', text: t('sv.thanksNext') })),
    actions: [
      { label: t('rs.export'), onClick: () => { exportData(); return false; } },
      { label: t('rs.endSession'), primary: true, onClick: endSession },
    ],
  });
}

function endSession() {
  if (!session) return;
  log('session_end');
  persist();
  session = null;
  writeAll(readAll());
  renderStatus();
}

// ---------- export ----------

function planRows(sessions) {
  const head = ['participant', 'demo', 'group', 'age', 'yard', 'lang', 'place', 'plan', 'round', 'saved_min', 'bricks', 'residents', 'jobs',
    ...INDICATORS.map((a) => `score_${a.id}`), 'canopy_pct', 'paved_pct', 'runoff_m3', 'water_m3_day', 'cost_rm', 'new_trees', 'new_shrubs',
    'native_pct', 'reasons_ranked', 'items_ranked', 'item_reasons', 'note', 'checks', 'sus', 'survey_eng'];
  const rows = [head];
  for (const s of sessions) {
    for (const p of s.plans) {
      const g = p.greening;
      rows.push([s.participant, s.demo ? 1 : 0, s.group, s.age, s.yard, s.lang, s.place?.name, p.name, p.round ?? '', ((p.saved - s.startedAt) / 60000).toFixed(1),
        p.bricks, p.residents, p.jobs, ...INDICATORS.map((a) => Math.round((p.scores?.[a.id] ?? 0) * 100)),
        g?.canopyPct?.toFixed(2), g?.pavedPct?.toFixed(2), g && Math.round(g.runoffM3), g?.waterM3?.toFixed(2), g && Math.round(g.cost),
        g?.newTrees, g?.newShrubs, g?.nativePct?.toFixed(0) ?? '',
        (p.why?.reasons ?? []).join(' > '), (p.why?.items ?? []).map((i) => i.id).join(' > '),
        (p.why?.items ?? []).map((i) => `${i.id}=${i.reasons.join('+')}`).join('; '), p.why?.note ?? '',
        p.checks ? Object.entries(p.checks).map(([k, v]) => `${k}:${v ? 1 : 0}`).join(' ') : '',
        s.survey?.susScore ?? '', s.survey?.eng?.join(' ') ?? '']);
    }
  }
  return rows;
}

function eventRows(sessions) {
  const rows = [['participant', 'group', 't_s', 'type', 'detail']];
  for (const s of sessions) {
    for (const { t: ms, type, ...rest } of s.events) rows.push([s.participant, s.group, (ms / 1000).toFixed(1), type, rest]);
  }
  return rows;
}

function surveyRows(sessions) {
  const rows = [['participant', 'demo', 'group', 'age', 'yard', 'lang', 'consent_version', 'audio_consent', 'minutes', ...Array.from({ length: SUS }, (_, i) => `sus${i + 1}`), 'sus_score',
    ...Array.from({ length: ENG }, (_, i) => `eng${i + 1}`), 'open_neighbourhood', 'open_game']];
  for (const s of sessions) {
    const v = s.survey;
    rows.push([s.participant, s.demo ? 1 : 0, s.group, s.age, s.yard, s.lang, s.consentVersion ?? 1, s.audioConsent ? 1 : 0, s.endedAt ? ((s.endedAt - s.startedAt) / 60000).toFixed(1) : '',
      ...(v?.sus ?? Array(SUS).fill('')), v?.susScore ?? '', ...(v?.eng ?? Array(ENG).fill('')), v?.open1 ?? '', v?.open2 ?? '']);
  }
  return rows;
}

function stamp() {
  return new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
}

function exportSessions(sessions, prefix) {
  if (!sessions.length) return app.toast(t('rs.nothing'));
  return openModal({
    title: t('rs.exportTitle'),
    body: el('div', {},
      el('p', { class: 'muted', text: t('rs.exportLead', { n: sessions.length }) }),
      el('div', { class: 'export-grid' },
        el('button', { text: t('rs.exJson'), onclick: () => download(`${prefix}_${stamp()}.json`, JSON.stringify({ format: FILE, version: 1, sessions }, null, 1)) }),
        el('button', { text: t('rs.exPlans'), onclick: () => download(`${prefix}_plans_${stamp()}.csv`, csv(planRows(sessions)), 'text/csv') }),
        el('button', { text: t('rs.exSurvey'), onclick: () => download(`${prefix}_survey_${stamp()}.csv`, csv(surveyRows(sessions)), 'text/csv') }),
        el('button', { text: t('rs.exEvents'), onclick: () => download(`${prefix}_events_${stamp()}.csv`, csv(eventRows(sessions)), 'text/csv') }))),
    actions: [{ label: t('ui.close'), primary: true }],
  });
}

function exportData() {
  persist();
  exportSessions(readAll(), STUDY.demo ? 'realterra_demo_sessions' : 'realterra_sessions');
}

function withdraw() {
  if (!session) return app.toast(t('rs.noSession'));
  openModal({
    title: t('rs.withdrawTitle'),
    body: el('p', { text: t('rs.withdrawText', { code: session.participant }) }),
    actions: [
      { label: t('ui.cancel') },
      {
        label: t('rs.withdrawYes'),
        danger: true,
        onClick: () => {
          const id = session.id;
          session = null;
          writeAll(readAll().filter((s) => s.id !== id));
          renderStatus();
          app.toast(t('rs.withdrawn'));
        },
      },
    ],
  });
}

// ---------- facilitator dashboard ----------

const imported = new Map(); // session id -> session, from files

function bars(entries, max) {
  return el('div', { class: 'bars' }, ...entries.map(([label, v, sub]) => el('div', { class: 'bar-row' },
    el('span', { class: 'bar-label', text: label }),
    el('span', { class: 'bar-track' }, el('i', { style: `width:${max ? Math.round((v / max) * 100) : 0}%` })),
    el('span', { class: 'bar-val', text: sub ?? String(v) }))));
}

function mean(vals) {
  const v = vals.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

function facilitator() {
  persist();
  const sessions = [...new Map([...readAll(), ...imported.values()].map((s) => [s.id, s])).values()];
  const file = el('input', { type: 'file', accept: '.json,application/json', multiple: true, hidden: true });
  file.onchange = async () => {
    let added = 0, bad = 0;
    for (const f of file.files) {
      try {
        const data = JSON.parse(await f.text());
        const list = data?.format === FILE ? data.sessions : validSession(data) ? [data] : null;
        if (!Array.isArray(list)) throw new Error('format');
        for (const s of list) {
          if (validSession(s)) {
            imported.set(s.id, s);
            added++;
          } else bad++;
        }
      } catch {
        bad++;
      }
    }
    app.toast(t('fac.imported', { n: added, bad }));
    facilitator();
  };

  // Reasons: a reason ranked first scores 3, second 2, third 1 (and so on for longer lists).
  const reasonPts = new Map(REASONS.map((r) => [r.id, 0]));
  const itemPts = new Map();
  const roundStats = { dream: [], reality: [] };
  for (const s of sessions) {
    for (const p of s.plans) {
      const rs = p.why?.reasons ?? [];
      rs.forEach((id, k) => reasonPts.set(id, (reasonPts.get(id) ?? 0) + Math.max(1, 3 - k)));
      (p.why?.items ?? []).forEach((it, k) => itemPts.set(it.id, (itemPts.get(it.id) ?? 0) + (5 - k)));
      if (p.round && p.greening) roundStats[p.round].push(p);
    }
  }
  const reasons = [...reasonPts].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const items = [...itemPts].sort((a, b) => b[1] - a[1]).slice(0, 20);
  const sus = sessions.map((s) => s.survey?.susScore).filter(Number.isFinite);
  const eng = Array.from({ length: ENG }, (_, i) => mean(sessions.map((s) => s.survey?.eng?.[i])));
  const roundRow = (key, f) => ['dream', 'reality'].map((r) => {
    const v = mean(roundStats[r].map(f));
    return v === null ? '–' : key(v);
  });
  const roundTable = el('table', { class: 'cmp-table' },
    el('thead', {}, el('tr', {}, el('th'), el('th', { text: t('round.dream') }), el('th', { text: t('round.reality') }))),
    el('tbody', {}, ...[
      [t('fac.plans'), (v) => v, () => 1],
      [t('g.canopy'), gfmt.pct, (p) => p.greening.canopyPct],
      [t('g.runoff'), gfmt.m3, (p) => p.greening.runoffM3],
      [t('g.cost'), gfmt.rm, (p) => p.greening.cost],
      [t('g.water'), gfmt.m3, (p) => p.greening.waterM3],
      [t('g.newTrees'), (v) => v.toFixed(1), (p) => p.greening.newTrees],
    ].map(([label, f, get], k) => el('tr', {}, el('td', { text: label }),
      ...(k === 0 ? ['dream', 'reality'].map((r) => String(roundStats[r].length)) : roundRow(f, get)).map((v) => el('td', { text: v }))))));
  const people = el('table', { class: 'cmp-table' },
    el('thead', {}, el('tr', {}, ...['fac.code', 'rs.group', 'fac.plans', 'fac.minutes', 'SUS'].map((k) => el('th', { text: k === 'SUS' ? k : t(k) })))),
    el('tbody', {}, ...sessions.map((s) => el('tr', {},
      el('td', { text: s.participant }), el('td', { text: s.group || '–' }), el('td', { text: String(s.plans.length) }),
      el('td', { text: s.endedAt ? ((s.endedAt - s.startedAt) / 60000).toFixed(0) : '…' }),
      el('td', { text: s.survey?.susScore ?? '–' })))));
  const groups = new Set(sessions.map((s) => s.group).filter(Boolean));
  openModal({
    title: t('fac.title'),
    wide: true,
    body: el('div', { class: 'facilitator' },
      el('div', { class: 'kpis' },
        el('div', {}, el('b', { text: String(sessions.length) }), el('span', { text: t('fac.participants') })),
        el('div', {}, el('b', { text: String(groups.size) }), el('span', { text: t('fac.groups') })),
        el('div', {}, el('b', { text: sessions.reduce((n, s) => n + s.plans.length, 0) }), el('span', { text: t('fac.plans') })),
        el('div', {}, el('b', { text: sus.length ? mean(sus).toFixed(0) : '–' }), el('span', { text: t('fac.sus', { n: sus.length }) }))),
      sessions.some((s) => s.demo) ? el('p', { class: 'consent-demo', text: t('fac.demo') }) : null,
      sessions.length ? null : el('p', { class: 'muted', text: t('fac.empty') }),
      el('h3', { text: t('fac.reasons') }),
      reasons.length ? bars(reasons.map(([id, v]) => [`${reasonById[id].icon} ${t(`reason.${id}`)}`, v]), reasons[0][1]) : el('p', { class: 'muted small', text: '–' }),
      el('h3', { text: t('fac.items') }),
      items.length ? bars(items.map(([id, v], k) => [`${k + 1}. ${itemIcon(id)} ${itemLabel(id)}`, v]), items[0][1]) : el('p', { class: 'muted small', text: '–' }),
      el('h3', { text: t('fac.rounds') }),
      el('div', { class: 'compare-wrap' }, roundTable),
      el('h3', { text: t('fac.engagement') }),
      bars(eng.map((v, i) => [t(`sv.eng${i + 1}`), v ?? 0, v === null ? '–' : v.toFixed(1)]), 5),
      el('h3', { text: t('fac.people') }),
      el('div', { class: 'compare-wrap' }, people),
      file),
    actions: [
      { label: t('fac.import'), onClick: () => { file.click(); return false; } },
      { label: t('fac.exportAll'), onClick: () => { exportSessions(sessions, 'realterra_workshop'); return false; } },
      { label: t('ui.close'), primary: true },
    ],
  });
}

// ---------- status ----------

function renderStatus() {
  const n = readAll().length;
  const demo = !!STUDY.demo;
  $('researchStatus').textContent = `${session
    ? t('rs.statusOn', { code: session.participant, n: session.events.length })
    : t('rs.statusOff', { n })}${demo ? ` ${t('rs.demoStatus')}` : ''}`;
  $('researchHead').textContent = t(demo ? 'ws.researchDemo' : 'ws.research');
  $('consentBtn').textContent = t(demo ? 'ws.consentDemo' : 'ws.consent');
  $('consentBtn').hidden = !!session;
  $('surveyBtn').disabled = !session;
  $('withdrawBtn').disabled = !session;
  $('researchBadge').hidden = !session;
  $('researchBadge').textContent = session ? `● ${session.participant}${session.demo ? ' · demo' : ''}` : '';
}

export function initResearch(appApi) {
  app = appApi;
  try {
    const id = localStorage.getItem(CURRENT);
    session = id ? readAll().find((s) => s.id === id) ?? null : null;
  } catch {
    session = null;
  }
  $('consentBtn').onclick = startConsent;
  $('surveyBtn').onclick = openSurvey;
  $('exportDataBtn').onclick = exportData;
  $('facilitatorBtn').onclick = facilitator;
  $('withdrawBtn').onclick = withdraw;
  window.addEventListener('pagehide', persist);
  renderStatus();
}

export { renderStatus as refreshResearch };
