# Protocolo de transferencias entre jugadores

## Excepción de Beta 1 · 2026-12-14

Solo en `beta1-demo`, el jugador dispone de un envío de prueba en toda la campaña. Enviar entre 1.000 y 50.000 fichas, en múltiplos de 1.000, debe dejar al emisor al menos 50.000 o el mínimo de su mesa si es superior. Recibir no consume el cupo. Los canales comparten el índice único de débitos `demo_transfer` de la campaña.

- **Billetera.** Ambos jugadores fuera de mesa. La web muestra el apodo exacto antes de confirmar. `transfer_beta_wallet` obtiene el emisor de la sesión.
- **Mesa.** Ambos en la misma sala de espera antes de la cuenta atrás. El servidor resuelve la sesión seleccionada y pasa a `transfer_beta_table` los identificadores privados de reserva y el apodo del destinatario. La base comprueba que corresponde a esa cuenta.
- **Confirmación.** Las dos RPC usan `beta_transfer_internal`. Se bloquean las cuentas por orden de identificador, se concilian los saldos y se comprueba la campaña. Débito, crédito, saldos y recibo se confirman juntos. El mismo identificador de operación y los mismos datos recuperan el recibo original. Ante incertidumbre en mesa se suspende el reparto hasta confirmar el envío o liberar ambas reservas. Ver [E-020](../game/GAME_SCENARIOS.md) y [seguimiento §33](../product/BETA1_SEGUIMIENTO.md).

La [confirmación de Beta 1](../../supabase/migrations/20261229131407_confirmar_envio_beta1.sql) coteja los asientos, los saldos y la referencia de soporte antes de devolver el éxito. Un fallo revierte la operación sin consumir el envío de la campaña. Los participantes solo pueden consultar el identificador de operación, las cuentas, el importe, el origen y la fecha de los recibos con ambos asientos verificados. El saldo del emisor solo se devuelve al propio emisor.

La [prueba concurrente](../../supabase/tests/20261229131407_confirmar_envio_beta1_races.test.sql) comprueba que otra sesión pueda completar una orden revertida y que los reintentos posteriores devuelvan un solo recibo, con dos movimientos y un aviso.

### Actualización de fichas en Beta 1

Mientras una pantalla está abierta, [la web](../../apps/web/src/components/wallet/wallet-updates.tsx) escucha los cambios de la billetera de la cuenta activa en Supabase Realtime. El aviso solo dispara una lectura con la sesión del jugador. La aplicación comprueba la moneda `DEMO` y el saldo antes de actualizar Mesas. Inicio, Billetera y la pantalla de recarga pendiente comparan `wallets.updated_at` con la revisión que se mostró. Si cambió, el servidor vuelve a cargar saldo, cupos y recibos juntos, incluso cuando dos movimientos dejaron el mismo saldo.

Historial compara el último movimiento demo en orden de `ledger.sequence`. Así puede seguir consultándose tras el cierre sin activar una bienvenida. La aplicación vuelve a comprobar los datos al recuperar la conexión o mostrar la pestaña. Si el canal está caído o la lectura falla, vuelve a comprobar cada ocho segundos mientras la pestaña esté visible. Cerrar sesión o cambiar de cuenta descarta las respuestas pendientes.

Si el jugador usa el cupo en la mesa mientras tiene otra orden abierta en la billetera, la confirmación anterior deja de estar disponible. Una operación en curso conserva la espera de su propio recibo. El [ensayo de dos cuentas](../testing/TESTING.md#envíos-entre-billetera-y-mesa-en-beta-1) comprueba ambos sentidos y el límite compartido.

## Protocolo de la versión estable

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

RLS activado y deny-by-default. Emisor y receptor leen sus propias filas con una política `SELECT`. No contiene cartas ni estado de juego, así que no afecta a Admin Blindness. Un trigger impide `UPDATE`, `DELETE` y `TRUNCATE`, como en `ledger`.

Interruptor en `public.feature_flags` (`key = 'transfers_enabled'`), apagado por defecto. `allowed_user_ids` permite encenderlo solo para cuentas de prueba. Tabla sin acceso para clientes.

### 2. Núcleo SQL compartido: `_transfer_core(...)`

Función interna, sin `EXECUTE` para ningún rol cliente. Una sola transacción, y cualquier fallo es `RAISE EXCEPTION` para que todo se deshaga:

1. Rechaza si `transfers_enabled` está apagado, si el monto no cumple las reglas o si el receptor no existe, está suspendido o es el mismo emisor.
2. Toma los dos `pg_advisory_xact_lock` **en orden por uuid** (el menor primero). El lock es reentrante, así que el `process_ledger_entry` posterior no se bloquea y el orden global queda fijo: no hay deadlock.
3. Idempotencia: si `operation_id` ya existe con el mismo emisor, receptor y monto, devuelve ese recibo sin escribir. Si existe con otros datos, falla con «La operación ya existe con otros datos».
4. Comprueba los límites (sección 5).
5. Débito y crédito con `process_ledger_entry`, tipo `transfer`, referencias deterministas `transfer:<operation_id>:debit` y `transfer:<operation_id>:credit`. Si cualquiera devuelve `error`, lanza `RAISE`.
6. Inserta en `player_transfers` y devuelve `{ operation_id, amount_cents, sender_balance_after, recipient_name, recipient_id }`.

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
