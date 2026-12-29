import {chromium} from '@playwright/test'
import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
const final=process.argv.includes('--mp4')
const inicio=Number(process.env.INICIO||0), fin=Number(process.env.FIN||37)
if (![inicio,fin].every(Number.isInteger)||inicio<0||fin>37||inicio>=fin) throw Error('Intervalo de registro inválido')
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--allow-file-access-from-files']})
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080}})
 const errors=[]
 page.on('pageerror',e=>errors.push(String(e)))
 page.on('requestfailed',r=>errors.push(r.url()))
 await page.goto(pathToFileURL('registro/index.html').href)
 await page.evaluate(async()=>{await window.listo;await document.fonts.ready;await Promise.all(Array.from(document.images,i=>i.decode()))})
 const client=await page.context().newCDPSession(page)
 const fmt=s=>new Date(s*1000).toISOString().slice(11,23).replace('.',',')
 const cues=await page.evaluate(()=>window.dialogos)
 writeFileSync('entrega/Registro.srt',cues.map(([a,b,s,v],i)=>(i+1)+'\n'+fmt(a)+' --> '+fmt(b)+'\n'+s+' — '+v+'\n').join('\n'))
 async function snap(t){
  const issues=await page.evaluate(time=>{
   window.__timelines.registro.seek(time,false)
   return Array.from(document.querySelectorAll('#sub,#detalle h1,#consejo,#muestra')).filter(el=>{
    const r=el.getBoundingClientRect()
    return getComputedStyle(el).visibility==='visible'&&(r.left<0||r.right>1920||r.bottom>1080||el.scrollWidth>el.clientWidth+4&&el.clientWidth)
   }).map(el=>el.id||el.textContent)
  },t)
  if(errors.length||issues.length)throw Error(JSON.stringify({t,errors,issues}))
  const {data}=await client.send('Page.captureScreenshot',{format:'jpeg',quality:95,optimizeForSpeed:true})
  return Buffer.from(data,'base64')
 }
 if(!final){
  for(const t of [1.6,3.3,5.2,7.9,10.3,12.35,14.9,16.55,19.8,22.65,24.9,26.6,28.53,29.75,32.85,34.17,35.31,36.5])writeFileSync('revision/registro/f'+t+'.jpg',await snap(t))
 }else{
  const proc=spawn('../node_modules/ffmpeg-static/ffmpeg',['-hide_banner','-loglevel','error','-n','-framerate','30','-f','image2pipe','-vcodec','mjpeg','-i','pipe:0','-ss',String(inicio),'-i','registro/mezcla.wav','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-crf','17','-preset','veryfast','-threads','5','-g','60','-profile:v','high','-level','4.1','-movflags','+faststart','-c:a','aac','-b:a','224k','-ar','48000','-t',String(fin-inicio),process.argv[3]||'entrega/Registro-Navidad-Juan-Lina.mp4'],{stdio:['pipe','ignore','inherit']})
  const done=once(proc,'exit')
  for(let n=inicio*30;n<fin*30;n++){
   if(!proc.stdin.write(await snap(n/30)))await once(proc.stdin,'drain')
   if(n%150===0)process.stdout.write(n+'/1110\n')
  }
  proc.stdin.end()
  if((await done)[0])throw Error('Error al codificar')
 }
}finally{await browser.close()}
