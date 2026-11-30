# Spec: Re-layout Mobile View Halaman Order / Kasir

## 0. Ringkasan

Ubah **hanya tata letak (layout) halaman Order/Kasir pada mobile view**.
Tidak ada fungsi, logika, API, atau perhitungan yang boleh berubah. Desktop view harus **100% sama seperti sekarang**.

Masalah saat ini: di mobile, daftar produk sangat panjang sehingga user harus scroll jauh ke bawah untuk melihat isi keranjang dan tombol Buat Invoice.

Solusi: susun ulang urutan section dan jadikan **hanya daftar produk** sebagai area scroll internal dengan tinggi terbatas.

---

## 1. ATURAN KERAS (jangan dilanggar)

1. **Mobile only.** Semua perubahan CSS dibungkus media query mobile (gunakan breakpoint mobile yang SUDAH dipakai di project ini; cek dulu, jangan buat breakpoint baru yang bentrok). Di luar media query tersebut tidak ada satu baris pun yang berubah.
2. **Tidak ada perubahan fungsi.** Jangan ubah logika JS, endpoint backend, perhitungan subtotal/diskon/PPN/fee/harga custom, validasi, Buat Invoice, Cetak Proforma, pilih pelanggan, tipe pembayaran, tanggal order, dan lainnya.
3. **Jangan ubah ID, name, class yang dipakai JS, dan event handler.** Jangan duplikasi elemen (duplicate ID akan merusak JS). Jangan bikin dua versi DOM (satu desktop, satu mobile).
4. Preferensi pendekatan: **CSS-only** (flex/grid + `order`, dan `display: contents` bila perlu). Perubahan HTML hanya boleh minimal dan hanya jika CSS benar-benar tidak cukup. Jika harus ubah struktur HTML, pastikan desktop tetap identik secara visual dan fungsional.
5. Semua fitur yang sudah ada tetap tampil dan berfungsi di mobile: harga custom per item, Fee (Rp) dan Catatan fee per item, kontrol qty, hapus item, diskon, PPN, tipe pembayaran, tanggal order (maks 7 hari ke depan), tombol Buat Invoice, tombol Cetak Proforma.
6. Jangan tambah library baru.
7. **CATATAN PENTING — PPN mengikuti Pengaturan PPN.** Baris "PPN (11%)" di ringkasan hanya muncul jika **Pengaturan PPN diaktifkan**. Jika Pengaturan PPN tidak aktif, baris PPN **tidak ditampilkan sama sekali** dan **tidak ada perhitungan PPN** (Total = Subtotal − Diskon). Ini adalah perilaku yang sudah ada sekarang: **pertahankan persis**. Jangan hardcode baris PPN di layout mobile, jangan menampilkannya dengan nilai Rp 0 saat PPN nonaktif, dan jangan mengubah cara aplikasi membaca pengaturan PPN. Layout mobile hanya memindahkan posisi elemen yang sudah dirender oleh logika yang ada; jika baris PPN disembunyikan oleh logika yang ada, ia harus tetap tersembunyi di mobile.

---

## 2. FASE 0 — Inspeksi (READ-ONLY, sebelum mengubah apa pun)

Sebelum edit, baca dan laporkan singkat:

1. File mana yang memuat halaman Order/Kasir (kemungkinan `dashboard.html` / section penjualan, plus file CSS terkait) dan di mana CSS-nya berada.
2. Struktur DOM saat ini: elemen pembungkus panel produk dan panel keranjang, dan **di panel mana** masing-masing berada: header "Keranjang" + badge, dropdown Pelanggan, search produk, chip kategori, daftar produk, daftar item keranjang, blok subtotal/diskon/PPN/total, Pembayaran, Tanggal Order, tombol Buat Invoice, tombol Cetak Proforma.
3. Breakpoint mobile yang sudah dipakai di project dan aturan responsif yang sudah ada untuk halaman ini.
4. Elemen/ID yang dipakai JS untuk badge jumlah keranjang dan daftar produk (agar tidak rusak).
5. Bagaimana baris PPN saat ini ditampilkan/disembunyikan berdasarkan Pengaturan PPN (elemen mana, logika mana yang mengontrolnya), agar layout mobile tidak mengganggu mekanisme itu.
6. Apakah pendekatan `display: contents` + `order` bisa dipakai pada struktur DOM sekarang. Jika tidak, usulkan perubahan HTML paling minimal dan **tunggu persetujuan** sebelum menerapkan.

Verifikasi nama elemen/class/ID yang sebenarnya dari kode. **Jangan menebak nama dari spec ini.**

---

## 3. URUTAN LAYOUT MOBILE (dari atas ke bawah)

```
┌──────────────────────────────┐
│ 1. KERANJANG  (2)    3 item  │  header + badge
├──────────────────────────────┤
│ 2. PELANGGAN                 │
│    [ Adiwana Bisam Hotel  v ]│
├──────────────────────────────┤
│ 3. PRODUK                    │
│    [ Cari produk...        ] │  tetap, tidak ikut scroll
│    [Semua][Minuman][Makanan]→│  1 baris, geser horizontal
│    ┌────────────────────────┐│
│    │ Almond Powder 1 Kg     ││  <- AREA SCROLL INTERNAL
│    │ Almond Powder 500 gr   ││     (tinggi tetap)
│    │ Almond Slice 1 Kg      ││
│    └────────────────────────┘│
├──────────────────────────────┤
│ 4. ISI KERANJANG             │
│    item + qty + harga + fee  │  ikut scroll halaman
├──────────────────────────────┤
│ 5. Subtotal                  │
│    Diskon                    │
│    PPN (11%)                 │
│    ─────────────             │
│    Total                     │
│    [Pembayaran][Tgl Order]   │
│    [      Buat Invoice     ] │
│    [    Cetak Proforma     ] │
└──────────────────────────────┘
```

### 3.1 Header Keranjang
- Ikon keranjang + teks "Keranjang" + badge angka = **jumlah produk (baris) di keranjang** (pakai nilai/logika badge yang sudah ada).
- Opsional, tampil di kanan: teks kecil "N item" (total qty). **Hanya tampilan**, dibaca dari state keranjang yang sudah ada, tanpa mengubah logika keranjang. Jika butuh perubahan JS yang tidak sepele, **lewati bagian ini** dan laporkan.

### 3.2 Pelanggan
- Pindah tepat di bawah header Keranjang, full width.
- Fungsi dropdown/search pelanggan tidak berubah (termasuk auto-pilih tipe pembayaran default pelanggan).

### 3.3 Cari & pilih produk
- Satu card berisi: input cari produk, chip kategori, daftar produk.
- Input cari dan chip kategori **berada di luar area scroll** (selalu terlihat).
- Chip kategori: **1 baris**, `overflow-x: auto`, `white-space: nowrap`, scrollbar disembunyikan. Tidak boleh wrap ke baris kedua.
- Daftar produk: **tinggi tetap dan scroll vertikal internal**:
  - `height` atau `max-height` sekitar `210px`–`260px` (atau `~35vh`, pilih yang paling stabil di layar kecil), minimum kira-kira 3 produk terlihat.
  - `overflow-y: auto`, `-webkit-overflow-scrolling: touch`, `overscroll-behavior: contain` agar scroll di dalam daftar tidak memicu scroll halaman secara tidak sengaja.
- Kartu produk tetap sama fungsinya (tap = tambah ke keranjang). Boleh dirapatkan paddingnya agar lebih banyak produk terlihat.
- Opsional: teks petunjuk kecil di bawah daftar bahwa hanya daftar produk yang bisa di-scroll. Skip jika ribet.

### 3.4 Isi keranjang
- Tepat di bawah card produk. Ikut scroll halaman (bukan scroll internal).
- Tiap item ringkas: nama produk, harga satuan (tetap bisa diedit seperti sekarang), kontrol qty (−/+), subtotal baris, tombol hapus.
- Field **Fee (Rp)** dan **Catatan fee** per item tetap tampil dan berfungsi seperti sekarang (cukup dirapikan secara layout).
- State kosong ("Keranjang masih kosong") tetap ditampilkan seperti sekarang.

### 3.5 Ringkasan, pembayaran, dan tombol
- Urutan: Subtotal, Diskon, PPN (11%) **(hanya jika Pengaturan PPN aktif; jika nonaktif baris ini tidak ada dan tidak ada perhitungan PPN, lihat aturan keras no. 7)**, garis pemisah, **Total** (ukuran lebih besar), lalu **Pembayaran** dan **Tanggal Order** berdampingan 2 kolom (`grid-template-columns: minmax(0,1fr) minmax(0,1fr)`), lalu tombol **Buat Invoice** (primary, full width), lalu **Cetak Proforma** (secondary/outline, full width, di bawahnya).
- **Tidak sticky.** Semua bagian ini mengalir normal di bawah isi keranjang.
- Aturan tanggal order (maks 7 hari ke depan) dan default tipe pembayaran tidak boleh berubah.

---

## 4. Panduan teknis implementasi

- Pada mobile, jadikan container induk `display: flex; flex-direction: column` (atau grid 1 kolom) dengan jarak antar section konsisten (±10px).
- Karena Pelanggan (saat ini di panel keranjang) harus berada di atas panel produk, sedangkan Isi Keranjang dan Total harus di bawah panel produk, panel keranjang kemungkinan perlu "dibongkar" secara visual di mobile: gunakan `display: contents` pada pembungkus panel keranjang (hanya di dalam media query mobile) lalu atur urutan anak-anaknya dengan `order`. Kalau struktur nyata berbeda, sesuaikan, dengan tetap berpegang pada aturan keras di bagian 1.
- Pastikan `min-width: 0` pada flex/grid child agar tidak overflow horizontal.
- Tidak boleh ada scroll horizontal pada halaman.
- Tap target tombol minimal ±44px tingginya.
- Pastikan tampilan benar pada lebar 360px, 390px, dan 412px.
- Pastikan tidak ada "nested scroll trap": area scroll produk harus mudah dilewati (tinggi terbatas, bukan fullscreen).

---

## 5. Yang TIDAK boleh berubah (cek ulang sebelum selesai)

- Tampilan dan perilaku desktop (di atas breakpoint mobile).
- Perhitungan subtotal, diskon, PPN, fee, total.
- Kondisi tampil baris PPN: hanya muncul jika Pengaturan PPN aktif; jika nonaktif tidak ada baris dan tidak ada perhitungan PPN.
- Fungsi Buat Invoice dan Cetak Proforma.
- Harga custom per item, Fee dan Catatan fee per item.
- Pilih pelanggan dan auto-pilih tipe pembayaran default pelanggan.
- Validasi dan dialog konfirmasi yang sudah ada.
- Semua ID, class, dan event handler yang dipakai JS.

---

## 6. Checklist penerimaan (acceptance)

Mobile (≤ breakpoint mobile project):
- [ ] Urutan dari atas: Keranjang (badge), Pelanggan, Cari + chip + daftar produk, Isi keranjang, Subtotal sampai Cetak Proforma.
- [ ] Hanya daftar produk yang scroll internal; search dan chip tidak ikut scroll.
- [ ] Chip kategori satu baris, bisa digeser horizontal.
- [ ] Setelah menambah produk, user bisa langsung melihat item di keranjang tanpa scroll jauh melewati seluruh daftar produk.
- [ ] Badge Keranjang ter-update seperti sebelumnya saat produk ditambah/dihapus.
- [ ] Harga custom, Fee, dan Catatan fee per item masih bisa diisi dan hasil total tetap benar.
- [ ] Uji dengan Pengaturan PPN **aktif**: baris PPN muncul dan total benar.
- [ ] Uji dengan Pengaturan PPN **nonaktif**: baris PPN tidak muncul sama sekali, tidak ada perhitungan PPN, Total = Subtotal − Diskon.
- [ ] Pembayaran dan Tanggal Order berdampingan; Buat Invoice di atas, Cetak Proforma di bawahnya.
- [ ] Tidak ada scroll horizontal, tidak ada elemen terpotong pada 360px.
- [ ] Buat Invoice dan Cetak Proforma menghasilkan hasil yang sama seperti sebelum perubahan.

Desktop:
- [ ] Halaman Order/Kasir identik dengan sebelum perubahan (bandingkan sebelum dan sesudah).

---

## 7. Aturan testing

- Uji semua skenario di **database hasil clone / data dummy, bukan production**.
- Jangan membuat invoice atau proforma nyata di production untuk pengujian.
- Uji di viewport mobile (DevTools 360, 390, 412) dan di desktop sebagai regression check.

---

## 8. Laporan yang diminta setelah selesai

1. Daftar file yang diubah dan ringkasan perubahan tiap file.
2. Bukti bahwa perubahan hanya berada di dalam media query mobile (atau penjelasan jika ada perubahan HTML minimal beserta alasannya).
3. Hasil checklist di bagian 6 (centang satu per satu).
4. Catatan jika ada bagian dari spec ini yang tidak bisa diterapkan persis dan alternatif yang dipilih.
