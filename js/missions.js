// Missions: goal sets generated for each place from its real-city scores. Every mission is
// calibrated against a "witness" plan that the planner simulates off-screen, so each target is
// reachable within the brick budget; the player has to find a plan at least that good.
import { G } from './planner.js';
import { t } from './i18n.js';

const pts = (v) => Math.round(v * 100);
const SYM = { '>=': '≥', '<=': '≤' };
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

// Summary goals; `down`/`up` round a target to a clean value the witness still meets.
const SUMMARY = {
  residents: { fmt: (v) => compact.format(v), down: (v) => Math.floor(v / 10) * 10 },
  greenHa: { fmt: (v) => `${v.toFixed(1)} ha`, down: (v) => Math.floor(v * 10) / 10 },
  co2Day: { fmt: (v) => `${Math.round(v)} t/${t('u.day')}`, up: (v) => Math.ceil(v) },
};

export function goalLabel(g) {
  if (g.kind === 'bricks') return t('goal.bricks', { n: g.target });
  if (g.kind === 'score') return `${t(`ind.${g.key}`)} ${SYM[g.op]} ${g.target}`;
  return `${t(`sum.${g.key}`)} ${SYM[g.op]} ${SUMMARY[g.key].fmt(g.target)}`;
}

export function goalValueText(g, v) {
  if (g.kind === 'bricks') return `${v} / ${g.target}`;
  if (g.kind === 'score') return String(v);
  return SUMMARY[g.key].fmt(v);
}

// A goal's value from a live planner or a simulated result: scores in points, summaries raw.
function valueOf(g, r) {
  if (g.kind === 'score') return pts(r.scores[g.key]);
  if (g.kind === 'summary') return r.summary[g.key];
  return r.bricks;
}

const isMet = (g, v) => (g.op === '>=' ? v >= g.target : v <= g.target);

const allCells = () => Array.from({ length: G * G }, (_, c) => c);
const sortBy = (cells, key) => cells.slice().sort((a, b) => key(a) - key(b));

// Candidate mission recipes. Each names its main goal, the goals it must not break, a brick budget,
// and a witness plan built from simple rules over the real-city grid.
function recipes(p) {
  const { scores: b, summary: s, grid: g } = p.initial;
  const people = s.residents + s.jobs;
  const workers = s.residents * 0.55;
  const cellsDist = (a, c) => {
    const [ax, az] = p.center(a), [cx, cz] = p.center(c);
    return Math.hypot(ax - cx, az - cz);
  };
  // Cheap land first: few residents, jobs and shops, and no existing green to lose.
  const cheap = sortBy(allCells(), (c) => g.res[c] + g.jobs[c] + g.amen[c] / 50 + g.green[c]);
  const out = [];

  if (people > 200 && b.balance < 0.9) {
    const jobHeavy = s.jobs > workers;
    out.push({
      id: 'balance',
      title: t('mi.balance'),
      brief: t(jobHeavy ? 'mi.balanceJobs' : 'mi.balanceHomes', { jobs: compact.format(s.jobs), workers: compact.format(workers) }),
      main: { kind: 'score', key: 'balance', op: '>=' },
      keep: [{ kind: 'summary', key: 'greenHa', op: '>=', target: SUMMARY.greenHa.down(s.greenHa) }],
      budget: 30,
      witness: cheap.slice(0, 30).map((c) => (jobHeavy ? [c, 'tower', 40] : [c, 'office', 15])),
    });
  }

  if (b.green < 0.85) {
    out.push({
      id: 'green',
      title: t('mi.green'),
      brief: t('mi.greenBrief'),
      main: { kind: 'score', key: 'green', op: '>=' },
      keep: s.residents > 200
        ? [{ kind: 'summary', key: 'residents', op: '>=', target: Math.floor((s.residents * 0.97) / 10) * 10 }]
        : [],
      budget: 30,
      witness: cheap.slice(0, 30).map((c) => [c, 'park', 0]),
    });
  }

  if (people > 200 && b.mobility < 0.9) {
    // Hubs where many people live or work but no frequent service is near; homes on cheap land closest to jobs.
    const hubs = sortBy(allCells(), (c) => -(g.res[c] + g.jobs[c])).filter((c) => g.transitNear[c] < 0.5).slice(0, 4);
    let wx = 0, wz = 0, wsum = 0;
    for (const c of allCells()) {
      const [x, z] = p.center(c);
      wx += x * g.jobs[c];
      wz += z * g.jobs[c];
      wsum += g.jobs[c];
    }
    const jc = p.cellAt(wsum ? wx / wsum : 0, wsum ? wz / wsum : 0);
    const homes = sortBy(cheap.slice(0, 150).filter((c) => !hubs.includes(c)), (c) => cellsDist(c, jc)).slice(0, 30 - hubs.length);
    out.push({
      id: 'mobility',
      title: t('mi.mobility'),
      brief: t('mi.mobilityBrief', { pct: Math.round(s.car * 100) }),
      main: { kind: 'score', key: 'mobility', op: '>=' },
      keep: [{ kind: 'summary', key: 'co2Day', op: '<=', target: Math.round(s.co2Day * 0.9), optional: true }],
      budget: 30,
      witness: [...hubs.map((c) => [c, 'transit', 0]), ...homes.map((c) => [c, 'tower', 30])],
    });
  }

  if (s.residents > 200 && b.proximity < 0.9) {
    // For the residents with the worst walk access, add whatever service is missing next door.
    const needy = sortBy(allCells().filter((c) => g.res[c] > 0), (c) => -g.res[c] * (1 - g.access[c])).slice(0, 10);
    const used = new Set(), witness = [];
    for (const c of needy) {
      const missing = [];
      if (g.dist.amenity[c] > 500) missing.push('amenity');
      if (g.dist.park[c] > 500) missing.push('park');
      if (g.transitNear[c] < 0.5) missing.push('transit'); // no stop, or only a thin service, within 500 m
      const ci = c % G, cj = Math.floor(c / G);
      const around = [];
      for (let dj = -2; dj <= 2; dj++) {
        for (let di = -2; di <= 2; di++) {
          const i = ci + di, j = cj + dj;
          if (i >= 0 && j >= 0 && i < G && j < G && !used.has(j * G + i)) around.push(j * G + i);
        }
      }
      const spots = sortBy(around, (x) => g.res[x] + g.jobs[x] + g.amen[x] / 50 + g.green[x] / 5);
      missing.forEach((type, k) => {
        if (spots[k] === undefined || witness.length >= 24) return;
        used.add(spots[k]);
        witness.push([spots[k], type, type === 'amenity' ? 2 : 0]);
      });
    }
    out.push({
      id: 'proximity',
      title: t('mi.proximity'),
      brief: t('mi.proximityBrief'),
      main: { kind: 'score', key: 'proximity', op: '>=' },
      keep: [
        { kind: 'summary', key: 'residents', op: '>=', target: Math.floor((s.residents * 0.97) / 10) * 10 },
        { kind: 'score', key: 'diversity', op: '>=', target: pts(b.diversity) - 1 },
      ],
      budget: 24,
      witness,
    });
  }

  if (s.residents < 200) {
    // A compact settlement around the centre: a stop, shops, parks, then homes.
    const ring = sortBy(allCells(), (c) => Math.hypot(...p.center(c)));
    const plan = ['transit', 'amenity', 'amenity', 'amenity', 'park', 'park', 'park'];
    out.push({
      id: 'town',
      title: t('mi.town'),
      brief: t('mi.townBrief'),
      main: { kind: 'summary', key: 'residents', op: '>=' },
      keep: [{ kind: 'score', key: 'proximity', op: '>=', target: 60 }],
      budget: 30,
      witness: ring.slice(0, 30).map((c, k) => [c, plan[k] ?? 'housing', plan[k] === 'amenity' ? 2 : 6]),
    });
  } else {
    const nearTransit = sortBy(cheap.slice(0, 150), (c) => g.dist.transit[c]).slice(0, 25);
    out.push({
      id: 'grow',
      title: t('mi.grow'),
      brief: t('mi.growBrief'),
      main: { kind: 'summary', key: 'residents', op: '>=' },
      keep: [
        { kind: 'summary', key: 'greenHa', op: '>=', target: SUMMARY.greenHa.down(s.greenHa) },
        { kind: 'score', key: 'mobility', op: '>=', target: pts(b.mobility) - 1 },
      ],
      budget: 25,
      witness: nearTransit.map((c) => [c, 'tower', 20]),
    });
  }
  return out;
}

const DIFFICULTY = ['diff.easy', 'diff.medium', 'diff.hard'];

export function makeMissions(planner) {
  const base = { scores: planner.initial.scores, summary: planner.initial.summary, bricks: 0 };
  const missions = [];
  for (const r of recipes(planner)) {
    if (!r.witness.length) continue;
    const w = planner.simulate(r.witness);
    const main = { ...r.main };
    const from = valueOf(main, base), best = valueOf(main, w);
    let level;
    if (main.kind === 'score') {
      const gain = best - from;
      if (gain < 3) continue; // nothing worth chasing here
      main.target = Math.min(best, from + Math.max(2, Math.round(gain * 0.7)));
      const need = main.target - from;
      level = need <= 6 ? 0 : need <= 15 ? 1 : 2;
    } else {
      const gain = best - from;
      if (gain < Math.max(100, from * 0.05)) continue;
      main.target = Math.floor((from + gain * 0.7) / 10) * 10;
      const need = (main.target - from) / Math.max(from, 1);
      level = from < 200 ? 1 : need <= 0.15 ? 0 : need <= 0.4 ? 1 : 2;
    }
    // Side goals must hold for the witness too: optional ones are dropped, others relaxed to it.
    const keep = [];
    for (const k of r.keep) {
      const v = valueOf(k, w);
      if (isMet(k, v)) keep.push({ ...k });
      else if (!k.optional) {
        const t = k.kind === 'score' ? v : k.op === '>=' ? SUMMARY[k.key].down(v) : SUMMARY[k.key].up(v);
        keep.push({ ...k, target: t });
      }
    }
    const goals = [main, ...keep, { kind: 'bricks', op: '<=', target: r.budget }]
      .map((goal) => ({ ...goal, base: valueOf(goal, base), label: goalLabel(goal) }));
    missions.push({
      id: r.id, title: r.title, brief: r.brief, budget: r.budget,
      level, difficulty: t(DIFFICULTY[level]), goals, witness: r.witness,
    });
  }
  return missions.sort((a, b) => a.level - b.level);
}

export function checkMission(m, planner) {
  const r = { scores: planner.scores, summary: planner.summary, bricks: planner.tiles.size };
  const goals = m.goals.map((g) => {
    const value = valueOf(g, r);
    const met = isMet(g, value);
    const span = g.target - g.base;
    const progress = met ? 1 : span ? Math.min(1, Math.max(0, (value - g.base) / span)) : 0;
    return { ...g, value, met, progress };
  });
  return { goals, done: goals.every((g) => g.met), bricks: r.bricks };
}

// One star for finishing, more for finishing on a fraction of the brick budget.
export function starsFor(m, bricks) {
  return bricks <= m.budget * 0.5 ? 3 : bricks <= m.budget * 0.75 ? 2 : 1;
}
