import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {readFileSync,writeFileSync,copyFileSync,existsSync,statSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {nombre} from './guion.mjs'
import {strict as assert} from 'node:assert'

process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const require=createRequire(import.meta.url)
const ffmpeg=require('ffmpeg-static')
const ffprobe=require('ffprobe-static').path
const encode=(...args)=>execFileSync(ffmpeg,['-loglevel','error','-y',...args])
const probe=path=>JSON.parse(execFileSync(ffprobe,['-v','error','-of','json','-show_streams','-show_format',path]))
const ensayo=process.argv.includes('--ensayo')
const tv=JSON.parse(readFileSync('assets/mesa-beta1-16x9.json'))
const acceso=tv.some(x=>x.id==='35-tv'||x.id==='35-redes')
for(const v of [false,true]){
  const fmt=v?'9x16':'16x9'
  if(process.argv.includes(v?'--tv':'--redes'))continue
  const id=nombre(v)
  const raw='revision/base-'+fmt+'.mp4'
  const frases=JSON.parse(readFileSync('assets/'+id+'.json'))
  const video=probe(raw).streams.find(s=>s.codec_type==='video')
  assert.equal(video.width,v?1080:1920)
  assert.equal(video.height,v?1920:1080)
  assert.equal(video.r_frame_rate,'30/1')
  assert.equal(Number(video.nb_frames),3600)
  const path='entrega/'+id
  const imagen='revision/imagen-'+fmt+'.mp4'
  // Se puede cambiar la voz sin volver a generar los 3.600 fotogramas.
  if(!existsSync(imagen)||statSync(imagen).mtimeMs<statSync(raw).mtimeMs){
    encode('-i',raw,'-an','-c:v','libx264','-threads','4','-profile:v','high','-level:v','4.1',
      '-pix_fmt','yuv420p','-crf',v?'22':'20','-preset','veryfast','-g','60','-maxrate','8M','-bufsize','16M',imagen)
  }
  for(const sufijo of ensayo?['','-ensayo']:['']){
    const file=path+sufijo+'.mp4'
    encode('-i',imagen,'-i','assets/'+id+sufijo+'.wav','-map','0:v:0','-map','1:a:0','-c:v','copy',
      '-c:a','aac','-b:a','160k','-ar','48000','-ac','2','-af','loudnorm=I=-16:LRA=9:TP=-1.5',
      '-metadata','title=Los 4 Ases · Beta 1'+(sufijo?' · Voces de ensayo':''),'-movflags','+faststart',file)
    const datos=probe(file)
    const picture=datos.streams.find(s=>s.codec_type==='video')
    const audio=datos.streams.find(s=>s.codec_type==='audio')
    assert.equal(picture.codec_name,'h264')
    assert.equal(picture.pix_fmt,'yuv420p')
    assert.equal(picture.nb_frames,'3600')
    assert.equal(audio.codec_name,'aac')
    assert.equal(audio.channels,2)
    assert.equal(audio.sample_rate,'48000')
    assert.ok(Math.abs(Number(datos.format.duration)-120)<.05)
    process.stdout.write(file+' · '+picture.width+'×'+picture.height+' · '+datos.format.duration+' s · '+(Number(datos.format.size)/1e6).toFixed(1)+' MB\n')
  }
  encode('-ss','2.25','-i',path+'.mp4','-frames:v','1','-q:v','2',path+'-poster.jpg')
  const vtt=readFileSync(path+'.es.vtt','utf8')
  assert.equal(vtt.match(/ --> /g).length,frases.length)
  assert.equal(frases.length,37)
  for(const [i,f] of frases.entries()){
    assert.ok(f.start>=(frases[i-1]?.end??0)&&f.end>f.start&&f.end<=120&&vtt.includes(f.line))
  }
  if(!v)execFileSync('python3',['scripts/verificar_qr.py',path+'.mp4'],{stdio:'inherit'})
}
copyFileSync('STORYBOARD.md','entrega/Guion.md')
const publicacion=readFileSync('PUBLICACION.md','utf8')
const enlace=acceso?readFileSync('assets/enlace.txt','utf8'):''
const textos=enlace?publicacion.replaceAll('[ENLACE OFICIAL DE LA BETA]',enlace):publicacion
writeFileSync('entrega/Publicacion.md',textos)
let reproductor=readFileSync('scripts/reproductor.html','utf8')
if(acceso)reproductor=reproductor.replace('El QR muestra las condiciones de la demo. Todavía falta el enlace de registro.','Compruebe el acceso al escanear el QR desde el televisor.')
if(!ensayo)reproductor=reproductor.replace('vertical=false,ensayo=true','vertical=false,ensayo=false').replace('id="voz"','hidden id="voz"').replace('Las voces son sintéticas y provisionales. ','')
writeFileSync('entrega/Revisar.html',reproductor)
