# Plan de seguimiento — Beta 1 (saldo demo)

> **Fecha de la auditoría:** 2026-12-13
> **Rama:** `main` · **HEAD auditado:** `dc5a548` · **Motor:** `v4.3.0`
> **Modalidad inicial:** auditoría de solo lectura. Los hallazgos históricos se conservan abajo.
> **Corte del 2026-12-14 · NO-GO.** Ver §24 para los commits locales del bloque B, §23 para las correcciones de soporte y §19–21 para el PR #4. §22 contiene la propuesta económica pendiente de decisión. La matriz y el checklist conservan su contexto histórico.
> **Estado:** seguridad, notificaciones, soporte, reporte de bugs beta, correcciones de revisión, puerta de acceso móvil/escritorio (UX-01/02/03/13) y controles de alta/OTP (AUTH-01/02/04/05) validados en local. Los encargos de §9 y §10 son históricos. Ver §11–§18 para las entregas, diagnóstico remoto de solo lectura, correcciones locales y pendientes. Sin despliegues.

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

- [x] Mostrar error y reintento, comprobar `resp.ok` y validar el contenido (local; errores HTTP conocidos, sin mostrar detalles internos).
- [x] Timeout del token y reintento manual; `onError`/`onDisconnected` en `LiveKitRoom` (local con SDK simulado).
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

- [x] Unificar `is_read`/`read_at` con migración y corregir `markNotificationAsRead` (ensayo local; falta aplicar y verificar en producción).
- [ ] Marcado de leído fiable en servidor (RPC atómica) y al abrir cada notificación.
- [x] Suscripción realtime a UPDATE y deduplicación de INSERT por id (local; faltan dos dispositivos reales).
- [x] Eliminar productores duplicados confirmados de amistad y rechazo financiero (local, §13).
- [x] Corregir el socket `/notifications` (token) y el banner de broadcast (local, §11–13).
- [x] Retirar la inserción directa de notificaciones entre amigos (migración local `20261213184434_admin_aal2_guards.sql`, no desplegada).
- [x] Añadir productores de bandeja y cola push para transferencia recibida, sanciones, mensajes del admin y respuestas de soporte (local, §14).
- [ ] Confirmar aceptación de OneSignal y recepción en dispositivo después del despliegue (§14).
- [x] Enrutar alertas operativas críticas a los admins y a un canal externo (local, §16; falta probar webhook real).
- [x] Alertar si no hay entregas o faltan credenciales en el dispatcher (local, §16; falta confirmar runtime y limpiar outbox atrasado en remoto).
- [x] Filtrar por antigüedad y preferencias en el dispatcher sin borrar la bandeja (local, §15).
- [ ] Validar permiso y suscripción OneSignal en dispositivos reales con las preferencias de §15.
- [x] Montar inbox in-app en el panel admin (local, §15).
- [x] Retirar la cola legacy VAPID/BullMQ conservando la cola del ledger (local, §16; falta validar tipos/deep links en remoto).

## 9. Relevo a Savant — trabajo local para revisión de Astra

**Preparado el 2026-12-13.** Base de código: `111f31d` en `fix/beta-privacidad-perfiles`, subida a origin. Este encargo se añadió después, en el MD local. No lo descartes ni hagas checkout para recuperarlo. No se ha desplegado la rama. El veredicto sigue siendo **NO-GO**.

**Objetivo:** entregar cambios pequeños que puedan comprobarse sin cuentas, dinero, micrófono ni proveedores reales. La documentación de [SubQ Savant 1.4](https://docs.subq.ai/llms.txt) describe un modelo en preview con contexto extenso y uso de herramientas. Aquí aprovechamos esa capacidad para contrastar productores, consumidores y pruebas. El modo `max` no sustituye las pruebas ni la revisión.

### 9.1. Límites y secuencia

1. Lee `AGENTS.md`, las instrucciones de web, testing y documentación indicadas allí, `apps/web/src/design/DESIGN-player.md` y §8. Comprueba `git status -sb` y `git log -1 --oneline`. Si cambió la base o hay ediciones ajenas en los cuatro archivos de código, detente y pregunta. Conserva este MD y no toques `.coderabbit-recovery-nsdoSd/`.
2. Solo puedes editar **este §9** y, dentro de `apps/web/src/components/`, **`NotificationCenter.tsx`, `VoiceChat.tsx`, `__tests__/NotificationCenter.test.tsx` y `__tests__/VoiceChat.test.tsx`**. No crees archivos, ramas ni dependencias. Para investigar usa código y migraciones versionados, no dumps, `.env*`, credenciales ni datos reales. Consulta documentación pública con `ctx7` para las APIs que uses.
3. Trabaja en orden, un ID por vez. Para cada corrección escribe primero la regresión, ejecútala y comprueba que falla por la causa prevista. Aplica el cambio mínimo, vuelve a probar y registra evidencia antes de avanzar. Si el comportamiento ya es correcto, demuéstralo y evita cambios innecesarios. Si falta una decisión, se requieren otros archivos o una prueba sigue fallando tras dos intentos, registra el bloqueo; no acumules cambios sobre una suite rota.
4. Sin permisos heredados de otros chats. No accedas a servicios del proyecto, ni siquiera en lectura. No envíes push, no pruebes voz real, no instales, no delegues, no hagas `git add`, commits, push, PR, despliegues ni limpiezas de Git. No modifiques SQL, RLS, Auth, dinero, motor, sockets, rutas API, SDK, temas ni decisiones de producto. **SEG-06 queda para Astra y el responsable del proyecto.**

### 9.2. Entregables, en orden

**SV-01 · Mapa de notificaciones (NOTIF-12, solo documentación).** Contrasta la matriz de §8.2 con las migraciones versionadas en orden, `app/actions/social-actions.ts`, `app/actions/admin-broadcast.ts`, los productores del motor y el `switch` de `NotificationCenter`. Documenta en §9.3 solo discrepancias o huecos: tipo literal, productor `ruta:símbolo`, destinatario, claves de `data`, destino actual y destino respaldado por código. Distingue jugador de admin, alias antiguos de tipos vigentes, aviso in-app de entrega push. Si solo hay evidencia histórica, dilo. No des por vigente la política entre amigos de NOTIF-07: la migración local `20261213184434_admin_aal2_guards.sql` la retira. No infieras el estado remoto.

**SV-02 · Destinos del jugador (NOTIF-12, parcial).** En `NotificationCenter`, corrige únicamente tipos reales de jugador confirmados en SV-01 con una ruta existente e inequívoca. Conserva alias previos, destino por defecto, comportamiento de «Ir» y borrado. No inventes tipos ni aceptes URLs de `data`. Prueba cada alias corregido, uno anterior, uno desconocido y que los mensajes directos conservan el chat correcto. Si no hay discrepancia demostrable, entrega solo el mapa.

**SV-03 · «Marcar todas» sin falsos positivos (NOTIF-01, parcial).** Hoy `markAllRead` interpreta ausencia de error como éxito total. Conserva filtros de titular y `read_at IS NULL`, y el alcance actual de «todas», no solo las 20 visibles. Solicita al UPDATE los IDs y `read_at` persistidos. Refleja únicamente filas confirmadas, sin sobrescribir lecturas previas ni poner el contador a cero a ciegas. El contador debe coincidir con los avisos no leídos en pantalla. Ante cero filas, respuesta parcial, error o excepción, no simules éxito; deja reintentar y evita peticiones simultáneas. No cambies el contrato de `is_read`, el borrado al navegar, la suscripción ni el marcado individual.

Prueba éxito total, cero filas sin error, parcial, rechazo de red y llegada de un INSERT mientras el UPDATE sigue pendiente: el aviso nuevo no confirmado debe quedar sin leer. Simula desmontar y volver a montar con la respuesta persistida del mock. Esto **no** prueba persistencia en producción ni resuelve NOTIF-02.

**SV-04 · Salida del estado «Conectando la voz…» (UX-04, parcial).** Solo si lo anterior está verde. En `VoiceChat`, limita la espera del `POST /api/livekit` a 10 segundos por intento, incluida la lectura de la respuesta. Maneja HTTP no exitoso, JSON inválido, token o URL ausentes, red y tiempo agotado. Muestra un aviso accesible y «Reintentar» manual sin bloquear la mesa. Sin bucles automáticos, sin mostrar ni registrar tokens, URLs o respuestas. Cancela al desmontar o cambiar de sala e ignora resultados tardíos; nunca uses el token de la sala anterior. Conserva `PlayerSheet`, permisos, moderación, eventos y conexión tras respuesta válida. No cambies el flujo posterior de LiveKit ni atribuyas una causa a producción.

Usa fetch simulado y temporizadores controlados. Prueba error HTTP, respuesta incompleta o inválida, red, timeout, reintento exitoso, cambio de sala con respuesta antigua y desmontaje. Mantén verdes las pruebas de moderación. Si un test anterior espera carga infinita, explica la expectativa sustituida y conserva el resto de sus garantías.

### 9.3. Registro de Savant y entrega a Astra

Actualiza cada fila con fecha, archivos, prueba roja → verde, resultado y pendiente. Estados: ⬜ pendiente, 🟡 en curso, 🧪 validado localmente para revisión, 🔴 bloqueado. **No marques resueltos los IDs generales ni cambies el veredicto.**

| ID | Estado | Evidencia y pendientes |
|---|---|---|
| SV-01 | 🧪 | 2026-12-13 · Solo `docs/product/BETA1_SEGUIMIENTO.md` §9.3. Mapa de discrepancias abajo. ID documental: no hay prueba roja→verde. No se infiere el estado remoto. |
| SV-02 | 🧪 | 2026-12-13 · `apps/web/src/components/NotificationCenter.tsx`, `__tests__/NotificationCenter.test.tsx`. Rojo: 3 casos (`withdrawal_success`, `deposit_failed`, `withdrawal_failed`) no mostraban «Abrir» → verde 26/26. Alias previos (`withdraw_success`, `wallet_update`), tipo desconocido y `direct_message` → `/friends?chat=<senderId>` conservados por las pruebas existentes. Pendiente: no cubre persistencia real ni tipos sin productor. |
| SV-03 | 🧪 | 2026-12-13 · `apps/web/src/components/NotificationCenter.tsx`, `__tests__/NotificationCenter.test.tsx`. Rojo: 6 casos (error, cero filas, parcial, INSERT durante el UPDATE, doble pulsación, rechazo de red) → verde 32/32. El UPDATE mantiene `eq(user_id)`/`is(read_at, null)` y ahora pide `.select('id, read_at')`; el contador se deriva de las filas y solo se aplican IDs confirmados. `is_read`, borrado al navegar, suscripción y marcado individual sin cambios. Pendiente: mock de PostgREST, no persistencia real; NOTIF-02 sigue abierto. |
| SV-04 | 🧪 | 2026-12-13 · `apps/web/src/components/VoiceChat.tsx`, `__tests__/VoiceChat.test.tsx`. Rojo: 7 casos (HTTP no exitoso, JSON inválido, respuesta incompleta, timeout, reintento, cambio de sala, desmontaje) → verde 28/28; con SV-03, 60/60 en la suite de componentes. `AbortSignal` + 10 s por intento, aviso `role=alert` y «Reintentar» manual; resultados tardíos descartados. Expectativas sustituidas: el test de red ahora espera aviso + reintento sin `console.error`, y el de conexión añade `signal: expect.any(AbortSignal)`; sus mocks de fetch devuelven `ok: true`, como un `fetch` real. Moderación y mute administrativo siguen verdes. No prueba voz real ni LiveKit desplegado. |

#### SV-01 · Mapa de notificaciones (NOTIF-12, 2026-12-13)

Solo se listan discrepancias y huecos; la matriz completa sigue en §8.2. Convenciones: `W/` = `apps/web/src/`, `M/` = `supabase/migrations/`, `G/` = `apps/game-server/src/`, `DB` = `supabase/rehearsal/schema.sql` (esquema local de referencia, evidencia histórica: no prueba el estado remoto). No se da por vigente la política entre amigos de NOTIF-07: `M/20261213184434_admin_aal2_guards.sql:16` la retira.

| Tipo literal | Productor (`ruta:símbolo`) | Destinatario | Claves de `data` | Destino actual | Destino respaldado por código |
|---|---|---|---|---|---|
| `withdraw_success` | Ninguno: alias histórico | Jugador | — | `/wallet` | Ninguno: el tipo vigente es `withdrawal_success` |
| `withdrawal_success` | `M/20260722000100:notify_financial_request_event` (trigger `withdrawal_requests_notification_event`) | Jugador | `{url:'/wallet', requestId}` | Ninguno (`default`) | `/wallet`: mismo destino que su alias `withdraw_success` (`W/components/NotificationCenter.tsx:137-141`); el cuerpo remite a la billetera |
| `deposit_failed`, `withdrawal_failed` | `M/20260722000100:notify_financial_request_event` (`status='rejected'`) | Jugador | `{url:'/wallet', requestId}` | Ninguno | `/wallet` (mismo cuerpo: «Revisa el detalle en tu billetera»), no codificado |
| `deposit_request`, `withdrawal_request` | `M/20260722000100:notify_financial_request_event` (INSERT) | Admin (`profiles.role='admin'`) | `{url:'/admin/deposits'\|'/admin/withdrawals', requestId}` | Ninguno: no hay inbox in-app en el panel (`W/app/(admin)/admin/layout.tsx:37` solo monta `OneSignalPushOptIn`) | Push con deep link: `G/services/onesignal.ts:44-94` acepta `data.url` si empieza por `/`. In-app sin consumidor (NOTIF-10) |
| `balance_adjustment` | `W/app/actions/admin-users.ts:adjustUserBalance` (109-121) | Jugador | `{amount_cents, direction, balance_after}` | Ninguno (`default`) | Ninguno explícito; `/wallet` es plausible pero no está codificado |
| `friend_removed` | Ninguno: `W/app/actions/social-actions.ts:removeFriendship` (145-163) solo borra la amistad | Jugador | — | `/friends` | Sin productor: tipo consumido pero muerto |
| `wallet_update` | Ninguno | Jugador | — | `/wallet` | Sin productor: tipo consumido pero muerto |
| `friend_accepted` | `M/20260722000100:notify_social_user`, llamada desde `W/app/actions/social-actions.ts:acceptFriendRequest` (136) | Jugador | `{senderId}`: la RPC (174) descarta el `{friendId}` que pasa la acción | `/friends` | `/friends` |
| `friend_request` | `M/20260722000100:notify_social_user` (`sendFriendRequest`, 99) y, solo en `DB:7290`, el trigger legacy `on_friend_request_created` | Jugador | `{senderId}`; el trigger legacy añade `friendshipId` (`DB:2868-2874`) | `/friends?tab=requests` | `/friends`: `W/app/(player)/friends/page.tsx:35,67` solo interpreta `chat`; `tab` se ignora |
| `direct_message` | `M/20260722000100:notify_social_user` (`sendDirectMessage`, 255) | Jugador | `{senderId}` | `/friends?chat=<senderId>` | Correcto. `data.chatWith` (`W/components/NotificationCenter.tsx:133`) no lo produce nadie |
| `game_invite` | `M/20260722000100:notify_social_user` (`inviteToPlay`, 333-340) | Jugador | `{senderId}` | `/lobby` | `/lobby`; `senderId` no se usa en el destino |
| `deposit_pending`, `deposit_completed`, `deposit_rejected`, `withdrawal_pending`, `withdrawal_completed`, `withdrawal_rejected` | Solo triggers legacy en `DB:2813-2933` (`handle_deposit_request_notification`, `handle_withdrawal_request_notification`); no existen en migraciones versionadas | Jugador | — | Solo cubiertos por el prefijo `deposit`/`withdraw` del icono | Evidencia histórica/remota: no se puede afirmar su vigencia desde el repo |
| Difusiones `system_announcement`, `maintenance`, `promo`, `security` | `W/app/actions/admin-broadcast.ts:sendBroadcast` (89-101) | Jugadores | — (`broadcast_id` va en columna) | Ninguno en el `switch`; `W/components/BroadcastBanner.tsx:61-95` los muestra como banner | Banner + push; sin destino propio en el centro |
| `transfer_received` | Ninguno: `W/app/actions/transfer.ts:101` solo publica en Redis | Jugador | — | — | — |
| Respuesta de soporte, sanción, mensaje del admin | Ninguno en código versionado: `notify_user` (`M/20260722000100:32`) no tiene llamador | Jugador | — | — | — |

Notas que acotan la tabla:

- **Alias antiguos frente a tipos vigentes:** `withdraw_success` es el alias consumido; `withdrawal_success` es el que emite hoy la migración versionada. `deposit_completed`/`withdrawal_completed` solo constan en el esquema local histórico. En `friend_request`/`friend_accepted`/`direct_message`/`game_invite` conviven el flujo RPC (`notify_social_user`) y, si siguiera desplegado, un trigger legacy.
- **Aviso in-app frente a entrega push:** no hay push sin fila in-app: todo INSERT en `notifications` encola en `notification_outbox` (`M/20260722000000:29-50`), y `G/services/notification-dispatcher.ts:55` la entrega a OneSignal (`G/services/onesignal.ts:44-94`). El socket `/notifications` (`G/services/socket.ts:176-205`) solo emite difusiones (`emitBroadcastToClients`) y `W/hooks/useNotificationSocket.ts:36-43` conecta sin `accessToken` (NOTIF-05); el centro del jugador depende de Supabase Realtime (`W/components/NotificationCenter.tsx:54-77`).
- **Duplicados:** en el repo versionado hay un productor por evento. La duplicación de §8.2 (recargas, retiros, amistades) exige que sigan desplegados los triggers legacy que solo constan en `DB:7238,7286-7298`; es evidencia histórica, no una inferencia sobre el remoto.
- **`read_at` frente a `is_read`:** las migraciones versionadas solo crean `read_at` (`M/20260310000008:28-37`). `is_read` solo aparece en `DB:6042-6053` y en `W/app/actions/social-actions.ts:207-215`; ninguna migración del repo lo crea (NOTIF-02 sigue abierto).
- **Observación fuera de alcance:** `notify_user`/`notify_admins` (`M/20260722000100:15-20,47-52`) comprueban rol admin pero no AAL2 dentro de la función. No se corrige aquí.

**Validación ejecutada el 2026-12-13 (raíz del repo):** `jest NotificationCenter.test VoiceChat.test --runInBand` → 2 suites, 60/60. `pnpm --filter web lint` → 0 errores, 2 avisos previos (`jest.config.mjs` y `middleware.ts`, ajenos a este cambio). `tsc --noEmit` → sin errores. `pnpm --filter web test --maxWorkers=3` → 253 suites, 2.679 pruebas, todas aprobadas, ninguna omitida. `git diff --check` → limpio. `git diff --stat HEAD` → 5 archivos, +450/−46: `NotificationCenter.tsx`, `VoiceChat.tsx`, sus dos pruebas y este MD. `git status -sb` → rama `fix/beta-privacidad-perfiles` sin commits nuevos; solo esos 5 archivos modificados y `.coderabbit-recovery-nsdoSd/` sin tocar. Cambios locales sin commit, pendientes de revisión de Astra.

**Validación:** ejecuta la suite del componente tras cada cambio. Al cerrar, ejecuta desde la raíz y anota resultados reales, incluidos fallos u omisiones:

```sh
pnpm --filter web exec jest NotificationCenter.test VoiceChat.test --runInBand
pnpm --filter web lint
pnpm --filter web exec tsc --noEmit -p tsconfig.json
pnpm --filter web test --maxWorkers=3
git diff --check
git diff --stat HEAD
git status -sb
```

**Entrega sin commit:** resume cambios por ID, evidencia, límites de las simulaciones y primer paso pendiente. Deja el diff local. Astra revisará contra `111f31d`, en especial destinos no confiables, carreras del contador, limpieza de temporizadores, aislamiento entre salas y conservación del mute administrativo. No abras otro bloque.

## 10. Segundo relevo a Savant · datos no disponibles frente a resultados vacíos

**Meta:** que un fallo de consulta no se presente como un hecho sobre la cuenta del jugador. Solo interfaz del jugador y dos consultas de listados. No implementar el modo demo, cambiar importes ni decidir políticas de acceso.

### 10.1. Punto de partida y límites

- Lee `AGENTS.md`, las instrucciones de web, testing, Supabase y documentación que correspondan, `apps/web/src/design/DESIGN-player.md` y UX-08/09/10 del §3. Sigue las reglas del proyecto, usa `ctx7` para APIs externas y conserva los componentes y estilos existentes.
- Comprueba `git status -sb`, `git log -1 --oneline` y `git diff --stat HEAD`. Base prevista: `111f31d`, rama `fix/beta-privacidad-perfiles`. **Ya hay cambios locales** en este MD, `NotificationCenter.tsx`, `VoiceChat.tsx` y sus dos tests. No los restaures, reformatees, prepares ni modifiques. Solo completa §10.3 en este MD. Ignora `.coderabbit-recovery-nsdoSd/`. Si la base cambió o hay ediciones previas en archivos del segundo bloque, pregunta antes de escribir.
- Únicos archivos de código editables, relativos a `apps/web/src/`:
  - SV-05: `components/dashboard/PlayerDashboard.tsx` y `components/dashboard/__tests__/PlayerDashboard.test.tsx`.
  - SV-06/07: `app/actions/replays.ts` **solo** `getPlayerMesaReplays`, `getPlayerReplaysForRoom` y el tipo local de resultado; `app/actions/__tests__/replays-actions.test.ts`; `app/(player)/replays/page.tsx`, `app/(player)/replays/mesa/[roomId]/page.tsx` y `app/(player)/replays/__tests__/pages.test.tsx`.
  - SV-08: solo documentación. No edites el lobby.
- Sin archivos nuevos, dependencias, subagentes, ramas, staging, commits, push, PR, despliegues, limpieza ni accesos a servicios del proyecto. No leas `.env*`, dumps, credenciales ni datos reales. Solo pruebas locales simuladas. No tocar `wallet.ts`, SQL, RLS, Auth, motor, admin, reproducción de partidas, permisos, moderación ni archivos compartidos de diseño.
- Ejecuta en orden. Para cada corrección: prueba roja por el defecto esperado → cambio mínimo → prueba verde → anotar. No ocultes fallos con `skip`, `any`, aserciones débiles ni capturas generales de excepciones. Actualiza expectativas antiguas solo si contradicen directamente el nuevo comportamiento; explica por qué. Si necesitas ampliar el alcance, registra el bloqueo y detente. No avances dejando pruebas rotas.

### 10.2. Trabajo autorizado

**SV-05 · Dashboard sin saldo ficticio (UX-08, parcial).** `PlayerDashboard` usa `balance_cents ?? 0` y ante error puede mostrar «Aún no tienes movimientos». Distingue carga, fallo y éxito. No muestres un importe durante la carga ni ante `{ error }`, rechazo de promesa o saldo ausente/no válido. En error ofrece un aviso accesible y «Reintentar» manual, sin mensaje de historial vacío. Cero numérico confirmado sí es válido. Conserva datos iniciales válidos sin nueva petición, estadísticas, enlaces y modal. Evita peticiones duplicadas al reintentar y respuestas tardías tras desmontar. No introduzcas reintentos automáticos: `getWalletData` tiene una rama que intenta crear una billetera; **no la ejecutes contra una base real**. El rechazo durante el render del servidor en `dashboard/page.tsx` queda fuera de esta tarea.

Prueba carga pendiente sin cero, cero real con lista vacía, saldo ausente, error devuelto y excepción, reintento exitoso y doble pulsación. Conserva las pruebas de movimientos reales. Revisa el caso antiguo que trata error como vacío.

**SV-06 · Listado de mesas con repeticiones (UX-10, parcial).** Verifica los consumidores con búsqueda global antes de cambiar el retorno de `getPlayerMesaReplays`. Actualmente devuelve `[]` tanto en error como en éxito sin filas. Diferencia mediante una unión discriminada `ok: true` con filas o `ok: false` con código cerrado (`invalid_filters`, `unauthenticated`, `unavailable`). Solo un array válido sin error es éxito. No expongas errores crudos. Conserva validación, identidad derivada de la sesión, RPC, límites y fechas. No cambies las demás acciones ni agregues endpoints.

En `replays/page.tsx`, muestra «No hay partidas en este periodo» exclusivamente para éxito vacío. En fallo no muestres «0 mesas jugadas»; ofrece reintento real para un fallo temporal manteniendo los filtros válidos, y una salida segura para filtros inválidos o sesión ausente. Conserva la página como componente de servidor. No conviertas redirecciones de Next.js en errores de datos. Prueba éxito con y sin filas, fallo de RPC, respuesta nula, sesión ausente, filtros inválidos y recuperación. Verifica tanto la acción como la página.

**SV-07 · Partidas de una mesa (UX-10, parcial).** Aplica el mismo contrato a `getPlayerReplaysForRoom` y su página. Conserva `roomId`, la codificación del segmento, fechas, navegación de vuelta y enlaces al detalle. No uses URLs arbitrarias para reintentar. Prueba la distinción entre vacío y fallo, conservación de filtros y un identificador con caracteres que requieran codificación. No cambies `getPlayerReplayDetail`, las cartas, los datos privados ni el historial financiero. Si aparece un consumidor fuera de la lista autorizada, detente antes de romper su contrato.

**SV-08 · Diagnóstico del lobby (UX-08/09, solo lectura).** Traza `app/(player)/lobby/page.tsx` → `app/actions/admin-tables.ts:getLobbyTables` → `components/game/Lobby.tsx` y sus pruebas. En §10.3 registra una tabla breve con caso, comportamiento actual, riesgo, `ruta:símbolo` y prueba propuesta. Distingue error de RPC con consulta alternativa exitosa, fallo de ambas, lista válida vacía, solo mesas personalizadas, salas activas en tiempo real y saldo ausente frente a cero real. Identifica qué está confirmado y qué requiere decisión. No cambies accesos, reservas, mesas predeterminadas ni mínimos de entrada.

### 10.3. Registro de la segunda entrega

Actualiza solo este apartado. Fecha, archivos, evidencia roja → verde y límites por ID. Usa 🧪 para validado localmente y 🔴 para bloqueado. No cierres los UX generales.

| ID | Estado | Evidencia y pendientes |
|---|---|---|
| SV-05 | 🧪 | 2026-12-13 · `components/dashboard/PlayerDashboard.tsx`, `__tests__/PlayerDashboard.test.tsx`. Rojo: 7 casos (carga sin importe, error devuelto, excepción, saldo ausente, reintento, doble pulsación, respuesta tardía) → verde 13/13. Máquina de estados carga/fallo/éxito: cero numérico válido; sin `$` ficticio; `role="alert"` + «Reintentar» manual; guarda contra peticiones simultáneas e invalidación al desmontar. Sustituida la prueba antigua que esperaba estado vacío ante error (contradecía el nuevo requisito). Límite: `getWalletData` simulado; no se probó contra base real ni la rama que crea billetera. |
| SV-06 | 🧪 | 2026-12-13 · `app/actions/replays.ts` (`getPlayerMesaReplays` + `PlayerReplaysResult`), `app/actions/__tests__/replays-actions.test.ts`, `app/(player)/replays/page.tsx`, `app/(player)/replays/__tests__/pages.test.tsx`. Rojo: contrato antiguo (`[]` para todo) → verde 55/55 junto con SV-07. Unión `ok:true/rows` o `ok:false` con `invalid_filters`/`unauthenticated`/`unavailable`; solo array válido sin error es éxito. Página: vacío solo en éxito vacío, sin «0 mesas jugadas» en fallo, reintento con filtros, salida segura para filtros inválidos o sesión ausente. Sin consumidores fuera de las páginas (búsqueda global). Pendiente: RPC/client simulados; no se verificó contra base real. |
| SV-07 | 🧪 | 2026-12-13 · Mismo contrato en `getPlayerReplaysForRoom` y `app/(player)/replays/mesa/[roomId]/page.tsx` + pruebas. Rojo → verde (55/55 entre acción y páginas). Reintento conserva filtros y codifica el segmento (`sala%2Funo%201`); vuelta al listado con filtros; salida limpia sin ellos para filtros inválidos; enlace de sesión. `getPlayerReplayDetail`, cartas e historial financiero intactos. Pendiente: RPC/client simulados. |
| SV-08 | 🧪 | 2026-12-13 · Solo lectura, sin cambios de código. Diagnóstico abajo; el lobby no se editó. |

#### SV-08 · Diagnóstico del lobby (UX-08/09, solo lectura, 2026-12-13)

Flujo trazado: `app/(player)/lobby/page.tsx:LobbyPage` → `app/actions/admin-tables.ts:getLobbyTables` → `components/game/Lobby.tsx:Lobby` → `components/game/LobbyParts.tsx:toTableView` y sus pruebas (`shell-pages.test.tsx`, `admin-ledger-and-tables.test.ts`, `Lobby.test.tsx`, `LobbyParts.test.tsx`).

| Caso | Comportamiento actual | Riesgo | `ruta:símbolo` | Prueba propuesta |
|---|---|---|---|---|
| Error de RPC con consulta alternativa exitosa | Si la RPC falla, se consulta `tables` directamente y se usan sus filas; el error de RPC no se registra ni se informa | El fallo pasa desapercibido; si el fallback devuelve menos columnas o filas por permisos, el lobby muestra datos parciales como completos | `app/actions/admin-tables.ts:getLobbyTables` | RPC con error + fallback con filas → devuelve filas y no lanza (ya cubierto). Añadir, si se decide alertar, espía del error |
| Fallo de ambas consultas | `getLobbyTables` lanza; `LobbyPage` lo captura y registra; `Lobby` recibe `{common:[],custom:[]}` y sustituye las comunes por `Mesa #1`/`Mesa #2` con entrada 5.000.000 y pique 500.000 | El jugador ve mesas que quizá no existen y puede abrir una sala con configuración por defecto; no hay aviso de configuración salvo el estado del socket | `app/(player)/lobby/page.tsx:LobbyPage`; `components/game/Lobby.tsx:Lobby` (324-329) | `getLobbyTables` rechaza → no fabricar tarjetas; mostrar aviso + reintento. Requiere decisión de producto |
| Lista válida vacía | Mismo fallback de dos mesas; indistinguible del fallo | Un vacío legítimo (mantenimiento o sin mesas) se presenta como oferta; no se puede distinguir de un error | `components/game/Lobby.tsx:Lobby` (324-329) | `{common:[],custom:[]}` → decidir si «no hay mesas» o fallback; probar que error y vacío se distinguen |
| Solo mesas personalizadas | `common` vacío dispara igualmente el fallback de comunes, que se muestran junto a las personalizadas | Aparecen mesas comunes no configuradas; sus mínimos fijos no reflejan la configuración real | `components/game/Lobby.tsx:Lobby` (324-331) | `{common:[], custom:[vip]}` → solo vip, sin fallback |
| Salas activas en tiempo real | `rooms` de Colyseus se emparejan por `metadata.tableName`; una sala viva sustituye al placeholder del mismo nombre; ocupación `activePlayers ?? clients`; lleno por `totalReservedSeats ?? occupied`; capacidad `maxClients` antes que `max_players` de BD | Un cambio de nombre en BD deja la sala viva como «Otras mesas» duplicando la misma mesa lógica; sin `tableName` todo cae en «Otras mesas»; la capacidad puede diferir de la configurada | `components/game/Lobby.tsx:Lobby` (332-368); `components/game/LobbyParts.tsx:toTableView` | Sala viva con nombre coincidente no duplica; sala sin `tableName` no se pierde; ya probados `activePlayers`, reserved y defaults en `LobbyParts.test.tsx`; falta el emparejamiento en `Lobby.test.tsx` |
| Saldo ausente frente a cero real | Hasta `syncUser`, `userProfile` es `null` y el bloque de saldo no se muestra. Si `wallets.single()` falla o no hay fila, se guarda `balance_cents: 0` y se pinta «Tu saldo $0»; `requireBalance` usa `\|\| 0` y abre depósito | Un fallo de consulta se presenta como cuenta sin saldo y empuja a recargar; el cero real es indistinguible del fallo; sin aviso ni reintento | `components/game/Lobby.tsx:Lobby` (134-169, 200-206, 430-437) | Wallet con error → aviso, no `$0`; wallet con 0 → `$0`; wallet ausente → decisión. Ya existe `usa saldo cero cuando el perfil no tiene wallet`, que fija el comportamiento actual |

Notas adicionales confirmadas:

- La RPC que devuelve `[]` sin error no activa el fallback (`!rpcError && rpcData` acepta el array vacío, que es truthy): puede ocultar filas que sí existen en `tables`. `app/actions/admin-tables.ts:getLobbyTables` (484-488).
- `createTable` exige saldo mínimo, pero `createCustomMesa` llama a `enterNewRoom` sin `requireBalance`. `components/game/Lobby.tsx:Lobby` (270-285). No se toca.
- Un `reconnectionToken_*` obsoleto en `sessionStorage` desvía a `/play/:roomId` sin comprobar que la sala siga viva; «Cancelar» borra todos los tokens. `components/game/Lobby.tsx:Lobby` (172-188, 390-412).

**Confirmado en código:** el fallback común incondicional ante error y vacío, el silencio del error de RPC cuando el fallback funciona, el saldo 0 ante wallet ausente o con error, y las pruebas actuales que fijan el fallback. **Requiere decisión de producto:** qué mostrar ante error o vacío (aviso + reintento frente a mesas de respaldo), si el respaldo debe mantenerse, y cómo distinguir saldo ausente de cero real. No se cambió ningún acceso, reserva, mesa predeterminada ni mínimo de entrada.

**Validación ejecutada el 2026-12-13 (raíz del repo, base `111f31d`):** `jest 'PlayerDashboard.test|replays-actions.test|replays/__tests__/pages.test' --runInBand` → 3 suites, 68/68. `pnpm --filter web lint` → 0 errores, los mismos 2 avisos previos (`jest.config.mjs`, `middleware.ts`, ajenos). `tsc --noEmit` → sin errores. `pnpm --filter web test --maxWorkers=3` → 253 suites, 2.694 pruebas aprobadas, ninguna omitida (incluye las 60 de SV-01 a SV-04, intactas). `git diff --check` → limpio. `git diff --stat HEAD` → 12 archivos; los 5 de la primera entrega siguen sin commit y se añaden 7 de código/pruebas más este MD. `git status -sb` → rama `fix/beta-privacidad-perfiles` sin commits nuevos; `.coderabbit-recovery-nsdoSd/` sin tocar. Todo el diff queda local para Astra.

Ejecuta las pruebas del área tras cada cambio. Al finalizar registra resultados de:

```sh
pnpm --filter web exec jest 'PlayerDashboard.test|replays-actions.test|replays/__tests__/pages.test' --runInBand
pnpm --filter web lint
pnpm --filter web exec tsc --noEmit -p tsconfig.json
pnpm --filter web test --maxWorkers=3
git diff --check
git diff --stat HEAD
git status -sb
```

Entrega el diff local sin commit. Distingue tus archivos de los cinco preexistentes y resume lo pendiente para Astra. No inicies una tercera tanda.

## 11. Revisión de las entregas de Savant y continuación · 2026-12-13

Base `111f31d`, rama `fix/beta-privacidad-perfiles`. Revisión local del diff y segunda lectura por agente revisor. Los resultados de §9 y §10 corresponden a entregas previas, no al estado final. Las pruebas de interfaz usan servicios simulados.

| Área | Evidencia y cambios locales | Pendiente |
|---|---|---|
| SV-01/02 · NOTIF-12 | Se conservaron los destinos del jugador para `withdrawal_success`, `deposit_failed` y `withdrawal_failed` y los alias anteriores. El mapa de §9 documenta productores, no entregas. | Contrastar eventos reales, rutas y cobertura OneSignal antes de cerrar NOTIF-12. |
| SV-03 · NOTIF-01 | `NotificationCenter.tsx`: la carga inicial podía reemplazar altas en vivo. Se combinan por ID sin duplicar el contador. El UPDATE exige confirmación y usa como corte el `created_at` más reciente recibido, sin limitar «todas» a 20 filas. | No es una instantánea transaccional: verificar avisos con igual fecha, entrega tardía, reapertura real, cambios entre dispositivos y NOTIF-02. |
| SV-04 · UX-04 | `VoiceChat.tsx`: reintento con silencio administrativo sin solicitar publicación de audio. Se reprodujo un render con el token anterior al cambiar de mesa; ahora se comprueban sala y usuario antes de montar LiveKit. | Probar audio, moderación y conectividad reales. El timeout del token no diagnostica fallos posteriores de LiveKit. |
| SV-05/08 · UX-08 | `PlayerDashboard.tsx`: una respuesta inicial válida sustituye a la petición pendiente. `Lobby.tsx`: carga, error recuperable y cero real se distinguen. Sin saldo confirmado no se habilita entrada ni se sugiere recargar. Reintentar saldo no vuelve a conectar el lobby. | Verificar con sesión real. No se modificó la creación de billeteras ni la autorización del motor. |
| SV-06/07 · UX-10 | Se conserva el contrato diferenciado de listados. `ReplayListError.tsx` sustituye dos avisos duplicados; el botón solicita `router.refresh()` en la misma ruta. Las pruebas pulsan el botón y simulan una segunda consulta, no solo un remontaje manual. | Verificar en navegador con filtros; historial financiero fuera de alcance. |
| SV-08 · UX-09 | `lobby/page.tsx` y `Lobby.tsx`: se eliminaron las dos mesas ficticias. Si falla la configuración se ofrece reintento y se conservan salas reales. El vacío se anuncia tras recibir el listado en vivo y una configuración válida sin mesas. | Mantenimiento requiere una señal explícita del servidor; no se infiere de una lista vacía. |

**Validación local final:** `pnpm --filter web test --maxWorkers=3` → 253 suites, 2.700 pruebas aprobadas. TypeScript y `git diff --check` sin errores. Lint: cero errores y dos avisos previos (`jest.config.mjs`, `middleware.ts`). No hubo cambios de SQL, motor, servicios remotos ni despliegues. Sigue el **NO-GO** para beta abierta.

## 12. Voz, leído y push · diagnóstico del 2026-12-13

### 12.1. Producción: solo lectura, sin pruebas activas

- **Supabase Cloud:** última migración `20261206000000`. De 65 avisos, 36 sin `read_at`, 16 con fecha pero sin bandera `is_read=true`, ninguno con bandera positiva y fecha nula. La divergencia existe, pero no explica por sí sola que un mismo aviso reaparezca: la bandeja lee la fecha. `notifications` figura en `supabase_realtime`.
- **NOTIF-03/08:** las 49 filas de `notification_outbox` estaban en `failed`, todas al primer intento con el error de configuración ausente de `getOneSignalConfig`. Cero pendientes. Otros 16 avisos sin fila asociada; ninguno de ellos desde el 10 de diciembre. Último aviso y último fallo: 2026-12-10. La aplicación de producción de OneSignal consultada devolvió cero mensajes generales y cero de API. No se reenviaron avisos.
- **Situación actual:** el contenedor `mesa-backend` tiene `ONESIGNAL_APP_ID` y `ONESIGNAL_REST_API_KEY` no vacías y Vercel Production tiene `NEXT_PUBLIC_ONESIGNAL_APP_ID`. No se comprobaron valores, coincidencia ni validez. El ID público alternativo no es obligatorio en el motor si hay ID de servidor. No hay eventos posteriores al 10 de diciembre que acrediten éxito o fallo con el runtime actual. No reactivar en masa avisos históricos.
- **UX-04:** Vercel y motor en `674c301e`. Backend y Redis activos. Variables LiveKit, URL del motor, secreto interno y Redis presentes en Vercel; esto no comprueba conectividad. Sin solicitudes `/api/livekit` en la última hora consultable y sin errores de moderación en la muestra disponible del motor. El plan no permitió consultar 24 h. Causa remota no determinada.

### 12.2. Correcciones locales sin desplegar

| ID | Corrección | Verificación |
|---|---|---|
| NOTIF-01/02 | `20261214034732_notification_read_state.sql`: concilia filas divergentes, fija la primera lectura con hora del servidor y mantiene ambas columnas coherentes. Si solo existía la bandera, se usa la hora de conciliación. Sin operación de «marcar no leído». `social-actions.ts` filtra por titular e ID y exige confirmación. | Fallo reproducido con escritura antigua. Prueba SQL homónima registrada en `rehearse.py`: compatibilidad, fecha no manipulable, reintento, aislamiento entre usuarios y cola sin duplicados. Jest verifica sesión y cero filas. |
| NOTIF-06 | `BroadcastBanner` solicita lectura al cerrar manualmente el anuncio propio; el cierre automático solo lo oculta en la sesión. `NotificationCenter` escucha UPDATE por titular y no deshace una lectura por un evento antiguo. | Jest con eventos simulados. Si no hay confirmación remota, el descarte local no garantiza persistencia. |
| NOTIF-09 / UX-12 | `OneSignalPushOptIn`: permiso concedido no equivale a suscripción. Ofrece activación explícita hasta disponer de `optedIn` e ID, escucha cambios, reutiliza la inicialización y ordena los cambios de identidad. | SDK simulado: permiso previo, solicitud sin concesión, reintento, suscripción tardía y cambio de cuenta. No prueba entrega real. |
| UX-04 | `VoiceChat` diferencia fallos HTTP, desconexión, error del SDK y denegación de micrófono. Ignora eventos tardíos de otra conexión y permite reintento manual. La ruta documenta TTL de 5 minutos; mantiene 403 para denegación y sala no encontrada en la autorización interna. | Pruebas de eventos, reintento y conservación de audio entrante con micrófono denegado. |

**Validación:** ensayo SQL desde esquema local `20261204000000` con restauración correcta, no ensayo sobre datos de producción. Web: 253 suites, 2.711 pruebas aprobadas, TypeScript correcto y lint con los dos avisos anteriores. Motor: 5 pruebas dirigidas de OneSignal y dispatcher. No se modificó el motor.

**Pendientes de verificación con autorización específica:** una invitación nueva entre cuentas de prueba con suscripción confirmada; seguir su paso por bandeja, outbox, aceptación del proveedor y recepción en dispositivo. Verificar la lectura del mismo ID tras reabrir y desde otro dispositivo. Reproducir voz al entrar y reconectar en mesa de prueba, registrar solo estado HTTP y fase del fallo. No confundir aceptación con entrega. Quedan abiertos el socket, productores duplicados, eventos sin productor, preferencias y cobertura completa de §8.2. Mantener **NO-GO**.

## 13. NOTIF-04/05 — 2026-12-14 · validado en local, sin desplegar

- **NOTIF-05:** `apps/web/src/hooks/useNotificationSocket.ts` y `utils/supabase/env.ts` envían `auth.accessToken` solo con sesión coincidente y destino HTTPS configurado (HTTP solo en loopback). Rotan la conexión al renovar el token, vuelven a registrar sin ID en cada conexión y desconectan al salir. El socket transporta difusiones; la bandeja sigue en Realtime. Pendiente verificar `NEXT_PUBLIC_SOCKET_URL` y la conexión real en producción.
- **NOTIF-04:** `apps/web/src/app/actions/social-actions.ts` deja solicitud y aceptación a los triggers de amistad. `supabase/migrations/20261214133120_notification_producers.sql` hace que la RPC antigua consulte el aviso por `friendshipId` sin reinsertar. En recargas y retiros el rechazo tenía dos productores: se conserva `*_failed` con `requestId`. Los avisos iniciales de jugador y administrador tienen destinatarios distintos y se conservan. Sin cambios de saldo ni reenvío histórico.
- **Pruebas:** regresiones en `useNotificationSocket.test.tsx`, `social-actions.test.ts` y `supabase/tests/20261214034732_notification_read_state.test.sql`. Se reprodujo la duplicación de solicitud antes del cambio. Después: 253 suites web, 2.712 pruebas aprobadas, TypeScript limpio, lint sin errores (dos avisos previos), ensayo SQL y restauración correctos.
- **Producción:** sin migración ni despliegue. Prueba con dispositivos de invitación, lectura y voz aplazada por el usuario. No se enviaron avisos. Quedan pendientes la cobertura de los demás eventos, la entrega efectiva y la verificación del socket. **NO-GO**.

## 14. NOTIF-07/12 y BUG-02 parcial — 2026-12-14 · solo local

La matriz de §8.2 es el diagnóstico inicial. `supabase/migrations/20261214133855_player_notification_events.sql` añade estos productores. Una fila en `notification_outbox` prueba **encolado**, no aceptación de OneSignal ni recepción. No hay reenvío histórico.

| Evento y causa | Productor y destino comprobados en local |
|---|---|
| `transfer_received`: solo se publicaba por Redis | INSERT de `player_transfers` (mesa o billetera), una vez por operación. Solo receptor, `/wallet`, sin importe ni contraparte. No cambia las RPC financieras; si falla la escritura del aviso se revierte también la operación. |
| `support_reply`, `issue_reply`: el socket no proporciona bandeja persistente | Mensaje administrativo de chat o actualización de caso → titular del ticket. «Abrir» lleva a la lista de chats o a «Mis reclamos». Sin texto del caso en la notificación. |
| `sanction_applied`, `sanction_revoked`, `account_banned`, `account_unbanned`: sin productor | Alta, revocación o cambio efectivo de bloqueo → cuenta afectada. Sin motivo, sala ni identidad administrativa. No hay evento por expiración automática. |
| `admin_message`: RPC sin consumidor y sin MFA obligatorio | **Usuarios → Mensaje** en escritorio y móvil, destinatario individual, MFA en acción y SQL, auditoría sin texto. Máximo 10 por minuto por admin y uno por destinatario y admin por minuto. Solo la bandeja contiene el texto; el dispatcher recibe un aviso genérico. |

- **Seguridad:** se reprodujo la suplantación por `from_admin=true` y se restringieron las escrituras directas de mensajes, tickets y sanciones. El primer mensaje del jugador sigue siendo directo, solo sobre ticket propio pendiente. Administración responde por RPC; se exige AAL2 también en `notify_admins`. BUG-02 sigue parcial: consolidar alta de ticket y primer mensaje en una RPC atómica y revisar adjuntos y contadores.
- **Web:** `app/actions/admin-broadcast.ts`, `(admin)/admin/users/page.tsx`, `components/admin/UserMessageControl.tsx`, `NotificationCenter.tsx` y `SupportChat.tsx` bajo `apps/web/src`. Se incorporaron destinos de billetera para pendientes, completados y `balance_adjustment`; la proyección push del ajuste excluye saldo, importe y motivo.
- **Pruebas:** `supabase/tests/20261214133855_player_notification_events.test.sql`, `20261205000000_safe_player_transfers.test.sql` y `supabase/rehearsal/rehearse.py`. Se verificaron denegaciones, rol/MFA, privacidad del payload, reintento de transferencia y dos sesiones `dblink` compitiendo por el mismo aviso. Ensayo SQL y restauración correctos. Web: 253 suites, 2.723 pruebas, TypeScript limpio, lint sin errores y dos avisos previos. Motor: 5 pruebas de dispatcher/OneSignal con dobles.
- **Pendiente:** revisar y desplegar la migración antes de habilitar la nueva web. No hubo cambios remotos, envíos reales ni comprobación visual en navegador. Verificar permisos y destino en dispositivos, voz y push. NOTIF-08 (antigüedad), preferencias, bandeja administrativa y demás pendientes de §8 siguen abiertos. **NO-GO**.

## 15. Soporte, vigencia de push y bandeja administrativa — 2026-12-14

**Estado: implementado y probado en local. Sin commit, migración remota, envío real ni despliegue.** Esta sección actualiza los pendientes de §14.

| ID | Causa y cambio | Archivos principales |
|---|---|---|
| BUG-02 | El alta en dos escrituras dejaba tickets sin mensaje. `create_support_ticket` guarda ambos o ninguno; se retiran las escrituras directas de tickets, mensajes y metadatos. Las RPC derivan el remitente, verifican titular y estado, y exigen MFA al admin. El chat recupera el borrador si no se confirma el envío. | `supabase/migrations/20261214135834_support_atomic_ticket.sql`, `apps/web/src/app/actions/support.ts`, `components/SupportChat.tsx` |
| BUG-02 · adjuntos | `register_support_attachment` valida propietario del objeto, ruta, ticket abierto, tamaño y MIME declarado en Storage. Serializa registro y contador con el cierre. Solo se firma un adjunto registrado y autorizado por RLS, por 5 minutos. Si falla el registro tras subir el archivo puede quedar un objeto huérfano; no se autoriza su firma. | Misma migración y acción. Storage simulado, no se comprobó el servicio remoto. |
| NOTIF-08 | Se podían recuperar entregas obsoletas. `claim_notification_outbox` omite invitaciones desde 15 minutos y otros avisos desde 24 horas, usando la fecha más antigua entre bandeja y cola. Estado terminal `skipped` con motivo `expired` o `muted`, sin consumir intentos. Conserva reservas vigentes, aceptados y fallos históricos. No limita el tiempo de entrega una vez aceptado por el proveedor. | `supabase/migrations/20261214135829_push_delivery_preferences.sql` |
| NOTIF-09 | **Perfil → Notificaciones push** permite configurar 10 categorías por cuenta. RLS limita lectura y cambios al titular. Se verifica la respuesta al guardar. Sin preferencia se conserva el envío habitual. Reactivar no reenvía el atraso silenciado. No afecta la bandeja, los permisos del dispositivo ni envíos ya reservados. | Misma migración, `apps/web/src/app/(player)/profile/page.tsx` y `_components/ProfileSections.tsx` |
| NOTIF-10 | **Avisos personales** muestra los últimos 20 avisos propios del admin y sus pendientes, sin mezclar recibos de difusión. Una suscripción Realtime para ambos tamaños, lectura confirmada y rutas fijas para depósitos y retiros. | `apps/web/src/app/(admin)/admin/layout.tsx`, `components/admin/admin-inbox.tsx`, `components/admin/shell/top-bar.tsx` |

**Validación.** Se reprodujo la entrega de avisos vencidos y el falso envío del primer mensaje. `supabase/rehearsal/rehearse.py` integra `20261214135829_push_delivery_preferences.test.sql` y `20261214135834_support_atomic_ticket.test.sql`; se adaptó `20261214133855_player_notification_events.test.sql` al alta por RPC. Ensayo SQL completo y restauración aprobados. Web: 253 suites, 2.732 pruebas; TypeScript sin errores, lint con dos avisos previos. Motor: 5 pruebas simuladas del dispatcher y OneSignal. Chromium con componentes aislados y datos simulados a 375 y 1280 px: preferencias al recargar, enlace a depósitos y contador tras leer. No equivale a una sesión autenticada contra Supabase.

**Antes de publicar:** coordinar migración y web porque el cliente anterior inserta tickets directamente y la nueva política lo impide. Comprobar políticas reales de Storage y adjuntos antiguos, revisar el límite de antigüedad, verificar push entre dos cuentas y voz con dispositivos. Siguen pendientes observabilidad del dispatcher, alertas operativas y cola heredada. **NO-GO**.

## 16. Observabilidad, NOTIF-11, BUG-01 y correcciones de revisión — 2026-12-14

**Estado: implementado y validado en local sobre `fix/beta-privacidad-perfiles` (base `111f31d`). Sin commit, migración remota, envío real ni despliegue.**

| ID / Hallazgo | Causa y cambio | Archivos principales |
|---|---|---|
| NOTIF-08 / OPS-09 | El dispatcher podía reservar avisos sin credenciales OneSignal y no había supervisión independiente. Se suspenden reservas sin configuración válida, `monitor_notification_delivery()` vigila cada minuto y agrupa alertas críticas hacia la bandeja admin (excluidas de `notification_outbox` para no realimentar fallos), y `AlertService.signalCritical` envía señal mínima opcional a `OPS_ALERT_WEBHOOK_URL` sin datos privados. | `supabase/migrations/20261214144134_notification_health.sql`, `apps/game-server/src/services/notification-dispatcher.ts`, `AlertService.ts`, `onesignal.ts`, `.env.example` |
| NOTIF-11 | Ruta heredada VAPID/BullMQ en paralelo a OneSignal. Se retiran `push-notifications.ts` y `push.worker.ts` (y sus tests), conservando la cola del ledger. | `apps/game-server/src/index.ts`, `services/socket.ts` |
| BUG-01 / BUG-04 | Sin botón uniforme ni cuotas dedicadas de beta. «Reportar bug» en dashboard, lobby y mesa activa envía `beta_bug` solo con origen fijo y texto voluntario; la migración aplica cuota 3/10 min por cuenta con bloqueo transaccional, reintento idempotente y rechazo de referencias adicionales. Filtro «Solo bugs de beta» (`/admin/consultas?beta=1`). | `supabase/migrations/20261214144932_beta_bug_report_limits.sql`, `apps/web/src/components/player/bug-report.tsx`, `components/game/game-header.tsx`, `app/actions/support.ts`, `app/actions/admin-issues.ts`, `app/(admin)/admin/consultas/page.tsx` |
| Review (bloqueante) · Socket.IO AAL2 | `/support` validaba rol admin pero no exigía MFA AAL2 como RLS y las acciones web. `SupabaseService.getSocketIdentity` lee el claim `aal` únicamente tras validar el token en Supabase Auth y comprobar `sub`; `/support` y `canAccessSupportTicket` exigen `aal === 'aal2'` para `admin`. | `apps/game-server/src/services/SupabaseService.ts`, `apps/game-server/src/services/socket.ts` |
| Review (bloqueante) · Mute en voz | Reintentar LiveKit reactivaba `audio={true}` aunque el jugador hubiera silenciado su micrófono. Se conserva `isSelfMuted` entre desconexiones y reintentos (`audio={!isAdminMuted && !isSelfMuted}`). | `apps/web/src/components/VoiceChat.tsx` |
| Review (major) · Push al entrar a mesa | `OneSignalPushOptIn` cerraba sesión de OneSignal al desmontar, desvinculando el push al navegar a `/play/[id]`. Se mantiene el vínculo al desmontar y solo se desvincula al cambiar de cuenta o cerrar sesión explícitamente. | `apps/web/src/components/OneSignalPushOptIn.tsx` |
| Review (major) · Cierre de sesión bloqueado | Un `client.login()` pendiente retenía `logoutOneSignalUser()` en la cola de identidad. El cierre de sesión ya no espera un `login()` en curso y el `login()` tardío desvincula al resolverse si ocurrió un logout. | `apps/web/src/components/OneSignalPushOptIn.tsx` |
| Review (major) · Adjuntos en chat | `SupportChat` descartaba `attachments` del historial y no ofrecía descarga. Ahora muestra adjuntos persistidos (y recarga ante `support:attachment-added`) y abre cada archivo con URL firmada (`getSupportAttachmentUrl`) en vista admin y jugador. | `apps/web/src/components/SupportChat.tsx` |
| Review (major) · Huérfanos en Storage | Si fallaba `register_support_attachment`, el archivo quedaba huérfano en `support-attachments`. Se limpia en best-effort con `createAdminClient().storage.from('support-attachments').remove([storagePath])` sin relajar las políticas RLS de `storage.objects`. | `apps/web/src/app/actions/support.ts` |

**Validación local (2026-12-14):**
- **SQL (`rehearse.py --restore-drill`):** 12 migraciones aplicadas sobre el esquema local de referencia (`20261204000000`), 27 archivos de prueba SQL aprobados (incluidos `notification_health` y `beta_bug_report_limits`, ajustando en este último el snapshot MVCC de la cuenta 2) y simulacro `pg_dump -Fc` / `pg_restore` verificado.
- **Web:** 253 suites, 2.740 pruebas aprobadas (0 omitidas); TypeScript sin errores; `eslint` sin errores (los 2 avisos previos en `jest.config.mjs` y `middleware.ts`).
- **Motor:** TypeScript sin errores; Vitest: 47 archivos aprobados, 1 omitido (1.774 pruebas aprobadas, 1.873 omitidas, 0 fallos; las omitidas previas no cuentan como verificadas).

**Pendientes:** commitear y abrir PR en GitHub (con permiso del usuario) para revisión CodeRabbit en nube; validar en remoto con dump actualizado y pruebas en dos dispositivos reales (push, lectura, voz y webhook); definir bloqueadores de producto pendientes (SEG-06/economía demo, AUTH-01..04, UX-01..03). **NO-GO**.

## 17. Acceso sin fricción móvil/escritorio (UX-01, UX-02, UX-03 y UX-13) — 2026-12-14

**Estado: implementado y validado en local sobre `fix/beta-privacidad-perfiles` (base `111f31d`). Sin commit ni despliegue.**

| ID | Causa y cambio | Archivos principales |
|---|---|---|
| UX-01 | Safari en iOS exigía instalar la PWA (`mandatory: env.isIOS`) y tener `PushManager`, impidiendo entrar a la mesa. Ahora `app` y `push` son opcionales también en iOS: se puede jugar directo desde Safari y la instalación queda como recomendación opcional para avisos push. | `apps/web/src/lib/browser-requirements.ts`, `apps/web/src/components/game/RequirementsGate.tsx` |
| UX-02 | Rechazar o no disponer de micrófono, WebRTC, audio, notificaciones o push bloqueaba la mesa. Solo quedan como obligatorios los cuatro requisitos técnicos indispensables: `https`, `browser` (no in-app), `websocket` y `storage`. `RequirementsGate` etiqueta los opcionales y no muestra el botón de permisos cuando solo falta un requisito técnico indispensable. | Mismos archivos |
| UX-03 | `play/[id]/page.tsx` conectaba a Colyseus antes de montar `RequirementsGate`, y `Lobby.tsx` creaba salas o navegaba sin comprobar el entorno, pudiendo reservar asientos bloqueados. Ahora `RequirementsGate` envuelve `GameRoomSession` antes de ejecutar `joinRoom`, y `Lobby.tsx` comprueba `getBlockingBrowserRequirements()` antes de crear sala o navegar a `/play/[id]`. | `apps/web/src/app/play/[id]/page.tsx`, `apps/web/src/components/game/Lobby.tsx` |
| UX-13 | Los umbrales declarados de núcleos/memoria/heap bloqueaban dispositivos modestos. Pasan a advertencia no bloqueante (`mandatory: false`). | `apps/web/src/lib/browser-requirements.ts` |

**Validación local:** pruebas unitarias e integración simulada en `browser-requirements.test.ts`, `RequirementsGate.test.tsx`, `useRequirementCheck.test.tsx`, `Lobby.test.tsx` y `play/[id]/__tests__/page.test.tsx` (149/149); suite web completa (253 suites, 2.745 pruebas aprobadas, 0 omitidas), `eslint` (0 errores, 2 avisos previos) y `tsc --noEmit` sin errores. **Pendiente:** validar en teléfonos físicos (Safari iOS sin instalar, Android Chrome con micrófono y avisos rechazados, y navegador interno de Instagram/Facebook). Sigue el **NO-GO** (quedan abiertos `AUTH-01..04`, `ECO-01..06` / `SEG-06` y `OPS-01..03`).

## 18. Apertura controlada, alta completa, Turnstile fail-closed y reenvío OTP (AUTH-01, AUTH-02, AUTH-04 y AUTH-05) — 2026-12-14

**Estado: implementado y validado en local sobre `fix/beta-privacidad-perfiles` (base `111f31d`). Sin commit, migración remota ni despliegue.**

| ID | Causa y cambio | Archivos principales |
|---|---|---|
| AUTH-01 | Sin interruptor explícito server-side de apertura beta. Se crea `beta-registration.ts` controlado por `BETA_REGISTRATION_MODE` (`open`, `closed` o `invite_only` con `BETA_INVITE_CODES` comparados en tiempo constante; cualquier valor inválido falla cerrado) y se exige en `registerPlayer`, `completeGoogleRegistration` y reenvío de registro. | `apps/web/src/lib/security/beta-registration.ts`, `apps/web/src/app/(auth)/auth-actions.ts`, `.env.example` |
| AUTH-02 | `handle_new_user()` omitía `full_name` y `avatar_url`, provocando redirección al formulario de completar perfil tras el OTP. La migración `20261214153000_complete_player_signup_profile.sql` persiste `username`, `full_name` y `avatar_url` en el alta (forzando `role='player'`) y completa campos faltantes en `sync_my_auth_profile()`; `registerPlayer` garantiza avatar por defecto `'as-oros'`. | `supabase/migrations/20261214153000_complete_player_signup_profile.sql`, `supabase/tests/20261214153000_complete_player_signup_profile.test.sql`, `supabase/rehearsal/rehearse.py`, `apps/web/src/app/(auth)/auth-actions.ts` |
| AUTH-04 | `verifyTurnstile` devolvía éxito si faltaba `TURNSTILE_SECRET_KEY` y no acotaba errores HTTP/red. En `NODE_ENV=production` ahora falla cerrado sin secreto y en todos los entornos aplica timeout de 8 s y captura fallos HTTP/red/JSON devolviendo error seguro. Pendiente confirmar Redis distribuido en Vercel (OPS-01) antes de endurecer el fallback de `enforceRateLimiting`. | `apps/web/src/lib/security/turnstile.ts` |
| AUTH-05 | «Reintentar envío» en las pantallas de verificación OTP no ejecutaba ninguna acción y no permitía corregir el número. Se añade la acción `resendOtp` (validación E.164, `shouldCreateUser: false`, cuota por IP y espera de 60 s por teléfono) y el componente `OtpResendControl` (temporizador de 60 s, avisos accesibles y enlace «Cambiar número») en las cuatro pantallas de verificación. | `apps/web/src/app/(auth)/auth-actions.ts`, `apps/web/src/components/auth/OtpResendControl.tsx`, páginas `verify` de registro, login, dispositivo y recuperación |

**Validación local:**
- **SQL (`rehearse.py --restore-drill`):** 13 migraciones aplicadas sobre el esquema local `20261204000000`, 28/28 pruebas SQL aprobadas (incluida `20261214153000_complete_player_signup_profile.test.sql`) y simulacro `pg_dump -Fc` / `pg_restore` verificado.
- **Web:** 255 suites, 2.755 pruebas aprobadas (0 omitidas); `eslint` sin errores (2 avisos previos) y `tsc --noEmit` sin errores.

**Pendientes:** probar alta completa end-to-end contra Supabase Auth + proveedor SMS real (AUTH-03), validar `TURNSTILE_SECRET_KEY` y Redis distribuido en Vercel (OPS-01), y decidir arquitectura/parámetros de economía demo (`ECO-01..06` / `SEG-06`). Sigue el **NO-GO**.

## 19. Revisión de Astra y del PR #4 — 2026-12-14

**Estado:** correcciones locales sobre `c7652cc` (`fix/beta-privacidad-perfiles`). Sin migraciones nuevas, cambios remotos ni despliegues en este bloque. El PR sigue abierto; el resultado local no sustituye a CI ni a una verificación en producción. **NO-GO**.

| ID | Causa y corrección local | Archivos principales y regresión |
|---|---|---|
| AST-01 | El socket conservaba la autorización inicial indefinidamente. Se toma `exp` del JWT validado y asociado al usuario, se exige AAL2 al admin y se desconecta al vencer. Se verifica también al entregar eventos, aunque se retrase el temporizador. | `apps/game-server/src/services/{SupabaseService,socket}.ts` y pruebas: claims inválidos, lectores vencidos, expiración durante una operación y una sola entrega al admin presente en dos canales. |
| AST-02 | Agotar el plazo del SDK se interpretaba como identidad confirmada. Solo la operación real puede confirmarla; las operaciones tardías vuelven a consultar la cuenta deseada. El cierre invalida también una inicialización pendiente. | `OneSignalPushOptIn.tsx` y pruebas: cambio de cuenta, inicio y cierre tardíos, cierre durante inicialización. |
| AST-03 | Al recargar `/play` no había cliente en memoria para cerrar la sesión push persistente. Se recupera el SDK sin solicitar permisos y se limita la espera del cierre. | `OneSignalPushOptIn.tsx` y pruebas de recarga y cierre. No implica confirmación de entrega en un dispositivo real. |
| AST-04 | Faltaba `inviteCode` en los formularios de registro por celular y finalización con Google. Ambos envían el campo, opcional en registro abierto; el servidor decide si lo exige. | `register/player/{page,complete/page}.tsx` y `AuthShell.test.tsx`: `FormData` en ambos flujos. |
| AST-05 | Los clientes de soporte usaban un token fijo y no retomaban la consulta tras reconectarse. Se comparte la suscripción a Auth, se descartan sesiones ajenas y se repite `support:join` al conectar. | `use-support-socket.ts`, `SupportChat.tsx`, `admin/SupportConversationList.tsx` y pruebas de rotación, desconexión y reingreso. |
| AST-06 | El aviso de micrófono seguía visible tras activarlo. Se limpia al confirmar la activación de esa sesión, sin alterar la preferencia de silencio. | `VoiceChat.tsx` y prueba de recuperación tras denegar el permiso. |
| AST-07 | Los 2.000 caracteres no incluían el prefijo de origen. El límite del campo ahora descuenta el prefijo exacto. | `player/bug-report.tsx` y `GameHeader.test.tsx`: envío al límite desde Inicio, Lobby y Mesa; cierre y reapertura durante un envío pendiente. |

**Revisión del PR:** CodeRabbit terminó con 20 comentarios en línea sobre la rama publicada. Además de los solapamientos con AST, se corrigió la salida explícita de `RequirementsGate` (limpia solo la sesión de esa mesa), la lectura recibida por `NotificationCenter` antes de completar la carga inicial, la conservación de adjuntos ante respuestas tardías y la difusión del envío confirmado aunque se cambie de consulta. Se reforzó la prueba del reintento de soporte.

**CI:** el `Quality Gate` remoto falló en `Web coverage gate` por una prueba dependiente del entorno, no por los umbrales. CI fija el puerto 2567; `useNotificationSocket.test.tsx` esperaba el puerto de reserva 2568. La prueba ahora aísla y restaura la variable. Sin modificar puertos de producción ni umbrales.

**Validación local:** web con variables de CI y cobertura: 255 suites, 2.773 pruebas aprobadas (99,51 % líneas, 93,50 % ramas, 98,84 % funciones). TypeScript web y motor sin errores. ESLint web: cero errores y los dos avisos previos. Ensayo SQL desde `20261204000000`: 28/28 y restauración `pg_dump` / `pg_restore` correctas.

**Motor, ejecución final con cobertura:** `pnpm --filter game-server test:coverage --maxWorkers=3` terminó en 295,95 s. 47 archivos aprobados y 1 omitido; 1.775 pruebas aprobadas y 1.873 omitidas. Se superaron los umbrales: 90,86 % de sentencias, 87,53 % de ramas, 90,31 % de funciones y 94,47 % de líneas.

**Pendientes del PR:** priorizar la idempotencia de `create_support_ticket` si se pierde la confirmación del primer mensaje. Revisar sincronización de PIN tras un fallo parcial, limpieza de Storage sin cookies, compatibilidad de rutas antiguas, historial parcial cuando fallan los adjuntos, apertura si el navegador bloquea la ventana y prueba de respuesta tardía del dashboard. Dos avisos no se reproducen en el esquema ensayado: se conserva la política `Players can view their own messages` y `game_replays` tiene valores predeterminados para `round_number`, `pot_breakdown` y `final_hands`. No se han cerrado hilos en GitHub.

**Antes de publicar:** repetir CI sobre los cambios publicados, comprobar en dispositivos reales la desvinculación push, cambio de cuenta, voz y reconexión de soporte. Siguen pendientes `ECO-01..06` / `SEG-06` y las verificaciones remotas de §18.

## 20. Pendientes de la revisión del PR #4 — 2026-12-14

**Alcance:** continuación local de §19 en `fix/beta-privacidad-perfiles`, sobre `c7652cc`. Los comentarios se contrastan con el código y las pruebas; no se marcan como resueltos en GitHub antes de publicar y comprobar la rama.

| Área | Corrección y evidencia |
|---|---|
| AUTH-08 · PIN y perfil | Si Auth ya guardó el PIN y la RPC falló, `setPlayerPin` permite reintentar `sync_my_auth_profile` ante el código exacto `same_password`. Cualquier otro error de Auth detiene el flujo. Solo se completa la sesión cuando se confirma el perfil. Regresión en `otp-and-pin-actions.test.ts` para el fallo parcial y el segundo intento. |
| Dashboard | `PlayerDashboard.test.tsx` comprueba que la respuesta tardía no se consume tras desmontar, sin depender de que React registre un error en consola. |
| BUG-02 · primer mensaje | `20261214185003_support_ticket_retry.sql` añade `first_message_id` al ticket. Si el alta se confirmó pero se perdió la respuesta, el mismo jugador con el mismo ID y texto normalizado recupera el recibo original. No se vuelve a insertar. Se rechazan otros titulares y textos, y tickets históricos sin referencia inequívoca. `20261214185003_support_ticket_retry_races.test.sql` reproduce dos altas simultáneas con `dblink`, además de reintentos tras respuestas y cierre. |
| Soporte · Storage | `app/actions/support.ts` usa un cliente de servicio sin cookies únicamente para comprobar y limpiar objetos huérfanos. Si la comprobación falla o existe la fila, no borra el objeto. La firma temporal admite rutas históricas seguras y registradas sin ampliar RLS. |
| Soporte · historial y apertura | Si falla la consulta de adjuntos, se conservan los mensajes. `SupportChat.tsx` ofrece un enlace firmado de respaldo cuando el navegador bloquea la ventana; descarta respuestas de otra conversación. Pruebas en `support-actions.test.ts` y `SupportChat.test.tsx`. |

**Validación final local:** web con las variables de CI: 255 suites, 2.791 pruebas aprobadas; cobertura de líneas 99,51 %, ramas 93,49 %, funciones 98,84 %. TypeScript web limpio; ESLint sin errores y con los dos avisos previos. Ensayo desde el esquema local `20261204000000`: 14 migraciones, 29 pruebas SQL y simulacro de restauración correctos. El motor no cambió desde §19; sus resultados corresponden a ese bloque.

**Relevo:** cerrados en local los pendientes de código enumerados en §19. Sin commit, push, resolución remota de hilos, migraciones remotas ni despliegue. Incluir el hook de soporte y los archivos SQL nuevos al preparar el commit; excluir `.coderabbit-recovery-nsdoSd/`. Pendientes la revisión de la rama publicada y CI, validación real de Auth/SMS, Storage histórico y dos dispositivos (push, lectura, voz y Safari). Sigue el **NO-GO**. Próximo bloque: decidir con el usuario el aislamiento de la economía demo y sus reglas antes de implementar `ECO-01..06` y `SEG-06`.

## 21. Revisión del cierre de §19–20 · 2026-12-14

**Inventario completo, cierre pendiente.** En `fix/beta-privacidad-perfiles`, HEAD y referencia local de origin en `c7652cc`, 29 rutas modificadas y 3 nuevas del bloque. Índice vacío. La carpeta de recuperación preexistente queda fuera. Propuesta de commits por intención, con las pruebas junto al cambio y sin partir archivos compartidos.

| Asunto propuesto | Rutas | Alcance |
|---|---:|---|
| `test(web): aísla la URL del socket y verifica el desmontaje del panel` | 2 | Pruebas de `useNotificationSocket` y `PlayerDashboard`. |
| `fix(supabase): haz idempotente el alta del ticket de soporte` | 3 | Nuevos `M/20261214185003_support_ticket_retry.sql` y `supabase/tests/20261214185003_support_ticket_retry_races.test.sql`, junto con `supabase/rehearsal/rehearse.py`. |
| `fix(game): valida la vigencia de cada socket antes de entregar avisos` | 4 | `SupabaseService`, `socket` y sus dos pruebas. |
| `fix(web): renueva la sesión de soporte y protege los adjuntos` | 7 | Nuevo `W/components/use-support-socket.ts`, `SupportChat`, `SupportConversationList`, acción `support.ts` y tres pruebas. |
| `fix(auth): envía la invitación y permite resincronizar el PIN` | 5 | Ambas páginas de alta, `auth-actions.ts`, pruebas de PIN y `AuthShell`. |
| `fix(web): sincroniza la identidad push y conserva las lecturas` | 4 | `OneSignalPushOptIn`, `NotificationCenter` y sus pruebas. |
| `fix(web): corrige la salida de mesa, el aviso de voz y los reportes` | 6 | Página de partida, `VoiceChat`, `bug-report` y pruebas de página, voz y `GameHeader`. |
| `docs(product): registra la revisión y la propuesta de economía demo` | 1 | Este seguimiento, incluidos §19–20. |

Los ocho asuntos pasaron `pnpm exec commitlint` y cubren 32 rutas. Se verificaron los tres archivos nuevos por separado y `git diff --check` pasó para los cambios rastreados.

**Tres casos abiertos de soporte.** Las pruebas existentes dirigidas pasaron en local (Jest 68/68 con puerto de CI, Vitest 5/5 con tres trabajadores). Pruebas temporales adicionales con dobles, retiradas tras el diagnóstico, mostraron lo siguiente.

1. **Aviso de alta.** Si la consulta aún no existe al cargarla, al confirmar el primer mensaje `SupportChat.tsx` cambia de estado a pendiente. Esto recrea `listen` y `use-support-socket.ts` desconecta una vez tras emitir. En una simulación independiente de `G/services/socket.ts`, el admin recibió el evento con el emisor conectado y ninguno si se desconectó durante la autorización. Riesgo de perder el aviso en vivo, sin evidencia de pérdida del ticket. Falta probar ambos extremos juntos. Mantener estable la conexión y volver a unirse al ticket una vez persistido, conservando caducidad, AAL2 y cambio de cuenta.
2. **Historial tardío.** En `SupportChat.tsx`, una respuesta inicial anterior al mensaje en vivo reemplazó la lista y el mensaje dejó de verse. Combinar por ID y reconciliar los mensajes optimistas con el recibo.
3. **Estado de otra conversación.** Al cambiar a una consulta nueva, una respuesta tardía de `fetchStatus` con la anterior finalizada ocultó el campo de envío. Descartar respuestas obsoletas por conversación.

Antes del cierre, fijar estas regresiones con TDD, corregir y volver a validar. Revisar también los tipos generados en `W/types/supabase.ts` al sincronizar el esquema (faltan `first_message_id` y `create_support_ticket`). Las cifras completas de §19–20 corresponden a la sesión anterior. No se repitió la campaña 41/41.

**SQL y publicación.** Se ensayaron las 14 migraciones sobre el esquema local `20261204000000` en PostgreSQL temporal sin datos reales y se consultó el catálogo. Se mantienen la lectura propia de mensajes y los tres valores predeterminados de replays de §19. Sin nueva migración, cambios de implementación, commit, push ni despliegue. Los 20 comentarios son los registrados en el relevo. Los hilos y el Quality Gate siguen pendientes de publicación y verificación remota.

## 22. ECO-01–06 y SEG-06 · propuesta P0 del 2026-12-14

**Pendiente de aprobación.** Solo análisis y documentación. Ningún entorno creado ni parámetro activado.

### Aislamiento y bloqueo antes de emitir fichas

- **ECO-02.** Recomiendo un proyecto Supabase exclusivo. Compartir base exigiría separar cada saldo, referencia, RPC, cola y consulta de conciliación. Preparar una base reproducible de solo esquema, revisar funciones, permisos, Storage y datos mínimos de configuración y ensayar desde cero. Las migraciones antiguas solas no reconstruyen el esquema. No copiar cuentas, objetos ni movimientos. Presupuestar y probar por separado Auth/SMS, copias y recuperación.
- **Identidad del entorno.** Vincular proyecto, modo y campaña en configuración protegida de BD. Web y motor deben comprobar que coinciden con su destino esperado. Si falta configuración o difieren, bloquear nuevas operaciones y entradas. Separar dominios, sesiones, claves, Storage, Redis (incluidos `wallet_credit` y BullMQ `ledgerProcessing`), notificaciones y copias. Corregir el origen fijo de `W/lib/security/csp.ts`. Probar una configuración cruzada deliberada en local.
- **SEG-06.** El catálogo local migrado conserva privilegios de escritura de `authenticated` y políticas de actualización de la billetera propia e inserción en `transactions`, `deposit_requests` y `withdrawal_requests`. Es un riesgo P0 independiente del descuadre. Sin modificar saldos ni comprobar producción. Retirar escrituras directas y privilegios innecesarios, incluido truncado, sobre esas tablas y `ledger`. RLS cerrada por defecto, RPC con permisos mínimos y control interno incluso en funciones privilegiadas. Restringir `record_ledger_entry` heredada y las operaciones genéricas de `process_ledger_entry` para que no permitan saltarse los límites de emisión.
- **ECO-03/04 y P2P.** Deshabilitar rutas, menús, enlaces y acciones de jugador y admin, carga de comprobantes en el bucket `deposits`, captura de datos bancarios, aprobaciones y espera por depósito en `WaitingRoom.ts`. Denegar en SQL incluso a clientes antiguos. Cubrir `wallet.ts`, `withdrawals.ts`, `admin-wallet.ts`, `process_admin_transaction`, `transfer.ts`, `TransferCommand.ts`, las dos RPC de transferencia y la firma antigua. Bloquear aun con `allowed_user_ids` o bandera activada. Conservar liquidaciones propias del juego, incluidos pique, banda y deudas.
- **Ajustes y premios.** Bloquear ajustes manuales, compensaciones de disputas y soporte, y `claim_bonus` (bono mensual por actividad). Conservar pozos, reembolsos y comisión solo en fichas. Si se aprueba compensar incidencias, exigir una RPC demo específica con AAL2, tope, motivo y referencia única por incidente. Mantener Admin Blindness y E-008 cerrado.

### Emisión propuesta y experiencia del jugador

- **ECO-01.** El alta de `20261214153000` crea la billetera a cero antes de verificar la cuenta. Tras verificar identidad, perfil, rol jugador y elegibilidad, asegurar automáticamente el abono antes del lobby, recuperable en accesos posteriores. Propuesta de 500.000 fichas (50.000.000 unidades internas, diez entradas comunes). Usar unidad demo explícita y tipos propios para bienvenida y recarga. Adaptar el validador de la RPC, filtros de historial de `wallet.ts`, `wallet-movements.ts` y `WalletSync.ts`.
- **Recarga gratuita.** Propuesta de 250.000 fichas a solicitud si el saldo confirmado es inferior a 50.000, máximo una por cuenta en 24 horas móviles según reloj SQL, sin acumulación de turnos. Fuera de mesa, sin asiento reservado, liquidación ni recuperación pendiente. Coordinar con la reserva de asiento y respetar los 60 s. Añadir cuota de solicitudes y un límite global de emisión con alerta y pausa.
- **Atomicidad.** Derivar usuario de sesión e importe de campaña. Una RPC por operación, con el mismo bloqueo por usuario del ledger. Recuperar el recibo de la misma solicitud antes de reevaluar saldo o plazo. Referencia única por campaña y jugador para bienvenida, y por número de recarga asignado en BD para las siguientes. Vincular la clave de reintento al recibo, rechazar conflictos y serializar solicitudes distintas. Comprobar saldo derivado y último asiento. Registrar recibo, asiento y saldo mediante la RPC financiera en la misma transacción. Sin confirmación, no cambiar fichas.
- **ECO-05.** «Beta gratuita. Las fichas son de prueba, sin valor monetario. No se pueden retirar ni convertir en dinero». Mostrarlo en landing, alta, tutoriales y condiciones. Adaptar SEO, vídeo, subtítulos, reglas, soporte, avisos, paneles y estadísticas. Billetera «Mis fichas», historial demo y próxima recarga visible. Distinguir error de lectura de saldo cero. Cinco mesas y voz opcional siguen como propuestas independientes.

### Conciliación, cierre y aceptación

**ECO-06.** Los −1.000.000 centavos provienen de `docs/deployment/README.md`, sin medición actual. `G/cron/integrityCheck.ts` compara dos lecturas separadas y `G/workers/index.ts` puede omitir errores individuales. Proponer una lectura consistente en SQL por cuenta y global, con cobertura total, cadena por secuencia, neto de créditos menos débitos, último saldo, billetera, duplicados y huérfanos. Exigir diferencia cero y cero cuentas sin revisar. Comprobar además emisión autorizada frente a recibos. Investigar el primer desvío histórico sobre una copia autorizada y restaurada. Conservar el origen intacto, sin ajustes a ciegas ni descontar la diferencia de las alertas. Un movimiento ordinario puede variar ambos lados por igual.

**Salida.** Pausar altas, recargas y nuevas mesas, completar manos y resolver pendientes antes de conciliar, respaldar y archivar la beta con acceso y retención definidos. Abrir la economía real en un entorno limpio y validado por separado. Sin conversión, cambio de modo sobre la beta ni arrastre de saldos, ledger, premios o estadísticas. Solo considerar identidad mínima con consentimiento y nueva verificación.

**Orden de pruebas tras aprobación.** Primero denegaciones por rol, rutas directas, Storage, RPC y entorno cruzado. Después alta, reintento tras pérdida de respuesta, carreras `dblink`, límite exacto de 24 h, saldo insuficiente, entrada concurrente y fallo de BD. Por último, una mano de tres jugadores, reconexión, historial, conciliación incompleta y cierre ensayado. Validar SQL con `rehearse.py`, web con Jest y motor con Vitest. Mantener separados los ensayos locales de las verificaciones remotas autorizadas.

Referencias consultadas mediante ctx7 y documentación oficial de Supabase sobre [entornos](https://supabase.com/docs/guides/deployment/managing-environments), [permisos de funciones](https://supabase.com/docs/guides/database/functions) y [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security).

## 23. Bloque A · carreras en el chat de soporte · 2026-12-14

**Corregidas en local las tres incidencias de §21** sobre `fix/beta-privacidad-perfiles` en `c7652cc`. Las regresiones se incorporaron a `W/components/__tests__/SupportChat.test.tsx` y `G/services/__tests__/socket.test.ts` antes de cada corrección. Se mantienen los grupos de commits 3 y 4 de §21.

| Caso | Fallo reproducido | Corrección local |
|---|---|---|
| A1 · Aviso de alta y primera respuesta | El cambio de estado provocaba una desconexión al confirmar el envío del jugador y del admin. El motor podía descartar el aviso durante la autorización. | `W/components/use-support-socket.ts` separa la conexión autenticada de los eventos de la consulta. `SupportChat.tsx` conserva la conexión al cambiar de estado o de vista y vuelve a solicitar la unión después del alta. Se mantiene la desconexión por cambio de cuenta o token. |
| A1 · Cambio de consulta durante la autorización | Con la conexión estable, una autorización atrasada podía volver a unir al jugador a la consulta abandonada. La prueba del motor reprodujo la incorporación tras salir. | `G/services/socket.ts` invalida la unión pendiente al recibir la salida o un nuevo intento para ese ticket. El aviso de alta sigue su curso con las comprobaciones de identidad, vigencia y AAL2 habituales. |
| A2 · Historial tardío | Desaparecían tanto la respuesta en vivo como un mensaje propio aún sin confirmar. | `W/components/SupportChat.tsx` combina historial y mensajes visibles por ID. Sustituye el ID provisional por el del recibo o retira la copia provisional si el historial ya contiene el mensaje. Probados ambos órdenes de llegada y la repetición del evento. |
| A3 · Estado tardío | Una lectura o un cierre de la consulta anterior ocultaba el nuevo borrador. Una lectura de estado pendiente podía reabrir un chat cerrado en vivo. | `SupportChat.tsx` descarta lecturas obsoletas y aplica el cierre solo a la conversación correspondiente. Una respuesta atrasada no revierte un estado atendido o finalizado. |

**Integración local adicional.** Un ensayo temporal conectó el componente de jugador y un cliente admin al motor por Socket.IO sobre WebSocket en loopback, con Auth y persistencia simulados. Se retuvo la autorización hasta salir de la primera consulta. El cliente admin recibió el aviso original y el jugador quedó suscrito solo a la segunda. El ensayo final terminó correctamente. Los intentos previos con transporte HTTP dejaron una petición abierta en el entorno de prueba. Se retiraron los archivos temporales.

**Validación local del 2026-12-14**

- Web dirigida, 150/150 en `SupportChat`, `SupportConversationList` y `support-actions`. Suite web completa con variables de CI y tres trabajadores, 255 suites y 2.799/2.799 pruebas (ocho casos adicionales respecto a §20). Cobertura de líneas y sentencias 99,51 %, ramas 93,50 % y funciones 98,84 %.
- Motor dirigido, 74/74 en `socket.test.ts` y `SupabaseServiceExtended.test.ts` con `--maxWorkers=3`. Vite mantiene un aviso sobre la futura carga nativa de su configuración. Sin repetir la suite completa del motor ni la campaña 41/41.
- TypeScript web y motor sin errores. ESLint web sin errores y con los dos avisos anteriores de `jest.config.mjs` y `middleware.ts`. `git diff --check` correcto.

**Producción y pendientes.** Sin cambios SQL ni migraciones en este bloque. Sin commit, push, despliegue ni verificación remota. Mantener la prueba en dos dispositivos con Auth real, la revisión del PR #4 y el Quality Gate tras publicar. La economía demo de §22 queda pendiente de decisión. **NO-GO para Beta 1 abierta.**

## 24. Bloque B · revisión final y commits locales · 2026-12-14

**Rama `fix/beta-privacidad-perfiles`, base `c7652cc`.** La revisión final de §19–23 confirmó el inventario de 32 rutas de §21. Los siete primeros commits agrupan 31 archivos de implementación, pruebas y ensayo. El octavo recoge exclusivamente este seguimiento. La carpeta de recuperación preexistente se mantuvo fuera del índice.

| Grupo de §21 | Commit local | Contenido |
|---|---|---|
| 1 | `5856e1b` | Aislamiento de la URL del socket en CI y prueba de desmontaje del panel. |
| 2 | `9c00321` | Migración aditiva `20261214185003_support_ticket_retry.sql`, carrera SQL y registro en el ensayo. |
| 3 | `29c92b9` | Vigencia del JWT, entrega de avisos y cancelación de uniones tardías. |
| 4 | `ac711a7` | Sesión de soporte, historial, estado de la consulta y adjuntos. Incluye `use-support-socket.ts`. |
| 5 | `3d0c12d` | Invitaciones y recuperación del PIN tras un fallo parcial. |
| 6 | `af79958` | Identidad de OneSignal y lecturas recibidas durante la carga. |
| 7 | `6b856de` | Salida de la mesa, aviso del micrófono y longitud de los reportes. |

**Validación local.** Los ocho mensajes pasaron `commitlint`. En cada commit de código y pruebas, el hook ejecutó las suites completas sobre el árbol de trabajo con los cambios acumulados. Pasaron 255 suites web (2.799 pruebas) y 47 archivos del motor (1.775 pruebas, tres trabajadores). Se mantienen un archivo y 1.873 pruebas omitidas del motor. TypeScript web y motor sin errores, ESLint web con los dos avisos de §23 y `git diff --check` correcto. Ensayo SQL repetido sobre el esquema local `20261204000000` con 14 migraciones, 29 pruebas y restauración `pg_dump` / `pg_restore` correctas. Sin migraciones adicionales en este bloque.

**Publicación pendiente.** Sin push, revisión remota de la nueva serie, resolución de hilos, migraciones en producción ni despliegues. El Quality Gate del PR #4 requiere verificación tras publicar con autorización independiente. Siguen pendientes las pruebas reales de §23 y las decisiones de §22. **NO-GO para Beta 1 abierta.**

## 24.1. Bloque 55 · Actualización de la PR #4 · 2026-12-15

**Rama de la PR.** Se contrastaron los 20 hilos de CodeRabbit del commit `c7652cc` con los ocho commits de §24. Hay correcciones y pruebas para 18 observaciones. En las otras dos, se conserva la política de lectura de mensajes propios y el esquema aporta los valores predeterminados de las repeticiones (§19). La prueba del socket que falló en CI aísla ahora la configuración del puerto.

**Integración.** El commit `537fa0f` incorpora `be418e2` en `fix/beta-privacidad-perfiles`. El único conflicto estaba en las importaciones de `ProfileSections.tsx`. Se mantienen las preferencias de avisos y la ayuda de Android para el icono. Pasaron 2.806 pruebas web y 1.775 del motor, con 1.873 opcionales omitidas. Sobre el esquema local de referencia 20261204000000 pasaron 29 pruebas SQL, incluida la carrera de reintentos de soporte, y el ensayo de restauración. Sin migraciones adicionales en este bloque.

**Compilación.** Next.js 16.4.2 detuvo la compilación por seguridad tras generar 59 páginas. Se aplicó la actualización de dependencias de `24a6c2c` manteniendo los scripts de iconos de `main`. Con 16.4.6 pasaron las 475 pruebas web seleccionadas, TypeScript en web y motor, diseño y compilación de 59 páginas. ESLint finalizó sin errores y con dos avisos previos.

**Publicación.** `apps/web/vercel.json` excluye de despliegues automáticos únicamente la rama de la [PR #4](https://github.com/joseCarlos1342/Mesa_primera/pull/4). Consultar en GitHub los controles y conversaciones de la última revisión. Esta actualización conserva la separación de la demo y deja la decisión de integrar en `main` para una revisión posterior. Sin cambios en Supabase remoto ni en el motor desplegado.

**Revisión de `7e2fa21`.** GitHub confirmó que desapareció el conflicto con `main`. Pasaron Semgrep, las pruebas de navegador y la cobertura web. En la [ejecución del motor](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49544311163) falló una prueba de reparto de pique. El registro compartido de `awardPot` contó tres llamadas y se esperaban dos. El log no identifica la partida de la llamada adicional. En `MesaRoom.test.ts` se reprodujo el mismo fallo simulando una liquidación ajena. La prueba comprueba todas las llamadas de esa partida o de sus dos beneficiarios, dos importes exactos con confirmación obligatoria y referencias distintas. Una tercera llamada de la misma partida hizo fallar la prueba en el control negativo. Pasaron los 45 casos del grupo y TypeScript del motor. Sin cambios en el código de juego, las RPC ni los umbrales.

**Dos observaciones adicionales sobre adjuntos.** CodeRabbit revisó `7e2fa21` y señaló la pérdida de la respuesta de registro y la apertura tardía de un adjunto al cambiar de conversación. En `support.ts`, la recuperación devuelve el adjunto persistido si coinciden la ruta generada, el ticket y el usuario. Una ausencia temporal tras un fallo de transporte no autoriza borrar el archivo. En `SupportChat.tsx` se cierra la ventana pendiente al desmontar, retroceder o cerrar el chat y se descarta la firma tardía. Las pruebas de ambas rutas fallaron antes de corregirlas. Después pasaron los 139 casos de las dos suites, TypeScript web y lint con los dos avisos previos. Si la verificación tampoco obtiene una respuesta concluyente, se conserva el objeto para conciliarlo después.
