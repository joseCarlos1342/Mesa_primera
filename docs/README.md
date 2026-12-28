# Mesa Primera · Avances y pendientes

**Corte documental del 28 de diciembre de 2026 · versión comercial.** Durante la campaña, la rama `main` conserva los cambios comerciales hasta autorizar su publicación.

## Qué está hecho

| Fecha | Evidencia | Alcance |
|---|---|---|
| 13 dic | La bitácora local de QA cerró **41 de 41 familias de escenarios** con grupos de 2 a 7 jugadores en `11897269`. | Pruebas de reglas y multijugador de aquella revisión. [Escenarios vigentes](game/GAME_SCENARIOS.md). |
| 17 dic | El parte operativo registra respaldo restaurado, 31 migraciones aplicadas, web y motor de Beta 1 publicados, acceso anticipado con cupos y primera cuenta completada. | Un abono de bienvenida, conciliación sin diferencias y acceso administrativo con segundo factor. [Evidencia y límites](deployment/README.md#estado-de-la-campaña). |
| 21–25 dic | Se integraron comunidad, voz y amistades en las dos ramas. La beta incorporó nueve tutoriales narrados. | La [medición del 25 de diciembre](testing/TESTING.md#medición-de-github-actions-del-25-de-diciembre-de-2026) registró 100 % en web y motor de ambas ediciones. |
| 28 dic | [PR 30](https://github.com/joseCarlos1342/Mesa_primera/pull/30) integrado en `main` (`c06a35fe`). | Las recargas comerciales aprobadas se sincronizan en la mesa y la sala de espera. Falta verificar la entrega en el entorno comercial. |

El último parte de operación es del **17 de diciembre**. Hay cambios de código posteriores. Antes de atribuirlos al entorno público, comprobar la revisión de web, motor y puente que recibe el tráfico. La bitácora de campaña vive en [`beta1-demo`](https://github.com/joseCarlos1342/Mesa_primera/blob/beta1-demo/docs/product/BETA1_SEGUIMIENTO.md). El parte del 17 de diciembre se consolidó a partir de la copia operativa local, posterior al último cierre guardado en Git.

## Beta 1

El calendario oficial cubre del **18 de diciembre de 2026 a las 08:00** al **17 de enero de 2027 a las 08:00**, hora de Colombia. El acceso anticipado se registró el día anterior a la apertura oficial. La campaña usa fichas de prueba y tiene tres mesas de siete plazas.

**Siguiente ensayo.** Registrar una cuenta nueva y completar una mano entre tres personas. Cortar la conexión de una, volver dentro de 60 segundos y cotejar asientos, saldos, historial y ocupación del panel. Guardar la fecha, las versiones probadas y los resultados sin datos personales. Ampliar a tres mesas después del primer ensayo satisfactorio.

| Bloque abierto | Evidencia que falta |
|---|---|
| 64 · Infraestructura | Confirmar la elegibilidad del plan de Vercel y medir latencia y errores de coordinación con Redis. Ensayar alertas y reversión del motor. |
| 65 · Identidad | Alta completa sin interrupciones, segundo acceso con clave sin otro SMS en el mismo dispositivo, recuperación, relevo entre dispositivos y pausa de solicitudes directas. |
| 67–69 · Piloto | Probar [órdenes del panel](admin/README.md#piloto-con-jugadores), privacidad, voz y reportes en iPhone, Android y escritorio. Medir tres mesas de siete jugadores bajo carga. |
| 70 · Operación | Asignar responsable, revisar reportes y consumo cada semana. Atender de inmediato incidentes de saldo, privacidad o seguridad y priorizar acceso y juego en 24 horas. |
| 71 · Cierre | Cerrar altas y nuevas manos al vencer la campaña. Liquidar las iniciadas, conciliar y conservar el historial. Mantener la portada de cierre hasta la autorización comercial. |

## Versión comercial

| Área | Trabajo pendiente y criterio de cierre |
|---|---|
| Entorno | Validar `main` con un proyecto Supabase nuevo, sin datos ni fichas demo. Retirar sesiones y cachés de campaña. [Probar restauración y reversión](deployment/README.md#validación-comercial) antes de autorizar la publicación. |
| Motor | [E-008 y E-010 a E-013](game/GAME_SCENARIOS.md#índice-de-escenarios). E-008 tiene ensayo local con PostgreSQL y Colyseus. Queda validar la activación en destino y probar expulsión, banda, rotación y desconexiones con los servicios integrados. |
| Billetera | Probar la aprobación de recargas en ambas vistas y el [piloto de transferencias](finance/transferencias-protocolo.md) con dos cuentas. Mantener apagado el interruptor comercial hasta validar el piloto. |
| Administración | Verificar [permisos y segundo factor](admin/ADMIN_SECURITY.md) de perfiles, sanciones, supervisión, difusiones, ajustes y repeticiones en el destino comercial. Proteger las manos activas. |
| Calidad | Para cada edición, reunir [tres ejecuciones completas consecutivas](testing/TESTING.md#evidencia-de-navegador-y-cierre) sobre el mismo commit, sin omisiones ni reintentos. |

## Seguimientos independientes

- **Historial financiero.** Resolver los [diez pares de movimientos de abril y mayo](finance/ledger-duplicados-2026-04.md) en la copia histórica. Decidir por separado si se incorpora la propuesta local de referencias públicas para operaciones comerciales.
- **Panel.** [Medir el resumen de repeticiones](admin/seguimiento-rendimiento-summary-replays.md) con un historial representativo antes de optimizarlo.
- **Prevención del fraude.** [Priorizar las medidas propuestas](security/README.md) sobre sanciones, billeteras, alertas, detección de cuentas relacionadas y traspasos coordinados.

## Guías por área

| Necesito consultar | Fuente |
|---|---|
| Registro, disponibilidad y recorrido | [Producto](product/README.md) · [Rutas](product/ROUTES.md) · [Jugador](product/player/README.md) |
| Operación y permisos | [Guía del panel](admin/README.md) · [Funciones](admin/ADMIN.md) · [Seguridad](admin/ADMIN_SECURITY.md) · [Acciones y RPC](admin/ADMIN_TECHNICAL.md) |
| Motor y reglas | [Juego](game/README.md) · [Fases](game/phases.md) · [Escenarios](game/GAME_SCENARIOS.md) · [Versiones](game/MESA_VERSIONS.md) |
| Validación | [Pruebas](testing/TESTING.md) · [Cobertura web](testing/WEB_COVERAGE_ROADMAP.md) |
| Publicación | [Despliegue](deployment/README.md) · [VPS](deployment/vps_actualizacion_motor.md) · [Correo de soporte](deployment/email-soporte-profesional.md) |
| Instalación e historia | [Repositorio](../README.md) · [Archivo histórico](archive/README.md) |

## Referencias técnicas

- Usar Node.js 24, pnpm 11 y Turborepo. La web usa Next.js 16 y React 19. El motor usa Colyseus, Socket.IO, Redis y BullMQ.
- El acceso del jugador depende de la [edición](product/ROUTES.md). El panel requiere segundo factor. El permiso de supervisión dura 60 segundos y permite abrir una sesión sin acceso a cartas ni manos activas.
- La gracia de reconexión del jugador también es de 60 segundos. El servidor recupera el asiento por identidad. Solo las RPC financieras confirman los movimientos y actualizan el saldo derivado.

## Mantenimiento

Actualizar la guía del área cuando cambie el comportamiento y este índice cuando cambie una decisión o un pendiente. Separar fecha, edición, commit, entorno y resultado. Conservar los registros antiguos como evidencia de su fecha. Las pruebas locales usan datos sintéticos. Mantener fuera del repositorio las credenciales, los respaldos y los datos de jugadores.
