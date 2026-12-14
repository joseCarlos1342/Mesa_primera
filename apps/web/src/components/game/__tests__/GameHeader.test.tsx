import { act, fireEvent, render, screen } from '@testing-library/react'
import { BugReport } from '@/components/player/bug-report'
import { GameHeader } from '../game-header'
import { useFullscreen } from '@/hooks/useFullscreen'
import { createSupportIssue } from '@/app/actions/support'

jest.mock('@/app/actions/support', () => ({ createSupportIssue: jest.fn() }))

jest.mock('@/hooks/useFullscreen', () => ({
  useFullscreen: jest.fn(),
}))

const mockUseFullscreen = useFullscreen as jest.MockedFunction<typeof useFullscreen>

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Opciones de la mesa' }))

describe('GameHeader', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUseFullscreen.mockReturnValue({
      isFullscreen: false,
      isSupported: true,
      toggle: jest.fn(),
    })
  })

  it('reporta en la misma mesa, conserva el borrador y solo envía texto y origen fijo', async () => {
    const leave = jest.fn()
    const submit = jest.mocked(createSupportIssue)
    submit.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { ticket_id: 'ref-123', message_id: 'msg-1' } })
    render(<GameHeader onMenuClick={leave} />)
    const open = screen.getByRole('button', { name: 'Reportar bug' })
    fireEvent.click(open)
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  No funciona el audio  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(await screen.findByRole('alert')).toBeVisible()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(open)
    expect(screen.getByRole('textbox')).toHaveValue('  No funciona el audio  ')
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('ref-123')
    expect(submit.mock.calls).toEqual(Array(2).fill([{ category: 'beta_bug', message: '[Bug beta · Mesa] No funciona el audio' }]))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(leave).not.toHaveBeenCalled()
    expect(open).toBeVisible()
  })

  it.each(['Inicio', 'Lobby', 'Mesa'] as const)('incluye el origen %s en los 2000 caracteres admitidos', async origin => {
    const submit = jest.mocked(createSupportIssue)
    submit.mockResolvedValueOnce({ data: { ticket_id: 'ok', message_id: 'm' } })
    render(<BugReport origin={origin} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reportar bug' }))
    const input = screen.getByRole<HTMLTextAreaElement>('textbox')
    const draft = 'a'.repeat(input.maxLength)
    fireEvent.change(input, { target: { value: draft } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByRole('status')
    expect(submit.mock.calls[0][0].message).toBe(`[Bug beta · ${origin}] ${draft}`)
    expect(submit.mock.calls[0][0].message).toHaveLength(2000)
  })

  it('bloquea envíos simultáneos y permite volver a la mesa mientras llega la respuesta', async () => {
    const submit = jest.mocked(createSupportIssue)
    let finish!: () => void
    submit.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ error: 'Error interno' }) }))
    render(<GameHeader />)
    const open = screen.getByRole('button', { name: 'Reportar bug' })
    fireEvent.click(open)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Se corta el audio' } })
    const send = screen.getByRole('button', { name: 'Enviar' })
    fireEvent.click(send)
    expect(send).toBeDisabled()
    fireEvent.click(send)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(open)
    expect(screen.getByRole('button', { name: /Enviando/ })).toBeDisabled()
    await act(async () => finish())
    expect(await screen.findByRole('alert')).not.toHaveTextContent('Error interno')
    expect(screen.getByRole('textbox')).toHaveValue('Se corta el audio')
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('abre el menú (role=menu) y dispara eventos de las acciones principales', () => {
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    render(<GameHeader />)

    openMenu()
    expect(screen.getByRole('menu', { name: 'Opciones de la mesa' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Audio de jugadores' }))
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-player-audio-modal' }))

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reglas del juego' }))
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-rules-modal' }))

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Llamar al admin' }))
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-table-help' }))

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Transferir saldo' }))
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-transfer-modal' }))

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cargar saldo' }))
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-recharge-modal' }))
  })

  it('el botón del carrito (aria-label "Cargar saldo") emite open-recharge-modal', () => {
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    render(<GameHeader />)

    // El botón del carrito está siempre visible en la cabecera (no en el menú).
    fireEvent.click(screen.getByRole('button', { name: 'Cargar saldo' }))

    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-recharge-modal' }))
  })

  it('alterna el label del botón de opciones al abrir y cerrar', () => {
    render(<GameHeader />)

    openMenu()
    expect(screen.getByRole('button', { name: 'Cerrar opciones de la mesa' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar opciones de la mesa' }))
    expect(screen.getByRole('button', { name: 'Opciones de la mesa' })).toBeInTheDocument()
  })

  it('muestra pantalla completa si está soportada y llama toggle', () => {
    const toggle = jest.fn()
    mockUseFullscreen.mockReturnValue({
      isFullscreen: false,
      isSupported: true,
      toggle,
    })
    render(<GameHeader />)

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pantalla completa' }))

    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('cambia el copy en pantalla completa y oculta la opción si no hay soporte', () => {
    mockUseFullscreen.mockReturnValue({
      isFullscreen: true,
      isSupported: true,
      toggle: jest.fn(),
    })
    const { rerender } = render(<GameHeader />)

    openMenu()
    expect(screen.getByRole('menuitem', { name: 'Salir de pantalla completa' })).toBeInTheDocument()

    mockUseFullscreen.mockReturnValue({
      isFullscreen: false,
      isSupported: false,
      toggle: jest.fn(),
    })
    rerender(<GameHeader />)

    // Cierra el menú abierto (click fuera) y vuelve a abrir.
    fireEvent.mouseDown(document.body)
    openMenu()
    expect(screen.queryByRole('menuitem', { name: 'Pantalla completa' })).not.toBeInTheDocument()
  })

  it('abre ConfirmDialog al abandonar y ejecuta onMenuClick solo al aceptar', () => {
    const onMenuClick = jest.fn()
    render(<GameHeader onMenuClick={onMenuClick} />)

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Abandonar partida' }))

    expect(screen.getByText('¿Abandonar la mesa?')).toBeInTheDocument()

    // Cancelar no debe abandonar (botón de pie del diálogo, sin aria-label).
    const cancelButtons = screen.getAllByRole('button', { name: 'Cancelar' })
    const footerCancel = cancelButtons.find((b) => b.getAttribute('aria-label') === null) ?? cancelButtons[0]
    fireEvent.click(footerCancel)
    expect(onMenuClick).not.toHaveBeenCalled()

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Abandonar partida' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, salir' }))

    expect(onMenuClick).toHaveBeenCalledTimes(1)
  })

  it('cierra el menú al hacer click fuera', () => {
    render(<GameHeader />)

    openMenu()
    expect(screen.getByRole('menu')).toBeInTheDocument()

    fireEvent.mouseDown(document.body)

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('cierra el menú con la tecla Escape', () => {
    render(<GameHeader />)

    openMenu()
    expect(screen.getByRole('menu')).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})
