import { pool } from "./db";

async function main() {
  const resultado = await pool.query("SELECT * FROM agents");
  console.log(resultado.rows);
  await pool.end();
}

main();