# Versionado del Motor de Mesa — Mesa Primera

Registro de versiones del motor de juego (`MesaRoom`) basado en correcciones y validaciones de escenarios de juego. Cada versión documenta qué escenarios se corrigieron, qué archivos cambiaron y el estado de los tests.

Este archivo se actualiza con cada fix o mejora del motor de juego. El versionado sigue `MAJOR.MINOR.PATCH`:
- **MAJOR**: cambio de reglas fundamentales o reestructuración del motor
- **MINOR**: corrección o adición de escenarios de juego
- **PATCH**: corrección de bugs visuales, animaciones o ajustes menores

## v4.13.0-beta.1 · 2026-12-29 · propuesta local, sin publicar

En [E-009](GAME_SCENARIOS.md#e-009-empate-residual--división-de-cada-pozo), la liquidación comprueba el recibo del premio antes de reintentarlo. ID-27 cubre el cambio de titular, una comisión ausente y dos solicitudes concurrentes. La mejora requiere la [migración compartida de premios](../../supabase/migrations/20261229123038_validar_recibo_premio.sql).

## v4.12.0-beta.1 · 2026-12-29 · propuesta local, sin publicar

En [E-013](GAME_SCENARIOS.md#e-013-gracia-de-reconexión-durante-pique), solo la conexión vigente puede actuar o pedir sus cartas. La anterior deja de recibirlas durante la gracia y sus mensajes tardíos no ocupan ni liberan el asiento. Se limita la frecuencia de sincronización por conexión y se devuelve la decisión privada de paso al reconectar.

## v4.11.0-beta.1 · 2026-12-28 · propuesta local, sin publicar

E-019 permite que dos titulares recuperen sus asientos a la vez en una mesa llena aunque pierdan el token corto. El servidor mantiene el aforo del catálogo, los 60 segundos de gracia y el control del dispositivo vigente. Las conexiones temporales no habilitan otras plazas de juego o de supervisión.

---

## Cambios integrados al 28 de diciembre de 2026

**Beta 1.** El parte del 17 de diciembre registra el arranque de la imagen `a1e07aa`. Más tarde, la [PR 25](https://github.com/joseCarlos1342/Mesa_primera/pull/25) incorporó comunidad, voz y amistades. En el piloto comprobar las versiones y los flujos de campaña E-018 a E-021.

Las entradas siguientes conservan los nombres propuestos y resultados de cada fecha. La versión que recibió tráfico se registra por commit en [despliegue](../deployment/README.md#estado-de-la-campaña).

## v4.10.0-beta.1 · 2026-12-15 · referencia histórica

El control distingue la sala, el reparto y el lobby. El motor valida el destino y el recibo de cada reintento. Una nueva admisión tiene su propia identidad de voz. E-010 cubre ahora el cierre sin infractor y la retirada de un jugador. La pausa conserva los temporizadores de juego. El espectador recibe un resumen independiente por `admin:overview`. Se requiere desplegar juntos el motor y el panel compatibles.

## v4.9.0-beta.1 · 2026-12-14 · referencia histórica

**MINOR, E-018 y E-020.** `MesaRoom` confirma el cierre por separado del archivo de repetición, incluso en un final anticipado. `20261215041003_beta1_settlement_review.sql` impide confirmar una mano sin liquidar el total y comprueba los recibos de banda. La validación de juego sigue al titular al reconectar y el reparto lateral conserva el nivel principal reservado. La sincronización incluye las transferencias demo antes de adelantar el cursor por otro movimiento. Sin cambios en la gracia de 60 segundos.

## v4.8.0-beta.1 · 2026-12-14 · referencia histórica

**MINOR, E-018.** `MesaRoom` y `SorteoPhase` esperan la apertura confirmada antes del reparto. La migración `20261215015122_beta1_campaign_close.sql` rechaza cargos anticipados, operaciones tardías y reaperturas de manos terminadas. Conserva la recuperación de recibos y el cobro completo de deudas previas. Se probaron confirmaciones demoradas, cierre concurrente y liquidación de la última mano en PostgreSQL local.

## v4.7.0-beta.1 · 2026-12-14 · referencia histórica

**MINOR, E-021.** `GameState`, `hand-budget`, `MesaRoom` y los comandos de apuesta, votación y declaración aplican el máximo acumulado de 100.000 fichas por jugador y mano. `ShowdownPhase` distingue el pique integrado de los niveles adicionales. `ConnectionManager`, `RecoverySnapshot` y `SupabaseService` conservan y verifican el cupo por identidad. Se probaron reinicios, reconexión, apuestas simultáneas, cobro de banda y recuperación con PostgreSQL local. La migración `20261214234803_beta1_hand_limit.sql` es exclusiva de la demo.

## v4.6.0-beta.1 · 2026-12-14 · referencia histórica

**MINOR, E-020.** `MesaRoom`, `BetaTransferCommand`, `TableSeats`, `WalletSync` y `SupabaseService` permiten un envío de prueba entre dos jugadores de la misma sala de espera. El recibo de la base confirma los dos saldos. Pruebas locales de pérdida de acuse, cambio de transporte, cupo compartido con la billetera y bloqueo del reparto mientras persiste una operación incierta.

## v4.5.0-beta.1 · 2026-12-14 · referencia histórica

**MINOR, E-019.** `ConnectionManager`, `SupabaseService`, `TableSeats` y `MesaRoom` coordinan la admisión con la recarga única. Se cierran los mensajes de pago heredados y se expresan los importes en fichas. Pruebas locales de concurrencia SQL, reingreso, baja tardía, reintento de recarga y entrada posterior con 32.000.000 de fichas. Se mantiene la regla de cierre de E-018.

## v4.4.0-beta.1 · 2026-12-14 · referencia histórica

**MINOR, E-018.** `SupabaseService`, `ConnectionManager` y `MesaRoom` comprueban la campaña para plazas nuevas y antes del reparto. Se conserva la recuperación de un asiento por identidad. Se ensayaron el cierre contable de una mano previa en SQL y el reingreso durante una pausa con una sala y PostgreSQL local. El reglamento de la versión estable permanece igual. Falta probar la experiencia completa con navegador y servicios de beta.

## v4.3.0 (candidato, listo para despliegue) — Endurecimiento completo de QA (41/41) y cierre H9

**Tipo**: MINOR (endurecimiento de motor, UI de mesa, transferencias seguras y reloj de respaldo; sin cambio de reglas ni del mínimo inicial).

### Resumen consolidado (incluye candidatos v4.1.0 y v4.2.0)

- **Inicio, sorteo y pique (E-015 / E-016 / E-011):** la cuenta atrás revalida saldo y pique mínimo en el último tick (incluyendo lecturas externas pendientes de `WalletSync` — H11); el sorteo y el roster durable excluyen asientos ya desconectados. `PIQUE` valida el precio antes de consumir el turno y solo lo fija al confirmar el débito; conserva la identidad del aporte ante acuses inciertos; una segunda botada definitiva no reabre y el tope de reinicios es efectivo. El pago de banda exige confirmación previa del checkpoint y recibo completo de deuda; el siguiente reparto asigna Mano a un asiento elegible sin arrastrar exclusiones.
- **Cuatro cartas, validación y descarte (E-017 / E-012):** la apuesta de cuatro cartas compara aporte efectivo y marca resto al agotar saldo; el canto es explícito (Chivo que pasa sin cantar conserva cartas y aporte cubierto; igualar no concede pique; los cantos se comparan por mano y no por orden de llegada). La reposición en descarte valida el naipe, conserva identidad/pendientes, devuelve cartas ante salida consentida e ignora relojes duplicados o viejos.
- **Guerra, Cánticos, Guerra de Juego, lateral y liquidación (E-004 / E-009 / H2 / H10):** los débitos requieren recibo antes de mover fichas y no se reutilizan acciones encoladas al cambiar de fase. En H2, el jugador de resto con juego canta y muestra manualmente sin reloj y gana el principal cubierto; el lateral entre dos rivales permite mostrar o volver a apostar. Las bajas en fases protegidas preservan aportes de retirados; el pique integrado va al primer nivel y el 5 % de rake se calcula sobre lo ganado (redondeado una vez por pozo). Cualquier descuadre de bruto o cuota no positiva bloquea la liquidación para revisión manual.
- **Reconexión, cancelación y caída (E-008 / E-010 / H4 / H8 / H12):** ventana de 60 s en las 19 fases + `SHOWDOWN_WAIT` con remapeo íntegro por `userId` sin fantasmas ni filtración de cartas a espectadores/altas tardías; pausa/rearme de reloj en `PIQUE` y cuatro cartas. Moderación/cancelación exige recibo de `cancel_active_hand` antes de retirar al asiento vigente y reconstruye las 28 cartas; ante principal parcial, pique descuadrado o incidente abierto remite a `manual_review`. El gate público de E-008 permanece cerrado en `manual_review` (H12).
- **Reloj de respaldo en `PIQUE_REVEAL` (H9):** todas las entradas a `PIQUE_REVEAL` (doble botada en `PIQUE`, `Llevo Juego` en `DESCARTE` y `paso-juego-response` en `GUERRA`/`CANTICOS`/`GUERRA_JUEGO`) arman `startTurnTimer()` para auto-cerrar la muestra y continuar la mano si nadie pulsa «Continuar».
- **Transferencias seguras y frontera de saldo (E-014 / H11):** `transfer_from_table` idempotente por `operationId` solo fuera de mano activa y sin countdown (`20261205000000_safe_player_transfers.sql`, apagado por defecto tras `transfers_enabled`), sincronizado vía `WalletSync`; un jugador con `chips === 0` no puede igualar sin crédito confirmado.
- **UI de mesa (`apps/web`):** `ActionControls` oculta controles en `JUEGO_VALIDACION` sin estado privado; `page.tsx` conserva `pasoJuegoChoice` en `GUERRA`/`CANTICOS` y evita limpiar prompts por estados retrasados; `csp.ts` permite el origen de Supabase local únicamente en desarrollo.

### Validación
- Motor (`apps/game-server`): suite completa Vitest + **1.873/1.873** casos PostgreSQL local (`recovery_e2e.py`) + **17 archivos SQL** (`rehearse.py`) + pruebas H9 en `ShowdownCommand.test.ts` y `MesaRoom.test.ts`.
- Web (`apps/web`): Jest completo, ESLint, `tsc --noEmit` y CI verde en GitHub Actions.
- E2E multicliente real (`e2e/qa-etapa3-lote12..17.spec.ts`): **41/41** familias aprobadas (N=2 a N=7) con oráculos M/C/I y revisión de CodeRabbit CLI.

---

## v4.2.0 (candidato, sin publicar) — Transferencias seguras desde la mesa

E-014: la mesa transfiere solo fuera de una mano activa, con `transfer_from_table` idempotente por `operationId`, y las fichas se actualizan desde el ledger con `WalletSync`. Queda inactivo hasta encender `transfers_enabled`.

## v4.1.0 (candidato, sin publicar) — Pago de banda tras checkpoint confirmado

E-011: `MesaRoom` espera la confirmación de la escritura del checkpoint antes de solicitar el refund y la banda de P2. No cambian los importes ni el rake. Esto conserva la identidad para reconciliar el pago; no habilita la reanudación automática de E-008.

## v4.0.0 — 2026-09-15 — Reglamento y liquidación canónicos

### Reglas fundamentales cerradas para una mesa de apuestas

**Tipo**: MAJOR.

**Reglas**:
- La comparación usa una única función: `SEGUNDA > CHIVO > PRIMERA > NINGUNA` y puntos dentro del mismo tipo.
- La Mano activa recibe `+1` solo para el desempate; el empate residual divide el pozo correspondiente.
- El pique sin reclamantes se incorpora al pozo principal.
- La carta del fondo es informativa y no altera el resultado.
- La reconexión no consentida queda fijada en 60 segundos.

**Motor y economía**:
- `resolveHandWinners()` y `splitAmount()` centralizan ganadores y residuos.
- Los side pots se dividen de forma independiente.
- `award_pot` acredita el bruto, registra el rake una sola vez y conserva el premio neto para el jugador.
- `process_ledger_entry` devuelve la operación existente ante un reintento idéntico y rechaza una referencia con payload distinto.
- `JUEGO_VALIDACION` entrega sus opciones de forma privada y dispone de controles visibles en la mesa.
- Los descartes y montos de apuesta se validan en el servidor.

**Archivos clave**:
- `apps/web/src/lib/official-rulebook.ts`
- `apps/game-server/src/rooms/combinations.ts`
- `apps/game-server/src/rooms/phases/ShowdownPhase.ts`
- `apps/game-server/src/rooms/commands/PlayerActionCommand.ts`
- `supabase/migrations/20260915000000_idempotent_pot_settlement.sql`

---

## v1.0.0 — 2026-04-27

### Reestructuración arquitectónica del motor: state machine extraída + cleanup de tipos

**Tipo**: MAJOR (reestructuración interna del motor sin cambio de reglas; comportamiento idéntico).

**Resumen**:
- Fase 4: Se extraen las 12 fases de juego de `MesaRoom.ts` a archivos dedicados bajo `apps/game-server/src/rooms/phases/`, gobernadas por `PhaseRouter` e `IGamePhase`.
  - `RevealBottomCardPhase`, `SorteoPhase` (incluye `piquePhase`), `CanticosPhase`, `ReemplazoDescartePhase`, `CompletarPhase`, `DescartePhase`, `DeclararJuegoPhase`, `Apuesta4CartasPhase`, `GuerraJuegoPhase`, `GuerraPhase`, `ShowdownPhase`.
  - Tabla estática `NEXT_PHASE_TRANSITIONS` reemplaza el switch de `getNextPhaseCallback`.
  - Barrel `phases/index.ts` autoregistra cada fase en el router.
- Fase 5: Cleanup de tipos.
  - `PhaseContext` ya no es `any`: ahora es `MesaRoom`. Lo mismo para `RoomCtx` en `commands/`.
  - Constantes consolidadas en `apps/game-server/src/rooms/core/constants.ts` (`MIN_BALANCE_CENTS`, `COLYSEUS_CONSENTED_CLOSE_CODE`).
  - Thresholds de cobertura subidos: 50/40/50/50 → **75/65/75/75** (real: ~91/81/90/92).
- Refactors previos consolidados en esta versión: `DeckManager`, `PotManager`, `ConnectionManager`, comandos extraídos (`Admin`, `Lookup`, `PiqueVoting`, `PlayerAction`, `RoomLifecycle`, `Showdown`, `Transfer`), `SessionEnforcer`.

**Métricas**:
- `MesaRoom.ts`: **3.496 → 1.933 líneas** (-45%).
- Tests: **671/671 passing** (vitest, 13 suites).
- `tsc --noEmit`: limpio en `apps/game-server` y `apps/web`.

**Compatibilidad**:
- Cero cambios de reglas, cero cambios de protocolo Colyseus, cero cambios de schema.
- Replays antiguos siguen siendo legibles.

**Archivos clave**:
- `apps/game-server/src/rooms/MesaRoom.ts`
- `apps/game-server/src/rooms/phases/*.ts` (15 archivos nuevos)
- `apps/game-server/src/rooms/commands/*.ts` (7 archivos nuevos)
- `apps/game-server/src/rooms/core/{ConnectionManager,DeckManager,PotManager,constants}.ts`
- `apps/game-server/src/services/SessionEnforcer.ts`
- `apps/game-server/vitest.config.ts` (thresholds)



### Replay móvil 7 asientos: showdown sin ghosting + layout inferior + parser tolerante

**Escenarios afectados**: ninguno (corrección visual + retrocompatibilidad de datos)

**Fixes**:
- `SHOWDOWN`/`SHOWDOWN_WAIT` mostraban cartas reveladas de jugadores foldeados con `opacity: 0.3` + `grayscale`, dando un efecto fantasma. Ahora el tratamiento atenuado solo se aplica fuera de fases de revelación (`!isRevealPhase`); en showdown las cartas se ven nítidas a 100%.
- Mismo bug existía paralelamente en la mesa viva (`Board.tsx`); también corregido.
- `parseCard` aceptaba sólo el formato canónico `valor-Palo`. Replays antiguos en formato compacto (`"7O"`) se renderizaban como dorsos. Ahora parsea ambos formatos.

**Cambios de layout (móvil-first)**:
- El clúster central de botes + mazo + bottom card pasa de centrado vertical a anclado al tercio inferior, liberando la franja superior para las manos de hasta 7 jugadores.
- Cada asiento expone `data-seat-zone="avatar"` y `data-seat-zone="cards"` (zonas separadas explícitamente para avatar perimetral y cartas hacia el centro).

**Tests**:
- +9 tests en `apps/web/src/components/replay/__tests__/ReplayBoard.test.tsx`.
- 470/470 tests passing en `apps/web`.

**Archivos modificados**:
- `apps/web/src/components/replay/ReplayBoard.tsx`
- `apps/web/src/components/game/Board.tsx`
- `apps/web/src/types/replay.ts`
- `apps/web/src/components/replay/__tests__/ReplayBoard.test.tsx`

---

## v0.7.3 — 2026-04-25

### Fullscreen del replay aislado al contenedor de la mesa

**Escenarios afectados**: ninguno (corrección de scope visual)

**Fixes**:
- El fullscreen del replay se invocaba sobre `document.documentElement`, lo que arrastraba la NAV, sidebars y todo el shell a la pantalla completa.
- `useFullscreen` ahora acepta un `RefObject<HTMLElement>` opcional; sin argumento mantiene `documentElement` (compatibilidad con `game-header.tsx`).
- `ReplayController` envuelve la mesa + controles flotantes en un contenedor dedicado (`replay-fullscreen-target`) y lo pasa al hook. En fullscreen el contenedor pasa a `fixed inset-0 z-[1000] w-screen h-screen` y la mesa expande con `!h-full !min-h-0 !rounded-none !border-0` (100vw/100vh, sin márgenes).
- La barra de progreso y los controles de escritorio se ocultan automáticamente en fullscreen; solo permanecen visibles los controles flotantes (Anterior, Play/Pause, Siguiente, Salir).
- Los floating controls se reubicaron DENTRO del target fullscreen para que el navegador no los oculte al entrar en pantalla completa.

**Tests**:
- `apps/web/src/components/replay/__tests__/ReplayController.test.tsx` actualizado: el spy se aplica a `HTMLElement.prototype.requestFullscreen` y se verifica que el target NO sea `document.documentElement` y SÍ sea el div `replay-fullscreen-target`.
- 461/461 tests passing en `apps/web`.

**Archivos modificados**:
- `apps/web/src/hooks/useFullscreen.ts`
- `apps/web/src/components/replay/ReplayController.tsx`
- `apps/web/src/components/replay/__tests__/ReplayController.test.tsx`

---

## v0.7.2 — 2026-04-25

### Fidelidad temporal y geometría del replay (3–7 asientos, fullscreen móvil)

**Escenarios afectados**: ninguno (no cambian reglas; ajuste de visualización del replay)

**Fixes**:
- `ReplayController` construía un mapa global de cartas recorriendo TODOS los frames + `final_hands`, lo que provocaba que el primer paso del timeline mostrara las cartas reveladas en SHOWDOWN. Reemplazado por una memoria progresiva indexada por frame (0..i).
- El board del replay sólo soportaba 6 asientos hardcodeados; el motor admite hasta 7.
- En los asientos inferiores la mano quedaba tapada por el badge/bote central (mismo `z-20`).
- Las "Manos Finales" usaban una grilla fija (`sm:grid-cols-2 lg:grid-cols-4`) que dejaba huecos al haber 3 manos y se sentía estrecha con 7.

**Mejoras**:
- Fullscreen móvil al pulsar Play (`useFullscreen`, best-effort), con controles flotantes (anterior/play/pause/siguiente/salir) sobre la mesa. Salir vuelve a la vista normal del replay.
- Layout adaptativo de asientos para 3, 4, 5, 6 y 7 jugadores distribuidos por todo el perímetro.
- Grid de Manos Finales que se ajusta al número real de manos.

**Archivos modificados**:
| Archivo | Cambio |
|---------|--------|
| `apps/web/src/components/replay/ReplayController.tsx` | Memoria progresiva por índice; `finalHands` ya no alimenta pasos intermedios; integración con `useFullscreen`; controles flotantes en fullscreen. |
| `apps/web/src/components/replay/ReplayBoard.tsx` | `seatPositionsFor(N)` para 3–7 asientos; `z-30` en manos de asientos inferiores; sin slots vacíos. |
| `apps/web/src/components/replay/__tests__/ReplayController.test.tsx` | +3 tests: no-bleed inicial, no-fallback de `finalHands` en intermedios, fullscreen móvil + controles flotantes. |
| `apps/web/src/components/replay/__tests__/ReplayBoard.test.tsx` | +2 tests: 7 asientos, 3 jugadores sin slots vacíos. |
| `apps/web/src/app/(player)/replays/[gameId]/page.tsx` | Grid adaptativo de Manos Finales. |
| `apps/web/src/app/(admin)/admin/replays/[gameId]/page.tsx` | Grid adaptativo de Manos Finales. |

**Tests**:
- web (Jest): 461 pass / 0 fail (53 suites)
- game-server (Vitest, `src/services`): 87 pass / 0 fail
- TypeScript: clean (web y game-server, exit 0)
- ESLint web (archivos tocados): clean

---

## v0.7.1 — 2026-04-18

### Animación de recogida de cartas

**Escenarios afectados**: E-001 a E-007

**Fixes**:
- Cartas de perdedores del pique no se recogían al naipe (solo las del ganador)
- Mano perdía sus cartas al ganar pique por defecto (`collectPlayerCards` destructivo)
- `revealedCards` no se establecía al decir "Llevo Juego" en APUESTA_4_CARTAS
- Board solo renderizaba cartas face-up en fases SORTEO_MANO/SHOWDOWN

**Archivos modificados**:
| Archivo | Cambio |
|---------|--------|
| `apps/game-server/src/rooms/MesaRoom.ts` | Separar `collectPlayerCards` de `awardPiqueToContestant`, set `revealedCards` en Llevo Juego APUESTA_4_CARTAS, recoger cartas de todos los contestants |
| `apps/web/src/components/game/Board.tsx` | Cambiar condición `isRevealPhase && cards` → `cards` para renderizado face-up |
| `apps/game-server/src/rooms/__tests__/MesaRoom.test.ts` | 5 assertions actualizados |

**Tests**: 253 pass, 0 fail  
**TypeScript**: clean (exit 0)

---

## v0.7.0 — 2026-04-17

### Separación pique/pozo principal y paso inmediato

**Escenarios afectados**: E-001 a E-006

**Fixes**:
- Eliminado mecanismo provisional `pasoPendienteIds` que re-preguntaba a jugadores que ya habían pasado
- Paso es ahora definitivo e inmediato: sin juego → fold, con juego → pregunta "Llevo Juego" al instante
- Pique diferido en APUESTA_4_CARTAS: se resuelve al final de la fase, no durante
- Resolución de pique por jerarquía (`SEGUNDA > CHIVO > PRIMERA`) con tiebreak por cercanía a Mano
- Mano reingresa cuando alguien apuesta después de su check (escenario cruzado)
- Excepción 7 jugadores: cartas de Mano barajadas antes del naipe

**Nuevos métodos en MesaRoom**:
- `collectPlayerCards(playerId, shuffle)` — recoge cartas al deck con broadcast
- `resolveAndStartDescarte()` — resuelve pique diferido + inicia DESCARTE
- `resolvePiqueAfterApuesta4()` — compara contestants por jerarquía de juego
- `awardPiqueToContestant(winnerId)` — paga pique con 5% rake

**Archivos modificados**:
| Archivo | Cambio |
|---------|--------|
| `apps/game-server/src/rooms/MesaRoom.ts` | 6 cambios de producción + 4 métodos nuevos |
| `apps/game-server/src/rooms/__tests__/MesaRoom.test.ts` | 11 tests nuevos + 7 reemplazos |

**Tests**: 253 pass, 0 fail  
**TypeScript**: clean (exit 0)

---

## Historial de Escenarios por Versión

| Versión | Escenarios validados | Total tests |
|---------|---------------------|-------------|
| v0.7.1  | E-001 – E-007       | 253         |
| v0.7.0  | E-001 – E-006       | 253         |
