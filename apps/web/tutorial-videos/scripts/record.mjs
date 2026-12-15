// Graba los tutoriales de la landing sobre la app real (./dev.sh) con cuentas de prueba.
// Uso: node scripts/record.mjs [install,register,login,wallet,withdraw,transfer,friends,game]
// Los pasos que mueven dinero (depósito, retiro, transferencia) se graban hasta la
// confirmación final y se muestran como toque visual SIN enviar la solicitud.
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { BASE_URL, accounts, ensureState, projectDir } from './lib/session.mjs'
import { LANDSCAPE, PORTRAIT, captureFailure, startRecording } from './lib/recorder.mjs'
import { createPilot } from './lib/pilot.mjs'

const EXAMPLE_PHONE = '3001234567'
const OTP = process.env.REC_OTP ?? ''
const all = ['install', 'register', 'login', 'wallet', 'withdraw', 'transfer', 'friends', 'game']
const selected = (process.argv[2] ?? all.join(',')).split(',')

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const mobile = { viewport: PORTRAIT, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'es-CO' }
const [host, ...others] = accounts()
const hostState = await ensureState(browser, host, mobile)

async function receiptImage() {
  const file = path.join(projectDir, 'recordings', 'assets', 'comprobante-ejemplo.png')
  if (existsSync(file)) return file
  mkdirSync(path.dirname(file), { recursive: true })
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } })
  await page.setContent(`<body style="margin:0;font-family:sans-serif;background:#200a33;color:#fff;display:grid;place-items:center;height:100vh">
    <div style="text-align:center"><div style="font-size:20px;opacity:.7">Comprobante de ejemplo</div>
    <div style="font-size:44px;font-weight:800;margin:18px 0">$ 50.000</div><div style="opacity:.8">Envío a 312 582 2841</div></div></body>`)
  await page.screenshot({ path: file })
  await page.close()
  return file
}

const tutorials = {
  async install() {
    // Android/Chrome: el banner real se muestra al recibir beforeinstallprompt.
    const rec = await startRecording(browser, 'install', { storageState: hostState })
    const { page, mark, human } = rec
    await page.addInitScript(() => localStorage.removeItem('pwa-install-dismissed'))
    await page.goto(`${BASE_URL}/dashboard`)
    await human.settle(800)
    mark('start')
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt')
      event.prompt = async () => undefined
      event.userChoice = new Promise(() => undefined)
      window.dispatchEvent(event)
    })
    const banner = page.getByRole('region', { name: 'Instalar la app' })
    await banner.waitFor({ timeout: 10_000 })
    mark('banner')
    await page.waitForTimeout(2600)
    mark('install-tap')
    await human.tap(banner.getByRole('button', { name: 'Instalar app' }), { hold: 1600 })
    await rec.stop()

    // iPhone/Safari: el mismo banner abre la guía real de "Añadir a pantalla de inicio".
    const ios = await startRecording(browser, 'install-ios', { storageState: hostState, ios: true })
    await ios.page.addInitScript(() => localStorage.removeItem('pwa-install-dismissed'))
    await ios.page.goto(`${BASE_URL}/dashboard`)
    await ios.human.settle(500)
    ios.mark('start')
    const iosBanner = ios.page.getByRole('region', { name: 'Instalar la app' })
    await iosBanner.waitFor({ timeout: 12_000 })
    ios.mark('banner')
    await ios.page.waitForTimeout(1800)
    ios.mark('guide-tap')
    await ios.human.tap(iosBanner.getByRole('button', { name: 'Ver instrucciones' }), { hold: 300 })
    await ios.page.getByRole('dialog', { name: 'Instalar en iPhone o iPad' }).waitFor()
    const entendido = ios.page.getByRole('button', { name: 'Entendido' })
    // Un clic en el centro también funciona con el borde inferior tapado por la nav.
    await entendido.evaluate((button) => {
      const { left, top, right, bottom, width, height } = button.getBoundingClientRect()
      const cx = left + width / 2
      const cy = top + height / 2
      for (const [x, y] of [[left + 2, cy], [right - 2, cy], [cx, top + 2], [cx, bottom - 2]]) {
        if (!button.contains(document.elementFromPoint(x, y))) {
          throw new Error(`Guía iOS: «Entendido» queda tapado en (${x}, ${y})`)
        }
      }
      const nav = document.querySelector('nav[aria-label="Secciones"]')
      if (!nav) throw new Error('Guía iOS: no se encontró la navegación del jugador')
      for (const link of nav.querySelectorAll('a')) {
        const rect = link.getBoundingClientRect()
        if (rect.width && rect.height && nav.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) {
          throw new Error('Guía iOS: la navegación recibe toques por encima de la guía')
        }
      }
    })
    ios.mark('guide')
    await ios.page.waitForTimeout(5200)
    ios.mark('guide-ok')
    await ios.human.tap(entendido, { hold: 1200 })
    await ios.stop()
  },

  async register() {
    const rec = await startRecording(browser, 'register')
    const { page, mark, human } = rec
    await page.goto(`${BASE_URL}/register/player`)
    await human.settle(1200)
    mark('start')
    await human.type(page.getByRole('textbox', { name: 'Nombre real' }), 'Ana Pérez')
    mark('nickname')
    await human.type(page.getByRole('textbox', { name: 'Apodo' }), 'AnaDeOros')
    mark('phone')
    await human.type(page.getByRole('textbox', { name: 'Número de celular' }), EXAMPLE_PHONE, { delay: 120 })
    mark('identity')
    const identity = page.getByRole('group', { name: /Identidad en la mesa/ })
    await human.scrollTo(identity)
    await human.tap(identity.getByRole('button', { name: /Copa Real/ }), { hold: 900 })
    await human.tap(identity.getByRole('button', { name: /Rey de Espadas/ }), { hold: 900 })
    mark('security')
    const adult = page.getByRole('checkbox', { name: /18 años/ })
    await human.scrollTo(adult)
    await human.tap(adult, { hold: 700 })
    await human.tap(page.getByRole('checkbox', { name: /Acepto/ }), { hold: 700 })
    const claim = page.getByRole('button', { name: 'Reclamar mi lugar' })
    await human.scrollTo(claim, { settle: 2600 })
    mark('claim')
    await human.ghostTap(claim, { hold: 700 })
    // Siguiente pantalla real del flujo, sin crear la cuenta ni enviar SMS.
    await page.goto(`${BASE_URL}/register/player/verify`)
    await human.settle(600)
    mark('otp')
    await human.digits(page.getByRole('group', { name: 'Código del SMS' }), OTP)
    mark('otp-confirm')
    await human.ghostTap(page.getByRole('button', { name: 'Confirmar código' }), { hold: 1500 })
    await rec.stop()
  },

  async login() {
    // Login real de punta a punta con una cuenta de prueba (número de pruebas, no personal).
    const account = others.find((a) => a.phone === '0000000006') ?? others.find((a) => a.phone.startsWith('000'))
    const rec = await startRecording(browser, 'login')
    const { page, mark, human } = rec
    await page.addInitScript(() => localStorage.setItem('pwa-install-dismissed', String(Date.now())))
    await page.goto(`${BASE_URL}/login/player`)
    await human.settle(1200)
    mark('start')
    const phone = page.getByRole('textbox', { name: 'Tu número de celular' })
    await human.type(phone, account.phone, { delay: 120 })
    await phone.blur()
    const pinGroup = page.getByRole('group', { name: 'Tu clave de 6 dígitos' })
    await pinGroup.getByRole('textbox').first().waitFor()
    await page.waitForTimeout(600)
    mark('pin')
    await human.digits(pinGroup, account.pin)
    await page.waitForTimeout(1800)
    mark('enter')
    await human.tap(page.getByRole('button', { name: 'Entrar a jugar' }), { hold: 300 })
    await page.waitForURL((url) => /device-verify|dashboard/.test(url.pathname), { timeout: 30_000 })
    if (/device-verify/.test(new URL(page.url()).pathname)) {
      await human.settle(600)
      mark('device')
      await page.waitForTimeout(1600)
      await human.digits(page.getByRole('group', { name: 'Código del SMS' }), OTP)
      mark('device-confirm')
      const confirm = page.getByRole('button', { name: 'Confirmar dispositivo' })
      if (await confirm.isEnabled()) await human.tap(confirm, { hold: 300 })
      await page.waitForURL(/dashboard/, { timeout: 30_000 })
    }
    await human.settle(600)
    mark('home')
    await page.waitForTimeout(4200)
    await rec.stop()
  },

  async wallet() {
    const rec = await startRecording(browser, 'wallet', { storageState: hostState })
    const { page, mark, human } = rec
    await page.addInitScript(() => localStorage.setItem('pwa-install-dismissed', String(Date.now())))
    await page.goto(`${BASE_URL}/dashboard`)
    await human.settle(1000)
    mark('start')
    await page.waitForTimeout(1200)
    mark('open')
    await human.tap(page.getByRole('link', { name: 'Cargar saldo' }).first(), { hold: 300 })
    await page.waitForURL(/\/wallet\/deposit/)
    await human.settle(900)
    mark('nequi')
    await page.waitForTimeout(1400)
    await human.tap(page.getByRole('button', { name: /Copiar/ }).first(), { hold: 1200 })
    mark('amount')
    const amount = page.getByRole('spinbutton', { name: 'Monto que enviaste' }).or(page.getByRole('textbox', { name: 'Monto que enviaste' })).first()
    await human.scrollTo(amount)
    await human.type(amount, '50000', { delay: 140 })
    mark('receipt')
    const receipt = page.getByRole('button', { name: 'Comprobante de pago' })
    await human.scrollTo(receipt)
    await page.locator('input[type="file"]').first().setInputFiles(await receiptImage())
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Comprobante de pago' || /comprobante/i.test(b.textContent ?? ''))
      const box = el?.getBoundingClientRect()
      if (box) window.__recTap?.(box.x + box.width / 2, box.y + box.height / 2)
    })
    await page.waitForTimeout(1800)
    mark('confirm')
    const confirm = page.getByRole('button', { name: 'Confirmar depósito' })
    await human.scrollTo(confirm, { settle: 900 })
    await human.ghostTap(confirm, { hold: 2000 })
    await rec.stop()
  },

  async withdraw() {
    const rec = await startRecording(browser, 'withdraw', { storageState: hostState })
    const { page, mark, human } = rec
    await page.addInitScript(() => localStorage.setItem('pwa-install-dismissed', String(Date.now())))
    await page.goto(`${BASE_URL}/wallet`)
    await human.settle(1000)
    mark('start')
    await page.waitForTimeout(1000)
    mark('open')
    await human.tap(page.getByRole('link', { name: 'Retirar' }).first(), { hold: 300 })
    await page.waitForURL(/\/wallet\/withdraw/)
    await human.settle(900)
    mark('amount')
    await human.type(page.getByRole('spinbutton', { name: 'Monto a retirar' }).or(page.getByRole('textbox', { name: 'Monto a retirar' })).first(), '20000', { delay: 140 })
    mark('account')
    await human.type(page.getByRole('textbox', { name: 'Cuenta donde recibes el dinero' }), 'Nequi 3001234567, a nombre de Ana Pérez', { delay: 55 })
    mark('confirm')
    const confirm = page.getByRole('button', { name: 'Confirmar retiro' })
    await human.scrollTo(confirm, { settle: 900 })
    await human.ghostTap(confirm, { hold: 1200 })
    mark('rules')
    await human.scrollTo(page.getByRole('region', { name: 'Antes de retirar' }), { settle: 3200 })
    await rec.stop()
  },

  async transfer() {
    const recipient = others.find((a) => a.phone.startsWith('000')) ?? others[0]
    const rec = await startRecording(browser, 'transfer', { storageState: hostState })
    const { page, mark, human } = rec
    await page.addInitScript(() => localStorage.setItem('pwa-install-dismissed', String(Date.now())))
    await page.goto(`${BASE_URL}/wallet`)
    await human.settle(1000)
    mark('start')
    await page.waitForTimeout(1000)
    mark('open')
    await human.tap(page.getByRole('button', { name: 'Transferir' }), { hold: 900 })
    const sheet = page.getByRole('dialog', { name: 'Transferir saldo' })
    mark('search')
    await human.type(sheet.getByRole('textbox', { name: /Celular del jugador/ }), recipient.phone, { delay: 120 })
    await human.tap(sheet.getByRole('button', { name: 'Buscar jugador' }), { hold: 300 })
    await sheet.getByRole('button', { name: 'Confirmar' }).waitFor({ timeout: 15_000 })
    mark('recipient')
    await page.waitForTimeout(2200)
    await human.tap(sheet.getByRole('button', { name: 'Confirmar' }), { hold: 600 })
    mark('amount')
    await human.type(sheet.getByRole('textbox', { name: 'Monto a enviar' }), '5000', { delay: 150 })
    await human.tap(sheet.getByRole('button', { name: 'Continuar' }), { hold: 600 })
    mark('review')
    await page.waitForTimeout(2600)
    mark('confirm')
    await human.ghostTap(sheet.getByRole('button', { name: 'Confirmar' }), { hold: 1600 })
    await rec.stop()
  },

  async friends() {
    const rec = await startRecording(browser, 'friends', { storageState: hostState })
    const { page, mark, human } = rec
    await page.addInitScript(() => localStorage.setItem('pwa-install-dismissed', String(Date.now())))
    await page.goto(`${BASE_URL}/dashboard`)
    await human.settle(800)
    mark('start')
    await human.tap(page.getByRole('link', { name: 'Amigos' }), { hold: 300 })
    await page.waitForURL(/\/friends/)
    await human.settle(1200)
    mark('list')
    await page.waitForTimeout(1200)
    mark('add')
    await human.tap(page.getByRole('button', { name: 'Agregar amigo' }), { hold: 700 })
    const addSheet = page.getByRole('dialog', { name: 'Agregar amigo' })
    await human.type(addSheet.getByRole('searchbox', { name: 'Buscar jugador' }), 'Midu', { delay: 160 })
    await human.tap(addSheet.getByRole('button', { name: 'Buscar' }), { hold: 1800 })
    mark('add-result')
    const send = addSheet.getByRole('button', { name: /Enviar solicitud a/ }).first()
    if (await send.isVisible().catch(() => false)) await human.ghostTap(send, { hold: 1200 })
    else await page.waitForTimeout(1400)
    await human.tap(addSheet.getByRole('button', { name: 'Cerrar búsqueda' }), { hold: 700 })
    mark('chat')
    await human.tap(page.getByRole('button', { name: /Mensaje/ }).first(), { hold: 900 })
    const chat = page.getByRole('dialog').last()
    await human.type(chat.getByPlaceholder('Escribe un mensaje…'), '¿Jugamos una mano esta noche?', { delay: 60 })
    await human.ghostTap(chat.getByRole('button', { name: 'Enviar mensaje' }), { hold: 1200 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(800)
    mark('invite')
    await human.ghostTap(page.getByRole('button', { name: /Invitar/ }).first(), { hold: 1600 })
    mark('remove')
    await human.tap(page.getByRole('button', { name: /^Eliminar a / }).first(), { hold: 2000 })
    const cancel = page.getByRole('alertdialog').or(page.getByRole('dialog')).last().getByRole('button', { name: /Cancelar|No/ }).first()
    await human.tap(cancel, { hold: 700 })
    mark('requests')
    await human.tap(page.getByRole('tab', { name: /Solicitudes/ }).or(page.getByRole('button', { name: /Solicitudes/ })).first(), { hold: 2400 })
    await rec.stop()
  },

  async game() {
    // Jugadores acompañantes con saldo para la entrada de la mesa.
    const companions = []
    for (const account of others) {
      if (companions.length >= 2) break
      try {
        const state = await ensureState(browser, account, { ...mobile, viewport: LANDSCAPE })
        const ctx = await browser.newContext({ ...mobile, viewport: LANDSCAPE, storageState: state })
        await ctx.grantPermissions(['microphone', 'notifications'], { origin: new URL(BASE_URL).origin })
        const page = await ctx.newPage()
        await page.goto(`${BASE_URL}/lobby`)
        await page.waitForLoadState('networkidle').catch(() => undefined)
        if (!/\/lobby/.test(page.url())) throw new Error(`redirige a ${page.url()}`)
        const saldo = Number(((await page.getByText(/^Tu saldo/).textContent().catch(() => '')) ?? '').replace(/\D/g, ''))
        if (saldo < 50_000) throw new Error(`saldo insuficiente (${saldo})`)
        companions.push({ account, ctx, page })
        console.log(`acompañante ${account.phone.slice(-2)} con $${saldo}`)
      } catch (error) {
        console.log(`omitida ${account.phone.slice(-2)}: ${error.message}`)
      }
    }
    if (companions.length < 2) throw new Error('Se necesitan 2 acompañantes con saldo >= $50.000')

    // 1) Vertical: del inicio a la mesa; la mesa pide girar el teléfono.
    const lobby = await startRecording(browser, 'game-lobby', { storageState: hostState })
    await lobby.page.addInitScript(() => localStorage.setItem('pwa-install-dismissed', String(Date.now())))
    await lobby.page.goto(`${BASE_URL}/dashboard`)
    await lobby.human.settle(1000)
    lobby.mark('start')
    await lobby.page.waitForTimeout(900)
    await lobby.human.tap(lobby.page.getByRole('link', { name: 'Jugar ahora' }), { hold: 300 })
    await lobby.page.waitForURL(/\/lobby/)
    await lobby.human.settle(2200)
    lobby.mark('tables')
    const table = lobby.page.getByTestId('lobby-table').first()
    await lobby.human.scrollTo(table, { settle: 1400 })
    lobby.mark('open')
    await lobby.human.tap(table.getByRole('button').first(), { hold: 300 })
    await lobby.page.waitForURL(/\/play\//, { timeout: 30_000 })
    const tableUrl = lobby.page.url()
    for (const c of companions) await c.page.goto(tableUrl)
    await lobby.human.settle(800)
    lobby.mark('rotate')
    await lobby.page.waitForTimeout(3600)
    await lobby.stop()

    // 2) Horizontal: menú de mesa y una mano completa.
    const rec = await startRecording(browser, 'game', { storageState: hostState, orientation: 'landscape' })
    const { page, mark, human } = rec
    const phases = new Set()
    const announcer = [
      'Sorteando La Mano', 'Repartiendo el Pique', '¡A Picar!', 'Completando Manos', '¡Apuesta! — 4 cartas', 'La Bajada',
      'Entregando reemplazos', '¡Carta del fondo!', '¡Guerra!', '¡Cánticos!', '¿Tienes Juego?', '¡Guerra de Juegos!',
      '¡Cartas sobre la mesa!', 'Repartiendo el Pozo',
    ]
    let watching = true
    const watcher = (async () => {
      while (watching) {
        for (const text of announcer) {
          if (phases.has(text)) continue
          if (await page.getByText(text, { exact: true }).first().isVisible().catch(() => false)) {
            phases.add(text)
            mark('phase', { text })
          }
        }
        await page.waitForTimeout(250)
      }
    })()
    await page.goto(tableUrl)
    await page.getByTestId('waiting-room').waitFor({ timeout: 30_000 })
    await human.settle(1400)
    mark('waiting')
    await page.waitForTimeout(2600)

    mark('menu')
    const menuButton = page.getByRole('button', { name: 'Opciones de la mesa' })
    await human.tap(menuButton, { hold: 2600 })
    mark('rules')
    await human.tap(page.getByRole('menuitem', { name: 'Reglas del juego' }), { hold: 3400 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(700)
    mark('help')
    await human.tap(menuButton, { hold: 900 })
    await human.tap(page.getByRole('menuitem', { name: 'Llamar al admin' }), { hold: 3000 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(700)
    mark('audio')
    await human.tap(menuButton, { hold: 900 })
    await human.tap(page.getByRole('menuitem', { name: 'Audio de jugadores' }), { hold: 2800 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(700)
    mark('exit')
    await human.tap(menuButton, { hold: 900 })
    await human.tap(page.getByRole('menuitem', { name: 'Abandonar partida' }), { hold: 2400 })
    await human.tap(page.getByRole('dialog', { name: '¿Abandonar la mesa?' }).getByRole('button', { name: 'Cancelar', exact: true }).last(), { hold: 900 })
    mark('menu-end')

    // Mano real: el anfitrión juega a ritmo humano y los acompañantes con su propio piloto.
    const log = (line) => console.log(line)
    const until = Date.now() + 6 * 60_000
    const hostPilot = createPilot(page, {
      name: 'anfitrión',
      human: true,
      log,
      onAction: async (label) => mark('action', { label }),
    })
    const bots = companions.map((c) => createPilot(c.page, { name: c.account.phone.slice(-2), log }))
    mark('ready')
    const done = (async () => {
      await page.getByText('¡Cartas sobre la mesa!', { exact: true }).or(page.getByText('Repartiendo el Pozo', { exact: true })).first()
        .waitFor({ timeout: 6 * 60_000 }).catch(() => undefined)
      mark('showdown')
      await page.waitForTimeout(9000)
      mark('result')
      hostPilot.stop()
      bots.forEach((b) => b.stop())
    })()
    await Promise.all([hostPilot.run(until), ...bots.map((b) => b.run(until)), done])
    watching = false
    await watcher
    await rec.stop()
    for (const c of companions) await c.ctx.close()
  },
}

for (const key of selected) {
  if (!tutorials[key]) throw new Error(`Tutorial desconocido: ${key}`)
  console.log(`▶ ${key}`)
  try {
    await tutorials[key]()
    console.log(`✔ ${key}`)
  } catch (error) {
    console.log(`✘ ${key}: ${error.message.split('\n')[0]}`)
    await captureFailure(key)
    process.exitCode = 1
  }
}
await browser.close()
