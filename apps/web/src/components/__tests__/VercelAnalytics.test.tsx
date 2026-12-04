import { render } from '@testing-library/react'
import { VercelAnalytics, sanitizeAnalyticsEvent } from '../VercelAnalytics'

const captured: { beforeSend?: (e: { type: string; url: string }) => unknown }[] = []
jest.mock('@vercel/analytics/next', () => ({
  Analytics: (props: { beforeSend?: (e: { type: string; url: string }) => unknown }) => {
    captured.push(props)
    return null
  },
}))

describe('VercelAnalytics', () => {
  it.each([
    ['página pública', 'https://primerariveradalos4ases.com/rules', 'https://primerariveradalos4ases.com/rules'],
    ['quita la query y el fragmento', 'https://primerariveradalos4ases.com/lobby?token=secreto#x', 'https://primerariveradalos4ases.com/lobby'],
  ])('%s', (_caso, url, expected) => {
    expect(sanitizeAnalyticsEvent({ type: 'pageview', url })).toEqual({ type: 'pageview', url: expected })
  })

  it.each([
    'https://primerariveradalos4ases.com/admin',
    'https://primerariveradalos4ases.com/admin/spectate/room-1',
  ])('no envía el panel admin: %s', url => {
    expect(sanitizeAnalyticsEvent({ type: 'pageview', url })).toBeNull()
  })

  it('no envía una URL que no se puede leer', () => {
    expect(sanitizeAnalyticsEvent({ type: 'pageview', url: 'no es una url' })).toBeNull()
  })

  it('pasa el filtro al componente de Vercel', () => {
    render(<VercelAnalytics />)
    expect(captured.at(-1)?.beforeSend).toBe(sanitizeAnalyticsEvent)
  })
})
