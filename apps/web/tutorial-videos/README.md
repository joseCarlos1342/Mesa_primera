# Tutoriales de la landing

Los 9 videos de `apps/web/public/tutorials/` se graban sobre la app real con Playwright y se montan con HyperFrames (0.8.41). No llevan voz: los subtítulos en español van dentro del video y también en un `.vtt`.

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
node scripts/build.mjs                   # clips H.264, projects/<key>/index.html y captions/<key>.vtt
(cd projects/login && pnpm dlx hyperframes@0.8.41 check)
(cd projects/login && node ../../scripts/render.mjs --quality delivery --output ../../renders/login-tutorial.mp4)
# first-game dura ~100 s: añadir --low-memory-mode si falta disco
node scripts/verify-render.mjs login renders/login-tutorial.mp4   # duración + OCR de cada subtítulo
```

Para publicar, copia el MP4 (recomprimido con CRF 23 y `+faststart`), un póster JPEG de 1280 px y el `.vtt` a `public/tutorials/`, y actualiza `stepCount` y `duration` en `src/components/landing/tutorialCatalog.ts`. El test del catálogo comprueba que el número de pasos coincide con los subtítulos.

## Qué es real y qué no

- Todo lo que se ve es la interfaz real en un viewport móvil (390×844 vertical, 844×390 en la mesa).
- La primera partida es una mano real entre 3 cuentas de prueba: el anfitrión y 2 acompañantes que juegan con `scripts/lib/pilot.mjs`. Los tramos de espera se aceleran y llevan la etiqueta «Acelerado ×N».
- Registro, depósito, retiro y transferencia **no se envían**: el último toque es solo visual (`ghostTap`), así no se crean cuentas, solicitudes ni movimientos. Del registro se muestra la pantalla real de código SMS sin enviar el SMS.
- Turnstile usa la clave pública de prueba de Cloudflare, que es invisible y siempre aprueba. Así no aparece el aviso de «sin clave» del entorno local.
- La transferencia está grabada pero oculta en la landing (`hidden: true`) mientras siga desactivada.
