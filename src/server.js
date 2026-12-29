require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const db = require('./db');
const { pool } = db;
const cfg = require('./lib/config');
const { loadUser, csrfToken, csrfCheck } = require('./lib/auth');
const U = require('./lib/util');
const avatar = require('./lib/avatar');

const isProd = cfg.isProd;
// A live site must not start with settings that make it unsafe.
if (isProd) {
  const sec = process.env.SESSION_SECRET || '';
  if (sec.length < 16 || /dev-only|change-me|changeme|secret$/i.test(sec)) { console.error('SESSION_SECRET must be set to a long random value (at least 16 characters) in production. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'); process.exit(1); }
  if (cfg.showCodesRequestedInProd) console.error('SHOW_CODES=true is ignored in production: codes are never shown on screen on a live site.');
}

// Nothing may fail silently. Log it with a clear label. A rejected promise nobody caught is logged and the site keeps running;
// an uncaught exception leaves the process in an unknown state, so log it and exit, and the host (Render) restarts it.
process.on('unhandledRejection', (reason) => { console.error('[unhandledRejection]', reason && reason.stack ? reason.stack : reason); });
process.on('uncaughtException', (err) => { console.error('[uncaughtException]', err && err.stack ? err.stack : err); setTimeout(() => process.exit(1), 200).unref(); });

const app = express();
// How many proxy servers sit in front of the site (Render and most hosts: 1). Wrong values let visitors fake their address.
app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: isProd ? [] : null
    }
  }
}));
app.use(compression());
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: isProd ? '7d' : 0 }));
// /healthz says the process is alive (cheap, no database). /readyz also checks the database and reports the connection pool,
// so a monitor or the host can tell "running" from "running but cannot reach the database".
app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.get('/readyz', async (req, res) => {
  const r = await db.ping(3000);
  const st = db.stats();
  if (!r.ok) console.error('[readyz] database check failed:', r.message, JSON.stringify(st));
  // Public page: only up or down. Pool numbers and error counts stay in the logs.
  res.set('Cache-Control', 'no-store').status(r.ok ? 200 : 503).json({ ok: r.ok, database: r.ok ? 'up' : 'down' });
});

app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(session({
  store: new PgSession({ pool, tableName: 'session', createTableIfMissing: false }),
  secret: process.env.SESSION_SECRET || 'dev-only-secret-change-me',
  name: 'ntchito.sid',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 30 * 24 * 3600 * 1000 }
}));
// Save the session before redirecting. Otherwise a fast browser can follow the redirect before the
// session (and its one-time message such as "Application sent") has reached the database, and the message is lost.
app.use((req, res, next) => {
  const redirect = res.redirect.bind(res);
  res.redirect = (...args) => (req.session ? req.session.save((err) => {
    // If the session cannot be saved (database trouble) the person would be sent on without their login or message. Say so.
    if (err) { console.error('[session] could not save before redirect:', err.message); return next(err); }
    redirect(...args);
  }) : redirect(...args));
  next();
});
app.use(csrfToken);
app.use(csrfCheck);
app.use(loadUser);
// Someone who logged in with a temporary password must choose their own before doing anything else.
app.use((req, res, next) => {
  if (req.user && req.user.must_change_password && !['/password', '/logout'].includes(req.path)) return res.redirect('/password');
  next();
});

app.use((req, res, next) => {
  res.locals.U = U; res.locals.C = U.C; res.locals.avatar = avatar;
  // The site's own address, for the picture shown when a link is shared (it must be a full address).
  res.locals.baseUrl = process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/+$/, '') : `${req.protocol}://${req.get('host')}`;
  res.locals.path = req.path;
  res.locals.flash = req.session.flash || null; delete req.session.flash;
  res.locals.siteName = process.env.SITE_NAME || 'Ntchito';
  res.locals.query = req.query;
  // res.page() draws a view inside the shared page layout.
  res.page = (view, data = {}) => res.render(view, data, (err, html) => {
    if (err) return next(err);
    // Search engines: only the public pages are indexed. Everything else (sign-in, settings, error pages, filtered or
    // numbered result pages) asks not to be, and every page names one canonical address so duplicates do not compete.
    const publicPath = /^\/(jobs(\/\d+)?|gigs(\/\d+)?|trades\/\d+|seekers|plans|privacy|terms)?$/.test(req.path);
    const noindex = data.noindex != null ? data.noindex : !(req.method === 'GET' && res.statusCode === 200 && publicPath && view !== 'error');
    const canonical = data.canonical || res.locals.baseUrl + (req.path === '/' ? '/' : req.path);
    res.render('layout', { description: '', ...data, noindex, canonical, body: html }, (e2, page) => (e2 ? next(e2) : res.send(page)));
  });
  next();
});

const tooMany = 'Too many attempts. Please wait a few minutes and try again.';
// Addresses are grouped by the first 64 bits for IPv6 (one home or phone gets a whole range, so rotating addresses does not help).
const addrKey = (req) => { const ip = String(req.ip || ''); return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; };
// Only failed tries count, so many honest people behind one mobile-network address cannot lock each other out.
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.AUTH_RATE_LIMIT) || 40, standardHeaders: true, legacyHeaders: false, message: tooMany, validate: false, skipSuccessfulRequests: true, keyGenerator: addrKey });
app.post(['/login', '/signup', '/forgot', '/verify/send', '/verify/check', '/password'], limiter);
// Actions that create things or message other people are limited per signed-in person (and per address when signed out).
const perPerson = rateLimit({ windowMs: 60 * 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false, message: tooMany, validate: false,
  keyGenerator: (req) => (req.session && req.session.userId ? `u${req.session.userId}` : addrKey(req)) });
app.post(['/gigs/new', '/gigs/:id/quote', '/trades/:id/intro', '/settings/delete', '/jobs/:id/report', '/boost', '/feature', '/plans/:id/buy', '/account/experience', '/account/education'], perPerson);
// Things that send a text message to a number the person typed are held to a few a day.
const textLimit = rateLimit({ windowMs: 24 * 60 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, message: 'Too many messages requested today. Try again tomorrow.', validate: false,
  keyGenerator: (req) => (req.session && req.session.userId ? `u${req.session.userId}` : addrKey(req)) });
app.post(['/settings/contact', '/verify/send', '/trades/:id/intro', '/gigs/new'], textLimit);
// Looking at someone's contact details: a signed-in person can open only so many gig and tradesperson pages an hour, so numbers cannot be collected in bulk.
const lookLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 80, standardHeaders: true, legacyHeaders: false, message: tooMany, validate: false,
  keyGenerator: (req) => (req.session && req.session.userId ? `u${req.session.userId}` : addrKey(req)) });
app.get(['/gigs/:id', '/trades/:id'], lookLimit);
// Employers changing statuses send a text to the applicant each time.
app.post('/employer/applications/:id/status', perPerson);

app.use(require('./routes/public'));
app.use(require('./routes/accounts'));
app.use(require('./routes/security'));
app.use(require('./routes/payments'));
app.use(require('./routes/gigs'));
app.use('/trade', require('./routes/trade'));
app.use('/account', require('./routes/seeker'));
app.use('/employer', require('./routes/employer'));
app.use('/admin', require('./routes/admin'));

app.use((req, res) => res.status(404).page('error', { title: 'Page not found', message: 'We could not find that page. It may have been removed.' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  // Log what happened and where, but never the form contents (they can hold passwords).
  console.error(`[error] ${req.method} ${req.path}${req.user ? ` user=${req.user.id}` : ''}:`, err && err.stack ? err.stack : err);
  if (res.headersSent) return;
  const status = err && (err.status === 413 || err.type === 'entity.too.large') ? 413 : 500;
  const message = status === 413 ? 'That is too large to send. Please try a smaller one.' : 'Something went wrong on our side. Please try again in a moment.';
  // If the error page itself cannot be drawn (for example the database is down), fall back to plain text, never a hang.
  // Drawn through a callback, so a failure while drawing the error page (database down, broken view) ends in plain text and
  // can never loop back into this handler.
  res.status(status).render('error', { title: status === 413 ? 'Too large' : 'Something went wrong', message, csrfToken: () => '', flash: null, path: req.path, siteName: process.env.SITE_NAME || 'Ntchito', baseUrl: '', U, C: U.C, avatar, query: {}, user: null, trade: null, employer: null, description: '', noindex: true, canonical: '' }, (e2, html) => {
    if (e2) { console.error('[error page] could not draw:', e2.message); return res.type('text').send(message); }
    res.render('layout', { title: 'Something went wrong', description: '', body: html, csrfToken: () => '', flash: null, path: req.path, siteName: process.env.SITE_NAME || 'Ntchito', baseUrl: '', U, C: U.C, avatar, query: {}, user: null, trade: null, employer: null, noindex: true, canonical: '' }, (e3, page) => (e3 ? res.type('text').send(message) : res.send(page)));
  });
});

const port = process.env.PORT || 3000;
if (require.main === module) app.listen(port, () => console.log(`Ntchito is running on port ${port}`));
module.exports = app;
