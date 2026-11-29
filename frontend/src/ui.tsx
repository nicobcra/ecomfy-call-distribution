import { useEffect, useState } from "react";
import type { ReactNode } from "react";

export const ms = (v: number | null | undefined) =>
  v == null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
export const pct = (v: number | null | undefined) =>
  v == null ? "—" : `${Math.round(v * 100)} %`;
export const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-CO", { hour12: false });

export const ESTADOS: Record<string, string> = {
  received: "Recibida",
  queued: "En cola",
  ringing: "Timbrando",
  assigned: "Asignada",
  completed: "Completada",
  no_answer: "Sin respuesta",
  abandoned: "Abandonada",
  no_agents: "Sin agentes",
  available: "Disponible",
  busy: "Ocupado",
  offline: "Desconectado",
};

export const EVENTOS: Record<string, string> = {
  call_received: "Llamada recibida",
  call_queued: "Puesta en cola",
  agent_notified: "Agente notificado",
  agent_rejected: "Agente rechazó",
  claim_won: "Reclamo ganado",
  claim_lost: "Reclamo perdido",
  ring_timeout: "Tiempo de timbrado agotado",
  call_abandoned: "El prospecto colgó",
  no_agents: "Sin agentes disponibles",
  call_completed: "Llamada finalizada",
};

export function Badge({ status }: { status: string }) {
  return (
    <span className={`badge ${status}`} title={status}>
      <i />
      {ESTADOS[status] ?? status}
    </span>
  );
}

export function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Kpi({
  label,
  value,
  primary,
}: {
  label: string;
  value: ReactNode;
  primary?: boolean;
}) {
  return (
    <div className={`kpi ${primary ? "primary" : ""}`}>
      <span className="l">{label}</span>
      <span className="v">{value}</span>
    </div>
  );
}

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function newCall(campaign: string, vertical: string) {
  return {
    provider_call_id: `SIM-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
    from_number: `+1305555${Math.floor(1000 + Math.random() * 9000)}`,
    campaign,
    vertical,
    provider_connect_ms: Math.floor(80 + Math.random() * 320),
  };
}
export const DEMO_AGENTS = [
  { name: "Ana", campaigns: ["A", "B"], verticals: ["auto", "salud"] },
  { name: "Beto", campaigns: ["A"], verticals: ["auto"] },
  { name: "Carla", campaigns: ["A"], verticals: ["auto"] },
  { name: "Diego", campaigns: ["B"], verticals: ["salud"] },
];

export const corto = (id: string) => (id.length > 14 ? `…${id.slice(-12)}` : id);

export function Meter({ valor, max, aviso }: { valor: number; max: number; aviso?: boolean }) {
  const ancho = Math.min(100, Math.max(0, (valor / max) * 100));
  return (
    <div className="meter" role="progressbar" aria-valuenow={Math.round(valor)} aria-valuemax={max}>
      <i className={aviso ? "warn" : ""} style={{ width: `${ancho}%` }} />
    </div>
  );
}
