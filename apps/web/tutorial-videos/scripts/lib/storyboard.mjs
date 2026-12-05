// Guion de cada tutorial: tomas de las grabaciones reales (rec, desde, hasta, velocidad)
// con el subtítulo en español que se muestra en pantalla y en el VTT.
// Una toma sin `cap` continúa el paso anterior.

export const TUTORIALS = {
  install: {
    title: 'Cómo instalar la app',
    shots: [
      { rec: 'install', from: 2.6, to: 5.3, device: 'Android · Chrome', cap: 'Abre Mesa Primera en el navegador de tu celular' },
      { rec: 'install', from: 5.3, to: 7.9, cap: 'Aparece el aviso «Instalar 4 Ases»' },
      { rec: 'install', from: 7.9, to: 9.6, cap: 'Toca «Instalar app» y acepta la ventana del navegador' },
      { rec: 'install-ios', from: 4.92, to: 7.12, device: 'iPhone · Safari', cap: 'En iPhone, el aviso muestra «Ver instrucciones»' },
      { rec: 'install-ios', from: 7.12, to: 12.92, cap: 'Toca Compartir, luego «Añadir a pantalla de inicio» y «Agregar»' },
      { rec: 'install-ios', from: 12.92, to: 14.32, cap: 'Listo: abre la app desde su ícono' },
    ],
  },
  register: {
    title: 'Cómo registrarte',
    shots: [
      { rec: 'register', from: 9.0, to: 11.1, cap: 'Escribe tu nombre real' },
      { rec: 'register', from: 11.1, to: 12.8, cap: 'Elige tu apodo: así te verán en la mesa' },
      { rec: 'register', from: 12.8, to: 14.6, cap: 'Escribe tu celular: 10 dígitos, empieza por 3' },
      { rec: 'register', from: 14.6, to: 17.9, cap: 'Escoge tu identidad para la mesa' },
      { rec: 'register', from: 17.9, to: 22.85, cap: 'La verificación de seguridad es automática. Toca «Reclamar mi lugar»' },
      { rec: 'register', from: 22.85, to: 25.8, cap: 'Escribe el código del SMS. Después creas tu clave de 6 dígitos' },
    ],
  },
  login: {
    title: 'Cómo iniciar sesión',
    shots: [
      { rec: 'login', from: 9.0, to: 11.9, cap: 'Escribe tu número de celular' },
      { rec: 'login', from: 11.9, to: 14.8, cap: 'Escribe tu clave de 6 dígitos' },
      { rec: 'login', from: 14.8, to: 17.2, cap: 'Toca «Entrar a jugar»' },
      { rec: 'login', from: 17.2, to: 22.6, cap: '¿Celular nuevo? Confírmalo con el código que llega por SMS' },
      { rec: 'login', from: 22.6, to: 26.6, cap: 'Listo: llegas a tu inicio con tu saldo' },
    ],
  },
  wallet: {
    title: 'Cómo cargar saldo',
    shots: [
      { rec: 'wallet', from: 3.6, to: 7.0, cap: 'En Inicio toca «Cargar saldo»' },
      { rec: 'wallet', from: 7.0, to: 10.0, cap: 'Envía el dinero por Nequi al número que aparece' },
      { rec: 'wallet', from: 10.0, to: 12.0, cap: 'Escribe el monto que enviaste' },
      { rec: 'wallet', from: 12.0, to: 14.4, cap: 'Sube la captura del comprobante' },
      { rec: 'wallet', from: 14.4, to: 17.6, cap: 'Toca «Confirmar depósito». El saldo llega cuando revisamos el pago' },
    ],
  },
  withdraw: {
    title: 'Cómo retirar saldo',
    shots: [
      { rec: 'withdraw', from: 3.1, to: 6.0, cap: 'En Billetera toca «Retirar»' },
      { rec: 'withdraw', from: 6.0, to: 7.4, cap: 'Escribe el monto: mínimo $10.000' },
      { rec: 'withdraw', from: 7.4, to: 10.3, cap: 'Escribe la cuenta: entidad, número y titular' },
      { rec: 'withdraw', from: 10.3, to: 12.8, cap: 'Toca «Confirmar retiro»' },
      { rec: 'withdraw', from: 12.8, to: 15.9, cap: 'Llega en 1 a 12 horas hábiles, a una cuenta a tu nombre' },
    ],
  },
  transfer: {
    title: 'Cómo transferir saldo',
    shots: [
      { rec: 'transfer', from: 4.1, to: 6.7, cap: 'En Billetera toca «Transferir»' },
      { rec: 'transfer', from: 6.7, to: 10.0, cap: 'Escribe el celular del jugador y toca «Buscar jugador»' },
      { rec: 'transfer', from: 10.0, to: 13.2, cap: 'Verifica que sea la persona correcta' },
      { rec: 'transfer', from: 13.2, to: 15.5, cap: 'Escribe el monto: mínimo $1.000' },
      { rec: 'transfer', from: 15.5, to: 19.9, cap: 'Revisa y confirma. Una transferencia no se puede deshacer' },
    ],
  },
  'first-game': {
    title: 'Cómo jugar tu primera partida',
    shots: [
      { rec: 'game-lobby', from: 2.8, to: 7.2, cap: 'En Inicio toca «Jugar ahora»' },
      { rec: 'game-lobby', from: 7.2, to: 8.6, cap: 'Elige una mesa: entrada $50.000 y pique $5.000' },
      { rec: 'game-lobby', from: 8.6, to: 12.1, cap: 'Toca «Entrar» para sentarte' },
      { rec: 'game-lobby', from: 12.1, to: 15.4, cap: 'Gira el teléfono: la mesa se juega en horizontal' },
      { rec: 'game', from: 4.8, to: 7.8, cap: 'Sala de espera: la partida empieza con 3 jugadores' },
      { rec: 'game', from: 30.6, to: 34.5, cap: 'Toca «Estoy listo»' },
      { rec: 'game', from: 34.5, to: 54, rate: 4, cap: 'Cuando todos están listos, empieza la cuenta' },
      { rec: 'game', from: 54, to: 84, rate: 4, cap: 'Se sortea La Mano y se barajan las cartas' },
      { rec: 'game', from: 84, to: 97, rate: 2, cap: 'Se reparte el pique' },
      { rec: 'game', from: 97, to: 102.5, cap: '¡A picar! Elige tus fichas y toca «IR!»' },
      { rec: 'game', from: 102.5, to: 118.5, rate: 3, cap: 'Se completan las manos' },
      { rec: 'game', from: 118.5, to: 124, cap: 'Apuesta con 4 cartas: igualas, subes o pasas' },
      { rec: 'game', from: 124, to: 128, cap: 'La bajada: toca las cartas que botas y luego «Botar»' },
      { rec: 'game', from: 128, to: 156.5, rate: 4, cap: 'Los demás hacen su bajada' },
      { rec: 'game', from: 156.5, to: 161, cap: 'Recibes tus cartas de reemplazo' },
      { rec: 'game', from: 161, to: 168.5, cap: '¡Guerra! y ¡Cánticos!: otra ronda de apuestas' },
      { rec: 'game', from: 168.5, to: 196.6, rate: 4, cap: 'Los rivales responden' },
      { rec: 'game', from: 196.6, to: 206, cap: '¡Cartas sobre la mesa! Gana la mejor mano' },
      { rec: 'game', from: 206, to: 214, cap: 'El pozo va al ganador' },
    ],
  },
  'game-menu': {
    title: 'Funciones del menú de mesa',
    shots: [
      { rec: 'game', from: 7.6, to: 10.8, cap: 'Toca ☰ para abrir las opciones de la mesa' },
      { rec: 'game', from: 10.8, to: 15.4, cap: '«Reglas del juego»: el reglamento siempre a la mano' },
      { rec: 'game', from: 15.4, to: 20.9, cap: '«Llamar al admin»: pide ayuda sin salir de la mesa' },
      { rec: 'game', from: 20.9, to: 26.1, cap: '«Audio de jugadores»: ajusta o silencia las voces' },
      { rec: 'game', from: 26.1, to: 31.4, cap: '«Abandonar partida» pide confirmación: lo apostado queda en la mesa' },
    ],
  },
  friends: {
    title: 'Amigos',
    shots: [
      { rec: 'friends', from: 3.1, to: 5.4, cap: 'Toca «Amigos» en la barra de abajo' },
      { rec: 'friends', from: 5.4, to: 6.6, cap: 'Ves a tus amigos y si están conectados' },
      { rec: 'friends', from: 6.6, to: 13.8, cap: 'Toca «Agregar», búscalo y envíale la solicitud' },
      { rec: 'friends', from: 13.8, to: 20.0, cap: '«Mensaje» abre el chat con tu amigo' },
      { rec: 'friends', from: 20.0, to: 22.0, cap: '«Invitar» lo llama a tu mesa' },
      { rec: 'friends', from: 22.0, to: 25.5, cap: 'El botón rojo lo elimina, siempre con confirmación' },
      { rec: 'friends', from: 25.5, to: 28.2, cap: 'En «Solicitudes» aceptas a quien te agregó' },
    ],
  },
}
