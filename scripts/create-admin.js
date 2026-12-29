// Creates (or resets) an admin login.
//   npm run create-admin -- you@example.com "Your Name"
// The password is asked for in the terminal, or read from ADMIN_PASSWORD.
require('dotenv').config();
const readline = require('readline');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

async function main() {
  const email = (process.argv[2] || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const name = process.argv[3] || process.env.ADMIN_NAME || 'Admin';
  if (!email) { console.error('Usage: npm run create-admin -- you@example.com "Your Name"'); process.exit(1); }
  const pw = process.env.ADMIN_PASSWORD || await askHidden('Choose a password (at least 10 characters): ');
  if (pw.length < 10) { console.error('The password must be at least 10 characters.'); process.exit(1); }
  const hash = await bcrypt.hash(pw, 11);
  // Only an account that is already an admin can be reset here. An ordinary member's account is never turned into an admin by accident.
  const existing = (await pool.query('SELECT role FROM users WHERE email=$1', [email])).rows[0];
  if (existing && existing.role !== 'admin') { console.error(`${email} is already a ${existing.role} account. Use a different email address for the admin.`); await pool.end(); process.exit(1); }
  await pool.query(
    `INSERT INTO users (role, email, password_hash, full_name) VALUES ('admin',$1,$2,$3)
     ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, full_name=EXCLUDED.full_name, status='active',
       must_change_password=false, temp_expires_at=NULL, failed_logins=0, locked_until=NULL`,
    [email, hash, name]);
  console.log(`Admin ready: ${email}`);
  await pool.end();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
