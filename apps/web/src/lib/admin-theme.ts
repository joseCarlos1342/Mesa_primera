export const ADMIN_THEME_COOKIE = 'admin_theme'
export const ADMIN_THEMES = ['system', 'light', 'dark'] as const
export type AdminTheme = (typeof ADMIN_THEMES)[number]

/** Un año: es una preferencia de interfaz, no una credencial. */
const ADMIN_THEME_MAX_AGE = 60 * 60 * 24 * 365

export function parseAdminTheme(value: string | null | undefined): AdminTheme {
  return ADMIN_THEMES.includes(value as AdminTheme) ? (value as AdminTheme) : 'system'
}

/** Cookie legible por el servidor para pintar el tema correcto sin parpadeo. */
export function serializeAdminThemeCookie(theme: AdminTheme) {
  return `${ADMIN_THEME_COOKIE}=${theme}; Path=/; Max-Age=${ADMIN_THEME_MAX_AGE}; SameSite=Lax`
}
