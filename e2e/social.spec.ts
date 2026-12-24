import { expect, test } from '@playwright/test'
import { loginPlayer } from './helpers/player-session'
import { assertLocalTargetsOnly } from './helpers/qa-etapa3'

test.describe.configure({ mode:'default', timeout:90_000 })
test.beforeEach(async ({ page }) => {
  assertLocalTargetsOnly()
  await loginPlayer(page)
})

test('El ranking permite abrir la clasificación por racha', async ({page}) => {
  await page.goto('/leaderboard')
  await expect(page.getByRole('heading', { name:/Salón de la Fama/i })).toBeVisible()
  await page.getByRole('link', { name:/Mejor Racha/ }).click()
  await expect(page).toHaveURL(/\/leaderboard\?category=mejor_racha$/)
  await expect(page.getByRole('link', {name:/Maestro de Primera/})).toBeVisible()
})

test('Amigos cambia de contactos a solicitudes', async ({page}) => {
  await page.goto('/friends')
  await expect(page.getByRole('heading',{name:'Amigos'})).toBeVisible()
  await expect(page.getByRole('tab',{name:/Mis amigos/})).toHaveAttribute('aria-selected','true')
  await page.getByRole('tab',{name:/Solicitudes/}).click()
  await expect(page.getByRole('tabpanel',{name:/Solicitudes/})).toBeVisible()
})

test('Estadísticas alterna datos personales y ranking', async ({page}) => {
  await page.goto('/stats')
  const personal = page.getByRole('tab',{name:'Mis números'})
  const ranking = page.getByRole('tab',{name:'Ranking'})
  await expect(personal).toHaveAttribute('aria-selected','true')
  await ranking.click()
  await expect(ranking).toHaveAttribute('aria-selected','true')
  await expect(personal).toHaveAttribute('aria-selected','false')
  await expect(page.getByRole('tabpanel',{name:'Ranking'})).toBeVisible()
})
