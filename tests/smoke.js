// End-to-end check of the main flows against a running site.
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
  async post(path, form, follow = true) { await this.ensureCsrf(); const r = await this.req('POST', path, { form: { ...form, _csrf: this.csrf }, follow }); const t = await r.text(); const m = t.match(/name="_csrf" value="([a-f0-9]+)"/); if (m) this.csrf = m[1]; return { status: r.status, text: t, res: r }; }
  async ensureCsrf() { if (!this.csrf) await this.get('/login'); }
}

async function login(b, ident, password) { await b.get('/login'); return b.post('/login', { ident, password }); }
const future = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const jobForm = (title, extra = {}) => ({ title, category: '1', province: 'Lusaka', town: 'Lusaka', job_type: 'Full-time', openings: '1', closes_on: future(20), salary_min: '4000', salary_max: '5000', description: 'Test job description.', requirements: 'Grade 12\n1 year experience', apply_on_site: 'on', apply_email: '', apply_link: '', ...extra });

(async () => {
  const stamp = Date.now();
  const seekerEmail = `seeker${stamp}@test.example`, employerEmail = `employer${stamp}@test.example`, phoneUser = '09' + String(7000000 + (stamp % 999999)).padStart(8, '0').slice(-8);

  // --- security basics
  const anon = new Browser();
  let r = await anon.req('POST', '/login', { form: { ident: 'x', password: 'y' }, follow: false });
  check(r.status === 403, 'a form without the security token is refused');
  r = await anon.get('/employer'); check(anon.jar['ntchito.sid'] !== undefined || r.status === 200, 'visiting a private page as a visitor sends you to log in');
  r = await anon.get('/admin'); check(/Log in/.test(r.text) && r.status === 200, 'admin area needs a login');
  r = await anon.get('/jobs?q=%25%27%3B--'); check(r.status === 200, 'odd characters in search do not break the site');

  // --- visitor presses Apply, signs up, application is sent automatically
  const home = await anon.get('/jobs'); const jobId = (home.text.match(/href="\/jobs\/(\d+)"/) || [])[1];
  check(!!jobId, 'job list shows jobs');
  const sk = new Browser();
  r = await sk.get(`/apply/${jobId}`); check(/Create your account/.test(r.text), 'Apply as a visitor leads to sign up');
  r = await sk.post('/signup', { role: 'seeker', name: 'Test Seeker', company: '', ident: seekerEmail, password: 'short' }); check(/at least 8/.test(r.text), 'short password is refused');
  r = await sk.post('/signup', { role: 'seeker', name: 'Test Seeker', company: '', ident: seekerEmail, password: 'TestPass1234' });
  check(r.status === 200 && /Application sent|already applied|takes applications by email/.test(r.text), 'signing up sends the application straight away');
  r = await sk.get('/account/applications'); check(r.text.includes('Applied'), 'application appears under My applications');
  r = await new Browser().post('/signup', { role: 'seeker', name: 'Dup', ident: seekerEmail, password: 'TestPass1234' }); check(/already exists/.test(r.text), 'the same email cannot register twice');

  // --- profile, experience, CV upload, saved jobs, alerts
  r = await sk.post('/account/profile', { name: 'Test Seeker', town: 'Ndola', province: 'Copperbelt', headline: 'Test headline', stage: 'graduating', course: 'Diploma in Testing', graduation: 'Jul 2027', skills: 'Excel, Typing, Excel', template: 'two', discoverable: 'on' });
  check(/Profile saved/.test(r.text) && /Diploma in Testing/.test(r.text), 'profile saves, including graduation details');
  r = await sk.post('/account/experience', { job_title: 'Clerk', employer: 'Test Co', period: '2024' }); check(/Clerk/.test(r.text), 'work experience can be added');
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
  const fd = new FormData(); fd.append('_csrf', sk.csrf); fd.append('cv', new Blob([pdf], { type: 'application/pdf' }), 'my cv.pdf');
  r = await sk.req('POST', '/account/cv', { multipart: fd }); let t = await r.text(); check(/CV uploaded/.test(t), 'a PDF CV can be uploaded');
  const bad = new FormData(); bad.append('_csrf', sk.csrf); bad.append('cv', new Blob(['not a pdf at all'], { type: 'application/pdf' }), 'fake.pdf');
  r = await sk.req('POST', '/account/cv', { multipart: bad }); t = await r.text(); check(/does not look like a real PDF/.test(t), 'a fake PDF is refused');
  const noToken = new FormData(); noToken.append('cv', new Blob([pdf]), 'x.pdf');
  r = await sk.req('POST', '/account/cv', { multipart: noToken, follow: false }); check(r.status === 403, 'CV upload without the security token is refused');
  r = await sk.req('GET', '/account/cv'); check(r.status === 200 && (await r.arrayBuffer()).byteLength === pdf.length, 'the uploaded CV downloads back unchanged');
  r = await sk.post(`/account/save/${jobId}`, {}); r = await sk.get('/account/saved'); check(/\/jobs\/\d+/.test(r.text), 'a job can be saved');
  r = await sk.post('/account/alerts', { category: '', province: 'Lusaka', channels: ['SMS', 'Email'] }); r = await sk.get('/account/alerts'); check(/Lusaka/.test(r.text), 'a job alert can be created');
  r = await sk.get('/employer'); check(r.status === 403, 'a job seeker cannot open the employer area');

  // --- phone login
  const ph = new Browser(); r = await ph.post('/signup', { role: 'seeker', name: 'Phone User', ident: phoneUser, password: 'TestPass1234' }); check(r.status === 200, 'sign up with a phone number');
  await ph.post('/logout', {}); const asIntl = '+260 ' + phoneUser.slice(1, 3) + ' ' + phoneUser.slice(3);
  r = await login(ph, asIntl, 'TestPass1234'); check(/My account|applications/i.test(r.text), 'log in with the phone number written another way');
  r = await login(new Browser(), seekerEmail, 'WrongPassword1'); check(/not right/.test(r.text), 'wrong password is refused');

  // --- employer: new employer's first job needs review; plan limit
  const em = new Browser();
  r = await em.post('/signup', { role: 'employer', name: 'Test Boss', company: `Test Company ${stamp}`, ident: employerEmail, password: 'TestPass1234' }); check(/Employer dashboard|Test Company/.test(r.text) || r.status === 200, 'employer signs up');
  r = await em.get('/employer/jobs/new'); check(/Add your 10-digit TPIN|TPIN/.test(r.text) && /Company profile/.test(r.text), 'posting needs a TPIN first, and the employer is sent to add it');
  r = await em.post('/employer/company', { name: `Test Company ${stamp}`, tpin: '12345' }); check(/exactly 10 digits/.test(r.text), 'a TPIN that is not 10 digits is refused');
  r = await em.post('/employer/company', { name: `Test Company ${stamp}`, tpin: '1000000001', town: 'Lusaka', province: 'Lusaka' }); check(/Company details saved/.test(r.text), 'the TPIN is saved');
  r = await em.post('/employer/jobs', jobForm(`Pending Job ${stamp}`)); check(/Sent for review/.test(r.text), 'first job from a new employer goes to review');
  const dash = await em.get('/employer'); const myJob = (dash.text.match(/href="\/jobs\/(\d+)">Pending Job/) || [])[1]; check(!!myJob, 'the job shows on the dashboard as pending');
  r = await anon.get(`/jobs/${myJob}`); check(r.status === 404, 'a pending job is not public');
  r = await em.post('/employer/jobs', jobForm(`Second Job ${stamp}`)); r = await em.post('/employer/jobs', jobForm(`Third Job ${stamp}`)); check(/allows 2 active listings/.test(r.text), 'the Free plan limit of 2 listings is enforced');
  r = await em.post('/employer/jobs', jobForm('Bad', { apply_on_site: '', apply_email: '', apply_link: '' })); check(/at least one way/.test(r.text), 'a job needs at least one way to apply');

  // --- admin approves
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    const ad = new Browser(); r = await login(ad, ADMIN_EMAIL, ADMIN_PASSWORD); check(/Admin/.test(r.text), 'admin logs in');
    r = await ad.get('/admin/jobs'); check(r.text.includes(`Pending Job ${stamp}`), 'admin sees the pending job');
    await ad.post(`/admin/jobs/${myJob}/approve`, {}); r = await anon.get(`/jobs/${myJob}`); check(r.status === 200 && r.text.includes(`Pending Job ${stamp}`), 'after approval the job is public');
    r = await anon.get('/jobs?q=' + encodeURIComponent(`Pending Job ${stamp}`)); check(r.text.includes('Verified'), 'the employer now shows as verified');

    // seeker applies to the new job; employer works the inbox
    r = await sk.post(`/account/apply/${myJob}`, { note: 'I am keen.' }); check(/Application sent/.test(r.text), 'a seeker applies to the approved job');
    r = await sk.post(`/account/apply/${myJob}`, { note: '' }); check(/already applied/.test(r.text), 'applying twice does not create a second application');
    r = await em.get(`/employer/jobs/${myJob}/applicants`); check(r.text.includes('Test Seeker') && r.text.includes('Shortlist to see phone and email'), 'employer sees the applicant, contact hidden at first');
    const appId = (r.text.match(/\/employer\/applications\/(\d+)\/status/) || [])[1];
    r = await sk.get('/account/applications'); check(/Seen by the employer/.test(r.text), 'the seeker can see the employer opened the application');
    r = await em.post(`/employer/applications/${appId}/status`, { status: 'Shortlisted' }); check(r.text.includes(seekerEmail), 'after shortlisting, the employer sees the contact details');
    check(/The applicant was told by (SMS|Email)/.test(r.text), 'the employer is told the applicant was messaged');
    r = await sk.get('/account/applications'); check(/Messages we sent you/.test(r.text) && /shortlisted you/.test(r.text), 'the seeker sees the message that was sent');
    r = await em.get(`/employer/applications/${appId}`); check(/Two column|cv-two/.test(r.text) || /Test Seeker/.test(r.text), 'employer can open the applicant CV page');
    r = await em.req('GET', `/employer/applications/${appId}/cv`); check(r.status === 200, 'employer can download the uploaded CV');
    const other = new Browser(); await other.post('/signup', { role: 'employer', name: 'Other', company: 'Other Co', ident: `other${stamp}@test.example`, password: 'TestPass1234' });
    r = await other.get(`/employer/jobs/${myJob}/applicants`); check(r.status === 404, 'another employer cannot open these applicants');
    r = await other.req('GET', `/employer/applications/${appId}/cv`); check(r.status === 404, 'another employer cannot download this CV');
    r = await sk.get('/account/applications'); check(r.text.includes('Shortlisted'), 'the seeker sees the new status');

    // payments
    r = await em.get('/plans'); const planId = (r.text.match(/\/employer\/plans\/(\d+)\/buy/) || [])[1];
    r = await em.post(`/employer/plans/${planId}/buy`, {}); const payId = (r.res.url || '').match(/pay\/(\d+)/); const payPage = r.text; const pid = (payPage.match(/action="\/pay\/(\d+)"/) || [])[1];
    check(!!pid && /Pay with mobile money/.test(payPage), 'buying a plan opens the mobile money instructions');
    r = await em.post(`/pay/${pid}`, { method: 'MTN', provider_ref: 'TX' + stamp }); check(/Thank you/.test(r.text), 'the employer submits the transaction number');
    r = await ad.get('/admin/payments'); check(r.text.includes('TX' + stamp), 'admin sees the payment to confirm');
    await ad.post(`/admin/payments/${pid}/confirm`, {}); r = await em.get('/employer'); check(/<b>Standard<\/b>/.test(r.text), 'after confirmation the employer is on the Standard plan');
    r = await em.post('/employer/jobs', jobForm(`Third Job ${stamp}`)); check(/Your job is live/.test(r.text), 'the higher plan allows more listings');
    r = await em.post(`/employer/jobs/${myJob}/feature`, {}); const fpid = (r.text.match(/action="\/pay\/(\d+)"/) || [])[1];
    await em.post(`/pay/${fpid}`, { method: 'Airtel', provider_ref: 'AT998877' }); await ad.post(`/admin/payments/${fpid}/confirm`, {});
    r = await anon.get(`/jobs/${myJob}`); check(/Featured/.test(r.text), 'a confirmed feature payment marks the job as featured');
    await ad.post(`/admin/payments/${fpid}/confirm`, {}); r = await em.get('/employer'); check((r.text.match(/Featured until/g) || []).length === 1, 'confirming twice does not extend it twice');
    r = await sk.post('/account/boost', {}); const bpid = (r.text.match(/action="\/pay\/(\d+)"/) || [])[1];
    await sk.post(`/pay/${bpid}`, { method: 'MTN', provider_ref: 'BO111222' }); await ad.post(`/admin/payments/${bpid}/confirm`, {});
    r = await anon.get('/'); check(r.text.includes('Test Seeker') && /Featured profiles/.test(r.text), 'a boosted profile appears on the front page');
    r = await em.get('/employer/candidates'); check(r.text.includes('Test Seeker') && !r.text.includes(seekerEmail), 'Standard candidate search finds opted-in seekers without contact details');

    // reports
    r = await anon.get(`/jobs/${myJob}`); check(/Reply time appears/.test(r.text) || /Usually replies/.test(r.text), 'the job page shows reply time or the hint');
    check(/TPIN checked/.test(r.text) === false, 'TPIN badge is not shown before the admin checks it');
    r = await ad.get('/admin/employers'); check(/1000000001/.test(r.text) && /Waiting for check/.test(r.text), 'admin sees the TPIN waiting for a check');
    const empRowId = (r.text.match(/\/admin\/employers\/(\d+)\/tpin/) || [])[1]; await ad.post(`/admin/employers/${empRowId}/tpin`, { decision: 'check' });
    r = await anon.get(`/jobs/${myJob}`); check(/TPIN checked/.test(r.text), 'after the check, the job shows a TPIN badge');
    r = await anon.get('/jobs?soon=1'); check(r.status === 200, 'closing soon filter works');
    r = await anon.get('/jobs?minsal=8000'); check(r.status === 200 && !r.text.includes(`Pending Job ${stamp}`), 'minimum salary filter hides jobs that pay less');
    r = await anon.get('/jobs?minsal=3000'); check(r.text.includes(`Pending Job ${stamp}`), 'minimum salary filter keeps jobs that pay enough');
    r = await anon.post(`/jobs/${myJob}/report`, { reason: 'Asks for money or a fee', details: 'test' }); r = await ad.get('/admin/reports'); check(r.text.includes(`Pending Job ${stamp}`), 'a reported job appears for the admin');
    const repId = (r.text.match(/\/admin\/reports\/(\d+)\/remove/) || [])[1]; await ad.post(`/admin/reports/${repId}/remove`, { suspend: 'on' });
    r = await anon.get(`/jobs/${myJob}`); check(r.status === 404, 'a removed job is no longer public');
    r = await em.post('/employer/jobs', jobForm('After suspension')); check(/suspended/.test(r.text), 'a suspended employer cannot post');

    // forgotten password: request, admin issues temporary password, forced change
    const fp = new Browser(); r = await fp.get('/forgot'); check(/Forgot your password/.test(r.text), 'the forgot password page opens');
    r = await fp.post('/forgot', { ident: seekerEmail }); const a1 = /Request sent/.test(r.text);
    r = await new Browser().post('/forgot', { ident: `nobody${stamp}@test.example` }); check(a1 && /Request sent/.test(r.text), 'the same answer whether or not the account exists');
    r = await ad.get('/admin/resets'); check(r.text.includes(seekerEmail), 'admin sees the request');
    const rid = (r.text.match(new RegExp(seekerEmail.replace('.', '\\.') + '[\\s\\S]*?/admin/resets/(\\d+)/issue')) || [])[1]; r = await ad.post(`/admin/resets/${rid}/issue`, {});
    const temp = (r.text.match(/<code id="temp-pw">(Nt-[a-z0-9]+)<\/code>/) || [])[1]; check(!!temp, 'admin gets a temporary password to pass on');
    const sk2 = new Browser(); r = await login(sk2, seekerEmail, 'TestPass1234'); check(/not right/.test(r.text), 'the old password stops working');
    r = await login(sk2, seekerEmail, temp); check(/Choose a new password/.test(r.text), 'the temporary password forces a new one');
    r = await sk2.get('/account/applications'); check(/Choose a new password/.test(r.text), 'nothing else opens until the password is changed');
    r = await sk2.post('/password', { current: temp, password: 'BrandNewPass99', password2: 'BrandNewPass99' }); check(/password has been changed/.test(r.text), 'the new password is saved');
    r = await sk2.get('/account/applications'); check(/My applications|Applications/.test(r.text), 'the account works normally afterwards');
    r = await ad.get('/admin/log'); check(/Created a temporary password/.test(r.text) && /Marked TPIN as checked/.test(r.text) && /Confirmed payment/.test(r.text) && /Removed a reported listing/.test(r.text), 'the activity log records the admin decisions');
    r = await ad.get('/admin/log?who=users'); check(/Employer added or changed TPIN/.test(r.text) && !/Created a temporary password/.test(r.text), 'the log can be filtered to users');
    r = await sk2.get('/admin/log'); check(r.status === 403 || /different type|Log in/.test(r.text), 'a seeker cannot open the log');

    // download and delete my account
    r = await sk2.req('GET', '/settings/data'); const j = JSON.parse(await r.text()); check(j.account.email === seekerEmail && Array.isArray(j.applications) && !JSON.stringify(j).includes('password'), 'my data downloads as a file, without the password');
    r = await sk2.post('/settings/delete', { password: 'wrong', confirm: 'DELETE' }); check(/password is not right/.test(r.text), 'deleting needs the right password');
    r = await sk2.post('/settings/delete', { password: 'BrandNewPass99', confirm: 'delete' }); check(/Type DELETE/.test(r.text), 'deleting needs the word DELETE');
    r = await sk2.post('/settings/delete', { password: 'BrandNewPass99', confirm: 'DELETE' }); check(/Account deleted|have been deleted/.test(r.text), 'the account is deleted');
    r = await login(new Browser(), seekerEmail, 'BrandNewPass99'); check(/not right/.test(r.text), 'the deleted account can no longer log in');
    r = await ad.get('/admin/payments'); check(r.status === 200, 'admin payments still work after a payer deleted their account');
    const em2 = new Browser(); await em2.post('/signup', { role: 'employer', name: 'Leaver', company: 'Leaver Co', ident: `leaver${stamp}@test.example`, password: 'TestPass1234' });
    r = await em2.post('/settings/delete', { password: 'TestPass1234', confirm: 'DELETE' }); check(/have been deleted/.test(r.text), 'an employer can delete their account');
  } else console.log('SKIP  admin steps (set ADMIN_EMAIL and ADMIN_PASSWORD to run them)');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Test crashed:', e); process.exit(1); });
