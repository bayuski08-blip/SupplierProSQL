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

  const report = { database: targetDb, mode: applyMode ? 'APPLY' : 'DRY-RUN', before: {}, actions: [], after: {} };

  try {
    // Capture BEFORE metrics
    const [[beforeCash]] = await conn.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type='IN' AND (status IS NULL OR status='active') THEN amount ELSE 0 END), 0) AS kas_in,
        COALESCE(SUM(CASE WHEN type='OUT' AND (status IS NULL OR status='active') THEN amount ELSE 0 END), 0) AS kas_out
      FROM cash_transactions
    `);
    const [[beforeRec]] = await conn.query(`
      SELECT COUNT(*) AS cnt, COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount,0))), 0) AS total_piutang
      FROM sales_invoices WHERE LOWER(COALESCE(status,'')) NOT IN ('lunas','batal','cancel','dibatalkan')
    `);
    const [[beforeStock]] = await conn.query(`
      SELECT COUNT(CASE WHEN stock < 0 THEN 1 END) AS neg_cnt, COALESCE(SUM(stock * cost_price), 0) AS stock_val FROM products
    `);
    report.before = {
      kas_in: Number(beforeCash.kas_in),
      kas_out: Number(beforeCash.kas_out),
      kas_net: Number(beforeCash.kas_in) - Number(beforeCash.kas_out),
      piutang_cnt: beforeRec.cnt,
      piutang_total: Number(beforeRec.total_piutang),
      neg_stock_cnt: beforeStock.neg_cnt,
      stock_val: Number(beforeStock.stock_val)
    };

    // Inspect pending items
    const [opnameCt] = await conn.query(`
      SELECT id, date, type, amount, description, user_id
      FROM cash_transactions
      WHERE category = 'Penyesuaian Stok' AND (status IS NULL OR status = 'active')
    `);
    const [ct003] = await conn.query(`
      SELECT id, category, amount, invoice_id FROM cash_transactions
      WHERE id = 'CT000003' AND category = 'Pendapatan' AND invoice_id = 'INV-2026-06-000003'
    `);
    const [inv003] = await conn.query(`
      SELECT id, total, paid_amount FROM sales_invoices WHERE id = 'INV-2026-09-00003' AND paid_amount > total + 1
    `);
    const [ct031] = await conn.query(`
      SELECT id, status, amount FROM cash_transactions WHERE id = 'CT000031' AND invoice_id = 'INV-2026-09-00003' AND (status IS NULL OR status = 'active')
    `);
    const [testInvs] = await conn.query(`
      SELECT id, date, total FROM sales_invoices WHERE id IN ('INV-TEST-18ITEMS', 'INV-TEST-35ITEMS')
    `);
    const [negProds] = await conn.query(`
      SELECT id, name, stock, cost_price FROM products WHERE stock < 0
    `);
    const [belumBayar] = await conn.query(`
      SELECT id FROM sales_invoices WHERE status = 'Belum Bayar'
    `);
    const [lunasNoDate] = await conn.query(`
      SELECT id, date FROM sales_invoices WHERE status = 'Lunas' AND paid_date IS NULL
    `);

    report.actions = [
      { step: 'A_migrate_opname_from_cash', count: opnameCt.length, total_amt: opnameCt.reduce((s, r) => s + Number(r.amount), 0) },
      { step: 'B_reclassify_CT000003', count: ct003.length },
      { step: 'C_fix_INV_2026_09_00003_double_pay', inv_count: inv003.length, ct_cancel_count: ct031.length },
      { step: 'D_delete_test_invoices', ids: testInvs.map(r => r.id) },
      { step: 'E_adjust_negative_stock_to_0', products: negProds.map(p => ({ id: p.id, name: p.name, stock: Number(p.stock) })) },
      { step: 'F_normalize_belum_bayar', count: belumBayar.length },
      { step: 'G_backfill_lunas_paid_date', count: lunasNoDate.length }
    ];

    if (!applyMode) {
      console.log(JSON.stringify(report, null, 2));
      console.log('\n[DRY-RUN] Tidak ada perubahan ditulis. Jalankan dengan --apply untuk mengeksekusi.');
      return;
    }

    await conn.query('BEGIN');

    // Ensure stock_adjustments columns exist
    const [saCols] = await conn.query("SHOW COLUMNS FROM stock_adjustments LIKE 'total_value'");
    if (saCols.length === 0) {
      await conn.query("ALTER TABLE stock_adjustments ADD COLUMN cost_price_snapshot DECIMAL(20,4) NOT NULL DEFAULT 0 AFTER quantity, ADD COLUMN total_value DECIMAL(20,4) NOT NULL DEFAULT 0 AFTER cost_price_snapshot");
    }

    // A. Migrate active Penyesuaian Stok rows from cash_transactions -> stock_adjustments
    for (const ct of opnameCt) {
      const migId = 'MIG-' + ct.id;
      const m = String(ct.description || '').match(/\[([^\]]+)\]/);
      const prodId = m ? m[1] : null;
      let qty = 0;
      const qMatch = String(ct.description || '').match(/Sebelum:\s*([\d.]+)\s*→\s*Sesudah:\s*([\d.]+)/);
      if (qMatch) {
        qty = Math.abs(parseFloat(qMatch[2]) - parseFloat(qMatch[1]));
      }
      const amt = parseFloat(ct.amount || 0);
      const unitCost = qty > 0 ? Math.round((amt / qty) * 10000) / 10000 : amt;
      if (prodId) {
        await conn.query(
          `INSERT INTO stock_adjustments (id, product_id, type, quantity, cost_price_snapshot, total_value, reason, adjustment_date, user_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE total_value = VALUES(total_value)`,
          [migId, prodId, ct.type, qty, unitCost, amt, ct.description, ct.date, ct.user_id]
        );
      }
      await conn.query(`UPDATE cash_transactions SET status = 'cancelled' WHERE id = ?`, [ct.id]);
    }

    // B. Reclassify CT000003
    if (ct003.length > 0) {
      await conn.query(`UPDATE cash_transactions SET category = 'Pelunasan Piutang' WHERE id = 'CT000003'`);
    }

    // C. Fix INV-2026-09-00003 double payment
    if (ct031.length > 0) {
      await conn.query(`UPDATE cash_transactions SET status = 'cancelled' WHERE id = 'CT000031'`);
    }
    if (inv003.length > 0) {
      await conn.query(`UPDATE sales_invoices SET paid_amount = total WHERE id = 'INV-2026-09-00003'`);
    }

    // D. Remove test invoices INV-TEST-18ITEMS & INV-TEST-35ITEMS
    for (const tid of ['INV-TEST-18ITEMS', 'INV-TEST-35ITEMS']) {
      await conn.query(`DELETE FROM stock_moves WHERE ref_type = 'invoice' AND ref_id = ?`, [tid]);
      await conn.query(`DELETE FROM invoice_items WHERE invoice_id = ?`, [tid]);
      await conn.query(`DELETE FROM sales_invoices WHERE id = ?`, [tid]);
    }

    // E. Adjust negative stock products to 0 (with stock_adjustments + stock_moves)
    const todayWITA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
    for (const np of negProds) {
      const curStock = parseFloat(np.stock);
      const adjQty = Math.abs(curStock);
      const costPrice = parseFloat(np.cost_price || 0);
      const adjVal = Math.round(adjQty * costPrice * 100) / 100;
      const adjId = `MIG-NEG-${np.id}`;
      await conn.query(
        `INSERT INTO stock_adjustments (id, product_id, type, quantity, cost_price_snapshot, total_value, reason, adjustment_date, user_id)
         VALUES (?, ?, 'IN', ?, ?, ?, 'Rekonsiliasi audit: koreksi stok negatif ke 0', ?, 1)
         ON DUPLICATE KEY UPDATE total_value = VALUES(total_value)`,
        [adjId, np.id, adjQty, costPrice, adjVal, todayWITA]
      );
      await conn.query(`UPDATE products SET stock = 0 WHERE id = ?`, [np.id]);
      await conn.query(
        `INSERT INTO stock_moves (product_id, tanggal, tipe, ref_type, ref_id, ref_no, qty_masuk, qty_keluar, qty_sebelum, qty_sesudah, keterangan, created_by)
         VALUES (?, ?, 'opname', 'stock_adjustment', ?, ?, ?, 0, ?, 0, 'Rekonsiliasi audit: koreksi stok negatif ke 0', 1)`,
        [np.id, todayWITA + ' 12:00:00', adjId, adjId, adjQty, curStock]
      );
    }

    // F. Normalize 'Belum Bayar' -> 'Belum Lunas'
    await conn.query(`UPDATE sales_invoices SET status = 'Belum Lunas' WHERE status = 'Belum Bayar'`);

    // G. Backfill paid_date for Lunas invoices missing paid_date
    await conn.query(`
      UPDATE sales_invoices si
      LEFT JOIN (
        SELECT invoice_id, MAX(payment_date) AS max_pay_dt
        FROM sales_invoice_payments
        WHERE status = 'active'
        GROUP BY invoice_id
      ) sip ON sip.invoice_id = si.id
      LEFT JOIN (
        SELECT invoice_id, MAX(date) AS max_ct_dt
        FROM cash_transactions
        WHERE status IS NULL OR status = 'active'
        GROUP BY invoice_id
      ) ct ON ct.invoice_id = si.id
      SET si.paid_date = COALESCE(sip.max_pay_dt, ct.max_ct_dt, si.date)
      WHERE si.status = 'Lunas' AND si.paid_date IS NULL
    `);

    // H. Compute & freeze pre-system opening equity (saldo_awal_ekuitas) idempotently
    //    = (Current Persediaan - Net Inventory from recorded PO/Sales/Retur/Opname) + any historical cut-off delta
    const [[curPers]] = await conn.query('SELECT COALESCE(SUM(stock * cost_price), 0) AS v FROM products');
    const [[poCost]] = await conn.query("SELECT COALESCE(SUM(poi.quantity * poi.cost), 0) AS v FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id WHERE LOWER(COALESCE(po.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(po.is_outstanding_import,0)=0");
    const [[prCost]] = await conn.query("SELECT COALESCE(SUM(pri.quantity * pri.cost), 0) AS v FROM purchase_return_items pri JOIN purchase_returns pr ON pr.id = pri.return_id JOIN purchase_orders po ON po.id = pr.purchase_order_id WHERE LOWER(COALESCE(po.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(po.is_outstanding_import,0)=0");
    const [[salesHpp]] = await conn.query("SELECT COALESCE(SUM(ii.quantity * COALESCE(NULLIF(ii.hpp_satuan, 0), ii.cost_price_snapshot, 0)), 0) AS v FROM invoice_items ii JOIN sales_invoices si ON si.id = ii.invoice_id WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(si.is_outstanding_import,0)=0");
    const [[retKembHpp]] = await conn.query("SELECT COALESCE(SUM(CASE WHEN sri.condition_type='kembali_ke_stok' THEN sri.quantity * COALESCE(NULLIF(sri.cost_price_snapshot,0),0) ELSE 0 END), 0) AS v FROM sales_return_items sri JOIN sales_returns sr ON sr.id = sri.return_id JOIN sales_invoices si ON si.id = sr.invoice_id WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(si.is_outstanding_import,0)=0");
    const [[adjNet]] = await conn.query("SELECT COALESCE(SUM(CASE WHEN sa.type='IN' THEN COALESCE(NULLIF(sa.total_value,0), sa.quantity * COALESCE(NULLIF(sa.cost_price_snapshot,0), p.cost_price, 0)) ELSE -COALESCE(NULLIF(sa.total_value,0), sa.quantity * COALESCE(NULLIF(sa.cost_price_snapshot,0), p.cost_price, 0)) END), 0) AS v FROM stock_adjustments sa LEFT JOIN products p ON p.id = sa.product_id");
    // Also account for any pre-existing modal_pemilik
    const [[modalSet]] = await conn.query("SELECT value FROM settings WHERE `key` = 'modal_pemilik'");
    const modalVal = parseFloat(modalSet?.value || 0);
    // Opening inventory value not originating from POs/Sales/Opname
    const openingStockEquity = Number(curPers.v) - Number(poCost.v) + Number(prCost.v) + Number(salesHpp.v) - Number(retKembHpp.v) - Number(adjNet.v);
    // Also account for any historical invoice header-vs-cash/PO rounding/legacy gaps outside import_outstanding:
    // Verify using full cut-off balance check
    const [[legacyCashCheck]] = await conn.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type='IN' THEN amount ELSE -amount END), 0) AS kas_net
      FROM cash_transactions
      WHERE (status IS NULL OR status = 'active') AND COALESCE(category,'') <> 'Penyesuaian Stok'
    `);
    const [[legacySalesGross]] = await conn.query(`
      SELECT
        COALESCE(SUM(si.total), 0) AS inv_tot,
        COALESCE(SUM(si.subtotal - COALESCE(si.discount,0)), 0) AS inv_dpp,
        COALESCE(SUM(si.tax), 0) AS inv_tax
      FROM sales_invoices si
      WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(si.is_outstanding_import,0)=0
    `);
    const [[legacyPaidNonImport]] = await conn.query(`
      SELECT COALESCE(SUM(
        CASE
          WHEN COALESCE(sip_cnt.cnt, 0) > 0 THEN COALESCE(pay.paid_all, 0)
          ELSE LEAST(si.total, si.paid_amount)
        END
      ), 0) AS paid_non_imp
      FROM sales_invoices si
      LEFT JOIN (SELECT invoice_id, COUNT(*) AS cnt FROM sales_invoice_payments GROUP BY invoice_id) sip_cnt ON sip_cnt.invoice_id = si.id
      LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid_all FROM sales_invoice_payments WHERE status='active' GROUP BY invoice_id) pay ON pay.invoice_id = si.id
      WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(si.is_outstanding_import,0)=0
    `);
    const [[legacyImpCashPaid]] = await conn.query(`
      SELECT COALESCE(SUM(sip.amount), 0) AS paid_imp_cash
      FROM sales_invoice_payments sip
      JOIN sales_invoices si ON si.id = sip.invoice_id
      WHERE si.is_outstanding_import = 1 AND LOWER(COALESCE(si.status,'')) NOT IN ('batal','dibatalkan','cancel')
        AND sip.status = 'active' AND sip.payment_method <> 'Saldo Awal'
    `);
    const [[legacyPoPaid]] = await conn.query(`
      SELECT COALESCE(SUM(LEAST(po.total, po.paid_amount)), 0) AS po_paid
      FROM purchase_orders po
      WHERE LOWER(COALESCE(po.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(po.is_outstanding_import,0)=0
    `);
    const [[legacyPoTot]] = await conn.query(`
      SELECT COALESCE(SUM(po.total), 0) AS tot, COALESCE(SUM(po.tax), 0) AS tax
      FROM purchase_orders po
      WHERE LOWER(COALESCE(po.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(po.is_outstanding_import,0)=0
    `);
    const [[legacyOpExp]] = await conn.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type='OUT' AND invoice_id IS NULL AND purchase_order_id IS NULL AND category NOT IN ('Penjualan','Pelunasan Piutang','Pembelian Stok','Penyesuaian Stok','Pelunasan Hutang','Pembelian Aset','Prive Pemilik','Pinjaman Masuk','Setoran Modal','Transfer Antar Kas/Bank') THEN amount ELSE 0 END), 0) AS exp,
        COALESCE(SUM(CASE WHEN type='IN' AND invoice_id IS NULL AND purchase_order_id IS NULL AND category NOT IN ('Penjualan','Pelunasan Piutang','Pembelian Stok','Penyesuaian Stok','Pelunasan Hutang','Pembelian Aset','Prive Pemilik','Pinjaman Masuk','Setoran Modal','Transfer Antar Kas/Bank') THEN amount ELSE 0 END), 0) AS inc
      FROM cash_transactions WHERE status IS NULL OR status = 'active'
    `);
    const unlinkedCashDelta = Number(legacyCashCheck.kas_net) - (Number(legacyPaidNonImport.paid_non_imp) + Number(legacyImpCashPaid.paid_imp_cash) - Number(legacyPoPaid.po_paid) - Number(legacyOpExp.exp) + Number(legacyOpExp.inc));
    const poCostPlusTax = Number(poCost.v) + Number(legacyPoTot.tax);
    const poHeaderDiff = Number(legacyPoTot.tot) - poCostPlusTax;
    const saldoAwalVal = Math.round((openingStockEquity + unlinkedCashDelta - poHeaderDiff - modalVal) * 100) / 100;

    await conn.query(
      "INSERT INTO settings (`key`, value) VALUES ('saldo_awal_ekuitas', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)",
      [String(saldoAwalVal)]
    );
    report.saldo_awal_ekuitas_computed = saldoAwalVal;

    await conn.query('COMMIT');

    // Capture AFTER metrics
    const [[afterCash]] = await conn.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type='IN' AND (status IS NULL OR status='active') AND COALESCE(category,'')<>'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS kas_in,
        COALESCE(SUM(CASE WHEN type='OUT' AND (status IS NULL OR status='active') AND COALESCE(category,'')<>'Penyesuaian Stok' THEN amount ELSE 0 END), 0) AS kas_out
      FROM cash_transactions
    `);
    const [[afterRec]] = await conn.query(`
      SELECT COUNT(*) AS cnt, COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount,0))), 0) AS total_piutang
      FROM sales_invoices WHERE LOWER(COALESCE(status,'')) NOT IN ('lunas','batal','cancel','dibatalkan')
    `);
    const [[afterStock]] = await conn.query(`
      SELECT COUNT(CASE WHEN stock < 0 THEN 1 END) AS neg_cnt, COALESCE(SUM(stock * cost_price), 0) AS stock_val FROM products
    `);
    report.after = {
      kas_in: Number(afterCash.kas_in),
      kas_out: Number(afterCash.kas_out),
      kas_net: Number(afterCash.kas_in) - Number(afterCash.kas_out),
      piutang_cnt: afterRec.cnt,
      piutang_total: Number(afterRec.total_piutang),
      neg_stock_cnt: afterStock.neg_cnt,
      stock_val: Number(afterStock.stock_val)
    };

    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await conn.end();
  }
}

main().catch(err => {
  console.error('Reconciliation failed:', err);
  process.exit(1);
});
