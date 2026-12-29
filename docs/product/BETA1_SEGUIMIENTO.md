# Plan de seguimiento — Beta 1 (saldo demo)

> **Fecha de la auditoría:** 2026-12-13
> **Rama:** `main` · **HEAD auditado:** `dc5a548` · **Motor:** `v4.3.0`
> **Modalidad inicial:** auditoría de solo lectura. Los hallazgos históricos se conservan abajo.
> **Corte del 2026-12-15 · `beta1-demo` · NO-GO.** §25 recoge las reglas de la demo con duración revisable y sustituye las propuestas anteriores de recarga diaria y bloqueo de toda transferencia. Ver §24 para los commits locales, §23 para soporte y §19–21 para el PR #4. Ver presupuesto y criterios de revisión en §27. §28 reserva el Supabase actual para la beta y un proyecto nuevo para producción real. §29 verifica el destino de Supabase al arrancar. §30 añade controles de campaña y fichas en SQL local. §31 conecta el registro, el inicio, la billetera, el lobby y el motor con la campaña. §32 habilita la recarga única y cierra los pagos reales en la aplicación demo. §33 conecta el envío único de fichas desde billetera y sala de espera. §34 aplica el máximo acumulado de 100.000 fichas por jugador y mano. §35 adapta la portada, el acceso, las guías públicas, las reglas y las condiciones a la demo. El corte se documenta en §66.7.
> **Decisión vigente · §62.** Una sola versión pública durante 30 días. Se reutilizan el dominio principal, el proyecto Vercel actual y el VPS. Supabase en línea queda reservado a la campaña y se trata como producción desde ahora. Solo pruebas locales con datos sintéticos. Este acuerdo sustituye la segunda web propuesta en §§40 y 57–61.
> **Último estado documentado en esta rama · 2026-12-17 · §67.8.** Web de la beta en `daf4afce` y motor en `a1e07aa`. HTTPS, WebSocket y origen comprobados. El motor estable permanece detenido.
> **Acceso · §67.7.** Registro abierto con filtro previo al alta, confirmación telefónica y cupos de SMS. Queda comprobar el relevo de sesión entre dispositivos. Consultar el [estado actual](#próximos-bloques-y-criterio-de-apertura).
> **SMS · §67.9.** Se completó el alta pendiente con teléfono verificado y clave. Queda comprobar el registro de una cuenta nueva en un solo recorrido tras la corrección.
> **Servicios.** §41 aísla push, voz y alarmas externas. §64.7 verifica la coordinación desde Vercel al VPS. OPS-01 continúa abierto hasta comprobar la versión definitiva bajo carga y ensayar la reversión.
> **Objetivo de aprendizaje.** §36 implementa la guía opcional de Inicio y §37 habilita los reportes de voz o texto de §26 en local. Pendientes las pruebas físicas de voz.
> **Integridad de fichas.** El histórico de desarrollo de §56 se conserva aislado. Se comprobó el primer abono de bienvenida y la conciliación dio cero diferencias (§67.9).
> **Ciclo de campaña · §67.7.** Acceso anticipado desde el 17 de diciembre de 2026. Apertura oficial el 18 de diciembre a las 08:00 y cierre el 17 de enero de 2027 a las 08:00, hora de Colombia. Los jugadores conservan sus fichas y el consumo de cupos durante toda la campaña.
> **Estado:** seguridad, notificaciones, soporte, reporte de bugs beta, correcciones de revisión, puerta de acceso móvil/escritorio (UX-01/02/03/13) y controles de alta/OTP (AUTH-01/02/04/05) validados en local. Los encargos de §9 y §10 son históricos. Ver §11–§18 para las entregas, diagnóstico remoto de solo lectura, correcciones locales y pendientes de aquella etapa.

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
| ECO-08 | **P1** | Transferencias P2P | `M/20261205000000_safe_player_transfers.sql:16-28,108-110,159-168`; `W/app/play/[id]/page.tsx:809-814` | Los límites existentes son diarios y no cubren toda la campaña. | Mantener bloqueadas las transferencias reales y habilitar un solo envío demo limitado por jugador en toda la beta (§25). |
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
| Proyecto Supabase actual exclusivo para beta y otro nuevo para producción real | Muy alto | Media | **Elegida (§28)** |
| Separar billeteras y ledger por dominio demo/real en la misma BD | Alto si es integral | Alta | Si se necesita convivencia |
| Usar la billetera actual y ocultar retiros | Insuficiente | Baja | Descartar |

Un entorno separado permite reutilizar el motor y las RPC financieras sin cambios extensos en apuestas, premios, pique o liquidaciones. Cambiar de proyecto Supabase exige adaptar la CSP: en producción el origen está fijado en `W/lib/security/csp.ts:6,32-38`.

#### Propuesta económica inicial

Propuesta histórica. Para esta campaña prevalecen §25 y §27.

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
| Transferencias | Mostrar un envío demo limitado y bloquear operaciones reales (§25) |
| Estadísticas y bonos | Identificar su carácter ficticio |
| Panel admin | Desactivar aprobaciones financieras reales |
| Soporte | Retirar categorías de depósitos y retiros si no aplican |
| Términos y privacidad | Adaptar a participación beta y tratamiento real de datos |

Texto mínimo recomendado: «Beta gratuita. Todas las fichas son de prueba, no tienen valor monetario y no se pueden retirar ni convertir en dinero. El saldo y las estadísticas podrán reiniciarse al finalizar la beta.»

#### Limpieza de la base

El descuadre histórico de −1.000.000 de centavos equivale a −$10.000 COP. §52 confirmó el importe y §56 identificó el origen. Antes del corte se requiere lo siguiente.

1. Respaldo y restauración comprobada del estado anterior.
2. Inventario de usuarios, billeteras, movimientos, partidas, replays, solicitudes y tickets de prueba.
3. Conservación de la evidencia del diagnóstico de §56 junto con la conciliación del respaldo restaurado.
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

- [x] Tomar 30 días como referencia revisable según incidencias y estudio de jugadores (§27).
- [x] Definir un máximo de 100.000 fichas por jugador y mano, un envío de hasta 50.000 y una recarga automática a solicitud por el importe inicial durante toda la campaña (§25).
- [x] Fijar un máximo de dos minutos por nota de voz (§26).
- [x] Confirmar que las fichas nunca serán convertibles a dinero real.
- [x] Reservar el proyecto Supabase actual para la beta y uno nuevo para producción real (§28).
- [x] Adoptar para el piloto 16.000.000 de bienvenida, recarga igual, pique de 5.000 y entrada de 50.000 fichas (§27).
- [ ] Definir fechas y criterios para cerrar o ampliar la beta.
- [ ] Definir registro abierto, progresivo o por invitación.
- [ ] Decidir métodos de autenticación.
- [ ] Decidir si LiveKit estará activo.
- [ ] Definir dispositivos admitidos.
- [ ] Definir tratamiento de cuentas y estadísticas al finalizar la beta.

### Fase 1 — Seguridad, privacidad y economía

Las marcas en los apartados de código y migraciones de las fases 1 a 4 acreditan implementación local. La apertura pública exige además las comprobaciones operativas y de aceptación.

Código y migraciones:

- [x] Corregir la lectura indiscriminada de perfiles (SEG-01, local).
- [x] Limitar actualización de campos sensibles (SEG-02, local).
- [x] Endurecer políticas de soporte y solicitudes (local, §47).
- [x] Exigir AAL2 en supervisión, difusiones y ajustes de soporte (SEG-03/04, local).
- [x] Validar el rol de jugador en asientos ordinarios y recuperados (SEG-05, local).
- [x] Retirar acceso directo de clientes y políticas heredadas de replays (SEG-07, local).
- [x] Implementar modo beta autoritativo.
- [x] Retirar a los roles API los permisos de escritura financiera directa y las RPC de depósitos, retiros, aprobaciones y transferencias reales (SQL local, §30).
- [x] Cerrar las rutas de pago reales en la web, las acciones de servidor y el motor (local, §32).
- [ ] Verificar los permisos sobre comprobantes en Storage real.
- [x] Emitir bienvenida automática al sincronizar el perfil apto y recarga única idempotente por RPC (SQL local, §30).
- [x] Conectar el reintento de bienvenida al entrar, la confirmación de recarga y los recibos en la web (local, §31–32).
- [x] Ordenar recarga y admisión a mesa bajo el mismo bloqueo y probar ambos órdenes en PostgreSQL local (§32).
- [x] Implementar el único envío demo de hasta 50.000 fichas compartido entre mesa y billetera (local, §33).
- [x] Limitar el riesgo acumulado por jugador y mano, también tras subidas, reinicios y reconexión (local, §34).
- [x] Probar en SQL permisos, concurrencia y doble acreditación de bienvenida y recarga (§30).
- [x] Actualizar Next.js a una versión corregida.

Configuración operativa:

- [x] Rechazar en web y motor una URL de Supabase ajena al destino seleccionado y comprobar el artefacto web compilado (local, §29).
- [x] Comprobar en la base el destino y la campaña para la admisión, el inicio de mano y la emisión de fichas (local, §30–32).
- [ ] Verificar esos controles con los servicios de la campaña antes de abrir el acceso.
- [x] Separar en local la publicación de `beta1-demo` de la de `main` y ensayar el rechazo de configuraciones cruzadas (§40).
- [x] Rechazar destinos compartidos conocidos de OneSignal y LiveKit, verificar la huella del canal de alertas y probar la comunicación con Redis local (§41).
- [ ] Verificar en cada servicio los destinos de la demo, las credenciales, la comunicación privada con Redis y la reversión (§28, §40–41, §57, OPS-01).
- [x] Inventariar los datos y servicios que dependen del proyecto actual, incluida la landing.
- [x] Ensayar la restauración en PostgreSQL aislado con el esquema del 6 de diciembre y datos sintéticos (§42).
- [ ] Verificar el respaldo real restaurando identidades y archivos en un entorno aislado antes de cualquier intervención.
- [x] Ensayar en local una campaña limpia desde saldo cero hasta el cierre y restaurar la copia con movimientos (§39).
- [ ] Preparar el entorno beta antes de admitir jugadores y comprobar su respaldo real.
- [ ] Establecer una línea base de integridad sin descuadres en el proyecto de la beta (ECO-06).
- [x] Verificar que las transferencias reales sigan bloqueadas y que el envío demo esté limitado en SQL (local, §33).
- [ ] Repetir la comprobación en el proyecto de la beta antes de abrir.
- [ ] Verificar que Vercel y el motor usan el mismo entorno de beta.
- [x] Ajustar CSP y orígenes autorizados.

### Fase 2 — Autenticación y embudo

Código:

- [x] Persistir de forma consistente nombre, avatar, teléfono, username y PIN.
- [x] Implementar reenvío OTP.
- [x] Revisar errores de campo de acceso, registro, PIN y código SMS (local, §§43 y 50).
- [x] Hacer Turnstile obligatorio en producción.
- [x] Aplicar cuotas distribuidas en operaciones sensibles.
- [x] Corregir o retirar temporalmente Google y passkeys problemáticos.
- [x] Unificar comprobaciones de dispositivo y sanciones.
- [x] Añadir condiciones de participación, edad y aceptación.
- [x] Incorporar interruptor de apertura y cierre del registro.

Vercel, Supabase y proveedores:

- [ ] Validar entrega real de SMS en números colombianos.
- [x] Confirmar la cuenta y el servicio de Twilio Verify, la confirmación telefónica y la retirada de códigos fijos (§61).
- [ ] Verificar el cierre de altas directas en Auth durante el corte (§61).
- [ ] Confirmar cuotas y límites de gasto.
- [ ] Validar recuperación de cuenta.
- [ ] Confirmar configuración de Google OAuth si se habilita.
- [ ] Confirmar Turnstile y dominios autorizados.
- [ ] Validar correo transaccional para recuperación administrativa y flujos de email.
- [ ] Confirmar Redis distribuido y conectividad segura desde los servicios desplegados (OPS-01, ensayo local en §41).

### Fase 3 — Experiencia demo

Código y contenido:

- [x] Retirar de la web demo las promociones de depósitos y retiros, incluidos los archivos públicos (local, §35).
- [x] Adaptar la portada, los subtítulos de registro, los tutoriales públicos y las condiciones (local, §35).
- [x] Explicar las restricciones en la bienvenida y en cada acción. Indicar cuánto se puede apostar todavía y qué operaciones únicas quedan (local, §32–35).
- [x] Mostrar saldo demo en dashboard, lobby y mesa, y saldo al confirmar en cada recibo del historial (local).
- [x] Sustituir «Depositar» por «Recargar fichas demo».
- [x] Hacer opcionales micrófono, notificaciones y PWA.
- [x] Mover la validación de requisitos antes de reservar asiento.
- [x] Permitir jugar sin voz.
- [x] Corregir mensajes de saldo cero producidos por errores.
- [x] Incorporar salida y recuperación ante errores de orientación o conexión.

Proveedores:

- [ ] Si LiveKit está activo, probar autorización, conexión, moderación, desconexión y fallo.
- [ ] Si OneSignal está activo, comprobar suscripción y recepción reales.
- [ ] Confirmar la actualización de la PWA en teléfonos físicos con los servicios de destino. Chromium local aprobado en §52.

### Fase 4 — Feedback y observabilidad

Código y migraciones:

- [x] Implementar «Reportar bug» por texto desde dashboard, lobby y mesa (local, §16 y §19).
- [x] Permitir un reporte solo por voz, con escucha previa, alternativa escrita y reproducción privada en la bandeja de beta (local, §37).
- [x] Permitir reportar desde errores de acceso y requisitos bloqueados.
- [x] Reutilizar consultas estructuradas.
- [x] Incorporar categorías, referencia de incidente y contexto permitido.
- [x] Establecer límites de frecuencia y deduplicación.
- [ ] Garantizar Admin Blindness en todos los canales.
- [x] Corregir conciliaciones incompletas presentadas como exitosas (local, §38).
- [x] Incorporar límite autoritativo de mesas simultáneas.

Operación:

- [ ] Asignar responsable de revisión de reportes.
- [ ] Configurar alertas independientes de Supabase.
- [ ] Monitorizar motor, Redis, VPS y servicio de préstamos.
- [x] Definir protocolo de pausa y reapertura (guía del motor en docs/deployment).
- [x] Ensayar contingencia E-008 (PostgreSQL y motor locales, §48).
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
| Recarga demo | El jugador confirma, el sistema acredita el importe inicial y muestra el recibo. Una segunda operación se rechaza durante toda la beta. |
| Transferencia demo | Aceptar hasta 50.000 fichas y rechazar cualquier exceso sin consumir el cupo. Solo un envío exitoso por jugador, incluso desde mesa y billetera a la vez. |
| Apuestas limitadas | Con 80.000 fichas comprometidas quedan 20.000. Las subidas, el resto y la reconexión respetan el máximo acumulado de 100.000 por jugador y mano. |
| Comprensión de las reglas | El jugador identifica sin ayuda el límite restante y cuándo se consume cada cupo. Una ampliación mantiene los usos anteriores. |
| Depósito y retiro | Imposibles en modo demo, incluidas operaciones directas |
| Safari iPhone | Puede jugar sin instalar PWA ni conceder micrófono |
| Chrome Android | Puede jugar rechazando notificaciones |
| Escritorio | Puede jugar sin micrófono |
| LiveKit no disponible | La partida continúa |
| Cambio de red | Recuperación dentro de los 60 s cuando corresponda |
| Tres jugadores reales | Completan una mano y ven saldo e historial correctos |
| Reporte de bug | Acceso directo, envío de texto o voz de hasta 120 segundos, referencia única y recepción administrativa sin exponer una mano activa |
| Privacidad entre jugadores | Ningún acceso a teléfonos o datos privados ajenos |
| Admin AAL1 | Operaciones sensibles denegadas |
| Caída del motor | Contingencia operativa sin duplicación de movimientos |
| Cinco mesas simultáneas | Estabilidad y ausencia de degradación del servicio vecino |
| Conciliación final | Diferencia wallet/ledger igual a cero |

---

## 6. Decisiones de producto y propuestas pendientes

| Nº | Decisión | Opciones | Recomendación |
|---|---|---|---|
| 1 | Aislamiento del saldo demo | Proyecto actual para beta | Producción real en un proyecto independiente (§28) |
| 2 | Saldo inicial | 16.000.000 de fichas | Evaluar su duración en el piloto (§27) |
| 3 | Recarga | Una recarga exitosa por jugador durante la campaña | Aprobación automática por el importe de bienvenida |
| 4 | Registro | Abierto / invitación / abierto con cupo | Abierto progresivamente con cupo |
| 5 | Identidad | Teléfono + PIN / Google / email / combinación | Teléfono + PIN si SMS está validado y presupuestado |
| 6 | Google OAuth | Activo / desactivado temporalmente | Desactivar hasta corregir vinculación y alta |
| 7 | Passkeys | Activas / opcionales / desactivadas | Desactivar inicialmente |
| 8 | Voz LiveKit | Obligatoria / opcional / desactivada | Opcional y activada por el jugador |
| 9 | OneSignal | Obligatorio / opcional / desactivado | Opcional |
| 10 | Instalación PWA | Obligatoria / recomendada | Recomendada |
| 11 | Transferencias | Un envío demo por jugador en toda la campaña | Hasta 50.000 fichas, cupo compartido entre mesa y billetera |
| 12 | Bonos mensuales | Mantener / adaptar / ocultar | Ocultar inicialmente |
| 13 | Rake | Mantener / eliminar | Mantener para medir la economía demo |
| 14 | Acceso geográfico | Colombia / internacional | Colombia inicialmente (formulario `+57`) |
| 15 | Capacidad inicial | 3 / 5 / 10 mesas | 5 mesas, hasta 35 jugadores simultáneos |
| 16 | Cuentas al terminar | Conservar / eliminar / migrar identidad | Conservar identidad con consentimiento y reiniciar economía demo |
| 17 | Estadísticas | Permanentes / reinicio al cerrar beta | Separadas y reiniciables |
| 18 | Reportes | Texto o nota de voz de hasta dos minutos | Reutilizar consultas estructuradas (§26) |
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
- Transferencias de dinero real entre jugadores. El ensayo con fichas demo se incluye en §25.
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

Propuesta histórica. Prevalecen §25–28 para las reglas, los importes y los proyectos de destino. Se mantiene el bloqueo de dinero real. Ningún entorno creado ni parámetro activado.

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

## 25. Demo de duración revisable · reglas y rama de trabajo · 2026-12-14

**Objetivo.** Que los créditos duren y que cada jugador pueda probar la recarga y la transferencia sin enviar ni recibir dinero real. Este apartado prevalece sobre las propuestas anteriores de §3.2, §6 y §22.

| Decisión del usuario | Aplicación propuesta |
|---|---|
| Duración estimada de 30 días | Una ventana común con fechas por definir. Revisar según §27 y comunicar cambios sin reiniciar cupos. Al cierre, bloquear nuevas operaciones y manos, terminar las ya iniciadas y conciliar. |
| Créditos iniciales y apuestas limitadas | Una bienvenida por jugador verificado. Tope acumulado de 100.000 fichas por jugador y mano completa, sin renovarlo por subida, fase, reinicio del pique ni reconexión. |
| Una recarga por el mismo importe inicial | El jugador abre «Recargar fichas demo», revisa el importe fijo y confirma. El sistema aprueba y acredita automáticamente, muestra el recibo y registra el historial. Sin comprobante, datos bancarios, dinero ni aprobación humana. |
| Una transferencia de importe limitado | Un único envío exitoso de hasta 50.000 fichas por jugador durante la campaña, compartido entre billetera y mesa. Recibir no consume el envío propio. Proponer envío entre jugadores verificados, fuera de una mano activa y sin dejar al emisor por debajo del mínimo de entrada. |

**Parámetros del piloto.** Bienvenida de 16.000.000 de fichas, una recarga de 16.000.000, pique de 5.000 y entrada mínima de 50.000 (§27). Sigue en propuesta el envío desde 1.000 en múltiplos de 1.000 y permitir recargar sin esperar a agotar el saldo.

**Controles que deben probarse antes de habilitar la demo.**

- Las 100.000 fichas limitan el riesgo total de cada jugador durante una mano. El pozo puede ser mayor. Revisar `G/rooms/MesaRoom.ts`, `PlayerActionCommand.ts`, `PiqueVotingCommand.ts`, `ShowdownCommand.ts` y las RPC. Incluir pique, banda, pozo principal y rondas adicionales. «Resto» solo podría comprometer el presupuesto restante. Definir cómo continuar si se alcanza el tope sin invalidar igualaciones, devoluciones ni elegibilidad para pozos. Conservar los 60 s de gracia.
- Conservar cerrados los pagos y las transferencias reales. El interruptor actual y los límites diarios de `20261205000000_safe_player_transfers.sql` no bastan. Exigir en SQL unicidad por campaña, jugador y tipo de operación. Reintentos idénticos recuperan el recibo, fallos sin efecto no consumen cupo y solicitudes simultáneas producen un solo movimiento de negocio. Validar ambos saldos y asientos de la transferencia en la misma transacción. Sin escrituras directas sobre saldos.
- TDD pendiente para los topes en todas las fases, envíos simultáneos desde mesa y billetera, doble recarga, respuesta perdida, rechazo por saldo, vencimiento de campaña y conciliación final. Sin cambios en Admin Blindness.

**Separación de versiones.** La rama local `beta1-demo` parte de `32e0ba9` para conservar los ocho commits del bloque B. `fix/beta-privacidad-perfiles` permanece en ese commit y `main` en `674c301`. Mantener la versión estable en `main` e incorporar a la demo las correcciones comunes revisadas. Evitar fusionar en bloque las reglas temporales en la estable. La rama separa código, pero también se necesita aislar los datos, las credenciales y las colas. Ver la asignación de proyectos y los controles pendientes en §28.

**Estado local.** Solo rama y documentación. Se revisaron el diff y las referencias de Git. Sin implementación económica, migraciones, commit, push ni despliegue. La campaña aún no ha comenzado. **NO-GO para apertura pública.**

## 26. Beta de aprendizaje y reportes por voz · 2026-12-14

**Objetivo del usuario.** Durante la beta, los jugadores podrán familiarizarse con la plataforma y explicar con detalle los problemas que encuentren sin tener que escribir. Propuesta exclusiva de `beta1-demo`. Ver la implementación local del recorrido en §36 y de la voz en §37.

**Recorrido propuesto.** En Inicio, ofrecer «Conoce Mesa Primera» con pasos opcionales que se puedan retomar. Enseñar a entrar a una mesa, jugar una mano, consultar el historial, probar la recarga y la transferencia y pedir ayuda. Abrir una explicación o practicar con un ejemplo nunca consume los cupos únicos de §25. Antes de confirmar una operación demo, avisar que solo se puede realizar una vez.

**Experiencia del jugador.** Sustituir «Reportar bug» por «Contar un problema». Ofrecer «Grabar audio» y «Escribir». Preguntar «¿Qué intentabas hacer y qué pasó?». El usuario aprobó un máximo de dos minutos por nota. Proponer envío sin título ni texto obligatorio. Un toque inicia, otro detiene. Mostrar tiempo, escuchar, volver a grabar, descartar y enviar explícitamente. Si falla la red, mantener el borrador en memoria y permitir reintentar. Mostrar referencia solo cuando se confirme el envío. Permitir distinguir «Algo falló», «No entendí cómo hacerlo» y «Tengo una sugerencia» sin exigir que el jugador diagnostique el problema.

**Privacidad en mesa.** Ofrecer «Marcar para contar después» durante el juego. Recordar el reporte al salir de la mesa y permitir grabar fuera de la sesión de voz. No pausar la partida, capturar el canal LiveKit ni enviar cartas, capturas, estado activo o identificadores de partida al admin. Solicitar permiso solo al pulsar grabar, indicar quién escuchará la nota y advertir que no se incluyan datos privados. Liberar el micrófono al terminar, cancelar o abandonar. Mantener el texto si se deniega el permiso.

**Punto de partida y límites.** Antes de §37, `W/components/player/bug-report.tsx` exigía texto y usaba `W/app/actions/support.ts`. La migración `20261214144932_beta_bug_report_limits.sql` agrupa mensajes idénticos durante diez minutos. Distinguir cada grabación con una referencia de operación estable para que dos notas diferentes no se fusionen y un reintento no cree dos casos. Conservar el límite de tres reportes por cuenta cada diez minutos. Los adjuntos actuales de `W/app/actions/admin-issues.ts` admiten imágenes. Proponer almacenamiento privado de audio, validación de formato, duración y tamaño, acceso por titular o admin AAL2, reproducción bajo demanda en `/admin/consultas?beta=1`, limpieza de archivos huérfanos y plazo de conservación explícito. Sin transcripción externa por defecto.

**Validación propuesta en este bloque de planificación.** TDD para permiso denegado, interrupciones, notas distintas, reintentos, autorización y separación de LiveKit. Probar en Safari iOS sin PWA, Chrome Android y escritorio. Ver resultados y pendientes en §37.

## 27. Alineación con la beta de aprendizaje y presupuesto · 2026-12-14

**Decisión de producto.** El objetivo de §7 sigue vigente. Aprender a usar la plataforma y recoger problemas incluye detectar dónde se confunden los jugadores aunque el sistema funcione. El usuario pidió explicar los límites de §25 y revisar la duración según los reportes y el estudio de los participantes. Los 30 días son una estimación inicial. El tope actualizado sustituye la hipótesis anterior de 25.000 por mano.

**Mensaje propuesto para la bienvenida.**

> Juega con fichas de prueba sin valor en dinero. Puedes apostar hasta 100.000 fichas en total por mano, contando el pique y las subidas. Durante toda la beta puedes enviar fichas una sola vez, hasta 50.000, y solicitar una recarga gratuita por el mismo importe que recibiste al empezar. Se acredita automáticamente al confirmar. Estos límites te ayudan a practicar durante más tiempo. Si algo falla o te resulta confuso, puedes escribirnos o grabar un audio de hasta dos minutos.

Mostrar en mesa «Llevas 80.000 de 100.000. Puedes aportar 20.000 más» si hay saldo suficiente. Antes de enviar o recargar, mostrar el importe y advertir que se usará el único cupo de esa operación. Después, indicar «Usado» y enlazar el recibo. Explicar la duración estimada y avisar si cambia.

**Estimación para el piloto.** Escenarios hipotéticos sin datos de consumo de jugadores. Se cuentan dos abonos iguales, una transferencia saliente de 50.000 y una reserva de 50.000 para la entrada común de §3.2. Verificar esta última en las mesas demo. La pérdida neta incluye los resultados de las manos y las comisiones aplicables. El saldo inicial mínimo estimado es (días × manos diarias × pérdida neta media por mano + 100.000) / 2.

| Días | Manos diarias | Pérdida neta media por mano | Saldo inicial mínimo con una recarga igual |
|---:|---:|---:|---:|
| 30 | 10 | 25.000 | 3.800.000 |
| 30 | 20 | 25.000 | 7.550.000 |
| 30 | 10 | 100.000 | 15.050.000 |
| 45 | 10 | 100.000 | 22.550.000 |

Probar **16.000.000 iniciales y una recarga de 16.000.000** si se desea cubrir diez manos diarias durante 30 días incluso perdiendo el máximo en todas. Quedan 319 manos al máximo tras transferencia y reserva, frente a 79 con la propuesta anterior de 4.000.000 por abono. No se garantiza una duración individual. Antes de habilitar, probar los importes en unidades internas, incluidos ambos abonos juntos (3.200.000.000 unidades a escala 100), premios y recepción de transferencias.

**Seguimiento propuesto.** Revisar semanalmente en el piloto de tres mesas las manos por día activo, pérdidas netas, uso de recarga, jugadores sin saldo suficiente para volver a entrar, pasos del tutorial abandonados y problemas recurrentes por gravedad. Usar datos agregados de manos cerradas y comentarios voluntarios. Ante fallos graves de saldo o privacidad, pausar y revisar de inmediato. Proponer el cierre cuando los jugadores completen los flujos principales sin ayuda y se hayan corregido y comprobado los bloqueos. Ampliar si falta participación o evidencia para validar correcciones. Comunicar la decisión sin renovar los cupos ni convertir fichas en dinero.

**Estado local.** Solo se actualizó `docs/product/BETA1_SEGUIMIENTO.md`. Se comprobaron los cálculos y el diff local. No hay implementación de estas reglas, pruebas funcionales nuevas, migraciones ni cambios en producción. Se mantiene el **NO-GO**.

## 28. Separación de la beta y la versión estable · 2026-12-14

**Decisión.** José quiere mantener fuera de `main` las funciones temporales de aprendizaje y aprovechar las mejoras que surjan de los reportes. Destinar el Supabase actual a Beta 1 y crear otro proyecto para el juego real durante la beta o después de cerrarla. La duración estimada de 30 días no activa ningún cambio automático.

| Destino | Código | Datos |
|---|---|---|
| Beta 1 | `beta1-demo` con tutorial de bienvenida, límites, créditos, recarga automática, reportes de voz y seguimiento del piloto | Proyecto actual `mesa-primera`, cuando esté preparado y verificado para uso exclusivo de la beta |
| Versión estable | `main` con correcciones comunes revisadas y funciones permanentes aprobadas | Proyecto nuevo, con esquema estable validado y datos iniciales mínimos, antes de habilitar el juego real |

**Flujo de cambios.** La rama demo ya existe localmente en `32e0ba9`. Comparte con `fix/beta-privacidad-perfiles` 17 commits posteriores a `main` (`674c301`), incluidos cambios de seguridad, registro beta y reportes. Antes de integrar el PR #4, revisar su alcance y separar los cambios de uso común de los temporales. Mantener las correcciones comunes en cambios pequeños con pruebas, revisarlas para la estable y llevarlas también a la demo. Para fallos encontrados en la beta, reproducirlos en la estable y trasladar la corrección si corresponde. Revisar dependencias SQL y evitar fusionar toda la rama demo o copiar su esquema a producción.

**Orden recomendado para el lanzamiento.**

1. Tratar el Supabase actual como producción mientras siga en servicio. Antes de abrir inscripciones, identificar dependencias de la landing, cuentas, Auth, Storage, soporte, procesos pendientes y el descuadre histórico de §3.2. Definir qué conservar y cómo volver atrás. La elección del proyecto no autoriza borrar datos.
2. Comprobar respaldo y restauración aislada, incluidos los archivos necesarios. Ensayar localmente una campaña limpia con el esquema validado, políticas, permisos y configuración mínima. Las migraciones antiguas por sí solas no reconstruyen el esquema. Preservar el ledger histórico y comprobar la conciliación de la demo. Si el aislamiento no se puede garantizar, mantener cerrada la inscripción.
3. Programar la preparación del proyecto **antes del primer registro de beta**, con autorización específica para las operaciones remotas. Si se publica antes la web, mantener cerrados registro y juego hasta completar la verificación. Un restablecimiento posterior pondría en riesgo cuentas, reportes y fichas de participantes.
4. Verificar por separado la publicación de web y motor, credenciales, Auth, almacenamiento, colas, notificaciones y copias. El flujo local `.github/workflows/main.yml` publica la imagen del motor solo en pushes a `main`. Falta definir la publicación de la demo sin usar esa etiqueta ni apuntar a servicios de la estable. Ensayar el rechazo de configuraciones cruzadas y validar alta, saldo, partida y reporte antes de abrir el piloto.
5. Preparar el proyecto real de forma independiente. Incorporar las mejoras revisadas y conclusiones agregadas del piloto. No trasladar fichas, movimientos, audios, sesiones ni datos personales por defecto. Definir aparte el tratamiento de las cuentas y la conservación de los reportes. Conciliar y cerrar la campaña según §22.

**Verificación local.** Se revisaron ramas, historial, diferencias y flujo de publicación versionado. Único archivo modificado en este paso, `docs/product/BETA1_SEGUIMIENTO.md`. Sin cambios funcionales, migraciones, commits, push ni accesos remotos. No se ha restablecido ninguna base. Continúa el **NO-GO**.

## 29. Rama beta1-demo y comprobación del destino de Supabase · 2026-12-14

**Alcance.** Rama local renombrada a `beta1-demo` a petición de José. Conserva `32e0ba9` y los cambios de seguimiento. `main` sigue en `674c301`. Primer avance de ECO-02. La configuración permitía construir clientes para otro proyecto y arrancar las colas del motor con una URL diferente de la que usaban otros servicios.

**Implementación local.** En `.env.example` y `turbo.json` se declara `MESA_BETA_TARGET`. El valor `local` admite solo Supabase local en el puerto 54321 sobre HTTP con `127.0.0.1` o `localhost`. En desarrollo y pruebas también se acepta la URL local sin indicador. La nube exige `beta1-demo` y el origen HTTPS exacto reservado en §28. Las URL no llevan barra final. La web exige `NEXT_PUBLIC_SUPABASE_URL` y el motor `SUPABASE_URL`. Si se declaran ambas deben coincidir. No habilitar la nube mientras el proyecto actual siga sin preparar.

- Web en `W/instrumentation.ts`, `W/lib/security/{beta-target,csp}.ts` y `W/utils/supabase/env.ts`. Comprobar servidor, URL inyectada en el navegador y compilación. La primera versión con un alias de `process.env` pasó Jest pero Webpack sustituyó ambas lecturas por una constante. Se reprodujo con el artefacto generado y se corrigió con lectura dinámica. `apps/web/scripts/check-beta-target.mjs` y `.github/workflows/main.yml` añaden la regresión al ensayo local de CI.
- Motor en `G/index.ts` y `G/services/beta-target.ts`. Tras cargar la configuración de Colyseus y antes de importar salas, cron y workers, rechazar configuraciones incompatibles. El error no muestra las URL ni las claves.

**Evidencia local.** TDD en `W/utils/supabase/__tests__/env.test.ts`, `W/__tests__/lib/{beta-target,csp}.test.ts` y `G/services/__tests__/beta-target.test.ts`. Web completa con 256 suites y 2.814 pruebas aprobadas. Motor con 21 pruebas aprobadas de arranque y notificaciones. TypeScript correcto en ambas aplicaciones. Lint web sin errores y con dos avisos previos. Compilación aislada con valores de prueba, 59 páginas y cuatro comprobaciones del artefacto correctas. El primer intento de compilación se detuvo por la alerta de Next.js 16.4.2 (SEG-12). Pasó al repetirlo, sigue pendiente la actualización. La web compilada devolvió HTTP 200 en local y HTTP 500 al cambiar de origen tras compilar. El proceso puede seguir escuchando con esa respuesta. Comprobar la respuesta HTTP al verificar disponibilidad. El motor compilado rechazó dos URL locales distintas antes de cargar las salas.

**Pendiente.** La validación de URL no certifica qué campaña está activa en SQL ni que web y motor desplegados compartan destino. Falta vincular el modo y la campaña en la base, bloquear operaciones reales, aislar las colas y comprobar la configuración conjunta antes de habilitar el piloto. Sin migraciones, cambios de dependencias, commit, push, despliegue ni operaciones sobre Supabase remoto. No se ejecutó CI remoto. **NO-GO**.

## 30. Economía demo en PostgreSQL · 2026-12-14 · solo local

**Motivo y alcance.** El esquema del ensayo conservaba privilegios de escritura directa sobre las tablas financieras y la RPC genérica admitía movimientos ajenos al juego. La protección de URL de §29 no controlaba las operaciones dentro de la base. Avance de ECO-01–04, ECO-08–10 y SEG-06 en `beta1-demo`. No aplicar la migración a una base de dinero real. La campaña se crea sin fila activa y sin fecha de lanzamiento.

**Migración** `supabase/migrations/20261214205130_beta1_demo_economy.sql`.

- La configuración de Beta 1 queda protegida por RLS sin acceso directo desde la API. `beta_campaign_active` devuelve al servidor si el destino solicitado tiene campaña activa. El control de inicio rechaza manos nuevas cuando falta la configuración, la campaña está pausada o venció. Una mano previa conserva la liquidación. La ampliación mantiene los cupos.
- Se retiran los permisos de escritura de los roles API, incluido `service_role`, en billeteras, ledger, transacciones, solicitudes y transferencias. Se cierran las funciones de depósitos, retiros, ajustes, compensaciones, bono y envío real. La política restrictiva del bucket de depósitos se ensayó con Storage simulado. No protege frente a una carga privilegiada con `service_role`.
- La sincronización de teléfono confirmado y PIN en un perfil apto durante la campaña solicita automáticamente la bienvenida. La RPC financiera `claim_beta_credit` deduce el jugador de la sesión y fija 16.000.000 de fichas por abono. La recarga requiere una referencia UUID. Solo se admite un abono de cada tipo por jugador en toda Beta 1. El recibo conserva el saldo de ese momento. El saldo actual se consulta en la billetera. Una billetera heredada o descuadrada no recibe fichas.
- Los dos abonos suman 3.200.000.000 de unidades internas, comprobados con `bigint`. La RPC conserva el bloqueo por jugador, el asiento inmutable y la actualización de la billetera en la misma transacción. Se conserva la firma de `process_ledger_entry` para juego y se retira el acceso API a la implementación interna anterior. La prueba de cierre incluye apuesta, reintento, saldo insuficiente, premio y comisión.

**TDD y pruebas.** Fallos iniciales reproducidos por privilegios de escritura y apertura fuera de plazo. En `supabase/tests/20261214205130_beta1_demo_economy.test.sql` se prueban también permisos, identidad, pausa, vencimiento, ampliación y reversión completa si la billetera no confirma. En `20261214205130_beta1_demo_economy_races.test.sql` se espera el bloqueo real entre dos conexiones `dblink`. Los reintentos simultáneos devuelven el mismo recibo. De dos identificadores distintos para la recarga solo uno obtiene el abono. Se adaptó la preparación de la mano de `20261213185901_replay_rpc_only.test.sql` sin cambiar las comprobaciones de privacidad.

**Validación local.** `supabase/rehearsal/rehearse.py` aplicó 15 migraciones sobre el esquema local desde `20261204000000`. Pasaron 31 archivos SQL, 17 con los contratos financieros anteriores y 14 con los controles de beta. El simulacro de `pg_dump` y `pg_restore` reprodujo el contenido migrado. `supabase/rehearsal/recovery_e2e.py --recovery-only` validó aparte el caso de caída y reingreso de tres clientes sobre el esquema común con depósitos simulados. Se filtraron los otros 1.872 casos. La variante demo se comprobó por SQL, no con clientes de juego. Ver `docs/testing/TESTING.md`, `docs/admin/ADMIN_SECURITY.md` y E-018 en `docs/game/GAME_SCENARIOS.md` y `MESA_VERSIONS.md`.

**Pendiente antes de abrir.** Conectar la consulta de destino y campaña desde web y motor, recuperar la bienvenida en accesos posteriores, cerrar las rutas reales, mostrar fichas y recibos, coordinar recarga con la reserva simultánea de asiento, habilitar transferencia demo y límite de 100.000 por mano. Verificar conciliación global, servicios y respaldo antes de preparar el proyecto actual. No se han modificado datos remotos, hecho commit ni push, ni desplegado código. **NO-GO**.

## 31. Campaña en la web y el motor · 2026-12-14 · solo local

**ECO-01, ECO-02 y E-018.** La rama `beta1-demo` comprobaba el origen de Supabase pero aún podía ofrecer mesas con la campaña cerrada. Si faltaba la billetera, la web intentaba crear una de saldo cero en COP. Tampoco se recuperaba la bienvenida al volver después de completar el PIN sin campaña. Se reutilizan las RPC de §30. Sin migración adicional.

- **Web.** `W/lib/security/beta-campaign.ts` consulta el destino con un cliente de servidor sin cookies. Solo la sesión verificada del jugador solicita su bienvenida de 16.000.000 de fichas. `W/app/(auth)/auth-actions.ts` controla las solicitudes de registro por teléfono, la finalización de registro de Google y el reenvío del código de alta. Inicio de sesión, recuperación y soporte conservan su acceso. Este control en la aplicación no configura por sí solo las altas directas de Supabase Auth.
- **Acceso y saldo.** `W/app/(player)/{dashboard,lobby}/page.tsx`, `W/components/dashboard/PlayerDashboard.tsx`, `W/app/actions/wallet.ts` y `W/components/player/transactions.tsx`. El inicio y el lobby explican el bloqueo y permiten reintentar. Se descarta un reintento antiguo si el servidor ya comunicó una pausa. La web lee el saldo actual de la billetera DEMO y reconoce ambos tipos de abono en el historial. Un error de consulta no crea una billetera ni presenta el saldo histórico del recibo como actual.
- **Motor.** `G/services/SupabaseService.ts`, `G/rooms/core/ConnectionManager.ts` y `G/rooms/MesaRoom.ts`. Para una plaza nueva se exige campaña activa y bienvenida registrada. El reingreso por identidad conserva el asiento durante la gracia de 60 segundos. Si desaparece durante la consulta se rechaza el reingreso. Al vencer la cuenta atrás se vuelve a consultar la campaña y se revalidan participantes, saldo y operaciones en curso antes de iniciar. Ver E-018 en `docs/game/GAME_SCENARIOS.md`, `MESA_VERSIONS.md` y las rutas en `docs/product/ROUTES.md`.
- **Ensayo con PostgreSQL.** `supabase/rehearsal/recovery_e2e.py --recovery-only` con el esquema local desde `20261204000000` aplicó las 15 migraciones, pasó el contrato SQL de la demo y los dos casos seleccionados de `G/rooms/__tests__/recovery-e2e.pg.test.ts`. Se filtraron 1.872 casos. En el clon demo se probó una sala con clientes simulados, destino cruzado, bienvenida única, saldo tomado del ledger pese a la cifra enviada por el cliente y recuperación de cartas tras la pausa. En el esquema común pasó la recuperación tras caída con tres clientes WebSocket. Ver `docs/testing/TESTING.md`.

**TDD y validación local.** Antes de implementar los controles fallaron los casos de admisión y cuenta atrás del motor, alta, lobby y billetera de la web. Se reprodujo también una respuesta obsoleta en el inicio. Se ajustaron las pruebas de arranque, moderación de voz y sorteo para usar el destino local y esperar las consultas asíncronas. La suite completa del motor pasó con 48 archivos, 1.801 pruebas aprobadas y 1.874 omitidas. Después se comprobó por separado la expiración durante el reingreso en las 44 pruebas de `ConnectionManagerReconnection.test.ts`. Web con 257 suites y 2.836 pruebas aprobadas. TypeScript correcto en ambas aplicaciones, lint web sin errores y con dos avisos previos. Compilación web aislada con 59 páginas, comprobaciones del destino correctas y clave sintética ausente de los archivos estáticos. Next.js 16.4.2 volvió a detener la compilación por seguridad y permitió repetirla. Sigue pendiente actualizarlo (SEG-12). `git diff --check` correcto.

**Siguiente bloque.** Adaptar la billetera y los controles de jugador y administrador a fichas, retirar los accesos a pagos reales y coordinar la recarga única con la reserva de asiento. Los textos y enlaces anteriores aún son visibles. Después quedan la transferencia demo, el límite acumulado de 100.000 por jugador y mano, la guía y los reportes de voz. Antes de abrir, probar Auth, las sesiones de navegador y los servicios conjuntos de la campaña. Sin cambios de dependencias, commit, push, migraciones remotas ni despliegue. **NO-GO**.

## 32. Billetera de fichas, recarga y reserva de plaza · 2026-12-14 · solo local

**ECO-01/03/04/08/09, SEG-06 y E-019.** En `beta1-demo` todavía se ofrecían operaciones reales y el motor podía leer el saldo antes de registrar el asiento. Una recarga simultánea podía dejar al jugador con una cifra anterior en la mesa. Se cierra esa ventana y se conecta la emisión de §30 a la billetera. La transferencia demo sigue pendiente.

- **Jugador.** `W/app/(player)/wallet`, `W/app/actions/wallet.ts`, `W/components/wallet`, `W/lib/beta-credits.ts` y las vistas de inicio, mesa, soporte y repeticiones. La bienvenida y la única recarga son de 16.000.000 de fichas cada una. Se permite guardar la recarga o confirmarla aunque todavía haya saldo, fuera de la mesa y sin mano pendiente. El sistema la acredita automáticamente. Se reutiliza la referencia del intento al reintentar y se valida el recibo antes de mostrar éxito. El historial conserva ambos abonos con hora de Colombia y referencia para soporte. El saldo actual se consulta aparte.
- **Controles.** La acción web limita a cinco intentos por jugador y 30 por IP por minuto y se detiene si falla Redis. La base impone el cupo por cuenta incluso ante llamadas directas. Los enlaces antiguos de depósito y retiro redirigen sin iniciar pagos. `W/app/(admin)/admin` y `W/app/actions/admin-*` retiran los controles de aprobación, ajuste y compensación y conservan la auditoría con AAL2. `G/rooms/MesaRoom.ts` corta la búsqueda para transferencias, el envío y el aviso antiguo de depósito por socket. Ver `ROUTES.md` y `ADMIN_SECURITY.md`.
- **Reserva.** `supabase/migrations/20261214212401_beta1_reserve_seat.sql`, `G/services/SupabaseService.ts`, `G/rooms/core/{ConnectionManager,TableSeats}.ts` y `MesaRoom.ts`. La reserva obtiene saldo conciliado y secuencia contable bajo el mismo bloqueo que la recarga. Se verifica antes de repartir. Se conservan 60 segundos de reconexión. Una reserva confirmada en la base cuya respuesta se pierda puede impedir la entrada o la recarga hasta dos minutos. Ver E-019 en `GAME_SCENARIOS.md` y `MESA_VERSIONS.md`.

**TDD y validación local.** Se reprodujeron fallos de recarga, accesos heredados, reserva simultánea y presentación de importes antes de corregirlos. Las pruebas de flujos reales retirados en la rama demo se sustituyeron por pruebas de bloqueo y de fichas.

- Web con 252 suites y 2.680 pruebas aprobadas. La medición previa al último caso de repetición cubrió 2.679 pruebas, 99,45 % de líneas, 93,73 % de ramas y 98,68 % de funciones. Motor con 48 archivos aprobados, uno omitido, 1.816 pruebas aprobadas y 1.874 omitidas. Tras los últimos ajustes pasaron 349 pruebas seleccionadas del motor. TypeScript correcto en ambas aplicaciones, lint web sin errores y con dos avisos previos. Compilación aislada de 60 páginas con destino local verificado y sin clave sintética en los archivos públicos. Next.js 16.4.2 volvió a mostrar el aviso de seguridad antes de permitir la compilación al repetirla (SEG-12).
- Navegador local con datos simulados a 320 y 360 píxeles. Se corrigieron el desbordamiento del saldo y la diferencia entre servidor y navegador al presentar la hora. Queda probar el recorrido completo con Auth, Redis, Storage y sesiones reales.
- PostgreSQL local con el esquema disponible desde `20261204000000`. `rehearse.py --restore-drill` aplicó 16 migraciones, pasó 33 archivos SQL, incluidos los dos `20261214212401_beta1_reserve_seat*`, y verificó la restauración. `recovery_e2e.py --recovery-only` pasó dos casos y filtró 1.872. En la demo se verificaron una baja tardía y la entrada con 32.000.000 tras reintentar la recarga sin gastar fichas. Ver `docs/testing/TESTING.md` para el alcance de las simulaciones.

**Siguiente bloque.** Un único envío demo por jugador de hasta 50.000 fichas en toda la campaña, con el mismo cupo en billetera y mesa. Después quedan el máximo acumulado de 100.000 por jugador y mano, los textos públicos, la guía y los reportes de voz de hasta dos minutos. Siguen pendientes la conciliación global, el ensayo con servicios conjuntos y la separación operativa. Sin intervención en Supabase remoto, cambios de dependencias, commit, push ni despliegue. **NO-GO**.

## 33. Envío único de fichas desde billetera o mesa · 2026-12-14 · solo local

**ECO-08, SEG-06 y E-020.** El mecanismo anterior usaba límites diarios y búsqueda por teléfono. En §32 se había bloqueado el envío en la aplicación. La RPC de búsqueda aún conservaba permisos directos. En `beta1-demo` se cierran esos permisos y se incorpora el [protocolo de envío demo](../finance/transferencias-protocolo.md). Las RPC de dinero siguen cerradas.

**Regla del piloto.** Un envío exitoso por jugador durante toda la campaña, incluso si se amplía. Recibir no consume el cupo. Se aplican los parámetros propuestos en §25, de 1.000 a 50.000 fichas en múltiplos de 1.000 y conservando 50.000 o el mínimo de la sala si es mayor. Hay que confirmar el destinatario y la cantidad antes de enviar.

- **Web.** `W/app/actions/{transfer,wallet}.ts`, `W/lib/beta-credits.ts`, `W/components/wallet/{TransferModal,WalletContent}.tsx`, `W/components/game/WaitingRoom.tsx` y `W/app/play/[id]/page.tsx`. En billetera se exige el apodo exacto y ambas cuentas fuera de mesa. En la sala de espera se selecciona a otro jugador conectado antes de la cuenta atrás. El reintento conserva el identificador de operación mientras siga montada la pantalla. Tras recargar la página se puede comprobar el historial. La acción web admite cinco intentos de envío por jugador y 30 por IP al minuto, con Redis obligatorio. La consulta de cupo y la de alias tienen límites separados.
- **Historial y auditoría.** `W/components/player/transactions.tsx`, `W/components/dashboard/PlayerDashboard.tsx` y `W/components/admin/LedgerFilters.tsx`. Se distinguen envíos y entradas. La lectura por secuencia evita perder la recarga o el débito propio cuando llegan muchos ingresos. El inicio calcula el estado de recarga con todos los recibos antes de mostrar los tres más recientes.
- **Motor.** `G/rooms/{MesaRoom,commands/BetaTransferCommand,core/TableSeats,core/WalletSync}.ts` y `G/services/SupabaseService.ts`. Evento exclusivo `beta-transfer`, máximo de cinco solicitudes por plaza y minuto. Solo se aplican saldos confirmados para las reservas vigentes. Si se pierde el acuse, se repite una vez la misma operación. Si sigue sin confirmarse, se suspende el reparto hasta confirmar el envío o liberar ambas plazas. Ver E-020 en `GAME_SCENARIOS.md` y `MESA_VERSIONS.md`.
- **PostgreSQL.** `supabase/migrations/20261214231006_beta1_demo_transfer.sql` y `supabase/rehearsal/rehearse.py`. Las dos RPC comparten un índice único de débito y el mismo orden de bloqueo por cuenta. Comprueban identidad, bienvenida, campaña, reservas, conciliación y saldo mínimo. Se valida el apodo público del destinatario en mesa y se prioriza la coincidencia exacta en la búsqueda. Los dos asientos, los saldos derivados y el recibo de `player_transfers` se confirman juntos. La billetera del emisor no recibe el saldo del destinatario.

**TDD y validación local.** Se observaron los fallos antes de implementar los contratos de envío, la hoja compartida, los controles de identidad, los límites y el historial. Se reprodujeron un fallo tras debitar, la pérdida del acuse, la desaparición de una coincidencia exacta entre más de diez apodos y el acceso directo a la búsqueda por teléfono.

- 253 suites web con 2.738 pruebas aprobadas. Cobertura del 99,45 % de líneas, 93,80 % de ramas y 98,70 % de funciones. Motor con 49 archivos aprobados, uno omitido, 1.865 pruebas aprobadas y 1.874 omitidas. Tras completar los ajustes de apodo y frecuencia se verificaron por separado las 34 pruebas de `BetaTransferCommand.test.ts`. TypeScript correcto en ambas aplicaciones. Lint web sin errores con los dos avisos previos. Build aislado con 60 páginas, comprobación de destino y ausencia de la clave sintética en los archivos públicos. Next.js 16.4.2 volvió a exigir repetir la compilación por el aviso de seguridad (SEG-12).
- `rehearse.py --restore-drill` desde el esquema local `20261204000000` aplicó 17 migraciones y pasó 35 archivos SQL y la restauración. Las pruebas `20261214231006_beta1_demo_transfer*` incluyen cuatro carreras con `dblink`. Pasaron los dos casos seleccionados de `recovery_e2e.py --recovery-only`. Tras perder el acuse y repetir el envío de 50.000, el saldo conjunto se mantuvo en 48.000.000 de fichas, repartidas en 31.950.000 y 16.050.000. PostgreSQL real local con Auth, transporte de PostgREST y Redis simulados en demo.
- Comprobación visual de la billetera a 320 × 640 y de la sala a 844 × 390 con datos simulados. Pendiente la prueba conjunta en dos dispositivos con los servicios de la campaña. `git diff --check` correcto.

**Siguiente bloque.** Límite acumulado de 100.000 fichas por jugador y mano, incluyendo subidas, fases, reinicios de pique y reconexión. Quedan los textos públicos, la guía, los reportes por voz, la conciliación global y la separación operativa. Sin cambios de dependencias, commit, push, intervención en servicios remotos ni despliegue. **NO-GO**.

## 34. Máximo de 100.000 fichas por jugador y mano · 2026-12-14 · solo local

**Causa y criterio de cómputo.** El saldo de la billetera, la apuesta de la ronda y los aportes netos al pozo no permiten reconstruir cuánto se ha arriesgado tras una devolución. En `beta1-demo` se acumula el importe bruto por jugador y `game_id`, incluida la banda pendiente de cobro. El tope equivale a 10.000.000 de unidades internas. Premios, devoluciones, nuevas fases, reinicios del pique y reconexiones conservan el consumo. Se renueva al comenzar otra mano. Ver E-021 en [escenarios](../game/GAME_SCENARIOS.md) y [motor 4.7.0-beta.1](../game/MESA_VERSIONS.md).

- **Motor.** `G/schemas/GameState.ts`, `G/rooms/core/hand-budget.ts`, `G/rooms/MesaRoom.ts`, los comandos `PlayerActionCommand`, `PiqueVotingCommand` y `ShowdownCommand`, y `phases/ShowdownPhase.ts`. Las subidas excesivas conservan el turno. «Resto» e igualaciones parciales usan el menor importe entre saldo y cupo. Agotar el cupo conserva descarte, declaración y derechos sobre los pozos. Si el pique se integra al principal, los niveles de aporte y la comisión distinguen a quienes todavía pueden disputarlo. Si otro reparto de pique exige más del cupo disponible, el jugador espera la siguiente mano.
- **Recuperación.** `G/rooms/core/{ConnectionManager,RecoverySnapshot}.ts` y `G/services/SupabaseService.ts`. El contador viaja con la identidad durante el cambio de sesión. La gracia se mantiene en 60 segundos. Se exige un contador válido en la captura y se contrasta con el ledger. Las capturas anteriores sin este dato requieren revisión.
- **PostgreSQL.** `supabase/migrations/20261214234803_beta1_hand_limit.sql` y `supabase/rehearsal/rehearse.py`. El bloqueo por cuenta serializa apuestas y reservas de banda. El cobro posterior sustituye la deuda una sola vez y exige su recibo. Los reintentos idénticos recuperan el asiento original. Se limita también el pique de mesas nuevas o modificadas. El ensayo anterior de envíos simula el consumo en 160 manos independientes.
- **Interfaz.** `W/components/game/{Board,ActionControls,WaitingRoom}.tsx`, `W/config/table-presets.ts`, `W/components/admin/CreateTableModal.tsx` y `W/app/actions/admin-tables.ts`. La sala anuncia el máximo. La mesa distingue el cupo del saldo, descarta selecciones desactualizadas y explica la espera por cupo insuficiente. Se impide configurar o proponer un pique superior al máximo.

**TDD y validación local.** Se reprodujeron antes de corregirlos el exceso entre fases, la pérdida de cupo consumido al reconectar, el cálculo de comisión con un jugador que solo aportó al pique y el mensaje de espera sin explicación. Pruebas en `hand-budget.test.ts`, `HandBudgetActions.test.ts`, `MesaRoom.test.ts`, `ConnectionManagerReconnection.test.ts`, las suites de servicio, mesa web y creación de mesas, y los dos archivos SQL `20261214234803_beta1_hand_limit*`.

- En `recovery_e2e.py --recovery-only` pasaron los dos casos seleccionados. Con 31.950.000 fichas disponibles, el motor aceptó 5.000 de pique, rechazó una subida de 95.000,01 antes de invocar la RPC y confirmó 95.000 de resto. PostgreSQL rechazó otra centésima y detectó el contador manipulado. En el clon de campaña se prueba el contrato completo. El adaptador de la copia histórica conserva la firma anterior. Ver [entorno y alcance](../testing/TESTING.md).
- Vista local con datos simulados a 667 × 375 y 844 × 390. La sala requiere desplazamiento vertical en la pantalla menor. Falta verificar con dos dispositivos y los servicios reales de la beta.
- `rehearse.py --restore-drill` con el esquema local y corte `20261204000000` aplicó 18 migraciones y pasó 37 archivos SQL. Las tres carreras nuevas con `dblink` cubren dos subidas, un reintento idéntico y una banda con deuda frente a otra apuesta. La restauración con `pg_dump` y `pg_restore` reprodujo el contenido.
- Web con 253 suites y 2.755 pruebas aprobadas. Cobertura del 99,45 % de líneas, 93,86 % de ramas y 98,70 % de funciones. TypeScript correcto en web y motor. Lint web sin errores y con los dos avisos previos. Compilación aislada de 60 páginas, destino local verificado y clave sintética ausente de los archivos públicos. Next.js 16.4.2 requirió repetir la compilación por el aviso de seguridad SEG-12, que sigue abierto.
- En la suite completa, una prueba histórica de límite contable intentaba subir 1.000.000 de fichas. Se acercó el pozo inicial ficticio al máximo de enteros de 32 bits y se comprobó que la subida de 50.000 se acepta y la igualación excesiva se rechaza. En otra prueba, el reloj de una mesa anterior de Guerra de Juego venció durante el reparto de un empate. Se aíslan los relojes al terminar cada caso en `MesaRoom.test.ts` y `mesa-room-test-helpers.ts`. Se mantuvo la exigencia de exactamente dos pagos.
- Motor con 51 archivos aprobados y uno omitido, 1.922 pruebas aprobadas y 1.874 omitidas. La matriz completa de integración con PostgreSQL queda para CI. `git diff --check` correcto y revisión de espacios en los archivos nuevos.

**Siguiente bloque.** Actualizar los textos públicos, las reglas y la explicación de los límites de la beta. Siguen pendientes la guía opcional, los reportes de voz de hasta dos minutos, la conciliación global, SEG-12 y la separación operativa. Sin cambios en `main`, dependencias, commit, push, servicios remotos ni despliegue. **NO-GO para apertura pública**.

## 35. Explicación pública de Beta 1 y retirada de promociones de dinero · 2026-12-14 · solo local

**ECO-05.** La portada y la ayuda todavía enseñaban a pagar por Nequi, subir comprobantes y retirar dinero. Las grabaciones de instalación, acceso y amigos también mostraban controles de la billetera antigua. Sustituir solo el texto de los subtítulos habría dejado las instrucciones de pago en pantalla.

- **Reglas de participación.** `W/components/beta-limits.tsx` reúne la bienvenida de 16.000.000 de fichas, el máximo de 100.000 por jugador y mano, una recarga automática del mismo importe y un envío de 1.000 a 50.000, con reserva y condiciones de mesa. Se explica que las fichas carecen de valor monetario y que la campaña común de 30 días puede cambiar sin renovar los cupos. Se conserva el reporte de texto. No se anuncia la grabación de audio.
- **Portada y acceso.** `W/components/landing/{public-content,sections/*}`, `W/app/{page,layout}.tsx`, `apps/web/public/manifest.json`, `W/components/auth/AuthShell.tsx`, `W/app/(auth)/{login,register}/player` y `W/components/dashboard/PlayerDashboard.tsx`. Las preguntas visibles y los datos estructurados usan la misma fuente. La promoción se sustituye por el resumen en `/#promo`. El alta y el acceso enlazan el resumen. Quien completa el perfil de Google puede leerlo sin abandonar el formulario. Inicio enlaza los límites del reglamento.
- **Ayuda pública.** `W/components/landing/tutorialCatalog.ts`, `sections/TutorialsSection.tsx` y `apps/web/public/tutorials/register-1.vtt`. Se mantiene el vídeo subtitulado de registro. Siete guías escritas cubren instalación opcional, inicio de sesión, primera partida, recarga, envío, menú de mesa y amigos. Los 32 archivos incompatibles se trasladan a `apps/web/archivo-multimedia/` conservando su contenido. Incluir ambos lados del traslado al preparar el commit. Antes de publicar, comprobar que ningún proceso de generación o caché del despliegue anterior vuelva a servirlos.
- **Reglamento y condiciones.** `W/lib/official-rulebook.ts`, `W/components/rules/{RulesContent,rulesGuide}`, `W/components/game/RulesModal.tsx`, `W/app/{rules,security-policy}` y `W/app/(legal)/{terms,privacy}`. La variante del reglamento 4.0.0-beta.1 explica el pique, la banda y el resto. El ejemplo de comisión descuenta el 5 % de lo ganado después de restar el aporte del ganador. Se distingue el cierre de la campaña de una solicitud de eliminación de cuenta. Pendientes la decisión operativa de conservación de datos y revisión de los textos antes de abrir.

**TDD y revisión local.** Los casos iniciales detectaron mensajes, recursos y rutas de la economía anterior, discrepancias de reglas y falta de explicación en los accesos. Se verifican las cantidades, la navegación con teclado, el funcionamiento de las guías, el contenido del catálogo, los subtítulos, las condiciones y el acceso desde Inicio. La revisión visual detectó el nombre del club duplicado en los títulos de registro, acceso y reglas y un salto de línea en «Beta 1» que se corrigieron.

- Suite web completa con 253 suites y 2.763 pruebas aprobadas. Cobertura del 99,46 % de líneas, 93,87 % de ramas y 98,70 % de funciones antes del último ajuste de estilos del selector de avatares. Tras el ajuste se repitieron las cuatro pruebas del selector y la suite web completa. TypeScript correcto. Lint sin errores y dos avisos previos en Jest y el middleware de Supabase. `git diff --check` correcto. Sin cambios de motor ni de SQL en este bloque.
- Compilación aislada con configuración sintética, 60 páginas, verificación del destino local y clave de prueba ausente de los archivos públicos. Next.js 16.4.2 requirió repetir el comando por el aviso SEG-12. Se verificaron respuestas HTTP 200 para portada, acceso, registro, reglas, condiciones y privacidad. Las 32 URL retiradas devolvieron 404 y las copias se compararon byte a byte con Git. Los tres recursos del vídeo de registro respondieron correctamente.
- Navegador local a 320 × 640, 390 × 844 y 1280 × 800 en distintos tramos del recorrido. Se comprobó el salto a límites, la guía de envío y la carga del vídeo con subtítulos. A 320 px las descripciones ocultas de `W/components/auth/avatar-selector.tsx` provocaban un ancho de 346 px en el registro. Se limitó su ancho a la columna y se verificaron 320 px con cuatro y con ocho avatares. Sin conexión a Turnstile, envío de formularios ni SMS en esta prueba.

**Siguiente bloque.** Guía opcional dentro de la aplicación según §26, con pasos que el jugador pueda retomar. Siguen pendientes los reportes de voz de hasta dos minutos, las pruebas físicas, la conciliación global, la separación operativa y SEG-12. Sin cambios en `main`, instalaciones, commit, push, operaciones en servicios de la campaña ni despliegue. **NO-GO para apertura pública**.

## 36. Conoce Mesa Primera · 2026-12-14 · solo local

**Motivo.** Las guías públicas de §35 explicaban la beta, pero dentro de la aplicación faltaba un espacio para practicar y volver al mismo paso. En `beta1-demo`, `W/components/dashboard/PlayerDashboard.tsx` ofrece «Conoce Mesa Primera» en Inicio cuando se ha cargado la bienvenida. La guía se abre a petición del jugador.

- **Práctica.** `W/components/dashboard/beta-guide.tsx` usa la hoja del jugador para entrar a una mesa de ejemplo, calcular el cupo restante de la mano, consultar un recibo, simular una recarga y un envío y leer un ejemplo de reporte. Las confirmaciones explican el uso único de cada operación. Se puede saltar cualquier ejercicio, volver atrás y repasar la guía completa. Los ejemplos funcionan con saldo cero y cupos agotados. No crean asientos, reservas ni reportes.
- **Avance.** Se guarda en `localStorage` solo el paso o la marca de finalización. La clave usa el identificador de bienvenida, único por jugador y campaña. El progreso se limita a ese navegador y se pierde al borrar sus datos. Si el almacenamiento falla, se avisa que el avance solo se conserva mientras se permanezca en Inicio. Las respuestas se descartan al salir del paso.
- **TDD.** `W/components/dashboard/__tests__/beta-guide.test.tsx` reprodujo primero la falta de acceso y después la pérdida de foco al desaparecer el botón de un ejercicio. Las 25 pruebas de Inicio y la guía pasaron, incluidas las de cambio de cuenta, acceso denegado, almacenamiento bloqueado, datos inválidos, cierre con Escape y ausencia de llamadas a acciones de billetera y soporte.
- **Navegador local.** Inicio con datos ficticios en una copia aislada, a 320 × 640, 390 × 844 y 1280 × 800. Se ajustó el acceso de cuatro a dos líneas a 320 px. Se comprobó que recargar permite retomar el paso 5 o repasar tras finalizar y que Escape devuelve el foco al acceso. Quedan pendientes los dispositivos físicos y la sesión con datos reales de prueba.
- **Validación web.** 254 suites y 2.771 pruebas aprobadas. Cobertura del 99,46 % de líneas, 93,88 % de ramas y 98,71 % de funciones. TypeScript y `git diff --check` correctos. Lint sin errores y dos avisos previos en Jest y el middleware de Supabase. La compilación aislada generó 60 páginas tras repetir el comando por el aviso SEG-12 de Next.js 16.4.2. Se verificaron el destino local y la ausencia de la clave sintética en los archivos públicos.

**Siguiente bloque.** Reportes por voz de hasta dos minutos con alternativa de texto según §26. Siguen pendientes la conciliación global, la separación operativa y SEG-12. El bloque no modifica el motor, SQL ni `main`. Sin instalaciones, commit, push, operaciones sobre servicios de la campaña ni despliegue. **NO-GO para apertura pública**.

## 37. Contar un problema por voz o texto · 2026-12-14 · solo local

**Motivo.** El formulario exigía escribir y la deduplicación por contenido podía fusionar notas distintas. La experiencia se limita a `beta1-demo`. Se mantiene el envío de texto y se admite una nota de hasta dos minutos sin título ni descripción obligatoria.

- **Jugador.** `W/components/player/bug-report.tsx`, `W/hooks/use-beta-recorder.ts`, `apps/web/public/beta-recorder.mjs` y `W/lib/beta-report.ts`. En Inicio y Lobby se elige entre un fallo, una duda o una sugerencia. Solo «Grabar audio» pide permiso. Se puede detener, escuchar, repetir, descartar o enviar. El micrófono se libera al detener, cerrar, ocultar la página, salir o sufrir una interrupción. Con permiso denegado sigue disponible el texto. Si se pierde la respuesta, se puede reintentar la misma grabación mientras se permanezca en esa pantalla. El borrador solo vive en memoria.
- **Mesa.** `W/app/play/[id]/page.tsx`, `W/components/game/{game-header,Lobby}.tsx` y `W/components/dashboard/PlayerDashboard.tsx`. Durante la partida se puede escribir o «Marcar para contar después». Solo se guarda una marca por jugador en `sessionStorage` de esa pestaña. Al volver al lobby se puede quitar o enviar el reporte con origen Mesa. No se detiene el juego ni se abre el micrófono de reportes en la mesa. El formulario no consulta LiveKit, cartas ni estado de la partida.
- **Envío.** `W/app/actions/beta-voice.ts` verifica sesión y perfil, aplica límites de intentos por cuenta e IP y comprueba la estructura completa del WAV PCM16 mono de 12 kHz. Máximo de 2.880.044 bytes incluidos 44 de cabecera. Cada intento usa una ruta distinta sin sobrescribir. La RPC de servicio comprueba el objeto, toma el mismo bloqueo que el texto y registra caso, mensaje y metadatos en una transacción. Mantiene tres reportes por cuenta en diez minutos. El identificador de operación y la huella SHA-256 permiten reconocer el reintento. Se retiran las copias sobrantes y se difiere la limpieza si se desconoce el resultado de la transacción.
- **Escucha privada.** `W/components/{beta-voice-player,SupportChat}.tsx`, `W/app/(admin)/admin/consultas` y `W/lib/security/csp.ts`. El titular puede escuchar desde «Mis reclamos». El administrador necesita AAL2 y abre el detalle en `/admin/consultas?beta=1`. La descarga se solicita al pulsar el botón. No se transcribe ni se publica el audio. Se actualizaron la guía de Inicio, la portada, los tutoriales, la política de privacidad, las condiciones y `docs/admin/ADMIN_SECURITY.md`.
- **Conservación propuesta.** La migración `20261215010755_beta1_voice_reports.sql` bloquea la escucha a los 30 días desde el envío, independientemente de la duración de la campaña. `G/cron/beta-voice-cleanup.ts` y `G/index.ts` ejecutan la limpieza al arrancar y cada hora, en hasta diez lotes de 100 objetos. Incluye archivos sin caso pasadas dos horas. Si falla Storage, se reintenta en el siguiente ciclo. El historial del caso y sus metadatos permanecen. Revisar el plazo y dimensionar almacenamiento y transferencia antes de la apertura.

**Validación local y TDD.** Las pruebas iniciales reprodujeron la falta de controles de audio, la posibilidad de simular la etiqueta de voz con texto y la pérdida de confirmación si fallaba la limpieza de un reintento. También se corrigió el límite de texto al cambiar de motivo. Se probaron permisos tardíos o denegados, interrupciones, reintentos, manipulación de cabecera, autorización, recordatorios y reproducción desde el historial.

- `supabase/rehearsal/rehearse.py` con el esquema local `20261204000000`, 19 migraciones, 39 pruebas SQL y restauración. Las pruebas `20261215010755_beta1_voice_reports` y `_races` incluyen dos intentos simultáneos y una carrera entre texto y voz por el último cupo. En Docker temporal con Auth, PostgREST y Storage locales se comprobó el archivo de 120 segundos byte a byte, el recibo único, el titular, la denegación a terceros y a admin AAL1, el acceso con TOTP y AAL2, el bloqueo de acceso directo al bucket, la caducidad y la eliminación. Se retiró el proyecto temporal.
- Chromium local con micrófono sintético y una copia de la web con sesión y almacenamiento simulados. En 390 × 844 se verificaron la vista previa, repetir, el corte automático a 119,98 s, el envío y la reproducción posterior mediante las acciones de servidor. En 320 × 640 se movieron el temporizador y «Detener» al pie fijo para que no quedaran parcialmente ocultos. Se volvió a probar grabar y detener a ese ancho.
- Redis local en un socket temporal reprodujo el rechazo del primer envío al ejecutar simultáneamente los límites de usuario e IP con la conexión todavía cerrada. `W/utils/redis.ts` espera una única conexión inicial compartida sin activar la cola ni aceptar operaciones si falla Redis. Se repitió la prueba real con ambos límites correctos. Pasaron 128 pruebas relacionadas con el control distribuido, voz, LiveKit, billetera y transferencias.
- Suite web completa con 258 suites y 2.837 pruebas aprobadas. Antes de las dos últimas pruebas de arranque de Redis se midió un 99,47 % de líneas, 94,05 % de ramas y 98,73 % de funciones en toda la web. Tras el ajuste se repitió la suite completa y se midió el módulo de Redis con 100 % de líneas y funciones y 95,83 % de ramas.
- Motor con 26 pruebas de limpieza, arranque y cierre aprobadas. TypeScript correcto en motor y web. Lint web sin errores, con los dos avisos previos en Jest y el middleware de Supabase. Compilación aislada con 60 páginas, destino local verificado y clave sintética ausente de los artefactos públicos. Fue necesario repetir el comando por el aviso de seguridad SEG-12 de Next.js 16.4.2.

**Pendientes.** Probar con micrófonos físicos en Safari iOS sin PWA, Chrome Android y escritorio, incluida la transición desde una mesa con voz. Falta probar la aplicación completa con Auth, Redis y Storage juntos. Siguiente bloque propuesto, conciliación global de fichas (ECO-06). Siguen pendientes SEG-12 y la separación operativa. Sin cambios en `main`, instalaciones, commits, push, operaciones en la campaña remota ni despliegue. **NO-GO para apertura pública**.

## 38. Conciliación global de fichas demo · 2026-12-14 · solo local

**Causa y alcance.** El cron comparaba dos consultas que podían leer saldos de instantes diferentes. La cola podía omitir errores y dar por revisada una billetera cuya consulta había fallado. Dos descuadres opuestos podían cancelarse en el total. El panel también podía presentar sumas parciales. Se reprodujeron estos fallos antes de implementar los controles de OPS-08 y ECO-06 en `beta1-demo`.

- **Base de datos.** `supabase/migrations/20261215013358_beta1_ledger_reconciliation.sql` añade `beta_reconcile_ledger()`. Una sola lectura calcula la diferencia entre el neto del libro mayor y el saldo de las billeteras e indica cuántas cuentas y asientos se revisaron. Verifica la cadena de saldos por secuencia, moneda, duplicados, huérfanos, bienvenida y recarga de 16.000.000 de fichas, además de los dos asientos de cada envío y su recibo. En cada mano comprueba aportes, devoluciones, premios brutos y recibos de comisión. Se permite un pozo pendiente en una mano abierta. Al terminarla, los aportes deben igualar las devoluciones y los premios brutos. La consulta no modifica saldos ni genera ajustes.
- **Motor.** `G/services/ledger-reconciliation.ts`, `G/cron/integrityCheck.ts` y `G/workers/index.ts` comparten la comprobación. El cron consulta cada hora sin depender de Redis. Si la revisión queda incompleta, intenta programar un reintento a los 60 segundos. BullMQ falla ante cualquier informe incompleto o descuadre. El motor emite alertas críticas con datos agregados y agrupa las repeticiones por causa y hora UTC en `server_alerts`.
- **Administración.** `W/app/actions/admin-dashboard.ts` y `W/app/(admin)/admin/page.tsx` exigen admin con AAL2 para la consulta. La base también comprueba el permiso. El panel reserva **Operativo** para cobertura total, diferencia cero y ninguna anomalía. El panel marca **Crítico** si hay un centavo de diferencia o una anomalía con neto cero. Un error, una respuesta inválida o una lectura parcial dan **Incompleto** con los saldos sin verificar ocultos. Los agregados históricos de volumen y comisión se muestran como no disponibles si faltan las métricas. Ver [seguridad administrativa](../admin/ADMIN_SECURITY.md).

**TDD y comprobaciones locales.**

- `supabase/tests/20261215013358_beta1_ledger_reconciliation{,_races}.test.sql`, registradas en `supabase/rehearsal/rehearse.py`. Se probaron 1.004 cuentas, recarga idempotente, transferencia, liquidación de tres jugadores con y sin comisión, cierre prematuro, comisión sin premio, recibo huérfano, cadena rota, duplicados y descuadres compensados. Dos conexiones comprobaron que una recarga confirmada durante la lectura solo aparece en el informe siguiente. Desde el esquema local de referencia `20261204000000` pasaron 20 migraciones, 41 pruebas SQL y restauración con `pg_dump` y `pg_restore`.
- PostgREST local con JWT sintéticos devolvió HTTP 200 al motor y al admin AAL2, 403 al jugador AAL2 y al admin AAL1, y 401 sin sesión. Se verificaron los 12 campos agregados. El motor conectado a PostgREST guardó una única alerta ante dos detecciones del mismo recibo sin asientos. Redis y BullMQ se probaron por separado con respuestas HTTP simuladas. En una prueba puntual con 100.006 asientos sintéticos, 5.000 manos y 1.004 cuentas, dos lecturas locales tardaron 244 y 229 ms. Se prepararon los datos en dos lotes con estadísticas actualizadas tras agotar 30 s en la inserción inicial. Los tiempos miden solo la lectura en este equipo.
- `G/cron/__tests__/integrityCheck.test.ts` y pruebas de alertas y recuperación, 67 aprobadas. Suite del motor con 52 archivos aprobados, uno omitido, 1.973 pruebas aprobadas y 1.874 omitidas. Se repitió sin clave de servicio tras interferir una clave sintética con una prueba de ausencia de configuración.
- `W/__tests__/actions/admin-dashboard{,-support-count}.test.ts` y `W/app/(admin)/admin/__tests__/page.test.tsx`, 54 pruebas aprobadas. Panel verificado con datos simulados en Chromium a 320 × 640 y 1280 × 800. En la primera ejecución web fallaron dos pruebas mientras se modificaba la PWA en paralelo. Al repetirla pasaron las 258 suites y 2.875 pruebas, con 99,39 % de líneas, 94,10 % de ramas y 98,67 % de funciones.
- TypeScript correcto en ambas aplicaciones. Lint web sin errores, con los dos avisos previos en Jest y el middleware de Supabase. Compilación aislada de 60 páginas con destino local y sin la clave sintética en archivos públicos. Se repitió por el aviso de seguridad de Next.js 16.4.2 (SEG-12). `git diff --check` correcto.

**Pendientes y publicación.** Los −1.000.000 centavos documentados en §22 siguen sin medición actual. Investigar el histórico en una copia restaurada y autorizada. Conservarlo intacto y verificar una base exclusiva de la campaña antes de abrir. La migración retira al cliente las dos consultas de totales antiguas. Coordinar su aplicación antes del motor y el panel nuevos con el acceso cerrado. Verificar sesiones reales, alertas, tiempos y cobertura en el destino autorizado. Sigue pendiente SEG-12. Se propone ensayar en local la apertura y el cierre de una campaña limpia según §28. Sin cambios en `main`, versiones de dependencias, commits, push, servicios remotos ni despliegue. **NO-GO para apertura pública**.

## 39. Ensayo de apertura, cierre y restauración · 2026-12-14 · solo local

**Objetivo.** Verificar el ciclo completo de las fichas sobre una base limpia de `beta1-demo` sin modificar el proyecto actual. El ensayo anterior restauraba una copia del esquema migrado tomada antes de las pruebas. El caso de integración de la demo dejaba una mano con fichas en el pozo.

**Fallos reproducidos y correcciones con TDD.**

- El motor podía comenzar a repartir mientras seguía esperando el alta de la partida. En `G/rooms/MesaRoom.ts` y `G/rooms/phases/SorteoPhase.ts` el sorteo inicial y los piques siguientes esperan confirmación. Se eligió un límite de 15 segundos desde la solicitud, que incluye los 12 de barajado. Si falla o vence, vuelve al lobby sin repartir ni mover fichas. Un éxito tardío no reanuda el reparto. El contrato actual devuelve el mismo valor ante denegación y respuesta incierta. Ambos casos generan un aviso para revisar la referencia de partida. No se presupone que la base haya descartado la solicitud. La gracia de reconexión sigue en 60 segundos.
- Se reprodujeron apuestas antes de iniciar una mano y después de liquidarla, la reapertura de una mano terminada al ampliar la campaña y un abono de banda sin débito. La migración exclusiva `20261215015122_beta1_campaign_close.sql` verifica el estado con bloqueo de fila y conserva los recibos de reintentos. Tras la liquidación solo admite cobros de banda ya reservados, con ambos movimientos enlazados al mismo recibo. Las anomalías de la prueba de §38 se preparan antes de marcar la mano como terminada.
- `supabase/rehearsal/rehearse.py` mantiene la restauración original y añade la del clon con la campaña finalizada. `supabase/tests/fixtures/beta_archive.sql` verifica el cierre en una función temporal sin acceso desde la API. Exige campaña desactivada, conciliación completa, manos terminadas y ausencia de plazas, deudas, revisiones, reembolsos, alertas de integridad pendientes y operaciones de dinero real. Un saldo global correcto por sí solo permitía pasar por alto deudas pendientes.

**Resultados locales.**

| Ensayo | Emisión | Comisión | Saldo final | Diferencia |
|---|---:|---:|---:|---:|
| SQL, tres jugadores, 17 asientos | 64.000.000 fichas | 1.000 fichas | 63.999.000 fichas | 0 |
| Motor con PostgreSQL, dos jugadores, 11 asientos | 48.000.000 fichas | 4.500 fichas | 47.995.500 fichas | 0 |

- `supabase/tests/20261215015122_beta1_campaign_close{,_races}.test.sql` parte de cero, simula una ventana inicial de 30 días y cambia las fechas para probar el vencimiento y la ampliación. Se verificaron bienvenida, recarga y envío únicos, bloqueo de operaciones nuevas, última mano, recibos y deuda de banda. Diez repeticiones con dos conexiones confirmaron la contención real al cerrar frente a una recarga, una apertura y una apuesta. Sobre el esquema local de referencia `20261204000000` pasaron 21 migraciones, 43 pruebas SQL y dos restauraciones. Se compararon todas las tablas de `public` y la secuencia del libro mayor. La copia cerrada volvió a conciliar y el esquema común permaneció separado.
- En `G/rooms/__tests__/recovery-e2e.pg.test.ts`, el segundo jugador completó el aporte tras vencer el plazo. Se devolvió el exceso, se pagó el pozo, se liberaron ambas reservas y se recuperaron los recibos sin duplicarlos. `recovery_e2e.py --recovery-only` pasó los dos casos seleccionados, con 1.872 filtrados. PostgreSQL y las RPC son reales. En la demo se simularon los clientes, Auth, el transporte de PostgREST y Redis.
- `G/rooms/phases/__tests__/SorteoStartingLeave.test.ts` cubre apertura inicial y siguiente, éxito demorado, rechazo, error, espera agotada y respuesta tardía. En `G/rooms/__tests__/MesaRoom.test.ts` se ajustó el doble de creación para devolver la confirmación booleana. Suite completa del motor con 52 archivos aprobados, uno omitido, 1.980 pruebas aprobadas y 1.874 omitidas. TypeScript del motor y `git diff --check` correctos. Se actualizó E-018 en [escenarios](../game/GAME_SCENARIOS.md), [versiones](../game/MESA_VERSIONS.md) y el [procedimiento de ensayo](../testing/TESTING.md).

**Pendientes.** El ensayo no mide el histórico de −1.000.000 centavos ni acredita la restauración del proyecto remoto, sus identidades o sus archivos. Sigue pendiente comprobar el respaldo real, el estado limpio y los servicios del destino con autorización. Coordinar la migración con el motor antes de abrir la campaña. Como bloque siguiente se propone separar y probar en local los flujos de publicación de `beta1-demo` y `main` según §28. SEG-12 sigue abierto. Sin cambio de dependencias, commits, push, operaciones remotas ni despliegues. **NO-GO para apertura pública**.

## 40. Separar la publicación de la beta y la versión estable · 2026-12-14 · solo local

**Causa y alcance.** La rama demo heredaba el flujo que publicaba el motor estable al terminar calidad, sin esperar las pruebas de navegador. El instalador escribía las mismas rutas del VPS y el motor podía utilizar la instancia Redis de otro entorno aunque el destino de Supabase fuera correcto. Los cambios permanecen en `beta1-demo`, sin modificar el flujo de `main`. Durante el trabajo, `main` avanzó por separado a `be418e2` con un cambio de iconos. Se conservó ese trabajo.

**Cambios y decisiones técnicas.**

- `.github/workflows/main.yml` limita la escritura de paquetes al trabajo de publicación y espera calidad y navegador. Exige un envío a la rama exacta, sin borrado, y la variable `MESA_PUBLISH_BETA1_DEMO=true`. Se reservan el paquete `mesa-game-server-beta1-demo`, etiquetas de beta y caché independiente. Se registra el digest. Los PR y las ejecuciones manuales solo comprueban. `db-suites.yml` conserva su alcance previo.
- `apps/web/vercel.json` desactiva los despliegues automáticos por Git desde esta configuración. `apps/web/next.config.ts`, `W/instrumentation.ts` y `W/lib/security/{beta-publication,csp}.ts` comprueban la rama, el proyecto Vercel esperado, Supabase y el origen HTTPS del motor. Las URL públicas y privadas deben coincidir. `turbo.json` incorpora la identidad del destino a la caché y `apps/web/scripts/check-beta-target.mjs` comprueba el artefacto. Se documentan los valores en `.env.example` y `README.md`.
- `G/services/beta-target.ts` comprueba que ioredis y BullMQ apunten a `mesa-beta1-redis:6380` con la misma contraseña antes de cargar salas y colas. `.dockerignore` y `apps/game-server/Dockerfile` limitan el contexto de construcción y usan la variable correcta de grabaciones.
- `infra/vps/{install.sh,deploy.env.example,mesa-deploy.sh}` y `infra/vps/systemd/mesa-deploy.{service,timer}` reservan unidades, configuración, red, contenedor, grabaciones y puertos de loopback 2667 y 2668. El actualizador verifica las imágenes de origen y destino, prueba la configuración sin red y arranca por ID. Ante fallo de arranque o de salud intenta recuperar la imagen previa de la beta. Procedimiento y límites en [la guía del VPS](../deployment/vps_actualizacion_motor.md#beta-1), `docs/deployment/README.md` y `docs/testing/TESTING.md`.

**Validaciones locales.**

- TDD en `W/__tests__/beta-publication.test.ts`, `G/services/__tests__/beta-target.test.ts` e `infra/vps/tests/test_release.py`. Antes del cambio fallaron 34 casos web, ocho de Redis y las comprobaciones del flujo y del instalador. Al cierre pasaron 76 pruebas web relacionadas, 22 del destino del motor y 12 de publicación. La simulación sustituyó Docker y HTTP. Incluyó rama incorrecta, etiquetas cruzadas, primera instalación, jugadores activos, arranque fallido y reversión.
- El módulo compilado del motor aceptó la configuración sintética de la demo y rechazó cinco mezclas de destinos. Se comprobó la decodificación de la contraseña con ioredis sin conectar. Pasaron `bash -n`, dos ejecuciones del instalador en rutas temporales conservando los archivos de prueba y `systemd-analyze verify` con el ejecutable temporal. Sin instalar servicios en el equipo.
- Compilación web aislada de 60 páginas con claves sintéticas. El cargador de Next rechazó `main` y aceptó metadatos válidos de la demo. Se comprobó el artefacto local y la ausencia de la clave privada de prueba en los archivos públicos. Playwright descubrió 68 pruebas en 19 archivos y pasaron las 11 de portada y acceso administrativo que ejecuta CI. Dos compilaciones se interrumpieron por SEG-12 y sus reintentos pasaron sin cambiar dependencias. El aviso de Next.js 16.4.2 sigue abierto.
- Web con 259 suites y 2.911 pruebas aprobadas. Cobertura del 99,47 % de líneas, 94,10 % de ramas y 98,74 % de funciones. Motor con 52 archivos aprobados, uno omitido, 1.988 pruebas aprobadas y 1.874 omitidas. Cobertura del 94,70 % de líneas, 87,92 % de ramas y 90,64 % de funciones. TypeScript sin errores en ambas aplicaciones. ESLint web conserva dos avisos en Jest y el middleware de Supabase. Diseño sin errores ni advertencias. `git diff --check` correcto.

**Pendientes.** Los ensayos no acreditan el CI remoto, una imagen construida por Docker, las rutas DNS, TLS, Caddy ni el aislamiento real de los datos. Falta verificar los proyectos y los permisos en cada plataforma. El archivo de Vercel de esta rama no controla otras ramas ni impide subir manualmente artefactos. El acceso desde Vercel a Redis privado sigue pendiente (OPS-01). `G/services/onesignal.ts` aún genera enlaces al dominio estable. Mantener apagados los envíos externos hasta verificar los destinos y las credenciales. Sigue pendiente actualizar Next.js con autorización (SEG-12).

**Siguiente bloque propuesto.** §41, aislar los destinos de notificaciones, voz y alertas de la demo y ensayar la comunicación entre web y motor con Redis local para OPS-01. Sin migraciones en §40, instalación de dependencias, commits, push, operaciones sobre servicios remotos ni despliegues. **NO-GO para apertura pública.**

## 41. Notificaciones, voz, alertas y Redis de la demo · 2026-12-14 · solo local

**Causa.** Los enlaces de OneSignal apuntaban al dominio estable y la plantilla conservaba el identificador de esa aplicación. La política de seguridad del navegador incluía el proyecto LiveKit anterior, la moderación aceptaba el destino configurado sin cotejarlo y las alarmas podían ir a otro canal HTTPS. Con Redis real se reprodujo otro problema. La primera escritura de la web podía fallar antes de que terminara la conexión del cliente.

**Correcciones con TDD en `beta1-demo`.**

- En `G/services/{beta-target,beta-integrations,onesignal,notification-dispatcher}.ts` se valida la configuración antes de cargar salas y colas. El motor genera enlaces al origen web propio de la demo y descarta rutas externas o ambiguas. Los reintentos no guardan el contenido de los errores del proveedor. Con push desactivado conserva la señal de incidentes críticos sin reservar envíos ni generar avisos de retraso por la pausa voluntaria.
- En `G/services/{LiveKitModerationService,AlertService}.ts` y `W/app/api/livekit/route.ts` se comprueban los destinos de voz y de autorización. Las peticiones internas de voz y las de push rechazan redirecciones. La señal externa exige comprobar la huella SHA-256 del webhook completo, incluida la ruta. Las alertas internas siguen disponibles sin webhook.
- En `apps/web/next.config.ts`, `W/lib/security/{beta-publication,csp}.ts`, `apps/web/scripts/check-beta-target.mjs` y `turbo.json` se comprueban la configuración de la web, la aplicación de push compilada y el origen de voz que permite el navegador. La compilación local conserva su worker sin importar el SDK de OneSignal. Los destinos opcionales quedan apagados en `.env.example`. Las referencias deben proceder de los proyectos de prueba verificados por separado. Ver [integraciones de la demo](../deployment/vps_actualizacion_motor.md#integraciones-de-la-demo).
- La web publicada exige una conexión Redis autenticada con TLS al destino esperado. En modo local web y motor rechazan direcciones externas. En `W/utils/redis.ts` los comandos simultáneos esperan la misma primera conexión y fallan sin reenviarse si no se establece. El [ensayo de Redis](../testing/TESTING.md#redis-entre-la-web-y-el-motor) usa `apps/web/scripts/check-beta-redis.mjs` con los clientes de ambas aplicaciones y una instancia Redis 8.0.6 desechable. Se verificaron caducidad, un único consumo entre dos lecturas simultáneas, silencio por sala, reactivación, recepción y baja de `session_kick`.

**Resultados locales.**

- Se reprodujeron fallos en los tests de los servicios del motor, las comprobaciones de publicación, la política de seguridad, la ruta de LiveKit y la apertura de Redis. La prueba del artefacto detectó además que una lectura estática del ID de push no veía el cambio tras compilar. Se corrigió contrastando el valor en ejecución.
- Web con 259 suites y 2.944 pruebas aprobadas. Cobertura del 99,47 % de líneas, 94,13 % de ramas y 98,74 % de funciones. Motor con 52 archivos aprobados, uno omitido, 2.018 pruebas aprobadas y 1.874 omitidas. Cobertura del 94,70 % de líneas, 87,99 % de ramas y 90,68 % de funciones. Tras añadir cinco casos de configuración del motor se repitieron los seis archivos afectados y pasaron las 98 pruebas. Se verificó el arranque del motor compilado con una configuración válida y seis rechazadas.
- TypeScript correcto en ambas aplicaciones. ESLint web sin errores, con dos avisos previos en Jest y el middleware de Supabase. Diseño y `git diff --check` correctos. El cargador de Next aceptó una configuración sintética completa. Compilación aislada de 60 páginas, sin clave privada sintética en los archivos públicos. Un intento se interrumpió por SEG-12 y el reintento pasó con las mismas dependencias. Playwright descubrió 68 casos en 19 archivos y pasaron los 11 de CI. Se repitieron las 12 pruebas de publicación y reversión.

**Pendientes.** OPS-01 sigue abierto. El ensayo usó clientes reales en el mismo proceso de prueba y Redis local. Falta comprobar la red privada, el certificado, los permisos y la misma instancia desde Vercel y el VPS. OneSignal, LiveKit y el webhook se probaron con respuestas simuladas. Quedan pendientes configurar y comprobar los proyectos propios, revisar la cola antes de habilitar envíos y validar con dispositivos físicos. SEG-12 requiere autorización para actualizar Next.js. Sin migraciones, cambios de dependencias, envíos reales, operaciones sobre servicios remotos, despliegues, commits ni push. **NO-GO para apertura pública.**

**Siguiente bloque propuesto.** §42, inventario local de las dependencias de la landing y de los servicios que todavía usan el Supabase actual. Precisar qué debe conservarse y cómo verificar el respaldo y la restauración antes de preparar el proyecto exclusivo de la beta.

## 42. Inventario y restauración antes del corte · 2026-12-14

**Causa.** Un recuento idéntico de filas ocultaba cambios de identidad, rutas, políticas, publicaciones y estado de secuencias. El volcado de estructura omite datos iniciales y objetos gestionados. El [procedimiento de respaldo](../deployment/README.md#respaldo-de-beta-1) cubre la portada y las sesiones anteriores, las dos ramas, Auth, Storage, Realtime, colas, alertas, replays y el corte de escritores. Incluye las condiciones para aplazar la intervención. Se conserva el histórico sin ajustes directos.

**Cambios y validación local.** En `supabase/rehearsal/{rehearse.py,test_rehearse.py}` se comparan huellas del esquema, filas y secuencias antes y después de migrar y al restaurar la campaña cerrada. Seis pruebas unitarias. Un control válido y cinco alteraciones independientes en Auth, Storage, secuencias, políticas y publicación. Las cinco pasaban inadvertidas y ahora se rechazan. El esquema local anterior (20261204000000) pasó 21 migraciones, 43 pruebas SQL y tres restauraciones.

**Lectura remota autorizada.** El catálogo de Supabase confirma la versión 20261206000000, 59 tablas públicas con RLS, 138 políticas públicas, el disparador de alta activo y siete tablas Realtime (mensajes directos, amistades, notificaciones, alertas, soporte, ayuda y billeteras). `ledger` no forma parte de esa publicación. Revisar la actualización del panel sin ampliar la exposición. Avatares públicos, tres contenedores privados para comprobantes y adjuntos, 14 políticas de objetos y sin `beta-voice`. No se consultaron filas de jugadores ni se copiaron datos personales. No se cambió la configuración remota.

**Ensayo actualizado.** La copia de solo estructura reprodujo un fallo de transferencias históricas. Las dos pruebas `supabase/tests/2026120500000*` preparan su interruptor en clones aislados. Pasaron las 19 migraciones pendientes, las 43 pruebas SQL y tres restauraciones. Tras migrar quedaron 63 tablas con RLS, 120 políticas públicas y siete tablas Realtime. Auth y Storage se simulan en ese ensayo. El disparador del clon de cierre pertenece al caso de prueba. `recovery_e2e.py --recovery-only` pasó dos casos, dejando fuera los otros 1.872. El esquema reciente es temporal. No se sustituyeron los secretos ni la versión asociada al esquema de CI.

**Prueba con servicios locales.** El arranque de Docker con el esquema reciente dejaba cero disparadores de alta, cero mesas y solo un contenedor. `local_supabase.sh` repone el disparador y los tres contenedores privados del ensayo. `beta_local.py` verifica con dos cuentas sintéticas y Auth, REST y Storage locales la bienvenida, recarga y transferencia con reintentos, la denegación de un segundo uso y de importes excesivos, el acceso a adjuntos propios y ajenos, el bloqueo de comprobantes y la privacidad de un WAV. Se cerró el clon con cinco asientos contables, 48.000.000 de fichas y diferencia cero. Sin SMS. No se probaron objetos históricos.

**Estado.** Sin migración nueva en este bloque. La restauración real con roles, archivos y servicios, el descuadre histórico y la preparación de una base limpia siguen pendientes. El propietario se reserva el restablecimiento. **NO-GO**.

## 43. Acceso de jugadores · 2026-12-14 · local

**Motivo y cambio.** El reenvío podía usar el número de otro flujo y una sesión bastaba para iniciar el cambio de clave. En `W/app/(auth)/{auth-actions,player-challenges}.ts`, formularios, middleware y utilidades de Redis, la verificación exige una referencia aleatoria por navegador, con cookie HttpOnly, flujo, caducidad de diez minutos y consumo único. El permiso de PIN se vincula al usuario. Hay cuotas por IP y por teléfono, sin continuar si Redis falla. Las URL no contienen el número. Verificar sanciones y dispositivo antes de conceder confianza. Se mantienen MFA administrativo y bloqueo local.

La demo usa teléfono y PIN. Se retiran el alta con Google y las passkeys del jugador. El callback de Google responde 410. La recuperación administrativa sigue disponible. El registro exige declaración de mayoría de edad y aceptación de condiciones, guardadas como metadatos. No equivale a verificación documental. Registro cerrado por defecto en producción y en `.env.example`. El guion de registro se adaptó sin grabar ni enviar mensajes.

**Verificación.** Las 12 pruebas nuevas fallaron antes de implementar el cambio. Pasaron 44 suites con 463 pruebas focalizadas, TypeScript y la revisión de sintaxis del guion. Sin migraciones en este bloque. Comprobar también las altas directas de Auth, Google desactivado en el proveedor, recuperación real de cuenta, Redis con GETDEL, Turnstile y OTP del piloto. La interfaz no controla por sí sola el proveedor.

## 44. Orientación, cupos y recuperación móvil · 2026-12-14 · local

**Causa.** El lobby podía reservar antes de llegar a la mesa y el SDK podía competir con los reintentos de la página. `W/components/game/{Lobby,ReconnectOverlay}.tsx`, `W/app/play/[id]/{page.tsx,reconnect-seat.ts}` y mensajes de búsqueda de mesa posponen la reserva en vertical, permiten salir, mantienen controles en una mano y conservan la referencia y el vencimiento al recargar. Tras los 60 segundos del servidor se consulta la situación. Sin recuperación autorizada se ofrece volver al lobby o reportar, sin reservar automáticamente. Se retiran acciones administrativas de la interfaz del jugador.

**Verificación.** Once fallos iniciales. Ocho suites con 205 pruebas aprobadas, incluidos giro, reconexión, respuestas tardías y caducidad. Cobertura focal del 99,87 % de líneas. Sin migraciones. Queda probar la pérdida de red y el giro en Safari iOS sin instalar la PWA y en Android.

## 45. Admisión y estado del motor · 2026-12-14 · local

**Causa.** Los parámetros del cliente no garantizaban una mesa válida y el instalador podía aceptar una respuesta de otra revisión. `G/rooms/BetaMesaRoom.ts` valida identidad, elegibilidad y catálogo activo único. Reserva como máximo cinco mesas por proceso, incluidas altas concurrentes. Usa la configuración y el identificador reales, libera cupo al fallar y da prioridad a las recuperaciones internas. `G/services/{engine-access,engine-health}.ts` y `G/app.config.ts` restringen orígenes y frecuencia de solicitudes y conexiones. Se retiró la semilla de la sincronización de clientes y se redujeron datos sensibles en registros del motor.

`/live` informa del proceso. `/health` y `/ready` devuelven 503 ante drenaje, arranque incompleto, recuperación degradada, contadores inciertos o configuración incompleta. Las reservas también impiden una sustitución. `infra/vps/mesa-deploy.sh` obtiene `MESA_ENGINE_VERSION` de la revisión verificada de cada imagen. Exige el SHA correcto al arrancar y al revertir.

**Verificación.** 26 fallos de integración y dos de persistencia al comenzar. Pasaron 241 pruebas focalizadas tras las últimas correcciones del motor y 12 pruebas del instalador, incluido el rechazo de una revisión distinta. TypeScript correcto. No se cambió el plazo de reconexión ni se abrió la recuperación financiera automática E-008. Se mantiene un único proceso de juego. La prueba de admisión local no mide carga sostenida ni interferencia con otro servicio del VPS.

## 46. Dependencias y compilación · 2026-12-14 · local

**SEG-12 y SEG-13.** Con la actualización autorizada, `apps/web/package.json`, `packages/eslint-config/package.json`, `pnpm-workspace.yaml` y `pnpm-lock.yaml` pasan Next.js y el complemento de ESLint de 16.4.2 a 16.4.6. Se retiró la dependencia directa de minimatch sin uso. Se fijaron versiones compatibles de body-parser, engine.io, ws, terser y serialize-javascript. La instalación congelada sin red fue reproducible. `pnpm audit --prod` bajó de 17 avisos (4 altos, 11 medios y 2 bajos) a 2, ninguno de Next.js. Siguen abiertos glob 7.2.3 por workbox-build (medio, salto mayor incompatible) y elliptic por la cadena de @colyseus/auth (bajo, sin parche disponible en la consulta).

`apps/web/next.config.ts` deja de publicar mapas del navegador. Falló primero el control de `W/__tests__/beta-publication.test.ts` y después pasaron las 64 pruebas. Compilación aislada de 58 rutas con Webpack, sin mapas públicos ni marcadores secretos de prueba en los recursos del cliente. Se corrigieron los avisos de lint de `apps/web/jest.config.mjs` y `turbo.json`. En `G/services/__tests__/AuditService.test.ts` se aísla explícitamente el caso sin clave del entorno sintético del hook. Un fallo inicial, después 3 de 3. Sin migración. Véanse la [guía de actualización](https://nextjs.org/docs/app/guides/upgrading/version-16) y la [configuración de mapas](https://nextjs.org/docs/app/api-reference/config/next-config-js/productionBrowserSourceMaps).

## 47. Soporte y preparación de campaña · 2026-12-14 · local

**BUG-03 a BUG-07.** Se reprodujeron la petición de ayuda sin asiento, la falta de cuota en consultas anteriores y el acceso administrativo con un solo factor. `M/20261215031711_beta1_support_limits.sql` es exclusiva de la demo. Exige asiento propio con actividad reciente, petición pendiente de hasta 500 caracteres y unicidad. Si hay duplicados previos, detener la migración y revisarlos. Restringe consultas, mensajes, ajustes y adjuntos al titular o a administración con AAL2 según la operación. Se permiten tres altas por diez minutos en cada categoría de ayuda, ticket y consulta anterior, 30 mensajes por minuto y diez adjuntos por diez minutos. Repetir la misma operación confirmada conserva su resultado.

`W/app/actions/support.ts` añade cuotas en Redis por usuario e IP y rechaza el intento si no puede verificarlas. `G/services/{socket,support-signals}.ts` valida al emisor, limita la frecuencia y descarta avisos repetidos. `W/components/admin/SupportConversationList.tsx` recupera por identificador y descarta respuestas tardías. `W/components/SupportChat.tsx` admite sugerencias con texto de hasta 2.000 caracteres y conserva el audio opcional de hasta dos minutos. `W/components/auth/access-help.tsx` permite copiar el correo de ayuda antes de iniciar sesión. No envía mensajes automáticamente.

**Preparación sin apertura.** `supabase/snippets/prepare_beta1.sql` crea una función temporal para el operador. Comprueba el destino, fecha, RLS, dependencias y ausencia de identidades, movimientos y archivos. Rechaza repetir la preparación. Configura tres mesas comunes de siete plazas, entrada de 50.000 y pique de 5.000, con campaña desactivada de 720 horas. No borra datos. El restablecimiento queda reservado al propietario.

**Evidencia.** Pasaron 110 pruebas del panel y acciones, 244 en 15 suites de interfaz y 241 del motor en los grupos focalizados. Con `rehearse.py` pasaron 44 pruebas SQL y tres restauraciones por cada base inicial, tanto desde 20261204000000 (22 migraciones) como desde la estructura 20261206000000 (20). `beta_local.py` comprobó preparación, rechazos y el circuito de §42 con Auth, REST y Storage locales, dos cuentas ficticias, 48.000.000 de fichas y diferencia cero. Falta comprobar los objetos históricos en el servicio real.

## 48. Verificación del candidato y disponibilidad · 2026-12-14

**Validación local.** En `beta1-demo` pasaron TypeScript en ambos proyectos, lint y diseño web, comprobación del diff y de sintaxis de shell y las 12 pruebas del instalador. Se reconstruyeron los tipos generados de Next.js tras detectar rutas retiradas. Jest aprobó 2.935 pruebas en 255 suites. La cobertura web fue del 99,56 % de líneas, 94,43 % de ramas y 98,94 % de funciones. Vitest aprobó 2.065 pruebas en 53 archivos, con 1.874 casos opcionales omitidos. Cobertura del motor del 94,81 % de líneas, 88,55 % de ramas y 90,75 % de funciones. Playwright enumeró 68 pruebas en 19 archivos y se ejecutaron las 11 de humo de CI.

**Contingencia.** Tras la migración de §47, `recovery_e2e.py --recovery-only` con esquema 20261206000000 pasó los dos casos seleccionados de PostgreSQL y Colyseus. Los otros 1.872 no se ejecutaron. En E-008 el motor deriva a revisión manual y se impiden nuevos movimientos. Se conserva la gracia de 60 segundos. El ejercicio no sustituye una prueba de caída y restauración con las dependencias desplegadas.

**Lectura remota sin cambios.** El proyecto web existente de Vercel apunta a `apps/web`. No se observaron nombres de configuración `MESA_BETA_`. Se encontraron nombres de Redis y Turnstile, sin demostrar conectividad ni dominios. El motor estable respondió a salud. En el VPS no se observó motor de beta activo. No se identificaron destinos dedicados de OneSignal o LiveKit. La consulta de solo lectura de Twilio Verify devolvió [70051](https://www.twilio.com/docs/api/errors/70051) con HTTP 401. Revisar la autorización de la CLI. No permite inferir si hay saldo ni si se entrega el OTP. No se enviaron mensajes.

**Antes de abrir. NO-GO.** Explicar el descuadre histórico de ECO-06. Restaurar una copia real aislada con identidades, archivos y dependencias gestionadas antes de cualquier restablecimiento. Verificar la nueva línea base y el destino de cada servicio. Probar Redis privado, OTP colombiano, Turnstile, recuperación, MFA de administración, alertas independientes, servicios opcionales activados, actualización de PWA y el protocolo de pausa y reversión. Completar la prueba en teléfonos físicos, con tres jugadores y carga sostenida junto al otro servicio del VPS. La campaña y el registro deben permanecer cerrados hasta el visto bueno.

**Cinco manos simultáneas.** Con el motor compilado, Redis, SDK de Colyseus y Supabase en local se amplió el catálogo de prueba a seis mesas. Quince jugadores sintéticos ocuparon cinco mesas de tres, se rechazó crear una sexta y una reconexión rotó la referencia. Los primeros guiones cerraban conexiones durante el reparto o sin resolver la elección «Llevo juego» y provocaban revisión manual. Se corrigió el simulador para esperar al final y responder a la elección. Desde un clon limpio se liquidaron cinco de cinco manos, sin alertas ni plazas residuales. La conciliación comprobó 16 cuentas y 51 asientos (16 bienvenidas, 20 apuestas, cinco premios, cinco devoluciones y cinco comisiones), sin operaciones inválidas ni diferencia de saldo. No se relajó el bloqueo de una salida durante una operación pendiente. Es una prueba funcional y no mide la capacidad del VPS.

**Control de versiones.** Los commits `24a6c2c`, `8aac3ba` y `1389e6b` pasaron los hooks completos. El lote web incluye plantillas públicas, guías y el control de publicación. La rama `beta1-demo` mantiene desactivados el despliegue Git en `apps/web/vercel.json` y la publicación de la imagen sin habilitación expresa en `.github/workflows/main.yml`. Validar CI y revisión sobre la revisión exacta publicada en GitHub. No se modificó `main` ni se aplicaron migraciones remotas.

## 49. Revisión de la rama y cierre de manos · 2026-12-14

**GitHub.** Se creó solo `beta1-demo` en `c10d417`. [CI de ese commit](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49458687875) aprobó las dos tareas de calidad y Playwright. Se omitió GHCR y no se registraron despliegues de la rama. `main` permaneció en `be418e2`. La revisión de CodeRabbit contra main excedió los 300 archivos admitidos. Se revisaron por separado Supabase, motor, rutas, componentes, bibliotecas, utilidades web e infraestructura. Los informes parciales se contrastaron con el árbol completo. No se abrió una propuesta de integración en main.

**Motor y dinero.** El ensayo anterior detectaba diferencias de saldo pero no distinguía un final anticipado de una mano aún abierta. `G/rooms/MesaRoom.ts` y `G/services/SupabaseService.ts` separan la transición a `finished` del guardado de la repetición. Se exige el acuse de la misma mano. Si falta, se bloquea la mesa sin repetir premios ya confirmados. La migración exclusiva `M/20261215041003_beta1_settlement_review.sql` comprueba los recibos de banda, serializa apuestas y cierre, exige que premios brutos y devoluciones cubran todas las apuestas y registra la hora. La revisión manual por evidencia insuficiente conserva la discrepancia visible.

La validación de juego sigue la identidad del asiento y mantiene el nivel reservado al liquidar un pozo lateral. `G/rooms/core/ConnectionManager.ts` intenta liberar solo la referencia de una reserva incierta y rechaza un reingreso con saldo distinto al punto de recuperación. `G/services/wallet-movements.ts` incluye el envío demo y evita saltárselo al aplicar un ajuste posterior. En `G/services/ledger-reconciliation.ts` una alerta sin respuesta deja de bloquear la cola tras cuatro segundos. Los envíos del chat ya incluyen el identificador del adjunto. La diferencia de conciliación ya se calcula como libro menos billeteras.

**Acceso y adjuntos.** `M/20261215041001_beta1_access_review.sql` retira alias derivados del teléfono cuando se cambia o elimina, evita un alias provisional con datos de contacto, aplica la proyección segura en avisos de amistad y exige AAL2 en cinco consultas administrativas de repeticiones finalizadas. Las entregas masivas deben coincidir con su difusión y los avisos individuales pasan por la RPC auditada. No se puede atribuir un alias numérico a un teléfono cambiado antes de la migración sin evidencia del valor anterior. `M/20261215041002_beta1_storage_quota.sql` limita a diez cargas de adjuntos en diez minutos por usuario, incluidas las que aún no se registraron en soporte.

**Validación local.** Se reprodujeron el cierre sin confirmar, la liquidación incompleta, el abono de banda sin respaldo, la pérdida de movimientos, la entrega de alertas sin respuesta, el acceso a repeticiones sin segundo factor y la undécima carga sin registro. `supabase/rehearsal/rehearse.py` aprobó 48 pruebas SQL y tres restauraciones por esquema (25 migraciones desde 20261204000000 y 23 desde 20261206000000). Pasaron los dos casos seleccionados de recuperación, nueve controles focalizados de cierre y replay y 153 de servicios y conciliación. En el ensayo con Storage local, `supabase/rehearsal/beta_local.py` comprobó también la cuota antes del registro. Sin cambios en servicios remotos.

**Repetición con el motor recompilado.** En el clon con las 23 migraciones se repitieron las cinco manos simultáneas de §48. PostgreSQL confirmó cinco estados `finished` y cinco fechas de finalización. Quedaron cero plazas y cero alertas, y se verificaron los 51 movimientos de las 16 cuentas con diferencia cero. Sin despliegue.

## 50. Acceso, recuperación y soporte tras la revisión · 2026-12-14 · local

**Acceso.** `W/app/(auth)/{auth-actions,player-challenges}.ts` renueva la referencia y su cookie solo si se aceptó el reenvío y la clave sigue vigente. EXPIRE no recrea una referencia ya consumida. Un error de rotación devuelve al formulario sin marcar el dispositivo como confiable. `W/utils/redis.ts` acota la espera de la primera conexión a tres segundos sin repetir GETDEL. `W/utils/supabase/middleware.ts` responde 503 si falla la consulta del perfil. No admite un jugador sin comprobar el dispositivo ni invalida la sesión por ese fallo transitorio. Se comprobó con Redis desechable la renovación a 600 segundos y el rechazo tras consumir la clave.

**Billetera.** `W/app/actions/{wallet,transfer}.ts` normaliza las referencias UUID antes de pedir y validar el recibo. Para no mezclar un saldo anterior con movimientos posteriores se vuelve a leer la revisión del saldo tras paginar. Se permite una repetición y se omite el saldo si sigue cambiando. Los recibos muestran el saldo histórico al confirmar. La acción de depósito ya no se importa y las pruebas exigen que el retiro siga deshabilitado. Los 159 casos de billetera, envíos y soporte pasaron después de seis fallos iniciales.

**Recuperación móvil.** `W/app/play/[id]/page.tsx`, `W/components/game/{Lobby,LobbyParts,ReconnectOverlay}.tsx` y sus pruebas vinculan la consulta al intento de conexión y permiten volver a pedir el estado tras cinco segundos sin mostrar una partida parcial. La entrada respeta el mínimo de la mesa activa, que el motor vuelve a verificar al reservar. Los avisos de igualada parcial y resto se contrastaron con `ShowdownCommand` y `PlayerActionCommand`. Ambos limitaban el aporte a las fichas disponibles dentro del presupuesto de la mano. Pasaron 228 pruebas en siete suites.

**Soporte.** `W/app/actions/support.ts` conserva el objeto si hay incertidumbre sobre el registro, incluso si una lectura inmediata aún no devuelve la fila. La limpieza exige rechazo SQL y ausencia comprobada. `W/components/SupportChat.tsx` actualiza estado, respuestas y archivos tras reconectar a ambos perfiles. Descarta las consultas anteriores, mantiene el cierre al volver a un ticket y avisa si falla la subida. `W/components/admin/SupportConversationList.tsx` vuelve a consultar la bandeja autorizada tras renovar la sesión o perder el aviso. `listAllTickets(undefined, id)` ya filtraba en SQL por identificador. `UserMessageControl.tsx` estabiliza el foco y bloquea el doble envío mientras espera. Ante un acuse perdido, verificar la entrega administrativa antes de repetirla. Pasaron 89 pruebas de chat y bandeja y 27 de bandeja y moderación, con solapamiento.

**Alcance.** Los informes por directorio no incluían los cambios de otros módulos. Se descartaron referencias a exportaciones antiguas tras revisar las importaciones y compilar el árbol completo. El destino de la demo es obligatorio en el archivo de ejecución del motor y se documenta en [la guía de publicación](../deployment/vps_actualizacion_motor.md). Sin migraciones adicionales a §49. Sin cambios en la configuración ni en las bases remotas. Mantener el **NO-GO** de §48.

**Resultado de integración.** El primer hook de §49 reprodujo cuatro comprobaciones de rotación que leían el repartidor antes de confirmar el cierre. `cleanupRound` devuelve la promesa de cierre cuando procede. Las pruebas esperan el acuse y conservan las expectativas de rotación. Pasaron los 14 casos focalizados y el hook de `4519587` con 2.967 pruebas web y 2.079 de motor (1.874 opcionales omitidas). TypeScript, lint y diseño correctos. La medición web anterior al último caso administrativo cubrió 2.966 pruebas, 99,57 % de líneas, 94,46 % de ramas y 99,01 % de funciones. El ensayo de Auth, REST y Storage se repitió con las tres migraciones de §49 y terminó cerrado con diferencia cero. Comprobar de nuevo la ejecución de CI de la punta de la rama antes de valorar cualquier publicación.

## 51. Reembolsos y conexiones tardías · 2026-12-14 · local

**Revisión de §49 y §50.** Los hooks de `4519587` y `4b5f0be` aprobaron cada uno 2.967 pruebas web y 2.079 de motor. La revisión de CodeRabbit de los cambios posteriores a `c10d417` motivó las pruebas de regresión de este bloque.

**Fichas.** Un reembolso a otro jugador podía cuadrar el pozo. Se corrigió `supabase/migrations/20261215041003_beta1_settlement_review.sql` antes de publicarla y se amplió su prueba homónima. El cierre exige que los reembolsos de cada jugador estén cubiertos por sus propias apuestas. Una cuenta sin movimientos puede esperar su primer OTP con saldo cero. Si tiene movimientos debe existir una única bienvenida. Las migraciones de demo pertenecen exclusivamente a `beta1-demo` y a su base aislada. No incorporar esta rama a `main` ni aplicar estas migraciones en la futura base de dinero real.

**Motor.** En `apps/game-server/src/rooms/MesaRoom.ts` una renovación tardía del permiso de sala podía bloquear una mano ya terminada. Se detienen las renovaciones al solicitar el cierre o confirmar la cancelación. Sin acuse del cierre, el pago al jugador sin rivales no se muestra y la mesa queda en revisión. `__tests__/MesaRoom.test.ts` cubre ambas condiciones.

**Web.** `W/app/play/[id]/page.tsx` descarta la sala y las cartas anteriores al cambiar de destino. La petición de sincronización tras cinco segundos pertenece a la conexión que la inició. `W/utils/supabase/middleware.ts` conserva las cookies renovadas en un 503 de perfil. `W/components/admin/SupportConversationList.tsx` atiende una reconexión acumulada aunque la primera consulta falle o sea rechazada. Se ampliaron las tres suites correspondientes.

**Resultados.** Se reprodujeron los fallos antes de corregirlos. Pasaron 139 pruebas web y 16 de motor focalizadas, TypeScript en ambas aplicaciones, lint y diseño. Cada uno de los dos ensayos de PostgreSQL aprobó 48 pruebas SQL y la restauración, con 23 migraciones sobre la estructura reciente y 25 sobre la anterior. También pasaron los dos casos de recuperación con PostgreSQL y el ensayo de Auth, REST y Storage con datos sintéticos. Se detuvo Supabase local. No se aplicaron migraciones remotas ni se activaron despliegues. La [CI de la primera publicación de la rama](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49458687875) solo cubre hasta `c10d417`. Verificar el SHA vigente en [Actions](https://github.com/joseCarlos1342/Mesa_primera/actions/workflows/main.yml?query=branch%3Abeta1-demo) y mantener el registro cerrado hasta completar los controles de §48.

## 52. Privacidad al actualizar la PWA e integridad histórica · 2026-12-14

**ECO-06.** Una consulta agregada de solo lectura en Supabase confirmó la diferencia documentada de −1.000.000 de centavos (créditos menos débitos menos saldo de las billeteras). Se comprobó la continuidad por `sequence`, comparando el saldo posterior menos el movimiento firmado con el saldo anterior de la secuencia, partiendo de cero. El efecto neto de las diferencias anteriores al 10 de abril de 2026 a las 03:33:35 UTC ya explica la magnitud del desfase. Se usó como referencia la fecha del archivo `20260410033335_fix_ledger_ordering_and_reconcile.sql`. No demuestra el momento de ejecución ni la causa. Los últimos saldos coinciden con las billeteras, pero la secuencia presenta discontinuidades. Investigar las aperturas, el orden histórico y los comprobantes sobre una copia restaurada antes del corte. No se copiaron filas ni se alteraron los datos.

**Actualización web.** El perfil de Chromium conservaba respuestas sintéticas con `private, no-store` en las cachés de páginas, API y vídeo. `apps/web/next.config.ts` desactiva las reglas dinámicas predeterminadas de Workbox y la copia del inicio. Se conserva la precarga de archivos públicos y se exige revalidar `sw.js`. `apps/web/public/beta-cache-cleanup-v1.mjs` elimina al activar únicamente los almacenes dinámicos de la versión anterior. La navegación y las consultas privadas requieren conexión. `W/__tests__/app-icons.test.ts` y `apps/web/scripts/check-beta-target.mjs` comprueban la configuración y el artefacto generado.

**Pruebas.** Primero fallaron dos pruebas nuevas y la comprobación de privacidad con dos compilaciones locales bajo el mismo origen. Tras corregirlo, Chromium actualizó el controlador, eliminó las tres copias, mantuvo sin caché el manifiesto y las nuevas consultas privadas, y cargó 153 paquetes de JavaScript nuevos en la precarga. Pasaron 77 pruebas focalizadas y 11 de humo de Playwright, TypeScript, lint, diseño, compilación de 58 rutas y comprobación del destino. OneSignal estaba desactivado. Repetir con dispositivos físicos y las integraciones que se habiliten.

**Motor.** El hook de `e13582e` aprobó 2.970 pruebas web y 2.081 del motor. De las 1.874 opcionales, dos se ejecutaron por separado en §51. Con el motor recompilado, las tres primeras tandas del ensayo ampliado de §48 cerraron quince manos de cinco mesas en 321 segundos con 15 jugadores sintéticos concurrentes. Tras cada tanda se comprobó el rechazo de la sexta mesa, la rotación al reconectar, cero plazas restantes y conciliación sin diferencias ni anomalías (121 asientos acumulados). Hace falta medir el VPS compartido con carga sostenida. La verificación de la rama no cambia el NO-GO de §48. Sin nuevas migraciones ni despliegues en este bloque.

## 53. Preparación de campaña y recuperación aislada · 2026-12-14

**Resultado de §52.** La [CI de 9f4d9b5](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49465433150) aprobó compilación, cobertura y humo. Se omitió la publicación del motor. El hook aprobó 2.972 pruebas web y 2.081 del motor. CodeRabbit CLI no informó hallazgos en los últimos 15 archivos revisados. El piloto local completó seis tandas, 30 manos y 226 asientos en 634 segundos. Tras cada tanda quedaron cero plazas, cero anomalías y diferencia cero. El procesador de audio recibió una señal sintética en Chromium y Firefox. WebKit no arrancó por bibliotecas del sistema pendientes.

**Causa y corrección.** `supabase/snippets/prepare_beta1.sql` admitía un clon con el control de liquidación desactivado. También se reprodujo la aceptación con el evento equivocado y con una política de voz invertida. Se verifican ahora 21 disparadores, RLS de Storage, cinco políticas restrictivas y las restricciones de tamaño y formato del audio antes de crear las mesas. Se compara la representación de las políticas en PostgreSQL. Si otra versión la cambia, contrastar las definiciones y repetir las pruebas en esa versión antes de modificar el control. Mantener los escritores detenidos y verificar por separado la identidad del proyecto y la versión de las migraciones.

**TDD.** `supabase/tests/20261215041003_beta1_preparation.test.sql`, registrada en `supabase/rehearsal/rehearse.py`, rechazó 16 configuraciones incompletas, preparó tres mesas y una campaña cerrada por 720 horas en el caso válido e impidió repetir la preparación. Pasaron 49 pruebas SQL y tres restauraciones en cada esquema (23 y 25 migraciones pendientes), además de seis pruebas del verificador. El ensayo de Auth, REST y Storage en Docker pasó con dos usuarios y cinco asientos. Sin nuevas migraciones.

**Recuperación local.** Se detuvo el clon con datos sintéticos, se cifraron por separado los volúmenes locales de PostgreSQL y Storage y se comprobó la integridad antes de restaurar en otros dos volúmenes. Una copia alterada se rechazó. El segundo proyecto Docker arrancó desde el respaldo. Coincidieron las huellas de las cuentas, identidades, sesiones, factores, perfiles, economía, campaña, referencias de soporte, voz y contenedores comprobados. Se verificaron los bytes y metadatos de 11 objetos y un valor sintético de Vault. Se inició una sesión nueva con contraseña y TOTP, se leyó el PDF propio y se denegó la lectura directa del WAV. La conciliación dio cero. Ambos proyectos de ensayo quedaron detenidos.

**Antes del corte.** El ensayo de volúmenes locales no demuestra la restauración de Supabase Cloud. Mantener el proyecto actual intacto hasta autorizar y verificar la copia cifrada real de base y archivos, verificar dependencias externas, aclarar ECO-06 y contrastar referencias de Storage. Aplicar el [procedimiento de respaldo y reversión](../deployment/README.md#respaldo-de-beta-1) con el registro cerrado. Sin cambios de servicios remotos, publicación de imágenes ni despliegues. **NO-GO para apertura pública.**

### 53.1. Referencias cortas de Beta 1 · 2026-12-15 · local

La migración `20261216023333_referencias_beta1.sql` pertenece a la base exclusiva de Beta 1 y se aplica antes de habilitar la campaña. La primera apertura numera el catálogo activo por posición del lobby y asigna referencias a las manos aún abiertas para poder recuperar sus salas. Las partidas ya terminadas conservan su historial. Cada serie empieza en 1 y puede tener saltos si se revierte una transacción. Pausar la campaña, reintentar una operación o reconectar a un jugador conserva las referencias ya emitidas. Los registros previos mantienen sus identificadores anteriores.

| Referencia | Qué identifica |
|---|---|
| `J-1` | Jugador al recibir la bienvenida. Se muestra por separado en el perfil. |
| `BIE-1`, `REC-1` | Bienvenida y recarga gratuita, respectivamente. |
| `TRF-1` | Un envío de fichas desde la billetera o la mesa. Ambas partes ven el mismo código. |
| `M-1`, `SAL-1` | Mesa del catálogo y sala abierta en el motor. Otra sala de la misma mesa recibe otro número. |
| `MAN-27`, `MAN-27/3` | Mano y tercer asiento de esa mano. La posición se guarda al confirmar la operación, incluidos reembolsos posteriores. |
| `CAS-1` | Serie compartida por chat de soporte, reporte, reclamo y solicitud de ayuda en mesa. Las respuestas conservan el número del caso. |
| `INV-1`, `INC-1`, `ALE-1` | Investigación, incidente de recuperación y alerta del servidor. |
| `SAN-1`, `AUD-1`, `DIF-1` | Sanción, asiento de auditoría y difusión. |

En Consultas, `trf1` y `TRF-1` encuentran ambos asientos del mismo envío. Para buscar un apodo coincidente se escribe `@trf1`. Un administrador con segundo factor puede consultar la mano al finalizar. Los códigos son etiquetas de seguimiento. La autorización, los UUID, las referencias financieras de idempotencia y los enlaces técnicos se conservan. La migración no reescribe el ledger.

**Dinero real, propuesta pendiente para main.** Reservar `DEP` para depósitos, `RET` para retiros, `BON` para bonos, `AJU` para ajustes y `COMP` para compensaciones. La solicitud de depósito o retiro debe conservar su número hasta su resolución y vincularse al asiento confirmado. Conservar la referencia bancaria aparte. Para transferencias, vincular `TRF` al identificador de operación y mantener las dos contrapartidas. Esta migración de demostración no habilita ni numera pagos reales.

**Validación local.** En la rama de referencias, 53 ensayos SQL cubrieron 30 migraciones. La recuperación desde el esquema anterior al panel reaplica todas las migraciones posteriores y compara el esquema final con el restaurado. La prueba de transferencia desde mesa exige que el recibo coincida con la referencia persistida después de perder una respuesta. El reintento conserva ese código, los dos asientos contables y el saldo total.

## 54. Recorrido del jugador y pausa de la campaña · 2026-12-14

**Alcance.** La [CI de 714b5be](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49468600477) pasó sin publicar el motor. Faltaba comprobar que la web, Redis y Supabase funcionaran juntos desde el alta hasta la consulta de un reporte. Se usó una copia local de ese código con Next.js 16.4.6 en desarrollo, Chromium a 390 × 844 y un clon desechable de Supabase con el esquema 20261204000000 y 25 migraciones. El ensayo usó códigos de prueba locales, sin SMS ni Turnstile real. Solo se actualizó este seguimiento. Sin nuevas migraciones.

**Registro y fichas.** Dos jugadores sintéticos completaron el formulario, la verificación telefónica y el PIN. Cada uno recibió una bienvenida de 16.000.000. El primero confirmó una recarga automática por el mismo importe. Al volver a la ruta vio el recibo. La billetera rechazó un envío de 51.000 y aceptó uno de 50.000. Tras recargar la página, el emisor vio ambos cupos usados y 31.950.000 fichas. El destinatario vio 16.050.000 y conservó sus cupos. Las dos billeteras sumaron 48.000.000 de fichas, sin diferencias con los cinco asientos del ledger. El destinatario completó los seis pasos de la guía, incluido un reintento sobre el máximo de 100.000 por mano. Al volver a Inicio se conservó el avance. Los ejemplos dejaron intactos el saldo y los cupos.

**Voz.** Desde «Contar un problema» se grabó una señal sintética con el dispositivo simulado de Chromium. La grabación terminó automáticamente a los 120 segundos. El envío devolvió una referencia y se comprobó un único WAV de 2.880.044 bytes asociado al reporte en Storage. El autor reprodujo la nota desde «Mis reclamos» y el otro jugador no vio el reporte.

**Pausa.** Con la campaña local desactivada, Inicio, Mesas, Billetera y Recarga mostraron el bloqueo. El formulario detuvo una tercera alta. Se mantuvieron dos cuentas y cinco asientos, y el autor pudo volver a escuchar la nota. El servicio local de Auth seguía anunciando altas habilitadas. Para cerrar el registro hay que verificar también la configuración del proveedor. Se detuvieron los servicios de prueba y se retiraron los volúmenes del clon.

**Decisión.** Se mantiene el **NO-GO** de §48 y §53. Quedan pendientes la copia restaurada del proyecto real, la conciliación histórica, la configuración del entorno de beta y las pruebas con OTP real y dispositivos físicos. Sin cambios en servicios de producción.

## 55. Revisión de la PR #4 y correcciones compartidas · 2026-12-15

**Punto de partida.** La [PR #4](https://github.com/joseCarlos1342/Mesa_primera/pull/4) incorporó los ocho commits de §24 y la ayuda de Android. Los 20 hilos originales y dos adicionales quedaron resueltos en GitHub. En los dos avisos SQL de §19 se comprobaron la política de lectura del titular y los valores predeterminados para las repeticiones. El ensayo de la PR pasó 29 pruebas SQL y la restauración. La [CI de 126a201](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49549931377) aprobó ambas coberturas, compilación y humo. La publicación del motor se omitió.

**Aplicación a la demo.** Se adaptaron las correcciones de `126a201` a `support.ts` y `SupportChat.tsx` con los límites de la demo. Si se pierde la respuesta del registro, se comprueban la ruta, el autor y el ticket antes de recuperar el adjunto. Al desmontar, cerrar o salir del chat se cierra la pestaña pendiente y se descarta la firma tardía. Se reprodujeron los fallos antes de aplicar las correcciones y pasaron 167 pruebas de soporte. En `MesaRoom.test.ts`, la prueba de `0c1f629` aísla el reparto ante llamadas de otra partida y exige dos referencias distintas. Pasaron 45 casos relacionados, TypeScript en ambos proyectos y lint web. Sin cambios en el motor desplegado ni migraciones nuevas.

**Separación.** Las invitaciones, los reportes de la campaña, los tutoriales y las fichas permanecen en la demo. Mantener el registro cerrado hasta cumplir §48 y §53. Sin autorización para copiar datos personales, migrar la base ni activar despliegues.

## 56. Origen del descuadre histórico y revisión de archivos · 2026-12-15

**ECO-06.** La consulta agregada de solo lectura explica los −1.000.000 de centavos de §52. Después del ajuste del 8 de abril hubo dos partidas en las que el premio y la comisión compartían fecha y hora. El UUID del premio era mayor. Con el orden de `20260407000000_player_transfers.sql` el siguiente movimiento tomó como saldo inicial el importe anterior al cobro de la comisión. Ambas comisiones constan como débitos en el libro. Su suma explica la diferencia completa al contrastar cada cuenta por separado. Otros saltos históricos se compensan en el neto.

**Por qué persistió.** `20260410033335_fix_ledger_ordering_and_reconcile.sql` cambió la lectura a `sequence` y comparó el último saldo registrado con la billetera. Ambos coinciden aunque difieran del neto acumulado. Mantener las dos comprobaciones de §38. Un movimiento ordinario modificaría por igual el neto y la billetera y dejaría la misma diferencia. Conservar el original sin volver a cobrar comisiones ni modificar asientos.

**Regresión.** En `supabase/tests/20261215013358_beta1_ledger_reconciliation.test.sql` se forzó el empate del premio y su comisión con UUID en orden inverso. Al sustituir el criterio de lectura por el antiguo en un clon desechable, la apuesta siguiente partió de un saldo superior en 95.000 centavos sintéticos. Con la secuencia vigente partió del neto y la conciliación dio cero. Pasaron las 49 pruebas SQL del ensayo local con 25 migraciones y tres restauraciones. Auth y Storage fueron simulados.

**Storage.** Se cruzaron las rutas registradas de incidencias, soporte y comprobantes con el catálogo y se distinguieron los avatares ajenos al contenedor. Las referencias revisadas tienen objeto. Hay archivos de más de 24 horas sin referencia en incidencias y comprobantes. Coinciden en tamaño, tipo y ETag con archivos registrados. Esos metadatos no prueban identidad de contenido ni titularidad. Conservarlos sin reasignar ni eliminar. Aplicar el [procedimiento de recuperación](../deployment/README.md#respaldo-de-beta-1) y comparar SHA-256, procedencia y permisos sobre la restauración autorizada.

**Decisión.** Continúa el **NO-GO**. Se identificó la causa histórica. ECO-06 sigue abierto hasta verificar la línea base limpia con cobertura completa y cero diferencias por cuenta y globales. Falta verificar la restauración real y resolver la conservación de cada archivo. Sin descarga de archivos, copia de datos personales, cambios en la base remota ni despliegues.

## 57. Infraestructura y servicios antes del corte · 2026-12-15

**Decisión. NO-GO.** Se revisó la configuración remota en modo de solo lectura. La portada y la salud del motor estable respondieron por HTTPS. La [CI de 860d1f6](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49566892042) aprobó calidad y navegador y omitió la publicación del motor. La consulta del catálogo de GHCR no permitió confirmar imágenes disponibles. No se activaron servicios ni se enviaron mensajes.

| Área | Evidencia | Condición para abrir |
|---|---|---|
| Web y DNS | El despliegue de producción revisado corresponde a `main`. No se identificó un proyecto independiente publicado para la demo. | Verificar proyecto, rama, orígenes, certificados, redirecciones de Auth y Turnstile en el dominio definitivo. |
| Motor y Redis | El motor y Redis estables comparten su red. Faltan los recursos separados de la demo en el VPS. OPS-01 sigue abierto. | Comprobar el recorrido privado con TLS desde la web y verificar con datos sintéticos que ambos clientes ven el mismo Redis. Ensayar carga, alertas y reversión. |
| Supabase | Hay 23 migraciones pendientes respecto a la rama. Faltan la campaña, la conciliación de la demo y el contenedor de voz. | Cumplir §53 y §56. Verificar el cierre efectivo de altas directas y proveedores durante el corte, además del bloqueo de la interfaz. Validar MFA con una cuenta de prueba. |
| OTP | Auth muestra Twilio Verify habilitado. Las consultas de la CLI a Verify y saldo devolvieron HTTP 401 con [70051](https://www.twilio.com/docs/api/errors/70051). | Restablecer el acceso de consulta, comprobar saldo y servicio y, con autorización, probar entrega y validación de un código colombiano. La respuesta de la CLI no determina el estado de la integración de Auth. |
| Servicios opcionales | No se acreditaron destinos independientes de OneSignal y LiveKit ni recepción externa de alertas. | Mantener apagadas las integraciones sin validar según §41. Asegurar un canal operativo de avisos y probarlo antes de abrir. |

**Validación local.** Pasaron las 12 pruebas de publicación de `infra/vps/tests/test_release.py`, 71 de la web sobre publicación, destino y registro y 35 del motor sobre destino. Se comprobó la sintaxis de ambos scripts del VPS. Los resultados corresponden al código de la rama. Quedan pendientes las verificaciones en el entorno de demo del [procedimiento de publicación controlada](../deployment/vps_actualizacion_motor.md#publicación-controlada).

## 58. Coordinación entre Vercel, el VPS y Redis · 2026-12-15

**Problema.** El nombre de Redis en Docker solo se resuelve dentro de su red. La comprobación anterior aceptaba dos copias de una URL TLS sin acreditar que el motor y la web compartieran instancia. §57 tampoco acreditó una ruta privada desde Vercel.

**Decisión para la demo.** `apps/web/src/utils/beta-bridge.ts` llama por HTTPS a un servicio independiente de `apps/game-server/src/beta-bridge.ts`. La web exige un origen reservado en su zona y credenciales de servicio. Se firman peticiones y respuestas. El proceso del VPS rechaza mensajes vencidos o repetidos y restringe las operaciones y claves. No acepta instrucciones Redis arbitrarias. Ante fallos de la demo publicada, la web deniega los intentos sujetos al límite distribuido. El cliente directo sigue disponible en desarrollo local.

**Preparación.** `infra/vps/compose.beta1.yml` separa conector, servicio y Redis, sin puertos publicados. El perfil del túnel requiere activación explícita. `redis-beta1.acl.template` separa el usuario del servicio del usuario del motor. El [procedimiento de coordinación](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps) cubre la preparación, la aceptación y la reversión.

**TDD y ensayo.** Se reprodujeron el uso incorrecto de la ruta local en la demo y la aceptación de un destino ajeno antes de corregirlos. Pasaron las pruebas de web, motor e infraestructura, TypeScript, lint, compilación y comprobación del artefacto. Se validó Compose contra su esquema. En el [ensayo HTTPS](../testing/TESTING.md#redis-entre-la-web-y-el-motor), Redis real aplicó las ACL, dos de seis intentos simultáneos pasaron con límite dos y un permiso solo se consumió una vez. Se comprobaron supervisión, voz, cambio de sesión, caída y rechazo de repeticiones. Access se simuló localmente.

**Compatibilidad.** CodeRabbit señaló que la carga global de certificados del ensayo requería Node 24.5. Se reprodujo el fallo simulando la ausencia de esa función en Node 24.22.2. Ahora la prueba confía en el certificado efímero solo en la conexión de loopback. Pasaron el ensayo directo, el de HTTPS y el de compatibilidad.

**Pendiente. NO-GO.** OPS-01 requiere confirmar disponibilidad y coste del servicio de acceso, tratamiento de datos, imágenes y credenciales independientes, despliegue autorizado y prueba real de las dos aplicaciones con el túnel, incluida carga y reversión. No se crearon recursos remotos, no se instalaron dependencias ni se modificó la configuración activa.

## 59. Preparación local del entorno de la demo · 2026-12-15

**Estado de los destinos.** En la consulta de solo lectura no se vieron el proyecto Vercel propuesto ni registros DNS para `beta`, `motor-beta` y `redis-beta1` en la zona del juego. Queda por confirmar el acceso a la administración de Cloudflare Access y del túnel. Estos nombres son propuestas. No hay reserva ni despliegue acreditado.

**Fallo del motor.** La comprobación del origen web dependía de activar las notificaciones. La validación de arranque podía admitir un origen ajeno o credenciales vacías o iguales. Se reprodujeron siete casos en rojo en `beta-target.test.ts`. Ahora `apps/game-server/src/services/beta-target.ts` los rechaza antes de cargar las colas y las salas, incluso con notificaciones desactivadas.

**Preparación.** `infra/vps/prepare-beta1.mjs` genera siete archivos privados por revisión, con cuatro claves internas independientes. Reserva campos vacíos para las credenciales de proveedores y los digests. Se corrigió también la escritura parcial ante errores. El [procedimiento operativo](../deployment/vps_actualizacion_motor.md#preparación-local-de-los-destinos-de-beta-1) describe los destinos, permisos y comprobaciones. El registro queda cerrado en la plantilla.

**Validación.** Pasaron las 74 pruebas dirigidas del motor, TypeScript, las 14 pruebas de publicación y las seis del preparador que se incorporan a CI. El ensayo local de Redis por HTTPS comprobó las ACL. Caddy interpretó el sitio de ejemplo con los puertos 2667 y 2668 mediante `adapt`, sin recargar la configuración activa. Quedan por probar el DNS, los certificados y la ruta completa en destino.

**NO-GO.** OPS-01 sigue abierto. Se necesitan accesos y costes confirmados, aprobación del tratamiento de datos, aprovisionamiento independiente y prueba de carga y reversión. El respaldo, el ensayo de restauración, las migraciones y la publicación de los servicios siguen pendientes de autorización. Se mantiene la separación de `main`.

## 60. Proyecto web separado y estado de Cloudflare · 2026-12-15

**Punto de partida.** La [CI de 62ada88](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49674274935) aprobó calidad y navegador. La publicación de la imagen se omitió. CodeRabbit revisó los siete archivos sin hallazgos. La preparación privada corresponde a esa revisión. Si cambia la revisión de entrega, comprobar de nuevo la etiqueta, las imágenes y la configuración antes de publicar.

**Destinos confirmados.** Se reservaron en el plan los nombres `beta`, `motor-beta` y `redis-beta1` bajo la zona del juego. En la consulta de Cloudflare no se encontraron esos registros ni un comodín. Las consultas A y AAAA no devolvieron direcciones. No se publicaron registros ni se asignaron dominios personalizados.

**Vercel.** Se creó el proyecto independiente `mesa-primera-beta1` para Next.js, con raíz `apps/web`. Vercel asignó Node 26 al crearlo. Con autorización se fijó Node 24.x de acuerdo con `package.json`. La lectura posterior confirmó el proyecto correcto, vistas previas desactivadas, Git desvinculado, cero variables de proyecto y cero despliegues. El dominio automático de Vercel no sustituye al dominio aprobado.

**Cloudflare y VPS.** Access devolvió `access.api.error.not_enabled`. No se vio ningún túnel activo de la demo. Falta completar el [alta de Zero Trust](https://developers.cloudflare.com/cloudflare-one/setup/), verificar el plan gratuito y aprobar el tratamiento de datos antes de conectar tráfico. No se introdujeron datos de pago ni se aceptaron contratos. El VPS tiene Caddy y Compose. Los puertos 2667 y 2668 estaban libres y faltaba el actualizador de la demo en su ruta de destino. La cuenta de consulta no permitió confirmar las redes y contenedores de Docker.

**Ensayo local.** Se validaron los tres orígenes confirmados con el preparador de §59 y credenciales simuladas. Sin ID del proyecto o sin credenciales de Access, la validación web bloqueó la publicación. Con los valores simulados, el registro permaneció cerrado. El borrador privado de Access limita la política a un token de servicio. En seis casos simulados de enrutamiento solo se admitió el nombre de coordinación con la ruta exacta. La prueba local no acredita el filtrado real del proveedor.

**NO-GO.** OPS-01 sigue abierto. Completar la [coordinación privada](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps) con autorizaciones separadas. Verificar que la web y el motor usen el mismo Redis, probar fallos y reversión y conservar el cierre de altas. Siguen pendientes las verificaciones de §57, el respaldo con restauración y los permisos para migraciones y despliegues. Sin cambios en Supabase, VPS, DNS ni la rama estable.

## 61. Estado de apertura y verificación telefónica · 2026-12-15

**NO-GO.** El recorrido de §54 se probó con cuentas y audio simulados. La campaña de tres mesas de §53 sigue siendo un ensayo local. No hay un entorno de Beta 1 publicado para jugadores.

**Código publicado.** La [CI de `a71cd10`](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49679586335) aprobó calidad y las pruebas de humo de Playwright en `beta1-demo`. Se omitió la publicación de la imagen. La [PR #4](https://github.com/joseCarlos1342/Mesa_primera/pull/4) sigue abierta hacia `main`. En `8e5dddf` los 23 hilos estaban resueltos y pasaron calidad, Playwright, Semgrep y CodeRabbit. Las correcciones de soporte se incorporaron a la demo en §55.

**Acceso telefónico.** Se volvió a comprobar la integración tras el cambio de cuenta del proveedor. La consulta de servicios con Twilio CLI 7.3.0 funcionó tras los errores de §57. La comparación de solo lectura con Supabase CLI 3.6.0 confirmó la misma cuenta y servicio Verify de seis dígitos, confirmación telefónica activa y ausencia de códigos de prueba. Auth aún permite altas por teléfono. El bloqueo de la web por sí solo no acredita el cierre de altas directas. No se enviaron SMS ni se verificó la entrega.

**Cambios locales.** La actualización de Supabase CLI de 2.122.1 a 3.6.0 en `package.json` y `pnpm-lock.yaml` queda fuera de la CI citada. Pasaron TypeScript en web y motor, lint web y las seis pruebas del preparador. Antes de publicar el cambio, revisar las dependencias transitivas y la excepción antigua de `pnpm-workspace.yaml` y repetir la validación completa. Sin migraciones nuevas ni aplicadas en este bloque.

**Pendientes para abrir**

1. Comprobar el cierre de altas directas en Supabase durante el corte. Verificar cuotas, control de gasto, Turnstile, recuperación, correo y MFA. Probar con autorización el envío y la validación de un código en Colombia.
2. Completar Access, el túnel privado y el aislamiento del motor y Redis en el VPS (§§58–60). Access sigue desactivado y los tres nombres siguen sin registros DNS. El proyecto web de Vercel mantiene Node 24.x, sin Git, variables ni despliegues.
3. Con autorización previa, respaldar y restaurar en aislamiento la base real y Storage. Resolver la conservación de archivos de §56. Actualizar el inventario de migraciones (23 pendientes en §57), ensayar su aplicación y verificar la conciliación por cuenta y global antes de abrir. Mantener intacto el proyecto actual hasta verificar la restauración.
4. Con los permisos de despliegue, validar el entorno cerrado en teléfonos físicos. Probar registro controlado, fichas, voz, privacidad, reconexión y actualización de la PWA. Ensayar carga, alertas y reversión. Mantener apagadas las integraciones opcionales sin validar. Asignar responsable de los reportes y revisar el piloto de tres mesas antes de abrir al público.

## 62. Tres ramas y una única versión pública · 2026-12-15

**Decisión de José.** La beta será la única versión pública durante 720 horas desde la apertura efectiva. Se mantiene el nombre `beta1-demo`. La duración puede revisarse mediante decisión explícita. No se activa la versión comercial al vencer el plazo. Las decisiones anteriores que exigían dos portadas o dos motores simultáneos se conservan como histórico.

| Rama permanente | Función y recorrido de cambios | Publicación durante la campaña |
|---|---|---|
| `dev` | Copia local de `main` creada en `be418e2`. Reproducir fallos compartidos, añadir pruebas y validar las correcciones. | Solo desarrollo y pruebas locales. |
| `main` | Rama predeterminada. Recibir por PR los cambios de `dev` ya validados y revisados. | Sin publicación. Conservar para la edición comercial. |
| `beta1-demo` | Mantener las fichas, guías, reportes de campaña y restricciones demo. Adaptar por PR solo las correcciones que afecten a los participantes. | Única rama autorizable en la web y el motor. |

**Control de cambios.** Mantener ramas temporales por incidencia. No fusionar toda la demo a estable ni publicar cambios comerciales en la beta. Antes de integrar, bloquear despliegues automáticos y vistas previas, proteger las tres ramas contra eliminación y envío forzado y exigir PR, conversaciones resueltas, calidad y humo de navegador. Evitar exigir un segundo revisor humano en un equipo de una persona. Verificar en GitHub y en los proveedores que el cambio de controles entró en vigor. La protección de una rama no cubre los despliegues manuales.

**Administración.** La corrección compartida se entrega en las dos variantes. La [PR #4](https://github.com/joseCarlos1342/Mesa_primera/pull/4) de privacidad y soporte y la [PR #6](https://github.com/joseCarlos1342/Mesa_primera/pull/6) de administración estable deben pasar por `dev` antes de `main`. La [PR #5](https://github.com/joseCarlos1342/Mesa_primera/pull/5) sigue dirigida a `beta1-demo`. Revisar la equivalencia de permisos, moderación, MFA, recuperación, voz, trazabilidad y privacidad en cada esquema. Mantener el dinero real fuera de la beta. Coordinar las resoluciones con los trabajos en curso. No trasladar migraciones completas de una variante a otra.

**Infraestructura acordada.** Seguir la [guía de corte](../deployment/vps_actualizacion_motor.md#beta-1). La única portada estará en `primerariveradalos4ases.com`, proyecto `mesa-primera-web`. Reservar vacío `mesa-primera-beta1`. Prescindir de `beta.` para la web. Conservar `motor-beta` y `redis-beta1` como destinos técnicos, con Redis privado detrás de Access. En el VPS actual detener el motor y el temporizador estables durante el corte. Conservar los recursos necesarios para revertir. Publicar cada revisión solo tras validación y autorización. No reutilizar credenciales en bloque.

**Datos.** El propietario declara prescindibles las filas de desarrollo. Usar [Supabase local](../testing/TESTING.md#desarrollo-durante-beta-1) para desarrollar, depurar, reproducir reportes y ensayar migraciones sin datos de jugadores. Antes de la limpieza, verificar la reconstrucción local, el inventario de dependencias, el corte de escrituras y la [restauración aislada del respaldo real](../deployment/README.md#respaldo-de-beta-1). Avisar al propietario cuando se cumplan estos requisitos y entregarle los pasos específicos para el proyecto comprobado. Se reserva la ejecución de la limpieza. No hay permiso para copiar datos personales, borrar, reiniciar ni migrar en remoto. El juego comercial partirá de un proyecto Supabase nuevo sin identidades, sesiones, audios ni fichas de prueba.

**Atención de reportes.** Registrar referencia, revisión, gravedad, reproducción sintética, causa, prueba, ramas afectadas, versiones entregadas y verificación. Ante P0 de seguridad, privacidad o saldo, pausar la función, corregir inmediatamente, revisar y validar antes de reabrir. Priorizar P1 de acceso o juego en 24 horas. Agrupar P2 semanalmente y evaluar P3 para la edición comercial. En emergencias corregir primero la beta y trasladar los cambios compartidos a `dev` y `main`. Revisar semanalmente actividad agregada, consumo de fichas, abandono, reportes, reconexión, capacidad y costes de SMS. Designar responsable antes del piloto.

**Trabajo local.** En `dev` se preparó CI de solo lectura sin publicación de imágenes y se desactivó el despliegue Git en `apps/web/vercel.json`. En `beta1-demo`, `beta-publication.ts`, `beta-integrations.ts`, `turbo.json` y `prepare-beta1.mjs` comprueban la identidad del destino y usan el dominio principal con orígenes técnicos separados. Se actualizó la plantilla pública. Supabase CLI 3.6.0 en `package.json` y `pnpm-lock.yaml` requiere `local_smtp` en `supabase/config.toml`. Se retiraron las excepciones de 2.122.1 de `pnpm-workspace.yaml`. Sin migraciones nuevas ni aplicadas en línea.

**Validación local.** Dos controles de publicación en `dev`. En la beta pasaron 84 pruebas web dirigidas, 96 del motor, 14 de publicación, seis del preparador, Redis por HTTPS con ACL, tipos, lint, diseño y compilación. Se detectaron 68 pruebas de navegador y se ejecutaron 11 de humo. Cobertura aprobada con 2.999 pruebas web y 2.093 del motor. El trabajo ordinario omite 1.874 casos de recuperación con PostgreSQL. El ensayo adicional con `recovery_e2e.py --recovery-only` aprobó los dos escenarios seleccionados. No se ejecutaron los otros 1.872. El descubrimiento de Playwright se verificó tras corregir lanzadores locales que apuntaban al checkout de la PR #4.

**Ensayos de datos.** En `dev` se ejecutaron 18 pruebas SQL. En la beta, 49 pruebas SQL y tres restauraciones para cada una de las versiones de esquema 20261203000000 y 20261204000000. La primera copia estaba fechada el día 4 pero aún no contenía el disparador de solo inserción. Al declarar su versión correcta se aplicó la migración pendiente y quedó verificado el bloqueo. El clon Docker de la segunda copia aplicó 25 migraciones locales y pasó registro, fichas, soporte, adjuntos, WAV privado y conciliación. Se detuvo el clon. Estas cifras no describen las migraciones pendientes en línea ni demuestran la recuperación de Supabase Cloud.

**Estado del bloque 62 · abierto.** El último commit local de seguimiento es `80a56a7`. La rama `dev` y los cambios siguientes permanecen locales. El proyecto actual de Vercel aún seguía a `main` con asignación automática de dominio en la lectura previa. GitHub aún no mostraba protección en las ramas. Antes del primer envío, confirmar permisos y validar el bloqueo efectivo de despliegues. Hacer una PR de controles de publicación antes de trasladar los cambios funcionales. Al conciliar el archivo `apps/web/vercel.json` de la PR #4, conservar desactivados todos los despliegues por Git. Revalidar las suites al cambiar de base.

## 63. Compatibilidad de las PR de soporte y administración · 2026-12-15 · ensayo local

**Alcance.** Se compararon las revisiones publicadas sin cambiar las PR ni los trabajos de administración y vídeo. Las PR #4 y #6 siguen apuntando a `main` hasta autorizar el cambio de base. La PR #5 apunta a `beta1-demo`. Revisar de nuevo los hilos de CodeRabbit y CI al actualizar cada revisión.

| Revisiones ensayadas con esquema local 20261204000000 | Resultado |
|---|---|
| #4 `8e5dddf` y #6 `e37a0c1` por separado | 28 y 21 pruebas SQL aprobadas respectivamente. |
| #5 `d7dbc0e` con `beta1-demo` en `80a56a7` | Simulación sin conflictos de Git. Pasaron 52 pruebas SQL y el ensayo de restauración. |
| #4 junto a #6 | Cuatro conflictos de código y pruebas web. Las migraciones combinadas sin adaptar fallan al crear de nuevo `public.set_player_ban`. |
| #4 junto a #6 con adaptación SQL temporal | Pasaron 31 pruebas SQL y la restauración. La adaptación solo se aplicó en un clon desechable. Quedan pendientes la resolución web y la revisión de los responsables antes de fusionar. |

**Resolución probada para la integración estable.** La función de bloqueo repetida en `20261213000000_profile_privacy.sql` y `20261215135700_admin_operaciones_estable.sql` es idéntica en estas revisiones. Mantener una sola definición. Limitar la edición directa del perfil a `username`, `full_name` y `avatar_url` para evitar recuperar permisos sobre teléfono y campos internos. El caso positivo de difusión de la prueba AAL2 debe ejercer `admin_send_broadcast` y verificar la entrega como jugador. Conservar las pruebas negativas de escritura directa y lectura sin MFA. Comprobar antes que la migración propuesta para integración no se haya publicado en ningún destino. No reescribir migraciones aplicadas.

**Pendientes de integración.** Resolver `admin-broadcast.ts`, `admin-supervision.ts`, `admin-broadcast.test.ts` y `admin-small-actions.test.ts` sin perder las garantías de ninguna revisión. Repetir los ensayos sobre los commits definitivos y validar la administración en ambas variantes. No confundir una simulación de SQL con una PR lista para fusionar.

### 63.1. Revisión de administración y referencias · 2026-12-15 · copias locales

Las revisiones [#5](https://github.com/joseCarlos1342/Mesa_primera/pull/5) y [#6](https://github.com/joseCarlos1342/Mesa_primera/pull/6) estaban abiertas. La [CI de la demo](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49709926374) y la [CI estable](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49709923805) cubren sus respectivos commits. Los ensayos combinados de esta sección son locales, con esquema de partida `20261204000000` y datos sintéticos. Las cifras son por combinación y no se suman.

| Combinación | Evidencia y límites |
|---|---|
| #5 `2cf8eef` y #6 `a16b5bc` separadas | 52 y 21 pruebas SQL respectivamente. Sigue pendiente conciliar los hilos de revisión en GitHub. |
| `beta1-demo` local, #5 y `feat/referencias-beta1` local | 32 migraciones, 56 pruebas SQL y restauración. Pasaron 3.082 pruebas web, 2.173 del motor y 1.874 con PostgreSQL, TypeScript de ambos, lint y diseño. |
| #4 `8e5dddf` y #6 `a16b5bc` con adaptación temporal | 17 migraciones, 31 pruebas SQL y restauración, 2.855 pruebas web, 1.029 pruebas dirigidas del motor y 1.873 con PostgreSQL, TypeScript de ambos y lint. La propuesta no está aplicada en GitHub. |

**GitHub · 2026-12-16.** Las tres PR permanecían abiertas sobre los mismos commits. GitHub las mostraba combinables individualmente con sus bases. Se contaron 37 conversaciones sin resolver en #5 y 32 en #6, de ellas 14 y 9 respectivamente sin marca de obsolescencia. La #4 tenía cero. Son hilos de revisión y requieren clasificación antes de cerrar el trabajo. La compatibilidad individual de #4 y #6 con `main` no garantiza que sean compatibles entre sí.

**Administración.** La última corrección de #5 cubre el silencio durante la reconexión y el resultado de la expulsión. Se revisaron los [dos casos de cambio externo de rol](https://github.com/joseCarlos1342/Mesa_primera/pull/6#pullrequestreview-6364441780). Aplicar el [procedimiento de sesiones y voz](../admin/ADMIN_SECURITY.md#cambio-manual-de-rol-con-sesiones-activas) en ambas ramas. Sigue pendiente la comprobación con LiveKit. La revisión parcial de #6 y el límite de revisión automática de #5 impiden tratar la cobertura como completa.

**Referencias.** Se revisaron los cambios frente a los diez avisos de la revisión estándar y muestras de las pruebas visuales con cuentas ficticias. La copia combinada conserva el control de conversación y la referencia del caso en el chat de soporte. La prueba con PostgreSQL detectó que el recibo esperado en el motor omitía la referencia de transferencia. Ahora exige que el código coincida con el guardado y se conserve tras reintentar. La comprobación adicional de esquema detectó que la reaplicación desde el estado previo al panel omitía las dos migraciones de SMS. Se corrigió el ensayo en la rama de referencias. En la combinación se reaplicaron las siete migraciones posteriores a la copia y coincidieron los esquemas.

**CodeRabbit · 2026-12-16.** Tras la interrupción de la revisión completa, se revisaron en profundidad por directorio 82 archivos web, 10 del motor y la migración de referencias. Sin hallazgos en el motor. La advertencia de SQL se refería al ensayo anterior a los cambios locales. La migración ya estaba en `BETA_ONLY`. Se comprobó el fallo al omitirla en memoria y se añadió una prueba de separación. En la web se reprodujeron tres fallos. Se unificó la hora de Bogotá entre lista y detalle de repeticiones, se conservaron las referencias al combinar alertas en vivo y se limitó la búsqueda remota al pulsar Enter a movimientos y UUID. Pasaron los 24 casos dirigidos y las 3.028 pruebas web de la rama de referencias. Las capturas de la revisión visual previa no incluyen estas correcciones.

**Publicación simulada.** La compilación de Next.js 16.4.6 con las variables sintéticas de CI y la comprobación de destino local pasaron. Se completaron sin reintentos los 11 casos de Playwright de portada y acceso administrativo. La compilación avisa de la obsolescencia de Edge Runtime. Revisar la transición del runtime por separado. El servidor de prueba se limitó a la interfaz local y se detuvo al terminar.

**Estable.** A los cuatro conflictos web de §63 se añade `SupabaseService.ts`. La simulación conservó la validación del rol de jugador y la lectura de identidad y segundo factor del mismo token ya validado. Se mantuvieron los avisos individuales, la difusión por RPC con segundo factor y la confirmación de Redis en supervisión. Se probó el ajuste SQL de §63. Repetir en una rama de integración basada en `dev` y revisar la propuesta antes de llevarla a `main`. La demo, las referencias de campaña y las cuotas de SMS quedan fuera de esa combinación.

## 64. Comprobaciones de infraestructura y cambio de motor · 2026-12-15 · abierto

**Continuación de §62.** En `dev` se preparó `.github/rulesets/ramas.json` para proteger las tres ramas. Exige PR, conversaciones resueltas, rama actualizada y los resultados de GitHub Actions de calidad y navegador. Impide eliminar las ramas y los envíos forzados. El archivo sigue local. Primero hay que bloquear despliegues automáticos, autorizar el primer envío de `dev` y comprobar que existe en GitHub. Después, aplicar las reglas con autorización y verificar su efecto antes de integrar cambios funcionales.

**Coordinación con §63.** La repetición local figura en §63.1. Comprobar de nuevo la revisión que se vaya a publicar. La [CI de main en be418e2](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49448442775/job/152215579627) falló en la prueba del pique dividido entre jugadores empatados. La PR #4 incluye un ajuste para ese caso en `0c1f629`. Repetir la prueba sobre la base integrada. La CI de `beta1-demo` en `a71cd10` pasó calidad y navegador y omitió la publicación. No cubre los cambios locales posteriores.

| Lectura del entorno | Pendiente para el corte |
|---|---|
| GitHub aún no mostraba protecciones en las dos ramas publicadas ni la variable de publicación de imágenes de la demo. | Verificar las reglas efectivas de las tres ramas y mantener la publicación cerrada. |
| El proyecto Vercel actual seguía a `main` con asignación automática del dominio. No se acreditó el bloqueo de vistas previas. | Confirmar las condiciones del plan, bloquear automatismos, preparar las variables de campaña y validar la promoción manual con la misma revisión que el motor. |
| El actualizador estable seguía programado. Los puertos previstos para la demo estaban libres al consultar. | Tras autorización, cerrar admisiones, terminar partidas y detener el motor y los automatismos estables. Medir memoria y carga con el servicio vecino y tres mesas antes de ampliar. |
| No se encontró el túnel de la beta ni los registros técnicos previstos. Access seguía sin habilitar. | Configurar con autorización Access, el túnel y los destinos técnicos. Probar desde Vercel tanto el acceso autorizado como la denegación sin credenciales. OPS-01 sigue abierto. |

**Cambios en la beta.** La [guía de publicación controlada](../deployment/vps_actualizacion_motor.md#publicación-controlada) exige revisión fija para instalar y revertir. El preparador solo escribe para el dominio principal desde una copia limpia de `beta1-demo`. El actualizador comprueba el corte del motor estable y ambos temporizadores antes de acceder a GHCR y antes de sustituir el contenedor. Incluso con `--force`, aplaza el recambio si detecta jugadores, partidas o contadores inciertos. Mantener cerradas las admisiones durante el cambio y respetar los 60 segundos de reconexión.

**Validación local.** Pasaron tres pruebas de controles en `dev`, 18 de publicación y siete del preparador en la beta. Se verificaron la sintaxis de Bash, las unidades de systemd con una copia ejecutable temporal, los tres servicios de Compose sin puertos publicados y la coordinación HTTPS con Redis local y ACL separadas. La simulación del dominio principal preparó siete archivos en memoria. El ensayo de reversión usó servicios simulados. Falta comprobar la reversión en destino. Sin cambios en las PR, los proveedores ni la base remota.

### 64.1. Integración y comprobación de los destinos · 2026-12-16 · abierto

**Integración.** Esta lectura actualiza los estados de PR de §§62–64 y de la revisión de administración. Las PR #4 y #6 entraron en [dev](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49830634613) y la #7 en [main](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49834298357). Sus árboles coinciden. Las PR #5 y #8 entraron en [beta1-demo](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49834217909). Pasaron los controles de las tres ramas y el [ensayo SQL y de recuperación de main](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49834298340). El motor de la beta no se publicó en GHCR.

**Protección efectiva.** Se activó la [regla 29712577](https://github.com/joseCarlos1342/Mesa_primera/rules/29712577) a partir de `.github/rulesets/ramas.json` de `main`. GitHub confirma las cuatro reglas en las tres ramas, sin excepciones. Exige PR al día, conversaciones resueltas, Quality Gate y E2E smoke (Playwright) de GitHub Actions. El mínimo de aprobaciones es cero. Bloquea el borrado y los envíos forzados. Usar una rama de trabajo y PR para cada corrección. Solo si se autoriza retirar esta regla, comprobar primero su identidad y ejecutar `gh api --method DELETE repos/joseCarlos1342/Mesa_primera/rulesets/29712577`.

| Destino comprobado | Estado y siguiente paso |
|---|---|
| Vercel | `mesa-primera-web` mantiene la portada y sigue a `main`, con Node 24, raíz `apps/web`, vistas previas desactivadas y orden de omitir compilaciones activa. La asignación automática de dominio sigue habilitada. El proyecto auxiliar permanece vacío. El plan Hobby limita el uso a fines personales o no comerciales según la [sección 4](https://vercel.com/legal/terms). Confirmar la elegibilidad de la campaña antes de desplegar. |
| Variables web | El inventario por nombre incluye `REDIS_URL`, LiveKit y OneSignal. Ya están las cuatro variables de coordinación (§64.3). Falta completar la configuración de campaña. Preparar la configuración por entorno siguiendo la [guía de coordinación](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps). Comprobar el origen de cada integración antes de habilitarla. |
| VPS | El motor estable respondió 200 en `/health`. Su temporizador sigue activo. Los puertos 2567 y 2568 solo escuchan en loopback. Redis estable permanece privado. Sin motor, Redis, red ni temporizador de la demo. Puertos 2667 y 2668 libres, reloj sincronizado. Con dos CPU y 3.896 MiB de RAM, quedaban 2.580 MiB disponibles en la lectura. Falta medir la carga real con tres mesas, ensayar la reversión y detener el servicio y temporizador estables en la ventana aprobada. |
| Cloudflare | El propietario activó Zero Trust y aportó una captura del panel con el plan Free. El conector pudo verificar el equipo `mesa-primera-beta1` y la autenticación estricta. La API de facturación no permitió comprobar la suscripción por separado. Al retomar el bloque no había aplicaciones, políticas, tokens de servicio, túneles ni DNS de motor o coordinación. |

**Voz y Redis.** La ruta de LiveKit rechazaba el puente válido con HTTP 503 y aceptaba en las pruebas una conexión directa incompatible con Vercel. Se reprodujeron ambos resultados. La corrección local usa el validador de destino de la publicación antes de consultar al motor. Conserva los límites por usuario e IP, la autorización de asiento y el silencio. Con credenciales incompletas o Redis directo se deniega la emisión. CodeRabbit CLI revisó la ruta y sus pruebas sin hallazgos. Falta probar el audio, la pausa y la retirada de voz en dispositivos físicos.

**Evidencia local sobre la beta integrada.** Pasaron los 21 casos de la ruta y las 3.092 pruebas web en 257 suites, lint y TypeScript. Pasaron tres controles de `dev`, 18 de publicación y siete del preparador. Se verificaron Bash, las unidades de systemd y los tres servicios de Compose sin puertos publicados. El ensayo generó siete archivos en memoria con altas cerradas. Se probó Redis temporal directo y por HTTPS local con permisos separados. Un ensayo adicional confirmó que los contadores de LiveKit admiten 10 solicitudes por usuario y 30 por IP en 60 segundos, con caducidad y rechazo de la siguiente solicitud. Estas pruebas no acreditan el acceso desde Vercel ni la reversión en el VPS.

**Comprobación de la ruta.** `cloudflared tunnel ingress validate` aceptó la configuración local con una audiencia ficticia. De siete consultas a `ingress rule`, solo el nombre previsto con la ruta exacta `/v1/coordination` seleccionó el puente. La raíz, la barra final, otro sufijo, otra versión, el dominio de juego y el dominio web seleccionaron 404. Este ensayo no prueba la validación del token, el método HTTP ni las reglas de la zona.

**Aprovisionamiento autorizado · 2026-12-16.** Se creó por MCP la aplicación de Access `Mesa Primera Beta 1 - Coordinacion` para el único dominio `redis-beta1.primerariveradalos4ases.com`, oculta del lanzador y sin políticas de acceso. Se creó el túnel gestionado `mesa-primera-beta1`. La segunda lectura confirmó la versión 1, estado inactivo, cero conexiones y cero tokens de servicio. Solo el nombre y la ruta exactos seleccionan `http://bridge:8080`. El conector exige validar el JWT del equipo y la audiencia de esa aplicación. La regla final devuelve 404. Los nombres de coordinación y motor siguen sin DNS. No se modificaron el cortafuegos, el VPS, Vercel ni Supabase. La beta sigue cerrada.

**Identidad de Vercel · 2026-12-16.** Se creó un token exclusivo para la demo con 45 días de vigencia, hasta el 30 de enero de 2027 a las 16:57 UTC. La credencial quedó cifrada localmente fuera de Git. Se verificaron su lectura y la coincidencia del identificador con Cloudflare. La aplicación tiene una sola política propia de [Service Auth](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/), con una única inclusión por token, sin acceso general ni Bypass. La segunda lectura confirmó validación estricta y cero conexiones. Comprobar que la vigencia cubra las 720 horas de campaña y el margen de cierre antes de fijar la fecha de apertura.

**Evaluación geográfica · sin aplicar.** La regla de zona puede bloquear la salida de las funciones desde la [región configurada en Vercel](https://vercel.com/docs/regions). Se comparó la lógica actual con una excepción restringida al servicio y una regla que rechaza solicitudes incompatibles al puente. De 1.920 combinaciones sintéticas, solo una pasó de bloqueada a admitida por el filtro geográfico. Los demás dominios conservaron sus decisiones. La simulación no evalúa tráfico real ni sustituye la autorización de Access.

### 64.2. Preparación de Vercel y del VPS sin despliegue · 2026-12-16

**Vercel.** En `mesa-primera-web` se crearon `MESA_BETA_ACCESS_ID` y `MESA_BETA_ACCESS_SECRET` como secretos exclusivos de producción. La primera petición conjunta fue rechazada sin crear entradas. Se cargaron individualmente por entrada estándar. Se verificaron los metadatos por CLI y MCP. Las 28 entradas anteriores conservaron sus identificadores, tipos, destinos y fechas de modificación. El dominio sigue asociado al mismo despliegue. Antes de publicar, revisar cada variable heredada. La presencia de `REDIS_URL` con valor en la web es incompatible con el puente de la beta.

**VPS.** Se prepararon la ACL de Redis, la configuración privada del puente y el manifiesto de Compose. Se verificó el contenido en una segunda conexión, con directorio de modo 700 y tres archivos de modo 600 bajo control de root. El origen de coordinación, la clave HMAC y la ACL de la preparación de §60 se comprobaron contra la configuración actual. No reutilizar el antiguo destino web ni la etiqueta de entrega de esa preparación. No se instalaron imágenes, conectores ni unidades. No se crearon redes, volúmenes ni contenedores de la beta. El motor estable siguió respondiendo 200 en `/health` y el túnel permaneció inactivo.

**Pruebas.** Redis 8 temporal por socket local verificó la autenticación de ambos usuarios, las operaciones permitidas, el bloqueo de accesos ajenos al puente y la denegación de peticiones anónimas. Pasaron el validador del puente, el ensayo HTTPS local con datos sintéticos, 18 pruebas de publicación y siete del preparador. Compose validó en el VPS la estructura con identificadores de imagen ficticios que no se guardaron. Quedan pendientes la validación con las imágenes reales y la prueba de extremo a extremo.

### 64.3. Firma e imágenes preparadas · 2026-12-16

**Vercel.** Se cotejaron el origen y la clave de firma con la preparación del VPS. Se añadieron `MESA_BETA_REDIS_ORIGIN` y `MESA_BETA_REDIS_KEY` a `mesa-primera-web`. Las cuatro entradas de coordinación son sensibles y exclusivas de producción. Las 30 entradas previas se conservaron. El dominio sigue en el mismo despliegue. Revisar `REDIS_URL` y excluir Redis directo de la configuración de la demo antes de publicar.

**VPS.** Se descargaron Redis 8.12.2 Alpine y cloudflared 2026.12.0 por los [digests fijados en la guía](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps). Se compiló localmente una candidata del puente con el árbol confirmado de `70cbacc`. Tras transferirla al VPS, coincidieron las 16 capas, la configuración de ejecución, el canal y la revisión. La candidata quedó fuera de Compose. El archivo `images.conf.pending` de root, modo 600, conserva los dos digests oficiales. Compose rechazó el archivo por faltar `BRIDGE_DIGEST` y validó la estructura con un marcador temporal en memoria.

**Ensayo local aislado.** Con credenciales sintéticas, Redis 8 denegó el acceso anónimo. El puente respondió 404 a GET, 401 a la firma incorrecta, 200 a la petición válida con respuesta firmada y 409 a su repetición. La imagen del conector aceptó la configuración de prueba con audiencia ficticia. Se repitieron los siete casos de enrutamiento local. Queda pendiente la prueba real desde Vercel.

**Despliegue aplazado.** La publicación de la imagen de beta en GHCR está desactivada. Integrar la corrección de LiveKit por PR y, con autorización para publicar, habilitar `MESA_PUBLISH_BETA1_DEMO` antes de la integración que ejecute CI. Verificar el digest de esa revisión para motor y puente. Confirmar los permisos de la ACL, la red exclusiva, la vigencia del token y los controles de borde. No se iniciaron contenedores de beta. El motor estable respondió 200 y el túnel siguió inactivo con cero conexiones.

### 64.4. Publicación de la imagen de beta habilitada · 2026-12-16

Se creó y verificó la variable de repositorio `MESA_PUBLISH_BETA1_DEMO=true` a las 17:16 UTC. La [CI de beta](../../.github/workflows/main.yml) solo publica en `mesa-game-server-beta1-demo` cuando un cambio llega a `beta1-demo` y pasan Quality Gate y E2E smoke. Abrir una PR desde `fix/livekit-coordinacion-beta1` ejecuta las pruebas y omite la publicación. La variable queda activa para futuras integraciones hasta que se retire.

Tras la fusión autorizada, comprobar el resultado de CI del nuevo commit en la rama de destino. Comparar su digest con GHCR y confirmar la revisión del motor y del puente antes de preparar `images.conf`. La [guía de publicación controlada](../deployment/vps_actualizacion_motor.md#publicación-controlada) recoge la reversión. La publicación de la imagen y el arranque en el VPS son operaciones independientes.

### 64.5. Integración de LiveKit y coordinación privada · 2026-12-16

Se fusionó la [PR #9](https://github.com/joseCarlos1342/Mesa_primera/pull/9) en `beta1-demo` tras pasar calidad, Playwright y Semgrep. La revisión automática de CodeRabbit omitió la rama de destino. La revisión profunda local señaló una posible llamada al limitador fuera de beta. Cuatro pruebas temporales confirmaron el 503 previo al limitador, Redis, motor y emisión de token. El árbol de `9328543` coincide con el aprobado en la PR. Se inició la [CI de publicación](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49862427834).

En el VPS se creó la red exclusiva para el motor de beta. Se verificaron la lectura restringida de la ACL de Redis y la entrega cifrada del token del túnel a su proceso. El VPS alcanzó por TCP las dos regiones de Cloudflare. Antes del arranque se comprobaron la autenticación estricta, la política exclusiva, la validación de audiencia, la ruta exacta y la ausencia de DNS para coordinación y del comodín de zona.

**Imagen oficial.** Pasaron los tres trabajos de CI, incluida la [publicación en GHCR](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49862427834/job/153659451361). Las etiquetas de canal y de revisión completa apuntaban al mismo índice. Su SHA-256 coincidió con el de CI y con el descargado por el VPS. Se verificaron el canal, la revisión, la arquitectura y la carga del módulo sin red. GHCR permitió la descarga anónima. No se usaron credenciales del motor estable ni se modificó la visibilidad del paquete. El [inventario de imágenes y la reversión](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps) identifican la versión en uso.

**Arranque privado.** Redis 8, el puente de `9328543` y el conector quedaron activos sin puertos publicados ni reinicios. Redis rechazó el acceso anónimo y usa un volumen exclusivo. Con un contador sintético de 35 segundos se verificaron GET 404, firma incorrecta 401, respuesta firmada 200 y repetición 409. El conector alcanza el puente y no comparte red con ninguno de los dos Redis. Desde su espacio de red se confirmó el rechazo de un POST sin firma. El puente sí alcanza el Redis de beta.

**Cloudflare.** El aviso inicial de ausencia de reglas precedió a la carga de la configuración remota versión 1. Cloudflare confirmó estado saludable, un conector y cuatro conexiones. No hay alias, rutas de red privada ni DNS de coordinación. El motor estable respondió 200 y conservó su temporizador. El motor de beta sigue apagado. No se desplegó la web ni se modificaron Supabase, las reglas geográficas o el DNS.

### 64.6. DNS de coordinación y excepción geográfica · 2026-12-16

**Cloudflare.** Se verificó la versión 1 del filtro original antes de cambiarlo. Se activaron el bloqueo de rutas y métodos incompatibles y la exclusión de caché para el host de coordinación antes de publicar su CNAME con proxy hacia el túnel. Se mantuvieron la autenticación estricta de Access, la identidad exclusiva, la validación de audiencia y las cuatro conexiones del conector. La portada y www mantienen sus destinos sin proxy. El motor de beta sigue sin DNS.

**Geografía.** Con la configuración original, una petición firmada desde Colombia recibió 200 y una válida desde el VPS estadounidense recibió 403. Los eventos de seguridad confirmaron el bloqueo geográfico. La versión 4 limita la excepción de Estados Unidos al contrato de coordinación documentado en la [guía del VPS](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps). Se verificó que la condición anterior se conserva fuera de la excepción.

**Pruebas a través de Cloudflare.** Desde ambos países se obtuvo 200 con respuesta firmada, 401 con firma incorrecta y 409 por repetición. Los métodos y rutas incompatibles se rechazaron con 403. En Estados Unidos se comprobaron nombres de cabeceras en minúsculas y con mayúsculas, rechazo de campos ausentes, firma corta y tipo incorrecto. Access rechazó una credencial de prueba inválida con 401. Las pruebas usaron contadores temporales. El motor estable siguió respondiendo 200.

### 64.7. Vercel y coordinación de extremo a extremo · 2026-12-16

**Configuración.** La rama de producción de `mesa-primera-web` es `beta1-demo`. Se desactivó la asignación automática de dominios y se mantuvieron el bloqueo de vistas previas y la orden general de omitir compilaciones. Los dominios raíz y www conservan el despliegue anterior. La configuración de campaña fija el registro cerrado, el origen web, los destinos del motor y la identidad del proyecto. La clave interna coincide con la plantilla reservada para el motor de beta. Las entradas anteriores se conservaron con nombres reservados. La integración de Upstash usa el prefijo `ESTABLE`. Se excluyeron de producción el bypass de OTP y los destinos anteriores de voz y notificaciones. Se conservaron los destinos de desarrollo y vistas previas. El inventario de reversión se guardó cifrado fuera de Git.

**Función privada de coordinación.** Se utilizó el cliente real de la web desde `iad1` con un contador sintético de 35 segundos. Dos ensayos atravesaron Cloudflare Access, el túnel, el puente y Redis. La primera operación tardó 433 y 354 ms respectivamente. Los recorridos completos tardaron 1.195 y 1.088 ms. Se verificaron respuesta firmada y sin caché (200), rechazo anónimo (403), firma errónea (401), consulta no permitida (403) y repetición (409). Solo las tres operaciones válidas incrementaron el contador. La función temporal, sin dominio asignado y protegida además por un desafío de corta duración, se eliminó tras la prueba.

**Web privada.** El artefacto de diagnóstico de la CLI registró la rama y el SHA pero no pasó el control de identidad en ejecución. Se descartó para publicación. La primera compilación nativa se canceló por la orden general de omisión. Se autorizó la compilación solo para el SHA integrado de la PR #9 en esa solicitud. La compilación nativa de GitHub de `9328543` y el arranque de Next.js pasaron los controles del proyecto sin sustituir las variables de sistema. Las tres direcciones de Vercel exigieron autenticación. Con acceso de operador y sin sesión de jugador, la portada, el login y el formulario de registro respondieron 200. Lobby, administración, exportación administrativa y voz redirigieron al login. No se creó ninguna cuenta ni se enviaron SMS. No se promovió la web. Ver la [guía de verificación y reversión](../deployment/vps_actualizacion_motor.md#prueba-privada-de-vercel).

### 64.8. Protección de coordinación y preparación privada del motor · 2026-12-16

**Cloudflare.** La versión 5 del cortafuegos conserva las dos reglas anteriores y añade el control de cabeceras en Colombia y Estados Unidos para el host de coordinación. Se verificaron la política de servicio, la exclusión de caché, la regla de credenciales filtradas y cuatro conexiones del túnel. El motor de beta sigue sin DNS. Pasaron 23 comprobaciones entre los dos países, incluidas las solicitudes firmadas (200), las repeticiones (409), las firmas incorrectas (401) y el rechazo de cabeceras incompletas o duplicadas (403).

**Cliente web y Redis.** Con el filtro activo, el cliente de la web ejecutado desde el equipo local obtuvo 1 y 2 en un contador sintético y volvió a obtener 1 tras la caducidad de 35 segundos. Las respuestas firmadas tardaron 460, 156 y 500 ms. En dos ensayos independientes, un proceso temporal de la imagen oficial leyó en Redis el contador escrito a través de Cloudflare y comprobó el tiempo restante y la política `noeviction`. Solo se usó la red privada del motor para esa lectura.

**VPS.** Pasaron 18 pruebas locales de infraestructura y 7 del preparador. Se reservaron ocho archivos privados de la revisión `9328543` y se verificaron scripts, copias de las unidades y la configuración aislada del sitio. Sin red, el validador del motor rechazó la clave de Supabase vacía y aceptó la configuración con un sustituto sintético de un solo uso. Se ensayó la [retirada y restauración de la preparación](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps) comprobando contenido y permisos. El motor estable respondió 200 antes, durante y después. No se instaló ni inició el servicio de beta. No hubo cambios en Supabase ni en Vercel.

### 64.9. Límite privado en Cloudflare e imagen local del motor · 2026-12-16

**Cloudflare.** El propietario confirmó Workers Free. Del 9 al 15 de diciembre, el máximo diario registrado en la cuenta fue de 3.772 solicitudes. El [cupo diario de 100.000](https://developers.cloudflare.com/workers/platform/limits/) se comparte con los dos Workers anteriores. Se añadió `mesa-beta1-coordinacion` únicamente a la URL HTTPS de coordinación. Se confirmó el cierre al agotar cuota, con vistas previas y `workers.dev` desactivados. Siguen activas las tres reglas del cortafuegos, la protección de credenciales filtradas y la identidad exclusiva de Access. El túnel mantiene cuatro conexiones. El motor sigue sin DNS.

**Prueba privada.** Se fijó un umbral inicial de 350 solicitudes por 10 segundos y ubicación para la ruta completa. Desde Colombia y Estados Unidos se verificaron respuesta firmada 200, rechazo anónimo 403, firma errónea 401 y repetición 409. El cliente web local obtuvo 1, 2 y 1 tras caducar el contador. Las respuestas tardaron 535, 177 y 440 ms. La analítica del Worker registró invocaciones sin errores de ejecución en la muestra. Los casos 429 y fallo del limitador se probaron localmente. Queda medir carga de campaña. Ver [configuración y reversión](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps).

**GHCR y VPS.** Desde el VPS, una consulta anónima al manifiesto de la etiqueta de `9328543` devolvió 200 y el digest aprobado. La imagen local por digest coincide con el ID del puente activo. En la rama local se añadió `IMAGE_SOURCE=local` para usar esa clase de referencia sin guardar un token. Conserva los controles de corte, etiqueta, canal, actividad y salud. Pasaron 23 pruebas de infraestructura, 7 del preparador y 4 del Worker. La reversión del motor se probó con Docker simulado. El script nuevo no se instaló en el servidor.

### 64.10. Verificaciones previas al corte · 2026-12-16

**Supabase en solo lectura.** Se confirmó el proyecto de campaña. Sus 145 versiones hasta `20261206000000` están en el repositorio. Las 30 versiones siguientes aún no figuran en el historial remoto. La comparación de identificadores no demuestra igualdad del esquema. Las tablas públicas tienen RLS habilitado. Los cuatro contenedores de Storage existentes coinciden con el inventario previo a la campaña. No se descargaron filas de jugadores, adjuntos ni respaldos.

**Altas antes de §65.9.** La web privada estaba cerrada y la configuración alojada permitía altas generales, por teléfono y por correo. El control previo al alta está desactivado y la función de la beta aún no existe en ese destino. Antes de la apertura, cerrar las altas en Auth con autorización, verificar el rechazo de solicitudes directas y comprobar el control de admisión tras migrar. No se hicieron altas ni envíos reales.

**Recuperación local.** Con la estructura de `20261204000000` y 32 migraciones se ejecutaron 56 pruebas SQL, tres restauraciones y la reversión y reaplicación del panel. En un clon Docker nuevo se probaron el rechazo de altas directas, OTP simulado, PIN, cambio de dispositivo, recarga, transferencia, privacidad de adjuntos y WAV, conciliación y recuperación administrativa con segundo factor. Se detuvo el clon al terminar. En dos clones adicionales se confirmó que la cuota de SMS en cero rechaza las solicitudes con 429 y que, con cuota 30, el receptor simulado las intercepta con 403. En ambos casos se conservó el acceso con PIN. Con PostgreSQL local se completaron los 1.874 casos de `recovery_e2e.py`, incluidos los de reconexión y economía de campaña que la suite ordinaria omite.

**Sin autorización de limpieza.** La consulta de respaldos no enumeró copias y la recuperación a un momento específico figura desactivada. El ensayo local no acredita la restauración aislada de una copia real ni la recuperación de los objetos de Storage. Mantener el [procedimiento de corte](../deployment/README.md#secuencia-de-corte-y-reversión) pendiente hasta verificar esas condiciones y detener escritores.

### 64.11. Integración privada de la PR #10 · 2026-12-16

**GitHub.** La [PR #10](https://github.com/joseCarlos1342/Mesa_primera/pull/10) se integró exclusivamente en `beta1-demo` como `775e7b5`. Se comprobó la igualdad del árbol con la revisión de la PR. Pasaron las [pruebas de la PR](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49883054955), Semgrep y los [tres trabajos de la revisión integrada](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49885599793). Los tres commits pasaron 3.092 pruebas web y 2.176 del motor cada uno. Los 1.874 casos de PostgreSQL se validaron aparte en §64.10.

**Sesión única · bloqueo de apertura.** Las dos revisiones por CLI no señalaron incidencias. La revisión solicitada en GitHub señaló que puede perderse el aviso de sustitución. Se confirmó que `enforceSessionPolicy` registra el dispositivo antes de publicar `session_kick`. Si el puente rechaza la operación, la web registra el fallo, pero `SessionEnforcer` depende del evento para expulsar la conexión anterior. Antes de admitir jugadores, comprobar el dispositivo vigente desde el motor con una fuente de confianza y reconciliar conexiones abiertas tras un aviso perdido. Probar dos dispositivos, un 429, caída de Redis, aviso tardío, reconexión y conservación del saldo y de la plaza.

**Vercel y VPS.** La compilación privada de `775e7b5` quedó lista. Las tres direcciones redirigieron a la autenticación de Vercel. Con acceso de operador sin sesión de jugador se obtuvieron 200 en portada, login y registro y 307 hacia el login en lobby, administración, exportación y voz. El dominio principal y www conservaron el despliegue anterior. Se comprobaron las dos etiquetas de GHCR, la huella de CI, la reserva del motor sin instalar y la sustitución exclusiva del puente. Redis y el conector conservaron sus contenedores. Pasaron diez comprobaciones desde Colombia y Estados Unidos. El cliente web local verificó respuestas firmadas en 735, 237 y 515 ms y caducidad a los 35 segundos. Este recorrido se ejecutó desde el equipo local. La última prueba desde una función de Vercel es la de §64.7.

**Inventario previo.** El motor estable informó cero jugadores y partidas con contadores fiables. La consulta agregada de solo lectura detectó registros históricos en curso de más de un día sin movimientos recientes, plazas todavía asociadas y archivos antiguos sin referencia. Se confirmó la diferencia histórica de §56, aunque cada último asiento coincide con la billetera. Conservar los registros y comparar la copia restaurada antes de decidir el corte. El motor estable y su temporizador siguen activos.

**Pendiente OPS-01.** Activar en destino la sustitución de sesiones de §65.8, verificar la admisión controlada tras el cierre de §65.9 y resolver la elegibilidad de Vercel, el tratamiento de datos y la recuperación real. Verificar la carga, voz física y el flujo completo desde la web privada. Durante el corte autorizado, entregar la clave del motor y ensayar la reversión del servicio. No se cumplen las condiciones de limpieza de §62.

### 64.12. Configuración de revisión e imagen candidata · 2026-12-16

La [PR #11](https://github.com/joseCarlos1342/Mesa_primera/pull/11) integró en `beta1-demo` la sesión única de §65.8 como `e9eefef`. La corrección final pasó 3.098 pruebas web, 2.200 del motor y 1.874 de PostgreSQL. La revisión de GitHub detectó una reserva que podía caducar tras una caída prolongada. El último cambio pasó la revisión local de CodeRabbit y se resolvió el hilo.

Las PR [#12](https://github.com/joseCarlos1342/Mesa_primera/pull/12), [#13](https://github.com/joseCarlos1342/Mesa_primera/pull/13) y [#14](https://github.com/joseCarlos1342/Mesa_primera/pull/14) dejaron el mismo `.coderabbit.yaml` en `dev`, `beta1-demo` y `main`. Pasaron los controles obligatorios. Se comprobó la revisión manual de #12. Mientras el repositorio público tenga menos de diez estrellas, [CodeRabbit requiere solicitar las revisiones](https://kb.coderabbit.ai/articles/8856795235-how-do-i-activate-coderabbit-pro-for-my-open-source-project) con `@coderabbitai review`. El estado `SKIPPED` no acredita revisión.

La [imagen publicada de `c8a2817`](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49926234369) tiene digest `sha256:6aa4fe369f6e198bf7caed3854446069e807f971b5d2ee767ccf51edcaec0eb1`. Se verificaron el manifiesto por SHA y la etiqueta de rama en GHCR. La última entrega privada verificada sigue en `775e7b5` (§64.11). Antes del corte, volver a cotejar la revisión candidata, el puente, la web y el motor. Confirmar la migración `20261216195121` antes de arrancar el motor.

### 64.13. Capacidad de coordinación y alojamiento · 2026-12-16

**Ensayo local.** Se ejecutaron el cliente web, el Worker con Access y contador simulados, el puente por HTTP local y Redis 8.12.2 con la imagen y ACL de §64.9. Redis usó un socket privado y un contenedor sin red. Cada jugador hizo diez operaciones sintéticas con 810 ms entre ellas. Se comprobaron el contador, el uso único del desafío, la publicación de sesión, la consulta de voz y las cuotas. No hubo tráfico remoto de prueba.

| Escenario | Resultado observado |
|---|---|
| 35 jugadores, tres muestras de 350 solicitudes en 7,35–7,38 s | 1.050 respuestas válidas y 105 avisos de sesión. El percentil 95 por muestra fue de 36,52, 10,25 y 7,69 ms. El contador simulado rechazó la petición 351 en cada muestra. |
| 35 clientes, 350 solicitudes dentro del mismo segundo | 200 atendidas y 150 rechazadas con 429 por el puente. |
| 350 conexiones nuevas simultáneas | 128 atendidas y 222 cierres de transporte que el Worker local tradujo en 503. |

**Decisión.** Conservar los límites. El umbral aproximado del Worker de 350 por diez segundos y ubicación no garantiza 350 solicitudes simultáneas. El puente admite 128 conexiones y 200 solicitudes por segundo. Medir en destino la latencia, las respuestas 429 y 503 y las operaciones por jugador antes de ampliar el piloto. No reenviar automáticamente operaciones sin acuse. El [cupo diario de Workers Free](https://developers.cloudflare.com/workers/platform/limits/) es de 100.000 solicitudes por cuenta. Con las 3.772 de referencia de §64.9 quedarían 96.228, unas 274 tandas completas de 350, antes de otros consumos. No es una previsión de demanda.

**Alojamiento de Beta 1.** Se mantiene el proyecto actual de Vercel con raíz `apps/web`, Node 24 y plan Hobby. La prueba de 30 días usa fichas ficticias sin valor canjeable, sin cobros, depósitos ni retiros reales. Su objetivo es familiarizar a los jugadores con la plataforma y recoger reportes. No se contrata otro plan ni se traslada la web durante la preparación.

Los [términos de Hobby, apartado 4](https://vercel.com/legal/terms) limitan el uso a fines personales o no comerciales. No se ha confirmado una excepción específica para betas gratuitas de un futuro producto comercial. Revisar la elegibilidad antes de la invitación pública y mantener las pruebas de carga en local salvo [autorización del proveedor](https://vercel.com/docs/limits/fair-use-guidelines).

**Decisión para la versión estable.** Antes de habilitar dinero real, comparar el VPS actual y Cloudflare con el objetivo de evitar otra cuota fija. [Cloudflare Pages](https://developers.cloudflare.com/pages/framework-guides/nextjs/) admite una portada estática. Para la aplicación completa hay que evaluar [Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/) por las acciones de servidor, la autenticación y las rutas de API. Comparar compatibilidad, capacidad, condiciones de uso y coste con el tráfico observado durante la beta.

## 65. Acceso, recuperación y control de SMS · 2026-12-15 · abierto

**Lectura de configuración.** El proyecto de Supabase coincide con la cuenta de Twilio y el servicio Verify elegidos para la beta. Se confirmó el formato de seis dígitos, la confirmación telefónica y la ausencia de códigos de prueba. El cliente oficial de Twilio confirmó saldo disponible. El comando de listado de saldo devolvía un resultado vacío. Las cuotas de Auth y la espera de 60 segundos por teléfono en la web no fijan un presupuesto monetario. Aún falta verificar el control del gasto y la entrega real en Colombia.

**Altas y recuperación.** El dominio principal coincide con la URL del sitio. El cierre general de Auth se completó en §65.9. La configuración de los proveedores de teléfono, correo y Google se conserva. Durante el corte, revisar la vinculación de identidades y retirar redirecciones de desarrollo y comodines innecesarios. Confirmar que funcionan las rutas de recuperación y confirmación del administrador en el dominio definitivo. Supabase permite inscribir y verificar TOTP. Falta demostrar el acceso con segundo factor en el entorno de campaña.

**Turnstile.** Se encontró un widget para el dominio principal y los nombres de ambas variables de producción en Vercel. Queda por demostrar que las claves corresponden al mismo widget. En `beta1-demo`, el servidor exige éxito booleano, dominio exacto y acción esperada según [Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/). Distingue registro, PIN, acceso por teléfono, recuperación y reenvío. El widget cambia al pasar de PIN a SMS. Se descartan tokens de más de 2.048 caracteres antes de la petición. La comprobación web solo cubre los formularios de la aplicación.

**Validación local.** Se reprodujeron 14 fallos antes de la corrección. Pasaron los 27 casos dirigidos y las 256 suites web con 3.013 pruebas, incluidas las de MFA y recuperación. También pasaron TypeScript, lint, diseño y las siete pruebas del preparador. Chromium local, con el widget simulado y la red limitada a la máquina local, confirmó las acciones de PIN, registro, recuperación y reenvío tras la espera de 60 segundos. La transición de PIN a SMS se comprobó en la prueba del componente. No se enviaron SMS ni correos ni se modificaron los proveedores o las PR.

**Antes de abrir, por orden**

1. Con las altas ya cerradas (§65.9), comprobar que una cuenta de prueba existente conserva su acceso en destino. Mantener desactivados los proveedores ajenos a la campaña. Preparar el acceso administrativo y su recuperación antes de retirar métodos antiguos.
2. Aplicar y comprobar en destino la restricción de altas ensayada en §65.1. El alta de jugador actual usa `shouldCreateUser: true`. Mantener bloqueada toda creación en Auth impediría también el registro legítimo. Si se usa [CAPTCHA en Auth](https://supabase.com/docs/guides/auth/auth-captcha), adaptar y ensayar los flujos afectados antes de activarlo. Un token ya consumido por la web no se puede volver a usar.
3. Asignar responsable y comprobar la recepción de avisos y la pausa de §65.2. Revalidar los controles de §65.3 antes de abrir. Comprobar con autorización un OTP colombiano y su coste. Probar el rechazo de un desafío Turnstile repetido, recuperación del PIN, correo, TOTP y código de recuperación de un solo uso en el destino cerrado.
4. Repetir las pruebas con las PR definitivas de §63. Mantener el estado NO-GO mientras falte evidencia del control de altas, la recuperación o el gasto.

### 65.1. Registro autorizado, SMS y dispositivos · 2026-12-15 · local

**Decisión.** Reservar SMS para confirmar la cuenta, completar un alta sin PIN, verificar un dispositivo desconocido, recuperar una clave o cambiar el número. Un reenvío requiere un desafío vigente. Para un acceso ordinario con PIN y dispositivo reconocido no se pide ni reserva otro código. El registro enlaza directamente con Inicio. La confianza dura 30 días y requiere tanto la cookie como el registro en la base.

**Control del alta.** La migración exclusiva de la demo `20261216024310_beta1_sms_admission.sql` incorpora el [hook previo a la creación del usuario](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook). El servidor reserva el envío tras comprobar el formulario, el acceso a la beta y la campaña. Solo el rol del servicio puede reservar. Auth consume una autorización de alta para el mismo teléfono en un máximo de 90 segundos. La reserva caducada, repetida o emitida para otro uso no habilita un alta. El hook está configurado únicamente en local. Antes del piloto, preparar la administración por la vía autorizada y comprobar su recuperación. Con altas cerradas, verificar la migración y activar expresamente `public.beta_before_signup` en Auth antes de permitir nuevas altas de jugador. Mantener bloqueadas las vías ajenas al piloto.

**Control de consumo.** La web exige una reserva atómica también para recuperar el PIN, vincular dispositivos, reenviar y solicitar el cambio de celular. La tabla `beta_sms_limits` nace vacía. Sin configuración o con `enabled=false` se bloquean las peticiones de envío de la web. La preparación de §65.2 deja pausados los topes de intentos para toda la campaña (`total_cap`), las últimas 24 horas (`day_cap`) y cada celular durante esas 24 horas (`phone_cap`). No reutilizar los valores sintéticos del ensayo. Un intento reservado cuenta aunque falle la entrega. El historial guarda la huella del número con una sal privada. No borrar intentos ni rotar la sal para pausar. Mantener la espera de 60 segundos entre códigos del mismo teléfono.

**Límite de la protección.** Los topes cuentan solicitudes de la web. La creación de cuentas se filtra en Auth. Las peticiones directas a Auth de cuentas existentes requieren controles adicionales del proveedor antes de abrir. Los topes de §65.2 requieren medir el coste real en Colombia y ensayar las alertas y la suspensión en destino. El saldo en dólares por sí solo no determina cuántos SMS pueden enviarse.

**Instalación.** Al entrar en `/dashboard` desde el navegador se invita a instalar el juego. Se conserva la oferta nativa si apareció antes del acceso. Si el navegador no la ofrece o falla, se muestran instrucciones para Android, iPhone, iPad, Mac o computador. El aviso puede cerrarse para esa sesión. Se oculta al instalar o al abrir en modo independiente. Comprobar en equipos físicos el traspaso de sesión entre navegador y aplicación. Si no comparten almacenamiento se puede requerir otra vinculación.

**Ensayos.** Se aplicaron 26 migraciones a una copia local de estructura de la versión `20261204000000`. Pasaron 51 pruebas SQL, incluida la competencia por el último cupo, y el ensayo de restauración. En Docker se verificaron rechazo directo, alta con permiso, OTP simulado, PIN, reconocimiento de dispositivo, fichas, soporte, voz y conciliación. Chromium recorrió registro, acceso conocido, espera de 60 segundos, vinculación de otro dispositivo y nuevo acceso. Hubo dos reservas en total. Se comprobó el aviso a 390 y 1280 píxeles sin desbordamiento horizontal. El ensayo de navegador usó datos sintéticos, sin Turnstile real ni SMS. Se detuvieron los servicios locales del ensayo. Pasaron las 3.022 pruebas web de 256 suites, los umbrales de cobertura, TypeScript, lint, diseño, las seis pruebas del preparador de PostgreSQL y la compilación. Next.js avisó sobre la futura retirada de Edge Runtime.

### 65.2. Presupuesto de SMS para 30 días · 2026-12-15 · local

**Estimación.** Presupuesto de 20 USD. La consulta de precios de la cuenta para Colombia coincidió con la [tarifa pública de SMS](https://www.twilio.com/en-us/sms/pricing/co) de 0,0592 USD por segmento para el cálculo. [Verify](https://www.twilio.com/en-us/verify/pricing) añade 0,05 USD por verificación exitosa. Presupuestar todos los envíos, incluidos los reintentos. Confirmar ruta, segmentos, cargos adicionales y consumo de otros servicios antes de abrir.

| Supuesto | Coste estimado en USD |
| --- | ---: |
| Una verificación exitosa con un segmento | 0,1092 |
| Una verificación exitosa con dos segmentos en total | 0,1684 |
| 21 jugadores con un segmento y un éxito cada uno | 2,29 |
| 120 verificaciones exitosas con 30 reenvíos, 150 segmentos en total | 14,88 |
| 150 envíos de un segmento con 150 éxitos | 16,38 |
| 150 envíos de dos segmentos con 150 éxitos | 25,26 |

Con un segmento por éxito, sin recargos ni otros consumos, cabrían 183 verificaciones. A cinco por día el saldo duraría unos 36 días y a diez duraría 18. Con dos segmentos por éxito cabrían 118. El margen de 3,62 USD del plan de 150 intentos depende de confirmar el primer supuesto. Si falla, pausar y recalcular antes de invitar jugadores.

**Topes de la web.** La migración exclusiva de la demo `20261216030326_beta1_sms_budget.sql` limita las reservas. La preparación de `beta1-demo` en `supabase/snippets/prepare_beta1.sql` fija los máximos con los envíos desactivados. Habilitar SMS exige autorización independiente y comprobar los controles en destino.

- Hasta 150 intentos por campaña, 30 en cualquier periodo de 24 horas y 3 por celular en esas mismas 24 horas, entre todos los usos. Mantener los 60 segundos de espera en la web.
- Hasta 120 intentos de registro. Al abrir hay 21 para tres mesas de siete. Cada 24 horas completas se liberan 3 o 4 más, hasta el día 30. El cupo acumulado es `21 + floor(99 × min(días completos, 29) / 29)`. El saldo sin usar se acumula. Una prórroga conserva los máximos.
- Hasta 30 intentos independientes para vincular, completar el acceso, recuperar el PIN, cambiar el número y reenviar. Están disponibles desde el inicio, sujetos a los límites compartidos. Si se agotan, no se pueden usar las altas para esos fines. El acceso con PIN desde un dispositivo reconocido sigue disponible.
- Cada reserva cuenta incluso si falla el proveedor. Un intento no garantiza un jugador registrado. La pausa conserva los contadores y la sal.

**Seguimiento.** Designar a una persona de operaciones antes del piloto. Comparar a diario y después de cada lote el gasto real en Twilio desde la apertura con estos totales agregados del operador. La consulta no devuelve teléfonos, huellas ni permisos de alta.

```sql
SELECT count(*) AS reservas,
       count(*) FILTER (WHERE purpose='register') AS altas,
       count(*) FILTER (WHERE purpose<>'register') AS otros,
       count(*) FILTER (WHERE requested_at>now()-interval '24 hours') AS ultimas_24h,
       round(count(*) * 0.1092, 2) AS usd_si_un_segmento_y_un_exito_por_reserva
FROM public.beta_sms_attempts;
```

**Respuesta prevista.** A los 10 USD de gasto acumulado, revisar segmentos, reenvíos y proyección hasta el cierre. A los 15 USD, detener invitaciones y cerrar nuevas altas. A los 17 USD o ante consumo inexplicado, pausar los envíos de la web con `beta_sms_limits.enabled=false` y suspender también los envíos directos en el proveedor por la vía autorizada. Confirmar el cese del gasto y conservar el acceso con PIN de los dispositivos reconocidos. Conciliar y obtener autorización antes de reabrir.

**Lectura previa a §65.3.** No se encontraron [avisos de uso](https://www.twilio.com/docs/usage/api/usage-trigger) ni [límites personalizados de Verify](https://www.twilio.com/docs/verify/api/service-rate-limits) en la consulta de solo lectura. Los avisos son asíncronos. Medir el acumulado de campaña aunque cambie el mes. El [adaptador público de Supabase Auth](https://github.com/supabase/auth/blob/master/internal/api/sms_provider/twilio_verify.go) inicia Verify con destino y canal, sin las claves de límites personalizados. Comprobar la versión en destino y exigir evidencia de que se filtran las solicitudes directas. Verificar la pausa efectiva para cuentas existentes que contacten con Auth directamente. La cuota de la web no impone un tope de facturación a Twilio. La prueba de una verificación real requiere autorización aparte.

**Ensayo.** Se reprodujeron el adelanto de altas y el doble consumo del último cupo inicial. Con la corrección pasaron 52 pruebas SQL sobre 27 migraciones, las seis pruebas del preparador y la restauración local de la campaña sintética. Se simularon los 30 días, los límites compartidos, la pausa y dos conexiones simultáneas. Sin cambios remotos ni SMS reales.

### 65.3. Avisos de gasto y protección de Verify · 2026-12-15 · Twilio

**Gasto acumulado.** Se verificaron en la consola y por API tres [avisos de consumo](https://www.twilio.com/docs/usage/api/usage-trigger) por correo al titular. Cada uno se dispara una vez por el coste total de la cuenta (`totalprice`, `price`, USD), sin reinicio al cambiar de mes o año. El gasto histórico era cero al configurarlos. Las pruebas previas y otros productos cuentan. Se retiraron los avisos anuales provisionales. No se ha comprobado la entrega de los correos.

| Gasto | Respuesta manual del responsable |
| ---: | --- |
| 10 USD | Revisar proyección, costes y reenvíos. |
| 15 USD | Suspender invitaciones y cerrar registros. |
| 17 USD | Pausar los envíos por la web y el proveedor según §65.2. |

**Presupuesto.** Los avisos pueden llegar con retraso y no detienen el servicio. La recarga automática inicial se desactivó en §65.4. El aviso independiente por saldo bajo permanece activo. Mantener la estimación de §65.2 sin deducir las [unidades promocionales](https://www.twilio.com/docs/usage/trials) hasta comprobar su vigencia y aplicación a Verify en Colombia.

**Tráfico de Verify.** El servicio ya tenía [Fraud Guard](https://www.twilio.com/docs/verify/preventing-toll-fraud/sms-fraud-guard) en nivel Standard y Colombia hereda ese nivel. Se cambiaron los [permisos geográficos](https://www.twilio.com/docs/verify/preventing-toll-fraud/verify-geo-permissions) de la cuenta. Tras recargar la consola se comprobaron 249 destinos. Solo Colombia permite el canal conjunto SMS/RCS. Los 249 destinos tienen voz bloqueada. La aplicación solicita SMS. Revisar excepciones de la lista segura antes del piloto y mantener los controles de Auth para números colombianos.

**Pendiente.** Comprobar la entrega y el coste de un OTP autorizado, la respuesta de emergencia de §65.2 y el control de solicitudes directas a Auth. No se enviaron códigos ni se provocó gasto para disparar los avisos.

### 65.4. Recarga automática desactivada y ensayo de recuperación · 2026-12-15

**Twilio.** Con autorización del titular se canceló la recarga automática del grupo de facturación. Tras recargar la consola se confirmó que sigue desactivada. Permanecen el aviso por saldo inferior a 5 USD y los tres avisos acumulados de §65.3, comprobados por API. No se provocó gasto ni se enviaron códigos. Si el saldo queda negativo Twilio puede suspender el servicio. Mantener la pausa prevista a los 17 USD y no esperar a agotar el saldo.

**Jugador.** En el clon Docker con las 27 migraciones de la beta se comprobó que pausar la reserva de SMS impide solicitar un cupo de recuperación y conserva la entrada con PIN en el dispositivo reconocido. Al reanudar, la recuperación simulada cambió el PIN del mismo jugador. Auth rechazó la clave anterior y aceptó la nueva. Se contaron dos reservas en total, una para el registro y otra para recuperar el PIN. Se repitieron economía, soporte, audio y conciliación. Esto no demuestra la pausa de peticiones directas a Auth.

**Administración.** Se repitió el ensayo desde una estructura vacía de datos, con las 27 migraciones de la beta y las cuatro del panel en la revisión local `2cf8eef` de `fix/admin-b1`, sin fusionar ramas. El [ensayo opcional de recuperación](../testing/TESTING.md#supabase-local-con-el-esquema-real) comprobó un enlace generado en memoria, cambio de contraseña, rechazo de aprobación del lote sin segundo factor, TOTP válido, autorización de un solo uso y canje único de un código por el servidor. El usuario no pudo llamar directamente a la operación de canje. Se retiró el factor perdido de la identidad sintética y se confirmó uno nuevo. El clon aislado se detuvo. Falta repetir el flujo con el panel definitivo, el correo y las redirecciones del dominio de campaña.

**Turnstile.** Pasaron 150 pruebas de seis suites web y las seis del preparador local. La prueba de recuperación comprueba que la web consulta Siteverify de nuevo y rechaza la respuesta simulada [`timeout-or-duplicate`](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/). Siguen pendientes el desafío real en destino cerrado, el cierre de altas directas, el control de envíos de cuentas existentes y el OTP colombiano autorizado.

### 65.5. Entrega de Verify en Colombia · 2026-12-15 · hora de Bogotá

**Cuenta y destino.** Twilio rechazó el destino sin verificar con el [error 21608](https://www.twilio.com/docs/api/errors/21608). El titular confirmó el teléfono mediante el trámite previo de Twilio. Falta acreditar un [perfil principal de cumplimiento aprobado](https://www.twilio.com/docs/trust-hub/profiles/primary-compliance-profiles) para enviar a jugadores que no estén verificados individualmente por Twilio. Antes de invitar jugadores, comprobar el estado del perfil y probar un destino autorizado sin alta previa en la consola.

**Prueba.** A las 23:01 se solicitó un solo SMS de Mesa Primera directamente al servicio Verify. El intento figura entregado en Colombia y sin conversión. La validación del teléfono de la cuenta es independiente del canje del código del juego. No se probó el inicio de sesión de extremo a extremo por Supabase. Sin reenvíos, llamadas ni pruebas al segundo destino.

**Consumo conciliado · 2026-12-16 a las 07:31 de Bogotá.** El intento muestra 0,0592 USD. La primera lectura posterior al envío no reflejaba cambios. Transcurridas más de ocho horas, el panel pasó de 130 a 129 SMS incluidos. Quedaban 52 de 52 verificaciones y 20 USD. La API informó de un gasto acumulado de 0 USD. En la ventana de prueba se consumió un SMS gratuito. El contador es agregado y hubo una comprobación previa del número. No se ha medido el coste de un canje exitoso ni se garantiza cobertura para otros destinos. Mantener el presupuesto de §65.2 sin deducir las promociones y pausar a 17 USD.

**Regresión del aviso y límites.** La revisión estándar de los cambios web de la beta detectó que volver desde el perfil y cerrar el aviso antes de 1,5 segundos podía volver a mostrarlo. El fallo se reprodujo y se canceló el temporizador al cerrar. Se añadieron pruebas independientes para la denegación por usuario y por número antes de reservar o pedir un SMS de cambio de teléfono. Pasaron 21 casos dirigidos y 3.026 pruebas web de la beta sin integrar, además de TypeScript, lint y diseño. CodeRabbit no informó de hallazgos en los cuatro archivos del motor ni en las dos migraciones SMS revisadas.

### 65.6. Pausa de emergencia de SMS · 2026-12-16 · solo Docker

**Resultado.** Dos clones independientes con 32 migraciones de la beta, panel y referencias pasaron el [ensayo de pausa](../testing/TESTING.md#pausa-de-sms-en-auth-local), incluida la recuperación del administrador. Con las reservas web suspendidas, una cuenta existente aún podía solicitar un OTP o cambiar de teléfono directamente a través de Auth. Con cuota de control de 30 SMS por hora, ambas solicitudes alcanzaron el receptor simulado (HTTP 403). Con `sms_sent=0`, Auth local v2.199.0 las detuvo antes (HTTP 429). Se mantuvieron el acceso con contraseña y los contadores. No hubo envíos a Twilio. Los números del [mapa de prueba](https://github.com/supabase/auth/blob/v2.199.0/internal/api/phone.go) omiten este recorrido.

**Condición para el piloto.** Validar con autorización que el proyecto alojado acepta la [cuota de Auth](https://supabase.com/docs/guides/auth/rate-limits) `rate_limit_sms_sent=0` y que preserva el PIN. La medida afecta a todo el proyecto. Desactivar el proveedor telefónico completo impidió el acceso con PIN en local. Antes de usar la pausa de §65.2, registrar el valor original y ensayar la reversión. Confirmar el bloqueo de ambas operaciones y el cese del consumo en Twilio. Tras conciliar y obtener permiso, restaurar el valor original antes de reabrir las reservas. Mientras se permitan envíos, queda pendiente controlar las solicitudes directas de cuentas existentes. No se cambió Supabase Cloud.

### 65.7. Administración con MFA y reparto local · 2026-12-16

**Entornos.** Se probaron dos combinaciones temporales con datos sintéticos. La beta reunió el panel de la PR #5, las referencias y el trabajo local de `beta1-demo` con 32 migraciones. La estable reunió las PR #4 y #6 con las correcciones de integración y 17 migraciones. La estable declara Supabase CLI 2. Para ejecutar su clon con la CLI 3.6.0 se cambió `inbucket` por `local_smtp` solo en la copia temporal y se desactivaron OAuth de Google y los envíos de SMS locales. Ningún cambio en los servicios alojados.

**Sesión, sala y auditoría.** En cada combinación pasaron 27 pruebas Playwright de seguridad, estados interactivos y privacidad con un trabajador, TOTP y tres jugadores. Se verificó el canal del espectador durante reparto, pausa y cierre. En cada clon quedó una partida finalizada con una cancelación, dos órdenes iniciadas y dos resultados auditados, sin órdenes pendientes. No hubo diferencia entre los saldos y el libro mayor en ese corte. Los clones se detuvieron y las sesiones de prueba se descartaron.

**Corrección reproducida.** Antes del reparto, el resumen mostraba una mesa ocupada con cero jugadores porque consultaba partidas registradas para contar jugadores. Ambas ramas del panel usan ahora la misma lista completa del motor para contar mesas y asientos. Si falta esa lista, se identifica la estimación de la base o se indica que no hay datos. Se reprodujeron ocho fallos por variante y las pruebas dirigidas pasaron tras la corrección. Las suites web de las combinaciones locales pasaron con 3.085 pruebas en beta y 2.858 en estable, además de TypeScript, lint, diseño y compilación. CodeRabbit completó la revisión profunda de los cuatro archivos de la beta sin hallazgos. Se comprobó que las líneas añadidas y eliminadas coinciden en ambas ramas.

**Recorrido visual B1.** Se prepararon repeticiones, consultas, investigación, incidente y sala ficticios para cubrir las páginas de detalle. La ejecución final de `admin-visual.spec.ts` pasó con 28 páginas en tres tamaños y dos temas, 168 capturas. La vista móvil confirmó un jugador y una mesa en espera. No se probó audio real. De las 23 conversaciones sobre líneas vigentes en las dos PR de administración, 21 tienen evidencia local y dos requieren validar el micrófono en pausa y la retirada de voz con LiveKit. La integración y la comprobación de CI se completaron en §64.1. La validación de voz sigue pendiente en dispositivos físicos.

### 65.8. Sesión única y cierre previo de altas · 2026-12-16 · local

**Hallazgo de §64.11.** La sustitución podía perderse al fallar la publicación y el reingreso conservaba el identificador del dispositivo anterior. La migración `20261216195121` vincula el dispositivo del jugador a una huella de su sesión Auth. La rotación comprueba la titularidad y el orden de las sesiones bajo bloqueo del perfil. Para administración se conserva la exigencia de AAL2. La confianza del dispositivo para entrar con PIN sigue siendo independiente.

**Revisión de CodeRabbit.** Se reprodujeron dos fallos. Si la nueva sesión se cerraba, Auth podía eliminar su fila y dejar que la sesión anterior recuperara la plaza. La tabla con RLS `beta_session_fence` conserva la fecha del último ingreso aceptado por usuario, sin guardar el token. El segundo fallo detenía la comprobación de sesiones durante una pausa administrativa. El motor ahora mantiene activos tanto el control de plazas como el de sesiones mientras se detiene el juego.

**Reingresos concurrentes.** La segunda revisión reprodujo una admisión de más durante la gracia y un jugador que seguía conectado tras perder el transporte durante la consulta. El motor cuenta las identidades con plaza en gracia y las entradas pendientes antes de admitir a otro jugador. Comprueba el transporte antes de devolver las cartas y conserva solo el tiempo restante de la reserva original.

**Revisión de la PR #11.** Si el servicio de sesiones sigue indisponible al vencer la gracia, el motor mantiene la plaza desconectada y consulta cada cinco segundos. Al confirmar el mismo dispositivo tras la caída prolongada, concede 60 segundos para volver con autenticación y comprueba el servicio antes de retirar la plaza. El reingreso por identidad cancela la espera anterior. Una sesión desplazada no recibe tiempo adicional. Cuando la moderación de voz requiere una espera, el motor vuelve a validar el dispositivo antes de entregar cartas privadas. Las pruebas reproducen la caída, la recuperación, el cambio de sesión durante la moderación y la conservación de una sola plaza con las mismas fichas.

**Reserva persistente.** Tras dos minutos sin renovar, el latido ordinario deja de aceptar la reserva. Antes de dar tiempo para volver tras una caída prolongada y durante el reingreso, el motor solicita a `recover_beta_seat` que compruebe en una transacción la cuenta, el dispositivo, la sala y el identificador privado de la reserva. La función solo actualiza la fecha de esa misma fila. Permite volver con saldo inferior al mínimo de ingreso. Una reserva posterior, una baja o un cambio de dispositivo impiden reactivar la anterior. Si la base sigue sin responder, el jugador permanece desconectado.

**Mesa llena.** Con cuatro clientes WebSocket se reprodujo el bloqueo de `joinById` antes de validar al titular. Colyseus admite un transporte adicional para comprobar la identidad, sin aumentar las plazas de juego. El lobby muestra el aforo del catálogo de la mesa y ofrece «Recuperar mi plaza» si hay una reserva en gracia y la mesa está llena o el saldo queda por debajo del mínimo. Si quedan plazas y se cumple el mínimo, «Entrar» sigue disponible. El lobby desconoce a quién pertenece la reserva. El motor rechaza tanto al quinto jugador como una recuperación sin reserva, incluso si ya se ha liberado el puesto. El titular conserva sus fichas.

**Motor.** Al crear o entrar se comprueba el JWT con Auth y se contrasta su huella con el perfil de jugador. El motor vuelve a consultar los perfiles conectados por mesa cada diez segundos y adelanta la consulta al recibir `session_kick`. Un aviso tardío no decide a quién expulsar. Si la consulta falla, el motor corta el transporte y conserva la gracia de 60 segundos. Al reconectar comprueba la vigencia antes de habilitar los mensajes y devolver cartas. El token de reconexión desplazado no amplía la gracia. Medir durante la carga las consultas adicionales y el tiempo hasta desconectar al jugador anterior.

**Pruebas.** Con datos sintéticos se ensayaron 33 migraciones sobre la estructura de `20261204000000`, 57 pruebas SQL, tres restauraciones, la reversión del panel y 1.874 casos con PostgreSQL. El clon de Supabase verificó las dos sesiones, el alta controlada, PIN, recuperación, soporte y conciliación. En Chromium se conectó el SDK del juego desde dos contextos al motor compilado, con Auth, PostgreSQL y Redis locales. Diez sustituciones alternaron cinco publicaciones y cinco omisiones, con avisos tardíos. Se rechazó un JWT anterior acompañado de la huella nueva. Se conservó una sola plaza con las mismas fichas y la salida dejó cero plazas y diferencia contable cero. El 429 y el fallo de publicación se simularon en la prueba web. Falta repetir en el entorno privado y en teléfonos físicos.

**Validación de código.** El commit `a6f1695` pasó las 3.093 pruebas web y las 2.188 del motor, incluida la cancelación de la reconexión al cerrar la sala. Se verificaron también lint y TypeScript. Los 1.874 casos que requieren PostgreSQL se ejecutaron por separado.

**Cierre previo.** En [el ensayo independiente](../testing/TESTING.md#cierre-general-de-altas-en-auth-local) se desactivaron las altas globales en el clon sin el filtro previo. Auth rechazó correo y teléfono con `signup_disabled` y conservó el acceso con contraseña. Antes de §65.9, la lectura del proyecto alojado indicaba `auth.enable_signup = true`. La comparación con una configuración temporal mínima identificó una sola propiedad declarada para el cierre. No aplicar la configuración local completa al proyecto alojado.

**Orden de entrega.** Verificar el acceso de cuentas existentes en destino. Instalar la migración y el motor como parte del corte autorizado. Los jugadores con identificadores anteriores necesitarán iniciar sesión de nuevo. Antes de permitir registros, verificar `beta_before_signup`, los cupos y los canales de recuperación en destino. El cierre global también impide las altas legítimas. Las pruebas y restauraciones anteriores son locales y no sustituyen el respaldo real.

### 65.9. Registro de cuentas nuevas cerrado en Supabase alojado · 2026-12-16

**Aplicado a las 20:07 UTC (15:07 de Bogotá).** Se confirmó el proyecto `mesa-primera` y se aplicó una configuración temporal con una sola propiedad declarada, `auth.enable_signup = false`. El ajuste general afecta a todo el proyecto, incluido el registro legítimo desde la web. El registro debe seguir cerrado hasta comprobar la admisión controlada.

**Verificación.** El endpoint de Auth `/auth/v1/settings` pasó de `disable_signup = false` a `true`. Las demás propiedades públicas de esa respuesta y los otros 23 ajustes de la comparación de la CLI se mantuvieron iguales. La comparación final mostró cero cambios declarados pendientes. La comparación inversa solo proponía volver a habilitar las altas. Se verificó sin ejecutarla.

**Alcance.** No se crearon cuentas ni se enviaron SMS. El acceso con contraseña de una cuenta existente se probó en el clon de §65.8. Queda comprobarlo en el proyecto alojado. Cerrar altas no sustituye las cuotas para cuentas existentes. No se aplicaron migraciones ni se limpiaron datos.

### 65.10. Primer canje real de Verify en un destino nuevo · 2026-12-16 · hora de Bogotá

**Twilio.** Tras la aprobación del perfil individual, Verify entregó un único SMS a un móvil colombiano sin verificación previa en la consola. Se envió a las 19:51 y se validó a las 19:54. La respuesta fue `approved` y el intento quedó como `DELIVERED` y `converted`.

| Momento | SMS gratuitos restantes | Verificaciones gratuitas restantes | Saldo en USD |
|---|---:|---:|---:|
| Antes del envío | 129 | 52 | 20,00 |
| Tras la entrega | 128 | 52 | 20,00 |
| Tras el canje | 128 | 51 | 20,00 |

**Consumo.** A las 19:55 la API de uso diario indicaba 0 USD. El precio de canal de 0,0592 USD registrado en el intento no supuso un descuento visible del saldo. Se consumió una unidad gratuita de cada tipo. Mantener las cuotas de §65.2. Esta prueba no mide el coste una vez agotada la promoción.

**Alcance.** La solicitud y el canje se realizaron directamente en Verify. No se creó una cuenta en Supabase alojado. En un clon desechable se probaron por separado el alta controlada con OTP simulado, el PIN, el dispositivo de confianza, el crédito de bienvenida y el acceso posterior. El clon se cerró y concilió. Para probar el registro real de extremo a extremo hay que iniciar una nueva solicitud desde la web privada con el filtro de altas conectado y un nuevo envío autorizado.

## 66. Comprobaciones previas al corte · 2026-12-16 · sin cambios remotos

**Destino.** La comparación de solo lectura confirmó `auth.enable_signup = false`. Los 145 identificadores de migración alojados coinciden en orden con el inicio de los 176 locales. Quedan 31 entre `20261213000000` y `20261216195121`, ambos incluidos. Se observaron cuatro contenedores de Storage, cero tablas públicas sin RLS y ausencia de `beta_session_fence` y `recover_beta_seat`. Los identificadores no prueban igualdad de contenido. Recalcular el inventario antes de cualquier intervención.

**Preparación local.** Se reprodujo que la [función temporal de preparación](../../supabase/snippets/prepare_beta1.sql) aceptaba un esquema sin la tabla de sesiones o sin el identificador de la reserva. Se añadieron 20 casos negativos a la [prueba SQL](../../supabase/tests/20261215041003_beta1_preparation.test.sql), para un total de 36. CodeRabbit revisó el preparador y su prueba sin hallazgos. Antes de crear mesas se revisan columnas y permisos, funciones de sesión, recuperación y altas, y máximos de SMS. El caso válido conserva tres mesas, campaña de 720 horas desactivada y SMS pausados. La existencia de la función de admisión no demuestra que Auth la tenga conectada.

**Ensayo.** Se usó el esquema local de `20261204000000` con 33 migraciones, dos más que las pendientes en el destino por la fecha de la copia. Pasaron 57 pruebas SQL, tres restauraciones y la reversión y reaplicación del panel. En un clon Docker desechable se verificaron sesión desplazada, rechazo de alta directa, OTP simulado, PIN, transferencia, recarga, privacidad, cierre conciliado y recuperación administrativa con TOTP. Se detuvo el clon. Sigue pendiente restaurar de forma aislada una copia real autorizada de la base y de los objetos.

### 66.1. Imagen oficial y ensayo de tres mesas · 2026-12-16 · hora de Bogotá

**Revisión.** La [PR #15](https://github.com/joseCarlos1342/Mesa_primera/pull/15) integró el preparador y las pruebas en `beta1-demo`. La [ejecución de CI](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49943157155) publicó `f2c942457976d2f080c00feefaef537d38406fa9`. Las etiquetas de rama y de revisión apuntaban al índice `sha256:295abc39083a25f5529446fe4b656b662e471102442a5431e191b626d00a3fda`. Se verificaron el digest, el canal, la revisión y el usuario sin privilegios. Sin red, el validador de destino aceptó la configuración sintética y rechazó la ausencia de clave, el puerto de Redis incorrecto y los orígenes incorrectos de la web y la base.

**Aislamiento.** En el primer arranque, Docker publicó los puertos del clon en todas las interfaces. Se detuvo antes de crear jugadores de prueba. El [arranque local](../testing/TESTING.md#supabase-local-con-el-esquema-real) usa ahora una red dedicada. Se verificó que la API, PostgreSQL, Studio, el buzón y la analítica quedaron en `127.0.0.1` al iniciar y reiniciar el clon. Se comprobó el rechazo de una red diferente antes de reiniciar la base.

**Resultados locales.** Se arrancó la imagen publicada con destino `local`, Redis 8 con ACL y un clon de Supabase con datos sintéticos. El cliente usó el SDK de Colyseus. Las pruebas de ocupación se hicieron en el lobby, sin repartir cartas ni transmitir voz.

| Prueba | Resultado observado |
|---|---|
| Sustitución de sesión | La conexión anterior se cerró con código 4001 en 283 ms con aviso y en 9,58 s sin aviso. Se rechazó el reingreso de la sesión desplazada y la vigente recuperó su única plaza en ambos casos. |
| Tres mesas de siete | Con 21 plazas ocupadas se cortó una conexión por mesa. Quedaron 18 jugadores conectados y 21 plazas reservadas. Se rechazó un jugador adicional y los tres titulares recuperaron sus plazas. |
| Último jugador desconectado | Se mantuvo el bloqueo del recambio con cero jugadores conectados y una reserva. La plaza se liberó a los 60,036 s. |
| Salida y reinicio local | Cero mesas, jugadores y reservas al salir. Tras reiniciar, `/health` respondió 200 con contadores fiables. La conciliación del clon terminó sin diferencia y se detuvieron los contenedores del ensayo. |

**Proveedores en solo lectura.** En Vercel se confirmó la rama de producción `beta1-demo`, Node 24, la asignación automática de dominios desactivada y la compilación privada `775e7b5` separada del dominio principal y de www. En el VPS, el motor estable respondió 200 con cero jugadores y partidas. El puente sigue en `775e7b5`. Redis, el puente y el conector de la beta carecen de puertos publicados. Cloudflare mostró cuatro conexiones sanas, la ruta del Worker y la política de servicio. La coordinación sin identidad respondió 403. El motor de beta sigue sin registro DNS.

### 66.2. Relevo privado de web y puente · 2026-12-16 · hora de Bogotá

**GitHub.** La [PR #16](https://github.com/joseCarlos1342/Mesa_primera/pull/16) se integró en `beta1-demo` como `a1e07aae4e1aaea9112e910d62f7b9c80499357a`. El árbol coincide con el de la [revisión final](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49953856997). CodeRabbit revisó `41aa508` y señaló una ambigüedad sobre la parada de un clon anterior. La corrección en `3886333` solo cambió la guía y se revisó manualmente. En ambos commits pasaron 3.098 pruebas web y 2.200 del motor. El hook omitió las 1.874 de PostgreSQL. No cambiaron las migraciones.

**Web privada.** Vercel compiló la revisión integrada. Sus dos direcciones exigieron autenticación. Con acceso de operador y sin sesión de jugador respondieron 200 la portada, el acceso y el registro. El lobby, administración, exportación y voz redirigieron al inicio de sesión con 307. El dominio raíz y www conservaron la portada anterior. No se creó ninguna cuenta.

**VPS.** Las dos etiquetas de GHCR coincidieron con el digest de la [publicación de CI](https://github.com/joseCarlos1342/Mesa_primera/actions/runs/49955404072) registrado en la [guía del VPS](../deployment/vps_actualizacion_motor.md#coordinación-privada-entre-vercel-y-el-vps). Se verificaron la imagen para Linux amd64, el canal y la revisión. Se prepararon los ocho archivos y se validaron los permisos, los scripts, Caddy y las unidades en copias temporales. Se conservó el manifiesto de `775e7b5` y se sustituyó solo el puente. El motor estable, Redis y el túnel conservaron sus contenedores y horas de inicio. El motor de beta y su temporizador quedaron sin instalar.

**Coordinación.** Antes y después del relevo se comprobaron la denegación anónima (403), la firma incorrecta (401), dos respuestas firmadas (200) y el rechazo de una repetición (409). Desde el cliente web local, un contador sintético pasó de 1 a 2 y volvió a 1 tras vencer el plazo de 35 segundos. La última prueba desde una función de Vercel sigue siendo la de §64.7.

**Antes de arrancar el motor.** Confirmar el corte de escritores y la migración de sesión. Seguir el [procedimiento de reversión](../deployment/vps_actualizacion_motor.md#reversión-de-la-beta). Quedan por medir la carga de partidas reales, voz y tráfico a través del entorno privado.

### 66.3. Ensayo desde la versión alojada · 2026-12-17 · UTC

**Punto de partida.** En `a1e07aa`, los 145 identificadores alojados coincidieron con el inicio de los 176 locales. Para reproducir `20261206000000` se partió del esquema local de `20261204000000` y se aplicaron en orden las dos migraciones siguientes. Se comprobó por separado el disparador de alta que repone el lanzador local. Las consultas del destino fueron de solo lectura, sin descargar filas de usuarios ni archivos.

**Comparación de estructura.** Coincidieron las huellas de los once grupos comparados en el esquema público y el disparador de alta. Se incluyeron 567 columnas, 168 funciones y sus permisos de ejecución, 138 políticas, 186 índices y siete tablas de Realtime. Se compararon las fechas en UTC, las claves de índice por columna y las restricciones sin contar por segunda vez la nulabilidad en PostgreSQL 18. La comparación no cubre todos los objetos gestionados de Auth, Storage, Vault ni los roles.

**Ensayo local.** Con `--after 20261206000000 --restore-drill` se aplicaron las 31 migraciones pendientes de §66. Pasaron las 57 pruebas SQL, las restauraciones del punto de partida, de la base migrada y de la campaña cerrada, y la reversión y reaplicación del panel. El esquema migrado tenía 71 tablas públicas con RLS y 150 políticas. Pasaron los 14 controles del lanzador y del ensayo. En una ejecución independiente de `recovery_e2e.py` con la misma base reconstruida pasaron las 1.874 pruebas de PostgreSQL y Colyseus. La matriz de recuperación usó el contrato anterior a la campaña y la economía de beta se comprobó en otro clon.

**Recuperación cifrada sintética.** Se restauró el volcado de una campaña cerrada en otro destino local sin TCP y se verificó la conciliación. Se cifraron por separado cinco objetos ficticios con su manifiesto y se cotejaron ruta, propietario, tipo, tamaño y SHA-256. Se detectaron un objeto ausente, otro adicional, bytes alterados, un archivo truncado y una clave incorrecta. Auth y Storage estaban simulados. La clave de prueba era efímera.

**Límite del ensayo.** Se verificaron escrituras horarias pese a que el motor estable informaba cero jugadores y partidas. Las alertas coinciden con el desfase histórico de §56. Siguen pendientes la revisión de incidentes antiguos y la de un adjunto sin referencia directa. El inventario detallado se conserva fuera de Git. Antes de la limpieza, detener y verificar los procesos que escriben durante una ventana autorizada, confirmar una copia cifrada real y demostrar su recuperación aislada según la [guía de respaldo](../deployment/README.md#respaldo-de-beta-1).

### 66.4. Respaldo real y ensayo de recuperación · 2026-12-17 · UTC

**Ventana autorizada.** Se verificaron tres lecturas del motor estable sin salas, jugadores ni partidas y con contadores fiables. Se pausó el contenedor y se suspendió su temporizador con una reanudación automática de reserva. La captura se hizo a las 05:40:11 UTC. A las 05:41:36 UTC el servicio y su temporizador estaban de nuevo activos y se retiró la reserva automática. Se comprobaron Caddy, Redis, túnel, puente y salud del motor. La web privada siguió protegida y los dos dominios públicos conservaron la portada.

**Respaldo.** Se usó una instantánea de PostgreSQL en una transacción de solo lectura. Se cifraron por separado el volcado, los roles sin contraseñas de conexión, los manifiestos y los objetos. Dos lecturas de Storage coincidieron en SHA-256. Las huellas lógicas del destino no cambiaron durante la captura. El material de recuperación quedó fuera del repositorio, con acceso restringido y una clave protegida por la cuenta local. La recuperación en otro equipo sigue sin comprobarse.

**Ensayo aislado.** PostgreSQL 17.6 se ejecutó sin red ni puertos publicados. Coincidieron las 107 tablas, cinco secuencias y todos los archivos recuperados. Se verificaron las membresías de roles, las políticas, las publicaciones, el disparador de alta y la relación entre las billeteras y su último asiento. La copia conserva la diferencia histórica de §56. Se crearon tres identidades sintéticas dentro de una transacción revertida. Cada una recibió un perfil de jugador, una billetera y estadísticas. Se comprobó el acceso al adjunto propio y la denegación a otro jugador. Después de migrar el clon se exigió el segundo factor para el acceso administrativo al adjunto. Estas pruebas ejercitaron las políticas SQL con niveles de autenticación simulados. Queda pendiente el recorrido por los servicios alojados.

**Resultado del ensayo de corte.** La simulación remota con `--dry-run --skip-vault` coincidió con las 31 migraciones esperadas. Solo se aplicaron en clones aislados. El [preparador](../../supabase/snippets/prepare_beta1.sql) rechazó con `P0422` el clon que conservaba identidades y objetos. En otro clon creado solo con la estructura y los contenedores vacíos se prepararon tres mesas y 720 horas con campaña desactivada y SMS pausados. No se limpiaron datos ni se aplicaron migraciones remotas. Al terminar, Auth confirmó que las altas seguían cerradas. Se verificaron de nuevo los 145 identificadores aplicados por recuento y versión máxima, los 28 objetos por recuento y la ausencia de la tabla de campaña.

**Decisión en §66.4.** La base quedó intacta hasta recibir autorización. El avance posterior se describe en §66.6. Antes de cualquier corte nuevo, revisar los cambios desde la instantánea, detener los procesos que escriben y actualizar la copia si procede. Conservar la portada pública y mantener apagado el motor de beta hasta verificar el destino limpio, las migraciones y las condiciones de apertura.

### 66.5. Piloto sobre la estructura recuperada · 2026-12-17 · UTC

**Destino.** La web privada de `a1e07aa` entregó al navegador la clave pública moderna y Auth la aceptó. Se confirmó el cierre de altas, el proveedor telefónico habilitado y la confirmación automática desactivada. El motor y el socket apuntan al destino de beta. [La web](../../apps/web/src/lib/security/beta-target.ts) y [el motor](../../apps/game-server/src/services/beta-target.ts) comprueban el proyecto de Supabase. Un destino diferente requiere revisar esos controles, las credenciales y las integraciones antes de generar nuevos artefactos.

**Piloto SQL.** Se restauró solo la estructura en PostgreSQL sin red. Se repusieron los contenedores vacíos, las membresías de roles y el comportamiento de RLS del rol de servicio. Se aplicaron las 31 migraciones y se ejecutó el preparador con el destino de beta. La [prueba de cierre](../../supabase/tests/20261215015122_beta1_campaign_close.test.sql) se adaptó en memoria a las tres mesas preparadas y al disparador de alta restaurado. Se simuló el transcurso de la campaña con tres jugadores ficticios. La pausa impidió reservar SMS y el permiso de registro funcionó una sola vez al habilitar el cupo. No se enviaron mensajes.

**Resultado.** Se rechazó una transferencia de 51.000 fichas y se aceptó una de 50.000. La prueba de límite aceptó 100.000 fichas en una mano, rechazó el centavo adicional y comprobó que el exceso no modificó el saldo. Esta apuesta de control se revirtió dentro del ensayo antes de simular la partida. Al cierre quedaron una recarga, 17 asientos conciliados y diferencia cero. El ensayo se puede repetir con la utilidad privada junto a la copia de §66.4. Siguen pendientes las comprobaciones de identidad y juego en el servicio alojado.

### 66.6. Ensayo de limpieza y reversión · 2026-12-17 · UTC

El propietario autorizó la limpieza de la base y la aplicación de migraciones. Se repitió la captura cifrada a las 12:28 UTC. Solo habían cambiado las alertas del servidor respecto a §66.4. Se cotejaron los objetos completos y se verificó la segunda restauración. El plan de migraciones en remoto siguió coincidiendo con las 31 versiones de §66.

**Ensayo sin red.** El clon simuló el estado posterior a retirar los objetos mediante la API de Storage. Se probaron tanto la reversión de la limpieza como la preparación del nuevo ciclo. El libro histórico se aisló sin modificar sus asientos y se abrió un libro vacío con los controles de inmutabilidad. Se comprobaron el contenido histórico por huella y la ausencia de acceso directo para los tres roles de aplicación. Una vez aplicadas las migraciones al clon, el piloto volvió a cerrar con 17 asientos y diferencia cero.

**Pendiente del corte.** Hay cuentas vinculadas a archivos físicos. Confirmar el alcance de Storage antes de retirar los originales. El procedimiento debe respetar la [gestión de usuarios](https://supabase.com/docs/guides/auth/managing-user-data) y usar la [API de Storage](https://supabase.com/docs/guides/storage/management/delete-objects) para los archivos. No se modificó la base alojada. Verificar de nuevo el inventario durante la ventana efectiva y mantener las altas cerradas.

### 66.7. Corte real de Supabase · 2026-12-17 · UTC

El propietario autorizó la limpieza, las migraciones, la retirada de los 28 archivos y el relevo de motor y web. A las 12:43 se cerró la ruta estable con mantenimiento 503, se deshabilitó su temporizador y se detuvo el motor sin actividad. Se conservaron contenedor, configuración y volúmenes.

Se compararon el inventario y las huellas de los 28 objetos con la captura cifrada de §66.6. La API de Storage confirmó los nombres exactos y quedaron cero objetos. En una transacción serializable se retiraron las cuentas y los datos operativos de desarrollo. Los 732 asientos históricos conservaron su huella en un esquema privado sin acceso de los roles de aplicación. El libro nuevo conserva los controles de inmutabilidad. Se mantuvieron los niveles de bonificación y la configuración de funciones.

El plan previo y el posterior a la limpieza coincidieron con las 31 migraciones ensayadas. Se aplicaron hasta `20261216195121`. La comprobación posterior devolvió 176 versiones, cero migraciones pendientes, 71 tablas públicas con RLS, 150 políticas públicas y siete tablas en Realtime. Se verificaron cero cuentas, objetos y asientos operativos. La conciliación de la beta devolvió diferencia cero. El respaldo cifrado se conserva fuera del repositorio.

### 67.1. Web publicada y motor iniciado · 2026-12-17 · UTC

A las 12:47 arrancó la imagen oficial de `a1e07aa` en el VPS. El actualizador terminó correctamente y ambos temporizadores permanecieron deshabilitados. Se comprobaron la revisión, recuperación, contadores, las tres rutas de salud, Redis autenticado, puente y túnel. Vercel promovió la compilación de producción de la misma revisión. El dominio raíz sirve la beta, www redirige al principal y las rutas restringidas de lobby, administración, exportación y voz redirigen al inicio de sesión sin autenticar.

**Ruta del motor.** En un ensayo limitado a la interfaz local, Caddy evaluaba el reenvío antes de las respuestas de bloqueo. La plantilla corregida agrupa esas reglas en `route`. Se validaron 403 para rutas internas y repeticiones sin clave, 404 para el monitor, 200 en salud y negociación de Socket.IO. Pasaron 8 pruebas del preparador y 23 de infraestructura. El candidato quedó preparado en el VPS, sin activar DNS ni TLS público para el motor.

**Al terminar el corte.** Aún no existía la campaña. Se comprobó que Auth rechazaba nuevas altas. La preparación posterior se recoge en §67.2.

### 67.2. Calendario y mesas preparados · 2026-12-17

**Horario acordado.** El [preparador](../deployment/vps_actualizacion_motor.md#preparación-y-pausa-de-la-beta) se ejecutó en el proyecto reservado y se verificó en una segunda conexión. El inicio está fijado para el viernes 18 de diciembre de 2026 a las 08:00 de Bogotá y el cierre para el domingo 17 de enero de 2027 a las 08:00 de Bogotá, con una diferencia de 720 horas. El intervalo se mantiene aunque se retrase la apertura. No ajustar las fechas sin acuerdo del propietario.

**Estado comprobado.** Tres mesas de siete puestos. La campaña está desactivada y los límites de SMS están en pausa, con topes de 150 intentos totales, 30 al día y tres por teléfono. En el momento de la preparación había cero usuarios, asientos contables e intentos de SMS. La clave pública de Turnstile coincide con el widget del dominio. Queda probar un desafío real. La configuración de Auth coincide con la inscripción y verificación TOTP previstas. El filtro anterior al alta está instalado en PostgreSQL y todavía no está conectado a Auth.

**Primera cuenta administrativa.** Conservar las altas generales cerradas. Crear mediante la consola de Supabase una cuenta de correo exclusiva del propietario, con correo confirmado y contraseña privada. La ruta de registro de la web no otorga permisos. Antes de conceder el rol, verificar la identidad y la ausencia de sesiones y asientos según la [guía del administrador](../admin/ADMIN_SECURITY.md#cambio-manual-de-rol-con-sesiones-activas). Exigir autorización para ese usuario y una sesión nueva con TOTP. Guardar los códigos de recuperación fuera del repositorio y del chat. Conectar y probar el filtro `beta_before_signup` antes de admitir jugadores. No habilitar el registro general para crear al administrador.

**Ensayos.** En el clon sin red se comprobó el rol inicial de jugador con saldo cero, el rechazo de correo y de teléfono sin permiso por el filtro, y la autorización de la RPC de difusión solo con rol administrativo y AAL2. AAL1 no pudo leer la difusión. No hubo movimientos ni intentos de SMS. En la interfaz local del VPS se validaron TLS 1.3 con certificado efímero, negociación WebSocket 101, salud 200, ruta interna 403 y monitor 404. Queda la validación externa del DNS, certificado y socket del motor.

### 67.3. Motor público · 2026-12-17

Tras comprobar que la dirección del motor estable coincide con la del VPS, se creó exclusivamente el registro A directo de `motor-beta` con TTL de 300 segundos. Se verificó la configuración antes de recargar Caddy. Se conservaron la aplicación vecina, la ruta estable en mantenimiento y los dos temporizadores desactivados. La reversión de enrutamiento consiste en recuperar la configuración de mantenimiento verificada y retirar exclusivamente ese registro de beta con autorización. No reiniciar la versión estable contra la base de campaña.

**Validación externa.** Certificado público válido, TLS 1.3 y revisión `a1e07aa`. Salud, disponibilidad y proceso devolvieron 200. Socket.IO respondió con 101 y se recibió el saludo de Engine.IO. Las solicitudes previas del navegador para el lobby y Socket.IO devolvieron 204 para el origen de la web. Las rutas internas y de repeticiones sin clave devolvieron 403 y el monitor 404. Estas comprobaciones no crearon una partida ni sustituyen una sesión autenticada.

**Acceso.** Se comprobó el alta por correo de la cuenta destinada al panel, sin actividad previa. La simulación del cambio de configuración en Auth contiene solo la habilitación y la dirección de `beta_before_signup`. Mantener cerradas las altas generales hasta verificar la identidad administrativa y el filtro.

### 67.4. Primera cuenta de administración · 2026-12-17

El propietario identificó la cuenta y confirmó el intento de acceso previo. El alta había creado un perfil de jugador y la aplicación rechazó la entrada al panel. Antes del cambio se verificaron la identidad de correo confirmada, la ausencia de sesiones, renovaciones, dispositivos de juego, mesas, actividad contable y recuperaciones, y la desactivación de LiveKit. Una transacción limitada a ese perfil asignó el rol administrativo. Una segunda conexión confirmó el resultado.

La [entrada administrativa](https://primerariveradalos4ases.com/login/admin) requiere una sesión nueva y la configuración personal del autenticador. Tras entrar, generar y guardar los códigos de un solo uso desde [Seguridad](https://primerariveradalos4ases.com/admin/security). El cambio de rol no abre las altas ni habilita SMS. La cuenta de administración se reserva para el panel.

### 67.5. Acceso al panel y recuento de mesas · 2026-12-17

El propietario confirmó la entrada. Se verificaron un segundo factor TOTP y una sesión AAL2. El panel activó la estimación de partidas abiertas en las últimas 24 horas. Los ceros mostrados en ese modo no certifican la ocupación actual. En la misma comprobación, el motor respondió en las tres rutas de salud y confirmó cero jugadores y partidas activas.

**Diagnóstico inicial.** La acción de mesas enviaba el contador `admin-rooms:` antes de pedir el permiso de consulta. El puente de la beta rechaza ese prefijo. En la prueba local con el puente real, firma sintética y Redis simulado se obtuvo 400 antes de consultar Redis. Con `rate_limit:admin-rooms:` se obtuvo 200 y un incremento. La ACL admite el segundo prefijo. El control es común a la lista y a las órdenes de mesa. Antes del piloto verificar la corrección, el límite de 60 consultas por minuto y la lectura en vivo sin desactivar los controles de acceso.

### 67.6. Recuento de mesas y órdenes administrativas · validación local · 2026-12-17

La acción web común a la consulta, pausa, reanudación, expulsión y cierre usa `rate_limit:admin-rooms:` con el identificador del administrador. Se conservan el límite compartido de 60 solicitudes en 60 segundos, el segundo factor, el permiso de un solo uso y la auditoría. La estimación de las últimas 24 horas sigue disponible si el motor falla de verdad. No se ampliaron los permisos de Redis.

**Regresión.** Las cinco pruebas del contador fallaron con el prefijo anterior y pasaron con la corrección. El puente acepta la nueva clave. Pasaron 144 pruebas web, 1.122 pruebas del motor, la comprobación de tipos de web y motor, el lint web y las pruebas SQL de órdenes concurrentes en un clon sin red. Se comprobó que solo uno de dos consumidores puede reclamar el mismo permiso.

**Ensayo integrado.** Acciones de la web, puente firmado, Redis 8.12.2 con la ACL de la beta, funciones PostgreSQL y controlador de órdenes del motor. Se simularon la sesión, el transporte entre procesos y la sala. El resumen recibió datos del motor con dos puestos ocupados, uno tras la expulsión y cero tras el cierre. Se verificaron la pausa y reanudación, la entrada de las cuatro órdenes una sola vez y el bloqueo de la solicitud 61 antes de emitir el permiso. Las 49 pruebas de moderación en Colyseus se repitieron por separado con éxito. No se operó sobre jugadores reales.

**Publicación.** [PR #17](https://github.com/joseCarlos1342/Mesa_primera/pull/17) fusionada en `beta1-demo` tras superar las comprobaciones de calidad, Playwright y Semgrep. La revisión profunda local de CodeRabbit terminó sin hallazgos. La revisión automática de GitHub se omitió. La versión publicada incluye la corrección. Falta confirmar con sesión administrativa que Resumen muestre el motor operativo y que Mesas distinga las tres mesas del catálogo de las salas con jugadores.

### 67.7. Acceso anticipado · 2026-12-17

El propietario autorizó adelantar el registro y el juego. Hora de Colombia. A las 09:23 se activaron la campaña y los límites en la fila existente. A las 09:26 se verificó la publicación de la web con registro abierto en el dominio principal y su alias. Se mantienen las tres mesas de siete puestos, la apertura oficial del 18 de diciembre a las 08:00 y el cierre del 17 de enero de 2027 a las 08:00. El acceso anticipado se suma a los 30 días oficiales. No se reinician saldos, transferencias, recargas ni contadores al llegar la fecha oficial.

**Admisión.** Se conectó el filtro anterior a la creación de usuario antes de habilitar altas en Auth, con confirmación telefónica obligatoria. En una transacción revertida se comprobó que el recibo solo permite un alta para el mismo teléfono y que se rechazan la ausencia, el cambio de número y la reutilización del recibo. Sin enviar SMS. Los límites de la aplicación son 150 solicitudes totales, 30 en 24 horas y tres por teléfono en 24 horas. Se admiten hasta 21 solicitudes de registro en el primer tramo, que termina el 18 a las 09:23. Los intentos cuentan aunque el envío falle. El contador de la aplicación no mide la facturación de Verify.

**Verificación.** La portada, el acceso y el registro devolvieron 200. Las rutas restringidas redirigieron al inicio de sesión sin credenciales. El motor indicó contadores fiables y respondió a salud, disponibilidad, WebSocket y solicitudes de origen del sitio. La conciliación al activar dio cero diferencias. Queda validar el alta completa y una partida con jugadores reales.

**Reversión.** Pausar las altas de Auth manteniendo el filtro, cerrar la admisión web y recuperar la publicación anterior si se requiere. Para detener nuevas partidas, pausar la campaña y sus cupos sin eliminar actividad. Respetar las manos en curso y conciliar antes de cerrar.

### 67.8. Sesión al guardar la clave · 2026-12-17

La precarga de la portada cerraba la sesión temporal después de verificar el teléfono. Se reprodujo en Chromium con la versión anterior al crear la clave, retomar un registro y recuperar el acceso. La [PR #18](https://github.com/joseCarlos1342/Mesa_primera/pull/18) evita esa precarga y conserva la sesión al leer la portada pública mientras queda pendiente la clave. Las rutas privadas mantienen la comprobación de dispositivo.

**Validación.** Pasaron 3.111 pruebas web, 2.200 del motor, tipos, lint, compilación y las comprobaciones obligatorias de GitHub. CodeRabbit local sin hallazgos. Los tres recorridos llegaron a Inicio con Redis local y Auth simulado. Se omitió la suite opcional de PostgreSQL.

**Producción.** A las 10:26 de Colombia, Vercel confirmó la versión `daf4afce` en ambos dominios. En las pantallas de creación y recuperación de clave, las solicitudes automáticas a la portada pasaron de dos a cero en cada caso. Se comprobó el acceso anónimo y la protección de rutas privadas sin enviar SMS. Queda confirmar el guardado de la clave con una cuenta real desde `/login/player`.

### 67.9. Primera alta completada y acceso administrativo · 2026-12-17

El propietario confirmó la creación de la cuenta desde el celular y el funcionamiento del panel. Se verificaron en destino el teléfono confirmado, la clave reconocida por el acceso, el dispositivo vinculado y la sesión administrativa con segundo factor. El alta interrumpida de §67.8 quedó completada. Las dos solicitudes de SMS registradas por la aplicación no equivalen a dos altas. El abono de bienvenida se registró una sola vez y la conciliación dio cero diferencias.

La web publicada coincide con la revisión aprobada y la ejecución de CI posterior a la fusión terminó correctamente. El motor respondió a las comprobaciones de disponibilidad y WebSocket. Las tres mesas están configuradas. A las 10:52 de Colombia aún no había partidas finalizadas. El siguiente ensayo debe cubrir una cuenta nueva, una mano entre varios jugadores, una reconexión y la comprobación de los saldos y del recuento en el panel.

### Próximos bloques y criterio de apertura

Las secciones anteriores conservan la evidencia de cada revisión. Esta lista distingue las tareas terminadas de las que requieren integración o pruebas en destino.

- [x] **64. Integración.** Panel y referencias en la beta, controles de GitHub y protección de las tres ramas (§64.1).
- [x] **64. Coordinación privada.** Redis, puente, túnel y política de acceso configurados. Comunicación desde Vercel comprobada (§64.7). Web privada, puente e imagen de reserva alineados en `a1e07aa` (§66.2).
- [x] **64. Revisión y coordinación local.** Configuración de CodeRabbit en las tres ramas, imagen candidata y ensayo de capacidad documentados en §§64.12–64.13.
- [x] **65. SMS.** Alertas y restricciones de Verify configuradas, recarga automática desactivada y entrega a un teléfono previamente verificado comprobada (§§65.3–65.5).
- [x] **65. Sesión única local.** Corrección y pruebas con dos contextos de Chromium completadas (§65.8).
- [x] **65. Registro general.** Cierre preventivo de §65.9 sustituido por el acceso anticipado con filtro de §67.7.
- [x] **Despliegue de sesión única.** Migración y motor de la misma revisión en destino. La prueba entre dispositivos sigue en §65.
- [ ] **64. Infraestructura.** Confirmar elegibilidad de Vercel y capacidad de coordinación. Validar motor y reversión durante el corte autorizado.
- [x] **65. Verify directo.** Entrega y canje con un destino nuevo y consumo promocional comprobados (§65.10).
- [x] **67. Rol administrativo.** Asignación de la primera cuenta y verificación independiente (§67.4).
- [x] **65. Primera cuenta.** Alta completada, dispositivo vinculado y acceso administrativo con segundo factor confirmados (§67.9).
- [ ] **65. Identidad en destino.** Validar un alta nueva sin interrupciones, entrada posterior con clave sin otro SMS en el mismo dispositivo, recuperación, relevo entre dispositivos y pausa de solicitudes directas.
- [x] **66. Preparación local.** Inventario de versiones por identificador, control de restauración parcial y ensayo local de §66.
- [x] **66. Imagen oficial en local.** Sesión única, tres mesas llenas, gracia y reinicio validados en §66.1.
- [x] **66. Ensayo de las 31 migraciones.** Estructura contrastada, restauración y controles de integridad con datos sintéticos (§66.3).
- [x] **66. Respaldo real.** Ventana cerrada, copia cifrada de PostgreSQL y Storage restaurada y contrastada en aislamiento (§66.4).
- [x] **66. Piloto SQL.** Campaña y cierre sobre la estructura recuperada, con tres jugadores ficticios (§66.5).
- [x] **66. Ensayo de limpieza.** Reversión, protección del historial y piloto verificados en §66.6.
- [x] **66. Corte real.** Originales retirados, datos de desarrollo aislados o retirados y migraciones aplicadas (§66.7).
- [x] **67. Publicación.** Web en producción y motor beta iniciado (§67.1).
- [x] **67. Calendario y catálogo.** Preparación inicial en §67.2 y acceso anticipado a los 21 puestos en §67.7.
- [x] **67. Motor público.** DNS, certificado, WebSocket y origen autorizados y comprobados (§67.3).
- [x] **67. Acceso anticipado.** Registro y juego habilitados con autorización del propietario (§67.7).
- [ ] **67–69. Validación de campo.** Medir el recuento y las órdenes del panel con jugadores de prueba. Validar partidas, reconexión, audio en dispositivos físicos, piloto de tres mesas, carga, alarmas y reversión.
- [ ] **70. Operación.** Revisar reportes semanalmente, entregar las correcciones por lotes y atender los fallos críticos de inmediato.
- [ ] **71. Cierre.** Cerrar altas y nuevas partidas, liquidar, conciliar y preservar el historial. Mostrar la portada de cierre hasta la aprobación comercial. Validar `main` con un Supabase nuevo, retirar sesiones y cachés de campaña y recuperar la publicación estable solo con aprobación separada.

**Decisión del 17 de diciembre de 2026 · acceso anticipado activo.** Registro y juego abiertos con cupos. Se conserva la apertura oficial del 18 de diciembre a las 08:00 de Colombia y el cierre del 17 de enero a las 08:00. Priorizar el piloto multijugador antes de ampliar la convocatoria.
