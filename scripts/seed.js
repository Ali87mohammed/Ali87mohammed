// Adds made-up employers, jobs and job seekers so you can try the site.
// FOR TESTING ONLY. Do not run this on your live site, because the jobs are not real.
//   npm run seed -- --demo
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');

if (!process.argv.includes('--demo')) {
  console.error('This adds made-up data for testing. Run it as: npm run seed -- --demo');
  process.exit(1);
}
// The demo accounts all share a public password, so the demo data can only be added to a test copy, never a live site.
if (!['development', 'test'].includes(process.env.NODE_ENV) && process.env.ALLOW_DEMO_SEED !== 'yes') {
  console.error('Demo data uses a public password, so it is only added when NODE_ENV=development. (Set ALLOW_DEMO_SEED=yes to override on a throwaway database.)');
  process.exit(1);
}
const PASSWORD = 'DemoPass123';

const employers = [
  ['copperline', 'Copperline Logistics', 'Ndola', 'Copperbelt', 'Standard'],
  ['brightminds', 'Bright Minds Academy', 'Lusaka', 'Lusaka', 'Standard'],
  ['zambezi', 'Zambezi Riverside Lodge', 'Livingstone', 'Southern', 'Free'],
  ['kafue', 'Kafue Basin Farms', 'Kafue', 'Lusaka', 'Free'],
  ['mansa', 'Mansa Community Clinic', 'Mansa', 'Luapula', 'Free'],
  ['northgate', 'Northgate Hardware', 'Kasama', 'Northern', 'Free']
];
// [employer key, category, title, town, province, type, min, max, openings, entry, daysAgo, closesInDays, featuredDays, apply {site,email,link}, description, requirements]
const jobs = [
  ['copperline', 'Accounting & Finance', 'Accounts Assistant', 'Ndola', 'Copperbelt', 'Full-time', 6500, 8500, 1, false, 3, 12, 5, [true, 'careers@copperline.example', ''], 'Support the finance team with daily bookkeeping, supplier payments and month-end reconciliations.', 'Certificate or diploma in accounting, or studying towards one\n2 years in a bookkeeping or accounts clerk role\nComfortable with Excel and accounting software'],
  ['copperline', 'Accounting & Finance', 'Graduate Trainee, Finance', 'Ndola', 'Copperbelt', 'Full-time', 5000, 6000, 2, true, 1, 30, 0, [true, '', ''], 'A 12 month trainee programme rotating through accounts payable, payroll and reporting, with a mentor.', 'Degree or diploma in accounting or finance, finished or finishing this year\nNo work experience needed\nGood with numbers and keen to learn'],
  ['copperline', 'Logistics & Transport', 'Delivery Driver', 'Kitwe', 'Copperbelt', 'Full-time', 4500, 5500, 3, false, 7, 14, 0, [true, '', ''], 'Deliver goods across the Copperbelt and keep the vehicle log up to date.', 'Valid driving licence for light commercial vehicles\nClean driving record'],
  ['brightminds', 'Education', 'Grade 4 Class Teacher', 'Lusaka', 'Lusaka', 'Full-time', 5000, 6500, 2, false, 5, 20, 0, [true, '', ''], 'Teach a class of about 30 pupils across the primary curriculum.', 'Teaching certificate or diploma\nExperience with upper primary classes'],
  ['brightminds', 'IT & Telecoms', 'IT Support Technician', 'Lusaka', 'Lusaka', 'Contract', 6000, 7500, 1, false, 9, 11, 0, [true, 'ict@brightminds.example', ''], 'Look after computers, the school network and projectors across two campuses.', 'Diploma in IT or networking\nHands-on Windows and Wi-Fi troubleshooting'],
  ['zambezi', 'Hospitality & Tourism', 'Front Desk Receptionist', 'Livingstone', 'Southern', 'Full-time', 4200, 5000, 1, true, 2, 9, 4, [true, 'jobs@zambezi.example', ''], 'Welcome guests, manage bookings and handle payments at a riverside lodge. Shift work including weekends.', 'Grade 12 certificate\nGood spoken English'],
  ['kafue', 'Agriculture', 'Horticulture Farm Supervisor', 'Kafue', 'Lusaka', 'Full-time', 7000, 9000, 1, false, 8, 15, 0, [false, '', 'https://example.com/careers/farm-supervisor'], 'Lead a crew of 25 on a vegetable farm: planting, harvest, irrigation and daily field records.', 'Diploma in agriculture or equivalent field experience\n3 years supervising farm workers'],
  ['mansa', 'Health', 'Clinical Officer', 'Mansa', 'Luapula', 'Contract', 9000, 12000, 1, false, 6, 25, 0, [true, '', ''], 'Provide outpatient care and run the maternal and child health days. A 12 month renewable contract.', 'Clinical officer qualification with a current practising licence\n2 years in a district clinic or hospital'],
  ['northgate', 'Retail & Sales', 'Shop Attendant', 'Kasama', 'Northern', 'Full-time', 3000, 3800, 2, true, 1, 7, 0, [false, 'shop@northgate.example', ''], 'Serve customers, keep shelves stocked and record sales at a busy hardware shop.', 'Grade 12 certificate\nBasic maths and honest cash handling']
];
const seekers = [
  ['chileshe', 'Chileshe Mwansa', 'Kitwe', 'Copperbelt', 'Accounts clerk with 3 years in wholesale', 'looking', '', '', 'classic', true, ['Bookkeeping', 'Excel'], 'Accounting & Finance', 3],
  ['natasha', 'Natasha Zulu', 'Ndola', 'Copperbelt', 'Finance graduate, first role', 'graduated', 'Diploma in Business Studies', 'Jul 2026', 'two', true, ['Excel', 'Reporting', 'Data entry'], 'Accounting & Finance', 0],
  ['brian', 'Brian Tembo', 'Lusaka', 'Lusaka', 'Teacher and sports coach', 'looking', '', '', 'compact', true, ['Lesson planning', 'Football coaching'], 'Education', 7],
  ['gladys', 'Gladys Phiri', 'Livingstone', 'Southern', 'Final-year tourism student', 'graduating', 'Diploma in Tourism', 'Jul 2027', 'two', false, ['Bookings', 'Customer service'], 'Hospitality & Tourism', null],
  ['mwila', 'Mwila Banda', 'Lusaka', 'Lusaka', 'Senior accountant, audit and tax', 'looking', 'ZICA', '', 'classic', true, ['Audit', 'Tax returns', 'IFRS'], 'Accounting & Finance', 9],
  ['tendai', 'Tendai Moyo', 'Kabwe', 'Central', 'Primary school teacher', 'looking', '', '', 'compact', true, ['Classroom management', 'Mathematics'], 'Education', 4],
  ['temwani', 'Temwani Lungu', 'Lusaka', 'Lusaka', 'Registered nurse', 'looking', '', '', 'classic', true, ['Patient care', 'Triage'], 'Health', 5],
  ['kondwani', 'Kondwani Daka', 'Lusaka', 'Lusaka', 'Network technician', 'looking', '', '', 'two', true, ['Networking', 'Support'], 'IT & Telecoms', 2]
];

async function main() {
  const hash = await bcrypt.hash(PASSWORD, 10);
  const cat = Object.fromEntries((await pool.query('SELECT id, name FROM categories')).rows.map((r) => [r.name, r.id]));
  const plan = Object.fromEntries((await pool.query('SELECT id, name FROM plans')).rows.map((r) => [r.name, r.id]));
  const eid = {}, pid = {};

  for (const [key, name, town, province, planName] of employers) {
    const email = `${key}@demo.ntchito.example`;
    if ((await pool.query('SELECT 1 FROM users WHERE email=$1', [email])).rowCount) { console.log('Demo data already exists, nothing added.'); await pool.end(); return; }
    const u = (await pool.query("INSERT INTO users (role,email,password_hash,full_name) VALUES ('employer',$1,$2,$3) RETURNING id", [email, hash, name + ' team'])).rows[0];
    const e = (await pool.query('INSERT INTO employers (name,description,town,province,verified,tpin,tpin_status) VALUES ($1,$2,$3,$4,true,$5,$6) RETURNING id', [name, `${name} is an example employer for testing.`, town, province, '1000000000', 'checked'])).rows[0];
    await pool.query("INSERT INTO employer_members (employer_id,user_id,role) VALUES ($1,$2,'owner')", [e.id, u.id]);
    if (planName !== 'Free') await pool.query("INSERT INTO subscriptions (employer_id,plan_id,starts_on,ends_on) VALUES ($1,$2,CURRENT_DATE,CURRENT_DATE+30)", [e.id, plan[planName]]);
    eid[key] = e.id;
  }
  const jid = [];
  for (const j of jobs) {
    const [ek, c, title, town, province, type, min, max, openings, entry, ago, closes, feat, ap, desc, reqs] = j;
    const r = await pool.query(`INSERT INTO jobs (employer_id,category_id,title,description,requirements,town,province,job_type,entry_level,salary_min,salary_max,openings,apply_on_site,apply_email,apply_link,closes_on,status,featured_until,created_at,published_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,CURRENT_DATE+$16::int,'live',CASE WHEN $17::int>0 THEN now()+($17::int*interval '1 day') END, now()-($18::int*interval '1 day'), now()-($18::int*interval '1 day')) RETURNING id`,
      [eid[ek], cat[c], title, desc, reqs, town, province, type, entry, min, max, openings, ap[0], ap[1], ap[2], closes, feat, ago]);
    jid.push(r.rows[0].id);
  }
  for (const [key, name, town, province, headline, stage, course, grad, tpl, disc, skills, profession, years] of seekers) {
    const u = (await pool.query("INSERT INTO users (role,email,password_hash,full_name) VALUES ('seeker',$1,$2,$3) RETURNING id", [`${key}@demo.ntchito.example`, hash, name])).rows[0];
    const p = (await pool.query('INSERT INTO seeker_profiles (user_id,town,province,headline,stage,course,graduation,cv_template,discoverable,profession_id,years_experience) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id', [u.id, town, province, headline, stage, course, grad, tpl, disc, cat[profession] || null, years])).rows[0];
    for (const s of skills) {
      const sk = (await pool.query('INSERT INTO skills (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id', [s])).rows[0];
      await pool.query('INSERT INTO profile_skills (profile_id,skill_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [p.id, sk.id]);
    }
    pid[key] = p.id;
  }
  await pool.query("UPDATE seeker_profiles SET featured_until=now()+interval '6 days' WHERE id=$1", [pid.brian]);
  const apps = [[0, 'chileshe', 'Shortlisted'], [0, 'natasha', 'New'], [1, 'natasha', 'New'], [3, 'brian', 'New'], [5, 'gladys', 'Shortlisted']];
  for (const [ji, who, status] of apps) await pool.query('INSERT INTO applications (job_id,profile_id,status) VALUES ($1,$2,$3)', [jid[ji], pid[who], status]);

  // Example tradespeople and gigs. [key, name, phone, trades, town, province, rate, years, availability, about, [work titles]]
  const trades = [
    ['joseph', 'Joseph Banda', '260977100101', ['Carpenter'], 'Lusaka', 'Lusaka', 'K250 per day', 12, 'Available now', 'Doors, wardrobes, roof timber and kitchen units. I bring my own tools.', ['Built-in wardrobe and shelves', 'Six panel doors for a new house']],
    ['moses', 'Moses Phiri', '260966200202', ['Plumber'], 'Ndola', 'Copperbelt', 'K150 per call-out', 8, 'Available now', 'Leaks, geyser fitting, new taps and toilets, borehole pipework.', ['Rebuilt bathroom pipework']],
    ['kelvin', 'Kelvin Mwale', '260955300303', ['Welder'], 'Kitwe', 'Copperbelt', 'Price per job', 10, 'Busy this week', 'Security gates, window guards and steel frames.', ['Security gate and window guards']],
    ['grace', 'Grace Tembo', '260974400404', ['Painter', 'Tiler'], 'Livingstone', 'Southern', 'K120 per day', 6, 'Available now', 'Interior and exterior painting, floor and wall tiling.', ['Three-bedroom house, inside and out']],
    ['peter', 'Peter Zulu', '260963500505', ['Electrician'], 'Chipata', 'Eastern', 'K200 per day', 9, 'Available now', 'House wiring, sockets, lights and distribution boards.', ['Rewired a four-room house']],
    ['agnes', 'Agnes Mulenga', '260972600606', ['Tailor'], 'Kabwe', 'Central', 'Price per piece', 14, 'Available now', 'School uniforms, chitenge outfits and curtains.', ['Forty school uniforms']],
    ['brian-m', 'Brian Lungu', '260951700707', ['Mechanic'], 'Kasama', 'Northern', 'Ask for a quote', 7, 'Not taking work', 'Servicing, brakes and gearbox repairs for small trucks and cars.', ['Brake and suspension repair']]
  ];
  const tid = {};
  for (const [key, name, phone, tr, town, province, rate, years, avail, about, work] of trades) {
    const u = (await pool.query("INSERT INTO users (role,phone,password_hash,full_name) VALUES ('trade',$1,$2,$3) RETURNING id", [phone, hash, name])).rows[0];
    const p = (await pool.query('INSERT INTO trade_profiles (user_id,trades,town,province,rate,years,availability,about) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [u.id, tr, town, province, rate, years, avail, about])).rows[0];
    for (const w of work) await pool.query('INSERT INTO trade_work (profile_id,title,town,year) VALUES ($1,$2,$3,$4)', [p.id, w, town, String(new Date().getFullYear())]);
    tid[key] = p.id;
  }
  const poster = (await pool.query("SELECT id FROM users WHERE email='brightminds@demo.ntchito.example'")).rows[0].id;
  const gigs = [
    ['Fit two wooden doors and frames', 'Carpenter', 'Two bedroom doors and frames to fit in a house in Chelstone. Doors are already bought.', 'Lusaka', 'Lusaka', 1800, 6],
    ['Weld a security gate for a house', 'Welder', 'Sliding gate for a two metre opening, with a small side door.', 'Kitwe', 'Copperbelt', 3500, 14],
    ['Paint the inside of a three-bedroom house', 'Painter', 'Walls and ceilings in all rooms. Paint is bought. Two coats.', 'Livingstone', 'Southern', 4000, 20]
  ];
  for (const [title, trade, desc, town, province, budget, days] of gigs) await pool.query("INSERT INTO gigs (user_id,title,trade,description,town,province,budget_zmw,needed_on,phone) VALUES ($1,$2,$3,$4,$5,$6,$7,CURRENT_DATE+$8::int,'260965550111')", [poster, title, trade, desc, town, province, budget, days]);

  console.log('Demo data added. Log in with any of these (password: ' + PASSWORD + '):');
  console.log('  Job seeker: chileshe@demo.ntchito.example');
  console.log('  Employer:   copperline@demo.ntchito.example');
  console.log('  Tradesperson: log in with the phone number 0977100101 (Joseph Banda, carpenter)');
  await pool.end();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
