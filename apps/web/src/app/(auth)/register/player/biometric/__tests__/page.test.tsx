import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'
import { startRegistration } from '@simplewebauthn/browser'
import { setAuthBypass } from '@/lib/app-lock-session'
import { getPasskeyRegistrationOptions, verifyPasskeyRegistration } from '@/app/(auth)/passkey-actions'
import BiometricSetupPage from '../page'

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}))

jest.mock('@simplewebauthn/browser', () => ({
  startRegistration: jest.fn(),
}))

jest.mock('@/lib/app-lock-session', () => ({
  setAuthBypass: jest.fn(),
}))

jest.mock('@/app/(auth)/passkey-actions', () => ({
  getPasskeyRegistrationOptions: jest.fn(),
  verifyPasskeyRegistration: jest.fn(),
}))

const mockUseRouter = useRouter as unknown as jest.Mock
const mockStartRegistration = startRegistration as jest.MockedFunction<typeof startRegistration>
const mockSetAuthBypass = setAuthBypass as jest.MockedFunction<typeof setAuthBypass>
const mockGetPasskeyRegistrationOptions = getPasskeyRegistrationOptions as jest.MockedFunction<typeof getPasskeyRegistrationOptions>
const mockVerifyPasskeyRegistration = verifyPasskeyRegistration as jest.MockedFunction<typeof verifyPasskeyRegistration>

function setBiometricSupport(value: boolean | Promise<boolean>) {
  Object.defineProperty(window, 'PublicKeyCredential', {
    configurable: true,
    value: {
      isUserVerifyingPlatformAuthenticatorAvailable: jest.fn(() => Promise.resolve(value)),
    },
  })
  Object.defineProperty(globalThis, 'PublicKeyCredential', {
    configurable: true,
    value: window.PublicKeyCredential,
  })
}

describe('BiometricSetupPage', () => {
  const push = jest.fn()
  const replace = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockUseRouter.mockReturnValue({ push, replace })
    setBiometricSupport(true)
    mockGetPasskeyRegistrationOptions.mockResolvedValue({ options: { challenge: 'challenge-1' } } as never)
    mockStartRegistration.mockResolvedValue({ id: 'registration-1' } as never)
    mockVerifyPasskeyRegistration.mockResolvedValue({ ok: true, credentialId: 'credential-1' } as never)
  })

  afterEach(() => {
    jest.runOnlyPendingTimers()
    jest.useRealTimers()
  })

  it('muestra loader mientras verifica soporte biometrico', () => {
    render(<BiometricSetupPage />)

    expect(screen.getByText(/verificando compatibilidad/i)).toBeInTheDocument()
  })

  it('omite la huella una sola vez sin dejar el paso incompatible en el historial', async () => {
    setBiometricSupport(false)

    render(<BiometricSetupPage />)

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'))
    expect(replace).toHaveBeenCalledTimes(1)
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Entrando…')
  })

  it('envía solo la respuesta, confirma la activación y sale del registro', async () => {
    render(<BiometricSetupPage />)

    fireEvent.click(await screen.findByRole('button', { name: /sí, activar huella/i }))

    await waitFor(() => expect(mockVerifyPasskeyRegistration).toHaveBeenCalledWith({ id: 'registration-1' }))
    expect(mockSetAuthBypass).toHaveBeenCalledTimes(1)
    expect(screen.getByText('¡Listo!')).toBeInTheDocument()

    act(() => {
      jest.advanceTimersByTime(1500)
    })
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('no cambia de página si el jugador salió después de confirmar', async () => {
    const { unmount } = render(<BiometricSetupPage />)
    fireEvent.click(await screen.findByRole('button', { name: /sí, activar huella/i }))
    await screen.findByText('¡Listo!')
    unmount()
    act(() => { jest.advanceTimersByTime(1500) })
    expect(replace).not.toHaveBeenCalled()
  })

  it('permite seguir mientras la comprobación del dispositivo sigue pendiente', async () => {
    let finish!: (supported: boolean) => void
    setBiometricSupport(new Promise<boolean>(resolve => { finish = resolve }))
    render(<BiometricSetupPage />)
    fireEvent.click(screen.getByRole('button', { name: /continuar sin activar/i }))
    await act(async () => { finish(false) })
    expect(replace).toHaveBeenCalledTimes(1)
    expect(mockGetPasskeyRegistrationOptions).not.toHaveBeenCalled()
  })

  it('permite saltar biometria sin registrar passkey', async () => {
    render(<BiometricSetupPage />)

    fireEvent.click(await screen.findByRole('button', { name: /ahora no/i }))

    expect(mockSetAuthBypass).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith('/')
    expect(mockGetPasskeyRegistrationOptions).not.toHaveBeenCalled()
  })

  it('retira el aviso de cancelación al volver a intentarlo', async () => {
    mockStartRegistration.mockRejectedValueOnce(new DOMException('Se cerró el diálogo', 'NotAllowedError'))
    render(<BiometricSetupPage />)
    fireEvent.click(await screen.findByRole('button', { name: /sí, activar huella/i }))
    expect(await screen.findByText(/verificación cancelada/i)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /sí, activar huella/i }))
    expect(screen.queryByText(/verificación cancelada/i)).not.toBeInTheDocument()
    expect(await screen.findByText('¡Listo!')).toBeVisible()
  })

  it('muestra error si el usuario cancela la verificacion biometrica', async () => {
    mockStartRegistration.mockRejectedValueOnce(new Error('NotAllowedError'))
    render(<BiometricSetupPage />)

    fireEvent.click(await screen.findByRole('button', { name: /sí, activar huella/i }))

    expect(await screen.findByText(/verificación cancelada/i)).toBeInTheDocument()
  })

  it.each(['sin API', 'error de plataforma'])('continúa sin registrar una credencial ante %s', async cause => {
    if (cause === 'sin API') Object.defineProperty(window, 'PublicKeyCredential', { configurable: true, value: undefined })
    else setBiometricSupport(Promise.reject(new Error('sin acceso al sensor')))
    render(<BiometricSetupPage />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'))
    expect(replace).toHaveBeenCalledTimes(1)
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Entrando…')
    expect(mockStartRegistration).not.toHaveBeenCalled()
    expect(mockVerifyPasskeyRegistration).not.toHaveBeenCalled()
  })

  it.each([
    ['opciones', 'No se pudieron obtener las opciones de registro.'],
    ['confirmación', 'Dispositivo no confirmado'],
    ['sensor', 'Error al configurar la biometría. Puedes intentar de nuevo.'],
  ])('no activa el acceso biométrico tras un fallo de %s', async (stage, message) => {
    if (stage === 'opciones') mockGetPasskeyRegistrationOptions.mockResolvedValueOnce({} as never)
    if (stage === 'confirmación') mockVerifyPasskeyRegistration.mockResolvedValueOnce({ error: message })
    if (stage === 'sensor') mockStartRegistration.mockRejectedValueOnce({})
    render(<BiometricSetupPage />)
    fireEvent.click(await screen.findByRole('button', { name: /sí, activar huella/i }))
    expect(await screen.findByText(message)).toBeVisible()
    if (stage === 'confirmación') {
      expect(mockVerifyPasskeyRegistration).toHaveBeenCalledWith({ id: 'registration-1' })
    } else expect(mockVerifyPasskeyRegistration).not.toHaveBeenCalled()
    expect(mockSetAuthBypass).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })
})
