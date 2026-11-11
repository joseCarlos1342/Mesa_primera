import fs from 'fs'
import path from 'path'

/**
 * Guarda del rediseño del admin (DESIGN-admin.md): las pantallas usan los tokens adm-*
 * y no vuelven al estilo anterior (glass, degradados, font-black, radios enormes,
 * mayúsculas con tracking) ni a los colores del mundo player.
 */

const ROOT = path.resolve(__dirname, '..')

function collect(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : collect(full)
    return /\.tsx$/.test(entry.name) ? [full] : []
  })
}

const FILES = [
  ...collect(path.join(ROOT, 'app/(admin)')),
  ...collect(path.join(ROOT, 'components/admin')),
  path.join(ROOT, 'components/auth/AdminAuthShell.tsx'),
]

const LEGACY = [
  { name: 'glassmorphism', pattern: /backdrop-blur/ },
  { name: 'degradados', pattern: /\bbg-(?:gradient|linear)-to-/ },
  { name: 'font-black', pattern: /\bfont-black\b/ },
  { name: 'radios mayores de 16px', pattern: /\brounded-(?:\[(?:2|2\.5|3)rem\]|3xl|4xl)\b/ },
  { name: 'mayúsculas con tracking', pattern: /\buppercase\b[^"'`]*\btracking-(?:widest|\[0\.[12]\d*em\])/ },
  { name: 'colores del player', pattern: /\bbrand-gold\b|#d4af37|#0a2c20/ },
  { name: 'escala slate/gray suelta', pattern: /\b(?:text|bg|border)-(?:slate|gray)-\d{3}\b/ },
  { name: 'tokens previos compartidos con el player', pattern: /\b(?:text-text-(?:primary|secondary|tertiary|muted)|bg-surface-card)\b/ },
]

describe('Rediseño admin: sin estilo anterior', () => {
  it('encuentra las pantallas del admin', () => {
    expect(FILES.length).toBeGreaterThan(40)
  })

  for (const { name, pattern } of LEGACY) {
    it(`no usa ${name}`, () => {
      const offenders = FILES.filter((file) => pattern.test(fs.readFileSync(file, 'utf-8'))).map((file) => path.relative(ROOT, file))
      expect(offenders).toEqual([])
    })
  }

  it('las listas con datos ofrecen vista de tarjetas en móvil', () => {
    const lists = FILES.filter((file) => fs.readFileSync(file, 'utf-8').includes('<ResponsiveDataView'))
    expect(lists.length).toBeGreaterThan(3)
    for (const file of lists) {
      const source = fs.readFileSync(file, 'utf-8')
      const views = source.split('<ResponsiveDataView').length - 1
      const cards = source.split('renderCard=').length - 1
      expect({ file: path.relative(ROOT, file), cards: cards >= views }).toEqual({ file: path.relative(ROOT, file), cards: true })
    }
  })
})
