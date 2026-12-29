const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db');
const audit = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const { applyPayment, PayError } = require('../lib/plan');
const U = require('../lib/util');
const { send } = require('../lib/notify');

const router = express.Router();
router.use(requireRole('admin'));

router.get('/', async (req, res, next) => {
  try {
    const s = await db.one(`SELECT
      (SELECT count(*) FROM jobs WHERE status='live' AND closes_on >= CURRENT_DATE)::int AS live_jobs,
      (SELECT count(*) FROM jobs WHERE status='pending')::int AS pending_jobs,
      (SELECT count(*) FROM reports WHERE status='open')::int AS open_reports,
      (SELECT count(*) FROM password_resets WHERE status='open')::int AS open_resets,
      (SELECT count(*) FROM employers WHERE tpin_status='pending')::int AS pending_tpins,
      (SELECT count(*) FROM payments WHERE status='pending' AND provider_ref <> '')::int AS pending_payments,
      (SELECT count(*) FROM intro_requests WHERE status='pending')::int AS pending_intros,
      (SELECT count(*) FROM gigs WHERE status='open')::int AS open_gigs,
      (SELECT count(*) FROM applications)::int AS applications,
      (SELECT count(*) FROM users WHERE role='seeker')::int AS seekers,
      (SELECT count(*) FROM employers WHERE verified)::int AS employers,
      (SELECT COALESCE(sum(amount_zmw),0) FROM payments WHERE status='confirmed')::int AS revenue`);
    res.page('admin/index', { title: 'Admin', s });
  } catch (e) { next(e); }
});

// ---------- listings waiting for review ----------
router.get('/jobs', async (req, res, next) => {
  try {
    const jobs = await db.many(`SELECT j.*, e.name AS employer_name, e.verified, e.registration_number, e.website, c.name AS category, u.email AS owner_email, u.phone AS owner_phone
      FROM jobs j JOIN employers e ON e.id=j.employer_id JOIN categories c ON c.id=j.category_id
      JOIN employer_members m ON m.employer_id=e.id JOIN users u ON u.id=m.user_id
      WHERE j.status='pending' ORDER BY j.created_at`);
    res.page('admin/jobs', { title: 'Listings to review', jobs });
  } catch (e) { next(e); }
});
// Every admin change below runs in one transaction together with its activity-log line: both are saved or neither is.
router.post('/jobs/:id(\\d{1,9})/approve', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const j = (await c.query("UPDATE jobs SET status='live', published_at=now() WHERE id=$1 AND status='pending' RETURNING employer_id, title", [req.params.id])).rows[0];
      if (!j) return;
      await c.query('UPDATE employers SET verified=true WHERE id=$1', [j.employer_id]);
      await audit.logTx(c, req, 'Approved listing and verified employer', j.title);
    });
    req.session.flash = { type: 'ok', text: 'Listing approved and employer verified.' };
    res.redirect('/admin/jobs');
  } catch (e) { next(e); }
});
router.post('/jobs/:id(\\d{1,9})/reject', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const j = (await c.query("UPDATE jobs SET status='rejected' WHERE id=$1 AND status='pending' RETURNING title", [req.params.id])).rows[0];
      if (j) await audit.logTx(c, req, 'Rejected listing', j.title);
    });
    req.session.flash = { type: 'ok', text: 'Listing rejected.' };
    res.redirect('/admin/jobs');
  } catch (e) { next(e); }
});

// ---------- reports ----------
router.get('/reports', async (req, res, next) => {
  try {
    const reports = await db.many(`SELECT r.*, j.title, j.status AS job_status, e.id AS employer_id, e.name AS employer_name, e.suspended
      FROM reports r JOIN jobs j ON j.id=r.job_id JOIN employers e ON e.id=j.employer_id WHERE r.status='open' ORDER BY r.created_at`);
    res.page('admin/reports', { title: 'Reported listings', reports });
  } catch (e) { next(e); }
});
router.post('/reports/:id(\\d{1,9})/remove', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const r = (await c.query("UPDATE reports SET status='removed' WHERE id=$1 AND status='open' RETURNING job_id", [req.params.id])).rows[0];
      if (!r) return;
      const j = (await c.query("UPDATE jobs SET status='removed' WHERE id=$1 RETURNING title", [r.job_id])).rows[0];
      await audit.logTx(c, req, 'Removed a reported listing', j && j.title);
      if (req.body.suspend === 'on') {
        const e = (await c.query('UPDATE employers SET suspended=true WHERE id=(SELECT employer_id FROM jobs WHERE id=$1) RETURNING name', [r.job_id])).rows[0];
        await audit.logTx(c, req, 'Suspended employer', e && e.name);
      }
    });
    req.session.flash = { type: 'ok', text: 'Listing removed.' };
    res.redirect('/admin/reports');
  } catch (e) { next(e); }
});
router.post('/reports/:id(\\d{1,9})/dismiss', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const r = (await c.query("UPDATE reports SET status='dismissed' WHERE id=$1 AND status='open' RETURNING job_id", [req.params.id])).rows[0];
      if (!r) return;
      const j = (await c.query('SELECT title FROM jobs WHERE id=$1', [r.job_id])).rows[0];
      await audit.logTx(c, req, 'Dismissed a report', j && j.title);
    });
    res.redirect('/admin/reports');
  } catch (e) { next(e); }
});

// ---------- payments ----------
router.get('/payments', async (req, res, next) => {
  try {
    const sel = `SELECT p.*, u.full_name, u.email, u.phone, pl.name AS plan_name, j.title AS job_title, c.name AS category_name
      FROM payments p LEFT JOIN users u ON u.id=p.user_id LEFT JOIN plans pl ON pl.id=p.plan_id LEFT JOIN jobs j ON j.id=p.job_id LEFT JOIN categories c ON c.id=p.category_id`;
    const [pending, awaiting, recent] = await Promise.all([
      db.many(`${sel} WHERE p.status='pending' AND p.provider_ref <> '' ORDER BY p.created_at`),
      db.many(`${sel} WHERE p.status='pending' AND p.provider_ref = '' ORDER BY p.created_at DESC LIMIT 20`),
      db.many(`${sel} WHERE p.status <> 'pending' ORDER BY COALESCE(p.confirmed_at, p.created_at) DESC LIMIT 20`)
    ]);
    res.page('admin/payments', { title: 'Payments', pending, awaiting, recent });
  } catch (e) { next(e); }
});
router.post('/payments/:id(\\d{1,9})/confirm', async (req, res, next) => {
  try {
    const out = await db.tx(async (c) => {
      const pay = (await c.query("SELECT * FROM payments WHERE id=$1 AND status='pending' FOR UPDATE", [req.params.id])).rows[0];
      if (!pay) return { state: 'handled' };
      if (!pay.user_id) {
        await c.query("UPDATE payments SET status='rejected' WHERE id=$1", [pay.id]);
        await audit.logTx(c, req, 'Rejected payment (payer deleted their account)', `${pay.reference}, K${pay.amount_zmw}`);
        return { state: 'orphan' };
      }
      await applyPayment(c, pay);
      await c.query("UPDATE payments SET status='confirmed', confirmed_at=now() WHERE id=$1", [pay.id]);
      await audit.logTx(c, req, 'Confirmed payment', `${pay.reference}, K${pay.amount_zmw}`);
      return { state: 'done' };
    });
    req.session.flash = out.state === 'orphan'
      ? { type: 'warn', text: 'The person who paid has deleted their account, so this payment was marked rejected. Refund them by hand if needed.' }
      : { type: 'ok', text: out.state === 'done' ? 'Payment confirmed and activated.' : 'That payment was already handled.' };
    res.redirect('/admin/payments');
  } catch (e) {
    if (e instanceof PayError) { req.session.flash = { type: 'warn', text: `Could not activate this payment: ${e.message} Reject it and refund by hand if needed.` }; return res.redirect('/admin/payments'); }
    next(e);
  }
});
router.post('/payments/:id(\\d{1,9})/reject', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const p = (await c.query("UPDATE payments SET status='rejected' WHERE id=$1 AND status='pending' RETURNING reference, amount_zmw", [req.params.id])).rows[0];
      if (p) await audit.logTx(c, req, 'Rejected payment', `${p.reference}, K${p.amount_zmw}`);
    });
    res.redirect('/admin/payments');
  } catch (e) { next(e); }
});

// ---------- employers ----------
router.get('/employers', async (req, res, next) => {
  try {
    const employers = await db.many(`SELECT e.*, u.email, u.phone, u.full_name,
        (SELECT count(*)::int FROM jobs j WHERE j.employer_id=e.id AND j.status='live' AND j.closes_on >= CURRENT_DATE) AS live_jobs
      FROM employers e JOIN employer_members m ON m.employer_id=e.id JOIN users u ON u.id=m.user_id ORDER BY e.created_at DESC LIMIT 200`);
    res.page('admin/employers', { title: 'Employers', employers });
  } catch (e) { next(e); }
});
// Verify and suspend say exactly what state they want (to=1 or to=0). Pressing a stale page twice, or two admins pressing at the
// same moment, can no longer flip the setting back by accident.
const wanted = (req) => req.body.to === '1';
router.post('/employers/:id(\\d{1,9})/verify', async (req, res, next) => {
  try {
    const to = wanted(req);
    await db.tx(async (c) => {
      const e2 = (await c.query('UPDATE employers SET verified=$2 WHERE id=$1 AND verified IS DISTINCT FROM $2 RETURNING name', [req.params.id, to])).rows[0];
      if (e2) await audit.logTx(c, req, to ? 'Verified employer' : 'Removed employer verification', e2.name);
    });
    res.redirect('/admin/employers');
  } catch (e) { next(e); }
});
router.post('/employers/:id(\\d{1,9})/suspend', async (req, res, next) => {
  try {
    const to = wanted(req);
    await db.tx(async (c) => {
      const e2 = (await c.query('UPDATE employers SET suspended=$2 WHERE id=$1 AND suspended IS DISTINCT FROM $2 RETURNING name', [req.params.id, to])).rows[0];
      if (e2) await audit.logTx(c, req, to ? 'Suspended employer' : 'Lifted employer suspension', e2.name);
    });
    res.redirect('/admin/employers');
  } catch (e) { next(e); }
});
router.post('/employers/:id(\\d{1,9})/tpin', async (req, res, next) => {
  try {
    const status = req.body.decision === 'check' ? 'checked' : 'rejected';
    await db.tx(async (c) => {
      const e2 = (await c.query("UPDATE employers SET tpin_status=$1 WHERE id=$2 AND tpin <> '' RETURNING name", [status, req.params.id])).rows[0];
      if (e2) await audit.logTx(c, req, status === 'checked' ? 'Marked TPIN as checked' : 'Rejected TPIN', e2.name);
    });
    res.redirect('/admin/employers');
  } catch (e) { next(e); }
});

// ---------- forgotten passwords ----------
router.get('/resets', async (req, res, next) => {
  try {
    const open = await db.many(`SELECT r.*, u.full_name, u.email, u.phone, u.role FROM password_resets r LEFT JOIN users u ON u.id=r.user_id WHERE r.status='open' ORDER BY r.created_at`);
    const done = await db.many(`SELECT r.*, u.full_name FROM password_resets r LEFT JOIN users u ON u.id=r.user_id WHERE r.status<>'open' ORDER BY r.handled_at DESC LIMIT 10`);
    res.page('admin/resets', { title: 'Password requests', open, done });
  } catch (e) { next(e); }
});
// Creating a temporary password: the new password, the request's status, the sign-out of the person's other sessions and the
// activity-log line all happen in one transaction. The password is shown ONCE, on the response to this very request. It is
// never put in the session, a redirect, a flash message or the log, and the page is marked "do not store".
const TEMP_HOURS = 24;
router.post('/resets/:id(\\d{1,9})/issue', async (req, res, next) => {
  try {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    const temp = 'Nt-' + Array.from({ length: 6 }, () => chars[crypto.randomInt(chars.length)]).join('') + crypto.randomInt(10, 100);
    const hash = await bcrypt.hash(temp, 11);
    const r = await db.tx(async (c) => {
      const row = (await c.query("UPDATE password_resets SET status='issued', handled_at=now() WHERE id=$1 AND status='open' AND user_id IS NOT NULL RETURNING user_id, ident", [req.params.id])).rows[0];
      if (!row) return null;
      await c.query("UPDATE users SET password_hash=$1, must_change_password=true, temp_expires_at=now() + make_interval(hours => $3), failed_logins=0, locked_until=NULL WHERE id=$2", [hash, row.user_id, TEMP_HOURS]);
      await c.query("DELETE FROM session WHERE sess->>'userId' = $1 AND sid <> $2", [String(row.user_id), req.sessionID]);
      await audit.logTx(c, req, 'Created a temporary password', row.ident);
      return row;
    });
    if (!r) { req.session.flash = { type: 'warn', text: 'That request was already handled.' }; return res.redirect('/admin/resets'); }
    res.set({ 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' });
    res.page('admin/temp-password', { title: 'Temporary password', ident: r.ident, temp, hours: TEMP_HOURS });
  } catch (e) { next(e); }
});
router.post('/resets/:id(\\d{1,9})/dismiss', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const r = (await c.query("UPDATE password_resets SET status='dismissed', handled_at=now() WHERE id=$1 AND status='open' RETURNING ident", [req.params.id])).rows[0];
      if (r) await audit.logTx(c, req, 'Dismissed a password request', r.ident);
    });
    res.redirect('/admin/resets');
  } catch (e) { next(e); }
});

// ---------- activity log ----------
router.get('/log', async (req, res, next) => {
  try {
    const who = req.query.who === 'admin' ? 'admin' : req.query.who === 'users' ? 'users' : '';
    const rows = await db.many(`SELECT * FROM audit_log ${who === 'admin' ? "WHERE actor_role='admin'" : who === 'users' ? "WHERE actor_role<>'admin'" : ''} ORDER BY created_at DESC, id DESC LIMIT 200`);
    res.page('admin/log', { title: 'Activity log', rows, who });
  } catch (e) { next(e); }
});

// ---------- introductions: a client asked for a tradesperson's number ----------
router.get('/introductions', async (req, res, next) => {
  try {
    const list = await db.many(`SELECT r.*, c.full_name AS client_name, c.role AS client_role,
        u.full_name AS trade_name, p.trades, p.id AS trade_id,
        (SELECT count(*)::int FROM intro_requests o WHERE o.client_id=r.client_id AND o.id<>r.id) AS earlier
      FROM intro_requests r JOIN users c ON c.id=r.client_id JOIN trade_profiles p ON p.id=r.profile_id JOIN users u ON u.id=p.user_id
      ORDER BY (r.status='pending') DESC, r.created_at DESC LIMIT 100`);
    res.page('admin/introductions', { title: 'Introduction requests', list });
  } catch (e) { next(e); }
});
router.post('/introductions/:id(\\d{1,9})/approve', async (req, res, next) => {
  try {
    // Step 1, one transaction: approve, record the message to send, write the log line.
    const job = await db.tx(async (c) => {
      const r = (await c.query(`UPDATE intro_requests SET status='waiting', decided_at=now() WHERE id=$1 AND status='pending' RETURNING profile_id, job, town`, [req.params.id])).rows[0];
      if (!r) return null;
      const t = (await c.query('SELECT u.id, CASE WHEN u.phone_verified THEN u.phone END AS phone, u.full_name FROM trade_profiles p JOIN users u ON u.id=p.user_id WHERE p.id=$1', [r.profile_id])).rows[0];
      const body = `A client in ${r.town} asks for you: "${r.job.slice(0, 90)}". Log in to Ntchito and answer YES or No. Your number is shared only if you say YES.`;
      const n = (await c.query('INSERT INTO notifications (user_id, channel, body, delivered) VALUES ($1,$2,$3,false) RETURNING id', [t.id, 'SMS', body])).rows[0];
      await audit.logTx(c, req, 'Approved introduction request', `to ${t.full_name}: ${r.job.slice(0, 60)}`);
      return { phone: t.phone, body, notificationId: n.id };
    });
    // Step 2, after the commit: send the text, then note whether it went. A slow or broken SMS gateway can no longer hold
    // a database connection open or undo the approval.
    if (job) {
      const delivered = job.phone ? await send('sms', job.phone, job.body) : false;
      if (delivered) await db.query('UPDATE notifications SET delivered=true WHERE id=$1', [job.notificationId]).catch((e) => console.error('Could not mark message as delivered:', e.message));
    }
    req.session.flash = { type: 'ok', text: 'Approved. The tradesperson has been asked to answer.' };
    res.redirect('/admin/introductions');
  } catch (e) { next(e); }
});
router.post('/introductions/:id(\\d{1,9})/reject', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const r = (await c.query("UPDATE intro_requests SET status='rejected', decided_at=now() WHERE id=$1 AND status='pending' RETURNING job", [req.params.id])).rows[0];
      if (r) await audit.logTx(c, req, 'Rejected introduction request', r.job.slice(0, 80));
    });
    req.session.flash = { type: 'ok', text: 'Rejected.' };
    res.redirect('/admin/introductions');
  } catch (e) { next(e); }
});

// ---------- gigs and tradespeople ----------
router.get('/gigs', async (req, res, next) => {
  try {
    const gigs = await db.many(`SELECT g.id, g.title, g.trade, g.town, g.province, g.status, g.created_at, u.full_name, u.role,
        (SELECT count(*)::int FROM gig_quotes x WHERE x.gig_id=g.id AND x.status<>'withdrawn') AS quotes
      FROM gigs g JOIN users u ON u.id=g.user_id ORDER BY (g.status='removed') ASC, g.created_at DESC LIMIT 100`);
    const people = await db.many(`SELECT p.id, p.trades, p.town, p.province, p.suspended, u.full_name, u.phone,
        (cardinality(p.trades)>0 AND p.town<>'' AND u.phone IS NOT NULL) AS complete,
        (SELECT count(*)::int FROM trade_work w WHERE w.profile_id=p.id) AS work_count
      FROM trade_profiles p JOIN users u ON u.id=p.user_id ORDER BY p.created_at DESC LIMIT 200`);
    res.page('admin/gigs', { title: 'Gigs and tradespeople', gigs, people });
  } catch (e) { next(e); }
});
router.post('/gigs/:id(\\d{1,9})/remove', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const g = (await c.query("UPDATE gigs SET status='removed' WHERE id=$1 AND status<>'removed' RETURNING title", [req.params.id])).rows[0];
      if (g) await audit.logTx(c, req, 'Removed gig', g.title);
    });
    req.session.flash = { type: 'ok', text: 'Gig removed.' }; res.redirect('/admin/gigs');
  } catch (e) { next(e); }
});
router.post('/gigs/:id(\\d{1,9})/restore', async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const g = (await c.query("UPDATE gigs SET status='open' WHERE id=$1 AND status='removed' RETURNING title", [req.params.id])).rows[0];
      if (g) await audit.logTx(c, req, 'Restored gig', g.title);
    });
    req.session.flash = { type: 'ok', text: 'Gig restored.' }; res.redirect('/admin/gigs');
  } catch (e) { next(e); }
});
const setSuspended = (to) => async (req, res, next) => {
  try {
    await db.tx(async (c) => {
      const t = (await c.query('UPDATE trade_profiles SET suspended=$2 WHERE id=$1 AND suspended IS DISTINCT FROM $2 RETURNING user_id', [req.params.id, to])).rows[0];
      if (!t) return;
      const u = (await c.query('SELECT full_name FROM users WHERE id=$1', [t.user_id])).rows[0];
      await audit.logTx(c, req, to ? 'Suspended tradesperson' : 'Restored tradesperson', u.full_name);
    });
    req.session.flash = { type: 'ok', text: to ? 'Profile suspended and hidden.' : 'Profile restored.' }; res.redirect('/admin/gigs');
  } catch (e) { next(e); }
};
router.post('/trades/:id(\\d{1,9})/suspend', setSuspended(true));
router.post('/trades/:id(\\d{1,9})/restore', setSuspended(false));

module.exports = router;
