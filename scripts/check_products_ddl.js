const mysql = require('mysql2/promise');
async function check() {
  const conn = await mysql.createConnection(process.env.DATABASE_URL || 'mysql://root:@localhost:3306/supplierpro');
  const [rows] = await conn.query('SHOW CREATE TABLE products');
  console.log(rows[0]['Create Table']);
  await conn.end();
}
check().catch(e => console.error(e.message));

