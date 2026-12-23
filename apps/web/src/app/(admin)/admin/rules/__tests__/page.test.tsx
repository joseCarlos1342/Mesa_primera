import { render, screen } from '@testing-library/react'
import AdminRulesPage from '../page'
import { getRulebook } from '@/app/actions/admin-settings'

jest.mock('@/app/actions/admin-settings', () => ({
  getRulebook: jest.fn(),
}))

jest.mock('@/components/admin/RulesEditor', () => ({
  RulesEditor: ({ initialContent }: { initialContent: string }) => <textarea aria-label="Editor de reglas" value={initialContent} readOnly />,
}))

const mockGetRulebook = getRulebook as jest.MockedFunction<typeof getRulebook>

describe('AdminRulesPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetRulebook.mockResolvedValue('# Reglamento vigente')
  })

  it('impide guardar un reglamento vacío cuando se pierde la lectura', async () => {
    mockGetRulebook.mockRejectedValueOnce(new Error('Sin conexión'))
    render(await AdminRulesPage())
    expect(screen.getByRole('alert')).toHaveTextContent('El editor queda bloqueado')
    expect(screen.queryByLabelText('Editor de reglas')).toBeNull()
    expect(screen.getByRole('link', { name: 'Volver a cargar' })).toHaveAttribute('href', '/admin/rules')
  })

  it('carga el reglamento y lo entrega al editor', async () => {
    render(await AdminRulesPage())

    expect(mockGetRulebook).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Reglas del local' })).toBeInTheDocument()
    expect(screen.getByLabelText('Editor de reglas')).toHaveValue('# Reglamento vigente')
  })

  it('explica formato markdown e historial de auditoria', async () => {
    render(await AdminRulesPage())

    expect(screen.getByRole('heading', { name: 'Formato Markdown' })).toBeInTheDocument()
    expect(screen.getByText('# Título')).toBeInTheDocument()
    expect(screen.getByText('Lista numerada')).toBeInTheDocument()
    expect(screen.getByText(/registro de auditoría/)).toBeInTheDocument()
    expect(screen.getByText(/no cambia las reglas técnicas/i)).toBeInTheDocument()
  })
})
