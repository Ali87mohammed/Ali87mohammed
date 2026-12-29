// Works out the database connection settings from the environment. Kept separate so it can be tested.
// Hosted databases (Neon, Render, Supabase and so on) are reached over SSL with the certificate CHECKED.
//   DATABASE_SSL=false      no SSL (only for a database on the same private network)
//   DATABASE_SSL=no-verify  SSL without checking the certificate. Only if your provider forces it. Weaker.
//   DATABASE_CA=...         the provider's own CA certificate, if it is not a public one
const LOCAL = /@(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/;

function sslMode(url, env) {
  const set = String(env.DATABASE_SSL || '').toLowerCase();
  if (['false', 'off', 'disable', '0', 'no'].includes(set)) return 'off';
  if (set === 'no-verify') return 'no-verify';
  if (['true', 'on', 'require', 'verify', '1', 'yes'].includes(set)) return 'verify';
  const m = String(url).match(/[?&]sslmode=([a-z-]+)/i);
  if (m) return m[1].toLowerCase() === 'disable' ? 'off' : m[1].toLowerCase() === 'no-verify' ? 'no-verify' : 'verify';
  return LOCAL.test(url) || String(url).includes('host=/') ? 'off' : 'verify';
}

function sslFor(url, env = process.env) {
  const mode = sslMode(url, env);
  if (mode === 'off') return false;
  if (mode === 'no-verify') return { rejectUnauthorized: false };
  const ssl = { rejectUnauthorized: true };
  if (env.DATABASE_CA) ssl.ca = String(env.DATABASE_CA).replace(/\\n/g, '\n');
  return ssl;
}

// The connection string without ssl parameters: the pg library lets those override our settings, so we apply them ourselves.
function cleanUrl(url) {
  return String(url).replace(/([?&])(sslmode|ssl|sslrootcert|sslcert|sslkey)=[^&]*&?/gi, '$1').replace(/[?&]$/, '');
}

function poolOptions(env = process.env) {
  const num = (v, d, min, max) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
  return {
    max: num(env.DB_POOL_MAX, 10, 1, 100),
    connectionTimeoutMillis: num(env.DB_CONNECT_TIMEOUT_MS, 10000, 1000, 60000),   // fail fast instead of hanging when the pool is full or the database is down
    idleTimeoutMillis: num(env.DB_IDLE_TIMEOUT_MS, 30000, 1000, 600000),
    statement_timeout: num(env.DB_STATEMENT_TIMEOUT_MS, 20000, 1000, 120000),       // one slow query cannot hold a connection for ever
    query_timeout: num(env.DB_STATEMENT_TIMEOUT_MS, 20000, 1000, 120000) + 5000,
    application_name: 'ntchito'
  };
}

module.exports = { sslFor, sslMode, cleanUrl, poolOptions };
