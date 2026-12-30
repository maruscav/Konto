import { sb, uid } from './state.js';

// js/vault.js: end-to-end encryption core.
// Load AFTER ui.js and BEFORE plan.js / app.js.
//
// Model
//  - A random 256-bit data key (DK) encrypts every record (AES-GCM).
//  - DK is stored on the server only in wrapped form: once wrapped by a key
//    derived from the user's passphrase (PBKDF2-SHA256), once wrapped by a
//    random recovery key. The server never sees the passphrase, the recovery
//    key or DK.
//  - Each record is one JSON blob in public.encrypted_records. Its slot
//    (user, kind, id) is bound into the ciphertext as additional authenticated
//    data, so blobs cannot be swapped between records without detection.
//  - `db.from(table)` mimics the small part of the Supabase query API that the
//    app uses, so the screens keep working unchanged.
//
// Globals used at call time: sb, uid (app.js).

const VAULT_KDF_ITERATIONS = 600000;
const ENC_TABLE = 'encrypted_records';
const KEYS_TABLE = 'user_keys';

// Tables that held plain-text data before encryption was introduced.
const PLAINTEXT_TABLES = [
  'settings', 'brokers', 'cash_accounts', 'notes_accounts', 'monthly_income',
  'spending_categories', 'spending_entries', 'net_worth_snapshots', 'broker_snapshots',
  'pension_entries', 'pension3_entries',
  'invest_plan_settings', 'invest_plan_entries', 'invest_plan_changes'
];

export const vault = { key: null, row: null, userId: null, unreadable: new Set(), onWarn: (msg) => console.warn(msg) };

const vEnc = new TextEncoder();
const vDec = new TextDecoder();

// ---------------- Encoding helpers ----------------

function vB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function vUnB64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function vBase32(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function vUnBase32(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

// 32 random bytes shown as 13 groups of 4 characters.
function vFormatRecoveryKey(bytes) {
  return vBase32(bytes).match(/.{1,4}/g).join('-');
}

// ---------------- Key handling ----------------

function vRequireKey() {
  if (!vault.key) throw new Error('Encryption is locked.');
}

async function vPassphraseKEK(passphrase, saltBytes, iterations) {
  const base = await crypto.subtle.importKey('raw', vEnc.encode(String(passphrase).normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']
  );
}

function vRecoveryKEK(recoveryBytes) {
  return crypto.subtle.importKey('raw', recoveryBytes, 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
}

async function vWrap(dk, kek) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.wrapKey('raw', dk, kek, { name: 'AES-GCM', iv });
  return { wrapped: vB64(wrapped), iv: vB64(iv) };
}

function vUnwrap(wrappedB64, ivB64, kek, extractable) {
  return crypto.subtle.unwrapKey(
    'raw', vUnB64(wrappedB64), kek, { name: 'AES-GCM', iv: vUnB64(ivB64) },
    { name: 'AES-GCM' }, !!extractable, ['encrypt', 'decrypt']
  );
}

export async function vaultFetchKeyRow() {
  const { data, error } = await sb.from(KEYS_TABLE).select('*').eq('user_id', uid()).maybeSingle();
  if (error) throw new Error(error.message);
  vault.row = data || null;
  vault.userId = uid();
  return vault.row;
}

export function vaultIsUnlocked() { return !!vault.key; }
export function vaultIsMigrated() { return !!(vault.row && vault.row.migrated_at); }

// First-time setup. Returns the recovery key to show to the user once.
export async function vaultCreate(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const recoveryBytes = crypto.getRandomValues(new Uint8Array(32));
  const dk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const passWrap = await vWrap(dk, await vPassphraseKEK(passphrase, salt, VAULT_KDF_ITERATIONS));
  const recWrap = await vWrap(dk, await vRecoveryKEK(recoveryBytes));
  const row = {
    user_id: uid(),
    kdf_iterations: VAULT_KDF_ITERATIONS,
    salt: vB64(salt),
    wrapped_key_pass: passWrap.wrapped, iv_pass: passWrap.iv,
    wrapped_key_recovery: recWrap.wrapped, iv_recovery: recWrap.iv
  };
  const { error } = await sb.from(KEYS_TABLE).insert(row);
  if (error) throw new Error(error.message);
  await vaultFetchKeyRow();
  vault.key = await vUnwrap(passWrap.wrapped, passWrap.iv, await vPassphraseKEK(passphrase, salt, VAULT_KDF_ITERATIONS), false);
  return vFormatRecoveryKey(recoveryBytes);
}

export async function vaultUnlockWithPassphrase(passphrase) {
  await vaultFetchKeyRow();
  const r = vault.row;
  const kek = await vPassphraseKEK(passphrase, vUnB64(r.salt), r.kdf_iterations);
  try {
    vault.key = await vUnwrap(r.wrapped_key_pass, r.iv_pass, kek, false);
  } catch (e) {
    throw new Error('Wrong passphrase.');
  }
}

// Recovery: unwrap with the recovery key, then protect DK with a NEW passphrase.
export async function vaultRecover(recoveryKeyText, newPassphrase) {
  await vaultFetchKeyRow();
  const r = vault.row;
  const recBytes = vUnBase32(recoveryKeyText);
  if (recBytes.length !== 32) throw new Error('That recovery key is not the right length.');
  let dk;
  try {
    dk = await vUnwrap(r.wrapped_key_recovery, r.iv_recovery, await vRecoveryKEK(recBytes), true);
  } catch (e) {
    throw new Error('That recovery key does not match.');
  }
  await vSetPassphrase(dk, newPassphrase);
  await vaultUnlockWithPassphrase(newPassphrase);
}

async function vSetPassphrase(extractableDk, newPassphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const w = await vWrap(extractableDk, await vPassphraseKEK(newPassphrase, salt, VAULT_KDF_ITERATIONS));
  const { error } = await sb.from(KEYS_TABLE).update({
    kdf_iterations: VAULT_KDF_ITERATIONS, salt: vB64(salt),
    wrapped_key_pass: w.wrapped, iv_pass: w.iv, updated_at: new Date().toISOString()
  }).eq('user_id', uid());
  if (error) throw new Error(error.message);
  await vaultFetchKeyRow();
}

async function vExtractableDkFromPassphrase(passphrase) {
  await vaultFetchKeyRow();   // always fresh: another device may have changed the passphrase
  const r = vault.row;
  const kek = await vPassphraseKEK(passphrase, vUnB64(r.salt), r.kdf_iterations);
  try {
    return await vUnwrap(r.wrapped_key_pass, r.iv_pass, kek, true);
  } catch (e) {
    throw new Error('Wrong passphrase.');
  }
}

export async function vaultChangePassphrase(oldPassphrase, newPassphrase) {
  const dk = await vExtractableDkFromPassphrase(oldPassphrase);
  await vSetPassphrase(dk, newPassphrase);
}

// Replaces the recovery key (the old one stops working). Needs the passphrase.
export async function vaultNewRecoveryKey(passphrase) {
  const dk = await vExtractableDkFromPassphrase(passphrase);
  const recBytes = crypto.getRandomValues(new Uint8Array(32));
  const w = await vWrap(dk, await vRecoveryKEK(recBytes));
  const { error } = await sb.from(KEYS_TABLE).update({
    wrapped_key_recovery: w.wrapped, iv_recovery: w.iv, updated_at: new Date().toISOString()
  }).eq('user_id', uid());
  if (error) throw new Error(error.message);
  await vaultFetchKeyRow();
  return vFormatRecoveryKey(recBytes);
}

export async function vaultMarkMigrated() {
  const { error } = await sb.from(KEYS_TABLE).update({ migrated_at: new Date().toISOString() }).eq('user_id', uid());
  if (error) throw new Error(error.message);
  await vaultFetchKeyRow();
}

function vaultLock() { vault.key = null; }

// ---------------- Remember on this device (non-extractable key in IndexedDB) ----------------

function vIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('konto-vault', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function vaultRemember() {
  try {
    const d = await vIdb();
    await new Promise((resolve, reject) => {
      const tx = d.transaction('keys', 'readwrite');
      tx.objectStore('keys').put({ key: vault.key, created_at: vault.row && vault.row.created_at }, vault.userId);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) { return false; }
}

export async function vaultLoadRemembered() {
  try {
    const d = await vIdb();
    const item = await new Promise((resolve, reject) => {
      const req = d.transaction('keys').objectStore('keys').get(vault.userId);
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    if (!item || !item.key) return false;
    if (vault.row && item.created_at !== vault.row.created_at) return false;
    vault.key = item.key;
    return true;
  } catch (e) { return false; }
}

// Forget only the copy stored on this device (the session keeps working).
export async function vaultForgetRemembered() {
  try {
    const d = await vIdb();
    await new Promise((resolve, reject) => {
      const tx = d.transaction('keys', 'readwrite');
      tx.objectStore('keys').clear();
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  } catch (e) { /* nothing stored */ }
}

// Sign-out: drop the key from memory and from this device.
export async function vaultForget() {
  vault.key = null;
  vault.row = null;
  await vaultForgetRemembered();
}

// ---------------- Record encryption ----------------

function vAad(kind, id) { return vEnc.encode(`${uid()}|${kind}|${id}`); }

async function vEncryptRecord(kind, id, obj) {
  vRequireKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: vAad(kind, id) }, vault.key, vEnc.encode(JSON.stringify(obj))
  );
  return { ciphertext: vB64(ct), iv: vB64(iv) };
}

async function vDecryptRecord(kind, row) {
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: vUnB64(row.iv), additionalData: vAad(kind, row.id) }, vault.key, vUnB64(row.ciphertext)
  );
  return JSON.parse(vDec.decode(pt));
}

// Tables where one logical row is identified by its content, not by an id.
// Their record id is derived from that identity so an upsert hits the same slot.
function vNaturalId(kind, row) {
  switch (kind) {
    case 'settings':
    case 'invest_plan_settings': return 'singleton';
    case 'monthly_income': return `${row.year}-${row.month}`;
    case 'spending_entries': return `${row.category_id}|${row.year}|${row.month}`;
    case 'net_worth_snapshots': return String(row.snapshot_date);
    case 'broker_snapshots': return `${row.broker_id}|${row.snapshot_date}`;
    case 'invest_plan_entries': return String(row.month_index);
    default: return null;
  }
}

function vRecordId(kind, row) {
  const natural = vNaturalId(kind, row);
  if (natural !== null) return natural;
  if (row.id === undefined || row.id === null) throw new Error(`Row in ${kind} has no id.`);
  return String(row.id);
}

async function vFetchRecords(kind, id) {
  vRequireKey();
  const raw = [];
  if (id !== undefined && id !== null) {
    const { data, error } = await sb.from(ENC_TABLE).select('id,ciphertext,iv')
      .eq('user_id', uid()).eq('kind', kind).eq('id', String(id));
    if (error) throw new Error(error.message);
    raw.push(...(data || []));
  } else {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from(ENC_TABLE).select('id,ciphertext,iv')
        .eq('user_id', uid()).eq('kind', kind).order('id').range(from, from + 999);
      if (error) throw new Error(error.message);
      raw.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
  }
  const out = [];
  let failed = 0;
  for (const r of raw) {
    try { out.push(await vDecryptRecord(kind, r)); } catch (e) { failed++; }
  }
  if (failed) {
    vault.unreadable.add(kind);
    vault.onWarn(`${failed} ${kind} record${failed === 1 ? '' : 's'} could not be decrypted and are hidden. Check that you are using the right passphrase.`);
    if (id !== undefined && id !== null) throw new Error('A record exists but could not be decrypted.');
  }
  return out;
}

async function vWriteRecords(kind, objs) {
  vRequireKey();
  const now = new Date().toISOString();
  const rows = [];
  for (const obj of objs) {
    const id = vRecordId(kind, obj);
    const e = await vEncryptRecord(kind, id, obj);
    rows.push({ user_id: uid(), kind, id, ciphertext: e.ciphertext, iv: e.iv, updated_at: now });
  }
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await sb.from(ENC_TABLE).upsert(rows.slice(i, i + 200), { onConflict: 'user_id,kind,id' });
    if (error) throw new Error(error.message);
  }
}

async function vDeleteRecords(kind, ids) {
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await sb.from(ENC_TABLE).delete()
      .eq('user_id', uid()).eq('kind', kind).in('id', ids.slice(i, i + 200).map(String));
    if (error) throw new Error(error.message);
  }
}

// ---------------- db: a small drop-in for sb.from(table) ----------------

function vCompare(a, b) {
  const an = a === null || a === undefined, bn = b === null || b === undefined;
  if (an || bn) return an && bn ? 0 : an ? 1 : -1;       // nulls last when ascending
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return a < b ? -1 : a > b ? 1 : 0;
}

class VaultQuery {
  constructor(kind) {
    this.kind = kind; this.op = 'select';
    this.filters = []; this.orders = []; this.max = null;
    this.idEq = null; this.payload = null; this.opts = {};
    this.returning = false; this.mode = 'many';
  }
  select() { if (this.op !== 'select') this.returning = true; return this; }
  insert(p) { this.op = 'insert'; this.payload = p; return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  upsert(p, opts) { this.op = 'upsert'; this.payload = p; this.opts = opts || {}; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col, val) {
    if (col === 'id') this.idEq = val;
    this.filters.push((r) => String(r[col]) === String(val));
    return this;
  }
  in(col, vals) {
    const set = vals.map(String);
    this.filters.push((r) => set.includes(String(r[col])));
    return this;
  }
  order(col, o) { this.orders.push({ col, asc: !(o && o.ascending === false) }); return this; }
  limit(n) { this.max = n; return this; }
  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }

  throwOnError() { this.strict = true; return this; }
  then(resolve, reject) {
    return this._run().then((res) => {
      if (res.error && this.strict) throw new Error(res.error.message);
      if (res.error && this.op !== 'select') vault.onWarn(`Could not save (${res.error.message}). Reload to see what is stored.`);
      return res;
    }).then(resolve, reject);
  }

  _matching(rows) { return rows.filter((r) => this.filters.every((f) => f(r))); }

  _shape(rows) {
    if (this.mode === 'single') {
      return rows.length === 1 ? { data: rows[0], error: null }
        : { data: null, error: { message: `Expected 1 row, got ${rows.length}` } };
    }
    if (this.mode === 'maybe') {
      return rows.length <= 1 ? { data: rows[0] || null, error: null }
        : { data: null, error: { message: 'More than one row returned' } };
    }
    return { data: rows, error: null };
  }

  async _load() {
    return this._matching(await vFetchRecords(this.kind, this.idEq));
  }

  async _run() {
    try {
      const kind = this.kind;
      if (this.op === 'select') {
        let rows = await this._load();
        for (let i = this.orders.length - 1; i >= 0; i--) {
          const { col, asc } = this.orders[i];
          rows.sort((a, b) => (asc ? 1 : -1) * vCompare(a[col], b[col]));
        }
        if (this.max !== null) rows = rows.slice(0, this.max);
        return this._shape(rows);
      }
      const now = new Date().toISOString();
      if (this.op === 'insert' || this.op === 'upsert') {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload];
        const written = [];
        for (const p of list) {
          let id = vNaturalId(this.kind, p);
          if (id === null) id = p.id !== undefined && p.id !== null ? String(p.id) : crypto.randomUUID();
          let base = null;
          if (this.op === 'upsert') {
            const existing = await vFetchRecords(kind, id);
            base = existing[0] || null;
          }
          const row = base
            ? { ...base, ...p }
            : { created_at: now, updated_at: now, ...p, user_id: p.user_id || uid() };
          // keep the id the row already had; new rows use the record id
          row.id = base && base.id !== undefined && base.id !== null ? base.id : id;
          written.push(row);
        }
        await vWriteRecords(kind, written);
        return this.returning ? this._shape(written) : { data: null, error: null };
      }
      if (this.op === 'update') {
        const rows = await this._load();
        const merged = rows.map((r) => ({ ...r, ...this.payload }));
        if (merged.length) await vWriteRecords(kind, merged);
        return this.returning ? this._shape(merged) : { data: null, error: null };
      }
      if (this.op === 'delete') {
        const rows = await this._load();
        if (rows.length) await vDeleteRecords(kind, rows.map((r) => vRecordId(kind, r)));
        return { data: null, error: null };
      }
      return { data: null, error: { message: 'Unsupported operation' } };
    } catch (e) {
      return { data: null, error: { message: e.message || String(e) } };
    }
  }
}

export const db = { from: (kind) => new VaultQuery(kind) };

// ---------------- Migration from the old plain-text tables ----------------

function vIsMissingTable(error) {
  const m = `${error.code || ''} ${error.message || ''}`;
  return /42P01|PGRST205|does not exist|Could not find the table/i.test(m);
}

async function vReadPlainTable(table) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    let q = await sb.from(table).select('*').eq('user_id', uid()).order('id').range(from, from + 999);
    if (q.error && !vIsMissingTable(q.error)) {
      q = await sb.from(table).select('*').eq('user_id', uid()).range(from, from + 999);   // table without an id column
    }
    if (q.error) {
      if (vIsMissingTable(q.error)) return { rows: [], missing: true };
      throw new Error(`${table}: ${q.error.message}`);
    }
    rows.push(...(q.data || []));
    if (!q.data || q.data.length < 1000) break;
  }
  return { rows, missing: false };
}

// Counts rows in each old table without changing anything.
export async function vaultScanPlaintext() {
  const counts = {};
  let total = 0;
  for (const t of PLAINTEXT_TABLES) {
    const { rows } = await vReadPlainTable(t);
    counts[t] = rows.length;
    total += rows.length;
  }
  return { counts, total };
}

function vStable(v) {
  if (Array.isArray(v)) return '[' + v.map(vStable).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + vStable(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

// Copies every old row into the encrypted store. Idempotent: running it again
// overwrites the same slots with the same content. The old tables are not touched.
export async function vaultMigrate(onProgress) {
  vRequireKey();
  let done = 0;
  for (const t of PLAINTEXT_TABLES) {
    const { rows } = await vReadPlainTable(t);
    if (rows.length) await vWriteRecords(t, rows);
    done++;
    if (onProgress) onProgress(t, rows.length, done, PLAINTEXT_TABLES.length);
  }
}

// Reads everything back from the encrypted store and compares it with the old
// tables, row by row. ok === true only if every row matches exactly.
export async function vaultVerify() {
  vRequireKey();
  const problems = [];
  let checked = 0;
  for (const t of PLAINTEXT_TABLES) {
    const { rows } = await vReadPlainTable(t);
    const stored = await vFetchRecords(t);
    const byId = new Map(stored.map((r) => [vRecordId(t, r), vStable(r)]));
    for (const row of rows) {
      checked++;
      const id = vRecordId(t, row);
      if (!byId.has(id)) problems.push(`${t}: row ${id} is missing`);
      else if (byId.get(id) !== vStable(row)) problems.push(`${t}: row ${id} differs`);
    }
  }
  return { ok: problems.length === 0, checked, problems };
}

// Deletes the old plain-text rows of this user. Re-verifies first and refuses
// if anything differs.
export async function vaultRemovePlaintext() {
  const v = await vaultVerify();
  if (!v.ok) throw new Error('Verification failed, nothing was deleted: ' + v.problems.slice(0, 3).join('; '));
  for (const t of PLAINTEXT_TABLES) {
    const { error } = await sb.from(t).delete().eq('user_id', uid());
    if (error && !vIsMissingTable(error)) throw new Error(`${t}: ${error.message}`);
  }
  return v.checked;
}

// Removes every encrypted record and the key row (used when deleting the account).
export async function vaultDestroyRemote() {
  await sb.from(ENC_TABLE).delete().eq('user_id', uid());
  await sb.from(KEYS_TABLE).delete().eq('user_id', uid());
}
