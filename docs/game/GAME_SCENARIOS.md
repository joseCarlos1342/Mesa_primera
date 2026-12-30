# Registro de Escenarios de Juego — Mesa Primera

Documento vivo que registra cada escenario de comportamiento del motor de juego (`MesaRoom`), su lógica reglamentaria, estado de corrección y ejemplo paso a paso. Se actualiza cada vez que se corrige o agrega un escenario nuevo.

---

## Índice de Escenarios

E-018 corresponde a la confirmación de Saldos en `main`. La numeración de campaña de `beta1-demo` es independiente. Para identificar una incidencia, anotar también edición y commit.

El estado de cada escenario resume las pruebas del motor. Las versiones indican dónde se documentó el cambio. Consultar el [parte de publicación](../deployment/README.md#estado-de-la-campaña) antes de atribuirlo al entorno público. E-008 cuenta con ensayo local de recuperación. En el clon comercial también se verificaron [gracia en pique, banda, rotación, reposiciones y expulsión](../testing/TESTING.md#tres-mesas-simultáneas-y-moderación) para E-010 a E-013. Falta la validación en destino.

| ID | Fase | Escenario | Estado | Versión |
|----|------|-----------|--------|---------|
| E-001 | APUESTA_4_CARTAS | Paso sin juego → fold inmediato | ✅ Correcto | 0.7.0 |
| E-002 | APUESTA_4_CARTAS | Paso con juego → "Llevo Juego" (pique diferido) | ✅ Correcto | 0.7.0 |
| E-003 | APUESTA_4_CARTAS | Doble "Llevo Juego" → resolución por jerarquía y empate | ✅ Correcto | 4.0.0 |
| E-004 | APUESTA_4_CARTAS | Nadie tiene juego → pique al pozo principal | ✅ Correcto | 4.0.0 |
| E-005 | APUESTA_4_CARTAS | Cruzado — Mano reingresa tras apuesta de otro | ✅ Correcto | 0.7.0 |
| E-006 | APUESTA_4_CARTAS | Excepción 7 jugadores — cartas de Mano barajadas | ✅ Correcto | 0.7.0 |
| E-007 | APUESTA_4_CARTAS | Animación de recogida de cartas al naipe | ✅ Correcto | 0.7.1 |
| E-008 | Recovery | Recuperación tras caída del servidor | Reanudación automática verificada en local, activación pendiente | 4.6.0 candidata |
| E-009 | SHOWDOWN | Empate residual → división independiente de cada pozo | ✅ Correcto | 4.0.0 |
| E-010 | Mano activa | Expulsión administrativa y cancelación de mano | Expulsión y devolución verificadas en local. Si ya se pagó el principal, revisión manual | Por verificar en destino |
| E-011 | PIQUE | Banda y rotación de Mano del próximo chico | Banda y rotación verificadas con tres jugadores en local | 4.1.0 candidata |
| E-012 | COMPLETAR_DESCARTE | Reemplazos durante desconexión y bloqueo | Reposición tras reconexión verificada en local. El bloqueo por naipe insuficiente sigue en revisión | Por verificar en destino |
| E-013 | PIQUE | Desconexión, gracia y retiro sin banda | Reconexión en turno verificada en local. Vencimiento cubierto en motor y SQL | Por verificar en destino |
| E-014 | Transferencias desde la mesa | Envío fuera de mano activa | Interruptor apagado por defecto, piloto pendiente | Comercial |
| E-015 | LOBBY / STARTING | Saldo y participantes válidos al iniciar el chico | Regresiones automatizadas locales | Por verificar en destino |
| E-016 | PIQUE | Precio confirmado, reapertura y segunda botada | Regresiones automatizadas locales | Por verificar en destino |
| E-017 | APUESTA_4_CARTAS / JUEGO_VALIDACION | Aporte real, canto manual y liquidación confirmada | Candidato local | Por verificar en destino |
| E-018 | Fases de apuesta | Saldos con confirmación del importe | Regresiones automatizadas locales | Por verificar en destino |

---

## Recarga aprobada durante la espera o el juego

El [PR 30](https://github.com/joseCarlos1342/Mesa_primera/pull/30) conecta la aprobación del depósito con [WalletSync](../admin/ADMIN_TECHNICAL.md#admin-walletts). La mesa incorpora el movimiento confirmado sin salir, reiniciar la mano ni modificar lo ya apostado. En espera, la revisión vuelve a comprobar el saldo y las obligaciones pendientes antes de habilitar al jugador. Un rechazo o un fallo de confirmación no produce un crédito.

Las regresiones de `WaitingRoomBroke.test.ts`, `SupabaseWalletSync.test.ts` y `admin-wallet.test.ts` cubren el seguimiento en espera, la lectura paginada y el aviso tras la aprobación. En destino queda probar ambos recorridos con servicios integrados, incluida la pérdida del aviso.

## E-018 · Saldos con confirmación del importe

En main, el jugador ve «Saldos» durante la mano. Solo se habilita en su turno cuando puede aportar todas sus fichas en PIQUE, APUESTA_4_CARTAS, GUERRA, CANTICOS, GUERRA_JUEGO o GUERRA_LATERAL. Si ya hay un pique fijado, el importe debe ser igual o inferior a ese precio. La Mano respeta el mínimo al abrir.

El jugador confirma el importe completo o cancela. El motor comprueba de nuevo el turno, la decisión y las fichas en la cola de acciones. Una confirmación vencida o duplicada no inicia otro débito. La acción sigue el flujo de «voy» en PIQUE y de «resto» en las demás fases. Se conserva el requisito de recibo antes de mover las fichas.

## E-017: Aporte real y cierre confirmado en cuatro cartas

`voy` compara el nuevo total **tras** limitar el incremento al saldo. Si no supera el máximo se rechaza sin consumir turno; se puede igualar o ir de resto. Un aporte que agota el saldo marca resto incluso si igualó exactamente. Si sobra la porción de una única apuesta que nadie cubrió, la mesa bloquea las acciones de ese turno y espera el asiento inverso en el ledger antes de devolver fichas y avanzar.

En validación, **Igualar** aporta solo al principal, aunque el jugador tenga juego. Solo compiten por el pique quienes cantaron; gana el mejor juego según jerarquía, puntos y bono de Mano, no el primero en contestar. Reabrir no repite débitos. Si queda un exceso sin igualar, se devuelve al cierre de la apuesta, no por tener juego.

Las RPC estrictas conceden hasta 10 s por solicitud; un vencimiento no confirma que el dinero se haya movido ni que la operación haya revertido. El showdown intermedio expira a los 30 s. Un segundo cierre no repite pagos y la devolución sigue protegida hasta actualizar el aporte en memoria. El pique diferido no publica premios ni recoge manos hasta confirmar todos sus recibos; si se pagó solo una parte en SQL, queda en revisión manual. Esto no convierte el pago de varios ganadores en una única transacción.

**Pruebas:** `MesaRoom.test.ts`, `JuegoValidation.test.ts`, `SupabaseServiceExtended.test.ts` y `20261118030000_pique_remote_equivalent_e2e.test.sql`.

---

## E-016: Precio confirmado y turnos de reapertura en PIQUE

El primer Voy de La Mano fija el precio solo después del débito confirmado. Los siguientes igualan ese precio (también si omiten el importe) o aportan su saldo completo si no alcanza. Una oferta inválida no consume turno ni reloj. Un rechazo comprobado no mueve fichas ni pozos; saldo insuficiente retira al actor. Un acuse incierto se consulta repitiendo importe y referencia de la misma ronda; si no se confirma o hay conflicto, la mesa se bloquea para revisión. Ante reconexión se aplica el recibo al asiento recuperado; si la moderación ya está cancelando, su RPC decide la devolución desde el ledger. La captura de PIQUE conserva el aporte junto con el turno que quedó pendiente.

Se ofrece la reapertura a los pasadores provisionales que todavía conservan sus cartas. Una segunda botada en otro reparto devuelve las cartas y ya no permite reabrir ese asiento; si son del mismo palo, se muestran. La revelación cierra con `dismiss-reveal`, al vencer su reloj o cuando se retira el asiento de quien mostró, sin saltar al siguiente jugador. Un Paso que seguía en cola de la primera vuelta no cuenta como respuesta de la reapertura. Después de diez reinicios, si otro cierre exige reiniciar, se vuelve al lobby sin banda nueva y con devolución confirmada si había un único aporte.

**Pruebas**: `MesaRoom.test.ts`, `SupabaseServiceExtended.test.ts` y ensayo SQL local de recibo repetido, saldo insuficiente y dos conexiones.

---

## E-015: Validar saldo y quórum antes del reparto

La cuenta atrás vive en `LOBBY`. Todos los conectados que no esperan deben estar listos y cubrir el pique mínimo vigente; hacen falta tres en la primera mano y dos en las siguientes. Si sube el pique por votación o baja el saldo antes de comenzar, la cuenta atrás se cancela cuando deja de cumplirse esa condición. Un temporizador cancelado no puede iniciar otra partida.

Si todavía se cumple el quórum, un jugador que ya estaba desconectado al comenzar conserva su reserva pero espera el siguiente chico: no se incorpora al sorteo ni al roster de recuperación de esa mano. Esto no cambia la gracia de quien se desconecta **después** de entrar al reparto.

**Pruebas**: `SorteoStartingLeave.test.ts` y `MesaRoom.test.ts`. No se mueven fichas ni se cambia el reglamento de apuestas.

---

## E-014: Transferencias desde la mesa

**Regla**: un jugador solo transfiere desde la mesa fuera de una mano activa: en la sala de espera sin cuenta atrás, o cuando está en espera de la próxima partida. En cualquier otro momento la mesa responde «Podrás transferir cuando termine la mano». Mínimo $1.000 en múltiplos de $1.000, máximo $500.000; los límites diarios ($1.000.000 y 10 transferencias) los aplica la base.

**Motor**: `TransferCommand` valida, permite una transferencia en vuelo por usuario y llama a `transfer_from_table` con el `operationId` del cliente. No toca `player.chips`: `WalletSync` aplica el débito y el crédito leyendo el ledger (`transfer` es ya un movimiento externo), y el aviso `wallet_credit` actualiza al receptor en cualquier mesa. Mientras haya una transferencia en vuelo, la cuenta atrás no arranca la partida.

**Estado**: implementado con el interruptor `transfers_enabled` apagado (`20261205000000`). Diseño en `docs/finance/transferencias-protocolo.md`.

**Pruebas**: `TransferCommand.test.ts`, `WalletSync.test.ts`, `MesaRoom.test.ts` (`transfer handler`, regla de mano activa, cuenta atrás en espera), `SorteoStartingLeave.test.ts`; SQL `20261205000000_safe_player_transfers.test.sql` y `_races`.

---

## E-013: Gracia de reconexión durante PIQUE

**Conexión del asiento.** Un corte conserva el asiento y retira la conexión anterior. La petición de sincronización no cambia el titular. Aunque se reutilice el identificador del asiento, el motor rechaza mensajes y cierres del transporte sustituido. Una decisión que sigue en cola al cambiar la conexión se descarta antes de iniciar el cobro. Si el cobro ya empezó se conserva el procedimiento de confirmación del recibo.

Si una apuesta redujo el saldo por debajo del mínimo y el jugador vuelve sin token, la web comprueba si su cuenta tiene presencia reciente en esa mesa. Solo solicita recuperar la plaza existente. La presencia por sí sola no amplía los 60 segundos de gracia ni permite una entrada nueva. El motor exige que la plaza siga reservada y desconectada.

Al regresar, el titular recupera sus cartas y la opción de paso pendiente aunque su primera petición se haya adelantado a la validación. Quien espera la siguiente mano recibe la configuración sin cartas. Las [pruebas de la conexión privada](../../apps/game-server/src/rooms/__tests__/MesaRoomBoundaries.test.ts) comprueban esas condiciones y el [límite de sincronización](../security/mejoras_anti_colusion.md#13-peticiones-de-sincronización-de-la-mesa).

Un jugador desconectado conserva su lugar y no es convertido en pasador por esa desconexión durante la gracia de 60 segundos. Si es su turno, el temporizador se detiene y se reactiva al reconectar. Si vence la gracia, se retira sin agregarlo como pasador ni cobrarle banda por la desconexión; se continúa desde el siguiente asiento. La reapertura también espera al jugador desconectado que deba decidir.

Tras repartir PIQUE o seleccionar Mano, la transición espera a que vuelvan los participantes desconectados y conserva la protección del roster. Las pruebas focalizadas cubren turno, reconexión, vencimiento, reapertura y transiciones. El bloqueo y la identidad de reparto siguen siendo efímeros. La banda se liquida de forma durable con `settle_pique_restart` (ver E-011).

**Único voy desconectado**: si los demás pasan durante su gracia, se resuelve a su favor sin esperar (`MesaRoom.test.ts`: «resuelve a favor del voy desconectado dentro de su gracia»). Si vence la gracia con pique pendiente y la devolución no puede verificarse, la mesa se bloquea para revisión sin vaciar el pique ni pagar banda («al vencer gracia del único voy con pique pendiente bloquea si no puede verificar refund»). Los aportes y la operación se identifican por ronda (`piqueRoundNo`, `piqueContributions`), así que dos reinicios de la misma partida no comparten clave.

---

## E-012: Reemplazos durante desconexión

Un jugador desconectado que conserva su asiento durante la gracia de reconexión espera su turno sin consumir cartas; si vuelve, recibe solo sus reemplazos pendientes. El turno pertenece al participante del reparto, no a una nueva incorporación con el mismo `userId` o `deviceId`. Si el naipe no alcanza o una mano pendiente no suma cuatro con sus reposiciones, el motor bloquea antes de repartir. Si falta una carta entre entregas, conserva el pendiente y no avanza. El fondo ceremonial, en cambio, puede estar vacío: las manos completas pasan a Guerra sin carta del fondo. Los relojes de reposición y fondo solo avanzan una vez y para la generación vigente.

**Ensayo comercial local del 28 de diciembre.** En el [lote 14](../../e2e/qa-etapa3-lote14.spec.ts), cuatro jugadores descartan una, dos, tres y cuatro cartas. Se interrumpe el enlace de la Mano al empezar la reposición. En el momento de su reconexión el segundo todavía tiene dos cartas. La Mano conserva las tres retenidas y los cuatro jugadores completan su mano sin cartas compartidas. La prueba incluye el cierre y la conciliación del ledger. Esta interrupción de cliente se ensayó con el proceso del motor en marcha.

**Pruebas**: `ReemplazoDescartePhase.test.ts` cubre espera, reconexión, vencimiento, bloqueos, cambio de fase, finalización única y privacidad. El bloqueo actual vive en memoria; no acredita recuperación durable tras crash. Los demás repartos y la liquidación financiera siguen pendientes.

**Avance adicional local**: COMPLETAR, sorteo de Mano y reparto de PIQUE usan una referencia opaca de participante por reparto, transferida en ghost restore; una nueva incorporación con el mismo `userId` no la hereda. Durante el reparto se preserva el roster ante una retirada que requiere revisión. Estas referencias y el bloqueo no son durables. En la prueba privada anterior al protocolo 2, los descartes restantes y el reparto de reemplazos se registran en PostgreSQL (E-008, `20261203000000`); allí, si faltan cartas no se extrae ninguna y la mano queda en revisión manual.

La protección comienza en STARTING o BARAJANDO y se mantiene hasta la transición posterior al reparto. Los callbacks usan una generación efímera para rechazar timers anteriores incluso si la fase tiene de nuevo el mismo nombre. El ghost restore anónimo por `deviceId` se rechaza; la reconexión nativa con la reserva de Colyseus no usa ese criterio. El timeout de validación bloquea si no puede identificar inequívocamente al roster original. Estas medidas son locales y no resuelven la recuperación durable ni las apuestas en vuelo.

Ante salida voluntaria o vencimiento de gracia de un jugador con reemplazos pendientes, la sala bloquea antes de retirar su estado; no se resetea si el último jugador entra en gracia con reemplazos pendientes. `MesaRoom.test.ts` y `ConnectionManagerReconnection.test.ts` cubren esta preservación y el rechazo del reingreso durante revisión. El intervalo se detiene al observar el bloqueo. La salida de un jugador sin reemplazos pendientes no activa esta guarda.

La protección comienza en DESCARTE, antes de formar la cola de reemplazos. Si el jugador ya recibió todos sus reemplazos y no hay un aporte que preservar, puede salir mientras se reparten los de otro: sus cartas regresan al tope. Ante una salida con aporte principal registrado, o un pozo que queda sin participantes, la mesa conserva la evidencia y no paga ni devuelve en automático. Si se retira el actor antes de decidir y puede salir, el turno continúa desde el sucesor, aunque esté en gracia. La Mano se transfiere en el orden de asientos. Quienes esperan otro chico no descartan ni heredan el pozo.

---

## E-011: Banda y rotación del próximo chico

**Regla**: En el próximo chico después de cobrar banda, si el cobrador es el candidato en la rotación ordinaria de Mano, se elige al siguiente asiento conectado, que no esté en espera y pueda cubrir el pique mínimo. La exclusión no se conserva en el nuevo reparto, aunque conserve el mismo `gameId`. La transferencia de Mano activa dentro del chico no está afectada.

**Ejemplo**: con P1 de Mano y P2 cobrador, la rotación elige P3; en rotaciones posteriores P2 vuelve a ser elegible.

**Candidato local:** antes de ordenar la liquidación, la mesa espera la escritura confirmada del checkpoint con la clave de la operación. Si no se confirma, no ordena el pago. Tras el commit, repetir la misma operación devuelve el recibo anterior sin nuevos movimientos. Cada intento de liquidación se acota a 10 s; un vencimiento es incierto, no un rechazo. El recibo debe corresponder a la operación y cuadrar devolución, banda y deuda. Un bloqueo nuevo, la retirada definitiva de un involucrado o la detección de un movimiento externo de su billetera durante la liquidación conservan el pozo y la evidencia: no se incorpora un acuse tardío ni se vuelve a repartir. Si moderación confirma la cancelación, sus saldos se aplican desde el ledger. Una liquidación pendiente de pique sigue requiriendo revisión manual en E-008.

**Pruebas**: `MesaRoom.test.ts` (tarifas, deuda, recibo discrepante y tardío, restauración de auto-dispose, retirada durante la liquidación y rotación); `ConnectionManagerReconnection.test.ts` (remapeo del pasador); SQL con dos rondas de un `gameId` y pruebas de carreras de liquidación/cobro de deuda.

---

## E-010: Expulsión o cierre administrativo durante una mano

El cierre de sala usa la misma cancelación que la expulsión, sin señalar a ningún jugador como infractor. En el lobby el motor puede desconectar directamente. Con una mano abierta, primero debe confirmar la devolución de los aportes pendientes. Conserva la banda y los premios ya liquidados. Si el resultado es incierto, la sala queda para revisión y no se desconecta por la orden de cierre.

El identificador de moderación distingue el lobby del reparto, aunque se aborte el pique y el contador vuelva a cero. Si se pierde el acuse, solo se puede reintentar la misma operación con el mismo jugador y motivo. La orden de cierre no sustituye a una expulsión pendiente. El recibo se comprueba en PostgreSQL y en el motor. El cierre espera la confirmación del final de la mano antes de desconectar.

La pausa detiene el juego y conserva el tiempo restante. Una orden vinculada a la mano anterior se rechaza. El administrador puede reanudar la mano actual sin abrir otra.

**Regla aprobada**: cancelar la mano, retirar al infractor y devolver los aportes pendientes a sus contribuyentes. Los premios ya pagados son definitivos; la banda no se devuelve. Si un pozo está parcialmente pagado, repartir su remanente bruto proporcionalmente, con centavos sobrantes asignados de forma determinista. Si no es posible reconstruirlo con certeza, bloquear y remitir a revisión manual.

**Estado actual: implementado con cierre por revisión manual.** `admin:kick`, `admin:ban` y la retirada por mandato de sanción, fuera de `LOBBY`, llaman a `MesaRoom.cancelActiveHand`. La mesa se congela, espera a que termine la acción en curso y pide a `cancel_active_hand` (`20261201010000`) que, en una transacción: devuelva a cada jugador sus apuestas de la partida menos las devoluciones previas, sin incluir la banda; registre la cancelación en `game_hand_cancellations` (solo inserción, sin lectura para clientes ni admin); cierre la partida; y haga que el guard del ledger rechace cualquier movimiento tardío de esa partida, salvo el cobro posterior de deudas de banda. Las fichas de la mesa toman el saldo vigente del ledger, no una suma en memoria. Solo después se retira al jugador (su sesión vigente, aunque se haya reconectado) y la mesa vuelve al lobby. Un reintento devuelve el mismo recibo sin mover dinero; dos órdenes simultáneas comparten la misma cancelación. Si otro proceso bloquea la mesa mientras tanto, su bloqueo se respeta.

**Pique ya pagado (`20261202000000`):** si el pique se pagó y el pozo principal no, el pique es definitivo y se devuelven solo los aportes al pozo principal. Se exige que el pique cuadre exactamente: sus apuestas (`pique:<partida>:<ronda>:bet`) menos sus devoluciones de reinicio igualan el bruto de sus premios (`pique-`, `early-end-pique-`, `pique-apuesta4-`, `pique-split-` y `pique-showdown-`); si no, revisión manual. Si el pique no se pagó, también se devuelve a quien lo aportó.

**Límite:** si se pagó algún premio o comisión del pozo principal (o un pago de cierre como `refund-solo-*`), la base no puede reconstruir el remanente de cada pozo lateral: no mueve dinero, responde `manual_review` y la mesa queda bloqueada con el jugador dentro. Lo mismo ocurre ante un incidente de recovery, un rechazo o una respuesta incierta; en este último caso el admin puede reintentar con la misma operación. El reparto proporcional de un pozo principal pagado a medias exige registrar la composición de los pozos y sigue pendiente.

La pantalla de espectador mantiene deshabilitada la sanción y remite a `/admin/users`. La acción genérica `createSanction` sigue disponible allí: **no hay un bloqueo global**. Una sanción aplicada desde Usuarios durante una mano no retira al jugador por sí sola.

Cuando el servidor cierra la conexión del jugador con el código 4403 (asiento ya no reconocido: retirada en lobby o reingreso rechazado), la mesa libera la sesión local, no reintenta y muestra «Ya no ocupas un asiento en esta mesa». No atribuye la salida a un administrador, porque el mismo código se usa en otros casos.

**Pruebas**: `20261201010000_cancel_active_hand.test.sql` (devoluciones netas sin banda, saldos del recibo, idempotencia, guard tardío, deuda de banda cobrable después, pozo pagado y neto negativo → revisión sin escrituras; cinco mutaciones detectadas); `MesaRoom.test.ts` (cancelación confirmada, revisión, incierto con reintento, órdenes simultáneas, bloqueo ajeno, espera de la cola, del pique y de apuestas de validación con tope); `AdminCommand.test.ts` cubre cancelar antes de retirar y no retirar si no se confirma; `ConnectionManagerReconnection.test.ts` conserva la cobertura de retirada en lobby; `spectate/[roomId]/__tests__/page.test.tsx` cubre el control deshabilitado y el aviso; `play/[id]/__tests__/page.test.tsx` cubre el cierre 4403. `20261201010001_cancel_active_hand_races.test.sql` prueba con dos conexiones: apuesta que llega durante la cancelación (rechazada), apuesta ya dentro (incluida en la devolución), premio ya dentro (revisión manual) y premio tardío (rechazado); quitar el `FOR UPDATE` lo detecta. Falta probar la cancelación con servicios reales. `20261202000000_cancel_hand_after_pique.test.sql` cubre pique pagado, repartido y tras reinicio, descuadrado y pendiente.

---

## E-001: Paso Sin Juego → Fold Inmediato

**Fase**: APUESTA_4_CARTAS  
**Regla**: Cuando un jugador pasa la apuesta principal y NO tiene juego (mano tipo `NINGUNA`), sale inmediatamente de la mano. Sus cartas se recogen al naipe.

**Lógica del servidor**:
1. `evaluateHand(player.cards)` → tipo `NINGUNA`
2. `player.isFolded = true`, `player.hasActed = true`
3. `collectPlayerCards()` → cartas devueltas al deck, `cardCount = 0`
4. Broadcast `fold-return-cards` → cliente anima cartas volando al naipe

**Ejemplo**:
```
Mesa: 3 jugadores (P1=Mano, P2, P3)
Cartas: P1=PRIMERA, P2=NINGUNA, P3=NINGUNA

1. P1 apuesta $500k
2. P2 pasa → NINGUNA → fold inmediato, cartas recogidas
3. P3 pasa → NINGUNA → fold inmediato, cartas recogidas
4. P1 queda solo → showdown/resolución
```

**Tests**: `P2/P3 sin juego pasan → fold inmediato, cartas recogidas al naipe`

---

## E-002: Paso Con Juego → "Llevo Juego" (Pique Diferido)

**Fase**: APUESTA_4_CARTAS  
**Regla**: Cuando un jugador pasa ante una apuesta que no igualó y sí tiene juego (PRIMERA, CHIVO o SEGUNDA), el servidor le ofrece cantar. Si canta explícitamente, sale del principal y compite por el pique diferido. Si no canta o se agota el tiempo, **el servidor no canta por él**. Solo el CHIVO puede conservar sus cartas sin mostrarlas y seguir en el principal por lo que ya cubrió; con aporte cero conserva cartas pero no disputa ese pozo. No iguala automáticamente ni reclama el pique. Con otro juego, se bota y devuelve sus cartas.

**Lógica del servidor**:
1. `evaluateHand(player.cards)` → tipo ≠ `NINGUNA`
2. Servidor envía `paso-juego-choice` al jugador
3. Si responde `llevaJuego: true`:
   - `player.isFolded = true` (fuera del pozo principal)
   - `player.passedWithJuego = true` (compite por pique)
   - `player.revealedCards = player.cards` (Board muestra face-up, dimmed)
   - Broadcast `pique-fold-reveal` → cliente puede mostrar overlay
   - Ronda de apuestas **continúa** (pique diferido)
4. Al terminar la fase → `resolvePiqueAfterApuesta4()` resuelve el pique

**Ejemplo**:
```
Mesa: 3 jugadores (P1=Mano, P2, P3)
Cartas: P1=PRIMERA, P2=PRIMERA, P3=NINGUNA

1. P1 apuesta $500k
2. P2 pasa → tiene juego → "Llevo Juego"
   → isFolded=true, passedWithJuego=true
   → Board muestra cartas de P2 boca arriba (dimmed)
3. P3 pasa → NINGUNA → fold inmediato
4. P1 queda solo en pozo principal
5. Resolución de pique: P2 gana el pique (único contestant)
6. Cartas de P2 recogidas al naipe
```

**Tests**: `P2 con juego Llevo → sale de pozo principal, compite solo por pique`

---

## E-003: Doble "Llevo Juego" → Resolución por Jerarquía

**Fase**: APUESTA_4_CARTAS  
**Regla**: Cuando 2+ jugadores pasan con juego, ambos compiten solo por el pique. La resolución compara jerarquía y puntos con la misma regla del showdown: `SEGUNDA > CHIVO > PRIMERA`; La Mano activa recibe `+1` y un empate residual divide el pique.

**Lógica del servidor**:
1. Ambos jugadores: `isFolded=true`, `passedWithJuego=true`, `revealedCards=cartas`
2. Ronda de apuestas continúa entre jugadores activos
3. Al terminar → `resolvePiqueAfterApuesta4()`:
    - Compara combinación y puntos mediante `resolveHandWinners()`
    - Aplica `+1` a La Mano activa
    - `payApuesta4Pique()` liquida con 5% de rake y espera todos los recibos (E-017)
   - **Todos** los contestants: `revealedCards=""`, `collectPlayerCards()` → animación

**Ejemplo**:
```
Mesa: 3 jugadores (P1=Mano, P2, P3)
Cartas: P1=PRIMERA, P2=CHIVO, P3=PRIMERA

1. P1 apuesta $500k
2. P2 pasa → "Llevo Juego" (CHIVO)
3. P3 pasa → "Llevo Juego" (PRIMERA)
4. P1 queda solo en pozo principal
5. Resolución pique: CHIVO > PRIMERA → P2 gana el pique
6. Cartas de P2 Y P3 recogidas al naipe (ambos, no solo ganador)
```

**Tests**: `P2 y P3 ambos con juego → pique resuelto por jerarquía al final`

---

## E-004: Nadie Tiene Juego → Pique Al Pozo Principal

**Fase**: APUESTA_4_CARTAS  
**Regla**: Cuando nadie reclama juego, el pique no se adjudica por defecto: se suma al pozo principal. La Mano conserva sus cartas porque sigue activa.

**Lógica del servidor**:
1. Ningún jugador tiene `passedWithJuego = true` → `contestants.length === 0`
2. `state.pot += state.piquePot`
3. **NO** se llama `collectPlayerCards(manoId)` — Mano sigue jugando
4. `piquePot` se reinicia a 0 y el pozo se liquida en el showdown
5. Si hubo apuestas principales, el pique aumenta solo el primer nivel y conserva sus elegibles. Si no hubo apuestas principales, el pique integrado es el único pozo. No se liquida como un lateral adicional.

**Ejemplo**:
```
Mesa: 3 jugadores (P1=Mano, P2, P3)
Cartas: P1=PRIMERA, P2=NINGUNA, P3=NINGUNA
Pique: $300k

1. P1 apuesta $500k
2. P2 pasa → NINGUNA → fold, cartas recogidas
3. P3 pasa → NINGUNA → fold, cartas recogidas
4. Pique → se suma al pozo principal; el showdown determina el ganador
5. P1 conserva sus cartas → showdown (solo queda él)
```

**Tests**: `nadie tiene juego → pique se suma al pozo principal`

---

## E-009: Empate Residual → División De Cada Pozo

**Candidato, sin publicar:** después del descarte, si el jugador de resto tiene juego, su turno de `DECLARAR_JUEGO` no tiene reloj. Solo ve «Llevo juego». Su pulsación explícita confirma y muestra sus cartas; no abre `PIQUE_REVEAL`. El servidor vuelve a enviar la opción privada al sincronizar el propio asiento. Ver regresiones «H2» en `MesaRoom.test.ts` y «Llevo juego» en `ActionControls.test.tsx`.

**H2 · principal y un lateral entre dos rivales:** con aportes de 100/300/300 y A de resto como único declarante, se reservan 300 para A y B/C disputan 400 en `GUERRA_LATERAL`. Si ambos muestran, se compara por puntos. Si B (Mano) quiere mostrar y C sube 100, B vuelve a decidir: igualar mantiene abierta la ronda con lateral de 600; pasar devuelve los 100 no igualados y ambos muestran por 400. A no vuelve a apostar. La mesa separa ambos importes en pantalla.

Antes de los premios se exige un checkpoint privado no reanudable con el plan desglosado. Se usan referencias por partida, pozo y usuario; si falta un recibo, no se acreditan fichas en sala ni se devuelven aportes en automático. No se trata de un pago atómico de toda la mano: si un premio se confirmó antes del fallo, el caso se envía a revisión. Rivales o niveles fuera de este caso no se liquidan por esta rama.

**Fase**: SHOWDOWN
**Regla**: Si los jugadores comparten categoría y puntos después de aplicar el bono de La Mano, todos son ganadores del pozo para el que son elegibles. El rake se calcula sobre el pozo completo y el neto se divide entre ellos.

**Aportes de retirados, protección candidata:** un retirado financia los niveles que cubrió, pero no puede ganarlos. Si su salida en cuatro cartas, validación, revelación de pique/fondo o durante un showdown con el principal pendiente borraría el aporte, se conserva el asiento para revisión. Con 100/300/300/300 y el cuarto retirado, se conservan los niveles de 400 y 600. Antes de un premio, devolución de exceso o cierre, si el bruto no coincide con los aportes conocidos más el pique integrado trazado, la mano queda en revisión: no se paga ni se devuelve un importe dudoso y no se inventa la elegibilidad de un asiento perdido. Ver «ID-22» en `PotManager.test.ts` y `MesaRoom.test.ts`.

**Niveles sin elegibles o pique sin resolver:** no se adjudica solo una parte ni se entrega el lateral al único activo que no lo cubrió. La mesa conserva la mano y los importes en revisión antes de iniciar la liquidación. Un pique que sigue separado en el showdown final no se entrega al ganador del último lateral. La resolución separada del pique reclamado sigue siendo la del showdown intermedio (E-003). Ver «ID-23» en `MesaRoom.test.ts`.

**Reintento del premio (ID-27).** Cada pago de un pozo tiene su propia referencia. Los ganadores de un empate reciben referencias distintas. Al repetir una referencia con el mismo titular y los mismos datos, [la función de liquidación del motor](../../supabase/migrations/20261229123038_validar_recibo_premio.sql) devuelve el recibo original y conserva el saldo actual, incluso si hubo otros movimientos. Una comisión de cero solo requiere el abono del premio. Después del cierre solo se puede recuperar el recibo de un pago ya confirmado.

Si cambia el ganador de una misma referencia en la partida, falta parte del recibo o la comisión figura antes del abono, el servidor conserva el pozo y las fichas de la mesa para revisión. Se emite una alerta de liquidación. Si falla la escritura de un premio nuevo, se revierte esa operación completa. Los pagos ya confirmados de otros pozos siguen vigentes.

Las [pruebas de recibos](../../supabase/tests/20261229123038_validar_recibo_premio.test.sql) y la [prueba con dos conexiones](../../supabase/tests/20261229123038_validar_recibo_premio_races.test.sql) verifican saldos, orden, reintentos y reversión. El [escenario ID-27 con PostgreSQL](../../apps/game-server/src/rooms/__tests__/recovery-e2e.pg.test.ts) comprueba el bloqueo del cierre y la alerta de la mesa.

En la edición comercial, el [adaptador para clientes anteriores](../../supabase/migrations/20261229125133_compatibilidad_premio_comercial.sql) verifica los antiguos recibos netos sin alterarlos. Para pagos nuevos usa la referencia de la partida y la misma liquidación del motor. El pago de toda la partida y el reparto por ganador se excluyen mutuamente, incluso si dos clientes los solicitan a la vez. Los premios individuales de un empate siguen admitiendo varias referencias. Si el bruto de un pago nuevo supera el límite de un entero de 32 bits, se requiere revisión. La firma anterior se mantiene deshabilitada en Beta 1.

**Comisión por pozo:** se cobra el 5 % sobre lo ganado, es decir, el bruto del pozo menos lo que aportaron sus ganadores (su apuesta se recupera sin comisión). Se calcula una sola vez por pozo, se redondea hacia arriba al peso de 100 centavos y solo después se reparte el neto y la comisión entre los ganadores. El centavo sobrante va a los primeros asientos elegibles, no al orden de respuesta ni de inserción. El plan completo se valida antes de mostrar, mover fichas o pedir la RPC: si algún ganador quedaría con menos de un centavo de neto, o la suma por usuario excede el máximo del ledger, se bloquea para revisión sin pagar una parte. Un pozo de cero se cierra sin emitir un premio cero. Decisión del dueño del producto (2026-12-07); aplica también al pique. Ver «ID-24» en `MesaRoom.test.ts` y `PotManager.test.ts`.

**Ejemplos**:
```
Caso A — dos jugadores no Mano:
P1: As-2-3-4 de Oros = Segunda de 55
P2: As-2-3-4 de Copas = Segunda de 55
Resultado: ambos ganan y comparten el pozo.

Caso B — La Mano alcanza al rival:
La Mano: As-2-3-4 de Oros = 55 + 1 = 56
P2: As-2-3-5 de Copas = Segunda de 56
Resultado: ambos ganan y comparten el pozo.
```

**Lógica del servidor**:
1. `resolveHandWinners()` evalúa categoría y puntos con el bono de La Mano.
2. `splitAmount()` divide el neto en el orden de asientos elegibles.
3. El mismo procedimiento se aplica por separado a cada side pot.

**Tests**: `combinations.test.ts` y `MesaRoom.test.ts` cubren ambos casos y verifican que la suma de participaciones sea igual al neto del pozo.

---

## E-005: Cruzado — Mano Reingresa

**Fase**: APUESTA_4_CARTAS  
**Regla**: Cuando la Mano pasa (check, con `currentMaxBet=0`) y luego otro jugador apuesta, la Mano recibe el turno de vuelta para igualar, subir o pasar definitivamente.

**Lógica del servidor**:
1. Mano pasa con `currentMaxBet=0` → check (no fold)
2. P2 apuesta → `currentMaxBet > 0`
3. P3 responde (iguala/sube/pasa)
4. `advanceTurnBetting()` detecta `Mano.roundBet < currentMaxBet` + `hasActed=true` → le devuelve el turno
5. Mano puede: igualar (→ DESCARTE), subir (→ ciclo continúa), pasar definitivo (→ fold)

**Ejemplo**:
```
Mesa: 3 jugadores (P1=Mano, P2, P3)

1. P1 pasa (check, maxBet=0)
2. P2 apuesta $500k
3. P3 iguala
4. Turno vuelve a P1 (roundBet=0 < maxBet=500k)
5a. Si P1 iguala → DESCARTE (P1 descarta primero)
5b. Si P1 sube a $1M → turno a P2
5c. Si P1 pasa definitivo → fold (si tiene juego, se le pregunta "Llevo Juego")
```

**Tests**: `Mano recibe turno de vuelta`, `Mano iguala tras reentrada → DESCARTE`, `Mano sube tras reentrada → P2 responde`, `Mano pasa definitivamente → P2 gana pozo`, `P3 con juego muestra inmediatamente al pasar`

---

## E-006: Excepción de 7 Jugadores

**Fase**: APUESTA_4_CARTAS  
**Regla**: Cuando hay exactamente 7 jugadores sentados y la Mano pasa definitivamente, sus cartas se **barajan** antes de colocarse sobre el naipe. Con menos de 7 jugadores, las cartas van en orden original.

**Lógica del servidor**:
1. `collectPlayerCards(playerId, shuffle=true)` cuando `seatOrder.length === 7` y `wasMano === true`
2. Fisher-Yates shuffle sobre las cartas antes de `deck.push()`
3. Para otros jugadores o mesas < 7: `shuffle=false`

**Ejemplo**:
```
Mesa: 7 jugadores, P1=Mano
Cartas P1: 02-O,03-O,05-O,04-C

1. P1 pasa definitivo (no tiene juego)
2. Cartas se barajan: [04-C,02-O,05-O,03-O] (orden aleatorio)
3. Se colocan sobre el naipe barajadas
4. Broadcast fold-return-cards → animación

En mesa de 3 jugadores:
1. P1 pasa definitivo → cartas van al naipe en orden: 02-O,03-O,05-O,04-C
```

**Tests**: `7 jugadores: Mano pasa → cartas barajadas`, `menos de 7: cartas NO se barajan`

---

## E-007: Animación de Recogida de Cartas al Naipe

**Fase**: Cualquiera (client-side)  
**Regla**: Cuando el servidor recoge las cartas de un jugador (`collectPlayerCards`), el cliente debe animar visualmente las cartas volando desde el asiento del jugador hasta el naipe central.

**Lógica client-side**:
1. Servidor: `setPlayerCards("") → cardCount=0` + broadcast `fold-return-cards`
2. `page.tsx`: crea `CustomEvent('animate-discard')` con cartas faceDown
3. `AnimationLayer.tsx`: calcula posiciones `seat → deck-center` vía `getBoundingClientRect()`
4. Framer Motion anima `m.div` con `duration: 0.5s`, easing `[0.25, 1, 0.5, 1]`
5. Auto-cleanup a 600ms

**Board rendering**:
- `revealedCards` poblado → cartas boca arriba (dimmed si `isFolded`)
- `cardCount > 0` sin `revealedCards` → dorsos de cartas (pila colapsada si `isFolded`)
- `cardCount = 0` → nada renderizado

**Bugs corregidos en v0.7.1**:
- Cartas de perdedores del pique no se recogían (solo las del ganador)
- Mano perdía cartas al ganar pique por defecto
- `revealedCards` no se establecía en "Llevo Juego" de APUESTA_4_CARTAS
- Board solo mostraba face-up en fases SORTEO_MANO/SHOWDOWN

**Tests**: assertions de `revealedCards`, `cards=""`, `cardCount` en todos los escenarios anteriores

---

## E-008: Crash Recovery con Roster Bloqueado

**Estado local.** La migración [20261228185048](../../supabase/migrations/20261228185048_automatic_game_recovery.sql) y la variable del motor `MESA_AUTOMATIC_RECOVERY=true` habilitan esta ruta. El valor predeterminado conserva la revisión manual. La reconexión individual de 60 segundos sigue siendo independiente.

**Cuándo se puede recuperar.** El motor guarda las cartas, el mazo, las apuestas, los asientos y el turno al entrar en una decisión estable de `PIQUE`, `APUESTA_4_CARTAS`, `DESCARTE`, `CANTICOS`, `DECLARAR_JUEGO`, `GUERRA`, `GUERRA_JUEGO` o `PIQUE_REVEAL`. PostgreSQL registra en la misma transacción la versión, el hash y la evidencia de saldos, aportes y secuencias del ledger. Al arrancar se cotejan los 28 naipes, el SHA-256 del contenido, el grupo original y la evidencia financiera.

**Reinicio del motor.** Con la recuperación activa y una captura de una fase compatible, el apagado detiene el reloj antes de desconectar a los jugadores. Espera la escritura pendiente y conserva los asientos hasta el relevo o el vencimiento normal de su reserva en la base. El cierre de los transportes por el servidor no expulsa jugadores ni modifica la captura, incluso si había una reconexión de 60 segundos en curso. Al arrancar se vuelven a comprobar la mano y los movimientos.

**Cierre con devolución.** Si el abandono de la mesa activa la devolución ordinaria, el motor confirma los recibos del pozo principal y del pique por separado. Antes de publicar los saldos y volver a la sala de espera, comprueba los aportes y confirma el cierre de la partida en la base, incluso con cero apuestas. Si falta una confirmación, la mesa se bloquea para revisión. El siguiente arranque descarta las partidas ya cerradas.

**Regreso de los jugadores**

1. El servicio abre un incidente por partida. Repetir la apertura conserva el plazo original de 120 segundos. Solo el proceso con reserva vigente puede crear y publicar la sala privada en Colyseus.
2. La página busca la sala por identidad y reintenta si el servidor todavía está iniciando. Si pierde la conexión durante la espera, el jugador recupera la cuenta regresiva original. Si abre el enlace en otra pestaña sin token, puede recuperar su plaza aunque el pique haya reducido su saldo por debajo del mínimo de entrada. El motor verifica que la plaza reservada sea suya. Cada reserva de 60 segundos permite sustituir la conexión sin crear otra plaza ni ampliar el plazo del incidente. Cada cliente recibe sus propias cartas. La mesa rechaza espectadores, cuentas ajenas y acciones mientras espera.
3. Cuando todos tienen conexión abierta, PostgreSQL valida el orden de los asientos, vuelve a conciliar la captura y confirma la reanudación en una transacción. La mesa recupera el turno. En `DECLARAR_JUEGO` se respeta el canto sin reloj del jugador con juego y sin fichas.
4. La mano continúa en `MesaRoom`, incluido botarse con `paso` en descarte, repartir reemplazos, revelar la carta del fondo, apostar y pagar. Las escrituras de la partida recuperada requieren el propietario, la sala y la generación vigentes. El servidor anterior pierde el permiso de escribir, pagar y cerrar.
5. Si la sala reanudada cae de nuevo, el servicio detecta el vencimiento de ambos permisos y vuelve a abrir la espera desde la última captura confirmada. Los temporizadores de una generación anterior no pueden devolver apuestas de una partida ya reanudada.

**Si falta alguien.** Al vencer, `expire_verified_game` calcula el aporte neto pendiente por usuario a partir del ledger, excluye la banda y sus cobros pendientes, acredita mediante `process_ledger_entry` y cierra la partida. Cada recibo usa el UUID derivado de `recovery-refund:<gameId>:<userId>`. Si falla un crédito se revierte el lote entero. Dos solicitudes simultáneas se ordenan bloqueando primero la partida y después el incidente. Ambas reciben el mismo resultado y los reintentos conservan los recibos existentes.

**Revisión manual.** Se mantiene para las capturas antiguas sin sello, una fase incompatible, una liquidación pendiente, premios ya iniciados o una diferencia de inventario, identidad, versión financiera o saldo. Un cambio posterior de secuencia invalida la prueba aunque el saldo vuelva al mismo importe. La recuperación parte de la última captura estable confirmada. Las animaciones y las operaciones sin confirmación requieren especial atención.

**Recibo del jugador.** Al cerrar la sala de espera, la web consulta [`read_my_recovery_receipt`](../../supabase/migrations/20261229035800_player_recovery_receipt.sql) con la sesión del jugador. Solo una cancelación por vencimiento con partida terminada acredita el cierre. El importe requiere un recibo completado y el crédito correspondiente de la misma cuenta, partida, operación y cuantía. Si el reloj llega a cero sin confirmación, la pantalla ofrece ver movimientos o volver a las mesas sin anunciar un abono.

**Pruebas.** El [ensayo local](../testing/TESTING.md#e2e-de-recuperación-tras-una-caída) verifica las ocho fases, dos caídas, el relevo entre procesos, la pérdida del acuse de reanudación, el pago final y la devolución con un ausente. El [ensayo en Chromium](../testing/TESTING.md#caída-y-reinicio-con-tres-o-siete-jugadores-en-chromium) corta el motor tras el primer pique y comprueba la cuenta regresiva, las cartas y el turno con la mesa llena. El [contrato SQL](../../supabase/tests/20261228185048_automatic_game_recovery.test.sql) cubre permisos, visibilidad, plazo, reversión e idempotencia. La [prueba del recibo](../../supabase/tests/20261229035800_player_recovery_receipt.test.sql) comprueba la separación entre cuentas y rechaza un débito como prueba de devolución.

La ruta privada de `RecoveredDiscardRoom` de las migraciones `20261122010000` a `20261203000000` permanece como prueba de compatibilidad. Sus recibos parciales no autorizan pagos ni publican una mesa.
