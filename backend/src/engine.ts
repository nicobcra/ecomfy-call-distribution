import { EventEmitter } from "node:events";
import { pool } from "./db";

type Db = { query: (text: string, params?: any[]) => Promise<any> };

export const RING_TIMEOUT_SECONDS = Number(process.env.RING_TIMEOUT_SECONDS ?? 30);
export const QUEUE_TIMEOUT_SECONDS = Number(process.env.QUEUE_TIMEOUT_SECONDS ?? 15);

// El motor avisa lo que pasa; quien quiera (Socket.IO) escucha.
export const bus = new EventEmitter();
bus.setMaxListeners(0);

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

async function notifiedAgentIds(callId: string, db: Db = pool): Promise<number[]> {
  const r = await db.query(
    "SELECT DISTINCT agent_id FROM call_events WHERE call_id = $1 AND type = 'agent_notified'",
    [callId]
  );
  return r.rows.map((fila: { agent_id: number }) => fila.agent_id);
}

async function startRinging(call: { id: string }, agents: { id: number }[]) {
  const sonando = await pool.query(
    `UPDATE calls SET status = 'ringing', ringing_at = clock_timestamp()
     WHERE id = $1 AND status IN ('received', 'queued') RETURNING *`,
    [call.id]
  );
  if (sonando.rows.length === 0) return null;

  await pool.query(
    `INSERT INTO call_events (call_id, agent_id, type)
     SELECT $1::uuid, unnest($2::int[]), 'agent_notified'`,
    [call.id, agents.map((agent) => agent.id)]
  );
  for (const agent of agents) {
    bus.emit("agent:notify", { agentId: agent.id, call: sonando.rows[0] });
  }
  bus.emit("dashboard:refresh");
  return sonando.rows[0];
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
    bus.emit("dashboard:refresh");
    return { call: cola.rows[0], agents: [] };
  }

  const sonando = await startRinging(call, agents);
  return { call: sonando, agents };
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
    const notificados = await notifiedAgentIds(callId, client);
    await client.query("COMMIT");

    bus.emit("call:taken", {
      callId,
      winnerId: agentId,
      otherAgentIds: notificados.filter((id) => id !== agentId),
    });
    bus.emit("dashboard:refresh");
    return { won: true, call: llamada.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function completeCall(callId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(
      `UPDATE calls SET status = 'completed', ended_at = clock_timestamp()
       WHERE id = $1 AND status = 'assigned' RETURNING *`,
      [callId]
    );
    if (r.rows.length === 0) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not_assigned" };
    }
    await client.query(
      "UPDATE agents SET status = 'available' WHERE id = $1 AND status = 'busy'",
      [r.rows[0].agent_id]
    );
    await logEvent(callId, "call_completed", r.rows[0].agent_id, client);
    await client.query("COMMIT");
    bus.emit("dashboard:refresh");
    return { ok: true, call: r.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function abandonCall(callId: string) {
  const r = await pool.query(
    `UPDATE calls SET status = 'abandoned', ended_at = clock_timestamp()
     WHERE id = $1 AND status IN ('ringing', 'queued') RETURNING *`,
    [callId]
  );
  if (r.rows.length === 0) return { ok: false, reason: "not_ringing" };

  await logEvent(callId, "call_abandoned");
  bus.emit("call:cancelled", { callId, agentIds: await notifiedAgentIds(callId) });
  bus.emit("dashboard:refresh");
  return { ok: true, call: r.rows[0] };
}

export async function receiveCall(input: {
  provider_call_id: string;
  from_number: string;
  campaign: string;
  vertical: string;
}) {
  const insertada = await pool.query(
    `INSERT INTO calls (provider_call_id, from_number, campaign, vertical)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (provider_call_id) DO NOTHING
     RETURNING *`,
    [input.provider_call_id, input.from_number, input.campaign, input.vertical]
  );

  if (insertada.rows.length === 0) {
    const existente = await pool.query(
      "SELECT * FROM calls WHERE provider_call_id = $1",
      [input.provider_call_id]
    );
    return { duplicate: true, call: existente.rows[0], agents: [] as any[] };
  }

  const distribucion = await distributeCall(insertada.rows[0]);
  return {
    duplicate: false,
    call: distribucion.call,
    agents: distribucion.agents as any[],
  };
}

export async function sweep() {
  const expiradas = await pool.query(
    `UPDATE calls SET status = 'no_answer', ended_at = clock_timestamp()
     WHERE status = 'ringing'
       AND ringing_at < clock_timestamp() - ($1::int * interval '1 second')
     RETURNING id`,
    [RING_TIMEOUT_SECONDS]
  );
  for (const fila of expiradas.rows) {
    await logEvent(fila.id, "ring_timeout");
    bus.emit("call:cancelled", { callId: fila.id, agentIds: await notifiedAgentIds(fila.id) });
  }

  const cola = await pool.query(
    "SELECT * FROM calls WHERE status = 'queued' ORDER BY created_at"
  );
  for (const llamada of cola.rows) {
    const agents = await findEligibleAgents(llamada.campaign, llamada.vertical);
    if (agents.length > 0) {
      await startRinging(llamada, agents);
    } else if (
      Date.now() - new Date(llamada.created_at).getTime() >
      QUEUE_TIMEOUT_SECONDS * 1000
    ) {
      const r = await pool.query(
        `UPDATE calls SET status = 'no_agents', ended_at = clock_timestamp()
         WHERE id = $1 AND status = 'queued' RETURNING id`,
        [llamada.id]
      );
      if (r.rows.length > 0) {
        await logEvent(llamada.id, "no_agents");
        bus.emit("dashboard:refresh");
      }
    }
  }

  if (expiradas.rows.length > 0) bus.emit("dashboard:refresh");
}

export function startSweeper(intervalMs = 1000) {
  const timer = setInterval(() => {
    sweep().catch((error) => console.error("error en sweep:", error));
  }, intervalMs);
  return () => clearInterval(timer);
}