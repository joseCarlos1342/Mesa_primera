# Tutoriales de la landing

Los videos de `apps/web/public/tutorials/` se graban sobre la app real con Playwright y se montan con HyperFrames (0.8.41). Cada video es solo la pantalla grabada, en su proporción real (780×1688 vertical o 1688×780 en la mesa), sin voz, sin marco y sin texto en la imagen. La landing (`TutorialVideoPlayer`) dibuja el marco del celular y muestra los subtítulos del `.vtt` debajo, en dos líneas. Un tutorial que cambia de orientación (primera partida) tiene un video por tramo: `<key>-1.mp4`, `<key>-2.mp4`.

## Regenerar

Requisitos: `./dev.sh` en marcha (web :3000, motor :2567) y `.env.recording` en esta carpeta (ignorado por git):

```
REC_BASE_URL=http://127.0.0.1:3000
REC_OTP=<código de prueba>
REC_ACCOUNTS=<celular10>:<pin>,<celular10>:<pin>,...
REC_PIN_FALLBACK=<pin alternativo>
```

La primera cuenta es la del anfitrión. La partida necesita otras 2 con al menos $50.000 de saldo.

```bash
node scripts/record.mjs                  # graba en recordings/<flujo>/raw.webm + marks.json
node scripts/build.mjs                   # projects/<key>-<n>/index.html, captions/<key>-<n>.vtt y captions/<key>.json
(cd projects/login-1 && pnpm dlx hyperframes@0.8.41 check)
(cd projects/login-1 && node ../../scripts/render.mjs --quality delivery --output ../../renders/login-1.mp4)
# first-game-2 dura ~90 s: añadir --low-memory-mode si falta disco
```

Para publicar, copia cada MP4 (recomprimido con CRF 23 y `+faststart`) y su `.vtt` a `public/tutorials/`, más un póster `<key>-poster.jpg`, y actualiza `stepCount` y los tramos en `src/components/landing/tutorialCatalog.ts`. El test del catálogo comprueba que los pasos coinciden con los subtítulos y que existen los archivos.

## Qué es real y qué no

- Todo lo que se ve es la interfaz real en un viewport móvil (390×844 vertical, 844×390 en la mesa).
- La primera partida es una mano real entre 3 cuentas de prueba: el anfitrión y 2 acompañantes que juegan con `scripts/lib/pilot.mjs`. Los tramos de espera se aceleran y llevan la etiqueta «Acelerado ×N».
- Registro, depósito, retiro y transferencia **no se envían**: el último toque es solo visual (`ghostTap`), así no se crean cuentas, solicitudes ni movimientos. Del registro se muestra la pantalla real de código SMS sin enviar el SMS.
- Turnstile usa la clave pública de prueba de Cloudflare, que es invisible y siempre aprueba. Así no aparece el aviso de «sin clave» del entorno local.
- La transferencia está grabada pero oculta en la landing (`hidden: true`) mientras siga desactivada.
