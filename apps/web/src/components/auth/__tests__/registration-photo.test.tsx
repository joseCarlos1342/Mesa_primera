import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AvatarSelector } from '../avatar-selector'
import { RegistrationPhoto, saveRegistrationPhoto, clearPhoto, preparePhoto } from '../registration-photo'

const mockRefresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mockRefresh }) }))

const mockUpload = jest.fn()
const mockRemove = jest.fn()
const mockSingle = jest.fn()
const mockUpdate = jest.fn()
const mockFilter = jest.fn()
jest.mock('@/utils/supabase/client', () => ({
  createClient: () => ({
    storage: { from: () => ({
      upload: mockUpload, remove: mockRemove,
      getPublicUrl: () => ({ data: { publicUrl: 'https://example.org/avatar.jpg' } }),
    }) },
    from: () => ({ update: mockUpdate }),
  }),
}))

function draft(until = Date.now() + 4000) {
  sessionStorage.setItem('beta1.registration-photo', JSON.stringify({
    id: 'foto', data: 'data:image/jpeg;base64,CQ==', until,
  }))
}
beforeEach(() => {
  clearPhoto()
  jest.clearAllMocks()
  mockUpload.mockResolvedValue({ error: null })
  mockSingle.mockResolvedValue({ data: { id: 'yo' }, error: null })
  const query = { eq: mockFilter, select: () => ({ single: mockSingle }) }
  mockFilter.mockReturnValue(query)
  mockUpdate.mockReturnValue(query)
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: () => 'archivo' })
})
it('sube una sola vez en la carpeta del jugador y respeta cambios posteriores del perfil', async () => {
  draft()
  expect(await saveRegistrationPhoto('otra', 'otra-foto')).toBe(false)
  expect(mockUpload).not.toHaveBeenCalled()
  expect(await saveRegistrationPhoto('yo', 'foto')).toBe(true)
  expect(await saveRegistrationPhoto('yo', 'foto')).toBe(false)
  expect(mockUpload).toHaveBeenCalledTimes(1)
  expect(mockUpload).toHaveBeenCalledWith('yo/avatar-archivo.jpg', new Uint8Array([9]), { contentType: 'image/jpeg', upsert: false })
  expect(mockUpdate).toHaveBeenCalledWith({ avatar_url: 'https://example.org/avatar.jpg' })
  expect(mockFilter).toHaveBeenCalledWith('id', 'yo')
  expect(mockFilter).toHaveBeenCalledWith('avatar_url', 'as-oros')
})
it('descarta la imagen al vencer', async () => {
  draft(1)
  await expect(saveRegistrationPhoto('yo', 'foto')).rejects.toThrow()
  expect(mockUpload).not.toHaveBeenCalled()
  expect(sessionStorage.getItem('beta1.registration-photo')).toBeNull()
})
it('elimina el objeto si el perfil ya tiene otra foto', async () => {
  draft()
  mockSingle.mockResolvedValue({ error: true })
  await expect(saveRegistrationPhoto('yo', 'foto')).rejects.toThrow()
  expect(mockRemove).toHaveBeenCalledWith(['yo/avatar-archivo.jpg'])
})
it('no modifica el perfil si falla Storage', async () => {
  draft()
  mockUpload.mockResolvedValue({ error: true })
  await expect(saveRegistrationPhoto('yo', 'foto')).rejects.toThrow()
  expect(mockUpdate).not.toHaveBeenCalled()
})
it('actualiza la cabecera cuando la foto se guarda al entrar', async () => {
  draft()
  render(<RegistrationPhoto userId="yo" reference="foto" />)
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1))
})
it('ofrece volver a subir la foto desde el perfil si falla el guardado', async () => {
  draft()
  mockUpload.mockResolvedValue({ error: true })
  render(<RegistrationPhoto userId="yo" reference="foto" />)
  expect(await screen.findByRole('alert')).toHaveTextContent('Perfil')
  expect(mockRefresh).not.toHaveBeenCalled()
})
it('recorta la foto al centro, envía solo su referencia y la descarta al elegir otra identidad', async () => {
  const drawImage = jest.fn()
  const original = window.Image
  const oldUrl = URL.createObjectURL
  const oldRevoke = URL.revokeObjectURL
  try {
    Object.defineProperty(window, 'Image', { configurable: true, value: jest.fn(() => ({
      decode: jest.fn().mockResolvedValue(undefined), naturalWidth: 1200, naturalHeight: 800,
    })) })
    URL.createObjectURL = jest.fn(() => 'blob:prueba')
    URL.revokeObjectURL = jest.fn()
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
    jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,CQ==')
    const abandoned = jest.fn()
    const first = render(<AvatarSelector selectedId="as-oros" onSelect={abandoned} />)
    fireEvent.change(screen.getByLabelText('Usar mi foto'), {
      target: { files: [new File(['old'], 'anterior.png', { type: 'image/png' })] },
    })
    first.unmount()
    draft()
    await Promise.resolve()
    await Promise.resolve()
    expect(abandoned).not.toHaveBeenCalled()
    expect(JSON.parse(sessionStorage.getItem('beta1.registration-photo')!).id).toBe('foto')
    const select = jest.fn()
    const { container } = render(<form><AvatarSelector selectedId="as-oros" onSelect={select} /></form>)
    fireEvent.change(screen.getByLabelText('Usar mi foto'), {
      target: { files: [new File(['image'], 'foto.png', { type: 'image/png' })] },
    })
    expect(await screen.findByAltText('Vista previa de tu foto')).toBeVisible()
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 200, 0, 800, 800, 0, 0, 512, 512)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:prueba')
    expect(new FormData(container.querySelector('form')!).get('photoRef')).toBe('archivo')
    expect(mockUpload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /rey de espadas/i }))
    expect(sessionStorage.getItem('beta1.registration-photo')).toBeNull()
    expect(screen.queryByAltText('Vista previa de tu foto')).toBeNull()
  } finally {
    window.Image = original
    URL.createObjectURL = oldUrl
    URL.revokeObjectURL = oldRevoke
    jest.restoreAllMocks()
  }
})

it('puede salir sin permisos de almacenamiento local', () => {
  const remove = jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('bloqueado') })
  try {
    clearPhoto()
    expect(remove).toHaveBeenCalledWith('beta1.registration-photo')
    expect(mockUpload).not.toHaveBeenCalled()
  } finally {
    remove.mockRestore()
  }
})

it.each([0, 10 * 1024 * 1024 + 1])('rechaza %i bytes antes de decodificar', async size => {
  const file = new File([], 'foto.jpg', { type: 'image/jpeg' })
  Object.defineProperty(file, 'size', { value: size })
  await expect(preparePhoto(file, new AbortController().signal)).rejects.toThrow('hasta 10 MB')
  expect(sessionStorage.getItem('beta1.registration-photo')).toBeNull()
})

it.each(['vacía', 'excesiva', 'sin contexto', 'sin JPEG'])('descarta la imagen %s y libera su URL', async scenario => {
  const original = window.Image
  const oldUrl = URL.createObjectURL
  const oldRevoke = URL.revokeObjectURL
  try {
    Object.defineProperty(window, 'Image', { configurable: true, value: jest.fn(() => ({
      decode: async () => {}, naturalWidth: scenario === 'vacía' ? 0 : 8000,
      naturalHeight: scenario === 'excesiva' ? 8001 : 8000,
    })) })
    URL.createObjectURL = jest.fn(() => 'blob:temporal')
    URL.revokeObjectURL = jest.fn()
    const drawImage = jest.fn()
    const context = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      scenario === 'sin contexto' ? null : { drawImage } as unknown as CanvasRenderingContext2D,
    )
    jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,CQ==')
    const file = new File(['x'], 'foto.jpg', { type: 'image/jpeg' })
    await expect(preparePhoto(file, new AbortController().signal)).rejects.toThrow('No pudimos preparar la foto')
    expect(context).toHaveBeenCalledTimes(scenario.startsWith('sin') ? 1 : 0)
    expect(drawImage).toHaveBeenCalledTimes(scenario === 'sin JPEG' ? 1 : 0)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:temporal')
    expect(sessionStorage.getItem('beta1.registration-photo')).toBeNull()
  } finally {
    window.Image = original
    URL.createObjectURL = oldUrl
    URL.revokeObjectURL = oldRevoke
    jest.restoreAllMocks()
  }
})

it('oculta el detalle técnico si el navegador no puede crear la vista previa', async () => {
  const oldUrl = URL.createObjectURL
  try {
    URL.createObjectURL = jest.fn(() => { throw new Error('detalle del navegador') })
    const file = new File(['x'], 'foto.jpg', { type: 'image/jpeg' })
    await expect(preparePhoto(file, new AbortController().signal)).rejects.toThrow('No pudimos preparar la foto')
    expect(sessionStorage.getItem('beta1.registration-photo')).toBeNull()
  } finally {
    URL.createObjectURL = oldUrl
  }
})
