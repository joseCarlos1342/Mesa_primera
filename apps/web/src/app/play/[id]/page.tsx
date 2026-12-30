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
import { formatAmount } from '@/utils/format'

const Board = dynamic(
  () => import('../../../components/game/Board').then(mod => mod.Board),
  { ssr: false }
)

const VoiceChat = dynamic(
  () => import('@/components/VoiceChat').then(mod => mod.VoiceChat),
  { ssr: false }
)
import { DepositModal } from '@/components/game/DepositModal'
import { EMPTY_LOBBY, type WaitingRoomLobby } from '@/components/game/BrokeLobbyPanel'
import { TableHelpModal } from '@/components/game/TableHelpModal'
import { GameTransferModal } from '@/components/game/TransferModal'
import { RequirementsGate } from '@/components/game/RequirementsGate'
import { logoutOneSignalUser } from '@/components/OneSignalPushOptIn'
import { WaitingRoom } from '@/components/game/WaitingRoom'
import { TableSurface } from '@/components/game/TableSurface'
import { getPlayRoomShellClassName } from './play-room-shell'
import { readRecoveryReceipt, resolveRecoveredRoom, type RecoveredRoom, type RecoveryReceipt } from '@/app/actions/recovery'

// Cierre WebSocket con el que el servidor libera un asiento que ya no reconoce
// (ConnectionManager y AdminCommand). No implica por sí solo una expulsión.
const SEAT_RELEASED_CLOSE_CODE = 4403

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

  const [room, setRoom] = useState<Room | null>(null)
  const [error, setError] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [showRules, setShowRules] = useState(false)
  const [showDeposit, setShowDeposit] = useState(false)
  const [showTableHelp, setShowTableHelp] = useState(false)
  const [showTransfer, setShowTransfer] = useState(false)
  const [isReconnecting, setIsReconnecting] = useState(false)
  const [recovery, setRecovery] = useState<RecoveredRoom | null>(null)
  const [receipt, setReceipt] = useState<RecoveryReceipt | null>(null)
  const [recoverySecondsRemaining, setRecoverySecondsRemaining] = useState<number | null>(null)

  type RoomReferences = { room?: string; table?: string; game?: string }
  const [references, setReferences] = useState<RoomReferences>({})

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
  const [disabledChips, setDisabledChips] = useState<number[]>([])
  /** Mensaje de saldo insuficiente recibido del servidor al volver al LOBBY */
  const [insufficientBalance, setInsufficientBalance] = useState<{ required: number; current: number; message: string } | null>(null)
  /** Opción válida de juego derivada por el servidor para DECLARAR_JUEGO */
  const [validJuegoOption, setValidJuegoOption] = useState<{ hasJuego: boolean; handType: string } | null>(null)
  /** Si el servidor reabrió el Pique para que los que pasaron puedan igualar */
  const [piqueReopenActive, setPiqueReopenActive] = useState(false)
  /** Prompt de resolución inmediata: Llevo Juego / No Llevo (paso definitivo con juego en APUESTA_4_CARTAS) */
  const [pasoJuegoChoice, setPasoJuegoChoice] = useState<{ hasJuego: boolean; handType: string } | null>(null)
  /** Decisión simultánea privada de JUEGO_VALIDACION. */
  const [juegoValidation, setJuegoValidation] = useState<{ hasJuego: boolean; handType: string; minPique: number } | null>(null)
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
    if (!recovery || recovery.status === 'resumed') {
      setRecoverySecondsRemaining(null)
      return
    }

    const updateRemaining = () => {
      setRecoverySecondsRemaining(Math.max(0, Math.ceil((new Date(recovery.deadline).getTime() - Date.now()) / 1000)))
    }
    updateRemaining()
    const interval = window.setInterval(updateRemaining, 1000)
    return () => window.clearInterval(interval)
  }, [recovery])

  // ── Detección de orientación: bloquear en portrait y auto-cancelar "Listo" ──
  const [isPortrait, setIsPortrait] = useState(false)

  useEffect(() => {
    const mql = window.matchMedia('(orientation: portrait)')
    setIsPortrait(mql.matches)

    const handler = (e: MediaQueryListEvent) => setIsPortrait(e.matches)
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
  }, [])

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

  // Listen to open-recharge-modal and open-rules-modal events
  useEffect(() => {
    const handleOpenDeposit = () => setShowDeposit(true)
    const handleOpenRules = () => setShowRules(true)
    const handleOpenTableHelp = () => setShowTableHelp(true)
    const handleOpenTransfer = () => setShowTransfer(true)

    window.addEventListener('open-recharge-modal', handleOpenDeposit)
    window.addEventListener('open-rules-modal', handleOpenRules)
    window.addEventListener('open-table-help', handleOpenTableHelp)
    window.addEventListener('open-transfer-modal', handleOpenTransfer)

    return () => {
      window.removeEventListener('open-recharge-modal', handleOpenDeposit)
      window.removeEventListener('open-rules-modal', handleOpenRules)
      window.removeEventListener('open-table-help', handleOpenTableHelp)
      window.removeEventListener('open-transfer-modal', handleOpenTransfer)
    }
  }, [])

  useEffect(() => {
    if (!roomId) {
      setError('Falta el identificador de la mesa. Vuelve a elegir una mesa.')
      setLoading(false)
      return
    }
    let disposed = false
    const cancelled = () => disposed || abandonedRef.current
    let reload: ReturnType<typeof setTimeout> | undefined
    let hydration: ReturnType<typeof setTimeout> | undefined
    let retryDeadline: ReturnType<typeof setTimeout> | undefined
    let activeRoom: Room | undefined;

    const supabase = createClient()
    let account: string | undefined
    function seatReleased() {
      abandonedRef.current = true
      clearSeatSession(roomId)
      sessionStorage.setItem(`returnOnly_${roomId}`, 'released')
      setLoading(false)
      setIsReconnecting(false)
      setError('Ya no ocupas un asiento en esta mesa. Vuelve a las mesas para elegir otra.')
    }

    function accountChanged() {
      abandonedRef.current = true
      clearTimeout(reload)
      clearTimeout(hydration)
      clearTimeout(retryDeadline)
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

    let waitUntil = 0
    let waitingForRoster = false
    let rosterDeadline = 0

    // La reconexión nativa puede devolver la sala privada directamente. Leer
    // el plazo del incidente sin volver a solicitar un asiento ni reiniciar el reloj.
    async function restoreDeadline(connected: Room, retry = true) {
      const incident = await resolveRecoveredRoom(roomId).catch(() => null)
      if (cancelled() || activeRoom !== connected || !waitingForRoster) return
      if (!incident) {
        if (retry) retryDeadline = setTimeout(() => void restoreDeadline(connected, false), 2_000)
        return
      }
      if (incident.status !== 'recovery_pending' || incident.recoveredRoomId !== connected.roomId) return
      rosterDeadline = Date.parse(incident.deadline)
      setRecovery(incident)
    }

    // Al vencer el plazo el motor cierra la sala. Consultar el recibo antes
    // de interpretar ese cierre como otra caída o una pérdida del asiento.
    async function checkReceipt(id: string) {
      if (!account) return false
      const result = await readRecoveryReceipt(id, account).catch(() => null)
      if (cancelled()) return true
      if (!result) return false
      clearTimeout(reload)
      clearSeatSession(roomId)
      sessionStorage.setItem(`returnOnly_${roomId}`, 'released')
      setError('')
      setRecovery(null)
      setReceipt(result)
      setIsReconnecting(false)
      return true
    }

    async function joinRoom(retrying = false) {
      try {

        // Always fetch Supabase user for features that need it (e.g. table help requests)
        const { data: { user: sbUser }, error: userError } = await supabase.auth.getUser()
        if (cancelled()) return
        if (userError) {
          setError('No se pudo verificar tu sesión. Vuelve a intentarlo.')
          return
        }
        if (retrying && account !== sbUser?.id) return accountChanged()
        account = sbUser?.id
        if (sbUser) setSupabaseUserId(sbUser.id);

        let joinedRoom: Room | undefined;
        let nativeReconnectFailed = retrying;
        const tokenKey = `reconnectionToken_${roomId}`;
        const nickKey = `nickname_${roomId}`;

        const savedToken = sessionStorage.getItem(tokenKey);
        // Recargar una URL antigua no equivale a elegir de nuevo la mesa en el lobby.
        if (!retrying && !savedToken && sessionStorage.getItem(`returnOnly_${roomId}`) === 'released') return seatReleased()
        let nick = sessionStorage.getItem(nickKey);

        if (!retrying && savedToken) {
          if (!ownsSeat(roomId, account)) return accountChanged()
          try {
            joinedRoom = await client.reconnect(savedToken);
            if (cancelled()) {
              void joinedRoom.leave(false)
              return
            }
            // Save fresh token so subsequent reloads don't use a consumed one
            if (account) saveSeatToken(roomId, account, joinedRoom.reconnectionToken);
            // Signal that we're hydrating a reconnect — overlay shows until private-cards arrive
            setIsReconnecting(true);
            // Safety timeout: clear overlay if private-cards never arrives
            hydration = setTimeout(() => setIsReconnecting(false), 5000);
          } catch (e: unknown) {
            if (cancelled()) return
            if (typeof e === 'object' && e && 'code' in e && e.code === SEAT_RELEASED_CLOSE_CODE) return seatReleased()
            const detail = e instanceof Error ? e.message : e
            if (typeof detail !== 'string' || !/expired|invalid/.test(detail)) {
              console.warn('Fallo al reconectar:', detail)
            }
            sessionStorage.setItem(`returnOnly_${roomId}`, 'released')
            sessionStorage.removeItem(tokenKey);
            nativeReconnectFailed = true;
          }
        }

        if (!joinedRoom) {
          let recovered = nativeReconnectFailed ? await resolveRecoveredRoom(roomId) : null
          if (cancelled()) return
          let recentSeat = false
          const recoveryLookupDone = nativeReconnectFailed
          // Sync with Supabase session first
          let avatarUrl = sessionStorage.getItem(`avatarUrl_${roomId}`);
          if (!avatarUrl) {
            avatarUrl = localStorage.getItem('avatarUrl') || 'as-oros';
          }

          if (sbUser && !recovered) {
            // Fetch real balance from wallets table
            const { data: wallet, error: walletError } = await supabase
              .from('wallets')
              .select('balance_cents')
              .eq('user_id', sbUser.id)
              .single()

            if (cancelled()) return
            if (walletError || !Number.isSafeInteger(wallet?.balance_cents)) {
              setError('No se pudo verificar el saldo. Vuelve a intentarlo.')
              return
            }
            const balance = wallet.balance_cents
            // Una pestaña nueva puede no tener token. Antes de exigir el
            // mínimo, comprobar si la apuesta ya salió de una plaza reservada.
            if (balance < 5_000_000 && !nativeReconnectFailed) {
              recovered = await resolveRecoveredRoom(roomId)
              if (cancelled()) return
              if (!recovered) {
                if (await checkReceipt(roomId)) return
                // El motor sigue activo durante un corte de red sin incidente de recuperación.
                // La señal de presencia solo permite pedir el regreso, nunca crear otro asiento.
                const { data, error } = await supabase.rpc('has_my_recent_table_seat', { p_room_id: roomId })
                if (cancelled()) return
                if (error || data !== true) {
                  setError(error ? 'No se pudo verificar tu asiento. Vuelve a intentarlo.'
                    : 'Fondos insuficientes. Se requiere un saldo mínimo de $50,000 para entrar a una mesa. Por favor, recargue su cuenta.')
                  return
                }
                recentSeat = true
              }
            }
            sessionStorage.setItem(`chips_${roomId}`, balance.toString())

            if (!nick && sbUser.user_metadata?.username) {
              nick = sbUser.user_metadata.username
              sessionStorage.setItem(nickKey, nick!)
            }
          }

          if (recovered?.status === 'recovery_pending' && new Date(recovered.deadline).getTime() <= Date.now()) {
            if (await checkReceipt(recovered.recoveredRoomId)) return
            setRecovery(recovered)
            setIsReconnecting(true)
            return
          }
          if (recovered) {
            setRecovery(recovered)
            setIsReconnecting(true)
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
          if (cancelled()) return
          if (sessionError) {
            setError('No se pudo verificar tu sesión. Vuelve a intentarlo.')
            return
          }
          if (session?.user.id !== account) return accountChanged()
          const joinOptions = {
            returnOnly: nativeReconnectFailed || recentSeat || Boolean(recovered),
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
            if (cancelled()) return
            if (!recovered && !retrying && originalJoinError instanceof Error &&
                /room.*(not found|doesn.t exist|not available)/i.test(originalJoinError.message) &&
                await checkReceipt(roomId)) return
            // El servidor puede tardar en publicar la sala o en retomar el
            // permiso anterior. Solo reintentar el asiento del titular.
            if (nativeReconnectFailed && account && originalJoinError instanceof Error
                && /room.*(not found|doesn.t exist|not available)|network|fetch|connection|timeout|unavailable|ECONNREFUSED/i.test(originalJoinError.message)) {
              if (!waitUntil) waitUntil = Date.now() + 120_000
              if (Date.now() < waitUntil) {
                setIsReconnecting(true)
                reload = setTimeout(() => { if (!cancelled()) void joinRoom(true) }, 2_000)
                return
              }
            }
            if (recovered || recoveryLookupDone) throw originalJoinError

            recovered = await resolveRecoveredRoom(roomId)
            if (cancelled() || !recovered) throw originalJoinError

            if (recovered.status === 'recovery_pending' && new Date(recovered.deadline).getTime() <= Date.now()) {
              if (await checkReceipt(recovered.recoveredRoomId)) return
              setRecovery(recovered)
              setIsReconnecting(true)
              return
            }

            setRecovery(recovered)
            setIsReconnecting(true)
            joinedRoom = await client.joinById(recovered.recoveredRoomId, { ...joinOptions, returnOnly: true })
          }

          if (cancelled()) {
            void joinedRoom.leave(false)
            return
          }
          waitingForRoster = recovered?.status === 'recovery_pending'
          if (recovered && waitingForRoster) rosterDeadline = Date.parse(recovered.deadline)
          // Guardar el token para permitir reconexiones si se recarga la página (F5)
          if (account) saveSeatToken(roomId, account, joinedRoom.reconnectionToken);
        }

        // Un único mecanismo de recuperación impide reenviar apuestas encoladas por el SDK.
        joinedRoom.reconnection.enabled = false
        activeRoom = joinedRoom;
        setRoom(joinedRoom)

        function handleDisconnect(code: number) {
          setRecovery(null)
          // El motor cierra con 4000 la pestaña a la que sustituyó otra conexión.
          if (code === SEAT_RELEASED_CLOSE_CODE || code === 4000 || code === 1000) return seatReleased()
          setError('')
          setIsReconnecting(true)
          reload = setTimeout(() => {
            window.location.reload()
          }, 3000)
        }

        joinedRoom.onLeave((code) => {
          if (cancelled() || activeRoom !== joinedRoom) return
          activeRoom = undefined
          clearTimeout(hydration)
          clearTimeout(retryDeadline)
          setRoom(null)
          setMyCards('')
          if (!waitingForRoster) return handleDisconnect(code)
          void checkReceipt(joinedRoom.roomId).then(confirmed => {
            if (confirmed || cancelled() || (rosterDeadline && Date.now() >= rosterDeadline)) return
            handleDisconnect(code)
          })
        })

        joinedRoom.onError((code, message) => {
          if (cancelled() || activeRoom !== joinedRoom) return
          console.error('Colyseus Error [%s]: %s', code, message)
          setError(message || 'Ocurrió un error inesperado al conectar al servidor.')
        })

        // State Listeners
        joinedRoom.onStateChange((state: any) => {
          if (cancelled() || activeRoom !== joinedRoom) return
          if (state.recoveryLocked === true) {
            if (!waitingForRoster) {
              waitingForRoster = true
              void restoreDeadline(joinedRoom)
            }
            clearTimeout(hydration)
            setIsReconnecting(true)
          } else if (waitingForRoster && state.recoveryLocked === false) {
            waitingForRoster = false
            clearTimeout(retryDeadline)
            setRecovery(null)
            setIsReconnecting(false)
          }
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
              rechargeWaitVoting: Boolean(state.rechargeWaitVoting),
              rechargeWaitVoteDeadline: state.rechargeWaitVoteDeadline ?? 0,
              rechargeWaitTargetIds: state.rechargeWaitTargetIds ? String(state.rechargeWaitTargetIds).split(',').filter(Boolean) : [],
              rechargeWaitVotesWait: state.rechargeWaitVotesWait ?? 0,
              rechargeWaitVotesNoWait: state.rechargeWaitVotesNoWait ?? 0,
              rechargeWaitVotersTotal: state.rechargeWaitVotersTotal ?? 0,
              rechargeWaitMinutes: state.rechargeWaitMinutes ?? 0,
              rechargeWaitUntil: state.rechargeWaitUntil ?? 0,
            },
          })

          // Limpiar alerta de saldo insuficiente cuando sale de LOBBY (nueva partida iniciada)
          if (state.phase !== 'LOBBY') {
            setInsufficientBalance(null);
          }
          // If reconnecting into LOBBY/STARTING, no private-cards will arrive — clear overlay
          if (state.phase === 'LOBBY' || state.phase === 'STARTING') {
            setIsReconnecting(false);
          }
          const prevPhase = prevPhaseRef.current;
          prevPhaseRef.current = state.phase;
          // Limpiar opción de juego solo al salir de DECLARAR_JUEGO o volver a LOBBY
          // (evita borrar un mensaje privado que llega antes del patch de cambio de fase).
          if (state.phase === 'LOBBY' && prevPhase !== 'LOBBY') setReferences(prev => ({ ...prev, game: undefined }))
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
          setMyCards(cards.join(','));
          // Las cartas pueden llegar antes de la confirmación del último asiento.
          if (!waitingForRoster) setIsReconnecting(false);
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
        listen("room-references", (value: RoomReferences) => setReferences(value))
        listen("room-config", (config: { disabledChips?: number[]; references?: RoomReferences }) => {
          if (config.references) setReferences(config.references)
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

        // Saldo insuficiente al volver al LOBBY — el jugador debe recargar
        listen("insufficient-balance", (data: any) => {
          setInsufficientBalance(data);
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
          sessionStorage.removeItem(`reconnectionToken_${roomId}`);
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
        joinedRoom.send('request-resync');

      } catch (err: any) {
        if (cancelled()) return
        console.error('Join Error:', err)
        setError(err.message || 'Error al conectar con la sala')
      } finally {
        if (!cancelled()) setLoading(false)
      }
    }

    // El segundo montaje de React debe poder cancelar y sustituir el primero.
    const start = window.setTimeout(joinRoom, 300)
    return () => {
      disposed = true
      subscription.unsubscribe()
      window.clearTimeout(start)
      clearTimeout(reload)
      clearTimeout(hydration)
      clearTimeout(retryDeadline)
      // Si el jugador ya abandonó explícitamente, no hacer nada (ya se limpió)
      if (abandonedRef.current) return;
      // Desmontaje no intencional (navegación, refresh): NO borrar el token
      // para permitir auto-reconexión desde el lobby.
      // Dejar que el WebSocket se cierre naturalmente (code != 1000)
      // para que el servidor otorgue período de gracia.
      if (activeRoom) {
        activeRoom.leave(false);
      }
    }
  }, [roomId, router])

  if (loading) {
    return (
      <div role="status" className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden" style={{ backgroundColor: '#120806' }}>
        <TableSurface />
        <Loader2 className="relative z-10 mb-4 h-10 w-10 text-brand-gold motion-safe:animate-spin" aria-hidden="true" />
        <h2 className="relative z-10 px-6 text-center font-display text-[1.75rem] font-bold text-text-premium">Sentándote a la mesa…</h2>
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
            onClick={() => {
              sessionStorage.removeItem(`reconnectionToken_${roomId}`);
              router.push('/lobby');
            }}
            className="mt-7 inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-lg bg-brand-gold px-6 text-lg font-bold text-[#0a0a0a] transition-colors hover:bg-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            Volver a las mesas
          </button>
        </div>
      </div>
    )
  }

  if (receipt || (isReconnecting && recovery?.status === 'recovery_pending' && recoverySecondsRemaining === 0)) {
    function exitRecovery(href: '/wallet/history' | '/lobby') {
      abandonedRef.current = true
      void room?.leave(false)
      router.push(href)
    }
    return (
      <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-surface-wood p-4">
        <TableSurface />
        <section className="relative z-10 w-full max-w-md rounded-xl border border-border-brass bg-surface-wood p-6 text-center">
          <div role="status">
            <h1 className="font-display text-3xl font-bold text-text-premium">
              {receipt ? 'Partida cancelada' : 'Terminó la espera'}
            </h1>
            <p className="mt-3 text-lg leading-relaxed text-text-premium">
              {receipt
                ? 'No todos los jugadores volvieron a tiempo.'
                : 'El plazo de recuperación terminó. Consulta el historial de movimientos para comprobar tu saldo.'}
            </p>
            {receipt?.refundCents && (
              <p className="mt-2 text-lg font-semibold text-brand-gold-light">
                Te devolvimos ${formatAmount(receipt.refundCents)} a tu billetera.
              </p>
            )}
          </div>
          <div className="mt-6 grid gap-3">
            <button type="button" onClick={() => exitRecovery('/wallet/history')}
              className="min-h-14 rounded-lg bg-brand-gold px-4 text-lg font-bold text-text-on-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-gold">
              Ver movimientos
            </button>
            <button type="button" onClick={() => exitRecovery('/lobby')}
              className="min-h-14 rounded-lg border border-border-brass px-4 text-lg font-semibold text-text-premium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-gold">
              Volver a las mesas
            </button>
          </div>
        </section>
      </main>
    )
  }

  if (isReconnecting && !room && !recovery) {
    return <ReconnectOverlay isVisible message="Sincronizando tu mesa..." />
  }

  function leaveTable() {
    if (abandonedRef.current) return;
    abandonedRef.current = true;
    clearSeatSession(roomId);
    if (room) {
      room.send('abandon');
      room.leave(true);
    }
    router.push('/lobby');
  }

  return (
    <div className={getPlayRoomShellClassName(phase)}>

        {/* ── ORIENTATION WARNING (global, cubre LOBBY y GAME) ── */}
      {isPortrait && (
        <div role="dialog" aria-modal="true" aria-labelledby="gira-titulo" className="fixed inset-0 z-[1000] flex flex-col items-center justify-center bg-[#0a0a0a] p-8 text-center">
          <span aria-hidden="true" className="mb-6 flex h-20 w-20 items-center justify-center rounded-full border border-[#8b6b2e] bg-[#0a2c20] text-brand-gold-light">
            <RotateCcw className="h-10 w-10" />
          </span>
          <h2 id="gira-titulo" className="font-display text-[2rem] font-bold leading-tight text-text-premium">Gira tu teléfono</h2>
          <p className="mt-3 max-w-xs text-lg leading-relaxed text-[#d9d3bf]">
            La mesa de Primera Riverada se juega en horizontal, para que veas a todos los jugadores.
          </p>
        </div>
      )}

      {/* HEADER */}
      <GameHeader tableCode={references.table ?? references.room} handCode={phase === 'LOBBY' ? undefined : references.game} onMenuClick={leaveTable} />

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
                    {bandaEvent.winnerNickname} +${formatAmount(bandaEvent.totalBanda)}
                  </span>
                  <span className="text-[11px] md:text-xs text-[#a8c2ad] font-medium">
                    ${formatAmount(bandaEvent.bandaPerPlayer)} × {bandaEvent.details?.length || 0} jugador(es)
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
            onRecharge={() => setShowDeposit(true)}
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
      <ReconnectOverlay
        isVisible={isReconnecting}
        message={recovery
          ? `Recuperando tu mesa... ${recovery.status === 'resumed' ? 'La mesa se reanudó.' : 'Esperando a los demás jugadores.'}${recoverySecondsRemaining !== null ? ` Tiempo restante: ${Math.floor(recoverySecondsRemaining / 60)}:${String(recoverySecondsRemaining % 60).padStart(2, '0')}.` : ''}`
          : 'Sincronizando tu mesa...'}
      />
      <DepositModal
        isOpen={showDeposit}
        onClose={() => setShowDeposit(false)}
        // El servidor verifica la solicitud en la base antes de cambiar el estado.
        onSubmitted={() => room?.send('broke-choice', { choice: 'recharge_submitted' })}
      />
      <GameTransferModal
        key={supabaseUserId}
        senderId={supabaseUserId}
        isOpen={showTransfer && !!supabaseUserId}
        onClose={() => setShowTransfer(false)}
        room={room}
        myChips={players.find(p => p.id === room?.sessionId)?.chips ?? 0}
      />
        {room && supabaseUserId && (
          <TableHelpModal
            isOpen={showTableHelp}
            onClose={() => setShowTableHelp(false)}
            roomId={roomId}
            userId={supabaseUserId}
          />
        )}
      </div>
  )
}
