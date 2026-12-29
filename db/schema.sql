-- Ntchito database schema (PostgreSQL 13 or newer).
-- Safe to run more than once: every statement checks first.

CREATE EXTENSION IF NOT EXISTS citext;

-- ---------- people ----------

CREATE TABLE IF NOT EXISTS users (
  id              BIGSERIAL PRIMARY KEY,
  role            TEXT NOT NULL CHECK (role IN ('seeker','employer','admin')),
  email           CITEXT UNIQUE,
  phone           TEXT UNIQUE,                -- stored as digits with country code, e.g. 260971234567
  password_hash   TEXT NOT NULL,
  full_name       TEXT NOT NULL,
  phone_verified  BOOLEAN NOT NULL DEFAULT FALSE,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS seeker_profiles (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  town           TEXT NOT NULL DEFAULT '',
  province       TEXT NOT NULL DEFAULT '',
  headline       TEXT NOT NULL DEFAULT '',
  stage          TEXT NOT NULL DEFAULT 'looking' CHECK (stage IN ('looking','graduating','graduated','open')),
  course         TEXT NOT NULL DEFAULT '',
  graduation     TEXT NOT NULL DEFAULT '',     -- free text such as "Jul 2027"
  cv_template    TEXT NOT NULL DEFAULT 'classic' CHECK (cv_template IN ('classic','compact','two')),
  cv_file_name   TEXT,
  cv_file_type   TEXT,
  cv_file_data   BYTEA,                        -- uploaded CV (PDF or Word), kept small
  featured_until TIMESTAMPTZ,
  discoverable   BOOLEAN NOT NULL DEFAULT FALSE,  -- the seeker chose to appear in employer candidate search
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS work_experience (
  id          BIGSERIAL PRIMARY KEY,
  profile_id  BIGINT NOT NULL REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  job_title   TEXT NOT NULL,
  employer    TEXT NOT NULL DEFAULT '',
  period      TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS education (
  id          BIGSERIAL PRIMARY KEY,
  profile_id  BIGINT NOT NULL REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  institution TEXT NOT NULL,
  qualification TEXT NOT NULL DEFAULT '',
  year        TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS skills (
  id   BIGSERIAL PRIMARY KEY,
  name CITEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS profile_skills (
  profile_id BIGINT NOT NULL REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  skill_id   BIGINT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (profile_id, skill_id)
);

-- ---------- employers ----------

CREATE TABLE IF NOT EXISTS employers (
  id                  BIGSERIAL PRIMARY KEY,
  name                TEXT NOT NULL,
  description         TEXT NOT NULL DEFAULT '',
  town                TEXT NOT NULL DEFAULT '',
  province            TEXT NOT NULL DEFAULT '',
  website             TEXT NOT NULL DEFAULT '',
  registration_number TEXT NOT NULL DEFAULT '',
  verified            BOOLEAN NOT NULL DEFAULT FALSE,
  suspended           BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employer_members (
  id          BIGSERIAL PRIMARY KEY,
  employer_id BIGINT NOT NULL REFERENCES employers(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner','recruiter'))
);

-- ---------- jobs ----------

CREATE TABLE IF NOT EXISTS categories (
  id   SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS jobs (
  id             BIGSERIAL PRIMARY KEY,
  employer_id    BIGINT NOT NULL REFERENCES employers(id) ON DELETE CASCADE,
  category_id    INT NOT NULL REFERENCES categories(id),
  title          TEXT NOT NULL,
  description    TEXT NOT NULL,
  requirements   TEXT NOT NULL DEFAULT '',     -- one requirement per line
  town           TEXT NOT NULL,
  province       TEXT NOT NULL,
  job_type       TEXT NOT NULL CHECK (job_type IN ('Full-time','Part-time','Contract','Internship')),
  entry_level    BOOLEAN NOT NULL DEFAULT FALSE,
  salary_min     INT,
  salary_max     INT,
  openings       INT NOT NULL DEFAULT 1,
  apply_on_site  BOOLEAN NOT NULL DEFAULT TRUE,
  apply_email    TEXT NOT NULL DEFAULT '',
  apply_link     TEXT NOT NULL DEFAULT '',
  closes_on      DATE NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('draft','pending','live','closed','rejected','removed')),
  featured_until TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS jobs_live_idx ON jobs (status, closes_on, province);
CREATE INDEX IF NOT EXISTS jobs_employer_idx ON jobs (employer_id);

CREATE TABLE IF NOT EXISTS applications (
  id          BIGSERIAL PRIMARY KEY,
  job_id      BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  profile_id  BIGINT NOT NULL REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  cover_note  TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New','Shortlisted','Interview','Not selected','Hired')),
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (job_id, profile_id)                  -- one application per seeker per job
);
CREATE INDEX IF NOT EXISTS applications_profile_idx ON applications (profile_id);

CREATE TABLE IF NOT EXISTS saved_jobs (
  profile_id BIGINT NOT NULL REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  job_id     BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  saved_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, job_id)
);

CREATE TABLE IF NOT EXISTS job_alerts (
  id          BIGSERIAL PRIMARY KEY,
  profile_id  BIGINT NOT NULL REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  category_id INT REFERENCES categories(id),
  province    TEXT NOT NULL DEFAULT '',
  channels    TEXT[] NOT NULL DEFAULT '{SMS}',   -- any of SMS, WhatsApp, Email
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Reserved for a later version (in-app messages between employer and applicant).
CREATE TABLE IF NOT EXISTS messages (
  id             BIGSERIAL PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  sender_id      BIGINT NOT NULL REFERENCES users(id),
  body           TEXT NOT NULL,
  sent_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- money ----------

CREATE TABLE IF NOT EXISTS plans (
  id                 SERIAL PRIMARY KEY,
  name               TEXT NOT NULL UNIQUE,
  listing_limit      INT,                         -- NULL means unlimited
  candidate_search   TEXT NOT NULL DEFAULT 'none' CHECK (candidate_search IN ('none','limited','full')),
  price_zmw          INT NOT NULL DEFAULT 0,
  period_days        INT NOT NULL DEFAULT 30,
  description        TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id          BIGSERIAL PRIMARY KEY,
  employer_id BIGINT NOT NULL REFERENCES employers(id) ON DELETE CASCADE,
  plan_id     INT NOT NULL REFERENCES plans(id),
  starts_on   DATE NOT NULL,
  ends_on     DATE NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','cancelled'))
);
CREATE INDEX IF NOT EXISTS subscriptions_employer_idx ON subscriptions (employer_id, status, ends_on);

CREATE TABLE IF NOT EXISTS payments (
  id            BIGSERIAL PRIMARY KEY,
  reference     TEXT NOT NULL UNIQUE,             -- short code the payer quotes with their mobile money transfer
  user_id       BIGINT NOT NULL REFERENCES users(id),
  purpose       TEXT NOT NULL CHECK (purpose IN ('plan','feature_job','boost_profile')),
  amount_zmw    INT NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'ZMW',
  method        TEXT NOT NULL DEFAULT 'manual' CHECK (method IN ('manual','MTN','Airtel')),
  provider_ref  TEXT NOT NULL DEFAULT '',         -- transaction id from the mobile money message
  plan_id       INT REFERENCES plans(id),
  job_id        BIGINT REFERENCES jobs(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS featured_purchases (
  id          BIGSERIAL PRIMARY KEY,
  payment_id  BIGINT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  target      TEXT NOT NULL CHECK (target IN ('job','profile')),
  job_id      BIGINT REFERENCES jobs(id) ON DELETE CASCADE,
  profile_id  BIGINT REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  days        INT NOT NULL,
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL
);

-- ---------- safety ----------

CREATE TABLE IF NOT EXISTS reports (
  id          BIGSERIAL PRIMARY KEY,
  job_id      BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  reporter_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','removed','dismissed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- sessions (used by the login system) ----------

CREATE TABLE IF NOT EXISTS session (
  sid    VARCHAR NOT NULL PRIMARY KEY,
  sess   JSON NOT NULL,
  expire TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expire_idx ON session (expire);

-- ---------- version 2: verification, TPIN, trust, password help, activity log ----------

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE employers ADD COLUMN IF NOT EXISTS tpin TEXT NOT NULL DEFAULT '';
ALTER TABLE employers ADD COLUMN IF NOT EXISTS tpin_status TEXT NOT NULL DEFAULT 'none' CHECK (tpin_status IN ('none','pending','checked','rejected'));

ALTER TABLE applications ADD COLUMN IF NOT EXISTS viewed_at TIMESTAMPTZ;           -- first time the employer opened the applicant list
ALTER TABLE applications ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;   -- first time the employer answered; used for "usually replies within"

-- One-time codes sent by SMS or email. Only a hash of the code is stored.
CREATE TABLE IF NOT EXISTS verification_codes (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('email','phone')),
  code_hash  TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS verification_codes_user_idx ON verification_codes (user_id, kind, created_at DESC);

-- "I forgot my password": an admin checks the request and issues a temporary password.
CREATE TABLE IF NOT EXISTS password_resets (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT REFERENCES users(id) ON DELETE CASCADE,   -- NULL when no account matched
  ident      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','issued','dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_at TIMESTAMPTZ
);

-- Messages the site sent to job seekers when an employer changed their application status.
CREATE TABLE IF NOT EXISTS notifications (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id BIGINT REFERENCES applications(id) ON DELETE SET NULL,
  channel        TEXT NOT NULL,
  body           TEXT NOT NULL,
  delivered      BOOLEAN NOT NULL DEFAULT FALSE,   -- TRUE only when a text or email gateway accepted it
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

-- Who did what. Admin decisions, and a few user events such as TPIN changes and deleted accounts.
CREATE TABLE IF NOT EXISTS audit_log (
  id         BIGSERIAL PRIMARY KEY,
  actor_id   BIGINT,
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_created_idx ON audit_log (created_at DESC);

-- Payment records are kept for accounting when someone deletes their account.
ALTER TABLE payments ALTER COLUMN user_id DROP NOT NULL;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.referential_constraints rc
             WHERE rc.constraint_name = 'payments_user_id_fkey' AND rc.delete_rule <> 'SET NULL') THEN
    ALTER TABLE payments DROP CONSTRAINT payments_user_id_fkey;
    ALTER TABLE payments ADD CONSTRAINT payments_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;


-- ---------- gigs, tradespeople and introductions (v3) ----------
-- Only changed when it does not yet allow 'trade', so a deploy does not lock and rescan the users table every time.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='users_role_check' AND pg_get_constraintdef(oid) LIKE '%trade%') THEN
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('seeker','employer','admin','trade'));
  END IF;
END $$;

-- A tradesperson's public profile. Their phone number is the one on their user account and is never shown on the profile.
CREATE TABLE IF NOT EXISTS trade_profiles (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  trades       TEXT[] NOT NULL DEFAULT '{}',
  town         TEXT NOT NULL DEFAULT '',
  province     TEXT NOT NULL DEFAULT '',
  rate         TEXT NOT NULL DEFAULT '',
  years        INT,
  availability TEXT NOT NULL DEFAULT 'Available now',
  about        TEXT NOT NULL DEFAULT '',
  whatsapp     BOOLEAN NOT NULL DEFAULT TRUE,
  suspended    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Jobs a tradesperson has done. The photo is public and stored in the database like CVs are.
CREATE TABLE IF NOT EXISTS trade_work (
  id          BIGSERIAL PRIMARY KEY,
  profile_id  BIGINT NOT NULL REFERENCES trade_profiles(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  town        TEXT NOT NULL DEFAULT '',
  year        TEXT NOT NULL DEFAULT '',
  photo_type  TEXT,
  photo_data  BYTEA,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trade_work_profile_idx ON trade_work (profile_id, created_at DESC);

-- Short piece-work jobs. Anyone with an account can post one.
CREATE TABLE IF NOT EXISTS gigs (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  trade       TEXT NOT NULL,
  description TEXT NOT NULL,
  town        TEXT NOT NULL,
  province    TEXT NOT NULL,
  budget_zmw  INT NOT NULL DEFAULT 0,
  needed_on   DATE NOT NULL,
  phone       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','taken','closed','removed')),
  views       INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gigs_status_idx ON gigs (status, created_at DESC);
CREATE INDEX IF NOT EXISTS gigs_user_idx ON gigs (user_id);

CREATE TABLE IF NOT EXISTS gig_quotes (
  id         BIGSERIAL PRIMARY KEY,
  gig_id     BIGINT NOT NULL REFERENCES gigs(id) ON DELETE CASCADE,
  profile_id BIGINT NOT NULL REFERENCES trade_profiles(id) ON DELETE CASCADE,
  price_zmw  INT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','withdrawn','hired','not_chosen')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (gig_id, profile_id)
);

-- "Request an introduction": a client asks for a tradesperson's number. An admin checks the request, the tradesperson says YES,
-- and only then do the two people see each other's numbers.
CREATE TABLE IF NOT EXISTS intro_requests (
  id         BIGSERIAL PRIMARY KEY,
  profile_id BIGINT NOT NULL REFERENCES trade_profiles(id) ON DELETE CASCADE,
  client_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job        TEXT NOT NULL,
  town       TEXT NOT NULL,
  needed_on  DATE NOT NULL,
  budget_zmw INT NOT NULL DEFAULT 0,
  phone      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','waiting','introduced','declined','rejected')),
  outcome    TEXT CHECK (outcome IN ('done','not_done')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS intro_client_idx ON intro_requests (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS intro_profile_idx ON intro_requests (profile_id, status);
CREATE INDEX IF NOT EXISTS intro_status_idx ON intro_requests (status, created_at);

-- ---------- version 4: security hardening ----------
-- A code is tied to the address it was sent to, so changing the address cannot reuse an old code.
ALTER TABLE verification_codes ADD COLUMN IF NOT EXISTS target TEXT NOT NULL DEFAULT '';
-- A temporary password stops working after 24 hours.
ALTER TABLE users ADD COLUMN IF NOT EXISTS temp_expires_at TIMESTAMPTZ;
-- Repeated wrong passwords lock that one account for a while (the per-address limiter alone cannot do this).
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_logins INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS session_user_idx ON session (((sess->>'userId')));

-- ---------- version 5: pay to unlock candidates ----------
-- A job seeker names their profession (one of the job categories) and their years of experience, so employers can search by profession.
ALTER TABLE seeker_profiles ADD COLUMN IF NOT EXISTS profession_id INT REFERENCES categories(id) ON DELETE SET NULL;
ALTER TABLE seeker_profiles ADD COLUMN IF NOT EXISTS years_experience INT CHECK (years_experience BETWEEN 0 AND 60);
CREATE INDEX IF NOT EXISTS seeker_profession_idx ON seeker_profiles (profession_id) WHERE discoverable;

-- A candidate pack is paid for like any other payment.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS pack TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS category_id INT REFERENCES categories(id);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='payments_purpose_check' AND pg_get_constraintdef(oid) LIKE '%candidate_pack%') THEN
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_purpose_check;
    ALTER TABLE payments ADD CONSTRAINT payments_purpose_check CHECK (purpose IN ('plan','feature_job','boost_profile','candidate_pack'));
  END IF;
END $$;

-- What an employer bought: a number of profiles they may unlock, for any profession or for one.
CREATE TABLE IF NOT EXISTS candidate_packs (
  id           BIGSERIAL PRIMARY KEY,
  employer_id  BIGINT NOT NULL REFERENCES employers(id) ON DELETE CASCADE,
  payment_id   BIGINT NOT NULL UNIQUE REFERENCES payments(id),
  kind         TEXT NOT NULL CHECK (kind IN ('five','fifteen')),
  category_id  INT REFERENCES categories(id),          -- NULL means any profession
  credits_total INT NOT NULL CHECK (credits_total > 0),
  credits_left INT NOT NULL CHECK (credits_left >= 0),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- A pack's unlocks can be used for 30 days from the day the payment is confirmed.
ALTER TABLE candidate_packs ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 days';
CREATE INDEX IF NOT EXISTS candidate_packs_emp_idx ON candidate_packs (employer_id, credits_left);

-- Each profile an employer has unlocked. An employer pays once per person, however many times they look again.
CREATE TABLE IF NOT EXISTS candidate_unlocks (
  id          BIGSERIAL PRIMARY KEY,
  employer_id BIGINT NOT NULL REFERENCES employers(id) ON DELETE CASCADE,
  profile_id  BIGINT NOT NULL REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  pack_id     BIGINT REFERENCES candidate_packs(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employer_id, profile_id)
);
CREATE INDEX IF NOT EXISTS candidate_unlocks_profile_idx ON candidate_unlocks (profile_id, created_at DESC);
