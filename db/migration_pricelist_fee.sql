-- =============================================
-- Migration: Tambah kolom fee dan fee_note pada pricelist_items
-- File: db/migration_pricelist_fee.sql
-- Kompatibel: MySQL 5.7/8.0 & MariaDB (phpMyAdmin / Hostinger-safe)
-- Idempoten: aman dijalankan berkali-kali, tidak mengubah data lama
-- =============================================

-- 1. Tambah kolom fee (DECIMAL(20,4) NOT NULL DEFAULT 0) jika belum ada
SET @col_fee_exists = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'pricelist_items'
    AND COLUMN_NAME = 'fee'
);
SET @sql_fee = IF(
  @col_fee_exists = 0,
  'ALTER TABLE pricelist_items ADD COLUMN fee DECIMAL(20,4) NOT NULL DEFAULT 0 AFTER harga',
  'SELECT ''Kolom pricelist_items.fee sudah ada, dilewati'' AS info'
);
PREPARE stmt_fee FROM @sql_fee;
EXECUTE stmt_fee;
DEALLOCATE PREPARE stmt_fee;

-- 2. Tambah kolom fee_note (VARCHAR(255) NULL) jika belum ada
SET @col_fee_note_exists = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'pricelist_items'
    AND COLUMN_NAME = 'fee_note'
);
SET @sql_fee_note = IF(
  @col_fee_note_exists = 0,
  'ALTER TABLE pricelist_items ADD COLUMN fee_note VARCHAR(255) NULL AFTER fee',
  'SELECT ''Kolom pricelist_items.fee_note sudah ada, dilewati'' AS info'
);
PREPARE stmt_fee_note FROM @sql_fee_note;
EXECUTE stmt_fee_note;
DEALLOCATE PREPARE stmt_fee_note;
