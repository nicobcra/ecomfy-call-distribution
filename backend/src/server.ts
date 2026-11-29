import cors from "@fastify/cors";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import { Server } from "socket.io";
import { getDashboard } from "./dashboard";
import { QUEUE_TIMEOUT_SECONDS, RING_TIMEOUT_SECONDS } from "./engine";
import { pool } from "./db";
import {
  abandonCall,
  bus,
  claimCall,
  completeCall,
  logEvent,
  receiveCall,
  startSweeper,
} from "./engine";
const app = Fastify();
app.register(cors, {
  origin: true,
  methods: ["GET", "POST", "PATCH", "OPTIONS"],
});

const io = new Server(app.server, {
  cors: { origin: true },
  pingInterval: 5000,
  pingTimeout: 5000,
});

// --- Del motor a los clientes ---
let refreshPendiente = false;
bus.on("dashboard:refresh", () => {
  if (refreshPendiente) return;
  refreshPendiente = true;
  setTimeout(() => {
    refreshPendiente = false;
    io.to("dashboard").emit("dashboard:refresh");
  }, 150);
});

bus.on("agent:notify", ({ agentId, call }) => {
  io.to(`agent:${agentId}`).emit("call:ringing", call);
});

bus.on("call:taken", ({ callId, winnerId, otherAgentIds }) => {
  io.to(`agent:${winnerId}`).emit("call:won", { callId });
  for (const id of otherAgentIds) {
    io.to(`agent:${id}`).emit("call:taken", { callId });
  }
});

bus.on("call:cancelled", ({ callId, agentIds }) => {
  for (const id of agentIds) {
    io.to(`agent:${id}`).emit("call:cancelled", { callId });
  }
});

io.on("connection", (socket) => {
  socket.on("join:dashboard", () => socket.join("dashboard"));

  socket.on("join:agent", (agentId: number) => {
    socket.data.agentId = agentId;
    socket.join(`agent:${agentId}`);
  });

  // Presencia: si el agente pierde la conexión, pasa a offline (si estaba disponible)
  socket.on("disconnect", async () => {
    const agentId = socket.data.agentId;
    if (!agentId) return;
    const quedan = await io.in(`agent:${agentId}`).fetchSockets();
    if (quedan.length > 0) return;
    const r = await pool.query(
      "UPDATE agents SET status = 'offline' WHERE id = $1 AND status = 'available' RETURNING id",
      [agentId]
    );
    if (r.rows.length > 0) bus.emit("dashboard:refresh");
  });
});

// --- Agentes ---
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
  bus.emit("dashboard:refresh");
  return reply.code(201).send(resultado.rows[0]);
});

app.patch("/agents/:id/status", async (request, reply) => {
  const { id } = request.params as { id: string };
  const { status } = request.body as { status?: string };

  if (status !== "available" && status !== "offline") {
    return reply.code(400).send({ error: "status debe ser available u offline" });
  }

  const resultado = await pool.query(
    "UPDATE agents SET status = $1 WHERE id = $2 AND status <> 'busy' RETURNING *",
    [status, id]
  );

  if (resultado.rows.length === 0) {
    const existe = await pool.query("SELECT status FROM agents WHERE id = $1", [id]);
    if (existe.rows.length === 0) {
      return reply.code(404).send({ error: "agente no encontrado" });
    }
    return reply.code(409).send({ error: "el agente está ocupado en una llamada" });
  }
  bus.emit("dashboard:refresh");
  return resultado.rows[0];
});

// Estado de un agente: sirve para recuperarse tras una reconexión
app.get("/agents/:id/state", async (request, reply) => {
  const { id } = request.params as { id: string };
  const agente = await pool.query("SELECT * FROM agents WHERE id = $1", [id]);
  if (agente.rows.length === 0) {
    return reply.code(404).send({ error: "agente no encontrado" });
  }
  const sonando = await pool.query(
    `SELECT c.* FROM calls c
     WHERE c.status = 'ringing'
       AND EXISTS (
         SELECT 1 FROM call_events e
         WHERE e.call_id = c.id AND e.agent_id = $1 AND e.type = 'agent_notified'
       )
     ORDER BY c.created_at`,
    [id]
  );
  const activa = await pool.query(
    "SELECT * FROM calls WHERE status = 'assigned' AND agent_id = $1 LIMIT 1",
    [id]
  );
  return {
    agent: agente.rows[0],
    ringing: sonando.rows,
    active: activa.rows[0] ?? null,
  };
});

// --- Llamadas ---
app.get("/calls", async () => {
  const resultado = await pool.query(
    "SELECT * FROM calls ORDER BY created_at DESC LIMIT 100"
  );
  return resultado.rows;
});

app.post("/calls", async (request, reply) => {
  const { provider_call_id, from_number, campaign, vertical, provider_connect_ms } =
    request.body as {
      provider_call_id?: string;
      from_number?: string;
      campaign?: string;
      vertical?: string;
      provider_connect_ms?: number;
    };

  if (!provider_call_id || !from_number || !campaign || !vertical) {
    return reply.code(400).send({ error: "faltan datos de la llamada" });
  }

  const resultado = await receiveCall({
    provider_call_id,
    from_number,
    campaign,
    vertical,
  });
  if (!resultado.duplicate && provider_connect_ms !== undefined) {
    await pool.query("UPDATE calls SET provider_connect_ms = $1 WHERE id = $2", [
      provider_connect_ms,
      resultado.call.id,
    ]);
  }
  return reply.code(resultado.duplicate ? 200 : 201).send(resultado);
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

app.post("/calls/:id/reject", async (request, reply) => {
  const { id } = request.params as { id: string };
  const { agent_id } = request.body as { agent_id?: number };

  if (!agent_id) {
    return reply.code(400).send({ error: "agent_id es obligatorio" });
  }
  await logEvent(id, "agent_rejected", agent_id);
  return { ok: true };
});

app.get("/calls/:id/events", async (request, reply) => {
  const { id } = request.params as { id: string };
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return reply.code(400).send({ error: "id inválido" });
  }
  const r = await pool.query(
    `SELECT e.id, e.type, e.created_at, a.name AS agent_name
     FROM call_events e
     LEFT JOIN agents a ON a.id = e.agent_id
     WHERE e.call_id = $1
     ORDER BY e.created_at, e.id`,
    [id]
  );
  return r.rows;
});

// --- Panel ---
app.get("/dashboard", async () => ({
  ...(await getDashboard()),
  config: {
    ring_timeout_s: RING_TIMEOUT_SECONDS,
    queue_timeout_s: QUEUE_TIMEOUT_SECONDS,
  },
}));

// Solo para la demostración: deja la base vacía. Deshabilitado en producción.
app.post("/demo/reset", async (_request, reply) => {
  if (process.env.NODE_ENV === "production") {
    return reply.code(403).send({ error: "no disponible en producción" });
  }
  await pool.query("TRUNCATE call_events, calls, agents RESTART IDENTITY CASCADE");
  bus.emit("dashboard:refresh");
  return { ok: true };
});

const PORT = Number(process.env.PORT ?? 3000);

// El esquema es idempotente (IF NOT EXISTS): crear las tablas al arrancar
// evita un paso manual de instalación.
async function arrancar() {
  await pool.query(readFileSync(join(__dirname, "../db/schema.sql"), "utf8"));
  await app.listen({ port: PORT, host: "0.0.0.0" });
  startSweeper();
  console.log(`Servidor listo en http://localhost:${PORT}`);
}

arrancar().catch((error) => {
  console.error("No se pudo arrancar el servidor:", error);
  process.exit(1);
});