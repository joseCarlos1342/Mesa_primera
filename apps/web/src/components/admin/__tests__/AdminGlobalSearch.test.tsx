import { fireEvent, render, screen } from '@testing-library/react'
import { AdminGlobalSearch } from '../AdminGlobalSearch'

jest.mock('next/navigation', () => ({ useRouter: jest.fn() }))

import { useRouter } from 'next/navigation'
const mockUseRouter = useRouter as jest.MockedFunction<typeof useRouter>

describe('AdminGlobalSearch', () => {
  const push = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    mockUseRouter.mockReturnValue({ push } as never)
  })

  it('usa type=search con etiqueta accesible y tecla de envío "buscar"', () => {
    render(<AdminGlobalSearch />)
    const input = screen.getByRole('searchbox', { name: /búsqueda global admin/i })
    expect(input).toHaveAttribute('type', 'search')
    expect(input).toHaveAttribute('enterkeyhint', 'search')
  })

  it('envía a consultas con la búsqueda codificada y avisa al cerrar', () => {
    const onSubmitted = jest.fn()
    const onQueryChange = jest.fn()
    render(<AdminGlobalSearch onSubmitted={onSubmitted} onQueryChange={onQueryChange} />)
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: ' seed #12 ' } })
    fireEvent.submit(input.closest('form')!)

    expect(onQueryChange).toHaveBeenCalledWith(' seed #12 ')
    expect(push).toHaveBeenCalledWith('/admin/consultas?q=seed%20%2312')
    expect(onSubmitted).toHaveBeenCalled()
  })

  it('no envía una búsqueda vacía', () => {
    render(<AdminGlobalSearch />)
    fireEvent.submit(screen.getByRole('searchbox').closest('form')!)
    expect(push).not.toHaveBeenCalled()
  })

  it('enfoca el campo con F o / cuando el atajo está activo', () => {
    render(<AdminGlobalSearch shortcut />)
    const input = screen.getByRole('searchbox')
    fireEvent.keyDown(window, { key: 'f' })
    expect(input).toHaveFocus()
    input.blur()
    fireEvent.keyDown(window, { key: '/' })
    expect(input).toHaveFocus()
    expect(screen.getByText('F').tagName).toBe('KBD')
  })

  it('ignora el atajo mientras se escribe en otro campo o con modificadores', () => {
    render(
      <>
        <input aria-label="otro" />
        <AdminGlobalSearch shortcut />
      </>,
    )
    const other = screen.getByLabelText('otro')
    other.focus()
    fireEvent.keyDown(other, { key: 'f' })
    expect(other).toHaveFocus()
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(screen.getByRole('searchbox')).not.toHaveFocus()
  })

  it('sin atajo no escucha el teclado', () => {
    render(<AdminGlobalSearch />)
    fireEvent.keyDown(window, { key: 'f' })
    expect(screen.getByRole('searchbox')).not.toHaveFocus()
  })
})
