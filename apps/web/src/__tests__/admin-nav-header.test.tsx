/**
 * Navegación del admin: marca a /admin, Broadcast como acción de la barra superior,
 * volver en subrutas y sin enlaces redundantes al panel en páginas de primer nivel.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AdminInbox } from '@/components/admin/admin-inbox'
import { createClient } from '@/utils/supabase/client'
import { createClient as serverClient } from '@/utils/supabase/server'
import fs from 'fs'
import path from 'path'
import { cookies } from 'next/headers'
import { getAdminNavCounts } from '@/app/actions/admin-nav'
import { usePathname, useRouter } from 'next/navigation'

jest.mock('next/navigation', () => ({ usePathname: jest.fn(), useRouter: jest.fn(), redirect: (url: string) => { throw new Error('redirect ' + url) } }))
jest.mock('next/headers', () => ({ cookies: jest.fn().mockResolvedValue({ get: () => undefined }) }))
jest.mock('@/utils/supabase/client', () => ({ createClient: jest.fn() }))
jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn().mockResolvedValue({ auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin' } } }) } }),
}))
jest.mock('@/app/actions/admin-nav', () => ({ getAdminNavCounts: jest.fn().mockResolvedValue({ deposits: 2 }) }))
jest.mock('@/components/OneSignalPushOptIn', () => ({ OneSignalPushOptIn: () => null, logoutOneSignalUser: jest.fn() }))
jest.mock('@/app/(auth)/auth-actions', () => ({ signOut: jest.fn() }))

async function renderLayout(pathname: string) {
  jest.mocked(usePathname).mockReturnValue(pathname)
  jest.mocked(useRouter).mockReturnValue({ push: jest.fn() } as never)
  const { default: AdminLayout } = await import('@/app/(admin)/admin/layout')
  const layout = await AdminLayout({ children: <p>contenido</p> })
  return act(async () => render(layout))
}

describe('Admin layout', () => {
  const unsubscribe = jest.fn()
  let notify: (event: string, session: { user: { id: string } } | null) => void

  beforeEach(() => {
    unsubscribe.mockClear()
    const client = {
      auth: {
        onAuthStateChange: (fn: typeof notify) => {
          notify = fn
          return { data: { subscription: { unsubscribe } } }
        },
      },
      from: jest.fn().mockReturnThis(), select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(), limit: jest.fn().mockResolvedValue({ data: [] }),
      channel: jest.fn().mockReturnThis(), on: jest.fn().mockReturnThis(),
      subscribe: jest.fn().mockReturnThis(), removeChannel: jest.fn(),
    }
    jest.mocked(createClient).mockReturnValue(client as never)
  })

  it.each([
    { data: { user: null }, error: null },
    { data: { user: { id: 'antiguo' } }, error: new Error('sesión inválida') },
  ])('redirige antes de montar el panel si falla la identidad (%#)', async result => {
    jest.mocked(serverClient).mockResolvedValueOnce({ auth: { getUser: async () => result } } as never)
    await expect(renderLayout('/admin')).rejects.toThrow('redirect /login/admin')
    expect(screen.queryByText('contenido')).not.toBeInTheDocument()
  })

  it.each([null, { user: { id: 'otro' } }])('retira la vista si cambia la cuenta y no la restaura con un evento tardío (%#)', async session => {
    const view = await renderLayout('/admin')
    act(() => notify('TOKEN_REFRESHED', { user: { id: 'admin' } }))
    expect(screen.getByText('contenido')).toBeVisible()
    act(() => notify(session ? 'SIGNED_IN' : 'SIGNED_OUT', session))
    expect(screen.getByRole('alert')).toHaveTextContent('Cambió la sesión')
    expect(screen.queryByText('contenido')).not.toBeInTheDocument()
    act(() => notify('SIGNED_IN', { user: { id: 'admin' } }))
    expect(screen.queryByText('contenido')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Volver al panel' })).toHaveAttribute('href', '/admin')
    view.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('pinta el tema del sistema por defecto y enlaza la marca a /admin', async () => {
    const { container } = await renderLayout('/admin')
    expect(container.querySelector('.admin-layout')).toHaveAttribute('data-theme', 'system')
    expect(screen.getAllByRole('link', { name: /mesa primera/i })[0]).toHaveAttribute('href', '/admin')
  })

  it('mantiene el tema elegido y la navegación si falla la consulta de pendientes', async () => {
    const get = (key: string) => key === 'admin_theme' ? { name: key, value: 'dark' } : undefined
    jest.mocked(cookies).mockResolvedValueOnce({ get } as unknown as Awaited<ReturnType<typeof cookies>>)
    jest.mocked(getAdminNavCounts).mockRejectedValueOnce(new Error('sin conexión'))
    const { container } = await renderLayout('/admin')
    expect(container.querySelector('.admin-layout')).toHaveAttribute('data-theme', 'dark')
    expect(screen.getByRole('main')).toHaveTextContent('contenido')
    const nav = screen.getByRole('navigation', { name: 'Navegación principal' })
    expect(within(nav).queryByText('2')).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Avisos personales/ })).toBeVisible()
  })

  it('muestra Broadcast como acción de la barra superior fuera de broadcast', async () => {
    await renderLayout('/admin/users')
    expect(within(screen.getByRole('banner')).getByRole('link', { name: /broadcast/i })).toHaveAttribute('href', '/admin/broadcast')
  })

  it('ofrece volver en el detalle del ledger y en el historial de broadcast', async () => {
    const { unmount } = await renderLayout('/admin/ledger/user-123')
    expect(screen.getByRole('link', { name: 'Volver' })).toHaveAttribute('href', '/admin/ledger')
    unmount()
    await renderLayout('/admin/broadcast/history')
    expect(screen.getByRole('link', { name: 'Volver' })).toHaveAttribute('href', '/admin/broadcast')
  })

  it('expone cerrar sesión y los contadores de pendientes', async () => {
    await renderLayout('/admin')
    expect(screen.getAllByRole('button', { name: /cerrar sesión|administrador/i }).length).toBeGreaterThan(0)
    expect(within(screen.getByRole('navigation', { name: 'Navegación principal' })).getByText('2')).toBeInTheDocument()
  })
})

const FIRST_LEVEL_PAGES = ['broadcast', 'alerts', 'audit', 'deposits', 'withdrawals', 'ganancias']

describe('Avisos personales del administrador', () => {
  const deposit = {
    id: 'd', type: 'deposit_request', title: 'Nuevo depósito', body: 'Pendiente',
    user_id: 'admin', read_at: null, created_at: '2026-12-10T10:00:00Z', data: { url: '//evil.example' },
  }
  const foreign = { ...deposit, user_id: 'player', title: 'Recibo ajeno' }
  const read = { ...deposit, read_at: '2026-12-10T10:01:00Z' }

  async function mount() {
    jest.mocked(serverClient).mockResolvedValueOnce({
      auth: { getUser: async () => ({ data: { user: { id: 'admin' } } }) },
    } as never)
    const select = jest.fn().mockReturnThis()
    const db = {
      auth: { onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })) },
      from: jest.fn().mockReturnThis(), select, eq: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(), limit: jest.fn().mockResolvedValue({ data: [deposit, foreign] }),
      update: jest.fn().mockReturnThis(), is: jest.fn().mockReturnThis(),
      channel: jest.fn().mockReturnThis(), on: jest.fn().mockReturnThis(),
      subscribe: jest.fn().mockReturnThis(), removeChannel: jest.fn(),
    }
    jest.mocked(createClient).mockReturnValue(db as never)
    const view = await act(async () => renderLayout('/admin'))
    fireEvent.click(await screen.findByRole('button', { name: 'Avisos personales: 1 sin leer' }))
    return { db, ...view }
  }

  it('aísla los recibos, sincroniza altas y lecturas una sola vez y solo enlaza destinos fijos', async () => {
    const { db, unmount } = await mount()
    expect(db.eq).toHaveBeenCalledWith('user_id', 'admin')
    expect(db.channel).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Recibo ajeno')).toBeNull()
    const panel = within(screen.getByRole('dialog', { name: 'Avisos personales' }))
    expect(panel.getByRole('link')).toHaveAttribute('href', '/admin/deposits')
    function emit(event: string, row: typeof deposit | typeof read) {
      const listener = db.on.mock.calls.find(([, opts]) => opts.event === event)!
      expect(listener[1]).toMatchObject({ table: 'notifications', filter: 'user_id=eq.admin' })
      act(() => listener[2]({ new: row }))
    }
    emit('INSERT', { ...foreign, id: 'x' })
    emit('UPDATE', { ...read, user_id: 'player' })
    emit('INSERT', deposit)
    expect(screen.queryByText('Recibo ajeno')).toBeNull()
    expect(panel.getAllByText('Marcar como leído')).toHaveLength(1)
    emit('UPDATE', read)
    expect(panel.queryByText('Marcar como leído')).toBeNull()
    emit('INSERT', { ...deposit, id: 'w', type: 'withdrawal_request', title: 'Retiro' })
    emit('INSERT', { ...deposit, id: 'b', type: 'broadcast', title: 'Mensaje' })
    expect(panel.getByText('Mensaje')).toBeInTheDocument()
    expect(panel.getAllByRole('link')).toHaveLength(2)
    expect(panel.getByText('Ver retiros')).toHaveAttribute('href', '/admin/withdrawals')
    emit('INSERT', { ...deposit, id: 's', type: 'server_alert', title: 'Alerta crítica' })
    expect(panel.getByText('Ver registro del servidor')).toHaveAttribute('href', '/admin/server-log')
    unmount()
    expect(db.removeChannel).toHaveBeenCalledWith(db)
  })

  it('mantiene sin leer hasta confirmar la fila propia y permite reintentar', async () => {
    const { db } = await mount()
    db.eq.mockClear()
    db.select.mockResolvedValueOnce({ data: [{ ...read, user_id: 'player' }] })
      .mockResolvedValueOnce({ data: [read] })
    fireEvent.click(screen.getByText('Marcar como leído'))
    expect(await screen.findByRole('alert')).toHaveTextContent(/confirmar/)
    expect(db.eq).toHaveBeenCalledWith('user_id', 'admin')
    expect(db.eq).toHaveBeenCalledWith('id', 'd')
    expect(db.is).toHaveBeenCalledWith('read_at', null)
    fireEvent.click(screen.getByText('Marcar como leído'))
    expect(await screen.findByText('Leído')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('distingue una consulta sin datos de una bandeja vacía y no inventa lecturas', async () => {
    const { db } = await mount()
    db.limit.mockResolvedValueOnce({ data: null })
    act(() => db.subscribe.mock.calls[0][0]('SUBSCRIBED'))
    const retry = await screen.findByText('Reintentar')
    db.limit.mockResolvedValueOnce({ data: [deposit, { ...deposit, id: 'otro', created_at: null, title: 'Segundo aviso' }, { ...read, id: 'tercero', title: 'Leído anterior' }] })
    fireEvent.click(retry)
    expect(await screen.findByText('Segundo aviso')).toBeVisible()
    db.select.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: [read] })
    fireEvent.click(screen.getAllByText('Marcar como leído')[0])
    expect(await screen.findByRole('alert')).toHaveTextContent(/confirmar/)
    expect(screen.getAllByText('Marcar como leído')).toHaveLength(2)
    fireEvent.click(screen.getAllByText('Marcar como leído')[0])
    await waitFor(() => expect(screen.getAllByText('Leído')).toHaveLength(2))
    expect(screen.getAllByText('Marcar como leído')).toHaveLength(1)
  })

  it('descarta los avisos del administrador anterior al cambiar de sesión', async () => {
    const { db, unmount } = await mount()
    unmount()
    const view = render(<AdminInbox userId="admin" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Avisos personales: 1 sin leer' }))
    expect(screen.getByText(deposit.title)).toBeVisible()
    db.limit.mockResolvedValueOnce({ data: [foreign] })
    await act(async () => { view.rerender(<AdminInbox userId="player" />) })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Avisos personales: 1 sin leer' }))
    expect(screen.getByText(foreign.title)).toBeVisible()
    expect(screen.queryByText(deposit.title)).toBeNull()
  })

  it('recupera avisos al reconectar y permite reintentar si falla la consulta', async () => {
    const { db } = await mount()
    db.limit.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: [read] })
    act(() => db.subscribe.mock.calls[0][0]('SUBSCRIBED'))
    fireEvent.click(await screen.findByText('Reintentar'))
    expect(screen.getByRole('status')).toHaveTextContent('Cargando avisos')
    expect(await screen.findByText('Leído')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('Páginas de primer nivel sin enlace redundante al panel', () => {
  for (const name of FIRST_LEVEL_PAGES) {
    it(`${name}/page.tsx no enlaza a /admin`, () => {
      const source = fs.readFileSync(path.resolve(__dirname, `../app/(admin)/admin/${name}/page.tsx`), 'utf-8')
      expect(source).not.toMatch(/href=["']\/admin["']/)
    })
  }
})
