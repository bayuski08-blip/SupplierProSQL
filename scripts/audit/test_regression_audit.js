/**
 * Regression Test Suite for Financial Audit Fixes (Tahap 6)
 * Runs against supplierpro_clone via isolated server on port 5097.
 */
const assert = require('assert');
const { spawn } = require('child_process');
const mysql = require('mysql2/promise');
const path = require('path');
const jwt = require('jsonwebtoken');

const TEST_PORT = 5097;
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

async function startServer() {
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
  throw new Error('Regression server failed to start');
}

function stopServer() {
  if (serverProc) { serverProc.kill(); serverProc = null; }
}

async function req(method, ep, body = null, role = 'admin') {
  const opts = {
    method,
    headers: { Authorization: `Bearer ${tokens[role]}`, 'Content-Type': 'application/json' }
  };
  if (body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(`${BASE_URL}${ep}`, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, ok: res.ok, json, text };
}

async function main() {
  await startServer();
  const db = await mysql.createConnection({ host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'supplierpro_clone' });

  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  };

  try {
    const todayWITA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
    const [prods] = await db.query("SELECT id, name, stock, cost_price FROM products WHERE (is_active=1 OR is_active IS NULL) AND stock >= 20 AND cost_price > 0 LIMIT 2");
    const [custs] = await db.query("SELECT id FROM customers LIMIT 1");
    const [vends] = await db.query("SELECT id FROM vendors LIMIT 1");
    const p1 = prods[0], p2 = prods[1], cust = custs[0], vend = vends[0];

    await test('1. Role security: saldo_awal_ekuitas & modal_pemilik hidden from finance in /api/settings & /api/laporan/neraca', async () => {
      const setAdmin = await req('GET', '/api/settings', null, 'admin');
      const setFin = await req('GET', '/api/settings', null, 'finance');
      assert(setAdmin.json.saldo_awal_ekuitas !== undefined, 'admin must see saldo_awal_ekuitas');
      assert.strictEqual(setFin.json.saldo_awal_ekuitas, undefined, 'finance must NOT see saldo_awal_ekuitas');
      assert.strictEqual(setFin.json.modal_pemilik, undefined, 'finance must NOT see modal_pemilik');

      const nerAdmin = (await req('GET', '/api/laporan/neraca?bulan=12&tahun=2026', null, 'admin')).json.data;
      const nerFin = (await req('GET', '/api/laporan/neraca?bulan=12&tahun=2026', null, 'finance')).json.data;
      assert(nerAdmin.ekuitas.saldo_awal_ekuitas !== undefined, 'admin Neraca has saldo_awal_ekuitas');
      assert.strictEqual(nerFin.ekuitas.saldo_awal_ekuitas, undefined, 'finance Neraca must NOT expose saldo_awal_ekuitas');
      assert.strictEqual(nerFin.liabilitas.hutang_fee_customer, undefined, 'finance Neraca must NOT expose hutang_fee_customer');
      assert.strictEqual(nerAdmin.ekuitas.total, nerFin.ekuitas.total, 'Total equity identical for admin & finance');
      assert(nerAdmin.is_balanced && Math.abs(nerAdmin.selisih) < 1, 'Neraca balanced without plug');
    });

    await test('2. Dashboard role permissions: stockValue only for admin; payables omitted for finance', async () => {
      const dAdmin = (await req('GET', '/api/dashboard/summary', null, 'admin')).json;
      const dFin = (await req('GET', '/api/dashboard/summary', null, 'finance')).json;
      const dKasir = (await req('GET', '/api/dashboard/summary', null, 'kasir')).json;
      assert(typeof dAdmin.stockValue === 'number' && dAdmin.stockValue > 0, 'admin sees stockValue');
      assert.strictEqual(dFin.stockValue, undefined, 'finance does not see stockValue');
      assert.strictEqual(dFin.payables, undefined, 'finance does not see payables');
      assert.strictEqual(dKasir.revenue, undefined, 'kasir does not see revenue');
      assert.strictEqual(dKasir.stockValue, undefined, 'kasir does not see stockValue');
    });

    await test('3. Piutang summary cards subtract return_amount & obey status filter', async () => {
      const rAll = (await req('GET', '/api/finance/receivables?page=1&limit=80')).json;
      const rLunas = (await req('GET', '/api/finance/receivables?page=1&limit=80&status=lunas')).json;
      const rSebagian = (await req('GET', '/api/finance/receivables?page=1&limit=80&status=sebagian')).json;
      const [[sqlRec]] = await db.query("SELECT COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount,0))),0) AS v FROM sales_invoices WHERE LOWER(COALESCE(status,'')) NOT IN ('lunas','batal','cancel','dibatalkan')");
      assert(Math.abs(rAll.summary.totalPiutang - Number(sqlRec.v)) < 1, 'Card Total Piutang matches SQL true sisa');
      assert.strictEqual(rLunas.summary.totalPiutang, 0, 'Filter status=lunas shows Total Piutang 0');
      assert.strictEqual(rSebagian.summary.belumBayar, 0, 'Filter status=sebagian shows Belum Bayar 0');
      assert(rSebagian.summary.sebagian > 0 && rSebagian.summary.sebagian === rSebagian.summary.totalPiutang, 'Filter status=sebagian summary matches total');
    });

    await test('4. Stock Opname isolated from Cash Flow & counted once in Laba Rugi + Neraca balanced', async () => {
      const cfBefore = (await req('GET', '/api/finance/cash-flow?page=1&limit=80')).json.summary;
      const lrBefore = (await req('GET', '/api/laporan/laba-rugi?bulan=12&tahun=2026')).json.data;
      const op = await req('POST', '/api/stock-adjust', { product_id: p1.id, actual_stock: Number(p1.stock) + 3, note: 'Regtest opname' });
      assert(op.ok, 'Stock adjust ok');

      const cfAfter = (await req('GET', '/api/finance/cash-flow?page=1&limit=80')).json.summary;
      const lrAfter = (await req('GET', '/api/laporan/laba-rugi?bulan=12&tahun=2026')).json.data;
      const nerAfter = (await req('GET', '/api/laporan/neraca?bulan=12&tahun=2026')).json.data;

      assert.strictEqual(cfAfter.totalIn, cfBefore.totalIn, 'Cash Flow IN must NOT change on Stock Opname');
      assert.strictEqual(cfAfter.totalOut, cfBefore.totalOut, 'Cash Flow OUT must NOT change on Stock Opname');
      const expectedGain = Math.round(3 * Number(p1.cost_price) * 100) / 100;
      assert(Math.abs((lrAfter.penyesuaian_stok.net - lrBefore.penyesuaian_stok.net) - expectedGain) < 1, 'Laba Rugi penyesuaian_stok increases by exact opname value');
      assert.strictEqual(lrAfter.pendapatanLain, lrBefore.pendapatanLain, 'pendapatanLain must NOT double count opname');
      assert(Math.abs((lrAfter.labaBersih - lrBefore.labaBersih) - expectedGain) < 1, 'Laba Bersih increases by 1x opname value');
      assert(nerAfter.is_balanced && Math.abs(nerAfter.selisih) < 1, 'Neraca remains balanced after Stock Opname');
    });

    await test('5. Non-P&L cash categories (Setoran Modal, Prive, Pinjaman, Pembelian Aset) excluded from Laba Rugi & balanced in Neraca', async () => {
      const lrBefore = (await req('GET', '/api/laporan/laba-rugi?bulan=12&tahun=2026')).json.data;
      await req('POST', '/api/finance/cash-flow', { type: 'IN', category: 'Setoran Modal', amount: 5000000, date: todayWITA, description: 'Regtest modal' });
      await req('POST', '/api/finance/cash-flow', { type: 'OUT', category: 'Prive Pemilik', amount: 1000000, date: todayWITA, description: 'Regtest prive' });
      await req('POST', '/api/finance/cash-flow', { type: 'IN', category: 'Pinjaman Masuk', amount: 3000000, date: todayWITA, description: 'Regtest loan' });
      await req('POST', '/api/finance/cash-flow', { type: 'OUT', category: 'Pembelian Aset', amount: 2000000, date: todayWITA, description: 'Regtest asset' });

      const lrAfter = (await req('GET', '/api/laporan/laba-rugi?bulan=12&tahun=2026')).json.data;
      const nerAfter = (await req('GET', '/api/laporan/neraca?bulan=12&tahun=2026')).json.data;

      assert.strictEqual(lrAfter.labaBersih, lrBefore.labaBersih, 'Modal/Prive/Pinjaman/Aset must NOT affect Laba Bersih');
      assert(nerAfter.is_balanced && Math.abs(nerAfter.selisih) < 1, 'Neraca balanced after Modal/Prive/Pinjaman/Aset');
    });

    await test('6. Cross-month return consistency in Laporan Penjualan & clean rounding on return refund', async () => {
      const invRes = await req('POST', '/api/invoices', {
        customer_id: cust.id,
        date: '2026-11-28',
        payment_type_id: 'PT-1',
        items: [{ product_id: p1.id, quantity: 2, price: 100000 }]
      });
      const retRes = await req('POST', `/api/invoices/${invRes.json.invoiceId}/returns`, {
        date: '2026-12-05',
        reason: 'Regtest cross-month',
        items: [{ product_id: p1.id, quantity: 1, condition_type: 'kembali_ke_stok' }]
      });
      assert.strictEqual(retRes.json.total_refund, 111000, 'Return refund rounded cleanly to integer Rupiah');
      const srNov = (await req('GET', '/api/laporan/penjualan?group=invoice&from=2026-11-01&to=2026-11-30&all=true')).json.data;
      const rowRetSum = srNov.rows.reduce((s, r) => s + r.retur, 0);
      assert.strictEqual(rowRetSum, srNov.totals.retur, 'Sum of invoice rows retur equals totals.retur even with cross-month return');
    });

    await test('7. Backdated invoice + PO price edit HPP replay succeeds & Neraca stays balanced', async () => {
      const poRes = await req('POST', '/api/purchases', {
        vendor_id: vend.id,
        date: '2026-12-02',
        payment_type_id: 'PT-7',
        items: [{ product_id: p2.id, quantity: 10, cost: 50000 }]
      });
      assert(poRes.ok, 'PO created');
      const editPo = await req('PUT', `/api/purchases/${poRes.json.id}`, {
        vendor_id: vend.id,
        date: '2026-12-02',
        payment_type_id: 'PT-7',
        items: [{ product_id: p2.id, quantity: 10, cost: 55000 }],
        alasan_edit_harga: 'Regtest koreksi harga'
      });
      assert(editPo.ok, `Edit PO price succeeded despite prior backdated invoice: ${editPo.text}`);
      const nerAfter = (await req('GET', '/api/laporan/neraca?bulan=12&tahun=2026')).json.data;
      assert(nerAfter.is_balanced && Math.abs(nerAfter.selisih) < 1, 'Neraca remains balanced after PO price replay');
    });

    await test('8. PPN toggle OFF hides PPN Keluaran/Masukan on Neraca', async () => {
      await req('POST', '/api/settings', { ppn_enabled: 'false' }, 'admin');
      const nerNoPpn = (await req('GET', '/api/laporan/neraca?bulan=12&tahun=2026')).json.data;
      assert.strictEqual(nerNoPpn.ppn_enabled, false);
      assert.strictEqual(nerNoPpn.aset.ppn_masukan, undefined, 'PPN Masukan omitted when ppn_enabled=false');
      assert.strictEqual(nerNoPpn.liabilitas.ppn_keluaran, undefined, 'PPN Keluaran omitted when ppn_enabled=false');
      await req('POST', '/api/settings', { ppn_enabled: 'true' }, 'admin');
    });

    await test('9. Admin audit endpoints enforce 403 RBAC, one-time lock (409), and 10/10 integrity check', async () => {
      for (const r of ['finance', 'gudang', 'kasir']) {
        assert.strictEqual((await req('GET', '/api/admin/audit/status', null, r)).status, 403, `${r} blocked on /status`);
        assert.strictEqual((await req('GET', '/api/admin/audit/reconcile-preview', null, r)).status, 403, `${r} blocked on /reconcile-preview`);
        assert.strictEqual((await req('POST', '/api/admin/audit/reconcile-apply', {}, r)).status, 403, `${r} blocked on /reconcile-apply`);
        assert.strictEqual((await req('GET', '/api/admin/audit/verify-integrity', null, r)).status, 403, `${r} blocked on /verify-integrity`);
      }
      const finSettings = (await req('GET', '/api/settings', null, 'finance')).json;
      for (const k of Object.keys(finSettings || {})) {
        assert(!k.startsWith('audit_2026_12_'), `finance /api/settings must omit ${k}`);
      }
      const st = await req('GET', '/api/admin/audit/status', null, 'admin');
      assert(st.ok && st.json.alreadyReconciled === true, 'Reconcile lock recorded after apply');
      const secondApply = await req('POST', '/api/admin/audit/reconcile-apply', {}, 'admin');
      assert.strictEqual(secondApply.status, 409, 'Second reconcile-apply must return 409 conflict');
      const ver = await req('GET', '/api/admin/audit/verify-integrity', null, 'admin');
      assert(ver.ok && ver.json.allPassed === true && ver.json.passedCount === 10 && ver.json.totalCount === 10, `All 10 checks pass via API (got ${ver.json?.passedCount}/${ver.json?.totalCount})`);
    });

    console.log(`\nALL ${passed} REGRESSION TESTS PASSED!`);
  } finally {
    await db.end();
    stopServer();
  }
}

main().catch(err => {
  console.error('Regression test failed:', err);
  stopServer();
  process.exit(1);
});
