import { test as base, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { REPO_ROOT } from './helpers/admin-session'
import { createLocalAccount, createLocalPlayers, getWallets, LOCAL_WEB_URL, psqlQuery, type QaPlayer } from './helpers/qa-etapa3'

const test = base.extend<{ player: QaPlayer }>({
  player: async ({ browser }, use) => {
    const [player] = await createLocalPlayers(browser, 1, randomUUID().slice(0, 8))
    try {
      await player.page.setViewportSize({ width: 390, height: 844 })
      await use(player)
    } finally {
      await player.context.close()
    }
  },
})

test.describe.configure({ mode: 'default', timeout: 120_000 })
const shot = (name: string) => path.join(REPO_ROOT, 'qa-artifacts', 'admin-qa', name + '.png')
const note = 'QA rediseño admin'

test('la ruta antigua de depósito solo permite una recarga confirmada', async ({ player: { page, userId } }) => {
  const before = getWallets([userId])[userId]
  await page.goto(LOCAL_WEB_URL + '/wallet/deposit?amount=999999')
  await expect(page).toHaveURL(/\/wallet\/recharge$/)
  expect(getWallets([userId])[userId]).toBe(before)
  await page.getByRole('button', { name: 'Confirmar recarga' }).click()
  await expect(page.getByText('Recarga confirmada')).toBeVisible()
  await page.reload()
  await expect(page.getByText('Recibo de recarga')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Confirmar recarga' })).toHaveCount(0)
  expect(getWallets([userId])[userId]).toBe(before + 1_600_000_000)
  expect(psqlQuery(`select count(*) from public.ledger where user_id=:'uid'::uuid
    and type='demo_recharge' and direction='credit' and amount_cents=1600000000`, { uid: userId })).toBe('1')
  await page.screenshot({ path: shot('player-recharge'), fullPage: true })
})

test('la ruta antigua de retiro conduce a la billetera y el envío solo se aplica una vez', async ({ player: { page, userId } }) => {
  const recipient = await createLocalAccount(randomUUID().slice(0, 8), 2)
  const ids = [userId, recipient.userId]
  const before = getWallets(ids)
  await page.goto(LOCAL_WEB_URL + '/wallet/withdraw')
  await expect(page).toHaveURL(/\/wallet$/)
  await page.getByRole('button', { name: 'Enviar fichas' }).click()
  await page.getByLabel('Alias exacto del jugador').fill(recipient.username)
  await page.getByLabel('Cantidad de fichas').fill('1000')
  await page.getByRole('button', { name: 'Revisar envío' }).click()
  await expect(page.getByRole('status').filter({ hasText: recipient.username })).toBeVisible()
  expect(getWallets(ids)).toEqual(before)
  await page.getByRole('button', { name: 'Confirmar envío' }).click()
  await expect(page.getByText('Envío confirmado')).toBeVisible()
  await page.reload()
  await expect(page.getByText('Ya utilizaste tu único envío de Beta 1.')).toBeVisible()
  expect(getWallets(ids)).toEqual({
    [userId]: before[userId] - 100_000,
    [recipient.userId]: before[recipient.userId] + 100_000,
  })
  await page.screenshot({ path: shot('player-transfer'), fullPage: true })
})

test('jugador escribe a soporte', async ({ player: { page } }) => {
  await page.getByRole('button', { name: /soporte|ayuda|chat|mensaje/i }).first().click()
  await page.getByRole('button', { name: /nueva consulta/i }).click()
  const message = 'Hola, mensaje de prueba (' + note + ').'
  await page.getByLabel('Mensaje para soporte').fill(message)
  await page.getByRole('button', { name: 'Enviar mensaje' }).click()
  await expect(page.getByRole('log')).toContainText(message)
  await page.screenshot({ path: shot('player-support'), fullPage: true })
})

test('jugador reporta un problema', async ({ player: { page } }) => {
  await page.getByRole('button', { name: /soporte|ayuda|chat|mensaje/i }).first().click()
  await page.getByRole('button', { name: /reportar un problema/i }).click()
  await page.getByRole('button', { name: /otro problema/i }).click()
  const message = 'Reporte de prueba para revisar el admin (' + note + ').'
  await page.locator('[role="dialog"] textarea').fill(message)
  await page.getByRole('button', { name: 'Enviar reporte' }).click()
  await expect(page.getByText(message, { exact: true })).toBeVisible()
  await page.screenshot({ path: shot('player-issue'), fullPage: true })
})
