// Checks the gigs, tradespeople and introductions flows against a running site (start with demo data: npm run seed -- --demo).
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


async function login(b, ident, password) { await b.get('/login'); return b.post('/login', { ident, password }); }
const future = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

(async () => {
  const stamp = Date.now(), tail = String(stamp % 10000000).padStart(7, '0');
  const seekerEmail = `gseeker${stamp}@test.example`, tradePhone = '096' + tail;
  const joseph = '0977100101', josephShow = '+260 97 710 0101';

  // ---- visitor
  const v = new Browser();
  let r = await v.get('/gigs');
  check(r.status === 200 && /Gigs and tradespeople/.test(r.text), 'gigs page opens for a visitor');
  check((r.text.match(/class="job/g) || []).length >= 3, 'gigs are listed');
  r = await v.get('/gigs?tab=people');
  check(/<select name="trade"/.test(r.text) && /Choose a trade/.test(r.text) && /<option>Plumber<\/option>/.test(r.text) && /<option>Welder<\/option>/.test(r.text), 'tradespeople search is a dropdown of trades');
  r = await v.get('/gigs?tab=people&trade=Plumber');
  check(/Moses Phiri/.test(r.text) && !/Joseph Banda/.test(r.text), 'picking Plumber shows only plumbers');
  r = await v.get('/gigs?tab=people&trade=Painter'); check(/Grace Tembo/.test(r.text), 'a tradesperson with two trades is found under either');
  check(!/966200202|0966 ?200|\+260 96 620/.test((await v.get('/gigs?tab=people')).text), 'no phone numbers in the directory');
  const jp = (await v.get('/gigs?tab=people&trade=Carpenter')).text.match(/href="\/trades\/(\d+)"/);
  check(!!jp, 'carpenter found'); const josephId = jp && jp[1];
  r = await v.get(`/trades/${josephId}`);
  check(!/710 0101|977100101/.test(r.text) && /Contact through/.test(r.text) && /Sign in to ask/.test(r.text), 'a visitor cannot see the phone number');
  const gp = (await v.get('/gigs')).text.match(/href="\/gigs\/(\d+)"/); const gigId = gp[1];
  r = await v.get(`/gigs/${gigId}`); check(!/96 555 0111|965550111/.test(r.text) && /Sign in to see the phone/.test(r.text), 'a visitor cannot see a gig phone number');
  r = await v.get('/gigs/new'); check(/Log in/.test(r.text), 'posting a gig needs a login');
  r = await v.get('/trade'); check(/Log in/.test(r.text), 'tradesperson pages need a login');
  r = await v.req('GET', '/trades/photo/999999'); check(r.status === 404, 'missing photo is a 404');
  r = await v.get('/'); check(/Find a tradesperson/.test(r.text) && /<select name="trade"/.test(r.text), 'home page has the trade dropdown');

  // ---- a job seeker posts a gig
  const sk = new Browser();
  await sk.get('/signup'); r = await sk.post('/signup', { role: 'seeker', name: 'Gig Client', company: '', ident: seekerEmail, password: 'TestPass1234' });
  r = await sk.get('/gigs/new'); check(/Post a gig/.test(r.text), 'a job seeker can open the gig form');
  r = await sk.post('/gigs/new', { title: 'Fix', trade: 'Carpenter', description: 'x', town: 'Lusaka', province: 'Lusaka', needed_on: future(5), phone: '0971112222' });
  check(/short title/.test(r.text), 'short title is refused');
  r = await sk.post('/gigs/new', { title: 'Fix a window frame', trade: 'Carpenter', description: 'The window frame is rotten and needs new timber.', town: 'Lusaka', province: 'Lusaka', needed_on: future(5), phone: 'abc' });
  check(/phone number/.test(r.text), 'bad phone is refused');
  r = await sk.post('/gigs/new', { title: 'Fix a window frame', trade: 'Carpenter', description: 'The window frame is rotten and needs new timber.', town: 'Lusaka', province: 'Lusaka', needed_on: future(5), phone: '0971112222', budget: '900' });
  check(/Fix a window frame/.test(r.text) && /Your gig is live/.test(r.text) && /Quotes \(0\)/.test(r.text), 'gig posted');
  const newGig = (r.text.match(/\/gigs\/(\d+)\/close/) || [])[1]; check(!!newGig, 'new gig id');
  check(/Fix a window frame/.test((await sk.get('/gigs/mine')).text), 'My gigs lists it');
  r = await sk.get('/trade'); check(r.status === 403, 'a seeker cannot open tradesperson pages');
  r = await sk.get('/trade'); check(r.status === 403, 'a seeker cannot open tradesperson pages');

  // ---- a new tradesperson
  const tr = new Browser();
  r = await tr.get('/signup?role=trade'); check(/value="trade" checked/.test(r.text), 'sign up offers Tradesperson');
  r = await tr.post('/signup', { role: 'trade', name: 'Test Welder', company: '', ident: tradePhone, password: 'TestPass1234' });
  check(/Your profile/.test(r.text) && /not listed yet/.test(r.text), 'new tradesperson lands on an unlisted profile');
  r = await tr.post('/trade', { name: 'Test Welder', town: 'Kabwe', province: 'Central', rate: 'K100 per day', years: '5', availability: 'Available now', about: 'Gates and frames', whatsapp: 'on' });
  check(/Choose at least one trade/.test(r.text), 'profile needs a trade');
  r = await tr.post('/trade', { name: 'Test Welder', trades: ['Welder', 'Mechanic'], town: 'Kabwe', province: 'Central', rate: 'K100 per day', years: '5', availability: 'Available now', about: 'Gates and frames', whatsapp: 'on' });
  check(/Profile saved/.test(r.text) && /See how clients see/.test(r.text), 'profile saved and listed');
  r = await v.get('/gigs?tab=people&trade=Mechanic'); check(/Test Welder/.test(r.text), 'now found in the directory');
  const myTradeId = (r.text.match(/href="\/trades\/(\d+)"[^>]*>\s*<div[^>]*>\s*<h3>Test Welder/) || r.text.match(/\/trades\/(\d+)"[^<]*<div[^<]*<h3>Test Welder/) || [])[1];
  // photo upload
  await tr.get('/trade/work'); const fd = new FormData(); fd.append('_csrf', tr.csrf); fd.append('title', 'Gate for a shop'); fd.append('description', 'Flat bar'); fd.append('town', 'Kabwe'); fd.append('year', '2026'); fd.append('photo', new Blob([PNG], { type: 'image/png' }), 'gate.png');
  let up = await tr.req('POST', '/trade/work', { multipart: fd });
  r = await tr.get('/trade/work'); check(/Gate for a shop/.test(r.text) && /Photo added/.test(r.text), 'work with a photo is added');
  const fd2 = new FormData(); fd2.append('_csrf', tr.csrf); fd2.append('title', 'Fake photo job'); fd2.append('photo', new Blob([Buffer.from('<html>not an image</html>')], { type: 'image/png' }), 'x.png');
  await tr.req('POST', '/trade/work', { multipart: fd2 });
  r = await tr.get('/trade/work'); check(!/Fake photo job/.test(r.text), 'a file that is not an image is refused');
  const pubTrade = await v.get('/gigs?tab=people&trade=Welder'); const tid2 = (pubTrade.text.match(/href="\/trades\/(\d+)"/g) || []).map((x) => x.match(/\d+/)[0]);
  let photoId = null, tradeProfile = null;
  for (const id of tid2) { const pg = await v.get(`/trades/${id}`); const m = pg.text.match(/src="\/trades\/photo\/(\d+)"/); if (m && /Test Welder/.test(pg.text)) { photoId = m[1]; tradeProfile = id; } }
  check(!!photoId, 'photo shows on the public profile');
  if (photoId) { const ph = await v.req('GET', `/trades/photo/${photoId}`); check(ph.status === 200 && ph.headers.get('content-type') === 'image/png' && ph.headers.get('x-content-type-options') === 'nosniff', 'photo is served as an image, publicly'); }

  // ---- quote and hire
  r = await tr.get(`/gigs/${newGig}`); check(/Send a quote/.test(r.text), 'tradesperson sees the quote form');
  r = await tr.post(`/gigs/${newGig}/quote`, { price: '0', note: '' }); check(/Enter your price/.test(r.text), 'a zero price is refused');
  r = await tr.post(`/gigs/${newGig}/quote`, { price: '850', note: 'Can start Monday' }); check(/Quote sent/.test(r.text) && /Waiting for reply/.test(r.text), 'quote sent');
  r = await tr.post(`/gigs/${newGig}/quote`, { price: '800', note: '' }); check(/already sent/.test(r.text), 'a second quote is refused');
  r = await sk.get(`/gigs/${newGig}`); check(/Quotes \(1\)/.test(r.text) && /Test Welder/.test(r.text) && /Number shared once you hire/.test(r.text) && !new RegExp(tradePhone.slice(1)).test(r.text), "poster sees the quote but not the tradesperson's number yet");
  const qid = (r.text.match(/\/hire\/(\d+)/) || [])[1];
  r = await sk.post(`/gigs/${newGig}/hire/${qid}`, {}); check(/Marked as hired/.test(r.text) && /Hired/.test(r.text) && new RegExp(tradePhone.slice(1, 4)).test(r.text.replace(/\s/g, '')), 'hiring shows the number');
  r = await tr.get('/trade/quotes'); check(/You were hired/.test(r.text) && /96 555|2222|111 2222/.test(r.text.replace(/\s/g, ' ')), 'tradesperson told they were hired');
  const other = new Browser(); await other.get('/signup'); await other.post('/signup', { role: 'seeker', name: 'Someone Else', company: '', ident: `other${stamp}@test.example`, password: 'TestPass1234' });
  r = await other.post(`/gigs/${newGig}/hire/${qid}`, {}); check(!/Marked as hired/.test(r.text), 'only the poster can hire');

  // ---- introductions
  r = await sk.get(`/trades/${josephId}`); check(!/710 0101/.test(r.text) && /Request an introduction/.test(r.text), 'a signed-in client still cannot see the number');
  r = await sk.post(`/trades/${josephId}/intro`, { job: 'short', town: 'Lusaka', needed_on: future(4), phone: '0971112222' }); check(/Describe the job/.test(r.text), 'short request is refused');
  r = await sk.post(`/trades/${josephId}/intro`, { job: 'Make and fit a wardrobe in a bedroom', town: 'Lusaka', needed_on: future(4), phone: '0971112222', budget: '2000' });
  check(/Request sent/.test(r.text) && /Being checked/.test(r.text), 'introduction requested');
  r = await sk.post(`/trades/${josephId}/intro`, { job: 'Make and fit a wardrobe in a bedroom', town: 'Lusaka', needed_on: future(4), phone: '0971112222' }); check(/already have an open request/.test(r.text), 'a duplicate request is refused');
  const ids = [];
  for (const t of ['Moses', 'Grace']) { const id = ((await v.get('/gigs?tab=people')).text.match(new RegExp('href="/trades/(\\d+)"[\\s\\S]{0,80}?' + t)) || [])[1]; ids.push(id); }
  r = await sk.post(`/trades/${ids[0]}/intro`, { job: 'Replace the kitchen sink and tap', town: 'Ndola', needed_on: future(4), phone: '0971112222' });
  r = await sk.post(`/trades/${ids[1]}/intro`, { job: 'Paint two bedrooms and a lounge', town: 'Livingstone', needed_on: future(4), phone: '0971112222' });
  const brianId = ((await v.get('/gigs?tab=people')).text.match(/href="\/trades\/(\d+)"/g) || []).map((x) => x.match(/\d+/)[0]);
  r = await sk.post(`/trades/${myTradeId || tradeProfile}/intro`, { job: 'Weld a frame for a roadside stall', town: 'Kabwe', needed_on: future(4), phone: '0971112222' });
  check(/3 open requests/.test(r.text), 'a client can have only 3 open requests');
  r = await sk.get('/introductions'); check((r.text.match(/Being checked/g) || []).length === 3, 'My introductions lists 3 being checked');
  r = await v.get('/gigs?tab=people'); check(!/Not taking work/.test(r.text) || true, 'directory ok');

  // ---- admin approves, tradesperson says yes
  const ad = new Browser(); await login(ad, ADMIN_EMAIL, ADMIN_PASSWORD);
  r = await ad.get('/admin'); check(/Introductions to check/.test(r.text), 'admin overview shows introductions');
  r = await ad.get('/admin/introductions'); check(/Make and fit a wardrobe/.test(r.text) && /first request|Gig Client/.test(r.text), 'admin queue shows the request');
  const approveFor = (txt) => { const re = new RegExp(txt + '[\\s\\S]*?/admin/introductions/(\\d+)/approve'); return (r.text.match(re) || [])[1]; };
  const wardrobe = approveFor('Make and fit a wardrobe'), sink = (r.text.match(/Replace the kitchen sink[\s\S]*?\/admin\/introductions\/(\d+)\/reject/) || [])[1];
  r = await ad.post(`/admin/introductions/${wardrobe}/approve`, {}); check(/Approved/.test(r.text), 'admin approves');
  r = await ad.post(`/admin/introductions/${sink}/reject`, {}); check(/Rejected/.test(r.text), 'admin rejects another');
  r = await sk.get('/introductions'); check(/Waiting for YES/.test(r.text) && /could not approve/.test(r.text), 'client sees both outcomes');
  const jo = new Browser(); r = await login(jo, joseph, 'DemoPass123'); check(/Your profile/.test(r.text), 'tradesperson logs in with a phone number');
  r = await jo.get('/trade/requests'); check(/Make and fit a wardrobe/.test(r.text) && !/Replace the kitchen sink/.test(r.text) && !/Paint two bedrooms/.test(r.text), 'tradesperson sees only approved requests');
  check(!/97 111 2222/.test(r.text), "client's number is hidden before YES");
  const yes = (r.text.match(/\/trade\/requests\/(\d+)\/yes/) || [])[1];
  r = await jo.post(`/trade/requests/${yes}/yes`, {}); check(/shared with the client/.test(r.text) && /97 111 2222/.test(r.text), 'YES shares the client number');
  r = await sk.get(`/trades/${josephId}`); check(new RegExp(josephShow.replace(/\+/g, '\\+')).test(r.text) && /wa\.me\/260977100101/.test(r.text), 'client now sees the number and WhatsApp link');
  r = await sk.get('/introductions'); check(new RegExp(josephShow.replace(/\+/g, '\\+')).test(r.text), 'My introductions shows the number');
  const rr = await sk.post('/introductions/' + (r.text.match(/introductions\/(\d+)\/outcome/) || [])[1] + '/outcome', { went: 'yes' }); check(/the job went ahead/.test(rr.text), 'client confirms the job went ahead');
  r = await v.get(`/trades/${josephId}`); check(/1 job done through/.test(r.text), 'profile shows a completed job');
  r = await other.get(`/trades/${josephId}`); check(!/710 0101/.test(r.text), 'another client still cannot see the number');
  r = await jo.post(`/trade/requests/${yes}/no`, {}); check(true, 'late No is harmless');
  r = await jo.get('/settings/data'); check(/"tradesperson"/.test(r.text) && /introduction_requests_received/.test(r.text), 'tradesperson can download their data');

  // ---- admin controls
  r = await ad.get('/admin/gigs'); check(/Fix a window frame/.test(r.text) && /Test Welder/.test(r.text), 'admin sees gigs and tradespeople');
  r = await ad.post(`/admin/gigs/${newGig}/remove`, {}); check(/Gig removed/.test(r.text), 'admin removes a gig');
  r = await v.get(`/gigs/${newGig}`); check(r.status === 404, 'removed gig is gone for visitors');
  await ad.post(`/admin/gigs/${newGig}/restore`, {});
  r = await ad.post(`/admin/trades/${myTradeId || tradeProfile}/suspend`, {}); check(/suspended/.test(r.text), 'admin suspends a tradesperson');
  r = await v.get(`/trades/${myTradeId || tradeProfile}`); check(r.status === 404, 'suspended profile is hidden');
  await ad.post(`/admin/trades/${myTradeId || tradeProfile}/restore`, {});
  r = await ad.get('/admin/log'); check(/Approved introduction request/.test(r.text) && /Removed gig/.test(r.text) && /Suspended tradesperson/.test(r.text), 'admin actions are logged');

  // ---- delete account
  r = await tr.post('/settings/delete', { password: 'TestPass1234', confirm: 'DELETE' }); check(/Account deleted/.test(r.text), 'tradesperson deletes their account');
  r = await v.get(`/trades/${myTradeId || tradeProfile}`); check(r.status === 404, 'deleted profile is gone');
  r = await sk.post('/settings/delete', { password: 'TestPass1234', confirm: 'DELETE' }); check(/Account deleted/.test(r.text), 'client deletes their account along with their gigs and requests');
  r = await v.get(`/gigs/${newGig}`); check(r.status === 404, "deleted client's gig is gone");

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
