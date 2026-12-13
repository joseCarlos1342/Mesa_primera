# Auditoría V1, Concepto Creativo, Storyboard y Guion — Mesa de Primera V2

---

## 1. Auditoría visual y narrativa del video anterior (V1)

Se inspeccionaron los archivos fuente (`promo/index.html`, `promo/vertical/index.html`, `promo/captions/mesa-promo.es.vtt`, `promo/scripts/make_music.py`, `PromoSection.tsx`), la ficha técnica (`ffprobe`) y las hojas de contacto fotograma a fotograma de `mesa-promo-16x9.mp4` (48 s, 16.67 MB) y `mesa-promo-9x16.mp4` (48 s, 11.83 MB).

### Aspectos valiosos que se conservan
- Uso de grabaciones reales de la aplicación y de la paleta verde tapete / dorado / crema del club.
- Pipeline determinista con HyperFrames + GSAP + `ffmpeg-static` sin dependencias de red en tiempo de renderizado.
- Separación en la landing entre video horizontal (`md:block`) y vertical (`md:hidden`) con `preload="none"` en móvil.

### Problemas críticos identificados en V1
| Área | Hallazgo exacto en V1 | Impacto en un adulto no técnico |
|---|---|---|
| **Lenguaje técnico** | Subtítulo en Lobby: *«PWA instalable, botones grandes y flujos pensados para jugadores de todas las edades»*. Landing: *«el showdown»*. | Un jugador tradicional no sabe qué es «PWA», «flujos» ni «showdown». |
| **Pantalla muerta en Lobby** | En `v-lobby` (5–11.5 s), más de 4 segundos muestran la pantalla negra *«Gira tu teléfono»*. | Desperdicia la única escena de selección de mesas mostrando un aviso negro. |
| **Showdown defectuoso** | `v-show` (33–42 s) muestra durante 9 segundos *«Ximena (Mano) · Cartas no disponibles»* y `Pozo $ 0 · Pique $ 30.000` mientras el texto dice *«¡Cartas sobre la mesa! Gana la mejor mano»*. | Contradice lo que afirma el subtítulo y genera desconfianza en el juego. |
| **Faltan recorridos esenciales** | No aparecen: ingreso a la cuenta, consulta de saldo, recarga por Nequi, La Bajada, Carta del fondo, Guerra, historial de movimientos, retiro de saldo, ni dónde ver tutoriales/reglamento. | Al terminar el video, el espectador no sabe cómo empezar ni cómo manejar su saldo. |
| **Encuadre 9:16 ilegible** | En vertical (1080×1920), la mesa ocupa solo `946×456` en medio de un vacío negro/verde (>65 % de espacio vacío). | En un celular pequeño las cartas, botones y montos resultan ilegibles. |
| **Fotograma negro y póster** | Entre 4.3 s y 5.1 s la pantalla queda casi en negro. Los pósteres fueron extraídos a mitad de un fade con un punto amarillo aislado bajo el título. | Da apariencia inacabada en la landing antes de pulsar Play. |
| **Identidad incompleta** | Sin logo oficial (`logo-transparent.svg`), sin cartas reales en apertura/cierre, tipografía genérica `Georgia` en vez de `Alegreya` / `Source Sans 3` / `Geist Mono`. | No aprovecha los activos oficiales ya existentes del club. |
| **Juego responsable ausente** | Sin aviso de mayores de 18 años ni mensaje de juego responsable; cierre con CTA impulsivo «Juega ahora». | Incumple lineamientos de transparencia y comunicación responsable. |
| **Subtítulos incompletos** | `mesa-promo.es.vtt` solo tiene 5 líneas (20.2 s a 41.2 s); 0–20 s y 41–48 s carecen de subtítulos. | Inaccesible sin sonido durante más de la mitad del video. |
| **Peso y audio** | 16.67 MB para 48 s (~2.8 Mbps); música sintetizada básica de ondas senoidales crudas. | Lento en redes móviles 4G y sonido menos cálido que la identidad del club. |

---

## 2. Nuevo concepto creativo — «La mesa del club, paso a paso»

- **Premisa**: Acompañar a una persona que ya conoce la Primera Riverada presencial en Neiva en su **primer recorrido completo** dentro de Mesa de Primera, desde que abre el celular hasta que conoce cómo jugar una mano, revisar sus movimientos y solicitar un retiro.
- **Tono**: Cercano, respetuoso, claro y colombiano (sin infantilizar, sin jerga de software, sin tono de casino ni promesas de ganancias).
- **Dirección visual**:
  - **Interfaz real protagonista**: cada pantalla real ocupa el mayor área legible posible, acompañada de un panel lateral (16:9) o barra superior limpia (9:16) con paso numerado, titular breve en `Alegreya`, apoyo en `Source Sans 3` y resaltados discretos en dorado `#e2b044`.
  - **Acercamientos funcionales (zoom dirigido)**: en momentos clave de la mesa (fichas y botones del Pique, cartas de La Bajada, revelación final), la cámara digital hace un acercamiento suave sobre la zona activa para garantizar lectura cómoda en pantallas pequeñas.
  - **Identidad auténtica del club**: logo oficial de **Primera Riverada Los 4 Ases**, baraja española real de 28 cartas del club y textura sutil de tapete verde y madera cálida.

---

## 3. Storyboard detallado — Video Principal Horizontal 16:9 (92 s · 1920×1080)

| # | Tiempo | Dur. | Escena / Objetivo comunicativo | Pantalla real | Acción del usuario | Texto en pantalla (Titular / Apoyo) | Encuadre y cámara | Animaciones y transición | Música y SFX | Resultado esperado |
|---|---|---|---|---|---|---|---|---|---|---|
| **1** | `00:00–00:06` | 6 s | **Apertura**: Presentar el club y la propuesta en los primeros segundos. | Logo oficial + 4 cartas reales (As Oros, 7 Copas, 6 Espadas, 5 Bastos — Primera válida). | N/A (introducción editorial). | **Mesa de Primera** / *La Primera Riverada de siempre, ahora desde tu celular.* / `Club Primera Riverada Los 4 Ases · Neiva, Huila` | Composición centrada con abanico de 4 cartas en perspectiva suave y halo de tapete verde. | Entrada escalonada de logo, línea dorada (`scaleX`), abanico de cartas con rotación natural y salida limpia en disolvencia. | Inicio acústico cálido (arpegio de tiple/guitarra + bajo suave). SFX: reparto suave de cartas. | El espectador identifica inmediatamente el club y entiende de qué trata la plataforma. |
| **2** | `00:06–00:16` | 10 s | **Ingreso y saldo**: Mostrar cómo entrar y dónde ver saldo y accesos principales. | `login-1.mp4` (0–7.5 s sin OTP + 13.6–17.6 s Inicio). | Escribe celular de prueba, clave oculta de 6 dígitos, toca «Entrar a jugar» y llega a Inicio (`Tu saldo $30.000`). | Paso `01` · **Ingresa a tu cuenta** / *Entra con tu celular y tu clave de 6 dígitos. En Inicio ves tu saldo, las mesas y tus movimientos.* | Split 16:9: panel editorial a la izquierda (44 %) + teléfono limpio y grande a la derecha (`410×888`, 82 % alto). | Entrada del marco del celular con elevación sutil + cambio suave de pantalla al Inicio + píldoras indicadoras (`Saldo`, `Jugar ahora`, `Cargar saldo`). | Entra percusión latina suave (shaker + conga ligera). SFX: toque suave al pulsar botón. | Comprende que entrar es sencillo y ubica de inmediato su saldo y botones principales. |
| **3** | `00:16–00:28` | 12 s | **Recarga de saldo**: Explicar el proceso real por Nequi y la revisión previa. | `wallet-1.mp4` (0–14 s ajustado a 12 s con `1.15x` fluido). | Toca «Cargar saldo», copia la cuenta Nequi, ingresa `$50.000`, sube captura de comprobante de ejemplo y toca «Confirmar depósito» (demostración). | Paso `02` · **Así puedes recargar** / *Envía por Nequi, escribe el monto y sube la captura del comprobante.* / Aviso: `El saldo se acredita cuando el equipo revisa tu pago.` | Split 16:9: teléfono a la izquierda + pasos visuales `1 · 2 · 3` a la derecha que se iluminan en sincronía con la grabación. | Cada paso (Nequi -> Monto y captura -> Revisión) se ilumina al compás del recorrido real; sello claro de revisión humana. | Groove constante y tranquilo. SFX: toque suave y confirmación discreta (sin sonido de jackpot). | Distingue claramente entre enviar una solicitud de recarga y recibir la acreditación tras revisión. |
| **4** | `00:28–00:38` | 10 s | **Mesas disponibles**: Enseñar cómo leer las condiciones de una mesa y entrar. | `first-game-1.mp4` (0–9.5 s; corte limpio antes de pantalla negra larga, seguido de 1.5 s de transición de giro). | Toca «Jugar ahora», revisa `Mesa #1` (`Entrada $50.000`, `Pique $5.000`, `Jugadores 0/7`) y toca «Entrar». | Paso `03` · **Elige una mesa** / *Revisa la entrada mínima, el pique y los lugares disponibles antes de sentarte.* / Nota: `Gira el celular en horizontal para ver la mesa completa.` | Split 16:9 con teléfono a la derecha + tarjetas de lectura de condiciones (`Entrada`, `Pique`, `Hasta 7 jugadores`) a la izquierda. Al final (36.5–38 s), gesto visual de giro horizontal. | Pulso suave en las fichas de condiciones; transición de orientación hacia el tapete horizontal. | Sube ligeramente la calidez rítmica. SFX: transición suave de giro. | Sabe encontrar una mesa, leer sus condiciones y entiende por qué gira el celular. |
| **5** | `00:38–00:46` | 8 s | **Inicio de partida**: Sala de espera, «Estoy listo» y sorteo oficial de La Mano. | `first-game-2.mp4` (0–6.8 s + 11.8–16.5 s). | En Sala de espera (3/7 jugadores, pique `$5.000`, banda `$2.000`) toca «Estoy listo»; se sortea La Mano y se baraja. | Paso `04` · **Empieza la partida** / *Todos confirman «Estoy listo». El primer Oro define quién es La Mano y arranca el reparto.* | Encuadre protagonista de la mesa (`1580×730`) con barra superior compacta de fase y subtítulo limpio abajo. | Disolvencia suave de sala de espera al tapete real en movimiento. | Base rítmica del juego con guitarra/tiple marcada. SFX: barajado/reparto. | Comprende cómo arranca la partida y cómo se elige La Mano según el reglamento. |
| **6** | `00:46–00:57` | 11 s | **El Pique y 4 cartas**: Mostrar decisiones reales con 2 y 4 cartas. | `first-game-2.mp4` (23.5–31.3 s Pique + 36.2–41.8 s Apuesta 4 cartas). | Recibe 2 cartas, elige fichas en «¡A Picar!» y toca `IR! $5.000` (o `PASO`). Recibe 2 más y decide en «¡Apuesta! — 4 cartas». | Paso `05` · **El pique y las 4 cartas** / *Primero decides con 2 cartas si vas al pique o pasas. Luego completas 4 cartas para igualar, subir o pasar.* | Mesa protagonista con **acercamiento funcional (1.16×)** hacia la esquina inferior derecha (cartas del jugador y botones `IR!` / `PASO`) en el momento de la decisión. | Zoom suave de cámara digital + etiqueta discreta sobre la acción actual sin tapar botones. | Ritmo animado pero sereno. SFX: golpe suave de ficha y cartas. | Reconoce exactamente los botones para picar, apostar o pasar. |
| **7** | `00:57–01:07` | 10 s | **La Bajada, Carta del fondo y Guerra**: Mostrar las fases clave tradicionales antes del cierre. | `first-game-2.mp4` (42.2–46.2 s La Bajada + 54.5–57.5 s Carta del fondo + 58.2–62.2 s Guerra/Cánticos). | Selecciona cartas para cambiar en «La Bajada», recibe reemplazos, se muestra la «Carta del fondo» (informativa) y avanza a «¡Guerra!» y «¡Cánticos!». | Paso `06` · **La Bajada y Guerra** / *Cambias las cartas que no te sirven, sale la carta del fondo y llega la ronda final de apuestas.* | Mesa protagonista con acercamiento suave (1.12×) sobre las cartas durante La Bajada y plano general en Carta del fondo y Guerra. | Transiciones limpias de fase con indicador progresivo (`Pique → 4 cartas → Bajada → Guerra → Resultado`). | Tensión amable con percusión contenida. SFX: deslizamiento de cartas. | Reconoce que el juego respeta fielmente todas las fases tradicionales de Primera Riverada. |
| **8** | `01:07–01:15` | 8 s | **Resultado de la mano**: Revelación limpia de cartas, comparación y reparto del pozo. | `first-game-2.mp4` (73.0–81.0 s — Showdown completo con todas las cartas visibles). | Pantalla `MOSTRANDO CARTAS`: ambas manos de 4 cartas visibles, puntaje (`29 pts` vs `27 pts`), ganador y pozo (`$80.000`). | Paso `07` · **Cartas sobre la mesa** / *Al final todos muestran sus 4 cartas. Gana la mejor combinación: Segunda, Chivo, Primera o mayor puntaje.* | Mesa protagonista con leve acercamiento (1.08×) al tablero de `MOSTRANDO CARTAS` + franja discreta con el orden oficial de manos. | Resalte elegante de la jerarquía oficial; disolvencia suave hacia billetera. | Resolución armónica en el bajo y tiple. SFX: acorde cálido suave. | Ve con total claridad cómo se muestran las cartas y cómo se decide el resultado. |
| **9** | `01:15–01:24` | 9 s | **Movimientos y Retiros**: Explicar consulta de historial y solicitud transparente de retiro. | `withdraw-1.mp4` (0–12.8 s a `1.42x` fluido, señalando pantalla de Billetera, formulario y «Antes de retirar»). | En Billetera toca «Retirar», escribe `$20.000`, ingresa cuenta de ejemplo (`Nequi 3001234567, Ana Pérez`), toca «Confirmar retiro» (demostración) y revisa reglas. | Paso `08` · **Administra y retira tu saldo** / *Revisa tus movimientos y solicita retiros desde $10.000 a una cuenta a tu nombre.* / Condición: `Procesamiento en 1 a 12 horas hábiles.` | Split 16:9: teléfono a la izquierda + resumen transparente de condiciones reales a la derecha (sin prometer retiros inmediatos). | Resalte limpio de las 3 reglas reales (`Mínimo $10.000`, `1 a 12 h hábiles`, `Solo cuenta propia`). | Música regresa a atmósfera serena. SFX: toque suave. | Entiende cómo solicitar un retiro, sus plazos reales y que no se realizan transferencias a terceros. |
| **10** | `01:24–01:32` | 8 s | **Tutoriales, Reglamento y Cierre**: Indicar dónde aprender más y cerrar con identidad y +18. | Grabación real nueva Playwright de `Landing -> Tutoriales` y `/rules` (0–3.8 s) + placa de cierre oficial (3.8–8 s). | Navegación real por los 8 tutoriales paso a paso y el Reglamento Oficial v4.0.0. | **Tutoriales y reglamento siempre disponibles** -> Placa final: Logo + **Mesa de Primera** · *La tradición de nuestro club, ahora también en digital.* · `primerariveradalos4ases.com` · `Exclusivo para mayores de 18 años · Juega responsablemente.` | 84–87.8 s: navegador limpio mostrando Tutoriales y `/rules`. 87.8–92 s: cierre editorial elegante con logo, 4 cartas reales en sutil abanico y aviso legal legible. | Disolvencia limpia hacia cierre con resplandor dorado sereno; mantiene fotograma final estable sin caer a negro. | Resolución musical natural con fade-out orgánico en los últimos 1.8 s. | Sabe dónde encontrar ayuda, tutoriales y reglas completas, y recuerda el dominio oficial y el aviso +18. |

---

## 4. Storyboard — Video Vertical 9:16 (56 s · 1080×1920)

Diseñado nativamente para celular (área segura: cabecera desde `y=110`, subtítulos y UI fuera de los 260 px inferiores de botones de Reels/Shorts/TikTok):

1. **00–05 s · Apertura**: Logo oficial + 4 cartas reales + «La Primera Riverada de siempre, ahora desde tu celular.»
2. **05–11 s · Ingreso y saldo**: Teléfono grande (`540×1168`, protagonista) mostrando inicio de sesión y saldo en Inicio (`Tu saldo`, `Jugar ahora`, `Cargar saldo`).
3. **11–18 s · Recarga por Nequi**: Pantalla real de «Cargar saldo» + monto + comprobante + aviso claro «Se acredita cuando el equipo revisa el pago».
4. **18–24 s · Mesas disponibles**: Pantalla real de «Mesas» (`Entrada $50.000`, `Pique $5.000`, `0/7`) + toque «Entrar».
5. **24–41 s · Cómo se juega una mano**: Encuadre vertical inteligente de la mesa horizontal (`1020×472` nítido con zoom dirigido `1.28×` en momentos de acción + tarjeta didáctica arriba y barra de progreso de fases debajo):
   - 24–29 s: Reparto y Pique (`IR!` / `PASO`).
   - 29–34 s: 4 cartas y La Bajada (cambio de cartas).
   - 34–41 s: Cartas sobre la mesa (Showdown limpio real + ganador y pozo).
6. **41–48 s · Retiros claros**: Pantalla real de «Retirar saldo» (`Mínimo $10.000`, `1 a 12 horas hábiles`, `Cuenta a tu nombre`).
7. **48–56 s · Tutoriales, reglamento y cierre +18**: Vista móvil real de los Tutoriales y `/rules` (48–51.5 s) + cierre con logo, `primerariveradalos4ases.com` y `Exclusivo para mayores de 18 años · Juega responsablemente.`

---

## 5. Storyboard — Serie de 4 Shorts para Redes Sociales (9:16 · 1080×1920)

1. **Short 1 — Presentación general (`mesa-short-presentacion.mp4`, 24 s)**
   - 0–4.5 s: Logo + 4 cartas + «La Primera Riverada de siempre, ahora desde tu celular.»
   - 4.5–9.5 s: Inicio y Mesas reales (`Entrada`, `Pique`, `Jugadores`).
   - 9.5–17.5 s: Partida real (Pique -> 4 cartas -> Showdown con cartas visibles).
   - 17.5–24 s: Tutoriales y reglamento + cierre `primerariveradalos4ases.com` + `+18 · Juega responsablemente`.
2. **Short 2 — Recargas y retiros sin enredos (`mesa-short-saldo.mp4`, 26 s)**
   - 0–3.5 s: Titular «Cómo manejar tu saldo en Mesa de Primera».
   - 3.5–12.5 s: Recarga real por Nequi (copiar cuenta, monto, captura de comprobante, «Se acredita al revisar el pago»).
   - 12.5–21 s: Retiro real (desde `$10.000`, cuenta a tu nombre, «1 a 12 horas hábiles»).
   - 21–26 s: Cierre oficial + tutoriales + `+18 · Juega responsablemente`.
3. **Short 3 — Cómo se juega una mano (`mesa-short-como-se-juega.mp4`, 28 s)**
   - 0–3.5 s: Titular «Así se juega una mano de Primera Riverada».
   - 3.5–9 s: 1. El Pique (2 cartas -> `IR!` o `PASO`, zoom sobre fichas y botones).
   - 9–14.5 s: 2. Apuesta con 4 cartas (`Igualar`, `Subir` o `Pasar`).
   - 14.5–19 s: 3. La Bajada y Carta del fondo (cambias cartas y llega Guerra).
   - 19–24 s: 4. Cartas sobre la mesa (Showdown real con las 4 cartas y el pozo).
   - 24–28 s: Cierre «Reglamento completo en `primerariveradalos4ases.com`» + `+18`.
4. **Short 4 — Las manos que ganan (`mesa-short-manos.mp4`, 24 s)**
   - 0–3.5 s: Titular «Las 4 jugadas de Primera Riverada» (baraja española de 28 cartas).
   - 3.5–7.5 s: **1. Segunda** — 4 cartas del mismo palo (7, 6, As y 5 de Oros reales).
   - 7.5–11.5 s: **2. Chivo** — As, 6 y 7 del mismo palo + una cuarta carta (Copas reales).
   - 11.5–15.5 s: **3. Primera** — Una carta de cada palo (Oros, Copas, Espadas, Bastos).
   - 15.5–19.5 s: **4. Puntos** — Mayor suma del mismo palo (`7=21 · 6=18 · As=16`).
   - 19.5–24 s: Pantalla real de `/rules` y tutoriales + cierre `primerariveradalos4ases.com` + `+18`.

---

## 6. Nota sobre transferencias entre jugadores
Las transferencias no se incluyen como función habilitada en los videos principales mientras `tutorialCatalog.ts` mantenga `transfer` con `hidden: true` y pendiente de verificación productiva. Cuando se habiliten oficialmente, basta insertar una sub-escena de 7 s entre Escena 8 y Escena 9 (reutilizando `transfer-1.mp4` verificado) o publicar un **Short 5 · Cómo transferir saldo**.
