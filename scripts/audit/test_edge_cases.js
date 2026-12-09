/**
 * Tahap 4 — Edge Case & Data Integrity Test Suite
 * Runs ONLY against supplierpro_clone via isolated server on port 5099.
 * Creates & exercises synthetic edge-case scenarios in the clone DB and reports exact behavior.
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

async function req(method, ep, body = null) {
  const opts = {
    method,
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }
  };
  if (body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(`${BASE_URL}${ep}`, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, ok: res.ok, json, text };
}

async function main() {
  await startCloneServer();
  const db = await mysql.createConnection({ host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'supplierpro_clone' });

  const results = {};
  try {
    const todayWITA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
    const [prods] = await db.query("SELECT id, name, stock, cost_price, sell_price FROM products WHERE (is_active=1 OR is_active IS NULL) AND stock >= 20 AND cost_price > 0 LIMIT 2");
    const [custs] = await db.query("SELECT id, name FROM customers LIMIT 1");
    const [vends] = await db.query("SELECT id, name FROM vendors LIMIT 1");
    const p1 = prods[0];
    const p2 = prods[1];
    const cust = custs[0];
    const vend = vends[0];

    // Snapshot baseline
    const baseDash = (await req('GET', '/api/dashboard/summary'));
    const baseRec = (await req('GET', '/api/finance/receivables?page=1&limit=80')).json.summary;
    const baseCf = (await req('GET', '/api/finance/cash-flow?page=1&limit=80')).json.summary;

    // ─── SCENARIO 1 & 2: Credit invoice + DP + partial + full + edit + cancel ───
    const createCred = await req('POST', '/api/invoices', {
      customer_id: cust.id,
      date: todayWITA,
      due_date: todayWITA, // Due TODAY -> must NOT be overdue!
      payment_type_id: 'PT-7', // Kredit 30 Hari
      discount: 10000,
      paid: 50000, // DP 50.000
      items: [{ product_id: p1.id, quantity: 2, price: 100000, customer_fee: 5000 }]
    });
    const inv1 = createCred.json.invoiceId;
    const [[inv1Row]] = await db.query("SELECT * FROM sales_invoices WHERE id = ?", [inv1]);

    // Check due today overdue status in API
    const recTodayDue = await req('GET', `/api/finance/receivables?page=1&limit=80&q=${inv1}`);
    const recOverdueCheck = await req('GET', `/api/finance/receivables?page=1&limit=80&q=${inv1}&status=overdue`);

    // Pay remaining minus 10000 (partial)
    const sisaAfterDp = Number(inv1Row.total) - Number(inv1Row.paid_amount);
    const pay1 = await req('POST', `/api/invoices/${inv1}/payments`, {
      amount: sisaAfterDp - 10000,
      payment_date: todayWITA,
      payment_method: 'Transfer Bank'
    });
    // Pay final 10000 (lunas)
    const pay2 = await req('POST', `/api/invoices/${inv1}/payments`, {
      amount: 10000,
      payment_date: todayWITA,
      payment_method: 'Tunai'
    });
    const [[inv1AfterPay]] = await db.query("SELECT status, total, paid_amount, paid_date FROM sales_invoices WHERE id = ?", [inv1]);

    // Attempt edit reducing qty so finalTotal < paid_amount (should reject!)
    const editReduce = await req('PUT', `/api/invoices/${inv1}`, {
      customer_id: cust.id,
      date: todayWITA,
      payment_type_id: 'PT-7',
      discount: 0,
      items: [{ product_id: p1.id, quantity: 1, price: 100000 }],
      correction_reason: 'Test pengurangan item'
    });

    // Cancel invoice inv1 -> check payments voided, cash reversed, stock restored
    const cancelInv1 = await req('PUT', `/api/invoices/${inv1}/cancel`);
    const [[inv1Cancelled]] = await db.query("SELECT status, paid_amount, paid_date FROM sales_invoices WHERE id = ?", [inv1]);
    const [inv1CashAfterCancel] = await db.query("SELECT id, status, amount FROM cash_transactions WHERE invoice_id = ?", [inv1]);
    const [inv1PayAfterCancel] = await db.query("SELECT id, status, amount FROM sales_invoice_payments WHERE invoice_id = ?", [inv1]);

    results.scenario1_2_credit_dp_cancel = {
      inv1,
      subtotal: Number(inv1Row.subtotal),
      discount: Number(inv1Row.discount),
      tax: Number(inv1Row.tax),
      expected_tax_after_discount: Math.round((200000 - 10000) * 0.11),
      total: Number(inv1Row.total),
      due_today_isOverdue_flag: recTodayDue.json.data?.[0]?.isOverdue,
      due_today_in_overdue_filter_count: recOverdueCheck.json.pagination?.total,
      after_full_pay: inv1AfterPay,
      edit_below_paid_status: editReduce.status,
      edit_below_paid_msg: editReduce.json?.error,
      cancel_ok: cancelInv1.ok,
      after_cancel_inv: inv1Cancelled,
      after_cancel_cash: inv1CashAfterCancel,
      after_cancel_payments: inv1PayAfterCancel
    };

    // ─── SCENARIO 3: Tunai Lunas -> Edit reduce qty & Retur Penjualan (restock vs rusak) on Lunas -> Deposit + Neraca ───
    const createCashInv = await req('POST', '/api/invoices', {
      customer_id: cust.id,
      date: todayWITA,
      payment_type_id: 'PT-1', // Tunai -> Lunas
      discount: 0,
      items: [
        { product_id: p1.id, quantity: 4, price: 100000 },
        { product_id: p2.id, quantity: 2, price: 50000 }
      ]
    });
    const invCash = createCashInv.json.invoiceId;
    const [[custBefore]] = await db.query("SELECT deposit FROM customers WHERE id = ?", [cust.id]);

    // Edit Tunai Lunas invoice: reduce p1 qty from 4 to 2 (Admin with reason)
    const editTunaiReduce = await req('PUT', `/api/invoices/${invCash}`, {
      customer_id: cust.id,
      date: todayWITA,
      payment_type_id: 'PT-1',
      discount: 0,
      items: [
        { product_id: p1.id, quantity: 2, price: 100000 },
        { product_id: p2.id, quantity: 2, price: 50000 }
      ],
      correction_reason: 'Koreksi qty item pada invoice tunai lunas'
    });
    const [[custAfterEditTunai]] = await db.query("SELECT deposit FROM customers WHERE id = ?", [cust.id]);
    const [cashTxAfterEditTunai] = await db.query("SELECT id, amount, status FROM cash_transactions WHERE invoice_id = ?", [invCash]);

    // Retur penjualan on Lunas invoice invCash (1 p1 kembali_ke_stok, 1 p2 rusak) -> goes to customer deposit!
    const retInvCash = await req('POST', `/api/invoices/${invCash}/returns`, {
      date: todayWITA,
      reason: 'Audit test retur lunas',
      items: [
        { product_id: p1.id, quantity: 1, condition_type: 'kembali_ke_stok' },
        { product_id: p2.id, quantity: 1, condition_type: 'rusak' }
      ]
    });
    const [[custAfterRet]] = await db.query("SELECT deposit FROM customers WHERE id = ?", [cust.id]);
    const nerAfterCustDep = (await req('GET', '/api/laporan/neraca?bulan=12&tahun=2026')).json.data;

    // Also test cross-month return: create invoice on 2026-11-28, return on 2026-12-05
    const createNovInv = await req('POST', '/api/invoices', {
      customer_id: cust.id,
      date: '2026-11-28',
      payment_type_id: 'PT-1',
      items: [{ product_id: p1.id, quantity: 2, price: 100000 }]
    });
    const invNov = createNovInv.json.invoiceId;
    await req('POST', `/api/invoices/${invNov}/returns`, {
      date: '2026-12-05',
      reason: 'Cross-month return test',
      items: [{ product_id: p1.id, quantity: 1, condition_type: 'kembali_ke_stok' }]
    });
    const srNovInv = (await req('GET', '/api/laporan/penjualan?group=invoice&from=2026-11-01&to=2026-11-30&all=true')).json.data;
    const sumRowRetNov = srNovInv.rows.reduce((s, r) => s + r.retur, 0);

    results.scenario3_lunas_edit_retur_crossmonth = {
      cust_deposit_before: Number(custBefore.deposit),
      edit_tunai_lunas_reduce_ok: editTunaiReduce.ok,
      cust_deposit_after_edit_tunai: Number(custAfterEditTunai.deposit),
      cash_tx_after_edit_tunai: cashTxAfterEditTunai,
      retur_lunas_res: retInvCash.json,
      cust_deposit_after_retur: Number(custAfterRet.deposit),
      neraca_liabilitas_after_cust_deposit: nerAfterCustDep.liabilitas,
      cross_month_nov_rows_retur_sum: sumRowRetNov,
      cross_month_nov_totals_retur: srNovInv.totals.retur
    };

    // ─── SCENARIO 4: PO Kredit -> Cicilan -> Edit harga PO -> Cek HPP & Laba ───
    const createPo = await req('POST', '/api/purchases', {
      vendor_id: vend.id,
      date: '2026-12-02',
      payment_type_id: 'PT-7',
      items: [{ product_id: p1.id, quantity: 10, cost: 80000 }]
    });
    const po1 = createPo.json.id;
    const [[po1Row]] = await db.query("SELECT * FROM purchase_orders WHERE id = ?", [po1]);
    const payPo = await req('POST', `/api/purchase-orders/${po1}/payments`, {
      amount: 100000,
      payment_date: '2026-12-03',
      payment_method: 'Transfer Bank'
    });
    // Edit PO price to 90000
    const editPo = await req('PUT', `/api/purchases/${po1}`, {
      vendor_id: vend.id,
      date: '2026-12-02',
      payment_type_id: 'PT-7',
      items: [{ product_id: p1.id, quantity: 10, cost: 90000 }],
      alasan_edit_harga: 'Koreksi harga vendor'
    });
    const [[po1After]] = await db.query("SELECT total, paid_amount, status FROM purchase_orders WHERE id = ?", [po1]);
    results.scenario4_po_credit_edit_price = {
      po1,
      po1_initial_total: Number(po1Row.total),
      pay_po_ok: payPo.ok,
      edit_po_ok: editPo.ok,
      edit_po_res: editPo.json,
      po1_after_edit: po1After
    };

    // ─── SCENARIO 5: Stock Opname (+ and -) effect on Cash Flow & Laba Rugi ───
    const cfBeforeOp = (await req('GET', '/api/finance/cash-flow?page=1&limit=80')).json.summary;
    const lrBeforeOp = (await req('GET', '/api/laporan/laba-rugi?bulan=12&tahun=2026')).json.data;
    const [[p1StockNow]] = await db.query("SELECT stock, cost_price FROM products WHERE id = ?", [p1.id]);
    const opRes = await req('POST', '/api/stock-adjust', {
      product_id: p1.id,
      actual_stock: Number(p1StockNow.stock) + 5,
      note: 'Audit opname +5'
    });
    const cfAfterOp = (await req('GET', '/api/finance/cash-flow?page=1&limit=80')).json.summary;
    const lrAfterOp = (await req('GET', '/api/laporan/laba-rugi?bulan=12&tahun=2026')).json.data;
    results.scenario5_stock_opname = {
      opRes: opRes.json,
      cf_totalIn_diff: cfAfterOp.totalIn - cfBeforeOp.totalIn,
      lr_opname_net_diff: lrAfterOp.penyesuaian_stok.net - lrBeforeOp.penyesuaian_stok.net,
      lr_pendapatanLain_diff: lrAfterOp.pendapatanLain - lrBeforeOp.pendapatanLain,
      lr_labaBersih_diff: lrAfterOp.labaBersih - lrBeforeOp.labaBersih
    };

    // ─── SCENARIO 6: Proforma creation -> ZERO impact ───
    const dashBeforePf = (await req('GET', '/api/dashboard/summary')).json;
    const pfRes = await req('POST', '/api/proformas', {
      customer_id: cust.id,
      order_date: todayWITA,
      payment_type_id: 'PT-7',
      items: [{ product_id: p1.id, quantity: 5, price: 100000 }]
    });
    const dashAfterPf = (await req('GET', '/api/dashboard/summary')).json;
    results.scenario6_proforma_isolation = {
      pf_ok: pfRes.ok,
      revenue_unchanged: dashBeforePf.revenue === dashAfterPf.revenue,
      receivables_unchanged: dashBeforePf.receivables === dashAfterPf.receivables,
      grossProfit_unchanged: dashBeforePf.grossProfit === dashAfterPf.grossProfit
    };

    // ─── SCENARIO 7: Pagination >80 rows total consistency ───
    const recP1 = (await req('GET', '/api/finance/receivables?page=1&limit=80')).json;
    const recP2 = (await req('GET', '/api/finance/receivables?page=2&limit=80')).json;
    const cfP1 = (await req('GET', '/api/finance/cash-flow?page=1&limit=80')).json;
    const cfP2 = (await req('GET', '/api/finance/cash-flow?page=2&limit=80')).json;
    results.scenario7_pagination = {
      piutang_summary_same_p1_p2: JSON.stringify(recP1.summary) === JSON.stringify(recP2.summary),
      cashflow_summary_same_p1_p2: JSON.stringify(cfP1.summary) === JSON.stringify(cfP2.summary)
    };

    console.log(JSON.stringify(results, null, 2));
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
