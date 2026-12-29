const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const U = require('../lib/util');
const { applyToJob } = require('../lib/apply');
const { needsVerification } = require('../lib/verify');
const PW = require('../lib/passwords');

const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 11);
const home = (role) => (role === 'employer' ? '/employer' : role === 'admin' ? '/admin' : role === 'trade' ? '/trade' : '/account');

function renderForm(res, view, data) {
  return res.page(view, { title: view === 'signup' ? 'Create your account' : 'Log in', values: {}, error: null, note: '', ...data });
}

// Logs the person in, then finishes anything they were doing before (like applying).
function startSession(req, res, user, next) {
  const returnTo = req.session.returnTo; const applyJob = req.session.applyJob;
  req.session.regenerate(async (err) => {
    if (err) return next(err);
    req.session.userId = user.id;
    try {
      let target = home(user.role);
      const full = await db.one('SELECT id, role, email_verified, phone_verified, must_change_password FROM users WHERE id=$1', [user.id]);
      if (full.must_change_password) target = '/password';
      else if (user.role === 'seeker' && applyJob) {
        const profile = await db.one('SELECT id FROM seeker_profiles WHERE user_id=$1', [user.id]);
        const out = await applyToJob(profile, applyJob, '', full);
        req.session.flash = { type: out.ok ? 'ok' : 'warn', text: out.text };
        if (out.verify) { req.session.applyJob = applyJob; target = '/verify'; } else target = `/jobs/${applyJob}`;
      } else if (needsVerification(full)) {
        target = '/verify';
      } else if (returnTo && /^\/[^/\\]/.test(returnTo)) {
        target = returnTo;
      }
      req.session.save(() => res.redirect(target));
    } catch (e) { next(e); }
  });
}

router.get('/signup', (req, res) => {
  if (req.user) return res.redirect(home(req.user.role));
  const role = ['employer', 'trade'].includes(req.query.role) ? req.query.role : 'seeker';
  renderForm(res, 'signup', { values: { role }, note: req.session.applyJob ? 'Create your account and your application will be sent straight away.' : '' });
});

router.post('/signup', async (req, res, next) => {
  try {
    const b = req.body;
    const role = ['employer', 'trade'].includes(b.role) ? b.role : 'seeker';
    const name = U.clip(b.name, 80), company = U.clip(b.company, 120), ident = U.clip(b.ident, 120), pw = String(b.password || '');
    const values = { role, name, company, ident };
    const fail = (error) => renderForm(res.status(400), 'signup', { values, error });
    if (!name) return fail('Enter your full name.');
    if (role === 'employer' && !company) return fail('Enter your company or organisation name.');
    let email = null, phone = null;
    if (U.isEmail(ident)) email = ident.toLowerCase(); else phone = U.normalizePhone(ident);
    if (!email && !phone) return fail('Enter a valid email address or a Zambian phone number, for example 0971234567.');
    const pwProblem = PW.problem(pw);
    if (pwProblem) return fail(pwProblem);
    const exists = await db.one('SELECT 1 FROM users WHERE ($1::citext IS NOT NULL AND email=$1) OR ($2::text IS NOT NULL AND phone=$2)', [email, phone]);
    if (exists) return fail('An account with that email or phone number already exists. Try logging in.');

    const hash = await bcrypt.hash(pw, 11);
    let user;
    try {
      user = await db.tx(async (c) => {
        const u = (await c.query('INSERT INTO users (role, email, phone, password_hash, full_name) VALUES ($1,$2,$3,$4,$5) RETURNING id, role', [role, email, phone, hash, name])).rows[0];
        if (role === 'seeker') {
          await c.query('INSERT INTO seeker_profiles (user_id) VALUES ($1)', [u.id]);
        } else if (role === 'trade') {
          await c.query('INSERT INTO trade_profiles (user_id) VALUES ($1)', [u.id]);
        } else {
          const emp = (await c.query('INSERT INTO employers (name) VALUES ($1) RETURNING id', [company])).rows[0];
          await c.query("INSERT INTO employer_members (employer_id, user_id, role) VALUES ($1,$2,'owner')", [emp.id, u.id]);
        }
        return u;
      });
    } catch (e) {
      // Two sign-ups with the same email or number at the same moment: the database's unique rule catches the second one.
      if (e.code === '23505') return fail('An account with that email or phone number already exists. Try logging in.');
      throw e;
    }
    startSession(req, res, user, next);
  } catch (e) { next(e); }
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(home(req.user.role));
  renderForm(res, 'login', { note: req.session.applyJob ? 'Log in and your application will be sent straight away.' : '' });
});

router.post('/login', async (req, res, next) => {
  try {
    const ident = U.clip(req.body.ident, 120), pw = String(req.body.password || '');
    // One message for every kind of failure, so it never reveals whether an account exists or is paused.
    const fail = () => renderForm(res.status(400), 'login', { values: { ident }, error: `That email, phone number or password is not right. After ${PW.MAX_FAILS} wrong tries in a row an account pauses for ${PW.LOCK_MINUTES} minutes.` });
    const phone = U.isEmail(ident) ? null : U.normalizePhone(ident);
    const user = await db.one(`SELECT id, role, password_hash, status, must_change_password, temp_expires_at, (temp_expires_at IS NOT NULL AND temp_expires_at < now()) AS temp_expired,
        (locked_until IS NOT NULL AND locked_until > now()) AS locked
      FROM users WHERE ($1::citext IS NOT NULL AND email=$1) OR ($2::text IS NOT NULL AND phone=$2)`, [U.isEmail(ident) ? ident : null, phone]);
    // Always compare against a hash (a dummy one when there is no account), so the response time does not reveal who has an account.
    const ok = await bcrypt.compare(pw, user ? user.password_hash : DUMMY_HASH);
    if (!user) return fail();
    if (user.locked) return fail(); // no new try counts while paused
    if (!ok) {
      await db.query(`UPDATE users SET
          failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
          locked_until  = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
        WHERE id=$1`, [user.id, PW.MAX_FAILS, PW.LOCK_MINUTES]);
      return fail();
    }
    if (user.must_change_password && user.temp_expired) return renderForm(res.status(400), 'login', { values: { ident }, error: 'That temporary password has expired. Ask the site admin for a new one.' });
    if (user.status !== 'active') return renderForm(res.status(403), 'login', { values: { ident }, error: 'This account has been suspended. Contact support.' });
    await db.query('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1 AND (failed_logins<>0 OR locked_until IS NOT NULL)', [user.id]);
    startSession(req, res, user, next);
  } catch (e) { next(e); }
});

router.post('/logout', (req, res) => req.session.destroy(() => { res.clearCookie('ntchito.sid'); res.redirect('/'); }));

// Visitors who press Apply are sent here: sign up or log in first, then the application is sent.
router.get('/apply/:id(\\d{1,9})', (req, res) => {
  if (req.user && req.user.role === 'seeker') return res.redirect(`/jobs/${req.params.id}`);
  if (req.user) return res.redirect(`/jobs/${req.params.id}`);
  req.session.applyJob = Number(req.params.id);
  res.redirect('/signup');
});

module.exports = router;
