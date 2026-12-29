# Ntchito (working name): job marketplace for Zambia

A real website. Employers post jobs, job seekers apply, and you run it from an admin area.
Employers pay by mobile money and you confirm the payment by hand.

## 1. What is included

- Public: home page, job search (keyword, province, category), job pages, a page for people looking for work and graduates, plans page, privacy and terms drafts.
- Job seekers: sign up with email or phone and a password, profile, CV (typed or PDF up to 2 MB), apply in one step, save jobs, alerts (saved only), applications list.
- Employers: company page, post jobs, see applicants, move them through stages, search candidates (depends on plan), buy a plan, feature a job, boost a profile.
- Admin: approve jobs and employers, confirm payments, handle reports, suspend accounts.
- Security: passwords hashed, CSRF protection, rate limiting on login, strict browser security headers, each employer sees only its own applicants.

## 2. What is NOT included (be clear with yourself about this)

- **Job alerts are stored but never sent**, and there is no WhatsApp. Verification codes and "your application moved" messages are sent by SMS or email only once you connect a gateway (section 10).
- **"Apply by email" does not send.** It shows the employer's address and a prepared message.
- **Forgotten passwords are handled by an admin**, not automatically (section 6).
- **No live MTN or Airtel Money API.** Payments are manual (see section 6).
- **No messaging between users** (the table exists for later).
- **People pictures on the home page are illustrations**, not real people. Please replace them with real photos only with permission.
- **CVs are stored inside the database** (limit 2 MB each). This is fine to start. Move to file storage if you grow.
- Privacy and terms pages are drafts. Have a Zambian lawyer review them before launch.
- Prices are examples: Free (2 listings), Standard K400, Premium K900 per 30 days; feature a job K150 for 7 days; boost a profile K50 for 14 days.

## 3. What happens to the database

The site uses **PostgreSQL**, one database with these groups of tables:

| Group | Tables |
|---|---|
| People | users, seeker_profiles, work_experience, education, skills, profile_skills |
| Employers | employers, employer_members |
| Jobs | categories, jobs, applications, saved_jobs, job_alerts, messages |
| Money | plans, subscriptions, payments, featured_purchases |
| Safety | reports, verification_codes, password_resets, audit_log |
| Messages | notifications |
| Logins | session |

- You never create tables by hand. Every time the site starts it runs `db/schema.sql`, which only creates what is missing. It never deletes data.
- The first start also adds the categories, the three plans and your admin login.
- The database lives with your cloud provider, not inside the website. You can redeploy the site and the data stays.
- **Backups:** paid database plans usually include them; check your provider. Also take your own copy regularly:

```
pg_dump "YOUR_DATABASE_URL" > ntchito-backup.sql
```

Keep copies somewhere other than your laptop only. Your users' personal details are in there, so protect the file.

## 4. Deploy on managed cloud (step by step)

This guide uses **GitHub** (stores the code), **Neon** (database) and **Render** (runs the website). Free tiers change and may sleep when idle, so check each provider's current pricing and screens. Menu names may differ slightly from what is written here. Pick the region closest to Zambia that they offer (often Europe or South Africa if listed).

### Step 1: Put the code on GitHub
1. Create a free account at github.com and make a **private** repository called `ntchito`.
2. Unzip this project. Upload all files and folders (not `node_modules`, not `.env`). You can drag them into the repository page, or use git if you know it.

### Step 2: Create the database on Neon
1. Sign up at neon.tech and create a project. Choose the nearest region.
2. Copy the **connection string**. It begins with `postgres://` or `postgresql://`. This is your `DATABASE_URL`. Keep it secret.

### Step 3: Create the website on Render
1. Sign up at render.com and choose **New > Web Service**. Connect your GitHub repository.
2. Settings:
   - Runtime: **Node**
   - Build command: `npm install`
   - Start command: `npm start`
3. Under **Environment**, add these variables:

| Name | Value |
|---|---|
| `DATABASE_URL` | the string from Neon |
| `SESSION_SECRET` | a long random text (see below) |
| `NODE_ENV` | `production` |
| `SITE_NAME` | your site's name |
| `SUPPORT_EMAIL` | the email people contact |
| `PAY_ACCOUNT_NAME` | the name on your mobile money account |
| `PAY_MTN_NUMBER` | your MTN number |
| `PAY_AIRTEL_NUMBER` | your Airtel number |
| `ADMIN_EMAIL` | your login email |
| `ADMIN_NAME` | your name |
| `ADMIN_PASSWORD` | a long password, 10+ characters |

   Make a `SESSION_SECRET` with Node installed: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`, or type 40+ random characters.
4. Click **Create Web Service**. The first start builds the tables and creates your admin.
5. Open the address Render gives you (something.onrender.com). Log in at `/login` with your admin email and password.
6. **Now delete `ADMIN_PASSWORD`** from the Render environment settings and save.

If the site does not start, open the **Logs** tab on Render. The message usually says what is missing (often `DATABASE_URL`).

### Step 4: Your own domain (for example yourname.co.zm)
Buy the domain from a registrar (.co.zm domains are handled by ZICTA-accredited registrars). In Render, open **Settings > Custom Domains**, add the domain and copy the DNS records Render shows into your registrar. Render provides the HTTPS certificate.

## 5. Before you tell the public

- [ ] Lawyer reviews `/privacy` and `/terms`. Zambia has a Data Protection Act, so register or comply as advised.
- [ ] Real payment numbers set. Make one small test payment yourself.
- [ ] `ADMIN_PASSWORD` removed from settings, and the admin password is strong and unique.
- [ ] Test the full flow with two or three real employers and seekers.
- [ ] Do **not** run `npm run seed -- --demo` on the live site. It adds fake companies and jobs.
- [ ] Decide who answers `SUPPORT_EMAIL`. Connect an SMS or email gateway (section 10) so codes arrive. Check Passwords in admin daily.
- [ ] Check the paid database plan or backup routine.

## 6. Running it day to day (admin area at `/admin`)

- **Jobs:** an employer's first job waits for your approval. Approving it also marks the employer Verified. Later jobs publish straight away; you can still remove them.
- **Payments:** the employer chooses a plan, sends mobile money, and enters the transaction number on the payment page. Check your phone or statement. Press **Confirm** and the plan, featured job or boost turns on. Press **Reject** if it is wrong. Confirming twice does not double the time.
- **Reports:** people can report a job with a reason. Review, remove the job or suspend the account.
- **TPINs:** under Employers, mark each TPIN checked or reject it.
- **Passwords:** under Passwords, check the person, create a temporary password, send it to them yourself.
- **Log:** see every decision under Log.
- **Employers and users:** suspend if needed.

A suggested rule: confirm payments within a few working hours, and tell employers this on the plans page.

## 7. Changing prices and categories

- **New database:** edit `src/lib/constants.js` before the first start.
- **Existing database:** run in your provider's SQL console, for example
  `UPDATE plans SET price_zmw = 500 WHERE name = 'Standard';`
  Check the exact column names in `db/schema.sql` first.
  The feature price (K150) and boost price (K50) are in `src/lib/constants.js`, so change the file and redeploy.
- Categories can be edited in the `categories` table.

## 8. Run it on your own computer (optional)

You need Node 18 or newer and PostgreSQL.
1. `npm install`
2. Copy `.env.example` to `.env` and fill it in. For a local database use `DATABASE_URL=postgres://postgres@localhost:5432/ntchito` after creating an empty database named `ntchito`.
3. `npm start` and open http://localhost:3000.
4. For demo data (never on the live site): `npm run seed -- --demo`. Demo logins use the password `DemoPass123`.
5. Tests: with the site running, `BASE=http://localhost:3000 ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run smoke` (this adds test data).

## 9. New in this version

- **Verification:** a phone number or email is confirmed with a 6-digit code before applying or posting (once a gateway is connected).
- **TPIN:** employers add a 10-digit TPIN before posting. An admin checks it under Employers, and checked employers show a "TPIN checked" badge.
- **Forgot password:** people request a reset; an admin creates a one-time temporary password under Passwords and passes it on. The person must choose their own at first login.
- **Settings:** download my data (a file) and delete my account (needs password and the word DELETE). Payment records stay, without the name.
- **Activity log:** every admin decision is recorded under Log.
- **Trust:** report reasons, "usually replies within N days" (shown after 3 answered applications), "seen by the employer", messages when status changes, and filters for closing soon and minimum pay.
- Fixed: one-time messages such as "Application sent" could occasionally vanish. The site now saves the session before redirecting.

## 10. Connect text and email sending

The site posts a small web request to an address you set. Anything that accepts it works: a tiny relay in front of your SMS aggregator or email provider.

- `SMS_WEBHOOK_URL` receives `{"to":"260971234567","message":"...","from":"Ntchito"}`
- `EMAIL_WEBHOOK_URL` receives `{"to":"a@b.com","subject":"...","message":"..."}`
- Add `SMS_WEBHOOK_TOKEN` or `EMAIL_WEBHOOK_TOKEN` if the service wants a bearer token. Answer any 2xx for success.
- With a gateway connected, verification turns on by itself. Without one, codes cannot reach anyone, so verification stays off (override with `REQUIRE_VERIFICATION`).
- Messages that could not be sent are shown as "(not sent)" to the person and recorded in the `notifications` table.
- Never set `SHOW_CODES` on the live site.

## 10b. Good next steps

1. SMS and WhatsApp alerts for saved searches.
2. Email to employers for new applications, and a self-service password reset by SMS code.
3. WhatsApp (needs Meta Business approval and message templates).
4. Automatic mobile money (MTN MoMo and Airtel Money APIs).
5. Move CVs to file storage.
6. Real photos and success stories, with consent.

## 11. Gigs, tradespeople and introductions

A section for short piece-work jobs (carpenters, plumbers, welders and similar).

- **Gigs** (`/gigs`): anyone with an account can post a gig, free. Tradespeople send quotes. The poster hires one. Gig phone numbers show only to signed-in people. An admin can remove any gig (Admin, "Gigs admin").
- **Tradespeople** (`/gigs?tab=people`): search is a dropdown of trades (Carpenter, Plumber, Welder, Mechanic and more) plus a province dropdown. Choosing a trade shows matching profiles at once. A profile is listed when it has a trade, a town and a phone number.
- **Phone numbers are private.** A tradesperson's number is never on their profile. A client taps "Request an introduction". An admin approves it (Admin, "Intros"). The tradesperson is sent an SMS and answers YES or No on the site. Only after YES do both people see each other's numbers. The client is then asked whether the job went ahead, which gives each profile a "jobs done through Ntchito" count.
- Limits: a client can have 3 open requests, and only one per tradesperson. A tradesperson set to "Not taking work" cannot be asked.
- Work photos are public JPG, PNG or WebP files up to 3 MB, checked by their first bytes and stored in the database.
- The SMS to the tradesperson and the client uses the same gateway as verification codes (section 9). With no gateway connected, messages are written to the server log and the YES step still works on the site.
- Run `npm run seed -- --demo` to add 7 example tradespeople and 3 gigs on a test database (tradesperson login: phone 0977100101, password DemoPass123).
- Test: with the site running, `BASE=http://localhost:3000 ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run smoke:gigs`.
- The database change is automatic on the next start (new tables and a `trade` account type).

## 12. Security notes (read before going live)

What was audited and fixed, and what you need to know when running the site.

**Settings the site now insists on (production)**
- `SESSION_SECRET` must be a long random value (16+ characters). The site will not start with a missing, short or example value.
- `SHOW_CODES` is ignored in production. Verification codes are never shown on screen on a live site.
- Messages that hold a one-time code are never written to the log in production. Other unsent messages are logged only with a masked address, unless you set `LOG_UNSENT_MESSAGES=true`.

**Database connection**
- A hosted database is reached over SSL with the certificate checked. Set `DATABASE_SSL=false` only for a database on a private network, and `DATABASE_SSL=no-verify` only as a last resort (the site warns at start-up). Any `sslmode=` in the address is ignored so it cannot weaken this by accident.
- The connection pool has a limit (`DB_POOL_MAX`, default 10), a connect timeout and a statement timeout, so a database problem shows up as a quick error and not a hung site.
- Errors on idle connections are counted and logged with a `[db]` label. `/readyz` checks the database (503 when it cannot answer) and shows pool numbers; point the host's health check at `/readyz` if you want the host to restart a site that has lost its database, or at `/healthz` if you only want to know the process is alive.

**Passwords**
- A temporary password is shown once, on the page that creates it, with "do not store" headers. It is not kept in the session, a message, the log or the page afterwards. It stops working after 24 hours and the person's other sessions are ended when it is created. Pass it on by a call or WhatsApp, as before.
- Changing a password signs out every other session of that account.
- Eight wrong passwords in a row pause that account for 10 minutes (and the address limiter still applies). The login message is the same for every kind of failure. Trade-off: someone can pause another person's account by guessing wrongly on purpose; it lasts only 10 minutes, and an admin can create a temporary password, which clears the pause.
- Passwords are limited to 72 bytes, which is all the hashing method reads, so none is silently cut.

**Verification codes**
- Stored as a keyed hash (HMAC) tied to the person, the kind and the exact address or number, so the table alone is useless and a code for an old address cannot verify a new one.
- Wrong tries are counted by the database in one step: five tries, even if many are sent at once.

**Forms and uploads**
- Every form needs its security token. Only the two upload forms (CV, work photo) are multipart, and they send the token inside the form. A token in the address bar is no longer accepted anywhere. Requests the browser marks as coming from another website are refused.

**Admin actions**
- Each admin action and its activity-log line are saved together or not at all. Verify and Suspend now say which state they want, so pressing a stale page twice cannot flip it back. Texts are sent after the change is saved.

**Still on your list**
- Connect an SMS/email gateway (section 10) so codes can be delivered.
- Run `npm audit --omit=dev` now and then, and keep Node and packages updated.
- Back up the database (your provider's backups) and try restoring one before you rely on it.

### 12b. Second audit (added)

- **Live by default.** Any `NODE_ENV` other than `development` or `test` (including none) gets the strict settings: secret check, secure cookies, no on-screen codes. When you run the site on your own computer, set `NODE_ENV=development` in `.env`.
- **No session for plain visitors.** The security token is made only when a page shows a form, so people and bots who only read pages create no database rows.
- **Text messages.** The "YES" text with a tradesperson's number goes only to the verified number on the client's own account, never to a number typed on a form. Texts need verified numbers, so connect a gateway and keep `REQUIRE_VERIFICATION` on. Contact changes, code requests and introductions are limited to 10 texts a day per person. A verify page opened from another website sends nothing.
- **Limits.** Login/sign-up limits count only failed tries (40 per 15 minutes per address, IPv6 grouped by /64), so people sharing one mobile network cannot lock each other out. Gig and tradesperson pages: 80 views an hour per person, so numbers cannot be collected in bulk. Payment requests: 5 waiting at most; one transaction number pays for one thing.
- **Suspended employers** can open only their dashboard.
- **Odd input** (huge numbers, impossible dates such as 31 February, repeated form fields) gives a clear message, not an error. Ids longer than 9 digits are a plain 404.
- **`/readyz`** shows only up or down publicly; pool details go to the log.
- **Hosting:** `TRUST_PROXY` (default 1) is how many proxies sit in front of the site. Render uses 1.
- **Known limits:** anyone can still register with someone else's email or number until verification is on; and 8 wrong passwords can pause an account for 10 minutes on purpose (an admin temporary password clears it).

## 13. Trying it on Replit (no GitHub)

1. New Repl, Node.js. Upload the unzipped folder (the `.replit` file in it sets the run command).
2. Secrets: `DATABASE_URL` (Neon), `SESSION_SECRET` (long random text), `NODE_ENV=development`, `REQUIRE_VERIFICATION=false`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`.
3. Press Run. Optional demo data, in the Shell: `npm run seed -- --demo` (test copies only).

## 14. Being found on Google

Built in: a sitemap at `/sitemap.xml` (jobs, open gigs, tradesperson profiles, province pages), `/robots.txt`, one canonical address per page, "do not index" on sign-in, settings, error, filtered and expired pages, and JobPosting data on every live job (this is what makes jobs eligible for Google for Jobs).

Set `PUBLIC_URL` (for example `https://nchitozambia.onrender.com`) in Render's Environment so every address uses the right domain.

Your part:
1. Open https://search.google.com/search-console, add the site, verify it, then submit `/sitemap.xml`. Do the same in Bing Webmaster Tools.
2. Use a real custom domain (a `.co.zm` or `.com`) when you can. Free `onrender.com` addresses rank poorly and the free plan sleeps, which slows Google's visits.
3. Keep real jobs on the site. Google ranks pages with real, fresh, specific content. Write full job descriptions with duties, requirements and the town.
4. Get links: Facebook page, WhatsApp groups, LinkedIn, Zambian business directories, universities and colleges, local news.
5. Share each job's link on WhatsApp and Facebook as it is posted.

## 15. Candidate packs (employers pay to unlock contacts and CVs)

Job seekers who tick "Let employers find my profile" choose a profession (one of the job categories) and their years of experience. Employers open **Find candidates** and see people grouped by profession. The list shows only name, title, years of experience and skills.

To see a person's contact details and CV file, an employer unlocks them with a pack:
- **K100: 5 unlocks** in one profession (chosen when buying).
- **K250: 15 unlocks** in one profession (chosen when buying).

Prices and sizes are in `src/lib/constants.js` (`CANDIDATE_PACKS`). Unlocks in a pack can be used for 30 days after you confirm the payment (`CANDIDATE_PACK_DAYS`); a person already unlocked stays unlocked. Each person costs one unlock once; looking again is free. A pack is paid like any other payment (mobile money, then you confirm it under Admin > Payments), and the unlocks appear when you confirm. Premium plan employers still see everyone's contacts without using packs. The job seeker sees which employers unlocked their details on their profile page.

The database change is added automatically when the site starts (it only adds columns and two tables). Existing job seekers appear under "Other or not stated" until they pick a profession.
