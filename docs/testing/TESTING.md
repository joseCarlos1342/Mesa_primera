# Pruebas y certificación

## Entorno de desarrollo durante Beta 1

Usar una base local desechable con datos sintéticos. El proyecto en línea está reservado a los jugadores. Un informe de fallo se reproduce sin descargar cuentas, fichas ni grabaciones. No ejecutar volcados remotos para las pruebas habituales.

Con el esquema privado de la estación de desarrollo, aplicar todas las migraciones posteriores a la versión que contiene esa copia. Si se usa otra base de esquema, verificar primero su versión.

```bash
export MESA_SCHEMA="$HOME/.local/share/mesa-primera/esquemas/20261204000000.sql"
export MESA_REMOTE_VERSION=20261204000000
python3 -B supabase/rehearsal/rehearse.py --schema "$MESA_SCHEMA" --after "$MESA_REMOTE_VERSION" --restore-drill
```

El ensayo anterior arranca PostgreSQL aislado. Para pruebas de Auth y Storage utilizar el lanzador Docker solo con el proyecto local libre. Las ramas comparten puertos y nombre de proyecto. Evitar el reinicio del clon de otro trabajo.

## Qué queda por certificar

**Revisión del 28 de diciembre de 2026.** La bitácora local del 13 de diciembre cerró las 41 familias de escenarios con grupos de dos a siete jugadores. El [informe del 25 de diciembre](#medición-de-github-actions-del-25-de-diciembre-de-2026) mide la cobertura por commit. Faltan las [tres ejecuciones completas consecutivas](#evidencia-de-navegador-y-cierre) de cada candidato y las comprobaciones de campo del [piloto](../README.md#beta-1). El cambio comercial de recargas `c06a35fe` es posterior a esa medición.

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

pnpm test:e2e

pnpm --filter web lint
pnpm --filter web exec tsc --noEmit -p tsconfig.json
pnpm --filter game-server exec tsc --noEmit -p tsconfig.json
```

## Ensayo de migraciones

Antes de `supabase db push`, ensayar las migraciones pendientes sobre el esquema
remoto en un PostgreSQL local y desechable (socket privado, sin TCP):

```bash
pnpm exec supabase db dump --linked -f /ruta/fuera/del/repo/schema.sql
pnpm exec supabase db dump --linked --data-only --use-copy -f /ruta/fuera/del/repo/data.sql
python3 supabase/rehearsal/rehearse.py --schema /ruta/schema.sql --restore-drill
python3 supabase/rehearsal/rehearse.py --schema /ruta/schema.sql --data /ruta/data.sql --restore-drill
```

Sin `--data` ejecuta además la suite SQL de recovery, ledger y RPC admin. Con
`--data` carga solo `public` y los `id` de `auth.users`, comprueba que las
migraciones no alteran filas existentes y que un `pg_dump`/`pg_restore` reproduce
el resultado. Los dumps contienen datos personales: guardarlos fuera del
repositorio con permisos `600` y nunca commitearlos. El ensayo no reemplaza
restaurar un backup real con Vault y roles gestionados.

## Suites de base de datos en CI

La programación nocturna de `.github/workflows/db-suites.yml` fija los SHA de `main` y `beta1-demo` y mide ambas ediciones. En cada push de una rama de publicación se usa el SHA del evento. El esquema privado solo se emplea en trabajos de confianza. Su ausencia hace fallar la validación. Las pruebas de cada edición requieren tener los cambios integrados en su propia rama.

Para pgTAP se necesita la imagen de Supabase Postgres 17.12.0.006 identificada por el digest de `supabase/rehearsal/tap.py` en Docker local. El comando local exige la imagen disponible sin descargarla. Exportar `MESA_SCHEMA` y `MESA_REMOTE_VERSION` correspondientes a la misma copia de estructura. La prueba prepara un clúster temporal por socket local y un clon por archivo, sin puertos publicados.

En CI, la preparación de pgTAP comprueba la imagen por digest antes de extraer el esquema. Ante `Data limit exceeded` permite dos descargas adicionales tras 30 y 90 segundos. Los demás errores de descarga interrumpen el trabajo de inmediato. Las pruebas SQL se ejecutan una sola vez.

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

## Permisos de voz con el SDK instalado

Ejecutar `pnpm --filter web exec jest --runInBand --runTestsByPath src/app/api/livekit/__tests__/route.test.ts`. Dos [casos de la ruta de voz](../../apps/web/src/app/api/livekit/__tests__/route.test.ts) firman y verifican la autorización con credenciales aleatorias que solo existen durante la prueba. El permiso dura cinco minutos y corresponde a la sala y al asiento del jugador. Un jugador silenciado puede entrar y tiene deshabilitada la publicación de audio.

Se simulan la sesión, la respuesta del motor y la moderación en Redis. La prueba no usa un micrófono ni conecta con un servidor de audio.

## E2E de Playwright en CI

Para el panel, usar una cuenta sintética con rol asignado y TOTP verificado. Inyectar `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD` y `E2E_ADMIN_TOTP_SECRET` únicamente en el proceso de prueba. No publicar el estado de sesión ni capturas del alta o de los códigos.

- `pnpm run test:e2e e2e/admin-visual.spec.ts` recorre los temas claro y oscuro en 390, 768 y 1440 píxeles. El recorrido completo exige un caso para cada detalle dinámico.
- `pnpm run test:e2e e2e/admin-blindness.spec.ts` se ejecuta solo en local con una mesa de prueba y tres jugadores sintéticos con saldo. Pasar al proceso `E2E_ADMIN_DEAL` como JSON con el nombre de la mesa en `tableName` y tres sesiones en `players`, cada una con `userId` y `accessToken` efímero. No guardar las sesiones en el repositorio ni imprimirlas. La prueba crea su propia sala, conecta al espectador antes del reparto, confirma que los tres jugadores recibieron cartas y comprueba la supervisión hasta pausar y cerrar esa misma sala. La prueba de `MesaRoom` comprueba también el contenido recibido por el cliente y la separación de los eventos de revelación.
- El ensayo SQL incluye `20261215135700_admin_operaciones_estable.test.sql`. La migración de B1 usa la versión `20261215124930` y la de estable usa `20261215135700`. Cada una valida la presencia o ausencia de `public.beta_campaign` antes de cambiar el esquema. Se ensayan por separado con el motor y el panel de su edición. Usar el esquema local ya disponible, la versión correspondiente a ese esquema y `--restore-drill`. El ensayo de recuperación ejecuta por separado la matriz de PostgreSQL y Colyseus.

La migración de órdenes de estable es `20261215155114_admin_room_commands_estable.sql`. Le sigue `20261215165302_admin_recovery_estable.sql`, que reserva al servidor la rotación de códigos tras verificar el TOTP. La migración `20261215231252_admin_recovery_proof_estable.sql` vincula esa verificación al administrador y al contenido del lote. La prueba comprueba que una autorización caducada, alterada o ya consumida no permita cambiar los códigos. Si el esquema de partida es anterior a `20261215135700`, `--restore-drill` también guarda y restaura la copia previa al panel en `admin_previous`, verifica los permisos anteriores y reaplica las cuatro migraciones del panel y la corrección de los bonos. Con `--after 20261215135700` o posterior solo se ensaya la restauración del esquema migrado. La prueba de concurrencia exige un único consumo del permiso y una sola confirmación del resultado.

Para publicar, mantener el acceso cerrado hasta comprobar en conjunto el esquema, la web y el motor de la edición. Conservar los identificadores de las versiones anteriores y la copia verificada. Si falla el corte antes de admitir escrituras, recuperar la copia en un destino aislado y comprobar allí el acceso, los códigos de respaldo, la difusión y las funciones financieras de la edición antes de volver al conjunto anterior. Tras admitir escrituras, cerrar el acceso, conservar los recibos nuevos y conciliar el libro mayor. Reparar hacia adelante o aplicar una migración compensatoria ensayada. Volver solo a la web anterior deja operaciones incompatibles con los nuevos permisos.

Consulta el inventario de la rama con `pnpm test:e2e --list`. Para contar solo las pruebas multijugador, añade `--grep @multiplayer`. En PR se ejecutan 11 casos públicos de portada y acceso al panel, la comunidad con Redis y las seis dimensiones de la mesa. La vista `/play/demo` solo se sirve en desarrollo. El flujo arranca Next en otro puerto y conserva la prueba de producción.

### Navegador con servicios locales

En Linux se necesitan Chromium de Playwright, PostgreSQL cliente, Redis con `redis-cli`, `socat` y `bubblewrap` con espacios de nombres de red habilitados. Usa un checkout limpio sin archivos de entorno y un clon desechable de esta edición iniciado mediante `local_supabase.sh` con `MESA_SB_WORKDIR` explícito. No reutilices una base con datos personales o sesiones de otros ensayos. El proceso comprueba los destinos locales y no inicia, reinicia ni elimina el clon. En Beta 1 habilita solo la campaña local. Los perfiles, mesas, reclamos y asientos de prueba se conservan en el clon hasta que termine el ensayo.

| Comando | Alcance |
|---|---|
| `pnpm test:e2e:local once` | Una vuelta multijugador y los demás casos de navegador. |
| `pnpm test:e2e:local` | Diez vueltas multijugador, seguidas por los demás casos. |
| `pnpm test:e2e:local multiplayer` | Diez vueltas con Redis, motor y navegadores independientes. |
| `pnpm test:e2e:local verify` | Valida los tres últimos ensayos del commit sin arrancar los servicios. |
| `pnpm test:e2e:local browser` | Casos sin la etiqueta multijugador. Si hace falta una repetición para el panel, primero se juega ID-36 en el clon. |

El modo `browser` comprueba si el clon local tiene una repetición asociada a una partida terminada. Si falta, ejecuta [ID-36](../../e2e/qa-etapa3-lote12.spec.ts) con tres jugadores de prueba y vuelve a comprobar el resultado en PostgreSQL. Si la consulta falla o sigue sin haber una repetición, el ensayo se detiene. La preparación tiene un informe propio (`preparar-repeticion.json`) y queda fuera del recuento de navegador. Los modos `once` y `full` ya juegan ID-36 en cada vuelta multijugador.

La [prueba de integridad del panel](../../e2e/admin-integridad.spec.ts) requiere las migraciones de [detección](../../supabase/migrations/20261228213124_game_integrity.sql), [consulta](../../supabase/migrations/20261229011030_admin_alert_feed.sql), [directorio](../../supabase/migrations/20261229051314_admin_shared_device_directory.sql) y [revisión](../../supabase/migrations/20261229055336_collusion_reviews.sql) en el clon desechable. Crea diez manos cerradas con las mismas siete cuentas de prueba. Dos comparten un dispositivo. Ejecuta dos barridos y añade 250 avisos posteriores. Con segundo factor, al buscar la segunda cuenta deben aparecer seis parejas con el contexto de mesa llena y una sola alerta crítica. Comprueba dos páginas sin solapamiento, la apertura del expediente, el enlace de vuelta a la alerta, el recuento en mesas completas y una única resolución auditada con los siete saldos intactos. La agrupación de eventos y la reconexión del canal se prueban con un cliente simulado en Jest.

El ensayo local usa Next en desarrollo con Turbopack. Con Webpack se observó una recarga del lobby después de recibir la respuesta de la mesa. El servidor web se reinicia en cada vuelta. El motor y Redis se conservan para detectar plazas que queden ocupadas. La compilación de producción sigue usando Webpack.

El servidor de ensayo de `e2e/helpers/servidor-local.ts` limita los repartos reproducibles a las mesas QA de los lotes 12 a 17. Cada variante debe resolverse en la primera mano y dejar una marca ligada al identificador de la partida. Las apuestas, el reloj, el descarte, la liquidación y la recuperación los ejecuta el motor. Para ensayar también el barajado normal usa `pnpm test:e2e` sobre los servicios de desarrollo con sus credenciales de prueba. El micrófono es sintético y este ensayo no certifica el transporte de audio de LiveKit.

En el lote 12, el tercero espera en el lobby hasta que los dos primeros comprueban el mínimo de tres. Así, la recompilación del lobby en desarrollo ocurre antes de marcarse listos. Los tres navegadores deben coincidir en los asientos y la cuenta atrás. La primera mano exige que la partida quede cerrada en la base aunque termine sin replay. Tras la salida del tercero, las otras tres manos verifican las acciones de Guerra en el replay. En todos los lotes, las manos con replay deben quedar cerradas con una única grabación en PostgreSQL. Después de «Llevo juego» se espera la confirmación «Continuar» para evitar pulsar «Paso» en el turno anterior. En la mano disputada, ambos navegadores identifican al ganador por el Chivo de oros y el ledger debe acreditar a ese jugador un único premio de 3.000.000 de centavos con una comisión de 75.000.

En el cierre simultáneo, la primera orden puede retirar el botón a los demás jugadores. La prueba retiene las tramas de cierre que produce cada clic hasta que todos los clientes hayan pulsado el botón. Después las envía juntas por los sockets originales. Se exigen una orden y una trama por jugador, la salida de la pantalla de resultados y la conciliación de la mano.

Las pruebas integradas usan `E2E_PG_URL`, `E2E_SUPABASE_SERVICE_ROLE_KEY` y `E2E_INTERNAL_SECRET` del clon. El lanzador entrega las variables solo a los procesos de prueba y obtiene sus claves del estado local de la CLI. `E2E_LOCAL_FIXTURES=player,admin,deal` prepara un usuario de confianza, un administrador con segundo factor y tres sesiones para el reparto. El recorrido visual comprueba los detalles a partir de registros del clon y de una mesa activa. La incidencia vencida queda en revisión manual sin reintegro automático.

Antes de publicar, ejecuta `pnpm test:e2e:local verify` en cada edición con el árbol limpio. Las tres últimas ejecuciones del SHA deben estar completas en modo `full`, en orden y sin solaparse. El verificador vuelve a enumerar las pruebas con Playwright y contrasta los identificadores, el commit, la edición y el resultado de cada intento con los informes de cada vuelta. Un ensayo interrumpido, parcial o con informes de otra ejecución corta la serie. El control acredita la parte de navegador. La cobertura, SQL, recuperación y mutaciones requieren sus propios informes para el mismo SHA.

Cada ejecución escribe en `coverage/e2e/<commit>/<ejecución>/` los nombres, resultados e intentos de los casos. Solo `cierre.json` acredita la finalización del modo seleccionado. Una omisión, un reintento o la caída de un servicio invalida la ejecución. La CI nocturna usa los SHA fijados al inicio para ambas ediciones y mantiene la copia privada del esquema fuera de los PR. Las sesiones, capturas y respuestas del servidor no se publican.

### Registro y recuperación del jugador

Con la web local en marcha, `pnpm test:e2e e2e/player-login.spec.ts --grep "Clave del jugador en móvil"` ejecuta cuatro pruebas a 360 × 800 píxeles. La del SMS comprueba que se puede salir con Tab y volver con Mayús + Tab sin perder los dígitos. Adelanta 61 segundos el reloj del navegador y simula un fallo de red al reenviar. Las de creación y recuperación recorren las dos filas vacías sin provocar avisos. Cuando las claves difieren y se pulsa guardar, verifican el foco en la primera cifra distinta de la confirmación. Después corrigen esa cifra sin desplazar las demás. También corrigen la primera fila con la clave oculta. El aviso se actualiza sin enviar el formulario. La de acceso interrumpe la consulta del celular, muestra la clave y cambia de número. La clave anterior se borra y la siguiente se escribe oculta.

Si el proveedor de SMS rechaza un código vencido o incorrecto, el aviso se asocia al campo y desaparece al editarlo. Si falla el servicio, se invita a volver a intentar la verificación sin mostrar el mensaje interno del proveedor.

El [ensayo del formulario de verificación](../../apps/web/src/app/%28auth%29/register/player/verify/__tests__/page.test.tsx) simula el regreso desde la aplicación de mensajes. El contador descuenta el tiempo transcurrido, incluso si el navegador suspendió los temporizadores. Mientras se reenvía el SMS, la verificación queda en pausa. Si falla el reenvío se conserva el código escrito.

Prueba dirigida del 28 de diciembre de 2026 en un clon aislado con cuentas ficticias, Chromium, Auth, PostgreSQL y Redis. Se usaron códigos de prueba de Auth. La entrega de SMS por el operador queda fuera del ensayo.

1. Pegar un celular colombiano con `+57`, corregir los datos y verificar que el formulario conserva los demás campos.
2. Probar un código incompleto y otro equivocado. El aviso del código desaparece al editarlo. Si falla el reenvío, se conservan los dígitos y la advertencia. Al confirmar un nuevo envío se retira el error de verificación anterior, se vacían las seis casillas y el foco vuelve a la primera. Si vuelve a fallar la verificación, se muestra el nuevo aviso aunque el texto se repita.
3. Elegir una clave con cero inicial. Cambiar la tercera cifra al repetirla y pulsar **Guardar**. El foco debe ir a la tercera casilla de la confirmación sin enviar la clave. Mostrar cada fila por separado, borrar la cifra distinta y corregirla. Las demás cifras conservan su posición y el aviso de diferencia da paso a «Las claves coinciden» antes de guardar. Las filas se ocultan al enviar o dejar la pestaña.
4. Salir desde el perfil e ingresar de nuevo en el mismo navegador. Verificar otro dispositivo y recuperar la clave. El recorrido requiere tres SMS de prueba en total, uno por alta, otro por cambio de dispositivo y otro por recuperación. El primer navegador pierde la sesión y la clave anterior deja de servir.

En estable se comprobó el paso opcional de huella en un navegador sin sensor y con un autenticador virtual de WebAuthn. El primero no conserva ese paso en el historial. Con el segundo se puede activar la credencial, volver a entrar sin SMS adicional y seguir usando la clave. También se repitió el acceso con una credencial sintética en el formato anterior (texto base64 almacenado en la columna binaria). El recorrido comercial terminó sin abonos de demostración. La prueba no usa biometría física.

El 28 de diciembre también se verificó el acceso con una cuenta de solo celular y otra con correo confirmado. Ambas entraron con el formato binario y con el anterior, y conservaron la clave original. El correo confirmado se mantuvo intacto. Las [pruebas de las acciones](../../apps/web/src/app/%28auth%29/__tests__/passkey-actions.test.ts) comprueban que la solicitud es de un solo uso y pertenece a la cuenta que la inició.

Las pruebas de componente se ejecutan desde la raíz con `pnpm --filter web exec jest --runInBand 'register/player|login/player|recovery/|components/auth|otp-and-pin-actions|passkey-actions'`. El recorrido integrado es una comprobación local adicional y no se suma a la certificación de navegador por commit.

## Supabase local con el esquema real

Las migraciones antiguas no reconstruyen el esquema desde cero (por ejemplo, `20260402000000` usa `wallets.balance_cents`, que ninguna migración crea). Para tener Auth, REST y Storage locales con el esquema de producción:

```bash
# Con MESA_SCHEMA y MESA_REMOTE_VERSION del ensayo local ya exportadas.
export MESA_SB_WORKDIR="$HOME/.cache/mesa-supabase-$(git branch --show-current)"
bash supabase/rehearsal/local_supabase.sh          # arranca (o resetea) en 127.0.0.1:54321-54324
bash supabase/rehearsal/local_supabase.sh stop
```

El script arma un proyecto aparte en `MESA_SB_WORKDIR` (por defecto `~/.cache/mesa-supabase-local`) con el dump como migración base y solo las migraciones posteriores a `supabase/rehearsal/remote-version`. No toca `supabase/migrations` ni el remoto. Actualizar la versión y la copia de estructura juntas solo durante un mantenimiento autorizado.

## Rendimiento del panel de administración

En el ensayo comercial del 29 de diciembre de 2026 (UTC), `ada3f015` completó diez vueltas de doce pruebas multijugador. La fase de navegador se interrumpió después de 32 casos aprobados, un fallo al abrir Mesas y 27 casos sin ejecutar. El servidor respondió en 941 ms. Al reproducir el fallo en el mismo clon, Chromium tenía 80.893 elementos del DOM en Usuarios. Desde que terminó el clic hasta el cambio de URL transcurrieron 31.229 ms en oscuro y más de 45 s en claro.

Con los cambios locales del directorio y de Mesas, en otro clon con 1.136 perfiles sintéticos y 330 mesas antes de abrir el panel, el mismo intervalo fue de 540 ms en oscuro y 274 ms en claro. Se midieron 3.908 elementos del DOM en Usuarios y 2.230 en Mesas. La segunda comprobación también cubrió los enlaces de paginación en móvil, el regreso desde una página vacía y el foco del buscador. La [prueba del panel](../../e2e/admin-states.spec.ts) pasó después en los dos temas con el límite habitual de diez segundos.

Son mediciones locales dirigidas en Chromium y Next en desarrollo. La matriz inicial quedó fallida. Para certificar otro commit se requieren sus propias tres ejecuciones completas y consecutivas.

## Pantalla activa durante la partida

En las diez vueltas multijugador del 29 de diciembre de 2026 (UTC) sobre `ada3f015`, Chromium registró 900 avisos de `Wake Lock error`. Con varias pestañas abiertas el navegador puede rechazar la petición de mantener la pantalla activa.

La [prueba de visibilidad](../../apps/web/src/hooks/__tests__/useWakeLock.test.tsx) comprueba que una pestaña oculta no pida el bloqueo, que al volver haya una sola petición y que una respuesta tardía libere el recurso anterior. La denegación opcional se tolera y los errores inesperados se siguen registrando. Pasaron los once casos de Jest del cambio local.

## E2E de recuperación tras una caída

Ensayo con saldos sintéticos, PostgreSQL local, Colyseus y hasta siete jugadores por WebSocket.

El caso de mesa llena en `GUERRA_JUEGO` desconecta al primer titular mientras regresan los otros seis. El primero vuelve por identidad sin el token original. Se verifica que cada jugador reciba sus propias cartas, se conserven las 28 cartas y el orden de los asientos y se confirme una sola reanudación. La primera apuesta de 20.000 centavos aumenta el pozo de 700.000 a 720.000, deja un solo débito adicional y pasa el turno al segundo jugador.

```bash
python3 supabase/rehearsal/recovery_e2e.py --schema /ruta/schema.sql [--after 20261107180947]
```

Usa el mismo dump de esquema que `rehearse.py` (fuera del repositorio) y aplica
encima las migraciones posteriores a `--after`. Hace falta el dump porque el
historial de migraciones no se reproduce desde una base vacía: por ejemplo,
`20260330000001_replay_mesa_grouping.sql` falla con `subquery uses ungrouped
column`, otras usan columnas que solo existen en el remoto
(`wallets.balance_cents`) y `20260410033335_fix_ledger_ordering_and_reconcile.sql`
falla con un ledger vacío (`setval` a 0).

El script arranca PostgreSQL por socket privado y ejecuta
`apps/game-server/src/rooms/__tests__/recovery-e2e.pg.test.ts` con
`RECOVERY_E2E=1`. Sin esa variable la prueba se omite, así que
`vitest run` y la cobertura normales no necesitan PostgreSQL.

El lanzador enciende `MESA_AUTOMATIC_RECOVERY` únicamente en el proceso de ensayo. Los casos E-008 generan capturas del motor sobre apuestas insertadas por las RPC reales. Comprueban el arranque desde las ocho fases, la privacidad de las cartas, el orden de reingreso, el paso en descarte, la carta del fondo, el turno sin reloj, la pérdida de un acuse, una segunda caída, el rechazo al servidor anterior y un único premio final.

El ensayo con un jugador ausente adelanta el vencimiento en el clon y verifica las devoluciones por cuenta. También comprueba la revisión manual con la función desactivada y cuando cambia la secuencia del ledger sin variar el saldo. `rehearse.py` ejecuta `20261228185048_automatic_game_recovery.test.sql`, que inyecta un fallo en el segundo recibo y verifica la reversión completa y el reintento. La [prueba concurrente](../../supabase/tests/20261228185048_automatic_game_recovery_races.test.sql) bloquea una billetera y lanza dos vencimientos desde sesiones PostgreSQL independientes. Las dos deben confirmar el mismo cierre con una única devolución por participante.

Se conserva la prueba privada anterior de `RecoveredDiscardRoom` y la revisión manual para una copia antigua sin sello. En el ensayo se sustituyen Auth, Redis y el transporte de PostgREST. Las RPC se ejecutan por `psql`. La suite simula las caídas con instancias de servicio, cierre de salas y vencimiento de permisos en el mismo proceso Node.

**Comprobaciones locales adicionales del 28 de diciembre de 2026.** Se usó un clon aislado de la edición comercial con GoTrue, PostgREST, Redis y Colyseus. Estas comprobaciones se realizaron fuera de la suite automatizada, con usuarios y saldos sintéticos. Se mantuvieron separados los datos de la beta. La voz, las estadísticas y el guardado de repeticiones quedaron fuera del ensayo.

- Con tres jugadores en `GUERRA_JUEGO`, se interrumpió el proceso con `SIGKILL` tras confirmar una apuesta por WebSocket. Otro proceso esperó el vencimiento real del permiso. Recuperó el pozo de 320.000 centavos, el turno del segundo jugador, las cartas privadas y los cuatro débitos. Los dos rivales igualaron y se pagó un solo premio. La consulta de sala dejó de devolver un destino tras el cierre.
- En otra partida volvieron dos de tres jugadores. La mesa bloqueó sus apuestas durante los 120 segundos completos. Los tres recuperaron sus aportes de 100.000, 80.000 y 30.000 centavos. Repetir el vencimiento mantuvo tres recibos y los mismos saldos.

### Caída y reinicio con tres o siete jugadores en Chromium

El [recorrido de navegador](../../e2e/caida-servidor.e008.ts) requiere el clon desechable comercial del ensayo de Playwright, `MESA_SB_WORKDIR` y un árbol limpio. Cada comando inicia su propio motor con recuperación activa y envía la señal únicamente a su grupo de procesos.

```bash
pnpm test:e2e:local recovery
pnpm test:e2e:local recovery-seven
pnpm test:e2e:local restart
pnpm test:e2e:local refund
```

- `recovery` mata el proceso con `SIGKILL` después de confirmar en PostgreSQL un pique de 5.000 COP, su único débito y la captura con evidencia financiera.
- `recovery-seven` hace el mismo corte con siete jugadores que entran con 50.000 COP cada uno. Retiene la navegación del séptimo hasta que los otros seis vean la cuenta regresiva. Corta solo el WebSocket de quien pagó el pique y verifica el retorno por token. Después cierra esa pestaña y abre el enlace original en otra con la misma cuenta y 45.000 COP. El jugador debe recuperar su plaza por identidad. Ambos regresos deben conservar el plazo, el saldo y el débito inicial. Al volver los siete se comparan las manos y el turno con el estado previo a la caída.
- `restart` envía `SIGTERM` en el mismo punto y exige que el motor confirme la salida con código cero tras cerrar las salas.
- `refund` provoca la misma caída que `recovery` y cierra la pestaña de uno de los jugadores que todavía no ha apostado. Los otros dos esperan los 120 segundos reales. Se exige un único reembolso, los tres saldos iniciales, la pantalla de cancelación en ambas sesiones y el importe solo en la del titular del abono. El jugador que pagó comprueba el reembolso en su historial. El ausente vuelve a abrir el enlace original y debe ver el cierre sin reservar otro asiento.

El motor queda fuera de servicio seis segundos antes de iniciar el reemplazo. En `recovery` y `restart`, tres sesiones independientes deben recuperar la misma partida sin intervención del jugador. Se comparan las cartas privadas, el turno, el ledger y los saldos anteriores al corte. El recorrido termina la mano y verifica el reparto, la repetición y la conciliación del premio, la devolución y la comisión.

En `recovery-seven`, todos igualan el pique de 5.000 COP y el jugador que abre la apuesta de cuatro cartas queda sin rival. Se comprueban las 28 cartas, el regreso de siete jugadores a la sala de espera y los once asientos contables. Se esperan siete débitos de pique, una apuesta principal, la devolución de esa apuesta, un premio de 35.000 COP y una comisión de 1.500 COP. Este cierre sin disputa no genera repetición.

Los informes de estos cuatro modos se guardan en `coverage/e008/<commit>/<ejecución>/`, separados de las tres matrices de `verify`. Las comprobaciones dirigidas durante el desarrollo se hicieron en un clon aislado con datos sintéticos. La certificación exige repetirlas sobre el commit candidato. Los despliegues programados siguen requiriendo mesas vacías.

El 28 de diciembre de 2026 se ejecutaron los tres casos de mesa de tres jugadores sobre `ada3f015` con los cambios locales de integridad y recibos. Tras detectar el incidente, el motor registró la reanudación en 1,785 s con `SIGKILL` y en 1,154 s con `SIGTERM`. Esos intervalos empiezan cuando el reemplazo detecta la caída y excluyen el tiempo sin servicio. Con un ausente, el cierre se confirmó a los 120,006 s. Se conciliaron las nueve cuentas, dos premios, dos comisiones, dos repeticiones y un único recibo de recuperación. No quedaron asientos reservados, diferencias de saldo ni referencias duplicadas por jugador.

El 29 de diciembre de 2026 (UTC), sobre la misma base con cambios locales, pasaron diez ejecuciones consecutivas con siete jugadores, 100.000 COP por cuenta y reconexión por token durante la espera. Cada ejecución tuvo un solo intento y conservó los 120 segundos del incidente. Desde la detección hasta la reanudación se midieron entre 8,185 y 11,729 s, con mediana de 8,624 s. El intervalo incluye la espera provocada del séptimo jugador. El ensayo preliminar se excluyó de estas diez mediciones.

En una ejecución adicional con el mínimo de entrada se comprobaron ambos regresos. La cuenta ganadora terminó con 78.500 COP y las otras seis con 45.000 COP cada una. En las doce partidas de siete jugadores, incluido el ensayo preliminar, se conciliaron 84 cuentas y 216 movimientos. Las 12 manos cerraron con 11 movimientos cada una. Los 84 movimientos restantes correspondían a los saldos de prueba. No quedaron reservas, referencias duplicadas por cuenta ni diferencias entre las billeteras y el ledger.

Para que la web muestre el resultado, se requiere la [migración del recibo](../../supabase/migrations/20261229035800_player_recovery_receipt.sql). La [prueba SQL](../../supabase/tests/20261229035800_player_recovery_receipt.test.sql) valida la consulta con el rol de jugador, sin abrir las tablas de recuperación. Un administrador, una cuenta ajena y una sala desconocida no reciben datos. Un vínculo incorrecto al ledger no acredita una devolución.

Con `--benchmark`, `rehearse.py` añade 25.000 incidentes de otras cuentas al clon del recibo. Descarta una lectura inicial y mide 30 consultas por identificador. El 28 de diciembre de 2026 la mediana local fue de 0,026 ms tanto para la sala original como para su reemplazo. Los percentiles 95 fueron de 0,063 y 0,031 ms, respectivamente. Estas cifras miden la función en PostgreSQL con caché caliente, sin incluir transporte, autenticación ni navegador.

La activación y la comprobación del servicio desplegado siguen sujetas al [procedimiento comercial](../deployment/README.md#validación-comercial).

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

### Medición de GitHub Actions del 25 de diciembre de 2026

Los informes de [estable](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/51801658767) y [Beta 1](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/51826475278) corresponden a los commits fusionados. El número de ramas puede variar entre versiones de V8. Se comprueba que el total cubierto coincida con el medido en cada ejecución.

| Edición y commit | Aplicación | Archivos | Sentencias | Ramas | Funciones | Líneas | Ramas sin cubrir |
|---|---|---:|---:|---:|---:|---:|---:|
| Estable `1a319e1c` | Web | 348 | 100 % | 100 % | 100 % | 100 % | 0 |
| Estable `1a319e1c` | Motor | 70 | 100 % | 100 % | 100 % | 100 % | 0 |
| Beta 1 `50fa1664` | Web | 362 | 100 % | 100 % | 100 % | 100 % | 0 |
| Beta 1 `50fa1664` | Motor | 84 | 100 % | 100 % | 100 % | 100 % | 0 |

La web cubre las 10.951 ramas de estable y las 11.705 de Beta 1. El motor cubre las 7.260 y las 8.197 ramas respectivas antes y después de combinar los resultados de recuperación. Las tres secciones de `__tests__/limits.json` exigen cero pendientes en las cuatro métricas. El control compara el inventario de Git con el informe. La interfaz `IGamePhase.ts` permanece en el inventario sin sentencias ejecutables. La huella de su contenido en `typesOnly` exige revisarla si cambia. La certificación de un candidato exige además repetir las integraciones, los escenarios y las mutaciones para ese mismo commit.

| `MesaRoom.ts` en la medición local del mismo código | Sentencias cubiertas | Ramas cubiertas | Funciones cubiertas | Líneas cubiertas |
|---|---:|---:|---:|---:|
| Estable | 2.974 / 2.974 | 2.414 / 2.414 | 502 / 502 | 2.492 / 2.492 |
| Beta 1 | 3.042 / 3.042 | 2.538 / 2.538 | 513 / 513 | 2.539 / 2.539 |

La comprobación del layout distingue la hidratación normal de la reconstrucción del documento tras una respuesta 404. En Beta 1 se verificaron las 28 rutas del panel en dos temas y tres tamaños, incluidas las dos rutas retiradas. Este recorrido aislado no certifica la matriz completa.

En ambas ediciones, `MesaRoom.ts`, `ConnectionManager.ts`, `WaitingRoom.ts`, `SupabaseService.ts`, `CrashRecoveryService.ts`, `RecoveryCoordination.ts`, `RecoverySnapshot.ts`, `admin-issues.ts` y `auth-actions.ts` llegan al **100 % de las cuatro métricas**. La lista `complete` de `__tests__/limits.json` protege cada ruta por separado. El control falla si desaparece un archivo, queda sin sentencias medidas o pierde cobertura, aunque el total global mejore. La recuperación financiera automática sigue bloqueada si falta evidencia durable.

Se ejecutaron diez veces sin reintentos los casos de reconexión y espera de saldo (146 por ejecución en estable y 175 en Beta 1). Los casos cubren el cambio de transporte, la sustitución de una reserva y la respuesta tardía de una recarga o un cobro. La prueba del acreedor comprueba los dos órdenes de llegada del saldo y el recibo. En Beta 1 el flujo de recarga en sala se prueba como auxiliar compartido. El mensaje público sigue remitiendo a la billetera.

En estable se comprobó el cierre anticipado aunque todos abandonen la mesa antes de terminar la animación. Si coincide con un cierre administrativo, se exige una sola confirmación por partida. Si la base rechaza el cierre, se conserva la referencia para volver a intentarlo sin repetir el pago.

La recuperación comprueba que la Mano y el turno siguen al titular aunque cambie la sesión. Incluye el regreso de dos clientes Colyseus y la interrupción de la reserva antes de reanudar.

Las pruebas de liquidación provocan fallos de transporte después del recibo. Verifican el cargo y el abono completos, la limpieza del bote y un único reinicio. Si cambia el titular, el saldo disponible deja de cubrir el cargo o cambia el bote, se conserva la referencia para conciliación y se bloquea la mesa sin aplicar fichas.

Se aprobaron 3.610 y 3.830 pruebas de web y 3.097 y 3.520 de motor, respectivamente. Las 1.873 y 1.874 pruebas separadas de recuperación pasaron con PostgreSQL. Los informes de producto conservan la medición reproducible sin esquema privado. La medición adicional compara los nombres de todos los casos y une los contadores de las dos suites de motor. El bloque `postgres` de `__tests__/limits.json` impide que aumente la cantidad pendiente en cualquier métrica combinada.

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

### Comprobación local del 29 de diciembre de 2026 (UTC)

El ensayo reunió los cambios locales de registro, integridad y notificaciones sobre la base comercial `ada3f015`. Los informes indican `dirty: true`. El SHA identifica la base. Para certificar el resultado hay que repetir la verificación sobre el commit definitivo con el árbol limpio.

| Comprobación | Resultado |
|---|---|
| Web con Jest | 3.824 pruebas, 358 archivos de producto |
| Motor con Vitest | 3.240 pruebas, 71 archivos de producto |
| Recuperación en PostgreSQL | 1.889 pruebas ejecutadas por separado con PostgreSQL local |
| Restauración y contratos SQL | 43 en el ensayo, 14 independientes y 22 con pgTAP (286 aserciones) |
| Mutaciones dirigidas antes del cotejo de recargas y retiros | 155 de 155 detectadas |
| Stryker antes del mismo cambio | 57 detectadas y una equivalente justificada en `combinations.ts` |

El ensayo usó la estructura local `20261204000000`, las migraciones posteriores y datos sintéticos. `pnpm test:integration` comprobó la restauración antes de la matriz de recuperación. `pnpm test:coverage:postgres` contrasta los nombres de cada caso y los archivos instrumentados. Es la misma matriz, se cuenta una sola vez.

La [prueba de sala de espera](../../apps/web/src/components/game/__tests__/WaitingRoom.test.tsx) reproduce la llegada de la sala antes del asiento, una desconexión y un jugador en espera. Verifica que «Estoy listo» y las acciones de pique aparezcan al confirmar el asiento, que el recuento excluya a quienes siguen esperando y que una pulsación envíe una sola confirmación.

Después de ajustar la sincronización se repitieron el motor y la recuperación. La web conservó los mismos archivos y pruebas de la ejecución completa tras el cotejo de recargas y retiros. El total fue de 8.953 pruebas aprobadas entre Jest, Vitest y PostgreSQL. El control estricto sobre los informes de la web y el motor no encontró líneas, ramas, sentencias ni funciones sin cubrir. Las pruebas de propiedades se ejecutaron con `PROPERTY_RUNS=1000`.

En un intento de ID-28 con otras pruebas simultáneas, dos casos de `GUERRA_LATERAL` superaron el límite de 15 s del ensayo. Ambos correspondían a la tercera posición en una mesa de cinco, uno por salida voluntaria y otro por vencimiento de la gracia. Al separar el piloto táctil se completaron los 1.889 casos de PostgreSQL con los mismos límites. La gracia de reconexión del jugador sigue siendo de 60 s.

En la primera prueba dirigida de [ID-40](../../e2e/qa-etapa3-lote16.spec.ts) hubo una reconexión en la sala de espera y otra durante el reparto. La cuenta regresiva empezó una sola vez. El cierre dejó una grabación y el estado `finished`, pero faltaba `finished_at` y la métrica diaria del panel omitía la partida. La prueba no identifica la causa del fallo intermitente anterior al marcar «Estoy listo».

La [migración de cierre](../../supabase/migrations/20261229084732_commercial_game_finished_at.sql) registra la fecha en las nuevas finalizaciones. La [prueba SQL](../../supabase/tests/20261229084732_commercial_game_finished_at.test.sql) verifica el contador del panel, la inserción de respaldo, la fecha explícita y el reintento sobre una fila histórica. Las pruebas antitrampas fijan la hora del cierre para diferenciar un envío al cumplirse una hora de otro un segundo después.

El [control de la mano](../../e2e/helpers/qa-etapa3.ts) ahora exige una fecha de cierre. La segunda prueba de seis jugadores pasó en un intento de 160,73 s. Hubo una grabación, 18 apuestas, dos premios y ninguna referencia duplicada por usuario. El contador diario incluyó la nueva partida y la anterior conservó su fecha vacía.

En una comprobación posterior del mismo día se volvieron a combinar las ramas locales. Pasaron 3.830 pruebas web en 267 suites y las 17 pruebas del lanzador de navegador. Jest incluyó el control de visibilidad de la pantalla y la verificación local de los permisos de voz. La ejecución posterior de `pnpm test:coverage:strict` confirmó 3.830 pruebas web y 3.240 del motor con las cuatro métricas al 100 % sobre 358 y 71 archivos de producto, respectivamente. El informe separa las 1.889 pruebas de recuperación con PostgreSQL. Los 43 archivos SQL y el ensayo de restauración pasaron después de excluir de la detección las manos que siguen en revisión por caída. Los resultados se obtuvieron con cambios locales.

Con la [validación del recibo de cada premio](../../supabase/migrations/20261229123038_validar_recibo_premio.sql), el 29 de diciembre de 2026 se ejecutó `pnpm test:integration` en la copia local de `ada3f015` con los cambios en desarrollo. Pasaron 3.240 pruebas del motor y, en la ejecución de integración, 1.891 casos con PostgreSQL, 47 archivos SQL del ensayo con restauración, 14 independientes y 22 de pgTAP con 286 aserciones. Los dos casos nuevos de ID-27 se probaron también sobre `c06a35fe` con solo la corrección de premios, junto con 36 archivos de pruebas SQL. El motor retuvo el pozo y emitió una sola alerta por liquidación ante una comisión ausente o un segundo titular de la misma referencia.

En la edición comercial, [la prueba con dos conexiones](../../supabase/tests/20261229125133_compatibilidad_premio_comercial_races.test.sql) verificó que, al repetir la misma operación desde la versión anterior, se devuelve el recibo original sin abonar de nuevo el premio. Cuando el cierre de la partida se confirmó primero, la solicitud pendiente terminó sin mover el saldo. Al enfrentar el pago de toda la partida con un pago por ganador, solo se aplicó la primera solicitud en ambos órdenes, incluso con destinatarios distintos. La [prueba de compatibilidad](../../supabase/tests/20261229125133_compatibilidad_premio_comercial.test.sql) verificó también un abono neto histórico y el reparto entre dos ganadores.

Se repitió el [ensayo comercial de carga](../admin/seguimiento-rendimiento-summary-replays.md) después de corregir los reintentos. Se conciliaron los 231.000 asientos de 25.000 manos de siete jugadores, 4.000 solicitudes de recarga y retiro y 1.000 transferencias. Los 50 reintentos de premio y los 1.000 de transferencia dejaron intactos los saldos. El resumen de repeticiones tuvo un percentil 95 de 141,887 ms en PostgreSQL local. Las cinco conciliaciones tardaron entre 922 y 1.001 ms. Los seis análisis de integridad tardaron entre 470 y 586 ms y produjeron en conjunto 2.000 avisos únicos, 1.000 de ellos críticos. Estos tiempos excluyen la red y el navegador.

### Propiedades y mutaciones

Las dos ediciones usan `fast-check` 4.11.1 y StrykerJS 10.2.0 con Node 24. Se comprobó la carga de los generadores tanto en Jest 30 como en Vitest 5. La semilla predeterminada es `20261222`. Cada propiedad ejecuta 100 ejemplos en los PR y 1.000 por la noche. Conservar la semilla, la ruta de reducción y el contraejemplo mínimo junto con el nombre del caso. Repetir **solo** la propiedad que falló, porque otra propiedad puede interpretar la ruta de forma diferente.

```sh
PROPERTY_SEED="$SEMILLA" PROPERTY_PATH="$RUTA" pnpm --filter game-server exec vitest run invariants.test.ts -t "$NOMBRE"
PROPERTY_SEED="$SEMILLA" PROPERTY_PATH="$RUTA" pnpm --filter web exec jest replay-properties.test.ts -t "$NOMBRE" --runInBand
```

Las pruebas detectaron 148 mutaciones dirigidas en estable y 146 en Beta 1, incluidas las que alteran el cobro parcial, la sustitución del titular y la lectura de saldo durante el cobro. Incluyen el residuo del reparto, las cartas de un espectador, la reconexión a los 59 segundos, la identidad del transporte y la operación financiera. En `MesaRoom` las pruebas detectaron un vencimiento obsoleto, la pérdida del reloj tras recuperar una sesión, la aceptación de una respuesta sin acuse, la omisión del recibo obligatorio y un segundo pago simultáneo. También detectaron cambios de titular, cargos sin saldo, turnos a jugadores en espera, pérdida de prioridad de la Mano y revelaciones sin avance al volver durante la gracia. Los nuevos casos detectan una sanción sin titular, una apuesta fraccionaria superior al saldo, la sustitución del autor de una respuesta y la entrega del principal durante la gracia de otro rival. Beta comprueba el cupo de nuevo al confirmar el pago. El servicio financiero rechazó asientos duplicados, saldos que no enlazan y saldos finales incoherentes. Beta también rechazó una centésima adicional.

Stryker detectó 35 mutaciones de lectura y privacidad de replays por edición, 22 del reparto y 31 adicionales del presupuesto de mano en Beta. En ambas ediciones sobrevivió una mutación equivalente en `splitAmount`. Si se suprime el retorno anticipado para cero destinatarios, el `map` vacío sigue devolviendo una lista vacía. La división y el resto no se utilizan. El control exige la misma función, posición, operador y sustitución. Cualquier otro superviviente, espera agotada, ausencia de cobertura o fallo del ejecutor invalida el resultado. Las reglas del resto de los dominios aún requieren campañas más amplias. El generador de Babel falló al instrumentar `MesaRoom.ts` y `PotManager.ts`. Para esos archivos se introducen cambios dirigidos en una copia temporal y se exige que falle la aserción prevista. A `MesaRoom.ts` le corresponden 52 en estable y 50 en Beta 1.

El 28 de diciembre, `pnpm test:mutation` detectó las 155 mutaciones dirigidas de la rama comercial de integridad. Los controles pasaron antes de alterar la copia temporal. Las cinco pruebas nuevas de E-008 detectaron el cierre de colas antes que las salas, la pérdida de asientos, la salida sin esperar la captura, el cambio de un aporte y la omisión del cierre en la base.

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

- Al reiniciar, el cierre de las conexiones podía sustituir la captura de tres jugadores por otra con uno solo y sin turno. El motor conserva la captura pendiente de escritura y espera su resultado. En un abandono con devolución, confirma también el cierre para que la partida devuelta deje de figurar entre las recuperables.

### Ensayos de dinero e integridad en la edición comercial

El 29 de diciembre de 2026 (UTC), el primer ensayo en un clon vacío se detuvo en el panel. Había doce partidas terminadas y ninguna repetición. Tras añadir la preparación de ID-36, un nuevo clon sobre `ada3f015` con los cambios locales de integridad, registro y notificaciones completó los 71 casos de navegador en un intento por caso. ID-36 quedó registrado por separado. La vista de detalle de una repetición respondió en móvil, tableta y escritorio con los dos temas.

Al cierre se conciliaron 94 movimientos de 39 billeteras con los saldos inicial y final de cada asiento. Las seis transferencias tuvieron un débito y un crédito del mismo importe. Las dos recargas de prueba, en espera y durante el pique, se correspondieron con sus aprobaciones y abonos. No quedaron diferencias de saldo, referencias repetidas por cuenta ni plazas ocupadas. El incidente creado por la prueba del panel quedó en revisión manual, como se esperaba.

La preparación y el recorrido de navegador finalizaron sin avisos de `Wake Lock error`. La ruta de voz devolvió HTTP 500 en el clon sin credenciales de LiveKit. Los casos anteriores acreditan la interfaz y los movimientos en el clon. La certificación por commit y la prueba de audio en vivo se realizan por separado.

En la rama de integridad del 28 de diciembre pasaron en local 3.675 pruebas web, 3.187 del motor y 1.889 de recuperación con PostgreSQL. El informe combinado comprobó que los 1.889 casos separados correspondían exactamente a los que se omiten sin base de datos. La cobertura de producto incluyó los archivos nuevos y alcanzó el 100 % en las cuatro métricas. La prueba de alertas con siete cuentas, los cuatro recorridos de transferencias y los dos [reinicios con tres jugadores](#caída-y-reinicio-con-tres-o-siete-jugadores-en-chromium) se ejecutaron por separado en clones aislados. La certificación por commit requiere repetir la matriz completa sobre la versión que se vaya a publicar.

Con el clon local del esquema comercial, `pnpm test:e2e:local browser` incluye los siguientes recorridos. Usar cuentas sintéticas y un árbol limpio. Estos casos no sustituyen las diez vueltas multijugador de la matriz completa.

- [Aprobación de recargas](../../e2e/admin-recargas.spec.ts). Un administrador con segundo factor aprueba dos solicitudes de $20.000. La primera se envía desde la sala de espera. La segunda espera a que el jugador reciba dos cartas de pique. Antes de cada aprobación se verifica que el comprobante no haya generado crédito. Después se cotejan el titular, el importe, el revisor y la referencia del asiento con la solicitud y la decisión auditada. Se exige un solo abono por solicitud y que el jugador vea el saldo sin recargar la página. El cierre temprano sin repetición se prueba por separado en el lote 12.
- [Identidad de la mesa](../../apps/game-server/src/services/__tests__/SupabaseBoundary.test.ts). El motor busca un único nombre activo antes de repartir y conserva la mesa asignada al cerrar la mano, incluso si cambia de nombre. Si el nombre está desactivado o hay varias coincidencias activas, la mano no empieza. Para mesas abiertas desde la sala que no figuran en el catálogo, la migración comercial añade `reserve_temporary_game_table`. La [prueba SQL](../../supabase/tests/20261228213124_game_integrity.test.sql) comprueba que dos motores reciban el mismo identificador privado sin publicar otra mesa ni reactivar una deshabilitada. Aplicar la migración antes de actualizar el motor.
- [Transferencias entre dos cuentas](../../e2e/transferencias.spec.ts). El interruptor general permanece apagado. Cada prueba añade y retira solo sus dos cuentas. Comprueba el saldo de la mesa, la billetera abierta y los pares de asientos. Dos variantes cubren Realtime y la desconexión del canal de la billetera. Una tercera repite diez veces la misma orden sin entregar el recibo al navegador, agota el cupo y comprueba que el reintento devuelve un único par de asientos. La cuarta recarga la página con saldo cero y recupera el recibo por consulta. En ambas simulaciones de corte debe poder abrirse un formulario vacío después de cerrar el resultado. El recorrido de recargas de saldo se verifica por separado.
- [Cuota de consultas por emisor](../../supabase/tests/20261229015051_transfer_lookup_limits.test.sql). Aplicar la [migración](../../supabase/migrations/20261229015051_transfer_lookup_limits.sql) antes de probar web y motor. Dos sesiones disputan la última de diez búsquedas por minuto. El ensayo verifica caducidad, permisos y compatibilidad.
- [Directorio y uso compartido de dispositivos](../../supabase/tests/20261229051314_admin_shared_device_directory.test.sql). Con 1.206 perfiles sintéticos se comprueban el segundo factor, relaciones caducadas, credenciales repetidas de un mismo titular y búsquedas por nombre, apodo, teléfono e identificador. La lista final debe contener exactamente los 1.204 jugadores en 25 páginas, sin administradores ni duplicados, incluso cuando las fechas coinciden o faltan. El ensayo verifica que se conserven los saldos y las sanciones.
- [Clasificación y apertura de expedientes](../../supabase/tests/20261229055336_collusion_reviews_races.test.sql). El 29 de diciembre de 2026 (UTC) pasaron 42 archivos SQL y la restauración del clon comercial. Dos sesiones con segundo factor esperaron por el mismo aviso y obtuvieron el mismo expediente. Un fallo provocado al auditar revirtió el cierre y la apertura. Se verificaron los recuentos de 30 días sin mezclar motivos ni clasificar retroactivamente los cierres antiguos. Chromium recorrió el aviso, el expediente y el enlace de regreso a 390 píxeles de ancho sobre `ada3f015` con los cambios locales. La prueba dirigida se ejecutó fuera de la certificación de tres ensayos consecutivos.
- [Del resumen a la alerta](../../e2e/admin-integridad.spec.ts). El 29 de diciembre de 2026 (UTC) pasaron los 41 archivos SQL con restauración y el recorrido dirigido en Chromium sobre la base `ada3f015` con los cambios locales. En 12,97 segundos, un administrador con segundo factor encontró las dos cuentas de siete con dispositivo compartido, buscó por apodo y resolvió un único aviso crítico entre 250 posteriores. Las billeteras conservaron su saldo. La coincidencia de dispositivo se inyectó con la RPC de servicio. La prueba de componente usó dos respuestas del clon en seis anchos entre 320 y 1.280 píxeles.
- [Alertas de integridad](../../supabase/tests/20261228213124_game_integrity.test.sql). El ensayo SQL comprueba permisos y privacidad, señales y umbrales, una auditoría que falla y dos barridos simultáneos que compiten por la misma alerta. Para la [señal de tres cuentas](../security/mejoras_anti_colusion.md#12-revisión-de-partidas-cerradas) compara importes, orden de los envíos, un recibo sin abono verificable, el límite de una hora y las anulaciones. El 29 de diciembre (UTC) pasaron los 38 archivos SQL del ensayo comercial con restauración y 3.690 pruebas web. La prueba de componente en Chromium utilizó la respuesta del clon local y transporte simulado. Los tres enlaces apuntaron a los historiales correctos sin desbordamiento a 320, 360, 390, 768 y 1.280 píxeles de ancho.
- [Conciliación comercial](../../supabase/tests/20261229044902_commercial_ledger_reconciliation.test.sql). El clon tiene 1.205 cuentas. Se prueban permisos, diferencias opuestas, referencias repetidas, discontinuidades, comisiones ausentes y envíos sin recibo o con un abono incorrecto. Las vistas de prueba cambian el importe de una recarga y simulan nueve anomalías de retiro sin modificar el libro mayor. La [prueba concurrente](../../supabase/tests/20261229044902_commercial_ledger_reconciliation_races.test.sql) enfrenta dos aprobaciones de una recarga mientras otra sesión concilia. Se exige una sola decisión auditada, un abono y cero falsas alarmas. También se comprueba que dos barridos simultáneos registren una sola vez cada alerta. La [revisión del motor](../../apps/game-server/src/cron/__tests__/integrityCheck.test.ts) comprueba lecturas incompletas, reintentos y notificaciones.
- [Rendimiento y conciliación](../admin/seguimiento-rendimiento-summary-replays.md). El parámetro opcional `--benchmark` de `rehearse.py` usa una base adicional de solo ensayo. Comprueba 2.000 recargas, 2.000 retiros, 25.000 partidas, 1.000 transferencias y 1.050 reintentos entre premios y envíos. Contrasta el resumen del administrador con el del motor y verifica la continuidad de los 231.000 asientos. El 29 de diciembre de 2026 (UTC) pasaron los 43 archivos de pruebas SQL y el ensayo de restauración. Los cinco barridos financieros tardaron de 887 a 1.008 ms con mediana de 949 ms. Seis análisis seguidos de colusión conservaron los saldos y las solicitudes sin duplicar alertas.

El 29 de diciembre de 2026 (UTC), en un clon comercial sobre `ada3f015` con los cambios locales, la prueba de ambas recargas pasó en un intento de 112,49 s. La mano terminó en la mesa original con una sola repetición. Al salir no quedaron asientos ocupados ni referencias duplicadas por jugador.

En el mismo clon se simuló un retiro aprobado sin débito. La diferencia neta entre las billeteras y el libro mayor seguía en cero. En Chromium a 360 × 800 píxeles, el panel pasó de «Sin diferencias» a «Movimientos por revisar» e identificó una solicitud afectada. Dos revisiones del motor produjeron una sola alerta crítica y una sola entrada de auditoría. Los saldos se conservaron. Esta prueba dirigida requiere un clon desechable y queda fuera de la serie de certificación.

### Tres mesas simultáneas y moderación

La [prueba de regreso a una mesa llena](../../e2e/carga-mesas.spec.ts) reúne dos jugadores en contextos independientes de Chromium y otros cinco por WebSocket. Cierra las dos pestañas a la vez, espera ambas reservas y comprueba que una octava cuenta no pueda entrar. Los titulares vuelven desde pestañas nuevas sin reutilizar el token de la mesa. Los cinco clientes confirman siete asientos conectados, sin las sesiones antiguas y con los mismos saldos. Por último, ambos titulares salen por el menú y los cinco clientes que quedan confirman la liberación de los puestos.

El 28 de diciembre de 2026 pasaron diez repeticiones locales consecutivas de este caso en Chromium con un solo trabajador y sin reintentos. El resultado es una comprobación dirigida y no sustituye la certificación por commit.

La prueba del [límite de sincronización](../../e2e/carga-mesas.spec.ts) envía tres grupos de doce peticiones en menos de un minuto. Comprueba que se respondan diez por grupo, que el rival reciba su propia respuesta y que se pueda cambiar el estado de preparación. Al reconectar, el titular conserva el asiento y puede solicitar la configuración de inmediato. Los dos saldos se mantienen. Solo se guardan una señal y un aviso, sin sala, partida, fase, cartas ni identificador de la conexión.

El 29 de diciembre de 2026 (UTC) pasaron los tres casos de ese archivo en el mismo clon comercial, sin reintentos. El regreso a la mesa llena tomó 14,82 s, la prueba del límite 19,63 s y la de tres mesas 117,73 s. Al cierre, la conciliación de 36 cuentas y 68 movimientos dio una diferencia de cero. Hubo 35 depósitos de prueba, 24 apuestas, tres devoluciones, tres premios y tres comisiones. No quedaron plazas reservadas ni referencias repetidas por usuario.

El [ensayo de carga](../../e2e/carga-mesas.spec.ts) se ejecuta en la vuelta multijugador. Conecta 21 clientes del SDK de Colyseus al motor local con Redis y PostgreSQL. Espera a que las tres mesas tengan siete jugadores y corta la conexión de quien tiene el turno en cada una. La reentrada debe conservar el asiento y la mano. Después de completar el reparto comprueba las 28 cartas únicas de cada baraja. El cierre exige por mesa siete piques, una apuesta sin rival, su devolución, un premio y una comisión. Cada uno de los siete clientes debe ver los saldos de los siete participantes.

El 28 de diciembre, en el clon comercial, el segundo ensayo completo dejó estas medidas en el adjunto de Playwright `latencias-ms`. Los tiempos abarcan la entrada a la mesa, la reentrada desde el intento de conexión hasta recuperar turno y cartas, y la propagación de cada jugada hasta que los siete clientes reciben el cambio de turno o fase. Se comprueba el estado cada 10 ms. La muestra de reconexiones es pequeña.

| Medición local | Muestra | Mediana | Percentil 95 | Máximo |
|---|---:|---:|---:|---:|
| Entrada | 21 | 47,6 ms | 118,0 ms | 153,9 ms |
| Reconexión | 3 | 49,7 ms | 53,0 ms | 53,0 ms |
| Jugada | 42 | 51,0 ms | 71,0 ms | 174,2 ms |

En el clon de Beta 1, sobre `665ec027`, se repitió la carga con un guion temporal adaptado a la sesión de campaña y las fichas de bienvenida. El código de la rama quedó intacto. Las tres partidas cerraron con 54 movimientos, incluidos 21 abonos de bienvenida. Ninguna referencia se repitió y las 21 billeteras conciliaron. El percentil 95 de 42 jugadas fue de 61,6 ms y las tres reconexiones terminaron en 59,4 ms o menos.

El [recorrido de administración](../../e2e/admin-pique.spec.ts) usa tres navegadores de jugador y una sesión de administrador con segundo factor. La Mano vuelve a la partida automáticamente tras perder el enlace. Al pasar, el siguiente jugador cobra $4.000 de banda y recupera los $5.000 del pique. El tercero recibe la Mano, apuesta $5.000 y se comprueba la expulsión del cobrador desde el panel. La base devuelve la apuesta pendiente una sola vez y conserva la banda. El jugador retirado ve que ya no ocupa el asiento y los otros dos regresan a la sala. El panel no recibe cartas.

En el [lote 14](../../e2e/qa-etapa3-lote14.spec.ts), cuatro jugadores descartan de una a cuatro cartas. Antes de entregar el primer reemplazo se corta la conexión de la Mano. Al reconectarla se verifica que quien sigue todavía espere sus cartas, que la Mano mantenga sus tres cartas retenidas y que los cuatro jugadores reciban manos privadas y sin duplicados. Pasó con el motor y la web comerciales en el clon local.

Estos ensayos de desarrollo no acreditan la latencia de la red pública, la voz ni la certificación de tres ejecuciones completas de un commit.

### Escenarios y evidencias

El control de [escenarios](../../__tests__/scenarios.mjs) extrae los identificadores de [GAME_SCENARIOS.md](../game/GAME_SCENARIOS.md) y exige por cada uno una prueba concreta aprobada en el informe de Vitest. Si se añade o se retira una regla, actualizar la relación en esa edición. El control encontró una prueba aprobada para cada uno de los 18 identificadores de estable y los 21 de Beta 1. Queda por verificar cada variante y los recorridos completos en navegador. E-014 aparece en el cuerpo del documento. E-018 cambia de significado según la edición. La tabla incluye otras pruebas relacionadas.

| Edición | Escenario | Evidencia automatizada |
|---|---|---|
| Ambas | E-001, E-002, E-005, E-007 · paso, canto, cruzado y recogida | `MesaRoom.test.ts`, `e2e/qa-etapa3-lote13.spec.ts` |
| Ambas | E-003, E-004, E-017 · juego simultáneo y destino del pique | `JuegoValidation.test.ts`, `MesaRoom.test.ts`, `e2e/qa-etapa3-lote14.spec.ts` |
| Ambas | E-006 · siete jugadores | `DeckManager.test.ts`, `e2e/qa-etapa3-lote17.spec.ts` |
| Comercial | E-008 · reanudación, vencimiento y revisión | `CrashRecoveryService.test.ts`, `recovery-e2e.pg.test.ts`, `20261228185048_automatic_game_recovery.test.sql`, [caída y reinicio en Chromium](../../e2e/caida-servidor.e008.ts) |
| Ambas | E-009 · empate y reparto | `invariants.test.ts`, `ShowdownCommand.test.ts`, lotes 15 y 16 |
| Ambas | E-010, E-011 · moderación, cancelación, banda y rotación | `AdminCommand.test.ts`, `MesaRoom.test.ts`, `SupabaseFinancialFlows.test.ts` |
| Comercial | E-010 a E-013 · expulsión, rotación y reconexión durante pique y reposición | `e2e/admin-pique.spec.ts`, `e2e/carga-mesas.spec.ts`, `e2e/qa-etapa3-lote14.spec.ts` |
| Ambas | E-012, E-013 · reemplazo y gracia | `ReemplazoDescartePhase.test.ts`, `ConnectionManagerReconnection.test.ts`, `e2e/gameplay.spec.ts` |
| Ambas | E-014, E-015, E-016 · transferencias, quórum y reapertura | `TransferCommand.test.ts`, `WaitingRoomBroke.test.ts`, `MesaRoom.test.ts`, lote 12 |
| Estable | E-018 · Saldos y confirmación | `MesaRoom.test.ts`, `e2e/qa-etapa3-lote15.spec.ts` y ensayos de movimientos del ledger |
| Beta 1 | E-018, E-019 · cierre, reserva y recarga | `beta-campaign.test.ts`, `MesaRoom.test.ts` y ensayos SQL de campaña y reserva |
| Beta 1 | E-020, E-021 · envío único y límite acumulado | `BetaTransferCommand.test.ts`, `hand-budget.test.ts`, `invariants.test.ts`, recuperación PostgreSQL |

Las pruebas HTTP usan Express en el equipo local, con el montaje de Colyseus y las dependencias externas simuladas. Cubren los rechazos de acceso y la lectura interna de replays, los avisos y el estado del motor. Las de voz de comunidad simulan el transporte de LiveKit, incluyendo la publicación que termina después de soltar el micrófono.

El ensayo principal con restauración pasó 37 archivos en la rama comercial de integridad el 28 de diciembre y 57 en la última ejecución documentada de Beta 1. En estable, dos sesiones concurrentes de PostgreSQL reclaman el mismo bono. Se comprueban el bloqueo, el rechazo del duplicado, un único asiento y el saldo conciliado. Los otros 36 se ejecutan por separado en cada edición. Pasaron los 14 independientes y los 22 de pgTAP (286 aserciones en estable y 257 en Beta). Los contratos históricos se adaptaron a la revisión manual sin reembolso automático, MFA y las restricciones de campaña. El entorno usa usuarios sintéticos y tablas auxiliares de Auth y Storage. En Beta 1 también pasaron los ensayos de Auth, REST, Storage y recuperación administrativa en un clon local, el cierre de altas y las cuotas de SMS de 30 y 0 en clones independientes.

### Evidencia de navegador y cierre

El 23 de diciembre pasaron 12 pruebas multijugador y 60 de navegador en estable `8eff51b5` y en Beta 1 `dcebfc3d` con cuentas sintéticas y un clon local. El caso de supervisión comprueba que los jugadores reciben cartas privadas y el espectador solo ve información pública.

El 25 de diciembre pasaron diez vueltas de doce pruebas multijugador y otros 60 casos de navegador por edición. Cada caso se ejecutó una vez por vuelta. Se verificaron aparte diez repeticiones de comunidad con Redis por edición.

La [primera matriz de Beta 1](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/51801663542) agotó los 20 minutos de ID-40 en la novena vuelta. En una nueva matriz del mismo commit, el caso tardó entre 158 y 160 segundos en cada vuelta. El informe original no identifica la operación que se bloqueó. Solo se repitió el trabajo SQL de esta segunda matriz por un límite de descarga de PostgreSQL previo a pgTAP. Estos resultados no acreditan tres cierres consecutivos.

En ID-38, el motor da 30 segundos para responder a la validación simultánea. Al agotarse el plazo puede pasar automáticamente por los jugadores que falten. El ensayo observa una invitación y una respuesta por asiento en los cuatro navegadores y comprueba que los cuatro botones estén visibles antes de pulsarlos juntos. Solo cuenta los mensajes del motor. Si falla, consultar la fase en el informe y comprobar si otras matrices competían por memoria en el mismo equipo.

ID-40 comprueba que seis jugadores mantienen sus asientos y la privacidad de sus cartas durante una recarga simultánea con la última apuesta del pique. Tras el empate verifica un único crédito y una comisión por ganador, y compara los premios netos y las comisiones. El empate programado es divisible. La propiedad E-009 de `invariants.test.ts` y las pruebas de `MesaRoom.test.ts` verifican quién recibe los centavos sobrantes. Si se interrumpe un paso, consultar `failurePhase`, `failedStep`, `failureFile` y `failureLine` del informe. Una fase ausente indica que no se pudo identificar. El registro solo admite etiquetas fijas de fase y omite los mensajes privados de Playwright.

**Criterio de aceptación.** Ejecutar `pnpm test:e2e:local verify` desde el árbol limpio del candidato en su edición. Los informes de otra revisión, las ejecuciones parciales y la cobertura por sí sola no acreditan el cierre. No consta una serie certificada para `main` en `c06a35fe` ni para Beta 1 en `50fa1664` en el material revisado.

El informe de producto vincula 18 identificadores de escenario en estable y 21 en Beta 1 a casos aprobados. Para cerrar un candidato hay que revisar los escenarios y mutaciones de esa edición, conservar la revisión independiente de los cambios críticos y completar tres ejecuciones consecutivas del mismo SHA. Cada ejecución exige el modo `full` con diez vueltas multijugador y la serie de navegador, además de cobertura, propiedades, integraciones y mutaciones. Una prueba sin requisitos, un reintento o una validación incompleta impiden certificarlo.

## Cobertura y Riesgo

- Web: el umbral oficial lo gobierna el proyecto `apps/web`.
- Game server: el umbral oficial lo gobierna `apps/game-server`.
- `MesaRoom` y sus fases son zona critica: cualquier cambio en flujo de juego, reconexion, payout o apuestas debe venir con pruebas especificas.
- El roadmap detallado de cobertura web vive en `docs/testing/WEB_COVERAGE_ROADMAP.md`.
- Por su impacto operativo, priorizar las pruebas de regresión de `MesaRoom.ts` por volumen de reglas, `AdminCommand.ts`, `CrashRecoveryService.ts` y `notification-dispatcher.ts` por ramas de error/dispatch. `RecoveryService.ts` y `ReplayPhaseService.ts` no existen en el árbol actual y no deben usarse como objetivos.
- Bitácora de mediciones y endurecimientos anteriores: `docs/archive/testing/coverage-log-2026.md`.
- Gate operativo actual (fuente: `apps/web/jest.config.*` y `apps/game-server/vitest.config.ts`):
  - Web: `99%` statements, `91%` branches, `98%` functions, `99%` lines. Este control preserva el alcance del checkpoint 155 en statements, functions y lines.
  - Game server: `89%` statements, `80%` branches, `89%` functions, `90%` lines.
- El script raíz conserva `test:handles` como diagnóstico explícito y no debe ejecutarse en cada commit: Jest documenta que `--detectOpenHandles` implica ejecución serial y tiene penalización significativa. `--openHandlesTimeout=5000` queda en las corridas normales.
- La medicion web incorpora `src/proxy.ts` como frontera de CSP, canonicalizacion y sesion; el baseline debe recalcularse despues de cada cambio de superficie medida.
- La gracia oficial de reconexión es de `60s`; los tests de `ConnectionManager.ts` deben cubrir éxito antes del límite y expulsión después del límite.

## Roadmap de Cobertura Web

La [guía de mantenimiento](WEB_COVERAGE_ROADMAP.md) conserva la estrategia y el historial. Los umbrales anteriores corresponden al control histórico de Jest y Vitest. La medición ampliada de producto exige cero elementos pendientes en cada métrica.

## Casos Sensibles Que Deben Mantenerse Cubiertos

- MFA admin y recovery codes.
- Auth de jugador con OTP, PIN, dispositivo confiable y passkeys.
- Turnstile en flujos publicos.
- Ledger, depositos, retiros, ajustes y transferencias.
- Reconexion de Colyseus y restauracion de estado.
- Admin blindness y supervision en vivo.
- Broadcast, soporte y replays.
