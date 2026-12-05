// Comprueba qué PIN acepta cada cuenta (respeta el límite de 5 intentos/min del login).
import { chromium } from '@playwright/test'
import { accounts, loginPlayer } from './lib/session.mjs'

const only = process.argv[2]?.split(',')
const browser = await chromium.launch()
for (const account of accounts().filter((a) => !only || only.includes(a.phone))) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await ctx.newPage()
  try {
    const pin = await loginPlayer(page, account)
    console.log(`${account.phone}: PIN ${pin === account.pin ? 'principal' : 'alternativo'} -> ${new URL(page.url()).pathname}`)
  } catch (error) {
    console.log(`${account.phone}: ${error.message.split('\n')[0]} @ ${new URL(page.url()).pathname}`)
  }
  await ctx.close()
  await new Promise((resolve) => setTimeout(resolve, 25_000))
}
await browser.close()
