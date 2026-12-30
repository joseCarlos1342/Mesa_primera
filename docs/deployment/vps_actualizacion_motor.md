# VPS de Mesa Primera: aprovisionamiento seguro y operación

## Beta 1

El [parte de operación](README.md#estado-de-la-campaña) del 17 de diciembre de 2026 registra el cambio a la beta. La web pasó de `a1e07aa` a `daf4afce`. El motor de referencia y el puente se prepararon en `a1e07aa`. Comprobar las tres revisiones, la salud y la ocupación antes de cualquier relevo. Evitar sustituciones con una mano activa o una reserva en gracia.

La preparación inicial se conserva para reproducir el procedimiento. Con la campaña iniciada, usar las comprobaciones de pausa y reversión. Mantener desactivados los automatismos de la instalación comercial.

| Recurso | `beta1-demo` | `main` |
|---|---|---|
| Paquete en GHCR | `mesa-game-server-beta1-demo` | `mesa-game-server` |
| Etiqueta móvil y por revisión | `beta1-demo` y `beta1-demo-sha-<40 hex>` | `main` y `sha-<40 hex>` |
| Binario, servicio y temporizador | `mesa-beta1-deploy` | `mesa-deploy` |
| Configuración y grabaciones | `/etc/mesa-beta1` y `/srv/mesa-beta1/replays` | `/etc/mesa` y `/srv/mesa/replays` |
| Motor y red privada | `mesa-beta1-backend` y `mesa-beta1-internal` | `mesa-backend` y `mesa-internal` |
| Redis privado | `mesa-beta1-redis:6380` | `mesa-redis:6380` |
| Puertos del host en loopback | `2667` para juego y `2668` para Socket.IO | `2567` y `2568` |

### Antes del primer cambio

> Referencia del corte inicial. La decisión de apertura y la validación posterior figuran en el [seguimiento](../product/BETA1_SEGUIMIENTO.md#próximos-bloques-y-criterio-de-apertura).

- El flujo estable y su temporizador pueden seguir activos hasta verificar lo contrario. Bloquear publicaciones desde `main` y `dev` antes de fusionar. Comprobar permisos, condiciones del plan de alojamiento y una ventana de mantenimiento con el propietario.
- Someter cada cambio remoto a aprobación separada. Una imagen en GHCR no implica que se haya desplegado. Registrar por separado la aprobación de web, motor, base y cambio de tráfico.
- Probar en el mismo dominio la renovación de la PWA, invalidación de cachés, cierre de sesiones antiguas y redirecciones de Auth. Mantener las integraciones opcionales apagadas hasta validarlas.

### Preparación y pausa de la beta

1. Verificar el [respaldo y la lista de dependencias](README.md#respaldo-de-beta-1). Confirmar el proyecto y el corte de escritores antes de cualquier cambio. El propietario decide y realiza el restablecimiento. Durante el corte servir una página de mantenimiento que no dependa de Auth ni de la base. Cerrar el registro en la web y en Auth. El proyecto requiere estructura completa y servicios gestionados, con Auth y Storage. El ensayo de Docker no es un respaldo.
2. Tras las migraciones autorizadas, antes de crear usuarios, revisar en una sesión de mantenimiento `supabase/snippets/prepare_beta1.sql`. Cargar el archivo solo crea una función temporal. En la misma sesión, `pg_temp.prepare_beta1(destino, inicio)` recibe el destino `beta1-demo` y un instante futuro acordado con zona horaria. Preparar únicamente con permiso. Rechaza datos anteriores, campaña existente, controles de acceso incompletos o fecha inválida. Inserta tres mesas comunes para siete jugadores y un plazo revisable de 720 horas con `enabled=false`. No modifica una campaña previa. La base local se prueba con `beta_local.py`.
3. Verificar el administrador con MFA, el catálogo de tres mesas, dominio, certificados, servicio de OTP, correo de ayuda, Redis y la misma revisión en web y motor. Comprobar altas directas y proveedores deshabilitados en Auth. Revisar que la aplicación esté cerrada desde fuera. No abrir por el solo hecho de que haya llegado la fecha. Tras el GO, habilitar la campaña y luego el registro controlado con las autorizaciones correspondientes.
4. Durante la campaña, `/live` comprueba el proceso. `/ready` y `/health` deben responder 200, con contadores fiables y `version` igual al SHA de la imagen de la demo. El instalador fija `MESA_ENGINE_VERSION` a partir de la etiqueta de revisión verificada tanto al arrancar como al revertir. Un proceso de Colyseus admite hasta cinco mesas. No multiplicar instancias sin compartir el cupo. Comprobar la carga del servicio vecino antes de ampliar.
5. Ante caída, lecturas incoherentes, descuadre o fallos de admisión, cerrar el registro y pausar la campaña con `enabled=false`. Detener la publicación automática. Conservar evidencia sin cartas ni identificadores en informes públicos. Avisar a los afectados por el canal operativo autorizado y ofrecer ayuda desde la mesa. Permitir finalizar las manos confirmadas. En una interrupción ordinaria respetar los 60 segundos de reconexión. Tras caída completa, conservar E-008 cerrado y las incidencias en revisión manual. No forzar reemplazos, pagos, reembolsos ni reinicios de cupos.
6. Para reabrir, exigir causa resuelta, incidencias revisadas, servicios saludables, respaldo verificable, ausencia de operaciones duplicadas y conciliación completa a cero. Conservar la misma fila de campaña y fechas salvo ampliación aprobada. Revisar cada semana uso de recargas, fichas disponibles, manos por jugador y reportes. Si se cierra definitivamente, aplicar el protocolo de archivo y no reutilizar el historial en producción real.

### Reversión de la beta

Registrar antes del cambio el proyecto y despliegue web anterior, la revisión completa del motor y el digest esperado. Para volver a una beta compatible, cerrar nuevas admisiones, esperar a que terminen las partidas y respetar la ventana de reconexión. Confirmar el corte estable y mantener deshabilitados ambos temporizadores. Tras la autorización, fijar la revisión anterior en `/etc/mesa-beta1/deploy.env` y usar ese mismo SHA completo en el comando. En modo local, verificar que la imagen anterior sigue en el VPS, restablecer el digest aprobado de esa revisión en `images.conf` y coordinar la reversión del puente antes de volver a admitir jugadores. Cambiar solo la etiqueta no selecciona otra imagen local.

```bash
sudo systemctl disable --now mesa-beta1-deploy.timer
sudo /usr/local/bin/mesa-beta1-deploy --image-tag "beta1-demo-sha-${REVISION_ANTERIOR:?}"
```

Antes de ejecutar un cambio, anotar el ID del despliegue web, el SHA y digest del motor, los temporizadores activos y los comandos de reversión. Si hay una beta anterior compatible, promoverla en `mesa-primera-web` y recuperar la imagen de la misma revisión con el servicio beta. En el primer corte o si cambió el esquema de forma incompatible, dejar la portada de mantenimiento, el registro y las mesas cerrados. Nunca apuntar la versión comercial a la base de la campaña. En SQL, usar migraciones compensatorias y preservar el historial.

### Publicación controlada

**Antes de preparar la web.** Las vistas previas desactivadas y la orden de ignorar compilaciones de Git no impiden que una publicación manual reasigne el dominio. Registrar la versión que sirve la portada. En una publicación autorizada desde una copia limpia de la revisión aprobada, usar [`--prod --skip-domain`](https://vercel.com/docs/cli/deploy#skip-domain) si se usa la CLI. Verificar que el dominio sigue en la versión anotada, que la URL temporal tiene acceso restringido y que Vercel reconoció la rama y el SHA correctos. No promover ni simular metadatos si falta algún dato. Mantener cerradas las altas tanto en la web como en Auth.

1. Preparar y comprobar de forma independiente el respaldo, la restauración y el proyecto Supabase reservado en [§28 del seguimiento](../product/BETA1_SEGUIMIENTO.md#28-separación-de-la-beta-y-la-versión-estable--2026-12-14). Verificar el esquema y las migraciones aditivas con la campaña cerrada. El flujo `db-suites.yml` sigue separado y no ejecuta las pruebas SQL automáticamente al enviar cambios a esta rama.
2. En GitHub, comprobar la variable de repositorio `MESA_PUBLISH_BETA1_DEMO`. Solo el valor exacto `true` y un envío a `beta1-demo` permiten publicar después de superar calidad y las pruebas de navegador. Una PR, una ejecución manual o la eliminación de la rama quedan fuera. Solo el trabajo de publicación puede escribir paquetes. Revisar las [dependencias entre trabajos](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idneeds) y el [contexto del evento](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context). Comparar el digest de la ejecución con GHCR. Las etiquetas de canal y revisión detectan cruces accidentales y no sustituyen la verificación de procedencia.
   Para volver al estado anterior con autorización, comprobar que la variable sigue siendo la creada en §64.4 y ejecutar `gh variable delete MESA_PUBLISH_BETA1_DEMO --repo joseCarlos1342/Mesa_primera`. Verificar su ausencia y revisar por separado las ejecuciones ya iniciadas. Los paquetes existentes se conservan.
3. En `mesa-primera-web` (`apps/web`, Node 24.x), antes de integrar cambios, bloquear vistas previas y la promoción automática al dominio. Confirmar que los envíos a `main` y `dev` solo ejecutan pruebas. Revisar los [controles de Git por revisión](https://vercel.com/docs/project-configuration/git-configuration#gitdeploymentenabled). El archivo de una rama no protege las demás. Para la campaña, cambiar la rama de producción a `beta1-demo` y preparar su revisión aprobada sin tráfico. Exigir `VERCEL=1`, `VERCEL_ENV=production`, `VERCEL_GIT_COMMIT_REF=beta1-demo` y `VERCEL_PROJECT_ID` idéntico al ID del proyecto actual configurado en `MESA_BETA_VERCEL_PROJECT_ID`. Comprobar los metadatos y la revisión antes de [promover manualmente](https://vercel.com/docs/deployments/promoting-a-deployment). Si la plataforma no permite separar preparación y promoción, detener la publicación.
4. Usar `MESA_BETA_TARGET=beta1-demo` en web y motor. Validar por separado las credenciales de Auth, Storage, servicios auxiliares y secreto interno. Configurar `MESA_BETA_GAME_ORIGIN` en `https://motor-beta.primerariveradalos4ases.com`. Tanto `APP_URL` como `MESA_BETA_WEB_ORIGIN` deben ser `https://primerariveradalos4ases.com` sin barra final. En la web deben coincidir `GAME_SERVER_URL`, `SOCKET_URL` y sus dos versiones `NEXT_PUBLIC_`. Verificar DNS y TLS. Para ese dominio Caddy debe enviar `/socket.io/*` a `127.0.0.1:2668` y el resto a `127.0.0.1:2667`. Conservar las restricciones de acceso a rutas internas.
5. Aprovisionar una red y una instancia Redis exclusivas con volumen propio y autenticación, sin puertos públicos. En el motor definir `REDIS_HOST=mesa-beta1-redis`, `REDIS_PORT=6380`, `REDIS_PASSWORD` y `REDIS_URL` con usuario `default`, esa contraseña codificada con `encodeURIComponent` y el mismo host y puerto, sin ruta ni parámetros. En Vercel usar el [servicio de coordinación](#coordinación-privada-entre-vercel-y-el-vps). El cliente directo de la web se reserva para Redis local. OPS-01 exige probar ambos extremos en destino.
6. Con autorización por operación, cerrar admisiones, drenar la actividad, deshabilitar y detener el temporizador estable, esperar a que termine su actualizador, detener el motor estable, comprobar que no quedan procesos escribiendo en la base y cerrar su ruta pública. Conservar su configuración y volúmenes. Después, instalar desde una revisión verificada de `beta1-demo` con `sudo bash infra/vps/install.sh`. Completar `deploy.env` y `runtime.env` de la demo con propietario `root:root` y modo `600`. Usar `DEPLOY_CHANNEL=beta1-demo`, `IMAGE_TAG=beta1-demo-sha-<40 hex>` de la revisión aprobada, propietario de GHCR en minúsculas e `IMAGE_SOURCE=local` con el actualizador de §64.9. El instalador no habilita el temporizador. Verificar unidades, red, rutas, memoria y espacio antes de iniciar manualmente `mesa-beta1-deploy.service`. Medir la carga de tres mesas junto con los servicios vecinos antes de abrir.
7. Mantener la ventana de mantenimiento durante todo el recambio. El actualizador comprueba antes de acceder a GHCR y de sustituir el contenedor que el motor y actualizador estables estén inactivos y ambos temporizadores detenidos y deshabilitados o enmascarados. Valida canal y revisión, prueba el destino sin red y arranca por ID. Con jugadores, partidas o contadores inciertos se aplaza el recambio. `--force` permite reinstalar la misma imagen sin saltarse esas comprobaciones. Si fallan el arranque o la salud intenta recuperar la imagen previa de la demo y devuelve error. Revisar `journalctl -u mesa-beta1-deploy`, `/health`, Caddy, Redis y la versión real. Verificar que el motor y el temporizador estables siguen detenidos. Probar alta, MFA, saldo, partida y reporte antes de abrir. Mantener el temporizador deshabilitado y publicar por revisión aprobada.

### Prueba privada de Vercel

Durante la preparación privada de §64.7 se configuró `beta1-demo` como rama de producción y se desactivó la asignación automática de dominios. Las pruebas se hicieron con protección de acceso.

**Publicación inicial del 17 de diciembre de 2026 (§67.1).** En `mesa-primera-web` se promovió manualmente la revisión `a1e07aa` de `beta1-demo`. El dominio raíz y www apuntaron inicialmente a esa revisión con las altas cerradas. Ese mismo día se habilitó el acceso anticipado y la web pasó a `daf4afce`. El [seguimiento de la beta](../product/BETA1_SEGUIMIENTO.md) recoge ambos cambios en §§67.7 y 67.8. Para futuros relevos comprobar las asignaciones y conservar la referencia anterior antes de la [promoción manual](https://vercel.com/docs/deployments/promoting-a-deployment).

Para repetir la validación con autorización, verificar la protección y los dominios antes y después. Pedir una compilación desde la integración nativa de GitHub con rama y SHA completos. La excepción a la orden de omitir compilaciones debe limitarse a esa solicitud y al SHA aprobado. Confirmar que no se asigna ningún dominio de cliente. Probar sin sesión y después con [Vercel CLI autenticado](https://vercel.com/docs/cli/curl) contra la URL concreta. Verificar arranque, portada, acceso y redirección de las rutas restringidas. Una prueba auxiliar precompilada por CLI puede registrar los metadatos del commit sin que las variables de sistema lleguen a la función. Nunca completar a mano las variables de identidad de Git ni promover un artefacto de diagnóstico.

**Reversión de la preparación de Vercel (§64.7).** Antes de modificar el proyecto, comparar el despliegue activo de producción con las asignaciones del dominio raíz y de www. Conservar la referencia de ambos fuera del repositorio. Mantener las vistas previas desactivadas, la orden de ignorar compilaciones y Vercel Authentication. Usar `pnpm exec vercel deploy --prebuilt --prod --skip-domain` solo desde una salida de prueba aislada y verificada. No promover la prueba. Tras verificar que carece de dominios activos, retirar solo esa prueba temporal con `pnpm exec vercel remove <id-prueba> --safe --confirm-name <id-prueba>`. Si se detecta un cambio de tráfico, detener la operación y recuperar la versión anterior mediante `pnpm exec vercel rollback <id-anterior>` con la autorización correspondiente.

Para deshacer la configuración con autorización, mantener bloqueada la promoción, cotejar las entradas con el inventario previo y restaurar la rama con `pnpm exec vercel project update mesa-primera-web --git-branch main`. Retirar únicamente las entradas nuevas de producción de la campaña con `pnpm exec vercel env rm <nombre> --project mesa-primera-web --environment production`. Restituir los nombres reservados de la versión estable mediante `PATCH /v9/projects/{project}/env/{id}` con solo la clave original. Restaurar los destinos originales de las entradas compartidas. En la conexión de Upstash el prefijo `ESTABLE` mantiene separados los nombres de la versión anterior. La CLI 69.2.0 rechazó el prefijo vacío en la simulación. Para restaurar los nombres originales, comprobar primero que el panel del proveedor permite volver a la configuración sin prefijo. Si no lo permite, conservar la conexión y mantener la versión anterior desplegada hasta preparar una reversión validada. No eliminar el almacén ni rotar sus claves. Una vez verificados los dominios y la versión que debe servirlos, restaurar la asignación automática solo si procede mediante `PATCH /v9/projects/{project}` con `autoAssignCustomDomains` activo.

### Preparación local de los destinos de Beta 1

Desde la raíz de la rama, ejecutar primero la simulación. La simulación admite zonas de ejemplo, muestra un resumen y descarta las claves en memoria. El segundo comando solo guarda la preparación con el dominio acordado desde `beta1-demo`, sin cambios pendientes ni archivos nuevos sin seguimiento. Antes de guardarla, comprobar el SHA completo en GitHub y el resultado de CI.

```bash
pnpm --filter game-server exec tsx ../../infra/vps/prepare-beta1.mjs primerariveradalos4ases.com
pnpm --filter game-server exec tsx ../../infra/vps/prepare-beta1.mjs primerariveradalos4ases.com --prepare
```

El directorio privado `$HOME/.mesa-beta1-<SHA>` tiene modo 700. Los siete archivos tienen modo 600 y contienen material **sin cifrar**. Mantenerlos fuera de Git, carpetas sincronizadas, incidencias y registros. Si el directorio ya existe se detiene la preparación. Conservar un solo conjunto por revisión, custodiarlo en el gestor de secretos autorizado y retirar la copia temporal tras verificar la transferencia. Ante una exposición, rotar las claves y actualizar juntos los servicios que las comparten.

| Archivo | Destino tras aprobación | Verificación previa |
|---|---|---|
| `vercel.template` | `mesa-primera-web`, dominio principal | Verificar el ID del proyecto actual, Turnstile, Supabase y Access. Revisar cada variable. Evitar copiar en bloque secretos de otro entorno. |
| `runtime.template` | `/etc/mesa-beta1/runtime.env` | Completar la clave del motor de Supabase. Comprobar el origen web y el secreto compartido exclusivamente con el servidor web. |
| `bridge.template` y `redis.acl` | `/etc/mesa-beta1/bridge.env` y ACL de Redis | El proceso de coordinación comparte la clave de firma con la web. Redis recibe los hashes de dos contraseñas distintas. Aplicar los permisos por proceso del apartado siguiente. |
| `deploy.template` y `images.template` | `/etc/mesa-beta1/deploy.env` e `images.conf` | Fijar los digests verificados y dejar las credenciales de GHCR vacías en modo local. Comprobar que motor y servicio de coordinación proceden de la misma revisión. |
| `Caddyfile.beta1` | Sitio adicional `motor-beta.<zona>` | Validar la configuración conjunta con `caddy adapt --validate`. Conservar el bloque `route` que evalúa los bloqueos antes del reenvío. Probar 403 sin clave en rutas internas y repeticiones, 404 en el monitor, 200 en salud y la negociación de Socket.IO. Confirmar DNS, IP de cliente y TLS y conservar los demás sitios. |

La generación local no crea recursos. La coordinación de §64.7 se verificó desde una función real de Vercel, con Access, túnel exclusivo y DNS con proxy. Dejar apagados voz, push y alertas externas hasta verificar sus destinos independientes. Mantener bloqueada la apertura hasta confirmar respaldo, recuperación, pruebas conjuntas y reversión.

### Coordinación privada entre Vercel y el VPS

**Estado de §64.11.** Redis y el puente están activos en redes separadas de los servicios estables. El túnel gestionado `mesa-primera-beta1` tiene un conector activo y un único [CNAME con proxy hacia el túnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/) para coordinación. La aplicación de Access `Mesa Primera Beta 1 - Coordinacion` autoriza solo la identidad de Vercel. Verificar estos recursos antes de cualquier cambio. Evitar duplicarlos o reemplazarlos. Vercel ya tiene las dos credenciales de Access, el origen y la clave de firma del puente en producción. En Vercel se retiró Redis directo del entorno activo de la beta mediante el prefijo de la integración estable. Antes de abrir, medir el consumo del límite de tráfico y validar la coordinación con el proceso completo del motor de beta.

**Archivos en uso.** En `/etc/mesa-beta1` se usan `redis.acl`, `bridge.env`, `compose.beta1.yml`, `images.conf` y `tunnel.token`. No sobrescribirlos al generar un nuevo juego de plantillas. La ACL y el puente se corresponden con las claves de la preparación privada de `62ada88`. De esa preparación se conservaron las claves verificadas de Redis, coordinación y comunicación interna entre la web y el motor. Conservar el dominio raíz y fijar la revisión de entrega aprobada al preparar web y motor. Si se decide rotar las claves, cerrar el acceso y actualizar ambos extremos de forma coordinada.

**Sesión única (§65.8).** Para activar la corrección hay que aplicar primero la migración `20261216195121_beta1_session_device.sql` durante el corte autorizado y usar la imagen de la misma revisión de `beta1-demo`. La reserva de `775e7b5` aún depende del aviso de Redis. Publicar una imagen en GHCR no instala el motor ni actualiza el puente.

**Reserva del motor anterior al arranque (§66.2).** La carpeta de root `/etc/mesa-beta1/preparacion-a1e07aa` tiene modo 700. Contiene el instalador, el actualizador, el ejemplo de despliegue y las dos unidades de la revisión aprobada, además de `deploy.template`, `runtime.template` y `Caddyfile.beta1`. Los dos scripts tienen modo 700 y los demás archivos 600. La plantilla de ejecución contiene secretos. No mostrarla ni copiarla al repositorio. El origen de campaña es el dominio raíz. La clave de Supabase y las credenciales de GHCR siguen en blanco. Se comprobó el modo local de la plantilla. El instalador no se ejecutó. Conservar la reserva de `775e7b5` para la reversión del último relevo privado.

Comprobar el SHA, el digest y la coincidencia con la web y el puente antes de utilizar esta reserva. Si cambia la revisión, preparar una nueva. Se verificaron los scripts con `bash -n`, el sitio aislado con `caddy adapt` y copias temporales con `systemd-analyze verify`, ajustando solo el destino de ejecución en la copia de la unidad. Falta verificar las unidades instaladas y la configuración conjunta de Caddy en el paso 6. Mantener el motor sin DNS hasta autorizar el cambio de tráfico.

**Imágenes en uso en el VPS para Linux amd64.** Las tres descargas se fijaron por digest. El puente de prueba de `70cbacc` se conserva aparte. No usar Redis 7 estable para la beta.

| Imagen | Digest SHA-256 | Usuario verificado localmente |
|---|---|---|
| `redis:8.12.2-alpine` | `784c64a831a6005c2f37c2a3442beb9713360aa91f4c8c89e85af2a0e8428c1d` | Redis 999, grupo 1000 |
| `mesa-game-server-beta1-demo` de [`a1e07aa`](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49955404072) | `3557b414d7aa98f461c1bb5b90cf97181ece574d9ac20669f4c75fc9bc8092ae` | node 1000, solo el proceso del puente |
| `cloudflare/cloudflared:2026.12.0` | `a6be94f4f1c8099e26560097c16155037e23764ac60c1bfb1274a1bf3a01a096` | 65532, grupo 65532 |

Reservar `/etc/mesa-beta1/images.conf.pending` para esos dos digests, con `BRIDGE_DIGEST` vacío. Para revertir solo esta reserva con autorización, verificar que sigue intacta, que el destino está libre y que no hay servicios de beta activos. Ejecutar `sudo mv -T -n /etc/mesa-beta1/images.conf.pending /etc/mesa-beta1.images.conf.inactivo` y verificar que permanece restringida a root. Hacerlo antes de aplicar la reversión de los tres archivos originales.

Para el paso 5, cotejar el manifiesto con la revisión aprobada. El archivo activo `images.conf` contiene los tres digests verificados. El archivo parcial `images.conf.pending` quedó fuera de la ejecución. La ACL y el token tienen modo 400 para sus respectivos usuarios dentro del directorio de root de modo 700. Comprobar de nuevo el mapeo de usuarios y validar Compose con el perfil del túnel al cambiar de imagen. Si el motor se instala desde una revisión posterior, verificar y actualizar también el puente antes de abrir.

**Selección de imagen (§64.9).** La nueva plantilla usa `IMAGE_SOURCE=local`. Confirmar primero que el digest publicado por CI corresponde a la revisión aprobada. Con autorización, descargar antes del corte con `sudo docker pull "ghcr.io/josecarlos1342/mesa-game-server-beta1-demo@sha256:${DIGEST_APROBADO:?}"`. Verificar el ID, canal y revisión de esa imagen. Mantener `images.conf` como archivo normal de root con modo 600 y una asignación por línea. El propietario oficial y `BRIDGE_DIGEST` deben coincidir con la imagen elegida. Conservar los digests de Redis y del túnel.

**Relevo privado del puente antes del corte.** Registrar la revisión anterior y conservar una copia restringida de su manifiesto con nombre único. Verificar la nueva imagen por digest, canal y SHA. Preparar la nueva carpeta de motor sin instalarla y mantener la anterior. Sustituir únicamente la referencia del puente en el manifiesto activo. Recrear solo ese servicio con `sudo docker compose --env-file /etc/mesa-beta1/images.conf -f /etc/mesa-beta1/compose.beta1.yml up -d --no-deps --pull never bridge`. Verificar continuidad de Redis, conector y motor estable, peticiones firmadas desde la web y rechazo de repeticiones. Comprobar la revisión del despliegue privado y conservar los dominios anteriores.

**Reversión del relevo privado de a1e07aa (§66.2).** Este procedimiento corresponde al puente previo al arranque del motor. Para una campaña activa, seguir la [reversión de la beta](#reversión-de-la-beta). Comprobar que `/etc/mesa-beta1/images-775e7b5.conf` es la copia exacta del manifiesto anterior, propiedad de root con modo 600, y que la imagen anterior está en el VPS. Para restaurar solo este relevo si falla, comprobar que el archivo activo sigue siendo el de la operación y ejecutar `sudo install -o root -g root -m 600 /etc/mesa-beta1/images-775e7b5.conf /etc/mesa-beta1/images.conf`. Repetir el comando de Compose anterior solo para el puente y verificar la versión recuperada. Mantener las carpetas de preparación fuera de ejecución. Si se necesita apartar la nueva, aplicar el procedimiento de §64.8 con su propio SHA y un destino libre. Nunca restaurar el manifiesto de una revisión ajena al relevo. La huella SHA-256 del manifiesto de `775e7b5` es `229f5f6575966cc863c5d67cb058a38b948b38182c27f2a661b20801fec64413`. La de `a1e07aa` es `04b518a8306f58aee666d81210a73ead90d01624e1a34cee024746a151755657`. Para otra operación, registrar un nombre nuevo y el digest vigente antes de proceder.

En modo local, dejar vacíos `GHCR_USERNAME` y `GHCR_TOKEN`. El actualizador resuelve el ID por digest y coteja canal y revisión antes de sustituir el motor. La falta de imagen detiene la operación. El arranque y la reversión usan `--pull=never`. Los archivos antiguos sin selector y el modo explícito `IMAGE_SOURCE=ghcr` mantienen la descarga autenticada por etiqueta y requieren credenciales de lectura propias de la beta. El instalador conserva los archivos existentes. Verificar el selector al actualizar.

**Flujo previsto.** La web de Vercel hace peticiones HTTPS a Cloudflare Access. El Worker limita el tráfico de coordinación antes del túnel. El conector `cloudflared` abre la conexión saliente desde el VPS. Entrega únicamente HTTP al proceso `bridge:8080` en una red interna de Docker. Este proceso utiliza una cuenta de Redis restringida. El motor usa la misma instancia y base por su propia red. Ningún servicio de este conjunto publica puertos en el host. La web y el motor conservan sus orígenes independientes.

La alternativa de publicar directamente TCP con [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/) necesita cliente adicional. La propuesta evita depender de [Secure Compute de Vercel](https://vercel.com/docs/security/secure-compute). Verificar acceso, condiciones de uso y costes antes de aprovisionar. La terminación TLS en Cloudflare implica que procesa las peticiones, incluidos teléfonos temporales. La firma acredita integridad y origen, no cifra el cuerpo. Desactivar la captura de cabeceras, cuerpos y caché. Confirmar el tratamiento de datos antes de habilitarlo.

**Filtro geográfico activo.** Desde la versión 4 de las reglas personalizadas se conserva la condición original completa de bloqueo y se excluye solo el host de coordinación para Estados Unidos con continente norteamericano reconocido. La excepción exige HTTPS por 443, POST, ruta exacta `/v1/coordination` sin parámetros, tipo JSON, cabeceras de servicio presentes y firma de 64 caracteres. Se comprueban la [URI recibida](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/raw.http.request.uri/) y la [URI procesada](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/http.request.uri/). Usar las [claves normalizadas de cabecera](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/http.request.headers/) para admitir distintas capitalizaciones. Nunca escribir valores de credenciales en las reglas. Una segunda regla bloquea en ese host métodos, rutas, protocolo y puertos incompatibles, también desde Colombia. No se usa Skip. Access valida la identidad y el conector valida la audiencia. El puente verifica la firma. La caché está desactivada para ese host.

La versión 5 añade un tercer bloqueo exclusivo de coordinación. En ambos países exige una sola cabecera de cada tipo para el formato JSON, la firma de 64 caracteres y los dos campos no vacíos de la identidad de servicio. Access y el puente siguen verificando los valores. Las peticiones anónimas pueden recibir 403 en el filtro antes de llegar a Access.

**Reversión de la preparación del motor y del filtro de cabeceras (§64.8).** Antes del cambio, guardar la versión 4 del conjunto de reglas y comprobar que la carpeta de preparación no existe. Si el filtro nuevo interrumpe peticiones válidas, cotejar la versión, el identificador, la expresión y el host. Retirar solo esa regla mediante `DELETE /zones/{zone_id}/rulesets/{ruleset_id}/rules/{id_filtro_cabeceras}`. Volver a probar Access, firma, geografía y rutas. Conservar las dos reglas anteriores y la protección de credenciales filtradas.

Para apartar únicamente los archivos de preparación con autorización, confirmar que siguen sin instalar, que pertenecen a la revisión prevista y que el destino está libre. Ejecutar `sudo mv -T -n /etc/mesa-beta1/preparacion-9328543 /etc/mesa-beta1/inactiva-9328543`. Comprobar la ausencia del origen y los permisos de la reserva. No mover el directorio de coordinación ni reiniciar servicios.

Para restaurar la preparación tras el ensayo, verificar que la reserva conserva la revisión, los ocho archivos y sus permisos, y que el destino está libre. Ejecutar `sudo mv -T -n /etc/mesa-beta1/inactiva-9328543 /etc/mesa-beta1/preparacion-9328543` y cotejar de nuevo el contenido y la salud del servicio estable. Ninguna de las dos rutas se usa en ejecución.

**Límite de tráfico activo (§64.9).** La regla de frecuencia del WAF sigue protegiendo las credenciales filtradas. El Worker `mesa-beta1-coordinacion` cubre exclusivamente `https://redis-beta1.primerariveradalos4ases.com/v1/coordination`. El módulo [coordination.mjs](../../infra/cloudflare/coordination.mjs) usa un único enlace `ratelimit` llamado `COORDINATION` con espacio de nombres `641935` y configuración `simple` de 350 solicitudes en 10 segundos. La fecha de compatibilidad es `2026-12-16`. No configurar secretos ni registrar cabeceras, cuerpos o trazas. Mantener desactivadas las direcciones de desarrollo y de vista previa. Verificar en la ruta `request_limit_fail_open=false` y en la cuenta que el espacio de nombres sigue siendo exclusivo.

El [límite de Workers](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) es aproximado por ubicación. El umbral inicial supone una ráfaga de diez operaciones por cada uno de los 35 jugadores previstos. La clave es común a la ruta. El exceso devuelve 429 y un fallo del limitador devuelve 503. El puente mantiene el límite interno de 200 solicitudes por segundo por proceso. El [cupo de Workers Free](https://developers.cloudflare.com/workers/platform/limits/) se comparte con los otros dos Workers y se renueva a las 00:00 UTC. Medir solicitudes por sesión y picos antes de abrir. Si hay denegaciones inesperadas, mantener cerradas las altas e investigar sin reintentar escrituras de resultado incierto.

**Prueba de origen.** El VPS estadounidense permitió reproducir y verificar el ajuste del filtro. Para comprobar la salida real de las funciones en [iad1](https://vercel.com/docs/regions), usar una versión aislada y autorizada de la web con registros cerrados, sin reasignar el dominio. Probar con datos sintéticos la respuesta firmada dentro del plazo de tres segundos, la denegación anónima, la firma incorrecta y la repetición. Contrastar con los eventos de Access y del cortafuegos. No guardar cuerpos, cabeceras ni tokens en registros de diagnóstico. Si cambia la región, detener la apertura y verificar el origen antes de modificar el filtro.

**Reversión de DNS y del filtro de coordinación (§64.6).** Antes del cambio se cotejó la regla geográfica activa con `GET /zones/{zone_id}/rulesets/{ruleset_id}/versions/1`. Con autorización, confirmar que los identificadores y expresiones corresponden a esta intervención. Para cerrar el acceso, detener el conector si fuera necesario y restaurar solo la regla geográfica mediante `PATCH /zones/{zone_id}/rulesets/{ruleset_id}/rules/{rule_id}` con la acción, expresión, descripción y activación originales. Comprobar el bloqueo. Retirar únicamente el CNAME de coordinación mediante `DELETE /zones/{zone_id}/dns_records/{record_id}` tras confirmar el destino y el proxy. Mantener Access activo. Tras comprobar la retirada del DNS, eliminar solo las reglas añadidas para este host mediante `DELETE /zones/{zone_id}/rulesets/{ruleset_id}/rules/{rule_id}` en cada fase donde se hayan creado. No reemplazar fases completas ni retirar la protección de credenciales filtradas.

**Reversión del límite de coordinación (§64.9).** Antes de asociar la ruta, verificar que el Worker `mesa-beta1-coordinacion` es nuevo, que la zona carece de rutas de Workers, que Access sigue restringido y que las direcciones de desarrollo y vistas previas están desactivadas. Si falla la prueba privada, comprobar que el identificador de la ruta corresponde a este Worker y al patrón exacto `https://redis-beta1.primerariveradalos4ases.com/v1/coordination`. Ejecutar `DELETE /zones/{zone_id}/workers/routes/{route_id}` solo para esa ruta. Verificar que la coordinación vuelve a responder con firma y que se sigue rechazando el acceso anónimo. Conservar el WAF, el túnel y Access. Para retirar el Worker con autorización, comprobar que sigue sin rutas, dominios ni otros consumidores y que se conserva su versión. Ejecutar `DELETE /accounts/{account_id}/workers/scripts/mesa-beta1-coordinacion` sin forzar.

**Reversión del aprovisionamiento sin tráfico.** Solo con autorización y antes de conectar el túnel, verificar la cuenta, el nombre y los identificadores de los dos recursos recién creados. Comprobar que el túnel sigue inactivo, sin conexiones, que no hay DNS asociado ni permisos concedidos y que nadie ha modificado la configuración. Si se requiere deshacer la preparación, ejecutar por la API de Cloudflare `DELETE /accounts/{account_id}/cfd_tunnel/{tunnel_id}`. Confirmar su retirada antes de ejecutar `DELETE /accounts/{account_id}/access/apps/{app_id}`. Mantener Access si no se puede confirmar la retirada del túnel. Conservar la organización y las reglas existentes de la zona.

**Reversión de la identidad de Vercel.** Con autorización, comprobar que la política y el token pertenecen a la aplicación de coordinación y que el token no se usa en otros servicios. Si hay tráfico, cerrar primero las admisiones y detener el conector durante la ventana autorizada. Para retirar solo la autorización, ejecutar `DELETE /accounts/{account_id}/access/apps/{app_id}/policies/{policy_id}` y verificar que la aplicación vuelve a denegar el acceso. Para revocar también la credencial, ejecutar `DELETE /accounts/{account_id}/access/service_tokens/{service_token_id}`, comprobar su ausencia y retirar las copias de los destinos autorizados. Mantener la aplicación de Access y la protección del dominio.

**Reversión de la preparación previa al arranque.** Requiere autorización. Si siguen siendo las dos variables recién creadas, retirar solo esas entradas con `pnpm exec vercel env rm MESA_BETA_ACCESS_ID --project mesa-primera-web --environment production` y `pnpm exec vercel env rm MESA_BETA_ACCESS_SECRET --project mesa-primera-web --environment production`. Verificar después el inventario por nombre y la versión que conserva el dominio. Antes de cualquier arranque, si el directorio nuevo contiene exclusivamente los tres archivos preparados, verificar sus permisos y que el destino de reserva esté libre. Para apartarlo sin destruirlo, ejecutar `sudo mv -T -n /etc/mesa-beta1 /etc/mesa-beta1.inactivo`. Verificar que el original ya no existe y que la reserva permanece restringida a root. Este procedimiento deja de ser válido si hay servicios en uso o se incorporaron otros archivos.

**Reversión de la firma y las imágenes en espera.** Solo con autorización y si las dos entradas siguen siendo las creadas en esta etapa, ejecutar `pnpm exec vercel env rm MESA_BETA_REDIS_ORIGIN --project mesa-primera-web --environment production` y `pnpm exec vercel env rm MESA_BETA_REDIS_KEY --project mesa-primera-web --environment production`. Conservar las credenciales de Access y las variables anteriores. Para las imágenes, preferir dejarlas inactivas. Si se aprueba retirar descargas nuevas, verificar primero que no existían antes ni están en uso. Ejecutar `sudo docker image rm <repositorio>@sha256:<digest-verificado>` para cada una sin forzar la retirada. No tocar Redis estable, contenedores ni volúmenes.

**Candidata sin publicar.** El nombre local `mesa-beta1-bridge-candidato:<sha>` se reserva para verificar el puente. No asignarle la etiqueta de GHCR ni copiar su identificador en `BRIDGE_DIGEST`. La revisión definitiva exige la publicación mediante CI del motor y la verificación de su digest. Para retirar únicamente la candidata con autorización, verificar la etiqueta, la revisión, el identificador y la ausencia de contenedores asociados antes de ejecutar `sudo docker image rm mesa-beta1-bridge-candidato:<sha>` sin forzar.

**Reversión del arranque privado.** Antes de abrir tráfico o iniciar el motor de beta, si falla la verificación, detener primero el conector y después el puente y Redis. Usar solo el proyecto de beta. Conservar el volumen y los archivos privados para el diagnóstico. Comprobar el estado de las conexiones en Cloudflare y la salud del motor estable. Si el motor de beta ya consume Redis, cerrar y drenar la campaña antes de interrumpir la coordinación.

```bash
sudo docker compose --env-file /etc/mesa-beta1/images.conf -f /etc/mesa-beta1/compose.beta1.yml --profile tunnel stop tunnel
sudo docker compose --env-file /etc/mesa-beta1/images.conf -f /etc/mesa-beta1/compose.beta1.yml stop bridge redis
sudo docker compose --env-file /etc/mesa-beta1/images.conf -f /etc/mesa-beta1/compose.beta1.yml --profile tunnel ps --all --services --status running
```

Para deshacer la preparación con autorización, comprobar que los archivos no han cambiado y que los destinos de reserva están libres. Con los servicios detenidos, apartar los archivos nuevos mediante `sudo mv -T -n /etc/mesa-beta1/images.conf /etc/mesa-beta1/images.conf.inactivo` y, si existe, `sudo mv -T -n /etc/mesa-beta1/tunnel.token /etc/mesa-beta1/tunnel.token.inactivo`. Mantener el directorio restringido. Restituir la ACL con `sudo chown root:root /etc/mesa-beta1/redis.acl` y `sudo chmod 600 /etc/mesa-beta1/redis.acl`. Solo si la red se creó en este paso, está vacía y ya no se necesita, retirarla con `sudo docker network rm mesa-beta1-internal`. Retirar el archivo local del token no revoca la credencial en Cloudflare.

**Preparación con permisos separados**

1. Usar `https://primerariveradalos4ases.com` para la web y `https://redis-beta1.primerariveradalos4ases.com` para coordinación. El prefijo se añade a la zona completa. Crear la aplicación de Access **antes** de enrutar tráfico. Autorizar exclusivamente un [token de servicio](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) con política Service Auth. Exigir su validación en cada petición, sin excepciones de tipo Bypass. Limitar a POST en `/v1/coordination` y aplicar límite de tráfico en el borde.
2. Usar un túnel exclusivo gestionado en Cloudflare. Restringir el nombre y la ruta exactos al servicio `http://bridge:8080`, con el resto en 404. Activar la [validación del JWT de Access en el conector](https://developers.cloudflare.com/tunnel/reference/origin-parameters/) con el equipo y la audiencia de esa aplicación. Nunca apuntar a Redis ni publicar su puerto. Mantener el conector detenido hasta probar el aislamiento.
3. Si se usa el preparador local, utilizar las claves y la ACL ya generadas. Para la preparación manual de Redis, generar tres secretos independientes de 32 bytes aleatorios, codificados en 64 dígitos hexadecimales en minúscula. Uno para el motor, otro para el usuario Redis `beta-web` y otro para HMAC. En una copia privada de `infra/vps/redis-beta1.acl.template` reemplazar `@ENGINE@` y `@BRIDGE@` por el SHA-256 hexadecimal del **texto** de cada contraseña de Redis sin salto de línea. Conservar el prefijo `#`. Guardarla como `/etc/mesa-beta1/redis.acl`. El conector usa `/etc/mesa-beta1/tunnel.token` mediante [token-file](https://developers.cloudflare.com/tunnel/reference/run-parameters/). Cada archivo montado debe ser legible únicamente por el UID de su proceso dentro de un directorio de host reservado a root.
4. En `/etc/mesa-beta1/bridge.env` (root, 600) poner solo `MESA_BETA_TARGET=beta1-demo`, `MESA_BETA_REDIS_ORIGIN`, `MESA_BETA_REDIS_KEY` para HMAC y `MESA_BETA_BRIDGE_PASSWORD` de `beta-web`. En Vercel poner el mismo origen y clave HMAC junto a `MESA_BETA_ACCESS_ID` y `MESA_BETA_ACCESS_SECRET` del token de servicio, solo en el servidor de la demo. Omitir `REDIS_URL` y `REDIS_PASSWORD` en ambos. Conservar la contraseña del motor solo en su entorno. Sincronizar relojes.
5. Comprobar que la red externa `mesa-beta1-internal` sea exclusiva del motor de beta. Verificar imágenes locales, canal y revisión del motor. Preparar `/etc/mesa-beta1/images.conf` con `GHCR_OWNER`, `REDIS_DIGEST` (Redis 8), `BRIDGE_DIGEST` (misma imagen de la demo que el motor) y `TUNNEL_DIGEST` (conector compatible con archivo de token). Cada digest consta de 64 dígitos hexadecimales sin prefijo. El conjunto no descarga imágenes. Validar con `docker compose --env-file /etc/mesa-beta1/images.conf -f infra/vps/compose.beta1.yml config --quiet`. Evitar la salida completa con secretos.
6. Tras autorización del VPS, con el mismo prefijo de Compose sustituir `config --quiet` por `up -d redis bridge`. Verificar volumen exclusivo, ACL cargada, ausencia de puertos publicados y separación de redes. El túnel no comparte red con Redis. Con autorización de conexión, usar `--profile tunnel up -d tunnel`. Para detener la entrada ejecutar `--profile tunnel stop tunnel` explícitamente. Omitir el perfil no detiene una instancia ya iniciada.

**Aceptación y reversión.** Una petición anónima debe ser rechazada por Access. Con Access válido y firma errónea debe rechazarse en el servicio. Probar que una solicitud firmada repetida devuelve 409 y que ningún secreto llega al navegador. El servicio acepta 4 KiB, 200 peticiones por segundo por proceso y un desfase de 15 segundos. Reserva cada identificador durante 35 segundos. La web corta a los tres segundos y no repite una escritura de resultado incierto. Medir capacidad antes de abrir.

Con cuentas sintéticas comprobar un permiso de supervisión consumido una sola vez, el silencio por sala en ambos sentidos, la sustitución de sesión y el límite concurrente de intentos desde la web publicada. Ante fallo, mantener cerradas altas y mesas nuevas, detener el túnel y revertir web y servicio a la pareja compatible anterior. No eliminar el volumen ni redirigir a la instancia estable. Si se perdió el historial de identificadores tras una restauración, renovar la clave HMAC en ambos lados antes de reconectar. Comprobar el motor estable y repetir el ensayo antes de reabrir.

### Integraciones de la demo

Comprobar los valores de referencia en los proyectos de la demo antes de cargar las credenciales. Guardar cada referencia por separado de la variable que se va a contrastar. Copiar ambas de una configuración equivocada puede ocultar un cruce de destinos. La validación local reconoce los destinos estables conocidos, pero no certifica la titularidad de una cuenta, una ruta DNS ni una clave.

| Servicio | Referencia de la beta y comprobación |
|---|---|
| Web | En Vercel, `APP_URL` y `MESA_BETA_WEB_ORIGIN` deben indicar el mismo origen HTTPS exclusivo, sin ruta ni barra final. Configurar ambos también en el motor al activar push. Comprobar que los enlaces de los avisos abren la demo. |
| Redis web | La demo exige el origen HTTPS de coordinación, la clave de firma y las dos credenciales de Access en el servidor de Vercel. Rechaza la URL y la contraseña de Redis. El motor sigue usando la red Docker. |
| OneSignal | Reservar una [aplicación para el origen web de la demo](https://documentation.onesignal.com/docs/en/web-push-setup). Definir el mismo `MESA_BETA_ONESIGNAL_APP_ID` en ambos servidores. En web debe coincidir con `NEXT_PUBLIC_ONESIGNAL_APP_ID` y en el motor con `ONESIGNAL_APP_ID`. Solo el motor recibe `ONESIGNAL_REST_API_KEY`. Recompilar la web si cambia el identificador. |
| LiveKit | En ambos servidores usar el mismo proyecto exclusivo con `LIVEKIT_API_KEY` y `LIVEKIT_API_SECRET`. Tanto `LIVEKIT_URL` como `MESA_BETA_LIVEKIT_URL` deben contener su origen `wss://` exacto. Verificar entrada, silencio, reconexión y salida con dos cuentas de prueba. |
| Señal de operaciones | Solo en el motor. Contrastar `OPS_ALERT_WEBHOOK_URL` con `MESA_BETA_ALERT_WEBHOOK_SHA256`, la huella SHA-256 hexadecimal en minúsculas de la URL HTTPS completa aprobada, incluyendo ruta y parámetros sin salto de línea. No registrar la URL, la huella ni la respuesta. |

Para dejar apagado un servicio opcional, retirar todas sus variables específicas en la demo y volver a validar el arranque. Sin push, el motor mantiene el seguimiento de incidentes críticos y deja de reservar envíos. Revisar la cola pendiente antes de habilitarlo. Sin LiveKit, mantener disponible el juego sin voz. Sin webhook, conservar las alertas internas. En local dejar apagadas estas integraciones externas y usar [el ensayo con Redis efímero](../testing/TESTING.md#redis-entre-la-web-y-el-motor).

## Instalación estable

> **Instalación comercial.** La configuración de referencia del 13 de diciembre quedó detenida al pasar a Beta 1 según el [parte del 17 de diciembre](README.md#estado-de-la-campaña). Este procedimiento no autoriza reactivar el motor estable. Confirmar el entorno y el impacto en los demás servicios del host antes de intervenir. No guardar credenciales ni datos del host en Git.

Esta guía separa el **bootstrap inicial**, que requiere la consola del proveedor,
de la operación diaria con un usuario dedicado. El objetivo es exponer únicamente
HTTPS y un acceso administrativo restringido, mantener Redis en una red privada y
desplegar imágenes verificables desde GHCR con rollback.

## 1. Baseline aprobado

- Ubuntu Server 24.04 LTS minimal, x86_64, actualizado.
- Usuario humano operativo: `mesaops`; nunca iniciar sesión SSH como `root`.
- SSH exclusivamente con claves ED25519 protegidas por passphrase.
- Firewall del proveedor y UFW con política deny-by-default.
- Caddy como único punto público para HTTP/HTTPS y WebSocket.
- Game-server y Redis en la red Docker privada `mesa-internal`.
- Puertos `2567`, `2568` publicados solo en `127.0.0.1`; Redis no se publica.
- Secretos en `/etc/mesa`, propiedad `root:root`, modo `0600`.
- Datos persistentes en `/srv/mesa`; estado operativo en `/var/lib/mesa-deploy`.
- Docker controlado por un servicio systemd root; `mesaops` no pertenece al
  grupo `docker`, porque ese grupo equivale prácticamente a acceso root.
- Backups cifrados y fuera del VPS, con restauraciones ensayadas.

No desplegar sobre una distribución o arquitectura distinta sin validar primero
Docker, Playwright/Chromium, FFmpeg, Caddy, Redis y el apagado limpio de Colyseus.

## 2. Inventario obligatorio

Registrar en el gestor de secretos o inventario operativo, no en Git:

| Dato | Ejemplo | Regla |
|---|---|---|
| Proveedor e ID de instancia | `provider-instance-id` | Necesario para consola/KVM |
| IPv4/IPv6 | Asignadas al crear la instancia | No reutilizar valores antiguos |
| Dominio del game-server | `game.example.com` | DNS antes de activar Caddy |
| CIDR administrativo | `203.0.113.10/32` | Único origen permitido para SSH |
| Fingerprint ED25519 | `SHA256:...` | Obtener desde la consola del VPS |
| Responsable y suplente | Equipo de operaciones | Para incidentes y rotaciones |
| RPO/RTO | 24 h / 4 h, por ejemplo | Debe acordarse explícitamente |
| Ubicación de backups | Repositorio restic offsite | Nunca solo en el mismo VPS |

Usar UTC en el servidor. No codificar la IP del VPS en documentación ni código;
usar DNS y actualizar las variables de Vercel cuando cambie el hostname.

## 3. Topología y puertos

```text
Internet
  ├─ 22/tcp  ── SSH, solo desde ADMIN_CIDR o VPN
  ├─ 80/tcp  ── Caddy: redirect y ACME
  └─ 443/tcp ── Caddy TLS
                    ├─ 127.0.0.1:2567 Colyseus/HTTP
                    └─ 127.0.0.1:2568 Socket.IO

Docker network: mesa-internal
  ├─ mesa-backend
  └─ mesa-redis:6380, sin puerto publicado
```

| Puerto | Exposición | Uso |
|---|---|---|
| `22/tcp` | Restringido por CIDR/VPN | Administración SSH |
| `80/tcp` | Público | ACME y redirección HTTPS |
| `443/tcp` | Público | HTTPS/WSS mediante Caddy |
| `2567/tcp` | Solo loopback | Colyseus y `/health` |
| `2568/tcp` | Solo loopback | Socket.IO |
| `6380/tcp` | Solo red Docker privada | Redis |

Nunca publicar Docker API (`2375/2376`), Redis, Colyseus o Socket.IO directamente
a Internet. UFW no debe considerarse suficiente para corregir un puerto Docker
publicado en `0.0.0.0`; la publicación debe estar ligada a `127.0.0.1` desde el
propio `docker run`.

## 4. Bootstrap sin riesgo de bloqueo

### 4.1 Regla anti-lockout

Antes de cambiar SSH o firewall:

1. Confirmar acceso a consola/KVM del proveedor.
2. Mantener abierta la sesión inicial de consola/root.
3. Crear y probar `mesaops` en una **segunda sesión SSH**.
4. Probar `sudo -v` desde esa segunda sesión.
5. Permitir SSH en ambos firewalls.
6. Validar `sshd` antes de recargarlo.
7. Deshabilitar root y contraseña únicamente al final.

Si cualquier prueba falla, detenerse. No cerrar la sesión inicial hasta terminar
todo el checklist de esta sección.

### 4.2 Actualizar el sistema

Ejecutar únicamente desde la consola segura del proveedor:

```bash
apt update
apt full-upgrade -y
apt install -y ca-certificates curl gnupg ufw fail2ban unattended-upgrades \
  needrestart chrony jq openssl git restic auditd apparmor-utils
timedatectl set-timezone UTC
systemctl enable --now chrony
systemctl enable auditd
aa-status
```

Si se actualizó kernel u OpenSSH, reiniciar desde la consola antes de continuar y
confirmar que la instancia vuelve a estar accesible.

### 4.3 Crear el usuario operativo

```bash
adduser --gecos "Mesa Primera Operations" mesaops
usermod -aG sudo mesaops
install -d -o mesaops -g mesaops -m 0700 /home/mesaops/.ssh
```

La contraseña local de `mesaops` solo autentica `sudo`: debe ser única, aleatoria
y guardarse en el gestor de secretos. SSH por contraseña se deshabilitará.

En la estación de trabajo:

```bash
ssh-keygen -t ed25519 -a 100 -f ~/.ssh/mesa_vps_ed25519 \
  -C "operador@mesa-primera"
```

Usar passphrase. Copiar **solo la clave pública** mediante la consola y verificar
propietario y permisos:

```bash
install -o mesaops -g mesaops -m 0600 /tmp/mesa_vps_ed25519.pub \
  /home/mesaops/.ssh/authorized_keys
rm -f /tmp/mesa_vps_ed25519.pub
```

Cada operador debe tener una clave diferente. No compartir claves privadas ni
usar una clave de agente como credencial humana.

### 4.4 Verificar identidad del host

Desde la consola del VPS:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

Comparar esa fingerprint por un canal confiable antes de registrar el host:

```bash
ssh-keygen -R "$VPS_HOST" 2>/dev/null || true
ssh-keyscan -H -t ed25519 "$VPS_HOST" >> ~/.ssh/known_hosts
ssh-keygen -F "$VPS_HOST"
```

`ssh-keyscan` solo obtiene la clave; no demuestra su identidad. La seguridad
proviene de compararla con la fingerprint observada en la consola del proveedor.

Configuración local recomendada:

```sshconfig
Host vps-mesa
    HostName game.example.com
    User mesaops
    IdentityFile ~/.ssh/mesa_vps_ed25519
    IdentitiesOnly yes
    StrictHostKeyChecking yes
```

Prohibido usar `StrictHostKeyChecking no`.

### 4.5 Permitir SSH antes de endurecerlo

Primero crear en el firewall del proveedor una regla `22/tcp` desde el CIDR
administrativo. Después validar el valor y activar UFW mientras la sesión de
consola permanece abierta:

```bash
( set -euo pipefail
read -r -p 'CIDR administrativo (ej. 203.0.113.10/32): ' ADMIN_CIDR
python3 - "$ADMIN_CIDR" <<'PY'
import ipaddress, sys
ipaddress.ip_network(sys.argv[1], strict=False)
print('CIDR válido')
PY

ufw default deny incoming
ufw default allow outgoing
ufw allow proto tcp from "$ADMIN_CIDR" to any port 22 comment 'SSH administracion'
ufw show added
ufw --force enable
ufw status verbose
)
```

Abrir otra sesión como `mesaops` y ejecutar `sudo -v`. Solo después de confirmar
esa segunda sesión se puede continuar con el hardening de OpenSSH.

### 4.6 Endurecer OpenSSH

Crear `/etc/ssh/sshd_config.d/99-mesa-hardening.conf`:

```text
PubkeyAuthentication yes
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PermitRootLogin no
AllowUsers mesaops
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding no
PermitTunnel no
UsePAM yes
```

Comprobar que cloud-init u otro snippet no lo contradiga:

```bash
grep -RniE 'PermitRootLogin|PasswordAuthentication|KbdInteractiveAuthentication' \
  /etc/ssh/sshd_config /etc/ssh/sshd_config.d
sshd -t
sshd -T | grep -E \
  'permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|authenticationmethods|allowusers'
systemctl reload ssh
```

Sin cerrar la sesión inicial, abrir otra terminal:

```bash
ssh -o IdentitiesOnly=yes vps-mesa
sudo -v
```

También verificar que root y una clave incorrecta sean rechazados. La recuperación
se hace por consola/KVM agregando una nueva clave a `mesaops`; nunca reactivando
permanentemente contraseñas o root SSH.

## 5. Firewall y protección de acceso

Con SSH ya probado y restringido, abrir HTTP/HTTPS tanto en el firewall del
proveedor como en UFW:

```bash
ufw allow 80/tcp comment 'Caddy ACME HTTP'
ufw allow 443/tcp comment 'Caddy HTTPS WSS'
ufw show added
ufw reload
ufw status verbose
```

Si la IP administrativa es dinámica, establecer antes una VPN de administración;
no abrir SSH globalmente como solución permanente. `ufw limit 22/tcp` es solo una
medida temporal, no sustituye la restricción por red ni las claves.

Configurar `/etc/fail2ban/jail.d/sshd.local`:

```ini
[sshd]
enabled = true
backend = systemd
banaction = ufw
maxretry = 5
findtime = 10m
bantime = 1h
ignoreip = 127.0.0.1/8 <ADMIN_CIDR_VALIDADO>
```

```bash
fail2ban-client -t
systemctl enable --now fail2ban
fail2ban-client status sshd
```

Desde una red externa autorizada y otra no autorizada, revisar:

```bash
nmap -Pn -p 22,80,443,2567,2568,6380 "$VPS_HOST"
```

El resultado esperado es `80/443` públicos, `22` solo desde administración y los
demás puertos cerrados.

## 6. Actualizaciones de seguridad

Activar actualizaciones automáticas de seguridad, pero no reinicios desatendidos:

```bash
dpkg-reconfigure -plow unattended-upgrades
```

En `/etc/apt/apt.conf.d/52mesa-unattended-upgrades`:

```text
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
```

```bash
unattended-upgrade --dry-run --debug
systemctl list-timers apt-daily.timer apt-daily-upgrade.timer
```

Programar reinicios requeridos en una ventana sin jugadores, separada de backups
y despliegues. Los repositorios externos de Docker y Caddy deben revisarse aparte;
no asumir que `unattended-upgrades` los incluye.

## 7. Docker Engine

Instalar Docker desde su repositorio oficial, no mediante `curl | sh`:

```bash
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
  > /etc/apt/sources.list.d/docker.list
apt update
apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin \
  docker-compose-plugin
systemctl enable --now docker
```

No añadir `mesaops` al grupo `docker`. Crear `/etc/docker/daemon.json`:

```json
{
  "live-restore": true,
  "log-driver": "local",
  "log-opts": {
    "max-size": "10m",
    "max-file": "5"
  }
}
```

```bash
dockerd --validate --config-file=/etc/docker/daemon.json
systemctl restart docker
docker info
docker network create --driver bridge mesa-internal
```

No configurar `"iptables": false`: Docker necesita sus reglas para aislar redes.
No habilitar la API TCP del daemon. La red no usa `--internal` porque el
game-server necesita salida HTTPS hacia Supabase y OneSignal; el aislamiento de
Redis se obtiene al no publicar ningún puerto y exigir autenticación.

## 8. Redis privado

Redis se ejecuta en `mesa-internal`, sin `ports:`. Usar una imagen aprobada y, en
producción, fijarla por digest después de probarla.

```bash
install -d -o root -g root -m 0750 /srv/mesa/redis
install -d -o root -g root -m 0700 /etc/mesa
```

Crear `/etc/mesa/redis.conf`:

```text
bind 0.0.0.0
port 6380
protected-mode yes
appendonly yes
appendfsync everysec
dir /data
aclfile /usr/local/etc/redis/users.acl
save 900 1
save 300 10
save 60 10000
```

Generar una contraseña de al menos 32 bytes y guardarla en el gestor de secretos.
Crear `/etc/mesa/redis-users.acl` sin introducir el secreto en el historial:

```text
user default on >REEMPLAZAR_CON_SECRETO ~* &* +@all
```

Antes de arrancar, obtener el UID de la imagen y restringir los archivos:

```bash
REDIS_IMAGE='redis:7-alpine' # sustituir por digest aprobado en producción
REDIS_UID="$(docker run --rm "$REDIS_IMAGE" id -u redis)"
chown root:root /etc/mesa/redis.conf
chmod 0644 /etc/mesa/redis.conf
chown "$REDIS_UID:$REDIS_UID" /etc/mesa/redis-users.acl /srv/mesa/redis
chmod 0400 /etc/mesa/redis-users.acl
chmod 0750 /srv/mesa/redis

docker run -d \
  --name mesa-redis \
  --restart unless-stopped \
  --network mesa-internal \
  --user "$REDIS_UID:$REDIS_UID" \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --pids-limit 128 \
  --memory 512m \
  --log-driver local \
  --log-opt max-size=10m \
  --log-opt max-file=5 \
  --volume /etc/mesa/redis.conf:/usr/local/etc/redis/redis.conf:ro \
  --volume /etc/mesa/redis-users.acl:/usr/local/etc/redis/users.acl:ro \
  --volume /srv/mesa/redis:/data \
  "$REDIS_IMAGE" redis-server /usr/local/etc/redis/redis.conf
```

Verificar autenticación sin poner la contraseña en la línea de comandos:

```bash
docker exec -it mesa-redis redis-cli -p 6380 --askpass PING
docker port mesa-redis                  # no debe listar puertos
docker inspect mesa-redis --format '{{json .NetworkSettings.Networks}}'
```

BullMQ requiere un conjunto amplio de comandos Redis; por eso el usuario `default`
con contraseña conserva `+@all` dentro de una red privada. Revisar permisos más
granulares solo después de ejecutar toda la suite de workers.

## 9. Directorios y secretos

```bash
install -d -o root -g root -m 0700 /etc/mesa
install -d -o 1000 -g 1000 -m 0750 /srv/mesa/replays
install -d -o root -g root -m 0750 /var/lib/mesa-deploy
install -d -o root -g root -m 0750 /var/log/mesa-deploy
```

Archivos:

| Ruta | Contenido | Permisos |
|---|---|---|
| `/etc/mesa/deploy.env` | GHCR y parámetros del deploy | `root:root 0600` |
| `/etc/mesa/runtime.env` | Supabase, Redis, OneSignal e internos | `root:root 0600` |
| `/etc/mesa/redis-users.acl` | Credencial Redis | UID Redis, `0400` |

Ejemplo mínimo de `/etc/mesa/runtime.env`:

```env
NODE_ENV=production
REPLAY_DIR=/data/replays
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<secret>
REDIS_HOST=mesa-redis
REDIS_PORT=6380
REDIS_PASSWORD=<mismo-secreto-del-acl>
REDIS_URL=redis://default:<password-percent-encoded>@mesa-redis:6380
ONESIGNAL_APP_ID=c5e160be-6676-421a-9424-7a6943a55db7
ONESIGNAL_REST_API_KEY=<secret-app-api-key-de-onesignal>
INTERNAL_API_SECRET=<secret-compartido-con-la-web>
```

Actualizar secretos atómicamente con un archivo temporal y `install -m 0600`.
No editarlos en comandos, argumentos Docker, tickets, logs o Git. Cualquier usuario
con control de Docker puede leer los secretos del contenedor: limitar ese acceso.

## 10. Caddy y TLS

Instalar Caddy desde su repositorio oficial. DNS debe apuntar al VPS y `80/443`
deben estar abiertos antes de solicitar certificados:

```bash
apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
  | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  > /etc/apt/sources.list.d/caddy-stable.list
chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg
chmod o+r /etc/apt/sources.list.d/caddy-stable.list
apt update
apt install -y caddy
```

Ejemplo `/etc/caddy/Caddyfile`:

```caddyfile
game.example.com {
	encode zstd gzip

	@monitor path /colyseus*
	respond @monitor 404

	handle /socket.io/* {
		reverse_proxy 127.0.0.1:2568
	}

	handle {
		reverse_proxy 127.0.0.1:2567
	}

	log {
		output file /var/log/caddy/mesa-access.log {
			roll_size 10MiB
			roll_keep 10
			roll_keep_for 720h
		}
	}
}
```

```bash
caddy fmt --overwrite /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl enable --now caddy
systemctl reload caddy
journalctl -u caddy --since -10m --no-pager
curl -fsS https://game.example.com/health
```

Validar también una conexión WSS real de Colyseus y Socket.IO. No habilitar
on-demand TLS ni exponer `/colyseus` sin autenticación.

## 11. Instalar el flujo de despliegue

> Solo con los archivos de `main`. En la rama de demostración seguir [Beta 1](#beta-1).

Copiar un checkout verificado a una ruta temporal o `/opt`; nunca depender de
`/root/Mesa_primera`:

```bash
sudo /ruta/verificada/infra/vps/install.sh
sudoedit /etc/mesa/deploy.env
sudoedit /etc/mesa/runtime.env
sudo stat -c '%U:%G %a %n' /etc/mesa/*.env
sudo systemd-analyze verify /etc/systemd/system/mesa-deploy.service
sudo systemctl daemon-reload
```

El resultado esperado para ambos `.env` es `root:root 600`.

`mesaops` pertenece a `sudo`, por lo que sigue siendo una cuenta administrativa
con capacidad efectiva de root. La diferencia de seguridad es que no existe login
root remoto, cada operador usa una identidad individual y las elevaciones quedan
registradas. No añadirlo además al grupo `docker`: ese grupo permite saltarse el
flujo esperado de `sudo` y reduce la trazabilidad.

Primer despliegue:

```bash
sudo systemctl start mesa-deploy.service
sudo systemctl status mesa-deploy.service --no-pager
sudo journalctl -u mesa-deploy.service -n 100 --no-pager
sudo systemctl enable --now mesa-deploy.timer
systemctl list-timers mesa-deploy.timer
```

El script:

- impide ejecuciones concurrentes con `flock`;
- valida propietario y modo de los secretos;
- usa la red privada `mesa-internal`;
- publica `2567/2568` solo en loopback;
- elimina capabilities, impide nuevos privilegios y aplica límites;
- registra la imagen activa real para rollback;
- aborta si hay jugadores activos;
- restaura la imagen anterior si falla `/health`.

No usar `--force` salvo incidente aprobado y con un plan de compensación para las
partidas activas.

## 12. Backups y restauración

Respaldar, cifrado y fuera del VPS:

- `/srv/mesa/replays`;
- `/srv/mesa/redis` después de un snapshot coherente;
- `/etc/mesa`, Caddy y unidades systemd;
- inventario de tags/digests desplegados.

No respaldar `/var/lib/docker` como sustituto de las imágenes de GHCR.

Baseline sugerido con restic:

- backup diario;
- retención: 7 diarios, 5 semanales y 12 mensuales;
- `restic check` semanal;
- restauración de prueba mensual o trimestral;
- alerta si el último snapshot supera el RPO.

Antes del backup Redis:

```bash
docker exec -it mesa-redis redis-cli -p 6380 --askpass BGSAVE
```

Esperar a que finalice y ejecutar restic desde un servicio/timer separado. Un
backup no se considera válido hasta restaurar un replay y comprobar su checksum.
Los secretos solo se respaldan dentro de un repositorio cifrado con credenciales
separadas de las almacenadas en el VPS.

## 13. Observabilidad y mantenimiento

Comprobaciones regulares:

```bash
systemctl --failed
systemctl list-timers --all
ss -lntup
ufw status verbose
fail2ban-client status sshd
docker ps --no-trunc
docker stats --no-stream
docker system df
curl -fsS http://127.0.0.1:2567/health
curl -fsS https://game.example.com/health
journalctl -u mesa-deploy.service --since today --no-pager
journalctl -u caddy --since today --no-pager
```

`/health` debe devolver `roomCountersReliable: true`. El deploy aborta de forma
fail-closed si el endpoint no responde, devuelve JSON inválido, omite contadores o
no puede garantizar que los contadores de salas sean confiables. Solo `--force`
permite superar ese guardrail durante un incidente aprobado.

Configurar límites de journald en `/etc/systemd/journald.conf.d/mesa.conf`, por
ejemplo `SystemMaxUse=500M` y `MaxRetentionSec=30day`, según el disco disponible.
Monitorizar disco, memoria, CPU, certificados TLS, antigüedad de backups, errores
del dispatcher OneSignal y trabajos pendientes en `notification_outbox`.

## 14. Verificación de salida a producción

- [ ] Consola/KVM probada.
- [ ] Fingerprint SSH registrada y verificada.
- [ ] `mesaops` accede por clave y ejecuta `sudo -v`.
- [ ] Root, contraseña y keyboard-interactive rechazados por SSH.
- [ ] Firewall del proveedor y UFW activos.
- [ ] Solo `22` restringido y `80/443` son públicos.
- [ ] `2567`, `2568`, `6380` no responden externamente.
- [ ] `mesaops` no pertenece al grupo `docker`.
- [ ] Docker daemon validado y sin API TCP.
- [ ] `docker inspect mesa-backend --format '{{.Config.User}}'` devuelve `node`.
- [ ] Redis no publica puertos y exige autenticación.
- [ ] Secretos son `root:root 0600` y no aparecen en logs.
- [ ] Caddy sirve HTTPS válido y bloquea `/colyseus`.
- [ ] `/health`, Colyseus WSS y Socket.IO WSS funcionan.
- [ ] Deploy guardrail y rollback probados.
- [ ] Backups offsite y restauración de prueba completados.
- [ ] Actualizaciones automáticas sin reboot desatendido.
- [ ] OneSignal probado solo con una cuenta de prueba.

## 15. Push y OneSignal al restaurar el VPS

Supabase ya contiene el outbox y los triggers de notificaciones. Al volver a
activar el runtime:

1. Configurar `ONESIGNAL_APP_ID` y `ONESIGNAL_REST_API_KEY` en
   `/etc/mesa/runtime.env`.
2. Confirmar que `NEXT_PUBLIC_ONESIGNAL_APP_ID` sigue configurado en Vercel.
3. Desplegar el game-server y revisar:

   ```bash
   sudo docker logs mesa-backend --since 10m 2>&1 | \
     grep -E 'NotificationDispatcher|OneSignal'
   ```

4. Activar avisos con una cuenta de prueba.
5. Generar una recarga/retiro de prueba.
6. Confirmar inbox, Push y transición de `notification_outbox` a `accepted`.

No enviar un broadcast real para probar infraestructura.

## 16. Rollback e incidentes

Para volver a un commit publicado:

```bash
sudo /usr/local/bin/mesa-deploy --image-tag "sha-<git-sha>" --force
```

El uso de `--force` requiere verificar antes que no hay partidas activas. Distinguir:

- tag de commit: `sha-<git-sha>`;
- digest de registry: `repo@sha256:...`;
- image ID local: `sha256:...`.

En compromiso SSH:

1. aislar la instancia desde el firewall del proveedor;
2. preservar logs y snapshot forense;
3. rotar claves SSH, PAT de GHCR, Supabase, Redis, OneSignal e internos;
4. reconstruir desde una imagen limpia, no “limpiar” el host comprometido;
5. restaurar únicamente datos verificados;
6. documentar causa, impacto y acciones preventivas.

## 17. Fuentes oficiales

- Ubuntu OpenSSH: <https://ubuntu.com/server/docs/how-to/security/openssh-server/>
- Ubuntu automatic updates: <https://ubuntu.com/server/docs/how-to/software/automatic-updates/>
- Docker Engine security: <https://docs.docker.com/engine/security/>
- Docker firewall: <https://docs.docker.com/engine/network/packet-filtering-firewalls/>
- Docker Ubuntu install: <https://docs.docker.com/engine/install/ubuntu/>
- Redis security: <https://redis.io/docs/latest/operate/oss_and_stack/management/security/>
- Caddy automatic HTTPS: <https://caddyserver.com/docs/automatic-https>
- Caddy reverse proxy: <https://caddyserver.com/docs/caddyfile/directives/reverse_proxy>

Revisar estas fuentes al aprovisionar el servidor: las opciones de paquetes,
Docker, OpenSSH y systemd pueden cambiar entre versiones.
