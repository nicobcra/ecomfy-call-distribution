import { pool } from "./db";

export async function logEvent(callId: string, type: string, agentId?: number) {
  await pool.query(
    "INSERT INTO call_events (call_id, agent_id, type) VALUES ($1, $2, $3)",
    [callId, agentId ?? null, type]
  );
}

export async function findEligibleAgents(campaign: string, vertical: string) {
  const resultado = await pool.query(
    `SELECT * FROM agents
     WHERE status = 'available'
       AND $1 = ANY(campaigns)
       AND $2 = ANY(verticals)`,
    [campaign, vertical]
  );
  return resultado.rows;
}

export async function distributeCall(call: {
  id: string;
  campaign: string;
  vertical: string;
}) {
  await logEvent(call.id, "call_received");
  const agents = await findEligibleAgents(call.campaign, call.vertical);

  if (agents.length === 0) {
    const cola = await pool.query(
      "UPDATE calls SET status = 'queued' WHERE id = $1 AND status = 'received' RETURNING *",
      [call.id]
    );
    await logEvent(call.id, "call_queued");
    return { call: cola.rows[0], agents: [] };
  }

  const sonando = await pool.query(
    `UPDATE calls SET status = 'ringing', ringing_at = clock_timestamp()
     WHERE id = $1 AND status = 'received' RETURNING *`,
    [call.id]
  );
  for (const agent of agents) {
    await logEvent(call.id, "agent_notified", agent.id);
  }
  return { call: sonando.rows[0], agents };
}