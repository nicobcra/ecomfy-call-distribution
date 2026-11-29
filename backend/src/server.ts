import Fastify from "fastify";
import { pool } from "./db";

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

app.listen({ port: 3000 }).then(() => {
  console.log("Servidor listo en http://localhost:3000");
});