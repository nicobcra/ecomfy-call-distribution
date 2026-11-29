# Distribución de llamadas en tiempo real

MVP del Reto 2 de la prueba técnica Fullstack de Ecomfy. Recibe llamadas entrantes (simuladas, como las enviaría un proveedor telefónico), las ofrece a todos los agentes elegibles a la vez y garantiza que **solo uno** se quede con cada llamada, aunque varios acepten en el mismo instante. Un panel muestra todo en tiempo real.

## Cómo correrlo

Requisitos: Node 20 o superior y Docker.

```bash
# 1. Base de datos
docker compose up -d

# 2. Backend (crea las tablas al arrancar) en http://localhost:3000
cd backend
npm install
npm run dev

# 3. Frontend, en otra terminal, en http://localhost:5173
cd frontend
npm install
npm run dev
```

Todas las variables tienen un valor por defecto. Las opciones están en `backend/.env.example` y `frontend/.env.example`.

### Cómo probarlo en 2 minutos

1. Abra `http://localhost:5173` y vaya a **Agentes**.
2. Pulse **Cargar agentes de demostración** y luego **Abrir todas las consolas**. Abrir la consola de un agente lo deja disponible.
3. Vaya a **Escenarios** y pulse **Ejecutar** en cada uno. Cada escenario dice si la prueba se superó y por qué.
4. Mire el **Panel** mientras tanto: las llamadas pasan por cola, timbrado y llamada en vivo.
5. **Reiniciar demostración** (arriba a la derecha) deja la base vacía.

### Pruebas automáticas y de carga

Un solo comando por cosa, desde `backend/`:

```bash
npm test        # escenarios 1, 3, 5 y 6 contra una base calls_test (se crea sola)
npm run load    # 500 llamadas, 200 agentes y 5 reclamos por llamada; verifica invariantes
```

Para otros tamaños: `$env:AGENTS="500"; npm run load` (PowerShell) o `AGENTS=500 npm run load` (bash). El script termina con `RESULTADO: CONSISTENTE` o falla con el invariante que se rompió.

## Los 6 escenarios obligatorios

| # | Escenario | Dónde se demuestra | Cómo se garantiza |
|---|---|---|---|
| 1 | Dos agentes aceptan a la vez | Escenarios, botón 1; `claim.test.ts` (20 agentes, 30 rondas) | Un único `UPDATE ... WHERE status = 'ringing'`; la base de datos ordena los intentos y solo uno modifica la fila. Los demás reciben 409 |
| 2 | Alta concurrencia | Escenarios, botones 100 y 500; `npm run load` | Reclamo transaccional corto, índices y pool de conexiones |
| 3 | Un agente se desconecta | Escenarios, botón 3; `scenarios.test.ts` | Al cerrarse su socket pasa a desconectado; un agente desconectado no puede reclamar (409) |
| 4 | Latencia | Escenarios, botón 4 | Cada paso queda en `call_events` con `clock_timestamp()` y se mide entre eventos |
| 5 | Webhooks duplicados | Escenarios, botón 5; `scenarios.test.ts` | `provider_call_id UNIQUE` con `ON CONFLICT DO NOTHING`: el mismo evento diez veces crea una sola llamada |
| 6 | Ningún agente disponible | Escenarios, botones 6; `scenarios.test.ts` | La llamada espera en cola. Si aparece un agente elegible, suena; si pasan 15 s, termina como `no_agents` |

## Arquitectura

```mermaid
flowchart LR
  P["Proveedor telefónico\n(simulado)"] -->|"POST /calls"| API
  subgraph Backend["Backend Node + Fastify"]
    API["API HTTP"] --> E["Motor de distribución\n(engine.ts)"]
    E --> S["Sweeper cada 1 s\n(timeouts y cola)"]
    E --> B(("bus de eventos"))
    S --> B
    B --> IO["Socket.IO"]
  end
  E <-->|"SQL"| DB[("PostgreSQL 16\nagents, calls, call_events")]
  S <-->|"SQL"| DB
  IO -->|"agent:ID"| A["Consola del agente"]
  IO -->|"dashboard"| D["Panel de monitoreo"]
  A -->|"POST /calls/:id/claim"| API
```

- **El backend es el árbitro.** El frontend nunca decide quién gana; solo pide y muestra.
- **PostgreSQL es la fuente de verdad.** El estado vive en la base, no en memoria, así un reinicio del servidor no pierde llamadas y el sweeper retoma los timeouts.
- **Tiempo real:** el motor emite eventos a un bus interno y Socket.IO los reparte a dos salas: `dashboard` (monitoreo) y `agent:<id>` (cada consola).
- **Rastro completo:** toda transición queda en `call_events`, y el Panel la muestra como línea de tiempo de la llamada.

### Estados de una llamada

```
received -> ringing -> assigned -> completed
received -> ringing -> abandoned        (el prospecto cuelga sonando)
received -> ringing -> no_answer        (nadie aceptó en 30 s)
received -> queued -> ringing -> assigned -> completed
received -> queued -> no_agents         (nadie apareció en 15 s)
```

## API

| Método | Ruta | Qué hace |
|---|---|---|
| POST | `/calls` | Entrada de llamada (idempotente por `provider_call_id`) |
| POST | `/calls/:id/claim` | Un agente intenta quedarse la llamada (200 gana, 409 pierde) |
| POST | `/calls/:id/reject` | El agente rechaza; queda registrado |
| POST | `/calls/:id/hangup` | Termina la llamada |
| GET | `/calls/:id/events` | Línea de tiempo de la llamada |
| GET/POST | `/agents` | Lista y crea agentes |
| PATCH | `/agents/:id/status` | Disponible o desconectado |
| GET | `/agents/:id/state` | Estado y llamadas sonando de un agente |
| GET | `/dashboard` | Totales, agentes y últimas 50 llamadas |
| POST | `/demo/reset` | Vacía la base (solo fuera de producción) |

## Stack y por qué

- **TypeScript en Node con Fastify:** un solo lenguaje de punta a punta, tipos para las transiciones de estado y Fastify por su bajo costo por petición.
- **PostgreSQL:** el problema central es una carrera entre agentes, y un `UPDATE` condicional es la herramienta más simple y correcta para resolverla. Dar un candado en memoria no escalaría a más de una instancia.
- **Socket.IO:** reconexión, salas y detección de desconexión ya resueltas.
- **React + Vite:** un panel con actualización en vivo sin framework extra ni estado global.
- **Vitest y Docker Compose:** pruebas contra una base real y entorno reproducible con un comando.

Decisiones y alternativas descartadas: ver [`docs/decisiones.md`](docs/decisiones.md).

## Resultados de carga

Medidos desde el navegador contra el servidor local (el cliente comparte el límite de conexiones del navegador, así que es un piso, no un techo):

| Prueba | Llamadas | Aceptadas | Errores | p50 | p95 | p99 |
|---|---|---|---|---|---|---|
| Botón 100 | 100 | 100 | 0 | 341 ms | 429 ms | 444 ms |
| Botón 500 | 500 | 500 | 0 | 465 ms | 752 ms | 755 ms |

`npm run load` mide el motor y PostgreSQL sin HTTP de por medio. En las pruebas del desarrollo el límite fue el pool de conexiones (10 por defecto, `PG_POOL_MAX`). Resultado de la ejecución oficial con 500 agentes: _pendiente de anotar tras correr `$env:AGENTS="500"; npm run load`_.

## Limitaciones conocidas

- Una instancia del servidor. Con varias, el bus de eventos tendría que pasar a Redis pub/sub o a `LISTEN/NOTIFY`.
- La presencia asume un socket por agente (una pestaña). Dos pestañas del mismo agente se pisan.
- Si el servidor se cae entre guardar la llamada y distribuirla, queda en `received` hasta que se reintente.
- Un agente ocupado que pierde la conexión vuelve a disponible al terminar la llamada, no al desconectarse.
- Rechazar una llamada solo deja un evento `agent_rejected`; la llamada sigue sonando para los demás agentes.
- Los identificadores que no son UUID en rutas distintas de `/calls/:id/events` devuelven 500 en lugar de 400.
- `provider_connect_ms` es simulado; en producción lo daría el proveedor.
- Sin autenticación: cualquiera con acceso a la API puede actuar como un agente.

## Qué haría para producción

- Adaptadores de proveedor (Twilio, Telnyx) detrás de una interfaz común, con verificación de firma de los webhooks.
- Autenticación de agentes y de la API; tokens en el handshake del socket.
- Redis o `LISTEN/NOTIFY` para varias instancias; cola de trabajos para el sweeper.
- Reintentos con idempotencia de punta a punta, métricas (Prometheus) y alertas por cola y por tasa de no respuesta.
- Particionar `call_events` por fecha y mover el historial fuera de la base operativa.
- Cumplimiento: consentimiento, listas de no llamar y horarios permitidos antes de ofrecer una llamada (ver el documento del Reto 1).

## Herramientas de IA usadas

Claude (Anthropic) como guía técnica y programación en pareja. Cada pieza se ejecutó y probó localmente.