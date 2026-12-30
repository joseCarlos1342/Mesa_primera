import {chromium} from '@playwright/test'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {nombre} from './guion.mjs'
import {readFileSync} from 'node:fs'

process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const browser=await chromium.launch({args:['--allow-file-access-from-files']})
const errores=[]
try{
  for(const vertical of [false,true]){
    const id=nombre(vertical)
    const page=await browser.newPage({viewport:vertical?{width:1080,height:1920}:{width:1920,height:1080}})
    page.on('pageerror',err=>errores.push(err.message))
    await page.goto(pathToFileURL(resolve(vertical?'vertical':'','index.html')).href)
    await page.evaluate(()=>Promise.all([document.fonts.ready,...Array.from(document.images,i=>i.decode())]))
    const frases=JSON.parse(readFileSync('assets/'+id+'.json'))
    const frames=await page.evaluate(()=>Array.from(document.querySelectorAll('section.clip'),el=>+el.dataset.start+Math.min(0.8,+el.dataset.duration*.75)))
    for(const f of frases)if(!frames.some(x=>x>=f.start&&x<f.end))frames.push((f.start+f.end)/2)
    for(const t of frames){
      const issues=await page.evaluate(time=>{
        const clips=Array.from(document.querySelectorAll('.clip'))
        for(const el of clips)el.style.visibility=time>=+el.dataset.start&&time<+el.dataset.start+ +el.dataset.duration?'visible':'hidden'
        Object.values(window.__timelines)[0].seek(time)
        const visible=clips.filter(el=>el.style.visibility==='visible')
        const scene=visible.find(el=>el.tagName==='SECTION')
        const cap=visible.find(el=>el.tagName==='DIV')?.querySelector('.cap')?.getBoundingClientRect()
        const bounds=s=>scene.querySelector(s)?.getBoundingClientRect()
        const header=document.querySelector('header').getBoundingClientRect()
        const footer=document.querySelector('footer').getBoundingClientRect()
        const errors=[]
        if(!scene||visible.length>2)errors.push('capas')
        for(const s of ['.label','.desc','h1','h2','.key','.numbers','.calendar','.zoom','.wide','.device','.speaker','.balancecrop']){
          const box=bounds(s)
          if(!box||box.width===0)continue
          if(box.top<header.bottom-2||box.bottom>(cap?.top??footer.top)+3)errors.push(s+' alto '+[box.top,box.bottom])
          if(box.left<28||box.right>document.querySelector('.stage').offsetWidth-28)errors.push(s+' ancho')
        }
        if(bounds('.copy')&&bounds('.desc').bottom>bounds('.device').top&&bounds('.desc').right>bounds('.device').left)errors.push('texto sobre teléfono')
        if(bounds('.wtitle')&&bounds('.wtitle').bottom>bounds('.wide').top)errors.push('título sobre mesa')
        if(cap&&cap.bottom>=footer.top)errors.push('subtítulo bajo')
        return errors
      },t)
      if(issues.length)errores.push([id,t,issues])
    }
    for(const t of [3,15,19,25,27,30,34,37,40,46,48,52,56,60,65,71,74,80,85,91,96,104,109,116]){
      await page.evaluate(time=>{
        for(const el of document.querySelectorAll('.clip'))el.style.visibility=time>=+el.dataset.start&&time<+el.dataset.start+ +el.dataset.duration?'visible':'hidden'
        Object.values(window.__timelines)[0].seek(time)
      },t)
      await page.screenshot({path:'revision/'+id+'-'+String(t).padStart(3,'0')+'.jpg',type:'jpeg',quality:90})
    }
    await page.close()
  }
} finally {await browser.close()}
if(errores.length){process.stderr.write(JSON.stringify(errores)+'\n');process.exitCode=1}
