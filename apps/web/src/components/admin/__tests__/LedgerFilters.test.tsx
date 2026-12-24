import { ledgerTypeLabel } from '../LedgerFilters'
import { fireEvent, render, screen } from '@testing-library/react'
import { LedgerTransactionsFilter, LedgerUsersFilter } from '../LedgerFilters'

const mockPush = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }))

const users = [
  {
    id: 'user-ana-1234567890',
    display_name: 'Ana Rivera',
    username: 'anar',
    balance: 150000,
    total_credits: 300000,
    total_debits: 150000,
    last_activity: '2026-05-25T10:00:00.000Z',
  },
  {
    id: 'user-beto-1234567890',
    display_name: 'Beto Mesa',
    username: null,
    balance: -50000,
    total_credits: 100000,
    total_debits: 150000,
    last_activity: null,
  },
]

const usersWithZeroBalance = [
  ...users,
  {
    id: 'user-cero-1234567890',
    display_name: 'Cero Saldo',
    username: null,
    balance: 0,
    total_credits: 0,
    total_debits: 0,
    last_activity: null,
  },
]

const entries = [
  {
    id: 'entry-1',
    user_id: 'user-ana-1234567890',
    amount_cents: 250000,
    direction: 'credit' as const,
    balance_after_cents: 400000,
    type: 'deposit',
    status: 'completed',
    reference_id: 'ref-1',
    description: 'Deposito manual',
    metadata: {},
    created_at: '2026-05-25T10:00:00.000Z',
    user: { display_name: 'Ana Rivera' },
  },
  {
    id: 'entry-2',
    user_id: null,
    amount_cents: 50000,
    direction: 'debit' as const,
    balance_after_cents: 350000,
    type: 'rake',
    status: 'pending',
    reference_id: null,
    description: 'Comision mesa final',
    metadata: {},
    created_at: '2026-05-25T11:00:00.000Z',
    user: null,
  },
  {
    id: 'entry-3',
    user_id: 'user-beto-1234567890',
    amount_cents: 75000,
    direction: 'debit' as const,
    balance_after_cents: -50000,
    type: 'withdrawal',
    status: 'failed',
    reference_id: 'ref-3',
    description: 'Retiro rechazado',
    metadata: {},
    created_at: '2026-05-25T12:00:00.000Z',
    user: { display_name: 'Beto Mesa' },
  },
]

const entriesWithUnknowns = [
  ...entries,
  {
    id: 'entry-4',
    user_id: 'user-unknown-1234567890',
    amount_cents: 12000,
    direction: 'credit' as const,
    balance_after_cents: 12000,
    type: 'manual_bonus',
    status: 'reversed',
    reference_id: null,
    description: null,
    metadata: {},
    created_at: '2026-05-25T13:00:00.000Z',
    user: null,
  },
]

describe('Ledger filters', () => {
  it('busca el código de jugador completo sin confundir un prefijo con otra cuenta', () => {
    const rows = [{ ...users[0]!, display_reference: 'J-100' }, { ...users[1]!, display_reference: 'J-1000' }]
    render(<LedgerUsersFilter users={rows} />)
    fireEvent.change(screen.getByPlaceholderText('Buscar jugador...'), { target: { value: 'j100' } })
    expect(screen.getAllByText('Ana Rivera').length).toBeGreaterThan(0)
    expect(screen.queryByText('Beto Mesa')).not.toBeInTheDocument()
  })

  it('filtra por partida y solo limpia la consulta remota al confirmar fuera de composición', () => {
    mockPush.mockClear()
    const rows = [{ ...entries[0]!, game_id: 'partida-x' }, entries[1]!]
    render(<LedgerTransactionsFilter entries={rows} initialSearch="PARTIDA-X" />)
    expect(screen.getByText('Transacciones (1)')).toBeInTheDocument()
    expect(screen.queryByText('Comision mesa final')).not.toBeInTheDocument()
    const search = screen.getByPlaceholderText('Buscar...')
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(search, { key: 'Tab' })
    expect(mockPush).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(mockPush).toHaveBeenCalledTimes(1)
    expect(mockPush).toHaveBeenCalledWith('/admin/ledger')
  })

  it('conserva la búsqueda local con Enter y consulta solo movimientos o UUID en el servidor', () => {
    mockPush.mockClear()
    render(<LedgerTransactionsFilter entries={entries} />)
    const input = screen.getByPlaceholderText('Buscar...')
    const submit = (value: string) => {
      fireEvent.change(input, { target: { value } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    submit('Ana')
    expect(screen.getAllByText('Ana Rivera').length).toBeGreaterThan(0)
    submit('rechazado')
    submit('J-1')
    expect(mockPush).not.toHaveBeenCalled()
    submit(' trf1 ')
    submit('MAN-2/3')
    submit('20000000-0000-4000-8000-000000000001')
    expect(mockPush.mock.calls).toEqual([
      ['/admin/ledger?q=TRF-1'], ['/admin/ledger?q=MAN-2%2F3'],
      ['/admin/ledger?q=20000000-0000-4000-8000-000000000001'],
    ])
  })

  it('muestra los códigos del jugador y la transferencia en la tabla y la tarjeta móvil', () => {
    const transfer = { ...entries[0]!, type: 'demo_transfer', display_reference: 'TRF-1', player_reference: 'J-1' }
    const similar = { ...transfer, id: 'entry-10', player_reference: 'J-10', display_reference: 'TRF-10' }
    render(<LedgerTransactionsFilter entries={[transfer, similar, entries[1]!]} initialSearch="j1" />)
    expect(screen.queryByText('J-10')).not.toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('Buscar...'), { target: { value: 'trf1' } })
    expect(screen.queryByText('TRF-10')).not.toBeInTheDocument()
    expect(screen.getAllByText('J-1')).toHaveLength(2)
    expect(screen.getAllByText('TRF-1')).toHaveLength(2)
    expect(screen.queryByText('user-ana')).not.toBeInTheDocument()
  })

  it('filtra usuarios por nombre, username e id y recalcula total visible', () => {
    render(<LedgerUsersFilter users={users} />)

    expect(screen.getByText('(2)')).toBeInTheDocument()
    expect(screen.getAllByText('Ana Rivera').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Beto Mesa').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: /desglose/i })).toHaveLength(4)

    fireEvent.change(screen.getByPlaceholderText('Buscar jugador...'), { target: { value: 'anar' } })

    expect(screen.getByText('(1)')).toBeInTheDocument()
    expect(screen.getAllByText('Ana Rivera').length).toBeGreaterThan(0)
    expect(screen.queryByText('Beto Mesa')).not.toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Buscar jugador...'), { target: { value: 'sin-match' } })

    expect(screen.getAllByText('No se encontraron jugadores.')).toHaveLength(2)
  })

  it('muestra saldo cero y fallback de actividad en usuarios sin movimientos', () => {
    render(<LedgerUsersFilter users={usersWithZeroBalance} />)

    expect(screen.getByText('(3)')).toBeInTheDocument()
    expect(screen.getAllByText('Cero Saldo').length).toBeGreaterThan(0)
    expect(screen.getAllByText((text) => text.replace(/[\s\u00a0]/g, '') === '0fichas').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Sin actividad').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByPlaceholderText('Buscar jugador...'), {
      target: { value: 'user-cero' },
    })

    expect(screen.getByText('(1)')).toBeInTheDocument()
    expect(screen.getAllByText('Cero Saldo').length).toBeGreaterThan(0)
  })

  it('filtra transacciones por tipo, direccion y busqueda textual', () => {
    render(<LedgerTransactionsFilter entries={entries} />)

    expect(screen.getByText('Transacciones (3)')).toBeInTheDocument()
    expect(screen.getAllByText('Ana Rivera').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Sistema de Beta 1').length).toBeGreaterThan(0)

    const typeSelect = screen.getByDisplayValue('Todos los tipos')
    fireEvent.change(typeSelect, { target: { value: 'rake' } })

    expect(screen.getByText('Transacciones (1)')).toBeInTheDocument()
    expect(screen.getAllByText(/Comisión/).length).toBeGreaterThan(0)
    expect(screen.queryByText('Ana Rivera')).not.toBeInTheDocument()

    fireEvent.change(typeSelect, { target: { value: 'all' } })
    fireEvent.click(screen.getByRole('button', { name: 'Créditos' }))

    expect(screen.getByText('Transacciones (1)')).toBeInTheDocument()
    expect(screen.getAllByText('Ana Rivera').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Débitos' }))
    expect(screen.getByText('Transacciones (2)')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Buscar...'), { target: { value: 'rechazado' } })
    expect(screen.getByText('Transacciones (1)')).toBeInTheDocument()
    expect(screen.getAllByText('Beto Mesa').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByPlaceholderText('Buscar...'), { target: { value: 'no existe' } })
    expect(screen.getAllByText('No hay registros que coincidan con los filtros.')).toHaveLength(2)
  })

  it('mantiene fallbacks de transacciones con tipo, estado o usuario desconocido', () => {
    render(<LedgerTransactionsFilter entries={entriesWithUnknowns} />)

    expect(screen.getByText('Transacciones (4)')).toBeInTheDocument()
    expect(screen.getAllByText('manual_bonus').length).toBeGreaterThan(0)
    expect(screen.getAllByText('reversed').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Desconocido').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByDisplayValue('Todos los tipos'), {
      target: { value: 'manual_bonus' },
    })

    expect(screen.getByText('Transacciones (1)')).toBeInTheDocument()
    expect(screen.getAllByText('manual_bonus').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByDisplayValue('manual_bonus'), { target: { value: 'all' } })
    fireEvent.change(screen.getByPlaceholderText('Buscar...'), {
      target: { value: 'user-unknown' },
    })

    expect(screen.getByText('Transacciones (1)')).toBeInTheDocument()
    expect(screen.getAllByText('Desconocido').length).toBeGreaterThan(0)
  })
})

it('distingue los dos abonos de la beta en auditoría', () => {
  expect(ledgerTypeLabel('demo_transfer')).toBe('Transferencia de fichas de Beta 1')
  expect(ledgerTypeLabel('demo_welcome')).toBe('Bienvenida a Beta 1')
  expect(ledgerTypeLabel('demo_recharge')).toBe('Recarga gratuita de Beta 1')
})
