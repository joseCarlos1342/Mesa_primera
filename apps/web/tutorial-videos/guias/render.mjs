import {chromium} from '@playwright/test'
import {readFileSync,writeFileSync,existsSync,mkdirSync,copyFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'
const titulos={register:'Crear su|cuenta',login:'Iniciar|sesión',install:'Instalar|la app',friends:'Invitar|amigos',wallet:'Cargar|saldo',withdraw:'Retirar|saldo','first-game':'Su primera|partida','game-menu':'Menú de|la mesa'}
const [modo,...nombres]=process.argv.slice(2)
if(!['web','drive','ver','pantallas'].includes(modo))throw Error('Seleccione web, drive, ver o pantallas')
const web=process.env.SALIDA_WEB||'../../public/noprecache/guias'
mkdirSync(web,{recursive:true})
mkdirSync("entrega",{recursive:true})
const leer=f=>JSON.parse(readFileSync(f))
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--allow-file-access-from-files','--disable-dev-shm-usage']})
try{
 for(const nombre of nombres){
  const page=await browser.newPage()
  page.on('pageerror',e=>process.stderr.write(e.message+'\n'))
  await page.goto(pathToFileURL('index.html').href)
  const escenas=leer('trabajo/'+nombre+'.json'),key=nombre.slice(0,-2)
  const indice=Object.keys(titulos).indexOf(key)+1,titulo=titulos[key]
  const partes=key==='first-game'?['first-game-1','first-game-2']:[nombre]
  const total=partes.reduce((n,k)=>n+leer('trabajo/'+k+'.json').at(-1).paso,0)
  const offset=nombre===partes[0]?0:total-escenas.at(-1).paso
  await page.evaluate(o=>window.preparar(o),{escenas,cajas:leer('trabajo/capturas/cajas.json'),indice,titulo,nombre,offset,total})
  const jpg=async(t,v)=>Buffer.from(await page.evaluate(([t,m])=>window.toma(t,m),[t,v]),'base64')
  if(modo==='pantallas'||modo==='web')writeFileSync(web+'/'+nombre+'.jpg',await jpg(.01,'pantalla'),{flag:'wx'})
  if(modo==='pantallas'){
   await page.close()
   continue
  }
  if(modo==='ver'){
   for(const [i,a] of escenas.entries())writeFileSync('trabajo/'+nombre+'_'+i+'.jpg',await jpg((a.inicio+a.fin)/2,'drive'))
  }else{
   const dst=modo==='web'?web+'/'+nombre+'.mp4':'entrega/'+nombre+'.mp4'
   if(existsSync(dst))throw Error('Destino existente '+dst)
   const fin=escenas.at(-1).fin
   const escala=modo!=='web'?'':(nombre==='first-game-2'||nombre==='game-menu-1'?'1326:630:':'618:1074:')
   const ff=spawn('../node_modules/ffmpeg-static/ffmpeg',['-v','error','-n','-f','image2pipe','-framerate','24','-vcodec','mjpeg','-threads','2','-i','pipe:0','-i','trabajo/'+nombre+'.wav','-vf','scale='+escala+'out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-preset',modo==='web'?'medium':'veryfast','-crf',modo==='web'?'23':'19','-threads','3','-g',modo==='web'?'96':'48','-movflags','+faststart','-c:a','aac','-b:a','128k','-ar','48000',dst],{stdio:['pipe','ignore','inherit']})
   const exit=once(ff,'close')
   let frame
   for(let i=0;i<Math.round(fin*24);i++){
    const t=i/24,a=escenas.findLast(e=>t>=e.inicio-1e-5),dt=t-a.inicio
    if(dt<.75||t>=a.fin-.4||(a.toque!==null&&Math.abs(dt-a.toque)<.36))frame=await jpg(t,modo)
    if(!ff.stdin.write(frame))await once(ff.stdin,'drain')
   }
   ff.stdin.end()
   if((await exit)[0])throw Error('FFmpeg')
   if(modo==='web'){
    copyFileSync('trabajo/'+nombre+'.vtt',web+'/'+nombre+'.vtt')
    if(offset===0)writeFileSync(web+'/'+key+'-poster.jpg',await jpg(escenas[1].inicio+.87,'portada'))
   }
   process.stdout.write(dst+' '+fin.toFixed(2)+'s\n')
  }
  await page.close()
 }
}finally{await browser.close()}
