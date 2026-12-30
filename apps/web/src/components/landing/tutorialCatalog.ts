export type TutorialOrientation = 'portrait' | 'landscape' | 'mixed'
export type SegmentOrientation = Exclude<TutorialOrientation, 'mixed'>

export interface TutorialSegment {
  readonly src: string
  readonly captions: string
  readonly orientation: SegmentOrientation
  readonly duration: number
}

export interface TutorialStep {
  readonly segment: number
  /** Inicio local en segundos. Un paso puede contener varias frases del VTT. */
  readonly start: number
  readonly text: string
}

export interface TutorialDefinition {
  readonly key: string
  readonly title: string
  readonly description: string
  readonly steps: readonly TutorialStep[]
  readonly orientation: TutorialOrientation
  readonly video: {
    readonly poster: string
    readonly duration: number
    readonly segments: readonly TutorialSegment[]
  }
}

type Part = {
  orientation: SegmentOrientation
  duration: number
  steps: [start: number, text: string][]
}

// Los saltos y la guía escrita funcionan aunque falle la descarga de subtítulos.
function guide<K extends string>(key: K, title: string, description: string, ...parts: [Part, ...Part[]]) {
  const base = `/noprecache/guias/${key}`
  return {
    key, title, description,
    orientation: parts.length > 1 ? 'mixed' : parts[0].orientation,
    steps: parts.flatMap((part, segment) => part.steps.map(([start, text]) => ({ segment, start, text }))),
    video: {
      poster: `${base}-poster.jpg`,
      duration: parts.reduce((sum, part) => sum + part.duration, 0),
      segments: parts.map(({ orientation, duration }, i) => ({
        src: `${base}-${i + 1}.mp4`,
        captions: `${base}-${i + 1}.vtt`,
        orientation, duration,
      })),
    },
  } satisfies TutorialDefinition
}

export const TUTORIAL_CATALOG = [
  guide('register', 'Cómo registrarte', 'Elige tu apodo y configura tu clave de acceso.', {
    orientation: 'portrait', duration: 47.5,
    steps: [
      [0, 'En la portada, toca «Crear cuenta gratis».'],
      [8.792, 'Escribe tu nombre real, un apodo sin espacios y los 10 dígitos de tu celular.'],
      [19.125, 'Escoge la imagen que te representará en la mesa.'],
      [22.583, 'Revisa los datos y toca «Reclamar mi lugar».'],
      [25.625, 'Escribe el código que recibiste por SMS y toca «Confirmar código».'],
      [32.708, 'Crea una clave de 6 dígitos, repítela y toca «Guardar mi clave».'],
      [39.542, 'Si aparece la opción de entrar con huella, puedes activarla o tocar «Ahora no, gracias».'],
      [44.958, 'Al entrar a Inicio verás tu saldo y el botón «Jugar ahora».'],
    ],
  }),
  guide('login', 'Cómo iniciar sesión', 'Entra con tu celular y tu clave.', {
    orientation: 'portrait', duration: 30.875,
    steps: [
      [0, 'En la portada, toca «Iniciar sesión».'],
      [4.625, 'Escribe los 10 dígitos de tu celular sin el +57.'],
      [10.5, 'Escribe tu clave de 6 dígitos y toca «Entrar a jugar».'],
      [16.542, 'Si te piden verificar el dispositivo, escribe el código del SMS. No lo compartas.'],
      [24.542, 'Si olvidaste la clave, toca «Recupérala aquí» y sigue las instrucciones.'],
    ],
  }),
  guide('install', 'Cómo instalar la app', 'Abre el juego con un toque en Android o iPhone.', {
    orientation: 'portrait', duration: 49,
    steps: [
      [0, 'Abre primerariveradalos4ases.com en el navegador. Instalar la app es opcional.'],
      [7.75, 'Android · En Chrome toca los tres puntos de la esquina superior.'],
      [13.792, 'Elige «Añadir a la pantalla de inicio» y confirma «Instalar».'],
      [21.417, 'También puedes tocar «Instalar app» si aparece en la página.'],
      [26.75, 'iPhone · Abre la página en Safari y toca «Compartir».'],
      [32.25, 'Desliza hacia arriba y elige «Añadir a pantalla de inicio». Activa «Abrir como app web» si aparece y toca «Agregar».'],
      [44.25, 'Abre 4 Ases desde el nuevo ícono. Los menús pueden variar según el celular.'],
    ],
  }),
  guide('friends', 'Amigos', 'Agrega a un amigo e invítalo a compartir mesa.', {
    orientation: 'portrait', duration: 41.25,
    steps: [
      [0, 'En Inicio, toca «Amigos».'],
      [4.458, 'Toca «Agregar», escribe el apodo de tu amigo y toca la lupa.'],
      [11.125, 'Toca «Agregar» junto a su nombre para enviar la solicitud.'],
      [15.667, 'Tu amigo debe abrir «Solicitudes» y tocar «Aceptar».'],
      [22.167, 'En tu lista de amigos, toca «Invitar».'],
      [27.583, 'Usa «Mensaje» para acordar en qué mesa se van a encontrar.'],
      [35.25, 'Cada uno toca «Jugar ahora» y elige la misma mesa.'],
    ],
  }),
  guide('wallet', 'Cómo cargar saldo', 'Consulta el destino del pago y adjunta el comprobante.', {
    orientation: 'portrait', duration: 22.583,
    steps: [
      [0, 'En Inicio, toca «Cargar saldo».'],
      [3.208, 'Verifica el número de Nequi que aparece en tu aplicación antes de enviar el dinero.'],
      [7.75, 'Escribe el monto exacto que enviaste, sin puntos ni comas.'],
      [11.667, 'En «Comprobante de pago», toca para subir la captura.'],
      [14.875, 'Comprueba que el monto y la captura correspondan al mismo pago.'],
      [18.542, 'Toca «Confirmar depósito». El saldo se acredita cuando el equipo revisa el pago.'],
    ],
  }),
  guide('withdraw', 'Cómo retirar saldo', 'Solicita un retiro a una cuenta a tu nombre.', {
    orientation: 'portrait', duration: 22.042,
    steps: [
      [0, 'En Inicio, abre «Billetera».'],
      [3.792, 'Toca «Retirar».'],
      [6.958, 'Revisa el mínimo y escribe el monto en pesos, sin puntos ni comas.'],
      [10.75, 'Escribe la entidad, el número de cuenta y tu nombre como titular.'],
      [14.333, 'Lee las condiciones y revisa los datos antes de confirmar.'],
      [18.333, 'Toca «Confirmar retiro» para enviar la solicitud a revisión.'],
    ],
  }),
  guide('first-game', 'Cómo jugar tu primera partida', 'Sigue una mano completa con Juan y Lina.', {
    orientation: 'portrait', duration: 19.208,
    steps: [
      [0, 'En Inicio, toca «Jugar ahora».'],
      [4.583, 'Revisa la entrada mínima. Es el saldo que necesitas para sentarte, no se descuenta.'],
      [12.333, 'El pique es la primera apuesta. En este ejemplo empieza en 5.000 pesos. Toca «Entrar».'],
    ],
  }, {
    orientation: 'landscape', duration: 80.625,
    steps: [
      [0, 'Gira el celular en horizontal y toca «Estoy listo» en la sala de espera.'],
      [5.625, 'Empieza quien reciba el primer oro en el sorteo.'],
      [15.25, 'Recibes dos cartas. Si vas, igualas el pique. Si pasas en esta ronda, esperas la próxima mano.'],
      [28.375, 'Con cuatro cartas, «Ir» iguala la apuesta. Para subir, elige una ficha, toca «+» y confirma.'],
      [45.583, 'En la Bajada, marca las cartas que quieres cambiar y confirma el descarte.'],
      [61.833, 'En Guerra puedes pasar si no hay una apuesta pendiente.'],
      [67.083, 'Declara tu juego. Si tienes una carta de cada palo, elige «Tengo Primera».'],
      [73.25, 'Revisa el resultado. En el ejemplo gana Luna con Primera de 64 puntos.'],
    ],
  }),
  guide('game-menu', 'Funciones del menú de mesa', 'Ajusta el audio, consulta las reglas y pide ayuda.', {
    orientation: 'landscape', duration: 25.583,
    steps: [
      [0, 'Abre el menú de las tres líneas en la esquina superior izquierda.'],
      [4.667, 'En «Audio de jugadores» ajusta el volumen de las voces.'],
      [9.083, 'Abre «Reglas del juego» para consultar una jugada.'],
      [13.958, 'Si necesitas ayuda durante la partida, toca «Llamar al admin».'],
      [17.833, 'Cuando termine la mano, desplázate en el menú y toca «Abandonar partida». Lee el aviso antes de confirmar.'],
    ],
  }),
] as const

export type TutorialKey = (typeof TUTORIAL_CATALOG)[number]['key']

export function getTutorialDefinition(key: TutorialKey): TutorialDefinition {
  const tutorial = TUTORIAL_CATALOG.find((item) => item.key === key)
  if (!tutorial) throw new Error(`Tutorial desconocido: ${key}`)
  return tutorial
}

export function formatTutorialDuration(seconds: number): string {
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
