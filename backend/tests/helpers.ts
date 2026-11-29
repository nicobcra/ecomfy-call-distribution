import { pool } from "../src/db";

export async function resetDb() {
  await pool.query(
    "TRUNCATE call_events, calls, agents RESTART IDENTITY CASCADE"
  );
}

export async function createAgent(
  name: string,
  status = "available",
  campaigns = ["A"],
  verticals = ["auto"]
) {
  const r = await pool.query(
    "INSERT INTO agents (name, status, campaigns, verticals) VALUES ($1, $2, $3, $4) RETURNING *",
    [name, status, campaigns, verticals]
  );
  return r.rows[0];
}

export async function createCall(
  providerCallId: string,
  campaign = "A",
  vertical = "auto"
) {
  const r = await pool.query(
    "INSERT INTO calls (provider_call_id, from_number, campaign, vertical) VALUES ($1, '+13055550100', $2, $3) RETURNING *",
    [providerCallId, campaign, vertical]
  );
  return r.rows[0];
}