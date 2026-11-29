import { pool } from "./db";

type Db = { query: (text: string, params?: any[]) => Promise<any> };

export async function logEvent(
  callId: string,
  type: string,
  agentId?: number,
  db: Db = pool
) {
  await db.query(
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

export async function claimCall(callId: string, agentId: number) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const llamada = await client.query(
      `UPDATE calls
       SET status = 'assigned', agent_id = $2, assigned_at = clock_timestamp()
       WHERE id = $1
         AND status = 'ringing'
         AND EXISTS (
           SELECT 1 FROM call_events
           WHERE call_id = $1 AND agent_id = $2 AND type = 'agent_notified'
         )
       RETURNING *`,
      [callId, agentId]
    );
    if (llamada.rows.length === 0) {
      await client.query("ROLLBACK");
      await logEvent(callId, "claim_lost", agentId, client);
      return { won: false, reason: "already_taken" };
    }

    const agente = await client.query(
      "UPDATE agents SET status = 'busy' WHERE id = $1 AND status = 'available' RETURNING *",
      [agentId]
    );
    if (agente.rows.length === 0) {
      await client.query("ROLLBACK");
      await logEvent(callId, "claim_lost", agentId, client);
      return { won: false, reason: "agent_not_available" };
    }

    await logEvent(callId, "claim_won", agentId, client);
    await client.query("COMMIT");
    return { won: true, call: llamada.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}