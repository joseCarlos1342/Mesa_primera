# BRIEF.md · Mesa de Primera — Video Promocional & Experiencia de Producto V2

## 1. Propósito y público objetivo
Presentar **Mesa de Primera** (plataforma digital del club tradicional **Primera Riverada Los 4 Ases**, Neiva, Huila) mediante una pieza audiovisual clara, cálida y didáctica dirigida a **jugadores tradicionales y adultos no técnicos** que utilizan principalmente su celular.

El espectador debe terminar el video sabiendo responder sin ayuda:
- Qué es Mesa de Primera y quién la respalda.
- Cómo ingresar a su cuenta y consultar su saldo.
- Cómo solicitar una recarga por Nequi y que el saldo se acredita tras la revisión del comprobante.
- Cómo encontrar una mesa, revisar sus condiciones (entrada, pique mínimo, jugadores) y sentarse.
- Cómo se juega una mano real según el reglamento oficial v4.0.0 (Sorteo de La Mano, Pique, 4 cartas, La Bajada, Carta del fondo, Guerra/Cánticos y revelación de cartas).
- Cómo consultar sus movimientos y solicitar un retiro a su cuenta propia (1 a 12 horas hábiles).
- Dónde consultar los tutoriales paso a paso y el reglamento completo (`primerariveradalos4ases.com`).

## 2. Estado verificado de funcionalidades (al corte de esta producción)
- **Ingreso**: Celular + clave de 6 dígitos (con verificación SMS en dispositivo nuevo; el video omite códigos OTP y credenciales reales).
- **Recargas (`Cargar saldo`)**: Pago por Nequi + ingreso de monto (mínimo $10.000) + carga de captura de comprobante + «Confirmar depósito». El saldo se acredita **tras revisión del equipo** (nunca se promete acreditación instantánea).
- **Mesas (`Mesas`)**: Listado en línea con estado (`Libre`), entrada mínima, pique mínimo, cupo (`0/7`), y botón `Entrar`. La partida se juega en orientación horizontal para ver la mesa completa.
- **Metodología de Primera Riverada (Reglamento Oficial v4.0.0)**: Baraja española de 28 cartas (As al 7 en Oros, Copas, Espadas y Bastos). Jerarquía: **Segunda** (4 del mismo palo) > **Chivo** (As, 6 y 7 del mismo palo + cuarta carta) > **Primera** (una de cada palo) > **Puntos** (mayor suma en un palo; 7=21, 6=18, As=16, 5=15, 4=14, 3=13, 2=12). Fases reales: Sala de espera -> Sorteo de La Mano (primer Oro) -> Reparto de 2 cartas y Pique -> Completar a 4 cartas y Apuesta -> La Bajada (descarte y reposición) -> Carta del fondo (informativa) -> Guerra y Cánticos -> Revelación de cartas y reparto del pozo.
- **Transferencias entre jugadores**: **No se presentan como activas en esta versión.** Aunque la migración `20261205000000_safe_player_transfers.sql` existe en el repositorio y la pantalla de billetera incluye el botón `Transferir`, el catálogo público (`tutorialCatalog.ts`) mantiene el tutorial oculto (`hidden: true`) pendiente de verificación y habilitación en producción. Queda documentado el módulo de inserción para futuras versiones.
- **Retiros (`Retirar saldo`)**: Mínimo $10.000, cuenta a nombre del titular (sin transferencias a terceros), revisión y procesamiento en **1 a 12 horas hábiles**.
- **Tutoriales y Reglamento**: 8 tutoriales paso a paso en video y el Reglamento Oficial v4.0.0 en `/rules`.
- **Juego responsable**: Exclusivo para mayores de 18 años (+18). Sin promesas de ganancias ni estética de casino genérico.

## 3. Entregables audiovisuales V2
1. **Master horizontal 16:9** (`index.html` → `mesa-promo-16x9.mp4`, 1920×1080 @30fps, **92 s**) + subtítulos `mesa-promo.es.vtt` + póster `mesa-promo-16x9-poster.jpg`.
2. **Master vertical 9:16** (`vertical/index.html` → `mesa-promo-9x16.mp4`, 1080×1920 @30fps, **56 s**) diseñado nativamente para celular + subtítulos `mesa-promo-9x16.es.vtt` + póster `mesa-promo-9x16-poster.jpg`.
3. **Serie de 4 Shorts verticales 9:16** (`shorts/<slug>/index.html`, 1080×1920 @30fps) para redes sociales (Reels, TikTok, Shorts, Estados de WhatsApp), cada uno con su `.vtt` sincronizado:
   - `shorts/presentacion` (**24 s**): Presentación general de Mesa de Primera.
   - `shorts/saldo` (**26 s**): Cómo recargar por Nequi y solicitar retiros con claridad.
   - `shorts/como-se-juega` (**28 s**): Recorrido de una mano real de Primera Riverada.
   - `shorts/manos` (**24 s**): Jerarquía oficial de cartas (Segunda, Chivo, Primera y Puntos) + tutoriales y reglamento.

## 4. Identidad visual y sonido
- **Paleta oficial del jugador (`DESIGN-player.md`)**: Fondo `#0a0a0a`, tapete `#0a2a1f` / `#1b4d3e`, madera `#120806` / `#35180f`, latón `#8b6b2e`, oro `#e2b044` / `#f0d78c`, crema `#f3edd7` / `#d9d3bf`. Sin neón ni estética de casino genérico.
- **Tipografía oficial local (determinista, sin red en render)**: `Alegreya` (display), `Source Sans 3` (interfaz y subtítulos), `Geist Mono` (montos y marcadores).
- **Activos auténticos**: Logo oficial (`logo-transparent.svg`), cartas reales ilustradas (`01-oros.webp` .. `07-bastos.webp`, `dorso.svg`), grabaciones reales de la aplicación.
- **Música y SFX**: Composición instrumental original con sabor colombiano contemporáneo (tiple/guitarra acústica sintetizada Karplus-Strong, bajo cálido, percusión latina moderada y ambiente de sala) + efectos sutiles de cartas, toques y transiciones (sin jackpots ni estridencias). Totalmente comprensible sin sonido.
- **Locución**: Se entrega guion de locución en español colombiano listo para grabación profesional en `VOICEOVER_SCRIPT.md`; este entorno no cuenta con motor TTS en español autorizado instalado (`heygen` / `espeak-ng` ausentes) y no se fabrican voces robóticas ni se instalan herramientas sin permiso.
