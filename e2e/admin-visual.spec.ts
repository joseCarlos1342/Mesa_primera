import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { ensureAdminState, REPO_ROOT } from './helpers/admin-session'

/**
 * Recorrido visual del panel admin (QA del rediseño).
 * Requiere los servicios locales en marcha (`pnpm run dev` y Redis) y una cuenta sintética con MFA.
 * Capturas en qa-artifacts/admin-visual/<tag>/<tema>/<viewport>/.
 *
 *   ADMIN_VISUAL_TAG=final pnpm run test:e2e e2e/admin-visual.spec.ts
 */

const TAG = process.env.ADMIN_VISUAL_TAG ?? 'current'
const THEMES = (process.env.ADMIN_VISUAL_THEMES ?? 'dark,light').split(',').map((t) => t.trim())
const ONLY = process.env.ADMIN_VISUAL_ONLY?.split(',').map((r) => r.trim())

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
] as const

const STATIC_ROUTES = [
  '/admin',
  '/admin?period=30',
  '/admin/deposits',
  '/admin/withdrawals',
  '/admin/ledger',
  '/admin/ganancias',
  '/admin/recovery',
  '/admin/tables',
  '/admin/alerts',
  '/admin/replays',
  '/admin/rules',
  '/admin/users',
  '/admin/support',
  '/admin/consultas',
  '/admin/consultas/archive',
  '/admin/disputes',
  '/admin/disputes/new',
  '/admin/broadcast',
  '/admin/broadcast/history',
  '/admin/audit',
  '/admin/security',
  '/admin/server-log',
]

/** Páginas de detalle: se descubre el primer enlace real de la lista. */
const DYNAMIC_SOURCES: Array<{ from: string; pattern: RegExp }> = [
  { from: '/admin/ledger', pattern: /^\/admin\/ledger\/[^/?#]+$/ },
  { from: '/admin/replays', pattern: /^\/admin\/replays\/[^/?#]+$/ },
  { from: '/admin/disputes', pattern: /^\/admin\/disputes\/(?!new)[^/?#]+$/ },
  { from: '/admin/consultas', pattern: /^\/admin\/consultas\/(?!archive)[^/?#]+$/ },
  { from: '/admin/recovery', pattern: /^\/admin\/recovery\/[^/?#]+\/refunds$/ },
  { from: '/admin/tables', pattern: /^\/admin\/spectate\/[^/?#]+$/ },
]

const IGNORED_CONSOLE = [
  /OneSignal/i,
  /Download the React DevTools/i,
  /\[Fast Refresh\]/i,
  /\[HMR\]/i,
  /favicon/i,
  /WebSocket connection/i,
  /ERR_CONNECTION_REFUSED/i,
  /Failed to load resource/i,
]

function slug(route: string) {
  const clean = route.replace(/^\/admin\/?/, '').replace(/^\?/, 'dashboard?')
  return clean.replace(/[/?=&]+/g, '_') || 'dashboard'
}

async function discoverDynamicRoutes(page: Page) {
  const found: string[] = []
  for (const source of DYNAMIC_SOURCES) {
    await page.goto(source.from)
    const firstDetail = async () => {
      const hrefs = await page.locator('a[href^="/admin/"]').evaluateAll((links) =>
        links.map((link) => link.getAttribute('href') ?? ''),
      )
      return hrefs.find((href) => source.pattern.test(href))
    }
    if (!ONLY) {
      await expect.poll(firstDetail, {
        message: 'Falta un caso de prueba para el detalle de ' + source.from,
      }).toBeDefined()
    }
    const match = await firstDetail()
    if (match) found.push(match)
  }
  return found
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(20 * 60_000)

test('recorrido visual del admin', async ({ browser, baseURL }) => {
  const statePath = await ensureAdminState(browser, baseURL, { fresh: true })
  const host = new URL(baseURL ?? 'http://127.0.0.1:3000').hostname
  const problems: string[] = []

  const discoveryContext = await browser.newContext({ storageState: statePath })
  const discoveryPage = await discoveryContext.newPage()
  const dynamicRoutes = await discoverDynamicRoutes(discoveryPage)
  await discoveryContext.close()

  const routes = [...STATIC_ROUTES, ...dynamicRoutes].filter(
    (route) => !ONLY || ONLY.some((only) => route.includes(only)),
  )

  for (const theme of THEMES) {
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({
        storageState: statePath,
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        hasTouch: viewport.name === 'mobile',
        isMobile: viewport.name === 'mobile',
        colorScheme: theme === 'light' ? 'light' : 'dark',
      })
      await context.addCookies([{ name: 'admin_theme', value: theme, domain: host, path: '/' }])
      const page = await context.newPage()
      let currentRoute = ''
      page.on('pageerror', (error) => problems.push(`[${theme}/${viewport.name}] ${currentRoute} pageerror: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() !== 'error') return
        const text = message.text()
        if (IGNORED_CONSOLE.some((pattern) => pattern.test(text))) return
        problems.push(`[${theme}/${viewport.name}] ${currentRoute} console: ${text.slice(0, 240)}`)
      })

      const dir = path.join(REPO_ROOT, 'qa-artifacts', 'admin-visual', TAG, theme, viewport.name)
      mkdirSync(dir, { recursive: true })

      for (const route of routes) {
        currentRoute = route
        const response = await page.goto(route, { waitUntil: 'domcontentloaded' })
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined)
        if (page.url().includes('/login')) {
          problems.push(`[${theme}/${viewport.name}] ${route} redirigió a login`)
          continue
        }
        const disabled = ['/admin/deposits', '/admin/withdrawals'].includes(route)
        const expected = disabled ? 404 : 200
        if (response?.status() !== expected) {
          problems.push(`[${theme}/${viewport.name}] ${route} HTTP ${response?.status()}`)
        }

        if (disabled) {
          await expect(page.getByRole('heading', { name: 'Página no encontrada' })).toBeVisible()
        }

        if (response?.status() === 200 && await page.locator('[role="alert"], h1, h2')
          .filter({ hasText: /no pudimos mostrar|no se pudo cargar esta sección|algo salió mal|error al cargar/i }).count()) {
          problems.push(`[${theme}/${viewport.name}] ${route} mostró una pantalla de error`)
        }
        const overflow = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
        }))
        if (overflow.scroll > overflow.inner + 1) {
          problems.push(`[${theme}/${viewport.name}] ${route} desbordamiento horizontal ${overflow.scroll}px > ${overflow.inner}px`)
        }

        await page.screenshot({ path: path.join(dir, `${slug(route)}.png`), fullPage: true })
      }
      await context.close()
    }
  }

  expect(problems, problems.join('\n')).toEqual([])
})
