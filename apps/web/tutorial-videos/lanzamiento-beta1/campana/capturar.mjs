// Montar los componentes del commit de beta1-demo exclusivamente en memoria.
import {createRequire} from 'node:module'
import {readFileSync,readdirSync,existsSync,writeFileSync,mkdirSync,mkdtempSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {chromium} from '@playwright/test'
const web=resolve('../..'),tmp=mkdtempSync(join(tmpdir(),'mesa-campana-')),src=join(tmp,'apps/web/src'),out=resolve(process.argv[2]||'campana/capturas')
mkdirSync(out,{recursive:true});symlinkSync(join(web,'node_modules'),join(tmp,'node_modules'),'dir')
if(!existsSync(src)){
 const tar=execFileSync('git',['archive','daf4afce','apps/web/src','apps/web/public'],{cwd:resolve(web,'../..'),maxBuffer:35e6})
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
 entryPoints:[resolve('campana/app.jsx')],absWorkingDir:web,bundle:true,write:false,jsx:'automatic',outdir:'captura',alias:{'@':src},
 loader:{'.module.css':'local-css'},define:{'process.env.NODE_ENV':'"production"'},
 external:['/textures/*','/cards/*','/brand/*','/avatars/*'],
 plugins:[{name:'local',setup(build){
  build.onResolve({filter:/auth-actions$|turnstile-widget$|^(@\/app\/actions\/|next\/(image|link|navigation)$)/},args=>({path:args.path,namespace:'demo'}))
  build.onLoad({filter:/.*/,namespace:'demo'},({path})=>({loader:'jsx',resolveDir:web,contents:path==='next/image'?
   'export default function Imagen({fill,priority,unoptimized,...p}){return <img {...p} style={{...p.style,...(fill?{width:"100%",height:"100%"}:{})}}/>}':
   path==='next/link'?'export default "a"':`
   export const useRouter=()=>({}),usePathname=()=>location.pathname==='/inicio'?'/dashboard':'/lobby'
   export const getWalletData=async()=>({}),createSupportIssue=async()=>({}),submitBetaVoice=async()=>({data:{ticket_id:'DEMO-041'}})
   export const claimBetaRecharge=async()=>({receipt:{id:'DEMO-002',balanceAfter:3200000000}})
   export const getBetaTransferStatus=async()=>({used:false})
   export const lookupBetaRecipient=async()=>({}),sendBetaTransfer=async()=>{throw Error('Sin envíos en esta demostración')}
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
.player-layout #app{min-height:100dvh;padding:23px 16px 115px;background:radial-gradient(ellipse at top,#15392c,transparent 72%)}
body.mesa #app{position:relative;height:100dvh;overflow:hidden;padding:0}
</style><body class="${panel?'player-layout':'player-layout mesa'}"><div id="app"></div><script src="/local.js"></script></body></html>`}
const {createServer}=await import('node:http')
const server=createServer((req,res)=>{
 if(req.url!=='/beta-recorder.mjs')return res.writeHead(404).end()
 res.writeHead(200,{'Content-Type':'text/javascript'}).end(readFileSync(join(web,'public/beta-recorder.mjs')))
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const origin='http://127.0.0.1:'+server.address().port
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
try{
 const page=await browser.newPage({viewport:{width:412,height:716},isMobile:true,hasTouch:true,deviceScaleFactor:2,locale:'es-CO',reducedMotion:'reduce',serviceWorkers:'block'})
 page.setDefaultTimeout(4500)
 page.on('pageerror',err=>process.stderr.write(String(err)+'\n'))
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.slice(1)
  if(url.origin!==origin||req.method()!=='GET')return route.abort()
  if(path==='beta-recorder.mjs')return route.continue()
  if(req.isNavigationRequest())return route.fulfill({body:html(['mesas','inicio'].includes(path)),contentType:'text/html'})
  if(path==='local.js')return route.fulfill({body:bundle('.js'),contentType:'text/javascript'})
  if(!/^(avatars\/|brand\/|cards\/|textures\/|[a-z0-9-]+\.woff2$)/.test(path))return route.abort()
  const file=join(src,path.endsWith('woff2')?'app/fonts':'../public',path)
  return existsSync(file)?route.fulfill({path:file}):route.abort()
 })
 const coords={}
 async function ir(nombre){
  await page.goto(origin+'/'+nombre)
  await page.locator('#app > *').first().waitFor({state:'attached'})
  await page.evaluate(()=>document.fonts.ready)
 }
 async function foto(nombre,objetivos={}){
  await page.evaluate(()=>Promise.all(Array.from(document.images,i=>i.decode().catch(()=>{}))))
  await page.waitForTimeout(310)
  coords[nombre]={}
  for(const [id,el] of Object.entries(objetivos)){
   const caja=await el.boundingBox()
   if(!caja)throw Error('Falta '+id)
   coords[nombre][id]=[caja.x,caja.y,caja.width,caja.height].map(Math.round)
  }
  await page.screenshot({path:join(out,nombre+'.png'),animations:'disabled'})
 }
 const por=(role,name)=>page.getByRole(role,{name,exact:true}).first()
 const boton=n=>por('button',n),enlace=n=>por('link',n)
 const texto=n=>page.getByText(n,{exact:true}).first()
 const tap=n=>page.getByRole('button',{name:n}).first().click()
 const info=async n=>process.stdout.write(n+' '+(await page.locator('body').innerText()).slice(-207).replaceAll('\n',' ')+'\n')
 if(!process.argv.includes('--apoyo')){
 for(const k of ['inicio','mesas','espera','listos','pique','cuatro','bajada','guerra','cantar','revelar']){
  if(k==='espera')await page.setViewportSize({width:884,height:420})
  await ir(k)
  await page.waitForTimeout(k==='revelar'?1460:['inicio','mesas','espera','listos'] .includes(k)?150:2850)
  await foto(k);await info(k)
  if(k==='cuatro'){
   await tap(/^10k$/i);await foto('ficha');await tap(/^\+$/);await foto('subir');await info('subir')
  }
  if(k==='bajada'){
   const cards=await page.evaluate(()=>[...document.querySelectorAll('img')].filter(i=>i.src.includes('04-copas')).map(i=>i.getBoundingClientRect().toJSON()))
   process.stdout.write(JSON.stringify(cards))
   if(cards.length){const c=cards.at(-1);await page.mouse.click(c.x+c.width*.7,c.y+c.height*.55)}
   await foto('botar');await info('botar')
  }
 }
 }
 await page.setViewportSize({width:884,height:420})
 await ir('espera');await tap(/Contar un problema/);await foto('problema');await info('problema')
 await page.locator('textarea').fill('No se abrió el historial.');await foto('escribir')
 await page.setViewportSize({width:412,height:716});await ir('inicio')
 await tap(/Contar un problema/);await foto('ayuda');await info('ayuda')
 await tap(/Grabar audio/)
 for(const i of [0,1,2,3,4]){
  await page.getByRole('timer').filter({hasText:'00:0'+i+' /'}).waitFor()
  await foto('nota'+i)
 }
 await tap(/Detener/);await foto('escuchar');await tap(/Enviar audio/);await foto('enviado');await info('enviado')
}finally{server.close();await browser.close()}
