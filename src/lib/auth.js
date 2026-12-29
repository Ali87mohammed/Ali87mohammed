const crypto = require('crypto');
const db = require('../db');

// Loads the signed-in person (and their employer or profile) for every request.
async function loadUser(req, res, next) {
  res.locals.user = null; res.locals.employer = null; res.locals.profile = null; res.locals.trade = null;
  const id = req.session && req.session.userId;
  if (!id) return next();
  try {
    const user = await db.one('SELECT id, role, email, phone, full_name, status, email_verified, phone_verified, must_change_password FROM users WHERE id=$1', [id]);
    if (!user || user.status !== 'active') { req.session.userId = null; return next(); }
    req.user = user; res.locals.user = user;
    if (user.role === 'employer') {
      req.employer = await db.one('SELECT e.* FROM employers e JOIN employer_members m ON m.employer_id=e.id WHERE m.user_id=$1', [user.id]);
      res.locals.employer = req.employer;
    } else if (user.role === 'seeker') {
      req.profile = await db.one('SELECT * FROM seeker_profiles WHERE user_id=$1', [user.id]);
      res.locals.profile = req.profile;
    } else if (user.role === 'trade') {
      req.trade = await db.one('SELECT * FROM trade_profiles WHERE user_id=$1', [user.id]);
      res.locals.trade = req.trade;
    }
    next();
  } catch (e) { next(e); }
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) {
      req.session.returnTo = req.originalUrl;
      return res.redirect('/login?next=1');
    }
    if (req.user.role !== role) return res.status(403).render('error', { title: 'Not available', message: 'This page is for a different type of account.' });
    next();
  };
}

// ---- CSRF: every form carries a secret token that only the signed-in browser knows ----
function csrfToken(req, res, next) {
  // The token is made only when a page actually draws a form. A visitor who only reads pages (or a bot) gets no session at all.
  res.locals.csrfToken = () => { if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex'); return req.session.csrf; };
  next();
}
// Only these two upload forms are multipart. They are checked AFTER multer has read the form, so the token is read from
// the form body itself. Every other multipart request is refused outright, and the token is never accepted from the address.
const UPLOAD_PATHS = new Set(['/account/cv', '/trade/work']);
function csrfCheck(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const deny = () => res.status(403).render('error', { title: 'Please try again', message: 'Your form expired. Go back, refresh the page and send it again.' });
  // Browsers say when a request comes from another website. Refuse those outright (defence in depth beside SameSite cookies).
  if (req.get('sec-fetch-site') === 'cross-site') return deny();
  if (req.is('multipart/form-data')) {
    const upload = UPLOAD_PATHS.has(req.originalUrl.split('?')[0]);
    if (!upload) return deny();
    if (!req._multerDone) return next(); // the upload route checks again after multer has read the form
  }
  const sent = req.body && typeof req.body._csrf === 'string' ? req.body._csrf : '';
  const real = req.session.csrf || '';
  const ok = sent && real && sent.length === real.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(real));
  if (!ok) return deny();
  next();
}

function flash(req, type, text) { req.session.flash = { type, text }; }

module.exports = { loadUser, requireRole, csrfToken, csrfCheck, flash };
