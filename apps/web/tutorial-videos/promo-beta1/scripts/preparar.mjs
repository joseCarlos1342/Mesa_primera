import {mkdirSync,readFileSync,writeFileSync,copyFileSync,existsSync,symlinkSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {guion,nombre,vtt,escenas,reloj} from './guion.mjs'
import {secuencia} from './pantallas.mjs'
const require=createRequire(import.meta.url)
process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const read=file=>readFileSync(file,'utf8')
const url=process.argv.find(arg=>arg.startsWith('--url='))?.slice(6)
const permanente=url==='https://primerariveradalos4ases.com/jugar'
if(url&&!permanente){
  const u=new URL(url)
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!u.hostname.includes('.')||
    /^(www\.)?primerariveradalos4ases\.com$|^mesa-primera-web\.vercel\.app$/.test(u.hostname)) throw Error('Se necesita el enlace HTTPS público de la beta sin credenciales ni consultas.')
}
for(const dir of ['vertical','captions','revision','assets','entrega','voces'])mkdirSync(dir,{recursive:true})
if(!existsSync('vertical/assets'))symlinkSync('../assets','vertical/assets','dir')
copyFileSync('hyperframes.json','vertical/hyperframes.json')
const copiar=(base,archivos)=>archivos.forEach(f=>copyFileSync(base+'/'+f,'assets/'+f))
copiar('../../src/app/fonts',['alegreya-normal.woff2','alegreya-italic.woff2','source-sans-3-normal.woff2','geist-mono-normal.woff2'])
copiar('../../public/cards',['oros','copas','espadas','bastos'].map(s=>'01-'+s+'.webp'))
copiar('../../public/textures',['noise.png'])
copiar('../../node_modules/gsap/dist',['gsap.min.js'])
copyFileSync('../../public/brand/logo-transparent.svg','assets/logo.svg')
execFileSync(require('ffmpeg-static'),['-loglevel','error','-y','-ss','0.1','-i','../../public/tutorials/register-1.mp4','-frames:v','1','-vf','scale=800:-2','assets/registro.png'])
// Para revisión, un QR de texto con las condiciones, nunca una URL inventada.
const resumen='Beta 1 · Los 4 Ases · +18\n16 millones de fichas de prueba sin valor en dinero. Hasta 100.000 por mano. Pida el enlace al club.'
execFileSync('python3',['-c',`import qrcode,sys
qr=qrcode.QRCode(box_size=32,border=5,error_correction=qrcode.constants.ERROR_CORRECT_M)
qr.add_data(sys.argv[1])
qr.make_image().save("assets/qr.png")`,url||resumen])
if(url)writeFileSync('assets/enlace.txt',url)
copyFileSync('assets/qr.png','entrega/'+(url?'qr-beta1':'qr-informativo')+'.png')
const lateral=`<aside ${permanente?'class="permanente"':''}><div class="rail"><img class="logo" src="assets/logo.svg" alt=""><p class="place">Primera Riverada</p>
<div class="club">Los 4 Ases</div><div class="kicker">NEIVA · HUILA</div>
<img class="qr" src="assets/qr.png" alt="Código QR">
<div class="scan">${permanente?'Escanee con su celular':url?'Escanee y juegue':'Escanee para ver<br>los límites'}</div>
<small>${permanente?'Acceso a la beta':url?'Cree su cuenta gratis':'Pida el enlace en el club'}</small>
<div class="rule"></div><div class="price">BETA 1 · GRATIS</div></div></aside>`
const toques=JSON.parse(read('assets/toques.json'))
let listado='# Guion de producción · Primera Riverada Los 4 Ases\n\nToño invita. Luna juega y manda la nota. Las dos voces son adultas, con acento colombiano natural. Las cifras de los subtítulos se pronuncian completas.\n\n'
const voz=[]
for(const v of [false,true]){
  const id=nombre(v), w=v?1080:1920,h=v?1920:1080
  // La invitación permanente usa la misma frase de cierre que las redes.
  const frases=guion(v||permanente,url)
  const tomas=secuencia(v,toques)
  const attr=(start,end,n)=>`data-start="${start}" data-duration="${(end-start).toFixed(3)}" data-track-index="${n}"`
  const contenido=tomas.map(({t,html,clase},i)=>
    `<section id="toma-${i}" class="clip ${clase}" ${attr(t,tomas[i+1]?.t??120,1)}><div class="play">${html}</div></section>`).join('\n')
  const subtitulos=frases.map(({start,end,voz,line,id})=>
    `<div class="clip" id="texto-${id}" ${attr(start,end,3)}><div class="cap ${voz===2?'luna':''}"><span class="person">${voz===1?'Toño':'Luna'}</span><span>${line}</span></div></div>`).join('\n')
  const ruta=v?'vertical/':''
  writeFileSync(ruta+'index.html',`<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Los 4 Ases · Beta 1</title><style>${read('scripts/arte.css')}</style>
<script src="assets/gsap.min.js"></script></head><body>
<div id="film" class="${v?'mov':'tv'}" data-composition-id="${id}" data-width="${w}" data-height="${h}" data-start="0" data-duration="120">
<div class="surface"><div class="rings"></div><div class="line"><i></i><i></i><i></i><i></i></div></div>
<div class="stage"><header>Primera Riverada <b>◆</b> Los 4 Ases</header>
${contenido}
${subtitulos}
<footer><b>+18</b> Beta 1 gratuita · Fichas sin valor en dinero</footer></div>${v?'':lateral}
<audio id="sonido" src="assets/${id}.wav" data-start="0" data-duration="120" data-track-index="5"></audio>
</div><script>${read('scripts/movimiento.js')}</script></body></html>`)
  writeFileSync('captions/'+id+'.es.vtt',vtt(frases))
  copyFileSync('captions/'+id+'.es.vtt','entrega/'+id+'.es.vtt')
  writeFileSync('assets/'+id+'.json',JSON.stringify(frases))
  for(const f of frases)if(!voz.some(x=>x.id===f.id))voz.push(f)
  if(!v)escenas.forEach(([s,t,descr],i)=>{
    listado+='## '+reloj(s).slice(3,8)+' · '+t+'\n\n'+descr+'\n\n'
    for(const f of frases.filter(x=>x.start>=s&&x.start<(escenas[i+1]?.[0]??120))){
      listado+='- '+f.id+' · **'+(f.voz===1?'Toño':'Luna')+'** — '+f.line+'\n'
      if(f.id.startsWith('35')&&f.id!=='35-redes') listado+='- 35-redes · **Toño** — Abra el enlace del club y cree su cuenta gratis.\n'
    }
    listado+='\n'
  })
}
writeFileSync('assets/locuciones.json',JSON.stringify(voz,null,2))
writeFileSync('STORYBOARD.md',listado.trimEnd()+'\n')
