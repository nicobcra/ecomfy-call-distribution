import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../src/db";
import { claimCall, distributeCall } from "../src/engine";
import { createAgent, createCall, resetDb } from "./helpers";

afterAll(async () => {
  await pool.end();
});

describe("Escenario 1: varios agentes aceptan a la vez", () => {
  it("solo uno gana aunque 20 reclamen al mismo tiempo (30 rondas)", async () => {
    for (let ronda = 0; ronda < 30; ronda++) {
      await resetDb();

      const agentes = [];
      for (let i = 0; i < 20; i++) {
        agentes.push(await createAgent(`Agente ${i}`));
      }
      const llamada = await createCall(`TW-${ronda}`);
      await distributeCall(llamada);

      const resultados = await Promise.all(
        agentes.map((agente) => claimCall(llamada.id, agente.id))
      );

      const idsGanadores = agentes
        .filter((_, i) => resultados[i].won)
        .map((agente) => agente.id);
      expect(idsGanadores).toHaveLength(1);

      const { rows: llamadas } = await pool.query(
        "SELECT status, agent_id FROM calls WHERE id = $1",
        [llamada.id]
      );
      expect(llamadas[0].status).toBe("assigned");
      expect(llamadas[0].agent_id).toBe(idsGanadores[0]);

      const { rows: ocupados } = await pool.query(
        "SELECT id FROM agents WHERE status = 'busy'"
      );
      expect(ocupados).toHaveLength(1);
      expect(ocupados[0].id).toBe(idsGanadores[0]);

      const { rows: eventos } = await pool.query(
        "SELECT type FROM call_events WHERE call_id = $1 AND type LIKE 'claim_%'",
        [llamada.id]
      );
      expect(eventos.filter((e) => e.type === "claim_won")).toHaveLength(1);
      expect(eventos.filter((e) => e.type === "claim_lost")).toHaveLength(19);
    }
  }, 60000);
});