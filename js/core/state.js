export const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

export let session = null;

export let state = {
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
  pension: [],
  pension3: [],
  heroRange: 'ALL'
};

export const PENSIONS = [
  { key: 'pension',  table: 'pension_entries' },
  { key: 'pension3', table: 'pension3_entries' }
];

export const uid = () => session?.user?.id;

export function setSession(s) { session = s; }

// Today's date on this device (toISOString would give the UTC date).
export function localIso(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
