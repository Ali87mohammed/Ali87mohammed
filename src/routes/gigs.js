// Gigs (short piece-work jobs), tradesperson profiles, and "request an introduction".
const express = require('express');
const db = require('../db');
const U = require('../lib/util');
const C = require('../lib/constants');
const { needsVerification } = require('../lib/verify');

const router = express.Router();
const signedIn = (req, res, next) => (req.user ? next() : (req.session.returnTo = req.originalUrl, res.redirect('/login?next=1')));
const warn = (req, text) => { req.session.flash = { type: 'warn', text }; };
const ok = (req, text) => { req.session.flash = { type: 'ok', text }; };
const today = () => new Date().toISOString().slice(0, 10);
const isDate = U.isRealDate;
const money0 = (v) => Math.max(0, Math.min(10000000, parseInt(String(v || '0').replace(/\D/g, ''), 10) || 0));
// A tradesperson is listed (and can be found and asked for) when the profile is complete enough to be useful.
const LISTED = "p.suspended=false AND cardinality(p.trades)>0 AND p.town<>'' AND u.phone IS NOT NULL AND u.status='active'";
// Anyone except an admin can post a gig or ask for an introduction.
const clientOnly = (req, res, next) => (req.user.role === 'admin' ? res.status(403).render('error', { title: 'Not available', message: 'Admin accounts cannot post gigs or ask for introductions.' }) : next());
const needVerified = (req, res, next) => {
  if (needsVerification(req.user)) { warn(req, 'Verify your phone or email first. It tells everyone you are a real person.'); req.session.returnTo = req.originalUrl; return res.redirect('/verify'); }
  next();
};

// ---------- the gigs page: gigs wanted, and a tradespeople directory ----------
router.get('/gigs', async (req, res, next) => {
  try {
    const trade = C.TRADES.includes(req.query.trade) ? req.query.trade : '';
    const province = C.PROVINCES.includes(req.query.province) ? req.query.province : '';
    const q = U.clip(req.query.q, 60).toLowerCase();
    const tab = req.query.tab === 'people' ? 'people' : 'gigs';
    let gigs = [], people = [];
    if (tab === 'people') {
      people = await db.many(`SELECT p.id, p.trades, p.town, p.province, p.rate, p.years, p.availability, u.full_name,
          (SELECT count(*)::int FROM trade_work w WHERE w.profile_id=p.id) AS work_count,
          (SELECT count(*)::int FROM intro_requests r WHERE r.profile_id=p.id AND r.outcome='done') AS done_count
        FROM trade_profiles p JOIN users u ON u.id=p.user_id
        WHERE ${LISTED} AND ($1='' OR $1=ANY(p.trades)) AND ($2='' OR p.province=$2)
          AND ($3='' OR strpos(lower(u.full_name||' '||array_to_string(p.trades,' ')||' '||p.town||' '||p.about), $3) > 0)
        ORDER BY (p.availability='Available now') DESC, work_count DESC, p.id LIMIT 60`, [trade, province, q]);
    } else {
      gigs = await db.many(`SELECT g.id, g.title, g.trade, g.town, g.province, g.budget_zmw, g.needed_on, g.status, g.created_at, u.full_name,
          (SELECT count(*)::int FROM gig_quotes x WHERE x.gig_id=g.id AND x.status<>'withdrawn') AS quotes
        FROM gigs g JOIN users u ON u.id=g.user_id
        WHERE g.status IN ('open','taken') AND ($1='' OR g.trade=$1) AND ($2='' OR g.province=$2)
          AND ($3='' OR strpos(lower(g.title||' '||g.trade||' '||g.town||' '||g.description), $3) > 0)
        ORDER BY (g.status='open') DESC, g.created_at DESC LIMIT 60`, [trade, province, q]);
    }
    res.page('gigs/index', { title: 'Gigs and tradespeople', description: 'Find a carpenter, plumber, welder or other tradesperson in Zambia, or find short piece-work jobs. Free to browse.', tab, trade, province, q, gigs, people });
  } catch (e) { next(e); }
});

// ---------- post a gig ----------
router.get('/gigs/new', signedIn, clientOnly, needVerified, (req, res) => {
  res.page('gigs/new', { title: 'Post a gig', values: { phone: req.user.phone ? U.phoneShow(req.user.phone) : '' }, error: null, min: today() });
});
router.post('/gigs/new', signedIn, clientOnly, needVerified, async (req, res, next) => {
  try {
    const b = req.body;
    const values = { title: U.clip(b.title, 80), trade: b.trade, description: U.clip(b.description, 600), town: U.clip(b.town, 60), province: b.province, budget: b.budget, needed_on: b.needed_on, phone: U.clip(b.phone, 30) };
    const fail = (error) => res.status(400).page('gigs/new', { title: 'Post a gig', values, error, min: today() });
    if (values.title.length < 5) return fail('Give the gig a short title, for example "Fit two wooden doors".');
    if (!C.TRADES.includes(values.trade)) return fail('Choose a trade.');
    if (values.description.length < 20) return fail('Describe the work in a sentence or two so tradespeople can price it.');
    if (!values.town || !C.PROVINCES.includes(values.province)) return fail('Add the town and province where the work is.');
    if (!isDate(values.needed_on) || values.needed_on < today()) return fail('Choose the date you need the work done by.');
    const phone = U.normalizePhone(values.phone);
    if (!phone) return fail('Enter a Zambian phone number that tradespeople can call, for example 0971234567.');
    const g = await db.one(`INSERT INTO gigs (user_id, title, trade, description, town, province, budget_zmw, needed_on, phone)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [req.user.id, values.title, values.trade, values.description, values.town, values.province, money0(b.budget), values.needed_on, phone]);
    ok(req, 'Your gig is live.');
    res.redirect(`/gigs/${g.id}`);
  } catch (e) { next(e); }
});

router.get('/gigs/mine', signedIn, async (req, res, next) => {
  try {
    const gigs = await db.many(`SELECT g.*, (SELECT count(*)::int FROM gig_quotes x WHERE x.gig_id=g.id AND x.status<>'withdrawn') AS quotes
      FROM gigs g WHERE g.user_id=$1 AND g.status<>'removed' ORDER BY g.created_at DESC`, [req.user.id]);
    res.page('gigs/mine', { title: 'My gigs', gigs });
  } catch (e) { next(e); }
});

// ---------- one gig ----------
router.get('/gigs/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const g = await db.one('SELECT g.*, u.full_name FROM gigs g JOIN users u ON u.id=g.user_id WHERE g.id=$1', [req.params.id]);
    const mine = !!(g && req.user && g.user_id === req.user.id);
    if (!g || (g.status === 'removed' && !mine && !(req.user && req.user.role === 'admin'))) return res.status(404).page('error', { title: 'Gig not found', message: 'This gig is no longer available.' });
    if (!mine && !(req.user && req.user.role === 'admin')) await db.query('UPDATE gigs SET views=views+1 WHERE id=$1', [g.id]);
    let quotes = [], myQuote = null;
    if (mine) {
      quotes = await db.many(`SELECT q.*, p.id AS trade_id, p.trades, p.town, u.full_name, u.phone
        FROM gig_quotes q JOIN trade_profiles p ON p.id=q.profile_id JOIN users u ON u.id=p.user_id WHERE q.gig_id=$1 AND q.status<>'withdrawn' ORDER BY q.price_zmw, q.created_at`, [g.id]);
    } else if (req.trade) {
      myQuote = await db.one("SELECT * FROM gig_quotes WHERE gig_id=$1 AND profile_id=$2 AND status<>'withdrawn'", [g.id, req.trade.id]);
    }
    res.page('gigs/show', { title: `${g.title} in ${g.town}`, description: `${g.trade} work in ${g.town}, ${g.province}: ${U.clip(g.description, 140)}`, noindex: g.status !== 'open', g, mine, quotes, myQuote, verifyNeeded: !!(req.user && needsVerification(req.user)) });
  } catch (e) { next(e); }
});

router.post('/gigs/:id(\\d{1,9})/quote', signedIn, needVerified, async (req, res, next) => {
  try {
    if (req.user.role !== 'trade' || !req.trade) { warn(req, 'Only tradesperson accounts can send quotes.'); return res.redirect(`/gigs/${req.params.id}`); }
    const g = await db.one("SELECT id, user_id FROM gigs WHERE id=$1 AND status='open'", [req.params.id]);
    if (!g) { warn(req, 'This gig is not taking quotes any more.'); return res.redirect('/gigs'); }
    if (g.user_id === req.user.id) { warn(req, 'You cannot quote on your own gig.'); return res.redirect(`/gigs/${g.id}`); }
    const price = money0(req.body.price);
    if (price < 1) { warn(req, 'Enter your price in kwacha.'); return res.redirect(`/gigs/${g.id}`); }
    const r = await db.one(`INSERT INTO gig_quotes (gig_id, profile_id, price_zmw, note) VALUES ($1,$2,$3,$4)
      ON CONFLICT (gig_id, profile_id) DO UPDATE SET price_zmw=EXCLUDED.price_zmw, note=EXCLUDED.note, status='sent', created_at=now() WHERE gig_quotes.status='withdrawn' RETURNING id`,
      [g.id, req.trade.id, price, U.clip(req.body.note, 300)]);
    if (r) ok(req, 'Quote sent.'); else warn(req, 'You have already sent a quote for this gig.');
    res.redirect(`/gigs/${g.id}`);
  } catch (e) { next(e); }
});
router.post('/gigs/:id(\\d{1,9})/quote/withdraw', signedIn, async (req, res, next) => {
  try {
    if (req.trade) await db.query("UPDATE gig_quotes SET status='withdrawn' WHERE gig_id=$1 AND profile_id=$2 AND status='sent'", [req.params.id, req.trade.id]);
    ok(req, 'Quote withdrawn.');
    res.redirect(`/gigs/${req.params.id}`);
  } catch (e) { next(e); }
});

router.post('/gigs/:id(\\d{1,9})/hire/:qid(\\d{1,9})', signedIn, async (req, res, next) => {
  try {
    const gigId = await db.tx(async (c) => {
      const g = (await c.query("SELECT id FROM gigs WHERE id=$1 AND user_id=$2 AND status='open' FOR UPDATE", [req.params.id, req.user.id])).rows[0];
      const q = g && (await c.query("SELECT id FROM gig_quotes WHERE id=$1 AND gig_id=$2 AND status='sent'", [req.params.qid, g.id])).rows[0];
      if (!q) return null;
      await c.query("UPDATE gig_quotes SET status=CASE WHEN id=$2 THEN 'hired' ELSE 'not_chosen' END WHERE gig_id=$1 AND status IN ('sent','hired')", [g.id, q.id]);
      await c.query("UPDATE gigs SET status='taken' WHERE id=$1", [g.id]);
      return g.id;
    });
    if (!gigId) { warn(req, 'That quote can no longer be hired.'); return res.redirect(`/gigs/${req.params.id}`); }
    ok(req, 'Marked as hired. Call the tradesperson to agree the details.');
    res.redirect(`/gigs/${gigId}`);
  } catch (e) { next(e); }
});
router.post('/gigs/:id(\\d{1,9})/close', signedIn, async (req, res, next) => {
  try { await db.query("UPDATE gigs SET status='closed' WHERE id=$1 AND user_id=$2 AND status='open'", [req.params.id, req.user.id]); ok(req, 'Gig closed.'); res.redirect(`/gigs/${req.params.id}`); } catch (e) { next(e); }
});
router.post('/gigs/:id(\\d{1,9})/reopen', signedIn, async (req, res, next) => {
  try {
    const g = await db.one("UPDATE gigs SET status='open' WHERE id=$1 AND user_id=$2 AND status IN ('closed','taken') RETURNING id", [req.params.id, req.user.id]);
    if (g) await db.query("UPDATE gig_quotes SET status='sent' WHERE gig_id=$1 AND status IN ('hired','not_chosen')", [g.id]);
    ok(req, 'Gig reopened.'); res.redirect(`/gigs/${req.params.id}`);
  } catch (e) { next(e); }
});

// ---------- tradesperson profile ----------
router.get('/trades/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const p = await db.one('SELECT p.*, u.full_name, u.phone, u.phone_verified, u.status AS user_status FROM trade_profiles p JOIN users u ON u.id=p.user_id WHERE p.id=$1', [req.params.id]);
    const owner = !!(p && req.trade && req.trade.id === p.id), admin = !!(req.user && req.user.role === 'admin');
    const listed = !!p && !p.suspended && p.trades.length > 0 && p.town && p.phone && p.user_status === 'active';
    if (!p || (!listed && !owner && !admin)) return res.status(404).page('error', { title: 'Profile not available', message: 'This profile is not available.' });
    const work = await db.many('SELECT id, title, description, town, year, (photo_data IS NOT NULL) AS has_photo FROM trade_work WHERE profile_id=$1 ORDER BY created_at DESC', [p.id]);
    const done = (await db.one("SELECT count(*)::int AS n FROM intro_requests WHERE profile_id=$1 AND outcome='done'", [p.id])).n;
    let intro = null;
    if (req.user && !owner && !admin) intro = await db.one('SELECT * FROM intro_requests WHERE profile_id=$1 AND client_id=$2 ORDER BY created_at DESC LIMIT 1', [p.id, req.user.id]);
    // The number is shown only to a client who has been introduced, and to an admin.
    const showPhone = admin || (!!intro && intro.status === 'introduced');
    res.page('trades/show', { title: `${p.full_name}, ${p.trades.join(' and ') || 'tradesperson'} in ${p.town}`, description: `${p.trades.join(', ')} in ${p.town}. See their past work and ask ${res.locals.siteName} for an introduction.`, noindex: !listed, p, work, done, owner, admin, listed, intro, showPhone, min: today(), values: { phone: req.user && req.user.phone ? U.phoneShow(req.user.phone) : '' }, error: null });
  } catch (e) { next(e); }
});

// Work photos are public. Anything that is not a real image is never stored (see the upload), and is served as an image only.
router.get('/trades/photo/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const w = await db.one('SELECT w.photo_type, w.photo_data FROM trade_work w JOIN trade_profiles p ON p.id=w.profile_id WHERE w.id=$1 AND w.photo_data IS NOT NULL AND p.suspended=false', [req.params.id]);
    if (!w) return res.status(404).end();
    res.set({ 'Content-Type': w.photo_type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=300' }).send(w.photo_data);
  } catch (e) { next(e); }
});

// ---------- request an introduction ----------
router.post('/trades/:id(\\d{1,9})/intro', signedIn, clientOnly, needVerified, async (req, res, next) => {
  try {
    const p = await db.one(`SELECT p.id, p.availability, p.user_id FROM trade_profiles p JOIN users u ON u.id=p.user_id WHERE p.id=$1 AND ${LISTED}`, [req.params.id]);
    if (!p) return res.status(404).page('error', { title: 'Profile not available', message: 'This profile is not available.' });
    const back = `/trades/${p.id}`;
    if (p.user_id === req.user.id) { warn(req, 'This is your own profile.'); return res.redirect(back); }
    if (p.availability === 'Not taking work') { warn(req, 'This tradesperson is not taking requests right now.'); return res.redirect(back); }
    const b = req.body;
    const job = U.clip(b.job, 300), town = U.clip(b.town, 60), phone = U.normalizePhone(b.phone);
    if (job.length < 15) { warn(req, 'Describe the job in a sentence so the tradesperson knows what is needed.'); return res.redirect(back); }
    if (!town) { warn(req, 'Add the town where the work is.'); return res.redirect(back); }
    if (!isDate(b.needed_on) || b.needed_on < today()) { warn(req, 'Choose the date you need the work done by.'); return res.redirect(back); }
    if (!phone) { warn(req, 'Enter a Zambian phone number that can be shared if the tradesperson says YES.'); return res.redirect(back); }
    // Counting the client's open requests and adding the new one happen under a lock on that client, so two requests sent at
    // the same moment cannot both pass the limit.
    const result = await db.tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`intro:${req.user.id}`]);
      const open = (await c.query("SELECT profile_id FROM intro_requests WHERE client_id=$1 AND status IN ('pending','waiting')", [req.user.id])).rows;
      if (open.some((r) => String(r.profile_id) === String(p.id))) return 'dup';
      if (open.length >= C.MAX_OPEN_INTROS) return 'max';
      await c.query('INSERT INTO intro_requests (profile_id, client_id, job, town, needed_on, budget_zmw, phone) VALUES ($1,$2,$3,$4,$5,$6,$7)', [p.id, req.user.id, job, town, b.needed_on, money0(b.budget), phone]);
      return 'ok';
    });
    if (result === 'dup') { warn(req, 'You already have an open request for this tradesperson.'); return res.redirect(back); }
    if (result === 'max') { warn(req, `You have ${C.MAX_OPEN_INTROS} open requests. Wait for a reply before asking again.`); return res.redirect('/introductions'); }
    ok(req, 'Request sent. Ntchito will check it and ask the tradesperson.');
    res.redirect('/introductions');
  } catch (e) { next(e); }
});

router.get('/introductions', signedIn, async (req, res, next) => {
  try {
    const list = await db.many(`SELECT r.*, p.id AS trade_id, p.trades, p.whatsapp, u.full_name AS trade_name, u.phone AS trade_phone
      FROM intro_requests r JOIN trade_profiles p ON p.id=r.profile_id JOIN users u ON u.id=p.user_id WHERE r.client_id=$1 ORDER BY r.created_at DESC`, [req.user.id]);
    res.page('gigs/intros', { title: 'My introductions', list });
  } catch (e) { next(e); }
});
router.post('/introductions/:id(\\d{1,9})/outcome', signedIn, async (req, res, next) => {
  try {
    const v = req.body.went === 'yes' ? 'done' : 'not_done';
    await db.query("UPDATE intro_requests SET outcome=$1 WHERE id=$2 AND client_id=$3 AND status='introduced' AND outcome IS NULL", [v, req.params.id, req.user.id]);
    ok(req, 'Thank you.');
    res.redirect('/introductions');
  } catch (e) { next(e); }
});

module.exports = router;
