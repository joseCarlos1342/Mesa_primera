# Despliegue de Mesa Primera

## Estado de la campaña

**Último parte operativo del 17 de diciembre de 2026, consolidado el 28 de diciembre.** El registro de apertura anticipada corresponde a `beta1-demo`. Las versiones siguientes identifican las comprobaciones de ese día. Antes de intervenir, identificar las revisiones que están sirviendo tráfico y conservar los datos de reversión de forma privada.

| Componente | Evidencia del corte | Pendiente en destino |
|---|---|---|
| Web y acceso | Promoción inicial de `a1e07aa` y actualización a `daf4afce`. Alta con teléfono y filtro de admisión, primer dispositivo y acceso administrativo con segundo factor. | Confirmar la web publicada y completar el flujo desde cero con una cuenta nueva. |
| Motor y puente | Se preparó el puente en `a1e07aa`. El motor beta de esa revisión respondió por WebSocket con TLS. Se detuvo la instalación estable. | Cotejar las dos versiones, medir coordinación y alarmas con jugadores, y probar la reversión. |
| Supabase | Respaldo cifrado de PostgreSQL y Storage restaurado en aislamiento. Historial de desarrollo separado. Se aplicaron 31 migraciones hasta `20261216195121`. La primera bienvenida se concilió sin diferencias. | Comparar el inventario antes de nuevos cambios. Conservar aparte el [histórico de abril](../finance/ledger-duplicados-2026-04.md). |
| Aforo | Se configuraron tres mesas de siete plazas. | Empezar por una mano con tres personas y reconexión. Después medir 21 jugadores simultáneos. |

[Seguimiento de la campaña](../product/BETA1_SEGUIMIENTO.md#próximos-bloques-y-criterio-de-apertura) · [Corte y reversión](vps_actualizacion_motor.md#beta-1) · [Pendientes por edición](../README.md).

### Publicación durante la beta

- Solo `beta1-demo` puede atender jugadores. `dev` integra correcciones y `main` conserva la edición comercial. Tramitar los cambios compartidos por separado y mantener aisladas las reglas de campaña.
- El flujo de `main` ejecuta validaciones. Verificar también la protección de ramas, la promoción efectiva de Vercel, la publicación de imágenes y los temporizadores del VPS. El [archivo de reglas de la rama estable](https://github.com/joseCarlos1342/Mesa_primera/blob/c06a35fe/.github/rulesets/ramas.json) describe la política prevista.
- Tratar Supabase en línea como producción. Usar [datos sintéticos en local](../testing/TESTING.md) para reproducir incidencias. Cada operación remota requiere autorización. Antes de aplicar migraciones, disponer de una copia verificada, revisar el ensayo y el resultado de `--dry-run`.
- Al cierre de la campaña, conservar el historial, conciliar las partidas pendientes y dejar la portada de cierre hasta que se autorice la promoción comercial en un proyecto nuevo.

## Respaldo de Beta 1

El inventario y la secuencia siguientes describen el procedimiento del primer corte. El corte ya figura en el parte del 17 de diciembre. No repetir la preparación inicial sobre una campaña con jugadores. Conservar una copia independiente de los objetos de Storage y probar su restauración junto a la base.

Según la [guía de respaldos de Supabase](https://supabase.com/docs/guides/platform/backups), el respaldo de PostgreSQL conserva metadatos de Storage y excluye los archivos. Revisar también las [limitaciones de clonación](https://supabase.com/docs/guides/platform/clone-project) y el [procedimiento de migración](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

### Inventario previo al corte

| Grupo | Elementos que se deben conciliar por separado |
|---|---|
| Acceso | Auth, identidades, MFA, sesiones y disparador de alta. En `public`, `profiles`, `user_devices`, `user_sanctions`, `player_stats`, `admin_mfa_recovery_codes` y `feature_flags`. Comprobar que el alta crea exactamente un perfil, una billetera y una fila de estadísticas. |
| Economía | `wallets`, `ledger`, `transactions`, `deposit_requests`, `withdrawal_requests`, `player_transfers`, `bonus_*` y `pique_*`. Conservar referencias y secuencias. El parte de §56 explica la diferencia histórica en los datos de desarrollo. Separar su revisión de la conciliación de la demo. No modificar saldos ni asientos directamente. |
| Juego | `tables`, `table_seats`, `games`, `game_*`, `tournaments` y `tournament_participants`. Incluir recuperaciones, descartes, reembolsos, cancelaciones, revisiones y replays. Solo validar agregados de actividad. |
| Atención y control | `support_*`, `issue_*`, `table_help_requests`, `admin_audit_log`, `admin_dispute_*` y `anti_cheat_events`. Mantener autoría y privacidad. |
| Comunicaciones | `chat_messages`, `direct_messages`, `friendships`, `broadcast_*`, `notifications`, `notification_outbox`, `server_alerts` y, al migrar, `push_preferences` y `server_alert_inbox_receipts`. No reenviar mensajes del respaldo. |
| Solo campaña | `beta_campaign` y `beta_voice_reports`. Archivar dentro del plazo de conservación. Producción parte de un proyecto independiente, sin trasladar fichas, cupos, teléfonos, sesiones ni historial de la demo. |

La portada usa recursos de `apps/web/public`. Aunque no abra una consulta de negocio, necesita configuración pública válida en `layout.tsx` y `proxy.ts`. Una sesión existente atraviesa `utils/supabase/middleware.ts` y puede consultar Auth, perfiles y dispositivos o redirigir. Probar visita anónima y con sesión previa. Revisar las altas de la rama estable, confirmaciones, invitaciones, OAuth y sesiones que puedan seguir escribiendo al mismo proyecto. Mantener una página de mantenimiento independiente durante el corte.

Para cada contenedor conservar un manifiesto privado con ruta, propietario, tipo, tamaño y SHA-256. Comparar los bytes restaurados y explicar tanto referencias ausentes como huérfanos. Regenerar enlaces firmados. No publicar el manifiesto.

| Contenedor | Relación y control |
|---|---|
| `avatars` | Separar objetos públicos de identificadores incluidos y URL externas en `profiles.avatar_url`. |
| `deposits` | `deposit_requests.proof_url`, privado. La demo bloquea operaciones sobre comprobantes. |
| `support-attachments` | `support_attachments.storage_path`, ticket, remitente y propietario. Revisar también rutas históricas. |
| `issue-attachments` | `issue_ticket_attachments.storage_path`, incidencia y autorización administrativa. |
| `beta-voice` | WAV privado, operación, ticket, autor, tamaño y huella. Comprobar caducidad de 30 días y limpieza de huérfanos tras dos horas. No recuperar audios vencidos. |

### Secuencia de corte y reversión

1. Registrar fecha UTC, versión de migraciones, SHA de web y motor, punto recuperable y responsable. Cerrar registro y mesas en todos los accesos. Drenar manos, reservas y reconexiones. Ante contadores inciertos, operaciones pendientes o revisión manual abierta, aplazar el corte.
2. Detener escritores de ambas ramas, temporizadores de actualización, recuperación, conciliación, limpieza, dispatcher, antiguos workers VAPID y reintentos BullMQ. Inventariar colas activas y diferidas, tareas programadas, webhooks y envíos ya aceptados. Evitar que un arranque repita operaciones o elimine archivos. Un HTTP 200 no prueba que el sistema esté detenido.
3. Con autorización, custodiar copias cifradas independientes de base, roles, extensiones, rutinas, permisos, RLS, publicaciones, Auth, Storage, Redis y volúmenes. En el VPS separar `/srv/mesa/replays` de `/srv/mesa-beta1/replays`. Comparar JSON y vídeos con las referencias SQL antes de que los purgue la tarea de siete días. Inventariar en el gestor de secretos Vault, claves, dominios, Caddy, plantillas, redirecciones, MFA, Turnstile, Twilio, OneSignal, LiveKit y alertas. No copiar secretos a este registro.
4. Restaurar aislado con salidas, temporizadores y consumidores bloqueados. Comparar catálogo, huellas, secuencias, objetos, RLS, denegaciones por rol, disparador de alta y publicaciones. Verificar usuarios sintéticos, MFA, acceso a adjuntos propios y denegación ajena. Conciliar cada billetera y el total. Medir pérdida máxima y duración de recuperación. Si faltan copias, permisos o evidencias, detenerse antes de restablecer.
5. Antes de admitir operaciones se puede mantener la página de mantenimiento y volver al destino anterior verificado. Después de la primera operación, congelar, preservar el estado nuevo y conciliar referencias antes de decidir una migración compensatoria. No sobrescribir la base activa con una copia antigua, reproducir colas completas ni mezclar entornos.
6. La campaña exige un esquema completo con configuración inicial, mesas, Auth y Storage verificados, sesiones anteriores invalidadas, claves independientes, integridad a cero y envíos controlados. Las migraciones antiguas por sí solas no reconstruyen el proyecto. Comprobar la apertura y el cierre del registro, los límites y la reversión antes de admitir al primer grupo.

## Instalación estable

Los requisitos, variables y pasos siguientes pertenecen a `main`. La operación de la campaña se rige por el [procedimiento de Beta 1](vps_actualizacion_motor.md#beta-1).

- Web en Vercel.
- Game Server en un VPS endurecido conforme al runbook del repositorio.
- Base de datos, Auth y Storage en Supabase.
- Redis para game-server, workers y colas.

## Topología

- `apps/web`: Next.js 16 desplegado en Vercel.
- `apps/game-server`: Colyseus + Socket.IO + BullMQ desplegado en VPS.
- `supabase/migrations`: fuente de verdad del schema y las RPCs.

## Requisitos previos

1. Proyecto Supabase creado y migraciones aplicadas.
2. Proyecto Vercel conectado al repo con `Root Directory = apps/web`.
3. VPS aprovisionado y validado con `docs/deployment/vps_actualizacion_motor.md`.
4. Variables de entorno configuradas en cada runtime.

## Variables de entorno

### Web en Vercel

```env
APP_URL="https://primerariveradalos4ases.com"
NEXT_PUBLIC_SUPABASE_URL="https://<project>.supabase.co"
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="sb_publishable_..."
NEXT_PUBLIC_SUPABASE_ANON_KEY="legacy_anon_optional"
SUPABASE_SECRET_KEY="sb_secret_..."
SUPABASE_SERVICE_ROLE_KEY="legacy_service_optional"

GAME_SERVER_URL="https://game.example.com"
NEXT_PUBLIC_GAME_SERVER_URL="https://game.example.com"
NEXT_PUBLIC_SOCKET_URL="https://game.example.com"

LIVEKIT_URL="..."
LIVEKIT_API_KEY="..."
LIVEKIT_API_SECRET="..."

INTERNAL_API_SECRET="..."
NEXT_PUBLIC_TURNSTILE_SITE_KEY="..."
TURNSTILE_SECRET_KEY="..."
NEXT_PUBLIC_ONESIGNAL_APP_ID="<id-de-la-aplicación-de-este-entorno>"

WEBAUTHN_RP_ID="..."
WEBAUTHN_ORIGINS="..."
GOOGLE_CLIENT_ID="..."
GOOGLE_CLIENT_SECRET="..."
```

Notas:

- La web acepta claves nuevas y legacy de Supabase, pero prefiere `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` y `SUPABASE_SECRET_KEY`.
- `APP_URL` debe coincidir con los redirects permitidos en Supabase Auth.
- Cloudflare Turnstile protege login, registro y recuperacion publicos.

### Game Server en VPS

```env
HOST="0.0.0.0"
PORT="2567"
SOCKET_PORT="2568"

SUPABASE_URL="https://<project>.supabase.co"
SUPABASE_SERVICE_ROLE_KEY="sb_secret_or_service_role"

REDIS_URL="redis://default:<password-percent-encoded>@mesa-redis:6380"
REDIS_HOST="mesa-redis"
REDIS_PORT="6380"
REDIS_PASSWORD="<redis-password>"

# OneSignal (server-only; never expose the REST key to the web client)
ONESIGNAL_APP_ID="<id-de-la-aplicación-de-este-entorno>"
ONESIGNAL_REST_API_KEY="<onesignal-app-api-key>"
```

Notas:

- `PORT` es Colyseus.
- `SOCKET_PORT` es el servidor Socket.IO auxiliar.
- Redis respalda presencia, BullMQ y el dispatcher de notificaciones.
- `ONESIGNAL_REST_API_KEY` contiene la App API Key de OneSignal y debe
  configurarse como secreto en el VPS. Nunca usar una clave VAPID hardcodeada
  ni reutilizar credenciales expuestas.

## Preparación comercial

El endurecimiento de SSH y la verificación de integridad de la bóveda constan en el informe previo del 13 de diciembre. Los ensayos SQL cambiaron de alcance entre revisiones. Consultar los [resultados por edición](../testing/TESTING.md#escenarios-y-evidencias) para comparar conjuntos equivalentes.

### Evidencia histórica (2026-12-01)

- **Migraciones:** `db push --dry-run` enumera 25 pendientes (`20261107190000` a `20261124000000`), más `20261201000000`. El esquema remoto es idéntico al dump ensayado. `supabase/rehearsal/rehearse.py` aplicó las 26 sobre ese esquema con la suite SQL, y sobre una copia de los datos de `public` (44 tablas, 1.891 filas) sin alterar filas existentes; en ambos casos `pg_dump -Fc`/`pg_restore` reproduce el resultado. Sin Vault ni datos de auth.
- **Deriva corregida:** `get_active_users_count`, `get_table_financials` y `v_table_financials` constaban como aplicadas pero no existían en el remoto. `20261201000000_restore_admin_aggregate_rpcs.sql` recrea las dos RPC exigiendo admin con AAL2; la vista no se recrea porque concedía `SELECT` a cualquier sesión autenticada.
- **Pruebas:** web 2.550 y motor 1.337, con los umbrales de cobertura, con Colyseus 0.18, Vitest 5, TypeScript 6 y Next 16.4. `next build` sin red. No hay E2E con servicios reales.

## Validación comercial

Antes de autorizar la publicación de `main`, registrar versión, entorno, evidencia y resultado de cada prueba.

- [ ] **Base independiente.** Usar un proyecto nuevo, sin fichas, identidades, sesiones ni cachés de la campaña. Verificar roles, permisos, segundo factor y restauración aislada de base, Vault y Storage. Conciliar billeteras con el ledger.
- [ ] **Partida completa.** Con tres clientes, Redis y LiveKit, probar una mano y una reconexión dentro de 60 segundos. Validar asientos, visibilidad, historial y conciliación.
- [ ] **Recargas comerciales.** Con la versión que incluye el [PR 30](https://github.com/joseCarlos1342/Mesa_primera/pull/30), aprobar un depósito en espera y otro en juego. Verificar un abono por operación sin salir, también si se pierde el aviso y se sincroniza después.
- [ ] **Transferencias.** Mantener `transfers_enabled` apagado para el público durante el [piloto entre dos cuentas](../finance/transferencias-protocolo.md).
- [ ] **Motor.** Probar [E-010 a E-013](../game/GAME_SCENARIOS.md#índice-de-escenarios) con especial atención al pago del pozo antes de una expulsión. E-008 permanece en revisión manual hasta acreditar la recuperación completa y la conciliación financiera.
- [ ] **Salida y reversión.** Conservar las [tres ejecuciones completas](../testing/TESTING.md#evidencia-de-navegador-y-cierre) del candidato, ensayar el retorno a la versión previa y obtener autorización independiente.

## Build y Deploy

### Web

1. Configurar Vercel con `apps/web` como root.
2. Build command: `pnpm run build`.
3. Instalar dependencias con `pnpm`.
4. Cargar todas las variables del bloque web.

### Game Server

1. Aprovisionar el VPS siguiendo el runbook seguro completo.
2. Publicar únicamente `80/443`; Caddy accede a `2567/2568` por loopback.
3. Mantener Redis sin puerto publicado en la red Docker `mesa-internal`.
4. Desplegar mediante `mesa-deploy.service`, no ejecutando Docker manualmente.
5. Verificar workers, cronjobs, health, WSS, backups y rollback.

## Verificacion Post-Deploy

**Segunda caída de una mesa reanudada.** Aplicar `20261121000000_resumed_lease.sql`
antes de publicar el motor que la consume. Solo la sala reanudada renueva su
permiso (30 s), presentando su identidad y generación; la base nunca amplía el
plazo original. Sin confirmación, la sala bloquea el turno. Al arrancar y cada
15 s el servidor comprueba si han vencido ambos permisos. Dos servidores pueden
detectar la misma mesa, pero se persiste una sola revisión y una alerta
`expired_recovery_lease` por partida y generación. La reserva no otorga derecho
a repartir, pagar o reembolsar. No cambiar `resumed` a `recovery_pending` a mano.

Prueba SQL: en el PostgreSQL desechable sin TCP, aplicar las migraciones y
ejecutar, en la base `nextturn_test`, `20261119040000_record_recovery_next_turn.test.sql`
y después `20261121000000_resumed_lease.test.sql`. No ejecutar las fixtures en
una base compartida.

La migración `20261122000000_fence_game_ledger.sql` impide nuevas apuestas,
premios, comisiones y devoluciones sin `game_id` o sobre una partida con
incidente. La apertura del incidente espera a las escrituras previas y las
posteriores se rechazan; una operación ya confirmada con la misma referencia
y datos sigue siendo consultable. No marcar la recuperación como automática:
el bloqueo también se aplica a la sala de reemplazo. Si una deuda pertenece
a una partida con incidente, conservarla para conciliación, sin reincorporar
al deudor por un cobro no confirmado. No retirar el trigger para desbloquear.

**Elección del sucesor en cuarentena.** `20261122010000_claim_recovery_successor.sql`
permite que un servidor prepare en privado la captura del último turno. Requiere
partida activa, revisión registrada, ambos permisos anteriores vencidos,
coincidencia entre captura, roster y generación y que **no** haya vencido el
plazo original de recuperación. No acepta una liquidación de pique pendiente.
Con la misma identidad y sala, un reintento devuelve el mismo recibo sin
ampliar su plazo. Una reserva caducada no revive: solo otra identidad y otra
sala pueden adquirir una generación superior. El cliente y el administrador
no reciben la captura. La reserva no publica una mesa jugable ni habilita el
ledger; no usarla como autorización de apuesta, premio o devolución.

`20261123000000_successor_check.sql` registra un único «paso» interno por
partida y versión, solo en `APUESTA_4_CARTAS` sin apuesta abierta. La base
comprueba el proceso, la generación, la caducidad, la versión y el jugador
del turno al confirmar la orden. Un reintento debe usar el mismo UUID. El
recibo **consume la versión de origen**: ya no puede entregarse como turno
jugable a otro sucesor. No es una captura de la fase siguiente. Si falta esa
captura, conservar el recibo sin ejecutar el paso de nuevo. No hay ruta de
cliente nueva ni permisos de pago.

`20261123010000_materialize_successor_discard.sql` completa el último check
sin apuesta abierta cuando todos los demás activos ya pasaron y ninguno tiene
juego. Exige que, al recibir el comando, la sala sucesora haya verificado los
transportes de todo el roster, incluido el del actor. Esa evidencia se registra
en la transacción del check, vinculada al contenido de la captura cuyo SHA-256
se verificó. Un recibo anterior sin evidencia no se completa a posteriori.
Se guarda una captura privada por recibo verificable: `DESCARTE` con la Mano al
turno, el pique incorporado al pozo principal y las mismas fichas, cartas y
mazo. El arranque y el ciclo de 15 s procesan los recibos pendientes, incluso
si cayó quien confirmó el check. Si ya existe captura, no se vuelve a aplicar
la acción. Solo el proceso con el permiso vigente puede leerla; no se amplía
el plazo original ni se publica la sala. Un caso fuera de esas reglas queda
en revisión sin captura jugable ni movimiento financiero.

`20261124000000_apply_recovered_discard.sql` permite solo el primer descarte
de la Mano en esa captura privada. El proceso aporta el roster de transportes
autenticados al recibir la orden; PostgreSQL valida el linaje, el permiso,
el actor y las cartas. Mano, mazo, turno y recibo se guardan juntos.
Si se pierde el acuse, volver por identidad y repetir **el mismo UUID y las
mismas cartas en el mismo orden**. Sin commit se lee la versión anterior;
tras el commit se lee la mano reducida y el turno siguiente. Reconocer ese
recibo no requiere que los demás sigan conectados; escribirlo por primera
vez sí requiere sus WebSockets abiertos. Un nuevo proceso
necesita su propia reserva vigente. No se reparten reemplazos, no se mueve
dinero y la fábrica de sala no se registra en el servidor público. Para
suspender el flujo, no instanciar la fábrica; conservar las capturas y recibos.

`20261203000000_recovered_replacements.sql` continúa esa captura con los
descartes del resto de jugadores en orden de asiento y el reparto de
reemplazos, con el mismo contrato: misma versión origen, un recibo por
`operation_id`, roster completo con WebSocket abierto en la primera escritura
y reintento exacto sin mutación. El paso *k* se lee como versión origen + 1 + *k*.
La Mano sigue usando `apply_recovered_discard`; los demás,
`apply_next_recovered_discard`. Tras el último descarte la sala llama a
`deal_recovered_replacements` con un UUID propio y lo repite tras un acuse
incierto. Si el mazo no alcanza, no se extrae ninguna carta: se guarda un paso
sin captura (`load_successor_discard` devuelve `loaded:false`) y una alerta
crítica `recovered_replacements_review`. No mueve dinero, no ejecuta
`REVELAR_CARTA` y la fábrica sigue sin registrarse en `app.config.ts`. Prueba
SQL: `20261203000000_apply_recovered_replacements.test.sql` en `nextturn_test`
tras la del primer descarte, y `20261203000000_recovered_replacements_oracle.test.sql`
en un clon aparte (`supabase/rehearsal/rehearse.py` ejecuta ambas).

1. Abrir la URL publica de Vercel.
2. Verificar login de jugador, registro y recuperacion con Turnstile.
3. Verificar login admin con password + MFA.
4. Entrar al lobby, unirse a una mesa y confirmar conexion a Colyseus.
5. Confirmar soporte/notificaciones en Socket.IO.
6. Validar dashboard admin, ledger, replays y supervision.

## Procedimientos relacionados

- [Preparación, operación y reversión del VPS](vps_actualizacion_motor.md)
- [Configuración del correo de soporte](email-soporte-profesional.md)

## Notificaciones

Comprobar el procesador de avisos, la cola, las credenciales del entorno correcto y la entrega a una cuenta de prueba autorizada. Mantener separadas las audiencias de campaña y comercial. La salud del motor por sí sola no demuestra la entrega de una notificación.

## Prueba de transporte WebSocket

Medición sintética del 11 de diciembre de 2026. Se midió la apertura de conexiones. El ensayo carecía de partidas completas, voz, persistencia y conciliación.

Se usó un servidor Node 24 con `ws` y un cliente escalonado con varias IP de origen.

| Conexiones | Fallidas | Latencia media | RSS servidor |
|---|---|---|---|
| 16 000 | 0 | 71 ms | 379 MB |
| 64 000 | 0 | 233 ms | 841 MB |
| 100 000 (80 000 abiertas) | 0 | 246 ms | 966 MB |
| 3 000 con `ulimit -n 1024` | 1 998 reseteadas | 17 ms | estable en 1002 conexiones |

La última fila reproduce el agotamiento de descriptores. Verificar los límites del proceso y del contenedor, la memoria de Redis y los errores de escritura al ensayar la capacidad real.

Para el piloto registrar jugadores que completan la mano, reconexiones, latencia y errores del motor y del puente, consumos de memoria y CPU y conciliación final. La cifra de sockets abiertos no permite estimar mesas simultáneas. El canal de [comunidad](../product/ROUTES.md#comunidad-de-jugadores) usa un proceso por entorno y requiere compartir la presencia y las invitaciones antes de escalar a más procesos.
