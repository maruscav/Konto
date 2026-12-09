const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let session = null;
let state = {
  year: new Date().getFullYear(),
  rate: 5.00,
  mobileSpendMonth: new Date().getMonth() + 1,
  brokers: [],
  cash: [],
  noteAccounts: [],
  income: {},
  categories: [],
  spending: {},
  notes: {},
  netWorth: [],
  brokerSnapshots: [],
  webauthnCredentials: [],
  pension: [],
  pension3: [],
  heroRange: 'ALL'
};

let pensionCharts = {};
const PENSIONS = [
  { key: 'pension',  table: 'pension_entries' },
  { key: 'pension3', table: 'pension3_entries' }
];

let charts = { incomeExpense: null, netWorth: null, categoryBreakdown: null, heroSparkline: null };
let lastSnapshotValue = null;
let lastBrokerSnapshot = {};
let openPopover = null;
let selectedBrokerHistoryId = null;
let pensionChart = null;
let brokerHistoryChart = null;

const fmt = (n) => (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const uid = () => session?.user?.id;
const escapeHtml = (str) => String(str ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// ---------------- Undo toast ----------------

function showUndoToast(message, undoFn) {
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

// ---------------- Auth ----------------

async function initAuth() {
  const { data } = await sb.auth.getSession();
  session = data.session;
  sb.auth.onAuthStateChange((_event, s) => {
    session = s;
    if (session) { document.getElementById('auth-screen').style.display = 'none'; proceedAfterAuth(); }
    else { vaultForget(); vHide(); document.getElementById('auth-screen').style.display = 'flex'; document.getElementById('lock-screen').style.display = 'none'; document.getElementById('app-shell').style.display = 'none'; }
  });
  if (session) { document.getElementById('auth-screen').style.display = 'none'; await proceedAfterAuth(); }

  document.getElementById('google-signin-btn').addEventListener('click', async () => {
    const msg = document.getElementById('auth-msg');
    msg.textContent = "Redirecting to Google...";
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + window.location.pathname }
    });
    if (error) msg.textContent = error.message;
  });

  document.getElementById('sign-out-btn').addEventListener('click', async () => {
    sessionStorage.removeItem('biometric-verified');
    await sb.auth.signOut();
  });

  document.getElementById('lock-now-btn').addEventListener('click', () => {
    if (!state.webauthnCredentials.length) { alert('Enroll this device in Settings first to enable locking.'); return; }
    sessionStorage.removeItem('biometric-verified');
    document.getElementById('app-shell').style.display = 'none';
    document.getElementById('lock-screen').style.display = 'flex';
  });

  document.getElementById('unlock-btn').addEventListener('click', unlockWithBiometric);
  document.getElementById('register-biometric-btn').addEventListener('click', registerBiometric);
}

let enterAppPromise = null;

// Biometric lock passed: ask for the encryption passphrase if needed, then open the app.
function enterApp() {
  if (enterAppPromise) return enterAppPromise;
  enterAppPromise = (async () => {
    try {
      await vaultGate();
      document.getElementById('lock-screen').style.display = 'none';
      document.getElementById('app-shell').style.display = 'flex';
      await loadAll();
    } finally { enterAppPromise = null; }
  })();
  return enterAppPromise;
}

async function proceedAfterAuth() {
  await loadWebauthnCredentials();
  const needsUnlock = state.webauthnCredentials.length > 0 && sessionStorage.getItem('biometric-verified') !== '1';
  if (needsUnlock) {
    document.getElementById('app-shell').style.display = 'none';
    document.getElementById('lock-screen').style.display = 'flex';
  } else {
    await enterApp();
  }
}

// ---------------- Biometric lock (WebAuthn) ----------------

function bufToBase64url(buf) {
  const bytes = new Uint8Array(buf);
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64urlToBuf(b64url) {
  const pad = (4 - (b64url.length % 4)) % 4;
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad);
  const str = atob(b64);
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i);
  return bytes.buffer;
}

function webauthnSupported() {
  return !!(window.PublicKeyCredential && navigator.credentials);
}

async function loadWebauthnCredentials() {
  if (!uid()) { state.webauthnCredentials = []; return; }
  const { data } = await sb.from('webauthn_credentials').select('*').eq('user_id', uid()).order('created_at');
  state.webauthnCredentials = data || [];
}

async function registerBiometric() {
  const msg = document.getElementById('biometric-msg');
  if (!webauthnSupported()) { msg.textContent = "This browser doesn't support Face ID / Touch ID / Windows Hello."; return; }
  msg.textContent = "Follow your device's prompt...";
  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const userIdBytes = new TextEncoder().encode(uid());
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { name: 'Ledger' },
        user: { id: userIdBytes, name: session.user.email || 'user', displayName: session.user.email || 'User' },
        pubKeyCredParams: [{ alg: -7, type: 'public-key' }, { alg: -257, type: 'public-key' }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        timeout: 60000,
        attestation: 'none'
      }
    });
    if (!cred) { msg.textContent = "Enrollment was cancelled."; return; }
    const credentialId = bufToBase64url(cred.rawId);
    const label = (prompt('Name this device (e.g. "iPhone", "MacBook"):', navigator.platform || 'Device') || 'Device').slice(0, 60);
    await sb.from('webauthn_credentials').insert({ user_id: uid(), credential_id: credentialId, label });
    await loadWebauthnCredentials();
    renderBiometricSettings();
    msg.textContent = "Device enrolled.";
  } catch (err) {
    msg.textContent = err.message || "Enrollment failed.";
  }
}

async function deleteWebauthnCredential(id) {
  await sb.from('webauthn_credentials').delete().eq('id', id);
  state.webauthnCredentials = state.webauthnCredentials.filter(c => c.id !== id);
  renderBiometricSettings();
}

function renderBiometricSettings() {
  const list = document.getElementById('webauthn-device-list');
  if (!list) return;
  if (!state.webauthnCredentials.length) {
    list.innerHTML = '<div class="empty-state">No devices enrolled — the app opens straight in.</div>';
    return;
  }
  list.innerHTML = state.webauthnCredentials.map(c => `
    <div class="device-row">
      <div>
        <div class="device-name">${escapeHtml(c.label || 'Device')}</div>
        <div class="device-date">Enrolled ${new Date(c.created_at).toLocaleDateString()}</div>
      </div>
      <button class="icon-btn" data-id="${c.id}" title="Remove">✕</button>
    </div>`).join('');
  list.querySelectorAll('.icon-btn').forEach(btn => {
    btn.addEventListener('click', () => deleteWebauthnCredential(btn.dataset.id));
  });
}

async function unlockWithBiometric() {
  const msg = document.getElementById('lock-msg');
  if (!webauthnSupported()) { msg.textContent = "This browser doesn't support biometric unlock."; return; }
  if (!state.webauthnCredentials.length) { msg.textContent = "No device enrolled yet."; return; }
  msg.textContent = "Follow your device's prompt...";
  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const allowCredentials = state.webauthnCredentials.map(c => ({ id: base64urlToBuf(c.credential_id), type: 'public-key' }));
    const assertion = await navigator.credentials.get({
      publicKey: { challenge, allowCredentials, userVerification: 'required', timeout: 60000 }
    });
    if (assertion) {
      sessionStorage.setItem('biometric-verified', '1');
      enterApp();
    }
  } catch (err) {
    msg.textContent = "Verification failed or was cancelled.";
  }
}

// ---------------- Data load ----------------

async function loadAll() {
  await Promise.all([loadPension(), loadSettings(), loadBrokers(), loadCash(), loadNoteAccounts(), loadIncome(), loadCategoriesAndSpending(), loadNetWorthSnapshots(), loadBrokerSnapshots(), loadDashboardData()]);
  renderAll(),loadPlan();
}

async function loadNoteAccounts() {
  const { data } = await db.from('notes_accounts').select('*').eq('user_id', uid()).order('sort_order');
  state.noteAccounts = data || [];
}

async function loadPension() {
  await Promise.all(PENSIONS.map(async (cfg) => {
    const { data } = await db.from(cfg.table).select('*').eq('user_id', uid()).order('transaction_date');
    state[cfg.key] = data || [];
  }));
}

async function loadSettings() {
  const { data } = await db.from('settings').select('*').eq('user_id', uid()).maybeSingle();
  if (data) state.rate = Number(data.eur_ron_rate);
  else await db.from('settings').upsert({ user_id: uid(), eur_ron_rate: state.rate });
}

async function loadBrokers() {
  const { data } = await db.from('brokers').select('*').eq('user_id', uid()).order('sort_order');
  state.brokers = data || [];
}

async function loadCash() {
  const { data } = await db.from('cash_accounts').select('*').eq('user_id', uid()).order('sort_order');
  state.cash = data || [];
}

async function loadIncome() {
  const { data } = await db.from('monthly_income').select('*').eq('user_id', uid()).eq('year', state.year);
  state.income = {};
  (data || []).forEach(r => state.income[r.month] = Number(r.income));
}

async function loadCategoriesAndSpending() {
  const { data: cats } = await db.from('spending_categories').select('*').eq('user_id', uid()).order('sort_order');
  state.categories = cats || [];
  const { data: entries } = await db.from('spending_entries').select('*').eq('user_id', uid()).eq('year', state.year);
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
  const { data } = await db.from('net_worth_snapshots').select('*').eq('user_id', uid()).order('snapshot_date');
  state.netWorth = data || [];
}

async function loadBrokerSnapshots() {
  const { data } = await db.from('broker_snapshots').select('*').eq('user_id', uid()).order('snapshot_date');
  state.brokerSnapshots = data || [];
}

async function loadDashboardData() {
  const now = new Date();
  const curYear = now.getFullYear(), curMonth = now.getMonth() + 1;
  let prevYear = curYear, prevMonth = curMonth - 1;
  if (prevMonth === 0) { prevMonth = 12; prevYear -= 1; }
  const years = [curYear, curYear - 1];   // 12 months of history can span two years
 
  const [{ data: incomeRows }, { data: catRows }, { data: entryRows }] = await Promise.all([
    db.from('monthly_income').select('*').eq('user_id', uid()).in('year', years),
    db.from('spending_categories').select('*').eq('user_id', uid()),
    db.from('spending_entries').select('*').eq('user_id', uid()).in('year', years)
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

// ---------------- Derived values ----------------

function toEUR(amount, currency) {
  return currency === 'EUR' ? Number(amount) : Number(amount) / (state.rate || 1);
}

const fmt0 = (n) => (n < 0 ? '- € ' : '€ ') + Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-US');
const fmtSigned = (n) => (n >= 0 ? '+ ' : '- ') + '€ ' + Math.abs(Math.round(n)).toLocaleString('en-US');
const fmtRON = (n) => (n < 0 ? '- ' : '') + Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-US') + ' RON';

function portfolioTotals() {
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

function withAlpha(hex, alpha) {
  const h = String(hex).replace('#', '').trim();
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const n = parseInt(full, 16) || 0;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function compactEUR(v) {
  const a = Math.abs(v);
  if (a >= 1e6) return '€ ' + (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return '€ ' + (v / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return '€ ' + Math.round(v);
}

function categoryTotalForMonth(month) {
  return state.categories.reduce((sum, c) => sum + (state.spending[c.id]?.[month] || 0), 0);
}

function categoryYearTotal(catId) {
  let t = 0; for (let m = 1; m <= 12; m++) t += state.spending[catId]?.[m] || 0; return t;
}

// ---------------- Rendering ----------------

function renderAll() {
  renderYearLabels();
  renderRate();
  renderSummary();
  renderPortfolio();
  renderNoteAccounts();
  renderSpending();
  renderCharts();
  renderDashboard();
  renderBiometricSettings();
  renderPension();
  renderPlan();
}

// "Notes" section: a copy of Cash & bank accounts that is deliberately NOT
// part of any total, snapshot, chart, dashboard figure or export.
function renderNoteAccounts() {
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
      await db.from('notes_accounts').delete().eq('id', n.id);
      state.noteAccounts = state.noteAccounts.filter(x => x.id !== n.id);
      renderNoteAccounts();
    });
    tbody.appendChild(tr);
  });
}

function renderYearLabels() {
  document.querySelectorAll('.year-label').forEach(el => el.textContent = state.year);
}

function renderRate() {
  document.getElementById('rate-input').value = state.rate;
  document.getElementById('rate-input-settings').value = state.rate;
  document.getElementById('rate-input-display').textContent = state.rate;
}

function renderSummary() {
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

function renderPortfolio() {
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
      await db.from('brokers').delete().eq('id', b.id);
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
      await db.from('cash_accounts').delete().eq('id', c.id);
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

async function snapshotNetWorth(totalEUR) {
  if (lastSnapshotValue !== null && Math.abs(lastSnapshotValue - totalEUR) < 0.005) return;
  lastSnapshotValue = totalEUR;
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await db.from('net_worth_snapshots')
    .upsert({ user_id: uid(), snapshot_date: today, total_eur: totalEUR }, { onConflict: 'user_id,snapshot_date' })
    .select().single();
  if (data) {
    const idx = state.netWorth.findIndex(s => s.snapshot_date === today);
    if (idx >= 0) state.netWorth[idx] = data; else state.netWorth.push(data);
    renderNetWorthChart();
    renderHero();
  }
}

// One row per broker per day — only writes when investitie or valoare_port
// actually changed since our last write, same "don't spam" guard as net worth.
async function snapshotBrokerHistory() {
  const today = new Date().toISOString().slice(0, 10);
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
    if (data) {
      const idx = state.brokerSnapshots.findIndex(s => s.broker_id === b.id && s.snapshot_date === today);
      if (idx >= 0) state.brokerSnapshots[idx] = data; else state.brokerSnapshots.push(data);
    }
  }
  renderBrokerHistoryChart();
}

function renderSpending() {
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
      await db.from('spending_categories').delete().eq('id', cat.id);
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
async function addQuickSpending(catId, month, amount, noteText) {
  if (!catId) return { error: 'Add a category first (in the Spending page).' };
  if (!amount || amount <= 0) return { error: 'Enter an amount greater than 0.' };
  const cat = state.categories.find(c => c.id === catId);
  const catName = cat ? cat.name : 'category';

  const existingAmount = state.spending[catId]?.[month] || 0;
  const newAmount = existingAmount + amount;
  const existingNote = state.notes[catId]?.[month] || '';
  const addition = noteText ? `+${fmt(amount)} ${noteText}` : `+${fmt(amount)}`;
  const newNote = existingNote ? `${existingNote}; ${addition}` : addition;

  if (!state.spending[catId]) state.spending[catId] = {};
  if (!state.notes[catId]) state.notes[catId] = {};
  state.spending[catId][month] = newAmount;
  state.notes[catId][month] = newNote;

  await db.from('spending_entries').upsert({
    user_id: uid(), category_id: catId, year: state.year, month,
    amount: newAmount, note: newNote, updated_at: new Date().toISOString()
  }, { onConflict: 'user_id,category_id,year,month' });

  renderSpending();
  renderSummary();
  renderCharts();
  renderDashboard();
  const undo = async () => {
    state.spending[catId][month] = existingAmount;
    state.notes[catId][month] = existingNote;
    await db.from('spending_entries').upsert({
      user_id: uid(), category_id: catId, year: state.year, month,
      amount: existingAmount, note: existingNote, updated_at: new Date().toISOString()
    }, { onConflict: 'user_id,category_id,year,month' });
    renderSpending(); renderSummary(); renderCharts(); renderDashboard();
  };
  return { message: `Added ${fmt(amount)} to ${escapeHtml(catName)} (${MONTHS[month-1]})`, plainMessage: `Added ${fmt(amount)} to ${catName} (${MONTHS[month-1]}) — new total ${fmt(newAmount)}.`, undo };
}

document.getElementById('quick-add-btn')?.addEventListener('click', async () => {
  const amountInput = document.getElementById('quick-add-amount');
  const noteInput = document.getElementById('quick-add-note');
  const hint = document.getElementById('quick-add-hint');
  const res = await addQuickSpending(
    document.getElementById('quick-add-category').value,
    parseInt(document.getElementById('quick-add-month').value),
    parseFloat(amountInput.value),
    noteInput.value.trim()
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

function openQuickSheet() {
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
    document.getElementById('qa-note').value.trim()
  );
  if (res.error) { hint.textContent = res.error; return; }
  try { sessionStorage.setItem('konto-qa-cat', catId); } catch (err) {}
  document.getElementById('qa-amount').value = '';
  document.getElementById('qa-note').value = '';
  closeQuickSheet();
  showUndoToast(res.message, res.undo);
});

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

// ---------------- Dashboard ----------------

function renderDashboard() {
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

function renderInvestmentsOverview() {
  const el = document.getElementById('inv-value');
  if (!el) return;
  const t = portfolioTotals();
  el.textContent = fmt0(t.val);
  document.getElementById('inv-sub').innerHTML =
    `<span class="nw-delta ${t.gain >= 0 ? 'pos' : 'neg'}"><span class="amt">${fmtSigned(t.gain)}</span> · ${t.gainPct >= 0 ? '+' : '−'}${Math.abs(t.gainPct).toFixed(1)}%</span>` +
    `<span class="hero-sub">on <span class="amt">${fmt0(t.inv)}</span> deposited</span>`;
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
function renderHero() {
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

function renderPension() {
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
      await db.from(cfg.table).delete().eq('id', p.id);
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

function renderPensionChart() {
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
// ---------------- Charts ----------------

const CHART_COLORS = ['#7AA2F7', '#B392F0', '#E0B060', '#8A93A6', '#5FB3C9', '#E58BB0', '#8FCB8B', '#C9A27E'];

function colorForCategory(catId) {
  let hash = 0;
  for (let i = 0; i < catId.length; i++) hash = (hash * 31 + catId.charCodeAt(i)) >>> 0;
  return CHART_COLORS[hash % CHART_COLORS.length];
}

function renderCharts() {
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

function renderNetWorthChart() {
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
function renderBrokerHistoryChart() {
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

function chartBaseOptions() {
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
function refreshChartsForPrivacy() {
  renderCharts();
  renderPensionChart();
  renderHero();
  renderBrokerHistoryChart();
  renderPlan();
}

// ---------------- Theme ----------------

function chartTextColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--muted').trim() || '#767c8c';
}
function chartGridColor() {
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
    await db.from('spending_entries').upsert(
      { user_id: uid(), category_id: catId, year: state.year, month, amount: val, note, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,category_id,year,month' }
    );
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

// ---------------- Add row handlers ----------------

document.getElementById('add-broker-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('brokers').insert({ user_id: uid(), name: 'New broker', currency: 'RON', investitie: 0, valoare_port: 0, sort_order: state.brokers.length }).select().single();
  if (!error) { state.brokers.push(data); renderPortfolio(); }
});

document.getElementById('add-cash-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('cash_accounts').insert({ user_id: uid(), name: 'New account', currency: 'RON', amount: 0, sort_order: state.cash.length }).select().single();
  if (!error) { state.cash.push(data); renderPortfolio(); }
});

document.getElementById('add-category-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('spending_categories').insert({ user_id: uid(), name: 'New category', sort_order: state.categories.length }).select().single();
  if (!error) { state.categories.push(data); state.spending[data.id] = {}; renderSpending(); }
});

// ---------------- Settings ----------------

document.getElementById('save-rate-btn').addEventListener('click', async () => {
  const val = parseFloat(document.getElementById('rate-input-settings').value) || state.rate;
  state.rate = val;
  await db.from('settings').upsert({ user_id: uid(), eur_ron_rate: val, updated_at: new Date().toISOString() });
  renderAll();
  const hint = document.getElementById('rate-save-hint');
  hint.textContent = 'Saved.'; setTimeout(() => hint.textContent = '', 1500);
});

document.getElementById('settings-lock-btn').addEventListener('click', () => {
  if (!state.webauthnCredentials.length) { alert('Enroll a device above first to enable locking.'); return; }
  sessionStorage.removeItem('biometric-verified');
  document.getElementById('app-shell').style.display = 'none';
  document.getElementById('lock-screen').style.display = 'flex';
});

document.getElementById('settings-signout-btn').addEventListener('click', async () => {
  sessionStorage.removeItem('biometric-verified');
  await sb.auth.signOut();
});

function renderDeleteAccountButton() {
  const flow = document.getElementById('delete-account-flow');
  flow.innerHTML = `<button class="add-row-btn" id="delete-account-btn" style="border-color:var(--loss); color:var(--loss);">Delete my account</button>`;
  document.getElementById('delete-account-btn').addEventListener('click', showDeleteConfirmUI);
}

function showDeleteConfirmUI() {
  const flow = document.getElementById('delete-account-flow');
  flow.innerHTML = `
    <p style="font-size:12.5px; color:var(--text); margin-bottom:8px;">
      Type <strong>DELETE</strong> to confirm — this removes all your data permanently and cannot be undone.
    </p>
    <input type="text" id="delete-confirm-input" class="confirm-input mono" placeholder="DELETE" style="margin-bottom:10px;"/>
    <div style="display:flex; gap:10px;">
      <button id="delete-confirm-btn" class="save-btn" style="background:var(--loss);">Permanently delete</button>
      <button id="delete-cancel-btn" class="add-row-btn">Cancel</button>
    </div>
    <p class="auth-msg" id="delete-msg"></p>`;
  document.getElementById('delete-cancel-btn').addEventListener('click', renderDeleteAccountButton);
  document.getElementById('delete-confirm-btn').addEventListener('click', async () => {
    const val = document.getElementById('delete-confirm-input').value.trim();
    const msg = document.getElementById('delete-msg');
    if (val !== 'DELETE') { msg.textContent = 'Type DELETE exactly (all caps) to confirm.'; return; }
    document.getElementById('delete-confirm-btn').disabled = true;
    document.getElementById('delete-cancel-btn').disabled = true;
    msg.textContent = 'Deleting your data...';
    await deleteAccount(msg);
  });
}

document.getElementById('delete-account-btn').addEventListener('click', showDeleteConfirmUI);

async function deleteAccount(msg) {
  try {
    await vaultDestroyRemote();
    const { error } = await sb.rpc('delete_user');
    if (error) throw error;
    if (msg) msg.textContent = 'Account deleted. Signing out...';
    sessionStorage.removeItem('biometric-verified');
    setTimeout(() => sb.auth.signOut(), 1200);
  } catch (err) {
    if (msg) msg.textContent = 'Something went wrong: ' + err.message;
  }
}

// ---------------- Export to Excel ----------------

async function chartImage(config, w = 760, h = 340) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const white = { id: 'white', beforeDraw: (c) => { const x = c.ctx; x.save(); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.restore(); } };
  config.plugins = [white];
  config.options = { ...config.options, responsive: false, animation: false, devicePixelRatio: 1 };
  const ch = new Chart(cv, config);
  const url = cv.toDataURL('image/png');
  ch.destroy();
  return url;
}

async function exportToExcel() {
  const hint = document.getElementById('export-hint');
  if (typeof ExcelJS === 'undefined') { hint.textContent = 'ExcelJS not loaded — check the script tag in index.html.'; return; }
  hint.textContent = 'Preparing...';
  try {
    const [{ data: inc }, { data: ent }] = await Promise.all([
      db.from('monthly_income').select('*').eq('user_id', uid()).order('year').order('month'),
      db.from('spending_entries').select('*').eq('user_id', uid()).order('year').order('month')
    ]);
    const catName = Object.fromEntries(state.categories.map(c => [c.id, c.name]));
    const brokerName = Object.fromEntries(state.brokers.map(b => [b.id, b.name]));
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const t = portfolioTotals();
    const today = new Date().toISOString().slice(0, 10);
    const M2 = '#,##0.00';

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Konto';

    // ---------- Overview ----------
    const ov = wb.addWorksheet('Overview', { views: [{ showGridLines: false }] });
    ov.columns = [{ width: 26 }, { width: 18 }, { width: 18 }, { width: 18 }];
    ov.getCell('A1').value = `Konto — export ${today}`;
    ov.getCell('A1').font = { size: 16, bold: true };
    const kpis = [
      ['Net worth (EUR)', t.val + t.cash], ['Invested (EUR)', t.val], ['Cash (EUR)', t.cash],
      ['Investment gain (EUR)', t.gain], ['Deposited (EUR)', t.inv], ['EUR/RON rate', state.rate]
    ];
    kpis.forEach(([label, v], i) => {
      const r = 3 + i;
      ov.getCell(`A${r}`).value = label;
      ov.getCell(`A${r}`).font = { color: { argb: 'FF6B7280' } };
      ov.getCell(`B${r}`).value = r2(v);
      ov.getCell(`B${r}`).numFmt = label === 'EUR/RON rate' ? '0.0000' : '#,##0.00';
      ov.getCell(`B${r}`).font = { bold: true };
    });

    // charts as pictures (rendered offscreen with a white background)
    const axis = { ticks: { color: '#444' }, grid: { color: '#e6e8ef' } };
    const base = { plugins: { legend: { labels: { color: '#333' } } }, scales: { x: axis, y: axis } };
    const accts = [
      ...state.brokers.map(b => ({ name: b.name, eur: toEUR(b.valoare_port, b.currency) })),
      ...state.cash.map(c => ({ name: c.name, eur: toEUR(c.amount, c.currency) }))
    ].filter(a => a.eur > 0);
    const inc12 = [], exp12 = [];
    for (let m = 1; m <= 12; m++) { inc12.push(state.income[m] || 0); exp12.push(categoryTotalForMonth(m)); }

    const imgs = [];
    if (state.netWorth.length) imgs.push(await chartImage({ type: 'line', data: { labels: state.netWorth.map(p => p.snapshot_date), datasets: [{ label: 'Net worth (EUR)', data: state.netWorth.map(p => Number(p.total_eur)), borderColor: '#3e7bfa', backgroundColor: 'rgba(62,123,250,0.12)', fill: true, tension: 0.3 }] }, options: base }));
    imgs.push(await chartImage({ type: 'bar', data: { labels: MONTHS, datasets: [{ label: `Income ${state.year}`, data: inc12, backgroundColor: '#1fa15a' }, { label: 'Spending', data: exp12, backgroundColor: '#e5484d' }] }, options: base }));
    if (accts.length) imgs.push(await chartImage({ type: 'doughnut', data: { labels: accts.map(a => a.name), datasets: [{ data: accts.map(a => r2(a.eur)), backgroundColor: ['#3e7bfa', '#1fa15a', '#e5484d', '#f0a83c', '#9c6bf2', '#ec5fa3', '#2fb8c9', '#8a8f9c'] }] }, options: { plugins: { legend: { position: 'right', labels: { color: '#333' } } } } }, 560, 300));
    imgs.forEach((url, i) => {
      const id = wb.addImage({ base64: url, extension: 'png' });
      ov.addImage(id, { tl: { col: 0, row: 10 + i * 18 }, ext: { width: 560, height: 250 } });
    });

    // ---------- Data sheets ----------
    const sheet = (name, cols, rows) => {
      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = cols.map(c => ({ header: c[0], key: c[1], width: c[2] || 14, style: c[3] ? { numFmt: c[3] } : {} }));
      ws.addRows(rows);
      const hr = ws.getRow(1);
      hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      hr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3E7BFA' } };
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    };

    sheet('Brokers', [['Broker', 'name', 24], ['Currency', 'ccy', 10], ['Investitie', 'inv', 16, M2], ['Valoare port', 'val', 16, M2], ['Eval (EUR)', 'eur', 16, M2], ['P/L', 'pl', 14, M2], ['Randament %', 'pct', 14, '0.00']],
      state.brokers.map(b => { const pl = Number(b.valoare_port) - Number(b.investitie); return { name: b.name, ccy: b.currency, inv: Number(b.investitie), val: Number(b.valoare_port), eur: r2(toEUR(b.valoare_port, b.currency)), pl: r2(pl), pct: Number(b.investitie) ? r2(pl / Number(b.investitie) * 100) : 0 }; }));
    sheet('Cash', [['Account', 'name', 24], ['Currency', 'ccy', 10], ['Amount', 'amt', 16, M2], ['Eval (EUR)', 'eur', 16, M2]],
      state.cash.map(c => ({ name: c.name, ccy: c.currency, amt: Number(c.amount), eur: r2(toEUR(c.amount, c.currency)) })));
    sheet('Income', [['Year', 'y', 8], ['Month', 'm', 10], ['Income', 'v', 16, M2]],
      (inc || []).map(i => ({ y: i.year, m: MONTHS[i.month - 1], v: Number(i.income) })));
    sheet('Spending', [['Year', 'y', 8], ['Month', 'm', 10], ['Category', 'cat', 22], ['Amount', 'v', 14, M2], ['Note', 'note', 50]],
      (ent || []).filter(e => Number(e.amount) !== 0 || e.note).map(e => ({ y: e.year, m: MONTHS[e.month - 1], cat: catName[e.category_id] || '', v: Number(e.amount), note: e.note || '' })));
    sheet('Net worth', [['Date', 'd', 14], ['Total (EUR)', 'v', 16, M2]],
      state.netWorth.map(s => ({ d: s.snapshot_date, v: r2(s.total_eur) })));
    sheet('Broker history', [['Date', 'd', 14], ['Broker', 'b', 24], ['Currency', 'c', 10], ['Investitie', 'i', 16, M2], ['Valoare port', 'v', 16, M2]],
      state.brokerSnapshots.map(s => ({ d: s.snapshot_date, b: brokerName[s.broker_id] || '', c: s.currency, i: Number(s.investitie), v: Number(s.valoare_port) })));
    sheet('Pension II', [['Date', 'd', 14], ['Net value (RON)', 'n', 18, M2], ['Personal assets (RON)', 'a', 22, M2]],
      (state.pension || []).map(p => ({ d: p.transaction_date, n: Number(p.valoare_neta), a: Number(p.activ_personal) })));
    sheet('Pension III', [['Date', 'd', 14], ['Net value (RON)', 'n', 18, M2], ['Personal assets (RON)', 'a', 22, M2]],
      (state.pension3 || []).map(p => ({ d: p.transaction_date, n: Number(p.valoare_neta), a: Number(p.activ_personal) })));

    // ---------- download ----------
    const buf = await wb.xlsx.writeBuffer();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = `konto-export-${today}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    hint.textContent = 'Done.';
  } catch (err) {
    hint.textContent = 'Export failed: ' + (err.message || err);
  }
  setTimeout(() => hint.textContent = '', 3000);
}

document.getElementById('export-xlsx-btn').addEventListener('click', exportToExcel);

// ---------------- Year navigation ----------------

document.getElementById('year-prev').addEventListener('click', async () => { state.year--; await loadIncome(); await loadCategoriesAndSpending(); renderAll(); });
document.getElementById('year-next').addEventListener('click', async () => { state.year++; await loadIncome(); await loadCategoriesAndSpending(); renderAll(); });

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

// ---------------- Nav ----------------

document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', async () => {
    document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    item.classList.add('active');
    document.getElementById(item.dataset.view).classList.add('active');
    if (item.dataset.view === 'view-summary') renderCharts();
    if (item.dataset.view === 'view-portfolio') { renderBrokerHistoryChart(); renderInvestmentsOverview(); renderPlan(); }
    if (item.dataset.view === 'view-dashboard') { await loadDashboardData(); renderDashboard(); }
    if (item.dataset.view === 'view-pension' || item.dataset.view === 'view-pension3') renderPensionChart();
  });
});

initAuth();

PENSIONS.forEach((cfg) => {
  const btn = document.getElementById(`add-${cfg.key}-btn`);
  if (!btn) { console.error(`Missing button #add-${cfg.key}-btn in index.html`); return; }
  btn.addEventListener('click', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { data, error } = await db.from(cfg.table).insert({ user_id: uid(), transaction_date: today, valoare_neta: 0, activ_personal: 0 }).select().single();
    if (error) { alert('Could not add entry: ' + error.message); return; }
    state[cfg.key].push(data);
    renderPensionFor(cfg);
  });
});

document.getElementById('add-note-account-btn').addEventListener('click', async () => {
  const { data, error } = await db.from('notes_accounts').insert({ user_id: uid(), name: 'New note', currency: 'RON', amount: 0, sort_order: state.noteAccounts.length }).select().single();
  if (!error) { state.noteAccounts.push(data); renderNoteAccounts(); }
});
