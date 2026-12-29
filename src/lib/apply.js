const db = require('../db');
const { needsVerification } = require('./verify');

// Sends one application. Used by the Apply button and by "sign up, then apply".
async function applyToJob(profile, jobId, coverNote, user) {
  if (needsVerification(user)) return { ok: false, verify: true, text: 'Verify your phone number or email first. It keeps employers safe from fake applications.' };
  const job = await db.one(`SELECT j.id, j.title, j.apply_on_site FROM jobs j JOIN employers e ON e.id=j.employer_id
    WHERE j.id=$1 AND j.status='live' AND j.closes_on >= CURRENT_DATE AND e.suspended=false`, [jobId]);
  if (!job) return { ok: false, text: 'This job is no longer open.' };
  if (!job.apply_on_site) return { ok: false, text: 'This employer takes applications by email or on their own page. Use the options on the job page.' };
  const r = await db.query(
    'INSERT INTO applications (job_id, profile_id, cover_note) VALUES ($1,$2,$3) ON CONFLICT (job_id, profile_id) DO NOTHING',
    [job.id, profile.id, String(coverNote || '').trim().slice(0, 600)]);
  return r.rowCount ? { ok: true, text: `Application sent for ${job.title}.` } : { ok: true, text: 'You have already applied for this job.' };
}

module.exports = { applyToJob };
