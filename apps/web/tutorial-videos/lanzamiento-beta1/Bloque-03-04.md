# Dos abonos de 16 millones · 01:06–01:43

[Ver el bloque de bienvenida y recarga](entrega/Abonos-Navidad-Juan-Lina.mp4) · [Ver desde la entrada](entrega/Entrada-Registro-y-Abonos.mp4)

[Subtítulos del bloque](entrega/Abonos.srt) · [Subtítulos del montaje continuo](entrega/Entrada-Registro-y-Abonos.srt)

| Tiempo del montaje | Escena |
| --- | --- |
| 01:06–01:12 | Luna comprueba en Inicio que recibió 16.000.000 de fichas al completar el registro. El contador y las fichas verdes representan ese saldo. |
| 01:12–01:18 | Toño explica los 30 días previstos de prueba. El texto aclara que no hay depósitos, retiros ni premios en dinero real. |
| 01:18–01:22 | Toño muestra cómo salir de una mesa sin mano activa. Abre el menú, elige «Abandonar partida» y confirma con «Sí, salir». |
| 01:22–01:28 | Luna toca «Billetera» y «Recargar fichas demo». La pantalla muestra las 16.000.000 de fichas disponibles y la opción «Guardar para después». |
| 01:28–01:33 | Al tocar «Confirmar recarga» se acredita el segundo abono. Se lee el recibo y se explica que es gratuito una sola vez durante toda la beta. |
| 01:33–01:37 | La pila roja se suma a la verde. Luna tiene 32.000.000 de fichas de prueba porque todavía no ha jugado ni ha enviado fichas. |
| 01:37–01:43 | Billetera muestra «Enviar fichas». Cada jugador puede enviar hasta 50.000 fichas una vez en toda la beta. La demostración se detiene antes de efectuar un envío. |

## Fuentes

[Composición](abonos/index.html) · [Tiempos y movimientos](abonos/animar.js) · [Estilo](abonos/estilo.css) · [Escenas del jugador](abonos/app.jsx) · [Captura](abonos/capturar.mjs) · [Mezcla](abonos/sonido.py) · [Montaje continuo](abonos/unir.py)

Las capturas provienen de los componentes del jugador de beta1-demo en daf4afce. El navegador solo recibe respuestas locales. La bienvenida y el recibo DEMO-002 son ejemplos en memoria. La salida de mesa pertenece a Toño. Los movimientos de Luna se mantienen separados. El sonido de cada abono se distingue por el ritmo de fichas y las notas de campana.

El diálogo usa la primera toma de Juan y la primera de Lina. Las cuatro tomas de ElevenLabs sumaron 458 créditos. Se conservan en abonos/voces junto con las marcas de tiempo. Las pistas de música, diálogo, efectos y mezcla están en abonos. El montaje continuo conserva los fotogramas de las versiones anteriores y reúne las tres mezclas sin comprimir antes de codificar el audio.

## Reproducir en local

Desde lanzamiento-beta1, con las tomas locales, las fuentes de los dos bloques anteriores y los nombres de salida disponibles. Estos pasos no solicitan créditos ni se conectan al sistema de juego.

```sh
pnpm --config.verify-deps-before-run=false exec node abonos/capturar.mjs
python3 abonos/sonido.py
pnpm --config.verify-deps-before-run=false exec node abonos/render.mjs
pnpm --config.verify-deps-before-run=false exec node abonos/render.mjs --mp4
python3 abonos/unir.py
```

Para el bloque de amigos, conservar la billetera de Luna con 32.000.000 de fichas y una recarga utilizada. Alejar la vista para señalar «Amigos» en la barra inferior.
