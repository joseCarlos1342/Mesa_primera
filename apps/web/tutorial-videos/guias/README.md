# Guías de Primera Riverada Los 4 Ases

La serie sigue los ocho recorridos visibles de la página principal del club en `main` (f59b1077). Las pantallas corresponden a ejemplos locales con personajes y datos ficticios. No se hacen cobros, envíos de mensajes ni llamadas a servicios reales.

## Material

- En Drive, los MP4 numerados son copias verticales independientes con voz y texto. La partida se entrega unida. Las ilustraciones de los menús de Chrome y Safari pueden variar por versión del celular.
- En la web, los archivos de `public/noprecache/guias` tienen voz y subtítulos WebVTT separados. La partida usa dos tramos para conservar la orientación de la mesa. El catálogo real es `src/components/landing/tutorialCatalog.ts`. Las tarjetas cargan miniaturas. El video se monta al abrir la guía y espera una acción del usuario.
- El paquete editable incluye las tomas WAV utilizadas de Juan y Lina, las capturas seleccionadas, los recursos de marca y los archivos de montaje. Las tomas originales sin editar se excluyen. Las voces no necesitan volver a generarse.
- El paquete de integración contiene los recursos de la web y el cambio de los componentes y pruebas en formato de parche para el commit indicado. No incluye credenciales.

## Volver a montar

Trabaja en una copia local. Extrae la carpeta `guias` del paquete editable dentro de `apps/web/tutorial-videos`. Se utilizan las dependencias locales del proyecto, Chromium en `/usr/bin/chromium`, FFmpeg y FFprobe de `tutorial-videos/node_modules`, Python 3 con NumPy y SciPy, Node 24 y pnpm 11. El directorio de trabajo de los comandos es `guias`. Se necesita una carpeta de salida nueva para no reemplazar entregas.

```sh
python3 guion.py
pnpm exec node render.mjs ver register-1
SALIDA_WEB=trabajo/web pnpm exec node render.mjs web register-1 login-1 install-1 friends-1 wallet-1 withdraw-1 first-game-1 first-game-2 game-menu-1
pnpm exec node render.mjs drive register-1 login-1 install-1 friends-1 wallet-1 withdraw-1 first-game-1 first-game-2 game-menu-1
printf "file 'first-game-1.mp4'\nfile 'first-game-2.mp4'\n" > entrega/partida.txt
../node_modules/ffmpeg-static/ffmpeg -n -f concat -safe 0 -i entrega/partida.txt -c copy -movflags +faststart entrega/first-game.mp4
python3 verificar.py trabajo/web
```

Cada elemento de `dialogos.json` define una frase, la toma correspondiente, la captura, el desplazamiento vertical y el recuadro de atención en píxeles CSS. Un título en `paso` abre un capítulo. Dejarlo vacío mantiene el capítulo anterior. El campo opcional `subtitulo` añade una indicación visual. La pausa está en segundos. El audio se monta a 48 kHz y el video a 24 cuadros por segundo.

Para modificar una frase, cambia el WAV y la locución del mismo elemento. Después de cambiar tiempos, ajusta el inicio de los pasos y las duraciones del catálogo. La prueba del catálogo comprueba que los pasos coincidan con los identificadores de los VTT.

Para renovar capturas, usa `pnpm exec node capturar.mjs` y luego `pnpm exec node detalles.mjs` en una copia. Se carga el código local desde Git y se interceptan las acciones y la navegación con Playwright. La serie conserva capturas de Amigos del mismo componente y recrea el sorteo con las cartas del club. La huella se muestra como una opción. Los ejemplos de la billetera ocultan números y utilizan un comprobante ilustrativo. Vuelve a revisar el encuadre si cambian los botones de la aplicación.

Con HyperFrames 0.8.41 disponible en el PATH, `pnpm run check` valida la composición de registro. Para revisar los demás montajes, usa el modo `ver` con sus nombres. `verificar.py` compara el guion con las duraciones y decodifica las pistas de todas las salidas.
