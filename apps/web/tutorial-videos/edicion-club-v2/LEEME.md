# Primera Riverada Los 4 Ases · Edición del club

Kit de edición para el proyecto original. Incluye las capturas de prueba, las tomas de voz, la composición del registro, las animaciones, las cinco preguntas y los guiones de montaje. Conserva las partes sin cambios de los videos originales. Los dos proyectos base y sus archivos multimedia deben seguir disponibles en el equipo.

## Archivos de producción

El paquete editable incluye las capturas y pistas locales que se necesitan para el montaje. En Git se conservan las plantillas, los guiones, los tiempos de voz, los recursos gráficos y los scripts. Antes de montar desde una copia del repositorio, incorpore desde el paquete las carpetas `capturas/` de cada capítulo, las voces de `voces/` y `registro/voces/` y las mezclas originales de `assets/`. Conserve los másteres y los enlaces de distribución en la carpeta local de entrega.

## Preparar una copia

Extraiga la carpeta en `apps/web/tutorial-videos/` al lado de `lanzamiento-beta1/`, `promo-beta1/` y `node_modules/`. Puede ponerle otro nombre para conservar las ediciones anteriores. No fusione la extracción con una versión existente.

Esta edición usa Linux, Node 24, pnpm 11, Playwright, Chromium en `/usr/bin/chromium`, FFmpeg y FFprobe de `tutorial-videos/node_modules`, Python 3, NumPy, SciPy, Pillow y libzbar. Las comprobaciones visuales opcionales usan HyperFrames. Las voces ya están grabadas. El montaje funciona sin credenciales ni solicitudes de voz.

* Ejecute `bash producir.sh --verificar` para detectar archivos de producción faltantes antes de crear las carpetas de salida. Puede hacerlo en la copia que ya contiene el montaje.
* En una copia nueva ejecute `bash producir.sh prueba` para revisar el audio, los subtítulos y los fotogramas de muestra. Los encontrará en `edicion/`, `entrega/` y `revision/`.
* En otra copia nueva ejecute `bash producir.sh` para preparar los siete MP4 y validar fotogramas, pistas, duración, subtítulos y destino de los QR. El proceso se detiene si detecta una edición o entrega previa.
* Para revisar las dos composiciones HTML con HyperFrames local, ejecute `pnpm run check` y `pnpm run check:registro` después de preparar la copia.

## Dónde editar

- El diálogo nuevo y los tiempos de ElevenLabs están en `voces/`. Juan interpreta a Toño y Lina a Luna. Las tomas anteriores en `registro/voces/` son material en bruto. `registro/sonido.py` selecciona solo las frases vigentes.
- El registro horizontal va de 00:29 a 01:06. Ajuste `registro/animar.js` y `registro/estilo.css`. Las plantillas se ensamblan con `python3 preparar.py`. El montaje conserva los 29 segundos iniciales de la película original.
- `campana/cuatro.js` y `campana/redes.js` contienen las versiones verticales de 4:00 y 1:54. `anuncio.mjs` actualiza los dos anuncios originales entre los segundos 6 y 16. WhatsApp deriva del anuncio vertical.
- `campana/preguntas.js` controla los últimos 75 segundos de la versión del club. El QR de `assets/qr.png` permanece fijo durante las cinco preguntas y el cierre. El destino es https://primerariveradalos4ases.com/
- `mezcla.py`, `subtitulos.py` y `montar.py` preparan el audio, el reloj de los subtítulos y la unión de los capítulos. Se necesitan las pistas originales de `lanzamiento-beta1/campana/`, las entregas de ambos proyectos y el archivo intermedio `lanzamiento-beta1/revision/campana/televisor.mp4`.
- Los archivos de la carpeta Drive para TV y tutorial horizontal son copias Full HD más livianas de los másteres. Comparten tiempos y subtítulos con ellos.

## Material de demostración

Los componentes de beta1-demo se capturaron a partir de la revisión local `e45053ab` con datos inventados, servicios simulados y un retrato ficticio. Las capturas incluidas sirven para volver a producir las piezas. Si desea revisar la interfaz, use `pnpm exec node registro/capturar.mjs revision/capturas-nuevas` en el repositorio con esa revisión disponible. Compruebe los encuadres y los datos ficticios antes de cambiar las capturas.

El nuevo registro conserva el SMS y la clave. Muestra el avatar y la opción «Usar mi foto». La publicación de la foto se explica en el tutorial. Las invitaciones entre amigos pertenecen a la mesa de juego.
