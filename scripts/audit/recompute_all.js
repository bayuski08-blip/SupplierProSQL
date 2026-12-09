/**
 * READ-ONLY Financial Audit Script (Tahap 2 & Tahap 3)
 * Runs ONLY against supplierpro_clone using an isolated server on port 5099.
 * Does NOT modify any data or production database.
 */
const { spawn } = require('child_process');
const mysql = require('mysql2/promise');
const path = require('path');
const jwt = require('jsonwebtoken');

const TEST_PORT = 5099;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const CLONE_DB_URL = 'mysql://root:@127.0.0.1:3306/supplierpro_clone';
const JWT_SECRET = process.env.JWT_SECRET || 'supplierpro_secret_key_demo';

const tokens = {
  admin: jwt.sign({ id: 1, username: 'admin', role: 'admin', name: 'Administrator' }, JWT_SECRET, { expiresIn: '1h' }),
  finance: jwt.sign({ id: 3, username: 'demo_finance', role: 'finance', name: 'Demo Finance' }, JWT_SECRET, { expiresIn: '1h' }),
  gudang: jwt.sign({ id: 4, username: 'demo_gudang', role: 'gudang', name: 'Demo Gudang' }, JWT_SECRET, { expiresIn: '1h' }),
  kasir: jwt.sign({ id: 5, username: 'demo_kasir', role: 'kasir', name: 'Demo Kasir' }, JWT_SECRET, { expiresIn: '1h' }),
};

let serverProc = null;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function startCloneServer() {
  const serverPath = path.join(__dirname, '..', '..', 'server.js');
  serverProc = spawn('node', [serverPath], {
    cwd: path.join(__dirname, '..', '..'),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      DATABASE_URL: CLONE_DB_URL,
      DB_NAME: 'supplierpro_clone',
      JWT_SECRET
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 40; i++) {
    await sleep(400);
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch (_) {}
  }
  throw new Error('Clone test server failed to start');
}

function stopCloneServer() {
  if (serverProc) {
    serverProc.kill();
    serverProc = null;
  }
}

async function apiGet(ep, role = 'admin') {
  const res = await fetch(`${BASE_URL}${ep}`, {
    headers: { Authorization: `Bearer ${tokens[role]}` }
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, ok: res.ok, json, text };
}

async function apiPost(ep, body, role = 'admin') {
  const res = await fetch(`${BASE_URL}${ep}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens[role]}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch (_) {}
  return { status: res.status, ok: res.ok, json, buf };
}

function fmt(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

async function main() {
  await startCloneServer();
  const db = await mysql.createConnection({
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    password: '',
    database: 'supplierpro_clone'
  });

  try {
    const out = {};

    // Today WITA
    const todayWITA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
    const curMonthStart = todayWITA.slice(0, 7) + '-01';
    const [curYear, curMonth] = todayWITA.split('-').map(Number);
    const prevMonth = curMonth === 1 ? 12 : curMonth - 1;
    const prevYear = curMonth === 1 ? curYear - 1 : curYear;
    const prevMonthStart = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
    const [[{ prevMonthEnd }]] = await db.query('SELECT DATE_FORMAT(LAST_DAY(?), "%Y-%m-%d") AS prevMonthEnd', [prevMonthStart]);
    const [[{ curMonthEnd }]] = await db.query('SELECT DATE_FORMAT(LAST_DAY(?), "%Y-%m-%d") AS curMonthEnd', [curMonthStart]);

    out.meta = { todayWITA, curMonthStart, curMonthEnd, prevMonthStart, prevMonthEnd };

    // ─── AREA 1: DASHBOARD ─────────────────────────────────────────────────────
    const dashAdmin = await apiGet('/api/dashboard/summary', 'admin');
    const dashFinance = await apiGet('/api/dashboard/summary', 'finance');
    const dashKasir = await apiGet('/api/dashboard/summary', 'kasir');
    const dashGudang = await apiGet('/api/dashboard/summary', 'gudang');
    const trend7 = await apiGet('/api/dashboard/sales-trend?days=7', 'admin');
    const comp30 = await apiGet('/api/dashboard/sales-composition?days=30', 'admin');
    const trendKasir = await apiGet('/api/dashboard/sales-trend?days=7', 'kasir');

    // Independent SQL for Dashboard current month
    const [[sqlDashRev]] = await db.query(`
      SELECT
        COALESCE(SUM(si.subtotal), 0) AS kotor,
        COALESCE(SUM(COALESCE(si.discount, 0)), 0) AS diskon,
        COALESCE(SUM(si.tax), 0) AS tax,
        COALESCE(SUM(si.total), 0) AS total_inc_ppn,
        COUNT(*) AS inv_count
      FROM sales_invoices si
      WHERE si.date >= ? AND si.date <= ?
        AND LOWER(COALESCE(si.status, '')) NOT IN ('batal', 'dibatalkan', 'cancel')
    `, [curMonthStart, curMonthEnd]);

    const [[sqlDashRet]] = await db.query(`
      SELECT
        COALESCE(SUM(sri.subtotal * (1 - CASE WHEN si.subtotal > 0 THEN LEAST(1, GREATEST(0, COALESCE(si.discount, 0) / si.subtotal)) ELSE 0 END)), 0) AS retur_dpp,
        COALESCE(SUM(CASE WHEN sri.condition_type = 'kembali_ke_stok' THEN sri.quantity * COALESCE(NULLIF(sri.cost_price_snapshot, 0), 0) ELSE 0 END), 0) AS hpp_retur_kembali
      FROM sales_return_items sri
      JOIN sales_returns sr ON sr.id = sri.return_id
      JOIN sales_invoices si ON si.id = sr.invoice_id
      WHERE sr.date >= ? AND sr.date <= ?
        AND LOWER(COALESCE(si.status, '')) NOT IN ('batal', 'dibatalkan', 'cancel')
    `, [curMonthStart, curMonthEnd]);

    const [[sqlDashHpp]] = await db.query(`
      SELECT COALESCE(SUM(ii.quantity * COALESCE(NULLIF(ii.hpp_satuan, 0), ii.cost_price_snapshot, 0)), 0) AS hpp_gross
      FROM invoice_items ii
      JOIN sales_invoices si ON si.id = ii.invoice_id
      WHERE si.date >= ? AND si.date <= ?
        AND LOWER(COALESCE(si.status, '')) NOT IN ('batal', 'dibatalkan', 'cancel')
    `, [curMonthStart, curMonthEnd]);

    const [[sqlInvActiveRec]] = await db.query(`
      SELECT
        COUNT(*) AS cnt,
        COALESCE(SUM(total - paid_amount - COALESCE(return_amount, 0)), 0) AS sisa_raw,
        COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount, 0))), 0) AS sisa_nonneg,
        COALESCE(SUM(total - paid_amount), 0) AS sisa_no_ret
      FROM sales_invoices
      WHERE LOWER(COALESCE(status, '')) NOT IN ('lunas', 'batal', 'cancel', 'dibatalkan')
    `);

    const [[sqlPoPayables]] = await db.query(`
      SELECT
        COUNT(*) AS cnt,
        COALESCE(SUM(total - paid_amount - COALESCE(return_amount, 0)), 0) AS hutang
      FROM purchase_orders
      WHERE LOWER(COALESCE(status, '')) NOT IN ('selesai', 'batal', 'cancel', 'dibatalkan')
    `);

    const [[sqlOrdersTodayWita]] = await db.query(`
      SELECT COUNT(*) AS cnt FROM sales_invoices
      WHERE date = ? AND LOWER(COALESCE(status, '')) NOT IN ('batal', 'cancel', 'dibatalkan')
    `, [todayWITA]);

    const [[sqlStockValue]] = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN (is_active = 1 OR is_active IS NULL) THEN stock * cost_price ELSE 0 END), 0) AS active_stock_val,
        COALESCE(SUM(stock * cost_price), 0) AS all_stock_val,
        COUNT(CASE WHEN stock < 0 THEN 1 END) AS neg_stock_count,
        COUNT(CASE WHEN is_active = 0 AND stock <> 0 THEN 1 END) AS inactive_nonzero_stock
      FROM products
    `);

    out.area1_dashboard = {
      api_admin: dashAdmin.json,
      api_finance: dashFinance.json,
      api_kasir: dashKasir.json,
      api_gudang: dashGudang.json,
      api_trend_kasir_status: trendKasir.status,
      api_trend7_sum: (trend7.json || []).reduce((s, r) => s + r.total_penjualan, 0),
      api_comp30_sum_pct: fmt((comp30.json || []).reduce((s, r) => s + r.persentase, 0)),
      sql_rev_net_dpp: fmt(Number(sqlDashRev.kotor) - Number(sqlDashRev.diskon) - Number(sqlDashRet.retur_dpp)),
      sql_hpp_net: fmt(Number(sqlDashHpp.hpp_gross) - Number(sqlDashRet.hpp_retur_kembali)),
      sql_gross_profit: fmt((Number(sqlDashRev.kotor) - Number(sqlDashRev.diskon) - Number(sqlDashRet.retur_dpp)) - (Number(sqlDashHpp.hpp_gross) - Number(sqlDashRet.hpp_retur_kembali))),
      sql_receivables: sqlInvActiveRec,
      sql_payables: sqlPoPayables,
      sql_orders_today_wita: sqlOrdersTodayWita.cnt,
      sql_stock_value: sqlStockValue
    };

    // ─── AREA 2: PIUTANG ───────────────────────────────────────────────────────
    const recPage1 = await apiGet('/api/finance/receivables?page=1&limit=80', 'admin');
    const recAll = await apiGet('/api/finance/receivables?all=true', 'admin');
    const recByCust = await apiGet('/api/finance/receivables/by-customer', 'finance');
    const recOverdue = await apiGet('/api/finance/receivables?page=1&limit=80&status=overdue', 'admin');
    const recSebagian = await apiGet('/api/finance/receivables?page=1&limit=80&status=sebagian', 'admin');
    const recLunas = await apiGet('/api/finance/receivables?page=1&limit=80&status=lunas', 'admin');
    const recBelum = await apiGet('/api/finance/receivables?page=1&limit=80&status=' + encodeURIComponent('belum bayar'), 'admin');
    const recPdf = await apiPost('/api/finance/receivables/export-pdf', { filters: { status: 'all' } }, 'admin');

    // Row-level integrity checks on sales_invoices
    const [piutangAnomalies] = await db.query(`
      SELECT
        SUM(CASE WHEN return_amount > 0 THEN 1 ELSE 0 END) AS has_return_amount,
        SUM(CASE WHEN LOWER(status) NOT IN ('lunas','batal','cancel','dibatalkan') AND return_amount > 0 THEN 1 ELSE 0 END) AS unpaid_with_return,
        SUM(CASE WHEN (total - paid_amount - COALESCE(return_amount,0)) < -0.01 AND LOWER(status) NOT IN ('batal','cancel','dibatalkan') THEN 1 ELSE 0 END) AS negative_sisa_count,
        SUM(CASE WHEN LOWER(status) = 'lunas' AND (total - paid_amount - COALESCE(return_amount,0)) > 0.01 THEN 1 ELSE 0 END) AS lunas_but_has_sisa,
        SUM(CASE WHEN LOWER(status) NOT IN ('lunas','batal','cancel','dibatalkan') AND (total - paid_amount - COALESCE(return_amount,0)) <= 0.01 THEN 1 ELSE 0 END) AS unpaid_but_zero_sisa,
        SUM(CASE WHEN LOWER(status) = 'lunas' AND paid_date IS NULL THEN 1 ELSE 0 END) AS lunas_no_paid_date,
        SUM(CASE WHEN LOWER(status) <> 'lunas' AND paid_date IS NOT NULL THEN 1 ELSE 0 END) AS non_lunas_has_paid_date,
        SUM(CASE WHEN status = 'Belum Bayar' THEN 1 ELSE 0 END) AS status_belum_bayar_count,
        SUM(CASE WHEN LOWER(status) NOT IN ('lunas','batal','cancel','dibatalkan') AND due_date = ? THEN 1 ELSE 0 END) AS due_today_count,
        SUM(CASE WHEN LOWER(status) NOT IN ('lunas','batal','cancel','dibatalkan') AND due_date < ? THEN 1 ELSE 0 END) AS overdue_wita_count
      FROM sales_invoices
    `, [todayWITA, todayWITA]);

    // Check paid_amount vs SUM(active payments) for invoices that have payment rows
    const [payMismatch] = await db.query(`
      SELECT si.id, si.status, si.total, si.paid_amount, si.return_amount, si.paid_date,
             COALESCE(SUM(CASE WHEN sip.status = 'active' THEN sip.amount ELSE 0 END), 0) AS sip_active_sum,
             MAX(CASE WHEN sip.status = 'active' THEN sip.payment_date ELSE NULL END) AS sip_last_date,
             COUNT(sip.id) AS sip_count
      FROM sales_invoices si
      JOIN sales_invoice_payments sip ON sip.invoice_id = si.id
      GROUP BY si.id
      HAVING ABS(si.paid_amount - sip_active_sum) > 0.01
    `);

    // Check paid_amount > 0 on active credit invoices without sales_invoice_payments rows
    const [paidNoSip] = await db.query(`
      SELECT si.id, si.date, si.status, si.total, si.paid_amount, si.payment_type_id
      FROM sales_invoices si
      LEFT JOIN sales_invoice_payments sip ON sip.invoice_id = si.id
      WHERE si.paid_amount > 0 AND sip.id IS NULL AND si.payment_type_id NOT IN ('PT-1', 'PT-2')
        AND LOWER(si.status) NOT IN ('batal','cancel','dibatalkan')
    `);

    // Check status breakdown for receivables summary discrepancy
    const [[sqlRecCards]] = await db.query(`
      SELECT
        COALESCE(SUM(total - paid_amount - COALESCE(return_amount,0)), 0) AS true_total_piutang,
        COALESCE(SUM(total - paid_amount), 0) AS api_total_piutang,
        COALESCE(SUM(CASE WHEN LOWER(status) LIKE '%belum%' THEN total - paid_amount - COALESCE(return_amount,0) ELSE 0 END), 0) AS true_belum_bayar,
        COALESCE(SUM(CASE WHEN LOWER(status) LIKE '%belum%' THEN total ELSE 0 END), 0) AS api_belum_bayar,
        COALESCE(SUM(CASE WHEN LOWER(status) = 'sebagian' THEN total - paid_amount - COALESCE(return_amount,0) ELSE 0 END), 0) AS true_sebagian,
        COALESCE(SUM(CASE WHEN LOWER(status) = 'sebagian' THEN total - paid_amount ELSE 0 END), 0) AS api_sebagian,
        COALESCE(SUM(CASE WHEN due_date < ? THEN GREATEST(0, total - paid_amount - COALESCE(return_amount,0)) ELSE 0 END), 0) AS true_overdue_amt,
        COUNT(CASE WHEN due_date < ? THEN 1 END) AS true_overdue_cnt
      FROM sales_invoices
      WHERE LOWER(COALESCE(status,'')) NOT IN ('lunas','batal','cancel','dibatalkan')
    `, [todayWITA, todayWITA]);

    // Invoices with return_amount details
    const [retInvDetails] = await db.query(`
      SELECT id, date, total, paid_amount, return_amount, status,
             (total - paid_amount - COALESCE(return_amount, 0)) AS true_sisa,
             (total - paid_amount) AS fe_sisa
      FROM sales_invoices
      WHERE COALESCE(return_amount, 0) > 0
    `);

    out.area2_piutang = {
      api_page1_summary: recPage1.json?.summary,
      api_page1_pagination: recPage1.json?.pagination,
      api_all_count: Array.isArray(recAll.json) ? recAll.json.length : null,
      api_by_customer_summary: recByCust.json?.summary,
      api_overdue_pagination: recOverdue.json?.pagination,
      api_overdue_summary: recOverdue.json?.summary,
      api_sebagian_pagination: recSebagian.json?.pagination,
      api_sebagian_summary: recSebagian.json?.summary,
      api_lunas_pagination: recLunas.json?.pagination,
      api_lunas_summary: recLunas.json?.summary,
      api_belum_pagination: recBelum.json?.pagination,
      api_belum_summary: recBelum.json?.summary,
      api_pdf_status: recPdf.status,
      api_pdf_bytes: recPdf.buf?.length,
      sql_cards: sqlRecCards,
      sql_anomalies: piutangAnomalies[0],
      pay_mismatch_rows: payMismatch,
      paid_without_sip_credit_count: paidNoSip.length,
      paid_without_sip_sample: paidNoSip.slice(0, 5),
      returned_invoices: retInvDetails
    };

    // ─── AREA 3: ARUS KAS ──────────────────────────────────────────────────────
    const cfPage1 = await apiGet('/api/finance/cash-flow?page=1&limit=80', 'admin');
    const cfAll = await apiGet('/api/finance/cash-flow?all=true', 'admin');
    const cfIn = await apiGet('/api/finance/cash-flow?page=1&limit=80&type=IN', 'admin');
    const cfOut = await apiGet('/api/finance/cash-flow?page=1&limit=80&type=OUT', 'admin');

    const [[sqlCfAll]] = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type = 'IN' AND (status IS NULL OR status = 'active') THEN amount ELSE 0 END), 0) AS api_total_in,
        COALESCE(SUM(CASE WHEN type = 'OUT' AND (status IS NULL OR status = 'active') THEN amount ELSE 0 END), 0) AS api_total_out,
        COALESCE(SUM(CASE WHEN type = 'IN' AND (status IS NULL OR status = 'active') AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS true_cash_in,
        COALESCE(SUM(CASE WHEN type = 'OUT' AND (status IS NULL OR status = 'active') AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS true_cash_out,
        COALESCE(SUM(CASE WHEN type = 'IN' AND (status IS NULL OR status = 'active') AND category = 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS opname_in,
        COALESCE(SUM(CASE WHEN type = 'OUT' AND (status IS NULL OR status = 'active') AND category = 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS opname_out
      FROM cash_transactions
    `);

    // Check orphans / mismatches in cash_transactions
    const [cfOrphanInv] = await db.query(`
      SELECT ct.id, ct.date, ct.type, ct.category, ct.amount, ct.invoice_id, ct.status AS ct_status, si.status AS inv_status
      FROM cash_transactions ct
      LEFT JOIN sales_invoices si ON si.id = ct.invoice_id
      WHERE ct.invoice_id IS NOT NULL AND (ct.status IS NULL OR ct.status = 'active')
        AND (si.id IS NULL OR LOWER(si.status) IN ('batal','cancel','dibatalkan'))
    `);

    const [cfOrphanPo] = await db.query(`
      SELECT ct.id, ct.date, ct.type, ct.category, ct.amount, ct.purchase_order_id, ct.status AS ct_status, po.status AS po_status
      FROM cash_transactions ct
      LEFT JOIN purchase_orders po ON po.id = ct.purchase_order_id
      WHERE ct.purchase_order_id IS NOT NULL AND (ct.status IS NULL OR ct.status = 'active')
        AND (po.id IS NULL OR LOWER(po.status) IN ('batal','cancel','dibatalkan'))
    `);

    // Payments without cash_transaction (excluding Saldo Awal import)
    const [sipNoCash] = await db.query(`
      SELECT sip.id, sip.payment_no, sip.invoice_id, sip.amount, sip.payment_method, sip.cash_transaction_id
      FROM sales_invoice_payments sip
      LEFT JOIN cash_transactions ct ON ct.id = sip.cash_transaction_id
      WHERE sip.status = 'active' AND sip.payment_method <> 'Saldo Awal'
        AND (sip.cash_transaction_id IS NULL OR ct.id IS NULL OR ct.status = 'cancelled')
    `);

    // Paid invoices (Tunai/Transfer) missing active cash_transactions
    const [lunasNoCash] = await db.query(`
      SELECT si.id, si.date, si.total, si.paid_amount, si.payment_type_id, si.status
      FROM sales_invoices si
      LEFT JOIN cash_transactions ct ON ct.invoice_id = si.id AND (ct.status IS NULL OR ct.status = 'active')
      WHERE si.paid_amount > 0 AND LOWER(si.status) NOT IN ('batal','cancel','dibatalkan')
        AND si.is_outstanding_import = 0
      GROUP BY si.id
      HAVING COALESCE(SUM(ct.amount), 0) = 0
    `);

    // Check double counting on cash_transactions per invoice
    const [invOverCash] = await db.query(`
      SELECT si.id, si.total, si.paid_amount, COALESCE(SUM(ct.amount), 0) AS cash_sum, COUNT(ct.id) AS ct_cnt
      FROM sales_invoices si
      JOIN cash_transactions ct ON ct.invoice_id = si.id AND (ct.status IS NULL OR ct.status = 'active')
      WHERE LOWER(si.status) NOT IN ('batal','cancel','dibatalkan')
      GROUP BY si.id
      HAVING ABS(si.paid_amount - cash_sum) > 0.01
    `);

    out.area3_cashflow = {
      api_summary: cfPage1.json?.summary,
      api_pagination: cfPage1.json?.pagination,
      api_all_count: Array.isArray(cfAll.json) ? cfAll.json.length : null,
      api_in_summary: cfIn.json?.summary,
      api_out_summary: cfOut.json?.summary,
      api_first_row_running_balance: cfPage1.json?.data?.[0]?.runningBalance,
      sql_totals: sqlCfAll,
      orphan_invoice_cash: cfOrphanInv,
      orphan_po_cash: cfOrphanPo,
      active_payments_without_cash: sipNoCash,
      paid_invoices_without_cash: lunasNoCash,
      invoice_paid_vs_cash_mismatch: invOverCash
    };

    // ─── AREA 4 & 6: LABA RUGI & LAPORAN PENJUALAN (multi-period) ──────────────
    const periods = [
      { label: 'today', from: todayWITA, to: todayWITA, bulan: curMonth, tahun: curYear },
      { label: 'cur_month', from: curMonthStart, to: curMonthEnd, bulan: curMonth, tahun: curYear },
      { label: 'prev_month', from: prevMonthStart, to: prevMonthEnd, bulan: prevMonth, tahun: prevYear },
      { label: 'full_year_2026', from: '2026-01-01', to: '2026-12-31', bulan: null, tahun: null }
    ];

    out.area4_and_6 = {};
    for (const p of periods) {
      const srRing = await apiGet(`/api/laporan/penjualan/ringkasan?from=${p.from}&to=${p.to}`, 'admin');
      const srDay = await apiGet(`/api/laporan/penjualan?group=day&from=${p.from}&to=${p.to}`, 'admin');
      const srInv = await apiGet(`/api/laporan/penjualan?group=invoice&from=${p.from}&to=${p.to}&page=1&limit=80`, 'admin');
      const srKasir = await apiGet(`/api/laporan/penjualan?group=invoice&from=${p.from}&to=${p.to}&page=1&limit=80`, 'kasir');
      const srRingKasir = await apiGet(`/api/laporan/penjualan/ringkasan?from=${p.from}&to=${p.to}`, 'kasir');

      let lrApi = null, perfApi = null;
      if (p.bulan && p.tahun) {
        lrApi = (await apiGet(`/api/laporan/laba-rugi?bulan=${p.bulan}&tahun=${p.tahun}`, 'admin')).json?.data;
        perfApi = (await apiGet(`/api/laporan/performa?bulan=${p.bulan}&tahun=${p.tahun}`, 'admin')).json?.data;
      }

      // Independent SQL
      const [[sqlInv]] = await db.query(`
        SELECT
          COUNT(*) AS jml_invoice,
          COALESCE(SUM(subtotal), 0) AS kotor,
          COALESCE(SUM(COALESCE(discount, 0)), 0) AS diskon,
          COALESCE(SUM(tax), 0) AS tax,
          COALESCE(SUM(total), 0) AS total_inc_ppn,
          SUM(CASE WHEN is_outstanding_import = 1 THEN 1 ELSE 0 END) AS import_cnt,
          COALESCE(SUM(CASE WHEN is_outstanding_import = 1 THEN subtotal - COALESCE(discount, 0) ELSE 0 END), 0) AS import_dpp
        FROM sales_invoices
        WHERE date >= ? AND date <= ?
          AND LOWER(COALESCE(status, '')) NOT IN ('batal', 'dibatalkan', 'cancel')
      `, [p.from, p.to]);

      const [[sqlItems]] = await db.query(`
        SELECT
          COALESCE(SUM(ii.quantity * ii.price), 0) AS sum_item_val,
          COALESCE(SUM(ii.quantity * COALESCE(NULLIF(ii.hpp_satuan, 0), ii.cost_price_snapshot, 0)), 0) AS hpp_snap,
          COALESCE(SUM(ii.quantity * p.cost_price), 0) AS hpp_master_now,
          COALESCE(SUM(ii.customer_fee), 0) AS customer_fee,
          COUNT(CASE WHEN COALESCE(NULLIF(ii.hpp_satuan, 0), ii.cost_price_snapshot, 0) <= 0 THEN 1 END) AS items_zero_hpp,
          COUNT(*) AS total_items
        FROM invoice_items ii
        JOIN sales_invoices si ON si.id = ii.invoice_id
        LEFT JOIN products p ON p.id = ii.product_id
        WHERE si.date >= ? AND si.date <= ?
          AND LOWER(COALESCE(si.status, '')) NOT IN ('batal', 'dibatalkan', 'cancel')
      `, [p.from, p.to]);

      const [[sqlRet]] = await db.query(`
        SELECT
          COALESCE(SUM(sri.subtotal * (1 - CASE WHEN si.subtotal > 0 THEN LEAST(1, GREATEST(0, COALESCE(si.discount, 0) / si.subtotal)) ELSE 0 END)), 0) AS retur_dpp,
          COALESCE(SUM(CASE WHEN sri.condition_type = 'kembali_ke_stok' THEN sri.quantity * COALESCE(NULLIF(sri.cost_price_snapshot, 0), 0) ELSE 0 END), 0) AS hpp_ret_kembali,
          COALESCE(SUM(CASE WHEN sri.condition_type = 'rusak' THEN sri.quantity * COALESCE(NULLIF(sri.cost_price_snapshot, 0), 0) ELSE 0 END), 0) AS hpp_ret_rusak
        FROM sales_return_items sri
        JOIN sales_returns sr ON sr.id = sri.return_id
        JOIN sales_invoices si ON si.id = sr.invoice_id
        WHERE sr.date >= ? AND sr.date <= ?
          AND LOWER(COALESCE(si.status, '')) NOT IN ('batal', 'dibatalkan', 'cancel')
      `, [p.from, p.to]);

      const [[sqlCashPL]] = await db.query(`
        SELECT
          COALESCE(SUM(CASE WHEN ct.type = 'OUT' AND (ct.status IS NULL OR ct.status != 'cancelled') AND ct.invoice_id IS NULL AND ct.purchase_order_id IS NULL AND ct.category NOT IN (SELECT name FROM cash_categories WHERE is_system = 1 AND (type = 'OUT' OR type = 'BOTH')) THEN ct.amount ELSE 0 END), 0) AS api_beban_op,
          COALESCE(SUM(CASE WHEN ct.type = 'IN' AND (ct.status IS NULL OR ct.status != 'cancelled') AND ct.category NOT IN (SELECT name FROM cash_categories WHERE is_system = 1 AND (type = 'IN' OR type = 'BOTH')) THEN ct.amount ELSE 0 END), 0) AS api_pend_lain,
          COALESCE(SUM(CASE WHEN ct.category = 'Penyesuaian Stok' AND (ct.status IS NULL OR ct.status != 'cancelled') THEN (CASE WHEN ct.type = 'IN' THEN ct.amount ELSE -ct.amount END) ELSE 0 END), 0) AS opname_net
        FROM cash_transactions ct
        WHERE ct.date >= ? AND ct.date <= ?
      `, [p.from, p.to]);

      out.area4_and_6[p.label] = {
        range: `${p.from}..${p.to}`,
        sr_ringkasan: srRing.json?.data,
        sr_day_totals: srDay.json?.data?.totals,
        sr_inv_totals: srInv.json?.data?.totals,
        sr_inv_pagination: srInv.json?.data?.pagination,
        sr_kasir_keys: {
          ring: Object.keys(srRingKasir.json?.data || {}),
          row0: srKasir.json?.data?.rows?.[0] ? Object.keys(srKasir.json.data.rows[0]) : []
        },
        laba_rugi_api: lrApi,
        performa_api: perfApi ? {
          rata_hari: perfApi.rata_hari,
          divisor_days: perfApi.divisor_days,
          rata_invoice: perfApi.rata_invoice,
          jumlah_invoice: perfApi.jumlah_invoice,
          margin: perfApi.margin
        } : null,
        sql: {
          ...sqlInv,
          ...sqlItems,
          ...sqlRet,
          ...sqlCashPL,
          penjualan_bersih: fmt(Number(sqlInv.kotor) - Number(sqlInv.diskon) - Number(sqlRet.retur_dpp)),
          hpp_net: fmt(Number(sqlItems.hpp_snap) - Number(sqlRet.hpp_ret_kembali))
        }
      };
    }

    // Check invoices without invoice_items (e.g. import outstanding)
    const [invNoItems] = await db.query(`
      SELECT si.is_outstanding_import, COUNT(*) AS cnt,
             COALESCE(SUM(si.subtotal - COALESCE(si.discount, 0)), 0) AS dpp_sum,
             COALESCE(SUM(si.total), 0) AS total_sum
      FROM sales_invoices si
      LEFT JOIN invoice_items ii ON ii.invoice_id = si.id
      WHERE ii.id IS NULL AND LOWER(COALESCE(si.status,'')) NOT IN ('batal','cancel','dibatalkan')
      GROUP BY si.is_outstanding_import
    `);
    out.invoices_without_items = invNoItems;

    // ─── AREA 5: NERACA ────────────────────────────────────────────────────────
    const neracaCur = (await apiGet(`/api/laporan/neraca?bulan=${curMonth}&tahun=${curYear}`, 'admin')).json?.data;
    const neracaPrev = (await apiGet(`/api/laporan/neraca?bulan=${prevMonth}&tahun=${prevYear}`, 'admin')).json?.data;
    const neracaLegacy = (await apiGet('/api/finance/reports/balance-sheet', 'admin')).json;

    // Independent SQL as-of prevMonthEnd and curMonthEnd
    const neracaSql = {};
    for (const [lbl, asOf] of [['prev_month', prevMonthEnd], ['cur_month', curMonthEnd]]) {
      const [[kas]] = await db.query(`
        SELECT
          COALESCE(SUM(CASE WHEN type = 'IN' THEN amount ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN type = 'OUT' THEN amount ELSE 0 END), 0) AS kas_all_active,
          COALESCE(SUM(CASE WHEN type = 'IN' AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN type = 'OUT' AND category <> 'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS kas_no_opname
        FROM cash_transactions
        WHERE date <= ? AND (status IS NULL OR status = 'active')
      `, [asOf]);

      // True historical receivables as of asOf = invoice total - return_amount (returns <= asOf) - active payments (<= asOf)
      const [[piut]] = await db.query(`
        SELECT
          COALESCE(SUM(si.total - si.paid_amount), 0) AS api_piutang,
          COALESCE(SUM(GREATEST(0, si.total - COALESCE(ret.ret_ded, 0) - COALESCE(pay.paid_asof, CASE WHEN si.payment_type_id IN ('PT-1','PT-2') THEN si.total ELSE si.paid_amount END))), 0) AS true_piutang_asof
        FROM sales_invoices si
        LEFT JOIN (
          SELECT invoice_id, SUM(amount) AS paid_asof
          FROM sales_invoice_payments
          WHERE status = 'active' AND payment_date <= ?
          GROUP BY invoice_id
        ) pay ON pay.invoice_id = si.id
        LEFT JOIN (
          SELECT invoice_id, SUM(piutang_deduction) AS ret_ded
          FROM sales_returns
          WHERE date <= ?
          GROUP BY invoice_id
        ) ret ON ret.invoice_id = si.id
        WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','cancel','dibatalkan')
          AND si.date <= ?
      `, [asOf, asOf, asOf]);

      const [[hut]] = await db.query(`
        SELECT
          COALESCE(SUM(total - paid_amount), 0) AS api_hutang,
          COALESCE(SUM(GREATEST(0, total - COALESCE(return_amount, 0) - paid_amount)), 0) AS true_hutang_now
        FROM purchase_orders
        WHERE LOWER(COALESCE(status,'')) NOT IN ('selesai','batal','cancel','dibatalkan')
          AND date <= ?
      `, [asOf]);

      const [[custDep]] = await db.query(`SELECT COALESCE(SUM(deposit), 0) AS total_cust_deposit FROM customers`);
      const [[vendDep]] = await db.query(`SELECT COALESCE(SUM(deposit), 0) AS total_vend_deposit FROM vendors`);
      const [[ppnOut]] = await db.query(`
        SELECT COALESCE(SUM(tax), 0) AS ppn_keluaran
        FROM sales_invoices
        WHERE LOWER(COALESCE(status,'')) NOT IN ('batal','cancel','dibatalkan') AND date <= ?
      `, [asOf]);
      const [[ppnIn]] = await db.query(`
        SELECT COALESCE(SUM(tax), 0) AS ppn_masukan
        FROM purchase_orders
        WHERE LOWER(COALESCE(status,'')) NOT IN ('batal','cancel','dibatalkan') AND date <= ?
      `, [asOf]);

      neracaSql[lbl] = { asOf, kas, piut, hut, custDep, vendDep, ppnOut, ppnIn };
    }

    out.area5_neraca = {
      api_cur: neracaCur,
      api_prev: neracaPrev,
      api_legacy: neracaLegacy,
      sql: neracaSql
    };

    // ─── ADDITIONAL DATA INTEGRITY CHECKS (JOIN, NULL, ROUNDING) ───────────────
    // Check subtotal vs SUM(qty * price) on sales_invoices that have items
    const [subtotalDiffs] = await db.query(`
      SELECT si.id, si.date, si.subtotal, si.discount, si.tax, si.total,
             COALESCE(SUM(ii.quantity * ii.price), 0) AS items_sum
      FROM sales_invoices si
      JOIN invoice_items ii ON ii.invoice_id = si.id
      GROUP BY si.id
      HAVING ABS(si.subtotal - items_sum) > 0.01
         OR ABS((si.subtotal - COALESCE(si.discount, 0) + COALESCE(si.tax, 0)) - si.total) > 1
    `);

    // Check PO subtotal + tax vs total
    const [poTotalDiffs] = await db.query(`
      SELECT po.id, po.date, po.subtotal, po.discount, po.tax, po.total,
             COALESCE(SUM(poi.quantity * poi.cost), 0) AS items_sum
      FROM purchase_orders po
      JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
      GROUP BY po.id
      HAVING ABS(po.subtotal - items_sum) > 0.01
         OR ABS((po.subtotal - COALESCE(po.discount, 0) + COALESCE(po.tax, 0)) - po.total) > 1
    `);

    // Check negative stock products
    const [negStockProds] = await db.query(`SELECT id, name, stock, cost_price, is_active FROM products WHERE stock < 0`);
    const [inactiveStockProds] = await db.query(`SELECT id, name, stock, cost_price FROM products WHERE is_active = 0 AND stock <> 0`);

    // Check midnight/edge date format anomalies
    const [dateCheck] = await db.query(`
      SELECT
        SUM(CASE WHEN date IS NULL OR date = '0000-00-00' THEN 1 ELSE 0 END) AS bad_inv_date,
        SUM(CASE WHEN status NOT IN ('Lunas','Batal','Cancel','Dibatalkan') AND (due_date IS NULL OR due_date = '0000-00-00') THEN 1 ELSE 0 END) AS missing_due_date
      FROM sales_invoices
    `);

    out.integrity = {
      invoice_subtotal_or_total_mismatches: subtotalDiffs,
      po_subtotal_or_total_mismatches: poTotalDiffs,
      negative_stock_products: negStockProds,
      inactive_nonzero_stock_products: inactiveStockProds,
      date_anomalies: dateCheck[0]
    };

    console.log(JSON.stringify(out, null, 2));
  } finally {
    await db.end();
    stopCloneServer();
  }
}

main().catch(err => {
  console.error('Audit script failed:', err);
  stopCloneServer();
  process.exit(1);
});
