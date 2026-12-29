import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useActionState, useTransition } from 'react'
import { useSearchParams } from 'next/navigation'

import PlayerLoginPage from '../page'
import { checkPhoneHasPin, loginWithPhone, loginWithPin } from '../../../auth-actions'
jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useActionState: jest.fn(),
  useTransition: jest.fn(),
}))

jest.mock('next/navigation', () => ({
  useSearchParams: jest.fn(),
}))

jest.mock('../../../auth-actions', () => ({
  loginWithPin: jest.fn(),
  loginWithPhone: jest.fn(),
  checkPhoneHasPin: jest.fn(),
}))

jest.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: () => <div data-testid="turnstile-widget">Turnstile</div>,
}))

const mockUseActionState = useActionState as unknown as jest.Mock
const mockUseTransition = useTransition as unknown as jest.Mock
const mockUseSearchParams = useSearchParams as unknown as jest.Mock
const mockCheckPhoneHasPin = checkPhoneHasPin as jest.MockedFunction<typeof checkPhoneHasPin>
let currentPinTuple: ActionStateTuple
let currentOtpTuple: ActionStateTuple

type ActionStateTuple = [unknown, jest.Mock, boolean]

function setupActionStates(
  pinTuple: ActionStateTuple = [null, jest.fn(), false],
  otpTuple: ActionStateTuple = [null, jest.fn(), false],
) {
  currentPinTuple = pinTuple
  currentOtpTuple = otpTuple
  mockUseActionState.mockImplementation((action: unknown) => {
    if (action === loginWithPin) return currentPinTuple
    if (action === loginWithPhone) return currentOtpTuple
    throw new Error('Unexpected action passed to useActionState mock')
  })
}

function setupSearchParams(values: Record<string, string | null> = {}) {
  mockUseSearchParams.mockReturnValue({
    get: jest.fn((key: string) => values[key] ?? null),
  })
}

function renderPage() {
  return render(<PlayerLoginPage />)
}

async function fillPhoneAndBlur(value: string) {
  const input = screen.getByPlaceholderText('3001234567')
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
  await waitFor(() => expect(input).toHaveValue(value.replace(/\D/g, '')))
}

function passwordInput() {
  return screen.getByLabelText('Tu clave de 6 dígitos')
}

function fillPin(value: string) {
  const first = passwordInput()
  fireEvent.change(first, { target: { value } })
  return first
}

describe('PlayerLoginPage', () => {

  beforeEach(() => {
    jest.clearAllMocks()
    setupSearchParams()
    setupActionStates()
    mockUseTransition.mockReturnValue([
      false,
      (callback: () => void | Promise<void>) => {
        void callback()
      },
    ])
    mockCheckPhoneHasPin.mockResolvedValue(true)
  })

  it('renderiza el login base con PIN, turnstile y links clave', () => {
    renderPage()

    expect(screen.getByRole('main')).toHaveTextContent(/Beta 1 gratuita.*fichas de prueba sin valor en dinero.*sin pagos/i)
    const limits = screen.getByRole('link', { name: /ver límites de la beta/i })
    expect(limits).toHaveAttribute('href', '/#promo')
    expect(limits).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('heading', { name: /inicia sesión/i, level: 1 })).toBeInTheDocument()
    expect(screen.getByPlaceholderText('3001234567')).toBeInTheDocument()
    expect(screen.getByLabelText('Tu número de celular')).toHaveAttribute('name', 'phone')
    expect(screen.getByLabelText('Tu número de celular')).toHaveAttribute('autocomplete', 'username')
    expect(passwordInput()).toHaveAttribute('autocomplete', 'current-password')
    expect(passwordInput()).toHaveAttribute('type', 'password')
    expect(passwordInput()).toHaveAttribute('name', 'pin')
    expect(passwordInput()).toHaveValue('')
    expect(screen.getByTestId('turnstile-widget')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /google|huella/i })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /recupérala aquí/i })).toHaveAttribute('href', '/recovery')
    expect(screen.getByRole('link', { name: /regístrate aquí/i })).toHaveAttribute('href', '/register/player')
    expect(screen.getByRole('button', { name: /entrar a jugar/i })).toBeEnabled()
  })

  it('avisa de una sesión desplazada sin reflejar errores arbitrarios de la URL', () => {
    setupSearchParams({ kicked: 'true', error: 'GoogleFalló' })
    renderPage()

    expect(screen.getByText(/tu sesión anterior ha expirado/i)).toBeInTheDocument()
    expect(screen.queryByText(/googlefalló/i)).not.toBeInTheDocument()
  })

  it('desvincula OneSignal en una carga completa tras cierre forzado sin pedir permisos', async () => {
    const original = process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID
    process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = 'test-app-id'
    try {
      setupSearchParams({ kicked: 'true' })
      renderPage()
      const init = jest.fn().mockResolvedValue(undefined)
      const logout = jest.fn().mockResolvedValue(undefined)
      const login = jest.fn()
      const requestPermission = jest.fn()
      const optIn = jest.fn()
      const load = window.OneSignalDeferred?.at(-1)
      expect(load).toBeDefined()
      await load?.({
        init, logout, login,
        Notifications: { isPushSupported: jest.fn(), permissionNative: 'default', requestPermission },
        User: { PushSubscription: { optedIn: true, id: 'test', addEventListener: jest.fn(), removeEventListener: jest.fn(), optIn } },
      })
      expect(init).toHaveBeenCalledTimes(1)
      expect(logout).toHaveBeenCalledTimes(1)
      expect(login).not.toHaveBeenCalled()
      expect(requestPermission).not.toHaveBeenCalled()
      expect(optIn).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) delete process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID
      else process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = original
      delete window.OneSignalDeferred
      document.querySelector('script[data-onesignal-sdk]')?.remove()
    }
  })

  it('valida teléfono inválido localmente y sanea caracteres no numéricos', async () => {
    renderPage()

    await fillPhoneAndBlur('30a')

    expect(screen.getByPlaceholderText('3001234567')).toHaveValue('30')
    expect(screen.getByText(/número inválido|10 dígitos|debe empezar por 3/i)).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    expect(screen.queryByText(/número inválido|10 dígitos|debe empezar por 3/i)).not.toBeInTheDocument()
  })

  it('valida PIN inválido localmente y sanea caracteres no numéricos', () => {
    renderPage()

    const pinInput = fillPin('12a')
    fireEvent.blur(pinInput)

    expect(passwordInput()).toHaveValue('12')
    expect(screen.getByText(/exactamente 6 dígitos numéricos/i)).toBeInTheDocument()

    // Ya tocado: corregir revalida al escribir y muestra el estado válido.
    fillPin('123456')
    expect(passwordInput()).toHaveValue('123456')
    expect(screen.queryByText(/exactamente 6 dígitos numéricos/i)).not.toBeInTheDocument()
  })

  it('muestra la llegada de una sesión cerrada como aviso y no como error', () => {
    setupSearchParams({ kicked: 'true' })
    renderPage()

    expect(screen.getByRole('status')).toHaveTextContent(/tu sesión anterior ha expirado/i)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cambia a flujo OTP cuando el teléfono no tiene PIN', async () => {
    mockCheckPhoneHasPin.mockResolvedValue(false)
    renderPage()

    await fillPhoneAndBlur('3001234567')

    await waitFor(() => {
      expect(screen.queryByLabelText('Tu clave de 6 dígitos')).toBeNull()
    })
    expect(screen.getByText(/tu cuenta aún no tiene clave/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /enviar código sms/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /recupérala aquí/i })).not.toBeInTheDocument()
  })

  it('mantiene flujo PIN cuando checkPhoneHasPin retorna null', async () => {
    mockCheckPhoneHasPin.mockResolvedValue(null)
    renderPage()

    await fillPhoneAndBlur('3001234567')

    await waitFor(() => {
      expect(passwordInput()).toBeVisible()
    })
    expect(screen.queryByText(/tu cuenta aún no tiene clave/i)).not.toBeInTheDocument()
  })

  it('muestra indicador de chequeo mientras useTransition reporta pending', async () => {
    mockUseTransition.mockReturnValue([
      true,
      (callback: () => void | Promise<void>) => {
        void callback()
      },
    ])
    renderPage()

    await fillPhoneAndBlur('3001234567')

    expect(screen.getByText('Comprobando tu cuenta…')).toBeInTheDocument()
    expect(screen.queryByTestId('field-valid')).not.toBeInTheDocument()
  })

  it('renderiza error del server action PIN y pending state del submit', () => {
    setupActionStates([{ error: 'Número o clave incorrectos.' }, jest.fn(), true], [null, jest.fn(), false])
    renderPage()

    expect(screen.getByText(/número o clave incorrectos/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /autenticando/i })).toBeDisabled()
  })

  it('prioriza fieldErrors de OTP cuando el flujo cambió a hasPin false', async () => {
    mockCheckPhoneHasPin.mockResolvedValue(false)
    setupActionStates(
      [null, jest.fn(), false],
      [{ fieldErrors: { phone: 'Teléfono bloqueado temporalmente' }, error: 'OTP falló' }, jest.fn(), false],
    )
    renderPage()

    await fillPhoneAndBlur('3001234567')

    await waitFor(() => {
      expect(screen.getByText(/teléfono bloqueado temporalmente/i)).toBeInTheDocument()
    })
    expect(screen.getByText(/otp falló/i)).toBeInTheDocument()
  })

  it('permite pegar un celular colombiano sin truncar sus últimos dígitos', () => {
    renderPage()
    const phone = screen.getByLabelText('Tu número de celular')
    fireEvent.paste(phone, { clipboardData: { getData: () => '+57 (300) 123 4567' } })
    expect(phone).toHaveValue('3001234567')
  })

  it('no avisa antes de escribir ni borra la clave al pegar el mismo número con prefijo', async () => {
    renderPage()
    await fillPhoneAndBlur('3001234567')
    fireEvent.blur(passwordInput())
    expect(screen.queryByText(/exactamente 6 dígitos numéricos/i)).toBeNull()
    fillPin('012345')
    const phone = screen.getByLabelText('Tu número de celular')
    fireEvent.paste(phone, { clipboardData: { getData: () => '+57 (300) 123 4567' } })
    expect(new FormData(phone.closest('form')!).get('pin')).toBe('012345')
  })

  it('al cambiar de celular borra la clave, vuelve a ocultarla y descarta la validación anterior', async () => {
    renderPage()
    await fillPhoneAndBlur('3001234567')
    const first = fillPin('012345')
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar clave' }))
    expect(first).toHaveAttribute('type', 'text')
    fireEvent.blur(first)
    const phone = screen.getByLabelText('Tu número de celular')
    fireEvent.change(phone, { target: { value: '3012345678' } })
    const field = passwordInput()
    expect(field).toHaveAttribute('type', 'password')
    expect(field).toHaveValue('')
    expect(new FormData(phone.closest('form')!).get('pin')).toBe('')
    expect(screen.getByRole('button', { name: 'Mostrar clave' })).toBeEnabled()
    fillPin('0')
    expect(screen.queryByText(/exactamente 6 dígitos numéricos/i)).toBeNull()
  })

  it('solo conserva el aviso de acceso para el intento al que corresponde', async () => {
    const { rerender } = renderPage()
    await fillPhoneAndBlur('3001234567')
    fillPin('012345')
    const reject = () => {
      setupActionStates([{ error: 'Número o clave incorrectos.' }, jest.fn(), false])
      rerender(<PlayerLoginPage />)
      expect(screen.getByText(/número o clave incorrectos/i)).toBeVisible()
    }
    reject()
    fillPin('012346')
    expect(screen.queryByText(/número o clave incorrectos/i)).toBeNull()
    reject()
    fireEvent.change(screen.getByLabelText('Tu número de celular'), { target: { value: '3012345678' } })
    expect(screen.queryByText(/número o clave incorrectos/i)).toBeNull()
  })

  it('descarta los avisos del SMS al cambiar de una cuenta sin clave a otra', async () => {
    mockCheckPhoneHasPin.mockResolvedValue(false)
    const { rerender } = renderPage()
    await fillPhoneAndBlur('3001234567')
    await screen.findByRole('button', { name: /enviar código sms/i })
    setupActionStates([null, jest.fn(), false], [{
      error: 'No se envió el mensaje.', fieldErrors: { phone: 'Celular anterior' },
    }, jest.fn(), false])
    rerender(<PlayerLoginPage />)
    expect(screen.getByText('No se envió el mensaje.')).toBeVisible()
    await fillPhoneAndBlur('3012345678')
    await screen.findByRole('button', { name: /enviar código sms/i })
    expect(screen.queryByText('No se envió el mensaje.')).toBeNull()
    expect(screen.queryByText('Celular anterior')).toBeNull()
  })

  it('conserva la respuesta más reciente al corregir el celular y volver al número inicial', async () => {
    const earlier = Promise.withResolvers<boolean>()
    mockCheckPhoneHasPin.mockReturnValueOnce(earlier.promise).mockResolvedValueOnce(true)
    renderPage()
    await fillPhoneAndBlur('3001234567')
    fireEvent.change(screen.getByLabelText('Tu número de celular'), { target: { value: '300123456' } })
    await fillPhoneAndBlur('3001234567')
    await act(async () => { earlier.resolve(false) })
    expect(screen.getByRole('button', { name: /entrar a jugar/i })).toBeEnabled()
    expect(screen.queryByText(/tu cuenta aún no tiene clave/i)).toBeNull()
  })

  it('mantiene el acceso con clave si se interrumpe la consulta del celular', async () => {
    mockCheckPhoneHasPin.mockRejectedValueOnce(new Error('Sin conexión'))
    renderPage()
    await fillPhoneAndBlur('3001234567')
    expect(screen.getByRole('button', { name: /entrar a jugar/i })).toBeEnabled()
  })
})
