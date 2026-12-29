// La pieza clásica conserva sus dos composiciones. Solo se reanima el registro.
import {chromium} from '@playwright/test'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--allow-file-access-from-files']})
const url=f=>pathToFileURL(resolve(f)).href
try{
 for(const vert of [false,true]){
 const id=vert?'movil':'club'
 const page=await browser.newPage({viewport:vert?{width:1080,height:1920}:{width:1920,height:1080}})
 await page.goto(url('../promo-beta1/'+(vert?'vertical/':'')+'index.html'))
 await page.evaluate(async ([data,avatar,foto,qr,v])=>{
  const one=s=>document.querySelector(s)
  one('#texto-04 .cap span:last-child').textContent='El Club Los Cuatro Ases de Neiva lo invita a probar la beta.'
  const linea=one('#texto-05 .cap span:last-child')
  linea.textContent='Elija su foto o un avatar y verifique su celular.'
  linea.parentElement.style.fontSize=v?'44px':'43px'
  one('#toma-1 .shot').src=data
  const scene=one('#toma-2'),d=scene.querySelector('.device'),img=d.querySelector('.shot')
  scene.querySelector('h2').innerHTML='Foto <em>o avatar</em>'
  scene.querySelector('.desc').textContent='Después, confirme el SMS y cree su clave.'
  const ratio=(v?712:520)/412
  d.style.setProperty('--y',(-995*ratio)+'px')
  img.src=avatar
  const fin=img.cloneNode()
  fin.src=foto;d.append(fin)
  const marco=document.createElement('div')
  Object.assign(marco.style,{position:'absolute',left:17*ratio+'px',top:68*ratio+'px',width:378*ratio+'px',height:70*ratio+'px',border:'4px solid #fbd17d',borderRadius:'15px',boxShadow:'0 0 16px #ffce6188'})
  d.append(marco)
  const tl=Object.values(window.__timelines)[0]
  tl.fromTo(fin,{opacity:0},{opacity:1,duration:.18},12.34)
  tl.to(marco,{height:96*ratio,duration:.18},12.34)
  if(!v){one('.qr').src=qr;one('.qr').style.width='354px';one('.qr').style.height='354px'}
  await Promise.all([document.fonts.ready,...Array.from(document.images,i=>i.decode())])
 },['datos','avatar','foto'].map(f=>url('registro/capturas/'+f+'.png')).concat(url('assets/qr.png'),vert))
 const cdp=await page.context().newCDPSession(page)
 const frame=async t=>{
  await page.evaluate(time=>{
   for(const el of document.querySelectorAll('.clip'))el.style.visibility=time>=+el.dataset.start&&time<+el.dataset.start+ +el.dataset.duration?'visible':'hidden'
   Object.values(window.__timelines)[0].seek(time,false)
  },t)
  return Buffer.from((await cdp.send('Page.captureScreenshot',{format:'jpeg',quality:96,optimizeForSpeed:true})).data,'base64')
 }
 if(process.argv.includes('--mp4')){
  const enc=spawn('../node_modules/ffmpeg-static/ffmpeg',['-v','error','-n','-f','image2pipe','-framerate','30','-vcodec','mjpeg','-threads','2','-i','pipe:0','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_trc','bt709','-color_primaries','bt709','-c:v','libx264','-preset','veryfast','-threads','3','-crf','17','-g','60','-profile:v','high','-level','4.1','edicion/'+id+'.mp4'],{stdio:['pipe','ignore','inherit']})
  const end=once(enc,'close')
  for(let n=180;n<480;n++)if(!enc.stdin.write(await frame(n/30)))await once(enc.stdin,'drain')
  enc.stdin.end();if((await end)[0])throw Error('Error de codificación')
 }else for(const t of [6.4,9,11.9,13.4,15])writeFileSync('revision/'+id+t+'.jpg',await frame(t))
 await page.close()
 }
}finally{await browser.close()}
