import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db";
import {
  abandonCall,
  claimCall,
  completeCall,
  distributeCall,
  receiveCall,
  sweep,
} from "../src/engine";
import { createAgent, createCall, resetDb } from "./helpers";

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(resetDb);
afterAll(async () => {
  await pool.end();
});

describe("Escenario 5: webhooks duplicados", () => {
  it("el mismo provider_call_id enviado 10 veces a la vez se procesa una sola vez", async () => {
    await createAgent("Ana");
    await createAgent("Beto");
    const entrada = {
      provider_call_id: "TW-DUP",
      from_number: "+13055550100",
      campaign: "A",
      vertical: "auto",
    };

    const resultados = await Promise.all(
      Array.from({ length: 10 }, () => receiveCall(entrada))
    );

    expect(resultados.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(resultados.filter((r) => r.duplicate)).toHaveLength(9);

    const { rows: llamadas } = await pool.query("SELECT id FROM calls");
    expect(llamadas).toHaveLength(1);

    const { rows: eventos } = await pool.query("SELECT type FROM call_events");
    expect(eventos.filter((e) => e.type === "call_received")).toHaveLength(1);
    expect(eventos.filter((e) => e.type === "agent_notified")).toHaveLength(2);
  });
});

describe("Escenario 6: ningún agente disponible", () => {
  it("la llamada espera en cola y pasa a no_agents al vencer la espera", async () => {
    await createAgent("Ana", "busy");
    const llamada = await createCall("TW-Q1");
    const { call } = await distributeCall(llamada);
    expect(call.status).toBe("queued");

    await esperar(1300);
    await sweep();

    const { rows } = await pool.query("SELECT status FROM calls WHERE id = $1", [llamada.id]);
    expect(rows[0].status).toBe("no_agents");
  });

  it("si un agente se libera durante la espera, la llamada empieza a sonar", async () => {
    const ana = await createAgent("Ana", "busy");
    const llamada = await createCall("TW-Q2");
    await distributeCall(llamada);

    await pool.query("UPDATE agents SET status = 'available' WHERE id = $1", [ana.id]);
    await sweep();

    const { rows } = await pool.query("SELECT status FROM calls WHERE id = $1", [llamada.id]);
    expect(rows[0].status).toBe("ringing");
    const resultado = await claimCall(llamada.id, ana.id);
    expect(resultado.won).toBe(true);
  });
});

describe("Escenario 3: desconexión de un agente", () => {
  it("un agente que se desconecta antes de aceptar no puede reclamar y otro sí", async () => {
    const ana = await createAgent("Ana");
    const beto = await createAgent("Beto");
    const llamada = await createCall("TW-D1");
    await distributeCall(llamada);

    await pool.query("UPDATE agents SET status = 'offline' WHERE id = $1", [ana.id]);

    const tarde = await claimCall(llamada.id, ana.id);
    expect(tarde.won).toBe(false);

    const { rows } = await pool.query("SELECT status FROM calls WHERE id = $1", [llamada.id]);
    expect(rows[0].status).toBe("ringing");

    const ok = await claimCall(llamada.id, beto.id);
    expect(ok.won).toBe(true);
  });

  it("si nadie contesta, la llamada vence a no_answer y los agentes siguen disponibles", async () => {
    const ana = await createAgent("Ana");
    const llamada = await createCall("TW-D2");
    await distributeCall(llamada);

    await esperar(1300);
    await sweep();

    const { rows } = await pool.query("SELECT status FROM calls WHERE id = $1", [llamada.id]);
    expect(rows[0].status).toBe("no_answer");
    const { rows: agentes } = await pool.query("SELECT status FROM agents WHERE id = $1", [ana.id]);
    expect(agentes[0].status).toBe("available");

    const tarde = await claimCall(llamada.id, ana.id);
    expect(tarde.won).toBe(false);
  });

  it("si el agente se desconecta justo después de aceptar, la asignación se mantiene", async () => {
    const ana = await createAgent("Ana");
    const llamada = await createCall("TW-D3");
    await distributeCall(llamada);

    const resultado = await claimCall(llamada.id, ana.id);
    expect(resultado.won).toBe(true);

    await pool.query("UPDATE agents SET status = 'offline' WHERE id = $1", [ana.id]);

    const { rows } = await pool.query(
      "SELECT status, agent_id FROM calls WHERE id = $1",
      [llamada.id]
    );
    expect(rows[0].status).toBe("assigned");
    expect(rows[0].agent_id).toBe(ana.id);

    const fin = await completeCall(llamada.id);
    expect(fin.ok).toBe(true);
    const { rows: agentes } = await pool.query("SELECT status FROM agents WHERE id = $1", [ana.id]);
    expect(agentes[0].status).toBe("offline");
  });
});

describe("Consistencia", () => {
  it("el prospecto cuelga mientras 10 agentes aceptan: el resultado es siempre coherente (30 rondas)", async () => {
    for (let ronda = 0; ronda < 30; ronda++) {
      await resetDb();
      const agentes = [];
      for (let i = 0; i < 10; i++) {
        agentes.push(await createAgent(`Agente ${i}`));
      }
      const llamada = await createCall(`TW-H${ronda}`);
      await distributeCall(llamada);

      const [abandono, ...reclamos] = await Promise.all([
        abandonCall(llamada.id),
        ...agentes.map((agente) => claimCall(llamada.id, agente.id)),
      ]);

      const ganadores = reclamos.filter((r) => r.won);
      const { rows } = await pool.query("SELECT status FROM calls WHERE id = $1", [llamada.id]);
      const { rows: ocupados } = await pool.query("SELECT id FROM agents WHERE status = 'busy'");

      if (abandono.ok) {
        expect(rows[0].status).toBe("abandoned");
        expect(ganadores).toHaveLength(0);
        expect(ocupados).toHaveLength(0);
      } else {
        expect(rows[0].status).toBe("assigned");
        expect(ganadores).toHaveLength(1);
        expect(ocupados).toHaveLength(1);
      }
    }
  }, 60000);

  it("un agente no puede ganar dos llamadas a la vez", async () => {
    const ana = await createAgent("Ana");
    const l1 = await createCall("TW-M1");
    const l2 = await createCall("TW-M2");
    await distributeCall(l1);
    await distributeCall(l2);

    const resultados = await Promise.all([
      claimCall(l1.id, ana.id),
      claimCall(l2.id, ana.id),
    ]);

    expect(resultados.filter((r) => r.won)).toHaveLength(1);
    const { rows } = await pool.query("SELECT id FROM calls WHERE status = 'assigned'");
    expect(rows).toHaveLength(1);
  });

  it("un agente que no fue notificado no puede reclamar", async () => {
    const ana = await createAgent("Ana");
    const intruso = await createAgent("Intruso", "available", ["B"], ["vida"]);
    const llamada = await createCall("TW-N1");
    await distributeCall(llamada);

    const resultado = await claimCall(llamada.id, intruso.id);
    expect(resultado.won).toBe(false);

    const { rows } = await pool.query("SELECT status FROM calls WHERE id = $1", [llamada.id]);
    expect(rows[0].status).toBe("ringing");
    expect((await claimCall(llamada.id, ana.id)).won).toBe(true);
  });
});