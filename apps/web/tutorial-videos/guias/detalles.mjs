// Menús ilustrativos del sistema y ampliaciones de las capturas locales.
import { chromium } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--allow-file-access-from-files']})
try {
 const p=await browser.newPage()
 await p.goto(pathToFileURL('index.html').href)
 await p.exposeFunction('guardar',(k,datos)=>writeFileSync('trabajo/capturas/'+k+'.png',Buffer.from(datos,'base64')))
 await p.evaluate(async()=>{
  const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d')
  const src='trabajo/recursos/', ruta=src+'campana/', dominio='primerariveradalos4ases.com'
  const img=async url=>{const i=new Image();i.src=url;await i.decode();return i}
  const icon=await img(ruta+'icono.png'),portada=await img('trabajo/capturas/portada.png')
  await document.fonts.load('650 24px S')
  const verde='#063427',oro='#ffdb90',claro='#fff9ec',azul='#0b59bd',tinta='#17212c'
  function inicio(ancho=412,alto=716){
   canvas.width=2*ancho;canvas.height=2*alto;ctx.scale(2,2)
   const fondo=ctx.createLinearGradient(0,0,0,alto)
   fondo.addColorStop(0,verde);fondo.addColorStop(1,'#06120d')
   ctx.fillStyle=fondo;ctx.fillRect(0,0,ancho,alto)
  }
  const guardar=k=>window.guardar(k,canvas.toDataURL().split(',')[1])
  function txt(t,x,y,px,color=tinta,w=360,peso=620,align='center'){
   ctx.textBaseline='middle';ctx.textAlign=align;ctx.fillStyle=color;ctx.font=peso+' '+px+'px S';ctx.fillText(t,x,y,w)
  }
  function caja(x,y,w,h,r,color){ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill()}
  for(const ios of [false,true]){
   inicio();ctx.drawImage(portada,0,0,412,412*portada.height/portada.width)
   if(ios){
    caja(0,605,412,111,0,'#f4f4fa');txt(dominio,206,631,21)
    txt('‹        ›                  ▤       ⧉',206,684,35,azul)
    caja(191,672,30,24,4,azul);caja(194,675,24,18,1,'#f4f4fa')
    txt('↑',206,667,33,azul)
   }else{
    caja(0,0,412,61,0,'white');caja(10,7,337,47,22,'#eef1f6');txt(dominio,176,30,21)
    for(let i=-1;i<=1;i++)caja(374,28+i*10,6,6,3,tinta)
   }
   await guardar(ios?'safari':'chrome')
   caja(0,0,412,716,0,'#0008')
   if(ios){
    caja(4,225,404,500,25,'#eeeef6')
    ctx.drawImage(icon,21,249,54,54);txt('Primera Riverada',90,261,22,tinta,275,700,'left');txt(dominio,90,289,17,tinta,275,480,'left')
    ;['Copiar','Añadir a favoritos','Añadir a pantalla de inicio','Buscar en la página'].forEach((s,i)=>{
     caja(17,330+75*i,378,73,9,'white');txt(s,32,366+75*i,23,tinta,315,530,'left')
    })
    txt('⊞',360,515,26)
   }else{
    caja(47,12,356,495,21,'#f3f6fc')
    ;['Nueva pestaña','Historial','Descargas','Marcadores','Compartir…','Añadir a la pantalla de inicio','Configuración'].forEach((s,i)=>txt(s,69,55+i*67,22,tinta,311,540,'left'))
   }
   await guardar(ios?'compartir':'android')
   inicio();ctx.drawImage(portada,0,0,412,412*portada.height/portada.width)
   caja(0,0,412,716,0,'#0007')
   caja(18,212,376,299,26,'#f2f5fa')
   txt(ios?'Añadir a inicio':'Instalar aplicación',206,251,27)
   ctx.drawImage(icon,40,294,59,59);txt('4 Ases',117,307,22,tinta,252,730,'left');txt(dominio,117,339,17,tinta,252,470,'left')
   if(ios){txt('Abrir como app web',143,398,21);caja(303,383,52,30,15,'#2ca460');caja(327,386,24,24,12,'white')}
   txt('Cancelar',111,464,21,azul);txt(ios?'Agregar':'Instalar',296,464,23,azul)
   await guardar(ios?'agregar':'instala')
  }
  inicio();ctx.drawImage(icon,138,236,136,136);txt('4 Ases',206,416,40,claro);await guardar('icono')
  const caras=await Promise.all(['06-copas','03-espadas','03-oros'].map(k=>img(ruta+k+'.webp')))
  for(let n=1;n<=3;n++){
   inicio(884,420);txt('¿Quién empieza?',442,47,40,oro)
   for(const [i,c] of caras.entries()){
    const x=192+250*i
    if(n>=i+1)ctx.drawImage(c,x-72,100,144,218)
    else caja(x-72,100,144,218,13,'#001809')
    txt(['Luna','Cata','Toño'][i],x,365,32,i===2&&n===3?oro:claro)
   }
   await guardar('sorteo'+n)
  }
 })
}finally{await browser.close()}
