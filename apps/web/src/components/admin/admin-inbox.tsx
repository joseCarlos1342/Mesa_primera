'use client'

import { Inbox } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { Tables } from '@/types/supabase'
import { createClient } from '@/utils/supabase/client'
import { Button, ButtonLink } from './ui/button'
import { EmptyState } from './ui/empty-state'
import { AdminSheet } from './ui/sheet'

type Notice = Pick<Tables<'notifications'>, 'id' | 'user_id' | 'type' | 'title' | 'body' | 'created_at' | 'read_at'>
const LIMIT = 20

// La consulta inicial puede terminar después de una entrega o lectura en tiempo real.
function merge(current: Notice[], incoming: Notice[]) {
  const rows = new Map(current.map(row => [row.id, row]))
  for (const row of incoming) {
    rows.set(row.id, { ...row, read_at: rows.get(row.id)?.read_at ?? row.read_at })
  }
  return [...rows.values()]
    .sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''))
    .slice(0, LIMIT)
}

export function AdminInbox({ userId }: { userId: string }) {
  return <PersonalInbox key={userId} userId={userId} />
}

function PersonalInbox({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const [rows, setRows] = useState<Notice[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [pending, setPending] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const unread = rows.filter(row => !row.read_at).length
  const supabase = createClient()

  const load = useCallback(async () => {
    try {
      const { data, error } = await supabase.from('notifications')
        .select('id,user_id,type,title,body,created_at,read_at')
        .eq('user_id', userId).order('created_at', { ascending: false }).limit(LIMIT)
      if (error || !data) throw error
      // El rol admin también puede consultar recibos de otros usuarios.
      const own = (data as Notice[]).filter(row => row.user_id === userId)
      setRows(current => merge(current, own))
      setStatus('ready')
    } catch {
      setStatus('error')
    }
  }, [supabase, userId])

  useEffect(() => {
    const filter = { schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` }
    const receive = ({ new: row }: { new: Notice }) => {
      if (row.user_id === userId) setRows(current => merge(current, [row]))
    }
    const channel = supabase.channel(`admin-inbox-${userId}`)
      .on('postgres_changes', { ...filter, event: 'INSERT' }, receive)
      .on('postgres_changes', { ...filter, event: 'UPDATE' }, receive)
      .subscribe((state: string) => {
        if (state === 'SUBSCRIBED') void load()
      })
    void load()
    return () => { void supabase.removeChannel(channel) }
  }, [load, supabase, userId])

  async function markRead(id: string) {
    setPending(id)
    setFailed(null)
    try {
      const { data, error } = await supabase.from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('user_id', userId).eq('id', id).is('read_at', null)
        .select('id,user_id,read_at')
      const receipts: Pick<Notice, 'id' | 'user_id' | 'read_at'>[] = data ?? []
      const confirmed = receipts.find(row => row.id === id && row.user_id === userId)
      if (error || !confirmed?.read_at) throw error
      setRows(current => current.map(row => row.id === id ? { ...row, read_at: confirmed.read_at } : row))
    } catch {
      setFailed(id)
    } finally {
      setPending(null)
    }
  }

  return (
    <>
      <Button variant="ghost" size="icon" className="relative" aria-haspopup="dialog"
        aria-label={`Avisos personales: ${unread} sin leer`} onClick={() => setOpen(true)}>
        <Inbox aria-hidden />
        {unread > 0 && (
          <span className="absolute right-0 top-0 min-w-4 rounded-full bg-adm-inverse px-1 font-mono text-xs tabular-nums text-adm-inverse-fg">
            {unread}
          </span>
        )}
      </Button>
      <AdminSheet open={open} onClose={close} title="Avisos personales" description={`Últimos ${LIMIT} avisos`}>
        {status === 'loading' && <p role="status">Cargando avisos…</p>}
        {status === 'error' && (
          <div role="alert">
            No se pudieron cargar los avisos.{' '}
            <Button onClick={() => { setStatus('loading'); void load() }}>Reintentar</Button>
          </div>
        )}
        {status === 'ready' && !rows.length && <EmptyState title="No tienes avisos" />}
        <ul className="divide-y divide-adm-line">
          {rows.map(row => (
            <li key={row.id} className="space-y-1 py-3 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
              <p className="font-semibold text-adm-fg">{row.title}</p>
              <p className="text-adm-fg-muted">{row.body}</p>
              {row.created_at && (
                <time className="font-mono text-xs tabular-nums text-adm-fg-subtle" dateTime={row.created_at}>
                  {new Date(row.created_at).toLocaleString('es-CO')}
                </time>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {row.read_at ? <span className="text-xs text-adm-fg-muted">Leído</span> : (
                  <Button disabled={pending !== null} loading={pending === row.id} onClick={() => markRead(row.id)}>
                    Marcar como leído
                  </Button>
                )}
                {row.type === 'deposit_request' && <ButtonLink href="/admin/deposits" onClick={close}>Ver depósitos</ButtonLink>}
                {row.type === 'withdrawal_request' && <ButtonLink href="/admin/withdrawals" onClick={close}>Ver retiros</ButtonLink>}
                {row.type === 'server_alert' && <ButtonLink href="/admin/server-log" onClick={close}>Ver registro del servidor</ButtonLink>}
              </div>
              {failed === row.id && !row.read_at && (
                <p role="alert" className="text-adm-danger">No se pudo confirmar la lectura. Inténtalo de nuevo.</p>
              )}
            </li>
          ))}
        </ul>
      </AdminSheet>
    </>
  )
}
