const db = require('../db');
const { send } = require('./notify');

const MESSAGES = {
  Shortlisted: (j, e) => `Good news. ${e} has shortlisted you for ${j}.`,
  Interview: (j, e) => `${e} would like to interview you for ${j}. Keep your phone on, they may call.`,
  'Not selected': (j, e) => `Thank you for applying for ${j}. ${e} has chosen other candidates this time. Keep applying.`,
  Hired: (j, e) => `Congratulations. ${e} has offered you the ${j} role.`
};

// Tells the applicant by SMS (or email if they have no phone) that their application moved. Records every message.
async function tellApplicant(applicationId) {
  const a = await db.one(`SELECT a.id, a.status, j.title, e.name AS employer, u.id AS user_id, u.email, u.phone, u.phone_verified, u.email_verified
    FROM applications a JOIN jobs j ON j.id=a.job_id JOIN employers e ON e.id=j.employer_id
    JOIN seeker_profiles p ON p.id=a.profile_id JOIN users u ON u.id=p.user_id WHERE a.id=$1`, [applicationId]);
  if (!a || !MESSAGES[a.status]) return null;
  const body = MESSAGES[a.status](a.title, a.employer);
  const channel = a.phone && (a.phone_verified || !a.email_verified) ? 'SMS' : a.email ? 'Email' : null;
  if (!channel) return null;
  const delivered = await send(channel === 'SMS' ? 'sms' : 'email', channel === 'SMS' ? a.phone : a.email, body, `Update on your application: ${a.title}`);
  await db.query('INSERT INTO notifications (user_id, application_id, channel, body, delivered) VALUES ($1,$2,$3,$4,$5)', [a.user_id, a.id, channel, body, delivered]);
  return { channel, delivered };
}

module.exports = { tellApplicant };
