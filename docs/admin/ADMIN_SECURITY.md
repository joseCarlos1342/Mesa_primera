# Seguridad y Permisos del Administrador — Mesa Primera

> **Versión:** 1.0 — _Abril 2026_
> **Audiencia:** Equipos de seguridad, auditores técnicos y desarrolladores que necesiten revisar los mecanismos de autorización, restricciones de acceso a datos y trazabilidad del perfil administrativo.
> **Relacionado:** [ADMIN.md](ADMIN.md) · [ADMIN_TECHNICAL.md](ADMIN_TECHNICAL.md)

---

## Tabla de Contenidos

1. [Arquitectura de autorización](#1-arquitectura-de-autorización)
2. [Autenticación y MFA](#2-autenticación-y-mfa)
3. [Segregación de roles en base de datos](#3-segregación-de-roles-en-base-de-datos)
4. [Políticas RLS por tabla](#4-políticas-rls-por-tabla)
5. [Ceguera Administrativa (Admin Blindness)](#5-ceguera-administrativa-admin-blindness)
6. [Inmutabilidad financiera](#6-inmutabilidad-financiera)
7. [Sistema de sanciones](#7-sistema-de-sanciones)
8. [Log de auditoría](#8-log-de-auditoría)
9. [Separación UI admin / UI jugador](#9-separación-ui-admin--ui-jugador)
10. [Política de sesión única](#10-política-de-sesión-única)
11. [Hardening y remediaciones aplicadas](#11-hardening-y-remediaciones-aplicadas)
12. [Modelo de amenazas y defensas](#12-modelo-de-amenazas-y-defensas)

---

## 1. Arquitectura de Autorización

La autorización del administrador opera en **tres capas independientes** que se complementan:

```
┌─────────────────────────────────────────────────┐
│  Capa 1 — Middleware de Next.js (Edge)          │
│  Verifica rol + nivel MFA en cada petición HTTP │
│  Fuente: apps/web/src/utils/supabase/middleware │
└──────────────────────┬──────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────┐
│  Capa 2 — Server Actions de Next.js             │
│  Re-validan rol antes de ejecutar cada acción   │
│  Función: ensureAdmin() / verifyAdmin()         │
└──────────────────────┬──────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────┐
│  Capa 3 — Row Level Security (Supabase/Postgres)│
│  Políticas por tabla, función is_admin()        │
│  Tablas sensibles sin política admin = denegado │
└─────────────────────────────────────────────────┘
```

### Por qué tres capas

- El middleware protege la navegación del lado del cliente pero puede eludirse si se llama a una server action directamente.
- Las server actions validan en el servidor pero dependen de la sesión del SDK de Supabase.
- RLS opera en la base de datos y es la defensa que no puede eludirse desde la aplicación; incluso si las capas superiores fallaran, las políticas de base de datos siguen activas.

---

## 2. Autenticación y MFA

### Alta asistida y recuperación de acceso

La invitación permite solicitar el alta. El perfil conserva el rol de jugador hasta la asignación externa por un operador autorizado. La aplicación cierra la sesión de registro y exige configurar o verificar TOTP antes de entrar al panel.

La migración `20261215124930_admin_operaciones_b1.sql` restringe la lectura de los códigos a su recuento y reserva el canje al servidor. La rotación sustituye los ocho hashes y audita el lote en una sola transacción. El canje vincula el código de un solo uso al usuario autenticado y registra el consumo. No se copian los hashes ni los códigos al registro. La eliminación posterior del factor en Auth es una operación separada. Si falla, el código queda consumido y el panel avisa al operador.

El middleware exige el segundo factor del administrador en `/api/admin/recovery/export` y `/api/livekit`. La confirmación de correo llega a su manejador incluso con una sesión iniciada. Las rutas del panel y del acceso administrativo omiten los componentes de métricas de navegación.

Las consultas administrativas del motor usan el canal interno del servidor. La web solicita a PostgreSQL un permiso por orden mediante `admin_issue_room_command`. La función exige rol administrativo y AAL2. El motor necesita tanto la credencial interna como ese permiso de 30 segundos. Solo el motor puede consumirlo mediante `admin_claim_room_command`, que comprueba el rol vigente, coteja todos los campos y registra la intención en la misma transacción. La consulta de salas consume su permiso sin registrar el contenido de la sala. El navegador no recibe la credencial de ese canal. Una sala en recuperación queda excluida de la supervisión. El motor valida la mano vigente antes de ejecutar cada orden del panel de mesas.

Cada cambio de mesa se vincula al operador mediante `commandId`. La auditoría registra la apertura y el resultado por separado. Una orden iniciada sin confirmación requiere consultar la sala y los registros antes de repetirla. Si LiveKit no confirmó la desconexión, el panel informa de la retirada del asiento y del estado pendiente de voz. La identidad de voz es aleatoria por asiento y se conserva durante la reconexión. La autorización de una entrada posterior genera una identidad distinta.

La resolución de una alerta y su auditoría se confirman en una transacción. Si otro operador ya la resolvió, se devuelve la fecha registrada y se conserva al autor original.

### Proveedor y método

| Aspecto | Detalle |
|---|---|
| Proveedor | Supabase Auth |
| Método del admin | Email + contraseña |
| 2do factor | TOTP (Time-based One-Time Password) via Google Authenticator o app compatible |
| Nivel de aseguramiento requerido | **AAL2** (NIST SP 800-63) |
| Nivel sin TOTP | AAL1 — insuficiente para `/admin/*` |

### Flujo de verificación de nivel MFA en middleware

```typescript
// middleware.ts — verificación efectiva
const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()

if (aalData) {
  const { currentLevel, nextLevel } = aalData

  // Sin factor TOTP enrollado → forzar setup
  if (nextLevel === 'aal1' && !isMfaSetupPage) {
    redirect('/login/admin/mfa/setup')
  }

  // TOTP enrollado pero no verificado en esta sesión → forzar verificación
  if (nextLevel === 'aal2' && currentLevel !== 'aal2' && !isMfaPage) {
    redirect('/login/admin/mfa')
  }
}
```

El middleware intercepta **toda petición a `/admin/*`**, incluido el path `/`. No existe ruta bajo el panel que omita esta verificación.

### Rutas de autenticación del admin

| Ruta | Propósito |
|---|---|
| `/login/admin` | Credenciales email + contraseña |
| `/login/admin/recovery` | Solicitud pública de enlace de restablecimiento para el correo admin autorizado |
| `/login/admin/password` | Rotación de contraseña después de validar el enlace firmado |
| `/login/admin/mfa` | Verificación TOTP o canje de recovery code cuando el factor ya está enrollado |
| `/login/admin/mfa/setup` | Enrolamiento inicial del factor TOTP |
| `/admin/security` | Panel endurecido para cambio de correo, reset de TOTP, recovery codes y revocación de sesiones |
| `/api/auth/confirm` | Route handler interno para verificar `token_hash` y completar enlaces de Auth |

### Controles de recuperación y rotación

- La recuperación de contraseña admin ya no depende de acceso manual a Supabase: el flujo público en `/login/admin/recovery` envía un enlace firmado al correo administrativo actual.
- El enlace solo se materializa si `/api/auth/confirm` valida el `token_hash` emitido por Supabase Auth y redirige a `/login/admin/password`.
- Si el enlace abre una sesión de primer factor, el formulario de nueva contraseña pide el código de la app autenticadora. El servidor valida el factor ya inscrito y vuelve a exigir AAL2 antes de actualizar la contraseña.
- El cambio de correo desde `/admin/security` exige un código TOTP vigente antes de solicitar el cambio a Supabase Auth.
- El reseteo del factor TOTP desde `/admin/security` también exige un código TOTP vigente; no existe un bypass silencioso del segundo factor.
- Para regenerar los ocho códigos de un solo uso en `/admin/security`, el servidor exige un TOTP nuevo. La sesión del administrador autoriza un lote concreto con el segundo factor verificado en los últimos dos minutos. El servidor solo puede aplicar ese lote una vez dentro del mismo plazo y carece de acceso directo a la tabla de códigos. El cambio invalida el lote anterior y registra la operación en una sola transacción.
- `/login/admin/mfa` acepta recovery codes válidos para consumir el código, desinscribir el TOTP perdido y enviar al admin a `/login/admin/mfa/setup`.
- La revocación de sesiones puede ejecutarse desde `/admin/security` en dos alcances: cerrar otras sesiones o forzar cierre global.

### Runbook manual de break-glass

Si un admin pierde tanto el factor TOTP como los recovery codes, el flujo deja de ser self-service y pasa a operación manual controlada:

1. Verificar identidad por un canal externo aprobado por la operación.
2. Forzar rotación de contraseña o enviar un nuevo enlace de recuperación desde un operador autorizado.
3. Eliminar el factor TOTP anterior desde Supabase Auth y borrar cualquier fila activa en `public.admin_mfa_recovery_codes` para ese `admin_id`.
4. Revocar sesiones activas si hay sospecha de compromiso.
5. Exigir nuevo enrolamiento en `/login/admin/mfa/setup` y regenerar recovery codes desde `/admin/security`.

### Lo que no está permitido

- Las pruebas de acceso usan TOTP real. Las acciones protegidas verifican el nivel actual de la sesión aunque se omita una redirección en desarrollo.
- Las cookies de sesión tienen una vida máxima de **7 días** (`maxAge: 604800`), tras los cuales el admin debe re-autenticarse.

---

## 3. Segregación de Roles en Base de Datos

### Tipo enumerado

```sql
-- Migration: 20260304000001_auth_triggers_and_roles.sql
CREATE TYPE public.user_role AS ENUM ('player', 'admin');
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS role public.user_role DEFAULT 'player';
```

Solo existen dos roles en el tipo `user_role`. No existe rol intermedio ni sistema de permisos granulares por funcionalidad.

### Asignación al crear cuentas

El trigger `handle_new_user` (migración `20260305000005_security_hardening.sql`) **hardcodea el rol a `'player'`** sin importar el payload de la petición de registro:

```sql
INSERT INTO public.profiles (id, username, role)
VALUES (
  NEW.id,
  COALESCE(NEW.raw_user_meta_data->>'username', NEW.phone, NEW.email, ...),
  'player' -- HARDCODED. Roles se asignan externamente, no en el flujo de registro.
);
```

### Qué se hardcodeó y por qué

La versión original del trigger tomaba el rol desde `raw_user_meta_data->>'role'`, lo que permitía que un cliente malicioso enviara `role: "admin"` al momento del registro y obtuviera privilegios elevados sin autorización. La remediación en `20260305000005` elimina completamente esa posibilidad.

### Cambio manual de rol con sesiones activas

Usar una cuenta separada para administrar. La asignación de rol es externa y requiere un operador autorizado. Los controles de acceso del panel y del motor no garantizan la retirada inmediata de permisos emitidos anteriormente. Antes de cambiar un rol en el piloto o en la versión estable, seguir este procedimiento.

1. Detener nuevas conexiones de esa cuenta. Confirmar que ha salido de todas las mesas y que no quedan asientos en periodo de reconexión o recuperación. Si queda uno bloqueado, conservarlo y resolver el incidente antes de elevar el rol. No liberar fichas ni modificar el ledger manualmente.
2. Cerrar la supervisión y las sesiones anteriores. Confirmar en LiveKit que la conexión terminó y que las credenciales antiguas no permiten reconectar ni publicar audio. Esperar la expiración de permisos vigentes si no pueden retirarse. No basta con cerrar la pestaña.
3. Solo entonces efectuar el cambio autorizado y abrir una sesión nueva. Exigir segundo factor para administrar. Verificar los permisos del nuevo rol y registrar la comprobación sin credenciales. Si falla una verificación, aplazar el cambio.

Este procedimiento mitiga los dos casos de la [revisión de administración estable](https://github.com/joseCarlos1342/Mesa_primera/pull/6#pullrequestreview-6364441780). Falta demostrar la retirada efectiva en dispositivos físicos y automatizar la exclusión de sesiones incompatibles antes de permitir cambios de rol en caliente.

### Riesgo de escalada por RLS

La política original `"Users can update own profile"` sobre `profiles` permitía que un jugador se asignara el rol `admin` mediante un `UPDATE` de su propio perfil. La migración `20260305000005` la reemplaza con una política endurecida que bloquea cualquier cambio al campo `role`:

```sql
CREATE POLICY "Users can update own non-sensitive profile data"
ON public.profiles FOR UPDATE
USING (auth.uid() = id)
WITH CHECK (
  auth.uid() = id AND
  role IS NOT DISTINCT FROM (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
);
```

### Perfiles y sanciones · cambio local de Beta 1

`20261213000000_profile_privacy.sql` retira la lectura general de perfiles. La sesión puede leer su propia fila; para leer otras filas privadas necesita rol administrativo y AAL2. `search_player_aliases` y `my_player_friendships` no devuelven nombre real ni teléfono.

La edición directa se limita a `username`, `full_name` y `avatar_url`. `sync_my_auth_profile` consulta Auth, `rotate_my_profile_device` genera el identificador y `set_player_ban` exige admin AAL2 y registra la sanción en la misma transacción. La prueba `supabase/tests/20261213000000_profile_privacy.test.sql` verifica estos límites en PostgreSQL desechable. No implica que la migración esté aplicada en producción.

### Supervisión, difusiones y ajustes · cambio local de Beta 1

`admin-guard.ts` comprueba el nivel actual de la sesión, no el nivel al que podría ascender. Se requiere admin con AAL2 para emitir tokens de supervisión, enviar o consultar difusiones y ajustar reclamos. Si falla la comprobación MFA, la acción se deniega.

`20261213184434_admin_aal2_guards.sql` exige también AAL2 en las políticas de difusión y en `resolve_support_issue_adjustment`. La función interna no concede ejecución a clientes. Las notificaciones sociales se generan por RPC o triggers; el destinatario solo puede actualizar `read_at` e `is_read`. Ensayo local: `supabase/tests/20261213184434_admin_aal2_guards.test.sql`. Despliegue pendiente.

### Replays · cambio local de Beta 1

`20261213185901_replay_rpc_only.sql` retira las políticas de lectura directa de `game_replays` y los privilegios de `anon` y `authenticated`. El motor conserva la inserción y los clientes consultan las RPC de historial. La prueba homónima comprueba que ni siquiera un `GRANT SELECT` accidental exponga filas a jugadores o administradores. Este cambio no añade MFA a las RPC administrativas históricas ni está desplegado.

### Función auxiliar de verificación

```sql
-- Migration: 20260304000003_rls_admin_blindness.sql
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean AS $$
BEGIN
  RETURN (
    SELECT role FROM public.profiles WHERE id = auth.uid()
  ) = 'admin';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;
```

`is_admin()` es SECURITY DEFINER, lo que significa que se ejecuta con los privilegios del propietario de la función, no del llamador. Esto garantiza que la consulta a `profiles` no puede ser interceptada ni manipulada por políticas del usuario llamante.

---

## 4. Políticas RLS por Tabla

### Soporte en Beta 1

La migración `20261215031711_beta1_support_limits.sql` exige AAL2 al administrador para consultas, mensajes, adjuntos y ajustes de incidencias, lectura de sus imágenes y atención de solicitudes de mesa. La actualización se limita a estado, fecha de resolución y notas. El servidor fija la identidad y la hora del cierre. La política de jugador se limita a solicitudes propias. Para crear una debe existir un asiento vigente en esa mesa. La función de validación no devuelve datos del asiento. La referencia del socket se resuelve con la sesión del panel sin incluir nombre ni identidad de jugador en el aviso de alta.

### Resumen de accesos del administrador

| Tabla | SELECT | INSERT | UPDATE | DELETE | Observaciones |
|---|---|---|---|---|---|
| `profiles` | ✅ Todos | — | — | — | Solo lectura vía `is_admin()` |
| `user_devices` | ✅ Todos | — | — | — | Detección de fraude |
| `wallets` | ✅ Todos | — | — | — | Supervisión financiera |
| `ledger` | ✅ Todos | ✅ (vía RPC) | ❌ Bloqueado | ❌ Bloqueado | Inmutabilidad garantizada por políticas explícitas `USING (false)` |
| `transactions` | ✅ Todos | ✅ | ❌ `USING (false)` | ❌ `USING (false)` | Tabla legacy; mismas garantías que ledger |
| `tables` (mesas) | ✅ | ✅ | ✅ | ✅ | Control total de configuración |
| `games` | ✅ Metadata | — | — | — | Solo campos no sensibles; sin cartas ni acciones |
| `game_rounds` | ❌ Sin política | — | — | — | **Admin blindness** — sin acceso |
| `game_actions` | ❌ Sin política | — | — | — | **Admin blindness** — sin acceso |
| `game_participants` | ❌ Sin política SELECT admin | — | — | — | **Admin blindness** — sin acceso directo |
| `game_replays` | ✅ (post-partida) | — | — | — | Solo `status = 'finished'` |
| `admin_audit_log` | ✅ Todos | ✅ (system) | ❌ | ❌ | Solo admins leen; INSERT solo vía `logAdminAction` |
| `admin_dispute_cases` | ✅ Todos | ✅ vía RPC | ✅ vía RPC | ❌ | Investigaciones internas; datos de apertura y evidencia inmutables |
| `admin_dispute_case_events` | ✅ Todos | ✅ vía RPC | ❌ | ❌ | Historial inmutable del expediente |
| `user_sanctions` | ✅ Todos | ✅ | ✅ | — | Gestión de sanciones |
| `deposit_requests` | ✅ Todos | — | ✅ (status) | — | Aprobación/rechazo |
| `withdrawal_requests` | ✅ Todos | — | ✅ (status) | — | Aprobación/rechazo |
| `notifications` | — | ✅ | — | — | Solo inserción masiva (broadcast) |
| `site_settings` | ✅ | — | ✅ | — | Edición del reglamento |
| `support_messages` | ✅ Todos | ✅ | ✅ (`is_resolved`) | — | Chat de soporte bidireccional |
| `support_attachments` | ✅ Propios + admin | ✅ Propios/admin en tickets abiertos | ❌ | ❌ | Metadatos append-only; storage privado por prefijo de usuario |
| `server_alerts` | ✅ Todos | — | ✅ (status) | — | Resolución de alertas del sistema |

### Lectura importante sobre tablas sin política admin

En Supabase/PostgreSQL con RLS habilitado, **la ausencia de una política SELECT para el admin equivale a un DENY implícito**. Las tablas `game_rounds` y `game_actions` no tienen política que permita a `is_admin()` seleccionar filas; por lo tanto, cualquier consulta admin sobre esas tablas devuelve cero resultados, no un error.

---

## 5. Ceguera Administrativa (Admin Blindness)

### Definición

La ceguera administrativa es el principio que garantiza que **ningún administrador del sistema, ni a través de la interfaz ni mediante consultas directas a la base de datos con token de cliente**, puede acceder al estado activo de una partida en curso: cartas de los jugadores, acciones de la mano ni historia de rondas mientras la partida está en progreso.

### Motivación

El administrador, al tener acceso a la plataforma con más privilegios que cualquier jugador, podría influir en el resultado de una partida si conociera las cartas de los participantes. Esta restricción protege la integridad del juego.

### Tres niveles de implementación

#### Nivel 1 — RLS en Supabase (base de datos)

No se crea ninguna política SELECT para el admin en:

- `game_rounds`: contiene el historial de rondas de cada partida, incluyendo información de cartas y acciones.
- `game_actions`: registro acción-por-acción de lo que hace cada jugador durante una mano.

Resultado: cualquier consulta del SDK cliente con sesión admin devuelve `[]` sin error.

### Adjuntos de soporte

`support_attachments` mantiene únicamente metadatos del archivo y es
append-only: no se permiten `UPDATE` ni `DELETE`. Los jugadores solo pueden
leer o insertar adjuntos de sus propios tickets no finalizados; el admin puede
leer e insertar en tickets abiertos. El bucket privado `support-attachments`
aplica la misma separación mediante el primer segmento de `storage.objects.name`.

#### Nivel 2 — Servidor de Juego (Colyseus)

La conexión de supervisión recibe un esquema vacío. El servidor excluye a los espectadores de los cambios de estado y las difusiones de juego. El mensaje `admin:overview` contiene el estado general y la lista de asistentes con identificador de sesión, alias y conexión. Los avisos de moderación viajan por separado. La prueba de integración conecta un jugador y un espectador, comprueba el estado inicial y posterior, y verifica que el espectador no reciba una revelación.

La sala privada de descarte recuperado no admite supervisión ni cuentas admin.
`game_recovery_discard_actions` y `game_recovery_hand_steps` (descartes restantes
y reparto de reemplazos) no conceden lectura directa ni a `service_role`:
solo el proceso con permiso vigente carga la captura por RPC. Por WebSocket cada
participante recibe exclusivamente su mano, también después de reconectar.

#### Nivel 3 — UI del panel de control

Los componentes de `TableControls` y la vista de supervisión no renderizan ningún elemento visual de cartas para partidas en curso. Desde el punto de vista del admin, los jugadores tienen "cartas ocultas" hasta que la partida finaliza y el replay queda disponible.

### Alcance de la restricción

| Estado de la partida | Admin puede ver |
|---|---|
| En curso (`in_progress` o `waiting`) | Solo estado general y asistentes. Se excluyen cartas, acciones y pozos |
| Finalizada (`finished`) | Replay completo disponible en `/admin/replays` |

En el historial de jugadores, `get_player_replay_detail` entrega las manos finales
de todos únicamente a participantes autenticados de partidas `finished`. Los
fotogramas almacenados se consultan con `service_role` solo después de esa
comprobación; no se amplía el acceso a partidas activas ni a terceros.

La RPC `list_admin_recovery_refunds` exige además una sesión de administrador
con AAL2 dentro de la base de datos, incluso en llamadas directas. Solo devuelve
refunds de partidas `finished` con incidente terminal; no expone `operation_id`,
checkpoints ni metadata privada. Los accesos sin autorización devuelven cero filas.

### Investigaciones internas y evidencia

`/admin/disputes` conserva la URL legacy, pero gestiona investigaciones internas de fraude, colusión, abuso de bonos, conducta e integridad del juego; los reclamos de jugadores se atienden por separado en `/admin/consultas`.

Una investigación puede crearse manualmente o desde una búsqueda. En el segundo caso, el servidor vuelve a resolver la consulta y la base de datos verifica la existencia de cada referencia, valida que cualquier partida asociada esté `finished` y reconstruye etiquetas normalizadas antes de persistir el snapshot inmutable. Una alerta con `room_id` pero sin partida histórica demostrable mediante replay se rechaza. Así, ni la URL ni una etiqueta aportada por el cliente se convierten en fuentes confiables o en un canal alternativo para consultar estado activo.

El trigger de guarda bloquea cambios posteriores sobre título, descripción, prioridad, tipo, fuente, sujetos, partida, sala y evidencia. Solo permite `open` → `investigating` → `resolved` o `dismissed`; un caso cerrado no puede reabrirse. Al iniciar, la RPC asigna `auth.uid()` como único administrador responsable, sin confiar en un UUID enviado por el cliente.

### Evidencia funcional

El test E2E `e2e/admin-blindness.spec.ts` valida que el WebSocket del admin no filtre datos de cartas privadas durante una partida activa. El test verifica que el elemento `.private-card-reveal-admin` permanezca oculto y que el panel no exponga valores de cartas individuales.

---

## 6. Inmutabilidad Financiera

### Restricciones exclusivas de Beta 1

**Conciliación de fichas (§38, solo local).** En `/admin`, la acción `getAdminDashboardStats` comprueba rol y AAL2. La RPC de solo lectura `beta_reconcile_ledger()` vuelve a exigir ambos al consultar como usuario. También admite al motor con `service_role`. La migración `20261215013358_beta1_ledger_reconciliation.sql` retira a `authenticated` la ejecución de `get_ledger_net_balance` y `get_total_users_balance`, que permitían consultar totales sin comprobar el segundo factor.

En **Salud del sistema → Libro mayor** se muestran los conteos de la revisión y, cuando se completa, los saldos agregados. El informe excluye identidades, referencias, cartas y detalles de partidas. **Incompleto** indica que faltaron datos válidos o cobertura. **Crítico** exige investigar la diferencia o las anomalías indicadas, aunque el saldo global cuadre. **Operativo** exige cobertura total, diferencia cero y ninguna anomalía. Una mano abierta puede conservar fichas en el pozo. Antes de cerrar la campaña se deben liquidar las manos y los pendientes y repetir la conciliación.

**Reportes de voz (§37, solo local).** En `/admin/consultas?beta=1`, abrir el detalle de un reporte de voz ofrece la escucha bajo demanda. La acción `getBetaVoice` y la RPC `get_beta_voice_path` comprueban que la sesión sea del titular o de un administrador con AAL2. La ruta se resuelve con el JWT del solicitante. Solo después se descarga el archivo con el cliente de servicio. El navegador recibe audio sin enlaces firmados ni acceso directo al bucket privado `beta-voice`.

La migración `20261215010755_beta1_voice_reports.sql` activa RLS en `beta_voice_reports`, retira el acceso directo de los roles API y restringe la creación y el listado de limpieza al rol de servicio. La escucha caduca a los 30 días del envío, incluso si la limpieza se retrasa. El motor elimina archivos por la API de Storage. El caso y sus metadatos permanecen en soporte. No se captura el canal LiveKit ni se adjuntan manos, cartas, pantallas o identificadores de partida.

En la rama `beta1-demo`, la migración local `20261214205130_beta1_demo_economy.sql` retira las escrituras directas de los roles API, incluido `service_role`, sobre billeteras, ledger, solicitudes de pago, transacciones y recibos de transferencias. También retira los permisos de las RPC de pago, ajustes, bonificaciones y compensaciones, incluso para un admin con AAL2. Las consultas de auditoría siguen sujetas a sus reglas de lectura.

La tabla `beta_campaign` tiene RLS sin acceso directo desde la API. El servidor puede consultar un booleano mediante `beta_campaign_active`. Solo una sesión de jugador elegible puede obtener su propio abono por `claim_beta_credit`. La función de emisión no recibe importe ni identidad y usa el mismo bloqueo por cuenta que la RPC del motor. La migración `20261214212401_beta1_reserve_seat.sql` reserva al motor las RPC de admisión y renovación e impide la inserción y actualización directa de plazas desde la API. También retira la cancelación de compensaciones por RPC.

En la web demo, las rutas de depósitos y retiros administrativos devuelven 404 y las acciones de aprobación, ajuste y compensación rechazan la operación. La consulta de auditoría mantiene la verificación de rol y AAL2. La migración `20261214231006_beta1_demo_transfer.sql` cierra la consulta heredada de destinatarios por teléfono. En la billetera, la identidad del emisor procede de `auth.uid()` y el recibo excluye saldo y secuencias del destinatario. La RPC de mesa se reserva a `service_role` y el núcleo de envío queda sin permiso directo para los roles API. Un administrador con AAL2 tampoco puede enviar ni recibir fichas. Ver §30–33 del [seguimiento de beta](../product/BETA1_SEGUIMIENTO.md). Pendiente de despliegue.

### El ledger como fuente de verdad

El ledger (`public.ledger`) es la tabla de registro histórico de todas las operaciones financieras. Su inmutabilidad está garantizada a nivel de base de datos mediante políticas RLS explícitas:

```sql
-- Migration: 20260328000000_immutable_ledger_and_replays.sql
CREATE POLICY "ledger_no_update" ON public.ledger
  FOR UPDATE USING (false);

CREATE POLICY "ledger_no_delete" ON public.ledger
  FOR DELETE USING (false);
```

`USING (false)` hace que la política se evalúe como falsa para todas las filas, bloqueando la operación para **todos los roles**, incluido el admin.

### Único punto de entrada para mutaciones de saldo

La RPC `process_ledger_entry()` es la funcion central que inserta entradas en el ledger. Corre como `SECURITY DEFINER`, serializa escrituras por usuario y valida:

1. `direction` debe ser `'credit'` o `'debit'`.
2. `p_amount_cents` debe ser mayor que cero.
3. Si la operación es un débito, el balance resultante (`v_new_balance`) no puede ser negativo.
4. Actualiza `wallets.balance_cents` en la misma transaccion para mantener sincronia.
5. En su version actual admite tambien `transfer` y `bonus` como tipos validos.

### Consecuencia para el administrador

El admin **no puede** ejecutar correcciones retroactivas. Si aprobó un depósito incorrecto, la corrección operativa correcta es generar una nueva entrada de tipo `refund` o `adjustment`. La entrada original queda en el ledger de forma permanente como evidencia del error y de la corrección posterior.

### Compensaciones por investigación

Los resultados posibles son `no_action`, `warning`, `sanction` y `compensation`. Una compensación se separa en propuesta y confirmación: proponerla no modifica saldos; puede cancelarse con un motivo registrado en el historial inmutable y sustituirse por una propuesta corregida; confirmarla ejecuta `approve_admin_investigation_compensation`.

La RPC bloquea el expediente y comprueba que siga en `investigating`. Si ya existe una acreditación para el `operation_id`, verifica beneficiario, monto, dirección, tipo, referencia, partida, estado y metadata antes de reutilizarla; cualquier discrepancia aborta. De lo contrario, llama a `process_ledger_entry`. La misma transacción enlaza el movimiento, marca la compensación como aprobada y cierra el expediente.

En la etapa actual de un solo admin, los dos pasos son una **barrera de seguridad** para revisar la operación y evitar acreditaciones accidentales; no constituyen separación de funciones ni aprobación por una segunda persona.

### Integridad continua

El dashboard compara permanentemente:
- `SUM(amount_cents) WHERE direction = 'credit' - SUM(amount_cents) WHERE direction = 'debit'` (saldo del ledger)
- `SUM(balance_cents) FROM wallets` (saldo espejo de wallets)

Si la diferencia supera el umbral esperado, el estado de integridad cambia de `OPERATIVO` a `ALERTA` o `CRÍTICO`.

---

## 7. Sistema de Sanciones

Las sanciones son restricciones sobre cuentas que el admin puede aplicar, con mayor granularidad que el ban básico de `profiles.is_banned`.

### Tipos de sanción

```sql
-- Migration: 20260416000000_user_sanctions.sql
CREATE TYPE public.sanction_type AS ENUM (
  'full_suspension',  -- Bloquea login + acceso a la plataforma
  'game_suspension',  -- Solo bloquea participación en nuevas partidas
  'permanent_ban'     -- Sin fecha de expiración, bloquea todo
);
```

### Modelo de datos de una sanción

| Campo | Tipo | Descripción |
|---|---|---|
| `user_id` | UUID | Usuario afectado |
| `sanction_type` | `sanction_type` | Tipo de restricción |
| `reason` | TEXT | Motivo obligatorio |
| `applied_by` | UUID | Admin que aplicó la sanción |
| `source_room_id` | UUID (nullable) | Sala desde donde se aplicó |
| `starts_at` | TIMESTAMPTZ | Inicio de la sanción (default: NOW()) |
| `expires_at` | TIMESTAMPTZ (nullable) | Fin de la sanción; NULL = permanente |
| `revoked_at` | TIMESTAMPTZ (nullable) | Si fue revocada por un admin |
| `revoked_by` | UUID (nullable) | Admin que revocó |

### Verificación en tiempo de login

La RPC `check_account_eligibility(p_user_id)` es evaluada durante el proceso de login del jugador. Si el usuario tiene una sanción activa (`full_suspension` o `permanent_ban` vigentes), el acceso es denegado antes de completar la sesión.

### Trazabilidad

Toda aplicación o revocación de sanción genera automáticamente:
1. Entrada en `user_sanctions` con todos los campos de contexto.
2. Entrada en `admin_audit_log` mediante `logAdminAction` con `action = 'sanction_created'` o `'sanction_revoked'`.

---

## 8. Log de Auditoría

### Tabla `admin_audit_log`

El log de auditoría es INSERT-only (inmutable por política RLS) y captura todas las acciones relevantes del administrador.

### Garantías de inmutabilidad

Igual que el ledger, la tabla `admin_audit_log` tiene políticas que bloquean `UPDATE` y `DELETE` para todos los roles.

### Campos de cada entrada

| Campo | Tipo | Descripción |
|---|---|---|
| `admin_id` | UUID (nullable) | Admin que ejecutó la acción; NULL si fue el sistema |
| `action` | TEXT | Nombre de la acción (`balance_adjusted`, `user_banned`, etc.) |
| `target_type` | TEXT | Tipo del objeto afectado (`user`, `transaction_request`, `dispute`, etc.) |
| `target_id` | TEXT | ID del objeto afectado |
| `details` | JSONB | Payload específico de la acción |
| `context` | TEXT | Área del sistema (`settings`, `communications`, etc.) |
| `before_state` | JSONB | Estado del objeto antes del cambio |
| `after_state` | JSONB | Estado del objeto después del cambio |
| `actor_kind` | `admin` o `system` | Distingue acciones humanas de automáticas |
| `actor_label` | TEXT | Nombre descriptivo del actor, si aplica |
| `ip_address` | TEXT | IP de origen, cuando esté disponible |
| `created_at` | TIMESTAMPTZ | Timestamp UTC; asignado por la base de datos |

### Cuándo lo escribe el sistema (no el admin)

Además de las acciones manuales del admin, el sistema registra automáticamente:
- Aplicación de correcciones de seguridad (migración `20260305000005`).
- En Beta 1, el motor envía las discrepancias y revisiones incompletas a `server_alerts`. Los avisos se agrupan por causa y hora UTC, sin atribuirlos a un administrador.
- Eventos del game server que afectan cuentas (reembolsos automáticos, penalizaciones).

---

## 9. Separación UI Admin / UI Jugador

La arquitectura Dual-UI de Next.js usa Route Groups para separar físicamente los dos conjuntos de rutas:

```
apps/web/src/app/
├── (player)/     ← Interfaz del jugador: PWA mobile-first
└── (admin)/      ← Interfaz del administrador: dashboard de control
```

### Consecuencias técnicas de la separación

- Los layouts son independientes; el admin tiene su propio `layout.tsx` con header de control.
- No existen componentes compartidos que mezclen datos de jugador con contexto administrativo.
- La redirección es bidireccional y obligatoria: un admin que intente acceder a `/wallet` o cualquier ruta de jugador es redirigido a `/admin`; un jugador que intente acceder a `/admin/*` es redirigido a `/` (inicio del jugador).

### Código de redirección en middleware

```typescript
// Admins no acceden a rutas de jugador
if (role === 'admin' && !isAdminPath && !isAuthPage && !isMfaPage && !isMfaSetupPage && pathname !== '/') {
  redirect('/admin')
}

// Jugadores no acceden a rutas de admin
if (isAdminPath && role !== 'admin') {
  redirect('/')
}
```

---

## 10. Política de Sesión Única

El sistema implementa sesión única por cuenta: un admin (o jugador) solo puede tener una sesión activa a la vez. El mecanismo opera comparando el `session_device_id` de la cookie actual con el `last_device_id` almacenado en el perfil.

Si detecta un mismatch (otro dispositivo inició sesión):
1. Cierra la sesión actual con `supabase.auth.signOut()`.
2. Redirige al login con `?kicked=true` para informar al usuario.
3. Elimina la cookie `session_device_id` del dispositivo expulsado.

Esta política protege contra acceso concurrente no autorizado desde múltiples dispositivos.

---

## 11. Hardening y Remediaciones Aplicadas

A continuación se documentan las vulnerabilidades identificadas y corregidas durante el desarrollo:

### 11.1 Escalada de privilegios vía metadatos (CVE-style: IDOR en registro)

**Descripción:** El trigger original `handle_new_user` leía el rol desde `raw_user_meta_data->>'role'`. Un atacante podía registrarse con `{ "role": "admin" }` en el payload y obtener acceso de administrador.

**Corrección aplicada:** Migración `20260305000005_security_hardening.sql`. El trigger ahora ignora completamente `raw_user_meta_data` para el campo de rol y usa el literal `'player'`.

### 11.2 Escalada de privilegios vía UPDATE propio (IDOR en profiles)

**Descripción:** La política `"Users can update own profile"` permitía que un jugador ejecutara `UPDATE profiles SET role = 'admin' WHERE id = auth.uid()`.

**Corrección aplicada:** Misma migración `20260305000005`. La nueva política incluye una `WITH CHECK` que valida que el valor de `role` no cambie respecto al almacenado en la base de datos.

### 11.3 Discrepancia ledger-wallet (integridad financiera)

**Descripción:** La función `process_ledger_entry` original referenciaba la columna `wallets.balance` (inexistente). Esto causaba que todas las apuestas y ganancias fallaran silenciosamente: el ledger no se escribía pero las wallets tampoco se actualizaban.

**Corrección aplicada:** Migración `20260402000000_fix_ledger_wallet_column.sql`. La columna correcta es `balance_cents`. Se reescribió la función y se sembraron entradas de ajuste para usuarios con saldos huérfanos.

### 11.4 RPC con tabla incorrecta

**Descripción:** La función `get_total_users_balance()` referenciaba una tabla `users` inexistente en el schema público.

**Corrección aplicada:** Migración `20260406100000_fix_users_balance_rpc_and_vault.sql`. La función usa `SELECT SUM(balance_cents) FROM wallets`.

### 11.5 Filtro de ledger que ocultaba partidas a jugadores

**Descripción:** La migración `20260406000000` introdujo una política de visibilidad del ledger para jugadores que filtraba las entradas de tipo `bet`, `win` y `rake`. Los jugadores no podían ver sus transacciones de juego en el historial.

**Estado:** Documentado como comportamiento conocido. Los jugadores solo ven transacciones de vault (`deposit`, `withdrawal`, `refund`, `adjustment`). Las transacciones de juego son visibles en el historial de replays, no en el ledger de la wallet.

### 11.6 RPCs de replay con `SECURITY DEFINER` sin guard interno

**Descripción:** Las RPCs de replay corrían como `SECURITY DEFINER`. Si una función acepta `p_user_id` o expone vistas admin y no valida `auth.uid()` dentro de la propia función, puede saltarse RLS aunque la server action haga una verificación previa.

**Corrección aplicada:** Migración `20260528000000_harden_replay_rpc_rls.sql`.

- `get_player_replays`, `get_player_replays_by_mesa` y `get_player_replays_for_room` ahora exigen `auth.uid() = p_user_id`.
- `get_admin_replays`, `get_replay_ledger` y `get_admin_replays_summary` exigen `public.is_admin()` dentro de la RPC.
- `get_replay_ledger` solo devuelve ledger asociado a partidas `finished`.
- Se revocó `EXECUTE` desde `PUBLIC` y se concedió únicamente a `authenticated`.
- La regresión queda cubierta en `supabase/tests/20260528000000_replay_rpc_rls.test.sql`.

### 11.7 Controles CLI obligatorios para Supabase

Antes de mergear cambios de migraciones/RLS se deben ejecutar estos controles contra el proyecto Supabase online vinculado:

```bash
pnpm exec supabase db lint --linked --schema public,storage --level warning
pnpm exec supabase db advisors --linked --type security --level warn
```

Si el rol temporal remoto `cli_login_postgres` falla, configurar `SUPABASE_DB_PASSWORD` o renovar la conexión del CLI antes del deploy. Estos comandos detectan, entre otros, tablas públicas sin RLS, policies creadas sobre tablas con RLS deshabilitado y avisos de seguridad del advisor de Supabase.

### 11.8 RPCs financieras privilegiadas no expuestas al cliente

**Descripción:** `process_ledger_entry` y `award_pot` son primitivas financieras `SECURITY DEFINER`. Si quedan ejecutables por `authenticated`, cualquier usuario autenticado podría intentar construir llamadas directas contra `/rest/v1/rpc/*`.

**Corrección aplicada:** Migración `20260528001000_harden_financial_rpc_grants.sql`.

- `process_ledger_entry` queda revocada para `PUBLIC`, `anon` y `authenticated`; solo `service_role` puede llamarla directamente.
- `award_pot` queda revocada para `PUBLIC`, `anon` y `authenticated`; solo `service_role` puede llamarla directamente.
- El ajuste manual del admin usa `admin_adjust_user_balance`, una RPC con guard interno `public.is_admin()` que delega en `process_ledger_entry` sin exponer la primitiva financiera cruda.
- RPCs legacy remotas como `record_ledger_entry`, si existen, quedan revocadas para clientes y limitadas a `service_role`.

### 11.9 Superficie RPC interna reducida

**Descripción:** Funciones internas de trigger y agregados financieros aparecían como ejecutables desde roles cliente por grants heredados de PostgreSQL.

**Corrección aplicada:** Migración `20260528004000_harden_internal_rpc_surface.sql`.

- `handle_new_user`, triggers de notificación y `update_dispute_updated_at` quedan sin `EXECUTE` para `PUBLIC`, `anon` y `authenticated`.
- `transfer_pique_banda` fija `search_path = public` y queda ejecutable solo por `service_role`.
- `get_total_users_balance` y `get_vault_status` mantienen acceso al dashboard admin y al game-server, pero ahora validan `public.is_admin()` o `auth.role() = 'service_role'` dentro de la DB.
- `process_admin_transaction` y `get_admin_ledger_summary` revocan acceso `anon` y conservan `authenticated` con guard interno admin.

### 11.10 Grants por defecto y acceso anónimo a RPCs

**Descripción:** PostgreSQL concede `EXECUTE` a `PUBLIC` para funciones nuevas si no se revoca explícitamente. Eso hacía que varias RPCs `SECURITY DEFINER` aparecieran como invocables por `anon` aunque tuvieran guard interno.

**Correcciones aplicadas:** Migraciones `20260528005000_revoke_anon_rpc_surface.sql` y
`20260726010001_harden_anon_security_definer_grants.sql`.

- Se revoca `EXECUTE` por defecto en funciones futuras del schema `public`.
- Se revoca `PUBLIC`/`anon` de las RPCs de replay, admin, soporte, sanciones, bonus, transferencias y agregados.
- Se re-concede `authenticated` solo a RPCs usadas por la app con sesión.
- Se re-concede `service_role` solo a primitivas de game-server/finanzas.
- Se mantienen como excepción pre-auth mínima `check_phone_exists`, `user_has_pin`, `is_device_trusted` y `lookup_passkey_device` porque se usan antes de iniciar sesión.
- Se eliminan grants heredados de `anon` en consultas admin/replay, soporte,
  recovery, checkpoints, ajustes y triggers de notificaciones.

El advisor mantiene advertencias esperadas para esas cuatro RPCs pre-auth y
para funciones `SECURITY DEFINER` que requieren sesión autenticada y validan el
rol dentro de la propia función. También reporta `uuid_generate_v4`/`pg_trgm`
por pertenecer a extensiones existentes. La protección de contraseñas filtradas
queda limitada por el plan FREE de Supabase (el dashboard la marca disponible
solo en Pro o superior).

---

## 12. Modelo de Amenazas y Defensas

### Anti-colusion actual

El sistema actual no hace bloqueo preventivo en tiempo real, pero si tiene deteccion operativa activa:

- `apps/game-server/src/cron/antiCollusion.ts` ejecuta un cron cada 2 horas.
- Llama a la RPC `detect_potential_collusion(threshold := 10)`.
- La RPC analiza coincidencia de parejas en partidas de los ultimos 7 dias y marca pares con superposicion mayor al 80%.
- Cuando encuentra casos, emite alertas operativas y registra eventos en `admin_audit_log` para revision manual.

### Amenazas consideradas y mitigaciones activas

| Amenaza | Vector | Mitigación |
|---|---|---|
| Acceso no autorizado al panel | Credenciales robadas sin 2FA | MFA TOTP obligatorio (AAL2) |
| Escalada de privilegios por registro | Payload con `role: admin` | Trigger hardcodeado a `player` |
| Escalada de privilegios por UPDATE | `UPDATE profiles SET role = admin` | Política RLS con `WITH CHECK` |
| Admin viendo cartas activas | Consulta directa a `game_rounds` | Ausencia de política SELECT admin = DENY implícito |
| Admin viendo cartas activas vía WebSocket | Protocolo Colyseus | Token de supervisión diferenciado |
| Modificación de entradas de ledger | `UPDATE` o `DELETE` sobre `ledger` | Políticas `USING (false)` en ambas operaciones |
| Saldo negativo | Débito mayor al saldo | Check en `process_ledger_entry`: `IF v_new_balance < 0 THEN RETURN error` |
| Sesión concurrente desde dos dispositivos | Acceso paralelo | Cookie `session_device_id` + `last_device_id` en tabla |
| Acción sin traza | Cualquier operación admin sin log | `logAdminAction` integrado en todas las server actions sensibles |
| Evidencia manipulada al abrir una investigación | Snapshot construido en cliente o alterado por URL | Resolución server-side y trigger de inmutabilidad |
| Acceso a una partida activa desde una investigación | `game_id` de partida en curso | RPC exige estado `finished` |
| Compensación duplicada | Reintento o doble confirmación | RPC atómica, bloqueo de fila y `operation_id` único en ledger |
| Phishing a nivel de ruta (acceso indirecto) | URL crafteada a `/admin/...` | Middleware verifica rol + AAL2 en cada petición |

### Limitaciones conocidas

- El log de auditoría no captura la dirección IP de forma automática en todos los flujos; el campo `ip_address` está disponible en el esquema pero la server action debe pasarlo explícitamente al llamar a `logAdminAction`.
- La colusión se detecta mediante análisis estadístico post-facto (`docs/security/mejoras_anti_colusion.md`), no en tiempo real durante la partida.
- La restricción de ceguera administrativa aplica a datos en `game_rounds` y `game_actions`, pero el admin con acceso directo a la interfaz de Supabase (servicio administrado externo) puede consultar esas tablas con el service role. Su mitigación es operativa: el service role no debe compartirse con el rol de administrador de aplicación.

---

*Ver también:*
- [ADMIN.md](ADMIN.md) — Guía funcional completa del administrador.
- [ADMIN_TECHNICAL.md](ADMIN_TECHNICAL.md) — Referencia técnica de server actions, RPCs y tipos.
- [plan_primera.md](../../plan_primera.md) — Contexto arquitectónico y decisiones de diseño originales.
