const express = require('express');
const db = require('../db');
const U = require('../lib/util');
const { requireRole } = require('../lib/auth');
const { currentPlan, activeListings, tooManyPending } = require('../lib/plan');
const V = require('../lib/verify');
const audit = require('../lib/audit');
const { tellApplicant } = require('../lib/notices');
const { PROVINCES, JOB_TYPES, APP_STATUSES, FEATURE_PRICE, FEATURE_DAYS, STAGES } = U.C;

const router = express.Router();
router.use(requireRole('employer'));
// A suspended employer can still see their own dashboard (to read why and contact support) but cannot post, see applicants,
// download CVs, search candidates, buy anything or change statuses.
router.use((req, res, next) => {
  if (req.employer && req.employer.suspended && !(req.method === 'GET' && req.path === '/')) {
    return res.status(403).page('error', { title: 'Account suspended', message: 'This employer account is suspended. Contact support if you think this is a mistake.' });
  }
  next();
});

const CONTACT_STATES = ['Shortlisted', 'Interview', 'Hired'];

// Before posting: a verified contact (when required) and a TPIN. Returns true when it has sent the person elsewhere.
function postGate(req, res, what = 'posting a job') {
  if (V.needsVerification(req.user)) { req.session.flash = { type: 'warn', text: `Verify your phone number or email before ${what}.` }; res.redirect('/verify'); return true; }
  if (!/^\d{10}$/.test(req.employer.tpin || '')) { req.session.flash = { type: 'warn', text: `Add your 10-digit TPIN before ${what}. An admin checks it and your listings then show a TPIN badge.` }; res.redirect('/employer/company'); return true; }
  return false;
}

// ---------- dashboard ----------
router.get('/', async (req, res, next) => {
  try {
    const emp = req.employer;
    const [plan, active, jobs] = await Promise.all([
      currentPlan(emp.id), activeListings(emp.id),
      db.many(`SELECT j.*, c.name AS category,
          (SELECT count(*)::int FROM applications a WHERE a.job_id=j.id) AS applicants,
          (SELECT count(*)::int FROM applications a WHERE a.job_id=j.id AND a.status='New') AS fresh
        FROM jobs j JOIN categories c ON c.id=j.category_id
        WHERE j.employer_id=$1 AND j.status NOT IN ('removed','rejected') ORDER BY j.created_at DESC`, [emp.id])
    ]);
    const total = jobs.reduce((s, j) => s + j.applicants, 0);
    res.page('employer/dashboard', { title: 'Employer dashboard', plan, active, jobs, total, FEATURE_PRICE, FEATURE_DAYS, needVerify: V.needsVerification(req.user), needTpin: !/^\d{10}$/.test(emp.tpin || '') });
  } catch (e) { next(e); }
});

// ---------- company profile ----------
router.get('/company', (req, res) => res.page('employer/company', { title: 'Company profile', PROVINCES }));
router.post('/company', async (req, res, next) => {
  try {
    const b = req.body; const name = U.clip(b.name, 120);
    if (!name) { req.session.flash = { type: 'warn', text: 'The company name cannot be empty.' }; return res.redirect('/employer/company'); }
    const tpin = String(b.tpin || '').replace(/\s/g, '');
    if (tpin && !/^\d{10}$/.test(tpin)) { req.session.flash = { type: 'warn', text: 'A TPIN has exactly 10 digits. Check it on your ZRA certificate.' }; return res.redirect('/employer/company'); }
    const changed = tpin !== req.employer.tpin;
    await db.tx(async (c) => {
    await c.query(`UPDATE employers SET name=$1, description=$2, town=$3, province=$4, website=$5, registration_number=$6,
        tpin=$8, tpin_status = CASE WHEN $8 = '' THEN 'none' WHEN $8 <> tpin THEN 'pending' ELSE tpin_status END WHERE id=$7`,
      [name, U.clip(b.description, 1000), U.clip(b.town, 60), U.oneOf(b.province, PROVINCES, ''), U.safeUrl(b.website), U.clip(b.registration_number, 40), req.employer.id, tpin]);
    if (changed && tpin) await audit.logTx(c, req, 'Employer added or changed TPIN', name);
    });
    req.session.flash = { type: 'ok', text: 'Company details saved.' };
    res.redirect('/employer');
  } catch (e) { next(e); }
});

// ---------- post a job ----------
async function jobForm(req, res, extra) {
  const categories = await db.many('SELECT id, name FROM categories ORDER BY name');
  const d = new Date(); d.setDate(d.getDate() + 14);
  return res.page('employer/job-new', { title: 'Post a job', categories, PROVINCES, JOB_TYPES, values: { closes_on: d.toISOString().slice(0, 10), apply_on_site: 'on' }, error: null, ...extra });
}
router.get('/jobs/new', (req, res, next) => { if (postGate(req, res)) return; jobForm(req, res, {}).catch(next); });

router.post('/jobs', async (req, res, next) => {
  try {
    if (postGate(req, res)) return;
    const b = req.body, emp = req.employer;
    const values = { ...b };
    const fail = (error) => jobForm(req, res.status(400), { values, error });
    const title = U.clip(b.title, 120), town = U.clip(b.town, 60), description = U.clip(b.description, 4000);
    const category = U.int(b.category, 1, 2147483647, 0);
    const province = U.oneOf(b.province, PROVINCES, ''), type = U.oneOf(b.job_type, JOB_TYPES, '');
    if (!title || !town || !description) return fail('Add a job title, a town and a description.');
    if (!province || !type) return fail('Choose a province and a job type.');
    if (!(await db.one('SELECT 1 FROM categories WHERE id=$1', [category]))) return fail('Choose a category.');
    const closes = U.isRealDate(b.closes_on) ? b.closes_on : '';
    const today = new Date().toISOString().slice(0, 10);
    const limitDay = new Date(Date.now() + 120 * 864e5).toISOString().slice(0, 10);
    if (!closes || closes < today || closes > limitDay) return fail('Choose a closing date between today and 120 days from now.');
    const onSite = b.apply_on_site === 'on', email = U.clip(b.apply_email, 120), link = U.safeUrl(b.apply_link);
    if (email && !U.isEmail(email)) return fail('The application email address does not look right.');
    if (b.apply_link && !link) return fail('The application link must start with http:// or https://');
    if (!onSite && !email && !link) return fail('Choose at least one way for people to apply.');
    let min = U.int(b.salary_min, 1, 100000000, null), max = U.int(b.salary_max, 1, 100000000, null);
    if (min && !max) max = min; if (max && !min) min = max;
    if (min && max && max < min) return fail('Salary to must be higher than salary from.');
    if ((min && min > 1000000) || (max && max > 1000000)) return fail('Check the salary amount.');
    if (emp.suspended) return fail('This account cannot post jobs. Contact support.');

    const [plan, active] = await Promise.all([currentPlan(emp.id), activeListings(emp.id)]);
    if (plan.listing_limit !== null && active >= plan.listing_limit) return fail(`Your ${plan.name} plan allows ${plan.listing_limit} active listings. Close a job or move to a bigger plan.`);

    const live = emp.verified;
    const job = await db.one(`INSERT INTO jobs (employer_id, category_id, title, description, requirements, town, province, job_type, entry_level,
        salary_min, salary_max, openings, apply_on_site, apply_email, apply_link, closes_on, status, published_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
      [emp.id, category, title, description, U.lines(b.requirements).slice(0, 15).map((x) => U.clip(x, 200)).join('\n'), town, province, type, b.entry_level === 'on',
       min, max, Math.min(Math.max(parseInt(b.openings, 10) || 1, 1), 500), onSite, email, link, closes, live ? 'live' : 'pending', live ? new Date() : null]);
    req.session.flash = { type: 'ok', text: live ? 'Your job is live.' : 'Sent for review. A new employer\'s first listing is checked before it goes live, usually within a day.' };
    res.redirect(live ? `/jobs/${job.id}` : '/employer');
  } catch (e) { next(e); }
});

router.post('/jobs/:id(\\d{1,9})/close', async (req, res, next) => {
  try {
    await db.query("UPDATE jobs SET status='closed' WHERE id=$1 AND employer_id=$2 AND status IN ('live','pending')", [req.params.id, req.employer.id]);
    req.session.flash = { type: 'ok', text: 'Job closed.' };
    res.redirect('/employer');
  } catch (e) { next(e); }
});

router.post('/jobs/:id(\\d{1,9})/feature', async (req, res, next) => {
  try {
    const job = await db.one("SELECT id FROM jobs WHERE id=$1 AND employer_id=$2 AND status='live'", [req.params.id, req.employer.id]);
    if (!job) return res.redirect('/employer');
    if (await tooManyPending(req.user.id)) { req.session.flash = { type: 'warn', text: 'You already have several payments waiting. Finish or wait for those first.' }; return res.redirect('/employer'); }
    const pay = await db.one("INSERT INTO payments (reference, user_id, purpose, amount_zmw, job_id) VALUES ($1,$2,'feature_job',$3,$4) RETURNING id", [U.payRef(), req.user.id, FEATURE_PRICE, job.id]);
    res.redirect(`/pay/${pay.id}`);
  } catch (e) { next(e); }
});

router.post('/plans/:id(\\d{1,9})/buy', async (req, res, next) => {
  try {
    const plan = await db.one('SELECT * FROM plans WHERE id=$1 AND price_zmw > 0', [req.params.id]);
    if (!plan) return res.redirect('/plans');
    if (await tooManyPending(req.user.id)) { req.session.flash = { type: 'warn', text: 'You already have several payments waiting. Finish or wait for those first.' }; return res.redirect('/employer'); }
    const pay = await db.one("INSERT INTO payments (reference, user_id, purpose, amount_zmw, plan_id) VALUES ($1,$2,'plan',$3,$4) RETURNING id", [U.payRef(), req.user.id, plan.price_zmw, plan.id]);
    res.redirect(`/pay/${pay.id}`);
  } catch (e) { next(e); }
});

// ---------- applicants ----------
async function ownJob(req) { return db.one('SELECT * FROM jobs WHERE id=$1 AND employer_id=$2', [req.params.id, req.employer.id]); }

router.get('/jobs/:id(\\d{1,9})/applicants', async (req, res, next) => {
  try {
    const job = await ownJob(req);
    if (!job) return res.status(404).page('error', { title: 'Not found', message: 'We could not find that job.' });
    await db.query('UPDATE applications SET viewed_at=now() WHERE job_id=$1 AND viewed_at IS NULL', [job.id]);
    const apps = await db.many(`SELECT a.id, a.status, a.applied_at, a.cover_note, p.id AS profile_id, p.headline, p.town, p.stage, p.graduation, p.course,
        (p.cv_file_data IS NOT NULL) AS has_cv, (p.featured_until > now()) AS boosted, u.full_name, u.email, u.phone,
        COALESCE((SELECT array_agg(s.name::text ORDER BY s.name) FROM profile_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.profile_id=p.id), '{}') AS skills
      FROM applications a JOIN seeker_profiles p ON p.id=a.profile_id JOIN users u ON u.id=p.user_id
      WHERE a.job_id=$1 ORDER BY (a.status='New') DESC, a.applied_at DESC`, [job.id]);
    res.page('employer/applicants', { title: `Applicants for ${job.title}`, job, apps, APP_STATUSES, CONTACT_STATES, STAGES });
  } catch (e) { next(e); }
});

router.post('/applications/:id(\\d{1,9})/status', async (req, res, next) => {
  try {
    const status = U.oneOf(req.body.status, APP_STATUSES, '');
    const before = await db.one('SELECT a.status FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND j.employer_id=$2', [req.params.id, req.employer.id]);
    if (!before || !status) return res.redirect('/employer');
    const r = await db.one(`UPDATE applications a SET status=$1, viewed_at=COALESCE(a.viewed_at, now()),
        status_changed_at=CASE WHEN $1 <> a.status THEN COALESCE(a.status_changed_at, now()) ELSE a.status_changed_at END
      FROM jobs j WHERE a.id=$2 AND j.id=a.job_id AND j.employer_id=$3 RETURNING a.job_id`, [status, req.params.id, req.employer.id]);
    let told = null;
    if (status !== before.status) told = await tellApplicant(req.params.id);
    req.session.flash = { type: 'ok', text: `Status set to ${status}.${told ? ' The applicant was told by ' + told.channel + (told.delivered ? '.' : ' (no message gateway is connected yet, so it was recorded but not sent).') : ''}` };
    res.redirect(`/employer/jobs/${r.job_id}/applicants`);
  } catch (e) { next(e); }
});

async function ownApplication(req) {
  return db.one(`SELECT a.id AS app_id, a.status, a.job_id, a.cover_note, j.title AS job_title, p.id AS profile_id, p.headline, p.town, p.province, p.stage,
      p.course, p.graduation, p.cv_template, (p.cv_file_data IS NOT NULL) AS has_cv, u.full_name, u.email, u.phone
    FROM applications a JOIN jobs j ON j.id=a.job_id JOIN seeker_profiles p ON p.id=a.profile_id JOIN users u ON u.id=p.user_id
    WHERE a.id=$1 AND j.employer_id=$2`, [req.params.id, req.employer.id]);
}
async function cvParts(profileId) {
  const [skills, experience, education] = await Promise.all([
    db.many('SELECT s.name::text AS name FROM profile_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.profile_id=$1 ORDER BY s.name', [profileId]),
    db.many('SELECT * FROM work_experience WHERE profile_id=$1 ORDER BY id DESC', [profileId]),
    db.many('SELECT * FROM education WHERE profile_id=$1 ORDER BY id DESC', [profileId])
  ]);
  return { skills: skills.map((s) => s.name), experience, education };
}

router.get('/applications/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const a = await ownApplication(req);
    if (!a) return res.status(404).page('error', { title: 'Not found', message: 'We could not find that application.' });
    await db.query('UPDATE applications SET viewed_at=now() WHERE id=$1 AND viewed_at IS NULL', [a.app_id]);
    res.page('employer/candidate', { title: a.full_name, cand: a, ...(await cvParts(a.profile_id)), showContact: CONTACT_STATES.includes(a.status), backUrl: `/employer/jobs/${a.job_id}/applicants`, STAGES });
  } catch (e) { next(e); }
});

router.get('/applications/:id(\\d{1,9})/cv', async (req, res, next) => {
  try {
    const a = await db.one(`SELECT p.cv_file_name, p.cv_file_type, p.cv_file_data FROM applications a JOIN jobs j ON j.id=a.job_id JOIN seeker_profiles p ON p.id=a.profile_id
      WHERE a.id=$1 AND j.employer_id=$2`, [req.params.id, req.employer.id]);
    if (!a || !a.cv_file_data) return res.status(404).page('error', { title: 'No CV', message: 'This applicant has not uploaded a CV file.' });
    res.set({ 'Content-Type': a.cv_file_type, 'Content-Disposition': `attachment; filename="${a.cv_file_name}"`, 'X-Content-Type-Options': 'nosniff' }).send(a.cv_file_data);
  } catch (e) { next(e); }
});

// ---------- candidate search, grouped by profession; contact details and CV are unlocked by paying ----------
const PACKS = U.C.CANDIDATE_PACKS;
const OTHER = 0; // the group for people who have not named a profession

router.get('/candidates', async (req, res, next) => {
  try {
    const plan = await currentPlan(req.employer.id);
    const everything = plan.candidate_search === 'full';           // Premium keeps seeing every contact
    const q = U.clip(req.query.q, 60), province = U.oneOf(req.query.province, PROVINCES, '');
    const minyears = [1, 3, 5, 10].includes(parseInt(req.query.minyears, 10)) ? parseInt(req.query.minyears, 10) : 0;
    const prof = req.query.profession === '0' ? OTHER : U.int(req.query.profession, 1, 2147483647, null);
    const page = U.int(req.query.page, 1, 100000, 1);
    const categories = await db.many('SELECT id, name FROM categories ORDER BY name');
    const p = []; const w = ['p.discoverable', "u.status='active'"];
    if (province) { p.push(province); w.push(`p.province=$${p.length}`); }
    if (minyears) { p.push(minyears); w.push(`p.years_experience >= $${p.length}`); }
    if (q) { p.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`); w.push(`(p.headline ILIKE $${p.length} OR p.course ILIKE $${p.length} OR EXISTS (SELECT 1 FROM profile_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.profile_id=p.id AND s.name ILIKE $${p.length}))`); }
    const base = w.join(' AND ');
    const counts = await db.many(`SELECT COALESCE(p.profession_id, 0) AS id, count(*)::int AS n FROM seeker_profiles p JOIN users u ON u.id=p.user_id WHERE ${base} GROUP BY 1`, p);
    const countOf = Object.fromEntries(counts.map((c) => [Number(c.id), c.n]));
    const groups = categories.map((c) => ({ id: c.id, name: c.name, n: countOf[c.id] || 0 })).concat([{ id: OTHER, name: 'Other or not stated', n: countOf[OTHER] || 0 }]).filter((g) => g.n > 0);

    const cols = `p.id, p.headline, p.years_experience, COALESCE(p.profession_id,0) AS profession_id, (p.featured_until > now()) AS boosted, u.full_name,
        (SELECT true FROM candidate_unlocks cu WHERE cu.employer_id=${Number(req.employer.id)} AND cu.profile_id=p.id) AS unlocked,
        COALESCE((SELECT array_agg(s.name::text ORDER BY s.name) FROM profile_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.profile_id=p.id), '{}') AS skills`;
    const order = 'ORDER BY (p.featured_until > now()) DESC NULLS LAST, p.years_experience DESC NULLS LAST, p.updated_at DESC';
    let shown = [], pages = 1;
    if (prof !== null && (prof === OTHER || categories.some((c) => c.id === prof))) {
      const filt = prof === OTHER ? 'p.profession_id IS NULL' : `p.profession_id=${prof}`;
      const total = countOf[prof] || 0; pages = Math.max(1, Math.ceil(total / 20));
      const rows = await db.many(`SELECT ${cols} FROM seeker_profiles p JOIN users u ON u.id=p.user_id WHERE ${base} AND ${filt} ${order} LIMIT 20 OFFSET ${(Math.min(page, pages) - 1) * 20}`, p);
      shown = [{ id: prof, name: (groups.find((g) => g.id === prof) || { name: 'Other or not stated' }).name, n: total, rows }];
    } else {
      // Overview: the first few people in every profession, each with a link to see them all.
      const rows = await db.many(`SELECT * FROM (SELECT ${cols}, row_number() OVER (PARTITION BY COALESCE(p.profession_id,0) ${order}) AS rn
          FROM seeker_profiles p JOIN users u ON u.id=p.user_id WHERE ${base}) t WHERE rn <= 4`, p);
      shown = groups.map((g) => ({ ...g, rows: rows.filter((r) => Number(r.profession_id) === g.id) }));
    }
    const packs = await db.many(`SELECT k.*, c.name AS category_name FROM candidate_packs k LEFT JOIN categories c ON c.id=k.category_id
      WHERE k.employer_id=$1 AND k.credits_left > 0 AND k.expires_at > now() ORDER BY k.expires_at`, [req.employer.id]);
    res.page('employer/candidates', { title: 'Find candidates', plan, everything, shown, groups, categories, packs, PACKS, prof, page, pages,
      filters: { q, province, minyears }, PROVINCES, totalFound: groups.reduce((a, g) => a + g.n, 0) });
  } catch (e) { next(e); }
});

// Buying a pack makes an ordinary payment; an admin confirms it and the credits appear.
router.post('/candidates/packs', async (req, res, next) => {
  try {
    if (postGate(req, res, 'buying candidate packs')) return;
    const kind = U.oneOf(req.body.pack, Object.keys(PACKS), '');
    if (!kind) return res.redirect('/employer/candidates');
    let category = null;
    if (PACKS[kind].oneProfession) {
      const id = U.int(req.body.category, 1, 2147483647, 0);
      category = id ? (await db.one('SELECT id FROM categories WHERE id=$1', [id])) : null;
      if (!category) { req.session.flash = { type: 'warn', text: 'Choose the profession for this pack.' }; return res.redirect('/employer/candidates'); }
    }
    if (await tooManyPending(req.user.id)) { req.session.flash = { type: 'warn', text: 'You already have several payments waiting. Finish or wait for those first.' }; return res.redirect('/employer'); }
    const pay = await db.one("INSERT INTO payments (reference, user_id, purpose, amount_zmw, pack, category_id) VALUES ($1,$2,'candidate_pack',$3,$4,$5) RETURNING id",
      [U.payRef(), req.user.id, PACKS[kind].price, kind, category ? category.id : null]);
    res.redirect(`/pay/${pay.id}`);
  } catch (e) { next(e); }
});

// Unlocking uses one credit, once per person. The credit is taken and the unlock recorded in one step,
// so two clicks at once cannot spend two credits or give the profile away free.
router.post('/candidates/:id(\\d{1,9})/unlock', async (req, res, next) => {
  try {
    if (postGate(req, res, 'unlocking candidates')) return;
    const back = '/employer/candidates' + (U.int(req.body.profession, 0, 2147483647, null) !== null ? '?profession=' + U.int(req.body.profession, 0, 2147483647, 0) : '');
    const out = await db.tx(async (c) => {
      const prof = (await c.query(`SELECT p.id, p.profession_id FROM seeker_profiles p JOIN users u ON u.id=p.user_id WHERE p.id=$1 AND p.discoverable AND u.status='active'`, [req.params.id])).rows[0];
      if (!prof) return { state: 'gone' };
      if ((await c.query('SELECT 1 FROM candidate_unlocks WHERE employer_id=$1 AND profile_id=$2', [req.employer.id, prof.id])).rows[0]) return { state: 'have', id: prof.id };
      const plan = await currentPlan(req.employer.id);
      if (plan.candidate_search === 'full') {
        await c.query('INSERT INTO candidate_unlocks (employer_id, profile_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.employer.id, prof.id]);
        return { state: 'ok', id: prof.id };
      }
      // Use the pack for this profession that runs out soonest.
      const pack = (await c.query(`SELECT id FROM candidate_packs WHERE employer_id=$1 AND credits_left > 0 AND expires_at > now() AND (category_id IS NULL OR category_id=$2)
        ORDER BY (category_id IS NULL), expires_at, id LIMIT 1 FOR UPDATE`, [req.employer.id, prof.profession_id])).rows[0];
      if (!pack) return { state: 'nocredit' };
      await c.query('UPDATE candidate_packs SET credits_left = credits_left - 1 WHERE id=$1', [pack.id]);
      await c.query('INSERT INTO candidate_unlocks (employer_id, profile_id, pack_id) VALUES ($1,$2,$3)', [req.employer.id, prof.id, pack.id]);
      return { state: 'ok', id: prof.id };
    });
    if (out.state === 'gone') { req.session.flash = { type: 'warn', text: 'This person is no longer in candidate search.' }; return res.redirect(back); }
    if (out.state === 'nocredit') { req.session.flash = { type: 'warn', text: 'You have no unlocks left for this profession, or your pack has expired. Buy a pack below.' }; return res.redirect(back + '#packs'); }
    if (out.state === 'ok') req.session.flash = { type: 'ok', text: 'Unlocked. You can now see their contact details and CV.' };
    res.redirect(`/employer/candidates/${out.id}`);
  } catch (e) {
    // Two clicks at once: the second one finds the profile already unlocked and nothing is charged twice.
    if (e && e.code === '23505') return res.redirect(`/employer/candidates/${req.params.id}`);
    next(e);
  }
});

async function unlocked(req) {
  const plan = await currentPlan(req.employer.id);
  const row = await db.one(`SELECT p.*, u.full_name, u.email, u.phone, c.name AS profession FROM seeker_profiles p JOIN users u ON u.id=p.user_id LEFT JOIN categories c ON c.id=p.profession_id
    WHERE p.id=$1 AND p.discoverable AND u.status='active' AND (EXISTS (SELECT 1 FROM candidate_unlocks cu WHERE cu.employer_id=$2 AND cu.profile_id=p.id) OR $3::boolean)`,
    [req.params.id, req.employer.id, plan.candidate_search === 'full']);
  return row;
}

router.get('/candidates/:id(\\d{1,9})', async (req, res, next) => {
  try {
    const cand = await unlocked(req);
    if (!cand) { req.session.flash = { type: 'warn', text: 'Unlock this profile first, or the person has left candidate search.' }; return res.redirect('/employer/candidates'); }
    res.page('employer/unlocked', { title: cand.full_name, cand, ...(await cvParts(cand.id)), STAGES });
  } catch (e) { next(e); }
});

router.get('/candidates/:id(\\d{1,9})/cv', async (req, res, next) => {
  try {
    const cand = await unlocked(req);
    if (!cand || !cand.cv_file_data) return res.status(404).page('error', { title: 'No CV', message: 'This person has not uploaded a CV file, or it is not unlocked.' });
    res.set({ 'Content-Type': cand.cv_file_type, 'Content-Disposition': `attachment; filename="${cand.cv_file_name}"`, 'X-Content-Type-Options': 'nosniff' }).send(cand.cv_file_data);
  } catch (e) { next(e); }
});

module.exports = router;
