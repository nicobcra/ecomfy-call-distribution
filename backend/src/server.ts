import Fastify from "fastify";
import { pool } from "./db";
import {
  abandonCall,
  claimCall,
  completeCall,
  distributeCall,
  startSweeper,
} from "./engine";

const app = Fastify();

app.get("/agents", async () => {
  const resultado = await pool.query("SELECT * FROM agents ORDER BY id");
  return resultado.rows;
});

app.post("/agents", async (request, reply) => {
  const { name, campaigns = [], verticals = [] } = request.body as {
    name?: string;
    campaigns?: string[];
    verticals?: string[];
  };

  if (!name) {
    return reply.code(400).send({ error: "name es obligatorio" });
  }

  const resultado = await pool.query(
    "INSERT INTO agents (name, campaigns, verticals) VALUES ($1, $2, $3) RETURNING *",
    [name, campaigns, verticals]
  );
  return reply.code(201).send(resultado.rows[0]);
});

app.patch("/agents/:id/status", async (request, reply) => {
  const { id } = request.params as { id: string };
  const { status } = request.body as { status?: string };

  if (status !== "available" && status !== "offline") {
    return reply.code(400).send({ error: "status debe ser available u offline" });
  }

  const resultado = await pool.query(
    "UPDATE agents SET status = $1 WHERE id = $2 RETURNING *",
    [status, id]
  );

  if (resultado.rows.length === 0) {
    return reply.code(404).send({ error: "agente no encontrado" });
  }
  return resultado.rows[0];
});

app.get("/calls", async () => {
  const resultado = await pool.query(
    "SELECT * FROM calls ORDER BY created_at DESC LIMIT 100"
  );
  return resultado.rows;
});

app.post("/calls", async (request, reply) => {
  const { provider_call_id, from_number, campaign, vertical } =
    request.body as {
      provider_call_id?: string;
      from_number?: string;
      campaign?: string;
      vertical?: string;
    };

  if (!provider_call_id || !from_number || !campaign || !vertical) {
    return reply.code(400).send({ error: "faltan datos de la llamada" });
  }

  const insertada = await pool.query(
    `INSERT INTO calls (provider_call_id, from_number, campaign, vertical)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (provider_call_id) DO NOTHING
     RETURNING *`,
    [provider_call_id, from_number, campaign, vertical]
  );

  if (insertada.rows.length === 0) {
    const existente = await pool.query(
      "SELECT * FROM calls WHERE provider_call_id = $1",
      [provider_call_id]
    );
    return reply.code(200).send({ duplicate: true, call: existente.rows[0] });
  }

  const distribucion = await distributeCall(insertada.rows[0]);
  return reply.code(201).send({
    duplicate: false,
    call: distribucion.call,
    agents: distribucion.agents,
  });
});

app.post("/calls/:id/claim", async (request, reply) => {
  const { id } = request.params as { id: string };
  const { agent_id } = request.body as { agent_id?: number };

  if (!agent_id) {
    return reply.code(400).send({ error: "agent_id es obligatorio" });
  }

  const resultado = await claimCall(id, agent_id);
  if (!resultado.won) {
    return reply.code(409).send(resultado);
  }
  return resultado;
});

app.post("/calls/:id/hangup", async (request, reply) => {
  const { id } = request.params as { id: string };

  const abandono = await abandonCall(id);
  if (abandono.ok) return { result: "abandoned", call: abandono.call };

  const fin = await completeCall(id);
  if (fin.ok) return { result: "completed", call: fin.call };

  return reply.code(409).send({ error: "la llamada ya terminó o no existe" });
});

app.listen({ port: 3000 }).then(() => {
  startSweeper();
  console.log("Servidor listo en http://localhost:3000");
});