// Montar los componentes del commit de beta1-demo exclusivamente en memoria.
import {createRequire} from 'node:module'
import {readFileSync,readdirSync,existsSync,writeFileSync,mkdirSync,mkdtempSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {chromium} from '@playwright/test'
const web=resolve('../..'),tmp=mkdtempSync(join(tmpdir(),'mesa-amigos-')),src=join(tmp,'apps/web/src'),out=resolve(process.argv[2]||'amigos/capturas')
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
 entryPoints:[resolve('amigos/app.jsx')],absWorkingDir:web,bundle:true,write:false,jsx:'automatic',outdir:'captura',alias:{'@':src},
 loader:{'.module.css':'local-css'},define:{'process.env.NODE_ENV':'"production"'},
 external:['/textures/*','/cards/*','/brand/*','/avatars/*'],
 plugins:[{name:'local',setup(build){
  build.onResolve({filter:/usePresence$|supabase\/client$|^(@\/app\/actions\/|next\/(image|link|navigation)$)/},args=>({path:args.path,namespace:'demo'}))
  build.onLoad({filter:/.*/,namespace:'demo'},({path})=>({loader:'jsx',resolveDir:web,contents:path==='next/image'?
   'export default function Imagen({fill,priority,unoptimized,...p}){return <img {...p} style={{...p.style,...(fill?{width:"100%",height:"100%"}:{})}}/>}':
   path==='next/link'?'export default "a"':`
   ${readFileSync('amigos/dobles.js','utf8')}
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
body:not(.player-layout) #app{position:relative;height:100dvh;overflow:hidden}
</style><body class="${panel?'player-layout':''}"><div id="app"></div><script src="/local.js"></script></body></html>`}
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']})
try{
 const page=await browser.newPage({viewport:{width:412,height:716},isMobile:true,hasTouch:true,deviceScaleFactor:2,timezoneId:'America/Bogota',locale:'es-CO',reducedMotion:'reduce',serviceWorkers:'block'})
 page.setDefaultTimeout(4500)
 page.on('pageerror',err=>process.stderr.write(String(err)+'\n'))
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.slice(1)
  if(url.origin!=='http://127.0.0.1:39172'||req.method()!=='GET')return route.abort()
  if(req.isNavigationRequest())return route.fulfill({body:html(path!=='mesa'),contentType:'text/html'})
  if(path==='local.js')return route.fulfill({body:bundle('.js'),contentType:'text/javascript'})
  if(!/^(avatars\/|brand\/|cards\/|textures\/|[a-z0-9-]+\.woff2$)/.test(path))return route.abort()
  const file=join(src,path.endsWith('woff2')?'app/fonts':'../public',path)
  return existsSync(file)?route.fulfill({path:file}):route.abort()
 })
 const coords={}
 async function ir(nombre){
  await page.goto('http://127.0.0.1:39172/'+nombre)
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
 await ir('luna')
 await foto('amigos',{agregar:boton('Agregar amigo')})
 await boton('Agregar amigo').tap()
 const q=page.getByPlaceholder('Apodo del jugador')
 await foto('apodo',{q,lupa:boton('Buscar')})
 for(const n of [3,5,8]){
   await q.fill('TonoAses'.slice(0,n));await foto('apodo'+n)
 }
 await boton('Buscar').tap()
 const agregar=boton('Enviar solicitud a TonoAses')
 await foto('resultado',{agregar})
 await agregar.tap()
 await foto('enviada',{fin:texto('Enviada')})
 await ir('tono')
 const solicitudes=page.getByRole('tab',{name:/Solicitudes/})
 await foto('avisado',{solicitudes})
 await solicitudes.tap()
 await foto('aceptar',{aceptar:boton('Aceptar')})
 await boton('Aceptar').tap()
 await foto('aceptada',{fin:texto('Solicitud aceptada')})
 await ir('amigos')
 const invitar=boton('Invitar'),mensaje=boton('Mensaje')
 await foto('lista',{invitar,mensaje})
 await invitar.tap()
 await foto('invitado',{fin:texto('Invitación enviada')})
 await ir('amigos')
 await mensaje.tap()
 const caja=page.locator('#direct-message')
 await foto('chat',{caja})
 await caja.fill('¿En Los Ases?')
 await foto('texto',{enviar:boton('Enviar mensaje')})
 await boton('Enviar mensaje').tap()
 await foto('pregunta',{globo:texto('¿En Los Ases?')})
 await page.evaluate(()=>window.responder())
 await foto('respuesta',{globo:texto('¡De una, Luna!')})
 writeFileSync(join(out,'cajas.json'),JSON.stringify(coords,null,2))
 process.stdout.write(JSON.stringify(coords))
}finally{await browser.close()}
