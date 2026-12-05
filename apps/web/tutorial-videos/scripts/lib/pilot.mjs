// Piloto automático de un jugador real en la mesa: decide con la UI visible,
// igual que una persona (botones, fichas y cartas), sin mensajes directos al servidor.

const ACTION_PRIORITY = [
  /^Llevo Juego$/i,
  /^No Llevo$/i,
  /^Tengo /i,
  /^No Tengo Juego$/i,
  /^VOY \$/i,
  /^IGUALAR \$/i,
  /^IR \$/i,
  /^IR Resto/i,
  /^Resto \$/i,
]

export function createPilot(page, { name, log = () => {}, human = false, onAction } = {}) {
  let stopped = false
  const pause = (ms) => page.waitForTimeout(human ? ms : Math.min(ms, 350))
  const dashboard = page.getByTestId('player-dashboard')

  async function clickVisible(locator, label) {
    if (!(await locator.isVisible().catch(() => false))) return false
    if (!(await locator.isEnabled().catch(() => false))) return false
    await onAction?.(label, locator)
    await locator.click({ timeout: 3000 }).catch(() => undefined)
    log(`${name}: ${label}`)
    return true
  }

  async function step() {
    // Aviso de permisos opcional: lo cerramos.
    const perms = page.getByRole('region', { name: 'Permisos de la mesa' }).getByRole('button', { name: 'Cerrar' })
    if (await clickVisible(perms, 'cerrar permisos')) return true

    const ready = page.getByRole('button', { name: 'Estoy listo', exact: true })
    if (await clickVisible(ready, 'Estoy listo')) return true

    // Showdown: mostrar la mano si se pregunta.
    const show = page.getByRole('button', { name: /^Mostrar/i })
    if (await clickVisible(show, 'Mostrar')) return true

    const buttons = dashboard.getByRole('button')
    for (const pattern of ACTION_PRIORITY) {
      const target = buttons.filter({ hasText: pattern }).first()
      if (!(await target.isVisible().catch(() => false))) continue
      const label = ((await target.textContent({ timeout: 1000 }).catch(() => '')) || String(pattern)).trim()
      if (await clickVisible(target, label)) return true
    }

    // Descarte obligatorio: seleccionar 1 carta y botarla.
    const discardHint = page.getByText('Selecciona las cartas que vas a botar')
    if (await discardHint.isVisible().catch(() => false)) {
      const botar = buttons.filter({ hasText: /^Botar \d/ }).first()
      if (await clickVisible(botar, 'Botar')) return true
      const cards = dashboard.locator('div.relative.w-full.h-full.flex.justify-center.items-end > div')
      const count = await cards.count()
      if (count > 0) {
        await pause(500)
        const card = cards.nth(count - 1)
        await onAction?.('carta', card)
        await card.click({ force: true }).catch(() => undefined)
        log(`${name}: selecciona carta`)
        await pause(600)
        return true
      }
    }

    // Pique de La Mano: elegir fichas hasta el mínimo y pulsar IR!
    const chips = dashboard.locator('button[data-chip-shape="casino-plate"]')
    const irBet = buttons.filter({ hasText: /^IR! \$/ }).first()
    if (await irBet.isVisible().catch(() => false)) {
      if (await irBet.isEnabled().catch(() => false)) return clickVisible(irBet, 'IR! (pique)')
      const plus = dashboard.getByRole('button', { name: '+' })
      if (await clickVisible(plus, '+ ficha')) return true
    }
    if ((await chips.count().catch(() => 0)) > 0 && (await page.getByText(/^Mín: /).count()) === 0) {
      const pass = buttons.filter({ hasText: /^Paso$/ }).first()
      const anyFixed = await buttons.filter({ hasText: /^(VOY|IGUALAR|IR) \$/ }).count()
      const isPiqueLead = (await page.locator('text=/PIQUE/i').count().catch(() => 0)) > 0
      if (!anyFixed && isPiqueLead && !(await irBet.isVisible().catch(() => false))) {
        // Toma la ficha más alta asequible (5k o 10k) para el pique.
        const candidates = await chips.all()
        for (const chip of candidates.reverse()) {
          const text = (await chip.textContent({ timeout: 1000 }).catch(() => ""))?.trim() ?? ''
          if (/^(5k|10k)$/.test(text) && (await chip.isEnabled())) {
            await onAction?.('ficha', chip)
            await chip.click().catch(() => undefined)
            log(`${name}: ficha ${text}`)
            await pause(500)
            const plus = dashboard.getByRole('button', { name: '+' })
            await onAction?.('+', plus)
            await plus.click().catch(() => undefined)
            await pause(500)
            return true
          }
        }
      }
      if (await clickVisible(pass, 'Paso')) return true
    }

    const pass = buttons.filter({ hasText: /^Paso$/ }).first()
    if (await clickVisible(pass, 'Paso')) return true
    return false
  }

  async function run(untilMs) {
    let idle = 0
    while (!stopped && Date.now() < untilMs) {
      const acted = await step().catch((error) => {
        log(`${name}: error ${error.message}`)
        return false
      })
      idle = acted ? 0 : idle + 1
      if (idle > 0 && idle % 30 === 0) {
        const snap = await page.locator('body').ariaSnapshot().catch(() => '')
        log(`${name}: inactivo en ${new URL(page.url()).pathname} :: ${snap.replace(/\s+/g, ' ').slice(0, 260)}`)
      }
      await pause(acted ? 1400 : 700)
    }
  }

  return { run, step, stop: () => (stopped = true) }
}
