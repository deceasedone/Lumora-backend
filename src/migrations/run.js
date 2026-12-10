// Applies src/migrations/*.sql in order, once each, recording them in
// schema_migrations. Each file runs in its own transaction.
//
//   npm run migrate                 apply anything new
//   npm run migrate -- --baseline 005
//       mark 001..005 as already applied without running them (for a
//       database that was set up by hand before this runner existed)
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const db = require('../config/db');

const DIR = __dirname;

const files = () =>
  fs
    .readdirSync(DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();

async function ensureTable() {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
}

async function applied() {
  const result = await db.query('SELECT filename FROM schema_migrations');
  return new Set(result.rows.map((r) => r.filename));
}

async function baseline(upTo) {
  const marked = files().filter((f) => f.slice(0, 3) <= upTo);
  for (const f of marked) {
    await db.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [f]);
  }
  console.log(`Marked as applied: ${marked.join(', ') || 'nothing'}`);
}

async function migrate({ log = console.log } = {}) {
  await ensureTable();
  const done = await applied();

  // A database with tables but no history was set up by hand; running 001
  // again would fail half-way. Make the operator say where it stands.
  if (done.size === 0) {
    const existing = await db.query("SELECT to_regclass('public.users') IS NOT NULL AS has_users");
    if (existing.rows[0].has_users) {
      throw new Error(
        'This database already has tables but no migration history. Run ' +
          '"npm run migrate -- --baseline NNN" with the last migration it already has (e.g. 005), then migrate again.'
      );
    }
  }

  const pending = files().filter((f) => !done.has(f));
  for (const f of pending) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      await client.query(fs.readFileSync(path.join(DIR, f), 'utf8'));
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [f]);
      await client.query('COMMIT');
      log(`Applied ${f}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`${f} failed and was rolled back: ${err.message}`);
    } finally {
      client.release();
    }
  }
  if (!pending.length) log('Database is up to date.');
  return pending;
}

module.exports = { migrate };

if (require.main === module) {
  const at = process.argv.indexOf('--baseline');
  const task = at > -1 ? ensureTable().then(() => baseline(process.argv[at + 1] || '')) : migrate();
  task
    .then(() => db.close())
    .catch(async (err) => {
      console.error(err.message);
      await db.close();
      process.exit(1);
    });
}
