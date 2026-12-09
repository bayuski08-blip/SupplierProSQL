/**
 * Permanent Read-Only Financial Integrity Verification Script (Tahap 3 & 6)
 * Checks all 10 Cross-Reconciliation Identities on the target database (default: supplierpro_clone).
 * Usage:
 *   node scripts/audit/verify-financial-integrity.js                 (runs against supplierpro_clone)
 *   node scripts/audit/verify-financial-integrity.js --db=env        (runs read-only against .env DATABASE_URL / DB_NAME)
 *   node scripts/audit/verify-financial-integrity.js --db=supplierpro (runs read-only against named DB)
 */
const { spawn } = require('child_process');
const mysql = require('mysql2/promise');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const jwt = require('jsonwebtoken');

const args = process.argv.slice(2);
const dbArg = args.find(a => a.startsWith('--db='));
const requestedDb = dbArg ? dbArg.split('=')[1] : 'supplierpro_clone';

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

const dbCfg = resolveDbConfig(requestedDb);
const targetDb = dbCfg.database;

const TEST_PORT = 5098;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const DB_URL = `mysql://${encodeURIComponent(dbCfg.user)}:${encodeURIComponent(dbCfg.password)}@${dbCfg.host}:${dbCfg.port}/${dbCfg.database}`;
const JWT_SECRET = process.env.JWT_SECRET || 'supplierpro_secret_key_demo';

const adminToken = jwt.sign({ id: 1, username: 'admin', role: 'admin', name: 'Administrator' }, JWT_SECRET, { expiresIn: '1h' });
let serverProc = null;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function startServer() {
  const serverPath = path.join(__dirname, '..', '..', 'server.js');
  serverProc = spawn(process.execPath, [serverPath], {
    cwd: path.join(__dirname, '..', '..'),
    env: { ...process.env, PORT: String(TEST_PORT), DATABASE_URL: DB_URL, DB_NAME: targetDb, JWT_SECRET },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 40; i++) {
    await sleep(400);
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch (_) {}
  }
  throw new Error('Verification server failed to start');
}

function stopServer() {
  if (serverProc) { serverProc.kill(); serverProc = null; }
}

async function apiGet(ep) {
  const res = await fetch(`${BASE_URL}${ep}`, { headers: { Authorization: `Bearer ${adminToken}` } });
  return res.json();
}

async function main() {
  await startServer();
  const db = await mysql.createConnection(dbCfg);

  try {
    const todayWITA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
    const [curYear, curMonth] = todayWITA.split('-').map(Number);
    const prevMonth = curMonth === 1 ? 12 : curMonth - 1;
    const prevYear = curMonth === 1 ? curYear - 1 : curYear;
    const curStart = `${curYear}-${String(curMonth).padStart(2, '0')}-01`;
    const prevStart = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
    const [[{ curEnd }]] = await db.query('SELECT DATE_FORMAT(LAST_DAY(?), "%Y-%m-%d") AS curEnd', [curStart]);
    const [[{ prevEnd }]] = await db.query('SELECT DATE_FORMAT(LAST_DAY(?), "%Y-%m-%d") AS prevEnd', [prevStart]);

    const dash = await apiGet('/api/dashboard/summary');
    const rec = await apiGet('/api/finance/receivables?page=1&limit=80');
    const recByCust = await apiGet('/api/finance/receivables/by-customer');
    const pay = await apiGet('/api/finance/payables?page=1&limit=80');
    const cf = await apiGet('/api/finance/cash-flow?page=1&limit=80');
    const lrCur = (await apiGet(`/api/laporan/laba-rugi?bulan=${curMonth}&tahun=${curYear}`)).data;
    const lrPrev = (await apiGet(`/api/laporan/laba-rugi?bulan=${prevMonth}&tahun=${prevYear}`)).data;
    const srCur = (await apiGet(`/api/laporan/penjualan/ringkasan?from=${curStart}&to=${curEnd}`)).data;
    const srPrev = (await apiGet(`/api/laporan/penjualan/ringkasan?from=${prevStart}&to=${prevEnd}`)).data;
    const nerCur = (await apiGet(`/api/laporan/neraca?bulan=${curMonth}&tahun=${curYear}`)).data;
    const nerPrev = (await apiGet(`/api/laporan/neraca?bulan=${prevMonth}&tahun=${prevYear}`)).data;

    // Independent SQL queries
    const [[sqlRec]] = await db.query(`
      SELECT COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount, 0))), 0) AS v
      FROM sales_invoices WHERE LOWER(COALESCE(status,'')) NOT IN ('lunas','batal','cancel','dibatalkan')
    `);
    const [[sqlPay]] = await db.query(`
      SELECT COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount, 0))), 0) AS v
      FROM purchase_orders WHERE LOWER(COALESCE(status,'')) NOT IN ('selesai','batal','cancel','dibatalkan')
    `);
    const [[sqlStock]] = await db.query(`SELECT COALESCE(SUM(stock * cost_price), 0) AS v FROM products`);
    const [[sqlCash]] = await db.query(`
      SELECT COALESCE(SUM(CASE WHEN type='IN' THEN amount ELSE -amount END), 0) AS v
      FROM cash_transactions WHERE (status IS NULL OR status='active') AND COALESCE(category,'') <> 'Penyesuaian Stok'
    `);

    // Roll-forward Piutang for current month
    const [[curCreditSales]] = await db.query(`
      SELECT COALESCE(SUM(CASE WHEN payment_type_id IN ('PT-1','PT-2') THEN 0 ELSE total END), 0) AS v
      FROM sales_invoices
      WHERE date >= ? AND date <= ? AND LOWER(COALESCE(status,'')) NOT IN ('batal','cancel','dibatalkan')
        AND COALESCE(is_outstanding_import, 0) = 0
    `, [curStart, curEnd]);
    const [[curInvPays]] = await db.query(`
      SELECT COALESCE(SUM(amount), 0) AS v FROM sales_invoice_payments
      WHERE status = 'active' AND payment_date >= ? AND payment_date <= ? AND payment_method <> 'Saldo Awal'
    `, [curStart, curEnd]);
    const [[curInvRets]] = await db.query(`
      SELECT COALESCE(SUM(piutang_deduction), 0) AS v FROM sales_returns WHERE date >= ? AND date <= ?
    `, [curStart, curEnd]);

    // Roll-forward Kas for current month
    const [[curCashMoves]] = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type='IN' THEN amount ELSE 0 END), 0) AS kas_in,
        COALESCE(SUM(CASE WHEN type='OUT' THEN amount ELSE 0 END), 0) AS kas_out
      FROM cash_transactions
      WHERE date >= ? AND date <= ? AND (status IS NULL OR status='active') AND COALESCE(category,'') <> 'Penyesuaian Stok'
    `, [curStart, curEnd]);

    // Setoran Modal & Prive in current month
    const [[curEquityCash]] = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN category='Setoran Modal' AND type='IN' THEN amount ELSE 0 END), 0) AS setoran,
        COALESCE(SUM(CASE WHEN category='Prive Pemilik' AND type='OUT' THEN amount ELSE 0 END), 0) AS prive
      FROM cash_transactions
      WHERE date >= ? AND date <= ? AND (status IS NULL OR status='active')
    `, [curStart, curEnd]);

    const checks = [
      {
        id: 1,
        label: 'Card Piutang Dashboard = Card Hal. Piutang = By-Customer = Σ Sisa SQL = Piutang Neraca',
        diff: Math.max(
          Math.abs(dash.receivables - rec.summary.totalPiutang),
          Math.abs(rec.summary.totalPiutang - recByCust.summary.totalPiutang),
          Math.abs(dash.receivables - Number(sqlRec.v)),
          Math.abs(dash.receivables - nerCur.aset.piutang_usaha)
        ),
        details: { dash: dash.receivables, page: rec.summary.totalPiutang, byCust: recByCust.summary.totalPiutang, sql: r2(sqlRec.v), neraca: nerCur.aset.piutang_usaha }
      },
      {
        id: 2,
        label: 'Card Hutang Dashboard = Total Hal. Hutang = Σ Sisa SQL = Hutang Neraca',
        diff: Math.max(
          Math.abs(dash.payables - pay.summary.totalDebt),
          Math.abs(dash.payables - Number(sqlPay.v)),
          Math.abs(dash.payables - nerCur.liabilitas.hutang_usaha)
        ),
        details: { dash: dash.payables, page: pay.summary.totalDebt, sql: r2(sqlPay.v), neraca: nerCur.liabilitas.hutang_usaha }
      },
      {
        id: 3,
        label: 'Omset/Penjualan Bersih Dashboard = Laporan Penjualan = Pendapatan Laba Rugi',
        diff: Math.max(
          Math.abs(dash.revenue - srCur.penjualan_bersih),
          Math.abs(srCur.penjualan_bersih - lrCur.pendapatan.bersih),
          Math.abs(srPrev.penjualan_bersih - lrPrev.pendapatan.bersih)
        ),
        details: { dash: dash.revenue, lapPenj: srCur.penjualan_bersih, labaRugi: lrCur.pendapatan.bersih }
      },
      {
        id: 4,
        label: 'Laba Kotor Dashboard = Laba Kotor Laporan Penjualan = Laba Kotor Laba Rugi',
        diff: Math.max(
          Math.abs(dash.grossProfit - srCur.laba_kotor),
          Math.abs(srCur.laba_kotor - lrCur.labaKotor),
          Math.abs(srPrev.laba_kotor - lrPrev.labaKotor)
        ),
        details: { dash: dash.grossProfit, lapPenj: srCur.laba_kotor, labaRugi: lrCur.labaKotor }
      },
      {
        id: 5,
        label: 'Nilai Stok Dashboard = Persediaan Neraca = Σ stok × HPP produk',
        diff: Math.max(
          Math.abs(dash.stockValue - nerCur.aset.persediaan),
          Math.abs(dash.stockValue - Number(sqlStock.v))
        ),
        details: { dash: dash.stockValue, neraca: nerCur.aset.persediaan, sql: r2(sqlStock.v) }
      },
      {
        id: 6,
        label: 'Kas di Neraca = Saldo Akhir Arus Kas = Saldo Kas SQL',
        diff: Math.max(
          Math.abs(nerCur.aset.kas_bank - cf.summary.net),
          Math.abs(nerCur.aset.kas_bank - Number(sqlCash.v))
        ),
        details: { neraca: nerCur.aset.kas_bank, arusKas: cf.summary.net, sql: r2(sqlCash.v) }
      },
      {
        id: 7,
        label: 'Total Aset = Total Kewajiban + Ekuitas (tanpa plug)',
        diff: Math.max(Math.abs(nerCur.selisih), Math.abs(nerPrev.selisih)),
        details: { curBalanced: nerCur.is_balanced, curSelisih: nerCur.selisih, prevBalanced: nerPrev.is_balanced, prevSelisih: nerPrev.selisih }
      },
      {
        id: 8,
        label: 'Δ Piutang periode = Penjualan kredit − Pembayaran piutang − Retur kredit',
        diff: Math.abs(
          (nerCur.aset.piutang_usaha - nerPrev.aset.piutang_usaha) -
          (Number(curCreditSales.v) - Number(curInvPays.v) - Number(curInvRets.v))
        ),
        details: {
          deltaNeraca: r2(nerCur.aset.piutang_usaha - nerPrev.aset.piutang_usaha),
          rollForward: r2(Number(curCreditSales.v) - Number(curInvPays.v) - Number(curInvRets.v))
        }
      },
      {
        id: 9,
        label: 'Δ Kas periode = Kas masuk − Kas keluar',
        diff: Math.abs(
          (nerCur.aset.kas_bank - nerPrev.aset.kas_bank) -
          (Number(curCashMoves.kas_in) - Number(curCashMoves.kas_out))
        ),
        details: {
          deltaNeraca: r2(nerCur.aset.kas_bank - nerPrev.aset.kas_bank),
          kasInMinusOut: r2(Number(curCashMoves.kas_in) - Number(curCashMoves.kas_out))
        }
      },
      {
        id: 10,
        label: 'Laba Bersih Laba Rugi = Δ Ekuitas di Neraca (di luar setoran modal/prive)',
        diff: Math.abs(
          lrCur.labaBersih -
          ((nerCur.ekuitas.total - nerPrev.ekuitas.total) - (Number(curEquityCash.setoran) - Number(curEquityCash.prive)))
        ),
        details: {
          labaBersih: r2(lrCur.labaBersih),
          deltaEkuitasExclModalPrive: r2((nerCur.ekuitas.total - nerPrev.ekuitas.total) - (Number(curEquityCash.setoran) - Number(curEquityCash.prive)))
        }
      }
    ];

    let allPass = true;
    console.log(`=== VERIFIKASI INTEGRITAS KEUANGAN (${targetDb}, ${prevStart.slice(0,7)} -> ${curStart.slice(0,7)}) ===`);
    for (const c of checks) {
      const pass = c.diff < 1;
      if (!pass) allPass = false;
      console.log(`[${pass ? 'LULUS' : 'GAGAL'}] #${c.id} ${c.label} | Selisih: Rp ${r2(c.diff).toLocaleString('id-ID')}`);
      if (!pass) console.log('   Details:', JSON.stringify(c.details));
    }
    console.log(`\nRingkasan: ${checks.filter(c => c.diff < 1).length}/10 LULUS`);
    process.exitCode = allPass ? 0 : 1;
  } finally {
    await db.end();
    stopServer();
  }
}

main().catch(err => {
  console.error('Verification script error:', err);
  stopServer();
  process.exit(1);
});
