# Diciembre en el club · Primeros 29 segundos

La apertura de **La Primera de siempre. Ahora en su celular** transcurre en el club de Neiva. Máster de revisión horizontal, 1920 × 1080, 30 fps, 48 kHz.

| Tiempo | Montaje |
| --- | --- |
| 0–5 s | Luna pregunta cómo entrar. Toño señala Chrome y la barra. El gancho identifica las fichas como fichas de prueba desde el arranque. |
| 5–11 s | Escribir primerariveradalos4ases.com y pulsar «Ir». Esta variante aprobada sustituye la búsqueda del guion inicial. La URL completa se mantiene fuera del teléfono. |
| 11–17 s | La cámara enfoca el QR del cartel. El gesto toca el enlace amarillo. Ambas rutas llevan a la misma captura de la portada. |
| 17–22 s | Los cuatro ases se abren sobre una mesa de demostración. Se anuncia la apertura y el total de fichas. |
| 22–29 s | Se separan la bienvenida y la recarga única. El brillo sobre «Crear cuenta gratis» indica dónde empezar en el siguiente bloque. |

## Material

- [Corte de revisión](entrega/Entrada-Navidad.mp4) y [diálogo con tiempos](entrega/Entrada.srt). Los subtítulos están integrados en la imagen para televisión. Evitar mostrarlos dos veces en la reproducción.
- [Composición](index.html), [tipografía y estilos](club.css) y [tiempos, diálogos y movimientos](escenas.js). La ilustración del celular, Chrome y el visor son recreaciones didácticas. La portada es una captura real de la [página oficial](https://primerariveradalos4ases.com/), sin sesión ni registro. El QR contiene esa URL con HTTPS y barra final. La mesa de ejemplo, los ases, el logo, los sonidos de interfaz y las tipografías proceden de los recursos del club.
- [Partitura y mezcla](scripts/diciembre.py). Instrumental original en do mayor a 100 pulsos por minuto. Cada compás dura 2,4 segundos. Guitarras, bajo, acordeón y percusión con FluidSynth y TimGM6mb. Cascabeles sintetizados. Música, efectos y mezcla en archivos WAV independientes en assets. La pista opcional dialogo.wav debe ser PCM de 16 bits a 48 kHz, con silencios y 29 segundos exactos. El montaje de revisión lleva diálogos escritos, sin sintetizar voces.
- [Captura de portada](scripts/portada.mjs) es una referencia para renovar la captura con autorización. La reproducción y la exportación funcionan sin conexión.

## Reproducir la edición desde esta carpeta

El entorno local ya dispone de Python con NumPy, SciPy y Pillow, FluidSynth, libzbar, Chromium, Playwright y los binarios de FFmpeg del proyecto. No hace falta descargar nada. El render no sustituye un MP4 existente.

```sh
python3 scripts/diciembre.py
pnpm --config.verify-deps-before-run=false exec node scripts/render.mjs
pnpm --config.verify-deps-before-run=false exec node scripts/render.mjs --mp4 entrega/Entrada-v02.mp4
python3 scripts/validar.py entrega/Entrada-v02.mp4
```

La primera ejecución de render genera doce muestras y los subtítulos. La segunda recorre la composición de HyperFrames con Playwright, busca cada fotograma en la línea de tiempo de GSAP y lo envía a FFmpeg. El control rechaza desbordamientos de los rótulos, errores de página, duración incorrecta y QR ilegible.

## Continuidad y futuro bucle para televisión

Conservar la posición final del teléfono y el brillo del botón. El primer gesto del siguiente bloque tocará «Crear cuenta gratis». Al unir bloques, extender la música desde el compás 12 y retirar la caída de volumen de la maqueta.

Al terminar el tutorial, preparar un archivo aparte con el lanzamiento seguido del anterior. Revisar los textos de apertura y el QR del anuncio previo, que apunta a /jugar. Ajustar en una copia cualquier invitación desactualizada. Unificar imagen a 1080p30, igualar volumen y dejar el código quieto durante el cambio de música. Cerrar el segundo anuncio con el sonido de una silla para volver a la pregunta inicial. Conservar los dos originales y revisar dos vueltas completas antes de publicar en YouTube.

## Corte con Juan y Lina

[MP4 de 29 segundos con voces](entrega/Entrada-Navidad-Juan-Lina.mp4). Juan interpreta a Toño y Lina a Luna. Se eligió la primera toma de cada voz tras escuchar ambas versiones. ElevenLabs reportó 358 créditos por las cuatro tomas en conjunto.

El [montaje de diálogo](scripts/locucion.py) usa las tomas locales de la carpeta voces, guarda allí las pistas Dialogo-29s.wav y Mezcla-29s.wav y conserva intacto el video instrumental. La música baja durante cada frase. Las voces conservan su velocidad y tono. Para una revisión posterior, elegir un nombre de salida nuevo en el script y ejecutar `python3 scripts/locucion.py`. Este paso trabaja sin conexión y no consume créditos.
