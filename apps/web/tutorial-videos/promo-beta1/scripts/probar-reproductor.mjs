import { chromium } from '@playwright/test'
import {strict as assert} from 'node:assert'
import {existsSync} from 'node:fs'

const bucle=process.argv.includes('--bucle')
const browser=await chromium.launch({...(existsSync('/usr/bin/chromium')?{executablePath:'/usr/bin/chromium'}:{}),args:['--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling']})
try{
  const page=await browser.newPage({viewport:{width:1366,height:768}})
  const errores=[]
  page.on('pageerror',e=>errores.push(e.message))
  await page.goto(new URL('../entrega/Revisar.html',import.meta.url).href)
  const video=page.locator('video')
  await page.waitForFunction(()=>document.querySelector('video').readyState>=1||document.querySelector('video').error)
  assert.equal(await video.evaluate(v=>v.error?.message),undefined)
  assert.equal(await video.evaluate(v=>v.duration),120)
  if(bucle){
    await video.evaluate(async v=>{
      v.muted=true
      v.playbackRate=2
      let previo=0
      v.dataset.ciclos='0'
      v.addEventListener('timeupdate',()=>{
        if(previo>118&&v.currentTime<2)v.dataset.ciclos=String(Number(v.dataset.ciclos)+1)
        previo=v.currentTime
      })
      await v.play()
    })
    await page.waitForFunction(()=>Number(document.querySelector('video').dataset.ciclos)>=3,undefined,{timeout:245000})
    process.stdout.write('Tres vueltas locales completas a velocidad doble.\n')
  }else{
    await video.evaluate(v=>{v.muted=true})
    await page.getByRole('button',{name:/Ejemplo de reporte/}).click()
    await page.waitForFunction(()=>document.querySelector('video').currentTime>=93)
    await video.evaluate(v=>v.pause())
    for(const [selector,width,suffix] of [['#mov',1080,'-ensayo.mp4'],['#voz',1080,'9x16.mp4'],['#tv',1920,'16x9.mp4']]){
      await page.locator(selector).click()
      await page.waitForFunction(([w,end])=>{
        const v=document.querySelector('video')
        return v.videoWidth===w&&v.readyState>=2&&v.src.endsWith(end)&&Math.abs(v.currentTime-93)<1
      },[width,suffix],{timeout:8000})
    }
    await page.getByLabel('Repetir en bucle').uncheck()
    assert.ok(!await video.evaluate(v=>v.loop))
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:850})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    process.stdout.write('Capítulos, cambios de formato y audio, bucle y encuadre correctos.\n')
  }
  assert.deepEqual(errores,[])
}finally{await browser.close()}
