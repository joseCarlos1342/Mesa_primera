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
  /** Oculto en la landing mientras la función no esté disponible para los jugadores. */
  readonly hidden?: boolean
  readonly video: TutorialVideo
}

function video(key: string, segments: ReadonlyArray<readonly [SegmentOrientation, number]>): TutorialVideo {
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

// Los videos se regeneran con apps/web/tutorial-videos (Playwright + HyperFrames);
// stepCount y las duraciones deben coincidir con captions/<key>.json de esa carpeta.
export const TUTORIAL_CATALOG = [
  {
    key: 'install',
    title: 'Cómo instalar la app',
    description: 'Agrega Mesa Primera a tu celular, en Android o iPhone.',
    stepCount: 6,
    platforms: [
      { throughStep: 3, label: 'Android · Chrome' },
      { throughStep: 6, label: 'iPhone · Safari' },
    ],
    orientation: 'portrait',
    video: video('install', [['portrait', 16.4]]),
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
    description: 'Entra con tu celular y tu clave de 6 dígitos.',
    stepCount: 5,
    orientation: 'portrait',
    video: video('login', [['portrait', 17.6]]),
  },
  {
    key: 'wallet',
    title: 'Cómo cargar saldo',
    description: 'Envía por Nequi y sube el comprobante.',
    stepCount: 5,
    orientation: 'portrait',
    video: video('wallet', [['portrait', 14]]),
  },
  {
    key: 'withdraw',
    title: 'Cómo retirar saldo',
    description: 'Pide el retiro a una cuenta a tu nombre.',
    stepCount: 5,
    orientation: 'portrait',
    video: video('withdraw', [['portrait', 12.8]]),
  },
  {
    key: 'transfer',
    title: 'Cómo transferir saldo',
    description: 'Envía saldo a otro jugador por su celular.',
    stepCount: 5,
    orientation: 'portrait',
    // Las transferencias están desactivadas (supabase/migrations/20261108010000_disable_unsafe_transfers.sql).
    hidden: true,
    video: video('transfer', [['portrait', 15.8]]),
  },
  {
    key: 'first-game',
    title: 'Cómo jugar tu primera partida',
    description: 'Una mano real, del lobby al reparto del pozo.',
    stepCount: 19,
    orientation: 'mixed',
    video: video('first-game', [['portrait', 12.6], ['landscape', 89.658]]),
  },
  {
    key: 'game-menu',
    title: 'Funciones del menú de mesa',
    description: 'Reglas, ayuda del admin, audio y salir.',
    stepCount: 5,
    orientation: 'landscape',
    video: video('game-menu', [['landscape', 23.8]]),
  },
  {
    key: 'friends',
    title: 'Amigos',
    description: 'Agrega, escribe, invita y elimina amigos.',
    stepCount: 7,
    orientation: 'portrait',
    video: video('friends', [['portrait', 25.1]]),
  },
] as const satisfies readonly TutorialDefinition[]

export type TutorialKey = (typeof TUTORIAL_CATALOG)[number]['key']

export const VISIBLE_TUTORIALS: readonly TutorialDefinition[] = TUTORIAL_CATALOG.filter(
  (tutorial: TutorialDefinition) => !tutorial.hidden,
)

export function getTutorialDefinition(key: TutorialKey): TutorialDefinition {
  const tutorial = TUTORIAL_CATALOG.find((item) => item.key === key)

  if (!tutorial) {
    throw new Error(`Tutorial desconocido: ${key}`)
  }

  return tutorial
}

/** 102.3 → "1:42" */
export function formatTutorialDuration(seconds: number): string {
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
