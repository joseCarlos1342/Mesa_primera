import { fireEvent, render, screen, within } from '@testing-library/react'
import { PlayerDashboard } from '../PlayerDashboard'
import { getWalletData, claimBetaRecharge } from '@/app/actions/wallet'
import { createSupportIssue } from '@/app/actions/support'
import { sendBetaTransfer } from '@/app/actions/transfer'

jest.mock('@/app/actions/wallet', () => ({ getWalletData: jest.fn(), claimBetaRecharge: jest.fn() }))
jest.mock('@/app/actions/transfer', () => ({ sendBetaTransfer: jest.fn() }))
jest.mock('@/app/actions/support', () => ({ createSupportIssue: jest.fn() }))

function dashboard(receipt = 'welcome-a') {
  return <PlayerDashboard initialData={{
    wallet: { balance_cents: 0 },
    transactions: [
      { id: 'latest', type: 'demo_transfer', amount_cents: 100000, direction: 'debit', status: 'completed', created_at: '2026-12-14T10:10:00Z' },
      { id: 'credit', type: 'demo_recharge', amount_cents: 1600000000, status: 'completed', created_at: '2026-12-14T10:05:00Z' },
      { id: receipt, type: 'demo_welcome', amount_cents: 1600000000, status: 'completed', created_at: '2026-12-14T10:00:00Z' },
    ],
  }} />
}

const trigger = () => screen.getByRole('button', { name: /Conoce Mesa Primera/ })
const dialog = () => screen.getByRole('dialog', { name: 'Conoce Mesa Primera' })
const tap = (name: string | RegExp) => fireEvent.click(within(dialog()).getByRole('button', { name }))
const next = () => tap('Siguiente')
const open = () => fireEvent.click(trigger())

describe('Conoce Mesa Primera', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    localStorage.clear()
  })

  afterEach(() => {
    jest.restoreAllMocks()
    localStorage.clear()
  })

  it('desplaza el paso y el resultado del ejercicio a la vista', () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
    const scroll = jest.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
    try {
      render(dashboard())
      open()
      expect(scroll).toHaveBeenCalledWith({ block: 'start' })
      tap('Estoy listo')
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original)
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })

  it('es opcional y permite ensayar las seis tareas incluso sin saldo y con ambos cupos usados', () => {
    render(dashboard())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.length).toBe(0)
    expect(screen.getByRole('link', { name: /jugar ahora/i })).toHaveAttribute('href', '/lobby')
    expect(screen.getByRole('link', { name: /ver recibo de recarga/i })).toBeInTheDocument()
    expect(trigger()).toHaveTextContent(/guía opcional/i)
    open()
    expect(dialog()).toHaveTextContent('Paso 1 de 6')
    expect(dialog()).toHaveTextContent(/sin gastar fichas/i)
    tap('Estoy listo')
    expect(dialog()).toHaveTextContent(/cuenta atrás/i)
    next()
    expect(dialog()).toHaveTextContent('100.000')
    tap('100.000')
    expect(dialog()).toHaveTextContent(/ya aportaste 80.000/i)
    tap('20.000')
    expect(dialog()).toHaveTextContent(/correcto/i)
    next()
    expect(dialog()).toHaveTextContent('Ver todo')
    tap(/ver recibo de ejemplo/i)
    expect(dialog()).toHaveTextContent('16.000.000')
    next()
    expect(dialog()).toHaveTextContent(/una sola recarga/i)
    tap('Simular recarga')
    expect(dialog()).toHaveTextContent('16.000.000')
    tap('Confirmar ejemplo')
    expect(dialog()).toHaveTextContent(/recarga simulada/i)
    next()
    expect(dialog()).toHaveTextContent(/un solo envío/i)
    expect(dialog()).toHaveTextContent(/50.000/)
    tap('Revisar envío de ejemplo')
    expect(dialog()).toHaveTextContent(/10.000 fichas a Luna/i)
    tap('Confirmar ejemplo')
    expect(dialog()).toHaveTextContent(/envío simulado/i)
    next()
    expect(dialog()).toHaveTextContent(/Contar un problema/)
    tap('Ver ejemplo de reporte')
    expect(dialog()).toHaveTextContent(/Intenté/)
    expect(within(dialog()).queryByRole('link')).toBeNull()
    tap('Finalizar guía')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveTextContent(/Repasar/)
    for (const action of [getWalletData, claimBetaRecharge, sendBetaTransfer, createSupportIssue]) {
      expect(action).not.toHaveBeenCalled()
    }
    expect(screen.getByRole('link', { name: /ver recibo de recarga/i })).toBeInTheDocument()
  })

  it('al salir, vuelve el foco al botón y se recupera el paso sin reabrir la guía automáticamente', () => {
    const first = render(dashboard())
    trigger().focus()
    open()
    next()
    next()
    tap('Anterior')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger()).toHaveFocus()
    first.unmount()
    render(dashboard())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveTextContent(/Continuar.*2 de 6/)
    open()
    expect(dialog()).toHaveTextContent('Paso 2 de 6')
    fireEvent.click(screen.getByTestId('sheet-backdrop'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.length).toBe(1)
    expect(localStorage.getItem(localStorage.key(0)!)).toBe('hand')
  })

  it('mantiene el foco dentro de la guía al retirar un botón y descarta el ensayo al cambiar de paso', () => {
    render(dashboard())
    open()
    const ready = within(dialog()).getByRole('button', { name: 'Estoy listo' })
    ready.focus()
    fireEvent.click(ready)
    expect(within(dialog()).getByRole('status')).toHaveFocus()
    next()
    expect(within(dialog()).getByRole('heading', { name: 'Jugar una mano' })).toHaveFocus()
    tap('Anterior')
    expect(dialog()).not.toHaveTextContent(/cuenta atrás/i)
    expect(within(dialog()).getByRole('button', { name: 'Estoy listo' })).toBeEnabled()
  })

  it('no ofrece la guía sin una bienvenida confirmada', () => {
    render(<PlayerDashboard initialData={{ wallet: { balance_cents: 0 }, transactions: [] }} />)
    expect(screen.queryByRole('button', { name: /Conoce Mesa Primera/ })).toBeNull()
  })

  it('mantiene el avance separado por bienvenida y evita arrastrar un diálogo entre cuentas', () => {
    const { rerender } = render(dashboard())
    open()
    next()
    next()
    rerender(dashboard('welcome-b'))
    expect(screen.queryByRole('dialog')).toBeNull()
    open()
    expect(dialog()).toHaveTextContent('Paso 1 de 6')
    rerender(dashboard())
    open()
    expect(dialog()).toHaveTextContent('Paso 3 de 6')
    rerender(<PlayerDashboard initialAccessError="La beta está en pausa" />)
    expect(screen.queryByRole('button', { name: /Conoce Mesa Primera/ })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('permite omitir ejercicios, conserva el cierre y abre el repaso desde el principio', () => {
    const { unmount } = render(dashboard())
    open()
    for (let i = 0; i < 5; i++) next()
    tap('Finalizar guía')
    unmount()
    const view = render(dashboard())
    expect(trigger()).toHaveTextContent(/Repasar/)
    open()
    expect(dialog()).toHaveTextContent('Paso 1 de 6')
    view.unmount()
    localStorage.setItem(localStorage.key(0)!, 'paso-inexistente')
    render(dashboard())
    expect(trigger()).toHaveTextContent(/guía opcional/i)
    open()
    expect(dialog()).toHaveTextContent('Paso 1 de 6')
  })

  it.each(['getItem', 'setItem'] as const)('si falla %s, permite continuar en memoria', method => {
    jest.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('bloqueado') })
    render(dashboard())
    open()
    next()
    expect(dialog()).toHaveTextContent(/solo mientras estés en Inicio/i)
    tap('Cerrar')
    open()
    expect(dialog()).toHaveTextContent('Paso 2 de 6')
  })
})
