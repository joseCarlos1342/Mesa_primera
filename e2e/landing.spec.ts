import { expect, test } from '@playwright/test'

const widths = [320, 390, 768, 1280, 1600]

for (const width of widths) {
  test(`landing sin desborde horizontal y con CTA visible a ${width}px`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))

    await page.setViewportSize({ width, height: 900 })
    await page.goto('/', { waitUntil: 'networkidle' })

    await expect(page.getByRole('heading', { level: 1, name: /primera riverada/i })).toBeVisible()
    await expect(page.getByRole('link', { name: /crear cuenta gratis/i }).first()).toBeInViewport()
    await expect(page.getByRole('figure', { name: /baraja española de 28 cartas/i })).toBeVisible()

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    expect(errors).toEqual([])
  })
}

test('el nav no duplica "Crear cuenta" mientras el CTA del hero está a la vista', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/', { waitUntil: 'networkidle' })

  const navRegister = page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: /^crear cuenta$/i })
  await expect(navRegister).toHaveCount(0)

  await page.locator('#como-se-gana').scrollIntoViewIfNeeded()
  await expect(navRegister).toBeVisible()
})

test('el tablero enseña cada mano al hacer scroll en escritorio', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/', { waitUntil: 'networkidle' })

  const board = page.getByRole('figure', { name: /baraja española/i })
  for (const kind of ['segunda', 'chivo', 'primera', 'puntos']) {
    await page.locator(`[data-board-step="${kind}"]`).scrollIntoViewIfNeeded()
    await page.locator(`[data-board-step="${kind}"]`).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await expect(board).toHaveAttribute('data-step', kind)
    await expect(board.locator('[data-card][data-lit="true"]')).toHaveCount(4)
  }
})

test('menú móvil y tutorial accesibles con teclado', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/', { waitUntil: 'networkidle' })
  // En `next dev` el indicador de Next.js (nextjs-portal) tapa el botón del menú; no existe en producción.
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' })

  const toggle = page.getByRole('button', { name: /abrir menú/i })
  await toggle.click()
  await expect(page.getByRole('button', { name: /cerrar menú/i })).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /abrir menú/i })).toHaveAttribute('aria-expanded', 'false')

  const card = page.getByRole('button', { name: /abrir tutorial: cómo instalar la app/i })
  await card.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: /cómo instalar la app/i })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(card).toBeFocused()
})

test('con movimiento reducido las cartas aparecen sin animación', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })

  const animation = await page
    .locator('[data-card] > span')
    .first()
    .evaluate((el) => getComputedStyle(el).animationName)
  expect(animation).toBe('none')
  await context.close()
})

test('la portada muestra la baraja completa y abre la instalación sin perder la posición', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.evaluate(() => document.fonts.ready)
  const board = page.getByRole('figure', { name: /baraja española/i })
  await expect(board).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('link', { name: 'Iniciar sesión' }).first()).toBeInViewport()
  const aviso = page.getByRole('button', { name: /disponible como app/i })
  await aviso.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  await aviso.click()
  await expect(page.getByRole('dialog', { name: /cómo instalar/i })).toBeVisible()
  await page.getByRole('button', { name: 'Cerrar guía' }).click()
  await expect(aviso).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(y)
})

test('la guía de instalación devuelve el foco al cambiar entre escritorio y celular', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'networkidle' })
  const aviso = page.getByRole('button', { name: /disponible como app/i })
  for (const width of [390, 1280]) {
    await aviso.press('Enter')
    await expect(page.getByRole('dialog', { name: /cómo instalar/i })).toBeVisible()
    await page.setViewportSize({ width, height: 800 })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(aviso).toBeFocused()
    await expect(aviso).toBeInViewport()
  }
})

test('los títulos quedan debajo de la barra y los tutoriales se recorren hacia abajo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Principal' })
  await nav.getByRole('button', { name: 'Abrir menú' }).click()
  await nav.getByRole('button', { name: 'Cómo se gana' }).click()
  await expect(page.getByRole('heading', { name: 'Cómo se gana' })).toBeInViewport()
  await expect.poll(() => page.evaluate(() => (
    document.getElementById('como-se-gana-title')!.getBoundingClientRect().top -
    document.querySelector('nav')!.getBoundingClientRect().bottom
  ))).toBeGreaterThanOrEqual(0)
  const lista = page.getByRole('list', { name: 'Tutoriales disponibles' })
  await expect(lista.getByRole('button').first()).toHaveAccessibleName(/cómo registrarte/i)
  expect(await lista.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  await lista.getByRole('button').first().click()
  await expect(page.getByRole('button', { name: 'Cerrar guía' })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('status').filter({ has: page.getByTestId('tutorial-caption-text') })).toBeInViewport({ ratio: 1 })
})

test('la tableta conserva el menú y el registro no se duplica en el cierre', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Principal' })
  await nav.getByRole('button', { name: 'Abrir menú' }).click()
  await nav.getByRole('button', { name: 'Empezar' }).click()
  const registro = nav.getByRole('link', { name: 'Crear cuenta' })
  await expect(registro).toBeVisible()
  await page.getByRole('heading', { name: /siéntate a la mesa/i }).evaluate(el => el.scrollIntoView({ block: 'center' }))
  await expect(page.getByRole('link', { name: 'Crear cuenta gratis' }).last()).toBeInViewport()
  await expect(registro).toHaveCount(0)
  await nav.getByRole('button', { name: /primera riverada/i }).click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
})

test('en un celular pequeño se ven los subtítulos y el botón de reproducción', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  await page.getByRole('button', { name: /abrir tutorial: cómo registrarte/i }).click()
  const guia = page.getByRole('dialog')
  await expect(guia.getByTestId('tutorial-caption-text')).toBeInViewport({ ratio: 1 })
  await expect(guia.getByRole('button', { name: 'Reproducir con voz' })).toBeInViewport({ ratio: 1 })
})

test('los cuatro límites de la beta son visibles y se consultan con el teclado', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByRole('link', { name: /ver límites de la beta/i }).click()
  const filas = page.locator('#promo summary')
  await expect(filas).toHaveCount(4)
  await expect(filas.last()).toBeInViewport({ ratio: 1 })
  await filas.last().press('Enter')
  await expect(page.locator('#promo details[open] p')).toBeVisible()
  await filas.last().press('Space')
  await expect(page.locator('#promo details[open]')).toHaveCount(0)
})
