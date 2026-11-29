import { useCallback, useEffect, useState } from "react";
import { io } from "socket.io-client";
import { API, api } from "./api";
import { Agents } from "./Agents";
import { Panel } from "./Panel";
import { Scenarios } from "./Scenarios";

const VISTAS = [
  { id: "panel", label: "Panel" },
  { id: "agents", label: "Agentes" },
  { id: "scenarios", label: "Escenarios" },
];

const vistaInicial = () => {
  const h = location.hash.replace("#/", "");
  return VISTAS.some((v) => v.id === h) ? h : "panel";
};

export function App() {
  const [vista, setVista] = useState(vistaInicial);
  const [data, setData] = useState<any>(null);
  const [conectado, setConectado] = useState(false);
  const [epoca, setEpoca] = useState(0);
  const [confirmar, setConfirmar] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const r = await api("/dashboard");
      setData(r.data);
    } catch {
      /* el siguiente refresco lo reintenta */
    }
  }, []);

  useEffect(() => {
    cargar();
    const socket = io(API);
    socket.on("connect", () => {
      setConectado(true);
      socket.emit("join:dashboard");
      cargar();
    });
    socket.on("disconnect", () => setConectado(false));
    socket.on("dashboard:refresh", cargar);
    const timer = setInterval(cargar, 3000);
    return () => {
      clearInterval(timer);
      socket.disconnect();
    };
  }, [cargar]);

  useEffect(() => {
    const alCambiar = () => setVista(vistaInicial());
    window.addEventListener("hashchange", alCambiar);
    return () => window.removeEventListener("hashchange", alCambiar);
  }, []);

  const ir = (id: string) => {
    location.hash = `#/${id}`;
    setVista(id);
  };

  const reiniciar = async () => {
    if (!confirmar) {
      setConfirmar(true);
      setTimeout(() => setConfirmar(false), 4000);
      return;
    }
    setConfirmar(false);
    await api("/demo/reset", { method: "POST" });
    setEpoca((e) => e + 1);
    cargar();
  };

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <strong>Prueba técnica</strong>
          <span>Distribución de llamadas</span>
        </div>
        <nav className="tabs" aria-label="Secciones">
          {VISTAS.map((v) => (
            <button
              key={v.id}
              aria-current={vista === v.id ? "page" : undefined}
              onClick={() => ir(v.id)}
            >
              {v.label}
            </button>
          ))}
        </nav>
        <div className="top-right">
          <button className={`btn sm ${confirmar ? "danger" : ""}`} onClick={reiniciar}>
            {confirmar ? "Confirmar: borra agentes y llamadas" : "Reiniciar demostración"}
          </button>
          <div className={`conn ${conectado ? "on" : ""}`}>
            <i />
            {conectado ? "Tiempo real conectado" : "Sin conexión en tiempo real"}
          </div>
        </div>
      </header>

      <main className="page">
        {!data ? (
          <p className="empty">Cargando datos…</p>
        ) : (
          <>
            <div hidden={vista !== "panel"}>
              <Panel data={data} ir={ir} />
            </div>
            <div hidden={vista !== "agents"}>
              <Agents key={epoca} data={data} refresh={cargar} />
            </div>
            <div hidden={vista !== "scenarios"}>
              <Scenarios key={epoca} refresh={cargar} />
            </div>
          </>
        )}
      </main>
    </>
  );
}
