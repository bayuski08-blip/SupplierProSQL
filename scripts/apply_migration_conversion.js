const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

async function applyMigration(dbName) {
  console.log(`Applying product conversion migration to database: ${dbName}...`);
  const conn = await mysql.createConnection({
    host: 'localhost',
    port: 3306,
    user: 'root',
    password: '',
    database: dbName,
    multipleStatements: true
  });

  try {
    const sqlFile = path.join(__dirname, '..', 'db', 'migration_product_conversion.sql');
    const sql = fs.readFileSync(sqlFile, 'utf8');
    await conn.query(sql);
    console.log(`Product conversion migration applied successfully to ${dbName}!`);
  } finally {
    await conn.end();
  }
}

async function main() {
  const dbs = ['supplierpro', 'supplierpro_clone'];
  for (const db of dbs) {
    try {
      await applyMigration(db);
    } catch (err) {
      console.warn(`Could not apply migration to ${db}:`, err.message);
    }
  }
}

if (require.main === module) {
  main().then(() => console.log('Done migration.')).catch(console.error);
}

module.exports = { applyMigration };

