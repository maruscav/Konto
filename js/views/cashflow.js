import { categoryTotalForMonth, fmt } from '../core/format.js';
import { MONTHS, state, uid } from '../core/state.js';
import { db } from '../core/vault.js';

export function renderSummary() {
  const tbody = document.getElementById('summary-tbody');
  tbody.innerHTML = '';
  let totalIncome = 0, totalExpenses = 0;
  for (let m = 1; m <= 12; m++) {
    const income = state.income[m] || 0;
    const expenses = categoryTotalForMonth(m);
    const pl = income - expenses;
    totalIncome += income; totalExpenses += expenses;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td data-label="Month">${MONTHS[m-1]}</td>
      <td data-label="Income"><input type="number" step="0.01" class="mono" data-month="${m}" value="${income || ''}" placeholder="0.00"/></td>
      <td class="mono muted-cell" data-label="Expenses">${fmt(expenses)}</td>
      <td class="mono ${pl >= 0 ? 'pos' : 'neg'}" data-label="P / L">${fmt(pl)}</td>`;
    tr.querySelector('input').addEventListener('change', async (e) => {
      const val = parseFloat(e.target.value) || 0;
      state.income[m] = val;
      await db.from('monthly_income').upsert({ user_id: uid(), year: state.year, month: m, income: val, updated_at: new Date().toISOString() }, { onConflict: 'user_id,year,month' });
      renderSummary();
    });
    tbody.appendChild(tr);
  }
  const totalRow = document.createElement('tr');
  totalRow.className = 'total-row';
  const totalPL = totalIncome - totalExpenses;
  totalRow.innerHTML = `<td data-label="Month">Total</td><td class="mono" data-label="Income">${fmt(totalIncome)}</td><td class="mono" data-label="Expenses">${fmt(totalExpenses)}</td><td class="mono ${totalPL >= 0 ? 'pos' : 'neg'}" data-label="P / L">${fmt(totalPL)}</td>`;
  tbody.appendChild(totalRow);

  document.getElementById('stat-income').textContent = fmt(totalIncome);
  document.getElementById('stat-expenses').textContent = fmt(totalExpenses);
  const plStat = document.getElementById('stat-pl');
  plStat.textContent = fmt(totalPL);
  plStat.className = 'stat-value mono ' + (totalPL >= 0 ? 'pos' : 'neg');
  document.getElementById('stat-rate').textContent = totalIncome ? Math.round(totalPL / totalIncome * 100) + '%' : '0%';
}
