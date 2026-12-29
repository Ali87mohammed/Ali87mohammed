const express = require('express');
const db = require('../db');
const U = require('../lib/util');
const { PROVINCES, PAGE_SIZE } = U.C;

const router = express.Router();
const LIVE = "j.status='live' AND j.closes_on >= CURRENT_DATE AND e.suspended=false";

const JOB_FIELDS = `j.*, e.name AS employer_name, e.verified AS employer_verified, e.tpin_status AS employer_tpin, e.town AS employer_town, c.name AS category`;
const JOB_FROM = `FROM jobs j JOIN employers e ON e.id=j.employer_id JOIN categories c ON c.id=j.category_id`;

// ---------- front page ----------
router.get('/', async (req, res, next) => {
  try {
    const [counts, latest, provs, featured, gigsLatest] = await Promise.all([
      db.one(`SELECT
          (SELECT count(*) FROM jobs j JOIN employers e ON e.id=j.employer_id WHERE ${LIVE})::int AS jobs,
          (SELECT count(*) FROM jobs j JOIN employers e ON e.id=j.employer_id WHERE ${LIVE} AND j.entry_level)::int AS entry,
          (SELECT count(*) FROM employers WHERE verified AND NOT suspended)::int AS employers`),
      db.many(`SELECT ${JOB_FIELDS} ${JOB_FROM} WHERE ${LIVE}
               ORDER BY (j.featured_until > now()) DESC NULLS LAST, j.published_at DESC LIMIT 3`),
      db.many(`SELECT j.province, count(*)::int AS n FROM jobs j JOIN employers e ON e.id=j.employer_id WHERE ${LIVE} GROUP BY j.province ORDER BY n DESC`),
      db.many(`SELECT p.id, u.full_name, p.headline, p.town, p.stage, p.course, p.graduation,
                 COALESCE((SELECT array_agg(s.name::text ORDER BY s.name) FROM profile_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.profile_id=p.id), '{}') AS skills
               FROM seeker_profiles p JOIN users u ON u.id=p.user_id
               WHERE p.featured_until > now() AND u.status='active' ORDER BY p.featured_until DESC LIMIT 4`),
      db.many(`SELECT g.id, g.title, g.trade, g.town, g.province, g.budget_zmw, g.needed_on, g.status, g.created_at, u.full_name,
                 (SELECT count(*)::int FROM gig_quotes x WHERE x.gig_id=g.id AND x.status<>'withdrawn') AS quotes
               FROM gigs g JOIN users u ON u.id=g.user_id WHERE g.status='open' ORDER BY g.created_at DESC LIMIT 3`)
    ]);
    res.page('home', {
      title: 'Jobs in Zambia',
      description: 'Find jobs in every province of Zambia, free. Apply on the site, by email, or on the employer\'s own page. Employers post jobs and review applicants.',
      counts, latest, provs, featured, gigsLatest, mode: 'home', hero: 'partials/home-hero',
      jsonLd: JSON.stringify([
        { '@context': 'https://schema.org', '@type': 'Organization', name: res.locals.siteName, url: res.locals.baseUrl, logo: `${res.locals.baseUrl}/img/icon-512.png`, areaServed: 'ZM' },
        { '@context': 'https://schema.org', '@type': 'WebSite', name: res.locals.siteName, url: res.locals.baseUrl, inLanguage: 'en-ZM',
          potentialAction: { '@type': 'SearchAction', target: `${res.locals.baseUrl}/jobs?q={search_term_string}`, 'query-input': 'required name=search_term_string' } }
      ]).replace(/</g, '\\u003c')
    });
  } catch (e) { next(e); }
});

// ---------- job list ----------
router.get('/jobs', async (req, res, next) => {
  try {
    const q = U.clip(req.query.q, 80);
    const province = U.oneOf(req.query.province, PROVINCES, '');
    const category = U.int(req.query.category, 1, 2147483647, 0);
    const type = U.oneOf(req.query.type, U.C.JOB_TYPES, '');
    const entry = req.query.entry === '1';
    const soon = req.query.soon === '1';
    const minsal = [3000, 5000, 8000, 12000].includes(parseInt(req.query.minsal, 10)) ? parseInt(req.query.minsal, 10) : 0;
    const page = U.int(req.query.page, 1, 100000, 1);

    const p = []; const w = [LIVE];
    if (q) { p.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`); w.push(`(j.title ILIKE $${p.length} OR e.name ILIKE $${p.length} OR j.town ILIKE $${p.length} OR j.description ILIKE $${p.length})`); }
    if (province) { p.push(province); w.push(`j.province=$${p.length}`); }
    if (category) { p.push(category); w.push(`j.category_id=$${p.length}`); }
    if (type) { p.push(type); w.push(`j.job_type=$${p.length}`); }
    if (entry) w.push('j.entry_level');
    if (soon) w.push('j.closes_on <= CURRENT_DATE + 7');
    if (minsal) { p.push(minsal); w.push(`COALESCE(j.salary_max, j.salary_min) >= $${p.length}`); }
    const where = w.join(' AND ');

    const total = (await db.one(`SELECT count(*)::int AS n ${JOB_FROM} WHERE ${where}`, p)).n;
    const jobs = await db.many(
      `SELECT ${JOB_FIELDS} ${JOB_FROM} WHERE ${where}
       ORDER BY (j.featured_until > now()) DESC NULLS LAST, j.published_at DESC, j.id DESC
       LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`, p);
    const [provCounts, categories] = await Promise.all([
      db.many(`SELECT j.province, count(*)::int AS n FROM jobs j JOIN employers e ON e.id=j.employer_id WHERE ${LIVE} GROUP BY j.province`),
      db.many('SELECT id, name FROM categories ORDER BY name')
    ]);
    const totalLive = provCounts.reduce((s, r) => s + r.n, 0);
    const pc = Object.fromEntries(provCounts.map((r) => [r.province, r.n]));
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const keep = (extra) => {
      const o = { q, province, category: category || '', type, entry: entry ? '1' : '', soon: soon ? '1' : '', minsal: minsal || '', ...extra };
      const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();
      return '/jobs' + (s ? '?' + s : '');
    };
    const saved = req.profile ? new Set((await db.many('SELECT job_id FROM saved_jobs WHERE profile_id=$1', [req.profile.id])).map((r) => Number(r.job_id))) : new Set();
    const filtered = !!(q || category || type || entry || soon || minsal || page > 1);
    res.page('jobs', {
      noindex: filtered || total === 0,
      canonical: res.locals.baseUrl + '/jobs' + (province ? '?province=' + encodeURIComponent(province) : ''),
      title: province ? `Jobs in ${province}, Zambia` : 'All jobs in Zambia',
      description: `Browse ${total} open jobs${province ? ' in ' + province : ' across Zambia'}. Free to search and apply.`,
      jobs, total, page, pages, filters: { q, province, category, type, entry, soon, minsal }, provCounts: pc, totalLive, categories, keep, saved
    });
  } catch (e) { next(e); }
});

// ---------- one job ----------
router.get('/jobs/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const job = await db.one(`SELECT ${JOB_FIELDS}, e.description AS employer_description ${JOB_FROM} WHERE j.id=$1`, [req.params.id]);
    const mine = req.employer && job && Number(job.employer_id) === Number(req.employer.id);
    const admin = req.user && req.user.role === 'admin';
    if (!job || (!mine && !admin && !['live', 'closed'].includes(job.status))) {
      return res.status(404).page('error', { title: 'Job not found', message: 'This job is not available. It may have been removed or is still being reviewed.' });
    }
    const expired = job.status !== 'live' || new Date(job.closes_on + 'T23:59:59') < new Date();
    let application = null, saved = false;
    if (req.profile) {
      application = await db.one('SELECT * FROM applications WHERE job_id=$1 AND profile_id=$2', [job.id, req.profile.id]);
      saved = !!(await db.one('SELECT 1 FROM saved_jobs WHERE job_id=$1 AND profile_id=$2', [job.id, req.profile.id]));
    }
    const base = `${req.protocol}://${req.get('host')}`;
    const ld = {
      '@context': 'https://schema.org', '@type': 'JobPosting', title: job.title,
      description: job.description, datePosted: job.published_at || job.created_at, validThrough: job.closes_on,
      employmentType: { 'Full-time': 'FULL_TIME', 'Part-time': 'PART_TIME', Contract: 'CONTRACTOR', Internship: 'INTERN' }[job.job_type],
      hiringOrganization: { '@type': 'Organization', name: job.employer_name },
      jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: job.town, addressRegion: job.province, addressCountry: 'ZM' } }
    };
    ld.identifier = { '@type': 'PropertyValue', name: job.employer_name, value: String(job.id) };
    ld.directApply = true;
    ld.url = `${res.locals.baseUrl}/jobs/${job.id}`;
    const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Jobs in Zambia', item: `${res.locals.baseUrl}/jobs` },
      { '@type': 'ListItem', position: 2, name: job.title, item: `${res.locals.baseUrl}/jobs/${job.id}` }] };
    if (job.salary_min || job.salary_max) ld.baseSalary = { '@type': 'MonetaryAmount', currency: 'ZMW', value: { '@type': 'QuantitativeValue', minValue: job.salary_min || job.salary_max, maxValue: job.salary_max || job.salary_min, unitText: 'MONTH' } };
    const rs = await db.one(`SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (a.status_changed_at - a.applied_at)) / 86400) AS med
      FROM applications a JOIN jobs j ON j.id=a.job_id WHERE j.employer_id=$1 AND a.status_changed_at IS NOT NULL`, [job.employer_id]);
    const replyDays = rs.n >= 3 ? Math.max(1, Math.round(rs.med)) : null;
    res.page('job', {
      title: `${job.title} at ${job.employer_name}`,
      description: `${job.title} in ${job.town}, ${job.province}. ${U.salaryText(job)}. ${U.clip(job.description, 120)}`,
      job, replyDays, expired, application, saved, mine, shareUrl: `${base}/jobs/${job.id}`,
      noindex: expired || job.status !== 'live',
      jsonLd: expired || job.status !== 'live' ? null : JSON.stringify([ld, crumbs]).replace(/</g, '\\u003c')
    });
  } catch (e) { next(e); }
});

// ---------- report a job ----------
router.post('/jobs/:id(\\d{1,9})/report', async (req, res, next) => {
  try {
    const job = await db.one("SELECT id FROM jobs WHERE id=$1 AND status='live'", [req.params.id]);
    if (!job) return res.redirect('/jobs');
    const open = await db.one("SELECT 1 FROM reports WHERE job_id=$1 AND status='open' AND reporter_id IS NOT DISTINCT FROM $2", [job.id, req.user ? req.user.id : null]);
    if (!open) {
      const reason = U.oneOf(req.body.reason, U.C.REPORT_REASONS, 'Something else');
      await db.query('INSERT INTO reports (job_id, reporter_id, reason) VALUES ($1,$2,$3)', [job.id, req.user ? req.user.id : null, reason + (req.body.details ? ': ' + U.clip(req.body.details, 300) : '')]);
    }
    req.session.flash = { type: 'ok', text: 'Thank you. An admin will check this listing.' };
    res.redirect(`/jobs/${job.id}`);
  } catch (e) { next(e); }
});

// ---------- information pages ----------
router.get('/seekers', async (req, res, next) => {
  try {
    const entry = (await db.one(`SELECT count(*)::int AS n FROM jobs j JOIN employers e ON e.id=j.employer_id WHERE ${LIVE} AND j.entry_level`)).n;
    res.page('seekers', { title: 'For job seekers and graduates', description: 'Looking for work, graduating soon or just graduated? Browse jobs free, build a CV and apply in a few taps.', entry });
  } catch (e) { next(e); }
});

router.get('/plans', async (req, res, next) => {
  try {
    const plans = await db.many('SELECT * FROM plans ORDER BY price_zmw');
    const current = req.employer ? (await db.one(`SELECT p.name FROM subscriptions s JOIN plans p ON p.id=s.plan_id
      WHERE s.employer_id=$1 AND s.status='active' AND s.ends_on >= CURRENT_DATE ORDER BY s.ends_on DESC LIMIT 1`, [req.employer.id])) : null;
    res.page('plans', { title: 'For employers', description: 'Post jobs free, then pay for more listings and visibility. Pay by MTN or Airtel mobile money.', plans, currentPlan: current ? current.name : 'Free' });
  } catch (e) { next(e); }
});

router.get('/privacy', (req, res) => res.page('privacy', { title: 'Privacy' }));
router.get('/terms', (req, res) => res.page('terms', { title: 'Terms of use' }));

router.get('/robots.txt', (req, res) => {
  const base = res.locals.baseUrl;
  res.type('text').set('Cache-Control', 'public, max-age=3600').send([
    'User-agent: *',
    'Allow: /',
    // Private or useless to a search engine: accounts, dashboards, forms and one-off pages.
    ...['/account', '/employer', '/admin', '/login', '/signup', '/logout', '/settings', '/verify', '/forgot', '/password', '/pay',
      '/introductions', '/gigs/new', '/gigs/mine', '/trade/'].map((d) => 'Disallow: ' + d),
    'Disallow: /trade$',
    'Disallow: /jobs?*q=',
    'Disallow: /jobs?*page=',
    'Disallow: /gigs?*q=',
    '',
    `Sitemap: ${base}/sitemap.xml`, ''
  ].join('\n'));
});

const xml = (v) => String(v).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
router.get('/sitemap.xml', async (req, res, next) => {
  try {
    const base = res.locals.baseUrl;
    const [jobs, provs, gigs, trades] = await Promise.all([
      db.many(`SELECT j.id, COALESCE(j.published_at, j.created_at) AS d FROM jobs j JOIN employers e ON e.id=j.employer_id WHERE ${LIVE} ORDER BY j.id DESC LIMIT 20000`),
      db.many(`SELECT DISTINCT j.province FROM jobs j JOIN employers e ON e.id=j.employer_id WHERE ${LIVE}`),
      db.many("SELECT id, created_at AS d FROM gigs WHERE status='open' ORDER BY id DESC LIMIT 10000"),
      db.many(`SELECT p.id, p.updated_at AS d FROM trade_profiles p JOIN users u ON u.id=p.user_id
               WHERE NOT p.suspended AND cardinality(p.trades) > 0 AND p.town <> '' AND u.phone IS NOT NULL AND u.status='active' ORDER BY p.id DESC LIMIT 10000`)
    ]);
    const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
    const rows = [['/', ''], ['/jobs', ''], ['/gigs', ''], ['/seekers', ''], ['/plans', '']]
      .concat(provs.map((r) => ['/jobs?province=' + encodeURIComponent(r.province), '']))
      .concat(jobs.map((r) => ['/jobs/' + r.id, day(r.d)]))
      .concat(gigs.map((r) => ['/gigs/' + r.id, day(r.d)]))
      .concat(trades.map((r) => ['/trades/' + r.id, day(r.d)]));
    res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.map(([u, d]) => `<url><loc>${xml(base + u)}</loc>${d ? `<lastmod>${d}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`);
  } catch (e) { next(e); }
});

module.exports = router;
