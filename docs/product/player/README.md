# Guía del jugador · Beta 1

**Beta 1.** La campaña da fichas sin valor en dinero. La recarga y el envío de prueba tienen cupos independientes. Consulta el [seguimiento del piloto](../BETA1_SEGUIMIENTO.md#próximos-bloques-y-criterio-de-apertura). Consulta las [rutas disponibles](../ROUTES.md) y el [estado de la edición](../../README.md) antes de preparar instrucciones de soporte.

## 1. Registro y acceso

1. En «Crear cuenta gratis», introduce tu nombre, apodo y número de celular colombiano. Elige una imagen, confirma la mayoría de edad y acepta los términos. Si el registro funciona por invitación, introduce el código.
2. Confirma el SMS y guarda una clave de seis dígitos. Si ya verificaste el teléfono y te faltó crear la clave, retoma el acceso con el mismo número en `/login/player`.
3. Entra con celular y clave. La aplicación puede pedir otro SMS para verificar un dispositivo nuevo. Para recuperar la clave, usa «Recupérala aquí». El desbloqueo local con huella o rostro es opcional y requiere un equipo compatible.

La beta usa registro telefónico. El acceso con Google está deshabilitado.

## 2. Inicio y navegación principal

La experiencia del jugador vive dentro de un layout común con cabecera, navegación inferior, soporte, notificaciones y presencia en línea. El diseño es móvil primero; en escritorio la barra inferior pasa a un riel lateral a la izquierda.

### Cabecera

- Avatar y alias del jugador: llevan al `Perfil`.
- Botón `Soporte`: abre el chat de soporte (muestra un punto dorado si hay mensaje nuevo).
- Botón `Notificaciones`: abre la lista de avisos con el número sin leer.
- Botón para activar notificaciones push, solo mientras el permiso del navegador no se ha decidido.

Al abrir la campana, espera a que termine la carga. Si falla, pulsa `Reintentar`. Los avisos recibidos mientras tanto siguen en la lista. Cerrar la campana conserva los avisos sin leer.

`Marcar todas como leídas` actualiza los avisos que confirma el servidor. Los que llegan después siguen sin leer. `Borrar` retira el aviso cuando se confirma la eliminación. Si falla, el aviso sigue disponible para volver a intentarlo. `Abrir` lleva al destino aunque falle el borrado.

`Cerrar sesión` ya no está en la cabecera: vive al final del `Perfil` y pide confirmación.

### Navegación inferior

Las secciones visibles hoy son:

- `Inicio` (`/dashboard`).
- `Mesas` (`/lobby`).
- `Billetera` (`/wallet`, también marcada en recarga e historial).
- `Amigos` (`/friends`).
- `Perfil` (`/profile`, también marcada en `Estadísticas`).

La barra se oculta dentro de la mesa de juego (`/play/...`).

### Qué ve el jugador en Inicio

Inicio reúne el saldo en fichas, el acceso a las mesas y la guía de bienvenida. Puedes consultar e instalar la aplicación más adelante. El acceso a una mesa nueva depende del estado de la campaña y de la plaza disponible.

## 3. Billetera

| Operación | Regla de Beta 1 |
|---|---|
| Bienvenida | 16.000.000 de fichas de prueba una sola vez al completar el alta. |
| Recarga | Otras 16.000.000 de fichas gratis una sola vez durante la campaña. Puedes guardarla para después. |
| Envío | Un solo envío por jugador entre 1.000 y 50.000 fichas, de mil en mil. Recibir fichas conserva tu cupo de envío. |
| Apuesta | Hasta 100.000 fichas acumuladas por persona y mano, incluidos el pique, la banda y las subidas. |

### Recargar fichas

Termina la mano, sal de la mesa y abre **Billetera → Recargar fichas demo**. Elige «Confirmar recarga» o «Guardar para después». Consulta el recibo y el nuevo saldo en el historial. La recarga se confirma sin comprobante ni aprobación administrativa. Los depósitos y retiros de dinero están deshabilitados.

### Enviar fichas

Con ambos jugadores fuera de la mesa, usa «Enviar fichas» en Billetera y busca el apodo exacto. También puedes elegir al destinatario en la misma sala de espera antes de la cuenta regresiva. Los dos canales comparten el cupo. Conserva al menos 50.000 fichas o la entrada mínima de la mesa si es superior. Revisa apodo e importe antes de confirmar el envío irreversible. Si tienes dudas, consulta el recibo.

## 4. Soporte y ayuda

Con «Contar un problema» puedes enviar texto o una nota de voz de hasta dos minutos. Durante una partida puedes marcar el problema para después. Conserva la referencia para hacer seguimiento. Evita compartir códigos de verificación, claves o cartas de una mano activa.

### Llamar al admin dentro de la mesa

Para pedir asistencia inmediata abre el menú y selecciona «Llamar al admin». El panel permite al operador atender la incidencia sin mostrarle las cartas de la mano en curso.

## 5. Reglas básicas visibles en la experiencia actual

La app expone reglas en dos lugares:

- `Perfil` → `Ayuda` → `Reglas del juego` (abre `/rules`).
- El modal `Reglas del Juego` dentro de la mesa.

El contenido canónico está versionado en `apps/web/src/lib/official-rulebook.ts` y se presenta completo en `/rules`. El modal de mesa es un resumen operativo coherente con esa misma fuente.

### Fases que ve el jugador en el modal de mesa

1. `Sorteo de mano` y reparto del `Pique`.
2. `Completar` y `Apuesta de 4 cartas`.
3. `Validación de juego` cuando todos hicieron check.
4. `Descarte`, `Reemplazo de descarte` y `Carta del fondo`.
5. `Guerra`, `Cánticos` y `Declarar juego` cuando aplica.
6. `Guerra de Juego` y `Showdown`.

### Jerarquías visibles en el reglamento rápido

El modal enumera esta jerarquía de referencia:

1. `Segunda`.
2. `Chivo`.
3. `Primera`.
4. `Puntos`.

La Mano recibe `+1` solo para el desempate. Si el empate continúa, se divide el pozo. La reconexión oficial es de `60 segundos`.

## 6. Otras secciones útiles para el jugador

### Estadísticas

La sección `Estadísticas` se abre desde `Inicio` y desde `Perfil`. Tiene dos pestañas: `Mis números` (partidas, porcentaje de victorias, racha, manos especiales Segunda/Chivo/Primera con sus cartas y `Bono del mes`) y `Ranking` (categorías `Partidas`, `Rachas`, `Especiales`, con la fila del jugador marcada como `Tú`).

### Comunidad e invitaciones

Desde Inicio o Mesas, «Busco mesa» muestra tu apodo y avatar a otros jugadores. Puedes invitar a alguien desde la sala de espera. La invitación vence a los 60 segundos. Al aceptarla, el servidor comprueba si queda plaza y si el saldo permite entrar.

El chat global ofrece voz al mantener pulsado el botón para hablar. Al entrar en la mesa, el chat global se cierra y se usa el audio de la mesa. Consulta los [detalles de comunidad](../ROUTES.md#comunidad-de-jugadores).

### Amigos

La sección `Amigos` sirve para:

- Ver contactos con su estado en texto (`En línea`, `En partida`, `Desconectado`).
- Gestionar solicitudes (`Aceptar` / `Rechazar`).
- Buscar por apodo en `Jugadores` o tocar el avatar de otro jugador en la mesa para enviar o aceptar una solicitud.
- Enviar `Mensaje` (chat a pantalla completa en móvil) e `Invitar` a jugar.
- Cambiar el apodo de un amigo.
- Eliminar un amigo, con confirmación.

### Repeticiones

La sección `Repeticiones` (`/replays`) se abre desde `Mesas`. Lista las mesas jugadas con fecha, horario, rivales, número de partidas y resultado neto, filtrables por `7 días`, `30 días`, `90 días`, `Todo` o un rango de fechas (`Elegir fechas`). Cada mesa abre sus partidas (`Ganaste` / `Perdiste`, bote y resultado) y cada partida abre el reproductor.

El reproductor usa **la misma mesa que la partida en vivo** (nogal, canto, paño, pozos y mazo salen del componente compartido `TableSurface`). Tiene barra para arrastrar a cualquier momento, paso anterior y siguiente, reproducir o pausar, velocidad `0.5x` a `4x` y pantalla completa. En un teléfono en horizontal la mesa ocupa toda la pantalla con controles flotantes. Debajo aparecen `Resumen`, `Manos finales` con las cartas reales y la `Línea de tiempo`.

Las cartas privadas de los demás jugadores solo se muestran si se revelaron en la partida.

### Salón de la Fama

La sección `Leaderboard` se presenta como `Salón de la Fama` con categorías competitivas visibles para el jugador.

### Perfil

Desde Perfil se editan:

- Username.
- Nombre completo.
- Teléfono (cambiarlo exige un código SMS).
- Avatar.
- Seguridad de acceso (bloqueo con huella o rostro).

Además muestra `Tu juego` con enlace a `Estadísticas`, la sección `Ayuda` (soporte, reglas, términos y privacidad) y `Cerrar sesión` al final.

## 7. Del inicio al lobby

El acceso al lobby nace desde la pestaña `Mesas` o desde `Inicio` con el botón `Jugar ahora`, aunque el jugador también termina llegando allí después de revisar saldo o explorar mesas.

### Qué ofrece el lobby

- Estado real de la conexión con el servidor de juego: punto verde `Mesas en línea` con los contadores de mesas, mesas en juego y jugadores; dorado `Conectando con las mesas…`; rojo `Sin conexión con las mesas` con botón `Reintentar` (también reintenta solo cada 8 segundos). Sin conexión, los botones de las mesas quedan deshabilitados.
- Saldo en fichas y acceso a repeticiones. Para recargar, usa la billetera fuera de la mesa.
- `Mesas del club` y, si existen, `Otras mesas` (personalizadas o abiertas por el admin).

### Qué ve el jugador en cada mesa

Cada mesa se muestra sobre paño con:

- Nombre de la mesa y estado: `Libre`, `Con jugadores` o `Llena`.
- `Entrada`, `Pique` y `Jugadores` ocupados sobre la capacidad (por ejemplo `3/7`), con una barra de puestos.
- Un único botón: `Abrir mesa` (nadie sentado), `Entrar` (ya hay jugadores) o `Mesa llena`.

Valores de referencia confirmados para la configuración común por defecto:

- Entrada mínima común: `50.000 fichas`.
- Pique mínimo común: `5.000 fichas`.
- Capacidad máxima: `7 jugadores`.

Nota importante:

Los valores exactos pueden cambiar si la mesa fue creada con configuración personalizada. Por eso, el tutorial siempre debe enseñarle al jugador a leer la tarjeta de la mesa antes de entrar.

## 8. Requisitos para entrar a una mesa

### Saldo mínimo

Comprueba la entrada mínima en la tarjeta. Si te faltan fichas, puedes consultar en Billetera si aún conservas la recarga de la campaña. La mesa vuelve a validar el saldo al reservar el asiento.

### Jugadores mínimos para iniciar

Reglas de arranque confirmadas en el room:

- Primera partida de la sesión: mínimo `3` jugadores listos.
- Partidas siguientes: mínimo `2` jugadores listos.

### Capacidad máxima

- Una mesa admite hasta `7` jugadores.

### Si el jugador entra con la partida comenzada

Cuando alguien entra fuera de `LOBBY`, no se incorpora de inmediato a la mano en curso. Queda marcado en espera y la UI le comunica que deberá aguardar la próxima partida.

## 9. Sala de espera dentro de la mesa

Una vez dentro de la ruta de juego, el jugador entra primero a la `Sala de espera`, dibujada sobre la misma mesa (nogal y paño). En un teléfono en horizontal entra completa sin desplazarse.

### Elementos visibles en espera

- Contador de jugadores, por ejemplo `Jugadores 2/7`.
- `Pique mínimo` con la banda por jugador, `Proponer otro pique` y la votación (`Aceptar` / `Rechazar`, votos a favor y en contra).
- Lista de jugadores con avatar, saldo y estado escrito: `Listo` o `No listo`, más `Puesto libre` hasta completar el mínimo.
- Botón `Estoy listo` (o `Ya no estoy listo` si ya se marcó).
- Mensajes de estado: `Falta 1 jugador para empezar…`, `Listos X de Y…` y la cuenta regresiva `La partida empieza en N`.
- Aviso si el saldo es insuficiente para jugar.

### Permisos y orientación

La experiencia de mesa añade dos condiciones importantes:

- En móvil, la UI pide usar orientación horizontal para jugar (`Gira tu teléfono`).
- Al entrar a la mesa aparece la puerta `Antes de sentarte a la mesa`, que es bloqueante: el jugador no entra hasta cumplir los requisitos (ver abajo).
- Si el navegador pausa el audio, aparece `Activa el sonido de la mesa`.

### Requisitos técnicos de la puerta de entrada

La mesa comprueba la conexión segura, la compatibilidad del navegador, WebSocket y el almacenamiento. Si algo impide entrar, abre el enlace en el navegador del sistema y revisa el aviso. Puedes volver a la lista de mesas.

La instalación, el chat de voz, el micrófono, el audio y los avisos de turno son opcionales. Puedes jugar con los permisos denegados. En iPhone o iPad, instalar la aplicación permite recibir avisos compatibles. La comprobación de recursos del equipo es orientativa.

## 10. Acciones disponibles durante la partida

El encabezado de mesa concentra las acciones rápidas del jugador.

### Menú de mesa

En «Opciones de la mesa» puedes ajustar el volumen de otros jugadores, consultar las reglas, llamar al administrador, contar un problema y salir. La opción de enviar fichas requiere que ambos estén en la misma sala de espera antes de la cuenta atrás. Si deniegas el micrófono, puedes seguir jugando.

### Abandonar la partida

La salida de mesa pide confirmación (`¿Abandonar la mesa?` → `Sí, salir`) y advierte que lo ya apostado se queda en la mesa. Al salir, el jugador vuelve a `Mesas`.

### Confirmaciones y avisos

Todas las confirmaciones del jugador (cerrar sesión, abandonar la mesa, eliminar amigo, cerrar mesa en el lobby) usan la misma hoja de la app: sube desde abajo en móvil y aparece centrada en pantallas grandes, con `Cancelar` y la acción en rojo. La app ya no usa ventanas nativas del navegador (`alert` / `confirm`) en la zona del jugador. Si otra persona inicia sesión con la misma cuenta, la mesa se cierra y el login muestra el aviso de sesión iniciada en otro dispositivo.

## 11. Reconexión y continuidad

Si pierdes la red, dispones de **60 segundos** de gracia para recuperar el asiento. Una caída del servidor requiere un procedimiento de [revisión independiente](../../game/GAME_SCENARIOS.md#índice-de-escenarios).

Si el jugador pierde conexión:

- La app intenta preservar la sesión de la mesa.
- Puede regresar usando el mismo enlace o la misma sesión.
- Si no vuelve a tiempo, la sala aplica el flujo de expiración correspondiente y termina la reserva del asiento.

## 12. Tutoriales

La portada incluye nueve guías narradas. Cubren registro, inicio de sesión, instalación, amigos, recarga, envío de fichas, primera partida, opciones de la mesa y reportes. Consulta el [catálogo de la beta](../../../apps/web/src/components/landing/tutorialCatalog.ts).

## Regla de mantenimiento de esta guía

Actualizar este documento cada vez que cambien:

- Los requisitos de entrada a mesa.
- Los montos mínimos o máximos visibles al jugador.
- La navegación inferior.
- Los flujos de soporte.
- Las acciones disponibles dentro de la mesa.
