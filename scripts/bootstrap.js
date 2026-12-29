// Runs every time the site starts: makes sure the database tables exist, and creates the first admin login
// if ADMIN_EMAIL and ADMIN_PASSWORD are set and no admin with that email exists yet. Safe to run again.
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { execFileSync } = require('child_process');
const path = require('path');

async function main() {
  execFileSync(process.execPath, [path.join(__dirname, 'migrate.js')], { stdio: 'inherit' });

  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || '';
  if (!email || !pw) return;
  const db = require('../src/db');
  try {
    if (pw.length < 10) { console.error('ADMIN_PASSWORD must be at least 10 characters. No admin was created.'); return; }
    const exists = await db.pool.query('SELECT 1 FROM users WHERE email=$1', [email]);
    if (exists.rowCount) return;
    const hash = await bcrypt.hash(pw, 11);
    await db.pool.query("INSERT INTO users (role, email, password_hash, full_name) VALUES ('admin',$1,$2,$3)", [email, hash, process.env.ADMIN_NAME || 'Admin']);
    console.log(`First admin created: ${email}. Now remove ADMIN_PASSWORD from your settings.`);
  } finally { await db.pool.end(); }
}
main().catch((e) => { console.error('Start-up failed:', e.message); process.exit(1); });
