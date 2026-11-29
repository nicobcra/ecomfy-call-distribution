import { Pool } from "pg";

export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ?? "postgres://ecomfy:ecomfy@localhost:5432/calls",
});