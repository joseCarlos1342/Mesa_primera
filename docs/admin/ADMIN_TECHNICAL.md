# Referencia Técnica del Administrador — Mesa Primera

> Inventario local del 15 de diciembre de 2026
> **Audiencia:** Desarrolladores que integren, extiendan o mantengan el panel administrativo y necesiten trazabilidad entre capacidades funcionales, server actions, tipos TypeScript y RPCs de Supabase.
> **Relacionado:** [ADMIN.md](ADMIN.md) · [ADMIN_SECURITY.md](ADMIN_SECURITY.md)

---

## Tabla de Contenidos

1. [Estructura de archivos del admin](#1-estructura-de-archivos-del-admin)
2. [Patrón de autorización en server actions](#2-patrón-de-autorización-en-server-actions)
3. [Server actions — referencia por módulo](#3-server-actions--referencia-por-módulo)
4. [RPCs de Supabase relevantes para el admin](#4-rpcs-de-supabase-relevantes-para-el-admin)
5. [Tipos TypeScript del dominio admin](#5-tipos-typescript-del-dominio-admin)
6. [Componentes compartidos del panel](#6-componentes-compartidos-del-panel)
7. [Token de supervisión (Colyseus)](#7-token-de-supervisión-colyseus)
8. [Integración con el Game Server](#8-integración-con-el-game-server)
9. [Tabla de trazabilidad funcional](#9-tabla-de-trazabilidad-funcional)

---

## 1. Estructura de Archivos del Admin

```
apps/web/src/
├── app/
│   ├── (admin)/
│   │   └── admin/
│   │       ├── layout.tsx                  ← Layout del panel (header + logout)
│   │       ├── page.tsx                    ← Dashboard /admin
│   │       ├── users/page.tsx              ← /admin/users
│   │       ├── ledger/
│   │       │   ├── page.tsx                ← /admin/ledger
│   │       │   └── [userId]/page.tsx       ← /admin/ledger/[userId]
│   │       ├── tables/page.tsx             ← /admin/tables
│   │       ├── deposits/
│   │       │   ├── page.tsx                ← /admin/deposits
│   │       │   └── DepositActions.tsx      ← Client component de acciones
│   │       ├── withdrawals/page.tsx        ← /admin/withdrawals
│   │       ├── ganancias/page.tsx          ← /admin/ganancias
│   │       ├── consultas/page.tsx          ← /admin/consultas
│   │       ├── disputes/
│   │       │   ├── page.tsx                ← /admin/disputes (URL legacy, Investigaciones internas)
│   │       │   ├── new/page.tsx            ← Creación manual o desde búsqueda
│   │       │   └── [id]/page.tsx           ← Expediente y acciones
│   │       ├── audit/page.tsx              ← /admin/audit
│   │       ├── broadcast/
│   │       │   ├── page.tsx                ← /admin/broadcast
│   │       │   └── history/page.tsx        ← /admin/broadcast/history
│   │       ├── support/page.tsx            ← /admin/support
│   │       ├── alerts/page.tsx             ← /admin/alerts
│   │       ├── server-log/page.tsx         ← /admin/server-log
│   │       ├── rules/page.tsx              ← /admin/rules
│   │       ├── replays/page.tsx            ← /admin/replays
│   │       └── spectate/[roomId]/page.tsx  ← /admin/spectate/[roomId]
│   └── actions/
│       ├── admin-dashboard.ts              ← KPIs y estadísticas
│       ├── admin-users.ts                  ← Gestión de usuarios
│       ├── admin-ledger.ts                 ← Consultas del ledger
│       ├── admin-tables.ts                 ← Control de mesas
│       ├── admin-wallet.ts                 ← Depósitos y retiros
│       ├── admin-rake.ts                   ← Datos de rake/ganancias
│       ├── admin-search.ts                 ← Búsqueda global
│       ├── admin-disputes.ts               ← Gestión de disputas
│       ├── admin-audit.ts                  ← Log de auditoría
│       ├── admin-broadcast.ts              ← Broadcast de notificaciones
│       ├── admin-settings.ts               ← Reglamento y configuración
│       ├── admin-server-alerts.ts          ← Alertas del sistema
│       ├── admin-supervision.ts            ← Token de supervisión Colyseus
│       ├── admin-sanctions.ts              ← Sanciones sobre cuentas
│       └── withdrawals.ts                  ← Utilidad de retiros (también usada por player)
├── components/
│   └── admin/
│       ├── AdminGlobalSearch.tsx           ← Búsqueda global en header
│       ├── AuditFilters.tsx                ← Filtros de auditoría
│       ├── DashboardAutoRefresh.tsx        ← Auto-refresh del dashboard
│       ├── DashboardWarnings.tsx           ← Banner de alertas críticas
│       ├── DepositActions.tsx              ← Botones aprobar/rechazar depósitos
│       ├── LedgerFilters.tsx               ← Filtros del ledger
│       ├── LedgerRealtimeRefresh.tsx       ← Suscripción en tiempo real del ledger
│       ├── SupportConversationList.tsx     ← Lista de tickets de soporte
│       ├── TableControls.tsx               ← Controles de mesa en vivo
│       ├── PlayerControls.tsx              ← Expulsar jugadores
│       ├── CreateTableModal.tsx            ← Modal de creación de mesas
│       ├── UserBanControl.tsx              ← Toggle de ban en usuarios
│       ├── UserBalanceControl.tsx          ← Ajuste de saldo
│       ├── UserLedgerTable.tsx             ← Tabla de ledger por usuario
│       └── UserSearch.tsx                  ← Filtro de búsqueda de usuarios
└── types/
    └── admin-search.ts                     ← Tipos de búsqueda y disputas
```

---

## 2. Patrón de autorización en server actions

Las operaciones administrativas comprueban la sesión, el rol en `profiles` y el segundo factor vigente (`aal2`). La comprobación de rutas complementa las comprobaciones de servidor y base de datos. La ausencia de confirmación del segundo factor impide la operación. Las funciones compartidas con jugadores aplican los permisos del destinatario. El alta asistida y la recuperación de acceso disponen de flujos específicos en [Seguridad](ADMIN_SECURITY.md).

`ensureAdminWithAal2` devuelve el identificador verificado o genera un error. `hasAal2` permite que las acciones con una respuesta de error estructurada mantengan ese formato. `logAdminAction` solo se usa en el servidor. Si una operación del motor ya se realizó y falla el registro posterior, se debe consultar el resultado antes de repetirla.

### Inventario de funciones y pruebas

Los 21 módulos `admin-*.ts` exportan 81 funciones asíncronas, incluidas las auxiliares internas y las compartidas con el jugador. La columna de pruebas enlaza casos de Jest por módulo. Las comprobaciones de autorización también se ejecutan a través de las acciones protegidas. El [recorrido de navegador y los ensayos SQL](../testing/TESTING.md) cubren la integración de los flujos descritos en la [guía funcional](ADMIN.md).

La edición estable procesa las órdenes financieras mediante las RPC de su propia migración. El identificador de un ajuste se conserva al reintentarlo.

| Módulo | Funciones | Pruebas de referencia |
|---|---|---|
| [admin-audit-export.ts](../../apps/web/src/app/actions/admin-audit-export.ts) | `exportAuditLog` | [admin-audit-export.test.ts](../../apps/web/src/app/actions/__tests__/admin-audit-export.test.ts) |
| [admin-audit.ts](../../apps/web/src/app/actions/admin-audit.ts) | `logAdminAction`, `getAuditLog` | [admin-audit.test.ts](../../apps/web/src/app/actions/__tests__/admin-audit.test.ts) |
| [admin-broadcast.ts](../../apps/web/src/app/actions/admin-broadcast.ts) | `sendBroadcast`, `getBroadcastHistory` | [admin-broadcast.test.ts](../../apps/web/src/__tests__/actions/admin-broadcast.test.ts) |
| [admin-dashboard-metrics.ts](../../apps/web/src/app/actions/admin-dashboard-metrics.ts) | `getAdminDashboardMetrics` | [admin-dashboard-metrics.test.ts](../../apps/web/src/__tests__/actions/admin-dashboard-metrics.test.ts) |
| [admin-dashboard.ts](../../apps/web/src/app/actions/admin-dashboard.ts) | `getAdminDashboardStats` | [admin-dashboard.test.ts](../../apps/web/src/__tests__/actions/admin-dashboard.test.ts) |
| [admin-disputes.ts](../../apps/web/src/app/actions/admin-disputes.ts) | `createDispute`, `assignDispute`, `startDispute`, `resolveDispute`, `proposeDisputeCompensation`, `approveDisputeCompensation`, `cancelDisputeCompensation`, `dismissDispute`, `getDispute`, `listDisputes` | [admin-disputes.test.ts](../../apps/web/src/__tests__/actions/admin-disputes.test.ts) |
| [admin-guard.ts](../../apps/web/src/app/actions/admin-guard.ts) | `hasAal2`, `ensureAdminWithAal2` | [admin-small-actions.test.ts](../../apps/web/src/app/actions/__tests__/admin-small-actions.test.ts) |
| [admin-issues.ts](../../apps/web/src/app/actions/admin-issues.ts) | `listAdminIssueTickets`, `listAdminArchivedIssueTickets`, `countAdminArchivedIssueTickets`, `getAdminIssueTicket`, `listPlayerIssueTickets`, `appendIssueTicketMessage`, `getPlayerIssueMessages`, `getAdminIssueMessages`, `closeIssueTicket`, `uploadIssueTicketImage`, `getIssueTicketAttachmentUrl`, `listIssueTicketAttachments` | [admin-issues.test.ts](../../apps/web/src/app/actions/__tests__/admin-issues.test.ts) |
| [admin-ledger.ts](../../apps/web/src/app/actions/admin-ledger.ts) | `getLedgerEntries`, `getUsersWithBalances`, `getUserLedger`, `getUserProfile` | [admin-ledger.test.ts](../../apps/web/src/__tests__/actions/admin-ledger.test.ts) |
| [admin-nav.ts](../../apps/web/src/app/actions/admin-nav.ts) | `getAdminNavCounts` | [admin-nav.test.ts](../../apps/web/src/__tests__/actions/admin-nav.test.ts) |
| [admin-rake.ts](../../apps/web/src/app/actions/admin-rake.ts) | `getAdminRakeData` | [admin-rake.test.ts](../../apps/web/src/app/actions/__tests__/admin-rake.test.ts) |
| [admin-recovery.ts](../../apps/web/src/app/actions/admin-recovery.ts) | `getAdminRecoveryIncidents`, `getAdminRecoveryIncidentPage`, `getAdminRecoveryIncidentExport`, `reconcileRecoveryRefund`, `getAdminRecoveryRefunds`, `acknowledgeRecoveryIncident`, `closeRecoveryIncident` | [admin-recovery.test.ts](../../apps/web/src/app/actions/__tests__/admin-recovery.test.ts) |
| [admin-sanctions.ts](../../apps/web/src/app/actions/admin-sanctions.ts) | `createSanction`, `revokeSanction`, `getActiveSanctions`, `checkAccountEligibility`, `checkTableAccess` | [admin-sanctions.test.ts](../../apps/web/src/app/actions/__tests__/admin-sanctions.test.ts) |
| [admin-search.ts](../../apps/web/src/app/actions/admin-search.ts) | `globalSearch` | [admin-search.test.ts](../../apps/web/src/app/actions/__tests__/admin-search.test.ts) |
| [admin-security.ts](../../apps/web/src/app/actions/admin-security.ts) | `getAdminSecuritySnapshot`, `requestAdminPasswordReset`, `completeAdminPasswordReset`, `requestAdminEmailChange`, `resetAdminTotpFactor`, `rotateAdminRecoveryCodes`, `revokeOtherAdminSessions`, `signOutAllAdminSessions` | [admin-security.test.ts](../../apps/web/src/app/actions/__tests__/admin-security.test.ts) |
| [admin-server-alerts.ts](../../apps/web/src/app/actions/admin-server-alerts.ts) | `getServerAlerts`, `resolveAlert`, `reviewCollusion`, `getUnresolvedAlertCount` | [admin-small-actions.test.ts](../../apps/web/src/app/actions/__tests__/admin-small-actions.test.ts) |
| [admin-settings.ts](../../apps/web/src/app/actions/admin-settings.ts) | `getRulebook`, `updateRulebook` | [admin-small-actions.test.ts](../../apps/web/src/app/actions/__tests__/admin-small-actions.test.ts) |
| [admin-supervision.ts](../../apps/web/src/app/actions/admin-supervision.ts) | `generateSupervisionToken` | [admin-small-actions.test.ts](../../apps/web/src/app/actions/__tests__/admin-small-actions.test.ts) |
| [admin-tables.ts](../../apps/web/src/app/actions/admin-tables.ts) | `getTablesList`, `getActiveGames`, `setGameStatus`, `kickPlayer`, `createTable`, `createCustomTable`, `updateTable`, `toggleTableActive`, `deleteTable`, `cleanupStaleGames`, `getTableFinancials`, `getLobbyTables` | [admin-ledger-and-tables.test.ts](../../apps/web/src/app/actions/__tests__/admin-ledger-and-tables.test.ts) |
| [admin-users.ts](../../apps/web/src/app/actions/admin-users.ts) | `getUsersList`, `adjustUserBalance`, `toggleBanStatus` | [admin-users.test.ts](../../apps/web/src/__tests__/actions/admin-users.test.ts) |
| [admin-wallet.ts](../../apps/web/src/app/actions/admin-wallet.ts) | `processTransaction`, `getPendingDeposits` | [admin-wallet.test.ts](../../apps/web/src/__tests__/actions/admin-wallet.test.ts) |

También intervienen los siguientes puntos de entrada.

- [Acceso](../../apps/web/src/app/%28auth%29/auth-actions.ts) gestiona alta, inicio de sesión, configuración y comprobación de TOTP y consumo de códigos de recuperación.
- [Repeticiones](../../apps/web/src/app/actions/replays.ts) expone `getAllReplays`, `getAdminReplaysSummary` y `getAdminReplayDetail`.
- [Soporte](../../apps/web/src/app/actions/support.ts) gestiona la bandeja, el historial, los mensajes, el cierre y los adjuntos de conversaciones.
- [Exportación de recuperación](../../apps/web/src/app/api/admin/recovery/export/route.ts) produce el CSV de incidentes terminales.
- [Control de salas](../../apps/game-server/src/services/admin-rooms.ts) tramita las órdenes internas. [MesaRoom](../../apps/game-server/src/rooms/MesaRoom.ts) y [AdminCommand](../../apps/game-server/src/rooms/commands/AdminCommand.ts) ejecutan la moderación.

---

## 3. Server Actions — Referencia por Módulo

### `admin-dashboard.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `getAdminDashboardStats()` | — | `Promise<AdminDashboardStats>` | Recopila todos los KPIs del dashboard mediante múltiples queries y una consulta al game server |

**Fuentes de datos de `getAdminDashboardStats`:**

| KPI | Fuente |
|---|---|
| `pendingDeposits` | `deposit_requests` WHERE `status = 'pending'` |
| `pendingWithdrawals` | `withdrawal_requests` WHERE `status = 'pending'` |
| `activeUsers` | RPC `get_active_users_count()` |
| `fraudAccountsCount` | RPC `admin_shared_device_count()`. Devuelve titulares distintos en 30 días. Una lectura fallida deja el indicador sin datos. |
| `activeGames` | `getActiveGames()` cuenta mesas con jugadores. Si falla, se intenta una estimación con la base. |
| `totalUsersBalance` y `totalLedgerBalance` | Saldos de billeteras y neto confirmado de la misma lectura de `commercial_ledger_snapshot()` |
| `totalRake` y `volume24h` | Débitos de comisión históricos y apuestas de las últimas 24 horas de esa misma lectura |
| `pendingSupport` | `support_tickets` en estado `pending` |
| `pendingAlerts` | `table_help_requests` en estado `pending` o `attending` |
| `vaultStatus` | RPC `get_vault_status()` |

---

### `admin-recovery.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `getAdminRecoveryIncidents()` | — | `Promise<AdminRecoveryIncident[]>` | Compatibilidad con el resumen histórico original |
| `getAdminRecoveryIncidentPage(filters?)` | estado, causa, búsqueda, fechas y cursor opcionales | `Promise<RecoveryIncidentPage>` | Consulta terminal paginada con cursor estable y disponibilidad de replay |
| `getAdminRecoveryRefunds(gameId)` | UUID de juego | `Promise<AdminRecoveryRefund[]>` | Detalle terminal de refunds con enlaces al ledger, sin `operation_id` ni metadata privada |
| `reconcileRecoveryRefund({ refundId, reason })` | UUID de refund y motivo operativo | resultado con refund y ledger | Delega la reconciliación idempotente a la RPC; no acepta monto, jugador ni `operation_id` del cliente |
| `closeRecoveryIncident({ incidentId, reason, confirmed })` | UUID, motivo y confirmación | Respuesta idempotente de un cierre previo o error | Los cierres nuevos están bloqueados |
| `getAdminRecoveryIncidentExport(filters?)` | filtros terminales | resumen CSV | Fuente de `GET /api/admin/recovery/export`; el Route Handler aplica escape anti-fórmulas y cabeceras de descarga seguras |

La RPC `list_admin_recovery_incidents_v2` solo acepta filtros parametrizados, limita la página en servidor y ordena por `detected_at DESC, game_id DESC`. Conserva Admin Blindness: devuelve únicamente metadata terminal, conteos agregados de refunds y si existe replay; no expone checkpoints, roster ni datos por jugador.

La RPC financiera `reconcile_game_recovery_refund(refundId, reason)` bloquea el refund, exige incidente terminal y juego finalizado, reutiliza el `operation_id` existente y valida cualquier crédito previo antes de crear uno. Al completarse, enlaza el ledger, marca el refund y registra `recovery_refund_reconciled` en auditoría dentro de la misma transacción.

La [migración de contención](../../supabase/migrations/20261108040000_contener_cierre_recovery.sql) permite a `close_game_recovery_incident` devolver `already_closed` para un incidente terminal ya cerrado. Bloquea todo cierre nuevo, incluso con reconocimiento y devoluciones enlazadas al ledger. Se necesita evidencia financiera verificable y auditada. Conservar el incidente en revisión. La llamada no crea créditos ni modifica devoluciones.

---

### `admin-users.ts`

La [migración comercial del directorio](../../supabase/migrations/20261229051314_admin_shared_device_directory.sql) se aplica después de la detección de dispositivos y antes de la web. `admin_shared_device_users()` comprueba el rol y el segundo factor, descarta pares vencidos y exige que ambos perfiles sigan siendo jugadores. Expone solo el conjunto de titulares. La tabla de pares permanece privada. El recuento y el directorio usan ese mismo conjunto.

`getUsersList({ query, sharedOnly, before })` consulta `admin_user_directory` con las políticas de la sesión. Devuelve hasta 50 filas por página y un indicador de continuación. El cursor conserva la fecha de alta con microsegundos y el identificador original. Las cuentas sin fecha se ordenan al final. El enlace anterior `?q=fraud` abre el mismo filtro que `?device=shared`. El filtro se conserva al buscar y el cursor se reinicia. `toggleBanStatus` llama a `set_player_ban`.

`adjustUserBalance(userId, deltaCents, reason, operationId)` exige un entero seguro distinto de cero, motivo y referencia de operación. La RPC `admin_adjust_user_balance` confirma el saldo final. El reintento con la misma referencia conserva un único asiento, una notificación y una entrada de auditoría.

### `admin-wallet.ts`

`getPendingDeposits` admite un identificador opcional. `processTransaction(requestId, status)` exige confirmación de `process_admin_transaction` para aprobar o rechazar el pago. La operación financiera usa la referencia de la solicitud. El registro de la decisión forma parte de esa transacción. Un fallo al insertar la auditoría revierte también el pago.

**Recarga en mesa · [PR 30](https://github.com/joseCarlos1342/Mesa_primera/pull/30).** Tras recibir un depósito confirmado con estado `completed`, [la acción de caja](../../apps/web/src/app/actions/admin-wallet.ts) publica en `wallet_credit` solo el identificador del jugador. La espera del aviso se limita a tres segundos. Un fallo de Redis no cambia la aprobación ni justifica repetirla.

[WalletSync](../../apps/game-server/src/rooms/core/WalletSync.ts) serializa las lecturas por jugador. Toma los movimientos confirmados posteriores al último `ledger.sequence` aplicado y actualiza las fichas una sola vez. La lectura continúa por páginas cuando hay más de 100 movimientos. Si se pierde el aviso, la revisión de recargas pendientes en espera (cada 15 segundos por defecto mientras haya solicitudes en seguimiento), el retorno al lobby o la reconexión permiten recuperar movimientos. El aviso no fija el importe.

---

### `admin-tables.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `getTablesList(category?, page?)` | `TableCategory?`, `number?` | `Promise<Table[]>` | Ordena el catálogo paginado por posición y después por identificador. |
| `getActiveGames()` | — | `Promise<AdminGameView[]>` | Salas del motor con datos operativos |
| `createTable(input)` | `{ name, max_players?, game_type?, lobby_slot? }` | `Promise<{ success: true }>` | Crea una mesa común con configuración financiera fija |
| `createCustomTable(input)` | `{ name, max_players, min_entry_cents, min_pique_cents, disabled_chips, game_type? }` | `Promise<{ success: true }>` | Crea una mesa personalizada y valida sus montos y fichas |
| `updateTable(tableId, data)` | `string`, campos editables de `tables` | `Promise<{ success: true }>` | Actualiza una mesa; bloquea campos financieros en mesas comunes y valida los de mesas personalizadas |
| `setGameStatus(target, status)` | sala y partida, estado | Confirmación | Pausa, reanuda o cierra la sala |
| `kickPlayer(target, playerId)` | sala y partida, sesión | Confirmación | Retira a un jugador conforme a E-010 |
| `getTableFinancials(page?)` | `number?` | `Promise<TableFinancials[]>` | Ordena por última actividad, con los valores nulos al final y el identificador de mesa para desempatar. |

En `/admin/tables`, los parámetros `catalogo` y `resultados` comienzan en 1 y se conservan por separado. La [paginación](../../apps/web/src/lib/admin-pagination.ts) solicita 21 filas por consulta. La vista muestra 20 y usa la última únicamente para decidir si ofrece **Siguiente**. El motor entrega las salas en vivo por una vía independiente.

**Denominaciones de fichas válidas** (`VALID_CHIP_DENOMS`):

```typescript
const VALID_CHIP_DENOMS = [100000, 200000, 500000, 1000000, 2000000, 5000000] as const;
// Equivalen a: $1.000, $2.000, $5.000, $10.000, $20.000, $50.000 COP
```

**Montos de mesas personalizadas:**

- La UI recibe importes en pesos COP enteros y los convierte a centavos antes de llamar a la action.
- `createCustomTable` y `updateTable` exigen enteros seguros positivos, múltiplos de `100000` centavos (`$1.000 COP`) y `min_entry_cents >= min_pique_cents`.
- Los presets del admin residen en `src/config/table-presets.ts`; no representan una configuración persistida por local.

---

### `admin-rake.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `getAdminRakeData(page?, pageSize?)` | `number = 1`, `number = 50` | `Promise<{ entries: RakeEntry[]; stats: RakeStats; count: number }>` | Paginación del ledger filtrado por `type = 'rake'` con métricas de 24h y 7d |

---

### `admin-search.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `detectIdentifier(raw)` | `string` | `DetectedIdentifier` | Función pura que clasifica el input como `uuid`, `seed` o `username` mediante regex |
| `globalSearch(query)` | `string` | `Promise<ActionResult<AdminSearchReport>>` | Valida el identificador, detecta tipo y lanza búsquedas paralelas en entidades históricas relevantes |

**Entidades que indexa `globalSearch` según tipo:**

| Tipo | Tablas buscadas |
|---|---|
| `uuid` | `ledger`, `deposit_requests`, `withdrawal_requests`, `game_replays`, reclamos, `server_alerts` |
| `seed` | `game_replays` (campo `rng_seed`) |
| `username` | `profiles`, reclamos y alertas del perfil; investigaciones relacionadas |

`/admin/consultas` también contiene la bandeja de reclamos de jugadores. Esos reclamos no son investigaciones internas: el enlace de escalamiento abre `/admin/disputes/new?q=...`, y el servidor vuelve a ejecutar `globalSearch` para construir la evidencia.

---

### `admin-disputes.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `createDispute(input)` | título, descripción, tipo, prioridad, fuente, sujetos y referencias opcionales | `Promise<ActionResult<{ id: string }>>` | Crea la investigación mediante `create_admin_investigation`; si recibe `source_query`, resuelve la evidencia de nuevo en el servidor y la base de datos la normaliza |
| `startDispute(disputeId)` | `string` | `Promise<ActionResult<...>>` | Ejecuta `start_admin_investigation`; toma el admin desde `auth.uid()`, lo asigna y cambia `open` a `investigating` |
| `resolveDispute(disputeId, resolution)` | `string`, `{ outcome, notes }` | `Promise<ActionResult<...>>` | Cierra desde `investigating` con `no_action`, `warning` o `sanction` |
| `proposeDisputeCompensation(disputeId, input)` | `string`, `{ userId, amountCents, reason }` | `Promise<ActionResult<...>>` | Registra una compensación propuesta sin tocar el ledger |
| `cancelDisputeCompensation(disputeId, reason)` | `string`, `string` | `Promise<ActionResult<...>>` | Cancela una propuesta pendiente, conserva un evento auditado y permite proponer una corrección |
| `approveDisputeCompensation(disputeId)` | `string` | `Promise<ActionResult<...>>` | Confirma la compensación, acredita el ledger de forma atómica/idempotente y resuelve con `compensation` |
| `dismissDispute(disputeId, reason)` | `string`, `string` | `Promise<ActionResult<...>>` | Cambia `investigating` a `dismissed` con resultado `no_action` |
| `listDisputes(filters?)` | estado, prioridad, tipo y límite opcionales | `Promise<ActionResult<AdminDisputeCase[]>>` | Filtra por `status`, `priority` e `investigation_type` |

La evidencia que llega desde una búsqueda no se acepta desde el cliente: `createDispute` conserva la consulta e invoca `globalSearch` en el servidor. Después, `create_admin_investigation` verifica en la base de datos la existencia de cada entidad, exige estado `finished` para toda referencia asociada a una partida y reconstruye etiquetas normalizadas. Una alerta con `room_id` y sin `game_id` se rechaza porque una sala puede contener tanto partidas anteriores como una activa. El trigger impide modificar después la clasificación, los sujetos y la evidencia.

---

### `admin-audit.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `logAdminAction(adminId, action, targetType, targetId, details?, options?)` | ver más abajo | `Promise<void>` | Inserta en `admin_audit_log`; llamado internamente por todas las demás actions |
| `getAuditLog(filters?)` | `AuditLogFilters \| number` | `Promise<AuditLogEntry[]>` | Consulta el log con filtros opcionales; acepta número como shorthand para `limit` |

**Firma completa de `logAdminAction`:**

```typescript
logAdminAction(
  adminId:    string | null,        // UUID del admin (null si fue el sistema)
  action:     string,               // Nombre descriptivo de la acción
  targetType: string,               // Tipo de entidad afectada
  targetId:   string,               // ID de la entidad afectada
  details?:   Record<string, unknown>,
  options?: {
    context?:      string
    before_state?: Record<string, unknown> | null
    after_state?:  Record<string, unknown> | null
    actor_kind?:   'admin' | 'system'
    actor_label?:  string
    ip_address?:   string
  }
): Promise<void>
```

---

### `admin-broadcast.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `sendBroadcast(data)` | `{ title: string, body: string, type: string }` | `Promise<{ success: true; count: number }>` | Inserta notificaciones en masa para todos los perfiles con `role = 'player'` |
| `getBroadcastHistory()` | — | `Promise<BroadcastEntry[]>` | Lista broadcasts previos ordenados por fecha |

---

### `admin-settings.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `getRulebook()` | — | `Promise<string>` | Lee `site_settings WHERE id = 'rulebook'`; retorna string Markdown |
| `updateRulebook(newContent)` | `string` | `Promise<{ success: true }>` | Publica el anexo y registra el cambio con `admin_publish_rulebook` |

---

### `admin-server-alerts.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `getServerAlerts(input?)` | `AlertFilters` | `Promise<AlertPage>` | Hasta 50 avisos ordenados por fecha e identificador. El cursor conserva ambos campos. |
| `resolveAlert(alertId)` | `string` | `Promise<string>` | Resuelve un aviso general con auditoría y devuelve la fecha confirmada. |
| `reviewCollusion(alertId, outcome)` | `string`, `ReviewOutcome` | `Promise<ReviewReceipt \| null>` | Confirma la decisión y devuelve la referencia del expediente si procede. Si ya había otro resultado devuelve `null` y el panel vuelve a consultar la lista. |
| `getUnresolvedAlertCount()` | — | `Promise<number>` | Cuenta las alertas pendientes del resumen. |

La [migración de revisión comercial](../../supabase/migrations/20261229055336_collusion_reviews.sql) agrega el resultado y el expediente a `admin_alert_feed`. La primera página de colusión sin búsqueda y con todas las severidades incluye `review_summary`. El recuento usa la fecha de creación de los últimos 30 días e incluye resueltos incluso al consultar solo pendientes.

`admin_review_collusion` toma un bloqueo de fila. Repetir la misma decisión devuelve el recibo original. Otra decisión devuelve `P0409`. La RPC confirma juntos el cierre, el expediente opcional y la auditoría. El navegador solo envía el identificador del aviso y la decisión. La [prueba de concurrencia](../../supabase/tests/20261229055336_collusion_reviews_races.test.sql) comprueba el responsable, las referencias y la reversión completa ante un fallo de auditoría.

---

### `admin-supervision.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `generateSupervisionToken(roomId)` | `string` | `Promise<{ token: string }>` | Genera UUID y lo almacena en Redis con TTL de 60s; permite al cliente Colyseus conectarse a la sala como espectador |

**Flujo del token de supervisión:**
```
Admin accede a /admin/spectate/[roomId]
  → Server action generateSupervisionToken(roomId)
    → token = crypto.randomUUID()
    → redis.setex(`supervision:${roomId}:${token}`, 60, JSON.stringify({ adminId, roomId }))
    → logAdminAction('supervision_token_generated', ...)
  → Cliente usa token para conectarse a Colyseus con rol de espectador
  → Colyseus valida token en Redis antes de permitir unión
```

---

### `admin-sanctions.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `createSanction(input)` | `SanctionInput` | `Promise<{ success: boolean; sanction?: SanctionRecord }>` | Inserta en `user_sanctions`; registra en auditoría con `source_room_id` |
| `revokeSanction(sanctionId)` | `string` | `Promise<{ success: boolean }>` | Actualiza `revoked_at` y `revoked_by`; registra revocación en auditoría |
| `getActiveSanctions(userId)` | `string` | `Promise<SanctionRecord[]>` | Lista sanciones activas (no revocadas o no expiradas) de un usuario |

---

## 4. RPCs de Supabase Relevantes para el Admin

### `process_ledger_entry()`

Vía central de inserción en el ledger. Corre como `SECURITY DEFINER` y su versión actual contempla serialización por usuario y tipos ampliados.

```sql
process_ledger_entry(
  p_user_id       UUID,
  p_amount_cents  INT,
  p_type          TEXT,     -- 'deposit'|'withdrawal'|'bet'|'win'|'rake'|'refund'|'adjustment'|'transfer'|'bonus'
  p_direction     TEXT,     -- 'credit' | 'debit'
  p_game_id       UUID   DEFAULT NULL,
  p_table_id      UUID   DEFAULT NULL,
  p_description   TEXT   DEFAULT NULL,
  p_reference_id  TEXT   DEFAULT NULL,
  p_counterpart_id UUID  DEFAULT NULL,
  p_approved_by   UUID   DEFAULT NULL,
  p_metadata      JSONB  DEFAULT NULL
) RETURNS JSONB
```

**Retorno en caso de éxito:**
```json
{ "success": true, "ledger_id": "...", "balance_after": 12345 }
```

**Retorno en caso de error:**
```json
{ "error": "Saldo insuficiente" }
```

---

### `process_admin_transaction()`

Procesa solicitudes de depósito o retiro en un solo paso atómico.

```sql
process_admin_transaction(
  p_request_id UUID,     -- ID de deposit_requests o withdrawal_requests
  p_status     TEXT      -- 'completed' | 'failed'
) RETURNS JSONB
```

El RPC detecta automáticamente si el `p_request_id` corresponde a un depósito o a un retiro, y llama a `process_ledger_entry` internamente con el `type` y `direction` correctos.

---

### RPCs de investigaciones internas

| RPC | Garantía principal |
|---|---|
| `create_admin_investigation` | Crea el expediente y su evento `opened`; rechaza partidas no terminadas |
| `start_admin_investigation` | Transición única `open` → `investigating`; asigna `auth.uid()` sin UUID aportado por el cliente |
| `resolve_admin_investigation` | Transición `investigating` → `resolved` con `no_action`, `warning` o `sanction` |
| `dismiss_admin_investigation` | Transición `investigating` → `dismissed` con justificación |
| `propose_admin_investigation_compensation` | Guarda propuesta, beneficiario vinculado, monto, motivo y `operation_id`; no acredita saldo |
| `cancel_admin_investigation_compensation` | Cancela una propuesta pendiente con motivo, registra `compensation_cancelled` y libera el expediente para una propuesta corregida |
| `approve_admin_investigation_compensation` | Bajo bloqueo del expediente, valida íntegramente el movimiento idempotente si ya existe o llama a `process_ledger_entry`; acredita una sola vez y resuelve con `compensation` |

La idempotencia financiera se apoya en `compensation_operation_id` y en un índice único sobre el `operation_id` guardado en el metadata del ledger. Si encuentra un movimiento previo, la aprobación compara beneficiario, monto, dirección `credit`, tipo `adjustment`, referencia de investigación, `game_id`, estado `completed` y metadata de clase, operación e investigación. Cualquier diferencia aborta el flujo. La aprobación, el enlace al movimiento y el cierre se realizan en la misma RPC.

En la etapa de un solo admin, propuesta y confirmación no implementan separación de funciones: son dos pasos explícitos para revisar datos antes de una mutación financiera irreversible.

---

### `award_pot()`

Usado por el Game Server al cerrar cada mano. Inserta dos entradas atómicas: win (crédito al ganador) y rake (débito de la comisión).

```sql
award_pot(
  p_winner_id   UUID,
  p_payout      INT,   -- Monto neto al ganador (en centavos)
  p_rake        INT,   -- Comisión de la casa (en centavos)
  p_game_id     UUID,
  p_table_id    UUID   DEFAULT NULL
) RETURNS JSONB
```

---

### Conciliación comercial

La [migración de conciliación](../../supabase/migrations/20261229044902_commercial_ledger_reconciliation.sql) se aplica antes de actualizar el motor y la web comercial. Beta mantiene su propia conciliación. Las RPC anteriores `get_total_users_balance()` y `get_ledger_net_balance()` siguen disponibles para versiones anteriores. Dos llamadas independientes pueden observar momentos distintos si se aprueba una recarga entre ellas.

- El panel llama a `commercial_ledger_snapshot()` con el rol de administrador y segundo factor. Solo recibe totales y recuentos. El informe interno compara cada billetera con el último saldo y los asientos confirmados, comprueba la secuencia y las referencias, empareja los dos asientos con cada envío y contrasta premios brutos, comisiones y devoluciones. Los pozos abiertos pueden conservar aportes sin repartir. El panel descarta lecturas parciales o incoherentes.
- El contador `invalid_requests` agrupa recargas y retiros por referencia de solicitud. Cada aprobación debe tener fecha, revisor y un solo asiento confirmado con el mismo titular, importe, tipo, dirección y revisor. Se señalan las referencias ambiguas, los movimientos con aprobación sin solicitud y los cobros o abonos asociados a solicitudes pendientes o rechazadas. Un movimiento directo sin aprobador ni solicitud se comprueba en el resto de la conciliación. El panel muestra **Movimientos por revisar** incluso si la diferencia neta es cero. Una respuesta sin el contador se considera incompleta.
- El motor llama a `audit_commercial_ledger()` con `service_role` al inicio de cada hora. Una incidencia genera como máximo un aviso por cuenta y otro global por hora UTC. La alerta y su registro `SYSTEM_INTEGRITY_ALERT` se confirman juntos. Ninguna función de conciliación modifica fichas o devuelve cartas.
- Si la revisión horaria queda incompleta, el motor emite una alerta técnica e intenta encolar una nueva consulta a los 60 segundos. Una discrepancia confirmada requiere revisión. El consumidor de la cola solo marca el trabajo como correcto cuando confirma el informe completo sin incidencias.

---

### `get_vault_status()`

Calcula la cobertura del vault: relación entre el saldo total de usuarios y el capital total depositado.

```sql
get_vault_status() RETURNS TABLE(
  status           TEXT,    -- 'OPERATIVO' | 'ALERTA' | 'CRÍTICO' | 'DESCONOCIDO'
  coverage_percent NUMERIC,
  total_balance    BIGINT,
  total_deposits   BIGINT,
  total_withdrawals BIGINT
)
```

---

### `check_account_eligibility(p_user_id)`

Verifica si un usuario puede acceder a la plataforma (ausencia de sanciones activas).

```sql
check_account_eligibility(p_user_id UUID) RETURNS JSONB
-- { "eligible": true } | { "eligible": false, "reason": "...", "sanction_type": "..." }
```

---

## 5. Tipos TypeScript del Dominio Admin

### `AdminDashboardStats` (`admin-dashboard.ts`)

```typescript
type AdminDashboardStats = {
  activeUsers: number | null
  totalLedgerBalance: number | null
  totalUsersBalance: number | null
  totalRake: number | null
  fraudAccountsCount: number | null
  pendingDeposits: number
  pendingWithdrawals: number
  activeGames: number | null
  occupiedSeats: number | null
  activeGamesSource: "motor" | "estimacion" | "sin_datos"
  ledgerIntegrityStatus: "OPERATIVO" | "ALERTA" | "CRÍTICO" | "DESCONOCIDO"
  ledgerIntegrityDiff: number | null
  volume24h: number | null
  pendingSupport: number
  pendingAlerts: number
  vaultStatus: "OPERATIVO" | "ALERTA" | "CRÍTICO" | "DESCONOCIDO"
  vaultCoverage: number
  vaultBalance: number
  vaultTotalDeposits: number
  vaultTotalWithdrawals: number
  warnings: string[]
  fetchedAt: string
}
```

### `AdminUserView` (`admin-users.ts`)

```typescript
type AdminUserView = {
  id: string
  username: string
  display_name: string
  phone: string
  balance_cents: number | null
  role: "player" | "admin"
  is_banned: boolean
  ban_reason: string | null
  created_at: string | null
  sharesDevice: boolean
  games_played: number
}
```

### `AdminGameView` (`admin-tables.ts`)

El esquema `roomOverview` valida sala, partida, nombre, estado, capacidad, entrada mínima y lista de asistentes. Cada asistente expone identificador de sesión, nombre visible, posición y estado de conexión. La aplicación descarta campos adicionales.

### `AdminDisputeCase` (`types/admin-search.ts`)

```typescript
interface AdminDisputeCase {
  id: string
  status: DisputeStatus          // 'open' | 'investigating' | 'resolved' | 'dismissed'
  priority: DisputePriority      // 'low' | 'medium' | 'high' | 'critical'
  investigation_type: InvestigationType // integridad, colusión, fraude, abuso de bonos o conducta
  source: InvestigationSource    // 'manual' | 'global_search' | 'server_alert' | 'replay'
  title: string
  description: string
  opened_by: string
  assigned_to: string | null
  support_ticket_id: string | null // referencia legacy; no define el flujo actual
  subject_user_ids: string[]
  game_id: string | null          // solo partidas finished
  room_id: string | null
  evidence_snapshot: EvidenceLink[]
  resolution_notes: string | null
  resolved_at: string | null
  resolved_by: string | null
  resolution_outcome: InvestigationOutcome | null // no_action | warning | sanction | compensation
  compensation_status: 'proposed' | 'approved' | null
  compensation_ledger_id: string | null
  created_at: string
  updated_at: string
}
```

### `AdminSearchReport` (`types/admin-search.ts`)

```typescript
interface AdminSearchReport {
  query: string
  detected: DetectedIdentifier   // { raw, type: 'uuid'|'seed'|'username'|'unknown', normalized }
  matches: SearchMatch[]         // [ { entity, id, label, detail } ]
  searched_at: string
}
```

### `SanctionType` y `SanctionRecord` (`admin-sanctions.ts`)

```typescript
type SanctionType = 'full_suspension' | 'game_suspension' | 'permanent_ban'

type SanctionRecord = {
  id: string
  user_id: string
  sanction_type: SanctionType
  reason: string
  applied_by: string
  source_room_id: string | null
  starts_at: string
  expires_at: string | null
  revoked_at: string | null
  revoked_by: string | null
  metadata: Record<string, unknown>
  created_at: string
}
```

### `ServerAlert` (`admin-server-alerts.ts`)

```typescript
type ServerAlert = {
  id: string
  severity: "critical" | "warning" | "info"
  category: string               // 'identity' | 'settlement' | 'discrepancy' | 'collusion' | 'refund' | 'system'
  title: string
  message: string | null
  metadata: Record<string, any>
  room_id: string | null
  game_id: string | null
  player_id: string | null
  resolved: boolean
  resolved_at: string | null
  resolved_by: string | null
  created_at: string
}
```

### `AuditLogEntry` (`admin-audit.ts`)

```typescript
type AuditLogEntry = {
  id: string
  admin_id: string | null
  action: string
  target_type: string | null
  target_id: string | null
  details: Record<string, unknown>
  context: string | null
  before_state: Record<string, unknown> | null
  after_state: Record<string, unknown> | null
  actor_kind: 'admin' | 'system'
  actor_label: string | null
  ip_address: string | null
  created_at: string
  admin?: { display_name: string } | null
}
```

---

## 6. Componentes Compartidos del Panel

| Componente | Tipo | Descripción |
|---|---|---|
| `AdminGlobalSearch` | Client | Buscador omnisearch en el header del panel; llama a `globalSearch` |
| `DashboardAutoRefresh` | Client | Refresca el dashboard periódicamente en background |
| `DashboardWarnings` | Server | Renderiza banner de advertencias críticas desde `warnings[]` del dashboard |
| `LedgerRealtimeRefresh` | Client | Suscripción a Supabase Realtime en la tabla `ledger`; fuerza re-render al recibir INSERT |
| `LedgerFilters` | Client | Controles de filtro por tipo de transacción en la vista del ledger |
| `UserLedgerTable` | Client/Server | Tabla del historial de ledger de un usuario específico |
| `UserSearch` | Client | Input de búsqueda + filtros para la lista de usuarios |
| `UserBanControl` | Client | Toggle ban/unban con confirmación y campo de motivo; llama a `toggleBanStatus` |
| `UserBalanceControl` | Client | Formulario de ajuste de saldo con validación de monto y motivo; llama a `adjustUserBalance` |
| `TableControls` | Client | Botones de pausa/reanudación de sala; llama a `setGameStatus` |
| `PlayerControls` | Client | Botón de expulsión con confirmación; llama a `kickPlayer` |
| `CreateTableModal` | Client | Modal de formulario para crear mesas; valida denominaciones |
| `SupportConversationList` | Client | Lista de tickets + selección + respuesta en tiempo real |
| `AuditFilters` | Client | Filtros combinables para el log de auditoría |

---

## 7. Token de Supervisión (Colyseus)

Para que el admin pueda observar una sala sin ser un participante oficial, el sistema implementa un token de corta vida almacenado en Redis:

```
1. Admin navega a /admin/spectate/[roomId]
2. Next.js llama a generateSupervisionToken(roomId) en el servidor
3. Se genera token = crypto.randomUUID()
4. Redis almacena: supervision:{roomId}:{token} → { adminId, roomId }  con TTL 60s
5. El token se pasa al componente cliente de Colyseus
6. El cliente se une a la sala de Colyseus enviando el token
7. Colyseus consume el token para esa sala antes de autorizar al espectador
8. Si el token expiró o no existe, Colyseus rechaza la conexión
```

**Por qué 60 segundos:** El tiempo es suficiente para que el cliente abra el WebSocket; después, la sesión de Colyseus la gestiona el propio estado de la sala. Si el admin recarga la página, necesita un nuevo token.

---

## 8. Integración con el Game Server

El admin interactúa con el Game Server de dos formas:

### 8.1 Mesas en el resumen

El resumen usa `getActiveGames()`, la misma consulta protegida que Mesas. Cuenta las salas con al menos un jugador y excluye a los espectadores. Si alguna sala falla al responder o el motor no confirma la lista completa, el resumen muestra el estado «Sin confirmar» y una estimación de las partidas abiertas creadas en las últimas 24 horas. Si también falla la base, muestra «No disponible». Un cero requiere una consulta satisfactoria. Mesas y Alertas conservan los resúmenes disponibles incluso si otra sala falla.

### 8.2 Mesas y supervisión en vivo

La web consulta la lista y envía órdenes por `POST /api/internal/admin/rooms`. El destino combina `roomId:gameId` y distingue cada reparto del lobby. La cabecera interna `x-room-ticket` identifica un permiso de un solo uso emitido para esa orden. La RPC `admin_finish_room_command` registra el resultado con el mismo identificador que la intención. Antes de cerrar una mano activa se confirma su cancelación según [E-010](../game/GAME_SCENARIOS.md). Si falta la confirmación, la sala permanece bloqueada para revisión.

Si la base confirma la cancelación y otra revisión impide completar la expulsión o el cierre, Mesas avisa al operador. Los saldos confirmados se conservan y la revisión sigue vigente. El motor solicita registrar `room_command_unconfirmed` con el resultado `hand_cancelled`. Si fallan ambos intentos de guardar el resultado, el panel advierte que la auditoría está pendiente. La cancelación sigue confirmada aunque falte el registro final.

Si se pierde el acuse de una cancelación o del cierre de una mano ya premiada, el resultado es `unconfirmed`. Revisar la sala y la auditoría antes de cualquier nueva orden. En una mano premiada, el motor solo permite reintentar el cierre de la misma mano bajo el mismo bloqueo. El reintento no vuelve a repartir premios.

El acceso por WebSocket exige una reserva confirmada en Redis. La supervisión recibe un esquema vacío, sin actualizaciones de juego ni retransmisiones de jugadas. El mensaje `admin:overview` contiene únicamente presencia y estado general. Las órdenes de moderación de voz tienen confirmación independiente.

El permiso de sala admite 60 emisiones por administrador y minuto en PostgreSQL, incluso si se solicita fuera de la web. Repetir un acuse idéntico devuelve la confirmación original. Una segunda revocación de sanción conserva la fecha y el autor de la primera.

Una reconexión durante los 60 segundos de gracia conserva la identidad de voz. Cuando empieza una retirada, el motor separa la identidad del jugador antes de esperar a LiveKit. Si el jugador recupera su asiento, recibe una identidad nueva y los reintentos siguen apuntando a la anterior.

La web descarta firmas que tarden diez segundos o más desde la solicitud de autorización. Los tokens duran cinco minutos. Para cubrir también las firmas en curso, el motor fija el [corte de revocación de LiveKit Cloud](https://docs.livekit.io/intro/basics/rooms-participants-tracks/participants/) 30 segundos después de la retirada del asiento. Mantener sincronizados los relojes de la web y el motor. Esta revocación requiere LiveKit Cloud.

Al expulsar, el motor comprueba también las retiradas pendientes de la misma cuenta en la sala, aunque el asiento actual no haya usado voz. Antes de llamar a LiveKit, el motor intenta guardar en Redis la sala y la identidad aleatoria del asiento en `mesa:estable:voice-removals`. Si el motor se detiene después del registro, otro consumidor puede continuar la retirada. Si Redis falla, el motor intenta igualmente la revocación inmediata. El consumidor consulta la cola cada 15 segundos. Los reintentos se reservan durante un minuto y se eliminan cuando LiveKit confirma la retirada. Con el corte explícito, un error 404 mantiene el asiento en la cola porque su ausencia por sí sola no acredita la revocación del token. Si el error persiste, revisar la configuración de LiveKit Cloud. Cuando LiveKit confirma la retirada, Redis conserva el acuse de la sala y el asiento durante 24 horas para que otro motor pueda reconocerlo. Si falta el acuse, se vuelve a consultar al proveedor.

La auditoría registra el resultado inicial si se confirma la escritura. Si ambos intentos de registrar `voice_pending` fallan, Mesas advierte que la auditoría está pendiente. Cada operación de voz con Redis espera hasta un segundo. Una respuesta tardía puede llegar después. Si el motor no confirma la retirada inmediata ni el registro de la tarea, intenta emitir una alerta crítica por asiento incluso en una salida ordinaria. Si también falla el canal de alertas, el registro del motor es la referencia.

1. Ante cada aviso de voz pendiente, buscar `[voz] Retirada sin confirmar.` en los registros del motor a la hora de la incidencia. Cada entrada identifica la sala (`room`), el asiento efímero (`seat`) y si se confirmó la cola (`queued`). Revisar cada asiento por separado. No deducir la identidad a partir de la cuenta ni del asiento actual.
2. Si figura `queued: false` o aparece `[voz] No se pudo encolar una retirada pendiente.`, comprobar la revocación en LiveKit Cloud y solicitarla si no está confirmada. Si figura `queued: true`, comprobar el consumidor y el acuse. Con acceso de lectura al Redis privado, el miembro de `mesa:estable:voice-removals` es el par JSON `["sala","asiento"]`. El valor `1` en `mesa:estable:voice-removals:confirmed:["sala","asiento"]` acredita la retirada durante 24 horas. La ausencia del miembro de la cola no basta para confirmarla.
3. Si no se dispone del acuse o de acceso a Redis, pedir al responsable de LiveKit Cloud que confirme la revocación del asiento original. Cerrar la incidencia solo después de confirmar la revocación y la ausencia de esa conexión. Dejar constancia del resultado y la hora. No repetir la expulsión de la cuenta.

El motor inicia el consumidor con el mismo cliente Redis que guarda las tareas, también cuando usa el valor predeterminado local.

**Cambio de versión de voz.** Antes de habilitar la emisión por asiento, detener la emisión de tokens anteriores y drenar las mesas. Esperar a que caduque el último token anterior y comprobar en LiveKit que no queden participantes de esa versión. La expiración del token no cierra conexiones abiertas. Si queda alguna, posponer el cambio. Habilitar la nueva web y el motor juntos. Aplicar la misma comprobación para revertir.

### 8.3 Entrega de difusiones

La RPC `admin_send_broadcast` registra el mensaje, la audiencia, cada notificación, los recibos y la auditoría en una sola transacción. Los clientes no pueden insertar notificaciones directamente. Los avisos sociales se generan desde sus funciones y disparadores autorizados.

## 9. Tabla de Trazabilidad Funcional

Relación de operaciones con las tablas y registros que utilizan. La edición estable procesa las órdenes financieras mediante las RPC de su propia migración. El identificador de un ajuste se conserva al reintentarlo.

| Facultad | Server Action | RPC Supabase | Tablas involucradas | Audit action |
|---|---|---|---|---|
| Ver KPIs del dashboard | `getAdminDashboardStats` | `commercial_ledger_snapshot`, `get_vault_status`, `get_active_users_count` | `deposit_requests`, `withdrawal_requests`, `wallets`, `ledger`, `player_transfers`, `games` | — |
| Listar usuarios | `getUsersList` | `admin_user_directory` | `profiles`, `wallets`, `integrity_device_pairs`, `player_stats` | — |
| Ajustar saldo | `adjustUserBalance` | `admin_adjust_user_balance` | `ledger`, `wallets`, `notifications` | `balance_adjusted` |
| Banear usuario | `toggleBanStatus` | `set_player_ban` | `profiles` | `user_banned` / `user_unbanned` |
| Ver ledger global | `getLedgerEntries` | — | `ledger` | — |
| Ver ledger por usuario | `getUserLedger` | — | `ledger` | — |
| Ver mesas activas | `getActiveGames` | — | Motor de salas | — |
| Consultar recovery terminal | `getAdminRecoveryIncidentPage` | `list_admin_recovery_incidents_v2` | `game_recovery_incidents`, `game_recovery_refunds`, `games`, `game_replays` | — |
| Crear mesa común | `createTable` | `admin_create_table` | `tables` | `table_created` |
| Crear mesa personalizada | `createCustomTable` | `admin_create_table` | `tables` | `table_created` |
| Pausar, reanudar o cerrar | `setGameStatus` | — | Motor de salas | `game_status_changed` |
| Expulsar jugador | `kickPlayer` | — | Motor de salas | `player_kicked` |
| Aprobar depósito | `processTransaction('completed')` | `process_admin_transaction` | `deposit_requests`, `ledger`, `wallets` | `transaction_approved` |
| Rechazar depósito | `processTransaction('failed')` | `process_admin_transaction` | `deposit_requests` | `transaction_rejected` |
| Aprobar retiro | `processTransaction('completed')` | `process_admin_transaction` | `withdrawal_requests`, `ledger`, `wallets` | `transaction_approved` |
| Rechazar retiro | `processTransaction('failed')` | `process_admin_transaction` | `withdrawal_requests` | `transaction_rejected` |
| Ver rake | `getAdminRakeData` | — | `ledger` | — |
| Búsqueda global | `globalSearch` | — | `ledger`, `deposit_requests`, `withdrawal_requests`, `game_replays`, `support_tickets`, `server_alerts`, `profiles`, `admin_dispute_cases` | — |
| Crear investigación | `createDispute` | `create_admin_investigation` | `admin_dispute_cases`, `admin_dispute_case_events` | `dispute_created` |
| Iniciar investigación | `startDispute` | `start_admin_investigation` | `admin_dispute_cases`, `admin_dispute_case_events` | `dispute_started` |
| Resolver investigación | `resolveDispute` | `resolve_admin_investigation` | `admin_dispute_cases`, `admin_dispute_case_events` | `dispute_resolved` |
| Proponer compensación | `proposeDisputeCompensation` | `propose_admin_investigation_compensation` | `admin_dispute_cases`, `admin_dispute_case_events` | `dispute_compensation_proposed` |
| Cancelar propuesta | `cancelDisputeCompensation` | `cancel_admin_investigation_compensation` | `admin_dispute_cases`, `admin_dispute_case_events` | `dispute_compensation_cancelled` |
| Confirmar compensación | `approveDisputeCompensation` | `approve_admin_investigation_compensation` | `admin_dispute_cases`, `admin_dispute_case_events`, `ledger`, `wallets` | `dispute_compensation_approved` |
| Leer auditoría | `getAuditLog` | — | `admin_audit_log` | — |
| Enviar broadcast | `sendBroadcast` | `admin_send_broadcast` | `profiles`, `notifications` | `broadcast_sent` |
| Editar reglamento | `updateRulebook` | `admin_publish_rulebook` | `site_settings` | `rulebook_updated` |
| Ver alertas del sistema | `getServerAlerts` | — | `server_alerts` | — |
| Resolver alerta | `resolveAlert` | — | `server_alerts` | `alert_resolved` |
| Supervisar sala en vivo | `generateSupervisionToken` | — | Redis | `supervision_token_generated` |
| Aplicar sanción | `createSanction` | — | `user_sanctions` | `sanction_created` |
| Revocar sanción | `revokeSanction` | — | `user_sanctions` | `sanction_revoked` |

---

*Ver también:*
- [ADMIN.md](ADMIN.md) — Guía funcional completa del administrador.
- [ADMIN_SECURITY.md](ADMIN_SECURITY.md) — Autenticación, RLS y restricciones de seguridad.
- [Plan original de Mesa Primera](../archive/audits/plan_primera_v3.md) · referencia histórica.
