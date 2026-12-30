import { localIso } from '../core/state.js';
import { vault } from '../core/vault.js';
import { CHART_COLORS, chartBaseOptions, renderNetWorthChart } from '../core/charts.js';
import { escapeHtml, fmt, fmt0, fmtSigned, portfolioTotals, showUndoToast, toEUR } from '../core/format.js';
import { state, uid } from '../core/state.js';
import { db } from '../core/vault.js';
import { renderDashboard, renderHero } from './overview.js';

let lastSnapshotValue = null;

let lastBrokerSnapshot = {};

let selectedBrokerHistoryId = null;

let brokerHistoryChart = null;

// "Notes" section: a copy of Cash & bank accounts that is deliberately NOT
// part of any total, snapshot, chart, dashboard figure or export.
export function renderNoteAccounts() {
  const tbody = document.getElementById('notes-acc-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  state.noteAccounts.forEach(n => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td data-label="Account"><input class="name-input" data-field="name" value="${escapeHtml(n.name)}"/></td>
      <td data-label="Ccy">
        <select data-field="currency" class="mono">
          <option value="RON" ${n.currency==='RON'?'selected':''}>RON</option>
          <option value="EUR" ${n.currency==='EUR'?'selected':''}>EUR</option>
        </select>
      </td>
      <td data-label="Amount"><input type="number" step="0.01" class="mono" data-field="amount" value="${n.amount}"/></td>
      <td class="row-actions" data-label=""><button class="icon-btn" title="Remove">✕</button></td>`;
    tr.querySelectorAll('input,select').forEach(el => {
      el.addEventListener('change', async (e) => {
        const field = e.target.dataset.field;
        let val = e.target.value;
        if (field === 'amount') val = parseFloat(val) || 0;
        n[field] = val;
        await db.from('notes_accounts').update({ [field]: val, updated_at: new Date().toISOString() }).eq('id', n.id);
      });
    });
    tr.querySelector('.icon-btn').addEventListener('click', async () => {
      if (!confirm(`Delete "${n.name}"? This cannot be undone.`)) return;
      const { error } = await db.from('notes_accounts').delete().eq('id', n.id);
      if (error) return;
      state.noteAccounts = state.noteAccounts.filter(x => x.id !== n.id);
      renderNoteAccounts();
    });
    tbody.appendChild(tr);
  });
}

export function renderPortfolio() {
  renderBrokerHistorySelect();
  const tbody = document.getElementById('brokers-tbody');
  tbody.innerHTML = '';
  let totalInvEUR = 0, totalValEUR = 0;

  state.brokers.forEach(b => {
    const pl = Number(b.valoare_port) - Number(b.investitie);
    const randament = Number(b.investitie) ? (pl / Number(b.investitie) * 100) : 0;
    const evalEUR = toEUR(b.valoare_port, b.currency);
    const plEUR = toEUR(pl, b.currency);
    totalInvEUR += toEUR(b.investitie, b.currency);
    totalValEUR += evalEUR;

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td data-label="Broker"><input class="name-input" data-field="name" value="${escapeHtml(b.name)}"/></td>
      <td data-label="Ccy">
        <select data-field="currency" class="mono">
          <option value="RON" ${b.currency==='RON'?'selected':''}>RON</option>
          <option value="EUR" ${b.currency==='EUR'?'selected':''}>EUR</option>
        </select>
      </td>
      <td data-label="Investitie"><input type="number" step="0.01" class="mono" data-field="investitie" value="${b.investitie}"/></td>
      <td class="col-highlight" data-label="Valoare port"><input type="number" step="0.01" class="mono" data-field="valoare_port" value="${b.valoare_port}"/></td>
      <td class="mono muted-cell" data-label="Eval (EUR)">${fmt(evalEUR)}</td>
      <td class="mono ${randament >= 0 ? 'pos' : 'neg'}" data-label="Randament %">${randament.toFixed(2)}%</td>
      <td class="mono ${pl >= 0 ? 'pos' : 'neg'}" data-label="P/L">${fmt(pl)}</td>
      <td class="mono ${plEUR >= 0 ? 'pos' : 'neg'}" data-label="P/L (EUR)">${fmt(plEUR)}</td>
      <td class="row-actions" data-label=""><button class="icon-btn" title="Remove">✕</button></td>`;

    tr.querySelectorAll('input,select').forEach(el => {
      el.addEventListener('change', async (e) => {
        const field = e.target.dataset.field;
        const oldVal = b[field];
        let val = e.target.value;
        if (field === 'investitie' || field === 'valoare_port') val = parseFloat(val) || 0;
        b[field] = val;
        await db.from('brokers').update({ [field]: val, updated_at: new Date().toISOString() }).eq('id', b.id);
        renderPortfolio();
        if (field === 'investitie' || field === 'valoare_port') {
          const label = field === 'investitie' ? 'Investitie' : 'Valoare port';
          showUndoToast(`${b.name}: ${label} changed to ${fmt(val)}`, async () => {
            b[field] = oldVal;
            await db.from('brokers').update({ [field]: oldVal, updated_at: new Date().toISOString() }).eq('id', b.id);
            renderPortfolio();
          });
        }
      });
    });
    tr.querySelector('.icon-btn').addEventListener('click', async () => {
      if (!confirm(`Delete broker "${b.name}"? This cannot be undone.`)) return;
      const { error } = await db.from('brokers').delete().eq('id', b.id);
      if (error) return;
      state.brokers = state.brokers.filter(x => x.id !== b.id);
      renderPortfolio();
    });
    tbody.appendChild(tr);
  });

  const totalPLEUR = totalValEUR - totalInvEUR;
  const totalRow = document.createElement('tr');
  totalRow.className = 'total-row';
  totalRow.innerHTML = `<td colspan="4" data-label="">Broker totals</td><td class="mono" data-label="Eval (EUR)">${fmt(totalValEUR)}</td><td data-label=""></td><td data-label=""></td><td class="mono ${totalPLEUR>=0?'pos':'neg'}" data-label="P/L (EUR)">${fmt(totalPLEUR)}</td><td data-label=""></td>`;
  tbody.appendChild(totalRow);

  const cashBody = document.getElementById('cash-tbody');
  cashBody.innerHTML = '';
  let totalCashEUR = 0;
  state.cash.forEach(c => {
    const eur = toEUR(c.amount, c.currency);
    totalCashEUR += eur;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td data-label="Account"><input class="name-input" data-field="name" value="${escapeHtml(c.name)}"/></td>
      <td data-label="Ccy">
        <select data-field="currency" class="mono">
          <option value="RON" ${c.currency==='RON'?'selected':''}>RON</option>
          <option value="EUR" ${c.currency==='EUR'?'selected':''}>EUR</option>
        </select>
      </td>
      <td data-label="Amount"><input type="number" step="0.01" class="mono" data-field="amount" value="${c.amount}"/></td>
      <td class="mono muted-cell" data-label="Eval (EUR)">${fmt(eur)}</td>
      <td class="row-actions" data-label=""><button class="icon-btn" title="Remove">✕</button></td>`;
    tr.querySelectorAll('input,select').forEach(el => {
      el.addEventListener('change', async (e) => {
        const field = e.target.dataset.field;
        let val = e.target.value;
        if (field === 'amount') val = parseFloat(val) || 0;
        c[field] = val;
        await db.from('cash_accounts').update({ [field]: val, updated_at: new Date().toISOString() }).eq('id', c.id);
        renderPortfolio();
      });
    });
    tr.querySelector('.icon-btn').addEventListener('click', async () => {
      if (!confirm(`Delete account "${c.name}"? This cannot be undone.`)) return;
      const { error } = await db.from('cash_accounts').delete().eq('id', c.id);
      if (error) return;
      state.cash = state.cash.filter(x => x.id !== c.id);
      renderPortfolio();
    });
    cashBody.appendChild(tr);
  });

  const grandVal = totalValEUR + totalCashEUR;
  document.getElementById('grand-total-eur').textContent = fmt(grandVal);
  document.getElementById('grand-total-ron').textContent = fmt(grandVal * state.rate);
  document.getElementById('cash-total-eur').textContent = fmt(totalCashEUR);
  snapshotNetWorth(grandVal);
  snapshotBrokerHistory();
  renderDashboard();
  renderInvestmentsOverview();   // keeps the Portfolio value tile in sync while you edit
}

// Never record history from data that did not load completely.
function canSnapshot() {
  return state.loadOk && !['settings', 'brokers', 'cash_accounts'].some((k) => vault.unreadable.has(k));
}

async function snapshotNetWorth(totalEUR) {
  if (!canSnapshot()) return;
  if (lastSnapshotValue !== null && Math.abs(lastSnapshotValue - totalEUR) < 0.005) return;
  lastSnapshotValue = totalEUR;
  const today = localIso();
  const { data } = await db.from('net_worth_snapshots')
    .upsert({ user_id: uid(), snapshot_date: today, total_eur: totalEUR }, { onConflict: 'user_id,snapshot_date' })
    .select().single();
  if (data) {
    const idx = state.netWorth.findIndex(s => s.snapshot_date === today);
    if (idx >= 0) state.netWorth[idx] = data; else state.netWorth.push(data);
    renderNetWorthChart();
    renderHero();
  } else {
    lastSnapshotValue = null;   // failed: try again on the next render
  }
}

// One row per broker per day — only writes when investitie or valoare_port
// actually changed since our last write, same "don't spam" guard as net worth.
async function snapshotBrokerHistory() {
  if (!canSnapshot()) return;
  const today = localIso();
  for (const b of state.brokers) {
    const key = `${b.investitie}|${b.valoare_port}|${b.currency}`;
    if (lastBrokerSnapshot[b.id] === key) continue;
    lastBrokerSnapshot[b.id] = key;
    const { data } = await db.from('broker_snapshots')
      .upsert({
        user_id: uid(), broker_id: b.id, snapshot_date: today,
        currency: b.currency, investitie: b.investitie, valoare_port: b.valoare_port
      }, { onConflict: 'user_id,broker_id,snapshot_date' })
      .select().single();
    if (!data) delete lastBrokerSnapshot[b.id];
    if (data) {
      const idx = state.brokerSnapshots.findIndex(s => s.broker_id === b.id && s.snapshot_date === today);
      if (idx >= 0) state.brokerSnapshots[idx] = data; else state.brokerSnapshots.push(data);
    }
  }
  renderBrokerHistoryChart();
}

export function renderInvestmentsOverview() {
  const el = document.getElementById('inv-value');
  if (!el) return;
  const t = portfolioTotals();
  el.textContent = fmt0(t.val);
  document.getElementById('inv-sub').innerHTML =
    `<span class="nw-delta ${t.gain >= 0 ? 'pos' : 'neg'}"><span class="amt">${fmtSigned(t.gain)}</span> · ${t.gainPct >= 0 ? '+' : '−'}${Math.abs(t.gainPct).toFixed(1)}%</span>` +
    `<span class="hero-sub">on <span class="amt">${fmt0(t.inv)}</span> deposited</span>`;
}

// Two lines per broker: dashed = investitie, solid = valoare port, both in EUR
// at today's exchange rate (there's no historical FX rate stored, so past points
// use the current rate too — a known approximation).
function renderBrokerHistorySelect() {
  const sel = document.getElementById('broker-history-select');
  if (!sel) return;

  const validValues = ['all', ...state.brokers.map(b => b.id)];
  const requested = sel.value || selectedBrokerHistoryId;
  const chosen = validValues.includes(requested)
    ? requested
    : (state.brokers[0]?.id || 'all');

  const optionsHtml = state.brokers.map(b =>
    `<option value="${b.id}" ${b.id === chosen ? 'selected' : ''}>${escapeHtml(b.name)}</option>`
  ).join('');
  sel.innerHTML = `<option value="all" ${chosen === 'all' ? 'selected' : ''}>All brokers</option>${optionsHtml}`;

  selectedBrokerHistoryId = chosen;
}

document.getElementById('broker-history-select')?.addEventListener('change', (e) => {
  selectedBrokerHistoryId = e.target.value;
  renderBrokerHistoryChart();
});

// Two lines per broker: dashed = investitie, solid = valoare port, both in EUR
// at today's exchange rate (no historical FX rate is stored, so past points
// use the current rate too — a known approximation). Shows only the broker
// picked in the dropdown, or all of them if "All brokers" is selected.
export function renderBrokerHistoryChart() {
  const ctx = document.getElementById('chart-broker-history');
  if (!ctx) return;
  if (brokerHistoryChart) brokerHistoryChart.destroy();
  if (!state.brokers.length || !state.brokerSnapshots.length) { brokerHistoryChart = null; return; }

  const brokersToShow = selectedBrokerHistoryId && selectedBrokerHistoryId !== 'all'
    ? state.brokers.filter(b => b.id === selectedBrokerHistoryId)
    : state.brokers;

  const dates = [...new Set(
    state.brokerSnapshots
      .filter(s => brokersToShow.some(b => b.id === s.broker_id))
      .map(s => s.snapshot_date)
  )].sort();

  if (!dates.length) { brokerHistoryChart = null; return; }

  const datasets = [];
  brokersToShow.forEach((b, i) => {
    const color = CHART_COLORS[i % CHART_COLORS.length];
    const snaps = state.brokerSnapshots.filter(s => s.broker_id === b.id);
    const investData = dates.map(d => { const s = snaps.find(x => x.snapshot_date === d); return s ? toEUR(s.investitie, s.currency) : null; });
    const valData = dates.map(d => { const s = snaps.find(x => x.snapshot_date === d); return s ? toEUR(s.valoare_port, s.currency) : null; });
    const singleBroker = brokersToShow.length === 1;
    datasets.push({ label: `${b.name} — Investitie`, data: investData, borderColor: color, borderDash: [5, 4], backgroundColor: 'transparent', tension: 0.3, pointRadius: dates.length > 1 ? 1 : 4, spanGaps: true });
    datasets.push({ label: `${b.name} — Valoare port`, data: valData, borderColor: color, backgroundColor: singleBroker ? color + '1A' : 'transparent', fill: singleBroker, tension: 0.3, pointRadius: dates.length > 1 ? 2 : 4, spanGaps: true });
  });

  brokerHistoryChart = new Chart(ctx, {
    type: 'line',
    data: { labels: dates, datasets },
    options: chartBaseOptions()
  });
}

// ---------------- Add row handlers ----------------

document.getElementById('add-broker-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('brokers').insert({ user_id: uid(), name: 'New broker', currency: 'RON', investitie: 0, valoare_port: 0, sort_order: state.brokers.length }).select().single();
  if (!error) { state.brokers.push(data); renderPortfolio(); }
});

document.getElementById('add-cash-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('cash_accounts').insert({ user_id: uid(), name: 'New account', currency: 'RON', amount: 0, sort_order: state.cash.length }).select().single();
  if (!error) { state.cash.push(data); renderPortfolio(); }
});

document.getElementById('add-note-account-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('notes_accounts').insert({ user_id: uid(), name: 'New note', currency: 'RON', amount: 0, sort_order: state.noteAccounts.length }).select().single();
  if (!error) { state.noteAccounts.push(data); renderNoteAccounts(); }
});
