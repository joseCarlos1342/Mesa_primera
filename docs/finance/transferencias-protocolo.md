# Protocolo de transferencias entre jugadores

**Estado de la edición comercial al 28 de diciembre de 2026.** La migración `20261205000000_safe_player_transfers.sql` está integrada con `transfers_enabled` apagado por defecto. Su aplicación en el proyecto anterior consta en el informe del 13 de diciembre. La activación comercial requiere comprobar la instalación de destino y terminar el piloto de dos cuentas. El envío único de fichas de Beta 1 sigue reglas propias.

## Decisiones del dueño del producto

| Tema | Decisión |
|---|---|
| Límites | Se aprueban los de la sección 5. |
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

## Pieza que ya existe: `WalletSync`

`apps/game-server/src/rooms/core/WalletSync.ts` refleja en `player.chips` los movimientos del ledger hechos fuera de la mesa. Avanza por `ledger.sequence` con un cursor por jugador: un aviso repetido no suma dos veces, y al reconectar el saldo se relee de la billetera. Hoy solo aplica `deposit` y `adjustment` (`apps/game-server/src/services/wallet-movements.ts`). La web avisa por el canal Redis `wallet_credit`, y el mensaje lleva solo el `userId`, nunca el monto.

El diseño hace que **la mesa nunca toque las fichas a mano**. Todo movimiento de transferencia se aplica a través de `WalletSync`, que lo lee del ledger. Así se corrige el defecto 5 y un receptor sentado en cualquier mesa recibe el crédito.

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
  4. Tras el éxito **no resta fichas a mano**: llama a `syncPlayerWallet` para el emisor y publica `wallet_credit` para el receptor. Si el receptor está en la misma sala, el aviso le llega por el mismo canal.
- `EXTERNAL_WALLET_MOVEMENT_TYPES` pasa a incluir `transfer`. Así las transferencias se reflejan en fichas en ambos sentidos.
- Si el motor cae después de confirmar la RPC, el ledger ya tiene la operación completa. Al volver el jugador, sus fichas se releen de la billetera y el cursor evita aplicarla dos veces. Si cae antes, no hay nada que deshacer.

### 5. Límites y anticolusión

- Mínimo $1.000, en múltiplos de $1.000, en los dos orígenes (corrige el defecto 6).
- Máximo por transferencia: $500.000. Máximo diario por emisor: $1.000.000 y 10 transferencias, contando los dos orígenes juntos.
- Si emisor y receptor compartieron mesa en las últimas 24 h (`game_participants`), o comparten mesa ahora, la transferencia se permite y se registra en `anti_cheat_events` para que el job anticolusión la revise.
- Rate limit en la server action y en el handler del motor.

### 6. Clientes

- `apps/web/src/components/wallet/TransferModal.tsx` y `apps/web/src/components/game/TransferModal.tsx` generan `operation_id` al entrar en «Revisar y confirmar» y lo reutilizan en cada reintento de ese paso. El botón se deshabilita mientras hay una petición en curso.
- Si la respuesta se pierde, «Reintentar» envía el mismo `operation_id` y recibe el recibo original, sin cobrar dos veces.
- El receptor ve un aviso «Recibiste $X de <apodo>» con el saldo nuevo, en la mesa (`wallet-updated`) o en la Billetera.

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

Web (Jest) para la server action y los dos modales. Pendiente: E2E con dos cuentas de prueba, una sentada en una mesa y otra en la Billetera, contra Supabase local con la migración aplicada.

Resultado del ensayo local: `python3 supabase/rehearsal/rehearse.py --schema <dump> --after 20261203000000` termina en `ENSAYO COMPLETO`, con las dos pruebas nuevas en verde.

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
