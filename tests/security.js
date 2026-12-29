// Security and robustness checks against a running site. Needs DATABASE_URL (to look at what is stored) and the admin login.
//   BASE=http://localhost:3000 ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run smoke:security
//   1) start the site (npm start)   2) in another window:  BASE=http://localhost:3000 ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=... npm run smoke
// It creates test accounts with made-up emails. Use a test database, not your live one.
const BASE = process.env.BASE || 'http://localhost:3000';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL, ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
let passed = 0, failed = 0;
const check = (ok, name) => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

class Browser {
  constructor() { this.jar = {}; this.csrf = ''; }
  async req(method, path, { form, multipart, follow = true, headers: extra = {} } = {}) {
    const headers = { ...extra, cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    if (multipart) body = multipart;
    let res = await fetch(BASE + path, { method, headers, body, redirect: 'manual' });
    this.keep(res);
    if (follow && [301, 302, 303].includes(res.status)) res = await this.req('GET', new URL(res.headers.get('location'), BASE).pathname + new URL(res.headers.get('location'), BASE).search);
    return res;
  }
  keep(res) { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); } }
  async get(path) { const r = await this.req('GET', path); const t = await r.text(); const m = t.match(/name="_csrf" value="([a-f0-9]+)"/); if (m) this.csrf = m[1]; return { status: r.status, text: t, res: r }; }
  async post(path, form, follow = true) { await this.ensureCsrf(); const pairs = []; for (const [k, v] of Object.entries({ ...form, _csrf: this.csrf })) (Array.isArray(v) ? v : [v]).forEach((x) => pairs.push([k, x])); const r = await this.req('POST', path, { form: pairs, follow }); const t = await r.text(); const m = t.match(/name="_csrf" value="([a-f0-9]+)"/); if (m) this.csrf = m[1]; return { status: r.status, text: t, res: r }; }
  async ensureCsrf() { if (!this.csrf) await this.get('/login'); }
}



const crypto = require('crypto');
const { Pool } = require('pg');
require('dotenv').config();
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function login(b, ident, password) { await b.get('/login'); return b.post('/login', { ident, password }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const stamp = Date.now();
  const ad = new Browser(); await login(ad, ADMIN_EMAIL, ADMIN_PASSWORD);

  // ---- 1. A multipart form must not skip the CSRF check
  const jobId = (await pool.query("SELECT id FROM jobs WHERE status='live' LIMIT 1")).rows[0];
  const fd = new FormData(); fd.append('x', 'y');
  await ad.get('/admin/introductions');
  const before = (await pool.query("SELECT count(*)::int AS n FROM audit_log")).rows[0].n;
  let r = await ad.req('POST', '/admin/resets/1/dismiss', { multipart: fd, follow: false });
  check(r.status === 403, 'a multipart form without the security token is refused on admin routes (got ' + r.status + ')');
  r = await ad.req('POST', '/settings/delete', { multipart: fd, follow: false }); check(r.status === 403, 'a multipart form is refused on other routes too (got ' + r.status + ')');
  r = await ad.req('POST', '/login?_csrf=x', { form: { ident: 'a', password: 'b' }, follow: false }); check(r.status === 403, 'a token in the address bar is not accepted on normal routes');

  // the two real upload forms still work when the token travels in the form
  const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const sk = new Browser(); const skEmail = `up${stamp}@test.example`; await sk.get('/signup'); await sk.post('/signup', { role: 'seeker', name: 'Upload Test', company: '', ident: skEmail, password: 'TestPass1234' });
  await sk.get('/account/profile');
  const good = new FormData(); good.append('_csrf', sk.csrf); good.append('cv', new Blob([Buffer.from('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }), 'a.pdf');
  r = await sk.req('POST', '/account/cv', { multipart: good }); check(/CV uploaded/.test(await r.text()), 'the CV upload works with the token in the form');
  const forged = new FormData(); forged.append('_csrf', 'f'.repeat(48)); forged.append('cv', new Blob([Buffer.from('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }), 'evil.pdf');
  r = await sk.req('POST', '/account/cv', { multipart: forged, follow: false }); check(r.status === 403, 'the CV upload refuses a wrong token');
  const noTok = new FormData(); noTok.append('cv', new Blob([Buffer.from('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }), 'evil.pdf');
  r = await sk.req('POST', '/account/cv', { multipart: noTok, follow: false }); check(r.status === 403, 'the CV upload refuses a missing token');
  r = await sk.req('POST', '/account/cv?_csrf=' + sk.csrf, { multipart: noTok, follow: false }); check(r.status === 403, 'a token in the address does not count on the upload either');
  check((await pool.query("SELECT cv_file_name FROM seeker_profiles p JOIN users u ON u.id=p.user_id WHERE u.email=$1", [skEmail])).rows[0].cv_file_name === 'a.pdf', 'the refused uploads changed nothing');

  // ---- 2. Verification codes: keyed hash, binding to the address, atomic attempt limit
  // These tests read the stored hash and work out the code from it, so they need the same SESSION_SECRET as the site.
  const V = require('../src/lib/verify');
  const crackCode = (row) => { for (let i = 100000; i < 1000000; i++) if (V.hashCode(row.user_id, row.kind, row.target, String(i)) === row.code_hash) return String(i); return null; };
  const codeRow = async (addr) => (await pool.query("SELECT v.* FROM verification_codes v JOIN users x ON x.id=v.user_id WHERE (x.email=$1 OR x.phone=$1) AND v.kind='email' ORDER BY v.id DESC LIMIT 1", [addr])).rows[0];
  const email = `sec${stamp}@test.example`;
  const u = new Browser(); await u.get('/signup'); await u.post('/signup', { role: 'seeker', name: 'Sec Test', company: '', ident: email, password: 'TestPass1234' });
  await u.post('/verify/send', { kind: 'email' });
  let row = await codeRow(email);
  check(!!row, 'a code is stored');
  check(row && /^[a-f0-9]{64}$/.test(row.code_hash), 'the code is stored as a hash');
  check(row && row.target === email, 'the code records the address it was sent to');
  let oldFormat = false; if (row) for (let i = 100000; i < 1000000 && !oldFormat; i++) if (crypto.createHash('sha256').update(`${i}:${row.user_id}:${process.env.SESSION_SECRET}`).digest('hex') === row.code_hash) oldFormat = true;
  check(!oldFormat, 'the old fast unkeyed hash is no longer used');
  const secret = crackCode(row);
  check(secret !== null, 'the keyed hash can be reproduced by someone who holds the site secret (and only then)');
  // 25 parallel wrong guesses must not exceed the 5-attempt limit
  const wrong = (c) => String((Number(secret) + 1 + c) % 900000 + 100000);
  await Promise.all(Array.from({ length: 25 }, (_, i) => u.req('POST', '/verify/check', { form: { kind: 'email', code: wrong(i), _csrf: u.csrf }, follow: false })));
  row = await codeRow(email);
  check(row && row.attempts === 5, 'parallel guesses are counted exactly and stop at 5 (recorded: ' + (row && row.attempts) + ')');
  r = await u.post('/verify/check', { kind: 'email', code: secret });
  check(/Too many wrong tries/.test(r.text) && !(await pool.query('SELECT 1 FROM users WHERE email=$1 AND email_verified', [email])).rowCount, 'after 5 tries even the right code is refused');
  // a new code works, and only for the address it was sent to
  await pool.query("UPDATE verification_codes SET created_at = created_at - interval '2 minutes' WHERE user_id=$1", [row.user_id]);
  await u.post('/verify/send', { kind: 'email' });
  row = await codeRow(email); const code1 = crackCode(row);
  const moved = `moved${stamp}@test.example`;
  await pool.query('UPDATE users SET email=$1 WHERE id=$2', [moved, row.user_id]); // the address changes behind the code
  r = await u.post('/verify/check', { kind: 'email', code: code1 });
  check(!(await pool.query('SELECT 1 FROM users WHERE id=$1 AND email_verified', [row.user_id])).rowCount, 'a code sent to one address cannot verify a different address');
  await pool.query('UPDATE users SET email=$1 WHERE id=$2', [email, row.user_id]);
  r = await u.post('/verify/check', { kind: 'email', code: code1 });
  check((await pool.query('SELECT 1 FROM users WHERE id=$1 AND email_verified', [row.user_id])).rowCount === 1, 'the right code for the right address verifies it');
  check((await pool.query('SELECT 1 FROM verification_codes WHERE user_id=$1 AND kind=$2', [row.user_id, 'email'])).rowCount === 0, 'a used code is deleted');
  // changing the contact in settings throws away old codes
  await u.post('/verify/send', { kind: 'phone' }).catch(() => {});
  await u.post('/settings/contact', { kind: 'email', value: `other${stamp}@test.example` });
  check((await pool.query("SELECT 1 FROM verification_codes WHERE user_id=$1 AND kind='email' AND target=$2 AND attempts<5 AND expires_at>now()", [row.user_id, email])).rowCount === 0, 'changing a contact makes codes sent for the old one useless');
  // two requests for a code at the same moment: only one is issued
  const u3 = new Browser(); const em3 = `sec3${stamp}@test.example`; await u3.get('/signup'); await u3.post('/signup', { role: 'seeker', name: 'Sec Three', company: '', ident: em3, password: 'TestPass1234' });
  await Promise.all(Array.from({ length: 8 }, () => u3.req('POST', '/verify/send', { form: { kind: 'email', _csrf: u3.csrf }, follow: false })));
  check((await pool.query("SELECT count(*)::int AS n FROM verification_codes v JOIN users x ON x.id=v.user_id WHERE x.email=$1 AND v.attempts<5 AND v.expires_at>now()", [em3])).rows[0].n === 1, 'eight simultaneous code requests give exactly one live code');

  // ---- 3. Temporary password: shown once, never stored in the session table, expires, ends other sessions
  const victim = new Browser(); const vEmail = `vic${stamp}@test.example`; await victim.get('/signup'); await victim.post('/signup', { role: 'seeker', name: 'Victim', company: '', ident: vEmail, password: 'OldPass12345' });
  check(/applications|Applications/.test((await victim.get('/account/applications')).text) , 'the person is signed in before the reset');
  const anon = new Browser(); await anon.get('/forgot'); await anon.post('/forgot', { ident: vEmail });
  r = await ad.get('/admin/resets'); const rid = (r.text.match(new RegExp(vEmail.replace(/[.]/g, '\\.') + '[\\s\\S]*?/admin/resets/(\\d+)/issue')) || [])[1];
  check(!!rid, 'reset request visible to admin');
  r = await ad.post(`/admin/resets/${rid}/issue`, {}, false);
  check(r.status === 200 && /Nt-[a-z0-9]+/.test(r.text), 'the temporary password is shown on the response itself');
  check((r.res.headers.get('cache-control') || '').includes('no-store'), 'that page is not cacheable');
  const temp = (r.text.match(/Nt-[a-z0-9]+/) || [''])[0];
  check((await pool.query("SELECT count(*)::int AS n FROM session WHERE sess::text LIKE $1", ['%' + temp + '%'])).rows[0].n === 0, 'the temporary password is not stored in the session table');
  check((await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE target LIKE $1 OR action LIKE $1", ['%' + temp + '%'])).rows[0].n === 0, 'it is not in the activity log either');
  r = await ad.get('/admin/resets'); check(!!temp && !r.text.includes(temp), 'it is not shown again');
  const again = await ad.post(`/admin/resets/${rid}/issue`, {}, false); check(!again.text.includes(temp) && !/Temporary password created/.test(again.text), 'sending the same request again does not create or show another password');
  r = await victim.get('/account/applications'); check(/Log in/.test(r.text) && !/My applications/.test(r.text), "the person's old session was ended when the password was reset");
  check((await pool.query("SELECT (temp_expires_at > now() + interval '23 hours') AS ok FROM users WHERE email=$1", [vEmail])).rows[0].ok === true, 'the temporary password is set to expire in 24 hours');
  await pool.query("UPDATE users SET temp_expires_at = now() - interval '1 minute' WHERE email=$1", [vEmail]);
  const late = new Browser(); r = await login(late, vEmail, temp); check(/expired/.test(r.text) && !/Choose a new password/.test(r.text), 'an expired temporary password does not log in');
  await pool.query("UPDATE users SET temp_expires_at = now() + interval '1 hour' WHERE email=$1", [vEmail]);
  const ok1 = new Browser(); r = await login(ok1, vEmail, temp); check(/Choose a new password/.test(r.text), 'a valid temporary password forces a new password');
  const other = new Browser(); await login(other, vEmail, temp);
  r = await ok1.post('/password', { current: temp, password: 'NewPass12345', password2: 'NewPass12345' });
  check(/changed/.test(r.text), 'password changed');
  check((await pool.query("SELECT temp_expires_at IS NULL AS cleared FROM users WHERE email=$1", [vEmail])).rows[0].cleared, 'the expiry is cleared once a real password is chosen');
  r = await other.get('/account/applications'); check(/Log in|Choose a new password/.test(r.text) && !/My applications/.test(r.text), 'changing the password ends the other sessions');
  r = await ok1.get('/account/applications'); check(/applications/i.test(r.text) && !/Log in to/.test(r.text.slice(0, 400)), 'the session that changed the password stays signed in');
  r = await ok1.post('/password', { current: 'NewPass12345', password: 'é'.repeat(40), password2: 'é'.repeat(40) }); check(/too long/.test(r.text), 'a password over 72 bytes is refused instead of being silently cut');

  // ---- 4. Login lockout per account (each try comes from a fresh browser, as an attacker would)
  const lk = `lock${stamp}@test.example`; const lb = new Browser(); await lb.get('/signup'); await lb.post('/signup', { role: 'seeker', name: 'Lock Test', company: '', ident: lk, password: 'RightPass1234' });
  for (let i = 0; i < 8; i++) await login(new Browser(), lk, 'wrong-password-' + i);
  check((await pool.query('SELECT locked_until > now() AS l FROM users WHERE email=$1', [lk])).rows[0].l === true, 'eight wrong passwords pause the account');
  r = await login(new Browser(), lk, 'RightPass1234'); check(/not right/.test(r.text) && !/My applications/.test(r.text), 'while paused even the right password is refused (same message, nothing is revealed)');
  await pool.query("UPDATE users SET locked_until = now() - interval '1 second' WHERE email=$1", [lk]);
  r = await login(new Browser(), lk, 'RightPass1234'); check(!/not right/.test(r.text), 'after the pause the right password works');
  check((await pool.query('SELECT failed_logins, locked_until FROM users WHERE email=$1', [lk])).rows[0].failed_logins === 0, 'a good login resets the counter');
  const gone = await login(new Browser(), `nobody${stamp}@test.example`, 'whatever12345'); check(/not right/.test(gone.text), 'an unknown account gets the same message');

  // ---- 5. Health checks
  r = await new Browser().get('/healthz'); check(r.status === 200 && /ok/.test(r.text), '/healthz answers');
  r = await new Browser().get('/readyz'); const rj = (() => { try { return JSON.parse(r.text); } catch (e) { return {}; } })();
  check(r.status === 200 && rj.ok === true && rj.database === 'up' && rj.pool === undefined, '/readyz checks the database and shows only up or down publicly');
  check((r.res.headers.get('cache-control') || '').includes('no-store'), '/readyz is never cached');

  // ---- 5b. Admin changes are written together with their log line
  const emp = (await pool.query("SELECT e.id, e.name, e.suspended FROM employers e ORDER BY e.id LIMIT 1")).rows[0];
  const logN = async () => (await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action IN ('Suspended employer','Lifted employer suspension')")).rows[0].n;
  let n0 = await logN();
  await ad.get('/admin/employers');
  await ad.post(`/admin/employers/${emp.id}/suspend`, { to: '1' }); await ad.post(`/admin/employers/${emp.id}/suspend`, { to: '1' });
  check((await logN()) === n0 + 1, 'pressing Suspend twice records one log line and leaves the employer suspended');
  check((await pool.query('SELECT suspended FROM employers WHERE id=$1', [emp.id])).rows[0].suspended === true, 'it stays suspended (no accidental flip back)');
  await ad.post(`/admin/employers/${emp.id}/suspend`, { to: '0' });
  check((await pool.query('SELECT suspended FROM employers WHERE id=$1', [emp.id])).rows[0].suspended === (emp.suspended === true && false), 'Lift suspension restores it');
  // if the log line cannot be written the change must not stay (simulated with a trigger that refuses the insert)
  await pool.query("CREATE OR REPLACE FUNCTION no_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'log refused'; END $$ LANGUAGE plpgsql");
  await pool.query('CREATE TRIGGER no_audit_t BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION no_audit()');
  try {
    r = await ad.post(`/admin/employers/${emp.id}/suspend`, { to: '1' });
    check((await pool.query('SELECT suspended FROM employers WHERE id=$1', [emp.id])).rows[0].suspended === false && r.status === 500, 'if the activity log cannot be written, the admin change is undone and an error is shown');
  } finally { await pool.query('DROP TRIGGER no_audit_t ON audit_log'); await pool.query('DROP FUNCTION no_audit()'); }
  r = await ad.post('/admin/employers/' + emp.id + '/verify', { to: '1' }); check([200, 302].includes(r.status), 'the site still works after the failure test');

  // ---- 5c. Second-audit fixes
  r = await new Browser().req('GET', '/', { follow: false }); check(!(r.headers.get('set-cookie') || '').includes('ntchito.sid'), 'a visitor who only reads pages gets no session cookie');
  const sessBefore = (await pool.query("SELECT count(*)::int AS n FROM session")).rows[0].n;
  for (let i = 0; i < 5; i++) { await new Browser().req('GET', '/jobs', { follow: false }); await new Browser().req('GET', '/sitemap.xml', { follow: false }); }
  check((await pool.query('SELECT count(*)::int AS n FROM session')).rows[0].n === sessBefore, 'anonymous page views add no rows to the session table');
  r = await new Browser().req('GET', '/login', { follow: false }); check((r.headers.get('set-cookie') || '').includes('ntchito.sid'), 'a page with a form does start a session (for its security token)');
  r = await new Browser().get('/jobs?category=99999999999&page=1e30&minsal=abc'); check(r.status === 200, 'huge or odd numbers in the address do not break the job list');
  r = await new Browser().req('GET', '/jobs/99999999999999999999', { follow: false }); check(r.status === 404, 'an id too long to be real is a clean 404');
  const gb = new Browser(); await gb.get('/signup'); await gb.post('/signup', { role: 'seeker', name: 'Gig Client', company: '', ident: `gc${stamp}@test.example`, password: 'TestPass1234' });
  r = await gb.post('/gigs/new', { title: 'Fix a door', trade: 'Carpenter', description: 'The door will not close properly at all', town: 'Lusaka', province: 'Lusaka', budget: '300', needed_on: '2099-02-31', phone: '0971234567' });
  check(r.status < 500 && (await pool.query("SELECT 1 FROM gigs WHERE title='Fix a door' AND user_id=(SELECT id FROM users WHERE email=$1)", [`gc${stamp}@test.example`])).rowCount === 0, 'a date such as 2099-02-31 is refused, not a server error');
  const urows = await pool.query("SELECT count(*)::int AS n FROM password_resets WHERE ident LIKE 'nobody-%'");
  await new Browser().post('/forgot', { ident: 'nobody-' + stamp + '@test.example' });
  check((await pool.query("SELECT count(*)::int AS n FROM password_resets WHERE ident LIKE 'nobody-%'")).rows[0].n === urows.rows[0].n, 'a reset request for an account that does not exist is not stored');
  // opening the verify page never sends a code
  const vb = new Browser(); await vb.get('/signup'); const vEm = `vp${stamp}@test.example`; await vb.post('/signup', { role: 'seeker', name: 'Verify Page', company: '', ident: vEm, password: 'TestPass1234' });
  await vb.req('GET', '/verify?kind=email', { headers: { 'sec-fetch-site': 'cross-site' } });
  check((await pool.query("SELECT count(*)::int AS n FROM verification_codes v JOIN users x ON x.id=v.user_id WHERE x.email=$1", [vEm])).rows[0].n === 0, 'a verify page opened from another website does not send a code');
  await vb.get('/verify');
  check((await pool.query("SELECT count(*)::int AS n FROM verification_codes v JOIN users x ON x.id=v.user_id WHERE x.email=$1", [vEm])).rows[0].n === 1, 'opening it from this site sends the first code');
  // changing the contact many times cannot be used to get unlimited codes
  for (let i = 0; i < 7; i++) { await vb.post('/settings/contact', { kind: 'email', value: `vp${i}${stamp}@test.example` }); await vb.post('/verify/send', { kind: 'email' }); await pool.query("UPDATE verification_codes SET created_at = created_at - interval '2 minutes' WHERE user_id=(SELECT id FROM users WHERE email LIKE $1)", [`vp%${stamp}@test.example`]); }
  check((await pool.query("SELECT count(*)::int AS n FROM verification_codes v JOIN users x ON x.id=v.user_id WHERE x.email LIKE $1 AND v.created_at > now() - interval '1 hour'", [`vp%${stamp}@test.example`])).rows[0].n <= 5, 'changing the contact does not reset the five-codes-an-hour limit');
  // suspended employer is shut out of everything but the dashboard
  const emRow = (await pool.query("SELECT e.id, u.email FROM employers e JOIN employer_members m ON m.employer_id=e.id JOIN users u ON u.id=m.user_id WHERE u.email LIKE '%@demo.ntchito.example' ORDER BY e.id LIMIT 1")).rows[0];
  if (emRow) {
    const eb = new Browser(); await login(eb, emRow.email, 'DemoPass123');
    await pool.query('UPDATE employers SET suspended=true WHERE id=$1', [emRow.id]);
    r = await eb.get('/employer/candidates'); check(r.status === 403, 'a suspended employer cannot search candidates');
    r = await eb.get('/employer/jobs/new'); check(r.status === 403, 'a suspended employer cannot post');
    r = await eb.get('/employer'); check(r.status === 200, 'a suspended employer can still open their dashboard');
    await pool.query('UPDATE employers SET suspended=false WHERE id=$1', [emRow.id]);
  } else check(false, 'demo employer available for suspension test');
  // the same transaction number cannot pay twice
  const ps = (await pool.query("SELECT id FROM users WHERE role='seeker' AND email=$1", [skEmail])).rows[0];
  await pool.query("INSERT INTO payments (reference, user_id, purpose, amount_zmw, status, provider_ref) VALUES ($1,$2,'boost_profile',50,'pending','TXN-DUP-1')", ['NT-DUP-' + stamp + 'A', ps.id]);
  const second = (await pool.query("INSERT INTO payments (reference, user_id, purpose, amount_zmw) VALUES ($1,$2,'boost_profile',50) RETURNING id", ['NT-DUP-' + stamp + 'B', ps.id])).rows[0];
  await sk.post(`/pay/${second.id}`, { method: 'MTN', provider_ref: 'txn-dup-1' });
  check(!(await pool.query('SELECT provider_ref FROM payments WHERE id=$1', [second.id])).rows[0].provider_ref, 'a transaction number that is already used is refused');
  // paying for something that was since deleted does not crash the confirm
  const orphan = (await pool.query("INSERT INTO payments (reference, user_id, purpose, amount_zmw, job_id, provider_ref) VALUES ($1,$2,'feature_job',50,NULL,$3) RETURNING id", ['NT-ORP-' + stamp, ps.id, 'ORPH' + stamp])).rows[0];
  r = await ad.post(`/admin/payments/${orphan.id}/confirm`, {}); check(r.status < 500 && /Could not activate|already handled|rejected/.test(r.text), 'confirming a payment whose job is gone gives a clear message, not an error');
  check((await pool.query('SELECT status FROM payments WHERE id=$1', [orphan.id])).rows[0].status === 'pending', 'and the payment stays pending, untouched');

  // ---- 6. Config helpers
  let sslFor; try { ({ sslFor } = require('../src/db-config')); } catch (e) { sslFor = () => 'missing'; }
  check(sslFor('postgres://u:p@localhost:5432/x', {}) === false, 'local database: no SSL');
  const hosted = sslFor('postgres://u:p@ep-1.neon.tech/x', {}); check(hosted && hosted.rejectUnauthorized === true, 'hosted database: SSL with certificate checking on by default');
  const off = sslFor('postgres://u:p@ep-1.neon.tech/x', { DATABASE_SSL: 'no-verify' }); check(off && off.rejectUnauthorized === false, 'certificate checking can only be turned off explicitly');
  check(sslFor('postgres://u:p@db.example/x', { DATABASE_SSL: 'false' }) === false, 'SSL can be turned off explicitly');

  await pool.end();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
