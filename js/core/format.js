import { state } from './state.js';

export const fmt = (n) => (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const escapeHtml = (str) => String(str ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// ---------------- Undo toast ----------------

export function showUndoToast(message, undoFn) {
  const existing = document.querySelector('.undo-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'undo-toast';
  toast.innerHTML = `<span>${message}</span><button class="undo-btn" type="button">Undo</button>`;
  document.body.appendChild(toast);
  const remove = () => toast.remove();
  const timer = setTimeout(remove, 6000);
  toast.querySelector('.undo-btn').addEventListener('click', () => {
    clearTimeout(timer);
    undoFn();
    remove();
  });
}

// ---------------- Derived values ----------------

export function toEUR(amount, currency) {
  return currency === 'EUR' ? Number(amount) : Number(amount) / (state.rate || 1);
}

export const fmt0 = (n) => (n < 0 ? '- € ' : '€ ') + Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-US');

export const fmtSigned = (n) => (n >= 0 ? '+ ' : '- ') + '€ ' + Math.abs(Math.round(n)).toLocaleString('en-US');

export const fmtRON = (n) => (n < 0 ? '- ' : '') + Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-US') + ' RON';

export function portfolioTotals() {
  let inv = 0, val = 0, cash = 0, ron = 0;
  state.brokers.forEach(b => {
    inv += toEUR(b.investitie, b.currency);
    const v = toEUR(b.valoare_port, b.currency);
    val += v;
    if (b.currency === 'RON') ron += v;
  });
  state.cash.forEach(c => cash += toEUR(c.amount, c.currency));
  return { inv, val, cash, ron, gain: val - inv, gainPct: inv ? (val - inv) / inv * 100 : 0 };
}

export function withAlpha(hex, alpha) {
  const h = String(hex).replace('#', '').trim();
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const n = parseInt(full, 16) || 0;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function compactEUR(v) {
  const a = Math.abs(v);
  if (a >= 1e6) return '€ ' + (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return '€ ' + (v / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return '€ ' + Math.round(v);
}

export function categoryTotalForMonth(month) {
  return state.categories.reduce((sum, c) => sum + (state.spending[c.id]?.[month] || 0), 0);
}

export function categoryYearTotal(catId) {
  let t = 0; for (let m = 1; m <= 12; m++) t += state.spending[catId]?.[m] || 0; return t;
}
