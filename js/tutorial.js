// Guided tour: one big icon and one short sentence per step, a spotlight on the control it is
// about, and optional read-aloud in the chosen language. Shown once per browser, then from the ?
// button.
import { el } from './ui.js';
import { t, getLang, onLang } from './i18n.js';

const SEEN = 'realterra.tutorial.seen';
const COARSE = window.matchMedia('(pointer: coarse)').matches;
const STEPS = [
  { icon: '🗺️', key: 'tut.welcome' },
  { icon: '🖐️', key: 'tut.tools', target: '#tools' },
  { icon: COARSE ? '👆' : '🖱️', key: COARSE ? 'tut.lookTouch' : 'tut.lookMouse' },
  { icon: '🌳', key: 'tut.plant', target: '[data-tool="plant"]' },
  { icon: '🏡', key: 'tut.yard', target: '[data-tool="yard"]' },
  { icon: '🧱', key: 'tut.plan', target: '[data-tool="plan"]' },
  { icon: '📊', key: 'tut.dashboard', target: '#tabs [data-tab="plan"]' },
  { icon: '🎲', key: 'tut.workshop', target: '#tabs [data-tab="workshop"]' },
  { icon: '↶', key: 'tut.undo', target: '.history-btns' },
  { icon: '❓', key: 'tut.help', target: '#helpBtn' },
];

let step = 0;
let speak = false;
let root = null;
let onDone = null;
let spoken = -1; // step last read aloud, so a resize does not repeat it

function say(text) {
  if (!speak || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const want = getLang() === 'ms' ? 'ms' : 'en';
  u.lang = want === 'ms' ? 'ms-MY' : 'en-GB';
  const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(want));
  if (voice) u.voice = voice;
  u.rate = 0.95;
  speechSynthesis.speak(u);
}

function visibleRect(sel) {
  const node = sel && document.querySelector(sel);
  if (!node) return null;
  const r = node.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight ? r : null;
}

function render() {
  const s = STEPS[step];
  const text = t(s.key);
  const r = visibleRect(s.target);
  const spot = el('div', { class: 'tut-spot' });
  if (r) {
    const pad = 6;
    Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
  } else spot.classList.add('none');
  const dots = el('div', { class: 'tut-dots' }, ...STEPS.map((_, i) => el('i', { class: i === step ? 'on' : '' })));
  const card = el('div', { class: 'tut-card panel', role: 'dialog', 'aria-live': 'polite', 'aria-label': t('tut.title') },
    el('div', { class: 'tut-icon', text: s.icon, 'aria-hidden': 'true' }),
    el('p', { class: 'tut-text', text }),
    dots,
    el('div', { class: 'tut-actions' },
      el('button', { class: speak ? 'on' : '', text: '🔊', title: t('tut.speak'), 'aria-label': t('tut.speak'), 'aria-pressed': String(speak), onclick: () => { speak = !speak; if (!speak) window.speechSynthesis?.cancel(); spoken = -1; render(); } }),
      el('button', { text: t('tut.skip'), onclick: close }),
      step > 0 ? el('button', { text: '◀', 'aria-label': t('ui.back'), onclick: () => { step--; render(); } }) : null,
      el('button', { class: 'primary-btn', text: step < STEPS.length - 1 ? '▶' : t('tut.done'), 'aria-label': t('ui.next'), onclick: next })));
  // Beside the spotlight when there is room, otherwise in the middle of the screen.
  if (r) {
    const below = r.bottom + 200 < innerHeight;
    card.style.top = below ? `${Math.min(innerHeight - 190, r.bottom + 14)}px` : `${Math.max(10, r.top - 200)}px`;
    card.style.left = `${Math.min(Math.max(10, r.left), innerWidth - Math.min(340, innerWidth - 20) - 10)}px`;
  } else card.classList.add('center');
  root.replaceChildren(spot, card);
  if (spoken !== step) say(text);
  spoken = step;
}

function next() {
  if (step < STEPS.length - 1) {
    step++;
    render();
  } else close();
}

function close() {
  try { localStorage.setItem(SEEN, '1'); } catch { /* shown again next time */ }
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  root.hidden = true;
  root.replaceChildren();
  document.removeEventListener('keydown', onKey, true);
  onDone?.();
}

function onKey(e) {
  if (e.key === 'Escape') close();
  else if (e.key === 'ArrowRight' || e.key === 'Enter') next();
  else if (e.key === 'ArrowLeft' && step > 0) {
    step--;
    render();
  } else return;
  e.stopImmediatePropagation();
  e.preventDefault();
}

export function startTutorial(done) {
  root = document.getElementById('tutorial');
  onDone = done;
  step = 0;
  spoken = -1;
  root.hidden = false;
  document.addEventListener('keydown', onKey, true);
  render();
}

export function tutorialSeen() {
  try { return localStorage.getItem(SEEN) === '1'; } catch { return true; }
}

window.addEventListener('resize', () => {
  if (root && !root.hidden) render();
});
onLang(() => {
  if (root && !root.hidden) render();
});
