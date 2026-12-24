import { test, expect, type BrowserContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createLocalAccount, createLocalPlayers, psqlQuery, seatPlayerByUI, seedLocalTable, type QaPlayer } from './helpers/qa-etapa3'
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

async function discoverDynamicRoutes(context: BrowserContext) {
  const found: string[] = []
  for (const source of DYNAMIC_SOURCES) {
    // Una redirección tardía de una lista no debe cancelar la navegación de la siguiente.
    const match = await test.step('Descubrir detalle en ' + source.from, async () => {
      const page = await context.newPage()
      try {
        const response = await page.goto(source.from)
        expect(response?.status()).toBe(200)
        await expect(page).toHaveURL(source.from)
        const links = page.locator('a[href^="/admin/"]')
        let detail: string | undefined
        const firstDetail = async () => {
          const hrefs = await links.evaluateAll(items => items.map(item => item.getAttribute('href') ?? ''))
          detail = source.from === '/admin/tables' && espectador
            ? hrefs.find(href => href === espectador)
            : hrefs.find(href => source.pattern.test(href))
          return detail
        }
        if (ONLY) return await firstDetail()
        await expect.poll(firstDetail, {
          message: 'Falta un caso de prueba para el detalle de ' + source.from,
        }).toBeDefined()
        return detail
      } finally {
        await page.close()
      }
    })
    if (match) found.push(match)
  }
  return found
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(20 * 60_000)

// La misma navegación sirve para una instalación QA preparada manualmente y para
// un clon vacío. En el segundo caso conservamos una mesa real durante la visita.
let espectador: string | undefined
let anfitrion: QaPlayer | undefined
test.beforeAll(async ({ browser }) => {
  if (!process.env.E2E_LOCAL_FIXTURES) return
  const admin = process.env.E2E_LOCAL_ADMIN_ID
  if (!admin) throw new Error('Falta el administrador sintético')
  const tag = randomUUID().slice(0, 8)
  const table = await seedLocalTable('QA panel ' + tag)
  const [player] = await createLocalPlayers(browser, 1, tag)
  anfitrion = player
  espectador = '/admin/spectate/' + await seatPlayerByUI(player, table.name)
  // El caso de recuperación pertenece a otra mesa y otra cuenta. La apuesta
  // pasa por la RPC y el reintegro queda sin ejecutar, pendiente de revisión.
  const history = await seedLocalTable('QA incidente ' + tag)
  const account = await createLocalAccount(tag, 2)
  const receipt = psqlQuery(`
    begin;
    insert into public.admin_dispute_cases(opened_by, title)
    select id, 'Revisión de prueba ' || :'tag' from public.profiles
    where id=:'admin'::uuid and role='admin'
    returning 'investigación';
    insert into public.games(table_id, status) values (:'table'::uuid, 'in_progress')
      returning id as game_id \\gset
    select public.process_ledger_entry(:'uid'::uuid, 500000, 'bet', 'debit',
      :'game_id'::uuid, :'table'::uuid, null, 'qa-panel-' || :'game_id')->>'success' as charged \\gset
    \\if :charged
      select 'true';
    \\else
      rollback;
      \\quit
    \\endif
    insert into public.game_recovery_incidents(game_id, room_id, cause_code, status, detected_at, recovery_deadline_at)
    values (:'game_id'::uuid, 'QA-' || :'tag', 'missing_checkpoint', 'recovery_pending', now()-interval '2 minutes', now()-interval '1 minute')
      returning id as incident_id \\gset
    select public.expire_game_recovery_incident(:'game_id'::uuid, '[]'::jsonb)->>'status';
    insert into public.game_recovery_refunds(incident_id, user_id, amount_cents, operation_id, status)
    values (:'incident_id'::uuid, :'uid'::uuid, 500000, gen_random_uuid(), 'failed')
      returning status;
    commit;
  `, { admin, uid: account.userId, tag, table: history.tableId })
  expect(receipt.split('\n')).toEqual(['investigación', 'true', 'manual_review', 'failed'])
})

test.afterAll(async () => {
  if (anfitrion) await anfitrion.context.close()
})

test('recorrido visual del admin', async ({ browser, baseURL }) => {
  const statePath = await ensureAdminState(browser, baseURL, { fresh: true })
  const host = new URL(baseURL ?? 'http://127.0.0.1:3000').hostname
  const problems: string[] = []

  const discoveryContext = await browser.newContext({ storageState: statePath })
  const dynamicRoutes = await discoverDynamicRoutes(discoveryContext).finally(() => discoveryContext.close())

  const routes = [...STATIC_ROUTES, ...dynamicRoutes].filter(
    (route) => !ONLY || ONLY.some((only) => route.includes(only)),
  )

  expect(routes.length).toBeGreaterThan(0)
  // Las seis vistas de la misma ruta comparten compilación, nunca cookies ni pestañas.
  for (const route of routes) {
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
        page.on('pageerror', (error) => problems.push(`[${theme}/${viewport.name}] ${route} pageerror: ${error.message}`))
        page.on('console', (message) => {
          if (message.type() !== 'error') return
          const text = message.text()
          if (IGNORED_CONSOLE.some((pattern) => pattern.test(text))) return
          problems.push(`[${theme}/${viewport.name}] ${route} console: ${text.slice(0, 240)}`)
        })

        const dir = path.join(REPO_ROOT, 'qa-artifacts', 'admin-visual', TAG, theme, viewport.name)
        mkdirSync(dir, { recursive: true })

        const response = await page.goto(route, { waitUntil: 'domcontentloaded' })
        if (page.url().includes('/login')) {
          problems.push(`[${theme}/${viewport.name}] ${route} redirigió a login`)
          await context.close()
          continue
        }
        const expected = 200
        if (response?.status() !== expected) {
          problems.push(`[${theme}/${viewport.name}] ${route} HTTP ${response?.status()}`)
        }

        if (response?.status() === 200) {
          await expect(page.locator('.admin-layout')).toHaveAttribute('data-theme', theme)
          await expect(page.locator('.admin-layout main').first()).toContainText(/\S/)
          if (route.startsWith('/admin/spectate/')) {
            await expect(page.getByRole('heading', { name: 'MODO ESPECTADOR' })).toBeVisible()
            if (anfitrion) await expect(page.getByText(anfitrion.username, { exact: true })).toBeVisible()
          }
          await page.evaluate(() => document.fonts.ready.then(() => undefined))
        }

        if (response?.status() === 200 && await page.locator('[role="alert"], h1, h2')
          .filter({ hasText: /no pudimos mostrar|no se pudo cargar esta sección|algo salió mal|error al cargar/i }).count()) {
          problems.push(`[${theme}/${viewport.name}] ${route} mostró una pantalla de error`)
        }
        await expect.poll(() => page.evaluate(() => {
          const runtime = (window as Window & {
            __MESA_PRIMERA_RUNTIME_ENV__?: { NEXT_PUBLIC_SUPABASE_URL?: string }
          }).__MESA_PRIMERA_RUNTIME_ENV__
          return Boolean(runtime?.NEXT_PUBLIC_SUPABASE_URL)
        }), { message: 'Falta la configuración pública en ' + route }).toBe(true)
        const overflow = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
        }))
        if (overflow.scroll > overflow.inner + 1) {
          problems.push(`[${theme}/${viewport.name}] ${route} desbordamiento horizontal ${overflow.scroll}px > ${overflow.inner}px`)
        }

        await page.screenshot({ path: path.join(dir, `${slug(route)}.png`), fullPage: true, caret: 'initial' })
        await context.close()
      }
    }
  }

  expect(problems, problems.join('\n')).toEqual([])
})
