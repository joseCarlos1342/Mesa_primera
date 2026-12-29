import {chromium} from '@playwright/test'
import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
const final=process.argv.includes('--mp4')
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--allow-file-access-from-files','--disable-dev-shm-usage']})
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080}})
 const errors=[]
 page.on('pageerror',e=>errors.push(String(e)))
 page.on('requestfailed',r=>errors.push(r.url()))
 await page.goto(pathToFileURL('abonos/index.html').href)
 await page.evaluate(async()=>{await window.listo;await document.fonts.ready;await Promise.all(Array.from(document.images,i=>i.decode()))})
 const client=await page.context().newCDPSession(page)
 const fmt=s=>new Date(s*1000).toISOString().slice(11,23).replace('.',',')
 const cues=await page.evaluate(()=>window.dialogos)
 writeFileSync('entrega/Abonos.srt',cues.map(([a,b,s,v],i)=>(i+1)+'\n'+fmt(a)+' --> '+fmt(b)+'\n'+s+' — '+v+'\n').join('\n'))
 async function snap(t){
  const issues=await page.evaluate(time=>{
   window.__timelines.abonos.seek(time,false)
   return Array.from(document.querySelectorAll('#sub,#detalle h1,#consejo,#muestra,#valor,#leyenda,#nota,#pasoMesa')).filter(el=>{
    const r=el.getBoundingClientRect()
    return getComputedStyle(el).visibility==='visible'&&(r.left<0||r.right>1920||r.bottom>1080||el.scrollWidth>el.clientWidth+4&&el.clientWidth)
   }).map(el=>el.id||el.textContent)
  },t)
  if(errors.length||issues.length)throw Error(JSON.stringify({t,errors,issues}))
  const {data}=await client.send('Page.captureScreenshot',{format:'jpeg',quality:95,optimizeForSpeed:true})
  return Buffer.from(data,'base64')
 }
 if(!final){
  for(const t of [0.3,1.75,4,6.5,9.55,12.7,13.84,15.21,16.65,18.56,20.71,22.97,24.55,26.59,28.45,30.53,32.48,35.74])writeFileSync('revision/abonos/f'+t+'.jpg',await snap(t))
 }else{
  const proc=spawn('../node_modules/ffmpeg-static/ffmpeg',['-hide_banner','-loglevel','error','-n','-framerate','30','-f','image2pipe','-vcodec','mjpeg','-i','pipe:0','-i','abonos/mezcla.wav','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-crf','17','-preset','veryfast','-threads','5','-g','60','-profile:v','high','-level','4.1','-movflags','+faststart','-c:a','aac','-b:a','224k','-ar','48000','-t','37',process.argv[3]||'entrega/Abonos-Navidad-Juan-Lina.mp4'],{stdio:['pipe','ignore','inherit']})
  const done=once(proc,'exit')
  for(let n=0;n<1110;n++){
   if(!proc.stdin.write(await snap(n/30)))await once(proc.stdin,'drain')
   if(n%150===0)process.stdout.write(n+'/1110\n')
  }
  proc.stdin.end()
  if((await done)[0])throw Error('Error al codificar')
 }
}finally{await browser.close()}
