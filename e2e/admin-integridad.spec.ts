import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { ensureAdminState } from './helpers/admin-session'
import { assertLocalTargetsOnly, createLocalAccount, getWallets, psqlQuery, seedLocalTable } from './helpers/qa-etapa3'

test('el panel localiza y resuelve una alerta crítica anterior a otras 250', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  assertLocalTargetsOnly()
  const tag = randomUUID().slice(0, 8)
  const { tableId } = await seedLocalTable('QA Integridad ' + tag)
  const a = await createLocalAccount(tag, 1)
  const b = await createLocalAccount(tag, 2)
  const ids = [a.userId, b.userId].sort()
  const roster = [...ids]
  for (let seat = 3; seat <= 7; seat++) roster.push((await createLocalAccount(tag, seat)).userId)
  const before = getWallets(roster)
  psqlQuery(`
    with hands as (
      insert into public.games(table_id,status)
      select :'table'::uuid,'finished' from generate_series(1,10) returning id
    )
    insert into public.game_participants(game_id,user_id)
    select id,player from hands cross join unnest(:'roster'::uuid[]) player;
    set role service_role;
    select public.note_previous_device(:'a'::uuid,:'device'::uuid);
    select public.scan_game_integrity();
    select public.scan_game_integrity();
  `, { table: tableId, a: a.userId, roster: '{' + roster.join(',') + '}', device: b.deviceId })
  const alert = psqlQuery(`
    select id from public.server_alerts where category='collusion' and severity='critical'
      and metadata->>'player_1'=:'first' and metadata->>'player_2'=:'second'
  `, { first: ids[0], second: ids[1] })
  expect(alert).toMatch(/^[a-f0-9-]{36}$/)
  psqlQuery(`insert into public.server_alerts(category,severity,title)
    select 'system','warning',:'tag'||' aviso '||n from generate_series(1,250) n`, { tag })

  const admin = await browser.newPage({
    baseURL, storageState: await ensureAdminState(browser, baseURL), viewport: { width: 390, height: 844 },
  })
  try {
    await admin.goto('/admin')
    const shared = admin.getByRole('link', { name: /cuentas con dispositivo compartido/i })
    await expect(shared).toHaveAttribute('href', '/admin/users?device=shared')
    await expect(shared).not.toContainText(/Sin datos|Al día/)
    await shared.click()
    const directory = admin.getByRole('searchbox', { name: 'Buscar usuario' })
    const histories = admin.getByRole('link', { name: 'Ver historial financiero' })
    await directory.fill(tag)
    await expect(admin).toHaveURL(url => url.searchParams.get('q') === tag && url.searchParams.get('device') === 'shared')
    await expect(histories).toHaveCount(2)
    expect((await histories.evaluateAll(links => links.map(link => link.getAttribute('href')))).sort())
      .toEqual(ids.map(id => '/admin/ledger/' + id))
    await directory.fill('@' + b.username)
    await expect(histories).toHaveCount(1)
    await expect(histories).toHaveAttribute('href', '/admin/ledger/' + b.userId)
    await expect(admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).resolves.toBe(true)

    await admin.goto('/admin/server-log')
    const search = admin.getByRole('searchbox', { name: 'Buscar en alertas' })
    await search.fill(ids[1])
    const notice = admin.getByRole('article').filter({ hasText: /dispositivo compartido/i })
    await expect(notice).toHaveCount(1, { timeout: 12_000 })
    await expect(notice).toContainText('CRÍTICO')
    const fullTables = admin.getByRole('article').filter({ hasText: 'Las 10 partidas tuvieron siete participantes cada una.' })
    await expect(fullTables).toHaveCount(6)
    await expect(fullTables.filter({ hasText: 'CRÍTICO' })).toHaveCount(1)
    const links = notice.getByRole('link', { name: /movimientos de cuenta/i })
    await expect(links).toHaveCount(2)
    for (const [i, id] of ids.entries()) await expect(links.nth(i)).toHaveAttribute('href', '/admin/ledger/' + id)
    await expect(admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).resolves.toBe(true)
    await expect(admin.getByAltText(/^[1-7] de /)).toHaveCount(0)
    await search.fill(tag + ' aviso')
    const batch = admin.getByRole('article').filter({ hasText: tag })
    await expect(batch).toHaveCount(50)
    const first = await batch.allTextContents()
    await admin.getByRole('button', { name: 'Siguiente', exact: true }).click()
    await expect(admin.getByText(/Página 2\b/)).toBeVisible()
    await expect(batch).toHaveCount(50)
    expect((await batch.allTextContents()).some(row => first.includes(row))).toBe(false)
    await search.fill(alert)
    await expect(notice).toHaveCount(1)
    await notice.getByRole('button', { name: 'Revisar aviso' }).click()
    await expect(notice.getByRole('button', { name: 'Confirmar cierre' })).toBeDisabled()
    await notice.getByLabel('Abrir investigación').check()
    await expect(admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).resolves.toBe(true)
    await notice.getByRole('button', { name: 'Confirmar y abrir expediente' }).click()
    await expect(admin.getByText('Sin alertas pendientes')).toBeVisible()
    const investigation = psqlQuery(`select review_case_id from public.server_alerts
      where id=:'id'::uuid and review_outcome='investigation' and resolved`, { id: alert })
    expect(investigation).toMatch(/^[a-f0-9-]{36}$/)
    const caseLink = admin.getByRole('link', { name: 'Ver investigación' })
    await expect(caseLink).toHaveAttribute('href', '/admin/disputes/' + investigation)
    await caseLink.click()
    const evidence = admin.getByRole('link', { name: /Alerta histórica verificada/ })
    await expect(evidence).toHaveAttribute('href', '/admin/server-log?q=' + alert)
    await evidence.click()
    await expect(notice).toContainText('Resuelta')
    await expect(notice).toContainText('Se abrió investigación')
    await expect(notice.getByRole('link', { name: 'Ver investigación' })).toHaveAttribute('href', '/admin/disputes/' + investigation)
    expect(psqlQuery(`select count(*) from public.admin_audit_log
      where action='alert_resolved' and target_id=:'id'`, { id: alert })).toBe('1')
    await search.clear()
    await admin.getByLabel('Categoría').selectOption('collusion')
    await admin.getByText('Revisión de colusión · 30 días').click()
    await admin.getByLabel('Desglosar por señal').selectOption('full_table')
    const summary = admin.getByRole('group', { name: 'Avisos de los últimos 30 días' })
    const opened = summary.locator('div').filter({ has: admin.getByText('Se abrió investigación', { exact: true }) }).locator('dd')
    expect(Number(await opened.innerText())).toBeGreaterThanOrEqual(1)
    await expect(admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).resolves.toBe(true)
    expect(getWallets(roster)).toEqual(before)
  } finally {
    await admin.close()
  }
})
