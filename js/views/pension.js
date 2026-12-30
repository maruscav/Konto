import { localIso } from '../core/state.js';
import { chartBaseOptions } from '../core/charts.js';
import { fmt } from '../core/format.js';
import { PENSIONS, state, uid } from '../core/state.js';
import { db } from '../core/vault.js';

let pensionCharts = {};

let pensionChart = null;

export function renderPension() {
  PENSIONS.forEach(renderPensionFor);
}

function renderPensionFor(cfg) {
  const tbody = document.getElementById(`${cfg.key}-tbody`);
  if (!tbody) return;
  tbody.innerHTML = '';

  const rows = [...state[cfg.key]].sort((a, b) => new Date(b.transaction_date) - new Date(a.transaction_date));

  rows.forEach(p => {
    const diff = Number(p.activ_personal) - Number(p.valoare_neta);
    const diffPct = Number(p.valoare_neta) ? (diff / Number(p.valoare_neta) * 100) : 0;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td data-label="Transaction date"><input type="date" class="mono" data-field="transaction_date" value="${p.transaction_date}"/></td>
      <td data-label="Net value"><input type="number" step="0.01" class="mono" data-field="valoare_neta" value="${p.valoare_neta}"/></td>
      <td data-label="Personal assets"><input type="number" step="0.01" class="mono" data-field="activ_personal" value="${p.activ_personal}"/></td>
      <td class="mono ${diff >= 0 ? 'pos' : 'neg'}" data-label="Difference">${fmt(diff)}</td>
      <td class="mono ${diffPct >= 0 ? 'pos' : 'neg'}" data-label="Difference %">${diffPct.toFixed(2)}%</td>
      <td class="row-actions" data-label=""><button class="icon-btn" title="Remove">✕</button></td>`;

    tr.querySelectorAll('input').forEach(el => {
      el.addEventListener('change', async (e) => {
        const field = e.target.dataset.field;
        let val = e.target.value;
        if (field !== 'transaction_date') val = parseFloat(val) || 0;
        const oldVal = p[field];
        p[field] = val;
        const { error } = await db.from(cfg.table).update({ [field]: val, updated_at: new Date().toISOString() }).eq('id', p.id);
        if (error) { p[field] = oldVal; alert('Could not save — check for a duplicate date.'); }
        renderPensionFor(cfg);
      });
    });
    tr.querySelector('.icon-btn').addEventListener('click', async () => {
      if (!confirm(`Delete the entry from ${p.transaction_date}? This cannot be undone.`)) return;
      const { error } = await db.from(cfg.table).delete().eq('id', p.id);
      if (error) return;
      state[cfg.key] = state[cfg.key].filter(x => x.id !== p.id);
      renderPensionFor(cfg);
    });
    tbody.appendChild(tr);
  });

  const latest = rows[0];
  const diff = latest ? Number(latest.activ_personal) - Number(latest.valoare_neta) : 0;
  const diffPct = latest && Number(latest.valoare_neta) ? (diff / Number(latest.valoare_neta) * 100) : 0;

  document.getElementById(`${cfg.key}-latest-neta`).textContent = fmt(latest?.valoare_neta);
  document.getElementById(`${cfg.key}-latest-activ`).textContent = fmt(latest?.activ_personal);

  const diffEl = document.getElementById(`${cfg.key}-latest-diff`);
  diffEl.textContent = fmt(diff);
  diffEl.className = 'stat-value mono ' + (diff >= 0 ? 'pos' : 'neg');

  const diffPctEl = document.getElementById(`${cfg.key}-latest-diff-pct`);
  diffPctEl.textContent = diffPct.toFixed(2) + '%';
  diffPctEl.className = 'stat-value mono ' + (diffPct >= 0 ? 'pos' : 'neg');

  renderPensionChartFor(cfg);
}

export function renderPensionChart() {
  PENSIONS.forEach(renderPensionChartFor);
}

function renderPensionChartFor(cfg) {
  const ctx = document.getElementById(`chart-${cfg.key}`);
  if (!ctx) return;
  const points = [...state[cfg.key]].sort((a, b) => new Date(a.transaction_date) - new Date(b.transaction_date));
  if (pensionCharts[cfg.key]) pensionCharts[cfg.key].destroy();
  if (!points.length) { pensionCharts[cfg.key] = null; return; }
  pensionCharts[cfg.key] = new Chart(ctx, {
    type: 'line',
    data: {
      labels: points.map(p => p.transaction_date),
      datasets: [
        { label: 'Net value (RON)', data: points.map(p => Number(p.valoare_neta)), borderColor: '#7AA2F7', backgroundColor: 'rgba(122,162,247,0.08)', fill: true, tension: 0.3, pointRadius: 2 },
        { label: 'Personal assets (RON)', data: points.map(p => Number(p.activ_personal)), borderColor: '#34c778', backgroundColor: 'rgba(52,199,120,0.08)', fill: true, tension: 0.3, pointRadius: 2 }
      ]
    },
    options: chartBaseOptions()
  });
}

PENSIONS.forEach((cfg) => {
  const btn = document.getElementById(`add-${cfg.key}-btn`);
  if (!btn) { console.error(`Missing button #add-${cfg.key}-btn in index.html`); return; }
  btn.addEventListener('click', async () => {
    const today = localIso();
    const { data, error } = await db.from(cfg.table).insert({ user_id: uid(), transaction_date: today, valoare_neta: 0, activ_personal: 0 }).select().single();
    if (error) { alert('Could not add entry: ' + error.message); return; }
    state[cfg.key].push(data);
    renderPensionFor(cfg);
  });
});

document.querySelectorAll('.pension-tabs .range-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.pension-tabs .range-tab').forEach((b) => {
      b.classList.toggle('active', b === tab);
      b.setAttribute('aria-pressed', b === tab ? 'true' : 'false');
    });
    document.querySelectorAll('.pension-panel').forEach((p) => { p.hidden = p.id !== `panel-${tab.dataset.pension}`; });
    renderPensionChart();
  });
});
