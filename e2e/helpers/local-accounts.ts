import { randomBytes, randomUUID } from 'node:crypto'
import { adminTotp } from './admin-session'
import { assertLocalTargetsOnly, createLocalAccount, LOCAL_PG_URL, LOCAL_SUPABASE_URL, psqlQuery, seedLocalTable } from './qa-etapa3'

async function auth<T>(path: string, body: object, token?: string): Promise<T> {
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const key = token ? anon : process.env.E2E_SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('Faltan las claves del clon local')
  const response = await fetch(LOCAL_SUPABASE_URL + '/auth/v1/' + path, {
    method: 'POST',
    redirect: 'error',
    headers: { apikey: key, Authorization: 'Bearer ' + (token ?? key), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error('Auth local rechazó la preparación de ' + path.split('/')[0] + ' (' + response.status + ')')
  return response.json()
}

async function login(credentials: object) {
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!anon) throw new Error('Falta la clave pública local')
  const result = await auth<{ access_token: string }>('token?grant_type=password', credentials, anon)
  if (!result.access_token) throw new Error('Auth local no entregó la sesión sintética')
  return result.access_token
}

async function setupAdmin() {
  const email = 'qa-' + randomUUID() + '@example.invalid'
  const password = randomBytes(24).toString('base64url') + 'Aa7!'
  const { id } = await auth<{ id: string }>('admin/users', { email, password, email_confirm: true })
  const role = psqlQuery(`update public.profiles set role='admin'
    where id=:'uid'::uuid and exists (select from auth.users where id=:'uid'::uuid and email=:'email')
    returning role`, { uid: id, email })
  if (role !== 'admin') throw new Error('No se pudo preparar el perfil sintético del panel')
  const token = await login({ email, password })
  const factor = await auth<{ id: string; totp: { secret: string } }>('factors', { factor_type: 'totp' }, token)
  const path = 'factors/' + factor.id
  const challenge = await auth<{ id: string }>(path + '/challenge', {}, token)
  process.env.E2E_ADMIN_TOTP_SECRET = factor.totp.secret
  await auth(path + '/verify', { challenge_id: challenge.id, code: adminTotp() }, token)
  process.env.E2E_LOCAL_ADMIN_ID = id
  process.env.E2E_ADMIN_EMAIL = email
  process.env.E2E_ADMIN_PASSWORD = password
}

export default async function setupLocalAccounts() {
  assertLocalTargetsOnly()
  const db = new URL(LOCAL_PG_URL)
  if (LOCAL_SUPABASE_URL !== 'http://127.0.0.1:54321' || db.hostname !== '127.0.0.1' ||
      db.port !== '54322' || db.pathname !== '/postgres' || db.search || db.protocol !== 'postgresql:') {
    throw new Error('Usa solo el clon desechable de Supabase en los puertos locales 54321 y 54322')
  }
  const requested = new Set(process.env.E2E_LOCAL_FIXTURES?.split(','))
  if (!requested.size || [...requested].some(item => !['player', 'admin', 'deal'].includes(item))) {
    throw new Error('Indica las cuentas locales necesarias con player, admin o deal')
  }
  const tag = randomUUID().slice(0, 8)
  if (requested.has('player')) {
    const account = await createLocalAccount(tag, 1)
    process.env.E2E_PLAYER_PHONE = account.phoneLocal
    process.env.E2E_PLAYER_PIN = account.pin
    process.env.E2E_TRUSTED_DEVICE_ID = account.deviceId
  }
  if (requested.has('admin')) await setupAdmin()
  if (requested.has('deal')) {
    const table = await seedLocalTable('QA privacidad ' + tag)
    const players = []
    for (const seat of [2, 3, 4]) {
      const account = await createLocalAccount(tag, seat)
      const accessToken = await login({ phone: account.phoneE164, password: account.pin })
      const rotation = await fetch(LOCAL_SUPABASE_URL + '/rest/v1/rpc/rotate_my_profile_device', {
        method: 'POST',
        redirect: 'error',
        headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!rotation.ok || !await rotation.json()) throw new Error('Auth local no confirmó el dispositivo de la mesa')
      players.push({ userId: account.userId, accessToken })
    }
    process.env.E2E_ADMIN_DEAL = JSON.stringify({ tableName: table.name, players })
  }
}
