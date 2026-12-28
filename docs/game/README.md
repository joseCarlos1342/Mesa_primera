# Juego

El servidor decide el reparto, los turnos y las liquidaciones. Las reglas aplicables son las de la rama que se va a probar. Al citar un escenario, indicar la edición y la revisión.

| Consulta | Guía |
|---|---|
| Orden y transiciones | [Fases del motor](phases.md) |
| Comportamiento, excepciones y pruebas pendientes | [Escenarios de juego](GAME_SCENARIOS.md) |
| Cambios de cada versión | [Versionado del motor](MESA_VERSIONS.md) |
| Pruebas necesarias para publicar | [Certificación](../testing/TESTING.md#evidencia-de-navegador-y-cierre) |

La desconexión de un jugador conserva su plaza durante 60 segundos. Tras una caída del servidor, [E-008](GAME_SCENARIOS.md#e-008-crash-recovery-con-roster-bloqueado) permite esperar hasta 120 segundos a todos los participantes y reanudar desde una captura verificada. Está apagado por defecto. En ambas situaciones, el motor debe preservar los movimientos ya confirmados y evitar pagos duplicados.

El [archivo de auditorías](../archive/audits/README.md) conserva el plan original, decisiones anteriores y propuestas de arquitectura. Consultar el [estado por edición](../README.md) para los siguientes pasos.
