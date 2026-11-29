# Decisiones de diseño

## Cómo funciona

Entra una llamada, el backend busca los agentes elegibles (misma campaña, mismo producto y estado disponible) y les avisa a todos a la vez. El primero que acepta gana. A los demás se les corta el timbre y se les avisa que la llamada ya fue tomada. El backend es el árbitro; el frontend nunca decide.

## Reglas del ciclo de vida

1. Timbrado: 30 s (`RING_TIMEOUT_SECONDS`). Sin respuesta pasa a `no_answer`.
2. Ganador: el agente pasa a ocupado en la misma transacción en que gana.
3. Liberación: el agente vuelve a disponible cuando termina la llamada.
4. Fin: lo puede terminar el agente o el prospecto, y queda en `completed`.
5. Si el prospecto cuelga mientras suena, se corta el timbre a todos y queda en `abandoned`.
6. Sin agentes elegibles: espera en cola hasta 15 s (`QUEUE_TIMEOUT_SECONDS`). Si no aparece nadie, pasa a `no_agents`.

## Caminos de una llamada

1. `received` -> `ringing` -> `assigned` -> `completed`
2. `received` -> `ringing` -> `abandoned`
3. `received` -> `ringing` -> `no_answer`
4. `received` -> `queued` -> `ringing` -> `assigned` -> `completed`
5. `received` -> `queued` -> `no_agents`

Estados finales (ya no cambian): `completed`, `abandoned`, `no_answer`, `no_agents`.

## Decisiones y por qué

### El árbitro es un UPDATE condicional en PostgreSQL
Reclamar una llamada es `UPDATE calls SET status = 'assigned', agent_id = $1 WHERE id = $2 AND status = 'ringing'`. Si dos agentes aceptan a la vez, la base de datos ordena los intentos: uno modifica la fila y el otro ve 0 filas afectadas y recibe 409.
- **Descartado: bloqueo en memoria (mutex).** Funciona con una instancia y se rompe con dos. Con el UPDATE condicional el árbitro escala porque vive en la base de datos.
- **Descartado: `SELECT ... FOR UPDATE`.** Obliga a leer y luego escribir con la fila bloqueada, que es más lento y no aporta nada aquí.

### Reclamar y marcar al agente ocupado van en una sola transacción
Así nunca existe una llamada asignada a un agente que sigue "disponible", ni al revés. Además, el reclamo exige que el agente haya sido notificado de esa llamada (evento `agent_notified`) y que esté disponible. Un agente desconectado o no elegible recibe 409.

### Idempotencia en la entrada
`provider_call_id` es `UNIQUE` y el insert usa `ON CONFLICT DO NOTHING`. Los proveedores reenvían webhooks; el mismo evento diez veces crea una sola llamada y las nueve repeticiones se responden como duplicadas, sin efectos.

### Rastro de eventos (`call_events`)
Cada transición (`call_received`, `agent_notified`, `claim_won`, `claim_lost`, `ring_timeout`, etc.) queda como una fila con `clock_timestamp()`. Es la base de la medición de latencia y de la línea de tiempo del panel, y permite reconstruir qué pasó con cualquier llamada.

### El estado vive en la base, no en memoria
Los temporizadores no son `setTimeout` por llamada. Un barredor (sweeper) corre cada segundo y consulta qué llamadas vencieron. Si el servidor se reinicia, retoma desde la base sin perder timeouts. Es más simple y más robusto que miles de temporizadores en memoria.

### Cola solo cuando no hay nadie elegible
Una llamada queda en `queued` únicamente si, al entrar, ningún agente elegible está disponible (todos ocupados, desconectados o inexistentes). Si hay agentes libres, suena de inmediato. El barredor revisa las llamadas en cola: si aparece un agente elegible, la hace sonar; si pasan 15 s, la cierra como `no_agents`. Se separa `no_agents` de `no_answer` porque son problemas distintos: capacidad (no había a quién sonarle) frente a personas o notificación (había agentes y nadie contestó).

### Presencia con Socket.IO
Abrir la consola de un agente lo deja disponible. Si su socket se cae, pasa a desconectado, y sus intentos de aceptar se rechazan. Esto cubre el escenario 3 sin un temporizador de latido propio.

### Pool de conexiones acotado
El pool es de 10 por defecto (`PG_POOL_MAX`). Un incidente real durante el desarrollo: registrar eventos con una conexión distinta a la de la transacción causaba falta de conexiones (pool starvation). Ahora los eventos del reclamo usan la misma conexión de la transacción. Con carga alta el pool es el cuello de botella; está documentado y es configurable.

### Los eventos salen por un bus interno
El motor emite en un `EventEmitter` y Socket.IO lo reparte a las salas `dashboard` y `agent:<id>`. Se agrupan las actualizaciones del panel para no saturarlo. Es la pieza que se cambiaría por Redis pub/sub o `LISTEN/NOTIFY` para escalar a varias instancias.

### Una pestaña, un agente
La presencia asume un solo socket por agente. Es una simplificación consciente del MVP.

## Lo que no se hizo a propósito

- Autenticación y roles: fuera del alcance del MVP; se describe en "Qué haría para producción" del README.
- Reasignación tras un rechazo: el rechazo se registra, y la llamada sigue sonando para los demás.
- Integración real con un proveedor: las llamadas se simulan por HTTP con la misma forma que enviaría un webhook.
