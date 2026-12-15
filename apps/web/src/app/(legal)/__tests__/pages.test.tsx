import { render, screen } from '@testing-library/react'
import PrivacyPage, { metadata as privacyMetadata } from '../privacy/page'
import TermsPage, { metadata as termsMetadata } from '../terms/page'
import LegalLayout from '../layout'

describe('legal layout', () => {
  it('envuelve el contenido con PageNav, main accesible y LandingFooter', () => {
    render(
      <LegalLayout>
        <p>Contenido legal</p>
      </LegalLayout>,
    )

    // PageNav aporta la barra pública (nav "Principal").
    expect(screen.getByRole('navigation', { name: 'Principal' })).toBeInTheDocument()
    // El contenido va dentro del landmark principal.
    const main = screen.getByRole('main')
    expect(main).toHaveAttribute('id', 'contenido-principal')
    expect(main).toHaveTextContent('Contenido legal')
    // LandingFooter cierra la página.
    expect(screen.getByRole('contentinfo')).toBeInTheDocument()
  })
})

describe('legal pages', () => {
  it('explica en las condiciones los límites de la campaña y el destino de las fichas al cierre', () => {
    render(<TermsPage />)

    const terms = screen.getByRole('article')
    expect(termsMetadata.description).toContain('Beta 1')
    expect(terms).toHaveTextContent(/16\.000\.000/)
    expect(terms).toHaveTextContent(/100\.000/)
    expect(terms).toHaveTextContent(/50\.000/)
    expect(terms).toHaveTextContent(/30 días/)
    expect(terms).toHaveTextContent(/no se trasladan a futuras versiones/i)
    expect(terms).toHaveTextContent(/60 segundos/)
    expect(terms).toHaveTextContent(/contar un problema/i)
    expect(terms).toHaveTextContent(/sin pagar ni enviar comprobantes/i)
    expect(terms).not.toHaveTextContent(/comprobante de pago|aprobación manual|fondos retenidos|retiros se procesan/i)
  })

  it('distingue la actividad de prueba y los reportes de los pagos reales y conserva los derechos', () => {
    render(<PrivacyPage />)

    const privacy = screen.getByRole('article')
    expect(privacyMetadata.description).toContain('Beta 1')
    expect(privacy).toHaveTextContent(/movimientos de fichas de prueba/i)
    expect(privacy).toHaveTextContent(/audio.*dos minutos/i)
    expect(privacy).toHaveTextContent(/30 días desde el envío/i)
    expect(privacy).toHaveTextContent(/contar un problema/i)
    expect(privacy).toHaveTextContent(/inicio, lobby o mesa/i)
    expect(privacy).not.toHaveTextContent(/depósitos|retiros|financier[ao]/i)
    expect(privacy).toHaveTextContent(/revocar autorización/i)
    expect(privacy).toHaveTextContent(/solicitar eliminación/i)
    expect(privacy).toHaveTextContent(/si solicitas la eliminación de tu cuenta/i)
    expect(privacy).toHaveTextContent(/tu perfil, apodo y datos de autenticación serán eliminados/i)
    expect(privacy).toHaveTextContent(/anonimizados/i)
    expect(privacy).toHaveTextContent(/se conservarán de forma anónima/i)
    expect(screen.getByRole('link', { name: /soporte@/ })).toHaveAttribute('href', 'mailto:soporte@primerariveradalos4ases.com')
  })

  it('renderiza privacidad con metadata canonica y secciones de datos', () => {
    render(<PrivacyPage />)

    expect(privacyMetadata.title).toBe('Política de Privacidad')
    expect(screen.getByRole('heading', { name: 'Política de Privacidad' })).toBeInTheDocument()
    expect(screen.getAllByText(/primera riverada los 4 ases/i).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: /información que recopilamos/i })).toBeInTheDocument()
    expect(screen.getByText(/número de celular \(\+57\)/i)).toBeInTheDocument()
  })

  it('renderiza terminos con reglas de elegibilidad y billetera', () => {
    render(<TermsPage />)

    expect(termsMetadata.title).toBe('Términos y Condiciones')
    expect(screen.getByRole('heading', { name: 'Términos y Condiciones' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /elegibilidad y registro/i })).toBeInTheDocument()
    expect(screen.getByText(/mayor de 18 años/i)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /billetera/i })).toBeInTheDocument()
  })
})
