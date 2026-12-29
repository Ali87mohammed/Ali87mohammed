const express = require('express');
const multer = require('multer');
const db = require('../db');
const U = require('../lib/util');
const { requireRole, csrfCheck } = require('../lib/auth');
const { applyToJob } = require('../lib/apply');
const { PROVINCES, STAGES, TEMPLATES, CV_MAX_BYTES, BOOST_PRICE, BOOST_DAYS } = U.C;

const { tooManyPending } = require('../lib/plan');
const router = express.Router();
router.use(requireRole('seeker'));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: CV_MAX_BYTES, files: 1 } });
const CV_TYPES = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

async function profileData(profile) {
  const [skills, experience, education] = await Promise.all([
    db.many('SELECT s.name::text AS name FROM profile_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.profile_id=$1 ORDER BY s.name', [profile.id]),
    db.many('SELECT * FROM work_experience WHERE profile_id=$1 ORDER BY id DESC', [profile.id]),
    db.many('SELECT * FROM education WHERE profile_id=$1 ORDER BY id DESC', [profile.id])
  ]);
  return { skills: skills.map((s) => s.name), experience, education };
}

// ---------- dashboard: applications, saved jobs, alerts, profile ----------
router.get('/', (req, res) => res.redirect('/account/applications'));

router.get('/applications', async (req, res, next) => {
  try {
    const apps = await db.many(`SELECT a.*, j.title, j.town, j.status AS job_status, e.name AS employer_name
      FROM applications a JOIN jobs j ON j.id=a.job_id JOIN employers e ON e.id=j.employer_id
      WHERE a.profile_id=$1 ORDER BY a.applied_at DESC`, [req.profile.id]);
    const notices = await db.many('SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 5', [req.user.id]);
    res.page('seeker/applications', { title: 'My applications', tab: 'applications', apps, notices });
  } catch (e) { next(e); }
});

router.get('/saved', async (req, res, next) => {
  try {
    const jobs = await db.many(`SELECT j.*, e.name AS employer_name, e.verified AS employer_verified, c.name AS category
      FROM saved_jobs s JOIN jobs j ON j.id=s.job_id AND j.status='live' JOIN employers e ON e.id=j.employer_id JOIN categories c ON c.id=j.category_id
      WHERE s.profile_id=$1 ORDER BY s.saved_at DESC`, [req.profile.id]);
    res.page('seeker/saved', { title: 'Saved jobs', tab: 'saved', jobs });
  } catch (e) { next(e); }
});

router.get('/alerts', async (req, res, next) => {
  try {
    const alerts = await db.many(`SELECT a.*, c.name AS category FROM job_alerts a LEFT JOIN categories c ON c.id=a.category_id WHERE a.profile_id=$1 ORDER BY a.id DESC`, [req.profile.id]);
    const categories = await db.many('SELECT id, name FROM categories ORDER BY name');
    res.page('seeker/alerts', { title: 'Job alerts', tab: 'alerts', alerts, categories });
  } catch (e) { next(e); }
});

router.post('/alerts', async (req, res, next) => {
  try {
    const channels = [].concat(req.body.channels || []).filter((c) => ['SMS', 'WhatsApp', 'Email'].includes(c));
    if (!channels.length) { req.session.flash = { type: 'warn', text: 'Choose at least one way to get alerts.' }; return res.redirect('/account/alerts'); }
    const count = (await db.one('SELECT count(*)::int AS n FROM job_alerts WHERE profile_id=$1', [req.profile.id])).n;
    if (count >= 10) { req.session.flash = { type: 'warn', text: 'You can have up to 10 alerts. Delete one first.' }; return res.redirect('/account/alerts'); }
    const catId = U.int(req.body.category, 1, 2147483647, null);
    const catOk = catId ? await db.one('SELECT 1 FROM categories WHERE id=$1', [catId]) : null;
    await db.query('INSERT INTO job_alerts (profile_id, category_id, province, channels) VALUES ($1,$2,$3,$4)',
      [req.profile.id, catOk ? catId : null, U.oneOf(req.body.province, PROVINCES, ''), channels]);
    req.session.flash = { type: 'ok', text: 'Alert saved.' };
    res.redirect('/account/alerts');
  } catch (e) { next(e); }
});

router.post('/alerts/:id(\\d{1,9})/delete', async (req, res, next) => {
  try {
    await db.query('DELETE FROM job_alerts WHERE id=$1 AND profile_id=$2', [req.params.id, req.profile.id]);
    res.redirect('/account/alerts');
  } catch (e) { next(e); }
});

// ---------- apply, save ----------
router.post('/apply/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const out = await applyToJob(req.profile, req.params.id, req.body.note, req.user);
    req.session.flash = { type: out.ok ? 'ok' : 'warn', text: out.text };
    if (out.verify) { req.session.applyJob = Number(req.params.id); return res.redirect('/verify'); }
    res.redirect(`/jobs/${req.params.id}`);
  } catch (e) { next(e); }
});

router.post('/save/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const has = await db.one('DELETE FROM saved_jobs WHERE profile_id=$1 AND job_id=$2 RETURNING 1', [req.profile.id, req.params.id]);
    if (!has) await db.query('INSERT INTO saved_jobs (profile_id, job_id) SELECT $1, id FROM jobs WHERE id=$2 AND status = \'live\' ON CONFLICT DO NOTHING', [req.profile.id, req.params.id]);
    req.session.flash = { type: 'ok', text: has ? 'Removed from saved jobs.' : 'Saved.' };
    res.redirect(req.get('referer') && req.get('referer').startsWith(`${req.protocol}://${req.get('host')}/`) ? req.get('referer') : `/jobs/${req.params.id}`);
  } catch (e) { next(e); }
});

// ---------- profile and CV ----------
router.get('/profile', async (req, res, next) => {
  try {
    const data = await profileData(req.profile);
    const [categories, viewers] = await Promise.all([
      db.many('SELECT id, name FROM categories ORDER BY name'),
      db.many(`SELECT e.name, cu.created_at FROM candidate_unlocks cu JOIN employers e ON e.id=cu.employer_id WHERE cu.profile_id=$1 ORDER BY cu.created_at DESC LIMIT 10`, [req.profile.id])
    ]);
    res.page('seeker/profile', { title: 'Profile and CV', tab: 'profile', ...data, categories, viewers, user: req.user, PROVINCES, STAGES, TEMPLATES, BOOST_PRICE, BOOST_DAYS });
  } catch (e) { next(e); }
});

router.post('/profile', async (req, res, next) => {
  try {
    const b = req.body;
    const name = U.clip(b.name, 80);
    if (!name) { req.session.flash = { type: 'warn', text: 'Your name cannot be empty.' }; return res.redirect('/account/profile'); }
    const profId = U.int(b.profession, 1, 2147483647, 0);
    const profession = profId && (await db.one('SELECT 1 FROM categories WHERE id=$1', [profId])) ? profId : null;
    const years = b.years === '' || b.years == null ? null : U.int(b.years, 0, 60, null);
    const skills = [...new Set(String(Array.isArray(b.skills) ? b.skills.join(',') : b.skills || '').split(',').map((s) => U.clip(s, 40)).filter(Boolean))].slice(0, 15).sort();
    // Name, profile and skills are saved together, so a failure half-way cannot leave a profile with the old skills and new details.
    await db.tx(async (c) => {
      await c.query('UPDATE users SET full_name=$1 WHERE id=$2', [name, req.user.id]);
      await c.query(`UPDATE seeker_profiles SET town=$1, province=$2, headline=$3, stage=$4, course=$5, graduation=$6, cv_template=$7, discoverable=$9, profession_id=$10, years_experience=$11, updated_at=now() WHERE id=$8`,
        [U.clip(b.town, 60), U.oneOf(b.province, PROVINCES, ''), U.clip(b.headline, 100), U.oneOf(b.stage, Object.keys(STAGES), 'looking'),
         U.clip(b.course, 100), U.clip(b.graduation, 30), U.oneOf(b.template, Object.keys(TEMPLATES), 'classic'), req.profile.id, b.discoverable === 'on', profession, years]);
      await c.query('DELETE FROM profile_skills WHERE profile_id=$1', [req.profile.id]);
      for (const sk of skills) {
        await c.query('INSERT INTO skills (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [sk]);
        const row = (await c.query('SELECT id FROM skills WHERE name=$1', [sk])).rows[0];
        await c.query('INSERT INTO profile_skills (profile_id, skill_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.profile.id, row.id]);
      }
    });
    req.session.flash = { type: 'ok', text: 'Profile saved.' };
    res.redirect('/account/profile');
  } catch (e) { next(e); }
});

router.post('/experience', async (req, res, next) => {
  try {
    const title = U.clip(req.body.job_title, 100);
    const nExp = (await db.one('SELECT count(*)::int AS n FROM work_experience WHERE profile_id=$1', [req.profile.id])).n;
    if (title && nExp < 20) await db.query('INSERT INTO work_experience (profile_id, job_title, employer, period) VALUES ($1,$2,$3,$4)', [req.profile.id, title, U.clip(req.body.employer, 100), U.clip(req.body.period, 40)]);
    res.redirect('/account/profile');
  } catch (e) { next(e); }
});
router.post('/experience/:id(\\d{1,9})/delete', async (req, res, next) => {
  try { await db.query('DELETE FROM work_experience WHERE id=$1 AND profile_id=$2', [req.params.id, req.profile.id]); res.redirect('/account/profile'); } catch (e) { next(e); }
});
router.post('/education', async (req, res, next) => {
  try {
    const inst = U.clip(req.body.institution, 100);
    const nEdu = (await db.one('SELECT count(*)::int AS n FROM education WHERE profile_id=$1', [req.profile.id])).n;
    if (inst && nEdu < 20) await db.query('INSERT INTO education (profile_id, institution, qualification, year) VALUES ($1,$2,$3,$4)', [req.profile.id, inst, U.clip(req.body.qualification, 100), U.clip(req.body.year, 20)]);
    res.redirect('/account/profile');
  } catch (e) { next(e); }
});
router.post('/education/:id(\\d{1,9})/delete', async (req, res, next) => {
  try { await db.query('DELETE FROM education WHERE id=$1 AND profile_id=$2', [req.params.id, req.profile.id]); res.redirect('/account/profile'); } catch (e) { next(e); }
});

// The form carries its security token as an ordinary field; it is checked after multer has read the form.
router.post('/cv', (req, res, next) => {
  upload.single('cv')(req, res, (err) => {
    req._multerDone = true;
    if (err) {
      req.session.flash = { type: 'warn', text: err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large. The limit is 2 MB.' : 'The file could not be uploaded.' };
      return res.redirect('/account/profile');
    }
    next();
  });
}, csrfCheck, async (req, res, next) => {
  try {
    const f = req.file;
    const ext = f ? (f.originalname.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase() : '';
    if (!f || !CV_TYPES[ext]) { req.session.flash = { type: 'warn', text: 'Choose a PDF or Word file (.pdf, .doc or .docx).' }; return res.redirect('/account/profile'); }
    // Check the first bytes so a renamed file of another kind is refused.
    const head = f.buffer.subarray(0, 4).toString('latin1');
    const okMagic = ext === '.pdf' ? head === '%PDF' : ext === '.docx' ? head.startsWith('PK') : head.startsWith('\xD0\xCF\x11\xE0');
    if (!okMagic) { req.session.flash = { type: 'warn', text: 'That file does not look like a real ' + ext.slice(1).toUpperCase() + ' file.' }; return res.redirect('/account/profile'); }
    const safeName = f.originalname.replace(/[^\w.\- ]+/g, '_').slice(0, 80);
    await db.query('UPDATE seeker_profiles SET cv_file_name=$1, cv_file_type=$2, cv_file_data=$3, updated_at=now() WHERE id=$4', [safeName, CV_TYPES[ext], f.buffer, req.profile.id]);
    req.session.flash = { type: 'ok', text: 'CV uploaded.' };
    res.redirect('/account/profile');
  } catch (e) { next(e); }
});
router.post('/cv/delete', async (req, res, next) => {
  try { await db.query('UPDATE seeker_profiles SET cv_file_name=NULL, cv_file_type=NULL, cv_file_data=NULL WHERE id=$1', [req.profile.id]); res.redirect('/account/profile'); } catch (e) { next(e); }
});
router.get('/cv', async (req, res, next) => {
  try {
    const f = await db.one('SELECT cv_file_name, cv_file_type, cv_file_data FROM seeker_profiles WHERE id=$1', [req.profile.id]);
    if (!f || !f.cv_file_data) return res.redirect('/account/profile');
    res.set({ 'Content-Type': f.cv_file_type, 'Content-Disposition': `attachment; filename="${f.cv_file_name}"`, 'X-Content-Type-Options': 'nosniff' }).send(f.cv_file_data);
  } catch (e) { next(e); }
});

// ---------- boost my profile (manual payment) ----------
router.post('/boost', async (req, res, next) => {
  try {
    if (await tooManyPending(req.user.id)) { req.session.flash = { type: 'warn', text: 'You already have several payments waiting. Finish or wait for those first.' }; return res.redirect('/account/profile'); }
    const ref = U.payRef();
    const pay = await db.one(`INSERT INTO payments (reference, user_id, purpose, amount_zmw) VALUES ($1,$2,'boost_profile',$3) RETURNING id`, [ref, req.user.id, BOOST_PRICE]);
    res.redirect(`/pay/${pay.id}`);
  } catch (e) { next(e); }
});

module.exports = router;
