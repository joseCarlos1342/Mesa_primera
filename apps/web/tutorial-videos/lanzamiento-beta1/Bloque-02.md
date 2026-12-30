# Crear la cuenta · 00:29–01:06

[Registro de 37 segundos](entrega/Registro-Navidad-Juan-Lina.mp4) · [Entrada y registro de 66 segundos](entrega/Entrada-y-Registro-Navidad.mp4) · [Subtítulos del registro](entrega/Registro.srt) · [Subtítulos continuos](entrega/Entrada-y-Registro-Navidad.srt)

| En el montaje | Acción |
| --- | --- |
| 00:29–00:33 | El mismo celular abre «Crear cuenta gratis». |
| 00:33–00:40 | Luna Ríos escribe su nombre, apodo y celular. El número queda enmascarado. |
| 00:40–00:46 | Escoge Copa Real. Toño explica qué hacer si no recibió una invitación. |
| 00:46–00:52 | Mayoría de edad, términos de la beta y verificación de seguridad. |
| 00:52–00:55 | Luna toca «Reclamar mi lugar». |
| 00:55–01:00 | Mensaje de ejemplo, seis casillas protegidas y «Confirmar código». |
| 01:00–01:06 | Clave personal, repetición, «Guardar mi clave» y entrada automática a Inicio. |

## Material de edición

- La [composición](registro/index.html) comparte las luces, el paño, el celular y las fuentes del bloque de entrada. El [guion de animación](registro/animar.js) controla los toques, el desplazamiento, el progreso y la lupa. La pantalla y la lupa muestran el mismo estado.
- [Captura con Playwright](registro/capturar.mjs) sobre los componentes de beta1-demo en daf4afce. El capturador monta las pantallas del jugador en memoria, sin datos reales. Sustituye acciones, verificación de seguridad y saldo por ejemplos locales. El campo de invitación es opcional en esa versión con registro abierto. Si cambia la modalidad de inscripción, revisar esa frase antes de publicar.
- [Mezcla](registro/sonido.py) de Juan como Toño y Lina como Luna. Se escogieron Juan 2 y Lina 1. Las cuatro tomas generadas sumaron 414 créditos de ElevenLabs. Pistas locales en registro/voces, con música, diálogo, efectos y mezcla por separado en registro. El montaje conserva la velocidad de las voces y la instrumentación de diciembre.
- [Unión](registro/unir.py) del video sin recodificar la imagen. El sonido se une a partir de las dos mezclas originales sin compresión. Las copias de revisión incorporan subtítulos en la imagen.
- Para continuar, partir de la captura de Inicio en registro/capturas/inicio.png con 16.000.000 de fichas de prueba. La siguiente frase es de Luna.

## Reproducción local

Desde lanzamiento-beta1, con las tomas locales disponibles y nombres de exportación libres, el proceso no requiere nuevos créditos. El paso de captura solo hace falta para reconstruir las imágenes.

```sh
pnpm --config.verify-deps-before-run=false exec node registro/capturar.mjs
python3 registro/sonido.py
pnpm --config.verify-deps-before-run=false exec node registro/render.mjs
pnpm --config.verify-deps-before-run=false exec node registro/render.mjs --mp4
python3 registro/unir.py
```
