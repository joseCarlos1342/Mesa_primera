# Guía del Administrador — Mesa Primera

> **Versión comercial.** La caja y sus comprobantes pertenecen a `main`. Beta 1 opera con fichas de prueba y tiene los pagos reales deshabilitados.
> **Audiencia:** Equipos técnicos externos, auditores, operadores y colaboradores que necesiten entender el alcance completo del perfil administrativo dentro de Mesa Primera.
> **Complementos:** [README.md](README.md) · [ADMIN_SECURITY.md](ADMIN_SECURITY.md) · [ADMIN_TECHNICAL.md](ADMIN_TECHNICAL.md)

---

## Tabla de Contenidos

1. [Descripción del Rol](#1-descripción-del-rol)
2. [Acceso y Autenticación (2FA)](#2-acceso-y-autenticación-2fa)
3. [Dashboard — Panel Principal](#3-dashboard--panel-principal)
4. [Gestión de Usuarios](#4-gestión-de-usuarios)
5. [Libro Mayor (Ledger)](#5-libro-mayor-ledger)
6. [Control de Mesas](#6-control-de-mesas)
7. [Depósitos](#7-depósitos)
8. [Retiros](#8-retiros)
9. [Ganancias (Rake)](#9-ganancias-rake)
10. [Búsqueda Global](#10-búsqueda-global)
11. [Investigaciones internas](#11-investigaciones-internas)
12. [Auditoría](#12-auditoría)
13. [Broadcast](#13-broadcast)
14. [Soporte](#14-soporte)
15. [Alertas](#15-alertas)
16. [Server Log](#16-server-log)
17. [Reglamento](#17-reglamento)
18. [Repeticiones (Replays)](#18-repeticiones-replays)
19. [Supervisión en Vivo](#19-supervisión-en-vivo)
20. [Resumen de Facultades y Límites](#20-resumen-de-facultades-y-límites)

---

## 1. Descripción del Rol

### Alcance de la comprobación local

El inventario cubre las 27 pantallas de administración y las seis de acceso del [mapa de rutas](../product/ROUTES.md). Los datos de las pruebas son sintéticos. Los casos de jugador, administrador sin segundo factor y administrador verificado se comprueban en las capas que procesan cada operación. Las pruebas de componentes y servidor complementan el recorrido de navegador. Una carga correcta de la página no acredita cada acción posible.

En estable los depósitos y retiros se tramitan con `process_admin_transaction`. El ajuste manual exige un identificador de operación. La misma referencia, operador, motivo, destinatario y monto devuelven el resultado anterior, sin duplicar el asiento, la notificación ni el registro. Un cambio en los datos de la misma referencia se rechaza.

| Área | Funciones que se deben comprobar | Evidencia local |
|---|---|---|
| Acceso y seguridad | Invitación, alta pendiente, inicio, TOTP, recuperación, cambio de correo, contraseña, rotación y revocación de sesiones | Acciones de autenticación y seguridad, pruebas SQL y sesión de navegador |
| Resumen y navegación | Periodos, indicadores, recuentos, actualización y enlaces | Jest y recorrido de rutas |
| Usuarios y soporte | Perfiles, saldos, bloqueo, sanciones, dispositivos, mensajes, consultas abiertas y archivadas, adjuntos | Jest, PostgreSQL y fichas sintéticas |
| Finanzas | Libro global e individual, filtros, comisiones, solicitudes y límites de la edición | Jest y pruebas del ledger con PostgreSQL |
| Mesas y alertas | Crear, editar, activar, desactivar, eliminar, limpiar esperas, resolver alertas y atender llamadas | Jest, SQL, navegador y motor |
| Moderación | Supervisar, silenciar, reactivar voz, retirar, pausar, reanudar y cerrar | Vitest con clientes Colyseus y pruebas de interfaz |
| Investigación | Búsqueda, creación, asignación, resolución, descarte y restricciones de compensación | Jest, permisos SQL y expedientes sintéticos |
| Recuperación y repeticiones | Listado, filtros, exportación, conciliación, reconocimiento, cierre y detalle de partidas terminadas | Jest, SQL y motor conectado a PostgreSQL |
| Comunicaciones y control | Avisos, entregas, historial, anexo del local, registro del servidor y auditoría CSV y JSON | Jest, SQL y navegador |

### Resultados del 15 de diciembre de 2026

Se ejecutaron 2673 pruebas web con Jest, 1782 pruebas del motor con Vitest y 1873 casos de recuperación contra PostgreSQL. Los casos de recuperación se cuentan una vez, en la ejecución con base local. Pasaron también los 19 archivos de pruebas SQL del ensayo con restauración. La cobertura global de líneas fue del 99,44 % en la web y del 94,00 % en el motor.

Jest ejecutó las 478 funciones instrumentadas en las páginas del panel y de acceso, los componentes de `components/admin` y las acciones de `admin-*.ts`. El recuento incluye funciones internas y manejadores de eventos. Se recorrieron 3059 de 3333 ramas de código (91,78 %). El [inventario técnico](ADMIN_TECHNICAL.md#inventario-de-funciones-y-pruebas) distingue las exportaciones y los puntos de entrada compartidos.

En Chromium se revisaron las 26 rutas sin sala en vivo en ambos temas, con anchos de 390, 768 y 1440 píxeles. La ruta de supervisión se comprobó con una sala Colyseus y un jugador sintético. Los dos casos de Playwright verificaron la separación de los mensajes del espectador y el recorrido visual de Mesas y Supervisión en las seis combinaciones de tamaño y tema. La descarga de recuperación devolvió CSV y la validación local de voz devolvió JSON. El cierre desde el panel se probó con una sala en espera. La cancelación de manos activas se ensayó en el motor.

El ensayo local deja fuera la entrega externa de correo, la voz real de LiveKit, las notificaciones push en dispositivos y los servicios bancarios. Para repetirlo, consultar [las pruebas del proyecto](../testing/TESTING.md).

El perfil **administrador** en Mesa Primera es el único rol con acceso al panel de control del sistema. Su responsabilidad abarca la supervisión operativa, la gestión financiera, el control de integridad del juego y la atención de incidencias.

El administrador trabaja sobre una **interfaz completamente separada** de la interfaz del jugador. Las rutas `/admin/*` son exclusivas; un admin que intente acceder a rutas de jugador es redirigido automáticamente.

### Principios que gobiernan el rol

| Principio | Descripción |
|---|---|
| **Separación de interfaz** | El admin opera bajo `/admin/*`; nunca comparte UI con los jugadores |
| **Ceguera administrativa** | El admin no puede ver el estado vivo de una partida: ni cartas, ni acciones en curso |
| **Ledger inmutable** | Ninguna operación financiera modifica saldos directamente; toda transacción pasa por RPCs atómicas auditables |
| **MFA obligatorio** | El acceso al panel requiere verificación TOTP (Google Authenticator o equivalente) en cada sesión |
| **Todo queda registrado** | Cada acción relevante del admin se persiste en un log de auditoría inmutable |
| **Cero elevación de privilegios** | Los jugadores no pueden obtener el rol admin; el rol solo puede ser asignado directamente en base de datos por un admin existente |

---

## 2. Acceso y Autenticación (2FA)

**Ruta:** `/login/admin`

### Flujo completo de autenticación

```
1. Admin ingresa email + contraseña  →  Supabase Auth valida credenciales
2. Si el TOTP no está configurado    →  Redirección a /login/admin/mfa/setup
3. Si el TOTP está configurado       →  Redirección a /login/admin/mfa
4. Admin ingresa código TOTP         →  Supabase eleva sesión a AAL2
5. Acceso concedido a /admin         →  Middleware verifica rol + nivel MFA en cada petición
```

### Verificación por sesión

El middleware de Next.js (`middleware.ts`) intercepta cada petición a `/admin/*` y valida:

1. Que el usuario esté autenticado (`supabase.auth.getUser()`).
2. Que el perfil tenga `role = 'admin'` en la tabla `profiles`.
3. Que la sesión haya completado MFA (`currentLevel === 'aal2'`). Si no, redirige a `/login/admin/mfa`.

> [!IMPORTANT]
> El nivel de autenticación requerido es **AAL2** (Authenticator Assurance Level 2), definido por el estándar NIST 800-63. Una sesión estándar sin TOTP verificado tiene nivel AAL1 y es insuficiente para acceder al panel, aunque las credenciales sean correctas.

### Política de sesión única

El sistema implementa restricción de **una sesión activa por cuenta**. Si el mismo admin inicia sesión desde otro dispositivo, la sesión anterior queda invalidada y el dispositivo anterior es redirigido al login con el parámetro `?kicked=true`.

### Qué no puede hacer el admin al autenticarse

- No puede autenticarse mediante OTP por SMS (ese canal es exclusivo para jugadores).
- No puede delegar autenticación en sistemas OAuth externos para acceso al panel admin.
- No puede omitir el paso TOTP aunque la contraseña sea correcta.

---

## 3. Dashboard — Panel Principal

**Ruta:** `/admin`

### Objetivo

Vista consolidada del estado operativo y financiero de la plataforma. Es el punto de entrada del panel y la primera pantalla que el admin ve tras autenticarse.

### KPIs disponibles

| Indicador | Descripción |
|---|---|
| **Usuarios activos** | Total de cuentas registradas activas en la plataforma |
| **Balance total en wallets** | Suma de los saldos de todos los jugadores en centavos |
| **Balance del ledger (neto)** | Diferencia `SUM(créditos) - SUM(débitos)` en el registro histórico |
| **Libro mayor** | Conciliación por cuenta y comprobación de asientos, transferencias y liquidaciones |
| **Rake total** | Comisiones confirmadas desde el inicio |
| **Volumen apostado** | Apuestas confirmadas en el periodo elegido. Si falta esa serie, se indica el volumen de las últimas 24 horas cuando está disponible |
| **Mesas activas** | Número de salas con al menos un jugador en el servidor de juego |
| **Depósitos pendientes** | Solicitudes de depósito esperando revisión |
| **Retiros pendientes** | Solicitudes de retiro esperando aprobación |
| **Tickets de soporte** | Mensajes sin respuesta del admin |
| **Alertas pendientes** | Solicitudes de ayuda en vivo sin atender |
| **Estado del vault** | Cobertura financiera del sistema (OPERATIVO / ALERTA / CRÍTICO) |
| **Cuentas con dispositivo compartido** | Jugadores distintos que usaron un mismo dispositivo de confianza en los últimos 30 días |

### Advertencias automáticas

Si el servidor de juego no responde, el dashboard activa un fallback desde la base de datos para estimar partidas activas, y muestra un banner de advertencia explicando que los datos pueden estar desactualizados.

El libro mayor aparece como **Operativo** cuando el saldo de cada cuenta concuerda con sus movimientos y la revisión de operaciones se completa sin incidencias. Una diferencia aislada de hasta 100 centavos muestra **Alerta**. El estado **Crítico** indica una diferencia mayor, varias cuentas afectadas o incidencias en movimientos o liquidaciones. Si dos diferencias opuestas se compensan, el panel muestra «Movimientos por revisar» aunque la suma sea cero.

Si la consulta falla o llega incompleta, el panel muestra «Conciliación no disponible» y deja los importes sin verificar con un guion. La [revisión horaria del motor](ADMIN_TECHNICAL.md#conciliación-comercial) es independiente y registra las incidencias sin modificar saldos.

### Auto-refresh

El dashboard implementa refresco automático periódico mediante el componente `DashboardAutoRefresh`. El admin no necesita recargar manualmente para ver actualizaciones de estado.

---

## 4. Gestión de Usuarios

**Ruta:** `/admin/users`

### Objetivo

Visibilidad completa sobre todos los jugadores registrados, herramientas de búsqueda, detección de dispositivos compartidos y capacidad de aplicar restricciones de cuenta.

### Qué puede hacer el admin

#### Consultar usuarios

- Consultar el estado, saldo, fecha de alta y número de partidas de cada usuario. Si falta el saldo, la ficha muestra «Sin saldo verificado» y se oculta el ajuste.
- Buscar por nombre, teléfono, identificador o apodo. Con `@apodo` se busca una coincidencia exacta. El filtro se aplica al directorio completo y se mantiene al avanzar de página.
- Revisar el filtro «Dispositivo compartido» del resumen. Cada jugador figura una sola vez aunque comparta el dispositivo con varias cuentas. El directorio muestra «Uso compartido» sin exponer identificadores del equipo. Una familia puede usar el mismo dispositivo. Antes de abrir una investigación, revisar el contexto y las alertas de partidas cerradas. Esta señal no impone restricciones.

#### Modificar saldo de usuario

El operador proporciona un importe distinto de cero, el motivo y una referencia de operación. `adjustUserBalance` exige autorización administrativa y llama a `admin_adjust_user_balance`. Al reintentar con la misma referencia se conservan un movimiento, una notificación y una entrada de auditoría. No se permite dejar un saldo negativo.

#### Banear y desbanear usuarios

- **Banear:** Requiere un motivo. Marca `is_banned = true` en `profiles`. El usuario queda impedido de ingresar a la plataforma.
- **Desbanear:** Revierte el estado. El admin puede reactivar una cuenta en cualquier momento.

> [!NOTE]
> El ban básico (`is_banned`) difiere del sistema de **sanciones** (`user_sanctions`). Las sanciones permiten restricciones más granulares como suspensión temporal de juego o bans permanentes sin fecha de expiración, aplicadas desde Usuarios.

### Qué no puede hacer el admin

- No puede ver contraseñas, PINs ni tokens de sesión de los jugadores.
- No puede modificar el número de teléfono ni el email de un jugador directamente desde la UI (requiere acceso directo a Supabase Auth).
- No puede ver el historial de partidas en vivo del jugador (ceguera administrativa).

---

## 5. Libro Mayor (Ledger)

**Rutas:** `/admin/ledger` · `/admin/ledger/[userId]`

### Objetivo

Registro histórico, **inmutable** y completo de todas las transacciones financieras de la plataforma. Es la fuente de verdad del sistema financiero.

### Qué puede hacer el admin

- **Vista global:** Ver las transacciones más recientes con filtro por tipo.
- **Vista por usuario:** Navegar a `/admin/ledger/[userId]` para ver el historial completo de un jugador específico, incluyendo cada movimiento: depósitos, retiros, apuestas, ganancias, rake y ajustes.
- **Filtrar** por tipo de transacción: `deposit`, `withdrawal`, `bet`, `win`, `rake`, `refund`, `adjustment`, `bonus`.
- **Resumen de balances:** Ver el balance actual de cada usuario calculado directamente desde el ledger.
- **Refresco en tiempo real:** El componente `LedgerRealtimeRefresh` actualiza la vista automáticamente al detectar nuevas entradas.

### Tipos de transacción

| Tipo | Dirección | Quién lo genera |
|---|---|---|
| `deposit` | Crédito | Admin (aprobación de solicitud) |
| `withdrawal` | Débito | Admin (aprobación de solicitud) |
| `bet` | Débito | Game Server (durante la partida) |
| `win` | Crédito | Game Server (al cerrar la mano) |
| `rake` | Débito | Game Server (comisión del 5%) |
| `refund` | Crédito | Admin (disputas resueltas) |
| `adjustment` | Crédito o débito | Admin (ajuste manual con motivo) |
| `bonus` | Crédito | Sistema de bonificación automático |

### Garantías del sistema

- **Historial inmutable.** Conservar todos los asientos. Corregir un error confirmado con un asiento inverso referenciado. Las políticas RLS por sí solas no restringen todos los contextos privilegiados.
- **Atomicidad.** Las RPC financieras registran el movimiento y actualizan el saldo derivado de `wallets.balance_cents` en la misma transacción. La referencia de operación evita duplicar el movimiento al reintentar.
- **Conciliación.** Comparar los movimientos confirmados con el saldo de la billetera. Si la base no confirma una operación, el motor conserva las fichas anteriores y deriva los casos inciertos a revisión.

### Qué no puede hacer el admin

- No puede editar, eliminar ni modificar ninguna entrada del ledger.
- No puede insertar entradas directamente en el ledger; toda transacción pasa por RPCs.
- No puede ver entradas de tipo `bet`, `win` y `rake` con su contexto de juego completo (las cartas y acciones de esa mano son inaccesibles por admin blindness).

---

## 6. Control de Mesas

**Ruta:** `/admin/tables`

### Objetivo

Visión operativa de todas las mesas y salas activas, con herramientas para gestionar su estado, los jugadores dentro de ellas, y la configuración de tablas en el lobby.

### Qué puede hacer el admin

#### Sobre mesas en vivo

- Consultar las salas del motor con su estado general y sus asistentes.
- **Pausar / reanudar** una sala activa (sin eliminarla ni afectar el estado de las apuestas).
- Retirar a un jugador o cerrar una sala según [E-010](../game/GAME_SCENARIOS.md). El motor debe confirmar la cancelación antes de cerrar una mano activa.
- Archivar esperas vacías de más de dos horas sin inicio, jugadores, asientos contables ni datos de recuperación.
- **Ver financieros por mesa:** Rake total generado, apuestas totales, créditos y débitos acumulados por mesa.

#### Sobre la configuración del lobby

Las secciones **Resultados por mesa** y **Configuración de mesas** muestran hasta 20 filas cada una. Al avanzar en una se conserva la posición de la otra. Si una página queda vacía, usa **Primera página** para regresar. Las salas en vivo permanecen visibles por separado.

- **Crear nuevas mesas:** El admin puede crear mesas con nombre, tipo de juego, apuesta mínima, capacidad máxima, denominaciones de fichas permitidas y posición en el lobby.
- **Asignar categoría:** `common` (mesa estándar) o `custom` (personalizada).
- Editar la configuración, activar, desactivar o eliminar una mesa libre. Las mesas comunes mantienen importes fijos.

#### Montos de mesas personalizadas

Las mesas de categoría `custom` conservan los presets como atajos para saldo mínimo de entrada y pique mínimo. Cuando se requiere un monto especial, el admin puede usar los campos **Otro saldo mínimo (COP)** y **Otro pique mínimo (COP)**:

- El valor se ingresa en **pesos COP enteros**: `750000` representa `$750.000 COP`.
- Los valores deben ser positivos y múltiplos de `$1.000 COP`.
- El saldo mínimo debe ser mayor o igual al pique mínimo.
- La interfaz muestra el error junto al campo afectado y el servidor repite las validaciones antes de guardar la mesa.

#### Historial terminal de recuperación

**Ruta:** `/admin/recovery`

El historial lista solo incidentes `cancelled_crash`, `manual_review` o `closed` cuyas partidas ya terminaron. Permite buscar por sala o juego, filtrar por estado, causa y fechas, recorrer resultados mediante páginas estables, exportar el resumen filtrado y abrir el detalle terminal de refunds. Cuando una grabación histórica existe, el admin puede abrir su auditoría/replay; una caída no garantiza que haya replay disponible.

> [!IMPORTANT]
> Este módulo mantiene ocultos los puntos de control, los jugadores de una mano en curso y las cartas. La conciliación reutiliza la operación idempotente original. El [cierre de incidentes nuevos](ADMIN_TECHNICAL.md#admin-recoveryts) sigue bloqueado incluso con devoluciones conciliadas.

#### Limitaciones explícitas de la vista

> [!IMPORTANT]
> El panel muestra el estado general de la mesa y quién está conectado. Las cartas, las acciones y los importes de los pozos se mantienen ocultos durante la partida.

### Denominaciones de fichas

Las denominaciones válidas para configurar en una mesa están limitadas al conjunto predefinido: `$1.000`, `$2.000`, `$5.000`, `$10.000`, `$20.000`, `$50.000` (expresadas en centavos: `100000`, `200000`, `500000`, `1000000`, `2000000`, `5000000`). No es posible creaar fichas fuera de este conjunto.

---

## 7. Depósitos

**Ruta:** `/admin/deposits`

### Objetivo

Cola de aprobación para las solicitudes de depósito enviadas por los jugadores. El admin revisa, valida y aprueba o rechaza cada recarga manualmente.

### Flujo completo

```
1. Jugador sube comprobante de transferencia       →  Formulario en /wallet/deposit
2. Se crea registro en deposit_requests (pending)   →  Alerta en dashboard
3. Admin abre /admin/deposits                       →  Lista de solicitudes pendientes
4. Admin revisa comprobante (URL de Storage)        →  Visualización del archivo firmado
5a. Aprobación → RPC process_admin_transaction      →  Acredita monto en ledger + wallet
5b. Rechazo → Estado failed sin acreditar el depósito
6. La RPC guarda la auditoría en la misma transacción. Un depósito aprobado genera un aviso al motor.
```

Tras la aprobación, el motor [sincroniza las fichas](ADMIN_TECHNICAL.md#admin-walletts) en la sala de espera y en juego. Si el aviso se demora, comprobar el asiento y la conexión antes de intervenir.

### Datos visibles al admin por solicitud

- Nombre/apodo del usuario.
- Monto solicitado (en centavos, presentado con formato COP).
- Saldo actual del usuario antes de procesar.
- Comprobante adjunto (imagen desde Supabase Storage con URL firmada).
- Fecha y hora de la solicitud.

### Qué puede hacer el admin

- **Aprobar:** Llama a `process_admin_transaction(requestId, 'completed')`. La RPC acredita el monto en el ledger con tipo `deposit` y dirección `credit`, actualiza el wallet y cierra la solicitud.
- **Rechazar:** Llama a `process_admin_transaction(requestId, 'failed')`. El ledger no se modifica. La solicitud queda marcada como `failed`.

### Qué no puede hacer el admin

- No puede editar el monto solicitado; debe aprobar o rechazar el monto original.
- No puede aprobar una solicitud ya procesada; la RPC valida el estado `pending` antes de operar.
- No puede revertir una aprobación ya ejecutada (el ledger es inmutable).

---

## 8. Retiros

**Ruta:** `/admin/withdrawals`

### Objetivo

Cola de aprobación para las solicitudes de retiro enviadas por los jugadores. El proceso es similar al de depósitos, con validaciones adicionales sobre la cuenta de destino.

### Flujo completo

```
1. Jugador completa el formulario en /wallet/withdraw   →  withdrawal_requests (pending)
2. Admin abre /admin/withdrawals                        →  Lista de solicitudes pendientes
3. Admin verifica datos del jugador y cuenta destino    →  Nombre, monto, banco
4a. Aprobación → process_admin_transaction              →  Debita monto en ledger
4b. Rechazo → Estado failed sin procesar el retiro
5. La misma transacción guarda la auditoría de la decisión.
```

### Validación de nombre

Cada solicitud incluye el campo `destination_holder_name` (nombre del titular de la cuenta destino) que debe coincidir con el nombre registrado del jugador en `profiles.display_name`. El campo `name_match_verified` indica si la verificación fue satisfactoria.

### Qué puede hacer el admin

- **Aprobar:** La RPC debita el monto del wallet y registra el movimiento en el ledger como `withdrawal` con dirección `debit`.
- **Rechazar:** Solo cambia el estado de la solicitud a `failed`. El saldo del jugador no se toca.

### Qué no puede hacer el admin

- No puede ejecutar el retiro real en el sistema bancario externo desde esta interfaz; la aprobación dentro del sistema habilita el pago, pero la transferencia bancaria es un proceso externo manual o automatizado.
- No puede modificar el monto ni la cuenta de destino; debe rechazar y pedir al jugador que vuelva a solicitar.
- No puede revertir una aprobación ya procesada.

---

## 9. Ganancias (Rake)

**Ruta:** `/admin/ganancias`

### Objetivo

Desglose detallado de la comisión del 5% que la casa cobra en cada mano ganada. Permite monitorear el rendimiento financiero de la plataforma.

### Qué puede hacer el admin

- **Ver estadísticas** de rake: total acumulado, rake de las últimas 24h, rake de los últimos 7 días, número total de manos cobradas.
- **Explorar el historial** paginado de cada entrada de rake en el ledger: hora, monto, partida (`game_id`), mesa (`table_id`) y monto del premio correspondiente a esa mano.
- **Navegar el historial** mediante paginación (50 entradas por página por defecto).

### Regla de negocio del rake

- El rake es **5% del pote ganado** en cada mano.
- Lo genera automáticamente el Game Server al cerrar cada mano mediante la RPC `award_pot`.
- La RPC inserta dos entradas atómicamente: una de tipo `win` (crédito al ganador) y una de tipo `rake` (débito de la comisión).
- El admin **no puede** modificar el porcentaje de rake desde la interfaz; está fijado en la lógica del Game Server.

---

## 10. Búsqueda Global

**Ruta:** `/admin/consultas` (también disponible desde el buscador del encabezado administrativo).

### Objetivo

Bandeja de reclamos formales enviados por jugadores y motor de búsqueda transversal para localizar entidades del sistema. Los reclamos se atienden aquí; los casos de fraude, colusión, abuso de bonos, conducta o integridad del juego se gestionan por separado en `/admin/disputes`.

### Tipos de búsqueda soportados

| Tipo de entrada | Ejemplo | Entidades que busca |
|---|---|---|
| **UUID** | `a1b2c3d4-...` | Ledger, depósitos, retiros, replays, reclamos, alertas |
| **Seed hexadecimal** | `4f2a7b...` (32–64 chars) | Replays (RNG seed de la partida) |
| **Username** | `@pepito` o `pepito` | Perfiles, reclamos, alertas e investigaciones |

### Funcionamiento interno

El sistema detecta automáticamente el tipo de entrada mediante regex:

- UUID: patrón `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-...`
- Seed: hexadecimal puro de 32 a 64 caracteres que no sea UUID
- Username: cualquier otra cadena (con o sin `@`)

Según el tipo detectado, lanza búsquedas en paralelo sobre las tablas relevantes y consolida los resultados en un reporte unificado (`AdminSearchReport`) con enlaces directos a cada entidad encontrada.

### Qué puede hacer el admin

- Localizar una transacción del ledger por su ID o por el `reference_id` de la solicitud.
- Encontrar una partida por seed o por `game_id` y acceder directamente a su replay.
- Buscar el perfil, reclamos, alertas e investigaciones vinculadas a un usuario por su username.
- Abrir cada resultado con el filtro o detalle correcto; las solicitudes históricas no se pierden al salir de las bandejas pendientes.
- Crear una investigación interna a partir de los resultados sin transportar evidencia serializada en la URL.

---

## 11. Investigaciones internas

**Ruta:** `/admin/disputes`

La URL legacy se conserva, pero el módulo ya no representa tickets de soporte ni reclamos de jugadores. Es el expediente interno para investigar **fraude, colusión, abuso de bonos, conducta e integridad del juego**. Los reclamos reportados por jugadores permanecen en `/admin/consultas`.

### Creación y evidencia

- La investigación se crea manualmente desde `/admin/disputes/new` o desde un resultado de búsqueda en `/admin/consultas`.
- Cuando nace desde una búsqueda, la URL solo transporta la consulta. El servidor repite la búsqueda y la base de datos verifica que cada referencia exista, comprueba su estado histórico cuando está relacionada con una partida y reconstruye sus etiquetas antes de guardar el snapshot; no confía en evidencia serializada por el cliente.
- Las referencias de evidencia y los datos de apertura quedan inmutables después de crear el expediente.
- Una referencia de partida solo se acepta si la partida está `finished`. Admin Blindness impide incorporar estado de una partida activa.
- Una alerta que solo tenga `room_id` se rechaza si no puede relacionarse con una partida histórica terminada.

### Clasificación y filtros

- **Tipo:** `game_integrity`, `collusion`, `fraud`, `bonus_abuse`, `conduct`.
- **Prioridad:** `low`, `medium`, `high`, `critical`.
- **Filtros del listado:** estado, prioridad y tipo de investigación.

### Ciclo de vida de una investigación

```
  open  →  investigating  →  resolved
                      └──→  dismissed
```

### Qué puede hacer el admin

- **Iniciar:** Un único admin inicia el expediente. El servidor toma su identidad de la sesión, asigna el caso y cambia el estado a `investigating`; la UI no solicita un UUID de admin.
- **Resolver:** Desde `investigating`, registra notas y uno de los resultados `no_action`, `warning` o `sanction`.
- **Compensar:** Propone beneficiario, monto y motivo. Puede cancelar una propuesta pendiente con un motivo auditado y crear otra corregida. La confirmación posterior ejecuta una RPC atómica e idempotente, verifica todos los atributos del movimiento coincidente, acredita una única entrada en el ledger y resuelve el caso con resultado `compensation`.
- **Desestimar:** Desde `investigating`, cierra el expediente como `dismissed` con resultado `no_action` y una justificación.

> [!IMPORTANT]
> Mientras opera un solo admin, separar **propuesta** y **confirmación** es una barrera deliberada contra errores y dobles clics, no una separación de funciones entre dos personas.

### Qué no puede hacer el admin

- No puede eliminar una investigación una vez creada.
- No puede cambiar la evidencia ni los datos de apertura después de crear el caso.
- No puede vincular una partida activa ni acceder a su estado privado.
- No puede saltar de `open` directamente a un estado cerrado ni reabrir un expediente cerrado.

---

## 12. Auditoría

**Ruta:** `/admin/audit`

### Objetivo

Log inmutable de todas las acciones realizadas por administradores dentro del sistema. Proporciona trazabilidad completa para revisiones internas, auditorías externas y resolución de incidentes.

### Acciones registradas automáticamente

| Acción | `action` en el log | Contexto |
|---|---|---|
| Depósito aprobado | `transaction_approved` | `transaction_request` |
| Depósito rechazado | `transaction_rejected` | `transaction_request` |
| Saldo ajustado | `balance_adjusted` | `user` |
| Usuario baneado | `user_banned` | `user` |
| Usuario desbaneado | `user_unbanned` | `user` |
| Broadcast enviado | `broadcast_sent` | `communications` |
| Respuesta de soporte | `support_reply` | `support` |
| Disputa creada | `dispute_created` | `dispute` |
| Disputa asignada | `dispute_assigned` | `dispute` |
| Disputa resuelta | `dispute_resolved` | `dispute` |
| Sanción aplicada | `sanction_created` | `user` |
| Sanción revocada | `sanction_revoked` | `user` |
| Reglamento actualizado | `rulebook_updated` | `settings` |

### Estructura de cada entrada

Cada entrada del log contiene:
- `admin_id`: quién ejecutó la acción (o `null` si fue el sistema).
- `action`: nombre de la acción (`balance_adjusted`, `user_banned`, etc.).
- `target_type`: tipo de entidad afectada (`user`, `transaction_request`, `dispute`, etc.).
- `target_id`: identificador del objeto afectado.
- `details`: payload JSON con contexto específico de la acción (motivo, montos, estado anterior/posterior).
- `before_state` / `after_state`: snapshots del estado antes y después del cambio cuando aplica.
- `actor_kind`: `admin` o `system`.
- `created_at`: timestamp UTC inmutable.

### Qué puede hacer el admin

- Ver el log completo con hasta 200 entradas por defecto.
- Filtrar por acción específica, contexto, admin responsable o rango de fechas.

### Qué no puede hacer el admin

- No puede eliminar ni editar entradas del log de auditoría.
- No puede desactivar el registro de acciones; `logAdminAction` se llama siempre de forma programática desde las server actions.

---

## 13. Broadcast

**Rutas:** `/admin/broadcast` · `/admin/broadcast/history`

### Objetivo

Envío masivo de notificaciones a todos los perfiles de jugador de la plataforma. Permite comunicar mantenimientos, anuncios, promociones y alertas de seguridad.

### Tipos de notificación disponibles

| Tipo | Identificador | Caso de uso |
|---|---|---|
| Anuncio del sistema | `system_announcement` | Comunicados generales |
| Mantenimiento | `maintenance` | Ventanas de mantenimiento programadas |
| Promoción o bono | `promo` | Torneos, bonos, eventos especiales |
| Alerta de seguridad | `security` | Advertencias críticas para todos los usuarios |

### Proceso de envío

1. El admin redacta título y cuerpo del mensaje y selecciona el tipo.
2. El sistema **solicita confirmación explícita** antes de enviar (el envío es irreversible).
3. PostgreSQL guarda el aviso, las notificaciones, las entregas y la auditoría en una transacción. Exige un intervalo de 30 segundos entre avisos.
4. El motor intenta comunicar la novedad en tiempo real. La cifra confirmada cuenta jugadores destinatarios, independientemente de sus dispositivos.

### Historial

El historial muestra los 50 avisos más recientes y los recuentos de entrega y lectura.

### Qué no puede hacer el admin

- No puede enviar un broadcast dirigido a un único usuario (para eso existe el chat de soporte).
- No puede programar un envío futuro desde la interfaz actual; el envío es inmediato.
- No puede retirar un broadcast ya enviado.

---

## 14. Soporte

**Ruta:** `/admin/support`

### Objetivo

Centro de comunicación bidireccional entre el administrador y los jugadores. Permite atender consultas, resolver dudas y cerrar tickets de soporte.

### Qué puede hacer el admin

- **Ver todas las conversaciones** activas organizadas por ticket y usuario.
- **Leer el historial** completo de cada conversación.
- **Responder** al jugador en tiempo real.
- **Marcar conversaciones como resueltas** para retirarlas de la cola activa.
- Ver el avatar y nombre del jugador en cada conversación.

### Estructura de mensajes

Cada mensaje en la tabla `support_messages` incluye:
- `user_id`: quién envió el mensaje.
- `from_admin`: booleano que distingue si el mensaje lo escribió el admin o el jugador.
- `is_resolved`: flag de cierre del ticket.

### Qué no puede hacer el admin

- No puede iniciar una conversación de soporte con un jugador sin que el jugador haya abierto el ticket primero.
- No puede eliminar mensajes de soporte.

---

## 15. Alertas

**Ruta:** `/admin/alerts`

### Objetivo

Monitor en tiempo real de solicitudes de ayuda enviadas por los jugadores desde dentro de las mesas. Permite al admin intervenir rápidamente ante incidentes durante el juego.

### Tipos de solicitud

| Tipo | Descripción |
|---|---|
| `dispute` | El jugador reporta una irregularidad en la partida |
| `unfair_play` | El jugador sospecha de juego desleal por otro participante |
| `technical_issue` | Problema técnico que afecta la experiencia de juego |
| `other` | Solicitud miscelánea |

### Ciclo de vida

```
  pending  →  attending  →  resolved
           ↘              ↗
             dismissed
```

### Qué puede hacer el admin

- Ver todas las alertas activas con datos del usuario, sala, motivo y tiempo transcurrido desde la solicitud.
- Cambiar el estado de cada alerta.
- Acceder directamente a la sala o al usuario relacionado desde la alerta.

---

## 16. Server Log

**Ruta:** `/admin/server-log`

### Objetivo

Consola de alertas automáticas generadas por el sistema (no por usuarios). Detecta anomalías técnicas y patrones de comportamiento sospechoso que requieren atención del admin.

### Categorías de alerta

| Categoría | Descripción |
|---|---|
| `identity` | Posible suplantación de identidad o múltiples cuentas en un mismo dispositivo |
| `settlement` | Irregularidades en el cierre de una mano o liquidación de saldos |
| `discrepancy` | Discrepancias detectadas entre ledger y wallets |
| `collusion` | Patrones estadísticos que sugieren colusión entre jugadores |
| `refund` | Reembolsos automáticos o situaciones que requieren revisión de devoluciones |
| `system` | Errores de infraestructura, timeouts o caídas del game server |

### Severidad

| Nivel | Significado |
|---|---|
| `CRITICAL` | Requiere intervención inmediata |
| `ALERTA` | Situación a revisar en el corto plazo |
| `INFO` | Registro informativo sin acción requerida |

### Qué puede hacer el admin

- Filtrar por categoría y severidad o buscar un identificador de cuenta, partida, sala o aviso.
- En la edición comercial en pruebas, [clasificar el aviso de colusión](README.md#cómo-buscar-un-aviso-del-motor), abrir una investigación vinculada y consultar los resultados por señal de los últimos 30 días.
- Consultar los movimientos de las cuentas vinculadas y volver a los avisos resueltos. La revisión preserva los saldos y el acceso del jugador.

---

## 17. Reglamento

**Ruta:** `/admin/rules`

### Objetivo

Editor de contenido para el reglamento público del local, que los jugadores pueden consultar desde `/rules`.

### Qué puede hacer el admin

- **Leer el reglamento actual** almacenado en la tabla `site_settings` con clave `rulebook`.
- **Editar el contenido** con títulos, subtítulos, negritas y listas. El anexo se muestra aparte de las reglas oficiales.
- **Guardar cambios,** que se persisten en `site_settings` con registro del admin que realizó el cambio (`updated_by`) y fecha de actualización.

### Trazabilidad

Cada actualización del reglamento genera una entrada en el log de auditoría con:
- El ID del admin que hizo el cambio.
- Un snapshot de los primeros 500 caracteres del contenido anterior (`before_state`) y del nuevo (`after_state`).
- La longitud total del nuevo contenido.

### Qué no puede hacer el admin

- No existe versioning automático del reglamento; si se sobreescribe por error, la única fuente de historial parcial es el log de auditoría.
- No puede redirigir el reglamento a una URL externa; el contenido siempre se almacena en la base de datos.

---

## 18. Repeticiones (Replays)

**Ruta:** `/admin/replays`

### Objetivo

Acceso administrativo al archivo histórico de partidas jugadas. Permite revisar el desarrollo de cualquier mano para validar integridad, investigar disputas o generar material de evidencia.

### Qué puede hacer el admin

- **Listar todas las partidas** con fecha, jugadores involucrados y rake generado.
- **Ver resúmenes estadísticos:** juegos terminados con replay, rake completado asociado y participantes observados. La tabla conserva una muestra visible de las últimas 100 filas.
- **Acceder a un replay individual** directamente desde el listado para reproducirlo visualmente.
- **Acceder a un replay individual** para reconstruir la mano y usarlo como evidencia operativa.

### Cuándo están disponibles

Los replays solo son accesibles después de que la partida concluye. El sistema almacena el estado final de la mano en `game_replays` con `status = 'finished'`.

> [!NOTE]
> Esta es la única forma en que el admin puede revisar el desarrollo de una partida. La restricción de ceguera administrativa aplica **durante** el juego; una vez finalizado, el replay completo está disponible.

### Qué no puede hacer el admin

- No puede acceder a replays de partidas en curso.
- No puede editar, eliminar ni manipular los datos del replay; los archivos son generados y sellados por el Game Server.

---

## 19. Supervisión en Vivo

**Ruta:** `/admin/spectate/[roomId]`

### Objetivo

Supervisar la presencia y la voz sin recibir cartas, turnos ni jugadas de la mano activa.

### Qué puede hacer el admin

- Consultar el estado general de la mesa y quién está conectado o en reconexión.
- Escuchar, silenciar y reactivar la voz cuando LiveKit esté disponible.
- Solicitar la retirada de un jugador conforme a E-010. Las sanciones de cuenta se gestionan desde `/admin/users`.

### Token de supervisión

El acceso a la sala genera un token de supervisión mediante `generateSupervisionToken`. Este token distingue al observador admin del resto de participantes de la sala.

---

## 20. Resumen de Facultades y Límites

### Tabla rápida de referencia

| Facultad | Puede | No puede |
|---|---|---|
| **Autenticación** | Email + contraseña + TOTP | SMS OTP, OAuth para panel admin |
| **Usuarios** | Ver, buscar, banear, ajustar saldo | Ver contraseñas, modificar email/teléfono |
| **Ledger** | Ver todo, filtrar, exportar por usuario | Editar, eliminar o insertar directamente |
| **Mesas** | Crear, pausar, expulsar jugadores | Ver cartas o acciones activas |
| **Depósitos** | Aprobar o rechazar con motivo | Editar montos, revertir aprobaciones |
| **Retiros** | Aprobar o rechazar | Ejecutar transferencias bancarias externas |
| **Rake** | Ver estadísticas y detalle paginado | Cambiar porcentaje (fijado en game server) |
| **Búsqueda** | UUID, seed, username en todas las entidades | | 
| **Investigaciones** | Crear manualmente o desde búsqueda; iniciar, resolver, compensar o desestimar | Eliminar, alterar evidencia, vincular partidas activas o reabrir casos |
| **Auditoría** | Ver y filtrar el log completo | Editar o eliminar entradas |
| **Broadcast** | Enviar a todos los jugadores | Envío selectivo, envío programado |
| **Soporte** | Ver, responder, cerrar tickets | Iniciar conversación sin ticket del jugador |
| **Alertas** | Ver, atender, resolver solicitudes en vivo | |
| **Server Log** | Ver y filtrar alertas del sistema | |
| **Reglamento** | Editar y guardar el Markdown | Versioning automático de cambios |
| **Replays** | Ver historial completo post-partida | Ver replays de partidas en curso |
| **Supervisión** | Ver asistentes, moderar la voz y retirar jugadores | Ver cartas o acciones de la mano en curso |
| **Renderizado** | Ejecución con autorización del servidor | Acceso sin token válido |

### Reglas de negocio críticas que el admin debe respetar

1. **Inmutabilidad financiera:** No existe mecanismo de corrección directa sobre el ledger. Si se aprobó un depósito por error, la corrección requiere un `refund` o `adjustment` mediante una nueva entrada; la aprobación original no se revierte.
2. **Proceso atómico:** Toda modificación de saldo pasa obligatoriamente por `process_ledger_entry`. No hay camino alternativo disponible desde la UI.
3. **Ceguera administrativa:** Es una restricción de integridad, no un defecto. Asegura que el admin no pueda beneficiarse de conocer las cartas de una partida activa para interferir en su resultado.
4. **Audit trail universal:** No existe acción administrativa significativa que no genere entrada en `admin_audit_log`. Si una acción no aparece en el log, no fue ejecutada por el flujo estándar del sistema.
5. **Un admin no puede elevarse a sí mismo:** El rol admin solo puede asignarse fuera del flujo de la aplicación (directamente en base de datos o mediante script autorizado). La UI no expone ningún mecanismo de gestión de roles.

---

*Ver también:*
- [ADMIN_SECURITY.md](ADMIN_SECURITY.md) — Autenticación, RLS, políticas y mecanismos de seguridad en detalle.
- [ADMIN_TECHNICAL.md](ADMIN_TECHNICAL.md) — Server actions, RPCs, tipos y trazabilidad técnica.
- [ROUTES.md](../product/ROUTES.md) — Mapa completo de rutas del sistema.
