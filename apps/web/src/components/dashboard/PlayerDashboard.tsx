'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, BarChart3, Play, Gift, ReceiptText, RotateCw } from 'lucide-react'
import { getWalletData } from '@/app/actions/wallet'
import type { PlayerStats } from '@/app/actions/stats'
import landing from '@/components/landing/landing.module.css'
import { TransactionModal } from '../wallet/TransactionModal'
import { CommunityPanel } from '../player/community'
import { BalancePanel } from '../player/BalancePanel'
import { BugReport } from '../player/bug-report'
import { EmptyState, RowList, Section, Skeleton, playerButton, playerTextLink } from '../player/PlayerUI'
import { TransactionRow, type PlayerTransaction } from '../player/transactions'
import { BetaGuide } from './beta-guide'

interface WalletSnapshot {
  readonly wallet: { readonly balance_cents?: number | null } | null
  readonly transactions: readonly PlayerTransaction[]
}

interface PlayerDashboardProps {
  readonly initialAccessError?: string
  readonly initialData?: WalletSnapshot | null
  readonly stats?: Pick<PlayerStats, 'games_played' | 'games_won' | 'current_streak'> | null
}

type WalletState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly accessError?: string }
  | { readonly status: 'ready'; readonly snapshot: WalletSnapshot }

/** Solo un saldo numérico y finito es un dato válido; el cero confirmado sí lo es. */
function normalizeSnapshot(value: unknown): WalletSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as { wallet?: { balance_cents?: unknown } | null; transactions?: unknown }
  const balance = candidate.wallet?.balance_cents
  if (typeof balance !== 'number' || !Number.isFinite(balance)) return null
  return {
    wallet: candidate.wallet as WalletSnapshot['wallet'],
    transactions: Array.isArray(candidate.transactions) ? (candidate.transactions as PlayerTransaction[]) : [],
  }
}

function readBalance(snapshot: WalletSnapshot): number | null {
  const balance = snapshot.wallet?.balance_cents
  return typeof balance === 'number' && Number.isFinite(balance) ? balance : null
}

export function PlayerDashboard({ initialData, initialAccessError, stats }: PlayerDashboardProps) {
  const [state, setState] = useState<WalletState>(() => {
    if (initialAccessError) return { status: 'error', accessError: initialAccessError }
    const snapshot = normalizeSnapshot(initialData)
    return snapshot ? { status: 'ready', snapshot } : { status: 'loading' }
  })
  const [selectedTx, setSelectedTx] = useState<PlayerTransaction | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const latestRequest = useRef(0)
  const isRequesting = useRef(false)

  const load = useCallback(async () => {
    if (isRequesting.current) return
    isRequesting.current = true
    const requestId = ++latestRequest.current
    setState({ status: 'loading' })

    try {
      const result = await getWalletData()
      if (requestId !== latestRequest.current) return
      if (result.betaAccessDenied) {
        setState({ status: 'error', accessError: result.error })
        return
      }
      const snapshot = 'error' in result ? null : normalizeSnapshot(result)
      setState(snapshot ? { status: 'ready', snapshot } : { status: 'error' })
    } catch {
      if (requestId === latestRequest.current) setState({ status: 'error' })
    } finally {
      if (requestId === latestRequest.current) isRequesting.current = false
    }
  }, [])

  useEffect(() => {
    const snapshot = normalizeSnapshot(initialData)
    if (initialAccessError) {
      setState({ status: 'error', accessError: initialAccessError })
    } else if (snapshot) {
      setState({ status: 'ready', snapshot })
    } else {
      void load()
    }
    return () => {
      // Invalida la respuesta pendiente para que no actualice un componente desmontado.
      latestRequest.current += 1
      isRequesting.current = false
    }
  }, [initialData, initialAccessError, load])

  const handleTxClick = (tx: PlayerTransaction) => {
    setSelectedTx(tx)
    setIsModalOpen(true)
  }

  const accessError = state.status === 'error' ? state.accessError : undefined
  const snapshot = state.status === 'ready' ? state.snapshot : null
  const balance = snapshot ? readBalance(snapshot) : null
  const recent = (snapshot?.transactions ?? []).slice(0, 3)
  const welcomeId = snapshot?.transactions.find(tx => tx.type === 'demo_welcome')?.id

  const balanceActions = (
    <>
      <Link href="/lobby" className={`${playerButton.primary} w-full`}>
        <Play className="h-5 w-5 fill-current" aria-hidden="true" />
        Jugar ahora
      </Link>
      <Link href="/wallet/recharge" className={`${playerButton.secondary} mt-3 w-full text-center`}>
        <Gift className="hidden h-5 w-5 sm:block" aria-hidden="true" />
        {snapshot?.transactions.some(tx => tx.type === 'demo_recharge') ? 'Ver recibo de recarga' : 'Recargar fichas demo'}
      </Link>
    </>
  )

  return (
    <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-14">
      <div className="min-w-0 space-y-10">
        <div className="mb-4">
          <div className="flex items-center justify-between">
            <h1 className="font-display text-[2.125rem] font-bold leading-tight lg:text-[2.75rem]">Inicio</h1>
            <BugReport key={welcomeId} origin="Inicio" />
          </div>
          {welcomeId && <BetaGuide key={welcomeId} welcomeId={welcomeId} />}
        </div>
        <CommunityPanel />
        {snapshot && balance !== null ? (
          <BalancePanel
            cents={balance}
            note={(
              <>
                Solo para jugar en Beta 1. Sin valor en dinero.{' '}
                <Link href="/rules#tiempo-y-dinero" className={playerTextLink}>Ver límites de la beta</Link>
              </>
            )}
          >
            {balanceActions}
          </BalancePanel>
        ) : (
          <section
            aria-label="Tus fichas demo"
            className={`${landing.felt} ${landing.rim} overflow-hidden rounded-xl px-6 pb-6 pt-7 sm:px-9 sm:pb-8 sm:pt-9`}
          >
            <p className="text-lg font-semibold text-[#d9d3bf]">Tus fichas demo</p>
            {state.status === 'loading' ? (
              <div className="mt-2" aria-busy="true" aria-label="Cargando saldo">
                <Skeleton className="h-12 w-40" />
              </div>
            ) : (
              <div role="alert" className="mt-3 rounded-lg border border-[#e74c3c]/70 bg-[#0a0a0a]/40 px-4 py-3">
                <p className="flex items-start gap-2 text-base font-semibold leading-snug text-[#f6d5d0]">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                  {accessError ?? 'No pudimos cargar tu saldo ni tus movimientos.'}
                </p>
                <button
                  type="button"
                  onClick={() => void load()}
                  className={`${playerButton.secondary} mt-3 min-h-12 px-4 text-base`}
                >
                  <RotateCw className="h-5 w-5" aria-hidden="true" />
                  Reintentar
                </button>
              </div>
            )}
            {state.status === 'error' && !accessError && <div className="mt-7">{balanceActions}</div>}
          </section>
        )}

        <Section
          id="inicio-juego"
          title="Tu juego"
          aside={
            <Link href="/stats" className={playerTextLink}>
              Estadísticas
            </Link>
          }
        >
          {stats ? (
            <dl className="mt-4 grid grid-cols-3 divide-x divide-[#8b6b2e]/35">
              <StatCell label="Partidas" value={stats.games_played} />
              <StatCell label="Ganadas" value={stats.games_won} />
              <StatCell label="Racha" value={stats.current_streak} />
            </dl>
          ) : (
            <Link
              href="/stats"
              className="mt-4 flex min-h-14 items-center gap-3 rounded-lg text-lg text-[#d9d3bf] transition-colors hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
            >
              <BarChart3 className="h-6 w-6 text-[#c5a059]" aria-hidden="true" />
              Juega tu primera partida y aquí verás tus números.
            </Link>
          )}
        </Section>
      </div>

      <Section
        id="inicio-movimientos"
        title="Últimos movimientos"
        aside={
          <Link href="/wallet/history" className={playerTextLink}>
            Ver todo
          </Link>
        }
      >
        {state.status === 'loading' ? (
          <div className="mt-2 space-y-5 py-3" data-testid="dashboard-loading">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-4">
                <Skeleton className="h-11 w-11" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3.5 w-1/3" />
                </div>
              </div>
            ))}
          </div>
        ) : state.status === 'error' ? (
          <p className="mt-2 py-3 text-base leading-relaxed text-[#bdb7a6]">
            No pudimos cargar tus movimientos. Usa «Reintentar» para volver a intentarlo.
          </p>
        ) : recent.length > 0 ? (
          <RowList label="Últimos movimientos">
            {recent.map((tx) => (
              <li key={tx.id}>
                <TransactionRow tx={tx} onSelect={handleTxClick} />
              </li>
            ))}
          </RowList>
        ) : (
          <EmptyState
            icon={ReceiptText}
            title="Aún no tienes movimientos"
            text="Aquí verás tus abonos de fichas demo."
          />
        )}
      </Section>

      <TransactionModal transaction={selectedTx} isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </div>
  )
}

function StatCell({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <div className="px-3 py-1 text-center first:pl-0 last:pr-0">
      <dt className="text-base text-[#bdb7a6]">{label}</dt>
      <dd className="mt-1 font-mono text-[1.75rem] font-medium leading-none text-text-premium tabular-nums">{value}</dd>
    </div>
  )
}
