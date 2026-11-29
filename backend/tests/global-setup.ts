import { readFileSync } from "node:fs";
import { Client } from "pg";

export default async function setup() {
  const admin = new Client({
    connectionString: "postgres://ecomfy:ecomfy@localhost:5432/postgres",
  });
  await admin.connect();
  const existe = await admin.query(
    "SELECT 1 FROM pg_database WHERE datname = 'calls_test'"
  );
  if (existe.rowCount === 0) {
    await admin.query("CREATE DATABASE calls_test");
  }
  await admin.end();

  const prueba = new Client({
    connectionString: "postgres://ecomfy:ecomfy@localhost:5432/calls_test",
  });
  await prueba.connect();
  await prueba.query(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  await prueba.end();
}