import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { RequirementsGate } from '../RequirementsGate'
import { useRequirementCheck } from '@/hooks/useRequirementCheck'
import type { RequirementItem } from '@/lib/browser-requirements'

jest.mock('@/hooks/useRequirementCheck', () => ({
  useRequirementCheck: jest.fn(),
}))

const mockUseRequirementCheck = useRequirementCheck as jest.MockedFunction<typeof useRequirementCheck>

function item(overrides: Partial<RequirementItem> & Pick<RequirementItem, 'id'>): RequirementItem {
  return {
    label: overrides.id,
    hint: `hint-${overrides.id}`,
    state: 'pass',
    mandatory: true,
    ...overrides,
  }
}

function mockCheck(items: RequirementItem[], requestPermissions = jest.fn().mockResolvedValue(undefined)) {
  mockUseRequirementCheck.mockReturnValue({
    items,
    blocked: items.some((i) => i.mandatory && i.state !== 'pass'),
    ready: true,
    requestPermissions,
  })
  return requestPermissions
}

describe('RequirementsGate', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: undefined })
    Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: undefined })
  })

  it('no renderiza nada hasta que la detección está lista', () => {
    mockUseRequirementCheck.mockReturnValue({
      items: [],
      blocked: true,
      ready: false,
      requestPermissions: jest.fn(),
    })
    const { container } = render(<RequirementsGate><div>contenido</div></RequirementsGate>)
    expect(container).toBeEmptyDOMElement()
  })

  it('muestra los hijos cuando no hay requisitos bloqueantes', () => {
    mockCheck([item({ id: 'https' }), item({ id: 'microphone' })])
    render(<RequirementsGate><div>contenido del juego</div></RequirementsGate>)
    expect(screen.getByText('contenido del juego')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('bloquea con un diálogo que lista cada requisito y su estado', () => {
    mockCheck([
      item({ id: 'https', state: 'pass', label: 'Conexión segura' }),
      item({ id: 'microphone', state: 'pending', label: 'Micrófono' }),
      item({ id: 'device', state: 'fail', label: 'Dispositivo suficiente' }),
    ])
    render(<RequirementsGate><div>contenido del juego</div></RequirementsGate>)

    expect(screen.queryByText('contenido del juego')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByRole('heading', { name: 'Antes de sentarte a la mesa' })).toBeInTheDocument()
    expect(screen.getByText('Conexión segura')).toBeInTheDocument()
    expect(screen.getByText('Micrófono')).toBeInTheDocument()
    expect(screen.getByText('hint-device')).toBeInTheDocument()
  })

  it('pide permisos y muestra el estado de carga mientras espera', async () => {
    let resolve: () => void = () => {}
    const requestPermissions = jest.fn(() => new Promise<void>((r) => { resolve = r }))
    mockCheck([item({ id: 'microphone', state: 'pending' })], requestPermissions)

    render(<RequirementsGate><div /></RequirementsGate>)
    fireEvent.click(screen.getByRole('button', { name: 'Permitir micrófono y avisos' }))
    expect(await screen.findByRole('button', { name: 'Pidiendo permiso…' })).toBeInTheDocument()

    resolve()
    await waitFor(() => expect(requestPermissions).toHaveBeenCalledTimes(1))
  })

  it('no ofrece pedir permisos si el navegador in-app está bloqueado', () => {
    mockCheck([item({ id: 'browser', state: 'fail' })])
    render(<RequirementsGate><div /></RequirementsGate>)
    expect(screen.queryByRole('button', { name: 'Permitir micrófono y avisos' })).not.toBeInTheDocument()
  })

  it('no ofrece pedir permisos ni instalar cuando solo falla un requisito técnico indispensable y marca opcionales', () => {
    mockCheck([
      item({ id: 'https', state: 'fail', mandatory: true, label: 'Conexión segura' }),
      item({ id: 'microphone', state: 'fail', mandatory: false, label: 'Micrófono' }),
      item({ id: 'app', state: 'pending', mandatory: false, label: 'App instalada' }),
    ])
    render(<RequirementsGate><div /></RequirementsGate>)
    expect(screen.queryByRole('button', { name: 'Permitir micrófono y avisos' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Instalar la app' })).not.toBeInTheDocument()
    expect(screen.getAllByText('Opcional')).toHaveLength(2)
  })

  it('no ofrece pedir permisos si el dispositivo es insuficiente', () => {
    mockCheck([item({ id: 'device', state: 'fail' })])
    render(<RequirementsGate><div /></RequirementsGate>)
    expect(screen.queryByRole('button', { name: 'Permitir micrófono y avisos' })).not.toBeInTheDocument()
  })

  it('muestra la guía de instalación cuando la app no está instalada', () => {
    mockCheck([item({ id: 'microphone', state: 'pending' }), item({ id: 'app', state: 'pending', mandatory: false })])
    render(<RequirementsGate><div /></RequirementsGate>)

    fireEvent.click(screen.getByRole('button', { name: 'Instalar la app' }))
    expect(screen.getByRole('button', { name: 'Entendido' })).toBeInTheDocument()
    expect(screen.getByText(/Instalar app/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }))
    expect(screen.queryByRole('button', { name: 'Entendido' })).not.toBeInTheDocument()

    // Volver a abrir y cerrar con la X del diálogo (onCancel).
    fireEvent.click(screen.getByRole('button', { name: 'Instalar la app' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByRole('button', { name: 'Entendido' })).not.toBeInTheDocument()
  })

  it('en iOS la guía explica compartir y añadir a pantalla de inicio', () => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')
    mockCheck([item({ id: 'microphone', state: 'pending' }), item({ id: 'app', state: 'pending' })])
    render(<RequirementsGate><div /></RequirementsGate>)

    fireEvent.click(screen.getByRole('button', { name: 'Instalar la app' }))
    expect(screen.getByText(/Compartir en Safari/)).toBeInTheDocument()
    expect(screen.getByText(/Añadir a pantalla de inicio/)).toBeInTheDocument()
  })

  it('ofrece correo manual sin pedir permisos ni abrir una mesa si está bloqueado', async () => {
    const request = mockCheck([item({ id: 'browser', state: 'fail', hint: 'motivo-del-bloqueo' })])
    const onExit = jest.fn()
    render(<RequirementsGate onExit={onExit}><p>Juego</p></RequirementsGate>)
    const link = screen.getByRole('link', { name: 'Contar un problema por correo' })
    expect(link).toHaveAttribute('href', expect.stringMatching(/^mailto:soporte@primerariveradalos4ases.com\?/))
    expect(link.getAttribute('href')).not.toContain('motivo-del-bloqueo')
    fireEvent.click(screen.getByRole('button', { name: 'Copiar correo' }))
    expect(await screen.findByText(/selecciona y copia la dirección/i)).toBeVisible()
    expect(screen.getByText('soporte@primerariveradalos4ases.com')).toBeVisible()
    expect(request).not.toHaveBeenCalled()
    expect(onExit).not.toHaveBeenCalled()
    expect(screen.queryByText('Juego')).not.toBeInTheDocument()
  })

  it('ofrece volver cuando se pasa onExit', () => {
    const onExit = jest.fn()
    mockCheck([item({ id: 'browser', state: 'fail' })])
    render(<RequirementsGate onExit={onExit}><div /></RequirementsGate>)

    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('sin onExit no muestra el botón de volver', () => {
    mockCheck([item({ id: 'browser', state: 'fail' })])
    render(<RequirementsGate><div /></RequirementsGate>)
    expect(screen.queryByRole('button', { name: 'Volver a las mesas' })).not.toBeInTheDocument()
  })

  it('desbloquea el AudioContext con el primer toque', () => {
    const resume = jest.fn().mockResolvedValue(undefined)
    const close = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: jest.fn(() => ({ resume, close })),
    })
    mockCheck([item({ id: 'https' })])
    render(<RequirementsGate><div>contenido</div></RequirementsGate>)

    fireEvent.pointerDown(window)
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('si no hay AudioContext no falla al tocar', () => {
    mockCheck([item({ id: 'https' })])
    render(<RequirementsGate><div>contenido</div></RequirementsGate>)
    expect(() => fireEvent.pointerDown(window)).not.toThrow()
  })

  it('usa webkitAudioContext cuando no existe AudioContext', async () => {
    const resume = jest.fn().mockResolvedValue(undefined)
    const close = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'webkitAudioContext', {
      configurable: true,
      value: jest.fn(() => ({ resume, close })),
    })
    mockCheck([item({ id: 'https' })])
    render(<RequirementsGate><div>contenido</div></RequirementsGate>)

    fireEvent.pointerDown(window)
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  })
})
