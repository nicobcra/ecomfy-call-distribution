import { useState } from "react";
import { api } from "./api";
import { AgentConsole } from "./AgentConsole";
import { Badge, DEMO_AGENTS } from "./ui";

const lista = (texto: string) =>
  texto.split(",").map((s) => s.trim()).filter(Boolean);

export function Agents({ data, refresh }: { data: any; refresh: () => void }) {
  const [abiertas, setAbiertas] = useState<number[]>([]);
  const [formulario, setFormulario] = useState(false);
  const [nuevo, setNuevo] = useState({ name: "", campaigns: "A", verticals: "auto" });

  const abrir = (id: number) => setAbiertas((l) => (l.includes(id) ? l : [...l, id]));
  const cerrar = (id: number) => setAbiertas((l) => l.filter((x) => x !== id));

  const crear = async () => {
    if (!nuevo.name.trim()) return;
    await api("/agents", {
      method: "POST",
      body: { name: nuevo.name.trim(), campaigns: lista(nuevo.campaigns), verticals: lista(nuevo.verticals) },
    });
    setNuevo({ ...nuevo, name: "" });
    setFormulario(false);
    refresh();
  };

  const cargarDemo = async () => {
    for (const agente of DEMO_AGENTS) {
      if (!data.agents.some((a: any) => a.name === agente.name)) {
        await api("/agents", { method: "POST", body: agente });
      }
    }
    refresh();
  };

  const faltanDemo = DEMO_AGENTS.some((d) => !data.agents.some((a: any) => a.name === d.name));
  const agentes = [...data.agents].sort((a: any, b: any) => a.id - b.id);

  return (
    <>
      <div className="intro">
        <h1>Agentes</h1>
        <p>
          Cada tarjeta es un agente. Al abrir su consola inicia sesión: queda disponible y le suenan las
          llamadas de sus campañas y productos. Al cerrarla, queda desconectado. Abra varias consolas
          y envíe una llamada desde Escenarios para ver quién la gana.
        </p>
      </div>

      <div className="actions">
        <button className="btn primary" onClick={cargarDemo} disabled={!faltanDemo}>
          Cargar agentes de demostración
        </button>
        <button className="btn" onClick={() => agentes.forEach((a: any) => abrir(a.id))} disabled={agentes.length === 0}>
          Abrir todas las consolas
        </button>
        <button className="btn" onClick={() => setFormulario((v) => !v)}>
          {formulario ? "Cancelar" : "Nuevo agente"}
        </button>
      </div>

      {formulario && (
        <div className="inline-form">
          <label className="field">
            Nombre
            <input value={nuevo.name} onChange={(e) => setNuevo({ ...nuevo, name: e.target.value })} />
          </label>
          <label className="field">
            Campañas, separadas por coma
            <input value={nuevo.campaigns} onChange={(e) => setNuevo({ ...nuevo, campaigns: e.target.value })} />
          </label>
          <label className="field">
            Productos, separados por coma
            <input value={nuevo.verticals} onChange={(e) => setNuevo({ ...nuevo, verticals: e.target.value })} />
          </label>
          <button className="btn primary" onClick={crear}>Crear agente</button>
        </div>
      )}

      {agentes.length === 0 ? (
        <p className="empty">No hay agentes. Cargue los de demostración para empezar.</p>
      ) : (
        <div className="agent-grid">
          {agentes.map((a: any) =>
            abiertas.includes(a.id) ? (
              <AgentConsole key={a.id} agentId={a.id} onClose={() => cerrar(a.id)} />
            ) : (
              <article className="agent-card" key={a.id}>
                <header>
                  <div className="console-name">{a.name}</div>
                  <Badge status={a.status} />
                </header>
                <dl className="facts">
                  <div><dt>Campañas</dt><dd>{a.campaigns.join(", ")}</dd></div>
                  <div><dt>Productos</dt><dd>{a.verticals.join(", ")}</dd></div>
                  <div><dt title="Llamadas que sonaron en su consola desde que se creó (acumulado)">Ofrecidas</dt><dd>{a.calls_received}</dd></div>
                  <div><dt>Aceptadas</dt><dd>{a.calls_accepted}</dd></div>
                </dl>
                <button className="btn" onClick={() => abrir(a.id)}>Abrir consola</button>
              </article>
            )
          )}
        </div>
      )}
    </>
  );
}
