const crypto = require('crypto');
const db = require('../db');
const cfg = require('./config');
const { send } = require('./notify');

const MAX_TRIES = 5;
// A key made only for verification codes, derived from the site secret. A leaked copy of the table is useless
// without it, and the key can never be mistaken for the session secret itself.
const KEY = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'dev-only-secret-change-me').update('ntchito/verification-code/v1').digest();
// The code is bound to who it is for, which kind of contact, and the exact address or number it was sent to.
const hashCode = (userId, kind, target, code) => crypto.createHmac('sha256', KEY).update(`${userId}|${kind}|${target}|${code}`).digest('hex');
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const isVerified = (u) => !!u && (u.email_verified || u.phone_verified);
const needsVerification = (u) => cfg.requireVerification && !!u && u.role !== 'admin' && !isVerified(u);

// Which contact to verify first: the one the person has, preferring what they signed up with.
function pickKind(u, wanted) {
  if (wanted === 'email' && u.email) return 'email';
  if (wanted === 'phone' && u.phone) return 'phone';
  if (u.phone && !u.phone_verified) return 'phone';
  if (u.email && !u.email_verified) return 'email';
  return u.phone ? 'phone' : 'email';
}

// Creates a new 6-digit code and sends it. One code a minute, five an hour.
// The limits are checked and the code stored inside one transaction under a lock, so two requests sent at the same
// moment cannot both slip past the limit.
async function issueCode(user, kind) {
  const to = kind === 'phone' ? user.phone : user.email;
  if (!to) return { ok: false, text: kind === 'phone' ? 'Add a phone number first.' : 'Add an email address first.' };
  const code = String(crypto.randomInt(100000, 1000000));
  const out = await db.tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`vc:${user.id}:${kind}`]);
    const recent = (await c.query(`SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour,
        (max(created_at) > now() - interval '1 minute') AS too_soon FROM verification_codes WHERE user_id=$1 AND kind=$2`, [user.id, kind])).rows[0];
    if (recent.too_soon) return { ok: false, wait: true, text: 'A code was just sent. Wait a minute before asking for another.' };
    if (recent.hour >= 5) return { ok: false, text: 'Too many codes requested. Try again in an hour.' };
    // Old codes stay until a newer one replaces them, but only the newest one is ever checked, so keep the hour's count honest:
    // mark older rows as used up instead of deleting them.
    await c.query('UPDATE verification_codes SET attempts=$3, expires_at=LEAST(expires_at, now()) WHERE user_id=$1 AND kind=$2', [user.id, kind, MAX_TRIES]);
    await c.query("INSERT INTO verification_codes (user_id, kind, target, code_hash, expires_at) VALUES ($1,$2,$3,$4, now() + interval '10 minutes')",
      [user.id, kind, to, hashCode(user.id, kind, to, code)]);
    await c.query("DELETE FROM verification_codes WHERE user_id=$1 AND kind=$2 AND created_at < now() - interval '1 day'", [user.id, kind]);
    return { ok: true };
  });
  if (!out.ok) return out;
  const site = process.env.SITE_NAME || 'Ntchito';
  const delivered = await send(kind === 'phone' ? 'sms' : 'email', to, `Your ${site} code is ${code}. It works for 10 minutes. Never share it.`, `Your ${site} code`, { secret: true });
  return { ok: true, delivered, code };
}

// Checks a code. Every try is counted by the database in one statement, so parallel guesses cannot get more than five tries.
async function checkCode(user, kind, code) {
  const claimed = (await db.query(`UPDATE verification_codes SET attempts = attempts + 1
      WHERE id = (SELECT id FROM verification_codes WHERE user_id=$1 AND kind=$2 ORDER BY created_at DESC, id DESC LIMIT 1)
        AND attempts < $3 AND expires_at > now()
      RETURNING id, target, code_hash`, [user.id, kind, MAX_TRIES])).rows[0];
  if (!claimed) {
    const latest = await db.one('SELECT attempts, (expires_at <= now()) AS expired FROM verification_codes WHERE user_id=$1 AND kind=$2 ORDER BY created_at DESC, id DESC LIMIT 1', [user.id, kind]);
    if (!latest) return { ok: false, text: 'Ask for a new code first.' };
    if (latest.attempts >= MAX_TRIES) return { ok: false, text: 'Too many wrong tries. Ask for a new code.' };
    return { ok: false, text: 'That code has expired. Ask for a new one.' };
  }
  const given = hashCode(user.id, kind, claimed.target, String(code || '').replace(/\D/g, ''));
  if (!sameHash(given, claimed.code_hash)) return { ok: false, text: 'That code is not right.' };
  // Mark the contact verified only if it is still the address the code was sent to, and use the code up, in one step.
  const done = await db.tx(async (c) => {
    const col = kind === 'phone' ? 'phone' : 'email';
    const r = await c.query(`UPDATE users SET ${col}_verified=true WHERE id=$1 AND ${col}=$2::${kind === 'phone' ? 'text' : 'citext'}`, [user.id, claimed.target]);
    if (r.rowCount === 1) await c.query('DELETE FROM verification_codes WHERE user_id=$1 AND kind=$2', [user.id, kind]);
    return r.rowCount === 1;
  });
  return done ? { ok: true } : { ok: false, text: 'Your contact details changed since that code was sent. Ask for a new code.' };
}

module.exports = { isVerified, needsVerification, pickKind, issueCode, checkCode, hashCode };
