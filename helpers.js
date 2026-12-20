// Small pure helpers shared by App.js and notifications.js

export const REPEATS = [
  { key: 'none', label: 'Never' },
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'monthly', label: 'Monthly' },
];

export const norm = (s) => String(s || '').trim().toLowerCase();

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function randomCode(len = 20) {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

// Start (ms) of the current day / week (Sunday) / month.
export function periodStart(repeat) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (repeat === 'weekly') d.setDate(d.getDate() - d.getDay());
  if (repeat === 'monthly') d.setDate(1);
  return d.getTime();
}

// A repeating task counts as done only if it was ticked in the current period.
export function isDoneNow(t) {
  if (!t.done) return false;
  const r = t.repeat || 'none';
  if (r === 'none') return true;
  return (t.doneAt || 0) >= periodStart(r);
}

export function itemDone(t, it) {
  if (!it.done) return false;
  const r = t.repeat || 'none';
  if (r === 'none') return true;
  return (it.doneAt || 0) >= periodStart(r);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmt(ts) {
  const d = new Date(ts);
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${h}:${m} ${ap}`;
}

// Firestore writes wait for the server. Do not block the UI forever when offline.
export const withTimeout = (p, ms = 6000) =>
  Promise.race([p, new Promise((resolve) => setTimeout(() => resolve('timeout'), ms))]);
