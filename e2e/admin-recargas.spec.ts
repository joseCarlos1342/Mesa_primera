import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { ensureAdminState, REPO_ROOT } from './helpers/admin-session'
import {
  assertLocalTargetsOnly, clickReadyByUI, createLocalPlayers, formatCop, getWallets,
  playHandByUI, psqlQuery, readOwnPrivateCards, seatPlayerByUI, seedLocalTable, type QaPlayer,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

async function recargar(player: QaPlayer, admin: Page, enPartida: boolean) {
  const { page, userId } = player
  const variables = { uid: userId }
  const saldo = () => getWallets([userId])[userId]
  const depositos = () => psqlQuery(`select count(*) from public.ledger
    where user_id=:'uid'::uuid and type='deposit' and status='completed'`, variables)
  const vista = enPartida
    ? page.getByTestId('player-hud')
    : page.locator('[data-testid^="waiting-player-"]', { hasText: player.username })
  await expect(vista).toBeVisible({ timeout: 30_000 })
  const previos = Number(depositos())
  await page.getByRole('button', { name: 'Cargar saldo', exact: true }).click({ timeout: 10_000 })
  const dialog = page.getByRole('dialog', { name: 'Cargar saldo' })
  await dialog.getByLabel(/monto que enviaste/i).fill('20000')
  await dialog.locator('input[type=file]').setInputFiles(path.join(REPO_ROOT, 'apps/web/public/icons/apple-touch-icon-180.png'))
  await dialog.getByRole('button', { name: 'Confirmar depósito' }).click()
  await expect(dialog.getByText('Solicitud enviada')).toBeVisible({ timeout: 25_000 })
  await dialog.getByRole('button', { name: 'Listo', exact: true }).click()
  const id = psqlQuery(`select id from public.deposit_requests where user_id=:'uid'::uuid
    and status='pending' and amount_cents=2000000`, variables)
  expect(id).toMatch(/^[a-f0-9-]{36}$/)
  await admin.goto('/admin/deposits?q=' + id)
  const aprobar = admin.getByRole('button', { name: 'Aprobar', exact: true })
  await expect(aprobar).toHaveCount(1)
  const antes = saldo()
  expect(Number(depositos())).toBe(previos)
  await expect(vista).toContainText(formatCop(antes))
  await aprobar.click()
  await expect(vista).toContainText(formatCop(antes + 2_000_000), { timeout: 10_000 })
  expect(saldo()).toBe(antes + 2_000_000)
  expect(Number(depositos())).toBe(previos + 1)
  // El mismo aumento podría proceder de otra operación. Exigir también
  // el recibo de esta solicitud y la decisión auditada del mismo revisor.
  expect(psqlQuery(`select count(*) from public.deposit_requests r
    join public.ledger l on l.reference_id=r.id::text and l.approved_by=r.reviewed_by
    join public.admin_audit_log a on a.target_id=r.id::text and a.admin_id=r.reviewed_by
      and a.action='transaction_approved' and a.details->'result'->>'ledger_id'=l.id::text
    where r.id=:'id'::uuid and r.user_id=:'uid'::uuid and r.status='approved' and r.reviewed_at is not null
      and l.type='deposit' and l.direction='credit' and l.status='completed'
      and l.user_id=r.user_id and l.amount_cents=r.amount_cents and l.amount_cents=2000000`,
    { id, ...variables })).toBe('1')
}

test('recargas aprobadas sin salir de la sala de espera ni de la mano activa', async ({ browser, baseURL }) => {
  test.setTimeout(360_000)
  assertLocalTargetsOnly()
  const tag = randomUUID().slice(0, 8)
  const admin = await browser.newPage({ baseURL, storageState: await ensureAdminState(browser, baseURL) })
  const players = await createLocalPlayers(browser, 3, tag)
  try {
    const { name, tableId } = await seedLocalTable(`QA Lote 12 Recarga ${tag}`)
    const room = await seatPlayerByUI(players[0], name)
    await recargar(players[0], admin, false)
    for (const player of players.slice(1)) expect(await seatPlayerByUI(player, name)).toBe(room)
    await Promise.all(players.map(clickReadyByUI))
    await expect(players[0].page.getByTestId('waiting-room')).toBeHidden({ timeout: 30_000 })
    // El HUD también se monta durante la animación inicial. Esperar el reparto real.
    await expect.poll(async () => (await readOwnPrivateCards(players[0].page)).length,
      { timeout: 90_000 }).toBeGreaterThanOrEqual(2)
    const actual = () => psqlQuery(`select id from public.games
      where table_id=:'table'::uuid and status='in_progress'`, { table: tableId })
    const game = actual()
    expect(game).toMatch(/^[a-f0-9-]{36}$/)
    await recargar(players[0], admin, true)
    expect(actual()).toBe(game)
    await playHandByUI(players, 'fold-show')
    await expect.poll(() => psqlQuery(`select count(*) from public.games g
      join public.game_replays r on r.game_id=g.id
      where g.id=:'game'::uuid and g.table_id=:'table'::uuid and g.status='finished'`,
      { game, table: tableId })).toBe('1')
  } finally {
    await Promise.all([admin.close(), ...players.map(player => player.context.close())])
  }
})
