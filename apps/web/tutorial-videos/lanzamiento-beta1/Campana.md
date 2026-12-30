# Primera Riverada Los 4 Ases · Lanzamiento de la Beta 1

«La Primera de siempre. Ahora en su celular».

## Material local

El repositorio conserva el guion, la propuesta HTML, las composiciones, los subtítulos y las portadas. Las capturas, las tomas de voz, los másteres, los paquetes y los enlaces de distribución permanecen en la copia local de producción. En una copia nueva, ejecute `cp -n ../../node_modules/gsap/dist/gsap.min.js assets/` para usar la versión local de GSAP en los HTML. Para validar un montaje existente desde esta carpeta, ejecute `python3 campana/verificar.py` con los MP4 en `entrega/`.

## Piezas finales

En entrega se conservan los másteres MP4 a 30 fps, con sonido estéreo y subtítulos visibles. En Drive hay copias más ligeras del tutorial y la versión continua a la misma resolución. Las tres piezas verticales están en su calidad de exportación.

| Archivo | Uso | Duración |
| --- | --- | --- |
| Lanzamiento-Beta-1 | Tutorial para YouTube y TV, horizontal 1920 × 1080 | 4 min |
| Vertical | Recorrido para redes y WhatsApp, 1080 × 1920 | 1 min 54 s |
| Anuncio | Redes, 1080 × 1920 | 30 s |
| Teaser | Estados e historias, 1080 × 1920 | 15 s |
| TV-Los-4-Ases | Tutorial y anuncio anterior con QR de portada, 1920 × 1080 | 6 min |

Para el televisor, reproduzca TV-Los-4-Ases con la repetición de un archivo activada. El MP4 reúne los dos videos. El reproductor controla la repetición. El original anterior se conserva aparte.

El paquete de subtítulos incluye SRT y WebVTT. Si se activa una pista externa en un reproductor que ya muestra el texto incrustado se verá el diálogo dos veces. La miniatura horizontal del tutorial sirve también para TV.

## Capítulos del tutorial para YouTube

- 00:00 Cómo entrar desde el navegador o con el QR
- 00:29 Registro, SMS y clave de seis dígitos
- 01:06 Fichas de bienvenida y recarga gratuita
- 01:43 Amigos, solicitudes e invitaciones
- 02:03 Elegir mesa, entrada mínima y pique
- 02:21 Giro del celular, sala de espera y reparto
- 02:51 Descarte y cambio de carta
- 03:01 Declaración de Primera y resultado
- 03:09 Instalar en Android y iPhone
- 03:25 Contar un problema por escrito o con audio
- 03:45 La Primera de siempre. Ahora en su celular

## Edición

Juan interpreta a Toño y Lina a Luna. Los textos definitivos están en los subtítulos y en campana/subtitulos.json. Las tomas y tiempos de palabra están en las carpetas voces. La música navideña se genera localmente con scripts/diciembre.py. Se conservan la pista de diciembre, los efectos y las tomas originales. Las mezclas intermedias se pueden regenerar sin consultar ElevenLabs.

La apertura usa index.html, club.css y escenas.js. Los siguientes bloques están en registro, abonos y amigos. La parte desde el minuto 2 y 3 segundos se llama Final en el código. Los archivos campana/lienzo.js y campana/redes.js componen el horizontal y los cortes verticales. Los textos de instalación y el permiso del micrófono son recreaciones didácticas y pueden cambiar según dispositivo. Las pantallas de la beta emplean componentes locales y estados ficticios. La invitación abre el camino a las mesas, los dos jugadores acuerdan el nombre. La mano de Luna es un ejemplo simulado, con cartas verificadas por el evaluador del juego. No requiere sesiones reales, SMS, micrófonos ni datos de jugadores.

## Reproducir el montaje en una copia de trabajo

Use el entorno del repositorio con Node 24, pnpm 11, Chromium, Playwright, Python, NumPy, SciPy, Pillow, libzbar y los binarios FFmpeg del proyecto. Ejecute los comandos desde lanzamiento-beta1. Mantenga las salidas anteriores aparte. El paquete editable presupone el repositorio para las dependencias y el anuncio histórico para el bucle. Las capturas ya están incluidas.

1. Cree los directorios entrega y revision/campana. Conserve los primeros cuatro bloques aprobados o regenérelos con los scripts de sonido y render de cada bloque. Para Amigos use python3 amigos/sonido.py y pnpm exec node amigos/render.mjs --mp4.
2. Ejecute python3 campana/audio.py para las mezclas y los tiempos de los cuatro cortes.
3. Para cada nombre Final, Vertical, Anuncio y Teaser ejecute pnpm exec node campana/render.mjs NOMBRE --mp4 y repita con --portada. Para revisar fotogramas, cambie la opción por segundos separados por espacios.
4. Ejecute python3 campana/unir.py y bash campana/bucle.sh. El bucle lee la copia histórica desde ../promo-beta1/entrega/Locucion final/Beta-TV-QR.mp4 y solo modifica una copia temporal.
5. Ejecute python3 campana/textos.py y python3 campana/verificar.py. Para copias ligeras use bash campana/copias.sh Lanzamiento-Beta-1 3020 y bash campana/copias.sh TV-Los-4-Ases 1960.

El QR codifica https://primerariveradalos4ases.com/ directamente. El control de lectura se hace sin abrir la página.
