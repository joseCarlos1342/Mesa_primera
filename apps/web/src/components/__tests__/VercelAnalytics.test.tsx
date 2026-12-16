import { render } from '@testing-library/react'
import { VercelAnalytics, sanitizeAnalyticsEvent } from '../VercelAnalytics'

const mockSpeed = jest.fn(() => null)
const mockPath = jest.fn(() => '/lobby')
jest.mock('next/navigation', () => ({ usePathname: () => mockPath() }))
jest.mock('@vercel/speed-insights/next', () => ({ SpeedInsights: () => mockSpeed() }))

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

  it.each(['/admin/tables', '/login/admin/mfa', '/register/admin'])('omite scripts de medición en %s', path => {
    mockPath.mockReturnValueOnce(path)
    const initial = captured.length
    mockSpeed.mockClear()
    render(<VercelAnalytics />)
    expect(captured).toHaveLength(initial)
    expect(mockSpeed).not.toHaveBeenCalled()
  })

  it('pasa el filtro al componente de Vercel', () => {
    render(<VercelAnalytics />)
    expect(captured.at(-1)?.beforeSend).toBe(sanitizeAnalyticsEvent)
  })
})
