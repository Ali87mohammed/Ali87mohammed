const db = require('../db');

// The plan an employer is on today. Employers with no paid plan are on Free.
async function currentPlan(employerId) {
  const paid = await db.one(`SELECT p.*, s.ends_on FROM subscriptions s JOIN plans p ON p.id=s.plan_id
    WHERE s.employer_id=$1 AND s.status='active' AND s.ends_on >= CURRENT_DATE ORDER BY p.price_zmw DESC LIMIT 1`, [employerId]);
  return paid || { ...(await db.one("SELECT * FROM plans WHERE name='Free'")), ends_on: null };
}

async function activeListings(employerId) {
  return (await db.one("SELECT count(*)::int AS n FROM jobs WHERE employer_id=$1 AND status IN ('live','pending') AND closes_on >= CURRENT_DATE", [employerId])).n;
}

// A payment that cannot be applied for a known reason (the thing paid for is gone). The admin sees the reason; the payment is left pending.
class PayError extends Error {}

// Turns a confirmed payment into what the person paid for.
async function applyPayment(client, pay) {
  if (pay.purpose === 'plan') {
    const emp = await client.query('SELECT employer_id FROM employer_members WHERE user_id=$1', [pay.user_id]);
    if (!emp.rows[0]) throw new PayError('The payer no longer has an employer account.');
    const employerId = emp.rows[0].employer_id;
    const plan = (await client.query('SELECT * FROM plans WHERE id=$1', [pay.plan_id])).rows[0];
    if (!plan) throw new PayError('That plan no longer exists.');
    await client.query("UPDATE subscriptions SET status='cancelled' WHERE employer_id=$1 AND status='active'", [employerId]);
    await client.query("INSERT INTO subscriptions (employer_id, plan_id, starts_on, ends_on) VALUES ($1,$2,CURRENT_DATE, CURRENT_DATE + $3::int)", [employerId, plan.id, plan.period_days]);
  } else if (pay.purpose === 'feature_job') {
    const days = require('./constants').FEATURE_DAYS;
    if (!pay.job_id) throw new PayError('The job that was paid for has been deleted.');
    const r = await client.query(`UPDATE jobs SET featured_until = GREATEST(now(), COALESCE(featured_until, now())) + ($2::int * interval '1 day') WHERE id=$1 RETURNING featured_until`, [pay.job_id, days]);
    if (!r.rows[0]) throw new PayError('The job that was paid for no longer exists.');
    await client.query(`INSERT INTO featured_purchases (payment_id, target, job_id, days, starts_at, ends_at) VALUES ($1,'job',$2,$3,now(),$4)`, [pay.id, pay.job_id, days, r.rows[0].featured_until]);
  } else if (pay.purpose === 'boost_profile') {
    const days = require('./constants').BOOST_DAYS;
    const prof = (await client.query('SELECT id FROM seeker_profiles WHERE user_id=$1', [pay.user_id])).rows[0];
    if (!prof) throw new PayError('The payer no longer has a job seeker profile.');
    const r = await client.query(`UPDATE seeker_profiles SET featured_until = GREATEST(now(), COALESCE(featured_until, now())) + ($2::int * interval '1 day') WHERE id=$1 RETURNING featured_until`, [prof.id, days]);
    await client.query(`INSERT INTO featured_purchases (payment_id, target, profile_id, days, starts_at, ends_at) VALUES ($1,'profile',$2,$3,now(),$4)`, [pay.id, prof.id, days, r.rows[0].featured_until]);
  } else if (pay.purpose === 'candidate_pack') {
    const C = require('./constants').CANDIDATE_PACKS;
    const pack = C[pay.pack];
    if (!pack) throw new PayError('That pack no longer exists.');
    const emp = await client.query('SELECT employer_id FROM employer_members WHERE user_id=$1', [pay.user_id]);
    if (!emp.rows[0]) throw new PayError('The payer no longer has an employer account.');
    if (pack.oneProfession && !pay.category_id) throw new PayError('This pack has no profession chosen.');
    await client.query(`INSERT INTO candidate_packs (employer_id, payment_id, kind, category_id, credits_total, credits_left, expires_at)
      VALUES ($1,$2,$3,$4,$5,$5, now() + ($6::int * interval '1 day')) ON CONFLICT (payment_id) DO NOTHING`,
      [emp.rows[0].employer_id, pay.id, pay.pack, pack.oneProfession ? pay.category_id : null, pack.credits, require('./constants').CANDIDATE_PACK_DAYS]);
  }
}

// Nobody needs more than a few unpaid payment requests open at once.
async function tooManyPending(userId) {
  return (await db.one("SELECT count(*)::int AS n FROM payments WHERE user_id=$1 AND status='pending'", [userId])).n >= 5;
}

module.exports = { tooManyPending, currentPlan, activeListings, applyPayment, PayError };
