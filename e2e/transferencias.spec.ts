import { expect, test, type Page } from '@playwright/test'
import {
  assertLocalTargetsOnly, createLocalPlayers, formatCop, getWallets, leaveTableByUI,
  LOCAL_WEB_URL, psqlQuery, seatPlayerByUI, seedLocalTable,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

async function prepararEnvio(page: Page, phone: string, pesos: string) {
  const modal = page.getByRole('dialog', { name: 'Transferir saldo' })
  await modal.getByLabel('Celular del jugador').fill(phone)
  await modal.getByRole('button', { name: 'Buscar jugador' }).click()
  const confirmar = modal.getByRole('button', { name: 'Confirmar', exact: true })
  await confirmar.click()
  const monto = modal.getByLabel('Monto a enviar')
  await monto.fill('1500')
  const avanzar = modal.getByRole('button', { name: 'Continuar' })
  await expect(avanzar).toBeDisabled()
  await monto.fill(pesos)
  await avanzar.click()
  return { modal, confirmar }
}

async function enviar(page: Page, phone: string, pesos: string) {
  const { modal, confirmar } = await prepararEnvio(page, phone, pesos)
  await confirmar.click()
  await expect(modal.getByText('Transferencia exitosa')).toBeVisible({ timeout: 20_000 })
  await modal.getByRole('button', { name: /^(Cerrar|Volver a la mesa)$/ }).click({ timeout: 8000 })
}

for (const recargar of [false, true]) {
  const caso = recargar ? 'recargar la página' : 'agotar el límite de intentos'
  test(`recupera el recibo después de perder la respuesta y ${caso}`, async ({ browser }) => {
    test.setTimeout(150_000)
    assertLocalTargetsOnly()
    const [a, b] = await createLocalPlayers(browser, 2, Date.now().toString(36), [200_000, 100_000])
    const ids = { ids: `{${a.userId},${b.userId}}`, sender: a.userId, recipient: b.userId }
    const page = a.page
    try {
      expect(psqlQuery(`update public.feature_flags set allowed_user_ids = allowed_user_ids || :'ids'::uuid[]
        where key='transfers_enabled' and not enabled returning 'ok'`, ids)).toBe('ok')
      await page.goto(`${LOCAL_WEB_URL}/wallet`)
      const saldo = page.getByRole('region', { name: 'Tu saldo' })
      const abrir = saldo.getByRole('button', { name: 'Transferir' })
      await abrir.click()
      const { modal, confirmar } = await prepararEnvio(page, b.phoneLocal, '2000')
      // Misma orden con la misma referencia. Solo en el clon local y sin
      // entregar una respuesta al navegador.
      const intentos = recargar ? 1 : 10
      const walletUrl = `${LOCAL_WEB_URL}/wallet`
      let sent = 0
      await page.route(walletUrl, async route => {
        if (route.request().method() !== 'POST') return route.continue()
        for (let i = 0; i < intentos; i++) {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
          expect(response.ok()).toBe(true)
          await response.dispose()
          sent++
        }
        await route.abort('failed')
      })
      await confirmar.click()
      const retry = modal.getByRole('button', { name: 'Reintentar' })
      await expect(retry).toBeEnabled({ timeout: 20_000 })
      await page.unroute(walletUrl)
      expect(sent).toBe(intentos)
      const balances = () => getWallets([a.userId, b.userId])
      expect(balances()).toEqual({ [a.userId]: 0, [b.userId]: 300_000 })
      if (recargar) {
        await page.reload()
        await abrir.click()
        const consulta = page.getByRole('dialog', { name: 'Revisa tu envío anterior' })
        await consulta.getByRole('button', { name: 'Consultar recibo' }).click()
        const recibo = page.getByRole('dialog', { name: 'Envío confirmado' })
        await expect(recibo).toContainText('2.000')
        await recibo.getByRole('button', { name: 'Entendido' }).click()
      } else {
        await retry.click()
        await expect(modal.getByText(/Demasiados intentos/)).toBeVisible()
        await expect(modal.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
        await modal.getByRole('button', { name: 'Cerrar transferencia' }).click()
        await abrir.click()
        await expect(retry).toBeEnabled()
        const receipt = modal.getByText('Transferencia exitosa')
        await expect.poll(async () => {
          if (await receipt.isVisible()) return true
          if (await retry.isEnabled()) await retry.click()
          return receipt.isVisible()
        }, { timeout: 80_000, intervals: [5000] }).toBe(true)
        await modal.getByRole('button', { name: 'Cerrar transferencia' }).click()
      }
      await abrir.click()
      await expect(modal.getByLabel('Celular del jugador')).toHaveValue('')
      expect(balances()).toEqual({ [a.userId]: 0, [b.userId]: 300_000 })
      expect(psqlQuery(`select count(*) from public.player_transfers t
        join public.ledger d on d.id=t.debit_ledger_id and d.direction='debit' and d.user_id=t.sender_id
        join public.ledger c on c.id=t.credit_ledger_id and c.direction='credit' and c.user_id=t.recipient_id
        where t.sender_id=:'sender' and t.recipient_id=:'recipient' and t.origin='wallet'
          and d.amount_cents=200000 and c.amount_cents=200000 and d.status='completed' and c.status='completed'`, ids)).toBe('1')
    } finally {
      psqlQuery(`update public.feature_flags set allowed_user_ids=array(
        select id from unnest(allowed_user_ids) id where id<>all(:'ids'::uuid[]))
        where key='transfers_enabled'`, ids)
      await Promise.all([a.context.close(), b.context.close()])
    }
  })
}

for (const realtime of [true, false]) {
  const canal = realtime ? 'con Realtime' : 'sin canal de Realtime'
  test(`transferencias entre billetera y mesa con conciliación de ambos asientos ${canal}`, async ({ browser }) => {
    test.setTimeout(180_000)
    assertLocalTargetsOnly()
    const tag = Date.now().toString(36)
    const [a, b] = await createLocalPlayers(browser, 2, tag, 10_000_000)
    const ids = { ids: `{${a.userId},${b.userId}}` }
    const wallets = () => getWallets([a.userId, b.userId])
    const antes = wallets()
    const { name } = await seedLocalTable(`QA Envíos ${tag}`)
    // Solo las dos altas sintéticas reciben permiso. El interruptor general queda apagado.
    try {
      expect(psqlQuery(`update public.feature_flags set allowed_user_ids = allowed_user_ids || :'ids'::uuid[]
        where key='transfers_enabled' and not enabled returning 'ok'`, ids)).toBe('ok')
      await seatPlayerByUI(b, name)
      const fila = b.page.locator('[data-testid^="waiting-player-"]', { hasText: b.username })
      await expect(fila).toContainText(formatCop(antes[b.userId]))
      // Solo se cuentan los eventos. No se guardan datos del canal ni credenciales.
      if (!realtime) await a.page.routeWebSocket('**/realtime/v1/websocket*', socket => socket.close())
      let changes = 0
      a.page.on('websocket', socket => {
        if (!socket.url().includes('/realtime/v1/websocket')) return
        socket.on('framereceived', ({ payload }) => {
          const event = payload.toString()
          if (event.includes('"postgres_changes"') && event.includes('"wallets"') && event.includes('"UPDATE"')) ++changes
        })
      })
      await a.page.goto(`${LOCAL_WEB_URL}/wallet`)
      const saldo = a.page.getByRole('region', { name: 'Tu saldo' })
      await saldo.getByRole('button', { name: 'Transferir' }).click()
      await enviar(a.page, b.phoneLocal, '2000')
      await expect(saldo).toContainText('98.000')
      await expect(fila).toContainText(formatCop(antes[b.userId] + 200_000), { timeout: 15_000 })
      expect(wallets()).toEqual({ [a.userId]: antes[a.userId] - 200_000, [b.userId]: antes[b.userId] + 200_000 })

      if (realtime) await expect.poll(() => changes).toBeGreaterThanOrEqual(1)
      const previous = changes
      await b.page.getByRole('button', { name: 'Opciones de la mesa' }).click()
      await b.page.getByRole('menuitem', { name: 'Transferir saldo' }).click()
      // Una billetera en segundo plano se actualiza al volver a la pestaña.
      await a.page.bringToFront()
      await expect.poll(() => a.page.evaluate(() => document.visibilityState)).toBe('visible')
      await enviar(b.page, a.phoneLocal, '1000')
      await expect(fila).toContainText(formatCop(antes[b.userId] + 100_000))
      expect(wallets()).toEqual({ [a.userId]: antes[a.userId] - 100_000, [b.userId]: antes[b.userId] + 100_000 })
      expect(psqlQuery(`select count(*) from public.transfer_lookup_limits
        where player_id=any(:'ids'::uuid[]) and attempts=1`, ids)).toBe('2')
      expect(psqlQuery(`select count(*) from public.player_transfers t
        join public.ledger d on d.id=t.debit_ledger_id and d.direction='debit' and d.user_id=t.sender_id
        join public.ledger c on c.id=t.credit_ledger_id and c.direction='credit' and c.user_id=t.recipient_id
        where t.sender_id=any(:'ids'::uuid[]) and d.amount_cents=t.amount_cents and c.amount_cents=t.amount_cents
          and d.status='completed' and c.status='completed'`, ids)).toBe('2')
      if (realtime) await expect.poll(() => changes).toBeGreaterThan(previous)
      await expect(saldo).toContainText('99.000', { timeout: realtime ? 5000 : 25_000 })
      if (!realtime) expect(changes).toBe(0)
      await leaveTableByUI(b)
    } finally {
      psqlQuery(`update public.feature_flags set allowed_user_ids=array(
        select id from unnest(allowed_user_ids) id where id<>all(:'ids'::uuid[]))
        where key='transfers_enabled'`, ids)
      await Promise.all([a.context.close(), b.context.close()])
    }
  })
}
