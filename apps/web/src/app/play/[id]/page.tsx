'use client'

import { useEffect, useState, useRef } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { client } from '@/lib/colyseus'
import { clearSeatSession, ownsSeat, saveSeatToken } from '@/lib/seat-session'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { createClient } from '@/utils/supabase/client'
import { Room } from '@colyseus/sdk'
import { Loader2, ArrowLeft, AlertCircle, RotateCcw } from 'lucide-react'
import { useWakeLock } from '@/hooks/useWakeLock'
import { RulesModal } from '@/components/game/RulesModal'
import { ReconnectOverlay } from '@/components/game/ReconnectOverlay'
import { GameHeader } from '@/components/game/game-header'
import dynamic from 'next/dynamic'
import { formatChips } from '@/utils/format'

const Board = dynamic(
  () => import('../../../components/game/Board').then(mod => mod.Board),
  { ssr: false }
)

const VoiceChat = dynamic(
  () => import('@/components/VoiceChat').then(mod => mod.VoiceChat),
  { ssr: false }
)
import { EMPTY_LOBBY, type WaitingRoomLobby } from '@/components/game/BrokeLobbyPanel'
import { TableHelpModal } from '@/components/game/TableHelpModal'
import { RequirementsGate } from '@/components/game/RequirementsGate'
import { logoutOneSignalUser } from '@/components/OneSignalPushOptIn'
import { WaitingRoom } from '@/components/game/WaitingRoom'
import { TableSurface } from '@/components/game/TableSurface'
import { getPlayRoomShellClassName } from './play-room-shell'
import { resolveRecoveredRoom, type RecoveredRoom } from '@/app/actions/recovery'
import { playerButton } from '@/components/player/PlayerUI'
import { BugReport } from '@/components/player/bug-report'
import { matchmakingMessage } from '@/components/game/matchmaking-message'
import { reconnectDeadline, reconnectSeat, SEAT_RELEASED_CLOSE_CODE } from './reconnect-seat'

function recoveryExpired(recovered: RecoveredRoom) {
  return recovered.status === 'recovery_pending' && Date.parse(recovered.deadline) <= Date.now()
}

export default function GameRoomPage() {
  const router = useRouter()
  const { id } = useParams()
  function exitGate() {
    try {
      if (typeof id === 'string') clearSeatSession(id)
    } catch {
      // El propio bloqueo puede deberse a que sessionStorage no está disponible.
    }
    router.push('/lobby')
  }
  return (
    <RequirementsGate onExit={exitGate}>
      <GameRoomSession key={String(id)} />
    </RequirementsGate>
  )
}

function GameRoomSession() {
  const params = useParams()
  const router = useRouter()
  const roomId = params.id as string

  const [references, setReferences] = useState<{ table?: string; game?: string }>({})
  const [room, setRoom] = useState<Room | null>(null)
  const [error, setError] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [showRules, setShowRules] = useState(false)
  const [showTableHelp, setShowTableHelp] = useState(false)
  const [isReconnecting, setIsReconnecting] = useState(false)
  const [recovery, setRecovery] = useState<RecoveredRoom | null>(null)
  const [recoverySecondsRemaining, setRecoverySecondsRemaining] = useState<number | null>(null)

  // Game State
  const [gameState, setGameState] = useState({
    adminPaused: false,
    players: [] as any[],
    phase: 'LOBBY',
    pot: 0,
    piquePot: 0,
    dealerId: '',
    countdown: -1,
    minPique: 500_000,
    proposedPique: 0,
    proposedPiqueBy: '',
    piqueVotesFor: 0,
    piqueVotesAgainst: 0,
    piqueVotersTotal: 0,
    currentMaxBet: 0,
    lobby: EMPTY_LOBBY as WaitingRoomLobby,
  })

  // Destructure early to avoid ReferenceError in hooks
  const { 
    players, phase, pot, dealerId: _dealerId, countdown, minPique, 
    proposedPique, proposedPiqueBy, piqueVotesFor, piqueVotesAgainst, piqueVotersTotal 
  } = gameState;

  /** Cartas privadas del jugador local. Solo llegan vía mensaje privado del servidor. */
  const [myCards, setMyCards] = useState<string>("")
  const [supabaseUserId, setSupabaseUserId] = useState<string>("")
  const [showPiqueOptions, setShowPiqueOptions] = useState(false)
  const [hasVotedPique, setHasVotedPique] = useState(false)
  const [bandaEvent, setBandaEvent] = useState<any>(null)
  const [minEntry, setMinEntry] = useState(5_000_000)
  const [disabledChips, setDisabledChips] = useState<number[]>([])
  /** Mensaje de saldo insuficiente recibido del servidor al volver al LOBBY */
  const [insufficientBalance, setInsufficientBalance] = useState<{ message: string } | null>(null)
  /** Opción válida de juego derivada por el servidor para DECLARAR_JUEGO */
  const [validJuegoOption, setValidJuegoOption] = useState<{ hasJuego: boolean; handType: string } | null>(null)
  /** Si el servidor reabrió el Pique para que los que pasaron puedan igualar */
  const [piqueReopenActive, setPiqueReopenActive] = useState(false)
  /** Prompt de resolución inmediata: Llevo Juego / No Llevo (paso definitivo con juego en APUESTA_4_CARTAS) */
  const [pasoJuegoChoice, setPasoJuegoChoice] = useState<{ hasJuego: boolean; handType: string } | null>(null)
  /** Decisión simultánea privada de JUEGO_VALIDACION. */
  const [juegoValidation, setJuegoValidation] = useState<{ hasJuego: boolean; handType: string; minPique: number } | null>(null)
  const [entryAllowed, setEntryAllowed] = useState(false)
  const [attempt, setAttempt] = useState<{ recovered?: RecoveredRoom }>({})
  const [notice, setNotice] = useState<'network' | 'timeout' | 'expired' | null>(null)
  const [checkingAttempt, setCheckingAttempt] = useState<typeof attempt | null>(null)
  const checking = checkingAttempt === attempt
  const [syncExpired, setSyncExpired] = useState(false)
  const [feedback, setFeedback] = useState('')
  const connectionRef = useRef<AbortController | null>(null)
  /** Marca si el jugador abandonó intencionalmente (evita auto-reconexión) */
  const abandonedRef = useRef(false)
  const prevPhaseRef = useRef<string>('LOBBY')
  const countdownTickAudioContextRef = useRef<AudioContext | null>(null)

  // Mantiene la pantalla encendida en móviles
  useWakeLock()

  // ── Igualar fondo de html/body al verde del juego para evitar bordes y flashes ──
  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const prevHtmlBg = html.style.backgroundColor
    const prevBodyBg = body.style.backgroundColor
    const prevOverscroll = body.style.overscrollBehavior

    html.style.backgroundColor = '#073926'
    body.style.backgroundColor = '#073926'
    body.style.overscrollBehavior = 'none'

    return () => {
      html.style.backgroundColor = prevHtmlBg
      body.style.backgroundColor = prevBodyBg
      body.style.overscrollBehavior = prevOverscroll
    }
  }, [])

  useEffect(() => {
    if (!isReconnecting || !recovery || recovery.status === 'resumed') {
      setRecoverySecondsRemaining(null)
      return
    }

    const updateRemaining = () => {
      const remaining = Math.max(0, Math.ceil((Date.parse(recovery.deadline) - Date.now()) / 1000))
      setRecoverySecondsRemaining(remaining)
      if (!remaining) window.clearInterval(interval)
    }
    const interval = window.setInterval(updateRemaining, 1000)
    updateRemaining()
    return () => window.clearInterval(interval)
  }, [recovery, isReconnecting])

  // Una rotación nunca interrumpe una mano o el plazo de reconexión.
  const [isPortrait, setIsPortrait] = useState(false)
  const portraitRef = useRef(false)

  useEffect(() => {
    const mql = window.matchMedia('(orientation: portrait)')
    const handler = ({ matches }: Pick<MediaQueryList, 'matches'>) => {
      portraitRef.current = matches
      setIsPortrait(matches)
      if (!matches || sessionStorage.getItem(`reconnectionToken_${roomId}`)) setEntryAllowed(true)
    }
    handler(mql)
    mql.addEventListener('change', handler)
    return () => {
      mql.removeEventListener('change', handler)
      // Al desmontar la página de juego, desbloquear orientación landscape
      const so = window.screen.orientation as ScreenOrientation & { unlock?: () => void }
      try { so?.unlock?.() } catch { /* La orientación puede no estar bloqueada. */ }
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => { /* El navegador pudo cerrar fullscreen antes. */ })
      }
    }
  }, [roomId])

  // Si el jugador rota a portrait estando "Listo" en LOBBY, auto-cancelar su ready
  useEffect(() => {
    if (!isPortrait || !room || phase !== 'LOBBY') return
    const me = players.find(p => p.id === room.sessionId)
    if (me?.isReady) {
      room.send('toggleReady', { isReady: false })
    }
  }, [isPortrait, room, phase, players])

  useEffect(() => {
    // El efecto solo se repite al cambiar el segundo de la cuenta.
    if (countdown < 1 || countdown > 5) return

    try {
      const audioWindow = window as Window & typeof globalThis & { webkitAudioContext?: typeof AudioContext }
      const AudioContextConstructor = audioWindow.AudioContext || audioWindow.webkitAudioContext
      if (!AudioContextConstructor) return

      const audioContext = countdownTickAudioContextRef.current ?? new AudioContextConstructor()
      countdownTickAudioContextRef.current = audioContext

      if (audioContext.state === 'suspended') {
        void audioContext.resume().catch(() => {})
      }

      const now = audioContext.currentTime
      const oscillator = audioContext.createOscillator()
      const gainNode = audioContext.createGain()

      oscillator.type = 'square'
      oscillator.frequency.setValueAtTime(1600, now)
      gainNode.gain.setValueAtTime(0.0001, now)
      gainNode.gain.exponentialRampToValueAtTime(0.08, now + 0.005)
      gainNode.gain.exponentialRampToValueAtTime(0.0001, now + 0.09)

      oscillator.connect(gainNode)
      gainNode.connect(audioContext.destination)
      oscillator.onended = () => {
        oscillator.disconnect()
        gainNode.disconnect()
      }
      oscillator.start(now)
      oscillator.stop(now + 0.1)
    } catch {
      // El countdown debe seguir funcionando incluso si el navegador bloquea audio.
    }
  }, [countdown])

  useEffect(() => {
    return () => {
      const audioContext = countdownTickAudioContextRef.current
      countdownTickAudioContextRef.current = null
      if (audioContext) {
        void audioContext.close().catch(() => {})
      }
    }
  }, [])

  // Reset voto local si la propuesta cambia (nueva propuesta o se resolvió)
  useEffect(() => {
    if (proposedPique === 0) {
      setHasVotedPique(false)
      setShowPiqueOptions(false)
    }
  }, [proposedPique])

  useEffect(() => {
    const handleOpenRules = () => setShowRules(true)
    const handleOpenTableHelp = () => setShowTableHelp(true)

    window.addEventListener('open-rules-modal', handleOpenRules)
    window.addEventListener('open-table-help', handleOpenTableHelp)

    return () => {
      window.removeEventListener('open-rules-modal', handleOpenRules)
      window.removeEventListener('open-table-help', handleOpenTableHelp)
    }
  }, [])

  // Todas las vías de recuperación esperan estado y cartas en la misma sala.
  useEffect(() => {
    const connection = connectionRef.current
    if (!room || !connection || !isReconnecting || syncExpired) return
    const timer = window.setTimeout(() => {
      if (connection.signal.aborted || connectionRef.current !== connection) return
      room.send('request-resync')
      setSyncExpired(true)
    }, 5_000)
    return () => window.clearTimeout(timer)
  }, [room, isReconnecting, syncExpired])

  useEffect(() => {
    if (!roomId || !entryAllowed) return

    const connection = new AbortController()
    connectionRef.current = connection
    const cancelled = () => connection.signal.aborted || abandonedRef.current
    let activeRoom: Room | undefined
    setSyncExpired(false)
    setFeedback('')
    const tokenKey = `reconnectionToken_${roomId}`
    const deadlineKey = `reconnectUntil_${roomId}`

    function seatReleased() {
      abandonedRef.current = true
      setRoom(null)
      setMyCards('')
      clearSeatSession(roomId)
      sessionStorage.setItem(`returnOnly_${roomId}`, 'released')
      setLoading(false)
      setIsReconnecting(false)
      setError('Ya no ocupas un asiento en esta mesa. Vuelve a las mesas para elegir otra.')
    }

    const supabase = createClient()
    let account: string | undefined
    function accountChanged() {
      abandonedRef.current = true
      connection.abort()
      void activeRoom?.leave(false)
      setRoom(null)
      setMyCards('')
      setLoading(false)
      setIsReconnecting(false)
      setError('La sesión cambió. Vuelve a elegir la mesa.')
      clearSeatSession(roomId)
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (cancelled()) return
      if (event === 'SIGNED_OUT' || (account && account !== session?.user.id)) accountChanged()
    })

    async function joinRoom() {
      try {
        const nickKey = `nickname_${roomId}`
        const savedToken = sessionStorage.getItem(tokenKey)
        // Recargar una URL antigua no equivale a elegir de nuevo la mesa en el lobby.
        if (!savedToken && !attempt.recovered && sessionStorage.getItem(`returnOnly_${roomId}`) === 'released') return seatReleased()
        let nick = sessionStorage.getItem(nickKey)
        let joinedRoom: Room | undefined

        if (savedToken && !attempt.recovered) {
          const { data: { session }, error } = await supabase.auth.getSession()
          if (cancelled()) return
          account = session?.user.id
          if (error || !ownsSeat(roomId, account)) return accountChanged()
          setSupabaseUserId(account!)
          setLoading(false)
          setIsReconnecting(true)
          setNotice('network')
          const result = await reconnectSeat(savedToken, reconnectDeadline(roomId), connection.signal)
          if (result === 'cancelled' || cancelled()) return
          if (result === 'released') return seatReleased()
          if (result === 'timeout') {
            setNotice('timeout')
            return
          }
          if (result === 'expired') {
            sessionStorage.setItem(`returnOnly_${roomId}`, 'released')
            sessionStorage.removeItem(tokenKey)
            sessionStorage.removeItem(deadlineKey)
          } else {
            joinedRoom = result
          }
          setNotice(null)
        }

        if (!joinedRoom) {
          let recovered = attempt.recovered ?? (savedToken ? await resolveRecoveredRoom(roomId) : null)
          if (cancelled()) return
          if (savedToken && !recovered) {
            setNotice('expired')
            return
          }
          if (recovered) {
            setRecovery(recovered)
            setIsReconnecting(true)
            if (recoveryExpired(recovered)) return
          }
          const { data: { user: sbUser }, error: userError } = await supabase.auth.getUser()
          if (cancelled()) return
          if (userError) {
            setError('No se pudo verificar tu sesión. Vuelve a intentarlo.')
            return
          }
          account = sbUser?.id
          if (sbUser) setSupabaseUserId(sbUser.id)

          // Sync with Supabase session first
          let avatarUrl = sessionStorage.getItem(`avatarUrl_${roomId}`);
          if (!avatarUrl) {
            avatarUrl = localStorage.getItem('avatarUrl') || 'as-oros';
          }

          const returnOnly = sessionStorage.getItem(`returnOnly_${roomId}`) === '1'
          if (sbUser && !recovered) {
            const { data: wallet, error: walletError } = await supabase
              .from('wallets')
              .select('balance_cents, currency')
              .eq('user_id', sbUser.id)
              .single()

            if (cancelled()) return
            if (walletError || wallet?.currency !== 'DEMO' || !Number.isSafeInteger(wallet.balance_cents) || wallet.balance_cents < 0) {
              setError('No pudimos confirmar tu saldo de fichas. Vuelve al lobby e inténtalo otra vez.')
              setLoading(false)
              return
            }
            // El lobby conoce el mínimo de la mesa. En enlaces directos el motor
            // lo comprueba al reservar, sin asumir el valor de una mesa común.
            const entry = Number(sessionStorage.getItem(`minEntry_${roomId}`))
            if (!returnOnly && Number.isSafeInteger(entry) && entry > 0 && wallet.balance_cents < entry) {
              setError(`Fichas insuficientes. Necesitas al menos ${formatChips(entry)} fichas. Consulta en Billetera si aún tienes disponible tu recarga gratuita.`)
              setLoading(false)
              return
            }
            sessionStorage.setItem(`chips_${roomId}`, wallet.balance_cents.toString())

            if (!nick && sbUser.user_metadata?.username) {
              nick = sbUser.user_metadata.username
              sessionStorage.setItem(nickKey, nick!)
            }
          }

          if (!nick) {
            nick = 'Jugador ' + Math.floor(Math.random() * 1000);
            sessionStorage.setItem(nickKey, nick);
          }

          // Use the server-assigned device ID from the single-session policy
          let deviceId: string | null = null;
          if (sbUser) {
            const { data: profile } = await supabase
              .from('profiles')
              .select('last_device_id')
              .eq('id', sbUser.id)
              .single()
            if (cancelled()) return
            deviceId = profile?.last_device_id || null;
          }
          if (!deviceId) {
            deviceId = localStorage.getItem('deviceId');
            if (!deviceId) {
              deviceId = 'dev_' + Math.random().toString(36).substring(2, 15);
              localStorage.setItem('deviceId', deviceId);
            }
          }

          const chips = parseInt(sessionStorage.getItem(`chips_${roomId}`) || "1000");

          const { data: { session }, error: sessionError } = await supabase.auth.getSession()
          if (cancelled() || (recovered && recoveryExpired(recovered))) return
          if (!recovered && portraitRef.current) {
            connection.abort()
            setEntryAllowed(false)
            return
          }
          if (sessionError) {
            setError('No se pudo verificar tu sesión. Vuelve a intentarlo.')
            return
          }
          if (session?.user.id !== account) return accountChanged()
          const joinOptions = {
            ...(returnOnly && { returnOnly: true }),
            nickname: nick,
            deviceId: deviceId,
            avatarUrl: avatarUrl,
            chips: chips,
            userId: sbUser?.id || null,
            accessToken: session?.access_token || null,
          }

          try {
            joinedRoom = await client.joinById(recovered?.recoveredRoomId ?? roomId, joinOptions)
          } catch (originalJoinError) {
            if (cancelled() || recovered) throw originalJoinError

            recovered = await resolveRecoveredRoom(roomId)
            if (cancelled() || !recovered) throw originalJoinError

            setRecovery(recovered)
            setIsReconnecting(true)
            if (recoveryExpired(recovered)) return
            joinedRoom = await client.joinById(recovered.recoveredRoomId, joinOptions)
          }
        }

        // Hay un solo responsable de los reintentos. El SDK no debe competir
        // por el mismo token ni reenviar acciones encoladas de la mano anterior.
        joinedRoom.reconnection.enabled = false
        if (cancelled()) {
          void joinedRoom.leave(false)
          return
        }
        if (account) saveSeatToken(roomId, account, joinedRoom.reconnectionToken)
        sessionStorage.removeItem(deadlineKey)
        activeRoom = joinedRoom
        setRoom(joinedRoom)

        joinedRoom.onLeave((code) => {
          if (cancelled() || activeRoom !== joinedRoom) return
          activeRoom = undefined
          // El motor cierra con 4000 la pestaña a la que sustituyó otra conexión.
          if (code === SEAT_RELEASED_CLOSE_CODE || code === 4000 || code === 1000) return seatReleased()
          reconnectDeadline(roomId)
          setRoom(null)
          setError('')
          setRecovery(null)
          setMyCards('')
          setValidJuegoOption(null)
          setPasoJuegoChoice(null)
          setJuegoValidation(null)
          setIsReconnecting(true)
          setNotice('network')
          setAttempt({})
        })

        joinedRoom.onError((code, message) => {
          if (cancelled() || activeRoom !== joinedRoom) return
          // Los fallos de transporte terminan en onLeave, que conserva la sesión.
          if (!code || [1001, 1005, 1006].includes(code)) return
          setError(matchmakingMessage(message))
        })

        // Los dos mensajes pueden llegar en cualquier orden. No mostrar cartas
        // antiguas ni habilitar el tablero hasta que el servidor lo sincronice.
        let expectedCards: number | undefined
        let receivedCards = 0
        const completeSync = () => {
          if (expectedCards === undefined || (expectedCards > 0 && expectedCards !== receivedCards)) return
          setIsReconnecting(false)
        }

        joinedRoom.onStateChange((state: any) => {
          if (cancelled() || activeRoom !== joinedRoom) return
          // Convert MapSchema to Array for React rendering
          const playersArray: any[] = []
          state.players.forEach((player: any) => {
            // Hide disconnected or ghost players while in LOBBY so they don't take up visual seats
            if (state.phase === 'LOBBY' && !player.connected) return;
            playersArray.push(player);
          })

          setGameState({
            adminPaused: Boolean(state.adminPaused),
            phase: state.phase,
            pot: state.pot,
            piquePot: state.piquePot || 0,
            dealerId: state.dealerId,
            countdown: state.countdown,
            players: playersArray,
            minPique: state.minPique ?? 500_000,
            proposedPique: state.proposedPique ?? 0,
            proposedPiqueBy: state.proposedPiqueBy ?? '',
            piqueVotesFor: state.piqueVotesFor ?? 0,
            piqueVotesAgainst: state.piqueVotesAgainst ?? 0,
            piqueVotersTotal: state.piqueVotersTotal ?? 0,
            currentMaxBet: state.currentMaxBet ?? 0,
            lobby: {
              spectatorVoteTargetId: state.spectatorVoteTargetId ?? '',
              spectatorVoteDeadline: state.spectatorVoteDeadline ?? 0,
              spectatorVotesFor: state.spectatorVotesFor ?? 0,
              spectatorVotersTotal: state.spectatorVotersTotal ?? 0,
            },
          })

          // Limpiar alerta de saldo insuficiente cuando sale de LOBBY (nueva partida iniciada)
          if (state.phase !== 'LOBBY') {
            setInsufficientBalance(null);
          }
          expectedCards = state.phase === 'LOBBY' || state.phase === 'STARTING'
            ? 0
            : state.players.get(joinedRoom.sessionId)?.cardCount
          completeSync()
          const prevPhase = prevPhaseRef.current;
          if (state.phase === 'LOBBY' && prevPhase !== 'LOBBY') setReferences(old => ({ table: old.table }))
          prevPhaseRef.current = state.phase;
          // Limpiar opción de juego solo al salir de DECLARAR_JUEGO o volver a LOBBY
          // (evita borrar un mensaje privado que llega antes del patch de cambio de fase).
          if ((prevPhase === 'DECLARAR_JUEGO' && state.phase !== 'DECLARAR_JUEGO') || state.phase === 'LOBBY') {
            setValidJuegoOption(null);
          }
          // Limpiar prompt de paso-juego cuando sale de fases de apuesta de 4 cartas o cambia el turno
          if (!['APUESTA_4_CARTAS', 'GUERRA', 'CANTICOS'].includes(state.phase)) {
            setPasoJuegoChoice(null);
          } else if (state.turnPlayerId !== joinedRoom.sessionId) {
            setPasoJuegoChoice(null);
          }
          if ((prevPhase === 'JUEGO_VALIDACION' && state.phase !== 'JUEGO_VALIDACION') || state.phase === 'LOBBY') {
            setJuegoValidation(null);
          }
          // Limpiar reapertura de pique cuando sale de PIQUE
          if (state.phase !== 'PIQUE') {
            setPiqueReopenActive(false);
          }

          // Resync silencioso: si el servidor dice que tengo cartas pero localmente no las tengo
          const me = playersArray.find((p: any) => p.id === joinedRoom.sessionId);
          if (me && me.cardCount > 0 && state.phase !== 'LOBBY' && state.phase !== 'STARTING') {
            // Use a ref to avoid repeated resyncs
            setMyCards(prev => {
              const localCount = prev ? prev.split(',').filter(Boolean).length : 0;
              if (localCount === 0 || localCount !== me.cardCount) {
                joinedRoom.send('request-resync');
              }
              return prev;
            });
          }
        })

        // Los mensajes encolados de una conexión sustituida no pertenecen al
        // asiento actual, aunque la sala tenga el mismo identificador.
        const listen = <T,>(name: string, handler: (data: T) => void) =>
          joinedRoom.onMessage(name, (data: T) => {
            if (!cancelled() && activeRoom === joinedRoom) handler(data)
          })

        // Cartas privadas: solo el dueño recibe sus cartas reales
        listen("private-cards", (cards: string[]) => {
          receivedCards = cards.length
          setMyCards(cards.join(','))
          completeSync()
        })

        // Moderación de voz: apagar la publicación local de LiveKit.
        listen("admin:muted", (data: { muted?: boolean; reason?: string }) => {
          if (data?.muted !== true) return;
          window.dispatchEvent(new CustomEvent('admin-voice-muted', {
            detail: { reason: data.reason || 'Silenciado por admin' },
          }));
        })
        listen("admin:unmuted", () => {
          window.dispatchEvent(new CustomEvent('admin-voice-unmuted'));
        })

        // Opción válida de juego derivada por el servidor
        listen("declarar-juego-option", (data: { hasJuego: boolean; handType: string }) => {
          setValidJuegoOption(data);
        })

        // Prompt de resolución inmediata: Llevo Juego / No Llevo (paso definitivo con juego)
        listen("paso-juego-choice", (data: { hasJuego: boolean; handType: string }) => {
          setPasoJuegoChoice(data);
        })

        // Decisión privada: el servidor no revela a los demás quién tiene juego.
        listen("juego-validation-start", (data: { hasJuego: boolean; handType: string; minPique: number }) => {
          setJuegoValidation(data);
        })

        // Animación: devolver cartas al mazo cuando un jugador no lleva juego
        listen("fold-return-cards", (data: { playerId: string; cardCount: number }) => {
          const fakeCards = Array.from({ length: data.cardCount }, (_, i) => `fold-back-${Date.now()}-${i}`);
          window.dispatchEvent(new CustomEvent('animate-discard', {
            detail: { fromPlayerId: data.playerId, cards: fakeCards, isFaceUp: false }
          }));
        })

        // Configuración de la sala (chips deshabilitados, etc.)
        listen("hand-reference", (codes: { table: string; game?: string }) => setReferences(codes))
        listen("room-config", (config: { disabledChips?: number[]; minEntry?: number; table?: string; game?: string }) => {
          setReferences({ table: config.table, game: config.game })
          setMinEntry(config.minEntry ?? 5_000_000)
          setDisabledChips(config.disabledChips || []);
        })

        // Reset voto local cuando cambia la propuesta de pique
        listen("pique_approved", () => {
          setHasVotedPique(false);
          setShowPiqueOptions(false);
        })
        listen("pique_rejected", () => {
          setHasVotedPique(false);
          setShowPiqueOptions(false);
        })

        // Evento de banda para animaciones
        listen("banda", (data: any) => {
          setBandaEvent(data);
          setPiqueReopenActive(false);
          setTimeout(() => setBandaEvent(null), 4000);
        })

        // Reapertura de Pique: jugadores que pasaron antes de la apuesta pueden igualar
        listen("pique-reopen", () => {
          setPiqueReopenActive(true);
        })

        // Errores inline del servidor (ej: pique mínimo no alcanzado)
        listen("error", (data: any) => {
          if (data?.message) {
            setBandaEvent({ winnerNickname: '⚠', totalBanda: 0, bandaPerPlayer: 0, details: [], _errorMsg: data.message });
            setTimeout(() => setBandaEvent(null), 3000);
          }
        })

        listen('insufficient-balance', (data: { required?: number }) => {
          const required = data?.required
          setInsufficientBalance({
            message: typeof required === 'number' && Number.isSafeInteger(required) && required > 0
              ? `Necesitas ${formatChips(required)} fichas para el pique mínimo.`
              : 'No tienes suficientes fichas para el pique mínimo.',
          })
        })
        listen('recharge-credited', () => setInsufficientBalance(null))
        listen('broke-timeout', () => {
          abandonedRef.current = true
          clearSeatSession(roomId)
          joinedRoom.leave(true)
          router.push('/lobby')
        })

        // ── Single-session policy: force logout ──
        listen("ForceLogout", (data: any) => {
          abandonedRef.current = true; // prevent auto-reconnection
          // Clear reconnection token so the kicked session can't re-enter
          clearSeatSession(roomId)
          // El login muestra el aviso de sesión iniciada en otro dispositivo (?kicked=true).
          void data;
          void logoutOneSignalUser();
          joinedRoom?.leave(true);
          router.push('/login/player?kicked=true');
        })

        // Resincronización explícita tras reconexión:
        // El servidor envía private-cards durante onJoin/allowReconnection,
        // pero el mensaje puede llegar antes de que los listeners estén activos.
        // Este request-resync garantiza la entrega después de registrar todos los handlers.
        joinedRoom.send('request-resync')
      } catch (err: unknown) {
        if (cancelled()) return
        setError(matchmakingMessage(err))
      } finally {
        if (!cancelled()) setLoading(false)
      }
    }

    const start = window.setTimeout(joinRoom, 300)
    return () => {
      connection.abort()
      subscription.unsubscribe()
      window.clearTimeout(start)
      if (!abandonedRef.current) void activeRoom?.leave(false)
    }
  }, [roomId, router, entryAllowed, attempt])

  async function checkRecovery() {
    const connection = connectionRef.current
    if (!connection || connection.signal.aborted || checking) return
    setCheckingAttempt(attempt)
    setFeedback('')
    try {
      const result = await resolveRecoveredRoom(roomId)
      if (connection.signal.aborted) return
      if (!result) {
        setFeedback('No pudimos confirmar el estado. Puedes volver a consultarlo.')
      } else if (recoveryExpired(result)) {
        setRecovery(result)
        setFeedback('La mesa sigue pendiente de revisión.')
      } else {
        setNotice(null)
        setRecovery(result)
        setSyncExpired(false)
        if (room?.roomId === result.recoveredRoomId) {
          room.send('request-resync')
        } else {
          setRoom(null)
          setMyCards('')
          setAttempt({ recovered: result })
        }
      }
    } catch {
      if (!connection.signal.aborted) setFeedback('No pudimos confirmar el estado. Revisa tu conexión.')
    } finally {
      if (!connection.signal.aborted) setCheckingAttempt(null)
    }
  }

  function exitRecovery() {
    connectionRef.current?.abort()
    clearSeatSession(roomId)
    router.push('/lobby')
  }

  if (isPortrait && phase === 'LOBBY' && !isReconnecting && !error) {
    return (
      <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-surface-felt p-6 text-center text-text-premium">
        <RotateCcw aria-hidden="true" className="mb-5 size-12 text-brand-gold-light" />
        <h1 className="font-display text-3xl font-bold leading-tight">Gira tu teléfono</h1>
        <p className="mt-3 max-w-sm text-lg leading-relaxed text-text-body-warm">
          Activa la rotación automática o desactiva el bloqueo de orientación. Gira el teléfono en horizontal para ver toda la mesa.
        </p>
        <button type="button" className={`${playerButton.secondary} mt-6`} onClick={leaveTable}>Volver a las mesas</button>
      </main>
    )
  }

  if (loading) {
    return (
      <div role="status" className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden" style={{ backgroundColor: '#120806' }}>
        <TableSurface />
        <Loader2 className="relative z-10 mb-4 h-10 w-10 text-brand-gold motion-safe:animate-spin" aria-hidden="true" />
        <h2 className="relative z-10 px-6 text-center font-display text-[1.75rem] font-bold text-text-premium">Sentándote a la mesa…</h2>
        <button type="button" className={`${playerButton.secondary} relative z-10 mt-5`} onClick={exitRecovery}>Volver a las mesas</button>
      </div>
    )
  }

  if (error) {
    return (
      <div className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden p-6" style={{ backgroundColor: '#120806' }}>
        <TableSurface />
        <div role="alert" className="relative z-10 flex w-full max-w-md flex-col items-center rounded-xl border border-[#8b6b2e] bg-[#120806]/95 p-8 text-center shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(240,170,105,0.28)]">
          <span aria-hidden="true" className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[#e74c3c]/60 bg-[#2a0f0c] text-[#f08a7e]">
            <AlertCircle className="h-7 w-7" />
          </span>
          <h2 className="font-display text-[1.75rem] font-bold text-text-premium">No pudimos entrar a la mesa</h2>
          <p className="mt-2 text-lg leading-relaxed text-[#d9d3bf]">{error}</p>
          <button
            type="button"
            onClick={exitRecovery}
            className="mt-7 inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-lg bg-brand-gold px-6 text-lg font-bold text-[#0a0a0a] transition-colors hover:bg-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            Volver a las mesas
          </button>
          <div className="mt-4"><BugReport playerId={supabaseUserId} origin="Mesa" /></div>
        </div>
      </div>
    )
  }

  function leaveTable() {
    if (abandonedRef.current) return;
    abandonedRef.current = true;
    connectionRef.current?.abort()
    clearSeatSession(roomId);
    if (room) {
      room.send('abandon');
      room.leave(true);
    }
    router.push('/lobby');
  }

  if (isReconnecting) {
    const review = recovery && recoverySecondsRemaining === 0 && recovery.status === 'recovery_pending'
    const stopped = review || notice === 'timeout' || notice === 'expired'
    const retrySync = !stopped && room && syncExpired
    let title = 'Volviendo a tu mesa'
    let message = 'Sincronizando tu mesa...'
    if (review) {
      title = 'Partida en revisión'
      message = 'La recuperación fue cancelada. Tu partida pasará a revisión manual. Incluye la referencia de mesa si escribes a soporte.'
    } else if (notice === 'timeout') {
      title = 'Se agotó el tiempo de reconexión'
      message = 'No pudimos confirmar tu asiento en 60 segundos. Revisa tu conexión y consulta el estado de la mesa.'
    } else if (notice === 'expired') {
      title = 'La sesión de mesa venció'
      message = 'El servidor ya no reconoce este asiento. Consulta el estado o vuelve a elegir mesa.'
    } else if (notice === 'network') {
      title = 'Reconectando a tu mesa'
      message = 'Revisa tu conexión. Reintentaremos durante un máximo de 60 segundos.'
    } else if (retrySync) {
      title = 'Falta sincronizar tu mesa'
      message = 'Aún no recibimos la partida completa. Puedes pedirla de nuevo sin salir de la mesa.'
    } else if (recovery) {
      message = recovery.status === 'resumed'
        ? 'Recuperando tu mesa... La mesa se reanudó.'
        : `Recuperando tu mesa... Esperamos a los jugadores.${recoverySecondsRemaining !== null ? ` Quedan ${recoverySecondsRemaining} segundos.` : ''}`
    }
    return (
      <ReconnectOverlay
        isVisible
        title={title}
        message={message}
        reference={references.game ?? references.table ?? recovery?.recoveredRoomId}
        playerId={supabaseUserId}
        checking={checking}
        feedback={feedback}
        onCheck={stopped ? checkRecovery : undefined}
        onRetry={retrySync ? () => {
          room.send('request-resync')
          setSyncExpired(false)
        } : undefined}
        onExit={exitRecovery}
      />
    )
  }

  return (
    <div className={getPlayRoomShellClassName(phase)}>
      {/* HEADER */}
      <GameHeader tableCode={references.table} handCode={phase === 'LOBBY' ? undefined : references.game} playerId={supabaseUserId} onMenuClick={leaveTable} />

      {/* MAIN GAME AREA */}
      {gameState.adminPaused && (
        <p role="status" className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-surface-felt/90 p-6 text-center text-xl font-bold text-text-premium">
          Mesa en pausa por moderación. Espera a que se reanude la partida.
        </p>
      )}
      <main inert={gameState.adminPaused} className={`flex-1 flex flex-col items-center justify-center relative z-0 p-0 m-0 ${phase === 'LOBBY' ? 'overflow-y-auto overflow-x-hidden' : 'overflow-hidden'}`}>

        {/* ── Banda / Error Notification Overlay ── */}
        {bandaEvent && (
          <div className="fixed top-20 left-1/2 -translate-x-1/2 z-[200] animate-in fade-in slide-in-from-top-4 duration-500">
            <div className="bg-[#0a180e]/95 border border-[#d4af37]/40 rounded-2xl px-6 py-4 shadow-[0_10px_40px_rgba(0,0,0,0.8),_0_0_20px_rgba(212,175,55,0.15)] flex flex-col items-center gap-1 backdrop-blur-xl">
              {bandaEvent._errorMsg ? (
                <>
                  <span className="text-[11px] md:text-xs font-bold uppercase tracking-[0.12em] text-red-300">Error</span>
                  <span className="text-sm md:text-base font-bold text-[#fdf0a6]">{bandaEvent._errorMsg}</span>
                </>
              ) : (
                <>
                  <span className="text-[11px] md:text-xs font-bold uppercase tracking-[0.12em] text-[#d4af37]">Cobro de Banda</span>
                  <span className="text-lg md:text-2xl font-black text-[#fdf0a6]">
                    {bandaEvent.winnerNickname} +{formatChips(bandaEvent.totalBanda)} fichas
                  </span>
                  <span className="text-[11px] md:text-xs text-[#a8c2ad] font-medium">
                    {formatChips(bandaEvent.bandaPerPlayer)} fichas × {bandaEvent.details?.length || 0} jugador(es)
                  </span>
                </>
              )}
            </div>
          </div>
        )}
        {phase === 'LOBBY' ? (
          <WaitingRoom
            communityUserId={supabaseUserId}
            room={room}
            players={players}
            requiredPlayers={(room?.state.isFirstGame ?? true) ? (room?.state.minPlayers || 3) : 2}
            minEntry={minEntry}
            countdown={countdown}
            minPique={minPique}
            proposedPique={proposedPique}
            proposedPiqueBy={proposedPiqueBy}
            piqueVotesFor={piqueVotesFor}
            piqueVotesAgainst={piqueVotesAgainst}
            piqueVotersTotal={piqueVotersTotal}
            hasVotedPique={hasVotedPique}
            onVoted={() => setHasVotedPique(true)}
            showPiqueOptions={showPiqueOptions}
            onTogglePiqueOptions={setShowPiqueOptions}
            insufficientBalance={insufficientBalance}
            lobby={gameState.lobby}
            onLeave={leaveTable}
          />
        ) : (
          <Board
            communityUserId={supabaseUserId}
            room={room}
            phase={phase}
            players={players}
            pot={pot}
            piquePot={gameState.piquePot || 0}
            myCards={myCards}
            minPique={minPique}
            currentMaxBet={gameState.currentMaxBet}
            disabledChips={disabledChips}
            validJuegoOption={validJuegoOption}
            piqueReopenActive={piqueReopenActive}
            pasoJuegoChoice={pasoJuegoChoice}
            onPasoJuegoResolved={() => setPasoJuegoChoice(null)}
            juegoValidation={juegoValidation}
            onJuegoValidationResolved={() => setJuegoValidation(null)}
          />
        )}
      </main>

      {/* El micrófono debe seguir disponible mientras el tablero está en pausa. */}
      {room && (
        <div className={`fixed bottom-24 right-4 landscape:bottom-16 landscape:right-2 landscape:scale-75 origin-bottom-right ${gameState.adminPaused ? 'z-[220]' : 'z-50'}`}>
          <VoiceChat
            roomName={room.roomId}
            username={players.find(p => p.id === room?.sessionId)?.nickname || 'Jugador'}
          />
        </div>
      )}

      {/* FOOTER - Solo visible en LOBBY para maximizar espacio de mesa en móviles */}


      <RulesModal isOpen={showRules} onClose={() => setShowRules(false)} />
        {room && supabaseUserId && (
          <TableHelpModal
            isOpen={showTableHelp}
            onClose={() => setShowTableHelp(false)}
            roomId={room.roomId}
            userId={supabaseUserId}
          />
        )}
      </div>
  )
}
