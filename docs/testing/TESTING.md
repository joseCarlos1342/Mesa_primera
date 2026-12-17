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

`.github/workflows/db-suites.yml` ejecuta en `main`, nightly y a mano:

- la suite SQL completa con `rehearse.py`,
- el e2e de recuperación con `recovery_e2e.py`.

Ambos necesitan el dump de esquema, que no se versiona. Se guarda comprimido en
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

La migración de órdenes de B1 es `20261215155113_admin_room_commands_b1.sql`. Le sigue `20261215165301_admin_recovery_b1.sql`, que reserva al servidor la rotación de códigos tras verificar el TOTP. La migración `20261215231249_admin_recovery_proof_b1.sql` vincula esa verificación al administrador y al contenido del lote. La prueba comprueba que una autorización caducada, alterada o ya consumida no permita cambiar los códigos. Si el esquema de partida es anterior a `20261215124930`, `--restore-drill` también guarda y restaura la copia previa al panel en `admin_previous`, verifica los permisos anteriores y reaplica las cuatro migraciones. Con `--after 20261215124930` o posterior se comprueba la restauración del esquema inicial, del migrado y de la campaña cerrada si se ejecutó ese caso. Ya no se puede reconstruir la copia anterior al panel. Si el esquema de entrada ya contiene `beta_campaign`, se indican como no aplicables los casos de `REAL_FIXTURES` que requieren el contrato previo a B1. Para ejecutar también esos casos, partir del esquema anterior a la campaña. La prueba de concurrencia exige un único consumo del permiso y una sola confirmación del resultado.

Para publicar, mantener el acceso cerrado hasta comprobar en conjunto el esquema, la web y el motor de la edición. Conservar los identificadores de las versiones anteriores y la copia verificada. Si falla el corte antes de admitir escrituras, recuperar la copia en un destino aislado y comprobar allí el acceso, los códigos de respaldo, la difusión y las funciones financieras de la edición antes de volver al conjunto anterior. Tras admitir escrituras, cerrar el acceso, conservar los recibos nuevos y conciliar el libro mayor. Reparar hacia adelante o aplicar una migración compensatoria ensayada. Volver solo a la web anterior deja operaciones incompatibles con los nuevos permisos.

CI ejecuta solo los specs que funcionan sin backend (`e2e/landing.spec.ts` y
`e2e/admin-auth-theme.spec.ts`) contra un servidor web con variables placeholder.
El resto se ejecuta en la QA con sus servicios y sesiones de prueba. Consultar los casos actuales con `pnpm test:e2e --list`.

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

## Cobertura y Riesgo

- Web: el umbral oficial lo gobierna el proyecto `apps/web`.
- Game server: el umbral oficial lo gobierna `apps/game-server`.
- `MesaRoom` y sus fases son zona critica: cualquier cambio en flujo de juego, reconexion, payout o apuestas debe venir con pruebas especificas.
- El roadmap detallado de cobertura web vive en `docs/testing/WEB_COVERAGE_ROADMAP.md`.
- Frentes flojos actuales de game-server: `MesaRoom.ts` por volumen de reglas, `AdminCommand.ts`, `CrashRecoveryService.ts`, `SupabaseService.ts` y `notification-dispatcher.ts` por ramas de error/dispatch. `RecoveryService.ts` y `ReplayPhaseService.ts` no existen en el árbol actual y no deben usarse como objetivos.
- Bitácora de mediciones y endurecimientos anteriores: `docs/archive/testing/coverage-log-2026.md`.
- Gate operativo actual (fuente: `apps/web/jest.config.*` y `apps/game-server/vitest.config.ts`):
  - Web: `99%` statements, `91%` branches, `98%` functions, `99%` lines. Este gate fija el avance del checkpoint 155 y evita regresar por debajo de la meta estratégica ya alcanzada en statements, functions y lines.
  - Game server: `89%` statements, `80%` branches, `89%` functions, `90%` lines.
- Objetivo final estrategico sigue siendo `98%` en ambos frentes. Web ya supera la meta en functions y los gates operativos en las cuatro métricas; branches (`92.41%`) es su frente pendiente. Game-server mantiene gates escalonados hasta acercarse a la meta sin falsos rojos.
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
