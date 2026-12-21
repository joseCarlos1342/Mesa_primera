# Rutas del Proyecto

Mapa de rutas reales segun `apps/web/src/app`.

## Publicas y legales

| Ruta | Descripcion | Estado |
|---|---|---|
| `/` | Landing / entrada principal | Activa |
| `/privacy` | Politica de privacidad | Activa |
| `/terms` | Terminos y condiciones | Activa |
| `/rules` | Reglas publicas | Activa |
| `/security-policy` | Politica de seguridad publica | Activa |
| `/primera-riverada-los-4-ases` | Landing SEO/campana | Activa |

## Auth jugador

| Ruta | Descripcion | Estado |
|---|---|---|
| `/login/player` | Inicio de sesion jugador | Activa |
| `/login/player/verify` | Verificacion OTP jugador | Activa |
| `/login/player/device-verify` | Verificacion de dispositivo confiable | Activa |
| `/register/player` | Registro de jugador | Activa |
| `/register/player/verify` | Verificacion de registro | Activa |
| `/register/player/pin` | Creacion de PIN | Activa |
| `/register/player/biometric` | Alta de passkey/biometria | Activa |
| `/register/player/complete` | Cierre del onboarding | Activa |
| `/recovery` | Recuperacion de cuenta jugador | Activa |
| `/recovery/verify` | Verificacion OTP de recuperacion | Activa |
| `/recovery/pin` | Reasignacion de PIN | Activa |

## Auth admin

| Ruta | Descripcion | Estado |
|---|---|---|
| `/login/admin` | Login admin con email/password | Activa |
| `/login/admin/recovery` | Solicitud de recuperacion admin | Activa |
| `/login/admin/password` | Definicion de nueva password admin | Activa |
| `/login/admin/mfa` | Verificacion MFA admin | Activa |
| `/login/admin/mfa/setup` | Setup inicial de MFA admin | Activa |
| `/register/admin` | Alta asistida con invitación y asignación externa del rol | Activa |

## App jugador

| Ruta | Descripcion | Estado |
|---|---|---|
| `/dashboard` | Home operativa del jugador | Activa |
| `/lobby` | Lobby y listado de mesas | Activa |
| `/play/[id]` | Mesa de juego en vivo | Activa |
| `/wallet` | Wallet del jugador | Activa |
| `/wallet/deposit` | Solicitud de deposito | Activa |
| `/wallet/withdraw` | Solicitud de retiro | Activa |
| `/wallet/history` | Historial de wallet | Activa |
| `/profile` | Perfil y seguridad del jugador | Activa |
| `/stats` | Estadisticas del jugador | Activa |
| `/friends` | Sistema social de amistades | Activa |
| `/leaderboard` | Ranking / salon de la fama | Activa |
| `/replays` | Listado de replays del jugador | Activa |
| `/replays/[gameId]` | Replay individual | Activa |
| `/replays/mesa/[roomId]` | Replays agrupados por mesa | Activa |

### Comunidad de jugadores

La cabecera de la zona de jugadores muestra las cuentas conectadas y abre el chat global. En `/dashboard` y `/lobby`, «Busco mesa» publica el apodo y el avatar mientras se busca partida. Cada cuenta se cuenta una sola vez, incluso con varias pestañas. Un asiento desconectado en gracia sigue reservado y queda fuera del total en línea.

Para invitar, el jugador elige a alguien de la lista y se sienta en una mesa. También puede invitar desde la sala de espera. El destinatario ve el nombre de la mesa, la entrada y el pique. La invitación dura 60 segundos y no reserva plaza. Al aceptarla, el motor vuelve a comprobar la mesa y el saldo antes de continuar con la entrada habitual.

En `/friends`, la pestaña «Jugadores» permite buscar apodos y consultar el estado de conexión. Se muestran 20 cuentas de jugador por página y se actualiza la lista visible cada 15 segundos. Se excluyen la propia cuenta, administradores, cuentas bloqueadas y apodos provisionales que puedan revelar información privada. En la espera y durante la partida se puede pulsar el avatar de otro jugador. El motor comprueba que ambos ocupen la misma mesa y resuelve la cuenta del asiento antes de mostrar la opción de enviar o aceptar una solicitud. La amistad no es un requisito para transferir.

El chat conserva hasta 50 mensajes de los últimos 15 minutos. La voz de LiveKit se activa al elegir escuchar y solo transmite mientras se mantiene pulsado el botón para hablar. Cerrar el panel corta la voz. Al entrar a `/play/[id]` se cierra el chat global y se mantiene la voz propia de la mesa. El chat global vuelve a estar disponible al salir.

El canal autenticado de Socket.IO `/community` usa un proceso del motor por entorno para cruzar conexiones y asientos. Main y beta usan prefijos separados en Redis y salas de voz distintas. Para distribuir un entorno entre varios procesos habría que compartir la presencia y el enrutamiento de invitaciones entre ellos.

## App admin

| Ruta | Descripcion | Estado |
|---|---|---|
| `/admin` | Dashboard admin | Activa |
| `/admin/users` | Gestion de usuarios | Activa |
| `/admin/ledger` | Ledger global | Activa |
| `/admin/ledger/[userId]` | Ledger por usuario | Activa |
| `/admin/tables` | Control de mesas y lobby | Activa |
| `/admin/deposits` | Revision de depositos | Activa |
| `/admin/withdrawals` | Revision de retiros | Activa |
| `/admin/ganancias` | Rake y metricas financieras | Activa |
| `/admin/consultas` | Consultas y búsqueda global | Activa |
| `/admin/consultas/archive` | Archivo de consultas | Activa |
| `/admin/consultas/[issueId]` | Conversación y adjuntos de una consulta | Activa |
| `/admin/recovery` | Incidentes de partidas terminadas | Activa |
| `/admin/recovery/[gameId]/refunds` | Conciliación de devoluciones | Activa |
| `/admin/disputes` | Investigaciones internas (URL legacy) | Activa |
| `/admin/disputes/new` | Alta de investigación interna | Activa |
| `/admin/disputes/[id]` | Expediente de investigación | Activa |
| `/admin/audit` | Auditoria administrativa | Activa |
| `/admin/security` | Seguridad admin y recovery codes | Activa |
| `/admin/broadcast` | Broadcast masivo | Activa |
| `/admin/broadcast/history` | Historial de broadcast | Activa |
| `/admin/support` | Soporte | Activa |
| `/admin/alerts` | Alertas operativas | Activa |
| `/admin/server-log` | Log operativo | Activa |
| `/admin/rules` | Anexo del local publicado en `/rules` | Activa |
| `/admin/replays` | Replays admin | Activa |
| `/admin/replays/[gameId]` | Replay individual admin | Activa |
| `/admin/spectate/[roomId]` | Supervisión de presencia y voz, sin acceso a la mano | Activa |

## Notas de Mantenimiento

- Este archivo debe actualizarse cada vez que cambie `apps/web/src/app`.
- Antes de agregar o mantener una ruta aqui, verificar que exista realmente en `apps/web/src/app`.

## Documentacion Relacionada

- [ADMIN.md](../admin/ADMIN.md)
- [ADMIN_SECURITY.md](../admin/ADMIN_SECURITY.md)
- [ADMIN_TECHNICAL.md](../admin/ADMIN_TECHNICAL.md)
