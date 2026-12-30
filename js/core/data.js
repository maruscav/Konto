import { vault } from './vault.js';
import { renderCharts } from './charts.js';
import { PENSIONS, state, uid } from './state.js';
import { db } from './vault.js';
import { renderSummary } from '../views/cashflow.js';
import { renderNoteAccounts, renderPortfolio } from '../views/investments.js';
import { renderDashboard } from '../views/overview.js';
import { renderPension } from '../views/pension.js';
import { loadPlan, renderPlan } from '../views/plan.js';
import { renderSpending } from '../views/spending.js';

// ---------------- Data load ----------------

export async function loadAll() {
  state.loadOk = false;
  vault.unreadable.clear();
  try {
    await Promise.all([loadPension(), loadSettings(), loadBrokers(), loadCash(), loadNoteAccounts(), loadIncome(), loadCategoriesAndSpending(), loadNetWorthSnapshots(), loadBrokerSnapshots(), loadDashboardData(), loadPlan()]);
  } catch (err) {
    vault.onWarn(`Could not load all your data (${err.message}). Reload the page before editing anything.`);
    return;
  }
  state.loadOk = true;
  renderAll();
}

async function loadNoteAccounts() {
  const { data } = await db.from('notes_accounts').select('*').eq('user_id', uid()).order('sort_order').throwOnError();
  state.noteAccounts = data || [];
}

async function loadPension() {
  await Promise.all(PENSIONS.map(async (cfg) => {
    const { data } = await db.from(cfg.table).select('*').eq('user_id', uid()).order('transaction_date').throwOnError();
    state[cfg.key] = data || [];
  }));
}

async function loadSettings() {
  const { data } = await db.from('settings').select('*').eq('user_id', uid()).maybeSingle().throwOnError();
  if (data) state.rate = Number(data.eur_ron_rate);
  else await db.from('settings').upsert({ user_id: uid(), eur_ron_rate: state.rate });
}

async function loadBrokers() {
  const { data } = await db.from('brokers').select('*').eq('user_id', uid()).order('sort_order').throwOnError();
  state.brokers = data || [];
}

async function loadCash() {
  const { data } = await db.from('cash_accounts').select('*').eq('user_id', uid()).order('sort_order').throwOnError();
  state.cash = data || [];
}

export async function loadIncome() {
  const { data } = await db.from('monthly_income').select('*').eq('user_id', uid()).eq('year', state.year).throwOnError();
  state.income = {};
  (data || []).forEach(r => state.income[r.month] = Number(r.income));
}

export async function loadCategoriesAndSpending() {
  const { data: cats } = await db.from('spending_categories').select('*').eq('user_id', uid()).order('sort_order').throwOnError();
  state.categories = cats || [];
  const { data: entries } = await db.from('spending_entries').select('*').eq('user_id', uid()).eq('year', state.year).throwOnError();
  state.spending = {};
  state.notes = {};
  state.categories.forEach(c => { state.spending[c.id] = {}; state.notes[c.id] = {}; });
  (entries || []).forEach(e => {
    if (!state.spending[e.category_id]) state.spending[e.category_id] = {};
    if (!state.notes[e.category_id]) state.notes[e.category_id] = {};
    state.spending[e.category_id][e.month] = Number(e.amount);
    if (e.note) state.notes[e.category_id][e.month] = e.note;
  });
}

async function loadNetWorthSnapshots() {
  const { data } = await db.from('net_worth_snapshots').select('*').eq('user_id', uid()).order('snapshot_date').throwOnError();
  state.netWorth = data || [];
}

async function loadBrokerSnapshots() {
  const { data } = await db.from('broker_snapshots').select('*').eq('user_id', uid()).order('snapshot_date').throwOnError();
  state.brokerSnapshots = data || [];
}

export async function loadDashboardData() {
  const now = new Date();
  const curYear = now.getFullYear(), curMonth = now.getMonth() + 1;
  let prevYear = curYear, prevMonth = curMonth - 1;
  if (prevMonth === 0) { prevMonth = 12; prevYear -= 1; }
  const years = [curYear, curYear - 1];   // 12 months of history can span two years
 
  const [{ data: incomeRows }, { data: catRows }, { data: entryRows }] = await Promise.all([
    db.from('monthly_income').select('*').eq('user_id', uid()).in('year', years).throwOnError(),
    db.from('spending_categories').select('*').eq('user_id', uid()).throwOnError(),
    db.from('spending_entries').select('*').eq('user_id', uid()).in('year', years).throwOnError()
  ]);
 
  const curIncome = (incomeRows || []).find(r => r.year === curYear && r.month === curMonth)?.income || 0;
  const prevIncome = (incomeRows || []).find(r => r.year === prevYear && r.month === prevMonth)?.income || 0;
 
  const categories = catRows || [];
  const known = new Set(categories.map(c => c.id));   // entries of deleted categories are ignored
  const curByCat = {}, prevByCat = {}, monthSums = {};
  categories.forEach(c => { curByCat[c.id] = 0; prevByCat[c.id] = 0; });
  (entryRows || []).forEach(e => {
    if (!known.has(e.category_id)) return;
    const amt = Number(e.amount) || 0;
    const key = e.year * 12 + (e.month - 1);
    monthSums[key] = (monthSums[key] || 0) + amt;
    if (e.year === curYear && e.month === curMonth) curByCat[e.category_id] += amt;
    if (e.year === prevYear && e.month === prevMonth) prevByCat[e.category_id] += amt;
  });
  const curExpenses = Object.values(curByCat).reduce((a, b) => a + b, 0);
  const prevExpenses = Object.values(prevByCat).reduce((a, b) => a + b, 0);
 
  // last 12 months, oldest first (sparkline and chart window of the "Spent" card)
  const monthTotals = [];
  for (let i = 11; i >= 0; i--) {
    const dt = new Date(curYear, curMonth - 1 - i, 1);
    monthTotals.push({ year: dt.getFullYear(), month: dt.getMonth() + 1, total: monthSums[dt.getFullYear() * 12 + dt.getMonth()] || 0 });
  }
 
  state.dashboard = { curYear, curMonth, prevYear, prevMonth, curIncome, prevIncome, curByCat, prevByCat, curExpenses, prevExpenses, monthTotals, categories };
}

// ---------------- Rendering ----------------

export function renderAll() {
  renderYearLabels();
  renderRate();
  renderSummary();
  renderPortfolio();
  renderNoteAccounts();
  renderSpending();
  renderCharts();
  renderDashboard();
  renderPension();
  renderPlan();
}

function renderYearLabels() {
  document.querySelectorAll('.year-label').forEach(el => el.textContent = state.year);
}

function renderRate() {
  document.getElementById('rate-input').value = state.rate;
  document.getElementById('rate-input-settings').value = state.rate;
  document.getElementById('rate-input-display').textContent = state.rate;
}
