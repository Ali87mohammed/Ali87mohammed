// A tradesperson's own pages: profile, work they have done, requests for introductions, and quotes they have sent.
const express = require('express');
const multer = require('multer');
const db = require('../db');
const U = require('../lib/util');
const C = require('../lib/constants');
const { requireRole, csrfCheck } = require('../lib/auth');
const { send } = require('../lib/notify');

const router = express.Router();
router.use(requireRole('trade'));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: C.PHOTO_MAX_BYTES, files: 1 } });
const warn = (req, text) => { req.session.flash = { type: 'warn', text }; };
const ok = (req, text) => { req.session.flash = { type: 'ok', text }; };

async function counts(req) {
  return db.one("SELECT (SELECT count(*)::int FROM intro_requests WHERE profile_id=$1 AND status='waiting') AS waiting", [req.trade.id]);
}

router.get('/', async (req, res, next) => {
  try {
    const listed = !!(req.trade.trades.length && req.trade.town && req.user.phone && !req.trade.suspended);
    res.page('trade/profile', { title: 'My profile', t: req.trade, listed, tab: 'profile', waiting: (await counts(req)).waiting, error: null });
  } catch (e) { next(e); }
});

router.post('/', async (req, res, next) => {
  try {
    const b = req.body;
    const list = [].concat(b.trades || []).filter((x) => C.TRADES.includes(x));
    const town = U.clip(b.town, 60);
    const fail = (error) => res.status(400).page('trade/profile', { title: 'My profile', t: { ...req.trade, trades: list, town, province: b.province || '', rate: U.clip(b.rate, 40), about: U.clip(b.about, 400), years: b.years, availability: b.availability, whatsapp: !!b.whatsapp }, listed: false, tab: 'profile', waiting: 0, error });
    if (!list.length) return fail('Choose at least one trade.');
    if (!town || !C.PROVINCES.includes(b.province)) return fail('Add your town and province.');
    const name = U.clip(b.name, 80);
    if (name) await db.query('UPDATE users SET full_name=$1 WHERE id=$2', [name, req.user.id]);
    const years = parseInt(b.years, 10);
    await db.query(`UPDATE trade_profiles SET trades=$1, town=$2, province=$3, rate=$4, years=$5, availability=$6, about=$7, whatsapp=$8, updated_at=now() WHERE id=$9`,
      [list, town, b.province, U.clip(b.rate, 40), Number.isFinite(years) && years >= 0 && years <= 60 ? years : null, U.oneOf(b.availability, C.TRADE_AVAIL, 'Available now'), U.clip(b.about, 400), !!b.whatsapp, req.trade.id]);
    ok(req, 'Profile saved.');
    res.redirect('/trade');
  } catch (e) { next(e); }
});

// ---------- work I have done ----------
router.get('/work', async (req, res, next) => {
  try {
    const work = await db.many('SELECT id, title, description, town, year, (photo_data IS NOT NULL) AS has_photo FROM trade_work WHERE profile_id=$1 ORDER BY created_at DESC', [req.trade.id]);
    res.page('trade/work', { title: 'Work I have done', t: req.trade, work, tab: 'work', waiting: (await counts(req)).waiting, thisYear: new Date().getFullYear() });
  } catch (e) { next(e); }
});

// The form carries its security token as an ordinary field; it is checked after multer has read the form.
router.post('/work', (req, res, next) => {
  upload.single('photo')(req, res, (err) => {
    req._multerDone = true;
    if (err) { warn(req, err.code === 'LIMIT_FILE_SIZE' ? 'That photo is over 3 MB. Choose a smaller one.' : 'The photo could not be uploaded.'); return res.redirect('/trade/work'); }
    next();
  });
}, csrfCheck, async (req, res, next) => {
  try {
    const b = req.body;
    const title = U.clip(b.title, 80);
    if (title.length < 3) { warn(req, 'Give the job a title, for example "Kitchen cupboards, Chilanga".'); return res.redirect('/trade/work'); }
    let type = null, data = null;
    const f = req.file;
    if (f && f.size) {
      // Check the first bytes, so a renamed file of another kind is refused.
      const h = f.buffer;
      if (h.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) type = 'image/jpeg';
      else if (h.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) type = 'image/png';
      else if (h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP') type = 'image/webp';
      if (!type) { warn(req, 'Choose a JPG, PNG or WebP photo.'); return res.redirect('/trade/work'); }
      data = f.buffer;
    }
    const count = (await db.one('SELECT count(*)::int AS n FROM trade_work WHERE profile_id=$1', [req.trade.id])).n;
    if (count >= 30) { warn(req, 'You can show up to 30 jobs. Remove one to add another.'); return res.redirect('/trade/work'); }
    await db.query('INSERT INTO trade_work (profile_id, title, description, town, year, photo_type, photo_data) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [req.trade.id, title, U.clip(b.description, 300), U.clip(b.town, 60), U.clip(b.year, 4), type, data]);
    ok(req, 'Added to your profile.');
    res.redirect('/trade/work');
  } catch (e) { next(e); }
});
router.post('/work/:id(\\d{1,9})/delete', async (req, res, next) => {
  try { await db.query('DELETE FROM trade_work WHERE id=$1 AND profile_id=$2', [req.params.id, req.trade.id]); ok(req, 'Removed.'); res.redirect('/trade/work'); } catch (e) { next(e); }
});

// ---------- requests for introductions ----------
router.get('/requests', async (req, res, next) => {
  try {
    // Only requests an admin has approved reach the tradesperson.
    const list = await db.many(`SELECT r.id, r.job, r.town, r.needed_on, r.budget_zmw, r.status, r.outcome, r.created_at, r.phone, u.full_name AS client_name
      FROM intro_requests r JOIN users u ON u.id=r.client_id WHERE r.profile_id=$1 AND r.status IN ('waiting','introduced','declined')
      ORDER BY (r.status='waiting') DESC, r.created_at DESC`, [req.trade.id]);
    res.page('trade/requests', { title: 'Introduction requests', t: req.trade, list, tab: 'requests', waiting: list.filter((r) => r.status === 'waiting').length });
  } catch (e) { next(e); }
});
router.post('/requests/:id(\\d{1,9})/yes', async (req, res, next) => {
  try {
    // The answer and the message record are saved together; the text is sent after that, and its result noted afterwards.
    const out = await db.tx(async (c) => {
      const r = (await c.query("UPDATE intro_requests SET status='introduced', decided_at=now() WHERE id=$1 AND profile_id=$2 AND status='waiting' RETURNING client_id, job", [req.params.id, req.trade.id])).rows[0];
      if (!r) return null;
      // The text goes to the number on the client's own account, and only if it has been verified. The number typed on the
      // request form is never texted, so nobody can have a tradesperson's details sent to someone else's phone.
      const cl = (await c.query('SELECT phone, phone_verified FROM users WHERE id=$1', [r.client_id])).rows[0];
      const body = `${req.user.full_name} said YES to your request: "${r.job.slice(0, 80)}". Their number is ${U.phoneShow(req.user.phone)}. Agree the price before work starts.`;
      const n = (await c.query('INSERT INTO notifications (user_id, channel, body, delivered) VALUES ($1,$2,$3,false) RETURNING id', [r.client_id, 'SMS', body])).rows[0];
      return { phone: cl && cl.phone_verified ? cl.phone : null, body, id: n.id };
    });
    if (out) {
      const delivered = out.phone ? await send('sms', out.phone, out.body, null, { secret: true }) : false;
      if (delivered) await db.query('UPDATE notifications SET delivered=true WHERE id=$1', [out.id]).catch((e) => console.error('Could not mark message as delivered:', e.message));
    }
    ok(req, out ? 'Done. Your number was shared with the client.' : 'That request is no longer waiting.');
    res.redirect('/trade/requests');
  } catch (e) { next(e); }
});
router.post('/requests/:id(\\d{1,9})/no', async (req, res, next) => {
  try {
    await db.query("UPDATE intro_requests SET status='declined', decided_at=now() WHERE id=$1 AND profile_id=$2 AND status='waiting'", [req.params.id, req.trade.id]);
    ok(req, 'Declined. Nothing was shared.');
    res.redirect('/trade/requests');
  } catch (e) { next(e); }
});

// ---------- my quotes ----------
router.get('/quotes', async (req, res, next) => {
  try {
    const list = await db.many(`SELECT q.id, q.price_zmw, q.status, q.created_at, g.id AS gig_id, g.title, g.town, g.phone AS gig_phone, u.full_name AS poster
      FROM gig_quotes q JOIN gigs g ON g.id=q.gig_id JOIN users u ON u.id=g.user_id WHERE q.profile_id=$1 AND q.status<>'withdrawn' ORDER BY q.created_at DESC`, [req.trade.id]);
    res.page('trade/quotes', { title: 'My quotes', t: req.trade, list, tab: 'quotes', waiting: (await counts(req)).waiting });
  } catch (e) { next(e); }
});

module.exports = router;
