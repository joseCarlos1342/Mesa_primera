# Registro de Escenarios de Juego — Mesa Primera

Documento vivo que registra cada escenario de comportamiento del motor de juego (`MesaRoom`), su lógica reglamentaria, estado de corrección y ejemplo paso a paso. Se actualiza cada vez que se corrige o agrega un escenario nuevo.

---

## Índice de Escenarios

| ID | Fase | Escenario | Estado | Versión |
|----|------|-----------|--------|---------|
| E-001 | APUESTA_4_CARTAS | Paso sin juego → fold inmediato | ✅ Correcto | 0.7.0 |
| E-002 | APUESTA_4_CARTAS | Paso con juego → "Llevo Juego" (pique diferido) | ✅ Correcto | 0.7.0 |
| E-003 | APUESTA_4_CARTAS | Doble "Llevo Juego" → resolución por jerarquía y empate | ✅ Correcto | 4.0.0 |
| E-004 | APUESTA_4_CARTAS | Nadie tiene juego → pique al pozo principal | ✅ Correcto | 4.0.0 |
| E-005 | APUESTA_4_CARTAS | Cruzado — Mano reingresa tras apuesta de otro | ✅ Correcto | 0.7.0 |
| E-006 | APUESTA_4_CARTAS | Excepción 7 jugadores — cartas de Mano barajadas | ✅ Correcto | 0.7.0 |
| E-007 | APUESTA_4_CARTAS | Animación de recogida de cartas al naipe | ✅ Correcto | 0.7.1 |
| E-008 | Recovery | Recuperación tras caída del servidor | Revisión manual; reanudación automática no habilitada | Sin publicar |
| E-009 | SHOWDOWN | Empate residual → división independiente de cada pozo | ✅ Correcto | 4.0.0 |
| E-010 | Mano activa | Expulsión administrativa y cancelación de mano | Cancelación con devolución, también tras pagar el pique; pozo principal pagado → revisión manual | Sin publicar |
| E-011 | PIQUE | Banda y rotación de Mano del próximo chico | Liquidación local con checkpoint previo; falta staging | 4.1.0 candidata |
| E-012 | COMPLETAR_DESCARTE | Reemplazos durante desconexión y bloqueo | ⚠️ Avance local; revisión durable pendiente | Sin publicar |
| E-013 | PIQUE | Desconexión, gracia y retiro sin banda | ⚠️ Avance local; validación integral pendiente | Sin publicar |

---

## E-014: Transferencias desde la mesa

**Regla**: un jugador solo transfiere desde la mesa fuera de una mano activa: en la sala de espera sin cuenta atrás, o cuando está en espera de la próxima partida. En cualquier otro momento la mesa responde «Podrás transferir cuando termine la mano». Mínimo $1.000 en múltiplos de $1.000, máximo $500.000; los límites diarios ($1.000.000 y 10 transferencias) los aplica la base.

**Motor**: `TransferCommand` valida, permite una transferencia en vuelo por usuario y llama a `transfer_from_table` con el `operationId` del cliente. No toca `player.chips`: `WalletSync` aplica el débito y el crédito leyendo el ledger (`transfer` es ya un movimiento externo), y el aviso `wallet_credit` actualiza al receptor en cualquier mesa. Mientras haya una transferencia en vuelo, la cuenta atrás no arranca la partida.

**Estado**: implementado con el interruptor `transfers_enabled` apagado (`20261205000000`). Diseño en `docs/finance/transferencias-protocolo.md`.

**Pruebas**: `TransferCommand.test.ts`, `WalletSync.test.ts`, `MesaRoom.test.ts` (`transfer handler`, regla de mano activa, cuenta atrás en espera), `SorteoStartingLeave.test.ts`; SQL `20261205000000_safe_player_transfers.test.sql` y `_races`.

---

## E-013: Gracia de reconexión durante PIQUE

Un jugador desconectado conserva su lugar y no es convertido en pasador por esa desconexión durante la gracia de 60 segundos. Si es su turno, el temporizador se detiene y se reactiva al reconectar. Si vence la gracia, se retira sin agregarlo como pasador ni cobrarle banda por la desconexión; se continúa desde el siguiente asiento. La reapertura también espera al jugador desconectado que deba decidir.

Tras repartir PIQUE o seleccionar Mano, la transición espera a que vuelvan los participantes desconectados y conserva la protección del roster. Las pruebas focalizadas cubren turno, reconexión, vencimiento, reapertura y transiciones. El bloqueo y la identidad de reparto siguen siendo efímeros. La banda se liquida de forma durable con `settle_pique_restart` (ver E-011).

**Único voy desconectado**: si los demás pasan durante su gracia, se resuelve a su favor sin esperar (`MesaRoom.test.ts`: «resuelve a favor del voy desconectado dentro de su gracia»). Si vence la gracia con pique pendiente y la devolución no puede verificarse, la mesa se bloquea para revisión sin vaciar el pique ni pagar banda («al vencer gracia del único voy con pique pendiente bloquea si no puede verificar refund»). Los aportes y la operación se identifican por ronda (`piqueRoundNo`, `piqueContributions`), así que dos reinicios de la misma partida no comparten clave.

---

## E-012: Reemplazos durante desconexión

Un jugador desconectado que conserva su asiento durante la gracia de reconexión espera su turno sin consumir cartas; si vuelve, recibe sus reemplazos. Si fue retirado, el reparto se detiene para revisión sin extraer su carta. Un callback obsoleto, bloqueado o fuera de fase no reparte ni completa la fase dos veces. El `deviceId` no identifica por sí solo al destinatario anónimo.

**Pruebas**: `ReemplazoDescartePhase.test.ts` cubre espera, reconexión, vencimiento, bloqueos, cambio de fase, finalización única y privacidad. El bloqueo actual vive en memoria; no acredita recuperación durable tras crash. Los demás repartos y la liquidación financiera siguen pendientes.

**Avance adicional local**: COMPLETAR, sorteo de Mano y reparto de PIQUE usan una referencia opaca de participante por reparto, transferida en ghost restore; una nueva incorporación con el mismo `userId` no la hereda. Durante el reparto se preserva el roster ante una retirada que requiere revisión. Estas referencias y el bloqueo no son durables. En la vía de recuperación tras caída, los descartes restantes y el reparto de reemplazos se registran en PostgreSQL (E-008, `20261203000000`); allí, si faltan cartas no se extrae ninguna y la mano queda en revisión manual.

La protección comienza en STARTING o BARAJANDO y se mantiene hasta la transición posterior al reparto. Los callbacks usan una generación efímera para rechazar timers anteriores incluso si la fase tiene de nuevo el mismo nombre. El ghost restore anónimo por `deviceId` se rechaza; la reconexión nativa con la reserva de Colyseus no usa ese criterio. El timeout de validación bloquea si no puede identificar inequívocamente al roster original. Estas medidas son locales y no resuelven la recuperación durable ni las apuestas en vuelo.

Ante salida voluntaria o vencimiento de gracia de un jugador con reemplazos pendientes, la sala bloquea antes de retirar su estado; no se resetea si el último jugador entra en gracia con reemplazos pendientes. `MesaRoom.test.ts` y `ConnectionManagerReconnection.test.ts` cubren esta preservación y el rechazo del reingreso durante revisión. El intervalo se detiene al observar el bloqueo. La salida de un jugador sin reemplazos pendientes no activa esta guarda.

La protección de las cartas descartadas comienza en DESCARTE, antes de formar la cola de reemplazos. Si un jugador ya recibió todos sus reemplazos, puede salir mientras se reparten los de otro; una vez terminado todo el reparto, la salida vuelve al comportamiento ordinario.

---

## E-011: Banda y rotación del próximo chico

**Regla**: En el próximo chico después de cobrar banda, si el cobrador es el candidato en la rotación ordinaria de Mano, se elige al siguiente asiento. Si no es el candidato, no se conserva ninguna exclusión. La transferencia de Mano activa no está afectada.

**Ejemplo**: con P1 de Mano y P2 cobrador, la rotación elige P3; en rotaciones posteriores P2 vuelve a ser elegible.

**Candidato local:** antes de ordenar la liquidación, la mesa espera la escritura confirmada del checkpoint con la clave de la operación. Si no se confirma, no ordena el pago. Tras el commit, repetir la misma operación devuelve el recibo anterior sin nuevos movimientos. Guardar la intención no demuestra que una sala nueva tenga derecho a continuar la mano: E-008 sigue en revisión manual.

**Pruebas**: `MesaRoom.test.ts` (rotación, checkpoint pendiente o rechazado, reintento incierto); `ConnectionManagerReconnection.test.ts` (remapeo del pasador); prueba SQL de carreras de `settle_pique_restart` (respuesta perdida después del commit).

---

## E-010: Expulsión Administrativa Durante Una Mano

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
**Regla**: Cuando un jugador pasa la apuesta principal y SÍ tiene juego (PRIMERA, CHIVO o SEGUNDA), el servidor le pregunta si "lleva juego". Si dice sí, sale del pozo principal pero compite por el pique. El pique se resuelve al final de la fase, no inmediatamente.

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
    - `awardPiqueToContestant()` o `awardSplitPiqueToContestants()` paga con 5% rake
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

**Fase**: SHOWDOWN
**Regla**: Si los jugadores comparten categoría y puntos después de aplicar el bono de La Mano, todos son ganadores del pozo para el que son elegibles. El rake se calcula sobre el pozo completo y el neto se divide entre ellos.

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

**Relevo probado en PostgreSQL (sin Colyseus):** después de confirmar el pago a P2 y perder la respuesta, dos sesiones compiten por el mismo incidente. Si A pierde la concesión y B publica su sala, A no puede renovar ni marcar la mano como reanudada; B sí, sin nuevos asientos de ledger. La migración `20261119000000_recovery_resolution_boolean.sql` hace explícito el rechazo (`updated: false`, no `null`).

**Escrituras tardías:** `20261119010000_fence_legacy_pique_checkpoint.sql` serializa la apertura del incidente con el guardado del checkpoint y con una nueva liquidación de pique. Si el incidente se confirma, las dos rutas antiguas quedan cerradas para esa partida, incluso después de `resumed`; si se revierte, el pago puede seguir. Un recibo ya confirmado sigue siendo consultable por reintento idempotente. `20261122000000_fence_game_ledger.sql` bloquea además los movimientos de ledger de una partida con incidente abierto. Ningún reemplazo está autorizado a mover dinero: `financialStateAllowsRecovery()` sigue cerrada y falta la prueba desde el servicio real.

**Estado actual:** la ruta pública de `CrashRecoveryService` envía el incidente a revisión. El contrato de reanudación descrito a continuación no está habilitado. Para la banda, `MesaRoom` exige que la BD confirme el checkpoint de la operación **antes** de solicitar el pago. `MesaRoom.test.ts` cubre confirmación y rechazo; `20261118000001_pique_restart_settlement_races_standalone.test.sql` comprueba que descartar la respuesta tras un commit visible y reintentar desde la clave persistida no duplica movimientos. No es una prueba de autorización para crear una sala de reemplazo.

**Primer descarte recuperado (privado):** tras la reserva exclusiva del sucesor (`20261122010000`), la confirmación única del paso (`20261123000000`) y la materialización de DESCARTE (`20261123010000`), `apply_recovered_discard` (`20261124000000`) registra el descarte de la Mano en la captura privada: retira las cartas, las agrega al final del mazo en el orden recibido y pasa el turno. No reparte reemplazos ni escribe en el ledger. La primera escritura exige el roster completo con WebSocket abierto; un reintento exacto del mismo actor reconoce el recibo sin mutar. La sala `RecoveredDiscardRoom` no está registrada en el matchmaking, no admite admins y entrega a cada jugador solo su mano. Se probó con PostgreSQL y tres clientes, con pérdida del acuse y cambio de proceso. No certifica el resto de la mano.

**Descartes restantes y reemplazos recuperados (privado):** `20261203000000_recovered_replacements.sql` añade `apply_next_recovered_discard` y `deal_recovered_replacements` sobre la misma versión origen. Cada jugador activo descarta de 0 a 4 cartas en orden de asiento desde la Mano; tras el último, la captura pasa a `COMPLETAR_DESCARTE` con el turno en ese jugador. El reparto da todas las cartas de un jugador antes del siguiente, desde la Mano y tomando cada una del inicio del mazo, como `ReemplazoDescartePhase`, pero en una sola transacción: no reproduce los 800 ms por carta. Si el mazo no alcanza para todos los pendientes, no se extrae ninguna carta, se guarda un paso sin captura jugable y una alerta `recovered_replacements_review`. Cada paso tiene su recibo por `operation_id`; la primera escritura exige todo el roster con WebSocket abierto y un reintento exacto se reconoce sin mutar. Como el reparto se confirma para todos a la vez, la salida de un jugador posterior al commit no interrumpe la entrega a los demás. No escribe en el ledger ni ejecuta `REVELAR_CARTA`.

**Pruebas:** `supabase/tests/fixtures/recovered_replacements_oracle.json` (cuatro asientos, Mano en el tercero, un retirado, descartes de 2, 0 y 4 cartas) se ejecuta en `MesaRoom.test.ts` («oráculo de reemplazos recuperados») y en `20261203000000_recovered_replacements_oracle.test.sql`. `20261203000000_apply_recovered_replacements.test.sql` cubre rollback, carreras con dos conexiones, reintentos, mazo corto, ACL y ledger intacto. `SupabaseRecovery.test.ts` cubre la sala con tres transportes, acuse perdido del reparto, salida de un jugador ya servido y rechazo del admin.

**Pendiente en la vía recuperada:** botarse (`paso`) en DESCARTE, el turno sin temporizador, `REVELAR_CARTA` y las fases siguientes, la publicación de la sala y un E2E con servicios reales.

**Fase**: Recovery desde una fase estable (`APUESTA_4_CARTAS`, `PIQUE`, `DESCARTE`, `CANTICOS`, `DECLARAR_JUEGO`, `GUERRA`, `GUERRA_JUEGO` o `PIQUE_REVEAL`)
**Regla**: Tras un crash, el servidor reconstruye una replacement desde el checkpoint íntegro y solo el roster original puede volver. La mano permanece bloqueada hasta que todos regresen. Si el deadline expira con miembros ausentes, los refunds derivados del ledger se aplican con un `operationId` estable; un segundo crash no puede crear otra replacement ni duplicar créditos.

**Lógica del servidor**:
1. `CrashRecoveryService` verifica hash, versión, fase y roster del checkpoint.
2. Reclama el incidente de forma durable antes de crear la replacement y persiste su mapping.
3. `MesaRoom.restoreFromRecoverySnapshot()` activa `recoveryLocked` y desactiva `autoDispose`, para que un intento outsider rechazado no elimine la replacement vacía.
4. `onAuth` y `onJoin` rechazan identidades fuera del roster. Los rejoin se emparejan por `supabaseUserId` y conservan asiento y estado privado.
5. Cuando todo el roster queda conectado, se desbloquea la mano, se reactiva `autoDispose` y se rearma el timer de turno.
6. Al deadline, los importes se derivan del ledger y se envían con UUID determinista `recovery-refund:<gameId>:<userId>`. El RPC de expiración aplica cada operación una sola vez.

**Ejemplo**:
```
Checkpoint: Ana, Beto y Carla en APUESTA_4_CARTAS; pozo activo.

1. El proceso cae después del checkpoint.
2. El nuevo proceso reclama el incidente y crea una sola replacement bloqueada.
3. Un outsider intenta entrar: se rechaza; la replacement sigue viva sin clientes.
4. Ana, Beto y Carla hacen rejoin: se restauran sus tres asientos y la mano se desbloquea.

Alternativa con Carla ausente:
1. El deadline vence y deriva los tres refunds pendientes.
2. El proceso vuelve a caer durante recovery.
3. El claim existente impide una segunda replacement; repetir la expiración reutiliza los mismos operationId y no duplica refunds.
```

**Tests**: `CrashRecoveryChaos.test.ts` usa `@colyseus/testing`, reloj y scheduler inyectados, replacement local y ledger idempotente en memoria; no usa Redis, Supabase ni esperas arbitrarias.
