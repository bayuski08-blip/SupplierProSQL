# SPEC: Audit Detil Validitas Perhitungan Angka — SupplierPro

## Tujuan
Memastikan SEMUA angka pada 6 area berikut benar, konsisten satu sama lain, dan bisa dibuktikan secara independen:

1. Card di Dashboard
2. Card Piutang (halaman Piutang)
3. Laporan Arus Kas
4. Laporan Laba Rugi
5. Neraca
6. Laporan Penjualan

## ATURAN WAJIB (baca dulu)
- **Semua pengujian dijalankan di CLONE database, JANGAN di production.** Jika belum ada clone, buat dulu dan konfirmasi sebelum lanjut.
- **Tahap 0–5 = READ-ONLY.** Dilarang mengubah kode, skema, atau data sebelum laporan temuan saya setujui.
- **Jangan menebak nama tabel/kolom.** Verifikasi dulu nama tabel dan kolom aktual dari skema database dan kode (backend + frontend).
- Jangan asumsikan sebuah angka "benar" karena kodenya terlihat masuk akal. Buktikan dengan query SQL independen yang ditulis dari nol, lalu bandingkan dengan output aplikasi.
- Jika menemukan aturan bisnis yang ambigu, **jangan memilih sendiri**. Catat sebagai "Butuh Keputusan" lengkap dengan opsi dan dampaknya.

---

## TAHAP 0 — Inventarisasi (read-only)
Untuk setiap card/kolom/total/baris di 6 area, buat tabel inventaris:

| Area | Nama angka (label di UI) | Endpoint/file backend | Query/fungsi yang menghitung | Tabel & kolom sumber | Filter status yang dipakai | Rumus saat ini |

Catat juga:
- Role mana yang boleh melihat tiap angka (admin, finance, kasir, gudang) dan apakah angka yang tampil per role konsisten.
- Apakah total dihitung di **server (seluruh data sesuai filter)** atau di **frontend (hanya halaman yang tampil)**. Karena ada pagination 80 baris/halaman, total di card/footer TIDAK BOLEH hanya menjumlah baris di halaman aktif.
- Apakah ada angka yang di-cache / disimpan sebagai kolom turunan (mis. `sisa`, `status`, `paid_amount`) sehingga bisa tidak sinkron dengan data sumber.

## TAHAP 1 — Definisi "Sumber Kebenaran"
Tuliskan definisi tunggal untuk tiap konsep, berdasarkan aturan bisnis SupplierPro. Gunakan ini sebagai patokan audit:

**Status dokumen**
- Invoice `cancelled` → TIDAK dihitung di penjualan, piutang, laba, kas (kecuali jika ada pembayaran yang sudah masuk → harus jadi deposit/refund, cek perlakuannya).
- **Proforma** → TIDAK boleh memengaruhi angka apa pun (stok, piutang, kas, penjualan, laba).
- Invoice **hasil import outstanding** → ada di piutang, tapi cek: apakah masuk ke omset/laba/HPP periode berjalan? (biasanya tidak punya HPP snapshot). Catat perlakuan saat ini dan tandai sebagai "Butuh Keputusan" jika tidak konsisten.

**Penjualan**
- Penjualan Kotor = Σ nilai item sebelum diskon (sebelum PPN).
- Penjualan Bersih = Penjualan Kotor − Diskon − Retur Penjualan.
- Cek urutan: **PPN dihitung SETELAH diskon** (DPP = subtotal − diskon; PPN = DPP × tarif). PPN tidak boleh masuk ke omset/laba (PPN Keluaran = kewajiban).
- Fee per item: sudah termasuk di total invoice — pastikan tidak dihitung dua kali dan tidak salah masuk ke HPP/laba.

**HPP**
- HPP penjualan = Σ (qty × HPP snapshot per item invoice), BUKAN total pembelian. Metode rata-rata tertimbang.
- Retur penjualan yang kembali ke stok → HPP ikut dibalik. Retur yang rusak → tidak masuk stok (cek perlakuannya sebagai kerugian atau tidak).
- Konversi produk dan penyesuaian PO harga beli → pastikan HPP produk target terupdate dan tidak merusak snapshot invoice lama.

**Piutang**
- Sisa piutang per invoice = Total invoice − Σ pembayaran (termasuk DP dan cicilan bertahap), invoice aktif saja.
- Jatuh tempo / "Lewat JT": rule harus `jatuh_tempo < HARI INI (zona WIB)`. Invoice yang jatuh tempo hari ini belum dianggap lewat.
- Deposit pelanggan: bukan piutang; perlakuannya sebagai kewajiban (utang ke pelanggan).

**Hutang** — mirror dari piutang (PO kredit, cicilan hutang, import hutang outstanding).

**Kas**
- Kas masuk = uang benar-benar diterima (penjualan tunai/transfer, pembayaran piutang, DP, cicilan) pada **tanggal pembayaran**, bukan tanggal invoice.
- Kas keluar = uang benar-benar keluar (PO tunai/transfer, pembayaran hutang, biaya operasional lain jika ada).
- Penjualan/pembelian kredit yang belum dibayar → BUKAN arus kas.
- Cek di mana letak kas dari retur (refund tunai vs deposit).

## TAHAP 2 — Rekomputasi Independen (per area)
Untuk tiap area, tulis query SQL **read-only** (simpan di `scripts/audit/`) yang menghitung angka dari tabel sumber tanpa memakai fungsi/helper aplikasi. Bandingkan hasilnya dengan angka di UI/API pada periode yang sama. Jalankan untuk minimal: hari ini, bulan berjalan, bulan lalu, dan 1 tahun penuh.

### 2.1 Card Dashboard
Untuk setiap card (omset, jumlah invoice, piutang, hutang, nilai stok, laba, dsb. — inventarisasi dari Tahap 0):
- Rumus, filter status, dan rentang tanggal sudah sama dengan definisi Tahap 1?
- Card "periode" memakai batas tanggal yang benar (awal hari 00:00:00 s/d akhir hari 23:59:59 WIB, bukan UTC)?
- Card sama dengan halaman sumbernya (card piutang = halaman Piutang, card omset = Laporan Penjualan, nilai stok = Σ stok × HPP produk)?
- Per role: kasir tidak boleh melihat omset total; finance boleh nilai stok/HPP; tidak ada error toast untuk data yang disembunyikan.

### 2.2 Card Piutang
- Total Piutang, Jumlah Invoice, Lewat JT, dan card/summary lain: bandingkan dengan `Σ (total − dibayar)` invoice aktif.
- Kolom per baris: `Total`, `Dibayar`, `Sisa`, `Jatuh Tempo`, `Tgl Lunas` — cek `Sisa = Total − Dibayar` untuk SETIAP baris (cari selisih).
- **Dropdown "Semua Status"** (lihat screenshot terlampir): daftar opsi status harus sesuai kondisi data nyata (mis. Belum Lunas / Sebagian / Lunas / Lewat JT). Cek:
  - Definisi tiap status di backend dan konsistensi dengan badge "Lewat JT" di baris.
  - Apakah filter status mengubah angka card dan total sesuai filter, bukan hanya baris.
  - Invoice dengan jatuh tempo = hari ini (contoh INV-2026-12-00466, JT 09/12/2026) **tidak** berstatus Lewat JT; invoice JT 07/12/2026 harus Lewat JT.
  - Invoice yang sudah lunas tidak boleh tampil di status outstanding; `Tgl Lunas` terisi tepat pada tanggal pembayaran terakhir yang melunasi.
- Cek aging (jika ada): bucket tidak tumpang tindih dan Σ bucket = total piutang.
- Cek invoice dengan cicilan: total cicilan ≤ term amount, sisa tidak negatif, tidak ada pembayaran ganda.
- Cek invoice hasil edit/cancel/retur: `Sisa` ter-update benar.
- Export PDF: total di PDF = total di layar untuk pilihan yang sama.

### 2.3 Laporan Arus Kas
- Saldo awal + Σ kas masuk − Σ kas keluar = Saldo akhir, untuk setiap periode. Saldo awal periode berikutnya = saldo akhir periode sebelumnya.
- Tiap transaksi kas harus bisa ditelusuri ke dokumen sumber (pembayaran invoice, PO, pembayaran hutang, dll.). Cari: kas tanpa sumber, sumber tanpa kas (mis. pembayaran piutang yang tidak tercatat di kas).
- Cek double counting: pembayaran DP + cicilan, penjualan tunai yang tercatat sekali di POS lalu sekali lagi lewat pembayaran piutang.
- Cek edit/hapus/cancel: reversal kas dibuat dengan benar dan tidak meninggalkan yatim (orphan).
- Cek pengelompokan per metode (Tunai/Transfer) dan per kategori — Σ kategori = total.
- Cek pagination: total tidak hanya dari halaman aktif.

### 2.4 Laporan Laba Rugi
- Pendapatan (penjualan bersih) = sama dengan Laporan Penjualan untuk periode yang sama.
- HPP = Σ HPP snapshot item invoice (bukan Σ pembelian). Verifikasi dengan rekomputasi dari item invoice.
- Laba Kotor = Penjualan Bersih − HPP. Margin % = Laba Kotor ÷ Penjualan Bersih (pastikan pembagian dengan nol aman).
- Beban/biaya (jika ada): sumber dan periodenya benar.
- Laba Bersih = Laba Kotor − Beban. Pastikan PPN tidak ikut dalam pendapatan maupun biaya.
- Cek item tanpa HPP snapshot (data lama/import): berapa banyak, dampaknya ke laba, dan bagaimana ditampilkan.
- Cek retur (restock vs rusak) dan konversi produk.

### 2.5 Neraca
Cek persamaan dasar: **Total Aset = Total Kewajiban + Ekuitas** pada tanggal posisi (as-of date) manapun. Jika tidak seimbang, tentukan selisih dan penyebabnya.
- Kas/Bank = saldo akhir Arus Kas pada as-of date yang sama.
- Piutang Usaha = total piutang (sama dengan card Piutang pada as-of date yang sama).
- Persediaan = Σ (stok akhir × HPP rata-rata) = nilai stok Dashboard. Cek stok negatif, produk nonaktif, dan stock opname/retur/konversi.
- Hutang Usaha = total hutang outstanding.
- PPN Keluaran/Masukan (jika disajikan): sumbernya benar.
- Deposit pelanggan (jika ada): disajikan sebagai kewajiban.
- Ekuitas: modal + laba ditahan + laba periode berjalan; **laba periode berjalan = Laba Bersih di Laporan Laba Rugi untuk periode yang sama**. Jelaskan dari mana modal awal/saldo awal berasal bila tidak ada input eksplisit (apakah ada "plug"/angka penyeimbang? Jika ada, laporkan sebagai temuan KRITIS).
- Neraca as-of tanggal lampau harus menghasilkan angka yang sama pada dua kali pembukaan (tidak bergantung pada kondisi "hari ini").

### 2.6 Laporan Penjualan
- Per hari / per bulan / per invoice / per item invoice: Σ semua baris = baris total = card ringkasan = Laba Rugi.
- Kolom: JML Invoice, Penjualan Kotor, Diskon, Retur, Penjualan Bersih, HPP, Laba Kotor, Margin — cek tiap rumus.
- Per invoice: Harga Beli (HPP) dan Harga Jual per item; verifikasi read-only HPP rata-rata tertimbang dari riwayat stok masuk dan tandai selisih.
- Pengelompokan tanggal memakai tanggal transaksi (tanggal di invoice cetak), zona waktu WIB, tidak bergeser ke hari lain di batas tengah malam.
- Filter pelanggan (searchable) dan rentang tanggal: total mengikuti filter.
- Role: kasir hanya Tanggal, JML Invoice, Penjualan Kotor, Diskon, Retur; admin melihat penuh. Pastikan data sensitif (HPP, laba) tidak ikut terkirim di response API untuk kasir (bukan hanya disembunyikan di UI).

## TAHAP 3 — Rekonsiliasi Silang (identitas yang HARUS selalu benar)
Uji semua identitas ini untuk periode yang sama dan laporkan selisihnya (harus 0):

1. Card Piutang Dashboard = Card Piutang halaman Piutang = Σ Sisa semua invoice outstanding = Piutang di Neraca.
2. Card Hutang Dashboard = total halaman Hutang = Hutang di Neraca.
3. Omset/Penjualan Bersih Dashboard = Laporan Penjualan = Pendapatan di Laba Rugi.
4. Laba Kotor Laporan Penjualan = Laba Kotor Laba Rugi.
5. Nilai Stok Dashboard = Persediaan Neraca = Σ stok × HPP produk.
6. Kas di Neraca = Saldo akhir Arus Kas.
7. Total Aset = Total Kewajiban + Ekuitas.
8. Δ Piutang periode = Penjualan kredit − Pembayaran piutang − pembatalan/retur kredit (ujilah sebagai roll-forward).
9. Δ Kas periode = Kas masuk − Kas keluar.
10. Laba Bersih Laba Rugi = Δ Ekuitas di Neraca (di luar setoran modal/prive).

## TAHAP 4 — Edge Case & Data Integrity
Buat data uji di CLONE (jangan di production) lalu uji skenario berikut, bandingkan hasil ke-6 area sebelum dan sesudah:
- Invoice kredit → bayar sebagian → bayar lunas → edit qty → cancel.
- Cicilan bertahap + DP; hapus/edit invoice yang sudah ada pembayaran.
- Invoice lunas lalu item dihapus / qty dikurangi → masuk deposit pelanggan (cek tidak jadi piutang negatif dan masuk neraca).
- Retur penjualan (restock vs rusak), retur pembelian.
- PO kredit → bayar hutang cicilan → edit harga beli PO setelah stok terpakai → HPP & laba ter-update benar.
- Konversi produk, stock opname (selisih + dan −).
- Diskon + PPN aktif vs PPN nonaktif; fee per item.
- Invoice import outstanding (tanpa HPP, tanpa stok).
- Transaksi di tengah malam (23:30–00:30 WIB) dan di akhir bulan/tahun.
- Pembulatan: tipe kolom (DECIMAL vs FLOAT/DOUBLE), pembulatan per item vs per invoice, selisih Rp 1 antar laporan. Semua angka rupiah harus konsisten satu aturan pembulatan.
- Angka null/kosong → tidak menghasilkan `NaN`, `Infinity`, atau Rp 0 yang menyesatkan.
- Data besar (>80 baris): total tidak bergantung pada halaman.

Juga cari: query yang `JOIN` tabel item × pembayaran sehingga baris terduplikasi dan angka menggelembung, serta `SUM` yang tidak memfilter status `cancelled`.

## TAHAP 5 — LAPORAN TEMUAN (WAJIB sebelum mengubah apa pun)
Simpan sebagai `docs/audit-keuangan-<tanggal>.md` dan tampilkan ringkasannya. Format:

**A. Ringkasan eksekutif** — jumlah temuan per tingkat: KRITIS (angka salah / neraca tidak seimbang), TINGGI, SEDANG, RENDAH.

**B. Tabel temuan**

| ID | Area | Severity | Deskripsi | Bukti (query + hasil app vs hasil SQL, selisih Rp) | Akar masalah (file:baris) | Usulan perbaikan | Risiko perbaikan |

**C. Hasil rekonsiliasi Tahap 3** — tabel identitas 1–10: LULUS / GAGAL + selisih.

**D. Butuh Keputusan Bayu** — aturan bisnis ambigu beserta opsi, dampak, dan rekomendasi Antigravity.

**E. Area yang sudah terbukti benar** — supaya jelas apa yang tidak perlu disentuh.

**STOP di sini dan tunggu persetujuan.**

## TAHAP 6 — Perbaikan (HANYA setelah laporan disetujui)
- Perbaiki per temuan, mulai dari KRITIS; satu commit per kelompok temuan dengan pesan commit jelas.
- Jika ada kolom turunan yang tidak sinkron, sediakan **migrasi/skrip rekonsiliasi** yang idempotent, diuji dulu di clone, dengan backup sebelum dijalankan di production.
- Jangan mengubah angka historis yang sudah dicetak/dibayar tanpa persetujuan eksplisit; sediakan laporan "sebelum vs sesudah".
- Tambahkan **script verifikasi permanen** (`scripts/audit/verify-financial-integrity.js` atau SQL) yang menjalankan identitas Tahap 3 dan bisa dijalankan kapan saja (read-only, output LULUS/GAGAL per identitas).
- Tulis regression test untuk setiap bug yang diperbaiki.
- Jalankan ulang Tahap 2–3 di clone setelah perbaikan dan lampirkan bukti semua identitas LULUS.

## Output akhir yang diharapkan
1. `docs/audit-keuangan-<tanggal>.md` (laporan temuan)
2. `scripts/audit/` (query rekomputasi + script verifikasi)
3. Commit perbaikan (setelah disetujui)
4. Ringkasan sebelum vs sesudah per area
