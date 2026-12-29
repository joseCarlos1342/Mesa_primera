# Mejoras Futuras: Sistema Anti-Trampas Avanzado para Mesa Primera

> Este es el roadmap maestro para todas las medidas anti-trampas de la plataforma: multi-cuenta, colusión, chip dumping, ban real-time y score de riesgo. Recopila lo que ya se ha hecho, lo que falta del plan original (`mejoras_anti_colusion.md` ya implementado parcialmente) y nuevas medidas resultado de revisar el código actual.

El sistema actual tiene fragmentos dispersos de anti-trampas, pero no hay un motor coherente: la colusión se chequea con un cron cada 2 horas, el `AntiCheatService` solo hace rate-limiting y registro post-hoc, el "fraude" del dashboard solo es multi-cuenta por fingerprint, y nada bloquea a un jugador sospechoso de seguir jugando. Este documento es el plan para consolidar todo en un sistema accionable.

## 0. Mesa Primera: cómo juega y dónde se puede hacer trampa

Mesa Primera es un juego de cartas con apuestas (Primera), dominó, parqués y más. En Primera los jugadores apuestan fichas en rondas con un pote. Las formas de trampa más relevantes:

- **Multi-cuenta stalking:** un mismo humano crea varias cuentas para sentarse en la misma mesa e impulsar pote sin riesgo.
- **Colusión en mesa:** dos jugadores (no necesariamente multi-cuenta) intercambian señas de cartas o coordinan folds para miel-brillar a un tercero y repartirse ganancias.
  - **Chip dumping / soft-play:** un jugador A foldea deliberadamente a un jugador B para transferir fichas sin que B arriesgue su mano.
- **Pago-dumpster (Web):** desde la web se puede intentar comprar fichas con tarjetas robadas, recibir "depósito" y retirar inmediatamente.
- **Abuso de red/automatización:** spamear mensajes WebSocket, forzar resincronizar para revertir estado, usar herramientas externas.

Este roadmap cubre los cuatro frentes (multi-cuenta, colusión en directo, abuso de web y abuso de red).

---

## 1. Estado actual (qué se ha hecho del plan original)

### 1.1 Uso de un mismo navegador en dos cuentas

Una vez que Auth verifica al jugador, se registra el dispositivo de confianza y se confirma la sesión. Al sustituir la cookie, la web programa la comprobación del identificador anterior para después de responder al jugador. Un fallo en esa tarea deja constancia técnica y permite continuar el acceso.

Solo el servidor puede invocar `note_previous_device`. La base exige que el identificador anterior esté vigente, sea de confianza y corresponda a otro jugador. La tabla privada `integrity_device_pairs` conserva los dos identificadores de cuenta y la fecha de la última coincidencia. El análisis elimina las relaciones de 30 días o más. Los avisos omiten cookies, huellas, teléfonos y direcciones IP.

La coincidencia por navegador requiere al menos una partida cerrada en común para generar una alerta. El filtro de usuarios por huellas compartidas sigue siendo independiente. Un equipo familiar puede producir una coincidencia legítima.

### 1.2 Revisión de partidas terminadas en Beta 1

El [proceso del motor](../../apps/game-server/src/cron/antiCollusion.ts) ejecuta `scan_game_integrity` cada dos horas. Hay que aplicar primero la [migración exclusiva de Beta 1](../../supabase/migrations/20261229115139_beta1_integridad_partidas.sql). La función anterior `detect_potential_collusion` conserva su firma y devuelve el conteo en `games_together`.

Se consideran los últimos siete días hasta el inicio de la consulta. Se usa la fecha de creación cuando falta la de cierre. Cada jugador cuenta una sola vez por partida, aunque figure en `game_participants` y en varios movimientos confirmados. Se excluyen las manos activas, las anuladas y las que tengan una incidencia sin reanudación. Una mano reanudada que después se liquida cuenta de nuevo.

| Señal | Condición |
|---|---|
| Frecuencia | Al menos diez partidas en común y más del 80 % de las partidas del jugador con menos actividad. Se compara antes de redondear. |
| Navegador compartido | Hay una relación vigente entre dos jugadores con al menos una partida en común. |
| Ganancias en una dirección | En al menos tres manos de dos participantes, el mismo jugador gana y el otro pierde. Ninguna mano comparable invierte el resultado. La ganancia neta no puede superar la pérdida de la contraparte. |
| Envíos entre los dos | Una transferencia de fichas confirmada aumenta la prioridad si ya existe otra señal. |
| Tercera cuenta | Después de al menos tres victorias en una dirección con premio confirmado, el ganador envía fichas a otra cuenta que a su vez envía el mismo importe al rival. Los dos envíos deben ocurrir en ese orden dentro de la hora siguiente al último premio y caber en la ganancia neta acumulada. |

Cada envío exige un recibo y dos movimientos `demo_transfer` confirmados con la misma referencia, importe y contrapartes. En el [panel de alertas](../admin/ADMIN.md#16-server-log) se puede consultar el historial de cada cuenta. Varias señales elevan la alerta a crítica. La coincidencia de horarios e importes requiere revisión humana y por sí sola no acredita fraude.

La clave de deduplicación incluye las dos cuentas, el día UTC de la última partida común, las señales y el posible intermediario. La alerta y su auditoría se confirman juntas. El monitor existente recoge los avisos críticos. Si el análisis falla, el motor intenta registrar un aviso técnico con una clave por día UTC. El análisis no cambia saldos, sanciones ni asientos y no consulta cartas.

La [prueba con dos conexiones](../../supabase/tests/20261229115139_beta1_integridad_partidas_races.test.sql) comprueba concurrencia, reversión ante fallo de auditoría, reintentos, fechas, transferencias, acceso y recuperación. Con 12 de 15 manos comunes, una caída bajo revisión mantiene el 80 %. Al sumar una mano reanudada y liquidada, 13 de 16 supera el umbral y se registra una sola advertencia.

Después de la migración de integridad y antes de publicar el panel, aplicar la [migración de revisión de Beta 1](../../supabase/migrations/20261229120846_beta1_revision_alertas.sql). El resumen de los últimos 30 días distingue las coincidencias que se dieron exclusivamente en mesas de siete. También permite revisar por separado los avisos de dispositivo compartido, ganancias en una dirección y transferencias directas o con intermediario. El total cuenta avisos únicos.

El administrador con MFA elige entre cerrar sin indicios, dejar constancia de información insuficiente o abrir una investigación. El cierre, la auditoría y el expediente opcional se confirman juntos. La [prueba concurrente](../../supabase/tests/20261229120846_beta1_revision_alertas_races.test.sql) verifica que los reintentos conservan el mismo resultado y que una decisión distinta no lo sobrescribe. Revisar un aviso no aplica sanciones ni mueve fichas.

### 1.3 Peticiones de sincronización de la mesa

En la versión local, [RoomLifecycleCommand](../../apps/game-server/src/rooms/commands/RoomLifecycleCommand.ts) comprueba que quien pide sincronizar sea la conexión vigente de un asiento conectado. Solo los jugadores que participan en la mano reciben sus cartas. Una cuenta que espera la siguiente mano recibe la configuración. La supervisión administrativa queda fuera de este canal.

[AntiCheatService](../../apps/game-server/src/services/AntiCheatService.ts) admite hasta diez peticiones de `request-resync` en cinco segundos y treinta en un minuto por conexión. Las ventanas son móviles. Solo cuentan las peticiones aceptadas. El motor conserva hasta treinta instantes por conexión en memoria y decide antes de reenviar la mano, sin esperar a Redis ni a la base. La reconexión validada dispone de su propio cupo. Una ráfaga de peticiones descartadas no prolonga la espera.

- El primer exceso registra una señal `resync_abuse` en `anti_cheat_events`. Se registra como máximo una por minuto y conexión. El motivo distingue una ráfaga de un exceso por minuto.
- Al exceder el máximo por minuto, el motor solicita además un aviso de categoría `anti_cheat` y gravedad `warning`. El registro deduplica los avisos de la cuenta en el mismo minuto UTC. Revisar la conectividad del jugador antes de atribuir intenciones.
- La señal y el aviso identifican la cuenta. Se omiten sala, partida, fase, cartas y datos del transporte. La columna obligatoria `session_id` recibe el texto `omitida`. Un fallo de escritura puede dejar el exceso sin registro. El límite sigue activo y las acciones de juego conservan su turno.

Las [pruebas del servicio](../../apps/game-server/src/services/__tests__/AntiCheatService.test.ts) cubren los bordes de ambas ventanas y los fallos de registro. El contador genérico de mensajes en Redis existe como auxiliar. Los topes anteriores solo se aplican a la petición de sincronización. No hay sanciones automáticas por estos avisos.

### 1.4 Rate limiting web (hecho, pero simple)

- **`enforceRateLimiting`** en `apps/web/src/app/actions/anti-fraud.ts`:
  - Rate limit por IP (no por usuario) para login, retiro y OTP.
  - Single-action configurable (limit/windowSecs).
  - Falla abierto si Redis no contesta.
- **Test coverage:** bueno.

**Lo que no cubre:**

- No limita por usuario autenticado, solo por IP. Un botnet con IPs distribuidas no se ve afectado.
- No limita creación de cuentas (registro) por IP.
- No limita intentos de passkey fallidos por usuario.
- No es rate-limit en seating (sentarse en mesa) — ahí todo el control le toca al game server.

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

### 2.2 Prevención de "Chip Dumping" algorítmico (no implementado)

- **Modelos estadísticos ML:** NO existe ningún modelo. No se analiza el patrón de folds consecutivos, manos ganadoras foldeadas ni comparación histórica de agresividad.
- **Rastreo de Flujo Financiero Cruzado:** NO existe RPC ni query que detecte "X% de las fichas perdidas por A acabaron en B vía folds". El ledger no se cruza con `game_participants` para identificar dumping.

**Coste estimado:**

- **Versión simple (post-game batch, sin ML):** 3-5 días. RPC nuevo que, dada una partida, analice la secuencia de acciones (`game_actions` o timeline del replay) y detecte (a) folds de manos con equity alta según ranking de Primera, (b) transferencia neta positiva A→B tras folds. Sin ML, solo heurística.
- **Versión ML:** 4-6 semanas. Modelado + entrenamiento + integración. Fuera de alcance del corto plazo.

### 2.3 Resolución automatizada "Zero Tolerance" (no implementado)

- **Inmovilización del Ledger:** NO existe el estado `locked` en `wallets`. Todas las wallets son igualmente operables. No hay forma de bloquear retiros/transferencias de un jugador sospechoso sin banearlo entero.
- **Baneo Inmediato por WebSocket:** el kick de Colyseus existe pero no hay automatismo. El ban se ejecuta desde la UI admin (`toggleBanStatus` en `admin-users.ts`), no desde el game server tras una señal.
- **Alerta de Nivel Escalable:** las alertas van a `server_alerts`, pero no hay un rol "Super Admin" con potestad de confiscar fondos. Hoy cualquier admin puede banear, pero la "confiscación" (cobrar el saldo a favor de la casa) no está modelada en el ledger.

**Coste estimado:**

- **Lock de wallets:** 1 día para añadir `is_locked boolean not null default false` a `wallets` + RLS que niegue INSERT en `ledger` desde esa wallet + UI para lock/unlock.
- **Auto-kick del game server:** 2-3 días para在那个当 `AntiCheatService.recordSignal` detecta strike grave, llamar a `client.kick(4001, "Suspended for ToS violation")` de `MesaRoom` + crear `banned_session` en Redis con TTL.
- **Confiscación de saldo:** 1-2 sprints. Requiere diseño del ledger (¿tipo `confiscation`?, ¿quién firma el crédito a la casa?) y conversación con producto/legal.

---

## 3. Lo que NO estaba en el plan original y vamos a añadir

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

### 3.3 Notificación proactiva al admin cuando se detecta fraude

Hoy si el cron detecta colusión o el `AntiCheatService` persiste una señal `warning`, el admin **no se entera** hasta que abre el dashboard. Necesitamos:

- **Broadcast al admin** cuando:
  - Cron detecta un par de colusión nuevo (no detectado en run previo).
  - `AlertService.emit` con `severity: 'critical'` (`settlement`, `refund`, `discrepancy`, `anti_cheat` critical).
  - `AntiCheatService.recordSignal` con `severity: 'critical'`.
- **Canal:** usar el broadcast ya existente (`/admin/broadcast`) orientado a admins, o un email simple a los admins registrados, o push notification via service worker del dashboard.

**Coste estimado:** 2-3 días. Reusa el `/admin/broadcast` con un `target_role = 'admin'` y un popover de notificación en el header cuando el admin tenga sesión abierta.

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

### 3.8 Rate limiting por usuario autenticado en web

Hoy `enforceRateLimiting` solo mira IP. Necesitamos también rate limit por `user.id`:

- Login fallido por user → limita intentos.
- Intentos de passkey fallidos → limita.
- Creación de cuentas por IP por hora → evita account farming.

**Coste estimado:** 1-2 días. Mismo patrón que `enforceRateLimiting`, añadiendo un key `by_user` opcional.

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

### Fase 1 (1-2 sprints) — "Cerrar el ciclo básico"

Objetivo: que lo que ya existe pase de "log y alerta" a "acción accionable".

1. **3.4 Strikethem y auto-ban temporal** — el `AntiCheatService` ya registra, ahora toma acciones.
2. **2.3 Lock de wallets** — añadir `is_locked` a wallets, negar retiros de wallets locked, UI para lock/unlock.
3. **3.3 Notificación proactiva al admin** — alerts criticals se notifican activamente.
4. **3.8 Rate limit por user en web** — sin nuevo esquema, solo copy-paste del patrón IP.

**Reversibilidad:** todo se controla por flags en settings (`risk_engine_enabled`, `auto_ban_enabled`, `wallet_lock_enabled`) para que se pueda apagar en producción sin deploy.

### Fase 2 (2-3 sprints) — "Deducción en tiempo real y vista consolidada"

5. **3.1 Página `/admin/fraud`** consolidada — ya hay bastante telemetría generada, ahora se consume.
6. **3.2 Score de riesgo por jugador** — para priorizar, no para automatizar.
7. **3.6 Multi-cuenta por IP + § 3.5 validación en matchmaker** — cubre más surface attack que el fingerprint.
8. **2.1 Bloqueo pre-juego por dispositivo compartido** — en el `MesaRoom.onAuth` usando datos que ya existen.

### Fase 3 (2-3 sprints) — "Chip dumping post-game analizis"

9. **3.7 Análisis post-game de chip dumping por heurística** — el primer paso hacia anti soft-play sin ML.
10. **2.2.1 Rastreo de flujo financiero cruzado** — RPC SQL sobre el ledger + `game_participants`.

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

## 9. Resumen ejecutivo para founders/producto

| Frente | Estado hoy | Lo crítico en 1 sprint | ML/legal | Sugerencia |
|---|---|---|---|---|
| Multi-cuenta (dispositivo) | Detección post-hoc, no bloquea | Bloquear en `onAuth` del MesaRoom | No | **Hacer ya** |
| Colusión por emparejamiento | Cron cada 2h, no accionable | Lock de wallets + auto-kick | No | **Hacer ya** |
| Chip dumping / soft-play | No existe | RPC heurístico post-game | Sí (largo plazo) | Fase 3 |
| Ban real-time | Manual desde UI | Strike counter + auto-kick | No | **Hacer ya** |
| Vista consolidada de fraude | No existe (solo filtro de users) | Página `/admin/fraud` con tabs | No | Fase 2 |
| Score de riesgo | No existe | RPC con heurística simple | Sí (mejora modelaje) | Fase 2 |
| Confiscación de saldo | No existe | Requires rol + ledger | Sí (legal) | Fase 4 |
