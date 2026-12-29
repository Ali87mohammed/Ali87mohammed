const C = require('./constants');

const money = (n) => 'K' + Number(n).toLocaleString('en-GB');
const dateFmt = (d) => d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

function salaryText(j) {
  if (!j.salary_min && !j.salary_max) return 'Salary not shown';
  if (j.salary_min && j.salary_max && j.salary_min !== j.salary_max) return `${money(j.salary_min)} to ${money(j.salary_max)} / month`;
  return `${money(j.salary_max || j.salary_min)} / month`;
}
function agoText(d) {
  const n = Math.floor((Date.now() - new Date(d).getTime()) / 864e5);
  return n <= 0 ? 'Posted today' : n === 1 ? 'Posted yesterday' : `Posted ${n} days ago`;
}
function closingText(closesOn) {
  const end = new Date(closesOn); end.setHours(23, 59, 59, 999);
  const n = Math.ceil((end - Date.now()) / 864e5);
  return n <= 1 ? 'Closes today' : `Closes in ${n} days`;
}
const isFeatured = (d) => !!d && new Date(d) > new Date();

// A real calendar date written YYYY-MM-DD (2026-02-31 is refused). Anything that is not a single text value is refused too.
function isRealDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
// A whole number inside a range, or the fallback. Never NaN, never larger than the database column holds.
function int(v, min, max, fallback = null) {
  const n = parseInt(Array.isArray(v) ? v[0] : v, 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

// Zambian numbers: accepts 0971234567, +260 97 123 4567, 260971234567 and returns 260971234567.
function normalizePhone(raw) {
  let d = String(raw || '').replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '260' + d.slice(1);
  if (/^\d{9}$/.test(d)) d = '260' + d;
  return /^260\d{9}$/.test(d) ? d : null;
}
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim());
const phoneShow = (d) => d && d.length === 12 ? `+${d.slice(0, 3)} ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : d || '';

const lines = (t) => String(t || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const clip = (s, n) => String(s || '').trim().slice(0, n);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

function payRef() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let r = 'NT-';
  for (let i = 0; i < 6; i++) r += a[Math.floor(Math.random() * a.length)];
  return r;
}

function safeUrl(u) {
  const s = String(u || '').trim();
  return /^https?:\/\/[^\s]+$/i.test(s) ? s.slice(0, 300) : '';
}

// Words for a candidate pack payment, e.g. "5 candidate unlocks" or "15 candidate unlocks in Education".
const packText = (p) => { const k = C.CANDIDATE_PACKS[p.pack]; return k ? `${k.credits} candidate unlocks${k.oneProfession ? ' in ' + (p.category_name || 'one profession') : ''}, 30 days` : 'Candidate pack'; };

module.exports = { packText, money, dateFmt, salaryText, agoText, closingText, isFeatured, normalizePhone, isRealDate, int, isEmail, phoneShow, lines, clip, oneOf, initials, payRef, safeUrl, C };
