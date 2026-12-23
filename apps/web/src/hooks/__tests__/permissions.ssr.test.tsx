/** @jest-environment node */
import { logoutOneSignalUser, OneSignalPushOptIn } from '@/components/OneSignalPushOptIn'
import { OrientationPortrait } from '@/components/OrientationPortrait'
import { renderToStaticMarkup } from 'react-dom/server'
import { useGamePermissions } from '../useGamePermissions'
import { useRequirementCheck } from '../useRequirementCheck'
import { playerSocketEndpoint } from '../useNotificationSocket'

jest.mock('@/utils/supabase/client', () => ({ createClient: jest.fn() }))

it('el primer render del servidor no supone permisos ni dispositivo móvil', async () => {
  let request: () => Promise<void>
  function Probe() {
    const game = useGamePermissions()
    const check = useRequirementCheck()
    request = check.requestPermissions
    return <span>{JSON.stringify([game.isMobile, game.allGranted, check.ready])}</span>
  }
  expect(renderToStaticMarkup(<Probe />)).toBe('<span>[false,false,false]</span>')
  await expect(request!()).resolves.toBeUndefined()
})

it('no infiere un servidor remoto para enviar credenciales sin configuración', () => {
  const env = process.env
  try {
    process.env = { ...env }
    delete process.env.NEXT_PUBLIC_SOCKET_URL
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { protocol: 'https:', hostname: 'mesa.test' } },
    })
    expect(playerSocketEndpoint('notifications')).toBeNull()
    expect(playerSocketEndpoint('community')).toBeNull()
  } finally {
    process.env = env
    Reflect.deleteProperty(globalThis, 'window')
  }
})

it('no monta controles de notificaciones ni usa el dispositivo durante el render del servidor', async () => {
  expect(renderToStaticMarkup(<><OneSignalPushOptIn userId="yo" /><OrientationPortrait /></>)).toBe('')
  await expect(logoutOneSignalUser()).resolves.toBeUndefined()
})
