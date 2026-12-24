import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DeviceSetup } from '../DeviceSetup'

const mockEnroll = jest.fn()
const mockNotify = jest.fn()
const mockStop = jest.fn()
const mockMic = jest.fn()
let mockLocked = false
let mockEnabled = false
jest.mock('@/components/providers/AppLockProvider', () => ({
  useAppLock: () => ({ isSupported: true, isEnabled: mockEnabled, isLocked: mockLocked, enroll: mockEnroll }),
}))
jest.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }))

function installed(matches: boolean) {
  window.matchMedia = jest.fn().mockReturnValue({ matches })
}
beforeEach(() => {
  localStorage.clear()
  jest.clearAllMocks()
  mockLocked = false
  mockEnabled = false
  installed(true)
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'default', requestPermission: mockNotify } })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: mockMic } })
  mockNotify.mockResolvedValue('granted')
  mockMic.mockResolvedValue({ getTracks: () => [{ stop: mockStop }] })
  mockEnroll.mockResolvedValue({ ok: true })
})
it('abre al instalar, espera un toque, libera el micrófono y permite activar el acceso del dispositivo', async () => {
  installed(false)
  render(<DeviceSetup userId="uno" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => { window.dispatchEvent(new Event('appinstalled')) })
  expect(await screen.findByRole('dialog')).toBeVisible()
  expect(mockNotify).not.toHaveBeenCalled()
  expect(mockMic).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Activar avisos y micrófono' }))
  await waitFor(() => expect(mockStop).toHaveBeenCalledTimes(1))
  expect(mockNotify).toHaveBeenCalledTimes(1)
  expect(mockMic).toHaveBeenCalledWith({ audio: true })
  fireEvent.click(screen.getByRole('button', { name: /huella o Face ID/i }))
  await waitFor(() => expect(mockEnroll).toHaveBeenCalledTimes(1))
})
it('permite continuar y recuerda la elección por jugador en la app instalada', async () => {
  const view = render(<DeviceSetup userId="uno" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Continuar al juego' }))
  view.unmount()
  render(<DeviceSetup userId="uno" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  render(<DeviceSetup userId="dos" />)
  expect(await screen.findByRole('dialog')).toBeVisible()
  expect(mockMic).not.toHaveBeenCalled()
})
it('no tapa el bloqueo ni solicita permisos denegados de nuevo', async () => {
  mockLocked = true
  Object.defineProperty(window.Notification, 'permission', { value: 'denied' })
  const view = render(<DeviceSetup userId="uno" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  mockLocked = false
  view.rerender(<DeviceSetup userId="uno" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Activar micrófono' }))
  await waitFor(() => expect(mockStop).toHaveBeenCalledTimes(1))
  expect(mockNotify).not.toHaveBeenCalled()
})
it('se abre de nuevo desde Perfil y refleja permisos cambiados en el sistema', async () => {
  installed(false)
  render(<DeviceSetup userId="uno" />)
  act(() => { window.dispatchEvent(new Event('mesa:device-setup')) })
  const allow = await screen.findByRole('button', { name: 'Activar avisos y micrófono' })
  Object.defineProperty(window.Notification, 'permission', { value: 'granted' })
  fireEvent.click(allow)
  await waitFor(() => expect(mockStop).toHaveBeenCalled())
  expect(mockNotify).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Activar avisos' })).toBeNull()
})
it('permite continuar si se cancela la activación biométrica', async () => {
  mockEnroll.mockResolvedValue({ ok: false, error: 'Activación cancelada' })
  render(<DeviceSetup userId="uno" />)
  fireEvent.click(await screen.findByRole('button', { name: /huella o Face ID/i }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Activación cancelada')
  fireEvent.click(screen.getByRole('button', { name: 'Continuar al juego' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('mantiene la revisión de permisos accesible sin almacenamiento persistente', async () => {
  const read = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('privado') })
  const write = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('privado') })
  try {
    mockEnabled = true
    render(<DeviceSetup userId="uno" />)
    expect(await screen.findByRole('status')).toHaveTextContent('Desbloqueo activado')
    fireEvent.click(screen.getByRole('button', { name: 'Continuar al juego' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revisar permisos pendientes' }))
    expect(screen.getByRole('dialog')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Activar avisos y micrófono' }))
    await waitFor(() => expect(mockStop).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Continuar al juego' }))
    expect(screen.queryByText('Revisar permisos pendientes')).toBeNull()
  } finally {
    read.mockRestore()
    write.mockRestore()
  }
})

describe('Android', () => {
  const ua = navigator.userAgent
  beforeEach(() => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Android 15' })
  })
  afterEach(() => { Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua }) })
  it('informa al abrir desde el perfil con permisos ya concedidos y huella activa', async () => {
    mockEnabled = true
    const scroll = jest.spyOn(window, 'scrollTo').mockImplementation(() => {})
    try {
      render(<DeviceSetup userId="uno" />)
      fireEvent.click(await screen.findByRole('button', { name: 'Activar avisos y micrófono' }))
      await waitFor(() => expect(mockStop).toHaveBeenCalled())
      expect(screen.queryByRole('region')).toBeNull()
      act(() => { window.dispatchEvent(new Event('mesa:device-setup')) })
      expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: 'instant' })
      expect(screen.getByRole('status')).toHaveTextContent(/Avisos.*Micrófono/)
      expect(mockNotify).toHaveBeenCalledTimes(1)
    } finally {
      scroll.mockRestore()
    }
  })

  it('orienta sobre el micrófono bloqueado y avisa al fallar la huella sin detalle', async () => {
    mockMic.mockRejectedValueOnce(new DOMException('Sin permiso', 'NotAllowedError'))
    mockEnroll.mockResolvedValueOnce({ ok: false })
    const scroll = jest.spyOn(window, 'scrollTo').mockImplementation(() => {})
    try {
      render(<DeviceSetup userId="uno" />)
      act(() => { window.dispatchEvent(new Event('mesa:device-setup')) })
      fireEvent.click(screen.getByRole('button', { name: 'Activar avisos y micrófono' }))
      expect(await screen.findByText(/Micrófono.*ajustes del sitio/)).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Activar huella' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo activar el desbloqueo.')
    } finally {
      scroll.mockRestore()
    }
  })

  it('lleva directamente a los permisos nativos y ofrece huella sin una pantalla intermedia', async () => {
    render(<DeviceSetup userId="uno" />)
    act(() => { window.dispatchEvent(new Event('appinstalled')) })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Activar avisos y micrófono' }))
    await waitFor(() => expect(mockStop).toHaveBeenCalledTimes(1))
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /Activar avisos/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Activar huella' }))
    await waitFor(() => expect(mockEnroll).toHaveBeenCalledTimes(1))
  })
  it('mantiene el recordatorio al regresar y reconoce la corrección en Ajustes', async () => {
    Object.defineProperty(window.Notification, 'permission', { configurable: true, value: 'denied' })
    const view = render(<DeviceSetup userId="uno" />)
    expect(await screen.findByText(/ajustes del sitio/i)).toBeVisible()
    view.unmount()
    render(<DeviceSetup userId="uno" />)
    expect(await screen.findByText(/ajustes del sitio/i)).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    Object.defineProperty(window.Notification, 'permission', { value: 'granted' })
    act(() => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(screen.queryByText(/ajustes del sitio/i)).toBeNull())
    expect(mockNotify).not.toHaveBeenCalled()
  })
})
