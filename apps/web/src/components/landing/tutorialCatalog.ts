import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { BETA_HAND_LIMIT_CENTS } from '@/config/table-presets'
import { formatChips } from '@/utils/format'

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
  const base = `/noprecache/guias-beta1/${key}`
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

const credit = formatChips(BETA_CREDIT_CENTS)
const limit = formatChips(BETA_HAND_LIMIT_CENTS)

export const TUTORIAL_CATALOG = [
  guide('register', 'Cómo registrarte', 'Crea tu cuenta y recibe tus fichas de prueba.', {
    orientation: 'portrait', duration: 52.042,
    steps: [
      [0, 'En la portada, toca «Crear cuenta gratis».'],
      [8.792, 'Escribe tu nombre real, un apodo sin espacios y los 10 dígitos de tu celular.'],
      [19.125, 'Escoge la imagen que te representará en la mesa.'],
      [22.583, 'Confirma que eres mayor de edad. Lee y acepta los términos de la beta.'],
      [28.583, 'Toca «Reclamar mi lugar».'],
      [31.625, 'Escribe el código que recibiste por SMS y toca «Confirmar código».'],
      [38.708, 'Crea una clave de 6 dígitos, repítela y toca «Guardar mi clave».'],
      [45.542, `Entrarás a Inicio con ${credit} fichas de prueba sin valor en dinero.`],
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
  guide('wallet', 'Cómo recargar fichas', 'Consulta tu recarga gratuita y el nuevo saldo.', {
    orientation: 'portrait', duration: 36.25,
    steps: [
      [0, 'Si estás jugando, termina la mano y sal de la mesa.'],
      [5.208, 'En Inicio, abre «Billetera».'],
      [8.667, `Toca «Recargar fichas demo» para consultar tus ${credit} fichas de prueba adicionales.`],
      [16.833, 'Es gratis una sola vez en toda la beta. Si prefieres esperar, toca «Guardar para después».'],
      [26.208, 'Para recibirlas ahora, toca «Confirmar recarga».'],
      [30.75, 'Revisa el recibo y el nuevo saldo en tu billetera.'],
    ],
  }),
  guide('transfer', 'Cómo transferir fichas', 'Envía fichas de prueba a otro jugador.', {
    orientation: 'portrait', duration: 51.667,
    steps: [
      [0, 'Puedes hacer un solo envío de fichas de prueba durante toda la beta.'],
      [4.167, 'Si ambos están fuera de la mesa, entra a «Billetera» y toca «Enviar fichas».'],
      [11.542, 'Escribe el apodo exacto del otro jugador.'],
      [15.125, 'Escribe sin puntos entre 1.000 y 50.000 fichas, de mil en mil. Conserva al menos 50.000 o la entrada mínima si es mayor.'],
      [30.5, 'Toca «Revisar envío» y comprueba el apodo y la cantidad.'],
      [35.917, 'Toca «Confirmar envío». No se puede deshacer. Si tienes dudas, revisa tus movimientos.'],
      [43, 'También puedes elegir al jugador en la misma sala de espera antes de la cuenta regresiva. Es el mismo cupo.'],
    ],
  }),
  guide('first-game', 'Cómo jugar tu primera partida', 'Sigue una mano completa con Juan y Lina.', {
    orientation: 'portrait', duration: 18.792,
    steps: [
      [0, 'En Inicio, toca «Jugar ahora».'],
      [4.583, 'Revisa la entrada mínima. Es el saldo que necesitas para sentarte, no se descuenta.'],
      [11.917, 'El pique es la primera apuesta. En este ejemplo empieza en 5.000 fichas. Toca «Entrar».'],
    ],
  }, {
    orientation: 'landscape', duration: 98.208,
    steps: [
      [0, 'Gira el celular en horizontal y toca «Estoy listo» en la sala de espera.'],
      [5.625, 'Empieza quien reciba el primer oro en el sorteo.'],
      [15.25, 'Recibes dos cartas. Si vas, igualas el pique. Si pasas en esta ronda, esperas la próxima mano.'],
      [28.375, 'Con cuatro cartas, «Ir» iguala la apuesta. Para subir, elige una ficha, toca «+» y confirma.'],
      [45.583, `El pique, la banda y las subidas cuentan para el límite de ${limit} fichas por jugador y por mano. «Resto» usa solo lo disponible. Agotar el cupo no te quita los pozos que sigues disputando.`],
      [63.167, 'En la Bajada, marca las cartas que quieres cambiar y confirma el descarte.'],
      [79.417, 'En Guerra puedes pasar si no hay una apuesta pendiente.'],
      [84.667, 'Declara tu juego. Si tienes una carta de cada palo, elige «Tengo Primera».'],
      [90.833, 'Revisa el resultado. En el ejemplo gana Luna con Primera de 64 puntos.'],
    ],
  }),
  guide('game-menu', 'Funciones del menú de mesa', 'Ajusta el audio, consulta las reglas y pide ayuda.', {
    orientation: 'landscape', duration: 35.75,
    steps: [
      [0, 'Abre el menú de las tres líneas en la esquina superior izquierda.'],
      [4.667, 'En «Audio de jugadores» ajusta el volumen de las voces.'],
      [9.083, 'Abre «Reglas del juego» para consultar una jugada.'],
      [13.958, 'Si necesitas ayuda durante la partida, toca «Llamar al admin».'],
      [17.833, 'En «Contar un problema» puedes escribir o marcarlo para después. La partida continúa.'],
      [28, 'Al terminar la mano, abre el menú y toca «Abandonar partida». Lee el aviso antes de confirmar.'],
    ],
  }),
  guide('report', 'Cómo contar un problema', 'Escribe o envía una nota de voz de hasta dos minutos.', {
    orientation: 'portrait', duration: 48.917,
    steps: [
      [0, 'Toca «Contar un problema».'],
      [3.667, 'En la mesa puedes escribir o marcarlo para después. La partida continúa.'],
      [12.25, 'En Inicio o Mesas, elige el motivo. Puedes escribir y tocar «Enviar».'],
      [19.5, 'Si prefieres hablar, toca «Grabar audio» y permite el uso del micrófono.'],
      [26, 'Tienes hasta dos minutos. Cuenta qué tocaste y qué pasó. Evita compartir cartas, claves o códigos.'],
      [36.167, 'Toca «Detener». Escucha la nota o vuelve a grabarla.'],
      [42.917, 'Toca «Enviar audio» y guarda la referencia del reporte.'],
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
