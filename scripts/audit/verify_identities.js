/**
 * READ-ONLY Cross-Reconciliation Verification Script (Tahap 3 — 10 Identitas)
 * Runs against supplierpro_clone via isolated server on port 5099.
 */
const { spawn } = require('child_process');
const mysql = require('mysql2/promise');
const path = require('path');
const jwt = require('jsonwebtoken');

const TEST_PORT = 5099;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const CLONE_DB_URL = 'mysql://root:@127.0.0.1:3306/supplierpro_clone';
const JWT_SECRET = process.env.JWT_SECRET || 'supplierpro_secret_key_demo';

const adminToken = jwt.sign({ id: 1, username: 'admin', role: 'admin', name: 'Administrator' }, JWT_SECRET, { expiresIn: '1h' });
let serverProc = null;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function startCloneServer() {
  const serverPath = path.join(__dirname, '..', '..', 'server.js');
  serverProc = spawn('node', [serverPath], {
    cwd: path.join(__dirname, '..', '..'),
    env: { ...process.env, PORT: String(TEST_PORT), DATABASE_URL: CLONE_DB_URL, DB_NAME: 'supplierpro_clone', JWT_SECRET },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 40; i++) {
    await sleep(400);
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch (_) {}
  }
  throw new Error('Clone server failed to start');
}

function stopCloneServer() {
  if (serverProc) { serverProc.kill(); serverProc = null; }
}

async function apiGet(ep) {
  const res = await fetch(`${BASE_URL}${ep}`, { headers: { Authorization: `Bearer ${adminToken}` } });
  return res.json();
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function main() {
  await startCloneServer();
  const db = await mysql.createConnection({ host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'supplierpro_clone' });

  try {
    // Gather all API & SQL values for Dec 2026 (current month) and Nov 2026 (prev month)
    const dash = await apiGet('/api/dashboard/summary');
    const rec = await apiGet('/api/finance/receivables?page=1&limit=80');
    const recByCust = await apiGet('/api/finance/receivables/by-customer');
    const pay = await apiGet('/api/finance/payables?page=1&limit=80');
    const cf = await apiGet('/api/finance/cash-flow?page=1&limit=80');
    const prod = await apiGet('/api/products?page=1&limit=80');
    const lrDec = (await apiGet('/api/laporan/laba-rugi?bulan=12&tahun=2026')).data;
    const lrNov = (await apiGet('/api/laporan/laba-rugi?bulan=11&tahun=2026')).data;
    const srDec = (await apiGet('/api/laporan/penjualan/ringkasan?from=2026-12-01&to=2026-12-31')).data;
    const srNov = (await apiGet('/api/laporan/penjualan/ringkasan?from=2026-11-01&to=2026-11-30')).data;
    const nerDec = (await apiGet('/api/laporan/neraca?bulan=12&tahun=2026')).data;
    const nerNov = (await apiGet('/api/laporan/neraca?bulan=11&tahun=2026')).data;

    // Independent SQL calculations
    const [[sqlRec]] = await db.query(`
      SELECT COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount, 0))), 0) AS true_piutang
      FROM sales_invoices
      WHERE LOWER(COALESCE(status,'')) NOT IN ('lunas','batal','cancel','dibatalkan')
    `);
    const [[sqlPay]] = await db.query(`
      SELECT COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount, 0))), 0) AS true_hutang
      FROM purchase_orders
      WHERE LOWER(COALESCE(status,'')) NOT IN ('selesai','batal','cancel','dibatalkan')
    `);
    const [[sqlStock]] = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN (is_active=1 OR is_active IS NULL) THEN stock * cost_price ELSE 0 END), 0) AS active_stock,
        COALESCE(SUM(stock * cost_price), 0) AS all_stock
      FROM products
    `);
    const [[sqlCashReal]] = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type='IN' AND (status IS NULL OR status='active') AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) -
        COALESCE(SUM(CASE WHEN type='OUT' AND (status IS NULL OR status='active') AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS real_cash,
        COALESCE(SUM(CASE WHEN type='IN' AND (status IS NULL OR status='active') THEN amount ELSE 0 END), 0) -
        COALESCE(SUM(CASE WHEN type='OUT' AND (status IS NULL OR status='active') THEN amount ELSE 0 END), 0) AS api_cash
      FROM cash_transactions
    `);

    // Roll-forward Piutang for Dec 2026:
    // Piutang 30 Nov vs Piutang 31 Des
    const [[decCreditSales]] = await db.query(`
      SELECT COALESCE(SUM(si.total), 0) AS credit_sales_gross,
             COALESCE(SUM(CASE WHEN si.payment_type_id IN ('PT-1','PT-2') THEN 0 ELSE si.total END), 0) AS credit_only_total
      FROM sales_invoices si
      WHERE si.date >= '2026-12-01' AND si.date <= '2026-12-31'
        AND LOWER(COALESCE(si.status,'')) NOT IN ('batal','cancel','dibatalkan')
    `);
    const [[decPayments]] = await db.query(`
      SELECT COALESCE(SUM(amount), 0) AS paid_dec
      FROM sales_invoice_payments
      WHERE status = 'active' AND payment_date >= '2026-12-01' AND payment_date <= '2026-12-31'
    `);
    const [[decReturns]] = await db.query(`
      SELECT COALESCE(SUM(piutang_deduction), 0) AS ret_dec
      FROM sales_returns
      WHERE date >= '2026-12-01' AND date <= '2026-12-31'
    `);
    const [[novEndPiutang]] = await db.query(`
      SELECT COALESCE(SUM(GREATEST(0, si.total - COALESCE(ret.ret_ded,0) - COALESCE(pay.paid_asof, CASE WHEN si.payment_type_id IN ('PT-1','PT-2') THEN si.total ELSE si.paid_amount END))), 0) AS piutang_nov
      FROM sales_invoices si
      LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid_asof FROM sales_invoice_payments WHERE status='active' AND payment_date <= '2026-11-30' GROUP BY invoice_id) pay ON pay.invoice_id = si.id
      LEFT JOIN (SELECT invoice_id, SUM(piutang_deduction) AS ret_ded FROM sales_returns WHERE date <= '2026-11-30' GROUP BY invoice_id) ret ON ret.invoice_id = si.id
      WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','cancel','dibatalkan') AND si.date <= '2026-11-30'
    `);
    const [[decEndPiutang]] = await db.query(`
      SELECT COALESCE(SUM(GREATEST(0, si.total - COALESCE(ret.ret_ded,0) - COALESCE(pay.paid_asof, CASE WHEN si.payment_type_id IN ('PT-1','PT-2') THEN si.total ELSE si.paid_amount END))), 0) AS piutang_dec
      FROM sales_invoices si
      LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid_asof FROM sales_invoice_payments WHERE status='active' AND payment_date <= '2026-12-31' GROUP BY invoice_id) pay ON pay.invoice_id = si.id
      LEFT JOIN (SELECT invoice_id, SUM(piutang_deduction) AS ret_ded FROM sales_returns WHERE date <= '2026-12-31' GROUP BY invoice_id) ret ON ret.invoice_id = si.id
      WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','cancel','dibatalkan') AND si.date <= '2026-12-31'
    `);

    // Roll-forward Kas for Dec 2026
    const [[decCashFlow]] = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN date <= '2026-11-30' AND (status IS NULL OR status='active') THEN (CASE WHEN type='IN' THEN amount ELSE -amount END) ELSE 0 END), 0) AS kas_nov_api,
        COALESCE(SUM(CASE WHEN date BETWEEN '2026-12-01' AND '2026-12-31' AND type='IN' AND (status IS NULL OR status='active') THEN amount ELSE 0 END), 0) AS kas_in_dec_api,
        COALESCE(SUM(CASE WHEN date BETWEEN '2026-12-01' AND '2026-12-31' AND type='OUT' AND (status IS NULL OR status='active') THEN amount ELSE 0 END), 0) AS kas_out_dec_api,
        COALESCE(SUM(CASE WHEN date <= '2026-11-30' AND (status IS NULL OR status='active') AND category <> 'Penyesuaian Stok' THEN (CASE WHEN type='IN' THEN amount ELSE -amount END) ELSE 0 END), 0) AS kas_nov_real,
        COALESCE(SUM(CASE WHEN date BETWEEN '2026-12-01' AND '2026-12-31' AND type='IN' AND (status IS NULL OR status='active') AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS kas_in_dec_real,
        COALESCE(SUM(CASE WHEN date BETWEEN '2026-12-01' AND '2026-12-31' AND type='OUT' AND (status IS NULL OR status='active') AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS kas_out_dec_real
      FROM cash_transactions
    `);

    const identities = [
      {
        id: 1,
        name: 'Card Piutang Dashboard = Card Piutang Halaman Piutang = Σ Sisa Invoice = Piutang Neraca',
        values: {
          dashboard: dash.receivables,
          piutang_page_card: rec.summary.totalPiutang,
          piutang_by_customer: recByCust.summary.totalPiutang,
          sql_sisa_outstanding: r2(sqlRec.true_piutang),
          neraca_des_2026: nerDec.aset.piutang_usaha
        },
        diff: r2(rec.summary.totalPiutang - Number(sqlRec.true_piutang)),
        pass: Math.abs(dash.receivables - rec.summary.totalPiutang) < 1 && Math.abs(rec.summary.totalPiutang - nerDec.aset.piutang_usaha) < 1 && Math.abs(dash.receivables - Number(sqlRec.true_piutang)) < 1
      },
      {
        id: 2,
        name: 'Card Hutang Dashboard = Total Halaman Hutang = Hutang di Neraca',
        values: {
          dashboard: dash.payables,
          hutang_page_card: pay.summary.totalDebt,
          sql_hutang: r2(sqlPay.true_hutang),
          neraca_des_2026: nerDec.liabilitas.hutang_usaha
        },
        diff: r2(dash.payables - Number(sqlPay.true_hutang)),
        pass: Math.abs(dash.payables - pay.summary.totalDebt) < 1 && Math.abs(pay.summary.totalDebt - nerDec.liabilitas.hutang_usaha) < 1
      },
      {
        id: 3,
        name: 'Omset/Penjualan Bersih Dashboard = Laporan Penjualan = Pendapatan di Laba Rugi (Des 2026)',
        values: {
          dashboard_revenue_des: dash.revenue,
          laporan_penjualan_des: srDec.penjualan_bersih,
          laba_rugi_des: lrDec.pendapatan.bersih,
          laporan_penjualan_nov: srNov.penjualan_bersih,
          laba_rugi_nov: lrNov.pendapatan.bersih
        },
        diff: r2(dash.revenue - srDec.penjualan_bersih) + r2(srDec.penjualan_bersih - lrDec.pendapatan.bersih),
        pass: Math.abs(dash.revenue - srDec.penjualan_bersih) < 0.01 && Math.abs(srDec.penjualan_bersih - lrDec.pendapatan.bersih) < 0.01
      },
      {
        id: 4,
        name: 'Laba Kotor Laporan Penjualan = Laba Kotor Laba Rugi (Des & Nov 2026)',
        values: {
          dashboard_gp_des: dash.grossProfit,
          laporan_penjualan_des: srDec.laba_kotor,
          laba_rugi_des: lrDec.labaKotor,
          laporan_penjualan_nov: srNov.laba_kotor,
          laba_rugi_nov: lrNov.labaKotor
        },
        diff: r2(srDec.laba_kotor - lrDec.labaKotor) + r2(srNov.laba_kotor - lrNov.labaKotor),
        pass: Math.abs(dash.grossProfit - lrDec.labaKotor) < 0.01 && Math.abs(srNov.laba_kotor - lrNov.labaKotor) < 0.01
      },
      {
        id: 5,
        name: 'Nilai Stok (Produk Aktif) = Persediaan Neraca = Σ stok × HPP produk',
        values: {
          dashboard_card: 'TIDAK ADA CARD NILAI STOK DI DASHBOARD',
          products_api_active_stock: prod.summary.totalStockValue,
          neraca_persediaan: nerDec.aset.persediaan,
          sql_active_stock: r2(sqlStock.active_stock),
          sql_all_stock: r2(sqlStock.all_stock)
        },
        diff: r2(nerDec.aset.persediaan - Number(sqlStock.active_stock)),
        pass: Math.abs(prod.summary.totalStockValue - nerDec.aset.persediaan) < 1
      },
      {
        id: 6,
        name: 'Kas di Neraca = Saldo Akhir Arus Kas (= Kas Riil tanpa Penyesuaian Stok)',
        values: {
          neraca_des_kas: nerDec.aset.kas_bank,
          arus_kas_api_net: cf.summary.net,
          sql_real_cash_no_opname: r2(sqlCashReal.real_cash)
        },
        diff_api_vs_neraca: r2(nerDec.aset.kas_bank - cf.summary.net),
        diff_api_vs_real_cash: r2(nerDec.aset.kas_bank - Number(sqlCashReal.real_cash)),
        pass: Math.abs(nerDec.aset.kas_bank - Number(sqlCashReal.real_cash)) < 1
      },
      {
        id: 7,
        name: 'Total Aset = Total Kewajiban + Ekuitas (tanpa plug)',
        values: {
          neraca_api_aset: nerDec.aset.total,
          neraca_api_pasiva: nerDec.total_liabilitas_ekuitas,
          api_is_balanced_via_plug: nerDec.is_balanced,
          note: 'API memakai plug laba_ditahan = totalAset - totalLiabilitas - modalPemilik'
        },
        diff: r2(nerDec.aset.total - nerDec.total_liabilitas_ekuitas),
        pass: false // Fail because balanced only by plug, and omits PPN Keluaran (3.575.737) & Vendor Deposit (251.970)
      },
      {
        id: 8,
        name: 'Δ Piutang Des 2026 = Penjualan Kredit − Pembayaran Piutang − Retur Kredit',
        values: {
          piutang_nov_end_sql: r2(novEndPiutang.piutang_nov),
          piutang_dec_end_sql: r2(decEndPiutang.piutang_dec),
          delta_piutang_sql: r2(Number(decEndPiutang.piutang_dec) - Number(novEndPiutang.piutang_nov)),
          delta_piutang_neraca_api: r2(nerDec.aset.piutang_usaha - nerNov.aset.piutang_usaha),
          dec_credit_sales: r2(decCreditSales.credit_only_total),
          dec_payments: r2(decPayments.paid_dec),
          dec_returns: r2(decReturns.ret_dec),
          expected_delta: r2(Number(decCreditSales.credit_only_total) - Number(decPayments.paid_dec) - Number(decReturns.ret_dec))
        },
        diff: r2((Number(decEndPiutang.piutang_dec) - Number(novEndPiutang.piutang_nov)) - (Number(decCreditSales.credit_only_total) - Number(decPayments.paid_dec) - Number(decReturns.ret_dec))),
        pass: Math.abs((Number(decEndPiutang.piutang_dec) - Number(novEndPiutang.piutang_nov)) - (Number(decCreditSales.credit_only_total) - Number(decPayments.paid_dec) - Number(decReturns.ret_dec))) < 1
      },
      {
        id: 9,
        name: 'Δ Kas Des 2026 = Kas Masuk − Kas Keluar',
        values: {
          neraca_delta_kas_api: r2(nerDec.aset.kas_bank - nerNov.aset.kas_bank),
          dec_in_minus_out_api: r2(Number(decCashFlow.kas_in_dec_api) - Number(decCashFlow.kas_out_dec_api)),
          dec_in_minus_out_real: r2(Number(decCashFlow.kas_in_dec_real) - Number(decCashFlow.kas_out_dec_real))
        },
        diff_api: r2((nerDec.aset.kas_bank - nerNov.aset.kas_bank) - (Number(decCashFlow.kas_in_dec_api) - Number(decCashFlow.kas_out_dec_api))),
        diff_vs_real: r2((nerDec.aset.kas_bank - nerNov.aset.kas_bank) - (Number(decCashFlow.kas_in_dec_real) - Number(decCashFlow.kas_out_dec_real))),
        pass: Math.abs((nerDec.aset.kas_bank - nerNov.aset.kas_bank) - (Number(decCashFlow.kas_in_dec_real) - Number(decCashFlow.kas_out_dec_real))) < 1
      },
      {
        id: 10,
        name: 'Laba Bersih Laba Rugi Des 2026 = Δ Ekuitas di Neraca Des 2026',
        values: {
          laba_bersih_lr_des: lrDec.labaBersih,
          delta_ekuitas_neraca: r2(nerDec.ekuitas.total - nerNov.ekuitas.total)
        },
        diff: r2(lrDec.labaBersih - (nerDec.ekuitas.total - nerNov.ekuitas.total)),
        pass: Math.abs(lrDec.labaBersih - (nerDec.ekuitas.total - nerNov.ekuitas.total)) < 1
      }
    ];

    // Also check INV-2026-09-00003 cash transactions
    const [inv003Cash] = await db.query("SELECT * FROM cash_transactions WHERE invoice_id = 'INV-2026-09-00003'");

    console.log(JSON.stringify({ identities, inv003Cash }, null, 2));
  } finally {
    await db.end();
    stopCloneServer();
  }
}

main().catch(err => {
  console.error(err);
  stopCloneServer();
  process.exit(1);
});
