import { createHash } from 'node:crypto'
import fs from 'fs'
import path from 'path'

import withPWAInit from '@ducanh2912/next-pwa'
import { ICON_VERSION } from '@/lib/pwa/icon-version'
import config from '../../next.config'

jest.mock('@ducanh2912/next-pwa', () => jest.fn(() => (config: unknown) => config))

const PUBLIC = path.resolve(__dirname, '../../public')

interface ManifestIcon {
  src: string
  sizes: string
  type: string
  purpose?: string
}

function readManifest(): { theme_color: string; background_color: string; icons: ManifestIcon[] } {
  return JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.json'), 'utf-8'))
}

/** Ruta pública sin query de cache-busting (`?v=2`). */
function publicFile(src: string): string {
  return path.join(PUBLIC, src.split('?')[0])
}

/** Ancho, alto y tipo de color leídos de la cabecera IHDR del PNG. */
function pngInfo(file: string) {
  const buf = fs.readFileSync(file)
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf.readUInt8(25) }
}

it('solo añade el host local configurado y recorta espacios', () => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, PUBLIC_DEV_HOST: '  pruebas.local  ' })
  try {
    jest.isolateModules(() => {
      const local = jest.requireActual<typeof import('../../next.config')>('../../next.config').default
      expect(local.allowedDevOrigins).toEqual(['localhost', '127.0.0.1', 'pruebas.local'])
    })
  } finally {
    env.restore()
  }
})

describe('Iconos de la app ("los 4 Ases")', () => {
  it('usa los colores de la marca player en el manifest', () => {
    const manifest = readManifest()
    expect(manifest.theme_color).toBe('#0a2a1f')
    expect(manifest.background_color).toBe('#0a0a0a')
  })

  it('cada PNG del manifiesto identifica el contenido y tamaño de su original', () => {
    for (const icon of readManifest().icons) {
      const match = icon.src.match(/^\/icons\/pwa\/([\w-]+)\.([a-f0-9]{16})\.png$/)
      expect(match).not.toBeNull()
      const file = publicFile(`/icons/${match![1]}.png`)
      expect(createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16)).toBe(match![2])
      const [w, h] = icon.sizes.split('x').map(Number)
      expect(pngInfo(file)).toMatchObject({ width: w, height: h })
    }
  })

  it('mantiene el manifiesto fuera de la precarga y pide solo a la red esa ruta local', () => {
    const [config] = jest.mocked(withPWAInit).mock.calls[0]
    expect(config?.publicExcludes).toContain('!manifest.json')
    const workbox = config?.workboxOptions
    const rule = workbox && 'runtimeCaching' in workbox && workbox.runtimeCaching?.[0]
    if (!rule || typeof rule.urlPattern !== 'function') throw new Error('Falta la regla del manifiesto')
    expect(rule.handler).toBe('NetworkOnly')
    const matches = rule.urlPattern as (params: { url: URL; sameOrigin: boolean }) => boolean
    expect(matches({ url: new URL('https://app.test/manifest.json?test=1'), sameOrigin: true })).toBe(true)
    expect(matches({ url: new URL('https://app.test/data.json'), sameOrigin: true })).toBe(false)
    expect(matches({ url: new URL('https://otro.test/manifest.json'), sameOrigin: false })).toBe(false)
  })

  it('solo precarga recursos públicos, sin reglas para páginas, API o adjuntos privados', () => {
    const [config] = jest.mocked(withPWAInit).mock.calls[0]
    expect(config?.extendDefaultRuntimeCaching).toBe(false)
    expect(config?.cacheStartUrl).toBe(false)
    expect(config?.dynamicStartUrl).toBe(false)
    const workbox = config?.workboxOptions
    if (!workbox || !('runtimeCaching' in workbox)) throw new Error('Falta la configuración de Workbox')
    expect(workbox.runtimeCaching?.map(rule => rule.handler)).toEqual(['NetworkOnly'])
    expect(workbox.importScripts).toContain('/beta-cache-cleanup-v1.mjs')
  })

  it('al activar limpia cachés anteriores sin borrar precarga ni almacenes de terceros', async () => {
    const legacy = ['start-url', 'apis', 'pages', 'pages-rsc', 'pages-rsc-prefetch', 'cross-origin',
      'next-data', 'static-data-assets', 'static-video-assets', 'static-audio-assets', 'static-image-assets', 'next-image']
    const keep = ['workbox-precache-v2', 'otro-servicio', 'pages-externas']
    const remove = jest.fn(async () => true)
    const listen = jest.spyOn(self, 'addEventListener').mockImplementation(() => {})
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches')
    Object.defineProperty(globalThis, 'caches', {
      configurable: true, value: { keys: async () => [...legacy, ...keep], delete: remove },
    })
    try {
      jest.isolateModules(() => jest.requireActual('../../public/beta-cache-cleanup-v1.mjs'))
      const activate = listen.mock.calls.find(([name]) => name === 'activate')?.[1]
      if (typeof activate !== 'function') throw Error('Falta registrar la activación')
      const waitUntil = jest.fn()
      activate.call(self, Object.assign(new Event('activate'), {waitUntil}))
      expect(waitUntil).toHaveBeenCalledTimes(1)
      await waitUntil.mock.calls[0][0]
      expect(remove.mock.calls).toEqual(legacy.map(name => [name]))
    } finally {
      listen.mockRestore()
      if (descriptor) Object.defineProperty(globalThis, 'caches', descriptor)
      else Reflect.deleteProperty(globalThis, 'caches')
    }
  })

  it('incluye un icono maskable de 512px', () => {
    const maskable = readManifest().icons.find((icon) => icon.purpose === 'maskable')
    expect(maskable).toBeDefined()
    expect(maskable?.sizes).toBe('512x512')
  })

  it('el apple-touch-icon es opaco (iOS pinta de negro la transparencia)', () => {
    // Tipo de color 2 = RGB sin alfa.
    expect(pngInfo(path.join(PUBLIC, 'icons/apple-touch-icon-180.png')).colorType).toBe(2)
  })

  it('favicon.ico contiene 16, 32 y 48 px', () => {
    const ico = fs.readFileSync(path.join(PUBLIC, 'favicon.ico'))
    expect(ico.readUInt16LE(0)).toBe(0)
    expect(ico.readUInt16LE(2)).toBe(1)
    const count = ico.readUInt16LE(4)
    const sizes = Array.from({ length: count }, (_, i) => ico.readUInt8(6 + i * 16))
    expect(sizes.sort((a, b) => a - b)).toEqual([16, 32, 48])
  })

  it('favicon.svg y el logo del navbar embeben la ilustración real', () => {
    for (const rel of ['favicon.svg', 'brand/logo-transparent.svg']) {
      expect(fs.readFileSync(path.join(PUBLIC, rel), 'utf-8')).toContain('data:image/png;base64,')
    }
  })

  it('el layout apunta a archivos de icono existentes', () => {
    const layout = fs.readFileSync(path.resolve(__dirname, '../app/layout.tsx'), 'utf-8')
    const urls = [...layout.matchAll(/["'`](\/(?:icons\/[^"'`]+|favicon\.[a-z]+[^"'`]*))["'`]/g)].map((m) => m[1])
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) expect(fs.existsSync(publicFile(url))).toBe(true)
    expect(layout).toContain('themeColor: "#0a2a1f"')
  })

  it('el aviso de icono nuevo se monta una sola vez, en el layout raíz (cubre la landing)', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf-8')
    expect(read('../app/layout.tsx')).toContain('<PWAIconUpdateNotice />')
    expect(read('../app/(player)/layout.tsx')).not.toContain('PWAIconUpdateNotice')
  })

  it('el manifest declara un id estable igual al start_url (no rompe instalaciones existentes)', () => {
    const manifest = readManifest() as ReturnType<typeof readManifest> & { id: string; start_url: string }
    expect(manifest.id).toBe('/')
    expect(manifest.start_url).toBe('/')
  })

  it('el layout conserva la ruta estable del manifiesto y la versión de los favicons', () => {
    const version = fs.readFileSync(path.resolve(__dirname, '../lib/pwa/icon-version.ts'), 'utf-8').match(/'([0-9a-f]{8})'/)?.[1]
    expect(version).toBe(ICON_VERSION)
    const layout = fs.readFileSync(path.resolve(__dirname, '../app/layout.tsx'), 'utf-8')
    expect(layout).toContain('manifest: "/manifest.json"')
    const urls = [...layout.matchAll(/["'`](\/(?:icons\/[^"'`]+|favicon\.[a-z]+[^"'`]*))["'`]/g)].map((m) => m[1])
    for (const url of urls) expect(url).toMatch(/\?v=\$\{ICON_VERSION\}$/)
    // Un <link rel="apple-touch-icon"> manual duplicaría el de metadata y sin versión.
    expect(layout).not.toMatch(/rel=["']apple-touch-icon/)
  })
})

it('publica el contacto canónico y separa la caché del manifiesto de la imagen social', async () => {
  expect(await config.redirects?.()).toContainEqual({
    source: '/security.txt', destination: '/.well-known/security.txt', permanent: true,
  })
  const headers = await config.headers?.()
  const policy = (source: string, key: string) => headers?.find(h => h.source === source)
    ?.headers.find(header => header.key === key)?.value
  expect(policy('/(.*)', 'X-Frame-Options')).toBe('DENY')
  expect(policy('/manifest.json', 'Cache-Control')).toBe('no-cache')
  for (const source of ['/og-image', '/og-image.png']) {
    expect(policy(source, 'Cross-Origin-Resource-Policy')).toBe('cross-origin')
    expect(policy(source, 'Cache-Control')).toContain('immutable')
  }
})
