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

Los 21 módulos `admin-*.ts` exportan 82 funciones asíncronas, incluidas las auxiliares internas y las compartidas con el jugador. La columna de pruebas enlaza casos de Jest por módulo. Las comprobaciones de autorización también se ejecutan a través de las acciones protegidas. El [recorrido de navegador y los ensayos SQL](../testing/TESTING.md) cubren la integración de los flujos descritos en la [guía funcional](ADMIN.md).

B1 utiliza fichas de demostración. Los módulos incluyen las respuestas de bloqueo para ajustes, compensaciones y pagos. Las operaciones financieras descritas para estable quedan fuera de esta edición.

| Módulo | Funciones | Pruebas de referencia |
|---|---|---|
| [admin-audit-export.ts](../../apps/web/src/app/actions/admin-audit-export.ts) | `exportAuditLog` | [admin-audit-export.test.ts](../../apps/web/src/app/actions/__tests__/admin-audit-export.test.ts) |
| [admin-audit.ts](../../apps/web/src/app/actions/admin-audit.ts) | `logAdminAction`, `getAuditLog` | [admin-audit.test.ts](../../apps/web/src/app/actions/__tests__/admin-audit.test.ts) |
| [admin-broadcast.ts](../../apps/web/src/app/actions/admin-broadcast.ts) | `sendPlayerNotice`, `sendBroadcast`, `getBroadcastHistory` | [admin-broadcast.test.ts](../../apps/web/src/app/actions/__tests__/admin-broadcast.test.ts), [admin-broadcast.test.ts](../../apps/web/src/__tests__/actions/admin-broadcast.test.ts) |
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
| `activeGames` | `getActiveGames()` cuenta mesas con jugadores. Si falla, se intenta una estimación con la base. |
| `totalUsersBalance` | RPC `get_total_users_balance()` → fallback SUM de `wallets` |
| `totalLedgerBalance` | RPC `get_ledger_net_balance()` → fallback cálculo en JS |
| `totalRake` | `ledger` WHERE `type = 'rake'` AND `direction = 'debit'` |
| `pendingSupport` | `support_tickets` WHERE `status != 'resolved'` |
| `pendingAlerts` | `server_alerts` WHERE `resolved = false` |
| `vaultStatus` | RPC `get_vault_status()` |

---

### `admin-recovery.ts`

| Función exportada | Parámetros | Retorno | Descripción |
|---|---|---|---|
| `getAdminRecoveryIncidents()` | — | `Promise<AdminRecoveryIncident[]>` | Compatibilidad con el resumen histórico original |
| `getAdminRecoveryIncidentPage(filters?)` | estado, causa, búsqueda, fechas y cursor opcionales | `Promise<RecoveryIncidentPage>` | Consulta terminal paginada con cursor estable y disponibilidad de replay |
| `getAdminRecoveryRefunds(gameId)` | UUID de juego | `Promise<AdminRecoveryRefund[]>` | Detalle terminal de refunds con enlaces al ledger, sin `operation_id` ni metadata privada |
| `reconcileRecoveryRefund({ refundId, reason })` | UUID de refund y motivo operativo | resultado con refund y ledger | Delega la reconciliación idempotente a la RPC; no acepta monto, jugador ni `operation_id` del cliente |
| `closeRecoveryIncident({ incidentId, reason, confirmed })` | UUID, motivo y confirmación | resultado idempotente | Cierra solo un `manual_review` reconocido, con juego finalizado y todos los refunds completados |
| `getAdminRecoveryIncidentExport(filters?)` | filtros terminales | resumen CSV | Fuente de `GET /api/admin/recovery/export`; el Route Handler aplica escape anti-fórmulas y cabeceras de descarga seguras |

La RPC `list_admin_recovery_incidents_v2` solo acepta filtros parametrizados, limita la página en servidor y ordena por `detected_at DESC, game_id DESC`. Conserva Admin Blindness: devuelve únicamente metadata terminal, conteos agregados de refunds y si existe replay; no expone checkpoints, roster ni datos por jugador.

La RPC financiera `reconcile_game_recovery_refund(refundId, reason)` bloquea el refund, exige incidente terminal y juego finalizado, reutiliza el `operation_id` existente y valida cualquier crédito previo antes de crear uno. Al completarse, enlaza el ledger, marca el refund y registra `recovery_refund_reconciled` en auditoría dentro de la misma transacción.

`close_game_recovery_incident(incidentId, reason)` adquiere el bloqueo del incidente y registra `recovery_incident_closed`. Es irreversible: no cambia refunds ni crea créditos; exige reconocimiento previo y evidencia de ledger para cada refund completado. La alerta de `manual_review` usa `server_alerts.dedupe_key` y solo se emite después de una transición real.

---

### `admin-users.ts`

`getUsersList` devuelve perfiles, saldo, dispositivos y estadísticas. `toggleBanStatus` llama a `set_player_ban`.

`adjustUserBalance` rechaza los ajustes en B1.

El resumen y el directorio usan [la misma comparación de dispositivos](../../apps/web/src/lib/admin-shared-devices.ts). Se compara la huella de texto o el campo `hash` del registro JSON, sin incluir la fecha de conexión. Una cuenta se marca una vez si comparte un valor no vacío con otro titular. El directorio consulta lotes de hasta 500 perfiles por fecha e identificador. Si cambia el total, falta un lote o se repite un titular, se interrumpe la consulta para evitar señales parciales. El directorio devuelve `sharesDevice` y excluye las huellas y los identificadores de los dispositivos. Si la consulta del resumen falla o recibe menos filas de las que contó la base, el indicador queda sin verificar. La señal orienta la revisión manual y no activa sanciones.

### `admin-wallet.ts`

`processTransaction` rechaza los pagos y `getPendingDeposits` devuelve una lista vacía. Las rutas de depósitos y retiros responden 404.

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

La evidencia que llega desde una búsqueda no se acepta desde el cliente: `createDispute` conserva la consulta e invoca `globalSearch` en el servidor. Después, `create_admin_investigation` verifica en la base de datos la existencia de cada entidad, exige estado `finished` para toda referencia asociada a una partida y reconstruye etiquetas normalizadas. Si una alerta aporta `room_id` sin `game_id`, debe existir un replay que demuestre una partida histórica terminada; de lo contrario, se rechaza. El trigger impide modificar después la clasificación, los sujetos y la evidencia.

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
| `getServerAlerts(input?)` | `AlertFilters` | `Promise<AlertPage>` | Devuelve hasta 50 avisos, categorías, indicador de página siguiente y resumen cuando corresponde |
| `resolveAlert(alertId)` | `string` | `Promise<string>` | Devuelve la fecha de cierre confirmada por el servidor |
| `reviewCollusion(alertId, outcome)` | `string`, `ReviewOutcome` | `Promise<ReviewReceipt \| null>` | Devuelve el resultado, la fecha de cierre y el expediente si se abrió. `null` indica una decisión previa diferente |
| `getUnresolvedAlertCount()` | — | `Promise<number>` | Cuenta los avisos pendientes |

Las acciones exigen administrador con MFA (AAL2). La [consulta de Beta 1](../../supabase/migrations/20261229120846_beta1_revision_alertas.sql) usa `admin_alert_feed` con RLS. El cursor `before` conserva la fecha exacta y el UUID para desempatar. Un enlace con `id` limita la consulta a ese aviso mediante `p_focus_id`. El parámetro `q` busca texto literal o códigos que resuelve `admin_tracking_find`. Las referencias se obtienen por lote. De los metadatos solo se devuelven hasta tres cuentas de un aviso de colusión.

El buscador espera 250 ms desde la última edición. El panel agrupa los cambios de Realtime en intervalos de 300 ms y vuelve a consultar al recuperar la conexión o el foco. Estos intervalos no incluyen la latencia de la consulta.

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

### `get_total_users_balance()`

Suma de `balance_cents` en `wallets`. Usada en el dashboard para la verificación de integridad.

```sql
get_total_users_balance() RETURNS BIGINT
```

---

### `get_ledger_net_balance()`

Balance neto del ledger: `SUM(credits) - SUM(debits)`. Comparado contra `get_total_users_balance()` para detectar discrepancias.

```sql
get_ledger_net_balance() RETURNS BIGINT
```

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
  activeUsers: number
  totalLedgerBalance: number
  totalUsersBalance: number
  totalRake: number
  fraudAccountsCount: number
  pendingDeposits: number
  pendingWithdrawals: number
  activeGames: number | null
  activeGamesSource: "motor" | "estimacion" | "sin_datos"
  ledgerIntegrityStatus: "OPERATIVO" | "ALERTA" | "CRÍTICO"
  ledgerIntegrityDiff: number
  volume24h: number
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
  balance_cents: number
  role: string
  is_banned: boolean
  ban_reason: string | null
  banned_at: string | null
  created_at: string
  last_login: string
  devices: { id: string; fingerprint: string; is_trusted: boolean }[]
  stats?: { games_played: number; games_won: number }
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
  metadata: { player_1?: string, player_2?: string, player_3?: string }
  room_id: string | null
  game_id: string | null
  player_id: string | null
  display_reference?: string
  room_reference?: string
  game_reference?: string
  resolved: boolean
  resolved_at: string | null
  resolved_by: string | null
  review_outcome?: "no_evidence" | "insufficient" | "investigation" | null
  review_case_id?: string | null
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

Al expulsar, el motor comprueba también las retiradas pendientes de la misma cuenta en la sala, aunque el asiento actual no haya usado voz. Antes de llamar a LiveKit, el motor intenta guardar en Redis la sala y la identidad aleatoria del asiento en `mesa:b1:voice-removals`. Si el motor se detiene después del registro, otro consumidor puede continuar la retirada. Si Redis falla, el motor intenta igualmente la revocación inmediata. El consumidor consulta la cola cada 15 segundos. Los reintentos se reservan durante un minuto y se eliminan cuando LiveKit confirma la retirada. Con el corte explícito, un error 404 mantiene el asiento en la cola porque su ausencia por sí sola no acredita la revocación del token. Si el error persiste, revisar la configuración de LiveKit Cloud. Cuando LiveKit confirma la retirada, Redis conserva el acuse de la sala y el asiento durante 24 horas para que otro motor pueda reconocerlo. Si falta el acuse, se vuelve a consultar al proveedor.

La auditoría registra el resultado inicial si se confirma la escritura. Si ambos intentos de registrar `voice_pending` fallan, Mesas advierte que la auditoría está pendiente. Cada operación de voz con Redis espera hasta un segundo. Una respuesta tardía puede llegar después. Si el motor no confirma la retirada inmediata ni el registro de la tarea, intenta emitir una alerta crítica por asiento incluso en una salida ordinaria. Si también falla el canal de alertas, el registro del motor es la referencia.

1. Ante cada aviso de voz pendiente, buscar `[voz] Retirada sin confirmar.` en los registros del motor a la hora de la incidencia. Cada entrada identifica la sala (`room`), el asiento efímero (`seat`) y si se confirmó la cola (`queued`). Revisar cada asiento por separado. No deducir la identidad a partir de la cuenta ni del asiento actual.
2. Si figura `queued: false` o aparece `[voz] No se pudo encolar una retirada pendiente.`, comprobar la revocación en LiveKit Cloud y solicitarla si no está confirmada. Si figura `queued: true`, comprobar el consumidor y el acuse. Con acceso de lectura al Redis privado, el miembro de `mesa:b1:voice-removals` es el par JSON `["sala","asiento"]`. El valor `1` en `mesa:b1:voice-removals:confirmed:["sala","asiento"]` acredita la retirada durante 24 horas. La ausencia del miembro de la cola no basta para confirmarla.
3. Si no se dispone del acuse o de acceso a Redis, pedir al responsable de LiveKit Cloud que confirme la revocación del asiento original. Cerrar la incidencia solo después de confirmar la revocación y la ausencia de esa conexión. Dejar constancia del resultado y la hora. No repetir la expulsión de la cuenta.

El motor inicia el consumidor con el mismo cliente Redis que guarda las tareas, también cuando usa el valor predeterminado local. La demo publicada mantiene la validación obligatoria de su destino privado.

**Cambio de versión de voz.** Antes de habilitar la emisión por asiento, detener la emisión de tokens anteriores y drenar las mesas. Esperar a que caduque el último token anterior y comprobar en LiveKit que no queden participantes de esa versión. La expiración del token no cierra conexiones abiertas. Si queda alguna, posponer el cambio. Habilitar la nueva web y el motor juntos. Aplicar la misma comprobación para revertir.

### 8.3 Entrega de difusiones

La RPC `admin_send_broadcast` registra el mensaje, la audiencia, cada notificación, los recibos y la auditoría en una sola transacción. Los clientes no pueden insertar notificaciones directamente. Los avisos sociales se generan desde sus funciones y disparadores autorizados.

## 9. Tabla de Trazabilidad Funcional

Relación de operaciones con las tablas y registros que utilizan. B1 utiliza fichas de demostración. Los módulos incluyen las respuestas de bloqueo para ajustes, compensaciones y pagos. Las operaciones financieras descritas para estable quedan fuera de esta edición.

| Facultad | Server Action | RPC Supabase | Tablas involucradas | Audit action |
|---|---|---|---|---|
| Ver KPIs del dashboard | `getAdminDashboardStats` | `get_total_users_balance`, `get_ledger_net_balance`, `get_vault_status` | `deposit_requests`, `withdrawal_requests`, `wallets`, `ledger` | — |
| Listar usuarios | `getUsersList` | — | `profiles`, `wallets`, `user_devices`, `player_stats` | — |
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
| Ver alertas del sistema | `getServerAlerts` | `admin_alert_feed` | `server_alerts` | — |
| Resolver alerta | `resolveAlert` | `admin_resolve_server_alert` | `server_alerts` | `alert_resolved` |
| Revisar colusión | `reviewCollusion` | `admin_review_collusion` | `server_alerts`, `admin_dispute_cases` | `alert_resolved` y, si se abre investigación, `dispute_created` |
| Supervisar sala en vivo | `generateSupervisionToken` | — | Redis | `supervision_token_generated` |
| Aplicar sanción | `createSanction` | — | `user_sanctions` | `sanction_created` |
| Revocar sanción | `revokeSanction` | — | `user_sanctions` | `sanction_revoked` |

---

*Ver también:*
- [ADMIN.md](ADMIN.md) — Guía funcional completa del administrador.
- [ADMIN_SECURITY.md](ADMIN_SECURITY.md) — Autenticación, RLS y restricciones de seguridad.
- [Plan original de Mesa Primera](../archive/audits/plan_primera_v3.md) · referencia histórica.
