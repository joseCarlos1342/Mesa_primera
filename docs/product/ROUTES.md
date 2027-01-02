# Rutas del proyecto · Beta 1

El mapa recoge las páginas de `apps/web/src/app`. «Activa» indica que la ruta está implementada bajo las condiciones de su sección. La [publicación](../deployment/README.md#estado-de-la-campaña) se verifica por separado.

| Sección | Acceso |
|---|---|
| Portada y documentos legales | Públicos. La aplicación puede redirigir una sesión ya iniciada. |
| Acceso y recuperación | Entrada pública. Verificación, clave y registro dependen del paso anterior y del estado de la cuenta. |
| Aplicación del jugador | Sesión válida y comprobación de dispositivo. El motor valida el asiento y el saldo al entrar. |
| Administración | Inicio de sesión y alta por invitación. El panel exige rol administrativo y segundo factor. Las acciones sensibles vuelven a comprobar permisos. |
| Desarrollo | `/play/demo` es una previsualización local. Fuera de desarrollo responde 404. |

En Beta 1, la admisión requiere campaña activa, filtro de alta y el modo de registro correspondiente. El [control de registro](../../apps/web/src/lib/security/beta-registration.ts) interpreta `BETA_REGISTRATION_MODE` como `open`, `invite_only` o `closed`. En producción, si falta el valor, las altas quedan cerradas. Verificar también las invitaciones y los cupos de SMS. La [bitácora](BETA1_SEGUIMIENTO.md#próximos-bloques-y-criterio-de-apertura) recoge el último estado verificado.

## Públicas y legales

| Ruta | Descripción | Estado |
|---|---|---|
| `/` | Landing / entrada principal | Activa |
| `/jugar` | QR anterior del club. Las visitas GET y HEAD redirigen a `/` sin parámetros para respetar el estado de la campaña y la sesión. | Redirección temporal 307 |
| `/privacy` | Política de privacidad | Activa |
| `/terms` | Términos y condiciones | Activa |
| `/rules` | Reglas públicas | Activa |
| `/security-policy` | Política de seguridad pública | Activa |
| `/primera-riverada-los-4-ases` | Landing SEO de campaña | Activa |

**Beta 1.** La portada explica las fichas y las operaciones únicas en `/#promo`. Los accesos de jugador enlazan ese resumen. La demo no ofrece acceso con Google. En Inicio, el enlace apunta a `/rules#tiempo-y-dinero`. El apartado `/#tutoriales` contiene nueve guías narradas sobre registro, acceso, instalación, amigos, recarga, envío, primera partida, menú de mesa y reportes. Los recursos anteriores con instrucciones de pagos se conservan en `apps/web/archivo-multimedia/`, fuera de `public/`.

En `/#video`, «Cómo jugar» abre el [tutorial de la beta](https://youtu.be/NlN2dRrcLks) en el reproductor de YouTube solo al pulsar «Ver tutorial». Cambiar de selección detiene el video anterior. «Conozca el club» conserva la presentación vertical para pantallas de menos de 768 px y la horizontal para las demás. Los MP4 de dos minutos, sus portadas y las pistas de subtítulos en español viven en `public/noprecache/beta1/` para evitar la descarga durante la instalación.

## Acceso del jugador

| Ruta | Descripción | Estado |
|---|---|---|
| `/login/player` | Inicio de sesión jugador | Activa |
| `/login/player/verify` | Verificación OTP jugador | Activa |
| `/login/player/device-verify` | Verificación de dispositivo confiable | Activa |
| `/register/player` | Registro de jugador | Condicionado al modo de registro |
| `/register/player/verify` | Verificación de registro | Activa |
| `/register/player/pin` | Creación de PIN | Activa |
| `/recovery` | Recuperación de cuenta jugador | Activa |
| `/recovery/verify` | Verificación OTP de recuperacion | Activa |
| `/recovery/pin` | Reasignación de PIN | Activa |

En la creación y recuperación de la clave, cada fila de seis cifras tiene su propio botón «Mostrar» u «Ocultar». Si las filas completas difieren, «Guardar» lleva a la primera cifra distinta de la confirmación. Corregir cualquiera de las filas actualiza el aviso al instante. Al enviar el formulario o dejar la pestaña se vuelven a ocultar los dígitos.

La portada y el registro usan el calendario de la campaña. Si solo se pausaron las altas, el registro ofrece iniciar sesión. Si la campaña terminó, se retiran el formulario inicial y la verificación pendiente por SMS. Quien ya confirmó su celular conserva el paso de creación de clave mientras siga vigente su permiso de un solo uso. El cierre de la campaña impide iniciar partidas y solicitar fichas. Una sesión vigente permite consultar el saldo confirmado de la propia cuenta, sus movimientos y partidas.

En `/register/player` solo se pide código cuando `BETA_REGISTRATION_MODE=invite_only`. El servidor sigue comprobando el modo y el acceso a la campaña. En «Identidad en la mesa» se puede elegir una ilustración o una foto pública JPG, PNG o WebP de hasta 10 MB. La pestaña prepara un recorte cuadrado de hasta 512 px y envía al registro solo una referencia. La foto se guarda en Storage desde la sesión del jugador una vez confirmado el teléfono y creada la clave. Si pasan 15 minutos, se cierra la pestaña o falla la carga, se conserva la identidad de respaldo y se puede cambiar desde Perfil. El motor acepta la imagen únicamente en la ruta pública de avatares del propio jugador en el Supabase configurado.

Si el teléfono ya se verificó pero el registro quedó sin clave, se retoma en `/login/player` con el mismo número. Un nuevo código en `/login/player/verify` permite completar el alta en `/register/player/pin`. Se conserva la cuenta. El límite de un SMS por minuto también se aplica al retomar el registro.

Durante la creación o recuperación de la clave, la barra superior evita precargar la portada. Leer `/` con GET o HEAD mientras hay una clave pendiente conserva la sesión temporal. El permiso de un solo uso se valida al guardar la clave y el acceso a las rutas privadas sigue exigiendo una sesión completa.

Tras confirmar el teléfono y guardar el PIN, el jugador entra en `/dashboard` con la sesión ya iniciada. El reconocimiento del dispositivo dura 30 días. Mientras la cookie y la confirmación en la base sigan vigentes, se entra con el PIN sin otro SMS. Un navegador distinto, borrar datos o perder la confianza puede exigir verificar el dispositivo de nuevo.

En el panel, el jugador que entra desde el navegador ve la invitación a instalar 4 Ases. Si el navegador ofrece el instalador, el botón lo abre. En los demás casos hay instrucciones por plataforma. Al cerrar el aviso se respeta la decisión durante ese inicio de sesión. La app abierta en modo independiente no muestra la invitación.

Al cerrar la invitación a instalar 4 Ases, queda un acceso compacto en Inicio. El aviso completo regresa tras 24 horas o al iniciar otra sesión. Se oculta al instalar y al abrir la aplicación desde el icono.

En Android, Inicio muestra un botón para pedir directamente al sistema los permisos pendientes de avisos y micrófono. Se ofrece la huella por separado si el dispositivo la admite. En iPhone y iPad, la aplicación instalada reúne las opciones en «Prepara tu dispositivo». Si se cierra la hoja, Inicio conserva un acceso para revisar los permisos pendientes. En todos los casos se puede volver desde `/profile`.

El navegador conserva los permisos. La aplicación consulta su estado al volver al primer plano, libera el micrófono tras comprobarlo y orienta al jugador hacia Ajustes si hay un bloqueo. La voz en mesa usa el proyecto de LiveKit de la beta.

La aplicación de OneSignal que figura como «Primera Riverada los 4 Ases - Producción» queda reservada exclusivamente para Beta 1. La web y el motor exigen su identificador y usan `beta1:<id de usuario>` para vincular y enviar avisos individuales. El nombre de la aplicación es histórico. No enviar campañas a toda la audiencia. Antes del lanzamiento estable, crear otra aplicación con sus propias claves y comprobar la desvinculación de suscripciones de prueba.

En dispositivos compatibles se ofrece el desbloqueo local con el autenticador del sistema. Al reabrir una sesión vigente o después de 30 minutos de inactividad, el jugador usa la credencial inscrita en ese dispositivo. El sistema elige entre huella, reconocimiento facial u otro método de verificación. Tras cerrar sesión se requieren celular y clave. El formulario permite el autocompletado con el gestor de contraseñas del dispositivo y conserva la verificación de dispositivos nuevos.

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

**Condiciones de la demo.** El alta por teléfono y el reenvío de códigos de registro requieren una campaña activa y el registro abierto o una invitación válida. El acceso de jugadores usa teléfono y PIN. No hay alta con Google ni passkeys. `/api/auth/callback` devuelve 410. Las pantallas de verificación no llevan el teléfono en la URL. El navegador conserva una referencia temporal de diez minutos en una cookie HttpOnly y la web valida el flujo en Redis. La ayuda sin sesión abre un borrador de correo sin incluir datos del formulario. El inicio y la billetera consultan la bienvenida antes de mostrar el saldo. El lobby comprueba el acceso antes de cargar mesas. Con la campaña en pausa se puede iniciar sesión, usar soporte y recuperar una plaza vigente desde la mesa. El motor comprueba por separado los asientos nuevos y el inicio de cada mano. La billetera muestra fichas de prueba. La recarga gratuita requiere campaña activa, salir de la mesa y resolver cualquier mano pendiente. Los recibos siguen disponibles al cerrar la campaña. Cada jugador puede enviar fichas una vez desde la billetera o la sala de espera. El cupo es común y se mantienen bloqueadas las transferencias de dinero. Ver [seguimiento §31–33](BETA1_SEGUIMIENTO.md).

| Ruta | Descripción | Estado |
|---|---|---|
| `/dashboard` | Home operativa del jugador | Activa |
| `/lobby` | Lobby y listado de mesas | Activa |
| `/play/demo` | Vista previa de la mesa | Solo desarrollo |
| `/play/[id]` | Mesa de juego en vivo y envío entre jugadores de la sala de espera | Activa |
| `/wallet` | Saldo de fichas y envío por apodo exacto con ambos jugadores fuera de mesa | Activa |
| `/wallet/recharge` | Confirmar la única recarga gratuita o consultar su recibo | Activa en demo |
| `/wallet/deposit` | Redirige a `/wallet/recharge` sin iniciar una operación | Solo redirección en demo |
| `/wallet/withdraw` | Vuelve a `/wallet` | Solo redirección en demo |
| `/wallet/history` | Recibos propios de bienvenida, recarga, envíos y fichas recibidas | Activa |
| `/profile` | Perfil y seguridad del jugador | Activa |
| `/stats` | Estadísticas del jugador | Activa |
| `/friends` | Sistema social de amistades | Activa |
| `/leaderboard` | Ranking / salón de la fama | Activa |
| `/replays` | Listado de replays del jugador | Activa |
| `/replays/[gameId]` | Replay individual | Activa |
| `/replays/mesa/[roomId]` | Replays agrupados por mesa | Activa |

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
| `/admin/deposits` | Revisión de depósitos | Inhabilitada en demo (404) |
| `/admin/withdrawals` | Revisión de retiros | Inhabilitada en demo (404) |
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
