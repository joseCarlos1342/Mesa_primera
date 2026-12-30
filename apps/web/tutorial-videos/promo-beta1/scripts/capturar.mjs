// Captura aislada del jugador. Playwright resuelve todo en memoria, incluso el micrófono.
import {createServer} from 'node:http'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync} from 'node:fs'
import {resolve, join} from 'node:path'
const root=fileURLToPath(new URL('..',import.meta.url))
const web=resolve(root,'../..')
const require=createRequire(join(web,'package.json'))
const {chromium}=require('@playwright/test')
const store=resolve(web,'../../node_modules/.pnpm')
function local(name){
  const dir=readdirSync(store).find(x=>x.startsWith(name+'@'))
  return require(join(store,dir,'node_modules',name))
}
const out=join(root,'assets')
mkdirSync(out,{recursive:true})
const cssFile=join(web,'src/app/globals.css')
const css=(await local('postcss')([require('@tailwindcss/postcss')({base:join(web,'src'),optimize:true})])
  .process(readFileSync(cssFile,'utf8'),{from:cssFile})).css
const modules=await local('esbuild').build({
  entryPoints:[join(root,'scripts/escenas.jsx')], absWorkingDir:web, bundle:true, write:false,
  jsx:'automatic', outdir:'captura', alias:{'@':join(web,'src')}, loader:{'.module.css':'local-css'},
  define:{'process.env.NODE_ENV':'"production"'}, external:['/textures/*','/cards/*','/brand/*','/avatars/*'],
  plugins:[{name:'datos-de-prueba',setup(build){
    build.onResolve({filter:/^(@\/app\/actions\/|next\/(image|link|navigation)$)/},args=>({path:args.path,namespace:'dobles'}))
    build.onLoad({filter:/.*/, namespace:'dobles'},({path})=>({loader:'jsx',resolveDir:web,contents:path==='next/image'?
      'export default function Imagen({fill,priority,unoptimized,...p}){return <img {...p} style={{...p.style,...(fill?{width:"100%",height:"100%"}:{})}}/>}':
      path==='next/link'?'export default "a"':`
      export const inviteToPlay=async()=>({}),updateFriendNickname=async()=>({})
      export const useRouter=()=>({}), getWalletData=async()=>({}), createSupportIssue=async()=>({})
      export const submitBetaVoice=async({audio})=>audio.size>44?{data:{ticket_id:"DEMO-041"}}:{error:"Sin audio"}
      export const claimBetaRecharge=async()=>({receipt:{id:'DEMO-042',balanceAfter:3200000000}})
      export const getBetaTransferStatus=async()=>({used:false})
      export const lookupBetaRecipient=async(username)=>({user:{id:'2',username}})
      export const sendBetaTransfer=async()=>({success:true,senderBalanceAfter:1599000000})
    `}))
  }}]
})
const bundle=extension=>modules.outputFiles.find(x=>x.path.endsWith(extension)).text
const fonts=['alegreya','source-sans-3','geist-mono'].map((name,i)=>`@font-face{font-family:f${i};src:url('/${name}-normal.woff2');font-weight:100 900}`).join('')
const html=`<!doctype html><html lang="es"><meta charset="utf-8"><style>${css}
${readFileSync(join(web,'src/app/(player)/player.css'))}
${bundle('.css')}
${fonts}
:root{--font-brand:f0;--font-ui:f1;--font-data:f2}
body{background:#0a0a0a;color:#f3edd7} #app{height:100dvh;position:relative}
@media(orientation:portrait){#app{padding:23px 16px;background:radial-gradient(ellipse at top,#15392c,transparent 72%)}}
::-webkit-scrollbar{display:none}</style><body class="player-layout"><main id="app"></main><script src="/local.js"></script></body></html>`
const server=createServer((req,res)=>{
  if(req.url!=='/beta-recorder.mjs')return res.writeHead(404).end()
  res.writeHead(200, {'Content-Type':'text/javascript'}).end(readFileSync(join(web,'public/beta-recorder.mjs')))
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const origin='http://127.0.0.1:'+server.address().port
const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
try {
  const page=await browser.newPage({deviceScaleFactor:2,locale:'es-CO',timezoneId:'America/Bogota',reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>process.stderr.write(e.message+'\n'))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin)return route.abort()
    const path=url.pathname.slice(1)
    if(path==='beta-recorder.mjs')return route.continue()
    if(path==='local.js')return route.fulfill({body:bundle('.js'),contentType:'text/javascript'})
    if(route.request().isNavigationRequest())return route.fulfill({body:html,contentType:'text/html'})
    if(!/^(cards\/|avatars\/|brand\/|textures\/|beta-recorder\.mjs$|[a-z0-9-]+\.woff2$)/.test(path))return route.abort()
    const file=join(web,path.endsWith('woff2')?'src/app/fonts':'public',path)
    return existsSync(file)?route.fulfill({path:file}):route.abort()
  })
  const targets={}
  async function show(name,wide=false){
    await page.setViewportSize(wide?{width:884,height:420}:{width:400,height:790})
    await page.goto(origin+'/'+name)
    await page.locator('#app > *').first().waitFor({state:'attached'})
    await page.evaluate(()=>document.fonts.ready)
  }
  const tap=text=>page.getByRole('button',{name:text}).first().click()
  async function shot(name,target,delay=370){
    // Dejar terminar la transición de la hoja o el reparto antes de fotografiar.
    await page.waitForTimeout(delay)
    await page.evaluate(()=>Promise.all(Array.from(document.images,i=>i.decode().catch(()=>{}))))
    if(target){
      const box=await page.getByText(target,{exact:typeof target==='string'}).first().boundingBox()
      if(!box)throw Error(String(target))
      targets[name]=[box.x+box.width/2,box.y+box.height/2]
    }
    await page.screenshot({path:join(out,name+'.png')})
    process.stdout.write(name+' ')
  }
  await show('amigos')
  await shot('amigos')
  await show('inicio')
  await shot('inicio','Jugar ahora')
  await tap(/Conoce Mesa Primera/)
  await shot('guia')
  await show('billetera')
  await shot('billetera','Recargar fichas demo')
  await tap('Enviar fichas')
  await page.getByLabel('Alias exacto del jugador').fill('Mauro')
  await page.getByLabel('Cantidad de fichas').fill('10000')
  await shot('envio','Revisar envío')
  await tap('Revisar envío')
  await shot('revision','Confirmar envío')
  await show('recarga')
  await shot('recarga','Confirmar recarga')
  await tap('Confirmar recarga')
  await shot('recibo')
  await show('mesas')
  await shot('mesas','Entrar')
  for(const name of ['espera','pique','cuatro','bajada','guerra','revelar','limite','mesa']){
    await show(name,true)
    await shot(name,name==='espera'?'Estoy listo':name==='mesa'?'Contar un problema':null, name==='revelar'?1800:3500)
    if(name==='pique'){await tap('5k');await tap('+');await shot('voy')}
  }
  await tap('Contar un problema')
  await shot('marcar','Marcar para contar después')
  await tap('Marcar para contar después')
  await show('mesas')
  await shot('pendiente','Reporte pendiente')
  await tap(/Contar un problema/)
  await shot('grabar',/^Grabar audio/)
  await tap(/Grabar audio/)
  await page.getByRole('timer').filter({hasText:/Grabando/}).waitFor()
  for(let i=0;i<7;i++){
    if(i) await page.getByRole('timer').filter({hasText:'00:0'+i+' /'}).waitFor()
    await shot('nota'+i,'Detener',60)
  }
  await tap('Detener')
  await shot('escuchar','Enviar audio')
  await tap('Enviar audio')
  await page.getByText(/Reporte enviado/).waitFor()
  await shot('enviado')
  writeFileSync(join(out,'toques.json'),JSON.stringify(targets))
} finally {server.close();await browser.close()}
