import { categoryTotalForMonth } from './format.js';
import { MONTHS, state } from './state.js';
import { isPrivate } from './ui.js';
import { renderBrokerHistoryChart } from '../views/investments.js';
import { renderDashboard, renderHero } from '../views/overview.js';
import { renderPensionChart } from '../views/pension.js';
import { renderPlan } from '../views/plan.js';

export let charts = { incomeExpense: null, netWorth: null, categoryBreakdown: null, heroSparkline: null };

// ---------------- Charts ----------------

export const CHART_COLORS = ['#7AA2F7', '#B392F0', '#E0B060', '#8A93A6', '#5FB3C9', '#E58BB0', '#8FCB8B', '#C9A27E'];

function colorForCategory(catId) {
  let hash = 0;
  for (let i = 0; i < catId.length; i++) hash = (hash * 31 + catId.charCodeAt(i)) >>> 0;
  return CHART_COLORS[hash % CHART_COLORS.length];
}

export function renderCharts() {
  renderIncomeExpenseChart();
  renderNetWorthChart();
  renderCategoryBreakdownChart();
}

function renderIncomeExpenseChart() {
  const ctx = document.getElementById('chart-income-expense');
  if (!ctx) return;
  const income = [], expenses = [];
  for (let m = 1; m <= 12; m++) { income.push(state.income[m] || 0); expenses.push(categoryTotalForMonth(m)); }
  if (charts.incomeExpense) charts.incomeExpense.destroy();
  charts.incomeExpense = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: MONTHS,
      datasets: [
        { label: 'Income', data: income, backgroundColor: '#1fa15a', borderRadius: 4, maxBarThickness: 18 },
        { label: 'Expenses', data: expenses, backgroundColor: '#ff5c5c', borderRadius: 4, maxBarThickness: 18 }
      ]
    },
    options: chartBaseOptions()
  });
}

export function renderNetWorthChart() {
  const ctx = document.getElementById('chart-net-worth');
  if (!ctx) return;
  const points = state.netWorth;
  if (charts.netWorth) charts.netWorth.destroy();
  if (!points.length) {
    charts.netWorth = null;
    ctx.getContext('2d').clearRect(0, 0, ctx.width, ctx.height);
    return;
  }
  charts.netWorth = new Chart(ctx, {
    type: 'line',
    data: {
      labels: points.map(p => p.snapshot_date),
      datasets: [{
        label: 'Net worth (EUR)',
        data: points.map(p => Number(p.total_eur)),
        borderColor: '#7AA2F7',
        backgroundColor: 'rgba(122,162,247,0.10)',
        fill: true,
        tension: 0.3,
        pointRadius: points.length > 1 ? 2 : 4,
        pointBackgroundColor: '#7AA2F7'
      }]
    },
    options: chartBaseOptions()
  });
}

function renderCategoryBreakdownChart() {
  const ctx = document.getElementById('chart-category-breakdown');
  if (!ctx) return;
  const m = new Date().getMonth() + 1;
  const rows = state.categories.map(c => ({ c, v: state.spending[c.id]?.[m] || 0 })).filter(r => r.v > 0);
  const title = document.getElementById('cat-chart-title');
  if (title) title.textContent = `${new Date().toLocaleString('en-US', { month: 'long' })} by category (RON)`;
  if (charts.categoryBreakdown) charts.categoryBreakdown.destroy();
  charts.categoryBreakdown = new Chart(ctx, {
    type: 'doughnut',
    data: { labels: rows.map(r => r.c.name), datasets: [{ data: rows.map(r => r.v), backgroundColor: rows.map(r => colorForCategory(r.c.id)), borderColor: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() || '#12161f', borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { tooltip: { enabled: !isPrivate() }, legend: { position: 'bottom', labels: { color: chartTextColor(), font: { size: 11 }, boxWidth: 10, padding: 10 } } } }
  });
}

export function chartBaseOptions() {
  const textColor = chartTextColor();
  const gridColor = chartGridColor();
  const hide = isPrivate();
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: textColor, font: { size: 11 }, boxWidth: 10 } },
      tooltip: { enabled: !hide }
    },
    scales: {
      x: { ticks: { color: textColor, font: { size: 10 } }, grid: { color: gridColor } },
      // privacy mode: keep the shape of the chart, drop the amounts on the axis
      y: { ticks: { color: textColor, font: { size: 10 }, callback: hide ? () => '' : undefined }, grid: { color: gridColor } }
    }
  };
}

// Called by ui.js when privacy mode is switched on or off.
export function refreshChartsForPrivacy() {
  renderCharts();
  renderPensionChart();
  renderHero();
  renderBrokerHistoryChart();
  renderPlan();
}

// ---------------- Theme ----------------

export function chartTextColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--muted').trim() || '#767c8c';
}

export function chartGridColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--line').trim() || '#e6e8ef';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelectorAll('.theme-toggle-btn').forEach(btn => {
    btn.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
  });
}

function initTheme() {
  const stored = localStorage.getItem('konto-theme');
  // Copilot-style dark surface is the default look; only fall back to light
  // once someone has explicitly chosen it via the toggle.
  applyTheme(stored || 'dark');
}

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  localStorage.setItem('konto-theme', next);
  applyTheme(next);
  renderCharts();
  renderPensionChart();
  renderHero();
  renderBrokerHistoryChart();
  renderDashboard();
  renderPlan();
}

document.querySelectorAll('.theme-toggle-btn').forEach(btn => btn.addEventListener('click', toggleTheme));

initTheme();
