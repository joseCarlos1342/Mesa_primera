// Lanzar desde lanzamiento-beta1. El audio final se copia sin recomprimir.
import {chromium} from '@playwright/test'
import {writeFileSync,readFileSync,existsSync,mkdirSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
const [modo,...op]=process.argv.slice(2)
const tmp='revision/largo'
mkdirSync(tmp,{recursive:true})
const read=f=>readFileSync(f,'utf8')
const tiempo=t=>t.split(/[:,]/).map(Number).reduce((v,n,i)=>v*(i===3?1000:60)+n,0)/1000
const dialogos=read('entrega/Lanzamiento-Beta-1.srt').trim().split(/\n\n/).map(b=>{
 const [,r,...lineas]=b.split('\n')
 return [...r.split(' --> ').map(tiempo),...lineas.join(' ').split(' — ')]
})
if(dialogos.length!==91)throw Error('Revise el subtitulado original')
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--allow-file-access-from-files','--disable-dev-shm-usage']})
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080}})
 await page.goto(pathToFileURL('index.html').href)
 await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images,i=>i.decode()))})
 const codigo=read('campana/lienzo.js')
  .replace(' await Promise.all(Object.entries(archivos)',` grupo('b','abonos','mesa menu salida')
 grupo('a','amigos','apodo apodo3 apodo5 chat pregunta')
 for(const campo of ['fullName','nickname','phone'])for(let i=1;i<=8;i++)grupo('r','registro',campo+i)
 await Promise.all(Object.entries(archivos)`)
  .replace(' window.dibujar=',()=>read('campana/redes.js')+'\n'+read('campana/cuatro.js')+'\n window.dibujar=')
  .replace('if(vertical)redes(t)','if(vertical)completo(t)')
  .replace('if(tipo===\'Vertical\')oferta(3)','if(vertical)oferta(3)')
 await page.addScriptTag({content:codigo})
 await page.evaluate(async c=>await window.montar('Largo',{Largo:c}),dialogos)
 const toma=async(t,m)=>Buffer.from(await page.evaluate(([t,m])=>window.dibujar(t,m),[t,m]),'base64')
 if(modo==='video'){
  const [inicio,fin]=op.map(Number)
  const dst=tmp+'/'+inicio+'.mp4'
  if(existsSync(dst))throw Error('Ya existe '+dst)
  const ff=spawn('../node_modules/ffmpeg-static/ffmpeg',['-v','error','-n','-f','image2pipe','-framerate','30','-vcodec','mjpeg','-threads','2','-i','pipe:0','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-preset','veryfast','-crf','18','-maxrate','2960k','-bufsize','5800k','-threads','3','-g','60','-profile:v','high','-level','4.1',dst],{stdio:['pipe','ignore','inherit']})
  const exit=once(ff,'close')
  for(let i=inicio*30;i<fin*30;i++){
   if(!ff.stdin.write(await toma(i/30)))await once(ff.stdin,'drain')
   if(i%300===0)process.stderr.write(i/30+'s\n')
  }
  ff.stdin.end()
  if((await exit)[0])throw Error('Codificación interrumpida')
 }else if(modo==='portada')writeFileSync('entrega/Portada-Largo.jpg',await toma(2,'portada'),{flag:'wx'})
 else for(const time of op)writeFileSync('revision/campana/Largo'+time+'.jpg',await toma(+time))
}finally{await browser.close()}
