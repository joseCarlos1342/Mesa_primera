import { expect, test } from '@playwright/test'
import { ensureAdminState } from './helpers/admin-session'
import { assertLocalTargetsOnly, createLocalPlayers, psqlQuery } from './helpers/qa-etapa3'

test.describe.configure({ mode:'default', timeout:120_000 })
for (const reload of [false,true]) {
  test(reload ? 'El anuncio sin leer sobrevive a una recarga' : 'El anuncio llega al jugador y queda en el historial', async ({browser,baseURL}) => {
    assertLocalTargetsOnly()
    const state = await ensureAdminState(browser,baseURL)
    const tag = Date.now().toString(36)
    const [player] = await createLocalPlayers(browser,1,tag)
    const admin = await browser.newPage({storageState:state})
    const title = 'Aviso local ' + tag
    try {
      await player.page.goto(new URL('/lobby',player.page.url()).href)
      await expect(player.page.getByTestId('server-status')).toHaveAttribute('data-status','online')
      await admin.goto('/admin/broadcast')
      await admin.getByLabel('Título').fill(title)
      await admin.getByLabel('Mensaje').fill('Prueba del historial local.')
      // El plazo global de la RPC se calcula con el reloj del servidor.
      await expect.poll(() => psqlQuery(`select not exists (
        select 1 from public.broadcast_messages where created_at > now() - interval '30 seconds'
      )`), { timeout: 35_000 }).toBe('t')
      admin.once('dialog', dialog => /Confirmas el envío masivo/i.test(dialog.message()) ? dialog.accept() : dialog.dismiss())
      await admin.getByRole('button',{name:/ejecutar envío/i}).click()
      await expect(admin.getByRole('status').filter({hasText:/[1-9][0-9]* destinatarios en la aplicación/})).toBeVisible()
      const banner = player.page.getByRole('alert').filter({hasText:title})
      await expect(banner).toBeVisible({timeout:15_000})
      if (reload) {
        await player.page.reload()
        await expect(banner).toBeVisible()
      }
      await banner.getByRole('button',{name:'Cerrar anuncio'}).click()
      await expect(banner).toBeHidden()
      await admin.goto('/admin/broadcast/history')
      await expect(admin.getByRole('heading', { name: new RegExp('(?:^| · )' + title + '$') })).toBeVisible()
    } finally {
      await Promise.all([admin.close(),player.context.close()])
    }
  })
}
