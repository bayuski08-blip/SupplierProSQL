// Function to format Rupiah
function rp(amount) {
    if (amount === undefined || amount === null) return 'Rp 0';
    return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(amount);
}

// Function to get Auth Headers
function getAuthHeaders() {
    const token = localStorage.getItem('token');
    if (!token) return {};
    return {
        'Authorization': `Bearer ${token}`
    };
}

// Toast
function showToast(message, type = 'success') {
    const toastContainer = document.getElementById('toast-container');
    if (!toastContainer) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.style.background = type === 'error' ? '#ef4444' : (type === 'success' ? '#10b981' : '#3b82f6');
    toast.style.color = 'white';
    toast.style.padding = '1rem';
    toast.style.borderRadius = '0.5rem';
    toast.style.boxShadow = '0 4px 6px -1px rgba(0, 0, 0, 0.1)';
    toast.style.marginBottom = '0.5rem';

    let icon = 'info';
    if (type === 'success') icon = 'check-circle';
    if (type === 'error') icon = 'alert-circle';

    toast.innerHTML = `<div style="display: flex; align-items: center; gap: 0.5rem;"><i data-lucide="${icon}"></i> <span>${message}</span></div>`;
    toastContainer.appendChild(toast);

    if (typeof lucide !== 'undefined') lucide.createIcons();

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// Handle close button
function closePrintTab() {
    window.close();
    // Fallback if browser prevents script from closing window
    setTimeout(() => {
        window.location.href = 'dashboard.html';
    }, 300);
}

// Timezone-safe date formatting to DD/MM/YYYY (never instantiate Date object)
function formatDate(ds) {
    if (!ds) return '-';
    const clean = String(ds).split('T')[0].split(' ')[0];
    const p = clean.split('-');
    if (p.length < 3) return ds;
    return `${p[2]}/${p[1]}/${p[0]}`;
}

/**
 * Add N days to a YYYY-MM-DD string without Date timezone issues.
 * Returns DD/MM/YYYY string.
 */
function addDaysToDateStr(dateStr, days) {
    if (!dateStr || dateStr === '-') return '-';
    const clean = String(dateStr).split('T')[0].split(' ')[0];
    const parts = clean.split('-');
    if (parts.length < 3) return '-';
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    // Use UTC to avoid DST shift
    const ms = Date.UTC(y, m, d + days);
    const dt = new Date(ms);
    const ry = dt.getUTCFullYear();
    const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const rd = String(dt.getUTCDate()).padStart(2, '0');
    return `${rd}/${rm}/${ry}`;
}

/**
 * ── PRINT SAFE-AREA & CALIBRATION ────────────────────────────────────────
 * Membaca offset cetak dari (prioritas tinggi → rendah):
 *   1. Query string: ?ox=N&oy=N&ppl=N&ppr=N&ppt=N&ppb=N   (N dalam mm, desimal OK)
 *   2. localStorage: key "print_offset" = JSON {ox,oy,ppl,ppr,ppt,ppb}
 *   3. Settings API: keys print_offset_x, print_offset_y, print_pad_left,
 *                    print_pad_right, print_pad_top, print_pad_bottom
 *   4. Default hardcode (sesuai CSS :root vars)
 *
 * Nilai diterapkan sebagai CSS custom properties di <html> element sehingga
 * menimpa default :root tanpa mengedit CSS.
 *
 * Mode kalibrasi: ?calibrate=1 → tambahkan class is-calibrate ke <body>
 * sehingga .calibrate-box dan .calibrate-corner muncul di print preview.
 */
const PRINT_DEFAULTS = {
    ppt: 8,   // padding-top mm
    ppb: 5,   // padding-bottom mm
    ppl: 14,  // padding-left mm
    ppr: 36,  // padding-right mm (lebar konten efektif = 241.3 - 14 - 36 = 191.3mm)
    pox: 0,   // offset-x mm
    poy: 0,   // offset-y mm
};

function applyPrintVars(overrides = {}) {
    const v = Object.assign({}, PRINT_DEFAULTS, overrides);
    const root = document.documentElement;
    root.style.setProperty('--ppt', v.ppt + 'mm');
    root.style.setProperty('--ppb', v.ppb + 'mm');
    root.style.setProperty('--ppl', v.ppl + 'mm');
    root.style.setProperty('--ppr', v.ppr + 'mm');
    root.style.setProperty('--pox', v.pox + 'mm');
    root.style.setProperty('--poy', v.poy + 'mm');
    return v;
}

function loadPrintVarsFromQueryString() {
    const p = new URLSearchParams(window.location.search);
    const out = {};
    const map = { ox: 'pox', oy: 'poy', ppl: 'ppl', ppr: 'ppr', ppt: 'ppt', ppb: 'ppb' };
    for (const [qs, key] of Object.entries(map)) {
        if (p.has(qs)) {
            const n = parseFloat(p.get(qs));
            if (!isNaN(n)) out[key] = n;
        }
    }
    return out;
}

function loadPrintVarsFromLocalStorage() {
    try {
        const raw = localStorage.getItem('print_offset');
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        const out = {};
        for (const k of ['ppt', 'ppb', 'ppl', 'ppr', 'pox', 'poy']) {
            if (parsed[k] !== undefined && !isNaN(parseFloat(parsed[k]))) {
                out[k] = parseFloat(parsed[k]);
            }
        }
        return out;
    } catch (_) { return {}; }
}

async function loadPrintVarsFromSettings() {
    try {
        const res = await fetch('/api/settings', { headers: getAuthHeaders() });
        if (!res.ok) return {};
        const s = await res.json();
        const out = {};
        const map = {
            print_pad_top: 'ppt',
            print_pad_bottom: 'ppb',
            print_pad_left: 'ppl',
            print_pad_right: 'ppr',
            print_offset_x: 'pox',
            print_offset_y: 'poy',
        };
        for (const [sk, key] of Object.entries(map)) {
            if (s[sk] !== undefined && s[sk] !== '' && !isNaN(parseFloat(s[sk]))) {
                out[key] = parseFloat(s[sk]);
            }
        }
        return out;
    } catch (_) { return {}; }
}

async function initPrintVars() {
    // Priority: query > localStorage > settings API > default
    const fromQS = loadPrintVarsFromQueryString();
    const fromLS = loadPrintVarsFromLocalStorage();
    const fromAPI = await loadPrintVarsFromSettings();
    const merged = Object.assign({}, PRINT_DEFAULTS, fromAPI, fromLS, fromQS);
    applyPrintVars(merged);

    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('calibrate') === '1') {
        document.body.classList.add('is-calibrate');
    }
    return merged;
}

function addCalibrateOverlays(v) {
    const effW = (241.3 - v.ppl - v.ppr).toFixed(1);
    const effH = (138 - v.ppt - v.ppb).toFixed(1);
    // Add calibration box + corner labels to every .invoice-page
    // (injected after renderInvoice populates the container)
    document.querySelectorAll('.invoice-page').forEach((pg) => {
        const box = document.createElement('div');
        box.className = 'calibrate-box';
        const corners = [
            { cls: 'cal-tl', text: `T:${v.ppt}mm L:${v.ppl}mm` },
            { cls: 'cal-tr', text: `W:${effW}mm | R-edge:${v.ppr}mm` },
            { cls: 'cal-bl', text: `B:${v.ppb}mm H:${effH}mm ox:${v.pox} oy:${v.poy}` },
            { cls: 'cal-br', text: `R-edge:${v.ppr}mm →` },
        ];
        corners.forEach(c => {
            const el = document.createElement('span');
            el.className = `calibrate-corner ${c.cls}`;
            el.textContent = c.text;
            box.appendChild(el);
        });
        pg.appendChild(box);
    });
}

/**
 * Deterministic pagination algorithm for Epson LQ-590 continuous form (24.13 x 13.97 cm).
 * Kertas "special": 241.3mm x 139.7mm. @page margin 0 → usable = 138mm (safety 1.7mm).
 * Padding: ppt=8mm, ppb=5mm → content height = 138 - 8 - 5 = 125mm.
 *
 * Kalkulasi kapasitas baris (8.5pt font, line-height 1.3, pad 2.5pt top+bot per sel):
 *   tinggi 1 baris ≈ (8.5pt × 1.3) + 2×2.5pt = 11.05pt + 5pt = 16.05pt ≈ 5.66mm
 *
 * Komponen tetap halaman 1 multi-page (content height 125mm):
 *   - Header (logo+perusahaan+customer): ~32mm
 *   - Info row (No.invoice, tanggal, payment): ~5mm
 *   - Thead tabel: ~6mm
 *   - Footer halaman: ~4mm (absolute, termasuk dalam padding-bottom has-footer)
 *   - Bersambung row: ~4mm
 *   → Overhead p1 (multi) ≈ 32+5+6+4 = 47mm → sisa ≈ 72mm (has-footer 119mm) → ~12-13 baris
 *   → Overhead p1 (single, ada ringkasan ~22mm) ≈ 32+5+6+22 = 65mm → sisa ≈ 60mm → ~10 baris
 *
 * Halaman lanjutan (compact header ~8mm, has-footer 119mm):
 *   - Compact header: ~8mm; Thead: ~6mm; Bersambung: ~4mm
 *   → Overhead mid = 8+6+4 = 18mm → sisa = 101mm → ~17 baris; set C_MID=16 (konservatif)
 *   → Overhead last = 8+6+22 = 36mm → sisa = 83mm → ~14 baris; set C_LAST=13 (konservatif)
 *
 * - C_SINGLE: max items jika muat 1 halaman (header penuh + total + ttd)
 * - C_P1: max items halaman 1 multi-page (header penuh + bersambung)
 * - C_MID: max items halaman tengah (compact header + bersambung)
 * - C_LAST: max items halaman terakhir (compact header + total + ttd)
 */
function paginateItems(items, config = {}) {
    const C_SINGLE = config.C_SINGLE || 9;
    const C_P1 = config.C_P1 || 12;
    const C_MID = config.C_MID || 15;
    const C_LAST = config.C_LAST || 12;

    const totalItems = items.length;
    if (totalItems === 0) return [[]];
    if (totalItems <= C_SINGLE) return [items];

    let K;
    if (totalItems <= C_P1 + C_LAST) {
        K = 2;
    } else {
        K = 2 + Math.ceil((totalItems - C_P1 - C_LAST) / C_MID);
    }

    const pages = [];
    let itemIndex = 0;

    for (let p = 1; p <= K; p++) {
        if (p === K) {
            pages.push(items.slice(itemIndex));
            break;
        }

        const maxCap = (p === 1) ? C_P1 : C_MID;
        const remainingPagesAfterThis = K - p;
        const minNeededForLater = remainingPagesAfterThis * 1;
        const maxCapacityLater = (remainingPagesAfterThis - 1) * C_MID + C_LAST;
        const remainingItemsNow = totalItems - itemIndex;

        const minToTake = Math.max(1, remainingItemsNow - maxCapacityLater);
        const maxToTake = Math.min(maxCap, remainingItemsNow - minNeededForLater);
        const take = Math.max(minToTake, maxToTake);

        pages.push(items.slice(itemIndex, itemIndex + take));
        itemIndex += take;
    }

    return pages;
}

/**
 * Measured-height pagination algorithm for Epson LQ-590 continuous form.
 * Mengisi halaman non-terakhir sampai hampir penuh (sisa < 1 baris) dan
 * memastikan halaman terakhir cukup ruang untuk ringkasan (TTD + total) + footer.
 */
function paginateByMeasuredHeights(items, metrics) {
    const N = items.length;
    if (N === 0) return [[]];

    const {
        rowHeights,
        singleAvailableForRowsMm,
        p1NonLastMaxRowsMm,
        contNonLastMaxRowsMm,
        contLastMaxRowsMm,
    } = metrics;

    const totalRowMm = rowHeights.reduce((a, b) => a + b, 0);
    if (totalRowMm <= singleAvailableForRowsMm) {
        return [items];
    }

    const suffixSum = new Array(N + 1).fill(0);
    for (let i = N - 1; i >= 0; i--) {
        suffixSum[i] = suffixSum[i + 1] + rowHeights[i];
    }

    const pages = [];
    let idx = 0;
    let pageNum = 1;

    while (idx < N) {
        if (pageNum > 1 && suffixSum[idx] <= contLastMaxRowsMm) {
            pages.push(items.slice(idx));
            break;
        }

        const maxRowsMm = (pageNum === 1) ? p1NonLastMaxRowsMm : contNonLastMaxRowsMm;
        let sum = 0;
        let take = 0;

        while (idx + take < N - 1 && sum + rowHeights[idx + take] <= maxRowsMm) {
            sum += rowHeights[idx + take];
            take++;
        }

        if (take === 0) take = 1;
        pages.push(items.slice(idx, idx + take));
        idx += take;
        pageNum++;
    }

    return pages;
}

/**
 * Measure exact print-mode heights using an off-screen .print-measure-stage
 * container (matched to @media print geometry & font styles), returning
 * paginated item slices. Falls back to paginateItems() in non-DOM envs.
 */
function measureAndPaginate({ items, firstHeaderHtml, infoRowHtml, contHeaderHtml, bottomHtml, bersambungHtml, rowsHtmlList, printVars }) {
    if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
        return paginateItems(items, { C_SINGLE: 12, C_P1: 14, C_MID: 17, C_LAST: 14 });
    }

    const v = printVars || PRINT_DEFAULTS;
    const stage = document.createElement('div');
    stage.className = 'print-measure-stage';

    // Kalibrasi rasio px/mm aktual browser
    const ruler = document.createElement('div');
    ruler.style.cssText = 'position:absolute;height:100mm;width:1mm;visibility:hidden;';
    stage.appendChild(ruler);

    const probeFirstHeader = document.createElement('div');
    probeFirstHeader.innerHTML = firstHeaderHtml + infoRowHtml;
    stage.appendChild(probeFirstHeader);

    const probeContHeader = document.createElement('div');
    probeContHeader.innerHTML = contHeaderHtml;
    stage.appendChild(probeContHeader);

    const probeTable = document.createElement('table');
    probeTable.className = 'invoice-items-table';
    probeTable.innerHTML = `
        <colgroup>
            <col style="width: 5%;">
            <col style="width: 46%;">
            <col style="width: 9%;">
            <col style="width: 6%;">
            <col style="width: 15%;">
            <col style="width: 19%;">
        </colgroup>
        <thead>
            <tr>
                <th style="text-align: center;">No.</th>
                <th style="text-align: left;">Produk</th>
                <th style="text-align: center;">Satuan</th>
                <th style="text-align: center;">Qty</th>
                <th style="text-align: right;">Harga</th>
                <th style="text-align: right;">Total</th>
            </tr>
        </thead>
        <tbody>${rowsHtmlList.join('')}</tbody>
    `;
    stage.appendChild(probeTable);

    const probeBersambung = document.createElement('div');
    probeBersambung.innerHTML = bersambungHtml;
    stage.appendChild(probeBersambung);

    const probeBottom = document.createElement('div');
    probeBottom.innerHTML = bottomHtml;
    stage.appendChild(probeBottom);

    document.body.appendChild(stage);

    try {
        const pxPerMm = ruler.getBoundingClientRect().height / 100 || (96 / 25.4);
        const toMm = el => el ? (el.getBoundingClientRect().height / pxPerMm) : 0;

        const header1Mm = toMm(probeFirstHeader);
        const headerContMm = toMm(probeContHeader);
        const theadMm = toMm(probeTable.querySelector('thead'));
        const bersambungMm = toMm(probeBersambung);
        const bottomMm = toMm(probeBottom);
        const rowHeights = Array.from(probeTable.querySelectorAll('tbody tr')).map(tr => toMm(tr));

        const pageUsableMm = 138 - v.ppt - v.ppb;       // default 125mm
        const footerReserveMm = 6;                       // .invoice-page.has-footer
        const bufferMm = 2;                              // safety buffer 2mm
        const multiUsableMm = pageUsableMm - footerReserveMm - bufferMm;

        return paginateByMeasuredHeights(items, {
            rowHeights,
            singleAvailableForRowsMm: pageUsableMm - bufferMm - header1Mm - theadMm - bottomMm,
            p1NonLastMaxRowsMm: multiUsableMm - header1Mm - theadMm - bersambungMm,
            contNonLastMaxRowsMm: multiUsableMm - headerContMm - theadMm - bersambungMm,
            contLastMaxRowsMm: multiUsableMm - headerContMm - theadMm - bottomMm,
        });
    } finally {
        stage.remove();
    }
}

// Render paginated invoice into the container
function renderInvoice(data, ppnEnabled, isProforma = false, printVars = PRINT_DEFAULTS) {
    const comp = data.company || {};
    const customer = data.customer || {};
    const inv = isProforma ? (data.proforma || {}) : (data.invoice || {});
    const items = data.items || [];

    const storeName = comp.name || 'Nama Bisnis';
    const customerName = customer.name || 'Pelanggan Umum';
    const customerPhone = (customer.phone && String(customer.phone).trim() !== '') ? customer.phone : '-';
    const invoiceId = isProforma ? (inv.proforma_no || '-') : (inv.id || '-');
    const revisiSuffix = (isProforma && inv.revisi && Number(inv.revisi) > 0) ? ` (Rev. ${inv.revisi})` : '';
    const invoiceIdDisplay = `${invoiceId}${revisiSuffix}`;
    const invoiceDateStr = formatDate(isProforma ? inv.order_date : inv.date);
    const berlakuHinggaStr = formatDate(inv.berlaku_hingga);
    const paymentTypeName = inv.payment_type_name || 'Tunai';

    // Hitung jatuh tempo: tampilkan hanya jika tipe kredit (ada "hari" dalam nama)
    // Untuk invoice: ambil dari due_date yg sudah dihitung server
    // Untuk proforma: hitung dari order_date + hari kredit (kalau ada)
    let dueDateDisplay = '–';
    if (!isProforma) {
        // Invoice: due_date sudah ada di data dari server (saat Kredit)
        const rawDue = inv.due_date;
        if (rawDue && rawDue !== '-') {
            dueDateDisplay = formatDate(rawDue);
        } else {
            // Fallback: hitung dari nama payment type jika berformat "Kredit X Hari"
            const kredMatch = paymentTypeName.match(/kredit\s+(\d+)\s+hari/i);
            if (kredMatch && kredMatch[1]) {
                const rawDate = isProforma ? inv.order_date : inv.date;
                dueDateDisplay = addDaysToDateStr(String(rawDate).split('T')[0], parseInt(kredMatch[1], 10));
            }
        }
    } else {
        // Proforma: cek jika syarat pembayaran kredit
        const kredMatch = paymentTypeName.match(/kredit\s+(\d+)\s+hari/i);
        if (kredMatch && kredMatch[1]) {
            const rawDate = inv.order_date;
            dueDateDisplay = addDaysToDateStr(String(rawDate || '').split('T')[0], parseInt(kredMatch[1], 10));
        }
    }

    const container = document.getElementById('print-pages-container');
    if (!container) return;

    // ─── Bangun template bagian-bagian invoice sebelum pengukuran ───────────
    const logoHtml = comp.logo
        ? `<img src="${comp.logo}" style="max-height: 68px; max-width: 100%; display: block; margin: 0 auto;">`
        : `<div style="width:60px;height:60px;border:1.5pt solid #000;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:9pt;color:#000;margin:0 auto;text-align:center;line-height:1.2;">${(storeName.match(/\b\w/g) || []).slice(0, 2).join('').toUpperCase()}</div>`;

    const proformaBadge = isProforma ? `
        <div style="text-align:center; margin-bottom: 3pt;">
            <span style="text-align:center; font-size:11pt; font-weight:bold; letter-spacing:1px; color:#000; border:2pt solid #000; display:inline-block; padding:1pt 8pt;">PROFORMA INVOICE</span>
        </div>` : '';

    const leftBlockHtml = `
    <div class="invoice-header-left" style="flex: 0 0 55%; min-width: 0; display: flex; align-items: flex-start; gap: 8pt;">
        <div style="flex-shrink: 0; width: 68pt; display: flex; align-items: center;">
            ${logoHtml}
        </div>
        <div class="invoice-header-info" style="flex: 1; min-width: 0;">
            ${proformaBadge}
            <div style="font-size: 15pt; font-weight: bold; color: #000; line-height: 1.1; margin-bottom: 2pt; word-break: break-word;">${storeName}</div>
            <table style="border: none; border-collapse: collapse;">
                <tr>
                    <td style="font-weight: bold; padding: 0.5pt 4pt 0.5pt 0; white-space: nowrap; vertical-align: top; font-size: 8.5pt;">Alamat</td>
                    <td style="vertical-align: top; padding: 0.5pt 0; font-size: 8.5pt;">: <span>${comp.address || '-'}</span></td>
                </tr>
                <tr>
                    <td style="font-weight: bold; padding: 0.5pt 4pt 0.5pt 0; white-space: nowrap; font-size: 8.5pt;">Email</td>
                    <td style="padding: 0.5pt 0; font-size: 8.5pt;">: <span>${comp.email || '-'}</span></td>
                </tr>
                <tr>
                    <td style="font-weight: bold; padding: 0.5pt 4pt 0.5pt 0; white-space: nowrap; font-size: 8.5pt;">Tlp</td>
                    <td style="padding: 0.5pt 0; font-size: 8.5pt;">: <span>${comp.phone || '-'}</span></td>
                </tr>
            </table>
        </div>
    </div>`;

    const berlakuRowHtml = (isProforma && inv.sumber !== 'dari_invoice') ? `
        <tr>
            <td style="font-weight: bold; padding: 0.5pt 4pt 0.5pt 0; white-space: nowrap; font-size: 8.5pt;">Berlaku Hingga</td>
            <td style="padding: 0.5pt 0; font-size: 8.5pt;">: ${berlakuHinggaStr}</td>
        </tr>` : '';

    const refInvoiceRowHtml = (isProforma && inv.invoice_id) ? `
        <tr>
            <td style="font-weight: bold; padding: 0.5pt 4pt 0.5pt 0; white-space: nowrap; font-size: 8.5pt;">Ref. Invoice</td>
            <td style="padding: 0.5pt 0; font-size: 8.5pt;">: ${inv.invoice_id}</td>
        </tr>` : '';

    const rightBlockHtml = `
    <div class="invoice-header-info invoice-header-right" style="flex: 0 0 42%; max-width: 75mm; min-width: 0; padding-top: 2pt;">
        <table style="border: none; width: 100%; border-collapse: collapse; table-layout: fixed;">
            <colgroup>
                <col style="width: 28mm;">
                <col>
            </colgroup>
            <tr>
                <td style="font-weight: bold; padding: 0.5pt 3pt 0.5pt 0; vertical-align: top; font-size: 8.5pt;">Nama Customer</td>
                <td style="padding: 0.5pt 0; font-size: 8.5pt; vertical-align: top; overflow-wrap: anywhere; word-break: break-word;">: ${customerName}</td>
            </tr>
            <tr>
                <td style="font-weight: bold; padding: 0.5pt 3pt 0.5pt 0; vertical-align: top; font-size: 8.5pt;">Alamat Customer</td>
                <td style="padding: 0.5pt 0; font-size: 8.5pt; vertical-align: top; overflow-wrap: anywhere; word-break: break-word;">: ${customer.address || '-'}</td>
            </tr>
            <tr>
                <td style="font-weight: bold; padding: 0.5pt 3pt 0.5pt 0; vertical-align: top; font-size: 8.5pt;">WhatsApp / Tlp</td>
                <td style="padding: 0.5pt 0; font-size: 8.5pt; vertical-align: top; overflow-wrap: anywhere; word-break: break-word;">: ${customerPhone}</td>
            </tr>
            ${berlakuRowHtml}
            ${refInvoiceRowHtml}
        </table>
    </div>`;

    const firstHeaderHtml = `
    <div class="invoice-header-row" style="display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 3pt; border-bottom: 1.5pt solid #000; padding-bottom: 4pt;">
        ${leftBlockHtml}
        ${rightBlockHtml}
    </div>`;

    const contHeaderHtml = `
    <div class="invoice-compact-header-wrap">
        <div class="invoice-compact-strip">
            ${isProforma ? 'PROFORMA | ' : ''}${storeName} | ${invoiceId} | ${customerName} | ${invoiceDateStr}
        </div>
        <div class="invoice-continuation-note">
            Lanjutan ${invoiceId} (dari halaman sebelumnya)
        </div>
    </div>`;

    const labelStyle = 'font-weight: bold;';
    const sepStyle = 'margin-right: 14pt;';
    const infoRowHtml = `
    <div style="font-size: 8.5pt; color: #000; margin-bottom: 3pt; line-height: 1.4;">
        <span style="${labelStyle}">No. ${isProforma ? 'Proforma' : 'Invoice'}</span> : ${invoiceIdDisplay}<span style="${sepStyle}"></span>
        &nbsp;&nbsp;&nbsp;&nbsp;<span style="${labelStyle}">Tanggal</span> : ${invoiceDateStr}<span style="${sepStyle}"></span>
        &nbsp;&nbsp;&nbsp;&nbsp;<span style="${labelStyle}">${isProforma ? 'Syarat Pembayaran' : 'Payment'}</span> : ${paymentTypeName}<span style="${sepStyle}"></span>
    </div>`;

    const bersambungTemplateHtml = `
    <div class="invoice-bersambung">
        Bersambung ke halaman berikutnya &rarr;
    </div>`;

    const subtotal = parseFloat(inv.subtotal || 0);
    const diskon = parseFloat(inv.discount || 0);
    const taxAmt = ppnEnabled ? parseFloat(inv.tax || inv.ppn_amount || 0) : 0;
    const hasExtras = diskon > 0 || (ppnEnabled && taxAmt > 0);

    const subTotalRowHtml = hasExtras ? `
        <tr>
            <td style="padding: 1.5pt 0; font-weight: bold; font-size: 8.5pt;">SUB TOTAL</td>
            <td style="text-align: right; padding-left: 6pt; white-space: nowrap; font-size: 8.5pt;">${rp(subtotal).replace('Rp', '').trim()}</td>
        </tr>` : '';

    const diskonRowHtml = diskon > 0 ? `
        <tr>
            <td style="padding: 1.5pt 0; font-weight: bold; font-size: 8.5pt;">DISKON</td>
            <td style="text-align: right; padding-left: 6pt; white-space: nowrap; font-size: 8.5pt;">(${rp(diskon).replace('Rp', '').trim()})</td>
        </tr>` : '';

    const taxRowHtml = (ppnEnabled && taxAmt > 0) ? `
        <tr>
            <td style="padding: 1.5pt 0; font-weight: bold; font-size: 8.5pt;">TAX${isProforma && inv.ppn_rate ? ` (${inv.ppn_rate}%)` : ''}</td>
            <td style="text-align: right; padding-left: 6pt; white-space: nowrap; font-size: 8.5pt;">${rp(taxAmt).replace('Rp', '').trim()}</td>
        </tr>` : '';

    const grandTotalHtml = `
        <tr>
            <td style="padding: 2pt 0 1.5pt; font-weight: bold; font-size: 10pt;">GRAND TOTAL</td>
            <td style="text-align: right; font-weight: bold; font-size: 10pt; padding-left: 6pt; white-space: nowrap;">${rp(inv.total).replace('Rp', '').trim()}</td>
        </tr>`;

    const signaturesHtml = isProforma ? `
        <div class="invoice-signatures" style="display: flex; gap: 2rem; font-size: 8.5pt;">
            <div style="text-align: center;">
                <div style="margin-bottom: 10mm;">Hormat kami,</div>
                <div>(__________________)</div>
            </div>
            <div style="text-align: center;">
                <div style="margin-bottom: 10mm;">Customer,</div>
                <div>(__________________)</div>
            </div>
        </div>
    ` : `
        <div class="invoice-signatures" style="display: flex; gap: 1.5rem; font-size: 8.5pt;">
            <div style="text-align: center;">
                <div style="margin-bottom: 10mm;">Regards,</div>
                <div>(__________________)</div>
            </div>
            <div style="text-align: center;">
                <div style="margin-bottom: 10mm;">Driver,</div>
                <div>(__________________)</div>
            </div>
            <div style="text-align: center;">
                <div style="margin-bottom: 10mm;">Customer,</div>
                <div>(__________________)</div>
            </div>
        </div>
    `;

    const footerNoteHtml = isProforma ? `
        <div style="font-size: 7.5pt; font-style: italic; color: #444; text-align: center; margin-top: 3pt; border-top: 1pt dashed #aaa; padding-top: 2pt;">
            Dokumen ini bukan bukti penagihan atau pembayaran.
        </div>
    ` : '';

    const bottomTemplateHtml = `
    <div class="invoice-bottom" style="display: flex; justify-content: space-between; align-items: flex-start; color: #000; margin-top: 3mm;">
        <!-- Signatures -->
        ${signaturesHtml}

        <!-- Totals (kanan, sejajar vertikal dengan label TTD) -->
        <div class="invoice-totals" style="min-width: 0; max-width: 68mm; flex-shrink: 0; font-size: 8.5pt; align-self: flex-start; margin-top: 0;">
            <table style="width: 100%; border-collapse: collapse; border: none;">
                ${subTotalRowHtml}
                ${diskonRowHtml}
                ${taxRowHtml}
                ${grandTotalHtml}
            </table>
        </div>
    </div>
    ${footerNoteHtml}`;

    const rowsHtmlList = items.map((it, idx) => {
        const productName = it.product_name || '-';
        return `
        <tr>
            <td style="text-align: center;">${idx + 1}</td>
            <td style="text-align: left; white-space: normal; word-break: break-word; font-size: 8pt; line-height: 1.25;">${productName}</td>
            <td style="text-align: center;">${it.unit_name || '-'}</td>
            <td style="text-align: center;">${(+it.quantity % 1 === 0) ? (+it.quantity).toFixed(0) : parseFloat(it.quantity).toString()}</td>
            <td style="text-align: right;">${rp(it.price).replace('Rp', '').trim()}</td>
            <td style="text-align: right;">${rp(it.total).replace('Rp', '').trim()}</td>
        </tr>`;
    });

    // ─── Hitung pembagian halaman berdasarkan ukuran cetak sebenarnya ─────
    const pages = measureAndPaginate({
        items,
        firstHeaderHtml,
        infoRowHtml,
        contHeaderHtml,
        bottomHtml: bottomTemplateHtml,
        bersambungHtml: bersambungTemplateHtml,
        rowsHtmlList,
        printVars,
    });

    const totalPages = pages.length;
    const isSinglePage = (totalPages === 1);

    let globalItemNo = 1;
    let htmlOutput = '';

    pages.forEach((pageItems, pageIdx) => {
        const pageNum = pageIdx + 1;
        const isFirstPage = (pageNum === 1);
        const isLastPage = (pageNum === totalPages);

        const headerHtml = isFirstPage ? firstHeaderHtml : contHeaderHtml;
        const pageInfoHtml = isFirstPage ? infoRowHtml : '';

        const rowsHtml = pageItems.map(it => {
            const rowNo = globalItemNo++;
            const productName = it.product_name || '-';
            return `
            <tr>
                <td style="text-align: center;">${rowNo}</td>
                <td style="text-align: left; white-space: normal; word-break: break-word; font-size: 8pt; line-height: 1.25;">${productName}</td>
                <td style="text-align: center;">${it.unit_name || '-'}</td>
                <td style="text-align: center;">${(+it.quantity % 1 === 0) ? (+it.quantity).toFixed(0) : parseFloat(it.quantity).toString()}</td>
                <td style="text-align: right;">${rp(it.price).replace('Rp', '').trim()}</td>
                <td style="text-align: right;">${rp(it.total).replace('Rp', '').trim()}</td>
            </tr>`;
        }).join('');

        const bersambungHtml = !isLastPage ? bersambungTemplateHtml : '';
        const bottomHtml = isLastPage ? bottomTemplateHtml : '';

        // ─── 6. FOOTER HALAMAN (nomor halaman) ───────────────────────────────
        // Nomor invoice dihapus dari pojok kiri bawah (sudah ada di baris info)
        // Halaman tunggal: tidak tampilkan "Hal. 1 dari 1"
        const footerRight = isSinglePage ? '' : `Hal. ${pageNum} dari ${totalPages}`;
        const footerLeft = isSinglePage ? '' : invoiceId;
        const footerHtml = (footerLeft || footerRight) ? `
        <div class="invoice-page-footer">
            <div>${footerLeft}</div>
            <div>${footerRight}</div>
        </div>` : '';

        // ─── 7. RAKIT HALAMAN ─────────────────────────────────────────────────
        const hasFooter = !!(footerLeft || footerRight);
        htmlOutput += `
        <div class="invoice-page ${isLastPage ? 'is-last-page' : ''}${hasFooter ? ' has-footer' : ''}">
            <div class="invoice-content-wrap">
                ${headerHtml}
                ${pageInfoHtml}
                <div class="invoice-items-table-wrap">
                <table class="invoice-items-table">
                    <colgroup>
                        <col style="width: 5%;">
                        <col style="width: 46%;">
                        <col style="width: 9%;">
                        <col style="width: 6%;">
                        <col style="width: 15%;">
                        <col style="width: 19%;">
                    </colgroup>
                    <thead>
                        <tr>
                            <th style="text-align: center;">No.</th>
                            <th style="text-align: left;">Produk</th>
                            <th style="text-align: center;">Satuan</th>
                            <th style="text-align: center;">Qty</th>
                            <th style="text-align: right;">Harga</th>
                            <th style="text-align: right;">Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rowsHtml}
                    </tbody>
                </table>
                </div>
                ${bersambungHtml}
                ${bottomHtml}
            </div>
            ${footerHtml}
        </div>`;
    });

    container.innerHTML = htmlOutput;
    if (typeof lucide !== 'undefined') lucide.createIcons();
}

// Main Logic
if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', async () => {
        const token = localStorage.getItem('token');
        if (!token) {
            window.location.href = 'index.html';
            return;
        }

        if (typeof lucide !== 'undefined') lucide.createIcons();

        const urlParams = new URLSearchParams(window.location.search);
        const isProforma = urlParams.get('type') === 'proforma' || urlParams.has('pk');
        const entityId = isProforma ? (urlParams.get('pk') || urlParams.get('id')) : urlParams.get('id');

        if (!entityId) {
            showToast(isProforma ? 'PK Proforma tidak ditemukan' : 'ID Invoice tidak ditemukan', 'error');
            return;
        }

        try {
            const endpoint = isProforma
                ? `/api/proformas/${encodeURIComponent(entityId)}/print-data`
                : `/api/invoices/${encodeURIComponent(entityId)}/print-data`;
            const res = await fetch(endpoint, { headers: getAuthHeaders() });
            if (!res.ok) {
                if (res.status === 401 || res.status === 403) {
                    window.location.href = 'index.html';
                    return;
                }
                let errDetail = `Status ${res.status}`;
                try {
                    const errJson = await res.json();
                    if (errJson.error) errDetail = errJson.error;
                } catch (_) { }
                throw new Error(errDetail);
            }
            const data = await res.json();

            if (isProforma) {
                document.title = `Proforma ${data.proforma?.proforma_no || ''} - SupplierPro`;
            } else {
                document.title = `Invoice ${data.invoice?.id || ''} - SupplierPro`;
            }

            // PPN status
            let ppnEnabled = isProforma
                ? (data.proforma.ppn_enabled === true || data.proforma.ppn_enabled === 'true' || data.proforma.ppn_enabled === 1)
                : (data.invoice.ppn_enabled === true || data.invoice.ppn_enabled === 'true');
            if (!isProforma && data.invoice.ppn_enabled === undefined) {
                try {
                    const settingsRes = await fetch('/api/settings', { headers: getAuthHeaders() });
                    if (settingsRes.ok) {
                        const settingsData = await settingsRes.json();
                        ppnEnabled = settingsData.ppn_enabled !== 'false' && settingsData.ppn_enabled !== false;
                    }
                } catch (e) { }
            }

            const printVars = await initPrintVars();
            const doRender = () => {
                renderInvoice(data, ppnEnabled, isProforma, printVars);
                if (urlParams.get('calibrate') === '1') {
                    addCalibrateOverlays(printVars);
                }
            };
            doRender();

            window.addEventListener('beforeprint', doRender);
            window.addEventListener('afterprint', doRender);
        } catch (err) {
            console.error('[Print Data] Error:', err);
            const docName = isProforma ? 'proforma' : 'invoice';
            showToast(`Gagal memuat ${docName}: ${err.message}`, 'error');
            const container = document.getElementById('print-pages-container');
            if (container) {
                container.innerHTML = `<div style="text-align: center; padding: 3rem; color: #ef4444;">Gagal memuat ${docName}: ${err.message}. Silakan coba lagi.</div>`;
            }
        }
    });
}

// Export functions for unit testing in node
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { rp, formatDate, addDaysToDateStr, paginateItems, paginateByMeasuredHeights, renderInvoice };
}
