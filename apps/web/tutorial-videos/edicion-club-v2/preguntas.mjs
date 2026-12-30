import {chromium} from '@playwright/test'
import {readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--allow-file-access-from-files']})
const read=f=>readFileSync(f,'utf8')
const [modo,...args]=process.argv.slice(2)
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080}})
 await page.goto(pathToFileURL('index.html').href)
 await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images,i=>i.decode()))})
 const source=read('campana/lienzo.js')
  .replace(' await Promise.all(Object.entries(archivos)',` grupo('q','registro','inicio practicar historial movimiento soporte acierto')
 archivos.qmano='registro/capturas/practica-mano.png';archivos.qreclamos='registro/capturas/mis-reclamos.png'
 await Promise.all(Object.entries(archivos)`)
  .replace(' window.dibujar=',()=>read('campana/preguntas.js')+'\n window.dibujar=')
  .replace('else horizontal(t)','else preguntas(t)')
 await page.addScriptTag({content:source})
 await page.evaluate(async d=>window.montar('Final',{Final:d}),JSON.parse(read('edicion/dudas.json')))
 const draw=async t=>Buffer.from(await page.evaluate(v=>window.dibujar(v),t),'base64')
 if(modo==='video'){
  const a=Number(args[0])
  const enc=spawn('../node_modules/ffmpeg-static/ffmpeg',['-v','error','-n','-f','image2pipe','-framerate','30','-vcodec','mjpeg','-threads','2','-i','pipe:0','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-threads','4','-crf','17','-preset','veryfast','-g','60','-profile:v','high','-level','4.1','edicion/q'+a+'.mp4'],{stdio:['pipe','ignore','inherit']})
  const exit=once(enc,'close')
  for(let n=a*30;n<(a+15)*30;n++) if(!enc.stdin.write(await draw(n/30)))await once(enc.stdin,'drain')
  enc.stdin.end();if((await exit)[0])throw Error('Error de codificación')
 }else for(const t of args)writeFileSync('revision/q'+t+'.jpg',await draw(Number(t)))
}finally{await browser.close()}
