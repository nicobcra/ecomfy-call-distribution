import { useCallback, useEffect, useState } from "react";
import { io } from "socket.io-client";
import { API, api } from "./api";
import { Badge, useNow } from "./ui";

export function AgentConsole({ agentId, onClose }: { agentId: number; onClose: () => void }) {
  const [agent, setAgent] = useState<any>(null);
  const [sonando, setSonando] = useState<any[]>([]);
  const [activa, setActiva] = useState<any>(null);
  const [aviso, setAviso] = useState("");
  const [conectado, setConectado] = useState(false);
  const ahora = useNow();

  const cargar = useCallback(async () => {
    const r = await api(`/agents/${agentId}/state`);
    if (r.status === 200) {
      setAgent(r.data.agent);
      setSonando(r.data.ringing);
      setActiva(r.data.active);
    }
  }, [agentId]);

  useEffect(() => {
    cargar();
    const socket = io(API);
    socket.on("connect", () => {
      setConectado(true);
      socket.emit("join:agent", agentId);
      // Abrir la consola equivale a iniciar sesión: el agente queda disponible.
      api(`/agents/${agentId}/status`, { method: "PATCH", body: { status: "available" } }).then(cargar);
    });
    socket.on("disconnect", () => setConectado(false));
    socket.on("call:ringing", (call) =>
      setSonando((l) => (l.some((c) => c.id === call.id) ? l : [...l, call]))
    );
    socket.on("call:taken", ({ callId }) => {
      setSonando((l) => l.filter((c) => c.id !== callId));
      setAviso("La llamada fue tomada por otro agente.");
    });
    socket.on("call:cancelled", ({ callId }) => {
      setSonando((l) => l.filter((c) => c.id !== callId));
      setAviso("La llamada terminó antes de ser contestada.");
    });
    socket.on("call:won", () => cargar());
    const timer = setInterval(cargar, 4000);
    return () => {
      clearInterval(timer);
      socket.disconnect();
    };
  }, [agentId, cargar]);

  const aceptar = async (callId: string) => {
    const r = await api(`/calls/${callId}/claim`, { method: "POST", body: { agent_id: agentId } });
    setSonando((l) => l.filter((c) => c.id !== callId));
    setAviso(r.status === 200 ? "Llamada asignada a usted." : "La llamada ya fue tomada.");
    cargar();
  };

  const rechazar = async (callId: string) => {
    await api(`/calls/${callId}/reject`, { method: "POST", body: { agent_id: agentId } });
    setSonando((l) => l.filter((c) => c.id !== callId));
  };

  const colgar = async () => {
    if (!activa) return;
    await api(`/calls/${activa.id}/hangup`, { method: "POST" });
    setAviso("Llamada finalizada.");
    cargar();
  };

  const cambiar = async (status: string) => {
    const r = await api(`/agents/${agentId}/status`, { method: "PATCH", body: { status } });
    if (r.status !== 200) setAviso(r.data.error);
    cargar();
  };

  if (!agent) return <div className="console"><div className="empty">Cargando…</div></div>;

  return (
    <section className="console">
      <header className="console-head">
        <div>
          <div className="console-name">{agent.name}</div>
          <div className="muted">Agente {agent.id}</div>
          <div className="muted">Campañas {agent.campaigns.join(", ")}; productos {agent.verticals.join(", ")}</div>
        </div>
        <div className="row">
          <Badge status={agent.status} />
          <button className="btn ghost sm" onClick={onClose}>Cerrar</button>
        </div>
      </header>

      <div className="console-body">
        <div className="row">
          <button className="btn success sm" onClick={() => cambiar("available")} disabled={agent.status === "busy" || agent.status === "available"}>
            Disponible
          </button>
          <button className="btn sm" onClick={() => cambiar("offline")} disabled={agent.status === "busy" || agent.status === "offline"}>
            Desconectar
          </button>
          <span className="muted">{conectado ? "Canal activo" : "Canal caído"}</span>
        </div>

        {aviso && <div className="notice">{aviso}</div>}

        {activa && (
          <div className="call-card active">
            <div>
              <div className="call-title">En llamada</div>
              <div className="muted">{activa.from_number}, {activa.campaign} / {activa.vertical}</div>
            </div>
            <div className="row">
              <button className="btn danger sm" onClick={colgar}>Finalizar llamada</button>
            </div>
          </div>
        )}

        <h4>Llamadas entrantes</h4>
        {sonando.length === 0 && <div className="muted">Ninguna por ahora.</div>}
        {sonando.map((c) => (
          <div className="call-card ringing" key={c.id}>
            <div>
              <div className="call-title"><span className="pulse" aria-hidden="true" />{c.from_number}</div>
              <div className="muted">
                {c.campaign} / {c.vertical}, timbrando{" "}
                {Math.max(0, Math.floor((ahora - Date.parse(c.ringing_at)) / 1000))} s
              </div>
            </div>
            <div className="row">
              <button className="btn success sm" onClick={() => aceptar(c.id)}>Aceptar</button>
              <button className="btn sm" onClick={() => rechazar(c.id)}>Rechazar</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}