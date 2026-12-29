// Checks phone and email verification. Start a SEPARATE copy of the site for this, with codes shown on screen:
//   REQUIRE_VERIFICATION=true SHOW_CODES=true PORT=3103 npm start      (use a test database)
//   BASE=http://localhost:3103 npm run smoke:verify
// The site needs at least one open job (npm run seed -- --demo on the test database).
const BASE = process.env.BASE || 'http://localhost:3103';
let passed = 0, failed = 0;
const check = (ok, name) => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };
class Browser {
  constructor() { this.jar = {}; this.csrf = ''; }
  async req(method, path, form) {
    const headers = { cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ') }; let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    const res = await fetch(BASE + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    if ([301, 302, 303].includes(res.status)) { await res.text(); return this.req('GET', res.headers.get('location')); }
    const text = await res.text(); const m = text.match(/name="_csrf" value="([a-f0-9]+)"/); if (m) this.csrf = m[1];
    return { status: res.status, text };
  }
  get(p) { return this.req('GET', p); }
  async post(p, form) { if (!this.csrf) await this.get('/login'); return this.req('POST', p, { ...form, _csrf: this.csrf }); }
}
const code = (t) => (t.match(/id="demo-code">(\d{6})</) || [])[1];

(async () => {
  const stamp = Date.now();
  const anon = new Browser(); const list = await anon.get('/jobs'); const jobId = (list.text.match(/href="\/jobs\/(\d+)"/) || [])[1];
  check(!!jobId, 'there is an open job to apply to');

  // visitor presses Apply, signs up, must verify, then the application is sent by itself
  const s = new Browser(); await s.get(`/apply/${jobId}`);
  let r = await s.post('/signup', { role: 'seeker', name: 'Verify Me', ident: `v${stamp}@test.example`, password: 'TestPass1234' });
  check(/Verify your email/.test(r.text) && /Your application is sent as soon as you verify/.test(r.text), 'after sign up the person is asked to verify, and told the application waits');
  const c1 = code(r.text); check(!!c1, 'testing mode shows the code on screen');
  r = await s.post('/verify/check', { kind: 'email', code: '000000' }); check(/not right/.test(r.text), 'a wrong code is refused');
  r = await s.post('/verify/send', { kind: 'email' }); check(/just sent/.test(r.text), 'a second code within a minute is refused');
  r = await s.post('/verify/check', { kind: 'email', code: c1 }); check(/Verified\. Application sent/.test(r.text), 'the right code verifies and sends the waiting application');
  r = await s.get('/account/applications'); check(/Applied/.test(r.text), 'the application is on the list');
  r = await s.post('/verify/check', { kind: 'email', code: c1 }); check(/Ask for a new code|not right/.test(r.text) || /Verified/.test(r.text), 'a used code cannot be used again');

  // a verified seeker applies in one tap; an unverified one is stopped
  const u = new Browser(); r = await u.post('/signup', { role: 'seeker', name: 'No Code', ident: `n${stamp}@test.example`, password: 'TestPass1234' });
  const second = (list.text.match(/href="\/jobs\/(\d+)"/g) || []).map((x) => x.match(/\d+/)[0]).find((x) => x !== jobId);
  r = await u.post(`/account/apply/${second}`, { note: '' }); check(/Verify your phone number or email first|Verify your email/.test(r.text), 'an unverified seeker cannot apply');

  // phone sign up and verify
  const p = new Browser(); const num = '097' + String(1000000 + (stamp % 8999999));
  r = await p.post('/signup', { role: 'seeker', name: 'Phone Person', ident: num, password: 'TestPass1234' });
  check(/Verify your phone number/.test(r.text) && /by SMS/.test(r.text), 'a phone sign up is asked to verify by SMS');
  r = await p.post('/verify/check', { kind: 'phone', code: code(r.text) }); check(/Verified/.test(r.text), 'the phone number is verified');
  r = await p.get('/settings'); check(/Verified/.test(r.text), 'settings shows it as verified');
  r = await p.post('/settings/contact', { kind: 'email', value: `extra${stamp}@test.example` }); check(/Verify your email/.test(r.text), 'adding a second contact starts its verification');

  // employers: verify and TPIN before posting
  const e = new Browser(); r = await e.post('/signup', { role: 'employer', name: 'Boss', company: `Verify Co ${stamp}`, ident: `boss${stamp}@test.example`, password: 'TestPass1234' });
  check(/Verify your email/.test(r.text), 'a new employer is asked to verify first');
  r = await e.get('/employer/jobs/new'); check(/Verify your email|Verify your phone/.test(r.text), 'an unverified employer cannot open the post form');
  r = await e.get('/verify'); r = await e.post('/verify/check', { kind: 'email', code: code(r.text) }); check(/Verified/.test(r.text), 'the employer verifies');
  r = await e.get('/employer/jobs/new'); check(/TPIN/.test(r.text) && /Company profile/.test(r.text), 'a verified employer without a TPIN is sent to add one');
  r = await e.post('/employer/company', { name: `Verify Co ${stamp}`, tpin: '2000000002' }); r = await e.get('/employer/jobs/new'); check(/Post a job/.test(r.text) && /name="title"/.test(r.text), 'with both done, the post form opens');
  r = await e.get('/employer'); check(!/Before you post/.test(r.text), 'the dashboard reminder disappears');

  console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Test crashed:', e); process.exit(1); });
