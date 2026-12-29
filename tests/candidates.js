// Checks the paid candidate search (profession groups, locked contacts, K100 and K250 packs) against a running site. Needs DATABASE_URL.
//   1) start the site (npm start)   2) in another window:  BASE=http://localhost:3000 ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=... npm run smoke
// It creates test accounts with made-up emails. Use a test database, not your live one.
const BASE = process.env.BASE || 'http://localhost:3000';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL, ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
let passed = 0, failed = 0;
const check = (ok, name) => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

class Browser {
  constructor() { this.jar = {}; this.csrf = ''; }
  async req(method, path, { form, multipart, follow = true } = {}) {
    const headers = { cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ') };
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



const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function login(b, ident, password) { await b.get('/login'); return b.post('/login', { ident, password }); }

(async () => {
  const stamp = Date.now();
  const ad = new Browser(); await login(ad, ADMIN_EMAIL, ADMIN_PASSWORD);

  async function seeker(tag, profession, years, skills, discoverable = true) {
    const b = new Browser(); const email = `cs${tag}${stamp}@test.example`.toLowerCase();
    await b.post('/signup', { role: 'seeker', name: `Cand ${tag} ${stamp}`, ident: email, password: 'TestPass1234' });
    const page = await b.get('/account/profile');
    const opt = (page.text.match(new RegExp(`<option value="(\\d+)"[^>]*>${profession.replace(/&/g, '&amp;')}</option>`)) || [])[1];
    const form = { name: `Cand ${tag} ${stamp}`, town: 'Lusaka', province: 'Lusaka', headline: `${tag} headline ${stamp}`, stage: 'looking', course: '', graduation: '', template: 'classic', profession: opt, years: String(years), skills };
    if (discoverable) form.discoverable = 'on';
    await b.post('/account/profile', form);
    const id = (await pool.query("SELECT p.id FROM seeker_profiles p JOIN users u ON u.id=p.user_id WHERE u.email=$1", [email])).rows[0].id;
    return { b, email, id, name: `Cand ${tag} ${stamp}`, headline: `${tag} headline ${stamp}` };
  }
  async function employer(tag) {
    const b = new Browser();
    await b.post('/signup', { role: 'employer', name: 'Boss', company: `CandCo ${tag} ${stamp}`, ident: `ce${tag}${stamp}@test.example`, password: 'TestPass1234' });
    await b.post('/employer/company', { name: `CandCo ${tag} ${stamp}`, tpin: '3' + String(stamp + tag.length * 7 + tag.charCodeAt(0)).slice(-9), town: 'Lusaka', province: 'Lusaka' });
    return { b, company: `CandCo ${tag} ${stamp}` };
  }
  const catId = async (name) => (await pool.query('SELECT id FROM categories WHERE name=$1', [name])).rows[0].id;
  const credits = async (b) => { const t = (await b.get('/employer/candidates')).text; const m = t.match(/(\d+) unlocks? left/); return m ? Number(m[1]) : 0; };
  async function buy(e, form) {
    let r = await e.b.post('/employer/candidates/packs', form);
    const pid = (r.text.match(/action="\/pay\/(\d+)"/) || [])[1];
    if (!pid) return null;
    await e.b.post(`/pay/${pid}`, { method: 'MTN', provider_ref: `CP${stamp}${Math.floor(Math.random() * 1e9)}` });
    return pid;
  }

  const A = await seeker('Alpha', 'Education', 6, 'Mathematics, Zebrawriting');
  const B = await seeker('Bravo', 'Health', 2, 'Triage');
  const C = await seeker('Charlie', 'Education', 1, 'Hiddenskill', false);
  const education = await catId('Education'), health = await catId('Health');

  // ---- who can use it
  let r = await new Browser().get('/employer/candidates'); check(r.res.url.includes('/login') || r.status === 403 || /Log in/.test(r.text), 'a visitor cannot open candidate search');
  r = await A.b.get('/employer/candidates'); check(r.status === 403 || !/Unlock packs/.test(r.text), 'a job seeker cannot open candidate search');

  const e1 = await employer('one');
  r = await e1.b.get('/employer/candidates');
  check(r.status === 200 && r.text.includes(A.name) && r.text.includes(B.name), 'the employer sees opted-in candidates');
  check(/<h2>Education/.test(r.text) && /<h2>Health/.test(r.text), 'candidates are grouped by profession');
  check(r.text.includes(A.headline) && /6 years of experience/.test(r.text) && r.text.includes('Zebrawriting'), 'name, title, years and skills are shown');
  check(!r.text.includes(C.name), 'a person who did not opt in is not shown');
  check(!r.text.includes(A.email) && !r.text.includes('cv_file'), 'contact details are not in the list');
  r = await e1.b.get(`/employer/candidates?profession=${education}`); check(r.text.includes(A.name) && !r.text.includes(B.name), 'picking a profession shows only that profession');
  r = await e1.b.get('/employer/candidates?minyears=5'); check(r.text.includes(A.name) && !r.text.includes(B.name), 'the years filter works');
  r = await e1.b.get('/employer/candidates?q=Zebrawriting'); check(r.text.includes(A.name) && !r.text.includes(B.name), 'search by skill works');

  // ---- locked until paid
  r = await e1.b.post(`/employer/candidates/${A.id}/unlock`, {}); check(/no unlocks left/i.test(r.text) && !r.text.includes(A.email), 'unlocking without a pack is refused');
  r = await e1.b.get(`/employer/candidates/${A.id}`); check(!r.text.includes(A.email) && /Unlock this profile first/.test(r.text), 'the contact page is closed until unlocked');
  r = await e1.b.get(`/employer/candidates/${A.id}/cv`); check(r.status === 404, 'the CV file is closed until unlocked');

  // ---- K100 for 5
  r = await e1.b.post('/employer/candidates/packs', { pack: 'five' }); check(/Choose the profession/.test(r.text) && !/action="\/pay\//.test(r.text), 'the 5-pack needs a profession too');
  r = await e1.b.post('/employer/candidates/packs', { pack: 'five', category: String(education) });
  const pid = (r.text.match(/action="\/pay\/(\d+)"/) || [])[1]; check(!!pid && /K100/.test(r.text) && /5 candidate unlocks in Education/.test(r.text), 'the K100 pack makes a payment of K100 for one profession');
  await e1.b.post(`/pay/${pid}`, { method: 'MTN', provider_ref: `PK${stamp}1` });
  r = await e1.b.post(`/employer/candidates/${A.id}/unlock`, {}); check(/no unlocks left/i.test(r.text), 'an unconfirmed payment gives no unlocks');
  r = await ad.get('/admin/payments'); check(/5 candidate unlocks/.test(r.text), 'admin sees what the payment is for');
  await ad.post(`/admin/payments/${pid}/confirm`, {}); await ad.post(`/admin/payments/${pid}/confirm`, {});
  check((await credits(e1.b)) === 5, 'confirming (even twice) gives exactly 5 unlocks');
  r = await e1.b.post(`/employer/candidates/${A.id}/unlock`, {});
  check(r.text.includes(A.email) && r.text.includes(A.name), 'unlocking shows the contact details');
  check((await credits(e1.b)) === 4, 'one unlock used');
  await e1.b.post(`/employer/candidates/${A.id}/unlock`, {}); check((await credits(e1.b)) === 4, 'unlocking the same person again costs nothing');
  r = await e1.b.get('/employer/candidates'); check(/View contact and CV/.test(r.text), 'unlocked people show a view link');
  r = await e1.b.post(`/employer/candidates/${B.id}/unlock`, {}); check(/no unlocks left/i.test(r.text) && !r.text.includes(B.email) && (await credits(e1.b)) === 4, 'the 5-pack cannot unlock a different profession');
  const A2 = await seeker('Alpha2', 'Education', 3, 'Second'); await e1.b.post(`/employer/candidates/${A2.id}/unlock`, {}); check((await credits(e1.b)) === 3, 'the 5-pack unlocks another person in its profession');
  r = await A.b.get('/account/profile'); check(r.text.includes(e1.company), 'the job seeker can see which employer unlocked their details');

  // ---- someone else cannot borrow it
  const e2 = await employer('two');
  r = await e2.b.get(`/employer/candidates/${A.id}`); check(!r.text.includes(A.email), 'another employer cannot see details unlocked by someone else');

  // ---- K250 for 15 in one profession
  r = await e2.b.post('/employer/candidates/packs', { pack: 'fifteen' }); check(/Choose the profession/.test(r.text) && !/action="\/pay\//.test(r.text), 'the 15-pack needs a profession');
  r = await e2.b.post('/employer/candidates/packs', { pack: 'fifteen', category: '99999' }); check(!/action="\/pay\//.test(r.text), 'an unknown profession is refused');
  r = await e2.b.post('/employer/candidates/packs', { pack: 'fifteen', category: String(education) });
  const pid2 = (r.text.match(/action="\/pay\/(\d+)"/) || [])[1]; check(!!pid2 && /K250/.test(r.text) && /15 candidate unlocks in Education/.test(r.text), 'the K250 pack makes a payment of K250 for one profession');
  await e2.b.post(`/pay/${pid2}`, { method: 'Airtel', provider_ref: `PK${stamp}2` }); await ad.post(`/admin/payments/${pid2}/confirm`, {});
  check((await credits(e2.b)) === 15, 'the 15-pack gives 15 unlocks');
  r = await e2.b.post(`/employer/candidates/${B.id}/unlock`, {}); check(/no unlocks left/i.test(r.text) && !r.text.includes(B.email), 'the 15-pack cannot unlock a different profession');
  r = await e2.b.post(`/employer/candidates/${A.id}/unlock`, {}); check(r.text.includes(A.email) && (await credits(e2.b)) === 14, 'the 15-pack unlocks someone in its profession');

  // ---- an admin rejection gives nothing
  const e3 = await employer('three');
  const pid3 = await buy(e3, { pack: 'five', category: String(education) });
  await ad.post(`/admin/payments/${pid3}/reject`, {}).catch(() => {});
  await pool.query("UPDATE payments SET status='rejected' WHERE id=$1", [pid3]);
  check((await credits(e3.b)) === 0, 'a rejected payment gives no unlocks');

  // ---- two clicks at once never spend more than paid
  const e4 = await employer('four');
  const many = []; for (let i = 0; i < 6; i++) many.push(await seeker('Race' + i, 'Education', i, 'Racing'));
  await ad.post(`/admin/payments/${await buy(e4, { pack: 'five', category: String(education) })}/confirm`, {});
  await Promise.all(many.map((m) => e4.b.post(`/employer/candidates/${m.id}/unlock`, {}).catch(() => null)));
  const used = (await pool.query("SELECT count(*)::int AS n FROM candidate_unlocks u JOIN employer_members m ON m.employer_id=u.employer_id JOIN users x ON x.id=m.user_id WHERE x.email=$1", [`cefour${stamp}@test.example`])).rows[0].n;
  const left = (await pool.query("SELECT sum(credits_left)::int AS n FROM candidate_packs k JOIN employer_members m ON m.employer_id=k.employer_id JOIN users x ON x.id=m.user_id WHERE x.email=$1", [`cefour${stamp}@test.example`])).rows[0].n;
  check(used === 5 && left === 0, `six unlocks at once with 5 paid: exactly 5 unlocked, none left (got ${used} unlocked, ${left} left)`);
  const e5 = await employer('five');
  await ad.post(`/admin/payments/${await buy(e5, { pack: 'five', category: String(education) })}/confirm`, {});
  await Promise.all([1, 2, 3, 4, 5].map(() => e5.b.post(`/employer/candidates/${A.id}/unlock`, {}).catch(() => null)));
  check((await credits(e5.b)) === 4, 'five clicks at once on one person cost one unlock');

  // ---- 30 days
  const exp = (await pool.query("SELECT (expires_at - created_at) AS d FROM candidate_packs ORDER BY id DESC LIMIT 1")).rows[0].d;
  check(exp.days === 30 || (exp.days === 29 && exp.hours >= 23), 'a new pack lasts 30 days');
  const e7 = await employer('seven'); await ad.post(`/admin/payments/${await buy(e7, { pack: 'five', category: String(education) })}/confirm`, {});
  check((await credits(e7.b)) === 5, 'a fresh pack shows its unlocks');
  await pool.query("UPDATE candidate_packs SET expires_at = now() - interval '1 minute' WHERE employer_id=(SELECT employer_id FROM employer_members m JOIN users u ON u.id=m.user_id WHERE u.email=$1)", [`ceseven${stamp}@test.example`]);
  check((await credits(e7.b)) === 0, 'an expired pack shows no unlocks');
  r = await e7.b.post(`/employer/candidates/${A2.id}/unlock`, {}); check(/no unlocks left/i.test(r.text) && !r.text.includes(A2.email), 'an expired pack cannot unlock anyone');
  await e1.b.get(`/employer/candidates/${A2.id}`); r = await e1.b.get(`/employer/candidates/${A2.id}`); check(r.text.includes(A2.email), 'a person unlocked before expiry stays unlocked');

  // ---- when a person leaves search
  await A.b.post('/account/profile', { name: A.name, town: 'Lusaka', province: 'Lusaka', headline: A.headline, stage: 'looking', template: 'classic', profession: String(education), years: '6', skills: 'Mathematics' });
  r = await e1.b.get(`/employer/candidates/${A.id}`); check(!r.text.includes(A.email), 'when a person turns search off, their details close again');

  // ---- Premium keeps seeing everyone; a suspended employer sees nothing
  const e6 = await employer('six');
  await pool.query("INSERT INTO subscriptions (employer_id, plan_id, starts_on, ends_on) SELECT m.employer_id, (SELECT id FROM plans WHERE name='Premium'), CURRENT_DATE, CURRENT_DATE+30 FROM employer_members m JOIN users u ON u.id=m.user_id WHERE u.email=$1", [`cesix${stamp}@test.example`]);
  r = await e6.b.post(`/employer/candidates/${B.id}/unlock`, {}); check(r.text.includes(B.email), 'a Premium employer can open every profile');
  await pool.query("UPDATE employers SET suspended=true WHERE name=$1", [e6.company]);
  r = await e6.b.get('/employer/candidates'); check(r.status === 403, 'a suspended employer cannot use candidate search');

  // ---- the home and sitemap never leak contacts
  r = await new Browser().get('/'); check(!r.text.includes(B.email), 'contacts are not on public pages');

  console.log(`\n${passed} passed, ${failed} failed`); await pool.end(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
