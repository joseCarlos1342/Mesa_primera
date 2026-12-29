"use client";

import { useState, useEffect, useRef } from "react";
import { Lock, Shield } from "lucide-react";
import { Badge, CountBadge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input, Select, Textarea } from "./ui/field";
import { AdminSheet } from "./ui/sheet";
import { createSanction, revokeSanction, getActiveSanctions, type SanctionRecord, type SanctionInput, type SanctionType } from "@/app/actions/admin-sanctions";
import { useRouter } from "next/navigation";

const SANCTION_LABELS: Record<string, string> = {
  full_suspension: 'Suspensión Total',
  game_suspension: 'Suspensión de Juego',
  permanent_ban: 'Veto Permanente',
};

const SANCTION_OPTIONS: Array<{ value: SanctionType; label: string; desc: string }> = [
  { value: 'game_suspension', label: 'Suspensión de Juego', desc: 'No puede unirse a mesas' },
  { value: 'full_suspension', label: 'Suspensión Total', desc: 'No puede iniciar sesión' },
  { value: 'permanent_ban', label: 'Veto Permanente', desc: 'Acceso bloqueado indefinidamente' },
]

type UserBanControlProps = {
  userId: string
  isBanned: boolean
  userName: string
  layout?: 'default' | 'mobile-split'
}

export function UserBanControl(props: UserBanControlProps) {
  return <UserSanctions key={props.userId} {...props} />
}

function UserSanctions({ userId, isBanned, userName, layout = 'default' }: UserBanControlProps) {
  const [loading, setLoading] = useState(false);
  const [sanctions, setSanctions] = useState<SanctionRecord[]>([]);
  const sanctionsVersion = useRef(0)
  const [showPanel, setShowPanel] = useState(false);
  const [isMounted, setIsMounted] = useState(false)
  const [panelMode, setPanelMode] = useState<'active' | 'create'>('active')
  const [sanctionType, setSanctionType] = useState<SanctionType>('game_suspension')
  const [sanctionReason, setSanctionReason] = useState('')
  const [sanctionDuration, setSanctionDuration] = useState('7')
  const [sanctionDurationUnit, setSanctionDurationUnit] = useState<'days' | 'months'>('days')
  const [result, setResult] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const router = useRouter();

  const hasSanctions = sanctions.length > 0;

  useEffect(() => {
    setIsMounted(true)
  }, [])

  useEffect(() => {
    if (!showPanel) return
    let active = true
    const version = sanctionsVersion.current
    getActiveSanctions(userId).then(items => {
      if (active && version === sanctionsVersion.current) setSanctions(items)
    }).catch(() => {
      if (active && version === sanctionsVersion.current) setResult({ type: 'error', message: 'No se pudieron consultar las sanciones.' })
    })
    return () => { active = false }
  }, [showPanel, userId]);

  function openPanel(mode: 'active' | 'create') {
    setPanelMode(mode)
    setShowPanel(true)
    setResult(null)
  }

  function handleClosePanel() {
    if (loading) return
    setShowPanel(false)
    setResult(null)
  }

  async function handleCreateSanction() {
    const durationNum = Number(sanctionDuration)
    if (sanctionType !== 'permanent_ban' &&
        (!Number.isInteger(durationNum) || durationNum < 1 || durationNum > 365)) {
      setResult({ type: 'error', message: 'La duración debe ser un entero entre 1 y 365.' })
      return
    }

    setLoading(true);
    try {
      let expiresAt: string | undefined
      if (sanctionType !== 'permanent_ban') {
        const ms = sanctionDurationUnit === 'months'
          ? durationNum * 30 * 24 * 60 * 60 * 1000
          : durationNum * 24 * 60 * 60 * 1000
        expiresAt = new Date(Date.now() + ms).toISOString()
      }

      const input: SanctionInput = {
        userId,
        sanctionType,
        reason: sanctionReason.trim(),
        expiresAt,
      }

      const { sanction } = await createSanction(input);
      sanctionsVersion.current++
      const refreshed = await getActiveSanctions(userId).catch(() => null)
      if (refreshed) setSanctions(refreshed)
      else if (sanction) setSanctions(previous => [sanction, ...previous.filter(item => item.id !== sanction.id)])
      setPanelMode('active')
      setResult({ type: 'success', message: 'Sanción aplicada exitosamente' })
      router.refresh();
    } catch (e: any) {
      setResult({ type: 'error', message: `Error: ${e.message}` })
    } finally {
      setLoading(false);
    }
  }

  async function handleRevoke(sanctionId: string) {
    if (!confirm('¿Revocar esta sanción?')) return;
    setLoading(true);
    try {
      await revokeSanction(sanctionId);
      sanctionsVersion.current++
      setSanctions(prev => prev.filter(s => s.id !== sanctionId));
      const refreshed = await getActiveSanctions(userId).catch(() => null)
      if (refreshed) setSanctions(refreshed.filter(s => s.id !== sanctionId))
      router.refresh();
    } catch (e: any) {
      setResult({ type: 'error', message: `Error: ${e.message}` })
    } finally {
      setLoading(false);
    }
  }

  const split = layout === 'mobile-split'

  return (
    <>
      <div className={split ? 'contents' : 'flex items-center gap-1.5'}>
        <Button size={split ? 'md' : 'sm'} variant={split ? 'secondary' : 'ghost'} onClick={() => openPanel('active')} disabled={loading} icon={<Shield aria-hidden />} className={split ? 'w-full' : undefined}>
          <span>Sanciones</span>
          {hasSanctions ? <CountBadge count={sanctions.length} tone="danger" /> : null}
        </Button>
        <Button size={split ? 'md' : 'sm'} variant={split ? 'secondary' : 'ghost'} onClick={() => openPanel('create')} disabled={loading || isBanned} icon={<Lock aria-hidden />} className={split ? 'w-full hover:text-adm-danger' : 'hover:text-adm-danger'}>
          Sancionar
        </Button>
      </div>

      <AdminSheet
        open={showPanel && isMounted}
        onClose={handleClosePanel}
        title={userName}
        description="Moderación"
        footer={
          panelMode === 'create' ? (
            <>
              <Button onClick={handleClosePanel}>Cancelar</Button>
              <Button variant="danger" onClick={handleCreateSanction} disabled={loading || !sanctionReason.trim()} loading={loading}>
                Aplicar
              </Button>
            </>
          ) : undefined
        }
      >
        <div role="group" aria-label="Moderación" className="mb-4 grid grid-cols-2 gap-1 rounded-[6px] border border-adm-line-strong p-0.5">
          {(['active', 'create'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={panelMode === mode}
              onClick={() => setPanelMode(mode)}
              className={`h-9 rounded-[4px] text-[13px] font-medium transition-colors ${panelMode === mode ? 'bg-adm-hover text-adm-fg' : 'text-adm-fg-muted hover:text-adm-fg'}`}
            >
              {mode === 'active' ? 'Sanciones' : 'Sancionar'}
            </button>
          ))}
        </div>

        {result ? (
          <div
            role={result.type === 'error' ? 'alert' : 'status'}
            className={`mb-4 rounded-[6px] border px-3 py-2.5 text-[13px] text-adm-fg ${
              result.type === 'success' ? 'border-adm-success/30 bg-adm-success/10' : 'border-adm-danger/30 bg-adm-danger/10'
            }`}
          >
            {result.message}
          </div>
        ) : null}

        {panelMode === 'active' ? (
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-adm-fg">Sanciones activas</p>
            {sanctions.length === 0 ? (
              <p className="rounded-[6px] border border-adm-line bg-adm-surface-2 px-3 py-3 text-[13px] text-adm-fg-muted">Sin sanciones activas</p>
            ) : (
              <ul className="divide-y divide-adm-line rounded-[6px] border border-adm-line">
                {sanctions.map((sanction) => (
                  <li key={sanction.id} className="flex items-start justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <Badge tone="danger">{SANCTION_LABELS[sanction.sanction_type] || sanction.sanction_type}</Badge>
                      <p className="mt-1.5 text-[13px] text-adm-fg">{sanction.display_reference && `${sanction.display_reference} · `}{sanction.reason}</p>
                      {sanction.expires_at ? (
                        <p className="mt-0.5 text-[12px] text-adm-fg-muted">
                          Expira: {new Date(sanction.expires_at).toLocaleDateString('es-CO', { dateStyle: 'medium' })}
                        </p>
                      ) : null}
                    </div>
                    <Button size="sm" onClick={() => handleRevoke(sanction.id)} disabled={loading}>
                      Revocar
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            <fieldset className="space-y-2">
              <legend className="text-[13px] font-medium text-adm-fg">Tipo de sanción</legend>
              {SANCTION_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={sanctionType === option.value}
                  onClick={() => setSanctionType(option.value)}
                  className={`w-full rounded-[6px] border px-3 py-2.5 text-left transition-colors ${
                    sanctionType === option.value ? 'border-adm-inverse bg-adm-hover ring-1 ring-adm-inverse' : 'border-adm-line-strong hover:bg-adm-hover'
                  }`}
                >
                  <p className="text-[13px] font-medium text-adm-fg">{option.label}</p>
                  <p className="text-[12px] text-adm-fg-muted">{option.desc}</p>
                </button>
              ))}
            </fieldset>

            {sanctionType !== 'permanent_ban' ? (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor={`sanction-duration-${userId}`} className="block text-[13px] font-medium text-adm-fg">Duración</label>
                  <Input id={`sanction-duration-${userId}`} type="number" min="1" max="365" value={sanctionDuration} onChange={(event) => setSanctionDuration(event.target.value)} className="font-mono" />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={`sanction-unit-${userId}`} className="block text-[13px] font-medium text-adm-fg">Unidad</label>
                  <Select id={`sanction-unit-${userId}`} value={sanctionDurationUnit} onChange={(event) => setSanctionDurationUnit(event.target.value as 'days' | 'months')}>
                    <option value="days">Días</option>
                    <option value="months">Meses</option>
                  </Select>
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={`sanction-reason-${userId}`} className="block text-[13px] font-medium text-adm-fg">Motivo</label>
              <Textarea
                id={`sanction-reason-${userId}`}
                value={sanctionReason}
                onChange={(event) => {
                  setSanctionReason(event.target.value)
                  setResult(null)
                }}
                placeholder="Describe el motivo de la sanción..."
                rows={3}
                className="resize-none"
              />
            </div>
          </div>
        )}
      </AdminSheet>
    </>
  );
}
