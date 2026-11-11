import { ADMIN_THEME_COOKIE, parseAdminTheme, serializeAdminThemeCookie } from '../admin-theme'

describe('admin-theme', () => {
  it.each(['light', 'dark', 'system'] as const)('acepta %s', (theme) => {
    expect(parseAdminTheme(theme)).toBe(theme)
  })

  it.each([undefined, null, '', 'blue', 'DARK', 'dark; Path=/'])('usa system ante un valor no válido (%p)', (value) => {
    expect(parseAdminTheme(value)).toBe('system')
  })

  it('serializa la cookie con ruta, caducidad y SameSite', () => {
    const cookie = serializeAdminThemeCookie('dark')
    expect(cookie).toMatch(new RegExp(`^${ADMIN_THEME_COOKIE}=dark;`))
    expect(cookie).toContain('Path=/')
    expect(cookie).toContain('Max-Age=31536000')
    expect(cookie).toContain('SameSite=Lax')
  })
})
