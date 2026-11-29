import { useEffect, useState } from "react";
import { api } from "./api";
import { Badge, EVENTOS, Meter, corto, hora, ms, pct, useNow } from "./ui";

const FINALES = ["completed", "no_answer", "abandoned", "no_agents"];
const MAX_ETIQUETAS = 8;

type Evento = { id: number; type: string; created_at: string; agent_name: string | null };

function useEventosSonando(calls: any[]) {
  const [mapa, setMapa] = useState<Record<string, Evento[]>>({});
  const sonando = calls.filter((c) => c.status === "ringing");
  const clave = sonando.map((c) => c.id).join("|");
  useEffect(() => {
    let vivo = true;
    Promise.all(
      sonando.map(async (c) => {
        const r = await api(`/calls/${c.id}/events`);
        return [c.id, Array.isArray(r.data) ? r.data : []] as const;
      })
    ).then((pares) => {
      if (vivo) setMapa(Object.fromEntries(pares));
    });
    return () => {
      vivo = false;
    };
  }, [clave]);
  return mapa;
}

const ORDEN_VIVO: Record<string, number> = { ringing: 0, queued: 1, received: 1, assigned: 2 };

function Tile({ titulo, valor, detalle, tono }: { titulo: string; valor: React.ReactNode; detalle: string; tono?: "alerta" | "activo" }) {
  return (
    <div className={`tile ${tono ?? ""}`}>
      <span className="tile-title">{titulo}</span>
      <span className="tile-value">{valor}</span>
      <span className="tile-detail">{detalle}</span>
    </div>
  );
}

function FilaViva({ c, eventos, ahora, cfg }: { c: any; eventos: Evento[]; ahora: number; cfg: any }) {
  const id = <span className="mono" title={c.provider_call_id}>{corto(c.provider_call_id)}</span>;
  const destino = <span className="muted">Campaña {c.campaign}, {c.vertical}</span>;

  if (c.status === "ringing") {
    const s = Math.max(0, (ahora - Date.parse(c.ringing_at ?? c.created_at)) / 1000);
    const notificados = eventos.filter((e) => e.type === "agent_notified");
    const rechazos = eventos.filter((e) => e.type === "agent_rejected").map((e) => e.agent_name);
    return (
      <li className="live-row ringing">
        <div className="lr-head"><Badge status="ringing" />{id}{destino}</div>
        <p className="lr-text">
          Suena en {notificados.length || "…"} agentes a la vez. Gana el primero que acepte.
        </p>
        <div className="chips">
          {notificados.slice(0, MAX_ETIQUETAS).map((e) => (
            <span key={e.id} className={`chip ${rechazos.includes(e.agent_name) ? "rej" : ""}`}>{e.agent_name}</span>
          ))}
          {notificados.length > MAX_ETIQUETAS && <span className="muted">y {notificados.length - MAX_ETIQUETAS} más</span>}
        </div>
        <div className="lr-clock">
          <Meter valor={s} max={cfg.ring_timeout_s} aviso={cfg.ring_timeout_s - s < 10} />
          <span>{Math.floor(s)} s de {cfg.ring_timeout_s} s</span>
        </div>
      </li>
    );
  }

  if (c.status === "assigned") {
    const s = Math.max(0, (ahora - Date.parse(c.assigned_at ?? c.created_at)) / 1000);
    return (
      <li className="live-row assigned">
        <div className="lr-head"><Badge status="assigned" />{id}{destino}</div>
        <p className="lr-text">
          <span className="chip won">{c.agent_name}</span> ganó la llamada en {ms(c.time_to_assign_ms)} y lleva {Math.floor(s)} s hablando.
        </p>
        <div className="lr-actions">
          <button className="btn sm" onClick={() => api(`/calls/${c.id}/hangup`, { method: "POST" })}>Colgar</button>
        </div>
      </li>
    );
  }

  const s = Math.max(0, (ahora - Date.parse(c.created_at)) / 1000);
  return (
    <li className="live-row queued">
      <div className="lr-head"><Badge status="queued" />{id}{destino}</div>
      <p className="lr-text">No hay agente libre para esta campaña. Espera hasta que aparezca uno.</p>
      <div className="lr-clock">
        <Meter valor={s} max={cfg.queue_timeout_s} aviso={cfg.queue_timeout_s - s < 5} />
        <span>{Math.floor(s)} s de {cfg.queue_timeout_s} s</span>
      </div>
    </li>
  );
}

const GRUPOS_AGENTES: { estado: string; titulo: string }[] = [
  { estado: "busy", titulo: "En llamada" },
  { estado: "available", titulo: "Disponibles" },
  { estado: "offline", titulo: "Desconectados" },
];

export function Panel({ data, ir }: { data: any; ir: (id: string) => void }) {
  const t = data.totals;
  const cfg = data.config ?? { ring_timeout_s: 30, queue_timeout_s: 15 };
  const ahora = useNow();
  const [seleccionada, setSeleccionada] = useState<string | null>(null);
  const [eventos, setEventos] = useState<Evento[]>([]);
  const eventosSonando = useEventosSonando(data.calls);
  const llamada = data.calls.find((c: any) => c.id === seleccionada);

  const enCola = data.calls.filter((c: any) => c.status === "queued" || c.status === "received");
  const sonando = data.calls.filter((c: any) => c.status === "ringing");
  const enLlamada = data.calls.filter((c: any) => c.status === "assigned");

  useEffect(() => {
    if (!seleccionada) return;
    api(`/calls/${seleccionada}/events`).then((r) =>
      setEventos(Array.isArray(r.data) ? r.data : [])
    );
  }, [seleccionada, llamada?.status]);

  useEffect(() => {
    const alTeclear = (e: KeyboardEvent) => e.key === "Escape" && setSeleccionada(null);
    window.addEventListener("keydown", alTeclear);
    return () => window.removeEventListener("keydown", alTeclear);
  }, []);

  const inicio = eventos.length ? new Date(eventos[0].created_at).getTime() : 0;
  const vivas = data.calls
    .filter((c: any) => !FINALES.includes(c.status))
    .sort((x: any, y: any) => ORDEN_VIVO[x.status] - ORDEN_VIVO[y.status]);
  const MAX_VIVAS = 8;
  const masAntigua = enCola.length
    ? Math.max(...enCola.map((c: any) => (ahora - Date.parse(c.created_at)) / 1000))
    : 0;
  const totalAgentes = data.agents.length;

  const stat = (k: string, v: React.ReactNode, ayuda: string) => (
    <div className="stat" key={k} title={ayuda}>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );

  return (
    <>
      <div className="intro">
        <h1>Panel de monitoreo</h1>
        <p>Estado de la operación en este momento. Se actualiza solo.</p>
      </div>

      <section className="tiles" aria-label="Estado actual">
        <Tile
          titulo="En cola"
          valor={t.queued_now ?? enCola.length}
          tono={(t.queued_now ?? enCola.length) ? "alerta" : undefined}
          detalle={enCola.length ? `La más antigua espera ${Math.floor(masAntigua)} s` : "Nadie esperando"}
        />
        <Tile titulo="Timbrando" valor={t.ringing_now ?? sonando.length} tono={(t.ringing_now ?? sonando.length) ? "activo" : undefined} detalle="Esperando que un agente acepte" />
        <Tile titulo="En llamada" valor={t.in_call_now ?? enLlamada.length} detalle="Con un agente asignado" />
        <Tile
          titulo="Agentes libres"
          valor={<>{t.agents_available}<small> de {totalAgentes}</small></>}
          tono={totalAgentes > 0 && t.agents_available === 0 ? "alerta" : undefined}
          detalle={`${t.agents_busy} ocupados, ${t.agents_offline} desconectados`}
        />
        <Tile titulo="Tasa de respuesta" valor={pct(t.answer_rate)} detalle={`${t.incoming} llamadas entrantes, abandono ${pct(t.abandon_rate)}`} />
      </section>

      {data.calls.length === 0 && (
        <div className="callout">
          Todavía no hay llamadas. Cargue los agentes y ejecute un escenario para verlas pasar por aquí.
          <button className="btn sm" onClick={() => ir("scenarios")}>Ir a Escenarios</button>
        </div>
      )}

      <div className="live-grid">
        <section className="section">
          <div className="section-head">
            <h2>Llamadas en vivo</h2>
            <span className="muted">Primero las que requieren acción</span>
          </div>
          {vivas.length === 0 ? (
            <p className="empty-block">No hay llamadas activas. Una llamada nueva aparece aquí, en cola o timbrando, hasta que un agente la gana o se pierde.</p>
          ) : (
            <ul className="live-list">
              {vivas.slice(0, MAX_VIVAS).map((c: any) => (
                <FilaViva key={c.id} c={c} eventos={eventosSonando[c.id] ?? []} ahora={ahora} cfg={cfg} />
              ))}
            </ul>
          )}
          {(t.distributing + (t.in_call_now ?? 0)) > MAX_VIVAS && <p className="muted more">Se muestran las {MAX_VIVAS} más urgentes de {t.distributing + (t.in_call_now ?? 0)} llamadas activas.</p>}
        </section>

        <aside className="section">
          <div className="section-head">
            <h2>Agentes</h2>
            <span className="muted">{totalAgentes} registrados</span>
          </div>
          {totalAgentes === 0 && <p className="empty-block">Sin agentes. Cárguelos en la pestaña Agentes.</p>}
          {GRUPOS_AGENTES.map((g) => {
            const lista = data.agents.filter((a: any) => a.status === g.estado);
            if (lista.length === 0) return null;
            return (
              <div className="agent-group" key={g.estado}>
                <h3><i className={`dot ${g.estado}`} />{g.titulo}<span>{lista.length}</span></h3>
                <ul>
                  {lista.slice(0, 8).map((a: any) => (
                    <li key={a.id}>
                      <strong>{a.name}</strong>
                      <span className="muted">Campañas {a.campaigns.join(", ")}</span>
                      <span className="muted right" title="Aceptó / ofrecidas desde que se creó">{a.calls_accepted} de {a.calls_received}</span>
                    </li>
                  ))}
                </ul>
                {lista.length > 8 && <p className="muted more">y {lista.length - 8} más</p>}
              </div>
            );
          })}
        </aside>
      </div>

      <section className="section">
        <div className="section-head"><h2>Rendimiento</h2><span className="muted">Acumulado desde el último reinicio</span></div>
        <dl className="stats">
          {stat("Asignación promedio", ms(t.avg_assignment_ms), "De la entrada de la llamada a que un agente la gana")}
          {stat("Asignación p95", ms(t.p95_assignment_ms), "El 95 % de las llamadas se asigna en este tiempo o menos")}
          {stat("Reclamos en disputa", pct(t.claim_contention), "Intentos de aceptar que perdieron contra otro agente")}
          {stat("Sin respuesta", t.no_answer, "Timbraron y nadie contestó")}
          {stat("Sin agentes", t.no_agents, "Esperaron en cola y no apareció nadie")}
          {stat("Abandonadas", t.abandoned, "El prospecto colgó antes de ser atendido")}
        </dl>
      </section>

      <section className="section">
        <div className="section-head"><h2>Historial de llamadas</h2><span className="muted">Últimas 15. Haga clic en una fila para ver su línea de tiempo.</span></div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Call ID</th>
                <th>Campaña</th>
                <th>Producto</th>
                <th>Entrada</th>
                <th>Estado</th>
                <th>Agente ganador</th>
                <th className="right">Hasta asignación</th>
                <th className="right">Timbró</th>
                <th className="right">Conexión proveedor</th>
              </tr>
            </thead>
            <tbody>
              {data.calls.length === 0 && (
                <tr><td colSpan={9} className="empty">Sin llamadas todavía.</td></tr>
              )}
              {data.calls.slice(0, 15).map((c: any) => (
                <tr
                  key={c.id}
                  className={`clickable ${c.id === seleccionada ? "selected" : ""}`}
                  onClick={() => setSeleccionada(c.id)}
                >
                  <td className="mono" title={c.id}>{corto(c.provider_call_id)}</td>
                  <td>{c.campaign}</td>
                  <td>{c.vertical}</td>
                  <td>{hora(c.created_at)}</td>
                  <td><Badge status={c.status} /></td>
                  <td>{c.agent_name ?? "Sin atender"}</td>
                  <td className="right">{ms(c.time_to_assign_ms)}</td>
                  <td className="right">{ms(c.ring_ms)}</td>
                  <td className="right">{ms(c.provider_connect_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {llamada && (
        <>
          <div className="scrim" onClick={() => setSeleccionada(null)} />
          <aside className="drawer" aria-label="Detalle de la llamada">
            <div className="drawer-head">
              <div>
                <div className="mono">{llamada.provider_call_id}</div>
                <Badge status={llamada.status} />
              </div>
              <button className="btn ghost sm" onClick={() => setSeleccionada(null)}>Cerrar</button>
            </div>
            <ol className="tl">
              {eventos.map((e) => (
                <li
                  key={e.id}
                  className={e.type === "claim_won" ? "won" : e.type === "claim_lost" ? "lost" : ""}
                >
                  <span className="t">+{new Date(e.created_at).getTime() - inicio} ms</span>
                  {EVENTOS[e.type] ?? e.type}
                  {e.agent_name && <span className="muted">, {e.agent_name}</span>}
                </li>
              ))}
            </ol>
            {!FINALES.includes(llamada.status) && (
              <button className="btn" onClick={() => api(`/calls/${llamada.id}/hangup`, { method: "POST" })}>
                Colgar llamada
              </button>
            )}
          </aside>
        </>
      )}
    </>
  );
}
