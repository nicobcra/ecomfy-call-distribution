# Distribución de llamadas en tiempo real
 
MVP del Reto 2 de la prueba técnica Fullstack de Ecomfy. Recibe llamadas entrantes (simuladas, como las enviaría un proveedor telefónico), las ofrece a todos los agentes elegibles a la vez y garantiza que **solo uno** se quede con cada llamada, aunque varios acepten en el mismo instante. Un panel muestra todo en tiempo real.
 
El Reto 1 (estrategia de contactabilidad de leads) está en [`docs/Reto1_Contactabilidad_Ecomfy.docx`](docs/Reto1_Contactabilidad_Ecomfy.docx).
 
## Qué está implementado y qué es propuesta
 
**Implementado (Reto 2, todo en este repositorio):**
- Gestión de agentes: crear, listar, cambiar estado, asociar a campañas y verticales.
- Entrada de llamadas simulada, idempotente por `provider_call_id`.
- Motor de distribución en tiempo real con asignación única en PostgreSQL.
- Registro de eventos con marca de tiempo, barrido de timeouts y cola.
- Panel de monitoreo y consola de agente con actualización en vivo.
- Los 6 escenarios obligatorios, con pruebas automáticas y script de carga.
**Solo propuesto (no implementado):**
- Todo el Reto 1 (documento en `docs/`).
- Integración con un proveedor real (Twilio, Telnyx): se explica más abajo, no está conectada.
- Varias instancias del servidor (Redis o `LISTEN/NOTIFY`), autenticación y métricas de producción.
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
 
## Supuestos
 
El enunciado deja algunos puntos abiertos. Estos son los que tomé:
 
- No hay proveedor telefónico real: `POST /calls` hace las veces del webhook del proveedor.
- Una llamada es elegible para un agente si el agente está disponible, pertenece a la campaña de la llamada y atiende su producto o vertical.
- Una llamada pasa a cola solo si, al llegar, no hay ningún agente elegible.
- Una llamada suena como máximo 30 s (`RING_TIMEOUT_SECONDS`) y espera en cola como máximo 15 s (`QUEUE_TIMEOUT_SECONDS`).
- El tiempo que tarda en conectar el proveedor (`provider_connect_ms`) es simulado.
- Cada agente tiene una sola consola abierta (un socket).
- No hay autenticación: el MVP no la necesita para demostrar la distribución.
## Ciclo de vida de una llamada
 
- **Cuánto suena:** 30 s. Si nadie la acepta, pasa a `no_answer`.
- **Agente que gana:** pasa a ocupado en la misma transacción en la que reclama la llamada, y vuelve a disponible cuando la llamada termina.
- **Cómo termina:** con `POST /calls/:id/hangup`, y queda `completed`.
- **Si el prospecto cuelga sonando:** la llamada pasa a `abandoned` y se cancelan los intentos restantes.
- **Sin agentes elegibles:** pasa a `queued`; si aparece uno, suena, y si pasan 15 s sin agente, termina como `no_agents`.
```
received -> ringing -> assigned -> completed
received -> ringing -> abandoned        (el prospecto cuelga sonando)
received -> ringing -> no_answer        (nadie aceptó en 30 s)
received -> queued -> ringing -> assigned -> completed
received -> queued -> no_agents         (nadie apareció en 15 s)
```
 
## Los 6 escenarios obligatorios
 
| # | Escenario | Dónde se demuestra | Cómo se garantiza |
|---|---|---|---|
| 1 | Dos agentes aceptan a la vez | Escenarios, botón 1; `claim.test.ts` (20 agentes, 30 rondas) | Un único `UPDATE ... WHERE status = 'ringing'`; la base de datos ordena los intentos y solo uno modifica la fila. Los demás reciben 409 |
| 2 | Alta concurrencia | Escenarios, botones 100 y 500; `npm run load` | Reclamo transaccional corto, índices y pool de conexiones |
| 3 | Un agente se desconecta | Escenarios, botón 3; `scenarios.test.ts` | Al cerrarse su socket pasa a desconectado; un agente desconectado no puede reclamar (409) |
| 4 | Latencia | Escenarios, botón 4 | Cada paso queda en `call_events` con `clock_timestamp()` y se mide entre eventos |
| 5 | Webhooks duplicados | Escenarios, botón 5; `scenarios.test.ts` | `provider_call_id UNIQUE` con `ON CONFLICT DO NOTHING`: el mismo evento diez veces crea una sola llamada |
| 6 | Ningún agente disponible | Escenarios, botón 6; `scenarios.test.ts` | La llamada espera en cola. Si aparece un agente elegible, suena; si pasan 15 s, termina como `no_agents` |
 
### Escenario 2: qué pasa si el tráfico crece
 
El reclamo es una transacción corta (un `UPDATE` condicional y el cambio de estado del agente), por lo que el costo por llamada es bajo y no hay candados en memoria. El cuello de botella medido es el pool de conexiones a PostgreSQL (10 por defecto, `PG_POOL_MAX`). Con más tráfico, el orden sería: subir el pool, mover el panel a lecturas de réplica, y pasar a varias instancias del servidor, para lo cual el bus de eventos tendría que ser Redis pub/sub o `LISTEN/NOTIFY` (hoy es interno al proceso). La asignación única no cambia al escalar, porque la garantiza la base de datos y no el servidor.
 
### Escenario 3: desconexión de un agente
 
- **Antes de aceptar:** al cerrarse el socket, el agente disponible pasa a desconectado y deja de ser elegible. No puede reclamar la llamada (recibe 409). La llamada sigue sonando para los demás; si nadie la toma, el barrido la marca `no_answer`.
- **Justo después de aceptar:** la asignación ya está confirmada en la base de datos, así que no se pierde ni se duplica, y el agente queda ocupado hasta que la llamada termine. Ese agente no se pasa a desconectado en ese momento; vuelve a disponible al terminar la llamada. Limitación conocida: no hay reasignación automática si el agente nunca vuelve.
### Escenario 4: dónde se toma cada marca de tiempo
 
Cada evento se guarda en `call_events` con `clock_timestamp()` de PostgreSQL, no con la hora del servidor de aplicación, para que todos los puntos usen el mismo reloj. Los puntos del recorrido de una llamada son:
 
1. **Recepción:** cuando se guarda la llamada (`POST /calls`).
2. **Elegibles calculados:** cuando el motor decide a quién ofrecérsela.
3. **Notificación por agente:** un evento `agent_notified` por cada agente, cuando se emite por Socket.IO.
4. **Intento de reclamo:** cuando llega `POST /calls/:id/claim`.
5. **Asignación:** cuando el `UPDATE` condicional confirma al ganador.
6. **Fin:** cuando la llamada termina o se cancela.
Con eso se mide: tiempo hasta la asignación (3 a 5), diferencia entre agentes en recibir la notificación (entre eventos `agent_notified` de la misma llamada) y tiempo que timbró. Para optimizar miraría el percentil 95 de cada tramo y no el promedio, porque una cola lenta se esconde en el promedio. En producción se sumaría la marca del proveedor (`provider_connect_ms`, hoy simulada) para separar lo que tarda la red telefónica de lo que tarda el sistema propio.
 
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
## Cómo conectar un proveedor real (Twilio, Telnyx)
 
La lógica de negocio no conoce al proveedor. Cada proveedor sería un adaptador con la misma interfaz, y el motor solo habla con esa interfaz.
 
- **Entrada:** el adaptador recibe el webhook del proveedor (en Twilio, la llamada entrante con su `CallSid`; en Telnyx, el evento de llamada iniciada), verifica la firma y lo convierte a un evento propio: `provider_call_id`, número de origen, campaña y vertical. Hoy `POST /calls` ya recibe ese evento propio, por lo que el simulador es equivalente a un adaptador.
- **Salida:** el motor pide acciones genéricas (conectar a un agente, colgar, rechazar) y el adaptador las traduce a la API del proveedor.
- **Duplicados:** los proveedores reenvían webhooks. El motor ya descarta el mismo `provider_call_id` con una restricción única, así que repetir un evento no crea otra llamada.
- **Cambiar de proveedor:** significa escribir un adaptador nuevo y configurarlo, sin tocar el motor, la base de datos ni el frontend.
- **Configuración:** cada adaptador necesitaría sus credenciales y la URL pública del webhook como variables de entorno. No están en `.env.example` porque no hay integración real.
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
 
## Panel: métricas adicionales y por qué
 
Además del mínimo que pide el enunciado, el Panel muestra métricas para operar el sistema y notar que algo falla:
 
- **Llamadas en cola ahora:** si crece, hay llamadas entrando sin agentes elegibles; es la señal más temprana de falta de capacidad.
- **Llamadas timbrando ahora:** si se queda alta, los agentes no están respondiendo.
- **Llamadas en curso ahora:** mide la carga real de los agentes.
- **Llamadas ofrecidas frente a aceptadas, por agente:** un agente al que se le ofrecen muchas llamadas y acepta pocas puede estar mal configurado o ausente.
- **Línea de tiempo por llamada:** al abrir una llamada se ven sus eventos con la hora de cada uno, para ver dónde se pierde el tiempo.
## Stack y por qué
 
- **TypeScript en Node con Fastify:** un solo lenguaje de punta a punta, tipos para las transiciones de estado y Fastify por su bajo costo por petición.
- **PostgreSQL:** el problema central es una carrera entre agentes, y un `UPDATE` condicional es la herramienta más simple y correcta para resolverla. Un candado en memoria no escalaría a más de una instancia.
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
 
`npm run load` mide el motor y PostgreSQL sin HTTP de por medio. En las pruebas del desarrollo el límite fue el pool de conexiones (10 por defecto, `PG_POOL_MAX`).
 
Ejecución oficial con 500 llamadas, 500 agentes y 5 reclamos por llamada (`$env:AGENTS="500"; npm run load`, pool de 10 conexiones):
 
| Etapa | Total | Rendimiento | p50 | p95 | p99 | Máx |
|---|---|---|---|---|---|---|
| Entrada de llamadas (recibir y notificar) | 2058 ms | 243 llamadas/s | 1506 ms | 2004 ms | 2052 ms | 2056 ms |
| Reclamos concurrentes (2500 intentos) | 1928 ms | 1297 intentos/s | 938 ms | 1829 ms | 1908 ms | 1924 ms |
 
Invariantes verificados al final: 445 llamadas asignadas, 445 agentes ocupados y 445 eventos `claim_won`; 0 agentes con dos llamadas y 0 llamadas con dos ganadores. Resultado: `CONSISTENTE`.
 
**Por qué ganaron 445 y no 500.** Por cada llamada, 5 reclamos parten de agentes elegidos al azar entre los 500 (`Math.random()` en `scripts/load-test.ts`). Un agente que ya ganó otra llamada está ocupado y no puede reclamar otra, así que a algunas llamadas les tocaron solo reclamantes ocupados y quedaron sin ganador. Es el comportamiento correcto: 445 asignadas = 445 agentes ocupados = 445 eventos `claim_won`, sin duplicados.
 
**Cómo leer las latencias.** Las 500 llamadas se lanzan a la vez sobre un pool de 10 conexiones, de modo que buena parte del p50 es tiempo en fila esperando una conexión y no trabajo del motor. Subir `PG_POOL_MAX` las baja.
 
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