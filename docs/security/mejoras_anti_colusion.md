# Prevención de colusión y abuso

Ver el [estado de las medidas](README.md) para distinguir lo implementado de lo propuesto. La detección de coincidencias, los avisos y las investigaciones ya tienen soporte en el código. Las fases y estimaciones siguientes sirven para priorizar futuras entregas. Ninguna señal aislada justifica una sanción automática.

## 0. Partidas y riesgos

En Primera los participantes apuestan fichas durante la mano. Los principales riesgos incluyen el uso de varias cuentas, la coordinación entre jugadores y los movimientos de saldo indebidos.

- **Multi-cuenta stalking:** un mismo humano crea varias cuentas para sentarse en la misma mesa e impulsar pote sin riesgo.
- **Colusión en mesa:** dos jugadores (no necesariamente multi-cuenta) intercambian señas de cartas o coordinan folds para miel-brillar a un tercero y repartirse ganancias.
  - **Chip dumping / soft-play:** un jugador A foldea deliberadamente a un jugador B para transferir fichas sin que B arriesgue su mano.
- **Pago-dumpster (Web):** desde la web se puede intentar comprar fichas con tarjetas robadas, recibir "depósito" y retirar inmediatamente.
- **Abuso de red/automatización:** spamear mensajes WebSocket, forzar resincronizar para revertir estado, usar herramientas externas.

Este roadmap cubre los cuatro frentes (multi-cuenta, colusión en directo, abuso de web y abuso de red).

---

## 1. Estado actual (qué se ha hecho del plan original)

### 1.1 Cuentas que comparten un navegador

La versión comercial en pruebas comprueba el identificador de confianza anterior al registrar uno nuevo tras verificar la cuenta. Solo el servidor puede llamar a `note_previous_device`. La función comprueba que el identificador pertenezca a otro jugador, siga vigente y sea de confianza. La tabla privada `integrity_device_pairs` guarda los dos identificadores de cuenta ordenados y la fecha de última coincidencia. El barrido descarta relaciones de 30 días o más. No se añade la cookie, la huella ni la dirección IP al aviso.

Un cambio de navegador, la eliminación de la cookie y los dispositivos ya vencidos pueden ocultar relaciones. Una familia puede compartir un equipo legítimamente. La coincidencia aporta contexto para revisar partidas en común. La verificación de acceso funciona aunque falle el registro de esta señal.

En una comprobación local del 28 de diciembre, se simuló un equipo compartido entre dos cuentas sintéticas después de una mano cerrada. Dos barridos produjeron un único aviso de dispositivo compartido. A 390 píxeles de ancho, el panel con segundo factor permitió abrir los dos historiales por separado sin desplazamiento horizontal ni cartas visibles. El ensayo parte de la señal almacenada. La rotación de la cookie se prueba en las acciones de autenticación.

En el [directorio comercial](../admin/ADMIN_TECHNICAL.md#admin-usersts), el indicador de uso compartido cuenta jugadores distintos en los últimos 30 días, aunque todavía no hayan coincidido en una partida. Para que el motor emita un aviso de colusión por esta señal sí debe haber partidas cerradas en común. Resolver una alerta conserva la señal hasta que vence. El panel muestra «Sin datos» si no consigue verificar el recuento.

### 1.2 Revisión de partidas cerradas

Cada dos horas, el [motor](../../apps/game-server/src/cron/antiCollusion.ts) solicita `scan_game_integrity()`. La [migración](../../supabase/migrations/20261228213124_game_integrity.sql) incluye una consulta compatible con la firma previa de `detect_potential_collusion`. Requiere el esquema comercial de recuperación E-008. Aplicar el esquema antes de desplegar el motor y la web.

El análisis toma siete días de partidas finalizadas. Usa la fecha de creación cuando falta la de cierre. Excluye manos anuladas y partidas con incidencias pendientes, canceladas, bajo revisión manual o cerradas por el administrador. Una partida reanudada que luego termina sí cuenta. En la [prueba de recuperación](../../supabase/tests/20261228213124_game_integrity.test.sql), una caída en revisión mantiene 12 de 15 manos compartidas. Solo después de reanudar y liquidar otra mano se alcanza 13 de 16 y se genera un aviso. Reconstruye cada asiento una sola vez a partir de movimientos confirmados o participantes registrados. Así incluye las manos que el motor cierra sin llenar `game_participants`. No consulta cartas ni el estado activo.

| Señal | Condición |
|---|---|
| Frecuencia | Diez o más partidas comunes y más del 80 % de las manos del jugador con menor participación. La comparación precede al redondeo. |
| Dispositivo | Relación vigente entre dos jugadores que compartieron al menos una partida cerrada. |
| Ganancias en una dirección | Al menos tres manos de dos participantes con ganancia neta de uno y pérdida del otro, sin resultados en sentido contrario. Se descuentan las comisiones y se excluyen ganancias que superen la pérdida de la contraparte. |
| Transferencias directas | Una o más entre ambos en siete días. Solo eleva la prioridad de otra señal. |
| Envíos por una tercera cuenta | Después de tres o más victorias en una dirección con premio confirmado, el ganador envía a una tercera cuenta y esta envía el mismo importe al otro jugador. Ambos envíos deben ocurrir dentro de la hora posterior al último premio. El importe debe caber en la ganancia neta acumulada de esas manos. |

Una señal genera una advertencia. Si coinciden varias, el aviso es crítico. El barrido registra la alerta y su auditoría de sistema en una sola transacción. Deduplica por pareja, día UTC de la última partida común y conjunto de señales. Una revisión posterior puede detectar una combinación nueva. Un fallo del análisis genera una alerta técnica como máximo una vez al día.

Para cada envío, el análisis cruza el recibo con su débito y abono confirmados. Verifica cuentas, contrapartes, importe, referencia y orden de los asientos. Si hay varias rutas por terceros, destaca la primera que se completó para esa pareja. El orden y los importes coincidentes no prueban el origen del dinero ni la intención de los jugadores.

En `/admin/server-log`, filtrar por **Colusión** y abrir los movimientos de cada cuenta. Las cuentas 1 y 2 corresponden a los jugadores. La cuenta 3, cuando aparece, intervino en los envíos y pudo no haber jugado. El aviso indica el sentido de los dos envíos. Contrastar los importes y la frecuencia con el tamaño de la comunidad y las mesas disponibles. Abrir una [investigación interna](../admin/ADMIN.md#11-investigaciones-internas) si procede. El monitor de notificaciones agrupa las alertas críticas recientes en un aviso interno para los administradores. Las alertas por sí solas no cambian el acceso ni el dinero.

**Cuándo cerrar o investigar.** Si los mismos siete jugadores completan diez partidas, se forman 21 parejas. El aviso aclara cuándo todas las coincidencias ocurrieron en mesas de siete. Si la frecuencia se explica por el grupo y no hay otros indicios, documentar el contexto y resolver el aviso. Si además se repite un dispositivo o aparecen movimientos relacionados, revisar los recibos y abrir un caso con los hechos comprobados. Un envío aislado no genera alerta. Una victoria en sentido contrario descarta la señal de ganancias unidireccionales en esa ventana.

En el [panel comercial](../admin/README.md#cómo-buscar-un-aviso-del-motor), registrar el resultado de la revisión. Para calibrar la frecuencia, consultar por separado la señal de mesas completas y el total de avisos de 30 días. Las señales se superponen. La vista cuenta avisos distintos en el total y mantiene separados los casos sin clasificar. Los avisos con información insuficiente y las investigaciones abiertas no acreditan fraude ni descartan indicios.

Antes de publicar el panel comercial, aplicar también las migraciones de [historial](../../supabase/migrations/20261229011030_admin_alert_feed.sql) y [revisión](../../supabase/migrations/20261229055336_collusion_reviews.sql). La consulta exige segundo factor, conserva las políticas de acceso y solo devuelve los identificadores de las dos o tres cuentas dentro de los metadatos de colusión. La [prueba de paginación](../../supabase/tests/20261229011030_admin_alert_feed.test.sql) cubre la búsqueda por cualquiera de los tres identificadores, avisos con la misma fecha y la resolución de un aviso entre páginas. La [prueba de navegador](../../e2e/admin-integridad.spec.ts) verificó en local que se encuentra el aviso crítico por el identificador de la segunda cuenta aun después de 250 avisos nuevos.

La [prueba SQL](../../supabase/tests/20261228213124_game_integrity.test.sql) reproduce dos motores concurrentes, rollback de la auditoría, permisos, umbral exacto, relaciones inválidas, notificación única y conciliación. La [medición de carga](../admin/seguimiento-rendimiento-summary-replays.md) documenta el coste local. Falta calibrar los umbrales y revisar los falsos positivos antes de considerar medidas adicionales.

### 1.3 Peticiones de sincronización de la mesa

En la versión local, [RoomLifecycleCommand](../../apps/game-server/src/rooms/commands/RoomLifecycleCommand.ts) comprueba que quien pide sincronizar sea la conexión vigente de un asiento conectado. Solo los jugadores que participan en la mano reciben sus cartas. Una cuenta que espera la siguiente mano recibe la configuración. La supervisión administrativa queda fuera de este canal.

[AntiCheatService](../../apps/game-server/src/services/AntiCheatService.ts) admite hasta diez peticiones de `request-resync` en cinco segundos y treinta en un minuto por conexión. Las ventanas son móviles. Solo cuentan las peticiones aceptadas. El motor conserva hasta treinta instantes por conexión en memoria y decide antes de reenviar la mano, sin esperar a Redis ni a la base. La reconexión validada dispone de su propio cupo. Una ráfaga de peticiones descartadas no prolonga la espera.

- El primer exceso registra una señal `resync_abuse` en `anti_cheat_events`. Se registra como máximo una por minuto y conexión. El motivo distingue una ráfaga de un exceso por minuto.
- Al exceder el máximo por minuto, el motor solicita además un aviso de categoría `anti_cheat` y gravedad `warning`. El registro deduplica los avisos de la cuenta en el mismo minuto UTC. Revisar la conectividad del jugador antes de atribuir intenciones.
- La señal y el aviso identifican la cuenta. Se omiten sala, partida, fase, cartas y datos del transporte. La columna obligatoria `session_id` recibe el texto `omitida`. Un fallo de escritura puede dejar el exceso sin registro. El límite sigue activo y las acciones de juego conservan su turno.

Las [pruebas del servicio](../../apps/game-server/src/services/__tests__/AntiCheatService.test.ts) cubren los bordes de ambas ventanas y los fallos de registro. El contador genérico de mensajes en Redis existe como auxiliar. Los topes anteriores solo se aplican a la petición de sincronización. No hay sanciones automáticas por estos avisos.

### 1.4 Límites de acceso y transferencias

En la rama comercial en pruebas, el [servidor web](../../apps/web/src/app/actions/anti-fraud.ts) cuenta los intentos por acción e IP. Para los trámites de la tabla añade una segunda comprobación. Las claves por titular se derivan con SHA-256 del teléfono normalizado o del identificador de cuenta. Tratar esas claves como datos sensibles. El contador incluye intentos válidos que terminan con éxito.

| Acción | Límite por IP | Segunda comprobación |
|---|---|---|
| Alta por teléfono o finalización con Google | 3 cada 5 min por vía | 21 por hora entre ambas vías por IP después de validar el formulario |
| Acceso con clave o verificación del código SMS | 5 por minuto por vía | 5 cada 5 min por teléfono y vía |
| Reenvío del código | 3 cada 5 min | 1 por minuto por teléfono |
| Inicio de recuperación | 3 cada 5 min | 3 cada 5 min por teléfono |
| Guardar clave | 5 cada 5 min | 5 cada 5 min por usuario de la sesión |
| Verificar passkey | 5 por minuto | 5 cada 5 min por titular del dispositivo identificado |
| Buscar destinatario desde la web | 30 por minuto | 10 por minuto por emisor, con otra comprobación compartida en SQL |
| Enviar desde la web | 10 por minuto | 10 por minuto por emisor, además de los topes diarios en SQL |

[Redis](../../apps/web/src/utils/redis.ts) incrementa y establece el vencimiento de la ventana en una sola operación. Repara un contador sin caducidad y conserva el vencimiento al repetir. Cada orden tiene un plazo de tres segundos. Si Redis falla, estas acciones usan hasta 10.000 contadores por proceso. En ese modo el cupo puede variar entre instancias y se pierde en un reinicio. Los controles que exigen un límite distribuido rechazan la solicitud cuando Redis no confirma. Las [reglas de transferencias](../finance/transferencias-protocolo.md#5-límites-y-anticolusión) se aplican también en PostgreSQL.

Los límites de alta son provisionales. El umbral horario equivale a tres mesas de siete jugadores. Antes de publicarlo, medir los rechazos en redes compartidas y verificar que el proxy entregue la IP del cliente. Estos contadores no identifican a una persona ni justifican bloquear a un grupo de jugadores.

### 1.5 Admin blindness

El admin no ve cartas privadas de partidas activas (regla de oro). Esto significa que el admin **no puede** revisar manualmente colusión en directo mirando las cartas de los sospechosos. El sistema anti-trampas es entonces fundamental: debe autoservir evidencia (replays, ledger, alerts) al admin para que investigue post-hoc sin ver el juego en vivo.

---

## 2. Lo que falta del plan original

### 2.1 Detección de colusión estructural en cascada (no implementado)

El plan original pedía **bloqueos pre-juego**:

- **Validación de Subredes IP:** bloquear a dos usuarios de la misma IP pública (o nodo VPN conocido) sentarse en la misma mesa.
  - **Falta:** no existe el checkeo en el matchmaker de Colyseus, ni tabla de nodos VPN conocidos, ni captura de IP pública del cliente al sentarse.

- **Fingerprinting de Dispositivos como sentencia:** la tabla `user_devices` existe, pero el matchmaker no la consulta antes de aceptar un join. Dos cuentas con mismo `device_id` pueden sentarse juntas libremente.
  - **Falta:** middleware/onJoin del `MesaRoom` que consulte `user_devices` y rechace si un dispositivo está representado dos veces en la misma sala.

**Coste estimado:** 2-3 días. Modifica `MesaRoom.onAuth` + nueva RPC `users_share_device(user_ids[])` + tests + policy.

### 2.2 Detección de traspasos de fichas

La versión comercial en pruebas analiza los resultados netos de partidas entre dos jugadores, transferencias directas y dos envíos por una tercera cuenta. El ensayo local del 29 de diciembre de 2026 (UTC) comparó 1.000 grupos sintéticos con tres victorias cada uno. Hubo 500 alertas críticas cuando la cuenta intermedia recibió antes de enviar y 500 advertencias por las victorias cuando los envíos ocurrieron en el orden inverso. Seis barridos de 113 a 140 ms conservaron una sola auditoría por grupo, 2.000 recibos, 19.000 asientos y los saldos. Queda evaluar la ventana de una hora y la frecuencia de coincidencias legítimas con casos revisados, además de estudiar cadenas más largas y acciones de juego tras el cierre.

### 2.3 Resolución automatizada "Zero Tolerance" (no implementado)

- **Inmovilización del Ledger:** NO existe el estado `locked` en `wallets`. Todas las wallets son igualmente operables. No hay forma de bloquear retiros/transferencias de un jugador sospechoso sin banearlo entero.
- **Baneo Inmediato por WebSocket:** el kick de Colyseus existe pero no hay automatismo. El ban se ejecuta desde la UI admin (`toggleBanStatus` en `admin-users.ts`), no desde el game server tras una señal.
- **Alerta de Nivel Escalable:** las alertas van a `server_alerts`, pero no hay un rol "Super Admin" con potestad de confiscar fondos. Hoy cualquier admin puede banear, pero la "confiscación" (cobrar el saldo a favor de la casa) no está modelada en el ledger.

**Coste estimado:**

- **Lock de wallets:** 1 día para añadir `is_locked boolean not null default false` a `wallets` + RLS que niegue INSERT en `ledger` desde esa wallet + UI para lock/unlock.
- **Auto-kick del game server:** 2-3 días para que cuando `AntiCheatService.recordSignal` detecta strike grave, llamar a `client.kick(4001, "Suspended for ToS violation")` de `MesaRoom` + crear `banned_session` en Redis con TTL.
- **Confiscación de saldo:** 1-2 sprints. Requiere diseño del ledger (¿tipo `confiscation`?, ¿quién firma el crédito a la casa?) y conversación con producto/legal.

---

## 3. Propuestas adicionales

Estos son frentes nuevos que surgieron al auditar el código:

### 3.1 Página de investigación de fraude consolidada `/admin/fraud`

Hoy el KPI del dashboard solo lleva a `/admin/users?q=fraud` (filtro de multi-cuenta). El admin necesita una vista consolidada que cruce **todas** las señales:

- Multi-cuenta por dispositivo (`user_devices`).
- Multi-cuenta por IP (Nuevo § 3.6).
- Pares de colusión (`detect_potential_collusion` resultados).
- Eventos anti-cheat (`anti_cheat_events`) por jugador.
- Discrepancias ledger-wallet (`AlertService.discrepancy`).

La página `/admin/fraud` debería ser un dashboard con:

- **Tab de cuentas sospechosas** (multi-cuenta + colusión) con score de riesgo por jugador (Ver § 3.4).
- **Tab de eventos anti-cheat** recientes agrupados por jugador.
- **Tab de discrepancies financieras** (alerts critical con `category: 'discrepancy'`).
- **Cada item enlaza al perfil del jugador** (`/admin/users/[id]`), al histórico de partidas y a la creación de disputa.

El KPI del dashboard principal pasaría de apuntar a `/admin/users?q=fraud` a apuntar a `/admin/fraud`.

**Coste estimado:** 1-2 semanas para tener la primera versión usable (query multi-tabla + tabla de scores + UI Bounded). La versión final con 3 tabs + scoring y drill-down 2-3 sprints.

### 3.2 Score de riesgo por jugador (Player Risk Score)

Cada jugador debería tener un score de riesgo 0-100 que agregue señales:

- Dispositivos compartidos con otros jugadores (+20 c/perfil compartido, +10 por perfil extra).
- Pares de colusión detectados (+25 por par con overlap >80%).
- Eventos anti-cheat acumulados (+5 por cada 10 señales `warning`, +15 por cada `critical`).
- Discrepancia ledger-wallet (+30 si tiene discrepancia >0 activa).
- Retiros recientes superiores a depósitos (+10 si `withdrawals_total > deposits_total * 1.5` en últimos 30 días).

El score se muestra en `/admin/users` como badge y en el nuevo `/admin/fraud` como columna ordenable. Permite al admin priorizar quién investigar primero.

**Implementación:** RPC nueva `compute_player_risk_score(user_id)` que calcule en vivo, o columna `risk_score` en `profiles` recalculada por cron. RPC en vivo es másutm_actual para dev pero más cara por request; columna + cron es más escalable pero se puede quedar desactualizada.

**Coste estimado:** 3-5 días (RPC + cron de recálculo + UI badge).

### 3.3 Avisos al administrador

El monitor de entrega ya cubre los avisos críticos en la bandeja administrativa. La notificación contiene una indicación para consultar el registro. Cualquier canal externo adicional requiere decidir antes los destinatarios, la frecuencia, la privacidad y el tratamiento de fallos.

### 3.4 Sistema de strikes acumulativos con auto-ban temporal

El `AntiCheatService` guarda señales pero no aplica consecuencias. Necesitamos:

- **Strike counter por jugador** en Redis con TTL de 7 días (resetea si no reincide en el periodo).
- **Umbrales configurables** (por settings, no hardcodeados):
  - 3 strikes `warning` en 24h → kick con aviso "Comportamiento sospechoso" + alerta al admin.
  - 3 kicks en 7 días → ban temporal 24h automático.
  - 1 strike `critical` → ban temporal 1h instantáneo.
  - 2 strikes `critical` en 30 días → ban permanente escalado a admin.
- **Apelación:** el ban temporal_deck tiene campo `reason` y `expires_at`. El jugador recibe mensaje en `/login` con el motivo y link a soporte.

**Coste estimado:** 1 semana. Implementa en `MesaRoom` onMessage + hook nuevo en `AntiCheatService.processMessage` que decida si kickear. Tabla `player_suspensions` nueva + RLS.

### 3.5 Validación de IP/subredes en el matchmaker

- Capturar IP pública del cliente al conectar al `MesaRoom` (si no se captura ya).
- Consultar `server_alerts` o Redis para ver si la IP está en blacklist de nodos VPN conocidos.
- Rechazar `onJoin` con código 4003 si la IP matchea un nodo bloqueado.

**Coste estimado:** 2-3 días. Tabla `blocked_ips` (CIDR + motivo) + integración en `onAuth`. Combinable con § 2.1.

### 3.6 Detección de multi-cuenta por IP (no solo por dispositivo)

El fingerprint de navegador es fácil de evadir (incognito, limpiar localStorage, browser distinct). La IP pública es harder. añadimos:

- Capturar IP del cliente al crear cuenta y al iniciar sesión (control `client_ips` con tabla de histórico `login_events`).
- Detectar dos cuentas que comparten IP en los últimos 30 días (no es muy restrictivo — pueden ser hermano/hermana mismo WiFi — pero está como marca amarilla).
- Score más bajo que dispositivo compartido (+10 vs +20).

**Coste estimado:** 1-2 días. Tabla `login_events` + RPC que aggregue.

### 3.7 Revisión post-partida de chip dumping por heurística (sin ML)

Mientras no entremos en ML, implementamos heurística post-game:

- RPC `analyze_game_for_chip_dumping(game_id)` que revisa el `game_timeline` (del replay) y aplica reglas:
  - Si un jugador foldea una mano con equity >= 0.7 (según ranking de Primera) cuando el pote es > X% del bankroll y no hay raise enemigo → flag de fold sospechoso.
  - Si un jugador foldea systematicamente al mismo oponente en 3+ partidas → flag de soft-play.
- Salida: lista de partidas con flag `chip_dumping_possible`/`softplay_possible`.
- El admin las ve en `/admin/disputes` con un badge `AUTO-FLAG`.

**Coste estimado:** 1-2 sprints. Requiere acceso a `game_timeline` estructurado (campos de acción, jugador, pote, equity estimada). Si la equity no se está calculando hoy, hay que añadirla o estimarla via heurística de Primera.

### 3.8 Calibrar los límites por cuenta

Los [límites de la rama comercial](#14-límites-de-acceso-y-transferencias) tienen pruebas locales. En un ensayo aislado, Redis admitió 10 de 500 solicitudes simultáneas al mismo contador. Al pausar Redis se comprobó tanto la denegación de los controles estrictos como el respaldo local. Antes del piloto, comparar las tasas agregadas de rechazo por vía, los reenvíos de SMS y las altas completadas en redes compartidas. Evitar incluir teléfonos, códigos y direcciones en la evidencia.

### 3.9 KYC opcional para mesas VIP

Si un jugador quiere jugar en mesas de entrada >= $500K, requerir verificación de identidad:

- Foto del documento + selfie (puede usar servicio externo como Cloudflare Turnstile + un proveedor KYC).
- Check si dos cuentas NO comparten documento (no solo dispositivo).

**Coste estimado:** depende del proveedor; 2-4 sprints si integramos un proveedor. **Solo vale la pena si la escala lo justifica.** Hoy es sobre-ingeniería para el volumen actual.

### 3.10 Reabrir el concepto de "Super Admin" con potestad de confiscación

El plan original habla de un Super Admin que puede confiscar saldo a favor de la casa. Eso requiere:

- Rol `super_admin` en `profiles`.
- Acción RPC `confiscate_balance(user_id, reason)` que:
  - Verifica que el caller es `super_admin`.
  - Bloquea la wallet (`is_locked`).
  - Inserta una fila en `ledger` con `type: 'confiscation'`, `direction: 'debit'`, `metadata: { confiscation_reason, recipient: 'house' }`.
  - Crea registro en `admin_audit_log` con acción `SUPER_ADMIN_CONFISCATION`.
  - Muestra la confiscación en el histórico del jugador y en el ledger global.

**Coste estimado:** 1 sprint. Incluye modelar el `type: 'confiscation'` en ledger + UI para super admin + auditoría.

### 3.11 Telemetría de rendimiento de la detección

Lo que no se mide no se puede mejorar. Necesitamos métricas cómo:

- Falsos positivos del detector de colusión (cuántos pares detectados llevan a ban real).
- Latencia del cron (cuánto tarda en detectar tras el juego que disparó la alerta).
- Ratio de señales anti-cheat por jugador por hora.
- Distribución de severidades.

Publicarlas en el dashboard admin en una sub-ruta `/admin/anti-cheat/telemetry`. Reás que simple vista de counter.

**Coste estimado:** 2-3 días (dashboards de KPIs ya existentes).

---

## 4. Plan de ejecución priorizado

### Fase 1. Validar las señales disponibles

1. El clon comercial entregó la alerta crítica al panel con segundo factor. Se verificaron la búsqueda por cualquiera de las cuentas en SQL y la apertura auditada de una investigación desde el navegador.
2. La mesa llena y los resultados en sentido contrario tienen pruebas de control. El resumen separa los resultados en mesas completas. Falta medirlos con revisiones reales en la edición que incorpore el detector.
3. Los límites por cuenta, red y emisor se ensayaron en local. Queda comprobar el entorno de publicación y calibrar las cuotas.

### Fase 2. Consolidar las investigaciones

4. Desde el aviso se accede a las cuentas y al expediente vinculado. Evaluar si hace falta agrupar varios avisos en una sola investigación.
5. Medir el valor de agrupar señales adicionales sin identificar hogares o conexiones compartidas como infracciones.
6. Someter cualquier restricción de acceso o dinero a una decisión de producto, con revisión y reversión documentadas.

### Fase 3. Calibrar el análisis posterior a la partida

7. Los recuentos por señal y motivo de cierre se comprobaron con casos sintéticos. Contrastar las rachas y los envíos por terceros con el resultado final de los expedientes reales antes de cambiar umbrales.
8. Evaluar el análisis de decisiones sobre partidas cerradas solo si el historial disponible permite distinguirlas de jugadas legítimas.

### Fase 4 (no priorizar hasta tener volumen) — "ML + legal + KYC"

11. **2.2 ML de chip dumping en directo** —.RowStyle solo si el volumen de partidas justifica ML (millones de manos).
12. **3.10 Super Admin + confiscación** — requiere conversación legal + producto.
13. **3.9 KYC para mesas VIP** — si el movimiento real crece.
14. **2.3.3 Alerta escalable con potestad de confiscación** — depende de § 3.10.

---

## 5. Riesgos transversales

- **Falsos positivos**: los jugadores legítimos pueden ser kickeados sin querer. Es crítico en el strike-counter: el "fails open" del `AntiCheatService` actual debe mantenerse para rate-limit (mejor permitir que desconectar un juego), pero el strike counter debe ser conservador (los "critical" must exigir evidencia muy sólida).
- **Admin blindness**: el admin no puede revisar manualmente colusión en directo. El sistema anti-trampas es la única vía de detectar. Nunca debe pedir al admin "mira las cartas de A y B" — eso rompe la regla de oro.
- **Rendimiento del RPC de colusión**: currently threshold 10 + 7 días. Si la base crece, el `JOIN` entre `game_participants` p1 x p2 puede ser costoso. Hay que medir. Si tarda >5s, mover a nightly materialized view con refresh incremental.
- **Privacy del fingerprint de dispositivo**: capturar fingerprint exacto solo de navegador, no de datos personales. La RLS ya limita solo el admin a verlo. Validar con GDPR/ley de protección de datos colombiana si se escala a servicios externos.
- **Idempotencia**: bans auto deben tener `ban_id` único para no duplicar. Si un strike counter se incrementa dos veces por la misma señal (por retry de Redis), un jugador legítimo se va a ban. Usar `claim` + `seen` table.
- **Multi-cuenta por IP sin falsos**: familia misma casa, cyber café, WiFi público. No debe auto-banear. Solo marcar como flag amarillo.

---

## 6. Trabajo relacionado a revisar al implementar

Cualquier fase que se ejecute debe actualizar:

- `docs/admin/ADMIN_SECURITY.md` — políticas de bloqueo de wallets, auto-ban, confiscación.
- `docs/admin/ADMIN_TECHNICAL.md` — nuevas RPCs, tablas, server actions.
- `docs/admin/README.md` — cualquier página nueva en `/admin/fraud` o `super_admin`.
- Esta documentación — mover los puntos completados de "Falta" a "Hecho".

---

## 7. KPIs del propio sistema anti-trampas (para el dashboard `/admin/anti-cheat/telemetry`)

- **Detección rate (día):** pares de colusión detectados por día + señales anti-cheat por día.
- **Latencia de detección:** tiempo medio entre la partida y el alert de colusión.
- **Tiempo de respuesta del admin:** tiempo medio entre alerta generada y acción tomada (ban/disputa).
- **Ratio falsos positivos:** acciones tomadas contra jugadores con score que resultaron no ser fraude (requiere feedback loop, ver § 3.9 台).
- **Wallets locked count:** cuántas wallets están bloqueadas y por cuánto tiempo.
- **Auto-bans ejecut:** strikes auto-ban temporales ejecutados per día.
- **Score distribution:** distribución de risk scores de todos los jugadores (histograma).

---

## 8. Regla de mantenimiento de este documento

- Si se implementa cualquier fase, mover los items de la lista "Falta" a "Hecho" con commit hash referenciando la migración+PR.
- Si se descubre una nueva forma de trampa (no prevista aquí), añadirla en § 0 con su contexto antes de cualquier implementación.
- Si cambia la regla de admin blindness o el modelo de confiscación, revisar § 5.
- Si un proveedor KYC entra, añadir § de proveedores y dependency audit.

---

## 9. Resumen operativo

El análisis comercial en pruebas prioriza señales que se pueden contrastar con movimientos y partidas cerradas. La revisión humana decide si se abre una investigación. Las propuestas de sanción automática, bloqueo de fondos y evaluación por IP siguen fuera de la implementación. El piloto Beta 1 tiene un protocolo de dinero y una validación independientes.
