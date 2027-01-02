# Producción audiovisual de Beta 1

El anuncio del club Los 4 Ases tiene 12 escenas de dos minutos en total. El guion y los tiempos están en [STORYBOARD.md](STORYBOARD.md). [PUBLICACION.md](PUBLICACION.md) reúne los textos para el estreno.

## Revisar el corte local

Abra `entrega/Revisar.html` con la carpeta completa. El reproductor permite cambiar de formato conservando la posición, comparar las voces guía con la pista principal y saltar directamente a una escena. Para trasladar el video al televisor basta con el MP4 horizontal. La repetición se configura en el reproductor del aparato.

Los archivos sin sufijo contienen música y efectos, o las voces finales cuando se han proporcionado. Las versiones `-ensayo.mp4` permiten juzgar el ritmo con dos voces sintéticas locales en español latino. Estas voces de referencia no reproducen el acento huilense.

## QR permanente del televisor

En `beta1-demo` el QR anterior de `/jugar` redirige a la portada al publicar esta corrección. Para materiales nuevos, usar directamente [la portada del club](https://primerariveradalos4ases.com/). Antes de exhibir el anuncio, escanearlo desde un teléfono sin sesión y comprobar que muestra las opciones de acceso o el aviso de campaña correspondiente.

Para regenerar el anuncio del televisor use `bash scripts/producir.sh https://primerariveradalos4ases.com/jugar`. La franja muestra el QR durante los 120 segundos. El cierre reutiliza la toma `35-redes`. El generador admite únicamente esa URL exacta dentro del dominio estable. Sin argumento produce el corte informativo anterior.

### Configuración histórica de la web estable

Estas variables pertenecen a la web estable. La edición `beta1-demo` resuelve la entrada en su propio [proxy](../../src/proxy.ts) y usa el calendario de la campaña.

- Sin configuración o con `MESA_QR_DESTINO=espera`, la página abre el correo del visitante con una solicitud preparada. La persona debe enviarla. No se crea una cuenta ni se guarda una lista de espera.
- Al confirmar que el registro está abierto, usar `MESA_QR_DESTINO=beta` y el origen HTTPS confirmado de la beta en `MESA_BETA_WEB_ORIGIN`. Se admite el subdominio beta del club, con o sin sufijo numérico. Se redirige a `/register/player`. Un origen inválido conserva la página de espera.
- Con `MESA_QR_DESTINO=oficial` se vuelve a la portada del club. Las redirecciones son temporales. Para volver a la invitación, retirar la variable de destino.

Antes de exhibir el video, verificar la dirección pública con datos móviles y confirmar que el club recibe el correo de solicitudes.

## Regenerar sin servicios remotos

Desde este directorio, con Node 24, pnpm 11 y los recursos ya disponibles en el equipo, ejecutar `bash scripts/producir.sh`. Para integrar un destino confirmado, pasar como único argumento la URL pública de la beta. El script exige el HyperFrames 0.8.41 ya almacenado en la caché de pnpm. Usa las dependencias locales de la web, los binarios FFmpeg y FFprobe de los tutoriales, Chromium de Playwright, Python 3, NumPy, SciPy, Pillow, qrcode, libzbar y libespeak-ng. No instala nada.

- `capturar.mjs` empaqueta los componentes del jugador con datos sintéticos y sustituye las acciones del servidor. Playwright controla la interfaz en memoria. El único servidor escucha en la interfaz de bucle local y sirve el procesador de audio de la beta. El micrófono está simulado. No se genera ninguna cuenta ni se envían notas reales.
- `preparar.mjs` genera ambos proyectos HyperFrames, las pistas WebVTT y la guía de locución desde un mismo guion. Reutiliza el primer fotograma del tutorial de registro, sin códigos ni datos de sesión. La acción se representa por pasos y acercamientos a capturas fijas.
- `musica.py` reutiliza los instrumentos y efectos del compositor local de la promoción anterior. `sonido.py` ajusta los archivos de voz al tiempo de cada frase. El anuncio nunca depende de servicios de voz en reproducción.
- `revisar.mjs` comprueba los márgenes y las superposiciones del encuadre en las dos orientaciones. `exportar.mjs` comprueba la duración, los 3.600 fotogramas por versión, las pistas, las 37 intervenciones y el QR en catorce posiciones del video.

Los materiales generados y las locuciones se conservan en carpetas locales ignoradas por Git. No se modifica la interfaz de la aplicación.

## Sustituir las voces

Guardar una toma por intervención en `voces/`, con el identificador del guion y extensión `.wav`, `.mp3` o `.m4a`. La línea 35 tiene dos variantes. Usar `35-redes` y `35-tv` cuando se confirme el QR de registro. La revisión informativa emplea `35-local`. Conservar una voz consistente para Toño y otra para Luna, incluyendo la nota del segundo 93.

Si solo cambia la voz y ya están los dos montajes en `revision/`, ejecutar `python3 scripts/sonido.py` seguido de `pnpm exec node scripts/exportar.mjs --ensayo`. Al cambiar la dirección de la campaña se deben regenerar los montajes porque el QR y los subtítulos quedan integrados en la imagen.

## Antes del estreno

- Confirmar apertura, enlace oficial, condiciones y funcionamiento de los reportes en celulares físicos. Mantener los 30 días como previsión de la campaña completa.
- Usar los audios colombianos definitivos. Revisar el ejemplo, el volumen y la inteligibilidad a distancia.
- Comprobar con un iPhone y un Android que el QR abra la beta desde varios puntos del local. No publicar la variante informativa como enlace de acceso.
- Reproducir tres ciclos en el televisor real desde la memoria y comprobar por separado la repetición en YouTube. Revisar el borde de la imagen y cualquier pausa añadida por el reproductor.
- Compartir la versión vertical con su enlace en el mensaje y el horizontal con su miniatura. La producción local no sube ni publica ningún archivo.

La hoja de cuatro escenas necesita ImageMagick. `python3 scripts/auditar.py` compara cada exportación con 24 fotogramas de referencia, recorre las imágenes en busca de cortes a negro y mide la mezcla en LUFS. `pnpm exec node scripts/probar-reproductor.mjs --bucle` comprueba tres ciclos en Chromium local a doble velocidad y en silencio. Esta última prueba no verifica el modelo de televisor ni YouTube.

La carpeta incluye además dos copias ligeras para mensajería de 720 × 1280. Se regeneran con `pnpm exec node scripts/ligero.mjs` después de sustituir las locuciones.
