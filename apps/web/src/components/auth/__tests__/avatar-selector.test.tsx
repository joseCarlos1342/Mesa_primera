import * as photo from '../registration-photo'
import { act, fireEvent, render, screen, within } from '@testing-library/react'

import { AvatarSelector } from '../avatar-selector'

jest.mock('../registration-photo', () => ({
  __esModule: true,
  ...jest.requireActual('../registration-photo'),
}))

describe('AvatarSelector', () => {
  it('renderiza el estado base con 4 identidades y CTA de expandir', () => {
    render(<AvatarSelector onSelect={jest.fn()} selectedId="as-oros" />)

    expect(screen.getByText(/identidad en la mesa/i)).toBeInTheDocument()
    expect(screen.getByText('Requerido')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: /identidad en la mesa/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /as de oros/i })).toHaveAttribute('aria-pressed', 'true')
    expect(within(screen.getByRole('button', { name: /as de oros/i })).getByAltText('')).toHaveAttribute('src', '/avatars/as-oros.webp')
    expect(screen.getByRole('button', { name: /rey de espadas/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /copa real/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /ficha elite/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /reina de diamantes/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /ver más identidades/i })).toBeInTheDocument()
  })

  it('expande y colapsa el catálogo de identidades', () => {
    render(<AvatarSelector onSelect={jest.fn()} selectedId="as-oros" />)

    fireEvent.click(screen.getByRole('button', { name: /ver más identidades/i }))

    expect(screen.getByRole('button', { name: /reina de diamantes/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /dados dorados/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /ver menos/i })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /ver menos/i }))

    expect(screen.queryByRole('button', { name: /reina de diamantes/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /ver más identidades/i })).toBeInTheDocument()
  })

  it('llama onSelect con el avatar elegido', () => {
    const onSelect = jest.fn()
    render(<AvatarSelector onSelect={onSelect} selectedId="as-oros" />)

    fireEvent.click(screen.getByRole('button', { name: /ficha elite/i }))

    expect(onSelect).toHaveBeenCalledWith('ficha-maestra')
  })

  it('muestra y oculta el tooltip al hacer hover', () => {
    render(<AvatarSelector onSelect={jest.fn()} selectedId="as-oros" />)

    const avatar = screen.getByRole('button', { name: /as de oros/i })
    fireEvent.mouseEnter(avatar)

    expect(screen.getByText(/la fortuna sonríe a los audaces/i)).toBeInTheDocument()

    fireEvent.mouseLeave(avatar)

    const tooltip = screen.getByText(/la fortuna sonríe a los audaces/i).closest('div')
    expect(tooltip).toHaveClass('opacity-0')
    expect(tooltip).toHaveClass('max-w-full', 'whitespace-normal')
  })
})

it('ofrece la foto del jugador junto al catálogo y rechaza archivos incompatibles', async () => {
  const onSelect = jest.fn()
  render(<AvatarSelector onSelect={onSelect} selectedId="as-oros" />)
  const input = screen.getByLabelText('Usar mi foto')
  expect(input).not.toHaveAttribute('name')
  fireEvent.change(input, { target: { files: [new File(['test'], 'no.svg', {type:'image/svg+xml'})] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('JPG')
  expect(onSelect).not.toHaveBeenCalled()
})

it('descarta el resultado tardío de la primera selección cuando se recibe otra', async () => {
  const old = Promise.withResolvers<{ id: string; data: string }>()
  const latest = Promise.withResolvers<{ id: string; data: string }>()
  const prepare = jest.spyOn(photo, 'preparePhoto').mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise)
  try {
    const select = jest.fn()
    const busy = jest.fn()
    const { container } = render(<AvatarSelector onSelect={select} onBusy={busy} />)
    const input = screen.getByLabelText('Usar mi foto')
    const choose = (name: string) => fireEvent.change(input, { target: { files: [new File(['x'], name)] } })
    choose('primera.jpg')
    expect(input).toBeDisabled()
    expect(busy).toHaveBeenCalledWith(true)
    choose('segunda.jpg')
    expect(prepare.mock.calls[0][1].aborted).toBe(true)
    await act(async () => old.resolve({ id: 'primera', data: 'data:image/jpeg;base64,YQ==' }))
    expect(select).not.toHaveBeenCalled()
    expect(screen.queryByAltText('Vista previa de tu foto')).toBeNull()
    expect(busy).not.toHaveBeenCalledWith(false)
    await act(async () => latest.resolve({ id: 'segunda', data: 'data:image/jpeg;base64,Yg==' }))
    expect(select).toHaveBeenCalledTimes(1)
    expect(busy).toHaveBeenLastCalledWith(false)
    expect(container.querySelector('input[name="photoRef"]')).toHaveValue('segunda')
  } finally {
    prepare.mockRestore()
  }
})

it('recupera el selector sin revelar un error desconocido', async () => {
  const prepare = jest.spyOn(photo, 'preparePhoto').mockRejectedValueOnce('detalle técnico')
  try {
    const select = jest.fn()
    render(<AvatarSelector onSelect={select} />)
    const input = screen.getByLabelText('Usar mi foto')
    fireEvent.change(input, { target: { files: [new File(['x'], 'foto.jpg')] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Prueba otra foto.')
    expect(input).toBeEnabled()
    expect(select).not.toHaveBeenCalled()
  } finally {
    prepare.mockRestore()
  }
})
