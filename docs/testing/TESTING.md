# Guia de Testing

## Stack Real

| Area | Herramienta | Uso |
|---|---|---|
| Web | Jest 30 + Testing Library | componentes, hooks y server actions de `apps/web` |
| Game Server | Vitest 5 | `MesaRoom`, servicios, comandos y fases |
| E2E | Playwright | flujos integrados sobre servicios levantados |
| DB / SQL | Supabase CLI | migraciones, RLS y pruebas locales de base de datos |

## Comandos Canonicos

```bash
pnpm --filter web test
pnpm --filter game-server test

pnpm --filter web test:coverage
pnpm --filter game-server test:coverage

pnpm exec playwright test

pnpm --filter web lint
pnpm --filter web exec tsc --noEmit -p tsconfig.json
pnpm --filter game-server exec tsc --noEmit -p tsconfig.json
```

## Desarrollo durante Beta 1

El Supabase en línea queda reservado a la campaña y se trata como producción. Para corregir errores en `dev` o `beta1-demo`, usar una copia privada de **solo estructura** y usuarios, fichas y adjuntos sintéticos. Nunca utilizar sesiones, audios ni filas del servicio público. Los volcados remotos descritos más abajo son operaciones extraordinarias de mantenimiento sujetas a autorización. El desarrollo habitual no los requiere.

En la estación de trabajo queda una base de esquema verificada hasta `20261204000000`. Su versión determina qué migraciones se aplican. No deducirla de la fecha del archivo. El lanzador puede reiniciar un clon existente. Verificar antes que ninguna otra sesión use el proyecto Docker `Mesa_primera_local` ni los puertos 54321–54324. Usar un solo clon a la vez y preparar el esquema de la rama que se esté probando.

```bash
export MESA_SCHEMA="$HOME/.local/share/mesa-primera/esquemas/20261204000000.sql"
export MESA_REMOTE_VERSION=20261204000000
export MESA_SB_WORKDIR="$HOME/.cache/mesa-supabase-$(git branch --show-current)"
python3 -B supabase/rehearsal/rehearse.py --schema "$MESA_SCHEMA" --after "$MESA_REMOTE_VERSION" --restore-drill
```

Ejecutar desde la raíz de `beta1-demo`. Para las pruebas de Auth, REST y Storage seguir la sección de Supabase local, conservando la misma pareja de esquema y versión. No publicar el esquema ni las credenciales que pueda imprimir la CLI.

## Ensayo de migraciones

Antes de `supabase db push`, ensayar las migraciones pendientes sobre el esquema
remoto en un PostgreSQL local y desechable (socket privado, sin TCP):

```bash
pnpm exec supabase db dump --linked -f /ruta/fuera/del/repo/schema.sql
pnpm exec supabase db dump --linked --data-only --use-copy -f /ruta/fuera/del/repo/data.sql
# Usar la última versión que contiene ESA copia. Ejemplo del 14 de diciembre.
version=20261206000000
python3 supabase/rehearsal/rehearse.py --schema /ruta/fuera/del/repo/schema.sql --after "$version" --restore-drill
python3 supabase/rehearsal/rehearse.py --schema /ruta/fuera/del/repo/schema.sql --after "$version" --data /ruta/fuera/del/repo/data.sql --restore-drill
```

Las lecturas remotas requieren permiso. La copia de datos personales requiere autorización específica adicional. Para ensayar solo con estructura, omitir las dos líneas con `data.sql`. El archivo `remote-version` acompaña al esquema usado en CI. No cambiarlo sin renovar también los fragmentos de ese esquema.

Sin `--data` ejecuta además la suite SQL de recovery, ledger y RPC admin. Con
`--data` carga solo `public` y los `id` de `auth.users`, comprueba que las
migraciones no alteran filas existentes y que un `pg_dump`/`pg_restore` reproduce
el resultado. Con `--data --restore-drill` cada tabla pública debe incluir un bloque COPY completo, incluso si está vacía. Guardar las copias fuera del
repositorio con permisos `600` y nunca commitearlos. El ensayo no reemplaza
restaurar un backup real con Vault y roles gestionados.

En `beta1-demo`, el ensayo parte del esquema previo a la campaña. `BETA_ONLY` en `supabase/rehearsal/rehearse.py` identifica las migraciones exclusivas de demo. Se crean dos variantes locales al llegar a la primera. Los casos de `REAL_FIXTURES` requieren las operaciones históricas habilitadas. El resto se ejecuta con los controles demo, incluidas las pruebas de denegación, emisión y concurrencia. El simulacro de restauración comprueba la variante demo. Al añadir migraciones exclusivas de beta, registrarlas en `BETA_ONLY`.

### Apertura, cierre y restauración de Beta 1

Con el esquema local y su versión correspondiente, ejecutar desde la raíz del repositorio sin acceder a Supabase remoto.

```bash
python3 -B -m unittest supabase.rehearsal.test_rehearse
python3 supabase/rehearsal/rehearse.py --schema supabase/rehearsal/schema.sql \
  --after "$(cat supabase/rehearsal/remote-version)" --restore-drill
python3 supabase/rehearsal/recovery_e2e.py --schema supabase/rehearsal/schema.sql \
  --after "$(cat supabase/rehearsal/remote-version)" --recovery-only
```

Sin `--data`, el segundo comando comprueba tres restauraciones. Se restaura la base anterior a las migraciones, la migrada y la campaña sintética de tres jugadores cerrada en el clon desechable `beta_close` por `20261215015122_beta1_campaign_close.test.sql`. Allí se prueban vencimiento y ampliación. Se comparan huellas de esquema, filas de `public`, tablas simuladas de Auth y Storage y valores de secuencias, incluido `is_called`. Debe aparecer `OK campaña restaurada y conciliada tras el cierre`. Los clones de transferencias históricas preparan su propio interruptor porque un esquema sin datos omite esa fila. Para el corte real seguir el [inventario y la verificación de respaldo](../deployment/README.md#respaldo-de-beta-1).

`supabase/tests/fixtures/beta_archive.sql` define una comprobación temporal exclusiva del ensayo. Exige campaña local desactivada, saldos conciliados, cobertura completa, manos terminadas y ausencia de plazas, deudas, reembolsos, revisiones o alertas de integridad pendientes y de operaciones de dinero real. Conservar el historial y resolver cualquier pendiente antes del archivo. Esta prueba no activa ni desactiva proyectos reales. El archivo `_races.test.sql` observa bloqueos reales con dos conexiones para la recarga, la apertura y la apuesta que coinciden con el cierre.

El segundo comando selecciona los dos casos de integración descritos abajo. En el de la demo, tras el vencimiento se completa la apuesta, se devuelve el exceso, se paga el pozo con comisión, se liberan las plazas y se repiten los recibos. Deben quedar 11 asientos, 47.995.500 fichas y diferencia cero. Se simulan las identidades y el transporte a PostgreSQL. No se necesita una cuenta de la campaña.

## Suites de base de datos en CI

La programación nocturna de `.github/workflows/db-suites.yml` fija los SHA de `main` y `beta1-demo` y mide ambas ediciones. En cada push de una rama de publicación se usa el SHA del evento. El esquema privado solo se emplea en trabajos de confianza. Su ausencia hace fallar la validación. Las pruebas de cada edición requieren tener los cambios integrados en su propia rama.

Para pgTAP se necesita la imagen de Supabase Postgres 17.12.0.006 identificada por el digest de `supabase/rehearsal/tap.py` en Docker local. El comando local exige la imagen disponible sin descargarla. Exportar `MESA_SCHEMA` y `MESA_REMOTE_VERSION` correspondientes a la misma copia de estructura. La prueba prepara un clúster temporal por socket local y un clon por archivo, sin puertos publicados.

El ensayo y la recuperación necesitan el dump de esquema, que no se versiona. Se guarda comprimido en
los secrets `MESA_SCHEMA_DUMP_1..3` (gzip+base64 en trozos de 40 KB, por el
límite de 48 KB por secret de GitHub Actions):

```bash
gzip -9 -c supabase/rehearsal/schema.sql | base64 -w0 | split -b 40000 - /tmp/mesa-schema-
gh secret set MESA_SCHEMA_DUMP_1 < /tmp/mesa-schema-aa
gh secret set MESA_SCHEMA_DUMP_2 < /tmp/mesa-schema-ab
gh secret set MESA_SCHEMA_DUMP_3 < /tmp/mesa-schema-ac
```

Al cambiar la base de referencia de CI, actualizar conjuntamente la copia de estructura y `supabase/rehearsal/remote-version`. Mantener la referencia estable separada de la campaña.
Los jobs nunca corren en `pull_request`: el código de un PR podría leer esos secrets.

## Aislamiento de la publicación de Beta 1

Desde la raíz de `beta1-demo`, ejecutar `/usr/bin/python3 -B -m unittest discover -s infra/vps/tests` con PyYAML y jq disponibles. La prueba lee el YAML del flujo, ejecuta su comprobación de rama con eventos sintéticos y ensaya el actualizador en un directorio temporal con Docker y HTTP simulados. Cubre la primera instalación, jugadores activos, imágenes cruzadas, rechazo del entorno y reversión. La guía de [publicación y reversión](../deployment/vps_actualizacion_motor.md#beta-1) describe los pasos que quedan fuera de la simulación.

Las pruebas web de `beta-publication.test.ts` ejercitan la configuración de Next y el arranque. El motor prueba sus destinos en `services/__tests__/beta-target.test.ts`. Tras la compilación con las variables locales del flujo, `pnpm --filter web exec node scripts/check-beta-target.mjs` vuelve a comprobar el artefacto generado, incluido el rechazo de un entorno Vercel con rama equivocada.

### Redis entre la web y el motor

Ejecutar desde la raíz de `beta1-demo` con `redis-server` disponible y compatible con `GETDEL`.

```bash
pnpm --filter game-server exec tsx ../web/scripts/check-beta-redis.mjs
pnpm --filter game-server exec tsx ../web/scripts/check-beta-redis.mjs --bridge
```

El script inicia un Redis privado de prueba en `127.0.0.1` con puerto efímero, contraseña aleatoria y persistencia desactivada. Importa los clientes de ambas aplicaciones en un proceso de prueba. Verifica la primera escritura, la caducidad, un único consumo de la autorización ante dos lecturas simultáneas, el silencio por sala, la reactivación de voz y la recepción y baja de `session_kick`. Al terminar detiene su propio proceso de Redis. La web espera la apertura de la conexión antes de emitir comandos con la [cola sin conexión desactivada en ioredis](https://github.com/redis/ioredis/wiki/Upgrading-from-v5-to-v6).

El segundo recorrido requiere Node 24, OpenSSL y Redis 8. Usa la plantilla de ACL con dos contraseñas efímeras, HTTPS en loopback, un certificado temporal y una simulación de Access. Ejercita el cliente de la web, el servicio de coordinación y los clientes del motor. Comprueba permisos, repeticiones, límites simultáneos, SMS y PIN sintéticos, voz, sesiones y fallo cerrado. No transmite SMS ni contacta con los proveedores.

Para OPS-01 sigue pendiente comprobar [el túnel y Access en destino](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps). Las pruebas de OneSignal, LiveKit y alertas usan dobles de los proveedores. El ensayo tampoco abre una mesa ni envía mensajes a usuarios.

## E2E de Playwright en CI

Para el panel, usar una cuenta sintética con rol asignado y TOTP verificado. Inyectar `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD` y `E2E_ADMIN_TOTP_SECRET` únicamente en el proceso de prueba. No publicar el estado de sesión ni capturas del alta o de los códigos.

- `pnpm run test:e2e e2e/admin-visual.spec.ts` recorre los temas claro y oscuro en 390, 768 y 1440 píxeles. El recorrido completo exige un caso para cada detalle dinámico.
- `pnpm run test:e2e e2e/admin-blindness.spec.ts` se ejecuta solo en local con una mesa de prueba y tres jugadores sintéticos con saldo. Pasar al proceso `E2E_ADMIN_DEAL` como JSON con el nombre de la mesa en `tableName` y tres sesiones en `players`, cada una con `userId` y `accessToken` efímero. En B1, ejecutar antes `rotate_my_profile_device` con el token de cada jugador para que la sesión local sea la vigente. El motor ignora el dispositivo que proponga el cliente. No guardar las sesiones en el repositorio ni imprimirlas. La prueba crea su propia sala, conecta al espectador antes del reparto, confirma que los tres jugadores recibieron cartas y comprueba la supervisión hasta pausar y cerrar esa misma sala. La prueba de `MesaRoom` comprueba también el contenido recibido por el cliente y la separación de los eventos de revelación.
- El ensayo SQL incluye `20261215124930_admin_operaciones_b1.test.sql`. La migración de B1 usa la versión `20261215124930` y la de estable usa `20261215135700`. Cada una valida la presencia o ausencia de `public.beta_campaign` antes de cambiar el esquema. Se ensayan por separado con el motor y el panel de su edición. Usar el esquema local ya disponible, la versión correspondiente a ese esquema y `--restore-drill`. El ensayo de recuperación ejecuta por separado la matriz de PostgreSQL y Colyseus.

La migración de órdenes de B1 es `20261215155113_admin_room_commands_b1.sql`. Le sigue `20261215165301_admin_recovery_b1.sql`, que reserva al servidor la rotación de códigos tras verificar el TOTP. La migración `20261215231249_admin_recovery_proof_b1.sql` vincula esa verificación al administrador y al contenido del lote. La prueba comprueba que una autorización caducada, alterada o ya consumida no permita cambiar los códigos. Si el esquema de partida es anterior a `20261215124930`, `--restore-drill` también guarda y restaura la copia previa al panel en `admin_previous`, verifica los permisos anteriores y reaplica las cuatro migraciones del panel y la corrección de los bonos. Con `--after 20261215124930` o posterior se comprueba la restauración del esquema inicial, del migrado y de la campaña cerrada si se ejecutó ese caso. Ya no se puede reconstruir la copia anterior al panel. Si el esquema de entrada ya contiene `beta_campaign`, se indican como no aplicables los casos de `REAL_FIXTURES` que requieren el contrato previo a B1. Para ejecutar también esos casos, partir del esquema anterior a la campaña. La prueba de concurrencia exige un único consumo del permiso y una sola confirmación del resultado.

Para publicar, mantener el acceso cerrado hasta comprobar en conjunto el esquema, la web y el motor de la edición. Conservar los identificadores de las versiones anteriores y la copia verificada. Si falla el corte antes de admitir escrituras, recuperar la copia en un destino aislado y comprobar allí el acceso, los códigos de respaldo, la difusión y las funciones financieras de la edición antes de volver al conjunto anterior. Tras admitir escrituras, cerrar el acceso, conservar los recibos nuevos y conciliar el libro mayor. Reparar hacia adelante o aplicar una migración compensatoria ensayada. Volver solo a la web anterior deja operaciones incompatibles con los nuevos permisos.

Consulta el inventario de la rama con `pnpm test:e2e --list`. Para contar solo las pruebas multijugador, añade `--grep @multiplayer`. En PR se ejecutan 11 casos públicos de portada y acceso al panel, la comunidad con Redis y las seis dimensiones de la mesa. La vista `/play/demo` solo se sirve en desarrollo. El flujo arranca Next en otro puerto y conserva la prueba de producción.

### Navegador con servicios locales

En Linux se necesitan Chromium de Playwright, PostgreSQL cliente, Redis con `redis-cli`, `socat` y `bubblewrap` con espacios de nombres de red habilitados. Usa un checkout limpio sin archivos de entorno y un clon desechable de esta edición iniciado mediante `local_supabase.sh` con `MESA_SB_WORKDIR` explícito. No reutilices una base con datos personales o sesiones de otros ensayos. El proceso comprueba los destinos locales y no inicia, reinicia ni elimina el clon. En Beta 1 habilita solo la campaña local. Los perfiles, mesas, reclamos y asientos de prueba se conservan en el clon hasta que termine el ensayo.

| Comando | Alcance |
|---|---|
| `pnpm test:e2e:local once` | Una vuelta multijugador y los demás casos de navegador. |
| `pnpm test:e2e:local` | Diez vueltas multijugador, seguidas por los demás casos. |
| `pnpm test:e2e:local multiplayer` | Diez vueltas con Redis, motor y navegadores independientes. |
| `pnpm test:e2e:local pilot` | Registro de una cuenta de Beta 1, primera mano con tres jugadores y reconexión en Chromium táctil. Requiere un clon nuevo. |
| `pnpm test:e2e:local pilot-close` | Repite el alta y hace vencer la campaña local tras la primera apuesta. Requiere otro clon desechable y exclusivo de Beta 1. |
| `pnpm test:e2e:local verify` | Valida los tres últimos ensayos del commit sin arrancar los servicios. |
| `pnpm test:e2e:local browser` | Casos sin la etiqueta multijugador. El panel necesita un replay terminado en el clon. |

El ensayo local usa Next en desarrollo con Turbopack. Con Webpack se observó una recarga del lobby después de recibir la respuesta de la mesa. El servidor web se reinicia en cada vuelta. El motor y Redis se conservan para detectar plazas que queden ocupadas. La compilación de producción sigue usando Webpack.

El servidor de ensayo de `e2e/helpers/servidor-local.ts` limita los repartos reproducibles a las mesas QA de los lotes 12 a 17. Cada variante debe resolverse en la primera mano y dejar una marca ligada al identificador de la partida. Las apuestas, el reloj, el descarte, la liquidación y la recuperación los ejecuta el motor. Para ensayar también el barajado normal usa `pnpm test:e2e` sobre los servicios de desarrollo con sus credenciales de prueba. El micrófono es sintético y este ensayo no certifica el transporte de audio de LiveKit.

En el lote 12, el tercero espera en el lobby hasta que los dos primeros comprueban el mínimo de tres. Así, la recompilación del lobby en desarrollo ocurre antes de marcarse listos. Los tres navegadores deben coincidir en los asientos y la cuenta atrás. La primera mano exige que la partida quede cerrada en la base aunque termine sin replay. Tras la salida del tercero, las otras tres manos verifican las acciones de Guerra en el replay. En todos los lotes, las manos con replay deben quedar cerradas con una única grabación en PostgreSQL. Después de «Llevo juego» se espera la confirmación «Continuar» para evitar pulsar «Paso» en el turno anterior. En la mano disputada, ambos navegadores identifican al ganador por el Chivo de oros y el ledger debe acreditar a ese jugador un único premio de 3.000.000 de centavos con una comisión de 75.000.

En el cierre simultáneo, la primera orden puede retirar el botón a los demás jugadores. La prueba retiene las tramas de cierre que produce cada clic hasta que todos los clientes hayan pulsado el botón. Después las envía juntas por los sockets originales. Se exigen una orden y una trama por jugador, la salida de la pantalla de resultados y la conciliación de la mano.

Las pruebas integradas usan `E2E_PG_URL`, `E2E_SUPABASE_SERVICE_ROLE_KEY` y `E2E_INTERNAL_SECRET` del clon. El lanzador entrega las variables solo a los procesos de prueba y obtiene sus claves del estado local de la CLI. `E2E_LOCAL_FIXTURES=player,admin,deal` prepara un usuario de confianza, un administrador con segundo factor y tres sesiones para el reparto. El recorrido visual comprueba los detalles a partir de registros del clon y de una mesa activa. La incidencia vencida queda en revisión manual sin reintegro automático.

Antes de publicar, ejecuta `pnpm test:e2e:local verify` en cada edición con el árbol limpio. Las tres últimas ejecuciones del SHA deben estar completas en modo `full`, en orden y sin solaparse. El verificador vuelve a enumerar las pruebas con Playwright y contrasta los identificadores, el commit, la edición y el resultado de cada intento con los informes de cada vuelta. Un ensayo interrumpido, parcial o con informes de otra ejecución corta la serie. El control acredita la parte de navegador. La cobertura, SQL, recuperación y mutaciones requieren sus propios informes para el mismo SHA.

Cada ejecución escribe en `coverage/e2e/<commit>/<ejecución>/` los nombres, resultados e intentos de los casos. Solo `cierre.json` acredita la finalización del modo seleccionado. Una omisión, un reintento o la caída de un servicio invalida la ejecución. La CI nocturna usa los SHA fijados al inicio para ambas ediciones y mantiene la copia privada del esquema fuera de los PR. Las sesiones, capturas y respuestas del servidor no se publican.

### Permisos de voz con el SDK instalado

Ejecutar `pnpm --filter web exec jest --runInBand --runTestsByPath src/app/api/livekit/__tests__/route.test.ts`. Dos [casos de la ruta de voz](../../apps/web/src/app/api/livekit/__tests__/route.test.ts) firman y verifican la autorización con credenciales aleatorias que solo existen durante la prueba. El permiso dura cinco minutos y corresponde a la sala y al asiento del jugador. Un jugador silenciado puede entrar y tiene deshabilitada la publicación de audio.

Se simulan la sesión, la respuesta del motor y la moderación en Redis. La prueba no usa un micrófono ni conecta con un servidor de audio.

### Del registro a la primera mano en Beta 1

El [piloto de registro y mesa](../../e2e/registro-mesa.beta.ts) usa un clon desechable exclusivo con la campaña local. El lanzador comprueba que Auth admita altas y que los códigos de prueba y el filtro de registro coincidan con los del repositorio. Rechaza un proveedor de envío por `send_sms` y un clon con intentos o cupo previos. Habilita un solo intento y desactiva el cupo al terminar, incluso si falla la prueba de navegador. Para repetirla se necesita otro clon.

Primero se intenta el alta con el celular de uno de los dos rivales de prueba. El foco debe volver al celular con su aviso visible, sin consumir un SMS ni perder el apodo o las confirmaciones de edad y términos. Al corregir el número desaparece el aviso. Se comprueba el SMS de prueba y se corrige una cifra de la confirmación de la clave antes de guardarla.

La cuenta nueva entra desde «Jugar ahora» y ve la indicación de girar el teléfono antes de ocupar un asiento. Tras la primera apuesta se cierra su pestaña y se abre otra con la misma sesión. En menos de 60 segundos debe recuperar asiento, cartas y turno sin repetir el cobro. El panel muestra la desconexión y el regreso con las cartas ocultas. Al cerrar la mano se comparan los saldos de las tres pantallas con las billeteras y se verifica que cada historial tenga una sola entrada para la partida.

El modo `pilot-close` cambia el fin de la campaña solo en el clon local con una partida en curso y un código de prueba canjeado. Vuelve a la mesa durante la gracia de 60 segundos, termina la mano y contrasta las fichas con la base en Inicio, Billetera, Recarga y Mesas. Comprueba el acceso al historial, la portada de cierre y el registro sin formulario. Al salir verifica que no queden plazas ni se hayan generado más partidas o solicitudes de SMS. El modo `pilot` conserva la campaña activa.

Ambos modos guardan sus resultados en `coverage/piloto/<commit>/<ejecución>/` sin capturas, vídeo ni trazas. Se mantienen separados de la serie de certificación `full`. Usan códigos de prueba y el aviso de voz no disponible. La entrega de SMS, la transmisión de audio y las pruebas con teléfonos físicos se comprueban por separado.

La vista de disponibilidad usa la [consulta privada del calendario](../../supabase/migrations/20261229103340_beta1_campaign_clock.sql). Aplicarla en Beta 1 antes de publicar la web que la consume. La [prueba SQL](../../supabase/tests/20261229103340_beta1_campaign_clock.test.sql) distingue apertura, pausa y cierre, y exige que solo el servidor tenga acceso. Si la consulta falla, la web indica que no pudo confirmar el estado. Las operaciones conservan sus comprobaciones en el servidor y la base.

El 28 de diciembre de 2026 se probó la base `50fa1664` con los cambios locales de registro en dos clones aislados, primero en escritorio y después en Chromium táctil de 390 × 844 y 844 × 390. La ejecución táctil final duró 119,29 s. El paso de desconexión, regreso y comprobación del panel duró 2,76 s. Los tres jugadores descartaron. La cuenta nueva recibió un solo abono de bienvenida y al volver a Inicio vio el saldo de cierre. En cada partida, de 48.000.000 de fichas iniciales quedaron 47.999.500 en las tres billeteras y 500 de comisión. Hubo una sola repetición, ninguna referencia duplicada por jugador y cero asientos al salir. Estas comprobaciones se hicieron antes del commit y no acreditan un despliegue.

El 29 de diciembre de 2026 (UTC) se repitió el piloto táctil con los cambios locales de registro, sala de espera y notificaciones sobre `665ec027`. Pasó en un intento de 129,31 s. La verificación del SMS de prueba y la corrección de la clave, incluido el alta, tomaron 5,78 s. Recuperar la mano en otra pestaña y comprobar el panel tomó 3,76 s. Se mantuvieron las cartas privadas, el turno y los saldos. En la base aislada hubo un solo código de alta canjeado, un abono de bienvenida por cuenta y 47.999.500 fichas entre las tres billeteras tras descontar las 500 de comisión.

El piloto ampliado del mismo día pasó en un intento de 125,26 s en Chromium táctil de 390 × 844. El primer número ya estaba registrado. Se verificó el foco en el celular, el aviso dentro de la pantalla y cero solicitudes de SMS en ese intento. Corregir el celular, verificar el código de prueba y corregir la clave llevó 3,43 s en el entorno local. Al cierre hubo un solo SMS de prueba canjeado, un abono de bienvenida por jugador y ninguna plaza reservada. El cupo de prueba quedó desactivado.

El 29 de diciembre de 2026 se ensayaron ambos modos sobre la base `665ec027` con los cambios locales. Antes de la corrección, Inicio mostraba «Reintentar» al concluir la última mano. La prueba de cierre pasó en 126,93 s, incluida la consulta del recibo de bienvenida, y la prueba con la campaña abierta pasó en 119,47 s. En cada clon se verificaron un único código de prueba canjeado, tres abonos para tres cuentas, una mano terminada, 47.999.500 fichas de saldo conjunto y 500 de comisión. No quedaron referencias duplicadas, plazas reservadas ni cupos activos de SMS. Ambos clones se detuvieron.

### Registro y recuperación del jugador

El 29 de diciembre de 2026 se verificó el formulario de registro de la web de Beta 1 sobre `50fa1664`, con las mejoras de acceso aisladas de los cambios de campaña. Chromium táctil probó anchos de 320, 360, 390, 412, 768 y 1.280 px. El botón de guardar mantuvo su posición al mostrar, borrar y corregir una diferencia. Los controles de visibilidad midieron 44 px de alto y «Guardar mi clave» midió 56 px. No se detectaron envíos de claves distintas ni desplazamiento horizontal. Se usaron credenciales ficticias y vistas emuladas.

Con la web local en marcha, `pnpm test:e2e e2e/player-login.spec.ts --grep "Clave del jugador en móvil"` ejecuta cuatro pruebas a 360 × 800 píxeles. La del SMS comprueba que se puede salir con Tab y volver con Mayús + Tab sin perder los dígitos. Adelanta 61 segundos el reloj del navegador y simula un fallo de red al reenviar. Las de creación y recuperación recorren las dos filas vacías sin provocar avisos. Cuando las claves difieren y se pulsa guardar, verifican el foco en la primera cifra distinta de la confirmación. Después corrigen esa cifra sin desplazar las demás. También corrigen la primera fila con la clave oculta. El aviso se actualiza sin enviar el formulario. La de acceso interrumpe la consulta del celular, muestra la clave y cambia de número. La clave anterior se borra y la siguiente se escribe oculta.

El 29 de diciembre de 2026 (UTC), sobre `50fa1664` con los cambios locales de Beta 1, pasaron las cuatro pruebas en Chromium. También se probó el formulario de clave de forma aislada en Chromium, Firefox y WebKitGTK a 320, 360, 390, 768 y 1.280 píxeles de ancho. Se verificaron el foco tras un intento fallido, la edición de ambas filas, el aviso de coincidencia y el ocultamiento al enviar. La prueba aislada simuló el guardado. Queda comprobar Safari con el teclado del iPhone.

Se repitió la corrección en cada una de las doce casillas del formulario aislado, con una clave ficticia que empezaba por cero. En Chromium y Firefox a 320, 390 y 768 píxeles de ancho pasaron las 72 correcciones. Al borrar la cifra distinta desapareció el aviso, las otras cifras quedaron en su sitio y la coincidencia se anunció al reponerla. Mostrar una fila mantuvo la otra oculta.

Si el proveedor de SMS rechaza un código vencido o incorrecto, el aviso se asocia al campo y desaparece al editarlo. Si falla el servicio, se invita a volver a intentar la verificación sin mostrar el mensaje interno del proveedor.

El [ensayo del formulario de verificación](../../apps/web/src/app/%28auth%29/register/player/verify/__tests__/page.test.tsx) simula el regreso desde la aplicación de mensajes. El contador descuenta el tiempo transcurrido, incluso si el navegador suspendió los temporizadores. Mientras se reenvía el SMS, la verificación queda en pausa. Si falla el reenvío se conserva el código escrito.

Prueba dirigida del 28 de diciembre de 2026 en un clon aislado con cuentas ficticias, Chromium, Auth, PostgreSQL y Redis. Se usaron códigos de prueba de Auth. La entrega de SMS por el operador queda fuera del ensayo.

1. Pegar un celular colombiano con `+57`, corregir los datos y verificar que el formulario conserva los demás campos.
2. Probar un código incompleto y otro equivocado. El aviso del código desaparece al editarlo. Si falla el reenvío, se conservan los dígitos y la advertencia. Al confirmar un nuevo envío se retira el error de verificación anterior, se vacían las seis casillas y el foco vuelve a la primera. Si vuelve a fallar la verificación, se muestra el nuevo aviso aunque el texto se repita.
3. Elegir una clave con cero inicial. Cambiar la tercera cifra al repetirla y pulsar **Guardar**. El foco debe ir a la tercera casilla de la confirmación sin enviar la clave. Mostrar cada fila por separado, borrar la cifra distinta y corregirla. Las demás cifras conservan su posición y el aviso de diferencia da paso a «Las claves coinciden» antes de guardar. Las filas se ocultan al enviar o dejar la pestaña.
4. Salir desde el perfil e ingresar de nuevo en el mismo navegador. Verificar otro dispositivo y recuperar la clave. El recorrido requiere tres SMS de prueba en total, uno por alta, otro por cambio de dispositivo y otro por recuperación. El primer navegador pierde la sesión y la clave anterior deja de servir.

En Beta 1 se conservan la aceptación de los términos y la confirmación de edad tras corregir errores. Al finalizar el recorrido, el libro mayor tenía un solo abono `demo_welcome` por la cuenta y la billetera coincidía con ese importe.

Las pruebas de componente se ejecutan desde la raíz con `pnpm --filter web exec jest --runInBand 'register/player|login/player|recovery/|components/auth|otp-and-pin-actions'`. El recorrido integrado es una comprobación local adicional y no se suma a la certificación de navegador por commit.

## Supabase local con el esquema real

Las migraciones antiguas no reconstruyen el esquema desde cero (por ejemplo, `20260402000000` usa `wallets.balance_cents`, que ninguna migración crea). Usar solo una instancia desechable de `Mesa_primera_local`. Si está activa y aislada, el arranque reinicia su base de datos. Conservar antes cualquier dato necesario.

```bash
# Usar la pareja de estructura y versión del ensayo local anterior.
export MESA_SCHEMA="$HOME/.local/share/mesa-primera/esquemas/20261204000000.sql"
export MESA_REMOTE_VERSION=20261204000000
export MESA_SB_WORKDIR="$HOME/.cache/mesa-supabase-$(git branch --show-current)"
bash supabase/rehearsal/local_supabase.sh start &&
  python3 -B supabase/rehearsal/beta_local.py
```

El script usa la red Docker `mesa-primera-ensayo-local` con publicación en `127.0.0.1`. Comprueba las asignaciones del proyecto antes y después del arranque o reinicio, incluidos los puertos auxiliares como el de analítica. Si detecta otra red o un puerto expuesto en un clon anterior, se detiene antes de reiniciar la base. Revisar ese clon y conservar lo necesario antes de retirarlo. Si el propio arranque deja puertos expuestos, el script solicita la parada con respaldo local. Probar esas rutas sin levantar servicios con `python3 -B -m unittest supabase.rehearsal.test_local_supabase`.

El script arma un proyecto aparte en `MESA_SB_WORKDIR` (por defecto `~/.cache/mesa-supabase-local`) con el dump como migración base y solo las migraciones posteriores a `supabase/rehearsal/remote-version`. No toca `supabase/migrations` ni el remoto. Actualizar la versión y la copia de estructura juntas solo durante un mantenimiento autorizado.

En el clon, `local_supabase.sh` repone el disparador de alta y tres contenedores privados que el esquema no trae. `beta_local.py` exige el proyecto Docker local vacío. Carga la preparación del piloto, comprueba que no puede iniciarla dos veces, abre solo el clon y crea dos cuentas con contraseña aleatoria mediante Auth local. Para la primera cuenta exige el rechazo de un alta sin autorización y usa el permiso de alta, el mapa de códigos de prueba local y el hook `beta_before_signup`. Verifica que el PIN permite reconocer el dispositivo registrado y distinguir otro. Pausa la reserva de SMS y comprueba que se conserva el acceso con PIN. Al reanudar recupera el PIN con un código simulado y exige que el anterior se rechace. La segunda cuenta se prepara con el cliente de servicio local. Usa REST y Storage del clon sin enviar mensajes. No copiar la configuración de teléfonos de prueba al servicio remoto. Verifica los límites por cuenta, adjuntos y voz, cierra en `finally` y exige una conciliación completa. Repetir en un clon nuevo. No utilizar las credenciales impresas por la CLI fuera del entorno local ni publicar su salida.

Si el clon incluye también las migraciones del panel B1 con `admin_approve_recovery_batch`, sustituir la invocación de `beta_local.py` del bloque anterior por la siguiente en el clon recién creado.

```bash
MESA_TEST_ADMIN_RECOVERY=1 python3 -B supabase/rehearsal/beta_local.py
```

Tras la conciliación se crea una identidad sintética de administración en el clon. El ensayo genera el enlace de recuperación en memoria, lo canjea una vez y comprueba el rechazo al repetirlo. Verifica contraseña, TOTP, aprobación del lote con segundo factor, canje de un solo uso por el servidor y sustitución del factor perdido. Falla si falta la migración. Este recorrido prueba Auth y las RPC con sesiones locales. La entrega por SMTP, la interfaz del panel y las redirecciones públicas se comprueban por separado.

**Parada del clon local**

- Si el script rechaza un clon antes del arranque, se interrumpe o falla la parada, comprobar qué servicios siguen activos con `docker ps --filter 'name=^/supabase_.*_Mesa_primera_local$' --format '{{.Names}} {{.Ports}}'`. Un rechazo previo puede corresponder a un intento propio anterior.
- Si hay servicios del ensayo propio y ninguna otra sesión usa el proyecto, ejecutar `pnpm exec supabase stop --project-id Mesa_primera_local` para conservar los volúmenes. Repetir la consulta de Docker y comprobar que no queda ningún servicio activo antes de reintentar.
- Si el clon pertenece a otra sesión o no se conoce su origen, no detenerlo ni reiniciarlo. Avisar al responsable de los puertos expuestos y coordinar la parada antes de continuar.
- Si el arranque terminó correctamente, detener el clon desechable al finalizar, incluso si falla la prueba. Ejecutar el siguiente comando solo cuando se puedan **descartar los datos locales** de ese ensayo.

```bash
bash supabase/rehearsal/local_supabase.sh stop
```

### Cierre general de altas en Auth local

Con las variables de estructura y versión anteriores, usar un clon nuevo y sin servicios locales en conflicto. Esta variante reproduce el cierre previo a instalar el filtro de altas. Desactiva el filtro solo en la copia temporal y usa el receptor local de SMS. El ensayo exige `signup_disabled` tanto para el correo como para el teléfono y comprueba que una cuenta creada por el administrador del clon aún puede entrar con contraseña.

```bash
MESA_TEST_SIGNUP_CLOSED=1 bash supabase/rehearsal/local_supabase.sh start &&
  MESA_TEST_SIGNUP_CLOSED=1 python3 -B supabase/rehearsal/beta_local.py
```

Para detener el clon de cierre, seguir los pasos de parada indicados en [la guía local](#supabase-local-con-el-esquema-real). Para probar el registro autorizado, iniciar después el clon normal. Ese recorrido sustituye una sesión de Auth, cierra la nueva y verifica que la anterior sigue sin poder registrar su dispositivo. Después comprueba que un nuevo ingreso sí funciona. Las pruebas del motor en `beta-server.test.ts` usan dos clientes WebSocket locales y simulan el perfil confirmado por Supabase.

### Pausa de SMS en Auth local

Usar la estructura y las variables del ensayo anterior con un directorio desechable y sin otro clon activo. Elegir primero `30` y repetir desde cero con `0`. Aplicar la [parada del ensayo local](#supabase-local-con-el-esquema-real) según el resultado del arranque al acabar cada recorrido.

```bash
cuota=30
MESA_TEST_SMS_RATE="$cuota" bash supabase/rehearsal/local_supabase.sh start &&
  MESA_TEST_SMS_RATE="$cuota" python3 -B supabase/rehearsal/beta_local.py
```

Con las migraciones del panel B1 se puede añadir `MESA_TEST_ADMIN_RECOVERY=1` a la línea de Python. La cuota es por hora en Auth. El valor 30 solo sirve de control. El límite de la web por 24 horas es independiente.

El ensayo activa un [receptor de SMS](https://supabase.com/docs/guides/auth/auth-hooks/send-sms-hook) de PostgreSQL en la copia de trabajo. Usa credenciales ficticias y comprueba la configuración efectiva de Docker antes de solicitar códigos para una cuenta sintética fuera de `test_otp`. Con reservas pausadas, tanto la solicitud de código como el cambio de teléfono deben llegar al receptor local y devolver su rechazo HTTP 403 con cuota 30. Con cuota cero, Auth debe responder HTTP 429 antes del receptor. En ambos casos se exige acceso con contraseña y el mismo número de reservas. No trasladar este receptor a Supabase Cloud.

## E2E de recuperación tras una caída

Prueba local, sin red, de la recuperación de una mano con dinero real con
PostgreSQL real, el motor Colyseus real y tres clientes WebSocket:

```bash
python3 supabase/rehearsal/recovery_e2e.py --schema /ruta/schema.sql [--after 20261107180947]
```

Usa el mismo dump de esquema que `rehearse.py` (fuera del repositorio) y aplica
encima las migraciones posteriores a `--after`. En la rama demo, `--recovery-only` selecciona dos casos. CI conserva la matriz completa por defecto.

- La recuperación tras caída con tres clientes WebSocket usa el esquema común con depósitos simulados. Los casos históricos de acceso a mesa de la matriz usan un doble para la admisión exclusiva de beta.
- En el clon `beta_economy` se ejecuta el contrato SQL de la demo y una prueba de `MesaRoom` con clientes simulados. Se comprueban destino cruzado, ausencia de bienvenida, abono único, saldo tomado de la base, pausa, rechazo de plazas y restitución de cartas al mismo jugador. También se comprueba que una baja tardía no libera otra reserva y que repetir una recarga deja 32.000.000 de fichas al volver a entrar sin haber jugado. Después se simula la pérdida del acuse de un envío de 50.000 fichas en la sala. Al repetirlo, las dos cuentas conservan en conjunto 48.000.000 de fichas. El ensayo SQL de `20261214231006_beta1_demo_transfer_races.test.sql` usa `dblink` y comprueba la contención entre dos solicitudes distintas, un reintento idéntico, envíos cruzados y el cambio de mesa a billetera. Las carreras entre recarga y entrada se prueban por separado con `rehearse.py` y conexiones concurrentes en `20261214212401_beta1_reserve_seat_races.test.sql`. El acceso a PostgreSQL es real. Auth, el transporte de PostgREST y Redis se simulan en local.

El caso de campaña continúa con un pique de 5.000 fichas y un resto de 95.000. Comprueba que el motor rechace una subida excesiva antes de invocar la RPC y que PostgreSQL rechace un débito posterior de una centésima de ficha. La verificación financiera acepta el compromiso correcto y rechaza el contador reiniciado. Solo en la copia previa a Beta 1, el adaptador de pruebas omite `hand_bet_cents` al invocar la firma histórica de verificación. En la copia demo se envía completo. Las carreras de dos subidas, reintento y banda frente a apuesta se ejecutan en `20261214234803_beta1_hand_limit_races.test.sql`.

Hace falta el dump porque el
historial de migraciones no se reproduce desde una base vacía: por ejemplo,
`20260330000001_replay_mesa_grouping.sql` falla con `subquery uses ungrouped
column`, otras usan columnas que solo existen en el remoto
(`wallets.balance_cents`) y `20260410033335_fix_ledger_ordering_and_reconcile.sql`
falla con un ledger vacío (`setval` a 0).

El script arranca PostgreSQL por socket privado y ejecuta
`apps/game-server/src/rooms/__tests__/recovery-e2e.pg.test.ts` con
`RECOVERY_E2E=1`. Sin esa variable la prueba se omite, así que
`vitest run` y la cobertura normales no necesitan PostgreSQL.

Escenario: depósitos, apuestas y liquidación de pique en el ledger mediante sus
RPC reales; checkpoint 7; caída del proceso original; incidente y claim con las
RPC reales; reingreso de los tres jugadores a la `MesaRoom` recuperada con token
verificado y `userId` del roster (se rechazan un token ajeno y un admin); paso
durable (turno 9); caída de esa sala; elección de sucesor; arranque que
materializa la captura 10; primer descarte en `RecoveredDiscardRoom` con el
acuse perdido tras el COMMIT, caída del proceso y reintento con la misma
operación. Las capturas 10 y 11 se comparan con lo que produce `MesaRoom`
(oráculo). Al final, ledger, wallets y deudas de pique son idénticos a los de
antes de la caída, un admin autenticado no ve el estado privado y el arranque de
producción sobre una copia de la base abre el incidente y lo deja en
`manual_review`, porque `financialStateAllowsRecovery()` sigue deshabilitado.

Sustituido: el `fetch` de supabase-js (cada RPC y ruta REST se traduce a psql
sobre la misma base; una ruta no prevista hace fallar la prueba), Supabase Auth
(tokens opacos emitidos por la prueba) y Redis. No cubre: una mano jugada en vivo
hasta el checkpoint (el estado de partida es sintético, las apuestas sí van al
ledger), un `SIGKILL` real (la caída es el cierre del servidor Colyseus dentro
del mismo proceso Node), el paso del gate financiero (la sala recuperada se crea
con las mismas RPC que el ciclo de reemplazo, sin ese gate) ni PostgREST o
GoTrue reales.

## Ubicacion de Tests

- Web: junto al codigo o en `src/__tests__/` segun el modulo.
- Game server: junto al dominio probado, especialmente bajo `src/rooms/__tests__/` y `src/services/__tests__/`.
- E2E: suite Playwright del repo.

## Regla de Verificacion

Antes de cerrar cambios relevantes:

1. correr tests del area tocada;
2. correr lint y typecheck del area;
3. si hay cambios cross-app, validar ambos workspaces;
4. si el cambio toca UI, considerar tambien Playwright;
5. si cambia `DESIGN-*.md` o `src/design/*-theme.css`, correr `pnpm --filter web run design:lint`.

## Cobertura de producto al 100 %

Objetivo para estable y Beta 1 en cada aplicación y en cada archivo ejecutable. Debe quedar **cero deuda en sentencias, ramas, funciones y líneas**. El porcentaje redondeado no decide el cierre. La evidencia funcional y las mutaciones se revisan por separado.

### Medición local del 23 de diciembre de 2026

Cada SHA identifica el árbol verificado en local, sin cambios pendientes. El informe local de cada edición indica el SHA y si había cambios pendientes. Estos resultados no acreditan una ejecución de GitHub Actions ni una publicación. Cada fila aporta el inventario y las cuatro métricas del último informe completo.

| Edición y commit | Aplicación | Archivos | Sentencias | Ramas | Funciones | Líneas | Ramas sin cubrir |
|---|---|---:|---:|---:|---:|---:|---:|
| Estable `76b8dd8a` | Web | 348 | 100 % | 100 % | 100 % | 100 % | 0 |
| Estable `76b8dd8a` | Motor | 70 | 100 % | 100 % | 100 % | 100 % | 0 |
| Beta 1 `82c4a28c` | Web | 362 | 100 % | 100 % | 100 % | 100 % | 0 |
| Beta 1 `82c4a28c` | Motor | 84 | 100 % | 100 % | 100 % | 100 % | 0 |

La web cubre las 10.929 ramas de estable y las 11.682 de Beta 1. El motor cubre las 7.258 y las 8.195 ramas respectivas antes y después de combinar los resultados de recuperación. Las tres secciones de `__tests__/limits.json` exigen cero pendientes en las cuatro métricas. El control compara el inventario de Git con el informe. La interfaz `IGamePhase.ts` permanece en el inventario sin sentencias ejecutables. La huella de su contenido en `typesOnly` exige revisarla si cambia. La certificación de un candidato exige además repetir las integraciones, los escenarios y las mutaciones para ese mismo commit.

| `MesaRoom.ts` | Sentencias cubiertas | Ramas cubiertas | Funciones cubiertas | Líneas cubiertas |
|---|---:|---:|---:|---:|
| Estable | 2.972 / 2.972 | 2.412 / 2.412 | 502 / 502 | 2.491 / 2.491 |
| Beta 1 | 3.040 / 3.040 | 2.536 / 2.536 | 513 / 513 | 2.538 / 2.538 |

La comprobación del layout distingue la hidratación normal de la reconstrucción del documento tras una respuesta 404. En Beta 1 se verificaron las 28 rutas del panel en dos temas y tres tamaños, incluidas las dos rutas retiradas. Este recorrido aislado no certifica la matriz completa.

En ambas ediciones, `MesaRoom.ts`, `ConnectionManager.ts`, `WaitingRoom.ts`, `SupabaseService.ts`, `CrashRecoveryService.ts`, `RecoveryCoordination.ts`, `RecoverySnapshot.ts`, `admin-issues.ts` y `auth-actions.ts` llegan al **100 % de las cuatro métricas**. La lista `complete` de `__tests__/limits.json` protege cada ruta por separado. El control falla si desaparece un archivo, queda sin sentencias medidas o pierde cobertura, aunque el total global mejore. La recuperación financiera automática sigue bloqueada si falta evidencia durable.

Se ejecutaron diez veces sin reintentos los casos de reconexión y espera de saldo (146 por ejecución en estable y 175 en Beta 1). Los casos cubren el cambio de transporte, la sustitución de una reserva y la respuesta tardía de una recarga o un cobro. La prueba del acreedor comprueba los dos órdenes de llegada del saldo y el recibo. En Beta 1 el flujo de recarga en sala se prueba como auxiliar compartido. El mensaje público sigue remitiendo a la billetera.

En estable se comprobó el cierre anticipado aunque todos abandonen la mesa antes de terminar la animación. Si coincide con un cierre administrativo, se exige una sola confirmación por partida. Si la base rechaza el cierre, se conserva la referencia para volver a intentarlo sin repetir el pago.

La recuperación comprueba que la Mano y el turno siguen al titular aunque cambie la sesión. Incluye el regreso de dos clientes Colyseus y la interrupción de la reserva antes de reanudar.

Las pruebas de liquidación provocan fallos de transporte después del recibo. Verifican el cargo y el abono completos, la limpieza del bote y un único reinicio. Si cambia el titular, el saldo disponible deja de cubrir el cargo o cambia el bote, se conserva la referencia para conciliación y se bloquea la mesa sin aplicar fichas.

Se aprobaron 3.605 y 3.825 pruebas de web y 3.095 y 3.519 de motor, respectivamente. Las 1.873 y 1.874 pruebas separadas de recuperación pasaron con PostgreSQL. Los informes de producto conservan la medición reproducible sin esquema privado. La medición adicional compara los nombres de todos los casos y une los contadores de las dos suites de motor. El bloque `postgres` de `__tests__/limits.json` impide que aumente la cantidad pendiente en cualquier métrica combinada.

| Motor con PostgreSQL | Sentencias | Ramas | Funciones | Líneas | Ramas sin cubrir |
|---|---:|---:|---:|---:|---:|
| Estable | 100 % | 100 % | 100 % | 100 % | 0 |
| Beta 1 | 100 % | 100 % | 100 % | 100 % | 0 |

| Comando desde la raíz | Qué comprueba |
|---|---|
| `pnpm test:coverage` | Controles históricos de cada aplicación con sus umbrales actuales. |
| `COVERAGE_BASE=HEAD pnpm test:coverage:product` | Ejecuta Jest y Vitest con inventario ampliado y compara las líneas modificadas respecto a la referencia. En PR se usa el SHA base. |
| `pnpm test:coverage:strict` | Exige cero elementos sin cubrir en las cuatro métricas. Rechaza también cualquier archivo ejecutable sin sentencias medidas. |
| `pnpm test:coverage:infra` (solo Beta 1) | Node mide por separado el worker de coordinación y la herramienta local de preparación. Exige 100 % de líneas, ramas y funciones en ambos. No informa sentencias. |
| `pnpm test:properties` | Cien casos por propiedad. Incluye comparación web y motor, pozos laterales de dos a siete jugadores, descartes, apuestas inválidas y privacidad. Usar `PROPERTY_RUNS=1000` para la serie extendida. |
| `pnpm test:stryker` | Verifica el informe JSON de ambos ejecutores y exige una prueba identificada por mutación detectada. |
| `pnpm test:coverage:postgres` | En un entorno de confianza con `MESA_SCHEMA` y `MESA_REMOTE_VERSION`, contrasta las pruebas diferidas con los nombres aprobados por PostgreSQL. Combina únicamente mapas de cobertura idénticos en `coverage/combined.json`. |
| `pnpm test:mutation` | Primero exige controles verdes. Cada cambio en la copia temporal debe provocar el fallo de la aserción esperada. |
| `pnpm test:sql:standalone` | Contratos independientes, cada uno en un clúster temporal de PostgreSQL. |
| `pnpm test:sql:tap` | Contratos con pgTAP, cada uno sobre un clon del esquema migrado en Docker sin red. |
| `pnpm test:integration` | Restauración, SQL principal, independientes, pgTAP y recuperación. Requiere las dos variables del ensayo y los binarios locales. |
| `pnpm test:multiplayer` | Diez repeticiones de cada caso marcado `@multiplayer`, un trabajador y cero reintentos. Requiere servicios locales y usuarios sintéticos. |

`coverage/product/report.json` identifica edición, SHA, cambios locales, fecha, resultados, pruebas separadas y ubicaciones pendientes. Comparar la misma superficie y conservar los artefactos de cada ejecución. El inventario se contrasta con Git. Los scripts públicos se toman del índice y de los archivos nuevos sin ignorar. Tras compilar, se verifica que las copias de MapLibre sean idénticas a las instaladas. Se mide el código fuente del worker de la PWA una sola vez, sin volver a contar los paquetes que genera Workbox. Incluye el arranque del motor, workers, esquemas, configuración de Next, instrumentación, scripts propios, layouts, errores y UI compartida. Los máximos absolutos de `__tests__/limits.json` se reducen después de verificar una mejora. Mantener los controles históricos en paralelo. Objetivos sucesivos por métrica de 90, 95, 98, 99 y 100 %, sin rebajar los mínimos existentes.

### Propiedades y mutaciones

Las dos ediciones usan `fast-check` 4.11.1 y StrykerJS 10.2.0 con Node 24. Se comprobó la carga de los generadores tanto en Jest 30 como en Vitest 5. La semilla predeterminada es `20261222`. Cada propiedad ejecuta 100 ejemplos en los PR y 1.000 por la noche. Conservar la semilla, la ruta de reducción y el contraejemplo mínimo junto con el nombre del caso. Repetir **solo** la propiedad que falló, porque otra propiedad puede interpretar la ruta de forma diferente.

```sh
PROPERTY_SEED="$SEMILLA" PROPERTY_PATH="$RUTA" pnpm --filter game-server exec vitest run invariants.test.ts -t "$NOMBRE"
PROPERTY_SEED="$SEMILLA" PROPERTY_PATH="$RUTA" pnpm --filter web exec jest replay-properties.test.ts -t "$NOMBRE" --runInBand
```

Las pruebas detectaron 148 mutaciones dirigidas en estable y 146 en Beta 1, incluidas las que alteran el cobro parcial, la sustitución del titular y la lectura de saldo durante el cobro. Incluyen el residuo del reparto, las cartas de un espectador, la reconexión a los 59 segundos, la identidad del transporte y la operación financiera. En `MesaRoom` las pruebas detectaron un vencimiento obsoleto, la pérdida del reloj tras recuperar una sesión, la aceptación de una respuesta sin acuse, la omisión del recibo obligatorio y un segundo pago simultáneo. También detectaron cambios de titular, cargos sin saldo, turnos a jugadores en espera, pérdida de prioridad de la Mano y revelaciones sin avance al volver durante la gracia. Los nuevos casos detectan una sanción sin titular, una apuesta fraccionaria superior al saldo, la sustitución del autor de una respuesta y la entrega del principal durante la gracia de otro rival. Beta comprueba el cupo de nuevo al confirmar el pago. El servicio financiero rechazó asientos duplicados, saldos que no enlazan y saldos finales incoherentes. Beta también rechazó una centésima adicional.

Stryker detectó 35 mutaciones de lectura y privacidad de replays por edición, 22 del reparto y 31 adicionales del presupuesto de mano en Beta. En ambas ediciones sobrevivió una mutación equivalente en `splitAmount`. Si se suprime el retorno anticipado para cero destinatarios, el `map` vacío sigue devolviendo una lista vacía. La división y el resto no se utilizan. El control exige la misma función, posición, operador y sustitución. Cualquier otro superviviente, espera agotada, ausencia de cobertura o fallo del ejecutor invalida el resultado. Las reglas del resto de los dominios aún requieren campañas más amplias. El generador de Babel falló al instrumentar `MesaRoom.ts` y `PotManager.ts`. Para esos archivos se introducen cambios dirigidos en una copia temporal y se exige que falle la aserción prevista. A `MesaRoom.ts` le corresponden 52 en estable y 50 en Beta 1.

### Qué se corrigió al reproducir los fallos

- Una apuesta rechazada sin solicitar el cobro podía bloquear la mesa si el jugador salía antes de terminar la acción. El motor registra la operación pendiente justo antes de solicitar el débito y protege al titular hasta publicar el resultado. En estable se rechaza también un importe de `2 ** 53` antes de limitarlo al saldo disponible.
- En estable, un retirado que había cubierto el lateral solo hasta la penúltima apuesta podía generar una comisión de 30.000 en vez de 25.000 centésimas, o de 20.000 en vez de 10.000 en empate. La prueba comprueba lo pagado al ganador y a la casa en cada nivel.
- Ambas ediciones esperan la apertura de la mano antes de repartir. Un rechazo, una desconexión de la base o una respuesta a partir de 15 segundos impiden repartir. El alta tardía no vuelve a iniciar la mano.
- Una respuesta de validación pertenece al jugador que la envió. La mesa comprueba su identidad al cerrar la ronda y antes y después del débito. La moderación también conserva al titular al esperar la cola. Una sanción sin identidad se rechaza antes de solicitar la cancelación.
- El reembolso de un exceso exige el recibo positivo y la misma segunda apuesta. Los premios del pique y del lateral se verifican antes de publicarse. Si se interrumpe un reparto, la evidencia separa recibos confirmados, inciertos y operaciones sin enviar.
- Una reconexión puede cambiar el identificador de sesión. El premio sigue al titular y el principal sigue en juego si un rival continúa en gracia. En un empate de 1.001 centésimas sin aporte propio, se comprueban premios de 451 y 450 y dos comisiones de 50.

- El temporizador conserva la mano, fase, identidad del jugador y reloj que lo iniciaron. Al recuperar la sesión durante una revelación se conserva el tiempo restante incluso si el jugador ya se retiró. Una prueba hace avanzar el reloj real de Colyseus hasta el milisegundo anterior al vencimiento y luego hasta el vencimiento.
- El motor rechaza confirmaciones sin credenciales de servicio y verifica que los asientos del premio y la comisión sean distintos y sus saldos consecutivos. Las pérdidas no descuentan ganancias históricas.
- En estable, una sesión rechazada por el control de acceso se cierra localmente. Un error de autenticación impide escribir en soporte incluso si llega un usuario residual. Un ajuste requiere el identificador del asiento y el saldo confirmado.
- En las dos ediciones, un error de código MFA vuelve a habilitar el formulario. Una carga o un cierre tardío del reclamo anterior no sustituye el reclamo actual.

- Si la sesión del panel cambia durante una operación, se ocultan los datos anteriores y se exige volver a abrir la vista. Una respuesta antigua no puede sustituir a la nueva. Las operaciones de recuperación exigen que coincidan el identificador y el estado confirmado del recibo. Un recibo de reembolso incompleto deja la operación pendiente.
- La reconexión web exige que la reserva guardada corresponda al usuario actual. Una reserva antigua sin titular requiere volver a elegir mesa. En estable, publicar el motor antes de la web para que `lookup-player` devuelva el `requestId` que comprueba el cliente nuevo. El motor admite clientes anteriores.
- El reintento de una transferencia conserva su referencia al cerrar y abrir el diálogo en la misma sesión de la pestaña. Si se recarga la página tras perder la respuesta, comprobar el historial antes de repetir la operación. La referencia en memoria no sobrevive a la recarga.

### Escenarios y evidencias

El control de [escenarios](../../__tests__/scenarios.mjs) extrae los identificadores de [GAME_SCENARIOS.md](../game/GAME_SCENARIOS.md) y exige por cada uno una prueba concreta aprobada en el informe de Vitest. Si se añade o se retira una regla, actualizar la relación en esa edición. El control encontró una prueba aprobada para cada uno de los 18 identificadores de estable y los 21 de Beta 1. Queda por verificar cada variante y los recorridos completos en navegador. E-014 aparece en el cuerpo del documento. E-018 cambia de significado según la edición. La tabla incluye otras pruebas relacionadas.

| Edición | Escenario | Evidencia automatizada |
|---|---|---|
| Ambas | E-001, E-002, E-005, E-007 · paso, canto, cruzado y recogida | `MesaRoom.test.ts`, `e2e/qa-etapa3-lote13.spec.ts` |
| Ambas | E-003, E-004, E-017 · juego simultáneo y destino del pique | `JuegoValidation.test.ts`, `MesaRoom.test.ts`, `e2e/qa-etapa3-lote14.spec.ts` |
| Ambas | E-006 · siete jugadores | `DeckManager.test.ts`, `e2e/qa-etapa3-lote17.spec.ts` |
| Ambas | E-008 · caída y revisión manual | `CrashRecoveryService.test.ts`, `recovery-e2e.pg.test.ts`, `20260713040000_game_recovery_idempotent_refunds.test.sql` |
| Ambas | E-009 · empate y reparto | `invariants.test.ts`, `ShowdownCommand.test.ts`, lotes 15 y 16 |
| Ambas | E-010, E-011 · moderación, cancelación, banda y rotación | `AdminCommand.test.ts`, `MesaRoom.test.ts`, `SupabaseFinancialFlows.test.ts` |
| Ambas | E-012, E-013 · reemplazo y gracia | `ReemplazoDescartePhase.test.ts`, `ConnectionManagerReconnection.test.ts`, `e2e/gameplay.spec.ts` |
| Ambas | E-014, E-015, E-016 · transferencias, quórum y reapertura | `TransferCommand.test.ts`, `WaitingRoomBroke.test.ts`, `MesaRoom.test.ts`, lote 12 |
| Estable | E-018 · Saldos y confirmación | `MesaRoom.test.ts`, `e2e/qa-etapa3-lote15.spec.ts` y ensayos de movimientos del ledger |
| Beta 1 | E-018, E-019 · cierre, reserva y recarga | `beta-campaign.test.ts`, `MesaRoom.test.ts` y ensayos SQL de campaña y reserva |
| Beta 1 | E-020, E-021 · envío único y límite acumulado | `BetaTransferCommand.test.ts`, `hand-budget.test.ts`, `invariants.test.ts`, recuperación PostgreSQL |

Las pruebas HTTP usan Express en el equipo local, con el montaje de Colyseus y las dependencias externas simuladas. Cubren los rechazos de acceso y la lectura interna de replays, los avisos y el estado del motor. Las de voz de comunidad simulan el transporte de LiveKit, incluyendo la publicación que termina después de soltar el micrófono.

El ensayo principal con restauración pasó 32 archivos en estable y 57 en Beta 1. En estable, dos sesiones concurrentes de PostgreSQL reclaman el mismo bono. Se comprueban el bloqueo, el rechazo del duplicado, un único asiento y el saldo conciliado. Los otros 36 se ejecutan por separado en cada edición. Pasaron los 14 independientes y los 22 de pgTAP (286 aserciones en estable y 257 en Beta). Los contratos históricos se adaptaron a la revisión manual sin reembolso automático, MFA y las restricciones de campaña. El entorno usa usuarios sintéticos y tablas auxiliares de Auth y Storage. En Beta 1 también pasaron los ensayos de Auth, REST, Storage y recuperación administrativa en un clon local, el cierre de altas y las cuotas de SMS de 30 y 0 en clones independientes.

### Evidencia de navegador y cierre

El 23 de diciembre, `pnpm test:e2e:local once` aprobó 12 pruebas multijugador y 60 de navegador en cada edición, todas al primer intento. Los cierres corresponden a estable `8eff51b5` y Beta 1 `dcebfc3d`, antes de corregir el bloqueo por apuestas rechazadas. Los ensayos usan cuentas sintéticas y un clon local. El caso de supervisión comprueba que se han repartido cartas privadas a los jugadores mientras el espectador recibe solo información pública.

El informe de producto vincula 18 identificadores de escenario en estable y 21 en Beta 1 a casos aprobados. Para cerrar un candidato hay que revisar los escenarios y mutaciones de esa edición, conservar la revisión independiente de los cambios críticos y completar tres ejecuciones consecutivas del mismo SHA. Cada ejecución exige el modo `full` con diez vueltas multijugador y la serie de navegador, además de cobertura, propiedades, integraciones y mutaciones. Una prueba sin requisitos, un reintento o una validación incompleta impiden certificarlo.

## Cobertura y Riesgo

- Web: el umbral oficial lo gobierna el proyecto `apps/web`.
- Game server: el umbral oficial lo gobierna `apps/game-server`.
- `MesaRoom` y sus fases son zona critica: cualquier cambio en flujo de juego, reconexion, payout o apuestas debe venir con pruebas especificas.
- El roadmap detallado de cobertura web vive en `docs/testing/WEB_COVERAGE_ROADMAP.md`.
- Frentes flojos actuales de game-server: `MesaRoom.ts` por volumen de reglas, `AdminCommand.ts`, `CrashRecoveryService.ts` y `notification-dispatcher.ts` por ramas de error/dispatch. `RecoveryService.ts` y `ReplayPhaseService.ts` no existen en el árbol actual y no deben usarse como objetivos.
- Bitácora de mediciones y endurecimientos anteriores: `docs/archive/testing/coverage-log-2026.md`.
- Gate operativo actual (fuente: `apps/web/jest.config.*` y `apps/game-server/vitest.config.ts`):
  - Web: `99%` statements, `91%` branches, `98%` functions, `99%` lines. Este control preserva el alcance del checkpoint 155 en statements, functions y lines.
  - Game server: `89%` statements, `80%` branches, `89%` functions, `90%` lines.
- El script raíz conserva `test:handles` como diagnóstico explícito y no debe ejecutarse en cada commit: Jest documenta que `--detectOpenHandles` implica ejecución serial y tiene penalización significativa. `--openHandlesTimeout=5000` queda en las corridas normales.
- La medicion web incorpora `src/proxy.ts` como frontera de CSP, canonicalizacion y sesion; el baseline debe recalcularse despues de cada cambio de superficie medida.
- La gracia oficial de reconexión es de `60s`; los tests de `ConnectionManager.ts` deben cubrir éxito antes del límite y expulsión después del límite.

## Roadmap de Cobertura Web

Para el esfuerzo de mediano y largo plazo sobre `apps/web`, usar como fuente viva:

- `docs/testing/WEB_COVERAGE_ROADMAP.md`

Ese documento define:

- baseline real de coverage;
- objetivo final y metas intermedias;
- frentes de trabajo por dominio;
- checklists por modulo;
- procedimiento de ejecucion y checkpoints.

## Casos Sensibles Que Deben Mantenerse Cubiertos

- MFA admin y recovery codes.
- Auth de jugador con OTP, PIN, dispositivo confiable y passkeys.
- Turnstile en flujos publicos.
- Ledger, depositos, retiros, ajustes y transferencias.
- Reconexion de Colyseus y restauracion de estado.
- Admin blindness y supervision en vivo.
- Broadcast, soporte y replays.
