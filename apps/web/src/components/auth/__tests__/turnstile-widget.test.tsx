import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { TurnstileWidget } from '../turnstile-widget'

jest.mock('next/script', () => ({
  __esModule: true,
  default: ({ onReady, onError }: { onReady?: () => void; onError?: () => void }) => (
    <button type="button" onClick={onReady} onDoubleClick={onError}>
      load-turnstile
    </button>
  ),
}))

jest.mock('@/lib/security/turnstile-env', () => ({
  getPublicTurnstileSiteKey: jest.fn(() => 'site-key-test'),
}))

describe('TurnstileWidget', () => {
  afterEach(() => {
    cleanup()
    delete window.turnstile
  })

  it('renderiza el widget con el response-field-name esperado', () => {
    const renderMock = jest.fn().mockReturnValue('widget-1')
    const removeMock = jest.fn()

    window.turnstile = {
      render: renderMock,
      reset: jest.fn(),
      remove: removeMock,
    }

    render(<TurnstileWidget action="register" />)
    fireEvent.click(screen.getByRole('button', { name: 'load-turnstile' }))

    expect(renderMock).toHaveBeenCalledWith(
      expect.any(HTMLDivElement),
      expect.objectContaining({
        sitekey: 'site-key-test',
        action: 'register',
        theme: 'dark',
        size: 'flexible',
        language: 'es',
        'response-field-name': 'cf-turnstile-response',
      }),
    )
  })

  it('renueva el desafío al cambiar de acceso por PIN a SMS', () => {
    const renderMock = jest.fn().mockReturnValueOnce('pin').mockReturnValueOnce('sms')
    const remove = jest.fn()
    window.turnstile = { render: renderMock, reset: jest.fn(), remove }
    const { rerender } = render(<TurnstileWidget action="login_pin" />)
    rerender(<TurnstileWidget action="login_phone" />)
    expect(remove).toHaveBeenCalledWith('pin')
    expect(renderMock).toHaveBeenLastCalledWith(expect.any(HTMLDivElement), expect.objectContaining({ action: 'login_phone' }))
  })

  it('muestra alerta si no existe site key pública', () => {
    const env = jest.requireMock('@/lib/security/turnstile-env') as {
      getPublicTurnstileSiteKey: jest.Mock
    }
    env.getPublicTurnstileSiteKey.mockReturnValueOnce('')

    render(<TurnstileWidget action="register" />)

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudo cargar la verificación de seguridad. Recarga la página e intenta de nuevo.',
    )
  })

  it('muestra alerta cuando falla la carga del script', () => {
    render(<TurnstileWidget action="register" />)

    fireEvent.doubleClick(screen.getByRole('button', { name: 'load-turnstile' }))

    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('renderiza al montar con script precargado y elimina el widget al desmontar', () => {
    const renderMock = jest.fn().mockReturnValue('widget-preloaded')
    const removeMock = jest.fn()
    window.turnstile = { render: renderMock, reset: jest.fn(), remove: removeMock }

    const { unmount } = render(<TurnstileWidget action="register" />)

    expect(renderMock).toHaveBeenCalledTimes(1)
    unmount()
    expect(removeMock).toHaveBeenCalledWith('widget-preloaded')
  })
})
