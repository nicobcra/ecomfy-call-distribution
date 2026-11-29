import { useState } from "react";
import { api } from "./api";
import { DEMO_AGENTS, newCall } from "./ui";

type Resultado = { ok: boolean; lineas: string[] };
type Estado = { corriendo: boolean; resultado?: Resultado };

const dormir = (t: number) => new Promise((r) => setTimeout(r, t));

async function limitar<T, R>(items: T[], limite: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const salida = new Array<R>(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limite, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        salida[k] = await fn(items[k]);
      }
    })
  );
  return salida;
}

const pctl = (v: number[], p: number) => {
  const s = [...v].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0);
};

const listar = async (): Promise<any[]> => (await api("/agents")).data;
const estado = (id: number, status: string) =>
  api(`/agents/${id}/status`, { method: "PATCH", body: { status } });
const reclamar = (callId: string, agentId: number) =>
  api(`/calls/${callId}/claim`, { method: "POST", body: { agent_id: agentId } });
const colgar = (callId: string) => api(`/calls/${callId}/hangup`, { method: "POST" });
const elegible = (a: any, campana: string, producto: string) =>
  a.status === "available" && a.campaigns.includes(campana) && a.verticals.includes(producto);

async function asegurarAgentes(): Promise<any[]> {
  let todos = await listar();
  for (const d of DEMO_AGENTS) {
    if (!todos.some((a) => a.name === d.name)) await api("/agents", { method: "POST", body: d });
  }
  todos = await listar();
  return DEMO_AGENTS.map((d) => todos.find((a) => a.name === d.name));
}

// Deja disponibles a los agentes de demostración y devuelve cómo volver al estado anterior.
async function prepararAgentes() {
  const demo = await asegurarAgentes();
  const antes = new Map<number, string>(demo.map((a) => [a.id, a.status]));
  for (const a of demo) if (a.status === "offline") await estado(a.id, "available");
  const restaurar = async () => {
    for (const a of demo) if (antes.get(a.id) === "offline") await estado(a.id, "offline");
  };
  return { demo, restaurar };
}

async function escenario1(): Promise<Resultado> {
  const { restaurar } = await prepararAgentes();
  const elegibles = (await listar()).filter((a) => elegible(a, "A", "auto"));
  if (elegibles.length < 2) {
    await restaurar();
    return { ok: false, lineas: ["Hacen falta al menos 2 agentes disponibles para la campaña A, producto auto."] };
  }
  const { data } = await api("/calls", { method: "POST", body: newCall("A", "auto") });
  const id = data.call.id;
  const t0 = performance.now();
  const respuestas = await Promise.all(
    elegibles.map(async (a) => ({ a, r: await reclamar(id, a.id) }))
  );
  const total = Math.round(performance.now() - t0);
  const ganan = respuestas.filter((x) => x.r.status === 200);
  const pierden = respuestas.filter((x) => x.r.status === 409);
  await colgar(id);
  await restaurar();
  return {
    ok: ganan.length === 1 && pierden.length === respuestas.length - 1,
    lineas: [
      `${respuestas.length} agentes aceptaron la misma llamada a la vez: ${elegibles.map((a) => a.name).join(", ")}.`,
      `Ganó ${ganan[0]?.a.name ?? "nadie"}. Los otros ${pierden.length} recibieron 409 (ya tomada).`,
      `Todas las respuestas llegaron en ${total} ms.`,
      "Por qué funciona: solo un UPDATE con la condición status = 'ringing' modifica la fila; la base de datos ordena los intentos.",
    ],
  };
}

async function escenario2(n: number): Promise<Resultado> {
  const { restaurar } = await prepararAgentes();
  const sello = Date.now();
  const t0 = performance.now();
  const res = await limitar(Array.from({ length: n }, (_, i) => i), 100, async (i) => {
    const t = performance.now();
    const r = await api("/calls", {
      method: "POST",
      body: { ...newCall("A", "auto"), provider_call_id: `CARGA-${sello}-${i}` },
    });
    return { st: r.status, ms: performance.now() - t };
  });
  const total = performance.now() - t0;
  const ok = res.filter((r) => r.st === 201).length;
  await restaurar();
  return {
    ok: ok === n,
    lineas: [
      `${n} llamadas enviadas en ${Math.round(total)} ms, unas ${Math.round((n / total) * 1000)} por segundo desde este navegador.`,
      `Aceptadas por el servidor: ${ok}. Con error: ${n - ok}.`,
      `Latencia por petición: p50 ${pctl(res.map((r) => r.ms), 50)} ms, p95 ${pctl(res.map((r) => r.ms), 95)} ms, p99 ${pctl(res.map((r) => r.ms), 99)} ms.`,
      "Las llamadas vencen solas a los 30 s (Sin respuesta). Use Reiniciar demostración para limpiar.",
      "La prueba completa, con 500 llamadas y 500 agentes sin pasar por HTTP: npm run load",
    ],
  };
}

async function escenario3(): Promise<Resultado> {
  const { restaurar } = await prepararAgentes();
  const elegibles = (await listar()).filter((a) => elegible(a, "A", "auto"));
  if (elegibles.length < 2) {
    await restaurar();
    return { ok: false, lineas: ["Hacen falta al menos 2 agentes disponibles para la campaña A, producto auto."] };
  }
  const [a, b] = elegibles;
  const { data } = await api("/calls", { method: "POST", body: newCall("A", "auto") });
  const id = data.call.id;
  await estado(a.id, "offline");
  const rA = await reclamar(id, a.id);
  const rB = await reclamar(id, b.id);
  const fin = await colgar(id);
  await estado(a.id, "available");
  await restaurar();
  return {
    ok: rA.status === 409 && rB.status === 200 && fin.data.result === "completed",
    lineas: [
      `${a.name} recibió la llamada y perdió la conexión antes de aceptar.`,
      `Su intento de aceptar fue rechazado (${rA.status}): un agente desconectado no puede reclamar.`,
      `${b.name} aceptó y se quedó con la llamada (${rB.status}). La llamada quedó asignada y terminó con normalidad.`,
      "Si la conexión se pierde justo después de aceptar, la asignación se mantiene: la desconexión no cambia a un agente ocupado ni libera la llamada.",
    ],
  };
}

async function escenario4(): Promise<Resultado> {
  const { restaurar } = await prepararAgentes();
  const elegibles = (await listar()).filter((a) => elegible(a, "A", "auto"));
  if (elegibles.length < 1) {
    await restaurar();
    return { ok: false, lineas: ["Hace falta al menos 1 agente disponible para la campaña A, producto auto."] };
  }
  const { data } = await api("/calls", { method: "POST", body: newCall("A", "auto") });
  const id = data.call.id;
  await dormir(300);
  await reclamar(id, elegibles[0].id);
  const eventos: any[] = (await api(`/calls/${id}/events`)).data;
  await colgar(id);
  await restaurar();
  const base = Date.parse(eventos[0].created_at);
  const dt = (e: any) => Date.parse(e.created_at) - base;
  const notificados = eventos.filter((e) => e.type === "agent_notified");
  const ganado = eventos.find((e) => e.type === "claim_won");
  return {
    ok: notificados.length > 0 && !!ganado,
    lineas: [
      "Llamada recibida: +0 ms (el webhook del proveedor llega y se guarda).",
      `Agentes notificados: de +${Math.min(...notificados.map(dt))} ms a +${Math.max(...notificados.map(dt))} ms (${notificados.length} agentes).`,
      `Reclamo ganado: +${ganado ? dt(ganado) : "?"} ms.`,
      "Las diferencias entre notificados son la latencia de distribución en el servidor. La del navegador de cada agente se mediría con un acuse de recibo (mejora futura).",
    ],
  };
}

async function escenario5(): Promise<Resultado> {
  const { restaurar } = await prepararAgentes();
  const carga = newCall("A", "auto");
  const respuestas = await Promise.all(
    Array.from({ length: 10 }, () => api("/calls", { method: "POST", body: carga }))
  );
  const creadas = respuestas.filter((r) => r.status === 201).length;
  const duplicadas = respuestas.filter((r) => r.data.duplicate).length;
  const id = respuestas.find((r) => r.status === 201)?.data.call.id;
  if (id) await colgar(id);
  await restaurar();
  return {
    ok: creadas === 1 && duplicadas === 9,
    lineas: [
      `El mismo evento del proveedor (${carga.provider_call_id}) se envió 10 veces a la vez.`,
      `Se creó 1 llamada (${creadas} respuesta 201) y ${duplicadas} envíos se marcaron como duplicados (200).`,
      "Por qué funciona: provider_call_id es único y se inserta con ON CONFLICT DO NOTHING; el segundo intento no crea nada.",
    ],
  };
}

async function esperarEstado(callId: string, objetivo: string, maxMs: number) {
  const fin = Date.now() + maxMs;
  while (Date.now() < fin) {
    const lista: any[] = (await api("/calls")).data;
    const c = lista.find((x) => x.id === callId);
    if (c && c.status === objetivo) return c;
    await dormir(700);
  }
  return null;
}

async function escenario6a(): Promise<Resultado> {
  const { data } = await api("/calls", { method: "POST", body: newCall("Z", "sin-agentes") });
  const inicial = data.call.status;
  const final = await esperarEstado(data.call.id, "no_agents", 22000);
  return {
    ok: inicial === "queued" && !!final,
    lineas: [
      `Entró una llamada de la campaña Z, que no tiene agentes. Estado inicial: ${inicial === "queued" ? "En cola" : inicial}.`,
      final
        ? "Pasados 15 s sin que apareciera un agente, terminó como Sin agentes. No se pierde en silencio: queda registrada y contada."
        : "No llegó a Sin agentes en el tiempo esperado.",
    ],
  };
}

async function escenario6b(): Promise<Resultado> {
  const { data } = await api("/calls", { method: "POST", body: newCall("Q", "espera") });
  const inicial = data.call.status;
  await dormir(3000);
  let agente = (await listar()).find((a) => a.name === "Agente Q");
  if (!agente) {
    agente = (await api("/agents", { method: "POST", body: { name: "Agente Q", campaigns: ["Q"], verticals: ["espera"] } })).data;
  }
  await estado(agente.id, "available");
  const sonando = await esperarEstado(data.call.id, "ringing", 8000);
  let gano = 0;
  if (sonando) gano = (await reclamar(data.call.id, agente.id)).status;
  await colgar(data.call.id);
  await estado(agente.id, "offline");
  return {
    ok: inicial === "queued" && !!sonando && gano === 200,
    lineas: [
      `La llamada de la campaña Q entró sin agentes y quedó ${inicial === "queued" ? "en cola" : inicial}.`,
      "A los 3 s se conectó un agente de esa campaña.",
      sonando ? "Al siguiente chequeo la llamada salió de la cola y empezó a sonar." : "La llamada no empezó a sonar.",
      gano === 200 ? "El agente la aceptó y quedó asignada." : "El agente no pudo aceptarla.",
    ],
  };
}

type Def = {
  id: string;
  titulo: string;
  que: string;
  extra?: string[];
  acciones: { texto: string; correr: () => Promise<Resultado> }[];
};

const DEFS: Def[] = [
  {
    id: "e1",
    titulo: "1. Dos agentes aceptan simultáneamente",
    que: "Varios agentes intentan reclamar la misma llamada en el mismo instante. Solo uno debe quedársela.",
    acciones: [{ texto: "Ejecutar", correr: escenario1 }],
  },
  {
    id: "e2",
    titulo: "2. Alta concurrencia",
    que: "Entran muchas llamadas a la vez. Mide cuántas atiende el servidor y con qué latencia.",
    acciones: [
      { texto: "Enviar 100 llamadas", correr: () => escenario2(100) },
      { texto: "Enviar 500 llamadas", correr: () => escenario2(500) },
    ],
  },
  {
    id: "e3",
    titulo: "3. Desconexión de un agente",
    que: "Un agente recibe la llamada y pierde la conexión antes de aceptar. Otro agente debe poder tomarla.",
    acciones: [{ texto: "Ejecutar", correr: escenario3 }],
  },
  {
    id: "e4",
    titulo: "4. Latencia",
    que: "Muestra las marcas de tiempo del recorrido de una llamada: entrada, notificación a cada agente y asignación.",
    acciones: [{ texto: "Medir una llamada", correr: escenario4 }],
  },
  {
    id: "e5",
    titulo: "5. Webhooks duplicados",
    que: "El proveedor envía dos veces el mismo evento. La llamada solo debe procesarse una vez.",
    acciones: [{ texto: "Enviar el mismo evento 10 veces", correr: escenario5 }],
  },
  {
    id: "e6",
    titulo: "6. Ningún agente disponible",
    que: "Entra una llamada y no hay agentes elegibles. Espera en cola; si aparece uno, suena; si no, termina como Sin agentes.",
    acciones: [
      { texto: "Nadie aparece (tarda 15 s)", correr: escenario6a },
      { texto: "Aparece un agente a los 3 s", correr: escenario6b },
    ],
  },
];

export function Scenarios({ refresh }: { refresh: () => void }) {
  const [estados, setEstados] = useState<Record<string, Estado>>({});
  const [campana, setCampana] = useState("A");
  const [producto, setProducto] = useState("auto");
  const [manual, setManual] = useState("");

  const correr = async (id: string, fn: () => Promise<Resultado>) => {
    setEstados((e) => ({ ...e, [id]: { corriendo: true } }));
    try {
      const resultado = await fn();
      setEstados((e) => ({ ...e, [id]: { corriendo: false, resultado } }));
    } catch (error) {
      setEstados((e) => ({
        ...e,
        [id]: { corriendo: false, resultado: { ok: false, lineas: [`Error al ejecutar: ${String(error)}`] } },
      }));
    }
    refresh();
  };

  const enviarManual = async () => {
    const r = await api("/calls", { method: "POST", body: newCall(campana, producto) });
    const s = r.data.call?.status;
    setManual(
      s === "ringing"
        ? "Llamada enviada: está timbrando en los agentes con consola abierta."
        : s === "queued"
        ? "Llamada enviada: no hay agentes disponibles, quedó en cola."
        : `Estado: ${s ?? r.data.error}`
    );
  };

  return (
    <>
      <div className="intro">
        <h1>Escenarios</h1>
        <p>
          Cada escenario del enunciado se ejecuta con un botón. Prepara los agentes de demostración,
          hace la prueba contra el servidor real y dice si se cumplió lo esperado. Para verlo en vivo,
          mire el Panel.
        </p>
      </div>

      <div className="esc-list">
        {DEFS.map((d) => {
          const e = estados[d.id];
          return (
            <article className="esc" key={d.id}>
              <div className="esc-info">
                <h3>{d.titulo}</h3>
                <p>{d.que}</p>
              </div>
              <div className="esc-run">
                <div className="row">
                  {d.acciones.map((a) => (
                    <button
                      key={a.texto}
                      className="btn primary"
                      disabled={e?.corriendo}
                      onClick={() => correr(d.id, a.correr)}
                    >
                      {a.texto}
                    </button>
                  ))}
                </div>
                {e?.corriendo && <p className="muted">Ejecutando…</p>}
                {e?.resultado && !e.corriendo && (
                  <div className={`result ${e.resultado.ok ? "ok" : "bad"}`}>
                    <strong>{e.resultado.ok ? "Prueba superada" : "Prueba no superada"}</strong>
                    <ul>
                      {e.resultado.lineas.map((l, i) => (
                        <li key={i}>{l}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <section className="section">
        <div className="section-head"><h2>Llamada manual</h2></div>
        <div className="toolbar">
          <label className="field">
            Campaña
            <input value={campana} onChange={(e) => setCampana(e.target.value)} style={{ minWidth: 80, width: 90 }} />
          </label>
          <label className="field">
            Producto
            <select value={producto} onChange={(e) => setProducto(e.target.value)}>
              <option>auto</option>
              <option>salud</option>
              <option>vida</option>
            </select>
          </label>
          <button className="btn primary" onClick={enviarManual}>Enviar llamada</button>
          {manual && <span className="muted" role="status">{manual}</span>}
        </div>
        <p className="muted" style={{ maxWidth: 640 }}>
          Úsela con consolas abiertas en Agentes: acepte en dos consolas casi a la vez y verá que una gana y la otra recibe el aviso.
        </p>
      </section>
    </>
  );
}
