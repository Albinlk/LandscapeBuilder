// Paper board for sessions without devices: a top-down map with the planning grid, a sheet of
// cut-out bricks and plants, and a worksheet for ranking choices and reasons. Printed through the
// browser's print dialog, which can also save a PDF.
import { el } from './ui.js';
import { t } from './i18n.js';
import { G, TYPOLOGIES } from './planner.js';
import { SPECIES, COVERS, REASONS, paletteFor } from './species.js';

const MAP_PX = 2000, MARGIN = 70;
const BRICK_COPIES = 12, PLANT_COPIES = 6;

const colName = (i) => (i < 26 ? String.fromCharCode(65 + i) : `A${String.fromCharCode(65 + i - 26)}`);

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// The map with the 40 × 40 grid, column letters and row numbers in the margin, north arrow and scale.
async function gridMap(src, sizeM) {
  const img = await loadImage(src);
  const W = MAP_PX + MARGIN * 2;
  const c = document.createElement('canvas');
  c.width = c.height = W;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, W);
  ctx.drawImage(img, MARGIN, MARGIN, MAP_PX, MAP_PX);
  const px = MAP_PX / G;
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let k = 0; k <= G; k++) {
    ctx.moveTo(MARGIN + k * px, MARGIN);
    ctx.lineTo(MARGIN + k * px, MARGIN + MAP_PX);
    ctx.moveTo(MARGIN, MARGIN + k * px);
    ctx.lineTo(MARGIN + MAP_PX, MARGIN + k * px);
  }
  ctx.stroke();
  ctx.fillStyle = '#111';
  ctx.font = 'bold 22px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let k = 0; k < G; k++) {
    const m = MARGIN + (k + 0.5) * px;
    ctx.fillText(colName(k), m, MARGIN / 2);
    ctx.fillText(colName(k), m, W - MARGIN / 2);
    ctx.fillText(String(k + 1), MARGIN / 2, m);
    ctx.fillText(String(k + 1), W - MARGIN / 2, m);
  }
  // North arrow and a scale bar in the top-left cell area, on a white plate.
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillRect(MARGIN + 10, MARGIN + 10, 260, 120);
  ctx.fillStyle = '#111';
  ctx.beginPath();
  ctx.moveTo(MARGIN + 50, MARGIN + 25);
  ctx.lineTo(MARGIN + 35, MARGIN + 75);
  ctx.lineTo(MARGIN + 65, MARGIN + 75);
  ctx.closePath();
  ctx.fill();
  ctx.fillText('N', MARGIN + 50, MARGIN + 100);
  const barM = sizeM >= 4000 ? 500 : sizeM >= 2000 ? 250 : 100;
  const barPx = (barM / sizeM) * MAP_PX;
  ctx.fillRect(MARGIN + 100, MARGIN + 70, barPx, 10);
  ctx.textAlign = 'left';
  ctx.font = '20px system-ui, sans-serif';
  ctx.fillText(`${barM} m`, MARGIN + 100, MARGIN + 100);
  ctx.fillText(t('print.cell', { m: Math.round(sizeM / G) }), MARGIN + 100, MARGIN + 40);
  return c.toDataURL('image/jpeg', 0.9);
}

export async function printBoard({ image, place, sizeM, lat }) {
  const root = document.getElementById('printBoard');
  const map = await gridMap(image, sizeM);
  const date = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const bricks = Object.entries(TYPOLOGIES);
  const plants = paletteFor(lat).map((i) => SPECIES[i]);

  const page1 = el('section', { class: 'print-page' },
    el('h1', { text: `${place} · ${t('print.title')}` }),
    el('p', { class: 'print-sub', text: `${sizeM / 1000} km × ${sizeM / 1000} km · ${date} · ${t('print.howTo')}` }),
    el('img', { class: 'print-map', src: map, alt: '' }),
    el('div', { class: 'print-legend' }, ...bricks.map(([id, b]) => el('span', {},
      el('i', { style: `background:${b.color}` }, b.letter), t(`brick.${id}`)))));

  const page2 = el('section', { class: 'print-page' },
    el('h2', { text: t('print.cutTitle') }),
    el('p', { class: 'print-sub', text: t('print.cutHow') }),
    el('div', { class: 'tokens' }, ...bricks.flatMap(([id, b]) => Array.from({ length: BRICK_COPIES }, () => el('span', {
      class: 'token brick-token', style: `background:${b.color}`,
    }, el('b', { text: b.letter }), el('small', { text: t(`brick.${id}`) }))))),
    el('div', { class: 'tokens' }, ...plants.flatMap((s) => Array.from({ length: PLANT_COPIES }, () => el('span', { class: 'token plant-token' },
      el('b', { text: s.icon }), el('small', { text: t(`sp.${s.id}`) }))))),
    el('div', { class: 'tokens' }, ...COVERS.map((cv) => el('span', { class: 'token cover-token', style: `background:${cv.color}` },
      el('b', { text: cv.icon }), el('small', { text: t(`cover.${cv.id}`) })))));

  const reasonBoxes = () => el('div', { class: 'reason-boxes' }, ...REASONS.map((r) => el('span', {}, '☐ ', r.icon, ' ', t(`reason.${r.id}`))));
  const page3 = el('section', { class: 'print-page' },
    el('h2', { text: t('print.sheetTitle') }),
    el('p', { class: 'print-sub', text: `${t('rs.code')}: ________________   ${t('rs.group')}: ________________` }),
    el('p', { text: t('why.rankItems') }),
    el('table', { class: 'sheet' },
      el('thead', {}, el('tr', {}, el('th', { text: '#' }), el('th', { text: t('print.item') }), el('th', { text: t('why.perItem') }))),
      el('tbody', {}, ...[1, 2, 3, 4, 5].map((n) => el('tr', {}, el('td', { text: String(n) }), el('td'), el('td', {}, reasonBoxes()))))),
    el('p', { class: 'print-q', text: t('why.rankReasons') }),
    el('p', { text: '1. ______________________   2. ______________________   3. ______________________' }),
    el('p', { class: 'print-q', text: t('why.note') }),
    el('div', { class: 'lines' }, el('i'), el('i'), el('i')));

  root.replaceChildren(page1, page2, page3);
  root.hidden = false;
  document.body.classList.add('printing');
  const done = () => {
    document.body.classList.remove('printing');
    root.hidden = true;
    root.replaceChildren();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  // Give the browser a moment to lay out the images before the dialog takes its snapshot.
  await Promise.all([...root.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
  window.print();
}
