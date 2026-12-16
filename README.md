<!-- prettier-ignore -->
<div align="center">

<img src="apps/web/public/og-image.png" alt="Primera Riverada los 4 Ases" width="720" />

# Mesa de Primera

**Motor multijugador en tiempo real para la Primera tradicional con baraja española**

[![CI](https://img.shields.io/github/actions/workflow/status/joseCarlos1342/Mesa_primera/main.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/joseCarlos1342/Mesa_primera/actions/workflows/main.yml)
![Node](https://img.shields.io/badge/Node.js-24_LTS-3c873a?style=for-the-badge&logo=node.js&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-11-f69220?style=for-the-badge&logo=pnpm&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6?style=for-the-badge&logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16.4-black?style=for-the-badge&logo=next.js&logoColor=white)
![Colyseus](https://img.shields.io/badge/Colyseus-0.18-6c5ce7?style=for-the-badge)
![Supabase](https://img.shields.io/badge/Supabase-Postgres_+_RLS-3FCF8E?style=for-the-badge&logo=supabase&logoColor=white)
![Tests](https://img.shields.io/badge/tests-3.931-success?style=for-the-badge)

[Visión general](#visión-general) ·
[Arquitectura](#arquitectura) ·
[Cómo funciona una mano](#cómo-funciona-una-mano) ·
[Dinero y seguridad](#dinero-y-seguridad) ·
[Puesta en marcha](#puesta-en-marcha) ·
[Calidad](#calidad) ·
[Estado](#estado-del-proyecto)

</div>

---

## Visión general

Mesa de Primera lleva a la web el juego de cartas colombiano **Primera** para el club *Primera Riverada los 4 Ases* (Neiva): mesas en tiempo real, dinero real con trazabilidad completa y un panel de administración que no puede ver las manos en juego.

<table>
<tr>
<td width="33%" valign="top">

**Motor autoritativo**<br/>
Toda la partida vive en el servidor. El cliente solo dibuja y envía intenciones; nunca decide cartas, turnos ni pagos.

</td>
<td width="33%" valign="top">

**Ledger inmutable**<br/>
Cada apuesta, premio, comisión y devolución es un asiento de solo inserción, atómico e idempotente.

</td>
<td width="33%" valign="top">

**Admin Blindness**<br/>
El administrador no ve las cartas de una partida en curso, ni desde la interfaz ni consultando la base.

</td>
</tr>
<tr>
<td valign="top">

**Reconexión de 60 s**<br/>
El asiento se recupera por identidad, sin jugadores fantasma ni cobros por la desconexión.

</td>
<td valign="top">

**Recuperación tras caída**<br/>
Checkpoints versionados, un único sucesor con *fencing* y repartos idempotentes.

</td>
<td valign="top">

**Pensado para mayores**<br/>
PWA con botones grandes, alto contraste y pocos niveles de navegación.

</td>
</tr>
</table>

<div align="center">
<img src="apps/web/public/tutorials/first-game-poster.jpg" alt="Mano real en la mesa de la PWA, del tutorial de primera partida" width="720" />
<br/><sub>Fotograma del tutorial «Cómo jugar tu primera partida», grabado sobre la app real</sub>
</div>

## Arquitectura

```mermaid
flowchart LR
  subgraph Clientes
    P["PWA del jugador<br/>Next.js 16 · React 19"]
    A["Panel admin<br/>Next.js 16 · MFA"]
  end

  subgraph Vercel
    W["apps/web<br/>SSR · Server Actions"]
  end

  subgraph Motor["Servidor de juego"]
    G["apps/game-server<br/>Colyseus 0.18"]
    R[("Redis 7<br/>presencia y sesiones")]
    Q["BullMQ · cron<br/>replays y anticolusión"]
  end

  subgraph Supabase
    DB[("PostgreSQL<br/>RLS · ledger · RPC")]
    AU["Auth<br/>OTP · PIN · passkeys"]
  end

  LK["LiveKit<br/>voz WebRTC"]

  P -- HTTPS --> W
  A -- HTTPS --> W
  P -- WebSocket --> G
  A -. "supervisión sin cartas" .-> G
  W --> DB
  W --> AU
  G --> DB
  G <--> R
  G --> Q
  P <--> LK
```

| Capa | Tecnología | Responsabilidad |
| :--- | :--- | :--- |
| Web | Next.js 16, React 19, Tailwind 4 | PWA del jugador, panel admin y acciones de servidor |
| Juego | Colyseus 0.18 | Salas autoritativas, turnos, reconexión de 60 s |
| Datos | Supabase (PostgreSQL) | RLS *deny by default*, ledger, RPC financieras |
| Tiempo real | Redis 7, Socket.IO | Presencia, sesiones, soporte y notificaciones |
| Voz | LiveKit | Audio en la mesa con moderación |
| Monorepo | Turborepo, pnpm | Orquestación de builds y tests |

## Cómo funciona una mano

El servidor recorre las fases en este orden (versión simplificada):

```mermaid
stateDiagram-v2
  direction LR
  [*] --> LOBBY
  LOBBY --> STARTING: todos listos
  STARTING --> PIQUE: sorteo de la Mano
  PIQUE --> COMPLETAR: alguien va
  PIQUE --> PIQUE: todos pasan (reinicio y banda)
  COMPLETAR --> APUESTA_4_CARTAS
  APUESTA_4_CARTAS --> DESCARTE
  DESCARTE --> COMPLETAR_DESCARTE: reemplazos
  COMPLETAR_DESCARTE --> GUERRA
  GUERRA --> CANTICOS
  CANTICOS --> DECLARAR_JUEGO
  DECLARAR_JUEGO --> GUERRA_JUEGO
  GUERRA_JUEGO --> SHOWDOWN
  SHOWDOWN --> LOBBY: pago y nueva mano
```

- **Jerarquía de manos:** Segunda > Chivo > Primera > Puntos. La Mano activa suma +1 y un empate residual divide el pozo.
- **Barajado:** Fisher-Yates con `crypto.randomBytes`. El estado del RNG queda en el replay de cada mano.
- **Reconexión:** el asiento se conserva 60 s y se recupera por identidad, nunca solo por dispositivo. Mientras tanto el jugador no se convierte en pasador ni se le cobra banda.
- **Sala de espera:** quien se queda sin saldo tiene 60 s para recargar (mínimo $10.000, en múltiplos de $1.000) o mirar la mesa, si los demás lo aprueban por unanimidad.

## Dinero y seguridad

```mermaid
sequenceDiagram
  autonumber
  participant J as Jugador
  participant M as Motor (Colyseus)
  participant DB as PostgreSQL

  J->>M: apuesta (intención)
  M->>DB: process_ledger_entry(referencia única)
  DB-->>M: recibo + saldo
  Note over M,DB: Sin recibo no cambian las fichas en la mesa.<br/>Un reintento con la misma referencia devuelve el mismo recibo.
  M-->>J: estado actualizado
  M->>DB: award_pot(operación)
  DB-->>M: premio bruto y comisión, en una transacción
```

- **Ledger inmutable:** `ledger` y los registros de liquidación son de solo inserción, protegidos con triggers. Las operaciones se identifican por referencia y un reintento nunca duplica un movimiento.
- **Fail-closed:** si la base no confirma una operación, la mesa se bloquea para revisión manual y no toca las fichas.
- **Cancelación de mano (E-010):** al expulsar a un jugador en plena mano, una sola transacción devuelve los aportes pendientes. La banda no se devuelve y un pique ya pagado se respeta. Si un pozo se pagó a medias, se remite a revisión manual.
- **Recuperación tras caída:** checkpoints versionados, un único sucesor con *fencing* y descarte y reparto de reemplazos idempotentes en una sala privada. La reanudación con dinero sigue desactivada hasta completar su validación de extremo a extremo.
- **Administración:** MFA (AAL2) exigida también dentro de la base en las RPC sensibles, creación auditada de mesas y conciliación antes de cualquier cierre o reembolso.

## Estructura del repositorio

```
apps/
  web/            PWA del jugador y panel admin (Next.js)
  game-server/    Motor Colyseus: salas, fases, servicios y workers
packages/         Configuración compartida de ESLint, TypeScript y UI
supabase/
  migrations/     Esquema, RLS y RPC financieras
  tests/          Pruebas SQL (permisos, carreras e idempotencia)
  rehearsal/      Ensayo local de migraciones y E2E de recuperación
e2e/              Suites Playwright
docs/             Guías de jugador, administración, juego y despliegue
infra/            Unidades de despliegue del servidor de juego
```

## Puesta en marcha

Para desarrollo se requieren Node.js 24, pnpm 11, Docker, Redis y una copia privada de solo estructura de Supabase con su versión de migración comprobada. El proyecto en línea se reserva a la campaña. Ejecutar desde el checkout correspondiente y consultar la [guía de pruebas](docs/testing/TESTING.md).

```bash
pnpm install --frozen-lockfile
docker compose up -d
# Ejemplo para el esquema ya verificado en la estación de desarrollo.
export MESA_SCHEMA="$HOME/.local/share/mesa-primera/esquemas/20261204000000.sql"
export MESA_REMOTE_VERSION=20261204000000
export MESA_SB_WORKDIR="$HOME/.cache/mesa-supabase-$(git branch --show-current)"
# Solo con el clon libre. Este comando puede reiniciar el proyecto Docker local.
bash supabase/rehearsal/local_supabase.sh
```

Configurar las dos aplicaciones con la URL local `http://127.0.0.1:54321` y las claves del clon, usando la plantilla pública como referencia. Mantener las claves de servicio en el servidor. Verificar el destino de Redis y ejecutar `pnpm run dev`. No compartir la salida de la CLI ni apuntar las pruebas al proyecto en línea.

Las variables necesarias están documentadas en [`.env.example`](.env.example). No se versiona ningún archivo `.env` con valores reales.

La rama `beta1-demo` arranca con `MESA_BETA_TARGET=local`. Para preparar la demo en la nube, consulta la [separación de web, motor y Redis](docs/deployment/vps_actualizacion_motor.md#beta-1). Las credenciales y el instalador de la versión estable corresponden a `main`.

## Calidad

| Suite | Herramienta | Resultado actual |
| :--- | :--- | :--- |
| Web | Jest 30 | 2.551 pruebas · 99,5 % líneas · 93 % ramas |
| Motor | Vitest 5 | 1.380 pruebas · 93 % líneas · 84 % ramas |
| Base de datos | PostgreSQL 18 + dblink | Permisos, carreras entre conexiones e idempotencia |
| E2E | Playwright | 62 escenarios de interfaz |

```bash
pnpm --filter web test:coverage
pnpm --filter game-server test:coverage
pnpm --filter web lint
pnpm --filter web exec tsc --noEmit -p tsconfig.json
pnpm --filter game-server exec tsc --noEmit -p tsconfig.json
pnpm test:e2e
```

Durante Beta 1, `dev` integra correcciones y `main` recibe las que superan la revisión. Solo `beta1-demo` puede atender jugadores. Configurar la [publicación controlada](docs/deployment/README.md) antes de integrar. Validar lint, tipos, cobertura, compilación y pruebas de navegador en cada entrega. Los hooks locales ejecutan las suites y validan el mensaje. Usar [Supabase local](docs/testing/TESTING.md) para desarrollar y reproducir fallos. El proyecto en línea está reservado a la campaña.

## Estado del proyecto

| Área | Estado |
| :--- | :--- |
| Web y registro | Portada pública previa. Apertura de Beta 1 pendiente de validación. |
| Motor de juego, ledger y panel admin | Implementados y probados; aún no abiertos a jugadores reales |
| Recuperación tras caída | En revisión manual; reanudación con dinero desactivada |
| Transferencias entre jugadores | Desactivadas |

## Documentación

- [Guía del jugador](docs/product/player/README.md)
- [Guía del administrador](docs/admin/README.md)
- [Escenarios del juego](docs/game/GAME_SCENARIOS.md)
- [Pruebas](docs/testing/TESTING.md)
- [Despliegue](docs/deployment/README.md)

## Seguridad

Si encuentras una vulnerabilidad, no abras un issue público. Repórtala en privado desde la pestaña **Security → Report a vulnerability** de este repositorio.

## Licencia

Código propietario. Todos los derechos reservados.

---

<div align="center"><sub>© 2026 Mesa de Primera · Primera Riverada los 4 Ases · Neiva, Huila</sub></div>
