const db = require('../db');

const row = (req, action, target) => {
  const u = req.user || {};
  return [u.id || null, u.full_name || '', u.role || '', String(action).slice(0, 120), String(target || '').slice(0, 200)];
};
const SQL = 'INSERT INTO audit_log (actor_id, actor_name, actor_role, action, target) VALUES ($1,$2,$3,$4,$5)';

// For ordinary actions: records who did what, and never stops the request if the log itself fails.
async function log(req, action, target) {
  try { await db.query(SQL, row(req, action, target)); }
  catch (e) { console.error('Could not write the activity log:', e.message); }
}

// For admin actions: written inside the same transaction as the change. If the log line cannot be written, the change is
// undone too, so an admin action never happens without a record of it.
async function logTx(client, req, action, target) { await client.query(SQL, row(req, action, target)); }

module.exports = { log, logTx };
