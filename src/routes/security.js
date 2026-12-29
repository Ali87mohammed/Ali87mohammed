// Verification codes, forgotten passwords, password change, and "my data" (download and delete).
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const U = require('../lib/util');
const cfg = require('../lib/config');
const audit = require('../lib/audit');
const { applyToJob } = require('../lib/apply');
const V = require('../lib/verify');
const PW = require('../lib/passwords');

const router = express.Router();
const signedIn = (req, res, next) => (req.user ? next() : (req.session.returnTo = req.originalUrl, res.redirect('/login?next=1')));
const warn = (req, text) => { req.session.flash = { type: 'warn', text }; };
const homeFor = (role) => (role === 'employer' ? '/employer' : role === 'admin' ? '/admin' : role === 'trade' ? '/trade' : '/account/applications');
const ok = (req, text) => { req.session.flash = { type: 'ok', text }; };

// ---------- verify a phone number or email ----------
router.get('/verify', signedIn, async (req, res, next) => {
  try {
    const u = req.user;
    if (u.role === 'admin') return res.redirect('/admin');
    const kind = V.pickKind(u, req.query.kind);
    const pending = await db.one('SELECT 1 FROM verification_codes WHERE user_id=$1 AND kind=$2 AND expires_at > now()', [u.id, kind]);
    let sentNote = '';
    // The first code is sent when the page opens, for a smooth sign-up. A page on another website cannot trigger it: the browser
    // labels such a request "cross-site" and it is ignored. Further codes are sent only by the button (a POST).
    if (!pending && !V.isVerified(u) && req.get('sec-fetch-site') !== 'cross-site') {
      const out = await V.issueCode(u, kind);
      if (out.ok) { if (cfg.showCodes) req.session.demoCode = out.code; sentNote = out.delivered ? '' : 'nogateway'; }
      else if (!out.wait) warn(req, out.text);
    }
    res.page('verify', { title: 'Verify your contact', kind, u, verified: V.isVerified(u), demoCode: cfg.showCodes ? req.session.demoCode : null, required: cfg.requireVerification, sentNote, hasGateway: cfg.hasSms || cfg.hasEmail, applyJob: req.session.applyJob || null });
  } catch (e) { next(e); }
});

router.post('/verify/send', signedIn, async (req, res, next) => {
  try {
    const kind = V.pickKind(req.user, req.body.kind);
    const out = await V.issueCode(req.user, kind);
    if (out.ok) { if (cfg.showCodes) req.session.demoCode = out.code; ok(req, 'Code sent.'); } else warn(req, out.text);
    res.redirect(`/verify?kind=${kind}`);
  } catch (e) { next(e); }
});

router.post('/verify/check', signedIn, async (req, res, next) => {
  try {
    const kind = V.pickKind(req.user, req.body.kind);
    const out = await V.checkCode(req.user, kind, req.body.code);
    if (!out.ok) { warn(req, out.text); return res.redirect(`/verify?kind=${kind}`); }
    delete req.session.demoCode;
    const jobId = req.session.applyJob;
    if (jobId && req.user.role === 'seeker') {
      delete req.session.applyJob;
      const full = await db.one('SELECT id, role, email_verified, phone_verified FROM users WHERE id=$1', [req.user.id]);
      const res2 = await applyToJob(req.profile, jobId, '', full);
      ok(req, res2.ok ? `Verified. ${res2.text}` : `Verified. ${res2.text}`);
      return res.redirect(`/jobs/${jobId}`);
    }
    ok(req, 'Verified. Thank you.');
    res.redirect(homeFor(req.user.role));
  } catch (e) { next(e); }
});

// ---------- forgot password (an admin helps) ----------
router.get('/forgot', (req, res) => res.page('forgot', { title: 'Forgot your password', done: false, error: null }));
router.post('/forgot', async (req, res, next) => {
  try {
    const ident = U.clip(req.body.ident, 120);
    if (!ident) return res.status(400).page('forgot', { title: 'Forgot your password', done: false, error: 'Enter the email or phone number on your account.' });
    const phone = U.isEmail(ident) ? null : U.normalizePhone(ident);
    const user = await db.one('SELECT id FROM users WHERE ($1::citext IS NOT NULL AND email=$1) OR ($2::text IS NOT NULL AND phone=$2)', [U.isEmail(ident) ? ident : null, phone]);
    const dup = user ? await db.one("SELECT 1 FROM password_resets WHERE user_id=$1 AND status='open'", [user.id]) : null;
    // Requests for unknown accounts are not stored (nobody could act on them, and the queue could be flooded). The reply is the same.
    if (user && !dup) await db.query('INSERT INTO password_resets (user_id, ident) VALUES ($1,$2)', [user.id, ident]);
    // The same answer whether or not an account exists, so nobody can use this page to find out who has one.
    res.page('forgot', { title: 'Request sent', done: true, error: null });
  } catch (e) { next(e); }
});

// ---------- change password (also used after a temporary password) ----------
router.get('/password', signedIn, (req, res) => res.page('password', { title: 'Choose a new password', error: null, forced: req.user.must_change_password }));
router.post('/password', signedIn, async (req, res, next) => {
  try {
    const forced = req.user.must_change_password;
    const fail = (error) => res.status(400).page('password', { title: 'Choose a new password', error, forced });
    const row = await db.one('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
    const cur = String(req.body.current || ''), a = String(req.body.password || ''), b = String(req.body.password2 || '');
    if (!(await bcrypt.compare(cur, row.password_hash))) return fail(forced ? 'The temporary password is not right.' : 'Your current password is not right.');
    const pwProblem = PW.problem(a);
    if (pwProblem) return fail(pwProblem);
    if (a !== b) return fail('The two new passwords do not match.');
    if (a === cur) return fail('Choose a password different from the one you were given.');
    const newHash = await bcrypt.hash(a, 11);
    await db.tx(async (c) => {
      await c.query('UPDATE users SET password_hash=$1, must_change_password=false, temp_expires_at=NULL, failed_logins=0, locked_until=NULL WHERE id=$2', [newHash, req.user.id]);
      // Anyone else signed in with the old password (another phone, someone who saw the old password) is signed out.
      await c.query("DELETE FROM session WHERE sess->>'userId' = $1 AND sid <> $2", [String(req.user.id), req.sessionID]);
      await audit.logTx(c, req, 'Changed password', `${req.user.role} #${req.user.id}`);
    });
    ok(req, 'Your password has been changed.');
    res.redirect(homeFor(req.user.role));
  } catch (e) { next(e); }
});

// ---------- settings: contacts, my data ----------
router.get('/settings', signedIn, async (req, res, next) => {
  try {
    const emp = req.employer || null;
    res.page('settings', { title: 'Settings', u: req.user, verifiedAny: V.isVerified(req.user), required: cfg.requireVerification, emp, error: null });
  } catch (e) { next(e); }
});

router.post('/settings/contact', signedIn, async (req, res, next) => {
  try {
    const kind = req.body.kind === 'email' ? 'email' : 'phone';
    const raw = U.clip(req.body.value, 120);
    const val = kind === 'email' ? (U.isEmail(raw) ? raw.toLowerCase() : null) : U.normalizePhone(raw);
    if (!val) { warn(req, kind === 'email' ? 'That email address does not look right.' : 'Enter a Zambian phone number, for example 0971234567.'); return res.redirect('/settings'); }
    const taken = await db.one(`SELECT id FROM users WHERE ${kind}=$1 AND id<>$2`, [val, req.user.id]);
    if (taken) { warn(req, 'That contact is already used on another account.'); return res.redirect('/settings'); }
    // Change the contact and make any code sent for the old one useless, in a single step. The rows stay, so they still count toward the hourly limit.
    try { await db.tx(async (c) => {
      await c.query(`UPDATE users SET ${kind}=$1, ${kind}_verified=false WHERE id=$2`, [val, req.user.id]);
      await c.query('UPDATE verification_codes SET attempts=5, expires_at=LEAST(expires_at, now()) WHERE user_id=$1 AND kind=$2', [req.user.id, kind]);
    }); } catch (e) { if (e.code === '23505') { warn(req, 'That contact is already used on another account.'); return res.redirect('/settings'); } throw e; }
    res.redirect(`/verify?kind=${kind}&send=1`);
  } catch (e) { next(e); }
});

router.get('/settings/data', signedIn, async (req, res, next) => {
  try {
    const u = req.user; const out = { exported_on: new Date().toISOString(), account: { role: u.role, name: u.full_name, email: u.email, phone: u.phone, email_verified: u.email_verified, phone_verified: u.phone_verified } };
    if (u.role === 'seeker') {
      const p = await db.one('SELECT id, town, province, headline, stage, course, graduation, cv_template, cv_file_name, discoverable, profession_id, years_experience, featured_until, updated_at FROM seeker_profiles WHERE user_id=$1', [u.id]);
      out.profile = p;
      out.skills = (await db.many('SELECT s.name::text AS name FROM profile_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.profile_id=$1', [p.id])).map((x) => x.name);
      out.experience = await db.many('SELECT job_title, employer, period, description FROM work_experience WHERE profile_id=$1', [p.id]);
      out.education = await db.many('SELECT institution, qualification, year FROM education WHERE profile_id=$1', [p.id]);
      out.applications = await db.many('SELECT j.title AS job, e.name AS employer, a.status, a.applied_at, a.cover_note FROM applications a JOIN jobs j ON j.id=a.job_id JOIN employers e ON e.id=j.employer_id WHERE a.profile_id=$1 ORDER BY a.applied_at', [p.id]);
      out.saved_jobs = await db.many('SELECT j.title FROM saved_jobs s JOIN jobs j ON j.id=s.job_id WHERE s.profile_id=$1', [p.id]);
      out.alerts = await db.many('SELECT c.name AS category, a.province, a.channels FROM job_alerts a LEFT JOIN categories c ON c.id=a.category_id WHERE a.profile_id=$1', [p.id]);
      out.messages_sent_to_you = await db.many('SELECT channel, body, created_at FROM notifications WHERE user_id=$1 ORDER BY created_at', [u.id]);
    } else if (u.role === 'employer' && req.employer) {
      const e = req.employer;
      out.employer = { name: e.name, description: e.description, town: e.town, province: e.province, website: e.website, registration_number: e.registration_number, tpin: e.tpin, tpin_status: e.tpin_status, verified: e.verified };
      out.jobs = await db.many('SELECT title, town, province, job_type, status, closes_on, created_at, (SELECT count(*)::int FROM applications a WHERE a.job_id=j.id) AS applications FROM jobs j WHERE employer_id=$1 ORDER BY created_at', [e.id]);
    }
    else if (u.role === 'trade' && req.trade) {
      const t = req.trade;
      out.tradesperson = { trades: t.trades, town: t.town, province: t.province, rate: t.rate, years: t.years, availability: t.availability, about: t.about, whatsapp: t.whatsapp };
      out.work_shown = await db.many('SELECT title, description, town, year, (photo_data IS NOT NULL) AS has_photo FROM trade_work WHERE profile_id=$1 ORDER BY created_at', [t.id]);
      out.quotes_sent = await db.many('SELECT g.title AS gig, q.price_zmw, q.status, q.created_at FROM gig_quotes q JOIN gigs g ON g.id=q.gig_id WHERE q.profile_id=$1 ORDER BY q.created_at', [t.id]);
      out.introduction_requests_received = await db.many("SELECT job, town, status, created_at FROM intro_requests WHERE profile_id=$1 ORDER BY created_at", [t.id]);
    }
    out.gigs_posted = await db.many('SELECT title, trade, town, status, created_at FROM gigs WHERE user_id=$1 ORDER BY created_at', [u.id]);
    out.introduction_requests_sent = await db.many('SELECT r.job, r.town, r.status, r.outcome, r.created_at FROM intro_requests r WHERE r.client_id=$1 ORDER BY r.created_at', [u.id]);
    out.payments = await db.many('SELECT reference, purpose, amount_zmw, method, provider_ref, status, created_at FROM payments WHERE user_id=$1 ORDER BY created_at', [u.id]);
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="my-ntchito-data.json"', 'X-Content-Type-Options': 'nosniff' }).send(JSON.stringify(out, null, 2));
  } catch (e) { next(e); }
});

router.post('/settings/delete', signedIn, async (req, res, next) => {
  try {
    const u = req.user;
    if (u.role === 'admin') { warn(req, 'Admin accounts cannot be deleted here.'); return res.redirect('/settings'); }
    const row = await db.one('SELECT password_hash FROM users WHERE id=$1', [u.id]);
    if (String(req.body.confirm || '').trim() !== 'DELETE') { warn(req, 'Type DELETE in capital letters to confirm.'); return res.redirect('/settings'); }
    if (!(await bcrypt.compare(String(req.body.password || ''), row.password_hash))) { warn(req, 'Your password is not right.'); return res.redirect('/settings'); }
    await db.tx(async (c) => {
      await c.query('DELETE FROM messages WHERE sender_id=$1', [u.id]);
      if (u.role === 'employer') await c.query("DELETE FROM employers WHERE id IN (SELECT employer_id FROM employer_members WHERE user_id=$1 AND role='owner')", [u.id]);
      await c.query('DELETE FROM users WHERE id=$1', [u.id]);
      await c.query("DELETE FROM session WHERE sess->>'userId' = $1", [String(u.id)]);
      await c.query('INSERT INTO audit_log (actor_id, actor_name, actor_role, action, target) VALUES ($1,$2,$3,$4,$5)', [null, '', u.role, 'Account deleted by its owner', `${u.role} #${u.id}`]);
    });
    req.session.destroy(() => { res.clearCookie('ntchito.sid'); res.locals.user = null; res.locals.employer = null; res.locals.profile = null; res.page('error', { title: 'Account deleted', message: 'Your account and its details have been deleted. Payment records are kept for accounting, without your name. You are welcome back any time.' }); });
  } catch (e) { next(e); }
});

module.exports = router;
