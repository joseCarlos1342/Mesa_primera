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

test('jugador solicita un depósito sin acreditar saldo antes de revisión', async ({ player: { page, userId } }) => {
  const before = getWallets([userId])
  await page.goto(LOCAL_WEB_URL + '/wallet/deposit')
  await page.getByLabel(/monto que enviaste/i).fill('20000')
  const receipt = path.join(REPO_ROOT, 'apps', 'web', 'public', 'icons', 'apple-touch-icon-180.png')
  await page.locator('input[type="file"]').setInputFiles(receipt)
  await page.getByLabel(/notas/i).fill(note)
  await page.getByRole('button', { name: 'Confirmar depósito' }).click()
  await expect(page.getByText('Solicitud enviada')).toBeVisible({ timeout: 45_000 })
  expect(psqlQuery(`select count(*) from public.deposit_requests d join storage.objects o
    on o.bucket_id='deposits' and o.name=d.proof_url
    where d.user_id=:'uid'::uuid and d.status='pending' and d.amount_cents=2000000
    and split_part(o.name,'/',1)=:'uid'`, { uid: userId })).toBe('1')
  expect(getWallets([userId])).toEqual(before)

  // Comprobar la misma carpeta con dos identidades reales del clon. La escritura
  // de control y la denegada se ensayan en una transacción que nunca se confirma.
  const other = await createLocalAccount(randomUUID().slice(0, 8), 2)
  expect(psqlQuery(`begin;
    set local role authenticated;
    set local request.jwt.claim.sub = :'uid';
    select count(*) from storage.objects where bucket_id='deposits' and (storage.foldername(name))[1]=:'uid';
    set local request.jwt.claim.sub = :'other';
    select count(*) from storage.objects where bucket_id='deposits' and (storage.foldername(name))[1]=:'uid';
    set local qa.owner = :'uid';
    do $check$
    begin
      insert into storage.objects(bucket_id,name) values ('deposits',auth.uid()::text||'/propio.png');
      begin
        insert into storage.objects(bucket_id,name) values ('deposits',current_setting('qa.owner')||'/ajeno.png');
        raise exception 'Se permitió escribir en una carpeta ajena';
      exception when insufficient_privilege then
        if position('row-level security' in sqlerrm) = 0 then raise; end if;
      end;
    end $check$;
    rollback;`, { uid: userId, other: other.userId })).toBe('1\n0')
  await page.screenshot({ path: shot('player-deposit'), fullPage: true })
})

test('jugador solicita un retiro pendiente de aprobación', async ({ player: { page, userId } }) => {
  await page.goto(LOCAL_WEB_URL + '/wallet/withdraw')
  await page.getByLabel(/monto a retirar/i).fill('10000')
  await page.getByLabel(/cuenta donde recibes/i).fill('Cuenta de pruebas de ' + note)
  await page.getByRole('button', { name: 'Confirmar retiro' }).click()
  await expect(page).toHaveURL(/\/wallet$/)
  expect(psqlQuery(`select count(*) from public.withdrawal_requests
    where user_id=:'uid'::uuid and amount_cents=1000000 and status='pending'`, { uid: userId })).toBe('1')
  await page.screenshot({ path: shot('player-withdraw'), fullPage: true })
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
