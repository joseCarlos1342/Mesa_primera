import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { BETA_HAND_LIMIT_CENTS } from '@/config/table-presets'
import { formatChips } from '@/utils/format'

export type TutorialOrientation = 'portrait' | 'landscape' | 'mixed'
export type SegmentOrientation = Exclude<TutorialOrientation, 'mixed'>

/**
 * Un tramo del tutorial con una sola orientación: solo la pantalla grabada, sin
 * marco ni subtítulos en la imagen. El marco del teléfono y los subtítulos los
 * dibuja TutorialVideoPlayer.
 */
export interface TutorialSegment {
  /** MP4 H.264 en la proporción de la pantalla capturada, sin marco. */
  readonly src: string
  /** Subtítulos WebVTT en español, uno por paso, con tiempos relativos al tramo. */
  readonly captions: string
  readonly orientation: SegmentOrientation
  readonly duration: number
}

export interface TutorialVideo {
  readonly poster: string
  /** Duración total en segundos, para mostrarla en la tarjeta. */
  readonly duration: number
  readonly segments: readonly TutorialSegment[]
}

export interface TutorialDefinition {
  readonly key: string
  readonly title: string
  readonly description: string
  readonly stepCount: number
  /** Tramos del guion que enseñan instrucciones específicas de una plataforma. */
  readonly platforms?: readonly { readonly throughStep: number; readonly label: string }[]
  /** Orientación de la pantalla grabada: la mesa de juego se usa en horizontal. */
  readonly orientation: TutorialOrientation
  readonly video: TutorialVideo
}

export function video(key: string, segments: ReadonlyArray<readonly [SegmentOrientation, number]>): TutorialVideo {
  return {
    poster: `/tutorials/${key}-poster.jpg`,
    duration: Math.round(segments.reduce((sum, [, d]) => sum + d, 0) * 10) / 10,
    segments: segments.map(([orientation, duration], i) => ({
      src: `/tutorials/${key}-${i + 1}.mp4`,
      captions: `/tutorials/${key}-${i + 1}.vtt`,
      orientation,
      duration,
    })),
  }
}

interface WrittenTutorial {
  readonly key: string
  readonly title: string
  readonly description: string
  readonly orientation: TutorialOrientation
  readonly steps: readonly string[]
}

export const TUTORIAL_CATALOG = [
  {
    key: 'install',
    title: 'Cómo instalar la app',
    description: 'Acceso opcional desde la pantalla de inicio.',
    orientation: 'portrait',
    steps: [
      'Abre Mesa Primera en el navegador de tu celular. También puedes jugar sin instalar la app.',
      'En Android, abre el menú de Chrome y elige instalar la app o añadirla a la pantalla de inicio.',
      'En iPhone, abre Compartir en Safari y elige «Añadir a pantalla de inicio».',
      'Confirma y abre 4 Ases desde el nuevo icono.',
    ],
  },
  {
    key: 'register',
    title: 'Cómo registrarte',
    description: 'Crea tu cuenta con tu nombre, apodo y celular.',
    stepCount: 6,
    orientation: 'portrait',
    video: video('register', [['portrait', 16.8]]),
  },
  {
    key: 'login',
    title: 'Cómo iniciar sesión',
    description: 'Entra con tu celular y tu clave.',
    orientation: 'portrait',
    steps: [
      'Pulsa «Iniciar sesión» y escribe tu número de celular.',
      'Escribe tu clave de 6 dígitos y pulsa «Entrar a jugar».',
      'Si te pedimos verificar el dispositivo, escribe el código que recibas por SMS. No lo compartas.',
    ],
  },
  {
    key: 'first-game',
    title: 'Cómo jugar tu primera partida',
    description: 'Elige una mesa y conoce el límite de la mano.',
    orientation: 'mixed',
    steps: [
      'En Inicio, pulsa «Jugar ahora» y elige una mesa. Revisa la entrada mínima y el pique.',
      'Gira el celular en horizontal. Pulsa «Estoy listo» en la sala de espera.',
      `En tu turno puedes ir o pasar. El pique, la banda y las subidas cuentan para el límite de ${formatChips(BETA_HAND_LIMIT_CENTS)} fichas por mano.`,
      'Consulta el límite restante junto a tu saldo. «Resto» usa solo lo que aún puedes apostar.',
      'Sigue los turnos para descartar y declarar tu juego. Agotar el cupo no te quita los pozos que sigues disputando.',
    ],
  },
  {
    key: 'wallet',
    title: 'Cómo recargar fichas',
    description: 'Prueba tu recarga gratuita fuera de la mesa.',
    orientation: 'portrait',
    steps: [
      'Fuera de la mesa, abre Billetera y pulsa «Recargar fichas demo».',
      `Puedes recibir ${formatChips(BETA_CREDIT_CENTS)} fichas adicionales una sola vez en toda la beta. Guarda la recarga hasta que la necesites.`,
      'Confirma para que se acrediten automáticamente. Consulta el recibo en la billetera.',
    ],
  },
  {
    key: 'transfer',
    title: 'Cómo transferir fichas',
    description: 'Prueba un único envío a otro jugador.',
    orientation: 'portrait',
    steps: [
      'Si ambos están fuera de mesa, elige «Enviar fichas» en la billetera y escribe el apodo exacto del jugador.',
      'Si comparten sala de espera, también puedes elegir al jugador allí antes de la cuenta atrás. El cupo es el mismo.',
      'Elige entre 1.000 y 50.000 fichas en múltiplos de 1.000. Conserva al menos 50.000 o el mínimo de la sala si es mayor.',
      'Revisa el destinatario y la cantidad. Al confirmar usas tu único envío de la beta. Si tienes dudas, revisa tus movimientos.',
    ],
  },
  {
    key: 'game-menu',
    title: 'Funciones del menú de mesa',
    description: 'Consulta las reglas y pide ayuda.',
    orientation: 'landscape',
    steps: [
      'Abre el menú de la mesa para consultar las reglas y los controles de voz.',
      'Si necesitas ayuda durante la partida, puedes llamar al administrador.',
      'Pulsa «Contar un problema» para escribir o marcar un recordatorio. La partida continúa. Al salir puedes grabar hasta dos minutos de audio en el lobby.',
    ],
  },
  {
    key: 'friends',
    title: 'Amigos',
    description: 'Encuentra a tus amigos e invítalos a la mesa.',
    orientation: 'portrait',
    steps: [
      'Abre «Amigos» y toca «Agregar» para buscar a otro jugador.',
      'Envía la solicitud y espera a que la acepte. En «Solicitudes» puedes responder las que recibas.',
      'Selecciona a un amigo para enviarle un mensaje o invitarlo a tu mesa.',
    ],
  },
] as const satisfies readonly (TutorialDefinition | WrittenTutorial)[]

export type TutorialKey = (typeof TUTORIAL_CATALOG)[number]['key']

export function getTutorialDefinition(key: TutorialKey): TutorialDefinition | WrittenTutorial {
  const tutorial = TUTORIAL_CATALOG.find((item) => item.key === key)
  if (!tutorial) throw new Error(`Tutorial desconocido: ${key}`)
  return tutorial
}

/** 102.3 → "1:42" */
export function formatTutorialDuration(seconds: number): string {
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
