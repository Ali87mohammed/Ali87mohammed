const express = require('express');
const db = require('../db');
const U = require('../lib/util');

const router = express.Router();
const PAYEE = () => ({
  mtn: process.env.PAY_MTN_NUMBER || 'Set PAY_MTN_NUMBER in the settings',
  airtel: process.env.PAY_AIRTEL_NUMBER || 'Set PAY_AIRTEL_NUMBER in the settings',
  name: process.env.PAY_ACCOUNT_NAME || 'Ntchito'
});

router.use('/pay', (req, res, next) => {
  if (!req.user) { req.session.returnTo = req.originalUrl; return res.redirect('/login'); }
  next();
});

async function mine(req) {
  return db.one(`SELECT p.*, pl.name AS plan_name, j.title AS job_title, c.name AS category_name FROM payments p
    LEFT JOIN plans pl ON pl.id=p.plan_id LEFT JOIN jobs j ON j.id=p.job_id LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=$1 AND p.user_id=$2`, [req.params.id, req.user.id]);
}
const describe = (p) => p.purpose === 'candidate_pack' ? U.packText(p) : p.purpose === 'plan' ? `${p.plan_name} plan for one month` : p.purpose === 'feature_job' ? `Feature the job "${p.job_title}"` : 'Boost your profile';

router.get('/pay/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const pay = await mine(req);
    if (!pay) return res.status(404).page('error', { title: 'Not found', message: 'We could not find that payment.' });
    res.page('pay', { title: 'Pay with mobile money', pay, what: describe(pay), payee: PAYEE() });
  } catch (e) { next(e); }
});

// The payer sends the money by mobile money, then tells us the transaction number from their SMS.
router.post('/pay/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const pay = await mine(req);
    if (!pay || pay.status !== 'pending') return res.redirect('/');
    const method = U.oneOf(req.body.method, ['MTN', 'Airtel'], 'MTN');
    const ref = U.clip(req.body.provider_ref, 40);
    if (!ref) { req.session.flash = { type: 'warn', text: 'Enter the transaction number from your payment message.' }; return res.redirect(`/pay/${pay.id}`); }
    // One mobile-money transaction number can pay for one thing only.
    const used = await db.one("SELECT 1 FROM payments WHERE lower(provider_ref)=lower($1) AND id<>$2 AND status IN ('pending','confirmed')", [ref, pay.id]);
    if (used) { req.session.flash = { type: 'warn', text: 'That transaction number has already been used. Check the number in your payment message.' }; return res.redirect(`/pay/${pay.id}`); }
    await db.query('UPDATE payments SET method=$1, provider_ref=$2 WHERE id=$3', [method, ref, pay.id]);
    req.session.flash = { type: 'ok', text: 'Thank you. We will confirm your payment and activate it, usually within a few hours.' };
    res.redirect(req.user.role === 'employer' ? (pay.purpose === 'candidate_pack' ? '/employer/candidates' : '/employer') : '/account/profile');
  } catch (e) { next(e); }
});

module.exports = router;
