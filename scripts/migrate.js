// Creates all tables, plus the standard categories and plans. Safe to run again.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/db');
const { CATEGORIES, PLANS } = require('../src/lib/constants');

async function main() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(sql);
  for (const name of CATEGORIES) {
    await pool.query('INSERT INTO categories (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]);
  }
  for (const p of PLANS) {
    await pool.query(
      `INSERT INTO plans (name, listing_limit, candidate_search, price_zmw, period_days, description)
       VALUES ($1,$2,$3,$4,30,$5) ON CONFLICT (name) DO NOTHING`,
      [p.name, p.limit, p.search, p.price, p.note]
    );
  }
  console.log('Database is ready.');
  await pool.end();
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
