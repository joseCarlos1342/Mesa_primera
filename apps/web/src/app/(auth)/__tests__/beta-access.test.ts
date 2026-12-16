import { reserveBetaSms } from '@/lib/security/beta-campaign'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import { createClient } from '@/utils/supabase/server'
import { checkDistributedRateLimit, redis } from '@/utils/redis'
import { verifyTurnstile } from '@/lib/security/turnstile'
import { enforceSessionPolicy } from '../auth-actions-helpers'
import * as actions from '../auth-actions'

jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT') }) }))
jest.mock('next/headers', () => ({ cookies: jest.fn() }))
jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/lib/security/beta-campaign', () => ({ betaCampaignError: jest.fn().mockResolvedValue(null), reserveBetaSms: jest.fn().mockResolvedValue('ticket') }))
jest.mock('@/lib/security/turnstile', () => ({ verifyTurnstile: jest.fn().mockResolvedValue({ success: true }) }))
jest.mock('../auth-actions-helpers', () => ({ enforceSessionPolicy: jest.fn() }))
jest.mock('@/app/actions/anti-fraud', () => ({ enforceRateLimiting: jest.fn().mockResolvedValue({ success: true }) }))
jest.mock('@/utils/redis', () => ({
  redis: { setex: jest.fn(), get: jest.fn(), consume: jest.fn(), expire: jest.fn() },
  checkDistributedRateLimit: jest.fn(),
  getClientIp: jest.fn().mockResolvedValue('192.0.2.1'),
}))

const phone = '3000000000'
const registration = { phone, fullName: 'José Carlos', nickname: 'Chepe', adult: 'on', terms: 'on' }
const pin = { pin: '456789', pinConfirm: '456789', flow: 'register' }
const otp = { token: '123456', flow: 'register' }

function form(fields: Record<string, string>) {
  const input = new FormData()
  Object.entries(fields).forEach(([key, value]) => input.set(key, value))
  return input
}

const auth = {
  signInWithOtp: jest.fn(), verifyOtp: jest.fn(), getUser: jest.fn(),
  signInWithPassword: jest.fn(), signOut: jest.fn(), updateUser: jest.fn(),
}
const rpc = jest.fn()
const cookie = new Map<string, string>()
const store = new Map<string, string>()
const write = jest.fn((name, value) => cookie.set(name, value))
const createAccount = () => expect(actions.registerPlayer(null, form(registration))).rejects.toThrow('NEXT_REDIRECT')
const verifyAccount = () => expect(actions.verifyOtp(null, form(otp))).rejects.toThrow('NEXT_REDIRECT')

beforeEach(() => {
  jest.clearAllMocks()
  store.clear()
  cookie.clear()
  ;(cookies as jest.Mock).mockResolvedValue({
    get: (name: string) => ({ value: cookie.get(name) }), set: write, delete: (name: string) => cookie.delete(name),
  })
  ;(redis.expire as jest.Mock).mockImplementation(async key => store.has(key))
  ;(redis.get as jest.Mock).mockImplementation(async (key) => store.get(key) ?? null)
  ;(redis.setex as jest.Mock).mockImplementation(async (key, _, value) => { store.set(key, value); return 'OK' })
  ;(redis.consume as jest.Mock).mockImplementation(async (key) => {
    const value = store.get(key)
    store.delete(key)
    return value ?? null
  })
  ;(checkDistributedRateLimit as jest.Mock).mockResolvedValue({ success: true })
  ;(createClient as jest.Mock).mockResolvedValue({ rpc, auth })
  rpc.mockImplementation(async (name) => ({ data: name === 'check_phone_exists' ? false : null, error: null }))
  const result = { data: { user: { id: 'player' } }, error: null }
  auth.signOut.mockResolvedValue({ error: null })
  auth.signInWithOtp.mockResolvedValue({ error: null })
  auth.signInWithPassword.mockResolvedValue(result)
  auth.verifyOtp.mockResolvedValue(result)
  auth.getUser.mockResolvedValue(result)
  auth.updateUser.mockResolvedValue({ error: null })
})

it('la demo no ofrece acciones de Google', () => {
  expect(Object.keys(actions).join(' ')).not.toMatch(/google|passkey/i)
})

it.each(['adult', 'terms'])('exige confirmación de %s en servidor antes de crear la cuenta', async field => {
  const result = await actions.registerPlayer(null, form({ ...registration, [field]: 'no' }))
  expect(result).toHaveProperty(['fieldErrors', field])
  expect(createClient).not.toHaveBeenCalled()
})

it('liga el SMS al flujo, consume el código y autoriza un solo cambio de PIN para el usuario verificado', async () => {
  await createAccount()
  expect(redirect).toHaveBeenCalledWith('/register/player/verify')
  expect(write).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ httpOnly: true, maxAge: 600, sameSite: 'lax' }))
  expect(JSON.stringify([...cookie])).not.toContain(phone)
  expect(JSON.stringify(jest.mocked(checkDistributedRateLimit).mock.calls)).not.toContain(phone)
  await expect(actions.verifyOtp(null, form({ ...otp, flow: 'device-verify' }))).resolves.toHaveProperty('error')
  expect(auth.verifyOtp).not.toHaveBeenCalled()
  await expect(actions.verifyOtp(null, form({ ...otp, phone: '+573111111111' }))).rejects.toThrow('NEXT_REDIRECT')
  expect(auth.verifyOtp).toHaveBeenCalledWith({ phone: '+57' + phone, token: otp.token, type: 'sms' })
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  expect(auth.verifyOtp).toHaveBeenCalledTimes(1)
  await expect(actions.setPlayerPin(null, form(pin))).rejects.toThrow('NEXT_REDIRECT')
  expect(redirect).toHaveBeenLastCalledWith('/dashboard')
  await expect(actions.setPlayerPin(null, form(pin))).resolves.toHaveProperty('error')
  expect(auth.updateUser).toHaveBeenCalledTimes(1)
})

it('el reenvío exige la verificación anti-bot y un reto vigente', async () => {
  await expect(actions.resendOtp('register', form({}))).resolves.toHaveProperty('error')
  await createAccount()
  jest.mocked(verifyTurnstile).mockResolvedValueOnce({ success: false, error: 'Bot' })
  await expect(actions.resendOtp('register', form({}))).resolves.toEqual({ error: 'Bot' })
  await expect(actions.resendOtp('register', form({}))).resolves.toEqual({ ok: true })
  expect(auth.signInWithOtp).toHaveBeenCalledTimes(2)
  expect(auth.signInWithOtp).toHaveBeenLastCalledWith({ phone: '+57' + phone, options: { shouldCreateUser: false } })
})

it.each([actions.registerPlayer, actions.loginWithPin, actions.startPinRecovery, actions.loginWithPhone])(
  'si Redis no responde, bloquea el intento antes de llegar a Auth', async submit => {
    ;(checkDistributedRateLimit as jest.Mock).mockRejectedValueOnce(new Error('redis'))
    await expect(submit(null, form({ ...registration, pin: pin.pin }))).resolves.toHaveProperty('error')
    expect(createClient).not.toHaveBeenCalled()
  },
)

it('rechaza la verificación y cierra la sesión parcial si falla elegibilidad', async () => {
  await createAccount()
  rpc.mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(enforceSessionPolicy).not.toHaveBeenCalled()
})

it('un cambio de usuario invalida la autorización para fijar el PIN', async () => {
  await createAccount()
  await verifyAccount()
  auth.getUser.mockResolvedValueOnce({ data: { user: { id: 'other' } }, error: null })
  await expect(actions.setPlayerPin(null, form(pin))).resolves.toHaveProperty('error')
  expect(auth.updateUser).not.toHaveBeenCalled()
})

it('el dispositivo solo se marca como confiable tras confirmación de la base', async () => {
  await createAccount()
  await verifyAccount()
  rpc.mockImplementation(async name => ({ error: name === 'register_trusted_device' ? { message: 'offline' } : null, data: null }))
  await expect(actions.setPlayerPin(null, form(pin))).resolves.toHaveProperty('error')
  expect(cookie.has('device_trusted_id')).toBe(false)
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(enforceSessionPolicy).not.toHaveBeenCalled()
})

it('el alta no envía un código sin cuota de SMS o sin persistencia del reto', async () => {
  ;(checkDistributedRateLimit as jest.Mock).mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false })
  await expect(actions.registerPlayer(null, form(registration))).resolves.toEqual({ error: expect.stringContaining('60 segundos') })
  ;(redis.setex as jest.Mock).mockRejectedValueOnce(new Error('offline'))
  await expect(actions.registerPlayer(null, form(registration))).resolves.toHaveProperty('error')
  expect(auth.signInWithOtp).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('la recuperación tampoco envía SMS al superar la cuota común del teléfono', async () => {
  rpc.mockResolvedValueOnce({ data: true, error: null })
  ;(checkDistributedRateLimit as jest.Mock).mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false })
  await expect(actions.startPinRecovery(null, form({ phone }))).resolves.toHaveProperty('error')
  expect(auth.signInWithOtp).not.toHaveBeenCalled()
})

it('limita intentos de PIN y código por número sin revelar el teléfono en la clave', async () => {
  const limit = checkDistributedRateLimit as jest.Mock
  limit.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false })
  await expect(actions.loginWithPin(null, form({ phone, pin: pin.pin }))).resolves.toHaveProperty('error')
  expect(auth.signInWithPassword).not.toHaveBeenCalled()
  await createAccount()
  limit.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false })
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  expect(auth.verifyOtp).not.toHaveBeenCalled()
  expect(JSON.stringify(limit.mock.calls)).not.toContain(phone)
})

it('la consulta de clave no acepta teléfonos inválidos ni usa memoria ante un corte de Redis', async () => {
  await expect(actions.checkPhoneHasPin('no')).resolves.toBeNull()
  ;(checkDistributedRateLimit as jest.Mock).mockRejectedValueOnce(new Error('redis'))
  await expect(actions.checkPhoneHasPin(phone)).resolves.toBeNull()
  expect(createClient).not.toHaveBeenCalled()
})

it('rechaza flujos desconocidos y códigos sin referencia, vencidos o con datos corruptos', async () => {
  await expect(actions.verifyOtp(null, form({ ...otp, flow: 'login' }))).resolves.toHaveProperty('error')
  cookie.set('beta_sms', 'not-valid')
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  await createAccount()
  ;(redis.get as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('corrupto')
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  expect(auth.verifyOtp).not.toHaveBeenCalled()
})

it('si se pierde el reto durante la verificación, no termina la sesión', async () => {
  await createAccount()
  ;(redis.consume as jest.Mock).mockRejectedValueOnce(new Error('offline'))
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(enforceSessionPolicy).not.toHaveBeenCalled()
})

it('si se pierde Redis tras el SMS no se puede autorizar una clave', async () => {
  await createAccount()
  ;(redis.setex as jest.Mock).mockResolvedValueOnce(null)
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(cookie.has('beta_pin')).toBe(false)
})

it('exige un permiso de PIN vigente para el flujo correcto, incluso si hay sesión', async () => {
  await createAccount()
  await verifyAccount()
  await expect(actions.setPlayerPin(null, form({ ...pin, flow: 'otro' }))).resolves.toHaveProperty('error')
  await expect(actions.setPlayerPin(null, form({ ...pin, flow: 'recovery' }))).resolves.toHaveProperty('error')
  ;(redis.consume as jest.Mock).mockRejectedValueOnce(new Error('offline'))
  await expect(actions.setPlayerPin(null, form(pin))).resolves.toHaveProperty('error')
  expect(auth.updateUser).not.toHaveBeenCalled()
})

it('si Redis cae, tampoco cambia el PIN ni siquiera con sesión vigente', async () => {
  await createAccount()
  await verifyAccount()
  ;(checkDistributedRateLimit as jest.Mock).mockRejectedValueOnce(new Error('redis'))
  await expect(actions.setPlayerPin(null, form(pin))).resolves.toHaveProperty('error')
  expect(auth.updateUser).not.toHaveBeenCalled()
})

it('una sanción impuesta después del SMS bloquea la nueva clave', async () => {
  await createAccount()
  await verifyAccount()
  rpc.mockResolvedValueOnce({ data: { blocked: true }, error: null })
  await expect(actions.setPlayerPin(null, form(pin))).resolves.toHaveProperty('error')
  expect(auth.updateUser).not.toHaveBeenCalled()
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
})

it('un error de dispositivo o sanción bloquea el login incluso si existe la cookie', async () => {
  cookie.set('device_trusted_id', 'device')
  rpc.mockResolvedValueOnce({ data: {}, error: null })
  await expect(actions.loginWithPin(null, form({ phone, pin: pin.pin }))).resolves.toHaveProperty('error')
  rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: true, error: { message: 'offline' } })
  await expect(actions.loginWithPin(null, form({ phone, pin: pin.pin }))).resolves.toHaveProperty('error')
  expect(auth.signOut).toHaveBeenCalledTimes(2)
  expect(enforceSessionPolicy).not.toHaveBeenCalled()
  expect(auth.signInWithOtp).not.toHaveBeenCalled()
})

it('el cierre de sesión descarta destinos externos', async () => {
  await expect(actions.signOut('//external.invalid/')).rejects.toThrow('NEXT_REDIRECT')
  expect(redirect).toHaveBeenCalledWith('/login/player')
})


it('renueva la misma referencia y la cookie diez minutos después de reenviar el SMS', async () => {
  await createAccount()
  const id = cookie.get('beta_sms')
  write.mockClear()
  await expect(actions.resendOtp('register', form({}))).resolves.toEqual({ ok: true })
  expect(redis.expire).toHaveBeenCalledWith('beta_sms:register:' + id, 600)
  expect(redis.setex).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledWith('beta_sms', id, expect.objectContaining({ maxAge: 600, httpOnly: true }))
  await verifyAccount()
})

it('un fallo del proveedor no amplía el plazo anterior', async () => {
  await createAccount()
  write.mockClear()
  auth.signInWithOtp.mockResolvedValueOnce({ error: { message: 'timeout' } })
  await expect(actions.resendOtp('register', form({}))).resolves.toHaveProperty('error')
  expect(redis.expire).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('no recrea una referencia consumida mientras se enviaba el nuevo SMS', async () => {
  await createAccount()
  write.mockClear()
  auth.signInWithOtp.mockImplementationOnce(async () => {
    await redis.consume('beta_sms:register:' + cookie.get('beta_sms'))
    return { error: null }
  })
  await expect(actions.resendOtp('register', form({}))).resolves.toHaveProperty('error')
  expect(write).not.toHaveBeenCalled()
  await expect(actions.verifyOtp(null, form(otp))).resolves.toHaveProperty('error')
  expect(auth.verifyOtp).not.toHaveBeenCalled()
})

it('no confirma el reenvío si Redis no puede ampliar el plazo', async () => {
  await createAccount()
  write.mockClear()
  jest.mocked(redis.expire).mockRejectedValueOnce(new Error('offline'))
  await expect(actions.resendOtp('register', form({}))).resolves.toHaveProperty('error')
  expect(write).not.toHaveBeenCalled()
})

it('un fallo de rotación tras confirmar el PIN cierra solo la sesión local y muestra una salida recuperable', async () => {
  await createAccount()
  await verifyAccount()
  write.mockClear()
  jest.mocked(redirect).mockClear()
  jest.mocked(enforceSessionPolicy).mockImplementationOnce(jest.requireActual('../auth-actions-helpers').enforceSessionPolicy)
  rpc.mockImplementation(async name => ({ data: null, error: name === 'rotate_my_profile_device' ? { code: 'offline' } : null }))
  await expect(actions.setPlayerPin(null, form(pin))).resolves.toEqual({ error: expect.stringMatching(/inicia sesión de nuevo/i) })
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(write).not.toHaveBeenCalled()
  expect(redirect).not.toHaveBeenCalled()
})

it('retoma un alta sin PIN desde otro navegador con un nuevo SMS sin volver a crear la cuenta', async () => {
  await createAccount()
  cookie.clear()
  store.clear()
  rpc.mockImplementation(async name => ({ data: name === 'user_has_pin' ? false : name === 'check_phone_exists' ? true : null, error: null }))
  await expect(actions.checkPhoneHasPin(phone)).resolves.toBe(false)
  await expect(actions.loginWithPhone(null, form({ phone }))).rejects.toThrow('NEXT_REDIRECT')
  expect(auth.signInWithOtp).toHaveBeenLastCalledWith({ phone: '+57' + phone, options: { shouldCreateUser: false } })
  await expect(actions.verifyOtp(null, form({ ...otp, flow: 'login-set-pin' }))).rejects.toThrow('NEXT_REDIRECT')
  expect(redirect).toHaveBeenLastCalledWith('/register/player/pin')
  await expect(actions.setPlayerPin(null, form(pin))).rejects.toThrow('NEXT_REDIRECT')
  expect(rpc).toHaveBeenCalledWith('sync_my_auth_profile', { p_confirm_pin: true })
  expect(redirect).toHaveBeenLastCalledWith('/dashboard')
})

it('no solicita un alta ni un reenvío sin reserva confirmada', async () => {
  jest.mocked(reserveBetaSms).mockResolvedValueOnce(null)
  await expect(actions.registerPlayer(null, form(registration))).resolves.toHaveProperty('error')
  expect(auth.signInWithOtp).not.toHaveBeenCalled()
  await createAccount()
  expect(reserveBetaSms).toHaveBeenLastCalledWith('+57' + phone, 'register')
  jest.mocked(reserveBetaSms).mockResolvedValueOnce(null)
  await expect(actions.resendOtp('register', form({}))).resolves.toHaveProperty('error')
  expect(reserveBetaSms).toHaveBeenLastCalledWith('+57' + phone, 'resend')
  expect(auth.signInWithOtp).toHaveBeenCalledTimes(1)
})

it('un teléfono sin cuenta no consume el cupo para retomar un alta sin PIN', async () => {
  rpc.mockResolvedValue({ data: false, error: null })
  await expect(actions.loginWithPhone(null, form({ phone }))).resolves.toHaveProperty('error')
  expect(reserveBetaSms).not.toHaveBeenCalled()
  expect(auth.signInWithOtp).not.toHaveBeenCalled()
})
