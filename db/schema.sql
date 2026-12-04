-- =============================================
-- SupplierPro Database Schema (MySQL)
-- Updated: Proforma Invoice & Collation Harmonized
-- =============================================

-- Master Tables
CREATE TABLE IF NOT EXISTS product_categories (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS product_units (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customer_categories (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendor_categories (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_types (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Core Tables
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(255) UNIQUE NOT NULL,
  name VARCHAR(255),
  email VARCHAR(255),
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(50) DEFAULT 'kasir',
  active TINYINT(1) DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(255) PRIMARY KEY,
  sku VARCHAR(255),
  brand VARCHAR(255) DEFAULT NULL,
  name VARCHAR(255) NOT NULL,
  category_id VARCHAR(255),
  cost_price DECIMAL(20,4) DEFAULT 0,
  sell_price DECIMAL(20,4) DEFAULT 0,
  stock DECIMAL(20,4) DEFAULT 0,
  min_stock DECIMAL(20,4) DEFAULT 0,
  unit_id VARCHAR(255),
  is_active TINYINT(1) DEFAULT 1,
  INDEX idx_products_is_active (is_active),
  FOREIGN KEY (category_id) REFERENCES product_categories(id) ON DELETE SET NULL,
  FOREIGN KEY (unit_id) REFERENCES product_units(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pricelists (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kode VARCHAR(20) NOT NULL UNIQUE,
  nama VARCHAR(100) NOT NULL,
  keterangan VARCHAR(255) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pricelist_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  pricelist_id INT NOT NULL,
  product_id VARCHAR(255) NOT NULL,
  harga DECIMAL(20,4) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pricelist_product (pricelist_id, product_id),
  KEY idx_pricelist_items_product (product_id),
  CONSTRAINT fk_pli_pricelist FOREIGN KEY (pricelist_id) REFERENCES pricelists(id) ON DELETE CASCADE,
  CONSTRAINT fk_pli_product   FOREIGN KEY (product_id)   REFERENCES products(id)   ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customers (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  customer_category_id VARCHAR(255),
  pricelist_id INT DEFAULT NULL,
  tipe_pembayaran_id VARCHAR(255) DEFAULT NULL,
  phone VARCHAR(255),
  city VARCHAR(255),
  address TEXT,
  credit_lmt DECIMAL(20,4) DEFAULT 0,
  ktp VARCHAR(50) DEFAULT NULL,
  npwp VARCHAR(50) DEFAULT NULL,
  npwp_name VARCHAR(255) DEFAULT NULL,
  npwp_address TEXT DEFAULT NULL,
  nib VARCHAR(30) DEFAULT NULL,
  email VARCHAR(255) DEFAULT NULL,
  no_hp_2 VARCHAR(30) DEFAULT NULL,
  FOREIGN KEY (customer_category_id) REFERENCES customer_categories(id) ON DELETE SET NULL,
  FOREIGN KEY (pricelist_id) REFERENCES pricelists(id) ON DELETE SET NULL,
  FOREIGN KEY (tipe_pembayaran_id) REFERENCES payment_types(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendors (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  vendor_category_id VARCHAR(255),
  phone VARCHAR(255),
  city VARCHAR(255),
  address TEXT,
  id_number VARCHAR(255),
  nama_bank VARCHAR(255),
  nomor_rek VARCHAR(255),
  pemilik_rek VARCHAR(255),
  FOREIGN KEY (vendor_category_id) REFERENCES vendor_categories(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_adjustments (
  id VARCHAR(255) PRIMARY KEY,
  product_id VARCHAR(255),
  type VARCHAR(10) NOT NULL,
  quantity DECIMAL(20,4) NOT NULL,
  reason TEXT,
  adjustment_date DATE DEFAULT (CURRENT_DATE),
  user_id INT,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CHECK (type IN ('IN', 'OUT'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_invoices (
  id VARCHAR(255) PRIMARY KEY,
  date DATE,
  customer_id VARCHAR(255),
  subtotal DECIMAL(20,4) DEFAULT 0,
  discount DECIMAL(20,4) DEFAULT 0,
  tax DECIMAL(20,4) DEFAULT 0,
  total DECIMAL(20,4) DEFAULT 0,
  paid_amount DECIMAL(20,4) DEFAULT 0,
  due_date DATE DEFAULT NULL,
  paid_date DATE DEFAULT NULL,
  payment_type_id VARCHAR(255),
  status VARCHAR(255) DEFAULT 'belum',
  user_id INT,
  is_outstanding_import TINYINT(1) DEFAULT 0,
  INDEX idx_is_outstanding_import (is_outstanding_import),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  FOREIGN KEY (payment_type_id) REFERENCES payment_types(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invoice_items (
  id VARCHAR(255) PRIMARY KEY,
  invoice_id VARCHAR(255),
  product_id VARCHAR(255),
  quantity DECIMAL(20,4) NOT NULL,
  price DECIMAL(20,4) NOT NULL,
  cost_price_snapshot DECIMAL(20,4) DEFAULT 0,
  customer_fee DECIMAL(20,4) DEFAULT 0,
  fee_notes TEXT,
  FOREIGN KEY (invoice_id) REFERENCES sales_invoices(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_orders (
  id VARCHAR(255) PRIMARY KEY,
  date DATE,
  vendor_id VARCHAR(255),
  subtotal DECIMAL(20,4) DEFAULT 0,
  discount DECIMAL(20,4) DEFAULT 0,
  tax DECIMAL(20,4) DEFAULT 0,
  total DECIMAL(20,4) DEFAULT 0,
  paid_amount DECIMAL(20,4) DEFAULT 0,
  due_date DATE DEFAULT NULL,
  paid_date DATE DEFAULT NULL,
  payment_type_id VARCHAR(255),
  status VARCHAR(255) DEFAULT 'proses',
  user_id INT,
  FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE SET NULL,
  FOREIGN KEY (payment_type_id) REFERENCES payment_types(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id VARCHAR(255) PRIMARY KEY,
  purchase_order_id VARCHAR(255),
  product_id VARCHAR(255),
  quantity DECIMAL(20,4) NOT NULL,
  cost DECIMAL(20,4) NOT NULL,
  FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cash_transactions (
  id VARCHAR(255) PRIMARY KEY,
  date DATE DEFAULT (CURRENT_DATE),
  type VARCHAR(10) NOT NULL,
  category VARCHAR(255),
  description TEXT,
  amount DECIMAL(20,4) NOT NULL,
  method VARCHAR(255),
  invoice_id VARCHAR(255),
  purchase_order_id VARCHAR(255),
  payment_type_id VARCHAR(255),
  user_id INT,
  status VARCHAR(20) DEFAULT 'active',
  FOREIGN KEY (invoice_id) REFERENCES sales_invoices(id) ON DELETE SET NULL,
  FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE SET NULL,
  FOREIGN KEY (payment_type_id) REFERENCES payment_types(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CHECK (type IN ('IN', 'OUT'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invoice_counters (
  year INT NOT NULL PRIMARY KEY,
  last_number INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  `key` VARCHAR(255) PRIMARY KEY,
  value LONGTEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cash_categories (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) UNIQUE NOT NULL,
  type VARCHAR(10) DEFAULT 'BOTH',
  is_system TINYINT(1) DEFAULT 0,
  CHECK (type IN ('IN', 'OUT', 'BOTH'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_counters (
  year INT NOT NULL PRIMARY KEY,
  last_number INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_invoice_payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  payment_no VARCHAR(50) UNIQUE NOT NULL,
  invoice_id VARCHAR(255) NOT NULL,
  payment_date DATE NOT NULL,
  amount DECIMAL(20,4) NOT NULL,
  payment_method VARCHAR(50) NOT NULL,
  notes TEXT DEFAULT NULL,
  is_down_payment TINYINT(1) DEFAULT 0,
  status VARCHAR(20) DEFAULT 'active',
  void_reason TEXT DEFAULT NULL,
  void_by INT DEFAULT NULL,
  void_at DATETIME DEFAULT NULL,
  cash_transaction_id VARCHAR(255) DEFAULT NULL,
  created_by INT DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_invoice_id (invoice_id),
  INDEX idx_payment_date (payment_date),
  INDEX idx_status (status),
  FOREIGN KEY (invoice_id) REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  FOREIGN KEY (void_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (cash_transaction_id) REFERENCES cash_transactions(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================
-- Proforma Tables
-- =============================================

CREATE TABLE IF NOT EXISTS proforma_counters (
  year INT NOT NULL PRIMARY KEY,
  last_number INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS proformas (
  pk INT AUTO_INCREMENT PRIMARY KEY,
  proforma_no VARCHAR(20) NOT NULL UNIQUE,
  customer_id VARCHAR(255) DEFAULT NULL,
  order_date DATE NOT NULL,
  berlaku_hingga DATE NOT NULL,
  payment_type_id VARCHAR(255) DEFAULT NULL,
  subtotal DECIMAL(20,4) DEFAULT 0,
  discount DECIMAL(20,4) DEFAULT 0,
  ppn_rate DECIMAL(5,2) DEFAULT 0,
  ppn_amount DECIMAL(20,4) DEFAULT 0,
  ppn_enabled TINYINT(1) DEFAULT 0,
  total DECIMAL(20,4) DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'aktif',
  revisi INT NOT NULL DEFAULT 0,
  diubah_pada DATETIME NULL,
  diubah_oleh INT(11) DEFAULT NULL,
  sumber ENUM('manual','dari_invoice') NOT NULL DEFAULT 'manual',
  alasan_pembatalan TEXT DEFAULT NULL,
  user_id INT(11) DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  invoice_id VARCHAR(255) DEFAULT NULL,
  INDEX idx_proforma_customer (customer_id),
  INDEX idx_proforma_status (status),
  INDEX idx_proforma_order_date (order_date),
  INDEX idx_proforma_berlaku (berlaku_hingga),
  UNIQUE KEY uk_proforma_invoice_id (invoice_id),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  FOREIGN KEY (payment_type_id) REFERENCES payment_types(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (diubah_oleh) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (invoice_id) REFERENCES sales_invoices(id) ON DELETE SET NULL,
  CHECK (status IN ('aktif', 'dikonversi', 'dibatalkan'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS proforma_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  proforma_pk INT NOT NULL,
  product_id VARCHAR(255) DEFAULT NULL,
  product_name_snapshot VARCHAR(255) NOT NULL,
  unit_name_snapshot VARCHAR(50) DEFAULT '-',
  quantity DECIMAL(20,4) NOT NULL,
  price DECIMAL(20,4) NOT NULL,
  subtotal_item DECIMAL(20,4) NOT NULL,
  customer_fee DECIMAL(20,4) DEFAULT 0,
  fee_notes TEXT DEFAULT NULL,
  cost_price_snapshot DECIMAL(20,4) DEFAULT 0,
  FOREIGN KEY (proforma_pk) REFERENCES proformas(pk) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  INDEX idx_proforma_items_pk (proforma_pk),
  INDEX idx_proforma_items_product (product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
