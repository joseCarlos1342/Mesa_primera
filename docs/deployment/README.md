# Despliegue Canonico

> **Beta 1 · 2026-12-15.** Se reutilizan el proyecto Vercel actual, el dominio principal y el VPS. Solo `beta1-demo` atenderá jugadores durante la campaña. Antes de publicar, aplicar el [procedimiento de corte y reversión](vps_actualizacion_motor.md#beta-1). La instalación estable se conserva detenida. Los controles locales no acreditan cambios en los proveedores.

## Respaldo de Beta 1

**Supabase en línea se trata como producción desde ahora.** Desarrollo y reproducción de fallos se hacen en [local](../testing/TESTING.md) con datos sintéticos. El propietario considera prescindibles las filas de desarrollo. Esto no autoriza un borrado ni un traslado de datos. Antes del corte, confirmar que se pueden reconstruir la base y los escenarios de prueba sin depender del proyecto en línea, revisar archivos y dependencias, detener escritores y comprobar el respaldo cifrado y su restauración aislada. Cuando se cumplan estos requisitos, avisar al propietario y facilitarle el procedimiento de limpieza del destino verificado. El restablecimiento lo realiza él. Se mantienen pendientes los permisos para copiar datos reales, restablecer y migrar.

Según la [guía de respaldos de Supabase](https://supabase.com/docs/guides/platform/backups), el respaldo de PostgreSQL conserva metadatos de Storage y excluye los archivos. Revisar también las [limitaciones de clonación](https://supabase.com/docs/guides/platform/clone-project) y el [procedimiento de migración](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

### Inventario previo al corte

| Grupo | Elementos que se deben conciliar por separado |
|---|---|
| Acceso | Auth, identidades, MFA, sesiones y disparador de alta. En `public`, `profiles`, `user_devices`, `user_sanctions`, `player_stats`, `admin_mfa_recovery_codes` y `feature_flags`. Comprobar que el alta crea exactamente un perfil, una billetera y una fila de estadísticas. |
| Economía | `wallets`, `ledger`, `transactions`, `deposit_requests`, `withdrawal_requests`, `player_transfers`, `bonus_*` y `pique_*`. Conservar referencias y secuencias. Investigar por separado la diferencia histórica de −1.000.000 centavos en una copia autorizada. No modificar saldos ni asientos directamente. |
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

Esta es la guia viva de despliegue de Mesa Primera. El stack operativo actual es:

- Web en Vercel.
- Game Server en un VPS endurecido conforme al runbook del repositorio.
- Base de datos, Auth y Storage en Supabase.
- Redis para game-server, workers y colas.

## Topologia

- `apps/web`: Next.js 16 desplegado en Vercel.
- `apps/game-server`: Colyseus + Socket.IO + BullMQ desplegado en VPS.
- `supabase/migrations`: fuente de verdad del schema y las RPCs.

## Requisitos Previos

1. Proyecto Supabase creado y migraciones aplicadas.
2. Proyecto Vercel conectado al repo con `Root Directory = apps/web`.
3. VPS aprovisionado y validado con `docs/deployment/vps_actualizacion_motor.md`.
4. Variables de entorno configuradas en cada runtime.

## Variables de Entorno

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
NEXT_PUBLIC_ONESIGNAL_APP_ID="c5e160be-6676-421a-9424-7a6943a55db7"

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
ONESIGNAL_APP_ID="c5e160be-6676-421a-9424-7a6943a55db7"
ONESIGNAL_REST_API_KEY="<onesignal-app-api-key>"
```

Notas:

- `PORT` es Colyseus.
- `SOCKET_PORT` es el servidor Socket.IO auxiliar.
- Redis respalda presencia, BullMQ y el dispatcher de notificaciones.
- `ONESIGNAL_REST_API_KEY` contiene la App API Key de OneSignal y debe
  configurarse como secreto en el VPS. Nunca usar una clave VAPID hardcodeada
  ni reutilizar credenciales expuestas.

## Estado operativo y despliegue (2026-12-13)

- **Web en Vercel (`https://primerariveradalos4ases.com`):** publicada y sincronizada con `main` (`HTTP/2 200`, CSP apuntando a `game.primerariveradalos4ases.com`, Supabase Cloud y LiveKit). Registro público controlado hasta finalizar la preparación de beta abierta.
- **Supabase Cloud:** al día (`upToDate: true`), incluidas `20261205000000_safe_player_transfers.sql` (`transfers_enabled = false` por defecto) y `20261206000000_fix_integrity_rpc_grants.sql`.
- **VPS del motor (`game.primerariveradalos4ases.com`):** activo en host compartido (junto con `loan-web.service`), corriendo `mesa-backend` (`v4.3.0`, pull-based vía `/usr/local/bin/mesa-deploy` + `mesa-deploy.timer`) y `mesa-redis` en `mesa-internal` sin puertos públicos, detrás de Caddy TLS. Usuarios SSH dedicados: `mesaops` (Mesa Primera) y `prestamosops` (préstamos).
- **Calidad validada (41/41):** campaña QA completa (Etapa 1 documental, Etapa 2 motor + 1.873 casos PostgreSQL local + 17 suites SQL, Etapa 3 Playwright multicliente real N=2–7 con oráculos M/C/I y cierre H9). El gate público de recuperación tras caída (`E-008` / H12) permanece deliberadamente en `manual_review`.
- **Pendientes antes de abrir a dinero real:**
  - [x] **Endurecimiento SSH final:** `PermitRootLogin no` y `PasswordAuthentication no` activos en `/etc/ssh/sshd_config.d/99-hardening.conf`; acceso verificado solo por llave ED25519 con `mesaops` y `prestamosops` (`root` rechazado).
  - [x] **Integridad de bóveda (`integrityCheck`):** migración `20261206000000_fix_integrity_rpc_grants.sql` aplicada en Supabase Cloud y cron fail-closed en `apps/game-server/src/cron/integrityCheck.ts` validado (`rehearse.py` 18/18 + Vitest 12/12). Pendiente solo limpiar los datos históricos de prueba (`-1.000.000` centavos) cuando se reinicie la base para la beta abierta.
  - [ ] **Transferencias P2P:** mantener `transfers_enabled = false` hasta validar el piloto.
  - [ ] **Recovery público (E-008):** sigue en revisión manual (`financialStateAllowsRecovery()` cerrada).

**Advertencia de transición.** Hasta integrar y verificar los controles, un envío a `main` puede publicar en Vercel y generar una imagen en GHCR. Durante la campaña, comprobar que solo `beta1-demo` puede recibir tráfico y que las demás ramas ejecutan únicamente validaciones. No habilitar publicación automática al fusionar correcciones.

### Evidencia histórica (2026-12-01)

- **Migraciones:** `db push --dry-run` enumera 25 pendientes (`20261107190000` a `20261124000000`), más `20261201000000`. El esquema remoto es idéntico al dump ensayado. `supabase/rehearsal/rehearse.py` aplicó las 26 sobre ese esquema con la suite SQL, y sobre una copia de los datos de `public` (44 tablas, 1.891 filas) sin alterar filas existentes; en ambos casos `pg_dump -Fc`/`pg_restore` reproduce el resultado. Sin Vault ni datos de auth.
- **Deriva corregida:** `get_active_users_count`, `get_table_financials` y `v_table_financials` constaban como aplicadas pero no existían en el remoto. `20261201000000_restore_admin_aggregate_rpcs.sql` recrea las dos RPC exigiendo admin con AAL2; la vista no se recrea porque concedía `SELECT` a cualquier sesión autenticada.
- **Pruebas:** web 2.550 y motor 1.337, con los umbrales de cobertura, con Colyseus 0.18, Vitest 5, TypeScript 6 y Next 16.4. `next build` sin red. No hay E2E con servicios reales.

### Checklist para reconsiderar la promoción

- [ ] **Backup y vuelta atrás:** restaurar un backup real en un destino aislado, con Vault y roles, y conciliar saldos con el ledger.
- [ ] **Motor actualizado:** probar Colyseus 0.18, ioredis 6 y bullmq 6 con Redis y LiveKit reales.
- [ ] **E2E con tres clientes:** completar una mano con desconexión y reconexión en staging, conservando trazas y conciliación.
- [ ] **Recovery:** sigue en revisión manual (`financialStateAllowsRecovery()` cerrada). La vía recuperada llega hasta el reparto de reemplazos (`20261203000000`); faltan botarse en DESCARTE, `REVELAR_CARTA` y las fases siguientes, y un E2E continuo desde la caída hasta nuevos pagos.
- [ ] **Transferencias P2P:** siguen deshabilitadas.
- [ ] **E-010:** la cancelación de mano por expulsión (`20261201010000` y `20261202000000`) devuelve aportes si no se pagó el pozo principal (el pique pagado se respeta); si se pagó, remite a revisión manual. Probar con servicios reales.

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

## Runbooks Relacionados

- `docs/deployment/vps_actualizacion_motor.md`: bootstrap seguro, hardening, operación y rollback.
- `docs/deployment/email-soporte-profesional.md`: configuracion del correo de soporte.

## Estado de reactivación del VPS

Actualmente el VPS del game-server está desactivado. La base de notificaciones ya
está aplicada y verificada en Supabase remoto, pero Push no podrá entregar avisos
hasta que vuelva a existir un runtime que ejecute el dispatcher y tenga acceso a
Redis, Supabase y OneSignal.

El `NEXT_PUBLIC_ONESIGNAL_APP_ID` está configurado en Vercel únicamente para
Production. Desarrollo y Preview no apuntan a la app productiva. Las variables
del game-server y el App API Key siguen pendientes del VPS; una Preview deberá
usar una app OneSignal separada si se necesita probar push fuera de producción.

Pendientes antes de reactivar producción:

- [ ] Crear una instancia limpia; no restaurar una imagen de sistema no verificada.
- [ ] Crear `mesaops`, verificar sudo y endurecer SSH sin acceso root/remoto por contraseña.
- [ ] Activar firewall del proveedor, UFW, fail2ban y actualizaciones de seguridad.
- [ ] Instalar Docker, Redis privado, Caddy y backups conforme al runbook.
- [ ] Crear `/etc/mesa/runtime.env` con OneSignal, Supabase, Redis e internos.
- [ ] Configurar las nuevas URLs del game-server/socket en Vercel.
- [ ] Ejecutar `mesa-deploy.service` y validar health, WSS, Redis, logs y rollback.
- [ ] Probar una notificación transaccional con una cuenta de prueba, nunca con una audiencia real.

El procedimiento detallado y el rollback están en
`docs/deployment/vps_actualizacion_motor.md`.

## Límite medido del VPS (2026-12-11)

Prueba de carga real contra un servidor WebSocket Node 24 con `ws` (mismo runtime y librería que el motor), cliente escalonado con varias IP de origen:

| Conexiones | Fallidas | Latencia media | RSS servidor |
|---|---|---|---|
| 16 000 | 0 | 71 ms | 379 MB |
| 64 000 | 0 | 233 ms | 841 MB |
| 100 000 (80 000 abiertas) | 0 | 246 ms | 966 MB |
| 3 000 con `ulimit -n 1024` | 1 998 reseteadas | 17 ms | estable en 1002 conexiones |

Conclusiones:

- **El número de conexiones no es el límite.** Con descriptores suficientes, 100 000 conexiones concurrentes no causaron ni un error; el costo es ~24 KB de RSS por conexión y ~2 KB de heap.
- **El límite operativo era `ulimit -n 1024`** del contenedor `mesa-backend`: se saturaba en ~1000 conexiones simultáneas. `mesa-deploy.sh` ahora pasa `--ulimit nofile=65536:65536` (`CONTAINER_NOFILE`).
- **Memoria**: con ~24 KB por conexión, el contenedor de 2 GiB no es el cuello para decenas de miles de conexiones. Un `--max-old-space-size` acorde al cgroup evita que V8 pida heap de más y el OOM killer mate sin stack útil.
- **Redis**: `redis.conf` del VPS no define `maxmemory`; el contenedor está limitado a 512 MiB. Añadir `maxmemory 384mb` y `maxmemory-policy noeviction` convierte un OOM kill silencioso en errores explícitos de escritura (las colas BullMQ y la presencia no deben evictarse).
- **Escala horizontal**: el game-server ya usa `@colyseus/redis-presence` y `redis-driver`, así que varios procesos del motor detrás de Caddy comparten presencia cuando un solo hilo de Node no baste.
