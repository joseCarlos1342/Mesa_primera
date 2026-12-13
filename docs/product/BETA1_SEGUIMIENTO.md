# Plan de seguimiento — Beta 1 (saldo demo)

> **Fecha de la auditoría:** 2026-12-13
> **Rama:** `main` · **HEAD auditado:** `dc5a548` · **Motor:** `v4.3.0`
> **Modalidad inicial:** auditoría de solo lectura. Los hallazgos históricos se conservan abajo.
> **Estado:** implementación local del bloque de seguridad. Sin despliegues ni cambios remotos.

### Registro de avances · 2026-12-13

Rama `fix/beta-privacidad-perfiles`, base `674c301`. Los checks de código indican validación local, no aprobación para producción.

| ID | Estado local | Causa y corrección | Producción |
|---|---|---|---|
| SEG-01 | ✅ | La política de búsqueda permitía leer filas completas. `social-actions.ts` y `AddFriendModal.tsx` usan búsqueda por apodo y amistades propias mediante RPC. Lectura privada de terceros solo para admin AAL2. | ⏳ |
| SEG-02 | ✅ | Se reprodujo escritura directa de `is_banned`. Edición limitada a apodo, nombre y avatar. `auth-actions.ts`, `auth-actions-helpers.ts`, perfil y `admin-users.ts` usan RPC para Auth, dispositivo y sanciones. Fallo de rotación solicita cierre local; bloqueo y auditoría comparten transacción. | ⏳ |
| SEG-03 | ✅ | `admin-guard.ts` exige admin y AAL2 en `admin-supervision.ts` y `admin-broadcast.ts` (envío e historial). RLS de difusiones endurecida. Se reprodujo la edición del contenido recibido; ahora solo se puede actualizar su estado de lectura. | ⏳ |
| SEG-04 | ✅ | El ensayo reprodujo un ajuste sin MFA. `support.ts` y `resolve_support_issue_adjustment` exigen admin y AAL2. La transacción original queda detrás de la RPC protegida, sin ejecución directa para clientes. | ⏳ |
| SEG-05 | ✅ | La prueba con Auth simulado reprodujo la aceptación de un admin. `SupabaseService.validateRecoveryIdentity` exige ahora identidad coincidente y rol `player` para asientos ordinarios y recuperados. Prueba en `SupabaseRecovery.test.ts`. | ⏳ |
| SEG-07 | ✅ | El ensayo reprodujo lectura sin filtros al simular un `GRANT SELECT`. Se retiraron tres políticas y los privilegios directos de clientes en `game_replays`, incluido `TRUNCATE`. El historial se consulta por RPC. | ⏳ |

**Evidencia:** `supabase/migrations/20261213000000_profile_privacy.sql` y prueba homónima en `supabase/tests/`, registrada en `rehearse.py`. Ensayo desde esquema local `20261204000000` con Auth simulado y restauración `pg_dump`/`pg_restore` satisfactorios. Web: 2.657 pruebas, 253 suites; lint sin errores, dos avisos previos. TypeScript web y motor sin errores.

**SEG-03/04:** `supabase/migrations/20261213184434_admin_aal2_guards.sql` y prueba homónima en `supabase/tests/`. Ensayo y restauración locales correctos. Se probaron admin sin AAL, AAL1 y AAL2, jugador AAL2, saldo insuficiente y dos ajustes concurrentes con un único asiento. El segundo ajuste se rechaza, no devuelve el recibo original. Web tras estos cambios: 2.663 pruebas aprobadas, TypeScript sin errores y los mismos dos avisos de lint. Falta verificar con Auth y PostgREST reales. No se considera resuelta la persistencia del leído ni la entrega push.

**SEG-07:** `supabase/migrations/20261213185901_replay_rpc_only.sql` y prueba homónima en `supabase/tests/`, registrada en `rehearse.py`. Ensayo y restauración correctos. Verificados: denegación directa `42501`, protección ante un permiso de lectura accidental, historial del participante sin campos privados, exclusión de terceros y partidas activas, acceso administrativo al detalle terminado y permiso de inserción del motor. Web: 161 pruebas de replays aprobadas. Pendiente adicional: las RPC administrativas de replays del esquema local comprueban rol y partida terminada, pero no exigen AAL2 explícito; revisar por separado.

**Motor:** `pnpm --filter game-server test` terminó sin fallos: 1.777 pruebas aprobadas y 1.873 omitidas (49 archivos aprobados, uno omitido). Las omitidas no cuentan como verificadas.

**Pendiente:** contrastar con esquema remoto vigente, verificar OTP, PIN, cambio de teléfono, passkeys y MFA con Auth real y probar acceso a mesa con ambas identidades. Coordinar migración y web: el cliente antiguo intenta escribir columnas que la migración restringe. La economía demo sigue pendiente de decisiones de producto.

## 1. Veredicto ejecutivo

### NO-GO para Beta 1 abierta hoy

El motor y las reglas de juego están suficientemente maduros para empezar una beta con jugadores reales, pero el producto que lo rodea no está listo para abrir el registro público.

La campaña QA 41/41 resuelve el principal riesgo de reglas del juego. Los bloqueadores actuales están en registro, economía demo, privacidad de datos y experiencia de acceso.

Hoy un tester podría:

1. Registrarse y quedarse sin poder completar la verificación SMS.
2. Completar el registro, recibir saldo cero y no poder entrar a ninguna mesa común.
3. Encontrar instrucciones para depositar dinero real mediante Nequi.
4. Entrar a una sala y quedar bloqueado por permisos de micrófono o notificaciones.
5. Reportar un problema por canales distintos y sin contexto técnico suficiente.
6. Tener sus datos personales potencialmente accesibles para otros jugadores autenticados, según las políticas identificadas en el esquema local.

Este último punto merece atención inmediata incluso fuera de la beta.

### Estado por área

| Área | Estado | Diagnóstico |
|---|---|---|
| Motor y reglas de juego | Preparado | Campaña QA cerrada |
| Landing pública | Parcial | Funcional, pero comunica operaciones con dinero real |
| Registro y autenticación | Bloqueador | Dependencia SMS, inconsistencias de perfil y métodos alternativos |
| Economía demo | Bloqueador | No existe un circuito demo separado |
| Integridad del ledger | Base sólida | Infraestructura reutilizable para saldo demo |
| Experiencia móvil | Bloqueador | Instalación y permisos obligatorios |
| Lobby y mesa | Parcial | Funcionales, con problemas de acceso y recuperación |
| Feedback y soporte | Parcial | Existe infraestructura, falta un flujo específico de beta |
| Seguridad y privacidad | Bloqueador | RLS de perfiles, soporte y controles AAL2 |
| Infraestructura | Parcial | Adecuada para empezar de forma limitada; capacidad real sin certificar |
| Observabilidad y contingencia | Parcial | Faltan alertas independientes y procedimiento efectivo ante caída |

**Recomendación:** preparar una Beta 1 exclusivamente demo, con registro progresivo, voz opcional y un límite inicial de concurrencia. No hace falta terminar todas las funcionalidades previstas para dinero real antes de comenzar.

---

## 2. Alcance y evidencia

### Estado del repositorio verificado

```text
dc5a548 docs(infra): actualizar estado real del VPS compartido y hardening SSH
16b7b95 fix(game): restaurar grants de integridad y fallar cerrado en cron
1189726 test(e2e): ajustar selectores de showdown y asiento en Lote 14 y Lote 16
fca3637 fix(game): armar reloj de respaldo en PIQUE_REVEAL y consolidar v4.3.0
bf41ab2 test(e2e): añadir suite multicliente de Etapa 3 para mesas de 2 a 7
```

`git status -s` muestra cambios locales preparados y sin preparar relacionados principalmente con vídeos promocionales, subtítulos, `PromoSection.tsx` y material audiovisual. Se tuvieron en cuenta al revisar la landing, sin atribuir automáticamente esos cambios al despliegue publicado.

### Límites de la evidencia

- No se modificaron archivos.
- No se ejecutaron migraciones, pruebas con escritura ni operaciones sobre servicios remotos.
- No se consultaron secretos ni archivos `.env` reales.
- No se repitió la campaña QA del motor.
- Se revisaron código, migraciones, documentación y el esquema local disponible en `supabase/rehearsal/schema.sql`.
- Ese esquema corresponde a `20261204000000` (`supabase/rehearsal/remote-version:1`); se contrastó con las migraciones posteriores relevantes.
- La disponibilidad efectiva de proveedores, las políticas desplegadas y el comportamiento en dispositivos físicos requieren validación posterior.

Distingo entre **defecto confirmado en código**, **riesgo identificado en el esquema local** y **configuración operativa pendiente de comprobar**.

### Convenciones de rutas

| Prefijo | Directorio |
|---|---|
| `W/` | `apps/web/src/` |
| `A/` | `apps/web/src/app/(auth)/` |
| `P/` | `apps/web/src/app/(player)/` |
| `G/` | `apps/game-server/src/` |
| `M/` | `supabase/migrations/` |
| `DB` | `supabase/rehearsal/schema.sql` |

---

## 3. Matriz de hallazgos

**P0:** bloquea la apertura pública. **P1:** muy recomendable antes de abrir o durante un piloto limitado. **P2:** puede resolverse después.

### 3.1. Landing, registro y autenticación

| ID | Severidad | Área | Evidencia exacta | Impacto en un tester real | Qué falta hacer |
|---|---|---|---|---|---|
| AUTH-01 | **P0** | Apertura pública | `W/utils/supabase/middleware.ts:68-104`; `W/components/landing/sections/DeckBoard.tsx:169-183`; `docs/deployment/README.md:91` | La documentación habla de registro controlado, pero el código permite llegar al registro; no hay interruptor explícito de apertura de beta. | Definir y comprobar un control efectivo de registro abierto/cerrado/limitado, aplicado en servidor. |
| AUTH-02 | **P0** | Alta incompleta | `A/auth-actions.ts:273-284,507-522`; `DB:2885-2906`; `W/utils/supabase/middleware.ts:215-229` | El registro envía nombre y avatar como metadata, pero el trigger local solo inicializa usuario y rol. Tras el OTP se actualiza el teléfono. Puede volver a exigir completar el perfil. | Garantizar que el alta persiste todos los campos requeridos antes de continuar. Probar un usuario completamente nuevo. |
| AUTH-03 | **P0** | Dependencia SMS | `A/auth-actions.ts:273-303,379-400,920-946,1082-1096` | Si falla el proveedor SMS, quedan afectados registro, dispositivo nuevo, recuperación y registro inicial con Google. | Validar proveedor real o habilitar un método alternativo completo que no dependa de SMS. |
| AUTH-04 | **P0** | Turnstile y abuso | `W/lib/security/turnstile.ts:6-10,19-35`; `W/utils/redis.ts:95-116` | Sin secreto, Turnstile acepta la solicitud. Si Redis falla, las cuotas pasan a memoria local de cada proceso: riesgo de registros automatizados y costes SMS. | Exigir Turnstile en producción y límites distribuidos para operaciones costosas. |
| AUTH-05 | **P1** | Reenvío OTP | `A/register/player/verify/page.tsx:44-51`; `A/login/player/verify/page.tsx:43-50` | El botón «Reintentar envío» no ejecuta ninguna acción. | Reenvío funcional con temporizador, límites, mensajes y opción de corregir el teléfono. |
| AUTH-06 | **P1** | Google OAuth | `A/auth-actions.ts:1016-1028`; `A/register/player/complete/page.tsx:78-161`; `W/app/api/auth/callback/route.ts:69-86` | Un teléfono existente puede dejar al usuario atrapado. El callback tampoco aplica la comprobación de dispositivo que promete su comentario. | Resolver vinculación, permitir cerrar sesión y unificar políticas de acceso. |
| AUTH-07 | **P0 si se habilita** | Passkeys | `A/passkey-actions.ts:314-335,342-362` | El acceso biométrico reemplaza el correo de Auth por uno interno, incluso cuando podría existir un correo real asociado. | Preservar identidades existentes o retirar temporalmente este método de Beta 1. |
| AUTH-08 | **P1** | PIN y perfil | `A/auth-actions.ts:857-887`; `W/utils/supabase/middleware.ts:225-229` | El PIN puede quedar guardado mientras `has_pin` sigue siendo falso; el usuario podría volver repetidamente al formulario. | Confirmar ambas operaciones, manejar fallos parciales y permitir reintentos seguros. |
| AUTH-09 | **P1** | Sanciones y sesión | `A/auth-actions.ts:369-375,525-532`; `A/passkey-actions.ts:354-362`; `W/app/api/auth/callback/route.ts:61-86` | Los distintos métodos de acceso no aplican de forma uniforme las comprobaciones de elegibilidad. | Centralizar la comprobación de sanciones, sesión y dispositivo. |
| AUTH-10 | **P1** | Privacidad | `A/auth-actions.ts:287,303,338,389,400,946` | El teléfono aparece en parámetros de navegación y algunos logs de errores. | Reducir datos personales en URLs y logs; usar referencias temporales opacas. |
| AUTH-11 | **P1** | Consentimiento | `A/register/player/page.tsx:83-159`; `W/app/(legal)/terms/page.tsx:54` | Los términos exigen mayoría de edad, pero el formulario revisado no solicita confirmación explícita de edad ni aceptación de condiciones de beta. | Incorporar aceptación clara y política de participación. |

#### Rutas abiertas hoy (estático)

El punto de entrada efectivo es `apps/web/src/proxy.ts:11-39`, que delega en `utils/supabase/middleware.ts`.

| Ruta | Comportamiento |
|---|---|
| `/`, `/primera-riverada-los-4-ases` | Públicas (jugador autenticado redirige a dashboard) |
| `/privacy`, `/terms`, `/rules`, `/security-policy` | Públicas |
| `/register/player`, `/register/player/verify` | Públicas / flujo auth |
| `/register/player/pin`, `/register/player/biometric`, `/register/player/complete` | Flujo auth con sesión |
| `/login/player`, `/login/player/verify`, `/login/player/device-verify` | Flujo auth |
| `/recovery`, `/recovery/verify`, `/recovery/pin` | Flujo de recuperación |
| `/login/admin`, `/register/admin` | Públicas (alta admin protegida por token de invitación) |
| `/api/auth/callback`, `/api/auth/confirm` | Excepciones públicas explícitas |
| `/dashboard`, `/lobby`, `/play/[id]`, `/wallet`, `/profile`, `/replays` | Requieren autenticación |
| `/admin/*` | Rol admin + MFA |

Evidencia: `W/utils/supabase/middleware.ts:68-104,155-229,239-269`; `A/auth-actions.ts:612-644`.

No asumir que el registro está cerrado solo porque la documentación lo llame «controlado»: puede existir una restricción externa o de Supabase Auth, pero no está acreditada en el código revisado.

#### ¿Se llega al lobby en menos de 2 minutos?

Recorrido previsto: landing → registro (nombre, apodo, teléfono, avatar) → Turnstile → SMS → verificación → PIN → oferta de biometría → dashboard → «Jugar ahora» → lobby. Google tampoco elimina hoy la necesidad de teléfono y SMS.

No hay evidencia suficiente para garantizar los dos minutos. Criterio de aceptación propuesto:

- Mediana registro→lobby < 90 s.
- ≥ 90 % de registros válidos < 120 s.
- Ningún formulario sin salida o reintento funcional.
- Medición independiente del tiempo hasta la primera mesa.

### 3.2. Economía demo, depósitos, retiros y limpieza

| ID | Severidad | Área | Evidencia exacta | Impacto en un tester real | Qué falta hacer |
|---|---|---|---|---|---|
| ECO-01 | **P0** | Saldo inicial | `DB:2898-2900,6380-6383`; `W/app/actions/bonus.ts:20-30,45-63` | Una cuenta nueva comienza con saldo cero. El sistema de bonos exige actividad previa. | Acreditación automática e idempotente de saldo demo. |
| ECO-02 | **P0** | Separación económica | `G/services/SupabaseService.ts:248-262`; `M/20260915000000_idempotent_pot_settlement.sql:9-22,116-135` | El motor utiliza la billetera y el ledger generales; no distingue dinero demo de dinero retirable. | Aislar completamente la economía demo mediante entorno separado o dominio económico explícito. |
| ECO-03 | **P0** | Depósitos | `W/app/actions/wallet.ts:151-184`; `W/components/dashboard/PlayerDashboard.tsx:55-59,128`; `W/app/play/[id]/page.tsx:804-808` | El tester puede interpretar que debe realizar una transferencia real para jugar. | Desactivar solicitudes, comprobantes, instrucciones de pago y aprobaciones. |
| ECO-04 | **P0** | Retiros | `W/app/actions/withdrawals.ts:6-37`; `P/wallet/withdraw/page.tsx:55-68`; `M/20261111010000_wallet_realtime_and_table_seats.sql:93-155` | Puede introducir datos bancarios y solicitar retirar saldo ficticio. UI y acción discrepan en el mínimo. | Bloquear retiros en UI, acciones y base de datos. |
| ECO-05 | **P0** | Mensajes comerciales | `W/components/landing/sections/PromoSection.tsx:30`; `W/components/landing/tutorialCatalog.ts:93-94`; `apps/web/public/promo/mesa-promo.es.vtt:62-66`; `W/app/(legal)/terms/page.tsx:126-130` | La landing y promociones prometen recargas y retiros reales. | Adaptar textos, vídeos, subtítulos, tutoriales y condiciones al modo demo. |
| ECO-06 | **P0** | Datos históricos | `docs/deployment/README.md:97`; `M/20261204000000_ledger_append_only_trigger.sql:21-31` | Existe un descuadre histórico documentado de −1.000.000 centavos. Puede contaminar métricas y alertas. | Establecer una base demo limpia y reconciliada sin alterar el histórico del ledger. |
| ECO-07 | **P1** | Mínimos de entrada | `G/rooms/core/ConnectionManager.ts:357-362`; `W/components/game/Lobby.tsx:296-307,323-329` | Un saldo demasiado bajo deja al jugador fuera de las mesas comunes. | Configurar saldo y recarga compatibles con las mesas disponibles. |
| ECO-08 | **P1** | Transferencias P2P | `M/20261205000000_safe_player_transfers.sql:16-28,108-110,159-168`; `W/app/play/[id]/page.tsx:809-814` | Aunque está apagada por defecto, quedan accesos y componentes en el producto. | Mantenerla desactivada y ocultar las entradas de billetera y mesa. |
| ECO-09 | **P1** | Ajustes administrativos | `W/app/actions/admin-users.ts:95`; `M/20260919010000_strix_security_hardening.sql:106-133` | Repartir saldo inicial mediante ajustes manuales puede duplicar acreditaciones ante reintentos. | Usar una operación propia de beta con referencia única. |
| ECO-10 | **P2** | Bonos mensuales | `M/20260412200000_bonus_system.sql:26-48`; `M/20260528003000_fix_bonus_claim_alert_schema.sql:27-100`; `P/stats/_components/stats-dashboard.tsx:131` | Puede confundir recompensas de prueba con premios económicos reales. | Ocultar o adaptar el sistema de bonos al modo demo. |

#### Mínimos reales identificados

| Concepto | Centavos | Equivalente actual |
|---|---:|---:|
| Entrada común | 5.000.000 | $50.000 COP |
| Pique común | 500.000 | $5.000 COP |
| Depósito mínimo | 1.000.000 | $10.000 COP |
| Retiro mínimo mostrado | 1.000.000 | $10.000 COP |
| Retiro mínimo aceptado por la acción | 100.000 | $1.000 COP |

En mesas personalizadas la configuración puede variar. La primera partida exige tres jugadores; las siguientes permiten dos (`G/rooms/MesaRoom.ts:1140-1141`).

#### Qué hace realmente `bonus.ts`

No entrega saldo inicial. Consulta y reclama niveles de recompensa mensual asociados al rake generado:

| Nivel | Rake mensual inicial | Bonificación |
|---|---:|---:|
| Bronce | $50.000 | $5.000 |
| Plata | $100.000 | $10.000 |
| Oro | $200.000 | $20.000 |

Valores configurables. Ni el nivel más alto cubre el mínimo de entrada común. No reutilizarlo como bono de bienvenida.

#### Arquitectura recomendada para el saldo demo

| Alternativa | Aislamiento | Complejidad | Recomendación |
|---|---|---|---|
| Proyecto Supabase exclusivo para beta | Muy alto | Media | **Preferida** |
| Separar billeteras y ledger por dominio demo/real en la misma BD | Alto si es integral | Alta | Si se necesita convivencia |
| Usar la billetera actual y ocultar retiros | Insuficiente | Baja | Descartar |

Un entorno separado permite reutilizar el motor y las RPC financieras sin cambios extensos en apuestas, premios, pique o liquidaciones. Cambiar de proyecto Supabase exige adaptar la CSP: en producción el origen está fijado en `W/lib/security/csp.ts:6,32-38`.

#### Propuesta económica inicial

| Parámetro | Recomendación |
|---|---|
| Saldo inicial | 500.000 fichas demo |
| Equivalencia interna actual | 50.000.000 centavos |
| Entrada común | 50.000 fichas |
| Pique | 5.000 fichas |
| Recarga gratuita | 250.000 fichas si el saldo es inferior al mínimo |
| Frecuencia | Una cada 24 horas |
| Transferencias | Desactivadas |
| Depósitos y retiros | Desactivados |
| Conversión a dinero real | Nunca |
| Rake | Mantener para evaluar la economía, expresado en fichas demo |

Son propuestas, no configuración existente. La acreditación debe cumplir: usuario autenticado, importe decidido por servidor, referencia única por campaña y usuario, nueva referencia por periodo de recarga, RPC atómica y ledger de solo inserción, reintentos sin doble acreditación, sin modificar `wallets.balance_cents` directamente y fail-closed.

#### Superficies que requieren adaptación

| Superficie | Tratamiento Beta 1 |
|---|---|
| Landing y campaña SEO | Publicitar fichas gratuitas sin valor monetario |
| Vídeos promocionales | Retirar temporalmente segmentos de Nequi y retiros |
| Dashboard | Mostrar saldo demo y recarga gratuita |
| Billetera | Convertir en «Mis fichas» |
| `/wallet/deposit`, `/wallet/withdraw` | Deshabilitar |
| `/wallet/history` | Mantener con movimientos demo |
| Lobby | Sustituir mensajes de depósito por recarga demo |
| Mesa sin saldo | Eliminar espera por comprobante; ofrecer recarga demo según reglas |
| Transferencias | Ocultar y bloquear |
| Estadísticas y bonos | Identificar su carácter ficticio |
| Panel admin | Desactivar aprobaciones financieras reales |
| Soporte | Retirar categorías de depósitos y retiros si no aplican |
| Términos y privacidad | Adaptar a participación beta y tratamiento real de datos |

Texto mínimo recomendado: «Beta gratuita. Todas las fichas son de prueba, no tienen valor monetario y no se pueden retirar ni convertir en dinero. El saldo y las estadísticas podrán reiniciarse al finalizar la beta.»

#### Limpieza de la base

El descuadre histórico de −1.000.000 centavos equivale a −$10.000 COP (documentado; no se comprobó su valor actual en producción). La limpieza previa debería contemplar:

1. Respaldo y restauración comprobada del estado anterior.
2. Inventario de usuarios, billeteras, movimientos, partidas, replays, solicitudes y tickets de prueba.
3. Identificación de la causa del descuadre.
4. Creación de una base de beta limpia o conciliación contable del entorno existente.
5. Conservación del histórico original.
6. Verificación de igualdad entre saldos derivados y ledger.
7. Confirmación de que no quedan solicitudes financieras o incidentes pendientes heredados.

No usar `DELETE`, `TRUNCATE` ni modificaciones directas de saldos para cuadrar la bóveda: el trigger de inmutabilidad de diciembre protege precisamente frente a esas operaciones.

### 3.3. Experiencia del jugador (móvil y escritorio)

| ID | Severidad | Área | Evidencia exacta | Impacto en un tester real | Qué falta hacer |
|---|---|---|---|---|---|
| UX-01 | **P0** | iPhone/iPad | `W/lib/browser-requirements.ts:131-142,215-226` | Safari en iOS exige instalar la PWA para superar la puerta de requisitos. | Permitir jugar desde Safari sin exigir instalación para funciones opcionales. |
| UX-02 | **P0** | Micrófono y notificaciones | `W/lib/browser-requirements.ts:152-182,194-225,250-252` | Rechazar cualquiera de estos permisos puede impedir jugar, aunque solo se quiera probar las cartas. | Hacer opcionales voz, micrófono, push y notificaciones. |
| UX-03 | **P0** | Reserva de asiento | `W/components/game/Lobby.tsx:239-260`; `W/app/play/[id]/page.tsx:631-654,682-694` | Se crea o recupera la conexión antes de mostrar la puerta: el jugador puede ocupar asiento sin poder interactuar. | Comprobar requisitos indispensables antes de reservar asiento. |
| UX-04 | **P1** | LiveKit | `W/components/VoiceChat.tsx:51-89`; `W/app/api/livekit/route.ts:53-94,112-138` | Si falla el token, «Conectando la voz…» queda indefinidamente. | Estado explícito de fallo, timeout, reintento y posibilidad de continuar sin voz. |
| UX-05 | **P1** | Orientación | `W/app/play/[id]/page.tsx:145-173,697-711` | En vertical la mesa queda cubierta, incluso durante una mano; con rotación bloqueada se pierden controles. | Permitir salida, instrucciones y comprobar orientación antes de empezar. |
| UX-06 | **P1** | Reconexión móvil | `W/app/play/[id]/page.tsx:284-301,420-426`; `G/rooms/core/ConnectionManager.ts:526` | Un fallo transitorio elimina el token y un cierre inesperado provoca recarga; se pueden desaprovechar los 60 s de gracia. | Reintentar dentro de la ventana, conservar el token ante fallos transitorios y distinguir expiración de pérdida de red. |
| UX-07 | **P1** | Recuperación vencida | `W/app/play/[id]/page.tsx:308-311,392-396,795-802`; `W/components/game/ReconnectOverlay.tsx:6-20` | El jugador puede quedar en una superposición de revisión manual sin salida útil. | Añadir vuelta al lobby, referencia de incidente y consulta de estado. |
| UX-08 | **P1** | Dashboard y saldo | `W/components/dashboard/PlayerDashboard.tsx:29-43,114-125`; `W/components/game/Lobby.tsx:148-157,201-203` | Un error de consulta puede presentarse como saldo cero o insuficiente. | Distinguir saldo cero, carga y fallo de consulta. |
| UX-09 | **P1** | Lobby | `P/lobby/page.tsx:9-17`; `W/components/game/Lobby.tsx:323-329` | Si falla la configuración aparecen dos mesas predeterminadas. | Diferenciar error, mantenimiento y ausencia legítima de mesas. |
| UX-10 | **P1** | Historial y replays | `W/app/actions/wallet.ts:96-129`; `W/app/actions/replays.ts:123-164`; `P/replays/page.tsx:34-37` | Una consulta fallida puede mostrarse como historial vacío. | Mostrar error recuperable y conservar los estados vacíos legítimos. |
| UX-11 | **P1** | Perfil | `P/profile/page.tsx:49-78,109-136,160-175` | Puede quedar cargando o guardar parcialmente cambios de identidad y teléfono. | Manejo de errores y sincronización segura con Auth. |
| UX-12 | **P1** | OneSignal | `W/hooks/useRequirementCheck.ts:64-85`; `W/components/OneSignalPushOptIn.tsx:79-90,112-127` | El permiso de notificaciones puede existir sin una suscripción push funcional. | Separar permiso del navegador y estado real de suscripción. |
| UX-13 | **P2** | Dispositivos modestos | `W/lib/browser-requirements.ts:89-101,238-245` | Se excluyen dispositivos por capacidad declarada aunque podrían ejecutar una versión ligera. | Validar umbrales en móviles reales y estudiar un modo de rendimiento reducido. |

#### `RequirementsGate`: requisitos actuales frente a recomendados

| Requisito | Actual | Recomendado Beta 1 |
|---|---|---|
| HTTPS | Obligatorio | Obligatorio |
| WebSocket | Obligatorio | Obligatorio |
| Almacenamiento de sesión | Obligatorio | Obligatorio |
| Navegador compatible | Obligatorio | Obligatorio |
| PWA instalada en iOS | Obligatorio | Opcional |
| WebRTC | Obligatorio | Opcional |
| Micrófono | Obligatorio | Opcional |
| Audio | Obligatorio | Opcional |
| Notificaciones | Obligatorio | Opcional |
| Push | Obligatorio | Opcional |
| Capacidad del dispositivo | Bloqueante | Advertencia salvo incompatibilidad demostrada |

#### Escenarios previstos según el código

| Escenario | Resultado actualmente previsto |
|---|---|
| iPhone con Safari normal | Bloqueo por instalación y requisitos push |
| Android Chrome, micrófono rechazado | Bloqueo |
| Escritorio sin soporte de micrófono | Bloqueo |
| Usuario que rechaza notificaciones | Bloqueo |
| Navegador interno de Instagram/Facebook | Bloqueo con indicaciones |
| LiveKit caído | Voz en conexión indefinida |
| OneSignal mal configurado | Posibles avisos ausentes sin diagnóstico suficiente |
| Rotación del móvil bloqueada | Superposición que oculta la mesa |
| Cambio Wi-Fi → datos móviles | Riesgo de reconexión incompleta o recarga |
| Caída completa del motor | Revisión manual según E-008 |

Son inferencias verificables del flujo de código, no pruebas sobre teléfonos físicos.

Entrada ideal: crear cuenta → recibir fichas demo → jugar ahora → elegir mesa → comprobar conexión → entrar → activar voz o avisos opcionalmente.

### 3.4. Reporte de bugs, feedback y soporte

#### Lo que ya existe

| Canal | Entrada | Destino |
|---|---|---|
| Chat de soporte | `W/components/SupportTrigger.tsx:15-18`; `W/components/SupportChat.tsx:154-182` | `/admin/support` |
| Consulta estructurada | `W/components/SupportChat.tsx:47-53,235-259` | `/admin/consultas` |
| Ayuda durante partida | `W/components/game/TableHelpModal.tsx:17-21,73-86` | `/admin/alerts` |
| Alertas automáticas | `G/services/AlertService.ts:48-54,82-91` | `/admin/server-log` |

El layout del jugador incluye el botón y el chat (`P/layout.tsx:43-55,66-71`); la mesa monta su propio modal (`W/app/play/[id]/page.tsx:815-824`).

| ID | Severidad | Área | Evidencia exacta | Impacto | Qué falta hacer |
|---|---|---|---|---|---|
| BUG-01 | **P0 para el objetivo de beta** | Reporte universal | `P/layout.tsx:49,69`; `W/app/play/[id]/page.tsx:815-824`; `W/components/SupportChat.tsx:47-53` | No existe una acción uniforme «Reportar bug» desde dashboard, lobby y mesa. | Añadir un acceso directo compartido y una bandeja administrativa única. |
| BUG-02 | **P0** | RLS de mensajes | `DB:8127,8167,8245,10007,10013`; `M/20260919020000_support_rpc_auth_hardening.sql:78-102` | Las políticas directas identificadas son más permisivas que las RPC. | Restringir escrituras directas y centralizarlas en operaciones autorizadas. |
| BUG-03 | **P1** | Ayuda de mesa | `W/components/game/TableHelpModal.tsx:43-50,79-86`; `M/20260329000001_table_help_requests.sql:9-26,32-39` | Pueden producirse solicitudes duplicadas o sin validación suficiente de pertenencia a la mesa. | Validar pertenencia, estado inicial, longitud y unicidad pendiente en servidor/SQL. |
| BUG-04 | **P1** | Rate limiting | `W/app/actions/support.ts:89-188,317-380`; `G/services/socket.ts:85-167` | Un usuario puede generar numerosas solicitudes y mensajes sin cuota específica identificada. | Límites por usuario, IP, operación y ventana temporal. |
| BUG-05 | **P1** | Atomicidad | `W/app/actions/support.ts:141-166`; `M/20260713012811_issue_ticket_messages.sql:30-38` | Un fallo entre ticket y primer mensaje puede dejar una conversación vacía. | Reutilizar las consultas estructuradas con creación transaccional. |
| BUG-06 | **P1** | Adjuntos y privacidad | `W/components/SupportChat.tsx:127-137,344-352`; `W/app/actions/support.ts:251-268` | Los adjuntos pueden no reconstruirse correctamente; una captura puede revelar cartas privadas. | Deshabilitar adjuntos automáticos de partida y controlar estrictamente los archivos. |
| BUG-07 | **P2** | Feedback | `W/components/SupportChat.tsx:47-53` | No hay categoría clara de sugerencias de producto. | Añadir «Sugerencia» y clasificación de feedback. |

#### ¿Se puede reportar un bug desde cualquier pantalla?

| Pantalla | ¿Canal? | ¿Reporte en 2 clics? |
|---|---|---|
| Landing | No se identificó uno global | No |
| Registro/login | No se identificó uno global | No |
| Dashboard | Sí, soporte | No |
| Lobby | Sí, soporte | No |
| Mesa | Sí, ayuda técnica | No uniforme |
| Requisitos bloqueados | Acceso insuficiente | No |
| Error de conexión | Acceso insuficiente | No |
| Perfil e historial | Sí, soporte | No |

No construir un segundo sistema de tickets: extender el existente.

#### Flujo recomendado Beta 1

Clic 1 «Reportar bug» → formulario breve con categoría y contexto → clic 2 «Enviar» → referencia al jugador → bandeja `/admin/consultas` con filtro de beta.

Contexto permitido: ID de reporte, ID de usuario derivado de la sesión, fecha UTC, ruta normalizada sin parámetros sensibles, versión web y motor, ID de sala autorizado, ID de partida cuando corresponda, navegador, sistema operativo, orientación, estado general de conectividad, código de error clasificado y descripción voluntaria.

Prohibido: cartas privadas propias o ajenas, capturas automáticas de la mesa, estado serializado de Colyseus, mazo, semillas o checkpoints, DOM completo, tokens, cookies, cabeceras de autenticación, grabaciones de voz, logs arbitrarios, información bancaria o teléfonos innecesarios.

Para reportes de partida en curso, el admin recibe una referencia opaca; el replay solo se habilita al finalizar y con autorización SQL. Cuotas iniciales sugeridas: 3 reportes cada 10 minutos por usuario, deduplicación temporal y límites por IP.

### 3.5. Seguridad, privacidad, RLS y Admin Blindness

#### Hallazgo más importante: lectura indiscriminada de perfiles

> El esquema local contiene una política de lectura de `profiles` que permite a cualquier usuario autenticado seleccionar perfiles de otros usuarios.

- `DB:8209`: política `Users can search other profiles` con `USING (true)`.
- `DB:9989`: permisos generales para `authenticated` sobre `profiles`.
- `DB:6151-6167`: la tabla incluye `full_name`, `phone`, `last_device_id`, `has_pin` y datos de sanciones.
- `DB:8583`: RLS activado.

Tener RLS activado no implica que una tabla esté protegida. La evidencia es del esquema local de referencia; no se confirmó la exposición efectiva en Supabase Cloud y no encontré migración posterior que eliminara expresamente esa política. **P0 hasta demostrar lo contrario.** La búsqueda debería exponer solo una proyección segura de información pública.

| ID | Severidad | Área | Evidencia exacta | Impacto | Qué falta hacer |
|---|---|---|---|---|---|
| SEG-01 | **P0** | Privacidad de perfiles | `DB:6151-6167,8209,9989` | Posible exposición entre jugadores de teléfonos, nombres reales y datos internos. | Restringir lectura directa y ofrecer perfiles públicos con campos permitidos explícitamente. |
| SEG-02 | **P0** | Actualización de perfiles | `DB:8237,9989`; `M/20260413001435_fix_profiles_rls_recursion.sql:24-30` | La política conserva el rol, pero no restringe por sí misma todos los demás campos sensibles. | Limitar columnas editables y proteger estados de seguridad mediante RPC. |
| SEG-03 | **P0** | MFA administrativo | `W/app/actions/admin-supervision.ts:9-20,28-45`; `W/app/actions/admin-broadcast.ts:44-55`; `M/20260416200000_broadcast_insert_policies.sql:7-35` | Algunas acciones administrativas comprueban rol sin exigir AAL2 explícito. | Centralizar la autorización administrativa y exigir AAL2 en operaciones sensibles. |
| SEG-04 | **P0** | Ajustes de soporte | `M/20260713002616_issue_ticket_adjustments.sql:11-28`; `M/20260304000004_fix_function_search_path.sql:18-25` | Una RPC de ajuste financiero comprueba `is_admin()` sin AAL2 explícito. | Deshabilitarla para beta o exigir rol y AAL2 dentro de la RPC. |
| SEG-05 | **P0** | Identidad en mesa | `G/rooms/MesaRoom.ts:719-739`; `G/services/SupabaseService.ts:306-315,1448-1475`; `M/20260923011000_scope_sanction_eligibility_rpcs.sql:15-25` | La conexión ordinaria comprueba identidad y sanciones, pero no se observa exigencia explícita de rol `player` en ese camino. | Garantizar separación de roles también en el motor, independientemente del middleware web. |
| SEG-06 | **P0** | Solicitudes financieras | `DB:8193-8197,9861,10065`; `M/20261118020000_deposit_minimum.sql:7-20` | Las políticas de inserción comprueban titularidad sin establecer por sí solas todas las restricciones de negocio. | Bloquear dichas operaciones en beta también en la base. |
| SEG-07 | **P1** | Replays | `DB:8131,8586,9913`; `M/20260712000000_secure_player_replay_history.sql:4,100-109` | Hay una política amplia heredada, mitigada por la retirada de lectura directa; un cambio futuro de grants podría alterar esa protección. | Eliminar políticas contradictorias y mantener pruebas negativas de acceso. |
| SEG-08 | **P1** | CORS y endpoints | `G/app.config.ts:28-34,76-122`; `docs/deployment/vps_actualizacion_motor.md:491-513` | El backend acepta cualquier origen en la configuración CORS local y no se identifica cuota general en esas rutas. | Definir orígenes autorizados, límites de conexión y protección de endpoints operativos. |
| SEG-09 | **P1** | Configuración de salas | `W/components/game/Lobby.tsx:239-248,296-307`; `G/rooms/MesaRoom.ts:332-355` | La creación recibe parámetros del cliente; no se aprecia validación completa en `onCreate`. | Resolver la configuración desde una mesa autorizada y validar límites en servidor. |
| SEG-10 | **P1** | Redis distribuido | `W/utils/redis.ts:38-52,95-140`; `W/app/actions/anti-fraud.ts:43-54` | Las cuotas pueden ser inconsistentes entre instancias de Vercel; algunas funciones fallan si Redis no está disponible. | Validar conectividad segura, cuotas distribuidas y comportamiento ante indisponibilidad. |
| SEG-11 | **P1** | Logs | `G/rooms/core/ConnectionManager.ts:169,181,382`; `G/rooms/MesaRoom.ts:1330-1332` | Se registran identificadores de usuario, dispositivo y datos internos. | Minimizar y sanear logs de producción. |
| SEG-12 | **P1** | Dependencias | `apps/web/package.json:42`; `pnpm-lock.yaml:219-220` | Next.js 16.4.2 es anterior a correcciones oficiales de noviembre. | Actualizar a una versión corregida vigente y validar compatibilidad. |
| SEG-13 | **P2** | Source maps | `apps/web/next.config.ts:59-62` | Se distribuyen mapas de código del navegador en producción. | Revisar si deben ser públicos o reservarse para diagnóstico privado. |

#### Controles bien encaminados

| Control | Evidencia | Evaluación |
|---|---|---|
| Middleware admin con MFA | `W/utils/supabase/middleware.ts:164-206` | Falla cerrado ante problemas de AAL |
| Bypass MFA solo en desarrollo local | `W/utils/supabase/middleware.ts:164-168` | Correctamente acotado |
| Separación entre interfaces | `P/layout.tsx:39-73`; `W/utils/supabase/middleware.ts:155-160,208-213` | Sin importaciones cruzadas directas |
| Cartas privadas fuera del schema público | `G/schemas/GameState.ts:22-38` | Correcto |
| Espectadores sin reenvío privado | `G/rooms/commands/RoomLifecycleCommand.ts:61-70` | Correcto |
| Token de supervisión de un solo uso | `G/services/SupabaseService.ts:1423-1440` | Consumo atómico |
| Replay admin solo de partidas finalizadas | `M/20260712000000_secure_player_replay_history.sql:100-109` | Correcto |
| Replay de jugador participante | `M/20261107190000_replay_final_hands_for_participants.sql:18-33` | Correcto |
| Frames privados protegidos | `M/20261105170000_game_replay_frames.sql:21-24` | Correcto |
| Protección de checkpoints | `M/20261119020000_record_recovery_roster_checkpoint.sql:19,88-89` | Grants restringidos |
| Archivos de replay internos | `G/app.config.ts:76-99` | Requieren autorización interna |
| Cabeceras de seguridad | `apps/web/next.config.ts:26-51,81-99` | Base sólida |
| CSP con nonce | `W/proxy.ts:11-39`; `W/lib/security/csp.ts:53-107` | Revisar orígenes al cambiar de entorno |
| LiveKit | `W/app/api/livekit/route.ts:37-94,115-152` | Autenticación, autorización, cuotas y `no-store` |

#### Dictamen sobre Admin Blindness

No encontré entrega confirmada de cartas privadas activas al administrador en el recorrido normal de supervisión. Antes de abrir, exigir pruebas específicas sobre: jugador A intentando leer datos privados del jugador B; admin AAL1 en operaciones sensibles; admin AAL2 intentando consultar cartas o estados activos; admin intentando entrar al flujo ordinario; replay antes y después del cierre; reporte técnico durante una mano; lectura y escritura directa de mensajes y tickets.

Referencia: `docs/admin/ADMIN_SECURITY.md:232-259,275-298`. Contrastar con políticas y permisos efectivos, no solo con la interfaz.

#### Next.js

Versión fijada: 16.4.2. El aviso oficial del 3 de noviembre de 2026 identifica correcciones en 16.4.5 para esa rama: <https://nextjs.org/blog/november-2026-security-release>. Incluye caché compartida, respuestas HTTP, cabeceras de cookies en Edge y optimización de imágenes. No he confirmado que todas las condiciones apliquen a Mesa Primera (no encontré uso activo de `use cache` en las rutas revisadas; el despliegue web declarado es Vercel). También hay advertencias de dependencias antiguas en `pnpm-lock.yaml:4204,4493,4502,4669`. Actualizar a la versión estable corregida vigente y ejecutar una auditoría completa de dependencias de producción.

### 3.6. Infraestructura, capacidad y contingencia

| ID | Severidad | Área | Evidencia exacta | Impacto | Qué falta hacer |
|---|---|---|---|---|---|
| OPS-01 | **P0 operativo** | Redis web y motor | `docs/deployment/README.md:70,83-93`; `W/app/api/livekit/route.ts:64-94`; `A/passkey-actions.ts:41-74`; `G/services/SupabaseService.ts:1423-1440` | El Redis del VPS es privado; no está acreditado cómo Vercel comparte de forma segura las claves requeridas. | Verificar conectividad y coherencia entre ambos entornos sin publicar Redis directamente. |
| OPS-02 | **P0 operativo** | Backups | `docs/deployment/README.md:105,109-114`; `docs/deployment/vps_actualizacion_motor.md:574-600,648-650` | Hay procedimientos documentados, pero no evidencia de restauración integral con Auth, Vault y roles. | Ensayar restauración aislada antes de limpiar datos o admitir usuarios reales. |
| OPS-03 | **P0 operativo** | Caída completa | `G/services/CrashRecoveryService.ts:396,464,534,557-563`; `M/20261108040000_contener_cierre_recovery.sql:32-40` | Una caída puede dejar partidas en revisión manual sin vía operativa de cierre disponible. | Definir contingencia específica de beta y comunicar qué ocurre con las fichas. |
| OPS-04 | **P1** | Capacidad | `infra/vps/mesa-deploy.sh:89-92,171-177`; `docs/deployment/README.md:261-278` | Las pruebas históricas de sockets no certifican mesas reales simultáneas con ledger, sesiones y Redis. | Pruebas de carga representativas y cupos. |
| OPS-05 | **P1** | Servicio vecino | `docs/deployment/vps_actualizacion_motor.md:3-10` | La carga de Mesa Primera puede afectar a `loan-web.service`, y viceversa. | Medir consumo conjunto y reservar margen. |
| OPS-06 | **P1** | Redis y memoria | `docs/deployment/README.md:277`; `docs/deployment/vps_actualizacion_motor.md:413` | Agotar memoria puede afectar presencia, colas, moderación y autenticación auxiliar. | Confirmar límites efectivos, política de memoria y alertas. |
| OPS-07 | **P1** | Healthcheck | `G/app.config.ts:34-71` | Puede responder HTTP 200 con contadores no fiables; la versión del código es `0.18.9`, distinta del identificador del lanzamiento del motor. | Separar disponibilidad, preparación y versión real del despliegue. |
| OPS-08 | **P1** | Integridad | `G/cron/integrityCheck.ts:15-46,48-85`; `G/workers/index.ts:39-80` | El cron detecta discrepancias, pero la reconciliación individual puede omitir consultas fallidas y terminar indicando éxito. | Paginación, conteo de revisiones y estado explícito de conciliación incompleta. |
| OPS-09 | **P1** | Alertas | `G/services/AlertService.ts:31-61,68-102` | Si Supabase falla, también puede fallar el registro en `server_alerts`. | Canal independiente de alerta y monitorización externa. |
| OPS-10 | **P1** | Rollback | `infra/vps/mesa-deploy.sh:29,181-218,228-269` | Un fallo al arrancar el contenedor puede interrumpir el script antes de la reversión prevista. | Ensayar recuperación ante fallo de arranque y de healthcheck. |
| OPS-11 | **P2** | Escalado horizontal | `G/app.config.ts:13-24`; `apps/game-server/package.json:16-17` | La presencia de dependencias Redis no acredita una configuración distribuida completa de Colyseus. | Validar arquitectura multiinstancia cuando la carga lo justifique. |

#### Recursos documentados

| Recurso | Valor |
|---|---:|
| CPU máxima del motor | 2 CPU |
| Memoria máxima del motor | 2 GiB |
| Procesos | 512 |
| Descriptores | 65.536 |
| Redis | 512 MiB documentados |
| Jugadores máximos por sala | 7 |
| Otros servicios | `loan-web.service`, Caddy y sistema operativo |

Son límites configurados, no una certificación de recursos físicos libres o garantizados.

#### Qué demuestran las pruebas de carga existentes

`docs/deployment/README.md:261-278`:

| Carga | Latencia media | RSS |
|---|---:|---:|
| 16.000 conexiones | 71 ms | 379 MB |
| 64.000 conexiones | 233 ms | 841 MB |
| 100.000 intentos, 80.000 abiertas | 246 ms | 966 MB |

Emplearon un servidor WebSocket de referencia, no partidas reales con Colyseus, acciones financieras confirmadas, checkpoints, replays, BullMQ, Redis, autenticación, moderación y carga simultánea del servicio de préstamos. No usar la cifra de 100.000 concurrentes para dimensionar ni anunciar la beta.

#### Cupos iniciales recomendados

Límites prudentes de lanzamiento, no máximos demostrados:

| Etapa | Mesas simultáneas | Jugadores máximos teóricos | Objetivo |
|---|---:|---:|---|
| Piloto previo | 3 | 21 | Validar servicios externos y móviles |
| Apertura inicial | 5 | 35 | Observar comportamiento real |
| Ampliación controlada | 10 | 70 | Validar carga sostenida |
| Siguiente escalón | 20 | 140 | Solo tras mediciones satisfactorias |

Empezar con cinco mesas simultáneas y mensaje de capacidad completa. El límite debe ser efectivo en servidor: cinco tarjetas visibles en el lobby no garantizan el cupo.

#### Indicadores operativos propuestos

| Indicador | Umbral inicial |
|---|---|
| CPU sostenida del motor | < 70 % de su cuota |
| RAM sostenida del motor | < 75 % de su límite |
| Latencia de operación financiera p95 | < 500 ms |
| Retraso del event loop p95 | < 100 ms |
| Diferencia wallet/ledger | Cero |
| Duplicaciones financieras | Cero |
| Incidentes `manual_review` | Alerta inmediata |
| Reinicios inesperados | Alerta inmediata |
| Degradación de `loan-web.service` | Detener ampliación |

#### E-008: ¿bloquea una beta demo?

No necesariamente, pero exige una contingencia funcional antes de abrirla. La pérdida de conexión dispone de 60 s de gracia; la caída completa del proceso está contenida mediante `manual_review`. En `CrashRecoveryService.ts:557-563` la recuperación financiera automática sigue cerrada deliberadamente; `20261108040000_contener_cierre_recovery.sql:32-40` impide determinados cierres manuales y `20261108050000_contener_reconciliacion_recovery.sql:44-61` exige evidencia previamente verificable. **Revisión manual no significa que actualmente el administrador pueda resolver cualquier incidente desde el panel.**

Para Beta 1 aceptaría: mantener cerrado el gate E-008; detener nuevas entradas ante incidencia grave; conservar estado y evidencias; informar al jugador; permitir volver al lobby cuando sea seguro; contemplar una compensación demo independiente, identificable e idempotente si corresponde; no marcar como conciliado un incidente que no lo esté. La recuperación automática integral queda para una etapa posterior con dinero real.

---

## 4. Pendientes documentales

| ID | Severidad | Evidencia | Inconsistencia | Acción |
|---|---|---|---|---|
| DOC-01 | P1 | `docs/deployment/README.md:91`; `W/utils/supabase/middleware.ts:71-104` | Registro «controlado» sin control explícito identificado. | Documentar dónde se controla realmente la apertura. |
| DOC-02 | P1 | `docs/deployment/README.md:94,97` | Una sección menciona 17 suites SQL y otra registra 18/18. | Unificar la referencia actual. |
| DOC-03 | P1 | `docs/deployment/README.md:261-278` | Capacidad de sockets presentada con conclusiones superiores a lo demostrado. | Separar benchmark de transporte y capacidad de juego. |
| DOC-04 | P1 | `docs/admin/ADMIN_SECURITY.md:28-54,67-91` | Describe autorización administrativa integral, pero algunas acciones no exigen AAL2 directamente. | Sincronizar tras el endurecimiento. |
| DOC-05 | P1 | `docs/admin/ADMIN_TECHNICAL.md:198-205`; `M/20261108040000_contener_cierre_recovery.sql:32-40` | El procedimiento documentado de cierre puede no estar disponible bajo las restricciones actuales. | Actualizar el procedimiento de contingencia. |
| DOC-06 | P2 | `docs/product/ROUTES.md:20-30,46-60,66-88` | El catálogo enumera rutas reales pero no su disponibilidad por entorno o modo beta. | Añadir estados público, autenticado, beta y desactivado. |

No encontré marcadores `TODO`, `FIXME` o `HACK` críticos explícitos en las principales rutas activas revisadas. La deuda más importante está en comportamientos ya implementados: errores silenciosos, políticas heredadas, botones sin funcionalidad y decisiones comerciales pendientes.

---

## 5. Checklist mínimo de salida para Beta 1

### Fase 0 — Decisiones de producto

- [ ] Confirmar que las fichas nunca serán convertibles a dinero real.
- [ ] Elegir aislamiento económico.
- [ ] Definir saldo inicial y recarga.
- [ ] Definir registro abierto, progresivo o por invitación.
- [ ] Decidir métodos de autenticación.
- [ ] Decidir si LiveKit estará activo.
- [ ] Definir dispositivos admitidos.
- [ ] Definir tratamiento de cuentas y estadísticas al finalizar la beta.

### Fase 1 — Seguridad, privacidad y economía

Código y migraciones:

- [x] Corregir la lectura indiscriminada de perfiles (SEG-01, local).
- [x] Limitar actualización de campos sensibles (SEG-02, local).
- [ ] Endurecer políticas de soporte y solicitudes.
- [x] Exigir AAL2 en supervisión, difusiones y ajustes de soporte (SEG-03/04, local).
- [x] Validar el rol de jugador en asientos ordinarios y recuperados (SEG-05, local).
- [x] Retirar acceso directo de clientes y políticas heredadas de replays (SEG-07, local).
- [ ] Implementar modo beta autoritativo.
- [ ] Bloquear depósitos, retiros, aprobaciones y transferencias.
- [ ] Implementar acreditación y recarga demo idempotentes.
- [ ] Añadir pruebas SQL de permisos, concurrencia y doble acreditación.
- [ ] Actualizar Next.js a una versión corregida.

Configuración operativa:

- [ ] Preparar el entorno económico aislado.
- [ ] Comprobar respaldo y restauración.
- [ ] Establecer una línea base de integridad sin descuadres.
- [ ] Confirmar `transfers_enabled = false`.
- [ ] Verificar que Vercel y el motor usan el mismo entorno de beta.
- [ ] Ajustar CSP y orígenes autorizados.

### Fase 2 — Autenticación y embudo

Código:

- [ ] Persistir de forma consistente nombre, avatar, teléfono, username y PIN.
- [ ] Implementar reenvío OTP.
- [ ] Corregir errores de campo no mostrados.
- [ ] Hacer Turnstile obligatorio en producción.
- [ ] Aplicar cuotas distribuidas en operaciones sensibles.
- [ ] Corregir o retirar temporalmente Google y passkeys problemáticos.
- [ ] Unificar comprobaciones de dispositivo y sanciones.
- [ ] Añadir condiciones de participación, edad y aceptación.
- [ ] Incorporar interruptor de apertura y cierre del registro.

Vercel, Supabase y proveedores:

- [ ] Validar entrega real de SMS en números colombianos.
- [ ] Confirmar proveedor, cuotas y límites de gasto.
- [ ] Validar recuperación de cuenta.
- [ ] Confirmar configuración de Google OAuth si se habilita.
- [ ] Confirmar Turnstile y dominios autorizados.
- [ ] Validar correo transaccional para recuperación administrativa y flujos de email.
- [ ] Confirmar Redis distribuido y conectividad segura.

### Fase 3 — Experiencia demo

Código y contenido:

- [ ] Eliminar promociones de depósitos y retiros.
- [ ] Adaptar landing, subtítulos, tutoriales y condiciones.
- [ ] Mostrar saldo demo en dashboard, lobby, mesa e historial.
- [ ] Sustituir «Depositar» por «Recargar fichas demo».
- [ ] Hacer opcionales micrófono, notificaciones y PWA.
- [ ] Mover la validación de requisitos antes de reservar asiento.
- [ ] Permitir jugar sin voz.
- [ ] Corregir mensajes de saldo cero producidos por errores.
- [ ] Incorporar salida y recuperación ante errores de orientación o conexión.

Proveedores:

- [ ] Si LiveKit está activo, probar autorización, conexión, moderación, desconexión y fallo.
- [ ] Si OneSignal está activo, comprobar suscripción y recepción reales.
- [ ] Confirmar compatibilidad del service worker y actualización de la PWA.

### Fase 4 — Feedback y observabilidad

Código y migraciones:

- [ ] Implementar «Reportar bug» desde dashboard, lobby y mesa.
- [ ] Permitir reportar desde errores de acceso y requisitos bloqueados.
- [ ] Reutilizar consultas estructuradas.
- [ ] Incorporar categorías, referencia de incidente y contexto permitido.
- [ ] Establecer límites de frecuencia y deduplicación.
- [ ] Garantizar Admin Blindness en todos los canales.
- [ ] Corregir conciliaciones incompletas presentadas como exitosas.
- [ ] Incorporar límite autoritativo de mesas simultáneas.

Operación:

- [ ] Asignar responsable de revisión de reportes.
- [ ] Configurar alertas independientes de Supabase.
- [ ] Monitorizar motor, Redis, VPS y servicio de préstamos.
- [ ] Definir protocolo de pausa y reapertura.
- [ ] Ensayar contingencia E-008.
- [ ] Ensayar rollback del motor y web.

### Fase 5 — Prueba de aceptación

No repetiría toda la campaña 41/41; haría una campaña específica de producto beta y operación.

| Prueba | Criterio de aceptación |
|---|---|
| Registro de usuario nuevo | Llega al lobby sin intervención administrativa |
| SMS retrasado | Puede reenviar y completar el registro |
| SMS o proveedor caído | Mensaje claro y salida funcional |
| Cuenta nueva | Recibe exactamente una acreditación demo |
| Doble envío o recarga simultánea | No duplica saldo |
| Depósito y retiro | Imposibles en modo demo, incluidas operaciones directas |
| Safari iPhone | Puede jugar sin instalar PWA ni conceder micrófono |
| Chrome Android | Puede jugar rechazando notificaciones |
| Escritorio | Puede jugar sin micrófono |
| LiveKit no disponible | La partida continúa |
| Cambio de red | Recuperación dentro de los 60 s cuando corresponda |
| Tres jugadores reales | Completan una mano y ven saldo e historial correctos |
| Reporte de bug | Dos clics, recepción administrativa y sin cartas privadas |
| Privacidad entre jugadores | Ningún acceso a teléfonos o datos privados ajenos |
| Admin AAL1 | Operaciones sensibles denegadas |
| Caída del motor | Contingencia operativa sin duplicación de movimientos |
| Cinco mesas simultáneas | Estabilidad y ausencia de degradación del servicio vecino |
| Conciliación final | Diferencia wallet/ledger igual a cero |

---

## 6. Decisiones de producto pendientes

| Nº | Decisión | Opciones | Recomendación |
|---|---|---|---|
| 1 | Aislamiento del saldo demo | Proyecto Supabase separado / misma BD con economía separada | Proyecto separado |
| 2 | Saldo inicial | 100.000 / 250.000 / 500.000 / 1.000.000 fichas | 500.000 fichas |
| 3 | Recarga | Sin límite / diaria / semanal / manual | 250.000 cada 24 h si está por debajo del mínimo |
| 4 | Registro | Abierto / invitación / abierto con cupo | Abierto progresivamente con cupo |
| 5 | Identidad | Teléfono + PIN / Google / email / combinación | Teléfono + PIN si SMS está validado y presupuestado |
| 6 | Google OAuth | Activo / desactivado temporalmente | Desactivar hasta corregir vinculación y alta |
| 7 | Passkeys | Activas / opcionales / desactivadas | Desactivar inicialmente |
| 8 | Voz LiveKit | Obligatoria / opcional / desactivada | Opcional y activada por el jugador |
| 9 | OneSignal | Obligatorio / opcional / desactivado | Opcional |
| 10 | Instalación PWA | Obligatoria / recomendada | Recomendada |
| 11 | Transferencias | Activas / piloto limitado / desactivadas | Desactivadas |
| 12 | Bonos mensuales | Mantener / adaptar / ocultar | Ocultar inicialmente |
| 13 | Rake | Mantener / eliminar | Mantener para medir la economía demo |
| 14 | Acceso geográfico | Colombia / internacional | Colombia inicialmente (formulario `+57`) |
| 15 | Capacidad inicial | 3 / 5 / 10 mesas | 5 mesas, hasta 35 jugadores simultáneos |
| 16 | Cuentas al terminar | Conservar / eliminar / migrar identidad | Conservar identidad con consentimiento y reiniciar economía demo |
| 17 | Estadísticas | Permanentes / reinicio al cerrar beta | Separadas y reiniciables |
| 18 | Reportes | Chat / sistema estructurado / plataforma externa | Consultas estructuradas existentes |
| 19 | Adjuntos de partida | Permitidos / restringidos / desactivados | Desactivados inicialmente |
| 20 | Caída completa | Recovery automático / contingencia manual demo | Contingencia demo con E-008 cerrado |

---

## 7. Conclusión

Mesa Primera está en un punto adecuado para cambiar el foco de desarrollo. El mayor retorno ahora está en conseguir que un usuario desconocido pueda registrarse, recibir fichas, encontrar una mesa, jugar desde su propio teléfono y reportar cualquier problema sin ayuda del administrador.

### Imprescindible antes de abrir

1. Resolver la privacidad de perfiles y los permisos sensibles.
2. Separar completamente la economía demo del dinero real.
3. Garantizar un registro funcional de principio a fin.
4. Eliminar los permisos opcionales como barreras de entrada.
5. Incorporar reporte de bugs desde las pantallas principales.
6. Comprobar backups, proveedores, concurrencia y contingencia.

### Puede esperar

- Recuperación financiera automática integral E-008.
- Transferencias entre jugadores.
- Dominio económico de dinero real.
- Escalado horizontal.
- Bonificaciones comerciales.
- Funcionalidades avanzadas de soporte.
- Alta biométrica y vinculación completa de identidades, si se desactivan temporalmente.

**Dictamen:** NO-GO para abrir hoy al público, pero favorable a comenzar inmediatamente la preparación de Beta 1. No veo motivos para iniciar otra campaña extensa de reglas del motor antes de resolver estos puntos. La siguiente etapa debería centrarse en una beta gratuita, aislada, observable y fácil de utilizar, con un piloto de tres mesas previo a la apertura progresiva.

---

## 8. Bugs reportados en producción (2026-12-13)

> Reporte del usuario sobre `primerariveradalos4ases.com`. Investigación local solo-lectura: no se reprodujo contra producción ni se consultaron variables reales.

### 8.1. Voz: «Conectando la voz…» indefinido (regresión)

**Síntoma:** en la mesa, el canal de voz se queda en «Conectando la voz…» y nunca conecta. Ya se había arreglado antes.

**Flujo:** `VoiceChat` → `POST /api/livekit` → autorización interna en game-server → `MesaRoom.authorizeVoiceParticipant` → JWT LiveKit.

- Cliente: `apps/web/src/components/VoiceChat.tsx:51-69` pide el token; `:71-79` muestra «Conectando la voz…».
- Ruta: `apps/web/src/app/api/livekit/route.ts:24-156` (auth, cuotas, autorización interna, firma).
- Autorización: `apps/game-server/src/services/LiveKitAuthorizationService.ts:42-67`; `apps/game-server/src/rooms/MesaRoom.ts:203-209` → `voice-authorization.ts:10-25`.

**Causas probables (ordenadas por confianza):**

| # | Confianza | Causa | Evidencia |
|---|---|---|---|
| 1 | Alta | Fallo silencioso: no comprueba `resp.ok`, solo asigna token si `data.token && data.url`, el `catch` solo registra en consola. Sin timeout, reintento ni estado de error: cualquier 401/403/429/500/503/504 deja la UI colgada para siempre. Ya figura como UX-04 en este documento. | `VoiceChat.tsx:54-68,71-79` |
| 2 | Alta-media | La autorización exige `player.connected && supabaseUserId === userId`; durante la ventana de gracia de 60 s el jugador figura desconectado y la petición de token recibe 403 que el cliente no reintenta. | `voice-authorization.ts:16`; `ConnectionManager.ts:443,526-540` |
| 3 | Media | Un 404 del game-server (ruta interna no desplegada) se traduce como 403 «No autorizado»; el resto de errores se traducen a 503. La UI no distingue. | `apps/web/src/app/api/livekit/route.ts:115-120` |
| 4 | Media | Configuración: la ruta exige `REDIS_URL`, `GAME_SERVER_URL` e `INTERNAL_API_SECRET`. Si falta o difiere un secreto entre Vercel y el VPS, responde 503 o 403 silencioso. | `route.ts:64-72`; `LiveKitAuthorizationService.ts:46-49`; `docs/deployment/README.md:27-52` (no lista `REDIS_URL` para la web) |
| 5 | Media-baja | Cuota de 10 req/min por usuario y 30 por IP; recargas repetidas agotan y el 429 queda colgado. | `route.ts:77-90` |
| 6 | Media | Token con TTL de 5 min y sin refresco; el comentario de la línea aún dice «2 hours». Tras una reconexión tardía de LiveKit el token expiró. | `route.ts:141-146` |

**Qué cambió (git, sin checkout):** `3eddcba` (2026-08-05, restricción de tokens a participantes y dependencias `GAME_SERVER_URL`/`INTERNAL_API_SECRET`), `c9e708c` (2026-08-05, TTL 2 h → 5 min), `e23e2e9` (fail-closed sin Redis). Los rediseños posteriores de `VoiceChat` (`2e43e4e`, `d3b2a6b`) no tocaron el efecto del token ni añadieron manejo de error.

**Verificación en producción (sin escribir):**

1. Código HTTP y cuerpo de `/api/livekit` al entrar a una mesa (403 / 429 / 503 / 500) y logs `[LiveKit]` del game-server.
2. Presencia y coincidencia de `REDIS_URL`, `GAME_SERVER_URL` e `INTERNAL_API_SECRET` en Vercel y en `/etc/mesa/runtime.env`.
3. Que la versión desplegada del game-server incluya `3eddcba`.
4. Recargar durante la ventana de gracia de 60 s y comprobar si el token se pide antes de restaurar `connected`.

**Qué falta hacer:**

- [ ] Mostrar estado de error visible con causa y botón de reintento; comprobar `resp.ok` y validar el contenido.
- [ ] Timeout y reintento acotado; `onError`/`onDisconnected` en `LiveKitRoom`.
- [ ] Distinguir 403, 404, 429 y 503 en la respuesta y en la UI.
- [ ] Reintentar cuando el jugador esté en ventana de gracia o posponer la petición hasta reconectar.
- [ ] Refrescar el token antes de que caduque (TTL real documentado y corregido el comentario).
- [ ] Documentar todas las variables requeridas por la web en Vercel.
- [ ] Probar con LiveKit caído: la mesa debe seguir siendo jugable sin voz.

### 8.2. Notificaciones: lo marcado como leído reaparece y cobertura push incompleta

**Síntoma reportado:** las notificaciones se marcan como leídas, pero al cerrar y reabrir el juego vuelven a aparecer como nuevas. Además se pide revisar si todas las notificaciones push del juego están configuradas con OneSignal.

**Dónde se guarda el estado leído hoy:** únicamente en `public.notifications.read_at` (timestamptz). No existe tabla `notification_reads` (el esquema remoto solo contiene `notifications` y `notification_outbox`).

- Columna original: `M/20260310000008_sprint_5_features.sql:28-37` (`read_at` en `:36`).
- La UI lee `read_at`: `W/components/NotificationCenter.tsx:20,47,229`; `W/components/BroadcastBanner.tsx:74`.
- RLS y permisos sí existen: política UPDATE en `M/20260310000008_sprint_5_features.sql:89-91` (vigente en `DB:8253`) y `GRANT ALL` a `authenticated` (`DB:9971`). El problema no es RLS ausente.

#### Causas identificadas

| ID | Severidad | Causa | Evidencia | Qué falta hacer |
|---|---|---|---|---|
| NOTIF-01 | **P0** | El cliente marca leído con UPDATE optimista y **no verifica filas afectadas** (`.select()`); si actualiza 0 filas (sesión caducada, petición abortada al cerrar, `auth.uid()` no coincide) la UI queda «leída» pero la BD conserva `read_at = null`. | `W/components/NotificationCenter.tsx:84-95` | RPC server-side atómica o `.select()` comprobando filas; marcar al abrir cada notificación. |
| NOTIF-02 | **P0** | Deriva de esquema: la BD remota tiene **`is_read` y `read_at`** (`DB:6042-6053`), pero ninguna migración del repo crea `is_read` (grep sin resultados). Hay código que escribe la columna vieja `is_read`, que la UI actual no lee. | `DB:6049,6051`; `W/app/actions/social-actions.ts:235-244` | Migración de unificación y eliminar el uso de `is_read`; comprobar datos huérfanos. |
| NOTIF-03 | **P0** | Si el runtime del dispatcher no está activo con `ONESIGNAL_REST_API_KEY`, Redis y Supabase, **ningún push se entrega** y el outbox se acumula. Nota: `docs/deployment/README.md:93` dice que el VPS está activo, pero `:235-245` dice que está desactivado; hay que verificar el estado real. | `docs/deployment/README.md:93,235-245`; `G/index.ts:42`; `G/services/notification-dispatcher.ts:55-84`; `G/services/onesignal.ts:46-94` | Confirmar el runtime real del dispatcher y sus variables; alertar si el outbox crece sin entregas. |
| NOTIF-04 | **P1** | Dobles triggers: varias RPC/triggers nuevos generan la misma notificación además del trigger legacy, produciendo filas y push duplicados (recargas, retiros, amistades). | `DB:7238,7286,7290,7294,7298,7338`; `M/20260722000100_notification_business_events.sql:105-108`; `W/app/actions/social-actions.ts:127,164,196-217` | Un solo productor por evento y deduplicación por referencia. |
| NOTIF-05 | **P1** | El socket `/notifications` exige `auth.accessToken`, pero el hook conecta sin `auth`: el canal en tiempo real está muerto y la UI depende de consultas iniciales. | `G/services/socket.ts:177-193`; `W/hooks/useNotificationSocket.ts:36-43`; contraste `W/components/SupportChat.tsx:169-172` | Enviar el token y manejar reconexión/eventos. |
| NOTIF-06 | **P1** | `BroadcastBanner` solo recuerda descartes en `sessionStorage` y reconsulta los últimos 10 minutos: al reabrir vuelve a mostrarse. | `W/components/BroadcastBanner.tsx:47-59,66-76` | Persistir el descarte o marcar la notificación asociada como leída. |
| NOTIF-07 | **P1** | Spoofing de push: la política permite a un usuario insertar notificaciones para un amigo con título/cuerpo libres; el trigger las convierte en push OneSignal. | `DB:8179-8181` | Retirar la inserción directa y centralizar los eventos en servidor. |
| NOTIF-08 | **P1** | Al reactivar el dispatcher, `claim_notification_outbox` no filtra por antigüedad: enviaría de golpe todo el atraso acumulado. | `M/20260722000000_notification_outbox_onesignal.sql:69-78` | Ventana máxima de antigüedad y limpieza controlada antes de reactivar. |
| NOTIF-09 | **P1** | Permiso del navegador ≠ suscripción OneSignal: se pide permiso sin `OneSignal.optIn()` y el botón se oculta cuando el permiso deja de ser `default`. | `W/hooks/useRequirementCheck.ts:64-74`; `W/components/OneSignalPushOptIn.tsx:127` | Unificar permiso y suscripción, exponer estado real y preferencias. |
| NOTIF-10 | **P1** | El admin recibe push de solicitudes financieras pero no tiene inbox in-app: el layout admin solo monta `OneSignalPushOptIn`. | `W/app/(admin)/admin/layout.tsx:37` | Montar centro de notificaciones en el admin. |
| NOTIF-11 | **P2** | La cola legacy BullMQ/VAPID sigue desplegada aunque `enqueueBroadcastPush` solo la usan los tests: código muerto que confunde el diagnóstico. | `G/services/push-notifications.ts:12-41`; `G/workers/push.worker.ts` | Retirar tras confirmar que no hay dependencia. |
| NOTIF-12 | **P2** | Taxonomía de `type` inconsistente: la UI navega `withdraw_success`/`wallet_update`/`friend_removed`, pero los productores emiten `withdrawal_success`, `deposit_completed`, etc. | `W/components/NotificationCenter.tsx` vs productores | Unificar tipos y deep links con una tabla documentada. |

#### Cobertura push (evento → in-app → OneSignal)

El push no se configura por evento: **toda fila insertada en `notifications` se encola** por `notifications_enqueue_outbox` (`M/20260722000000_notification_outbox_onesignal.sql:46-50`) y el dispatcher la entrega a OneSignal. «Tiene push» = «inserta en notifications».

| Evento | In-app | Push | Evidencia |
|---|---|---|---|
| Solicitud de amistad | Sí | Sí | `DB:7290`; `social-actions.ts:127` |
| Amistad aceptada | Sí | Sí | `DB:7294`; `social-actions.ts:164` |
| Mensaje directo | Sí | Sí | `social-actions.ts:283` |
| Invitación a jugar | Sí | Sí | `social-actions.ts:346-370` |
| Recarga solicitada | Sí (jugador y admins) | Sí | `DB:2819-2820` |
| Recarga aprobada/rechazada | Sí (duplicada) | Sí | `DB:2822-2827` |
| Retiro solicitado/aprobado/rechazado | Sí (duplicado) | Sí | `DB:2920-2927,7338` |
| Ajuste de saldo por admin | Sí | Sí | `admin-users.ts:109-121` |
| Broadcast admin | Solo jugadores | Sí | `admin-broadcast.ts:72-76,102-114` |
| **Transferencia recibida** | **No** | **No** | `transfer.ts:99-104` solo publica en Redis |
| **Sanción / ban / desbaneo** | **No** | **No** | `admin-sanctions.ts:58-91`; `admin-users.ts:136-173` |
| **Mensaje del admin al jugador** | **No** | **No** | La RPC `notify_user` existe (`business_events.sql:32-60`) pero nadie la llama |
| **Respuesta de soporte** | Solo socket si el ticket está abierto | **No** | `SupportChat.tsx:182-198`; no inserta en notifications |
| Alertas de servidor para admins | No (van a `server_alerts`) | **No** | `AlertService.ts:41-62` |
| Pique/banda, resultados, premios, PIN/dispositivo | No | No | Sin productor |

**Plantilla OneSignal:** push genérico con `headings/contents` es+en tomados de `title/body`, `target_channel: 'push'`, alias `external_id = userId`, deep link solo si `data.url` empieza por `/`, e `idempotency_key` = id del outbox (`G/services/onesignal.ts:46-94`). No hay plantillas por tipo, categorías, sonido, icono ni preferencias.

**Respuesta directa a la pregunta:** no, hoy no están cubiertas todas las notificaciones push. Las que existen dependen de insertar en `notifications`, y faltan eventos importantes (transferencia recibida, sanciones, mensajes del admin, respuestas de soporte). Además la entrega real está condicionada al runtime del dispatcher.

#### Verificación sugerida (en remoto, con permiso)

1. Comparar por usuario `count(*) filter (where read_at is null)` frente a `count(*) filter (where is_read = false)`.
2. Reproducir el UPDATE comprobando el número de filas devueltas con `.select('id')`.
3. Revisar si `notification_outbox` acumula filas sin entregar y desde qué fecha.
4. Confirmar en Vercel y en el runtime del motor: `NEXT_PUBLIC_ONESIGNAL_APP_ID`, `ONESIGNAL_REST_API_KEY`, `REDIS_URL`, Supabase y secretos internos.

#### Checklist de resolución

- [ ] Unificar `is_read`/`read_at` con migración y corregir `markNotificationAsRead`.
- [ ] Marcado de leído fiable en servidor (RPC atómica) y al abrir cada notificación.
- [ ] Suscripción realtime a UPDATE y deduplicación de INSERT por id, o refresco al volver visible.
- [ ] Eliminar triggers/RPC duplicados por evento.
- [ ] Corregir el socket `/notifications` (token) y el banner de broadcast.
- [ ] Retirar la inserción directa de notificaciones entre amigos.
- [ ] Añadir notificación in-app y push para transferencia recibida, sanciones, mensajes del admin y respuestas de soporte.
- [ ] Enrutar alertas operativas críticas a los admins y a un canal externo.
- [ ] Confirmar el runtime del dispatcher, limpiar el outbox atrasado y alertar si no hay entregas.
- [ ] Unificar permiso/suscripción OneSignal y preferencias por tipo.
- [ ] Montar inbox in-app en el panel admin.
- [ ] Retirar la cola legacy y unificar tipos/deep links.
