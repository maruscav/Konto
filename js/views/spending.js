import { loadDashboardData } from '../core/data.js';
import { renderCharts } from '../core/charts.js';
import { categoryTotalForMonth, categoryYearTotal, escapeHtml, fmt, fmtRON, showUndoToast } from '../core/format.js';
import { MONTHS, state, uid } from '../core/state.js';
import { isPrivate } from '../core/ui.js';
import { db } from '../core/vault.js';
import { renderSummary } from './cashflow.js';
import { renderDashboard } from './overview.js';

let openPopover = null;

export function renderSpending() {
  renderQuickAddCategories();
 
  const thead = document.getElementById('spending-thead-row');
  thead.innerHTML = '<th data-col="name">Category</th>'
    + MONTHS.map((m, i) => `<th data-col="${i + 1}">${m}</th>`).join('')
    + '<th data-col="total">Total</th><th class="row-actions" data-col="actions"></th>';
 
  const tbody = document.getElementById('spending-tbody');
  tbody.innerHTML = '';
 
  let max = 0;
  state.categories.forEach(c => { for (let m = 1; m <= 12; m++) max = Math.max(max, state.spending[c.id]?.[m] || 0); });
  const fmtCell = (v) => v.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
 
  state.categories.forEach(cat => {
    const tr = document.createElement('tr');
    let cells = `<td data-col="name"><input class="name-input" data-cat="${cat.id}" data-field="catname" value="${escapeHtml(cat.name)}"/></td>`;
    for (let m = 1; m <= 12; m++) {
      const v = state.spending[cat.id]?.[m] || 0;
      const hasNote = !!state.notes[cat.id]?.[m];
      const heat = v > 0 && max ? (v / max).toFixed(3) : 0;
      cells += `<td data-col="${m}"><button type="button" class="heat-cell amt${v ? '' : ' is-empty'}" style="--heat:${heat}" data-cat="${cat.id}" data-month="${m}" aria-label="Edit ${escapeHtml(cat.name)}, ${MONTHS[m - 1]}">${v ? fmtCell(v) : '—'}${hasNote ? '<i class="note-dot" aria-hidden="true"></i>' : ''}</button></td>`;
    }
    cells += `<td class="mono row-total" data-col="total">${fmt(categoryYearTotal(cat.id))}</td>`;
    cells += `<td class="row-actions" data-col="actions"><button class="icon-btn" title="Remove category">✕</button></td>`;
    tr.innerHTML = cells;
 
    tr.querySelectorAll('.heat-cell').forEach(btn => {
      btn.addEventListener('click', () => openCellPopover(btn, btn.dataset.cat, parseInt(btn.dataset.month)));
    });
    tr.querySelector('input[data-field="catname"]').addEventListener('change', async (e) => {
      cat.name = e.target.value;
      await db.from('spending_categories').update({ name: cat.name }).eq('id', cat.id);
    });
    tr.querySelector('.icon-btn').addEventListener('click', async () => {
      if (!confirm(`Delete category "${cat.name}" and hide its amounts for every year? This cannot be undone.`)) return;
      const { error } = await db.from('spending_categories').delete().eq('id', cat.id);
      if (error) return;
      state.categories = state.categories.filter(x => x.id !== cat.id);
      delete state.spending[cat.id];
      renderSpending();
      renderSummary();
    });
    tbody.appendChild(tr);
  });
 
  const totalRow = document.createElement('tr');
  totalRow.className = 'total-row';
  let totalCells = '<td data-col="name">Total discretionary</td>';
  let grand = 0;
  for (let m = 1; m <= 12; m++) {
    const t = categoryTotalForMonth(m);
    grand += t;
    totalCells += `<td class="mono" data-col="${m}">${fmt(t)}</td>`;
  }
  totalCells += `<td class="mono accent-text" data-col="total">${fmt(grand)}</td><td data-col="actions"></td>`;
  totalRow.innerHTML = totalCells;
  tbody.appendChild(totalRow);
 
  // Pills at the top (RON)
  const now = new Date();
  const isCur = state.year === now.getFullYear();
  const monthsN = isCur ? now.getMonth() + 1 : 12;
  const barIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20V10M12 20V4M19 20v-7"/></svg>';
  const calIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  const ytdPill = document.getElementById('spend-ytd-pill');
  if (ytdPill) ytdPill.innerHTML = `${barIcon}<span><strong class="amt">${fmtRON(grand)}</strong> ${isCur ? 'YTD' : state.year} · <strong class="amt">${fmtRON(grand / monthsN)}</strong>/mo avg</span>`;
  const monthPill = document.getElementById('spend-month-pill');
  if (monthPill) {
    monthPill.style.display = isCur ? '' : 'none';
    monthPill.innerHTML = `${calIcon}<span><strong class="amt">${fmtRON(categoryTotalForMonth(now.getMonth() + 1))}</strong> in ${now.toLocaleString('en-US', { month: 'long' })}</span>`;
  }
 
  applyMobileSpendingFilter();
}

// ---------------- Quick add spending ----------------

function renderQuickAddCategories() {
  const sel = document.getElementById('quick-add-category');
  if (!sel) return;
  const prevVal = sel.value;
  sel.innerHTML = state.categories.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  if (state.categories.some(c => c.id === prevVal)) sel.value = prevVal;
}

(function initQuickAddMonthSelect() {
  const sel = document.getElementById('quick-add-month');
  if (!sel) return;
  const curMonth = new Date().getMonth() + 1;
  sel.innerHTML = MONTHS.map((m, i) => `<option value="${i+1}" ${i+1===curMonth?'selected':''}>${m}</option>`).join('');
})();

// Shared by the Spending page form and the floating "+" sheet.
// Returns { error } or { message }.
export async function addQuickSpending(catId, month, amount, noteText, year) {
  if (!catId) return { error: 'Add a category first (in the Spending page).' };
  if (!amount || amount <= 0) return { error: 'Enter an amount greater than 0.' };
  const catName = state.categories.find(c => c.id === catId)?.name || 'category';

  // Read the stored cell: the year being added to may not be the year on screen.
  const found = await db.from('spending_entries').select('*').eq('user_id', uid())
    .eq('category_id', catId).eq('year', year).eq('month', month).limit(1);
  if (found.error) return { error: 'Could not read the current amount. Try again.' };
  const oldAmount = Number(found.data[0]?.amount) || 0;
  const oldNote = found.data[0]?.note || '';
  const newAmount = oldAmount + amount;
  const addition = noteText ? `+${fmt(amount)} ${noteText}` : `+${fmt(amount)}`;
  const newNote = oldNote ? `${oldNote}; ${addition}` : addition;

  const write = async (value, note) => {
    const { error } = await db.from('spending_entries').upsert({
      user_id: uid(), category_id: catId, year, month, amount: value, note, updated_at: new Date().toISOString()
    }, { onConflict: 'user_id,category_id,year,month' });
    if (error) return false;
    if (year === state.year) {
      (state.spending[catId] ||= {})[month] = value;
      (state.notes[catId] ||= {})[month] = note;
    }
    try { await loadDashboardData(); } catch (e) { /* refreshed on the next visit to Overview */ }
    renderSpending(); renderSummary(); renderCharts(); renderDashboard();
    return true;
  };

  if (!(await write(newAmount, newNote))) return { error: 'Could not save. Nothing was added.' };
  const label = `${MONTHS[month - 1]} ${year}`;
  return {
    message: `Added ${fmt(amount)} to ${escapeHtml(catName)} (${label})`,
    plainMessage: `Added ${fmt(amount)} to ${catName} (${label}). New total ${fmt(newAmount)}.`,
    undo: () => write(oldAmount, oldNote)
  };
}

document.getElementById('quick-add-btn')?.addEventListener('click', async () => {
  const amountInput = document.getElementById('quick-add-amount');
  const noteInput = document.getElementById('quick-add-note');
  const hint = document.getElementById('quick-add-hint');
  const res = await addQuickSpending(
    document.getElementById('quick-add-category').value,
    parseInt(document.getElementById('quick-add-month').value),
    parseFloat(amountInput.value),
    noteInput.value.trim(),
    state.year
  );
  hint.textContent = res.error || res.plainMessage;
  if (res.error) return;
  amountInput.value = '';
  noteInput.value = '';
  setTimeout(() => { hint.textContent = ''; }, 4000);
});

// ---------------- Floating "+" sheet (mobile) ----------------

const qaSheet = document.getElementById('qa-sheet');

const qaBackdrop = document.getElementById('qa-backdrop');

// Keeps the sheet above the on-screen keyboard and inside the visible area, on any phone.
// visualViewport reports the part of the page that is really visible (keyboard excluded).
function fitQuickSheet() {
  const vv = window.visualViewport;
  const root = document.documentElement.style;
  if (!vv) { root.setProperty('--kb', '0px'); root.setProperty('--vvh', window.innerHeight + 'px'); return; }
  const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
  root.setProperty('--kb', kb + 'px');
  document.documentElement.classList.toggle('kb-open', kb > 80);
  root.setProperty('--vvh', Math.round(vv.height) + 'px');
}

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitQuickSheet);
  window.visualViewport.addEventListener('scroll', fitQuickSheet);
}

window.addEventListener('orientationchange', () => setTimeout(fitQuickSheet, 300));

export function openQuickSheet() {
  const catSel = document.getElementById('qa-category');
  catSel.innerHTML = state.categories.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  const last = sessionStorage.getItem('konto-qa-cat');
  if (last && state.categories.some(c => c.id === last)) catSel.value = last;
  const monthSel = document.getElementById('qa-month');
  const cur = new Date().getMonth() + 1;
  monthSel.innerHTML = MONTHS.map((m, i) => `<option value="${i+1}" ${i+1===cur?'selected':''}>${m}</option>`).join('');
  document.getElementById('qa-hint').textContent = state.categories.length ? '' : 'Add a category first (in the Spending page).';
  qaSheet.classList.add('open'); qaBackdrop.classList.add('open');
  qaSheet.setAttribute('aria-hidden', 'false');
  document.documentElement.classList.add('drawer-open');
  fitQuickSheet();
  document.getElementById('qa-amount').focus();
  setTimeout(fitQuickSheet, 350);
}

function closeQuickSheet() {
  qaSheet.classList.remove('open'); qaBackdrop.classList.remove('open');
  qaSheet.setAttribute('aria-hidden', 'true');
  document.documentElement.classList.remove('drawer-open');
  document.documentElement.style.setProperty('--kb', '0px');
  document.documentElement.classList.remove('kb-open');
}

document.getElementById('fab-add')?.addEventListener('click', openQuickSheet);

document.getElementById('qa-amount')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); document.getElementById('qa-note').focus(); }
});

qaBackdrop?.addEventListener('click', closeQuickSheet);

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeQuickSheet(); });

document.getElementById('qa-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const hint = document.getElementById('qa-hint');
  const catId = document.getElementById('qa-category').value;
  const res = await addQuickSpending(
    catId,
    parseInt(document.getElementById('qa-month').value),
    parseFloat(document.getElementById('qa-amount').value),
    document.getElementById('qa-note').value.trim(),
    new Date().getFullYear()
  );
  if (res.error) { hint.textContent = res.error; return; }
  try { sessionStorage.setItem('konto-qa-cat', catId); } catch (err) {}
  document.getElementById('qa-amount').value = '';
  document.getElementById('qa-note').value = '';
  closeQuickSheet();
  showUndoToast(res.message, res.undo);
});

// ---------------- Mobile spending month filter ----------------

function applyMobileSpendingFilter() {
  const isMobile = window.innerWidth <= 640;
  document.querySelectorAll('#view-spending [data-col]').forEach(el => {
    const col = el.dataset.col;
    if (!isMobile || col === 'name' || col === 'total' || col === 'actions') { el.style.display = ''; return; }
    el.style.display = (parseInt(col) === state.mobileSpendMonth) ? '' : 'none';
  });
  const label = document.getElementById('mobile-month-label');
  if (label) label.textContent = MONTHS[state.mobileSpendMonth - 1];
}

// ---------------- Spending notes popover ----------------

function closeNotePopover() {
  if (openPopover && openPopover._close) openPopover._close();
  openPopover = null;
}

// Click on a spending cell: edit the amount and the note together.
function openCellPopover(anchor, catId, month) {
  if (isPrivate()) return;   // amounts are blurred, so no editing either
  if (openPopover) {
    const wasSame = openPopover.dataset.anchorFor === `${catId}-${month}`;
    closeNotePopover();
    if (wasSame) return;
  }
 
  const cat = state.categories.find(c => c.id === catId);
  const amount = state.spending[catId]?.[month] || '';
  const existing = state.notes[catId]?.[month] || '';
  const pop = document.createElement('div');
  pop.className = 'note-popover';
  pop.dataset.anchorFor = `${catId}-${month}`;
  pop.innerHTML = `
    <div class="pop-title">${escapeHtml(cat ? cat.name : '')} · ${MONTHS[month - 1]} ${state.year}</div>
    <label>Amount<input type="number" step="0.01" inputmode="decimal" class="pop-amount" value="${amount}" placeholder="0.00"/></label>
    <label>Note<textarea placeholder="Add a note for this entry...">${escapeHtml(existing)}</textarea></label>
    <div class="note-actions">
      <button class="note-close" type="button">Cancel</button>
      <button class="note-save" type="button">Save</button>
    </div>`;
  document.body.appendChild(pop);
 
  const rect = anchor.getBoundingClientRect();
  const w = pop.offsetWidth || 240, hgt = pop.offsetHeight;
  let left = rect.left + rect.width / 2 - w / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  let top = rect.bottom + 6;
  if (top + hgt > window.innerHeight - 8) top = Math.max(8, rect.top - hgt - 6);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
 
  const onOutside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onEsc = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    document.removeEventListener('click', onOutside);
    document.removeEventListener('keydown', onEsc);
    if (openPopover === pop) openPopover = null;
    pop.remove();
  }
  pop._close = close;
  setTimeout(() => document.addEventListener('click', onOutside), 0);
  document.addEventListener('keydown', onEsc);
 
  const amountInput = pop.querySelector('.pop-amount');
  const textarea = pop.querySelector('textarea');
  amountInput.focus();
  amountInput.select();
 
  const save = async () => {
    const val = parseFloat(amountInput.value) || 0;
    const note = textarea.value.trim();
    const { error } = await db.from('spending_entries').upsert(
      { user_id: uid(), category_id: catId, year: state.year, month, amount: val, note, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,category_id,year,month' }
    );
    if (error) return;
    if (!state.spending[catId]) state.spending[catId] = {};
    if (!state.notes[catId]) state.notes[catId] = {};
    state.spending[catId][month] = val;
    state.notes[catId][month] = note;
    close();
    renderSpending();
    renderSummary();
    renderCharts();
  };
  pop.querySelector('.note-close').addEventListener('click', close);
  pop.querySelector('.note-save').addEventListener('click', save);
  amountInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
 
  openPopover = pop;
}

document.getElementById('add-category-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('spending_categories').insert({ user_id: uid(), name: 'New category', sort_order: state.categories.length }).select().single();
  if (!error) { state.categories.push(data); state.spending[data.id] = {}; renderSpending(); }
});

// ---------------- Mobile spending month navigation ----------------

document.getElementById('mobile-month-prev').addEventListener('click', () => {
  state.mobileSpendMonth = state.mobileSpendMonth === 1 ? 12 : state.mobileSpendMonth - 1;
  applyMobileSpendingFilter();
});

document.getElementById('mobile-month-next').addEventListener('click', () => {
  state.mobileSpendMonth = state.mobileSpendMonth === 12 ? 1 : state.mobileSpendMonth + 1;
  applyMobileSpendingFilter();
});

window.addEventListener('resize', applyMobileSpendingFilter);
