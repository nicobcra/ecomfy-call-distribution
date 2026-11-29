import { pool } from "./db";

export async function getDashboard() {
  const totales = (
    await pool.query(`
      SELECT
        count(*)::int AS incoming,
        count(*) FILTER (WHERE status IN ('received', 'queued', 'ringing'))::int AS distributing,
        count(*) FILTER (WHERE status IN ('assigned', 'completed'))::int AS assigned,
        count(*) FILTER (WHERE status = 'no_answer')::int AS no_answer,
        count(*) FILTER (WHERE status = 'no_agents')::int AS no_agents,
        count(*) FILTER (WHERE status = 'abandoned')::int AS abandoned,
        count(*) FILTER (WHERE status IN ('received', 'queued'))::int AS queued_now,
        count(*) FILTER (WHERE status = 'ringing')::int AS ringing_now,
        count(*) FILTER (WHERE status = 'assigned')::int AS in_call_now,
        round(avg((extract(epoch FROM (assigned_at - created_at)) * 1000)::double precision))::int AS avg_assignment_ms,
        round((percentile_cont(0.95) WITHIN GROUP (
          ORDER BY (extract(epoch FROM (assigned_at - created_at)) * 1000)::double precision
        )))::int AS p95_assignment_ms
      FROM calls
    `)
  ).rows[0];

  const contienda = (
    await pool.query(`
      SELECT
        count(*) FILTER (WHERE type = 'claim_won')::int AS claim_won,
        count(*) FILTER (WHERE type = 'claim_lost')::int AS claim_lost
      FROM call_events
    `)
  ).rows[0];

  const agentes = (
    await pool.query(`
      SELECT a.id, a.name, a.status, a.campaigns, a.verticals,
             COALESCE(c.received, 0) AS calls_received,
             COALESCE(c.accepted, 0) AS calls_accepted
      FROM agents a
      LEFT JOIN (
        SELECT agent_id,
               count(*) FILTER (WHERE type = 'agent_notified')::int AS received,
               count(*) FILTER (WHERE type = 'claim_won')::int AS accepted
        FROM call_events
        WHERE agent_id IS NOT NULL
        GROUP BY agent_id
      ) c ON c.agent_id = a.id
      ORDER BY a.id
    `)
  ).rows;

  const llamadas = (
    await pool.query(`
      SELECT c.id, c.provider_call_id, c.campaign, c.vertical, c.status,
             c.created_at, c.ringing_at, c.assigned_at, c.ended_at, c.provider_connect_ms,
             a.name AS agent_name,
             (extract(epoch FROM (c.assigned_at - c.created_at)) * 1000)::int AS time_to_assign_ms,
             (extract(epoch FROM (
               COALESCE(c.assigned_at, c.ended_at, clock_timestamp()) - c.ringing_at
             )) * 1000)::int AS ring_ms
      FROM calls c
      LEFT JOIN agents a ON a.id = c.agent_id
      ORDER BY c.created_at DESC
      LIMIT 50
    `)
  ).rows;

  const contar = (estado: string) =>
    agentes.filter((agente) => agente.status === estado).length;

  const intentos = contienda.claim_won + contienda.claim_lost;
  return {
    totals: {
      ...totales,
      agents_available: contar("available"),
      agents_busy: contar("busy"),
      agents_offline: contar("offline"),
      answer_rate: totales.incoming > 0 ? totales.assigned / totales.incoming : null,
      abandon_rate: totales.incoming > 0 ? totales.abandoned / totales.incoming : null,
      claim_contention: intentos > 0 ? contienda.claim_lost / intentos : null,
    },
    agents: agentes,
    calls: llamadas,
  };
}