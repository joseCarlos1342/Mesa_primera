# Protocolo de transferencias entre jugadores

**Estado de la edición comercial al 28 de diciembre de 2026.** La migración `20261205000000_safe_player_transfers.sql` está integrada con `transfers_enabled` apagado por defecto. Su aplicación en el proyecto anterior consta en el informe del 13 de diciembre. El ensayo local con dos cuentas pasó en ambos sentidos. La activación comercial requiere comprobar la instalación de destino y repetir el piloto con dos cuentas autorizadas. El envío único de fichas de Beta 1 sigue reglas propias.

## Decisiones del dueño del producto

| Tema | Decisión |
|---|---|
| Límites de dinero | De $1.000 a $500.000 por envío. Hasta $1.000.000 y 10 envíos por emisor al día. |
| Aceptación | Automática: el saldo llega al receptor sin que tenga que aceptar, como antes. |
| Dónde | En todos los lugares con botón «Transferir»: la Billetera y el menú de la mesa, desde la primera versión. |

## Contexto

La migración `20261108010000_disable_unsafe_transfers.sql` reemplazó `transfer_between_players` por una función que solo responde `'Transferencias temporalmente deshabilitadas'`. La versión anterior (`20260412000000_unify_transfer_rpc.sql`) y el handler de mesa (`apps/game-server/src/rooms/commands/TransferCommand.ts`) tienen estos defectos:

| # | Defecto | Dónde | Consecuencia |
|---|---|---|---|
| 1 | La referencia usa `extract(epoch from now())` | RPC | Un reintento del cliente o de la red crea una segunda transferencia. No hay idempotencia. |
| 2 | Si el crédito falla, la función hace `RETURN` con un JSON de error en vez de `RAISE` | RPC | El débito ya insertado queda confirmado y el dinero desaparece del emisor sin llegar al receptor. |
| 3 | Bloqueos consultivos en orden emisor → receptor | `process_ledger_entry` llamado dos veces | A→B y B→A simultáneas pueden bloquearse mutuamente (deadlock). |
| 4 | La web transfiere sin mirar si el emisor está sentado | `apps/web/src/app/actions/transfer.ts` | El ledger baja y las fichas de la mesa no cambian. La siguiente apuesta falla y la mesa queda bloqueada para revisión. |
| 5 | La mesa resta fichas a mano después de la RPC | `TransferCommand.ts` | Si el motor cae entre la RPC y `sender.chips -= …`, mesa y ledger quedan descuadrados. Un receptor sentado en **otra** mesa no ve el crédito. |
| 6 | Mínimo distinto: $100 en el motor y $1.000 en la RPC | `TransferCommand.ts` | Mensajes de error incoherentes. |
| 7 | Sin límites ni controles anticolusión | ambos | Pasar fichas a un compañero de mesa es la forma más directa de colusión (*chip dumping*). |

## Sincronización de las fichas

[`WalletSync`](../../apps/game-server/src/rooms/core/WalletSync.ts) lee los asientos confirmados del jugador en orden de `ledger.sequence`. Mantiene un cursor por cuenta para que un aviso repetido no vuelva a cambiar el saldo. Los [tipos admitidos](../../apps/game-server/src/services/wallet-movements.ts) son `deposit`, `adjustment`, `transfer` y `bonus`. La web publica en `wallet_credit` únicamente el identificador del receptor. Al reconectar se vuelve a leer la billetera.

## Diseño

### 1. Datos

Tabla nueva `public.player_transfers`, de solo inserción:

| Columna | Tipo | Nota |
|---|---|---|
| `operation_id` | `uuid` PK | Clave de idempotencia |
| `sender_id`, `recipient_id` | `uuid` | `CHECK (sender_id <> recipient_id)` |
| `amount_cents` | `bigint` | `CHECK (amount_cents >= 100000 AND amount_cents % 100000 = 0)` |
| `origin` | `text` | `'wallet'` o `'table'` |
| `room_id` | `text` | Solo si `origin = 'table'` |
| `debit_ledger_id`, `credit_ledger_id` | `uuid` | Asientos creados |
| `created_at` | `timestamptz` | |

La [política de lectura](../../supabase/migrations/20261229131327_validar_asientos_envio.sql) solo permite al emisor y al receptor consultar un recibo respaldado por ambos asientos. Se exponen la operación, las dos cuentas, el importe, el origen y la fecha. La sala, los vínculos contables y el saldo posterior quedan fuera de la consulta del jugador. El emisor recibe su propio saldo en la respuesta de la RPC. Un trigger impide actualizar, borrar o truncar los recibos.

Interruptor en `public.feature_flags` (`key = 'transfers_enabled'`), apagado por defecto. `allowed_user_ids` permite encenderlo solo para cuentas de prueba. Tabla sin acceso para clientes.

### 2. Núcleo SQL compartido: `_transfer_core(...)`

El [núcleo de transferencias](../../supabase/migrations/20261229131400_confirmar_transferencia_comercial.sql) se ejecuta dentro de la transacción de la billetera o la mesa. Los clientes solo pueden llamar a la RPC de su canal.

1. Bloquea las cuentas por orden de clave numérica con signo y luego la operación. Si ya hay asientos sin recibo, detiene el envío para su revisión.
2. Ante un reintento con el mismo identificador, comprueba emisor, receptor, importe, origen y sala. Si coinciden y los asientos son válidos, devuelve el saldo del recibo original, aunque el saldo actual haya cambiado.
3. Para una orden nueva comprueba el interruptor, los jugadores, las sanciones, el asiento y los límites. Registra el débito y el crédito con `process_ledger_entry`, con referencias `transfer:<operation_id>:debit` y `transfer:<operation_id>:credit`.
4. Comprueba el recibo, el par de asientos y los saldos antes de confirmar. Una inconsistencia revierte los movimientos, los saldos y los avisos en la misma transacción.

La [prueba con dos conexiones](../../supabase/tests/20261229131400_confirmar_transferencia_comercial_races.test.sql) comprueba que, si la primera sesión revierte el envío, la segunda pueda completarlo. Un nuevo reintento recupera el recibo sin repetir el cargo ni el aviso.

### 3. Desde la Billetera: `transfer_from_wallet(p_operation_id, p_recipient_id, p_amount_cents)`

- `EXECUTE` solo para `authenticated`. El emisor es **siempre** `auth.uid()`.
- Si el emisor está sentado (`is_user_seated()`), se rechaza con «Estás en una mesa: transfiere desde el menú de la mesa». Así ninguna apuesta en curso se cruza con un débito que la mesa no conoce (defecto 4). El receptor sí puede estar sentado.
- Tras el éxito, la server action publica `{ userId: recipient_id }` en `wallet_credit`, igual que una recarga aprobada. Si el receptor está en una mesa, `WalletSync` le suma las fichas.

### 4. Desde la mesa: `transfer_from_table(p_operation_id, p_sender_id, p_room_id, p_recipient_id, p_amount_cents)`

- `EXECUTE` solo para `service_role` (motor). Exige que el emisor tenga asiento en `p_room_id` (`table_seats`). Un cliente no puede invocarla.
- El motor (`TransferCommand`) es la autoridad:
  1. Acepta la transferencia solo si el emisor **no está en una mano activa**: sala de espera sin cuenta atrás, o jugador en espera de la próxima partida. Así nadie vacía su saldo a mitad de mano para favorecer a un compañero. Con el emisor en mano, la respuesta es «Podrás transferir cuando termine la mano» (escenario E-014).
  2. Permite una sola transferencia en vuelo por jugador (`transferringUserIds`). Mientras haya alguna (`transfersInFlight`), la cuenta atrás no arranca la partida.
  3. `operation_id` viene del cliente (`crypto.randomUUID()` al confirmar). El motor lo valida como uuid y lo reenvía sin cambios, así que un reintento devuelve el mismo recibo.
  4. Tras el éxito, `syncPlayerWalletChecked` comprueba el débito del emisor. Si el receptor está en la misma sala, el motor sincroniza también su saldo directamente. Además publica `wallet_credit` para avisar a cualquier otra mesa.
- Si el motor cae después de confirmar la RPC, el ledger ya tiene la operación completa. Al volver el jugador, sus fichas se releen de la billetera y el cursor evita aplicarla dos veces. Si cae antes, no hay nada que deshacer.

### 5. Límites y anticolusión

- Mínimo $1.000, en múltiplos de $1.000, en los dos orígenes (corrige el defecto 6).
- Máximo por transferencia: $500.000. Máximo diario por emisor: $1.000.000 y 10 transferencias, contando los dos orígenes juntos.
- La RPC registra en `anti_cheat_events` las coincidencias visibles en `game_participants` o en plazas recientes. Algunas partidas carecen de filas de participantes. El [barrido de integridad](../security/mejoras_anti_colusion.md#12-revisión-de-partidas-cerradas) contrasta por separado las manos cerradas y los recibos de transferencias.
- En pruebas locales, la web admite 30 búsquedas y 10 intentos de envío por IP y minuto, con un máximo de 10 por emisor y minuto para cada acción. El motor conserva sus límites por sesión.
- La [cuota de búsquedas](../../supabase/migrations/20261229015051_transfer_lookup_limits.sql) comparte 10 consultas por minuto entre web y mesa para el mismo emisor. La web determina la cuenta por sesión. El motor toma el titular de la plaza y llama a `lookup_table_recipient`. El contador privado solo conserva emisor, inicio de ventana y cantidad. La [prueba SQL](../../supabase/tests/20261229015051_transfer_lookup_limits.test.sql) hace competir dos conexiones por el último cupo.
- Aplicar la migración antes de actualizar el motor. Durante la transición, la firma de un parámetro con rol de servicio y sin sesión conserva el comportamiento anterior para poder revertir el motor. Esas consultas antiguas quedan fuera del contador compartido. Verificar la actualización de todas las instancias antes de dar por activo el límite conjunto.

### 6. Clientes

- `apps/web/src/components/wallet/TransferModal.tsx` y `apps/web/src/components/game/TransferModal.tsx` generan `operation_id` al entrar en «Revisar y confirmar» y lo reutilizan en cada reintento de ese paso. El botón se deshabilita mientras hay una petición en curso.
- Si se pierde la respuesta, «Reintentar» envía el mismo `operation_id`. Una limitación temporal o un fallo de sesión durante el reintento mantienen la referencia. Cerrar y reabrir el diálogo en la misma vista conserva la operación pendiente. Tras confirmar y cerrar, el formulario vuelve a quedar vacío.
- Al enviar, la [mesa y la billetera](../../apps/web/src/components/player/TransferSheet.tsx) guardan solo la referencia en la pestaña, separada por emisor. Tras recargar, «Consultar recibo» lee el importe de `player_transfers` mediante la sesión del emisor y RLS. Nunca repite el cobro. Si no hay confirmación, revisar los movimientos antes de hacer otro envío. Cerrar la pestaña o bloquear el almacenamiento puede impedir recuperar la referencia.
- Ambos formularios rechazan importes superiores a $500.000 o que no sean múltiplos de $1.000 antes de la confirmación. También validan el envío con Enter. La autoridad final sigue siendo SQL.
- Si la mesa pierde la conexión justo al enviar, el diálogo permite reintentar con la misma referencia. Una nueva búsqueda de destinatario conserva su propio identificador.
- En la mesa, Redis avisa al motor y `WalletSync` relee los asientos. La billetera abierta escucha las actualizaciones de su cuenta en Supabase Realtime y vuelve a pedir el saldo y el historial al servidor. Al recuperar la red o la pestaña refresca la vista. Si pierde el canal, consulta únicamente el saldo cada 8 segundos mientras la pestaña sea visible y actualiza la vista si hay un cambio.

## Pruebas exigidas antes de activar

Pruebas SQL en `supabase/tests/`, con `dblink` para la concurrencia, como las de liquidación de pozos:

1. Dos llamadas concurrentes con el mismo `operation_id` producen exactamente un débito, un crédito y una fila en `player_transfers`.
2. A→B y B→A concurrentes terminan las dos, sin deadlock, y los saldos cuadran.
3. Varias transferencias concurrentes del mismo emisor nunca dejan su saldo por debajo de 0, ni superan los límites diarios.
4. Si se fuerza un fallo del crédito (receptor suspendido entre validación y escritura), no queda ningún asiento.
5. `transfer_from_wallet` rechaza a un emisor sentado. `transfer_from_table` rechaza a un emisor sin asiento en esa sala.
6. Con el interruptor apagado se rechaza todo. `anon` no ejecuta nada. `authenticated` no ejecuta `transfer_from_table` ni `_transfer_core`, ni escribe en `player_transfers`.
7. La conciliación de `wallets` contra `ledger` cuadra después de todos los casos.

Motor (Vitest):

- `TransferCommand` rechaza transferencias durante la mano activa del emisor, no toca `player.chips` directamente y reintenta con el mismo `operation_id`.
- `WalletSync` aplica débito y crédito de `transfer` una sola vez, incluso con avisos duplicados o reconexión.
- Escenario de caída: RPC confirmada y sala destruida antes de sincronizar. Al reconectar, las fichas coinciden con el ledger.

El 28 de diciembre pasaron las pruebas Jest de los dos formularios, la acción de servidor y la billetera. El [ensayo con dos navegadores](../../e2e/transferencias.spec.ts) usó cuentas sintéticas habilitadas individualmente en un clon local con el interruptor general apagado. Se enviaron $2.000 de la billetera a un jugador en la sala de espera y $1.000 en sentido inverso. Los dos saldos visibles y los cuatro asientos confirmados coincidieron sin recargar la página. El ensayo retiró el permiso temporal al terminar.

El clon usó PostgreSQL, Auth, REST, Supabase Realtime, Redis y Colyseus. Dos variantes probaron los mismos importes. La primera contó los eventos de actualización de la billetera por WebSocket sin almacenar los mensajes. La segunda bloqueó el canal de la billetera y comprobó la actualización de respaldo en la pestaña visible. Los límites del ensayo fueron cinco segundos para la vista con canal y 25 segundos sin él. El piloto debe verificar los tiempos de la instalación comercial.

En la tercera variante, el navegador repitió diez veces una orden de $2.000 sin recibir respuesta. La cuenta quedó en cero. Se comprobó el rechazo temporal, se cerró y reabrió el diálogo y se recuperó el recibo al vencer el minuto. La cuarta variante corta la respuesta de un único envío de $2.000, recarga la página y consulta el recibo. En cada caso se exige un solo envío, un débito y un crédito. Las cuatro variantes pasaron dos veces en el clon local. Cada vuelta sumó seis recibos por $10.000, conciliados en ambos sentidos.

## Despliegue comercial

1. Comprobar en el proyecto comercial nuevo la versión de la migración y el valor efectivo del interruptor. Si falta la migración, ensayarla localmente y seguir el [procedimiento de respaldo y publicación](../deployment/README.md#validación-comercial) con autorización.
2. Validar web y motor con el interruptor apagado para el público. Limitar la prueba a las dos cuentas autorizadas.
3. Probar Billetera y mesa con una cuenta sentada y otra fuera. Comprobar los límites de fase, los saldos antes y después, un débito y un crédito por operación, el reintento idempotente y la reconexión tras perder el aviso.
4. Registrar el resultado y conciliar el ledger. Tras la aprobación de la apertura general, habilitar el acceso y mostrar el tutorial comercial de transferencias.

Para revertir, desactivar el interruptor y conservar íntegro el historial.

## Alternativas descartadas

- **Reactivar la RPC anterior:** mantiene los defectos 1 a 5.
- **Permitir transferir a mitad de mano:** abre la colusión dentro de la misma mano y obliga a coordinar el débito con apuestas en curso.
- **Restar fichas a mano en el motor:** es el defecto 5. `WalletSync` ya resuelve el mismo problema para las recargas.
- **Cola asíncrona (BullMQ):** añade estados intermedios visibles para el jugador sin aportar seguridad, porque la transacción SQL ya es atómica.
