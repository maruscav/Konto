import { localIso } from '../core/state.js';
import { sb, session, uid } from '../core/state.js';
import { vault, vaultChangePassphrase, vaultCreate, vaultFetchKeyRow, vaultForgetRemembered, vaultIsMigrated, vaultIsUnlocked, vaultLoadRemembered, vaultMarkMigrated, vaultMigrate, vaultNewRecoveryKey, vaultRecover, vaultRemember, vaultRemovePlaintext, vaultScanPlaintext, vaultUnlockWithPassphrase, vaultVerify } from '../core/vault.js';

// js/vault-ui.js: screens for encryption (setup, recovery key, unlock, recover,
// migration) and the Settings card. Load AFTER vault.js, BEFORE plan.js / app.js.
// app.js calls vaultGate() before it shows any data.

const VAULT_PASS_MIN = 12;
const vById = (id) => document.getElementById(id);

function vShow(html) {
  vById('vault-body').innerHTML = html;
  vById('vault-screen').style.display = 'flex';
}
export function vHide() { vById('vault-screen').style.display = 'none'; }

function vMsg(text, bad) {
  const m = vById('v-msg');
  if (!m) return;
  m.textContent = text || '';
  m.className = 'vault-hint' + (bad ? ' bad' : '');
}

function vBusy(btnId, busy, label) {
  const b = vById(btnId);
  if (!b) return;
  b.disabled = !!busy;
  if (label) b.textContent = label;
}

async function vCopy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); btn.textContent = 'Copied'; } catch (e2) { btn.textContent = 'Select and copy manually'; }
    ta.remove();
  }
}

function vDownload(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function vRecoveryFileText(key) {
  const email = (typeof session !== 'undefined' && session && session.user && session.user.email) || '';
  return `Konto recovery key\nAccount: ${email}\nCreated: ${localIso()}\n\n${key}\n\n` +
    'This key restores access to your data if you forget your passphrase.\n' +
    'Keep it somewhere private and safe. It cannot be reset or recovered by anyone else.\n';
}

// A banner for records that could not be decrypted, so missing data is never silent.
function vShowWarning(message) {
  let bar = vById('vault-warning');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'vault-warning';
    bar.className = 'vault-warning';
    bar.setAttribute('role', 'alert');
    document.body.appendChild(bar);
  }
  bar.innerHTML = '<span></span><button type="button" aria-label="Dismiss">Dismiss</button>';
  bar.firstChild.textContent = message;
  bar.lastChild.addEventListener('click', () => bar.remove());
}
vault.onWarn = vShowWarning;

// ---------------- Steps ----------------

function stepRecovery(recoveryKey, offerRemember) {
  return new Promise((resolve) => {
    vShow(`
      <h2 class="vault-title">Save your recovery key</h2>
      <p class="vault-text">If you forget your passphrase, this key is the only way back to your data. Nobody else can reset it. Store it in a password manager or print it.</p>
      <div class="vault-key mono" id="v-key"></div>
      <div class="vault-row">
        <button type="button" class="vault-btn secondary" id="v-copy">Copy</button>
        <button type="button" class="vault-btn secondary" id="v-download">Download</button>
      </div>
      <label class="vault-check"><input type="checkbox" id="v-saved"> I saved my recovery key somewhere safe</label>
      ${offerRemember ? '<label class="vault-check"><input type="checkbox" id="v-remember" checked> Keep this device unlocked</label>' : ''}
      <button type="button" class="vault-btn" id="v-continue" disabled>Continue</button>`);
    vById('v-key').textContent = recoveryKey;
    vById('v-copy').addEventListener('click', (e) => vCopy(recoveryKey, e.target));
    vById('v-download').addEventListener('click', () => vDownload('konto-recovery-key.txt', vRecoveryFileText(recoveryKey)));
    vById('v-saved').addEventListener('change', (e) => { vById('v-continue').disabled = !e.target.checked; });
    vById('v-continue').addEventListener('click', async () => {
      const rem = vById('v-remember');
      if (rem && rem.checked) await vaultRemember();
      resolve();
    });
  });
}

function stepSetup() {
  return new Promise((resolve) => {
    vShow(`
      <h2 class="vault-title">Protect your numbers</h2>
      <p class="vault-text">Choose a passphrase. Your data is encrypted in this browser before it is saved, so nobody else can read it, including whoever runs the server. If you lose both the passphrase and the recovery key, the data cannot be recovered.</p>
      <form id="v-form">
        <label for="v-pass">Passphrase (at least ${VAULT_PASS_MIN} characters)</label>
        <input type="password" id="v-pass" class="vault-input" autocomplete="new-password" required>
        <label for="v-pass2">Repeat passphrase</label>
        <input type="password" id="v-pass2" class="vault-input" autocomplete="new-password" required>
        <p class="vault-hint">Four or five unrelated words work well and are easy to remember.</p>
        <p id="v-msg" class="vault-hint" role="status"></p>
        <button type="submit" class="vault-btn" id="v-go">Create encryption</button>
      </form>
      <button type="button" class="vault-link" id="v-signout">Sign out</button>`);
    vById('v-signout').addEventListener('click', () => sb.auth.signOut());
    vById('v-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const p1 = vById('v-pass').value, p2 = vById('v-pass2').value;
      if (p1.length < VAULT_PASS_MIN) { vMsg(`Use at least ${VAULT_PASS_MIN} characters.`, true); return; }
      if (p1 !== p2) { vMsg('The two passphrases do not match.', true); return; }
      vBusy('v-go', true, 'Creating keys...');
      vMsg('This takes a second or two.');
      try {
        const recovery = await vaultCreate(p1);
        await stepRecovery(recovery, true);
        resolve();
      } catch (err) {
        vBusy('v-go', false, 'Create encryption');
        vMsg(err.message, true);
      }
    });
  });
}

function stepRecover() {
  return new Promise((resolve) => {
    vShow(`
      <h2 class="vault-title">Use your recovery key</h2>
      <p class="vault-text">Enter the recovery key and choose a new passphrase. Your data stays as it is.</p>
      <form id="v-form">
        <label for="v-rec">Recovery key</label>
        <textarea id="v-rec" class="vault-input mono" rows="3" autocomplete="off" spellcheck="false" required></textarea>
        <label for="v-pass">New passphrase (at least ${VAULT_PASS_MIN} characters)</label>
        <input type="password" id="v-pass" class="vault-input" autocomplete="new-password" required>
        <label for="v-pass2">Repeat new passphrase</label>
        <input type="password" id="v-pass2" class="vault-input" autocomplete="new-password" required>
        <p id="v-msg" class="vault-hint" role="status"></p>
        <button type="submit" class="vault-btn" id="v-go">Restore access</button>
      </form>
      <button type="button" class="vault-link" id="v-back">Back</button>`);
    vById('v-back').addEventListener('click', () => stepUnlock().then(resolve));
    vById('v-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const p1 = vById('v-pass').value, p2 = vById('v-pass2').value;
      if (p1.length < VAULT_PASS_MIN) { vMsg(`Use at least ${VAULT_PASS_MIN} characters.`, true); return; }
      if (p1 !== p2) { vMsg('The two passphrases do not match.', true); return; }
      vBusy('v-go', true, 'Working...');
      try {
        await vaultRecover(vById('v-rec').value, p1);
        resolve();
      } catch (err) {
        vBusy('v-go', false, 'Restore access');
        vMsg(err.message, true);
      }
    });
  });
}

function stepUnlock() {
  return new Promise((resolve) => {
    vShow(`
      <h2 class="vault-title">Unlock your data</h2>
      <p class="vault-text">Enter your passphrase to decrypt your numbers on this device.</p>
      <form id="v-form">
        <label for="v-pass">Passphrase</label>
        <input type="password" id="v-pass" class="vault-input" autocomplete="current-password" required>
        <label class="vault-check"><input type="checkbox" id="v-remember"> Remember on this device</label>
        <p id="v-msg" class="vault-hint" role="status"></p>
        <button type="submit" class="vault-btn" id="v-go">Unlock</button>
      </form>
      <button type="button" class="vault-link" id="v-forgot">Forgot passphrase? Use recovery key</button>
      <button type="button" class="vault-link" id="v-signout">Sign out</button>`);
    vById('v-signout').addEventListener('click', () => sb.auth.signOut());
    vById('v-forgot').addEventListener('click', () => stepRecover().then(resolve));
    vById('v-pass').focus();
    vById('v-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      vBusy('v-go', true, 'Unlocking...');
      try {
        await vaultUnlockWithPassphrase(vById('v-pass').value);
        if (vById('v-remember').checked) await vaultRemember();
        resolve();
      } catch (err) {
        vBusy('v-go', false, 'Unlock');
        vMsg(err.message, true);
      }
    });
  });
}

function vRetryScreen(title, text, onRetry) {
  return new Promise((resolve) => {
    vShow(`
      <h2 class="vault-title"></h2>
      <p class="vault-text bad" id="v-text"></p>
      <button type="button" class="vault-btn" id="v-retry">Try again</button>
      <button type="button" class="vault-link" id="v-signout">Sign out</button>`);
    document.querySelector('.vault-title').textContent = title;
    vById('v-text').textContent = text;
    vById('v-signout').addEventListener('click', () => sb.auth.signOut());
    vById('v-retry').addEventListener('click', () => onRetry().then(resolve));
  });
}

async function stepMigrate() {
  vShow('<h2 class="vault-title">Checking your data</h2><p class="vault-text">Looking for existing data...</p>');
  let scan;
  try {
    scan = await vaultScanPlaintext();
  } catch (err) {
    return vRetryScreen('Could not check your data', err.message, stepMigrate);
  }
  if (scan.total === 0) { await vaultMarkMigrated(); return; }

  const list = Object.entries(scan.counts).filter(([, n]) => n > 0)
    .map(([t, n]) => `<li><span>${t.replace(/_/g, ' ')}</span><span class="mono">${n}</span></li>`).join('');
  await new Promise((resolve) => {
    vShow(`
      <h2 class="vault-title">Encrypt your existing data</h2>
      <p class="vault-text">${scan.total} records are stored without encryption. They will be copied into the encrypted store and checked row by row. Your original rows stay untouched until you remove them yourself in Settings.</p>
      <ul class="vault-list">${list}</ul>
      <p id="v-msg" class="vault-hint" role="status"></p>
      <button type="button" class="vault-btn" id="v-go">Encrypt my data</button>`);
    vById('v-go').addEventListener('click', async () => {
      vBusy('v-go', true, 'Encrypting...');
      try {
        await vaultMigrate((t, n, i, total) => vMsg(`Copied ${t.replace(/_/g, ' ')} (${i} of ${total})`));
        vMsg('Checking every row...');
        const v = await vaultVerify();
        if (!v.ok) throw new Error('Check failed, nothing was changed: ' + v.problems.slice(0, 3).join('; '));
        await vaultMarkMigrated();
        vShow(`
          <h2 class="vault-title">Your data is encrypted</h2>
          <p class="vault-text">${v.checked} records were copied and verified. The original unencrypted rows are still in your database. When you are happy with everything, remove them in Settings, Encryption.</p>
          <button type="button" class="vault-btn" id="v-continue">Open Konto</button>`);
        vById('v-continue').addEventListener('click', resolve);
      } catch (err) {
        vBusy('v-go', false, 'Try again');
        vMsg(err.message, true);
      }
    });
  });
}

// Called by app.js before any data is loaded. Resolves when data can be read.
export async function vaultGate() {
  if (vaultIsUnlocked() && vault.userId === uid() && vaultIsMigrated()) return true;
  vShow('<h2 class="vault-title">Opening your data</h2><p class="vault-text">One moment...</p>');
  try {
    await vaultFetchKeyRow();
  } catch (err) {
    await vRetryScreen('Encryption is not set up on the server',
      'Run setup_encryption.sql once in the Supabase SQL editor, then try again. (' + err.message + ')', vaultGate);
    return true;
  }
  if (!vault.row) {
    await stepSetup();
  } else if (!vaultIsUnlocked()) {
    if (!(await vaultLoadRemembered())) await stepUnlock();
  }
  if (!vaultIsMigrated()) await stepMigrate();
  vHide();
  return true;
}

// ---------------- Settings card ----------------

function renderVaultSettings() {
  const body = vById('vault-settings-body');
  if (!body) return;
  body.innerHTML = `
    <p class="vault-settings-text">Your data is encrypted in this browser before it is saved. The passphrase and recovery key never leave your devices.</p>
    <div class="vault-settings-actions">
      <button type="button" class="add-row-btn" data-act="pass">Change passphrase</button>
      <button type="button" class="add-row-btn" data-act="recovery">New recovery key</button>
      <button type="button" class="add-row-btn" data-act="forget">Forget this device</button>
      <button type="button" class="add-row-btn" data-act="plain">Check for unencrypted copy</button>
    </div>
    <div id="vault-settings-panel"></div>`;
  body.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => vaultSettingsAction(b.dataset.act)));
}

function vPanel(html) { vById('vault-settings-panel').innerHTML = html; }
function vPanelMsg(text, bad) {
  const m = vById('vs-msg');
  if (m) { m.textContent = text || ''; m.className = 'vault-settings-msg' + (bad ? ' bad' : ''); }
}

async function vaultSettingsAction(act) {
  if (act === 'forget') {
    await vaultForgetRemembered();
    vPanel('<p id="vs-msg" class="vault-settings-msg"></p>');
    vPanelMsg('This device will ask for the passphrase next time.');
    return;
  }
  if (act === 'pass') {
    vPanel(`<form id="vs-form" class="vault-settings-form">
      <label for="vs-old">Current passphrase</label><input type="password" id="vs-old" class="vault-input" autocomplete="current-password" required>
      <label for="vs-new">New passphrase (at least ${VAULT_PASS_MIN} characters)</label><input type="password" id="vs-new" class="vault-input" autocomplete="new-password" required>
      <label for="vs-new2">Repeat new passphrase</label><input type="password" id="vs-new2" class="vault-input" autocomplete="new-password" required>
      <p id="vs-msg" class="vault-settings-msg" role="status"></p>
      <button type="submit" class="save-btn">Change passphrase</button></form>`);
    vById('vs-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const n1 = vById('vs-new').value;
      if (n1.length < VAULT_PASS_MIN) { vPanelMsg(`Use at least ${VAULT_PASS_MIN} characters.`, true); return; }
      if (n1 !== vById('vs-new2').value) { vPanelMsg('The two new passphrases do not match.', true); return; }
      vPanelMsg('Working...');
      try {
        await vaultChangePassphrase(vById('vs-old').value, n1);
        vPanel('<p id="vs-msg" class="vault-settings-msg"></p>');
        vPanelMsg('Passphrase changed. Other devices will ask for the new one.');
      } catch (err) { vPanelMsg(err.message, true); }
    });
    return;
  }
  if (act === 'recovery') {
    vPanel(`<form id="vs-form" class="vault-settings-form">
      <p class="vault-settings-text">This replaces your recovery key. The old one stops working.</p>
      <label for="vs-old">Passphrase</label><input type="password" id="vs-old" class="vault-input" autocomplete="current-password" required>
      <p id="vs-msg" class="vault-settings-msg" role="status"></p>
      <button type="submit" class="save-btn">Create new recovery key</button></form>`);
    vById('vs-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      vPanelMsg('Working...');
      try {
        const key = await vaultNewRecoveryKey(vById('vs-old').value);
        vPanel(`<p class="vault-settings-text">Save this key now. It is shown only once.</p>
          <div class="vault-key mono" id="vs-key"></div>
          <div class="vault-settings-actions">
            <button type="button" class="add-row-btn" id="vs-copy">Copy</button>
            <button type="button" class="add-row-btn" id="vs-download">Download</button>
          </div><p id="vs-msg" class="vault-settings-msg"></p>`);
        vById('vs-key').textContent = key;
        vById('vs-copy').addEventListener('click', (ev) => vCopy(key, ev.target));
        vById('vs-download').addEventListener('click', () => vDownload('konto-recovery-key.txt', vRecoveryFileText(key)));
      } catch (err) { vPanelMsg(err.message, true); }
    });
    return;
  }
  if (act === 'plain') {
    vPanel('<p id="vs-msg" class="vault-settings-msg">Checking...</p>');
    try {
      const scan = await vaultScanPlaintext();
      if (scan.total === 0) { vPanelMsg('No unencrypted copy was found. Nothing is stored in plain text.'); return; }
      vPanel(`<form id="vs-form" class="vault-settings-form">
        <p class="vault-settings-text">${scan.total} unencrypted rows are still in your database. Removing them first re-checks that the encrypted copy matches exactly, and stops if anything differs. This cannot be undone.</p>
        <label for="vs-confirm">Type DELETE to confirm</label><input type="text" id="vs-confirm" class="vault-input" autocomplete="off">
        <p id="vs-msg" class="vault-settings-msg" role="status"></p>
        <button type="submit" class="save-btn danger">Remove unencrypted copy</button></form>`);
      vById('vs-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (vById('vs-confirm').value.trim() !== 'DELETE') { vPanelMsg('Type DELETE to confirm.', true); return; }
        vPanelMsg('Verifying, then removing...');
        try {
          const n = await vaultRemovePlaintext();
          vPanel('<p id="vs-msg" class="vault-settings-msg"></p>');
          vPanelMsg(`Done. ${n} unencrypted rows removed. Your encrypted data is untouched.`);
        } catch (err) { vPanelMsg(err.message, true); }
      });
    } catch (err) { vPanelMsg(err.message, true); }
  }
}

renderVaultSettings();
