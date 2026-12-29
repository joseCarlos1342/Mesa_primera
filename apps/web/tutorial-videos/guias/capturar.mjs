// Montar los componentes del commit de main exclusivamente en memoria.
import {createRequire} from 'node:module'
import {readFileSync,readdirSync,existsSync,writeFileSync,mkdirSync,mkdtempSync,symlinkSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {chromium} from '@playwright/test'
const web=resolve('../..'),tmp=process.env.CAPTURA_DIR||mkdtempSync('/tmp/guia-'),src=join(tmp,'apps/web/src'),out=resolve(process.argv[2]||'trabajo/capturas')
mkdirSync(out,{recursive:true});mkdirSync(tmp,{recursive:true});if(!existsSync(join(tmp,'node_modules')))symlinkSync(join(web,'node_modules'),join(tmp,'node_modules'),'dir')
if(!existsSync(src)){
 const tar=execFileSync('git',['archive','f59b1077','apps/web/src','apps/web/public'],{cwd:resolve(web,'../..'),maxBuffer:180e6})
 execFileSync('tar',['-x','-C',tmp],{input:tar})
}
const require=createRequire(join(web,'package.json'))
const store=resolve(web,'../../node_modules/.pnpm')
function local(name){
 const dir=readdirSync(store).find(x=>x.startsWith(name+'@'))
 return require(join(store,dir,'node_modules',name))
}
const cssFile=join(src,'app/globals.css')
const css=(await local('postcss')([require('@tailwindcss/postcss')({base:src,optimize:true})])
 .process(readFileSync(cssFile,'utf8'),{from:cssFile})).css
const build=await local('esbuild').build({
 entryPoints:[resolve('app.jsx')],absWorkingDir:web,bundle:true,write:false,jsx:'automatic',outdir:'captura',alias:{'@':src},
 loader:{'.module.css':'local-css'},define:{'process.env.NODE_ENV':'"production"'},
 external:['/textures/*','/cards/*','/brand/*','/avatars/*'],
 plugins:[{name:'local',setup(build){
  build.onResolve({filter:/passkey-actions$|auth-actions$|supabase\/client$|OneSignalPushOptIn$|turnstile-widget$|^(@\/app\/actions\/|next\/(image|link|navigation)$)/},args=>({path:args.path,namespace:'demo'}))
  build.onLoad({filter:/.*/,namespace:'demo'},({path})=>({loader:'jsx',resolveDir:web,contents:path==='next/image'?
   'export default function Imagen({fill,priority,unoptimized,...p}){return <img {...p} style={{...p.style,...(fill?{width:"100%",height:"100%"}:{})}}/>}':
   path==='next/link'?'export default "a"':`
   export const TurnstileWidget=()=> <div id="seguridad" style={{background:'#191e1c',border:'1px solid #6b705f',padding:'14px 18px',borderRadius:5,fontSize:16,color:'#e3e5da'}}>✓　Verificación de seguridad</div>
   const avanzar=ruta=>async()=>{document.body.dataset.siguiente=ruta;return null}
   export const registerPlayer=avanzar('codigo'), verifyOtp=avanzar('clave'),setPlayerPin=avanzar('inicio')
   export const resendOtp=async()=>({}),useRouter=()=>({}),getWalletData=async()=>({}),createSupportIssue=async()=>({})
   export const loginWithPin=avanzar('verificar'),loginWithPhone=avanzar('verificar'),checkPhoneHasPin=async()=>true
   export const useSearchParams=()=>new URLSearchParams(),usePathname=()=>['/instalar','/inicio','/bienvenida'].includes(location.pathname)?'/dashboard':'/wallet',logoutOneSignalUser=()=>{}
   export const getPasskeyRegistrationOptions=noopFn,verifyPasskeyRegistration=noopFn;function noopFn(){};export const getPasskeyLoginOptions=async()=>({}),verifyPasskeyLogin=async()=>({}),lookupUserByPhone=async()=>({}),transferToPlayer=async()=>({}),signOut=async()=>({}),createClient=()=>({}),createDepositRequest=async()=>({}),requestWithdrawal=async()=>({}),transferFunds=async()=>({}),findUserByPhone=async()=>({})
   `}))
 }}]
})
const bundle=ext=>build.outputFiles.find(x=>x.path.endsWith(ext)).text
const fonts=['alegreya','source-sans-3','geist-mono'].map((s,i)=>'@font-face{font-family:f'+i+';src:url(/'+s+'-normal.woff2);font-weight:100 900}').join('')
const auth=['datos','codigo','clave','verificar','portada','login','huella']
const jugador=['instalar','inicio','bienvenida','mesas','billetera','deposito','retiro']
function html(path){return `<!DOCTYPE html><html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}
${readFileSync(join(src,'app/(player)/player.css'))}
${bundle('.css')}
${fonts}
@font-face{font-family:f0;src:url(/alegreya-italic.woff2);font-style:italic;font-weight:100 900}
:root{--font-brand:f0;--font-ui:f1;--font-data:f2}
body{background:#0a0a0a;color:#f3edd7}
::-webkit-scrollbar{display:none}
*{scroll-behavior:auto!important;caret-color:transparent!important}
#app{position:relative}
.player-layout #app{min-height:100dvh;padding:23px 16px;background:radial-gradient(ellipse at top,#15392c,transparent 72%)}
body.mesa #app{position:relative;height:100dvh;overflow:hidden;padding:0}
input[name="phone"]:not(:placeholder-shown), input[autocomplete="one-time-code"],body:not(.player-layout) input[inputmode="numeric"]:not([name]){-webkit-text-security:disc!important}
input[name="phone"]::placeholder{color:transparent}
</style><body class="${auth.includes(path)?'':jugador.includes(path)?'player-layout':'player-layout mesa'}"><div id="app"></div><script src="/local.js"></script></body></html>`}
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']})
try{
 const page=await browser.newPage({viewport:{width:412,height:716},isMobile:true,hasTouch:true,deviceScaleFactor:2,locale:'es-CO',reducedMotion:'reduce',serviceWorkers:'block'})
 page.setDefaultTimeout(4500)
 page.on('pageerror',err=>process.stderr.write(String(err)+'\n'))
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.slice(1)
  if(url.origin!=='http://127.0.0.1:39172'||req.method()!=='GET')return route.abort()
  if(req.isNavigationRequest())return route.fulfill({body:html(path),contentType:'text/html'})
  if(path==='local.js')return route.fulfill({body:bundle('.js'),contentType:'text/javascript'})
  if(!/^(avatars\/|brand\/|cards\/|textures\/|[a-z0-9-]+\.woff2$)/.test(path))return route.abort()
  const file=join(src,path.endsWith('woff2')?'app/fonts':'../public',path)
  return existsSync(file)?route.fulfill({path:file}):route.abort()
 })
 const coords={}
 async function go(ruta){
  process.stdout.write(ruta+'\n');await page.goto('http://127.0.0.1:39172/'+ruta)
  await page.locator('#app > *').first().waitFor({state:'attached'})
  await page.evaluate(()=>document.fonts.ready)
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
 }
 const campo=k=>page.locator('input[name="'+k+'"]')
 const boton=name=>page.getByRole('button',{name}).first()
 async function shot(k){
  await page.evaluate(async()=>{window.scrollTo(0,0);await Promise.all(Array.from(document.images,i=>{i.loading="eager";return i.decode().catch(()=>{})}))})

  process.stdout.write(k+"\n");await page.screenshot({path:join(out,k+'.png'),fullPage:[...auth.slice(0,4),'login','huella','deposito','retiro'].includes(new URL(page.url()).pathname.slice(1)),animations:'disabled',caret:'hide'})
 }
 async function pos(k,loc){
  await page.evaluate(()=>window.scrollTo(0,0))
  const box=await loc.boundingBox()
  if(!box)throw Error(k)
  coords[k]=Object.fromEntries(Object.entries(box).map(([key,v])=>[key,Math.round(v)]))
 }
 async function enviar(label,ruta){
  await boton(label).tap()
  await page.waitForFunction(r=>document.body.dataset.siguiente===r,ruta)
  await go(ruta)
 }
 await go('portada')
 await pos('crear',page.getByText('Crear cuenta gratis').first())
 await pos('entrar',page.getByText('Iniciar sesión').first())
 await shot('portada')
 await go('datos')
 await shot('datos')
 for(const [field,value] of [['fullName','Luna Ríos'],['nickname','LunaNeiva'],['phone','3000000000']]){
  await pos(field,campo(field))
  await campo(field).fill(value)
  await campo(field).blur()
  await shot(field)
 }
 const avatar=boton(/Copa Real/)
 await pos('avatar',avatar);await avatar.tap();await page.mouse.move(405,210);await shot('avatar')
 await pos('registro',boton('Reclamar mi lugar'))
 await enviar('Reclamar mi lugar','codigo')
 await shot('codigo')
 const celdas=page.locator('input[inputmode="numeric"]:visible')
 async function completar(key,ini){
  await pos(key,celdas.nth(ini))
  await celdas.nth(ini).focus()
  await page.keyboard.type('407921')
  await page.evaluate(()=>document.activeElement.blur())
  await shot(key)
 }
 await completar('sms',0)
 await pos('confirmar',boton('Confirmar código'))
 await enviar('Confirmar código','clave');await shot('clave')
 await completar('pin',0);await completar('repetir',6)
 await pos('guardar',boton('Guardar mi clave'))
 await page.addInitScript(()=>{window.PublicKeyCredential={isUserVerifyingPlatformAuthenticatorAvailable:async()=>true}})
 await go('huella');await shot('huella')
 await go('login');await shot('login')
 await campo('phone').fill('3000000000');await campo('phone').blur()
 await pos('celular',campo('phone'));await shot('telefono')
 await completar('acceso',1)
 await pos('claveLogin',celdas.nth(1));await pos('acceso',boton('Entrar a jugar'))
 await pos('recuperar',page.getByText('Recupérala aquí'));await shot('acceso')
 await go('verificar');await completar('nuevo',0)
 await pos('codigoLogin',boton(/Confirmar|Verificar/))
 for(const k of ['bienvenida','inicio','mesas','billetera','instalar']){
  await go(k)
  if(k==='instalar')await page.evaluate(()=>window.dispatchEvent(new Event('beforeinstallprompt')))
  if(k==='instalar')await pos('instalar',boton('Instalar app'))
  await shot(k)
 }
 writeFileSync(join(out,'cajas.json'),JSON.stringify(coords,null,2))
 await go('deposito')
 await page.locator('.select-all').evaluate(el=>el.textContent='••• ••• ••••')
 await shot('deposito')
 await page.locator('input').first().fill('50000')
 await shot('valor')
 const muestra=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=510;c.height=255;const ctx=c.getContext('2d')
   ctx.fillStyle='#faf8f1';ctx.fillRect(0,0,510,255);ctx.font='bold 38px sans-serif';ctx.fillStyle='#0a3628';ctx.textAlign='center'
   ctx.fillText('EJEMPLO',255,93);ctx.font='24px sans-serif';ctx.fillText('Comprobante simulado',255,155)
   return c.toDataURL().split(',')[1]})
 await page.locator('input[type=file]').setInputFiles({name:'ejemplo.png',mimeType:'image/png',buffer:Buffer.from(muestra,'base64')})
 await page.locator('img').first().waitFor()
 await shot('comprobante')
 await go('retiro')
 await page.locator('input').first().fill('20000')
 await page.locator('textarea').first().fill('Nequi ••• ••• ••••, a nombre de Luna Ríos')
 await shot('retiro')
 await page.setViewportSize({width:884,height:420})
 for(const k of ['espera','listos','pique','cuatro','bajada','guerra','cantar','revelar']){
  await go(k)
  await page.waitForTimeout(k==='revelar'?1460:['espera','listos'].includes(k)?155:2850)
  await shot(k)
  if(k==='espera'){
   await boton('Opciones de la mesa').tap()
   await shot('menu')
   const salir=page.getByRole('menuitem',{name:'Abandonar partida'})
   await salir.scrollIntoViewIfNeeded();await shot('menuFin');await salir.tap()
   await shot('salida')
  }
  if(k==='cuatro'){
   await boton(/^10k$/i).click();await shot('ficha')
   await boton(/^\+$/).click();await shot('subir')
  }
  if(k==='bajada'){
   const card=await page.locator('img[src*="04-copas"]').last().boundingBox()
   await page.mouse.click(card.x+card.width*.7,card.y+card.height*.55)
   await shot('botar')
  }
 }
}finally{await browser.close()}
