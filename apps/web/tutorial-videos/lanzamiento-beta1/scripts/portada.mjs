import { chromium } from '@playwright/test'
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']})
try{
 const page=await browser.newPage({viewport:{width:412,height:820},deviceScaleFactor:2,isMobile:true,hasTouch:true,locale:'es-CO',serviceWorkers:'block'})
 await page.route('**/*',route=>{
 const req=route.request()
 return req.method()==='GET' && ['primerariveradalos4ases.com','www.primerariveradalos4ases.com'].includes(new URL(req.url()).hostname)&& !['xhr','fetch','media'].includes(req.resourceType())?route.continue():route.abort()
 })
 await page.goto('https://primerariveradalos4ases.com/',{waitUntil:'domcontentloaded', timeout:18000})
 await page.evaluate(()=>document.fonts.ready)
 await page.waitForTimeout(2100)
 const cta=page.locator('#hero-cta')
 process.stdout.write(JSON.stringify(await cta.boundingBox({timeout:4000})))
 await page.screenshot({path:'revision/portada.png'})
}finally{await browser.close()}
