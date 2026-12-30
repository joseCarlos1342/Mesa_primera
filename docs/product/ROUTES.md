# Rutas del proyecto · versión comercial

El mapa recoge las páginas de `apps/web/src/app`. «Activa» indica que la ruta está implementada bajo las condiciones de su sección. La [publicación](../deployment/README.md#estado-de-la-campaña) se verifica por separado.

| Sección | Acceso |
|---|---|
| Portada y documentos legales | Públicos. La aplicación puede redirigir una sesión ya iniciada. |
| Acceso y recuperación | Entrada pública. Verificación, clave y registro dependen del paso anterior y del estado de la cuenta. |
| Aplicación del jugador | Sesión válida y comprobación de dispositivo. El motor valida el asiento y el saldo al entrar. |
| Administración | Inicio de sesión y alta por invitación. El panel exige rol administrativo y segundo factor. Las acciones sensibles vuelven a comprobar permisos. |
| Desarrollo | `/play/demo` es una previsualización local. Fuera de desarrollo responde 404. |

La acción de alta y el reenvío de verificación de registro consultan `PLAYER_REGISTRATION_MODE` en [auth-actions.ts](<../../apps/web/src/app/(auth)/auth-actions.ts>). El modo `open` permite el alta y es el valor por defecto si falta la variable. Verificar la configuración efectiva del destino y los controles de Auth antes de abrir. La ruta de registro puede existir con las altas cerradas.

## Públicas y legales

| Ruta | Descripción | Estado |
|---|---|---|
| `/` | Landing / entrada principal | Activa |
| `/jugar` | Invitación del QR del club por correo o redirección temporal al destino configurado | Activa |
| `/privacy` | Política de privacidad | Activa |
| `/terms` | Términos y condiciones | Activa |
| `/rules` | Reglas públicas | Activa |
| `/security-policy` | Política de seguridad pública | Activa |
| `/primera-riverada-los-4-ases` | Landing SEO de campaña | Activa |

El QR de la web estable admite `GET` y `HEAD`. Con `MESA_QR_DESTINO=beta` abre `/register/player` solo si `MESA_BETA_WEB_ORIGIN` es el origen HTTPS del subdominio `beta` del club, opcionalmente seguido de dígitos. Con `oficial` vuelve a la portada. Cualquier otra configuración muestra la invitación por correo. Los enlaces de destino se construyen en el servidor y omiten los parámetros de la solicitud.

## Acceso del jugador

| Ruta | Descripción | Estado |
|---|---|---|
| `/login/player` | Inicio de sesión jugador | Activa |
| `/login/player/verify` | Verificación OTP jugador | Activa |
| `/login/player/device-verify` | Verificación de dispositivo confiable | Activa |
| `/register/player` | Registro de jugador | Condicionado al modo de registro |
| `/register/player/verify` | Verificación de registro | Activa |
| `/register/player/pin` | Creación de PIN | Activa |
| `/register/player/biometric` | Alta de passkey/biometría | Activa |
| `/register/player/complete` | Cierre del onboarding | Activa |
| `/recovery` | Recuperación de cuenta jugador | Activa |
| `/recovery/verify` | Verificación OTP de recuperacion | Activa |
| `/recovery/pin` | Reasignación de PIN | Activa |

## Acceso administrativo

| Ruta | Descripción | Estado |
|---|---|---|
| `/login/admin` | Login admin con email/password | Activa |
| `/login/admin/recovery` | Solicitud de recuperacion admin | Activa |
| `/login/admin/password` | Definicion de nueva password admin | Activa |
| `/login/admin/mfa` | Verificación MFA admin | Activa |
| `/login/admin/mfa/setup` | Setup inicial de MFA admin | Activa |
| `/register/admin` | Alta asistida con invitación y asignación externa del rol | Activa |

## Aplicación del jugador

| Ruta | Descripción | Estado |
|---|---|---|
| `/dashboard` | Home operativa del jugador | Activa |
| `/lobby` | Lobby y listado de mesas | Activa |
| `/play/demo` | Vista previa de la mesa | Solo desarrollo |
| `/play/[id]` | Mesa de juego en vivo | Activa |
| `/wallet` | Wallet del jugador | Activa |
| `/wallet/deposit` | Solicitud de depósito | Activa |
| `/wallet/withdraw` | Solicitud de retiro | Activa |
| `/wallet/history` | Historial de wallet | Activa |
| `/profile` | Perfil y seguridad del jugador | Activa |
| `/stats` | Estadísticas del jugador | Activa |
| `/friends` | Sistema social de amistades | Activa |
| `/leaderboard` | Ranking / salón de la fama | Activa |
| `/replays` | Listado de replays del jugador | Activa |
| `/replays/[gameId]` | Replay individual | Activa |
| `/replays/mesa/[roomId]` | Replays agrupados por mesa | Activa |

### Billetera y mesa

La solicitud de depósito queda pendiente de revisión. Tras la aprobación, el servidor [sincroniza el saldo](../admin/ADMIN_TECHNICAL.md#admin-walletts) del jugador sentado tanto en la espera como en una mano activa. El envío entre jugadores está condicionado por `transfers_enabled` y el [piloto de dos cuentas](../finance/transferencias-protocolo.md).

### Comunidad de jugadores

La cabecera de la zona de jugadores muestra las cuentas conectadas y abre el chat global. En `/dashboard` y `/lobby`, «Busco mesa» publica el apodo y el avatar mientras se busca partida. Cada cuenta se cuenta una sola vez, incluso con varias pestañas. Un asiento desconectado en gracia sigue reservado y queda fuera del total en línea.

Para invitar, el jugador elige a alguien de la lista y se sienta en una mesa. También puede invitar desde la sala de espera. El destinatario ve el nombre de la mesa, la entrada y el pique. La invitación dura 60 segundos y no reserva plaza. Al aceptarla, el motor vuelve a comprobar la mesa y el saldo antes de continuar con la entrada habitual.

En `/friends`, la pestaña «Jugadores» permite buscar apodos y consultar el estado de conexión. Se muestran 20 cuentas de jugador por página y se actualiza la lista visible cada 15 segundos. Se excluyen la propia cuenta, administradores, cuentas bloqueadas y apodos provisionales que puedan revelar información privada. En la espera y durante la partida se puede pulsar el avatar de otro jugador. El motor comprueba que ambos ocupen la misma mesa y resuelve la cuenta del asiento antes de mostrar la opción de enviar o aceptar una solicitud. La amistad no es un requisito para transferir.

El chat conserva hasta 50 mensajes de los últimos 15 minutos. La voz de LiveKit se activa al elegir escuchar y solo transmite mientras se mantiene pulsado el botón para hablar. Cerrar el panel corta la voz. Al entrar a `/play/[id]` se cierra el chat global y se mantiene la voz propia de la mesa. El chat global vuelve a estar disponible al salir.

El canal autenticado de Socket.IO `/community` usa un proceso del motor por entorno para cruzar conexiones y asientos. Main y beta usan prefijos separados en Redis y salas de voz distintas. Para distribuir un entorno entre varios procesos habría que compartir la presencia y el enrutamiento de invitaciones entre ellos.

## Panel administrativo

| Ruta | Descripción | Estado |
|---|---|---|
| `/admin` | Dashboard admin | Activa |
| `/admin/users` | Gestión de usuarios | Activa |
| `/admin/ledger` | Ledger global | Activa |
| `/admin/ledger/[userId]` | Ledger por usuario | Activa |
| `/admin/tables` | Control de mesas y lobby | Activa |
| `/admin/deposits` | Revisión de depósitos | Activa |
| `/admin/withdrawals` | Revisión de retiros | Activa |
| `/admin/ganancias` | Rake y métricas financieras | Activa |
| `/admin/consultas` | Consultas y búsqueda global | Activa |
| `/admin/consultas/archive` | Archivo de consultas | Activa |
| `/admin/consultas/[issueId]` | Conversación y adjuntos de una consulta | Activa |
| `/admin/recovery` | Incidentes de partidas terminadas | Activa |
| `/admin/recovery/[gameId]/refunds` | Conciliación de devoluciones | Activa |
| `/admin/disputes` | Investigaciones internas (URL legacy) | Activa |
| `/admin/disputes/new` | Alta de investigación interna | Activa |
| `/admin/disputes/[id]` | Expediente de investigación | Activa |
| `/admin/audit` | Auditoría administrativa | Activa |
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

## Notas de mantenimiento

- Este archivo debe actualizarse cada vez que cambie `apps/web/src/app`.
- Antes de agregar o mantener una ruta aquí, verificar que exista realmente en `apps/web/src/app`.

## Documentación relacionada

- [ADMIN.md](../admin/ADMIN.md)
- [ADMIN_SECURITY.md](../admin/ADMIN_SECURITY.md)
- [ADMIN_TECHNICAL.md](../admin/ADMIN_TECHNICAL.md)
