import {chromium} from '@playwright/test'
import {writeFileSync,readFileSync,existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
const [tipo,...op]=process.argv.slice(2)
const dur={Final:117,Vertical:114,Anuncio:30,Teaser:15}[tipo]
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--allow-file-access-from-files','--disable-dev-shm-usage']})
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080}})
 await page.goto(pathToFileURL('index.html').href)
 await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images,i=>i.decode()))})
 await page.addScriptTag({content:readFileSync('campana/lienzo.js','utf8').replace(' window.dibujar=',()=>readFileSync('campana/redes.js','utf8')+'\n window.dibujar=')})
 const guiones=JSON.parse(readFileSync('campana/subtitulos.json'))
 await page.evaluate(async({tipo,guiones})=>await window.montar(tipo,guiones),{tipo,guiones})
 const toma=async(t,modo)=>Buffer.from(await page.evaluate(([t,m])=>window.dibujar(t,m),[t,modo]),'base64')
 if(op.includes('--mp4')){
  const dst='entrega/'+tipo+'.mp4'
  if(existsSync(dst))throw Error('Ya existe '+dst)
  const fps=30
  const ff=spawn('../node_modules/ffmpeg-static/ffmpeg',['-v','error','-n','-f','image2pipe','-framerate',String(fps),'-vcodec','mjpeg','-i','pipe:0','-i','campana/'+tipo+'.wav','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,fps=30','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-preset','veryfast','-crf','18','-threads','4','-g','60','-profile:v','high','-level','4.1','-movflags','+faststart','-c:a','aac','-b:a','224k','-ar','48000','-t',String(dur),dst],{stdio:['pipe','ignore','inherit']})
  const exit=once(ff,'close')
  for(let i=0;i<dur*fps;i++){
   if(!ff.stdin.write(await toma(i/fps)))await once(ff.stdin,'drain')
   if(i%300===0)process.stderr.write(tipo+' '+i/fps+'s\n')
  }
  ff.stdin.end()
  if((await exit)[0])throw Error('Codificación interrumpida')
 }else if(op.includes('--portada'))writeFileSync('entrega/Portada-'+tipo+'.jpg',await toma(2,'portada'))
 else for(const time of op)writeFileSync('revision/campana/'+tipo+time+'.jpg',await toma(+time))
}finally{await browser.close()}
