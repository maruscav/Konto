import { localIso } from '../core/state.js';
import { CHART_COLORS, chartGridColor, chartTextColor, charts } from '../core/charts.js';
import { compactEUR, escapeHtml, fmt, fmt0, fmtRON, fmtSigned, portfolioTotals, toEUR, withAlpha } from '../core/format.js';
import { MONTHS, state } from '../core/state.js';
import { isPrivate } from '../core/ui.js';
import { openQuickSheet } from './spending.js';

// js/overview.js: Overview extras.
//  - sparklines inside the four stat cards
//  - a chart window that opens on hover (mouse) or tap (touch), not full screen
//  - the "Where your money is" donut
// Load AFTER plan.js and BEFORE app.js. It only uses app.js / ui.js globals when its
// functions run: state, portfolioTotals, toEUR, fmt0, fmtSigned, withAlpha,
// compactEUR, chartTextColor, chartGridColor, MONTHS, isPrivate.

const OV_W = 72, OV_H = 30;
const OV_HOVER = window.matchMedia('(hover: hover) and (pointer: fine)');
const OV = {
  series: {}, pop: null, backdrop: null, chart: null, donut: null,
  openKey: null, pinned: false, openTimer: null, closeTimer: null
};

const ovToday = () => localIso();
const ovTime = (iso) => new Date(iso).getTime();
const ovDate = (x) => new Date(x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const ovMonthName = (y, m) => new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long' });

// % change of this month's spending against last month's; null when there is nothing to compare.
function ovSpendDelta(d) {
  return d.prevExpenses > 0 ? (d.curExpenses - d.prevExpenses) / d.prevExpenses * 100 : null;
}

// ---------------- Series ----------------

function ovDownsample(arr, n) {
  if (arr.length <= n) return arr;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.round(i * (arr.length - 1) / (n - 1))]);
  return out;
}

// Broker totals per day in EUR, carried forward between snapshots. Only brokers that
// still exist are counted, so the history lines up with today's totals.
function ovBrokerHistory(t) {
  const live = new Set(state.brokers.map((b) => b.id));
  const byDate = {};
  state.brokerSnapshots.filter((s) => live.has(s.broker_id)).forEach((s) => {
    (byDate[s.snapshot_date] = byDate[s.snapshot_date] || []).push(s);
  });
  const latest = {};
  const out = [];
  Object.keys(byDate).sort().forEach((date) => {
    byDate[date].forEach((s) => { latest[s.broker_id] = s; });
    let inv = 0, val = 0;
    Object.values(latest).forEach((s) => {
      inv += toEUR(s.investitie, s.currency);
      val += toEUR(s.valoare_port, s.currency);
    });
    out.push({ date, inv, val });
  });
  const today = ovToday();
  const liveRow = { date: today, inv: t.inv, val: t.val };
  if (out.length && out[out.length - 1].date === today) out[out.length - 1] = liveRow;
  else out.push(liveRow);
  return out;
}

function ovLine(title, points, fmtValue) {
  const first = points[0], last = points[points.length - 1];
  return {
    title, kind: 'line', points,
    spark: points.map((p) => p.y),
    value: fmtValue(last.y),
    sub: points.length > 1 ? `${fmtSigned(last.y - first.y)} since ${ovDate(first.x)}` : 'Not enough history yet'
  };
}

function ovCompactRON(v) {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(v));
}

function ovBuildSeries(d) {
  const t = portfolioTotals();
  const hist = ovBrokerHistory(t);
  const first = hist[0].date;
  const today = ovToday();

  const invested = hist.map((h) => ({ x: ovTime(h.date), y: h.val }));
  const gain = hist.map((h) => ({ x: ovTime(h.date), y: h.val - h.inv }));

  let j = 0;
  const cash = state.netWorth
    .filter((p) => p.snapshot_date >= first && p.snapshot_date < today)
    .map((p) => {
      while (j + 1 < hist.length && hist[j + 1].date <= p.snapshot_date) j++;
      return { x: ovTime(p.snapshot_date), y: Number(p.total_eur) - hist[j].val };
    });
  cash.push({ x: ovTime(today), y: t.cash });

  const months = d.monthTotals || [];
  const pct = ovSpendDelta(d);
  const prevName = ovMonthName(d.prevYear, d.prevMonth);
  let spentSub = 'No spending last month';
  if (pct !== null) {
    const r = Math.round(pct);
    spentSub = r === 0 ? `Same as ${prevName}` : `${r > 0 ? '+' : '−'}${Math.abs(r)}% vs ${prevName}`;
  }

  return {
    invested: ovLine('Invested (EUR)', invested, fmt0),
    cash: ovLine('Cash (EUR)', cash, fmt0),
    gain: ovLine('Investment gain (EUR)', gain, fmtSigned),
    spent: {
      title: 'Spent this month (RON)',
      kind: 'bar',
      labels: months.map((m) => MONTHS[m.month - 1]),
      titles: months.map((m) => new Date(m.year, m.month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })),
      values: months.map((m) => m.total),
      spark: months.slice(-6).map((m) => m.total),
      value: fmtRON(d.curExpenses),
      sub: spentSub
    }
  };
}

// ---------------- Sparklines ----------------

function ovSpark(values) {
  const w = OV_W, h = OV_H, pad = 3;
  const head = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">`;
  const v = ovDownsample(values, 24);
  if (v.length < 2) return `${head}<line class="spark-flat" x1="${pad}" y1="${h / 2}" x2="${w - pad}" y2="${h / 2}"/></svg>`;
  const min = Math.min(...v), max = Math.max(...v), span = max - min;
  const pts = v.map((y, i) => [
    pad + i * (w - 2 * pad) / (v.length - 1),
    span ? h - pad - (y - min) / span * (h - 2 * pad) : h / 2
  ]);
  const path = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const end = pts[pts.length - 1];
  return `${head}<path class="spark-line" d="${path}"/><circle class="spark-dot" cx="${end[0].toFixed(1)}" cy="${end[1].toFixed(1)}" r="2.5"/></svg>`;
}

function ovRenderCards(d) {
  OV.series = ovBuildSeries(d);
  Object.entries(OV.series).forEach(([key, s]) => {
    const el = document.getElementById('spark-' + key);
    if (el) el.innerHTML = ovSpark(s.spark);
  });
  ovBindCards();
}

// ---------------- Chart window ----------------

function ovEnsurePop() {
  if (OV.pop) return;
  const pop = document.createElement('div');
  pop.className = 'stat-pop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Details');
  pop.innerHTML =
    '<div class="stat-pop-head"><div>' +
    '<div class="stat-pop-title"></div><div class="stat-pop-value amt"></div></div>' +
    '<button type="button" class="icon-btn stat-pop-close" aria-label="Close">✕</button></div>' +
    '<div class="stat-pop-sub amt"></div>' +
    '<div class="stat-pop-chart"><canvas></canvas></div>';
  const bd = document.createElement('div');
  bd.className = 'stat-pop-backdrop';
  bd.hidden = true;
  document.body.append(bd, pop);
  OV.pop = pop;
  OV.backdrop = bd;

  pop.addEventListener('mouseenter', () => clearTimeout(OV.closeTimer));
  pop.addEventListener('mouseleave', () => { if (!OV.pinned && OV_HOVER.matches) ovScheduleClose(); });
  pop.querySelector('.stat-pop-close').addEventListener('click', ovClose);
  bd.addEventListener('click', ovClose);
}

function ovBindCards() {
  const cards = document.querySelectorAll('.stat-card[data-viz]');
  if (!cards.length) return;
  ovEnsurePop();
  cards.forEach((card) => {
    if (card.dataset.bound) return;
    card.dataset.bound = '1';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-haspopup', 'dialog');
    const key = card.dataset.viz;

    card.addEventListener('mouseenter', () => {
      if (!OV_HOVER.matches) return;
      clearTimeout(OV.closeTimer);
      clearTimeout(OV.openTimer);
      OV.openTimer = setTimeout(() => { if (!OV.pinned) ovOpen(card, key, false); }, 220);
    });
    card.addEventListener('mouseleave', () => {
      clearTimeout(OV.openTimer);
      if (OV_HOVER.matches && !OV.pinned) ovScheduleClose();
    });
    card.addEventListener('click', () => {
      if (OV.openKey === key && OV.pinned && !OV.pop.hidden) { ovClose(); return; }
      ovOpen(card, key, true);
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.click(); }
    });
  });
}

function ovPlace(card) {
  const pop = OV.pop, r = card.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight, m = 12;
  const left = Math.min(Math.max(r.left + r.width / 2 - w / 2, m), window.innerWidth - w - m);
  let top = r.bottom + 10;
  if (top + h > window.innerHeight - m) top = r.top - h - 10;
  if (top < m) top = Math.max(m, (window.innerHeight - h) / 2);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

function ovOpen(card, key, pinned) {
  const s = OV.series[key];
  if (!s) return;
  ovEnsurePop();
  clearTimeout(OV.closeTimer);
  OV.openKey = key;
  OV.pinned = pinned;
  const pop = OV.pop;
  const sheet = !OV_HOVER.matches;
  const tone = getComputedStyle(card).getPropertyValue('--tone').trim() || '#7aa2f7';

  pop.querySelector('.stat-pop-title').textContent = s.title;
  pop.querySelector('.stat-pop-value').textContent = s.value;
  pop.querySelector('.stat-pop-sub').textContent = s.sub;
  pop.classList.toggle('is-sheet', sheet);
  OV.backdrop.hidden = !sheet;
  pop.hidden = false;
  if (!sheet) ovPlace(card);
  ovDrawChart(s, tone);
}

function ovClose() {
  clearTimeout(OV.openTimer);
  clearTimeout(OV.closeTimer);
  if (OV.chart) { OV.chart.destroy(); OV.chart = null; }
  if (OV.pop) OV.pop.hidden = true;
  if (OV.backdrop) OV.backdrop.hidden = true;
  OV.openKey = null;
  OV.pinned = false;
}

function ovScheduleClose() {
  clearTimeout(OV.closeTimer);
  OV.closeTimer = setTimeout(ovClose, 180);
}

function ovDrawChart(s, tone) {
  if (OV.chart) { OV.chart.destroy(); OV.chart = null; }
  const ctx = OV.pop.querySelector('canvas');
  const priv = isPrivate();
  const css = getComputedStyle(document.documentElement);
  const muted = chartTextColor(), grid = chartGridColor();
  const text = css.getPropertyValue('--text').trim();
  const raised = css.getPropertyValue('--raised').trim();
  const line = css.getPropertyValue('--line').trim();

  const tooltip = {
    enabled: !priv,
    backgroundColor: raised, borderColor: line, borderWidth: 1,
    titleColor: muted, bodyColor: text,
    titleFont: { size: 12, weight: '400' }, bodyFont: { size: 14, weight: '600' },
    padding: 10, displayColors: false
  };

  if (s.kind === 'bar') {
    // spending bars are RON
    const yTicks = { color: muted, font: { size: 11 }, maxTicksLimit: 5, callback: (v) => (priv ? '' : ovCompactRON(v)) };
    OV.chart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: s.labels,
        datasets: [{
          data: s.values,
          backgroundColor: s.values.map((_, i) => (i === s.values.length - 1 ? tone : withAlpha(tone, 0.4))),
          borderRadius: 6, maxBarThickness: 28
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltip, callbacks: { title: (i) => s.titles[i[0].dataIndex], label: (c) => fmtRON(c.parsed.y) } }
        },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { color: muted, font: { size: 11 } } },
          y: { beginAtZero: true, grid: { color: grid }, border: { display: false }, ticks: yTicks }
        }
      }
    });
    return;
  }

  // line series are EUR
  const yTicks = { color: muted, font: { size: 11 }, maxTicksLimit: 5, callback: (v) => (priv ? '' : compactEUR(v)) };
  const pts = s.points;
  const x0 = pts[0].x, x1 = pts[pts.length - 1].x;
  const xMin = x0 === x1 ? x0 - 864e5 : x0;
  const xMax = x0 === x1 ? x1 + 864e5 : x1;
  const spanDays = (x1 - x0) / 864e5;
  OV.chart = new Chart(ctx, {
    type: 'line',
    data: {
      datasets: [{
        data: pts,
        borderColor: tone, backgroundColor: withAlpha(tone, 0.12), fill: true,
        borderWidth: 2.5, tension: 0.2,
        pointRadius: pts.map((_, i) => (i === pts.length - 1 ? 5 : 0)),
        pointBackgroundColor: tone, pointHoverRadius: 5
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { ...tooltip, callbacks: { title: (i) => ovDate(i[0].parsed.x), label: (c) => fmt0(c.parsed.y) } }
      },
      scales: {
        x: {
          type: 'linear', min: xMin, max: xMax,
          grid: { display: false }, border: { display: false },
          ticks: {
            color: muted, font: { size: 11 }, maxTicksLimit: 5, maxRotation: 0,
            callback: (v) => new Date(v).toLocaleDateString('en-GB',
              spanDays > 270 ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' })
          }
        },
        y: { grace: '10%', grid: { color: grid }, border: { display: false }, ticks: yTicks }
      }
    }
  });
}

// ---------------- Donut: where your money is ----------------

function ovRenderDonut(accts, total, colorFn) {
  const ctx = document.getElementById('chart-alloc');
  if (!ctx) return;
  const totalEl = document.getElementById('alloc-total');
  if (totalEl) totalEl.textContent = fmt0(total);

  if (!accts.length) {
    if (OV.donut) { OV.donut.destroy(); OV.donut = null; }
    return;
  }
  const surface = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
  const labels = accts.map((a) => a.name);
  const data = accts.map((a) => a.eur);
  const colors = accts.map((_, i) => colorFn(i));

  if (OV.donut) {
    const ds = OV.donut.data.datasets[0];
    OV.donut.data.labels = labels;
    ds.data = data;
    ds.backgroundColor = colors;
    ds.borderColor = surface;
    OV.donut.options.plugins.tooltip.enabled = !isPrivate();
    OV.donut.update();
    return;
  }
  OV.donut = new Chart(ctx, {
    type: 'doughnut',
    data: { labels, datasets: [{ data, backgroundColor: colors, borderColor: surface, borderWidth: 3, hoverOffset: 4 }] },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '72%',
      layout: { padding: 4 },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: !isPrivate(), callbacks: { label: (c) => `${c.label}: ${fmt0(c.parsed)}` } }
      }
    }
  });
}

// ---------------- Housekeeping ----------------

// Privacy mode toggled: close the chart window and stop the donut tooltip from showing amounts.
let ovWasPrivate = isPrivate();
new MutationObserver(() => {
  const now = isPrivate();
  if (now === ovWasPrivate) return;
  ovWasPrivate = now;
  ovClose();
  if (OV.donut) { OV.donut.options.plugins.tooltip.enabled = !now; OV.donut.update(); }
}).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') ovClose(); });
document.addEventListener('click', (e) => {
  if (!OV.pop || OV.pop.hidden || OV.pop.classList.contains('is-sheet')) return;
  if (!OV.pop.contains(e.target) && !e.target.closest('.stat-card[data-viz]')) ovClose();
});
// The window is anchored to the card, so it would drift when the page scrolls.
window.addEventListener('scroll', () => {
  if (OV.pop && !OV.pop.hidden && !OV.pop.classList.contains('is-sheet')) ovClose();
}, { passive: true });

ovBindCards();

// ---------------- Net worth range helpers ----------------

const RANGE_DAYS = { '1M': 30, '3M': 91, '6M': 182, '1Y': 365 };

const RANGE_LABELS = {
  '1M': 'past month', '3M': 'past 3 months', '6M': 'past 6 months',
  '1Y': 'past 12 months', 'ALL': 'since the first snapshot'
};

// Points for the net worth chart in the selected range. When a snapshot exists
// from before the range starts, it becomes the starting value so the line
// begins at the edge of the range instead of mid-way.
function netWorthRangePoints() {
  const all = state.netWorth.map(p => ({ x: new Date(p.snapshot_date).getTime(), y: Number(p.total_eur) }));
  const days = RANGE_DAYS[state.heroRange];
  if (!days || !all.length) return all;
  const cutoff = Date.now() - days * 864e5;
  const inRange = all.filter(p => p.x >= cutoff);
  if (!inRange.length) return [all[all.length - 1]];
  const before = [...all].reverse().find(p => p.x < cutoff);
  return before ? [{ x: cutoff, y: before.y }, ...inRange] : inRange;
}

function netWorthRangeChange(pts) {
  if (pts.length < 2) return null;
  const first = pts[0].y, last = pts[pts.length - 1].y;
  return { abs: last - first, pct: first ? (last - first) / first * 100 : null };
}

// ---------------- Onboarding checklist (Overview) ----------------

const ONB_HIDDEN_KEY = 'konto-onboarding-hidden';

function renderOnboarding() {
  const card = document.getElementById('onboarding-card');
  if (!card) return;
  let hidden = false;
  try { hidden = localStorage.getItem(ONB_HIDDEN_KEY) === '1'; } catch (e) {}
  const hasAccount = state.brokers.length > 0 || state.cash.length > 0;
  const hasSpending = Object.values(state.spending || {}).some(byMonth => Object.values(byMonth || {}).some(v => Number(v) > 0));
  const steps = [
    { done: true, text: 'Protect your data' },
    { done: hasAccount, text: 'Add a broker or cash account', go: 'view-portfolio' },
    { done: hasSpending, text: 'Add your first spending', go: 'sheet' }
  ];
  if (hidden || steps.every(s => s.done)) { card.style.display = 'none'; return; }
  card.style.display = '';
  const box = document.getElementById('onb-steps');
  box.innerHTML = steps.map((s, i) => `
    <button type="button" class="onb-step ${s.done ? 'done' : ''}" data-i="${i}" ${s.done ? 'disabled' : ''}>
      <span class="onb-dot">${s.done ? '&#10003;' : ''}</span><span>${s.text}</span>
    </button>`).join('');
  box.querySelectorAll('.onb-step:not(.done)').forEach(btn => {
    btn.addEventListener('click', () => {
      const step = steps[Number(btn.dataset.i)];
      if (step.go === 'sheet') openQuickSheet();
      else document.querySelector(`.nav-item[data-view="${step.go}"]`)?.click();
    });
  });
}

document.getElementById('onb-hide')?.addEventListener('click', () => {
  try { localStorage.setItem(ONB_HIDDEN_KEY, '1'); } catch (e) {}
  document.getElementById('onboarding-card').style.display = 'none';
});

// ---------------- Dashboard ----------------

export function renderDashboard() {
  if (!state.dashboard) return;
  const d = state.dashboard;
  const t = portfolioTotals();
  const netWorth = t.val + t.cash;
  const $ = (id) => document.getElementById(id);
  const setText = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
 
  const h = new Date().getHours();
  $('greeting').textContent = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  $('dash-date').textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
 
  renderHero();
 
  // Stat cards: investments and cash are EUR
  $('ov-invested').textContent = fmt0(t.val);
  setText('ov-invested-sub', netWorth ? Math.round(t.val / netWorth * 100) + '% of net worth' : '');
  $('ov-cash').textContent = fmt0(t.cash);
  setText('ov-cash-sub', netWorth ? Math.round(t.cash / netWorth * 100) + '% of net worth' : '');
  const gainEl = $('ov-gain');
  gainEl.textContent = fmtSigned(t.gain);
  gainEl.className = 'stat-value mono ' + (t.gain >= 0 ? 'pos' : 'neg');
  $('ov-gain-sub').innerHTML = `${t.gainPct >= 0 ? '+' : '−'}${Math.abs(t.gainPct).toFixed(1)}% on <span class="amt">${fmt0(t.inv)}</span> deposited`;
 
  // Spending is entered in RON, so it is shown in RON
  $('dash-pl').textContent = fmtRON(d.curExpenses);
  setText('dash-pl-sub', d.prevExpenses > 0
    ? `${fmtRON(d.prevExpenses)} in ${new Date(d.prevYear, d.prevMonth - 1, 1).toLocaleString('en-US', { month: 'long' })}`
    : 'Nothing logged last month');
  ovRenderCards(d);
 
  // Where your money is: donut + account list (EUR)
  const accts = [
    ...state.brokers.map(b => ({ id: b.id, name: b.name, kind: 'Investments', ccy: b.currency, eur: toEUR(b.valoare_port, b.currency) })),
    ...state.cash.map(c => ({ id: c.id, name: c.name, kind: 'Cash', ccy: c.currency, eur: toEUR(c.amount, c.currency) }))
  ].filter(a => a.eur > 0).sort((a, b) => b.eur - a.eur);
  const acctTotal = accts.reduce((s, a) => s + a.eur, 0);
  const acctColor = (i) => CHART_COLORS[i % CHART_COLORS.length];
 
  setText('accounts-count', accts.length + (accts.length === 1 ? ' account' : ' accounts') + ' · EUR');
  ovRenderDonut(accts, acctTotal, acctColor);
  $('accounts-list').innerHTML = accts.length ? accts.map((a, i) => `
    <div class="alloc-row">
      <span class="alloc-dot" style="background:${acctColor(i)}"></span>
      <div class="alloc-name"><div>${escapeHtml(a.name)}</div><div class="alloc-sub">${a.kind} · ${escapeHtml(a.ccy)}</div></div>
      <div class="alloc-amount"><div>${fmt0(a.eur)}</div><div class="alloc-sub">${acctTotal ? (a.eur / acctTotal * 100).toFixed(1) : '0.0'}%</div></div>
    </div>`).join('') : '<div class="empty-state">No accounts yet. Add them under Investments.</div>';
 
  // Spending this month vs last month (RON)
  const prevName = new Date(d.prevYear, d.prevMonth - 1, 1).toLocaleString('en-US', { month: 'long' });
  $('dash-budget-title').textContent = `${new Date(d.curYear, d.curMonth - 1).toLocaleString('en-US', { month: 'long' })} spending`;
  setText('dash-spend-total', fmtRON(d.curExpenses));
  const pill = $('dash-spend-delta');
  const sd = ovSpendDelta(d);
  if (sd === null) {
    pill.className = 'nw-delta';
    pill.textContent = '';
  } else {
    const r = Math.round(sd);
    pill.className = 'nw-delta ' + (sd <= 0 ? 'pos' : 'neg');   // spending less is the good direction
    pill.textContent = r === 0 ? '0%' : `${r > 0 ? '↗ +' : '↘ −'}${Math.abs(r)}%`;
    pill.title = `vs ${prevName} (full month)`;
  }
 
  const trendList = $('trending-list');
  const sorted = d.categories
    .map(c => ({ id: c.id, name: c.name, cur: d.curByCat[c.id] || 0, prev: d.prevByCat[c.id] || 0 }))
    .filter(c => c.cur > 0 || c.prev > 0)
    .sort((a, b) => b.cur - a.cur)
    .slice(0, 6);
  const maxCur = Math.max(...sorted.map(c => c.cur), 1);
  trendList.innerHTML = !sorted.length ? '<div class="empty-state">No spending logged yet this month.</div>' : sorted.map(c => {
    const delta = c.prev > 0 ? ((c.cur - c.prev) / c.prev * 100) : (c.cur > 0 ? 100 : 0);
    const dir = delta > 0.5 ? 'up' : (delta < -0.5 ? 'down' : '');
    const txt = dir === '' ? '0%' : (delta > 0 ? '+' : '−') + Math.abs(delta).toFixed(0) + '%';
    return `<div class="budget-row">
      <div class="budget-name">${escapeHtml(c.name)}</div>
      <div class="budget-bar"><span style="width:${(c.cur / maxCur * 100).toFixed(1)}%"></span></div>
      <div class="budget-amount">${fmtRON(c.cur)}</div>
      <div class="budget-delta ${dir}">${txt}</div>
    </div>`;
  }).join('');
  renderOnboarding();
}

function timeAgo(iso) {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

// Net worth block on the Overview: value, change for the selected range, chart.
export function renderHero() {
  const $ = (id) => document.getElementById(id);
  if (!$('hero-net-worth')) return;
  const t = portfolioTotals();
  const netWorth = t.val + t.cash;
  $('hero-net-worth').textContent = fmt0(netWorth);
  $('hero-net-worth-ron').textContent = fmt(netWorth * state.rate) + ' RON at ' + Number(state.rate).toFixed(2);

  const pts = netWorthRangePoints();
  const ch = netWorthRangeChange(pts);
  const chEl = $('hero-change');
  if (ch) {
    chEl.className = 'nw-delta ' + (ch.abs >= 0 ? 'pos' : 'neg');
    chEl.innerHTML = `<span class="amt">${fmtSigned(ch.abs)}</span>` + (ch.pct === null ? '' : ` (${ch.pct >= 0 ? '+' : '−'}${Math.abs(ch.pct).toFixed(1)}%)`);
    $('hero-range-label').textContent = RANGE_LABELS[state.heroRange];
  } else {
    chEl.className = 'nw-delta';
    chEl.textContent = '';
    $('hero-range-label').textContent = 'Not enough history for this range yet';
  }

  document.querySelectorAll('#nw-range-tabs .range-tab').forEach(b => {
    const on = b.dataset.range === state.heroRange;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });

  renderHeroChart(pts);
}

function renderHeroChart(pts) {
  const ctx = document.getElementById('chart-networth-hero');
  if (!ctx) return;
  if (charts.heroSparkline) { charts.heroSparkline.destroy(); charts.heroSparkline = null; }
  if (!pts.length) return;

  const css = getComputedStyle(document.documentElement);
  const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  const accent = token('--accent', '#7AA2F7');
  const surface = token('--surface', '#151820');
  const raised = token('--raised', '#1B1F27');
  const line = token('--line', '#232833');
  const lineStrong = token('--line-strong', '#4A5262');
  const text = token('--text', '#E9ECF1');
  const muted = chartTextColor();

  const first = pts[0], last = pts[pts.length - 1];
  const spanDays = (last.x - first.x) / 864e5;
  const xMin = first.x === last.x ? first.x - 864e5 : first.x;
  const xMax = first.x === last.x ? last.x + 864e5 : last.x;
  const tickLabel = (v) => new Date(v).toLocaleDateString('en-GB',
    spanDays > 270 ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });

  charts.heroSparkline = new Chart(ctx, {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'Net worth',
          data: pts,
          borderColor: accent,
          borderWidth: 2.5,
          tension: 0.2,
          fill: true,
          backgroundColor: (c) => {
            const area = c.chart.chartArea;
            if (!area) return 'transparent';
            const g = c.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
            g.addColorStop(0, withAlpha(accent, 0.26));
            g.addColorStop(1, withAlpha(accent, 0));
            return g;
          },
          pointRadius: pts.map((_, i) => (i === pts.length - 1 ? 6 : 0)),
          pointBackgroundColor: accent,
          pointBorderColor: surface,
          pointBorderWidth: 3,
          pointHoverRadius: 6,
          pointHoverBackgroundColor: accent,
          pointHoverBorderColor: surface,
          pointHoverBorderWidth: 3
        },
        {
          label: 'Start of period',
          data: [{ x: xMin, y: first.y }, { x: xMax, y: first.y }],
          borderColor: lineStrong,
          borderWidth: 1,
          borderDash: [4, 5],
          pointRadius: 0,
          pointHoverRadius: 0,
          fill: false
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      layout: { padding: { top: 8, right: 12 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: !isPrivate(),
          filter: (item) => item.datasetIndex === 0,
          backgroundColor: raised,
          borderColor: line,
          borderWidth: 1,
          titleColor: muted,
          bodyColor: text,
          titleFont: { size: 12, weight: '400' },
          bodyFont: { size: 14, weight: '600' },
          padding: 10,
          displayColors: false,
          callbacks: {
            title: (items) => new Date(items[0].parsed.x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
            label: (c) => fmt0(c.parsed.y)
          }
        }
      },
      scales: {
        x: {
          type: 'linear',
          min: xMin,
          max: xMax,
          grid: { display: false },
          border: { display: false },
          ticks: { color: muted, font: { size: 11 }, maxTicksLimit: 6, maxRotation: 0, callback: tickLabel }
        },
        y: {
          grace: '10%',
          grid: { color: line },
          border: { display: false },
          ticks: { color: muted, font: { size: 11 }, maxTicksLimit: 6, callback: (v) => (isPrivate() ? '' : compactEUR(v)) }
        }
      }
    }
  });
}

document.querySelectorAll('#nw-range-tabs .range-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    state.heroRange = btn.dataset.range;
    renderHero();
  });
});
