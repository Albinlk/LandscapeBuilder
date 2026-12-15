// Small DOM helpers shared by the HUD modules: element builder, modal dialog, file download.
import { t } from './i18n.js';

// el('button', { class: 'on', text: 'Go', onclick }, child, ...). Falsy children are skipped.
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid);
  return e;
}

let current = null;

// Opens the one modal dialog. actions: [{ label, primary, onClick }], where onClick returning
// false keeps the dialog open. Returns a function that closes it.
export function openModal({ title, body, actions = [], wide = false, dismissible = true, onClose }) {
  current?.close(true);
  const root = document.getElementById('modal');
  const close = (silent) => {
    if (current?.close !== close) return;
    current = null;
    root.hidden = true;
    root.replaceChildren();
    document.removeEventListener('keydown', onKey);
    if (!silent) onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissible) close();
  };
  const bar = el('div', { class: 'modal-actions' }, actions.map((a) => el('button', {
    class: a.primary ? 'primary-btn' : a.danger ? 'danger-btn' : null,
    text: a.label,
    disabled: a.disabled,
    onclick: () => {
      if (a.onClick?.() !== false) close(true);
    },
  })));
  const head = el('div', { class: 'modal-head' },
    el('h2', { text: title }),
    dismissible && el('button', { class: 'modal-x', text: '✕', 'aria-label': t('ui.close'), onclick: () => close() }));
  const card = el('div', { class: `modal-card panel${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    head, el('div', { class: 'modal-body' }, body), actions.length ? bar : null);
  root.replaceChildren(card);
  root.hidden = false;
  root.onclick = (e) => {
    if (e.target === root && dismissible) close();
  };
  document.addEventListener('keydown', onKey);
  current = { close };
  card.querySelector('button.primary-btn, input, textarea, select')?.focus({ preventScroll: true });
  return close;
}

export const modalOpen = () => !!current;

export function download(name, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// CSV with quoting for commas, quotes and line breaks. A leading BOM lets Excel read UTF-8.
export function csv(rows) {
  const cell = (v) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
