/**
 * Idempotent Historical Data Reconciliation & Opening Balance Script (Tahap 6)
 *
 * Defaults to DRY-RUN against supplierpro_clone.
 * Usage:
 *   node scripts/audit/reconcile_historical_data.js                      (dry-run on supplierpro_clone)
 *   node scripts/audit/reconcile_historical_data.js --apply              (apply on supplierpro_clone)
 *   node scripts/audit/reconcile_historical_data.js --target=env         (dry-run using .env DATABASE_URL / DB_NAME)
 *   node scripts/audit/reconcile_historical_data.js --target=env --apply (apply on production from .env AFTER backup)
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const mysql = require('mysql2/promise');
const { runHistoricalReconciliation } = require('../../lib/financial_audit');

const args = process.argv.slice(2);
const applyMode = args.includes('--apply');
const targetArg = args.find(a => a.startsWith('--target='));
const requestedTarget = targetArg ? targetArg.split('=')[1] : 'supplierpro_clone';

function resolveDbConfig(target) {
  let host = process.env.DB_HOST || '127.0.0.1';
  let port = parseInt(process.env.DB_PORT, 10) || 3306;
  let user = process.env.DB_USER || 'root';
  let password = process.env.DB_PASSWORD || '';
  let database = process.env.DB_NAME || 'supplierpro';

  if (process.env.DATABASE_URL) {
    try {
      const u = new URL(process.env.DATABASE_URL);
      host = u.hostname || host;
      port = parseInt(u.port, 10) || port;
      user = decodeURIComponent(u.username || user);
      password = decodeURIComponent(u.password || password);
      const dbFromUrl = u.pathname.replace(/^\//, '');
      if (dbFromUrl) database = dbFromUrl;
    } catch (_) {}
  }
  if (target && target !== 'env') {
    database = target;
  }
  return { host, port, user, password, database };
}

const dbCfg = resolveDbConfig(requestedTarget);
const targetDb = dbCfg.database;

async function main() {
  const conn = await mysql.createConnection(dbCfg);
  console.log(`=== REKONSILIASI DATA HISTORIS (${targetDb}) [${applyMode ? 'APPLY' : 'DRY-RUN'}] ===\n`);

  try {
    const report = await runHistoricalReconciliation(conn, {
      apply: applyMode,
      enforceOneTimeLock: false,
      userId: 1,
      actorLabel: 'cli',
      databaseName: targetDb
    });
    console.log(JSON.stringify(report, null, 2));
    if (!applyMode) {
      console.log('\n[DRY-RUN] Tidak ada perubahan ditulis. Jalankan dengan --apply untuk mengeksekusi.');
    }
  } finally {
    await conn.end();
  }
}

main().catch(err => {
  console.error('Reconciliation failed:', err);
  process.exit(1);
});
