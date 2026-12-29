// Copia para enviar por chat. Conserva el montaje vertical completo, a 720 × 1280.
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {statSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {strict as assert} from 'node:assert'
process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const require=createRequire(import.meta.url)
const ff=require('ffmpeg-static')
const probe=require('ffprobe-static').path
const video='revision/imagen-9x16.mp4'
const liviano='revision/ligera.mp4'
execFileSync(ff,['-loglevel','error','-y','-i',video,'-an','-vf','scale=720:1280:flags=lanczos',
  '-threads','4','-preset','veryfast','-c:v','libx264','-crf','24','-maxrate','895k','-bufsize','1400k',
  '-pix_fmt','yuv420p','-g','60',liviano])
for(const suf of ['','-ensayo']){
  const ruta='entrega/whatsapp'+suf+'.mp4'
  execFileSync(ff,['-loglevel','error','-y','-i',liviano,'-i','entrega/mesa-beta1-9x16'+suf+'.mp4',
    '-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','96k','-movflags','+faststart',ruta])
  const datos=JSON.parse(execFileSync(probe,['-v','error','-of','json','-show_streams','-show_format',ruta]))
  assert.equal(datos.streams[0].nb_frames,'3600')
  assert.equal(datos.streams[1].codec_name,'aac')
  assert.ok(Math.abs(Number(datos.format.duration)-120)<.05)
  const tam=statSync(ruta).size
  assert.ok(tam<16000000)
  process.stdout.write(ruta+' · '+(tam/1e6).toFixed(1)+' MB\n')
}
