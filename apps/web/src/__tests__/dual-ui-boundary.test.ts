import fs from 'fs'
import path from 'path'

/**
 * Frontera Dual-UI (AGENTS.md, invariante 4): la PWA del jugador y el panel
 * admin no se importan entre sí. Lo compartido vive en components/ui, lib o
 * packages/. ESLint también lo marca (no-restricted-imports), pero solo como
 * aviso por eslint-plugin-only-warn; este test es el que bloquea en CI.
 */

const ROOT = path.resolve(__dirname, '..')

function collect(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : collect(full)
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : []
  })
}

const IMPORT = /(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

function importsOf(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8')
  return [...src.matchAll(IMPORT)].map((m) => m[1] ?? m[2])
}

const SIDES = {
  player: {
    files: [...collect(path.join(ROOT, 'app/(player)')), ...collect(path.join(ROOT, 'components/player'))],
    forbidden: /(^|\/)\(admin\)(\/|$)|components\/admin(\/|$)/,
  },
  admin: {
    files: [...collect(path.join(ROOT, 'app/(admin)')), ...collect(path.join(ROOT, 'components/admin'))],
    forbidden: /(^|\/)\(player\)(\/|$)|components\/player(\/|$)/,
  },
}

describe('Frontera Dual-UI player/admin', () => {
  it.each(Object.entries(SIDES))('encuentra archivos de %s', (_side, { files }) => {
    expect(files.length).toBeGreaterThan(10)
  })

  it.each(Object.entries(SIDES))('%s no importa la otra interfaz', (_side, { files, forbidden }) => {
    const violations = files.flatMap((file) =>
      importsOf(file)
        .filter((spec) => forbidden.test(spec))
        .map((spec) => `${path.relative(ROOT, file)} -> ${spec}`),
    )
    expect(violations).toEqual([])
  })
})
