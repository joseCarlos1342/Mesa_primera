import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
})
