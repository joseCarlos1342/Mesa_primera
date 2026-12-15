import fs from 'fs'
import path from 'path'
import { metadata as login } from '../login/player/layout'
import { metadata as register } from '../register/player/layout'

const read = (relative: string) => fs.readFileSync(path.resolve(__dirname, '..', relative), 'utf-8')

const PLAYER_PAGES = [
  'login/player/page.tsx',
  'login/player/verify/page.tsx',
  'login/player/device-verify/page.tsx',
  'register/player/page.tsx',
  'register/player/verify/page.tsx',
  'register/player/pin/page.tsx',
  'recovery/page.tsx',
  'recovery/verify/page.tsx',
  'recovery/pin/page.tsx',
]

const ADMIN_PAGES = [
  'login/admin/page.tsx',
  'login/admin/mfa/page.tsx',
  'login/admin/mfa/setup/page.tsx',
  'login/admin/password/page.tsx',
  'login/admin/recovery/page.tsx',
  'register/admin/page.tsx',
]

/** Restos del estilo anterior (tarjeta de cristal, botón 3D con brillo, texto degradado). */
const LEGACY_LOOK = /bg-slate-950|rounded-\[2\.5rem\]|backdrop-blur-2xl|border-b-4|bg-clip-text|font-black|skew-x/

describe('auth layout regressions', () => {
  it.each([login, register])('identifica la beta en búsqueda y al compartir el acceso de jugador', (metadata) => {
    expect(metadata.title).not.toMatch(/Primera Riverada/i)
    expect(metadata.description).toMatch(/Beta 1.*fichas de prueba/i)
    expect(metadata.openGraph?.description).toBe(metadata.description)
  })

  it.each(PLAYER_PAGES)('%s usa AuthShell de "La baraja abierta" sin el estilo anterior', (page) => {
    const source = read(page)

    expect(source).toMatch(/<AuthShell/)
    expect(source).not.toMatch(LEGACY_LOOK)
    // Mundo player: nada del indigo funcional del admin.
    expect(source).not.toMatch(/indigo-|AdminAuthShell/)
  })

  it.each(ADMIN_PAGES)('%s usa AdminAuthShell sin colores del mundo player', (page) => {
    const source = read(page)

    expect(source).toMatch(/<AdminAuthShell/)
    expect(source).not.toMatch(LEGACY_LOOK)
    expect(source).not.toMatch(/brand-gold|AuthShell title|#0a2c20|#8b6b2e/)
  })

  it('admin login keeps simplified copy', () => {
    const source = read('login/admin/page.tsx')

    expect(source).toMatch(/title="Admin"/)
    expect(source).not.toMatch(/Estación Admin|Autenticación de Bóveda|Acceder al Centro de Mando|Authorized Personnel Only/)
    expect(source).toMatch(/'Acceder'/)
  })

  it.each(['register/player/complete/page.tsx', 'register/player/biometric/page.tsx', 'google-auth.ts', 'passkey-actions.ts'])(
    'no publica %s en la rama de demostración',
    pathName => expect(fs.existsSync(path.resolve(__dirname, '..', pathName))).toBe(false),
  )
})
