\# Decisiones de diseño – Ciclo de vida de una llamada



\## Cómo funciona

Entra una llamada, el backend busca agentes elegibles y disponibles y les

avisa a todos a la vez. El primero que acepta gana. A los demás se les corta

el timbre y se les avisa "ya fue tomada". El backend es el árbitro; el

frontend nunca decide.



\## Reglas

1\. Timbrado: 30 s (configurable). Sin respuesta -> no\_answer.

2\. Ganador: pasa a "ocupado" en el mismo instante en que gana.

3\. Liberación: vuelve a "disponible" al terminar la llamada.

4\. Fin: lo puede terminar el agente o el prospecto -> completed.

5\. Prospecto cuelga sonando: se corta el timbre a todos -> abandoned.

6\. Sin agentes: espera hasta 15 s (configurable) y si nadie se libera -> no\_agents.



\## Caminos de una llamada

1\. received -> ringing -> assigned -> completed

2\. received -> ringing -> abandoned

3\. received -> ringing -> no\_answer

4\. received -> queued -> ringing -> assigned -> completed

5\. received -> queued -> no\_agents

Finales (ya no cambian): completed, abandoned, no\_answer, no\_agents.



\## Por qué separar no\_answer y no\_agents

no\_answer: había agentes y nadie contestó (problema de personas/notificación).

no\_agents: no había a quién sonarle (problema de capacidad).

