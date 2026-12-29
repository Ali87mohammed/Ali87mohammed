const { Pool } = require('pg');
require('dotenv').config();
const { sslFor, sslMode, cleanUrl, poolOptions } = require('./db-config');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
const mode = sslMode(url, process.env);
if (mode === 'no-verify') console.warn('[db] DATABASE_SSL=no-verify: the database certificate is NOT being checked. Remove this setting if you can.');

const pool = new Pool({ connectionString: cleanUrl(url), ssl: sslFor(url, process.env), ...poolOptions(process.env) });

// Problems on idle connections (the database restarted, the network dropped) used to be logged as one short line.
// Now they are counted and kept, so /readyz and the logs show what is going on.
const health = { errors: 0, last: null };
pool.on('error', (err) => {
  health.errors += 1; health.last = { at: new Date().toISOString(), code: err.code || '', message: err.message };
  console.error(`[db] idle connection error #${health.errors}: ${err.code || ''} ${err.message}`);
});

// Runs fn(client) inside a transaction. Commits when it finishes, rolls back when it throws.
// If the rollback itself fails the connection is thrown away, and the ORIGINAL error is the one you see.
async function tx(fn) {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (rb) { broken = true; console.error('[db] rollback failed, dropping this connection:', rb.message); }
    throw e;
  } finally { client.release(broken); }
}

async function ping(ms = 3000) {
  let timer;
  try {
    await Promise.race([pool.query('SELECT 1'), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('database did not answer in time')), ms); })]);
    return { ok: true };
  } catch (e) { return { ok: false, message: e.message }; } finally { clearTimeout(timer); }
}

const stats = () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, errors: health.errors, last: health.last });

module.exports = {
  pool, tx, ping, stats,
  query: (text, params) => pool.query(text, params),
  one: async (text, params) => (await pool.query(text, params)).rows[0] || null,
  many: async (text, params) => (await pool.query(text, params)).rows
};
