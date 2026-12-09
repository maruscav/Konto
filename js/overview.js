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

const ovToday = () => new Date().toISOString().slice(0, 10);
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