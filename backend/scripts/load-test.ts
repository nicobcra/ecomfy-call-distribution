process.env.DATABASE_URL ??=
  "postgres://ecomfy:ecomfy@localhost:5432/calls_test";

const CALLS = Number(process.env.CALLS ?? 500);
const AGENTS = Number(process.env.AGENTS ?? 200);
const CLAIMS_PER_CALL = Number(process.env.CLAIMS_PER_CALL ?? 5);

function percentile(valores: number[], p: number) {
  const ordenados = [...valores].sort((a, b) => a - b);
  return ordenados[Math.min(ordenados.length - 1, Math.floor((p / 100) * ordenados.length))];
}

function resumen(valores: number[]) {
  return {
    p50_ms: Math.round(percentile(valores, 50)),
    p95_ms: Math.round(percentile(valores, 95)),
    p99_ms: Math.round(percentile(valores, 99)),
    max_ms: Math.round(Math.max(...valores)),
  };
}

async function main() {
  const { pool } = await import("../src/db");
  const { receiveCall, claimCall } = await import("../src/engine");

  await pool.query("TRUNCATE call_events, calls, agents RESTART IDENTITY CASCADE");
  await pool.query(
    `INSERT INTO agents (name, status, campaigns, verticals)
     SELECT 'Agente ' || g, 'available', ARRAY['A'], ARRAY['auto']
     FROM generate_series(1, $1) g`,
    [AGENTS]
  );

  // Fase 1: entran CALLS llamadas al mismo tiempo
  const inicioEntrada = performance.now();
  const entradas = await Promise.all(
    Array.from({ length: CALLS }, async (_, i) => {
      const inicio = performance.now();
      const r = await receiveCall({
        provider_call_id: `LOAD-${i}`,
        from_number: "+13055550100",
        campaign: "A",
        vertical: "auto",
      });
      return { id: r.call.id as string, ms: performance.now() - inicio };
    })
  );
  const msEntrada = performance.now() - inicioEntrada;

  // Fase 2: por cada llamada, varios agentes al azar intentan reclamarla a la vez
  const inicioReclamos = performance.now();
  const reclamos = await Promise.all(
    entradas.flatMap((llamada) =>
      Array.from({ length: CLAIMS_PER_CALL }, async () => {
        const agentId = 1 + Math.floor(Math.random() * AGENTS);
        const inicio = performance.now();
        const r = await claimCall(llamada.id, agentId);
        return { won: r.won, ms: performance.now() - inicio };
      })
    )
  );
  const msReclamos = performance.now() - inicioReclamos;

  // Verificación de invariantes
  const uno = async (sql: string) => (await pool.query(sql)).rows[0].n as number;
  const asignadas = await uno("SELECT count(*)::int AS n FROM calls WHERE status = 'assigned'");
  const ocupados = await uno("SELECT count(*)::int AS n FROM agents WHERE status = 'busy'");
  const eventosGanados = await uno("SELECT count(*)::int AS n FROM call_events WHERE type = 'claim_won'");
  const agentesConDosLlamadas = await uno(
    "SELECT count(*)::int AS n FROM (SELECT agent_id FROM calls WHERE status = 'assigned' GROUP BY agent_id HAVING count(*) > 1) t"
  );
  const llamadasConDosGanadores = await uno(
    "SELECT count(*)::int AS n FROM (SELECT call_id FROM call_events WHERE type = 'claim_won' GROUP BY call_id HAVING count(*) > 1) t"
  );

  console.log(`\nLlamadas: ${CALLS} | Agentes: ${AGENTS} | Reclamos por llamada: ${CLAIMS_PER_CALL} | Pool: ${process.env.PG_POOL_MAX ?? 10}`);
  console.log("\nEntrada de llamadas (recibir + notificar):");
  console.table({
    "total (ms)": Math.round(msEntrada),
    "llamadas por segundo": Math.round((CALLS / msEntrada) * 1000),
    ...resumen(entradas.map((e) => e.ms)),
  });
  console.log("Reclamos concurrentes:");
  console.table({
    "intentos": reclamos.length,
    "ganados": reclamos.filter((r) => r.won).length,
    "total (ms)": Math.round(msReclamos),
    "intentos por segundo": Math.round((reclamos.length / msReclamos) * 1000),
    ...resumen(reclamos.map((r) => r.ms)),
  });
  console.log("Invariantes (todo debe cumplirse):");
  console.table({
    "llamadas asignadas": asignadas,
    "agentes ocupados": ocupados,
    "eventos claim_won": eventosGanados,
    "agentes con 2 llamadas (debe ser 0)": agentesConDosLlamadas,
    "llamadas con 2 ganadores (debe ser 0)": llamadasConDosGanadores,
  });

  const correcto =
    asignadas === ocupados &&
    asignadas === eventosGanados &&
    agentesConDosLlamadas === 0 &&
    llamadasConDosGanadores === 0;
  console.log(correcto ? "RESULTADO: CONSISTENTE" : "RESULTADO: INCONSISTENTE");

  await pool.end();
  process.exit(correcto ? 0 : 1);
}

main();