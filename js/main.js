import { vaultForgetRemembered } from './core/vault.js';
import { vault } from './core/vault.js';
import { renderCharts } from './core/charts.js';
import { loadAll, loadCategoriesAndSpending, loadDashboardData, loadIncome, renderAll } from './core/data.js';
import { sb, session, setSession, state } from './core/state.js';
import { vaultForget } from './core/vault.js';
import { renderBrokerHistoryChart, renderInvestmentsOverview } from './views/investments.js';
import { renderDashboard } from './views/overview.js';
import { renderPensionChart } from './views/pension.js';
import { renderPlan } from './views/plan.js';
import { vHide, vaultGate } from './views/vault.js';
import './core/ui.js';
import './views/spending.js';
import './core/format.js';
import './views/cashflow.js';
import './views/settings.js';

// ---------------- Auth ----------------

async function initAuth() {
  // Supabase repeats auth events (token refresh, tab focus). Only react when the user changes.
  let shownUser = null;
  const applySession = (s) => {
    setSession(s);
    if (s) {
      if (shownUser === s.user.id) return;
      shownUser = s.user.id;
      document.getElementById('auth-screen').style.display = 'none';
      setTimeout(proceedAfterAuth);   // outside the auth callback, which must not wait on Supabase
    } else {
      shownUser = null;
      vaultForget(); vHide();
      document.getElementById('auth-screen').style.display = 'flex';
      document.getElementById('app-shell').style.display = 'none';
    }
  };
  const { data } = await sb.auth.getSession();
  sb.auth.onAuthStateChange((_event, s) => applySession(s));
  if (data.session) applySession(data.session);

  document.getElementById('google-signin-btn').addEventListener('click', async () => {
    const msg = document.getElementById('auth-msg');
    msg.textContent = "Redirecting to Google...";
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + window.location.pathname }
    });
    if (error) msg.textContent = error.message;
  });

  // Lock: forget the key on this device and reload, so the passphrase is needed again.
  document.getElementById('lock-now-btn').addEventListener('click', async () => {
    await vaultForgetRemembered();
    window.location.reload();
  });

  document.getElementById('sign-out-btn').addEventListener('click', async () => {
    await sb.auth.signOut();
  });

}

let enterAppPromise = null;

// Signed in: ask for the encryption passphrase if needed, then open the app.
function enterApp() {
  if (enterAppPromise) return enterAppPromise;
  enterAppPromise = (async () => {
    try {
      await vaultGate();
      document.getElementById('app-shell').style.display = 'flex';
      await loadAll();
    } finally { enterAppPromise = null; }
  })();
  return enterAppPromise;
}

async function proceedAfterAuth() {
  await enterApp();
}

// ---------------- Year navigation ----------------

document.getElementById('year-prev').addEventListener('click', async () => { const before = state.year; state.year--; try { await loadIncome(); await loadCategoriesAndSpending(); renderAll(); } catch (e) { state.year = before; vault.onWarn('Could not load that year. Reload the page.'); } });

document.getElementById('year-next').addEventListener('click', async () => { const before = state.year; state.year++; try { await loadIncome(); await loadCategoriesAndSpending(); renderAll(); } catch (e) { state.year = before; vault.onWarn('Could not load that year. Reload the page.'); } });

// ---------------- Nav ----------------

document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', async () => {
    document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    item.classList.add('active');
    document.getElementById(item.dataset.view).classList.add('active');
    if (item.dataset.view === 'view-summary') renderCharts();
    if (item.dataset.view === 'view-portfolio') { renderBrokerHistoryChart(); renderInvestmentsOverview(); renderPlan(); }
    if (item.dataset.view === 'view-dashboard') { try { await loadDashboardData(); renderDashboard(); } catch (e) { vault.onWarn('Could not refresh the overview.'); } }
    if (item.dataset.view === 'view-pension') renderPensionChart();
  });
});

initAuth();
