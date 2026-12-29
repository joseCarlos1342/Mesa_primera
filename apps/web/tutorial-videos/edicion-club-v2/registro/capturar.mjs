// Montar los componentes del commit de beta1-demo exclusivamente en memoria.
import {createRequire} from 'node:module'
import {readFileSync,readdirSync,existsSync,writeFileSync,mkdirSync,mkdtempSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {chromium} from '@playwright/test'
const web=resolve('../..'),tmp=mkdtempSync(join(tmpdir(),'mesa-registro-')),src=join(tmp,'apps/web/src'),out=resolve(process.argv[2]||'registro/capturas')
mkdirSync(out,{recursive:true});symlinkSync(join(web,'node_modules'),join(tmp,'node_modules'),'dir')
if(!existsSync(src)){
 const tar=execFileSync('git',['archive','e45053ab','apps/web/src','apps/web/public/avatars','apps/web/public/brand','apps/web/public/cards','apps/web/public/textures'],{cwd:resolve(web,'../..'),maxBuffer:205e6})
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
 entryPoints:[resolve('registro/app.jsx')],absWorkingDir:web,bundle:true,write:false,jsx:'automatic',outdir:'captura',alias:{'@':src},
 loader:{'.module.css':'local-css'},define:{'process.env.NODE_ENV':'"production"'},
 external:['/textures/*','/cards/*','/brand/*','/avatars/*'],
 plugins:[{name:'local',setup(build){
  build.onResolve({filter:/use-support-socket$|supabase\/client$|auth-actions$|turnstile-widget$|^(@\/app\/actions\/|next\/(image|link|navigation)$)/},args=>({path:args.path,namespace:'demo'}))
  build.onLoad({filter:/.*/,namespace:'demo'},({path})=>({loader:'jsx',resolveDir:web,contents:path==='next/image'?
   'export default function Imagen({fill,priority,unoptimized,...p}){return <img {...p} style={{...p.style,...(fill?{width:"100%",height:"100%"}:{})}}/>}':
   path==='next/link'?'export default "a"':`
   export const TurnstileWidget=()=> <div id="seguridad" style={{background:'#191e1c',border:'1px solid #6b705f',padding:'14px 18px',borderRadius:5,fontSize:16,color:'#e3e5da'}}>✓　Verificación de seguridad</div>
   const avanzar=ruta=>async()=>{document.body.dataset.siguiente=ruta;return null}
   export const registerPlayer=avanzar('codigo'), verifyOtp=avanzar('clave'),setPlayerPin=avanzar('inicio')
   export const resendOtp=async()=>({}),useRouter=()=>({}),getWalletData=async()=>({}),createSupportIssue=async()=>({})
   export const submitBetaVoice=async()=>({}), createClient=()=>({}),usePathname=()=>'/dashboard',useSupportSocket=()=>()=>{}
   export const uploadIssueTicketImage=noop,getIssueTicketAttachmentUrl=noop,listIssueTicketAttachments=noop,createSupportTicket=noop,appendSupportMessage=noop,closeSupportTicket=noop,listUserTickets=async()=>({data:[]}),getSupportTicket=noop,getSupportTicketHistory=noop,getSupportAttachmentUrl=noop,uploadSupportAttachment=noop,getPlayerIssueMessages=noop,closeIssueTicket=noop
   export const listPlayerIssueTickets=async()=>({data:[{id:'demo1',category:'other',display_reference:'DEMO-041',status:'investigating'}]}); async function noop(){return {}}
   `}))
 }}]
})
const bundle=ext=>build.outputFiles.find(x=>x.path.endsWith(ext)).text
const fonts=['alegreya','source-sans-3','geist-mono'].map((s,i)=>'@font-face{font-family:f'+i+';src:url(/'+s+'-normal.woff2);font-weight:100 900}').join('')
function html(panel){return `<!DOCTYPE html><html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}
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
input[name="phone"]:not(:placeholder-shown), input[autocomplete="one-time-code"],input[inputmode="numeric"]:not([name]){-webkit-text-security:disc!important}
input[name="phone"]::placeholder{color:transparent}
</style><body class="${panel?'player-layout':''}"><div id="app"></div><script src="/local.js"></script></body></html>`}
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']})
try{
 const page=await browser.newPage({viewport:{width:412,height:820},isMobile:true,hasTouch:true,deviceScaleFactor:2,locale:'es-CO',reducedMotion:'reduce',serviceWorkers:'block'})
 page.setDefaultTimeout(4500)
 page.on('pageerror',err=>process.stderr.write(String(err)+'\n'))
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.slice(1)
  if(url.origin!=='http://127.0.0.1:39172'||req.method()!=='GET')return route.abort()
  if(req.isNavigationRequest())return route.fulfill({body:html(['inicio','soporte','historial'].includes(path)),contentType:'text/html'})
  if(path==='local.js')return route.fulfill({body:bundle('.js'),contentType:'text/javascript'})
  if(!/^(avatars\/|brand\/|cards\/|textures\/|[a-z0-9-]+\.woff2$)/.test(path))return route.abort()
  const file=join(src,path.endsWith('woff2')?'app/fonts':'../public',path)
  return existsSync(file)?route.fulfill({path:file}):route.abort()
 })
 const coords={}
 async function go(ruta){
  await page.goto('http://127.0.0.1:39172/'+ruta)
  if(ruta!=='soporte')await page.locator('#app > *').first().waitFor({state:'attached'})
  await page.evaluate(()=>document.fonts.ready)
  await page.waitForTimeout(230)
 }
 const campo=k=>page.locator('input[name="'+k+'"]')
 const boton=name=>page.getByRole('button',{name}).first()
 async function shot(k){
  await page.evaluate(async()=>{window.scrollTo(0,0);await Promise.all(Array.from(document.images,i=>i.decode().catch(()=>{})))})
  await page.waitForTimeout(60)
  await page.screenshot({path:join(out,k+'.png'),fullPage:true,animations:'disabled',caret:'hide'})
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
 await go('datos')
 await shot('datos')
 for(const [field,value] of [['fullName','Luna Ríos'],['nickname','LunaNeiva'],['phone','3000000000']]){
  await pos(field,campo(field))
  for(let i=1;i<value.length;i++){
   await campo(field).fill(value.slice(0,i))
   await campo(field).screenshot({path:join(out,field+i+'.png'),caret:'hide',animations:'disabled'})
  }
  await campo(field).fill(value)
  await campo(field).blur()
  await shot(field)
 }
 const avatar=boton(/Copa Real/)
 await pos('avatar',avatar);await avatar.tap();await page.mouse.move(405,210);await page.waitForTimeout(240);await shot('avatar')
 const foto=page.getByLabel('Usar mi foto',{exact:true})
 await pos('foto',foto.locator('..'))
 if(await campo('inviteCode').count()) throw Error('La inscripción debe estar abierta')
 await foto.setInputFiles(resolve('assets/luna.png'))
 await page.getByText('Cambiar mi foto',{exact:true}).waitFor()
 await pos('previa',page.getByText('Cambiar mi foto',{exact:true}).locator('..'))
 await shot('foto')
 for(const field of ['adult','terms']){
  await pos(field,campo(field));await campo(field).check()
  await shot(field)
 }
 await pos('validado',page.locator('#seguridad'))
 await pos('registro',boton('Reclamar mi lugar'))
 await enviar('Reclamar mi lugar','codigo')
 await shot('codigo')
 const celdas=page.locator('input[inputmode="numeric"]')
 async function completar(key,ini){
  await pos(key,celdas.nth(ini))
  await pos(key+'Fin',celdas.nth(ini+5))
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
 await enviar('Guardar mi clave','inicio');await shot('inicio')
 await pos('guia',boton(/Conoce Mesa Primera/))
 await pos('historial',page.getByRole('link',{name:'Ver todo'}))
 writeFileSync(join(out,'cajas.json'),JSON.stringify(coords,null,2))
 await page.getByText('Bienvenida a Beta 1',{exact:true}).first().click()
 await page.getByRole('dialog').first().waitFor()
 await page.waitForTimeout(350);await shot('recibo')
 await go('inicio')
 await boton(/Conoce Mesa Primera/).tap()
 await page.getByRole('dialog').waitFor()
 await page.waitForTimeout(350);await shot('practicar')
 await boton(/^Siguiente/).click();await page.waitForTimeout(300);await shot('practica-mano')
 await boton(/20.000/).tap()
 await page.waitForTimeout(340);await shot('acierto')
 await go('historial');await shot('historial')
 await page.getByText('Bienvenida a Beta 1',{exact:true}).first().click()
 await page.getByRole('dialog').first().waitFor()
 await page.waitForTimeout(350);await shot('movimiento')
 await go('soporte')
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('open-support-chat',{detail:'list'})));await page.getByRole('dialog').waitFor();await page.waitForTimeout(320)
 await pos('reclamos',boton(/Mis reclamos/))
 await shot('soporte')
 await boton(/Mis reclamos/).tap()
 await page.getByText(/DEMO-041/).first().waitFor()
 await page.waitForTimeout(350);await shot('mis-reclamos')
 writeFileSync(join(out,'cajas.json'),JSON.stringify(coords,null,2))
 process.stdout.write(JSON.stringify(coords))
}finally{await browser.close()}
