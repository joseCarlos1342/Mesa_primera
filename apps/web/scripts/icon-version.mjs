// Cada PNG del manifiesto tiene una URL propia. El layout y el aviso de iOS
// conservan su versión conjunta para mantener las instalaciones existentes.
//
//   pnpm --filter web icons:version          # sincroniza y genera los PNG para dev/build
//   pnpm --filter web icons:version --check  # solo verifica los archivos bajo control de versiones
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ICON_URL = /^\/icons\/(?:pwa\/)?([\w-]+)(?:\.[a-f0-9]{16})?\.png(?:\?v=[^"]*)?$/

/** Archivos que forman la identidad visual, en orden estable. */
function iconFiles(publicDir) {
  const icons = readdirSync(path.join(publicDir, 'icons'))
    .filter((name) => name.endsWith('.png'))
    .sort()
    .map((name) => `icons/${name}`)
  return [...icons, 'favicon.ico', 'favicon.svg'].filter((rel) => existsSync(path.join(publicDir, rel)))
}

export function computeIconVersion(publicDir) {
  const hash = createHash('sha256')
  for (const rel of iconFiles(publicDir)) {
    hash.update(rel)
    hash.update('\0')
    hash.update(readFileSync(path.join(publicDir, rel)))
  }
  return hash.digest('hex').slice(0, 8)
}

function versionManifest(manifestText, publicDir) {
  const images = new Map()
  const urls = new Map()
  for (const { src } of JSON.parse(manifestText).icons) {
    // Acepta la URL anterior con ?v= y la ya generada. Lee siempre el PNG original.
    const match = ICON_URL.exec(src)
    if (!match) throw new Error(`Ruta de icono no válida en manifest.json: ${src}`)
    const name = match[1]
    const bytes = readFileSync(path.join(publicDir, 'icons', `${name}.png`))
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    const url = `/icons/pwa/${name}.${hash}.png`
    urls.set(src, url)
    images.set(path.join(publicDir, url), bytes)
  }
  // Conserva el formato y los demás campos del manifiesto.
  const text = manifestText.replace(/("src"\s*:\s*")([^"]+)"/g, (entry, prefix, src) =>
    urls.has(src) ? `${prefix}${urls.get(src)}"` : entry,
  )
  return { text, images }
}

export function renderVersionModule(version) {
  return `// Generado por scripts/icon-version.mjs a partir del contenido de los iconos. No editar a mano.\nexport const ICON_VERSION = '${version}'\n`
}

/** Sincroniza (o verifica con `check`) manifest y módulo TS. Devuelve los archivos desactualizados. */
export function syncIconVersion({ root = process.cwd(), check = false } = {}) {
  const publicDir = path.join(root, 'public')
  const manifestPath = path.join(publicDir, 'manifest.json')
  const modulePath = path.join(root, 'src/lib/pwa/icon-version.ts')
  const version = computeIconVersion(publicDir)
  const manifest = versionManifest(readFileSync(manifestPath, 'utf-8'), publicDir)

  const targets = [
    [manifestPath, manifest.text],
    [modulePath, renderVersionModule(version)],
  ]
  const stale = targets.filter(([file, next]) => !existsSync(file) || readFileSync(file, 'utf-8') !== next)

  if (!check) {
    // En un checkout limpio faltan los PNG derivados aunque el manifiesto esté al día.
    mkdirSync(path.join(publicDir, 'icons/pwa'), { recursive: true })
    for (const [file, bytes] of manifest.images) {
      if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes)
    }
    for (const [file, next] of stale) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, next)
    }
  }
  return { version, stale: stale.map(([file]) => path.relative(root, file)) }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const check = process.argv.includes('--check')
  const { version, stale } = syncIconVersion({ check })
  if (check && stale.length > 0) {
    console.error(
      `Versión de iconos desactualizada (${version}) en: ${stale.join(', ')}.\n` +
        'Ejecuta `pnpm --filter web icons:version` y commitea el resultado.',
    )
    process.exit(1)
  }
  console.info(`Iconos v=${version}${stale.length ? ` → actualizado: ${stale.join(', ')}` : ' (sin cambios)'}`)
}
