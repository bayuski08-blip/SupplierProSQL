/**
 * Shared Historical Reconciliation & 10-Identity Financial Integrity Verifier
 * Used by both CLI scripts (scripts/audit/*) and Admin API routes in server.js.
 */

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function getTodayWITA() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
  } catch (_) {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().split('T')[0];
  }
}

async function getAuditReconciliationStatus(conn) {
  const [rows] = await conn.query(
    "SELECT `key`, value FROM settings WHERE `key` IN ('audit_2026_12_reconciled', 'audit_2026_12_reconciled_at', 'audit_2026_12_reconciled_by', 'audit_2026_12_reconciled_report', 'saldo_awal_ekuitas', 'modal_pemilik')"
  );
  const map = {};
  for (const r of rows || []) map[r.key] = r.value;
  let savedReport = null;
  if (map.audit_2026_12_reconciled_report) {
    try { savedReport = JSON.parse(map.audit_2026_12_reconciled_report); } catch (_) {}
  }
  return {
    alreadyReconciled: map.audit_2026_12_reconciled === 'true',
    reconciledAt: map.audit_2026_12_reconciled_at || null,
    reconciledBy: map.audit_2026_12_reconciled_by || null,
    saldoAwalEkuitas: map.saldo_awal_ekuitas !== undefined ? parseFloat(map.saldo_awal_ekuitas || 0) : null,
    modalPemilik: parseFloat(map.modal_pemilik || 0),
    savedReport
  };
}

/**
 * Inspect and optionally apply one-time historical data reconciliation (Steps A-H).
 * @param {import('mysql2/promise').Connection} conn - Dedicated MySQL connection (non-pooled for transaction safety)
 * @param {{ apply?: boolean, enforceOneTimeLock?: boolean, userId?: number, actorLabel?: string, databaseName?: string }} opts
 */
async function runHistoricalReconciliation(conn, opts = {}) {
  const {
    apply = false,
    enforceOneTimeLock = false,
    userId = 1,
    actorLabel = 'admin',
    databaseName = ''
  } = opts;

  const statusInfo = await getAuditReconciliationStatus(conn);

  // Check if stock_adjustments already has snapshot/total columns before inspecting/writing
  const [saCols] = await conn.query("SHOW COLUMNS FROM stock_adjustments LIKE 'total_value'");
  if (apply && saCols.length === 0) {
    // DDL must run BEFORE BEGIN in MySQL because ALTER TABLE causes implicit commit
    await conn.query(
      "ALTER TABLE stock_adjustments ADD COLUMN cost_price_snapshot DECIMAL(20,4) NOT NULL DEFAULT 0 AFTER quantity, ADD COLUMN total_value DECIMAL(20,4) NOT NULL DEFAULT 0 AFTER cost_price_snapshot"
    );
  }

  const report = {
    database: databaseName || 'active',
    mode: apply ? 'APPLY' : 'DRY-RUN',
    alreadyReconciled: statusInfo.alreadyReconciled,
    reconciledAt: statusInfo.reconciledAt,
    reconciledBy: statusInfo.reconciledBy,
    before: {},
    actions: [],
    after: {}
  };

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

  // Inspect pending items (read-only queries)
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
    { step: 'A_migrate_opname_from_cash', label: 'Pindahkan Stock Opname dari Kas ke Penyesuaian Stok (non-kas)', count: opnameCt.length, total_amt: opnameCt.reduce((s, r) => s + Number(r.amount), 0) },
    { step: 'B_reclassify_CT000003', label: 'Reklasifikasi CT000003 ke Pelunasan Piutang', count: ct003.length },
    { step: 'C_fix_INV_2026_09_00003_double_pay', label: 'Batalkan pembayaran ganda CT000031 pada INV-2026-09-00003', inv_count: inv003.length, ct_cancel_count: ct031.length },
    { step: 'D_delete_test_invoices', label: 'Hapus invoice uji lama (INV-TEST-18ITEMS / 35ITEMS)', ids: testInvs.map(r => r.id) },
    { step: 'E_adjust_negative_stock_to_0', label: 'Sesuaikan produk stok negatif ke 0', products: negProds.map(p => ({ id: p.id, name: p.name, stock: Number(p.stock) })) },
    { step: 'F_normalize_belum_bayar', label: 'Normalisasi status Belum Bayar ke Belum Lunas', count: belumBayar.length },
    { step: 'G_backfill_lunas_paid_date', label: 'Isi paid_date pada invoice Lunas yang kosong', count: lunasNoDate.length }
  ];

  // Compute preview/target saldo_awal_ekuitas (same formula for both dry-run preview & apply)
  const computeSaldoAwalEkuitas = async () => {
    const [[curPers]] = await conn.query('SELECT COALESCE(SUM(stock * cost_price), 0) AS v FROM products');
    const [[poCost]] = await conn.query("SELECT COALESCE(SUM(poi.quantity * poi.cost), 0) AS v FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id WHERE LOWER(COALESCE(po.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(po.is_outstanding_import,0)=0");
    const [[prCost]] = await conn.query("SELECT COALESCE(SUM(pri.quantity * pri.cost), 0) AS v FROM purchase_return_items pri JOIN purchase_returns pr ON pr.id = pri.return_id JOIN purchase_orders po ON po.id = pr.purchase_order_id WHERE LOWER(COALESCE(po.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(po.is_outstanding_import,0)=0");
    const [[salesHpp]] = await conn.query("SELECT COALESCE(SUM(ii.quantity * COALESCE(NULLIF(ii.hpp_satuan, 0), ii.cost_price_snapshot, 0)), 0) AS v FROM invoice_items ii JOIN sales_invoices si ON si.id = ii.invoice_id WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(si.is_outstanding_import,0)=0");
    const [[retKembHpp]] = await conn.query("SELECT COALESCE(SUM(CASE WHEN sri.condition_type='kembali_ke_stok' THEN sri.quantity * COALESCE(NULLIF(sri.cost_price_snapshot,0),0) ELSE 0 END), 0) AS v FROM sales_return_items sri JOIN sales_returns sr ON sr.id = sri.return_id JOIN sales_invoices si ON si.id = sr.invoice_id WHERE LOWER(COALESCE(si.status,'')) NOT IN ('batal','dibatalkan','cancel') AND COALESCE(si.is_outstanding_import,0)=0");
    let adjNetVal = 0;
    if (saCols.length > 0 || apply) {
      const [[adjNet]] = await conn.query("SELECT COALESCE(SUM(CASE WHEN sa.type='IN' THEN COALESCE(NULLIF(sa.total_value,0), sa.quantity * COALESCE(NULLIF(sa.cost_price_snapshot,0), p.cost_price, 0)) ELSE -COALESCE(NULLIF(sa.total_value,0), sa.quantity * COALESCE(NULLIF(sa.cost_price_snapshot,0), p.cost_price, 0)) END), 0) AS v FROM stock_adjustments sa LEFT JOIN products p ON p.id = sa.product_id");
      adjNetVal = Number(adjNet.v || 0);
    } else {
      const [[adjNetFallback]] = await conn.query("SELECT COALESCE(SUM(CASE WHEN sa.type='IN' THEN sa.quantity * COALESCE(p.cost_price, 0) ELSE -(sa.quantity * COALESCE(p.cost_price, 0)) END), 0) AS v FROM stock_adjustments sa LEFT JOIN products p ON p.id = sa.product_id");
      adjNetVal = Number(adjNetFallback.v || 0);
    }
    const [[modalSet]] = await conn.query("SELECT value FROM settings WHERE `key` = 'modal_pemilik'");
    const modalVal = parseFloat(modalSet?.value || 0);
    const openingStockEquity = Number(curPers.v) - Number(poCost.v) + Number(prCost.v) + Number(salesHpp.v) - Number(retKembHpp.v) - adjNetVal;

    const [[legacyCashCheck]] = await conn.query(`
      SELECT COALESCE(SUM(CASE WHEN type='IN' THEN amount ELSE -amount END), 0) AS kas_net
      FROM cash_transactions
      WHERE (status IS NULL OR status = 'active') AND COALESCE(category,'') <> 'Penyesuaian Stok'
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
    return Math.round((openingStockEquity + unlinkedCashDelta - poHeaderDiff - modalVal) * 100) / 100;
  };

  if (!apply) {
    report.saldo_awal_ekuitas_current = statusInfo.saldoAwalEkuitas;
    report.savedReport = statusInfo.savedReport;
    return report;
  }

  await conn.query('BEGIN');
  try {
    if (enforceOneTimeLock) {
      const [lockRows] = await conn.query(
        "SELECT value FROM settings WHERE `key` = 'audit_2026_12_reconciled' FOR UPDATE"
      );
      if (lockRows.length > 0 && lockRows[0].value === 'true') {
        await conn.query('ROLLBACK');
        const err = new Error('Rekonsiliasi data historis sudah pernah dijalankan dan terkunci.');
        err.status = 409;
        err.alreadyReconciled = true;
        throw err;
      }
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
    const todayWITA = getTodayWITA();
    for (const np of negProds) {
      const curStock = parseFloat(np.stock);
      const adjQty = Math.abs(curStock);
      const costPrice = parseFloat(np.cost_price || 0);
      const adjVal = Math.round(adjQty * costPrice * 100) / 100;
      const adjId = `MIG-NEG-${np.id}`;
      await conn.query(
        `INSERT INTO stock_adjustments (id, product_id, type, quantity, cost_price_snapshot, total_value, reason, adjustment_date, user_id)
         VALUES (?, ?, 'IN', ?, ?, ?, 'Rekonsiliasi audit: koreksi stok negatif ke 0', ?, ?)
         ON DUPLICATE KEY UPDATE total_value = VALUES(total_value)`,
        [adjId, np.id, adjQty, costPrice, adjVal, todayWITA, userId || 1]
      );
      await conn.query(`UPDATE products SET stock = 0 WHERE id = ?`, [np.id]);
      await conn.query(
        `INSERT INTO stock_moves (product_id, tanggal, tipe, ref_type, ref_id, ref_no, qty_masuk, qty_keluar, qty_sebelum, qty_sesudah, keterangan, created_by)
         VALUES (?, ?, 'opname', 'stock_adjustment', ?, ?, ?, 0, ?, 0, 'Rekonsiliasi audit: koreksi stok negatif ke 0', ?)`,
        [np.id, todayWITA + ' 12:00:00', adjId, adjId, adjQty, curStock, userId || 1]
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

    // H. Compute & freeze pre-system opening equity (saldo_awal_ekuitas)
    const saldoAwalVal = await computeSaldoAwalEkuitas();
    await conn.query(
      "INSERT INTO settings (`key`, value) VALUES ('saldo_awal_ekuitas', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)",
      [String(saldoAwalVal)]
    );
    report.saldo_awal_ekuitas_computed = saldoAwalVal;

    // Capture AFTER metrics before locking report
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

    const reconciledAt = `${todayWITA} ${new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Makassar', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date())} WITA`;
    report.alreadyReconciled = true;
    report.reconciledAt = reconciledAt;
    report.reconciledBy = actorLabel;

    const metaPairs = [
      ['audit_2026_12_reconciled', 'true'],
      ['audit_2026_12_reconciled_at', reconciledAt],
      ['audit_2026_12_reconciled_by', String(actorLabel)],
      ['audit_2026_12_reconciled_report', JSON.stringify(report)]
    ];
    for (const [k, v] of metaPairs) {
      await conn.query(
        'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
        [k, v]
      );
    }

    await conn.query('COMMIT');
    return report;
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch (_) {}
    throw err;
  }
}

/**
 * Permanent Read-Only 10-Identity Financial Integrity Verification.
 * Reuses server helpers directly so calculations match live API endpoints identically.
 */
async function runFinancialIntegrityVerification(dbPool, {
  computeSalesSummary,
  computeProfitLossPeriod,
  computeBalanceSheetAsOf,
  todayWITA = getTodayWITA(),
  bulan = null,
  tahun = null
}) {
  const [defYear, defMonth] = todayWITA.split('-').map(Number);
  const parsedB = parseInt(bulan, 10);
  const parsedT = parseInt(tahun, 10);
  const curMonth = parsedB >= 1 && parsedB <= 12 ? parsedB : defMonth;
  const curYear = parsedT >= 2000 && parsedT <= 2100 ? parsedT : defYear;
  const prevMonth = curMonth === 1 ? 12 : curMonth - 1;
  const prevYear = curMonth === 1 ? curYear - 1 : curYear;
  const curStart = `${curYear}-${String(curMonth).padStart(2, '0')}-01`;
  const prevStart = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;

  const qFirst = async (sql, params = []) => {
    const res = await dbPool.query(sql, params);
    return (res && res.rows && res.rows[0]) ? res.rows[0] : (Array.isArray(res) && res[0] && res[0][0] ? res[0][0] : {});
  };

  const { curEnd } = await qFirst('SELECT DATE_FORMAT(LAST_DAY(?), "%Y-%m-%d") AS curEnd', [curStart]);
  const { prevEnd } = await qFirst('SELECT DATE_FORMAT(LAST_DAY(?), "%Y-%m-%d") AS prevEnd', [prevStart]);

  // Dashboard & report metrics (reusing exact server helpers)
  const srCur = await computeSalesSummary(dbPool, { from: curStart, to: curEnd });
  const srPrev = await computeSalesSummary(dbPool, { from: prevStart, to: prevEnd });
  const lrCur = await computeProfitLossPeriod(dbPool, { start_date: curStart, end_date: curEnd });
  const lrPrev = await computeProfitLossPeriod(dbPool, { start_date: prevStart, end_date: prevEnd });
  const nerCur = await computeBalanceSheetAsOf(dbPool, { bulan: curMonth, tahun: curYear, isAdmin: true });
  const nerPrev = await computeBalanceSheetAsOf(dbPool, { bulan: prevMonth, tahun: prevYear, isAdmin: true });

  // Dashboard Piutang, Hutang, Nilai Stok
  const dashRecRow = await qFirst(
    "SELECT COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount, 0))), 0) AS v FROM sales_invoices WHERE LOWER(COALESCE(status, '')) NOT IN ('lunas', 'batal', 'cancel', 'dibatalkan')"
  );
  const dashPayRow = await qFirst(
    "SELECT COALESCE(SUM(GREATEST(0, total - paid_amount - COALESCE(return_amount, 0))), 0) AS v FROM purchase_orders WHERE LOWER(COALESCE(status, '')) NOT IN ('selesai', 'batal', 'cancel', 'dibatalkan')"
  );
  const dashStockRow = await qFirst(
    'SELECT COALESCE(SUM(stock * cost_price), 0) AS v FROM products'
  );

  // Page summary equivalents (same filters as GET /api/finance/receivables, /by-customer, /payables, /cash-flow)
  const pageRecRow = await qFirst(`
    SELECT COALESCE(SUM(CASE WHEN LOWER(COALESCE(si.status, '')) NOT IN ('lunas', 'batal', 'cancel', 'dibatalkan') THEN GREATEST(0, si.total - si.paid_amount - COALESCE(si.return_amount, 0)) ELSE 0 END), 0) AS v
    FROM sales_invoices si
    WHERE si.status NOT IN ('Batal', 'Cancel', 'Dibatalkan')
      AND LOWER(COALESCE(si.status, '')) NOT IN ('lunas', 'batal', 'cancel', 'dibatalkan')
  `);
  const byCustRow = await qFirst(`
    SELECT COALESCE(SUM(GREATEST(0, si.total - si.paid_amount - COALESCE(si.return_amount, 0))), 0) AS v
    FROM sales_invoices si
    WHERE LOWER(COALESCE(si.status, '')) NOT IN ('lunas', 'batal', 'cancel', 'dibatalkan')
      AND GREATEST(0, si.total - si.paid_amount - COALESCE(si.return_amount, 0)) > 0
  `);
  const pagePayRow = await qFirst(`
    SELECT COALESCE(SUM(GREATEST(po.total - po.paid_amount - COALESCE(po.return_amount, 0), 0)), 0) AS v
    FROM purchase_orders po
    WHERE LOWER(COALESCE(po.status, '')) NOT IN ('batal', 'cancel', 'dibatalkan')
  `);
  const cfNetRow = await qFirst(`
    SELECT COALESCE(SUM(CASE WHEN UPPER(ct.type)='IN' THEN ct.amount ELSE -ct.amount END), 0) AS v
    FROM cash_transactions ct
    WHERE COALESCE(ct.category, '') <> 'Penyesuaian Stok' AND (ct.status IS NULL OR ct.status = 'active')
  `);

  // Roll-forward SQL checks for current month
  const curCreditSales = await qFirst(`
    SELECT COALESCE(SUM(CASE WHEN payment_type_id IN ('PT-1','PT-2') THEN 0 ELSE total END), 0) AS v
    FROM sales_invoices
    WHERE date >= ? AND date <= ? AND LOWER(COALESCE(status,'')) NOT IN ('batal','cancel','dibatalkan')
      AND COALESCE(is_outstanding_import, 0) = 0
  `, [curStart, curEnd]);
  const curInvPays = await qFirst(`
    SELECT COALESCE(SUM(amount), 0) AS v FROM sales_invoice_payments
    WHERE status = 'active' AND payment_date >= ? AND payment_date <= ? AND payment_method <> 'Saldo Awal'
  `, [curStart, curEnd]);
  const curInvRets = await qFirst(`
    SELECT COALESCE(SUM(piutang_deduction), 0) AS v FROM sales_returns WHERE date >= ? AND date <= ?
  `, [curStart, curEnd]);

  const curCashMoves = await qFirst(`
    SELECT
      COALESCE(SUM(CASE WHEN type='IN' THEN amount ELSE 0 END), 0) AS kas_in,
      COALESCE(SUM(CASE WHEN type='OUT' THEN amount ELSE 0 END), 0) AS kas_out
    FROM cash_transactions
    WHERE date >= ? AND date <= ? AND (status IS NULL OR status='active') AND COALESCE(category,'') <> 'Penyesuaian Stok'
  `, [curStart, curEnd]);

  const curEquityCash = await qFirst(`
    SELECT
      COALESCE(SUM(CASE WHEN category='Setoran Modal' AND type='IN' THEN amount ELSE 0 END), 0) AS setoran,
      COALESCE(SUM(CASE WHEN category='Prive Pemilik' AND type='OUT' THEN amount ELSE 0 END), 0) AS prive
    FROM cash_transactions
    WHERE date >= ? AND date <= ? AND (status IS NULL OR status='active')
  `, [curStart, curEnd]);

  const dashRec = Number(dashRecRow.v || 0);
  const pageRec = Number(pageRecRow.v || 0);
  const byCustRec = Number(byCustRow.v || 0);
  const dashPay = Number(dashPayRow.v || 0);
  const pagePay = Number(pagePayRow.v || 0);
  const dashStock = Number(dashStockRow.v || 0);
  const cfNet = Number(cfNetRow.v || 0);

  const checks = [
    {
      id: 1,
      label: 'Card Piutang Dashboard = Card Hal. Piutang = By-Customer = Piutang Neraca',
      diff: Math.max(
        Math.abs(dashRec - pageRec),
        Math.abs(pageRec - byCustRec),
        Math.abs(dashRec - nerCur.aset.piutang_usaha)
      ),
      details: { dash: r2(dashRec), page: r2(pageRec), byCust: r2(byCustRec), neraca: r2(nerCur.aset.piutang_usaha) }
    },
    {
      id: 2,
      label: 'Card Hutang Dashboard = Total Hal. Hutang = Hutang Neraca',
      diff: Math.max(
        Math.abs(dashPay - pagePay),
        Math.abs(dashPay - nerCur.liabilitas.hutang_usaha)
      ),
      details: { dash: r2(dashPay), page: r2(pagePay), neraca: r2(nerCur.liabilitas.hutang_usaha) }
    },
    {
      id: 3,
      label: 'Omset/Penjualan Bersih Dashboard = Laporan Penjualan = Pendapatan Laba Rugi',
      diff: Math.max(
        Math.abs(srCur.penjualan_bersih - lrCur.pendapatan.bersih),
        Math.abs(srPrev.penjualan_bersih - lrPrev.pendapatan.bersih)
      ),
      details: { curSales: r2(srCur.penjualan_bersih), curLabaRugi: r2(lrCur.pendapatan.bersih), prevSales: r2(srPrev.penjualan_bersih), prevLabaRugi: r2(lrPrev.pendapatan.bersih) }
    },
    {
      id: 4,
      label: 'Laba Kotor Dashboard = Laba Kotor Laporan Penjualan = Laba Kotor Laba Rugi',
      diff: Math.max(
        Math.abs(srCur.laba_kotor - lrCur.labaKotor),
        Math.abs(srPrev.laba_kotor - lrPrev.labaKotor)
      ),
      details: { curSales: r2(srCur.laba_kotor), curLabaRugi: r2(lrCur.labaKotor), prevSales: r2(srPrev.laba_kotor), prevLabaRugi: r2(lrPrev.labaKotor) }
    },
    {
      id: 5,
      label: 'Nilai Stok Dashboard = Persediaan Neraca = Σ stok × HPP produk',
      diff: Math.abs(dashStock - nerCur.aset.persediaan),
      details: { dash: r2(dashStock), neraca: r2(nerCur.aset.persediaan) }
    },
    {
      id: 6,
      label: 'Kas di Neraca = Saldo Akhir Arus Kas = Saldo Kas SQL',
      diff: Math.abs(nerCur.aset.kas_bank - cfNet),
      details: { neraca: r2(nerCur.aset.kas_bank), arusKas: r2(cfNet) }
    },
    {
      id: 7,
      label: 'Total Aset = Total Kewajiban + Ekuitas (tanpa plug)',
      diff: Math.max(Math.abs(nerCur.selisih), Math.abs(nerPrev.selisih)),
      details: { curBalanced: nerCur.is_balanced, curSelisih: r2(nerCur.selisih), prevBalanced: nerPrev.is_balanced, prevSelisih: r2(nerPrev.selisih) }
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

  const mapped = checks.map(c => ({
    id: c.id,
    label: c.label,
    diff: r2(c.diff),
    passed: Math.round(c.diff) === 0,
    details: c.details
  }));
  const passedCount = mapped.filter(c => c.passed).length;
  const checkedAt = `${todayWITA} ${new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Makassar', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date())} WITA`;

  return {
    periodLabel: `${prevYear}-${String(prevMonth).padStart(2, '0')} -> ${curYear}-${String(curMonth).padStart(2, '0')}`,
    checkedAt,
    passedCount,
    totalCount: mapped.length,
    allPassed: passedCount === mapped.length,
    checks: mapped
  };
}

module.exports = {
  getAuditReconciliationStatus,
  runHistoricalReconciliation,
  runFinancialIntegrityVerification
};
