// Dos salidas de una misma línea de tiempo, sin textos incrustados en la versión web.
window.preparar=async function({escenas,cajas,nombre,titulo,indice,offset,total}){
 const drive=document.querySelector('canvas'),web=document.createElement('canvas')
 const horizontal=nombre==='first-game-2'||nombre==='game-menu-1'
 const W=horizontal?884:412,H=horizontal?420:716
 web.width=W*2;web.height=H*2
 const portada=document.createElement('canvas');portada.width=1280;portada.height=720
 const b=web.getContext('2d',{alpha:false,willReadFrequently:true}),d=drive.getContext('2d',{alpha:false,willReadFrequently:true})
 const fotos={},ruta='trabajo/recursos/',carpetas={a:'amigos',b:'abonos',c:'campana'}
 const archivos={logo:ruta+'assets/logo.svg',ruido:ruta+'assets/noise.png',as:ruta+'assets/01-oros.webp'}
 for(const {imagen:k} of escenas){
  const [dir,f]=k.split('/')
  archivos[k]=(f?ruta+carpetas[dir]+'/capturas/'+f:'trabajo/capturas/'+k)+'.png'
 }
 await Promise.all(Object.entries(archivos).map(async([k,url])=>{const im=new Image();im.src=url;await im.decode();fotos[k]=im}))
 await Promise.all([document.fonts.load('760 54px S'),document.fonts.load('810 74px A')])
 const fin=escenas.at(-1).fin
 document.querySelector('[data-composition-id]').dataset.duration=fin
 function caja(c,x,y,w,h,r,fondo,borde,grosor=2){
  c.beginPath();c.roundRect(x,y,w,h,r)
  if(fondo){c.fillStyle=fondo;c.fill()}
  if(borde){c.strokeStyle=borde;c.lineWidth=grosor;c.stroke()}
 }
 const oro='#f9d58a',marfil='#fff8e9'
 function texto(c,t,x,y,px,max,f='S',color=marfil,align='center',peso=700){
  c.fillStyle=color;c.font=peso+' '+px+'px '+f;c.textAlign=align;c.textBaseline='middle';c.fillText(t,x,y,max)
 }
 const lim=(n,min,max)=>Math.min(Math.max(n,min),max)
 function ease(n){return .5-.5*Math.cos(Math.PI*lim(n,0,1))}
 function fondo(c,w,h){
  const g=c.createRadialGradient(w*.5,h*.36,0,w*.5,h*.38,h*.86)
  g.addColorStop(0,'#195d43');g.addColorStop(.5,'#052f24');g.addColorStop(1,'#030c09')
  c.fillStyle=g;c.fillRect(0,0,w,h);c.save();c.globalAlpha=.075
  c.fillStyle=c.createPattern(fotos.ruido,'repeat');c.fillRect(0,0,w,h);c.restore()
 }
 const base=document.createElement('canvas');base.width=1080;base.height=1920
 const c=base.getContext('2d')
 fondo(c,1080,1920)
 caja(c,31,30,1018,1860,42,null,'#ae8b50',2)
 c.drawImage(fotos.logo,74,58,135,135)
 texto(c,'Primera Riverada',230,106,53,450,'A',marfil,'left',790)
 texto(c,'LOS 4 ASES   /   NEIVA',232,163,30,473,'S',oro,'left',660)
 texto(c,'GUÍA   '+String(indice).padStart(2,'0'),987,135,40,300,'S',oro,'right')
 caja(c,73,214,934,2,0,'#b5965a')
 caja(c,56,1499,968,354,38,'#041a14','#99804f')
 function foco(v){
  if(!v)return null
  const [x,y,w,h]=Array.isArray(v)?v:Object.values(cajas[v])
  return [x,y,w,h]
 }
 function movil(t,i){
  const a=escenas[i],l=t-a.inicio,dur=a.fin-a.inicio,im=fotos[a.imagen]
  const prev=escenas[i-1],p=Math.abs((prev?.desp||0)-a.desp)>700?a.desp:prev?.desp||0
  const scroll=lim(p+(a.desp-p)*ease(l/.53),0,Math.max(0,im.height/2-H))
  const z=foco(a.foco),[x,y,w,h]=z||[0,0,W,H]
  const u=ease((l-.12)/.52)*ease((dur-l)/.34)
  const zoom=1+(z?u:0)*Math.min(horizontal?.74:.29,Math.max(.025,W/(w+28)-1))
  const ox=lim(x+w/2-W/(2*zoom),0,W-W/zoom),oy=lim(y-scroll+h/2-H/(2*zoom),0,H-H/zoom)
  b.setTransform(2,0,0,2,0,0);b.fillStyle='#0a0a0a';b.fillRect(0,0,W,H)
  b.save();b.scale(zoom,zoom);b.translate(-ox,-scroll-oy);b.drawImage(im,0,0,W,W*im.height/im.width)
  if(z&&u>0){
   b.globalAlpha=u
   b.fillStyle='#00000046';b.beginPath();b.rect(0,scroll,W,H);b.roundRect(x-5,y-5,w+10,h+10,10);b.fill('evenodd')
   b.shadowColor='#ffa727';b.shadowBlur=16
   caja(b,x-3,y-3,w+6,h+6,10,null,'#ffdf7e',2.7)
   b.shadowBlur=0
   if(a.toque!==null){
    const q=lim((l-a.toque+.24)/.55,0,1)
    b.globalAlpha=Math.sin(q*Math.PI)
    const tx=x+w/2,ty=y+h/2,r=14+q*26
    caja(b,tx-r,ty-r,r*2,r*2,r,'#ffba233a',oro,2)
    caja(b,tx-9,ty-9,18,18,9,'#ffbb32','#fff',2)
   }
  }
  b.restore()
 }
 function vista(t,i){
  const a=escenas[i],num=a.paso+offset
  d.drawImage(base,0,0)
  texto(d,a.titulo,540,293,66,937,'A',marfil,'center',790)
  const w=horizontal?988:612,h=w*H/W,y=horizontal?437:376,x=(1080-w)/2
  caja(d,x-12,y-12,w+24,h+24,36,'#070c0b','#e2c28b',4)
  d.save();caja(d,x,y,w,h,26);d.clip();d.drawImage(web,x,y,w,h);d.restore()
  if(horizontal){
   const [xx,yy,ww,hh]=foco(a.foco)||[0,0,W,H]
   const k=Math.min(878/ww,360/hh,5)
   caja(d,76,992,928,424,30,'#100e09','#b99961')
   d.drawImage(fotos[a.imagen],2*xx,2*yy,2*ww,2*hh,540-ww*k/2,1204-hh*k/2,ww*k,hh*k)
  }
  texto(d,'PASO '+num+' DE '+total,108,1562,36,280,'S',oro,'left')
  const ancho=576/total
  for(let j=0;j<total;j++)caja(d,399+j*ancho,1558,ancho-6,9,4,j<num?oro:'#335445')
  const lineas=['']
  d.font='630 51px S'
  for(const p of a.frase.split(' ')){
   const temp=(lineas.at(-1)+' '+p).trim()
   if(d.measureText(temp).width>875)lineas.push(p)
   else lineas[lineas.length-1]=temp
  }
  lineas.forEach((v,j)=>texto(d,v,540,1711+(j-(lineas.length-1)/2)*62,51,878,'S',marfil,'center',630))
 }
 function miniatura(original){
  const lienzo=document.createElement('canvas')
  lienzo.width=original.width/2;lienzo.height=original.height/2
  lienzo.getContext('2d').drawImage(original,0,0,lienzo.width,lienzo.height)
  return lienzo.toDataURL('image/jpeg',.84).split(',')[1]
 }
 function poster(){
  const p=portada.getContext('2d')
  fondo(p,1280,720)
  p.drawImage(fotos.logo,62,116,179,179)
  texto(p,'LOS 4 ASES',258,202,48,485,'S',oro,'left',690)
  const partes=titulo.split('|')
  partes.forEach((v,j)=>texto(p,v,80,412+(j-(partes.length-1)/2)*111,104,610,'A',j===0?marfil:oro,'left',820))
  const w=horizontal?630:354,h=w*H/W,x=horizontal?720:783,y=358-h/2
  p.save();p.translate(x+w/2,y+h/2);p.rotate(.065)
  caja(p,-w/2-10,-h/2-10,w+20,h+20,33,'#110c0a','#e3bb7a',4)
  caja(p,-w/2,-h/2,w,h,26);p.clip();p.drawImage(web,-w/2,-h/2,w,h);p.restore()
  return miniatura(portada)
 }
 function dibujar(t){
  const i=Math.max(0,escenas.findLastIndex(a=>t>=a.inicio-.00001))
  movil(t,i);vista(t,i)
 }
 const tiempo={t:0}
 window.__timelines={guia:gsap.timeline({paused:true}).to(tiempo,{t:fin,duration:fin,ease:'none',onUpdate:()=>dibujar(tiempo.t)})}
 dibujar(0)
 window.toma=(t,modo)=>{
  window.__timelines.guia.seek(t,false)
  if(modo==='portada')return poster()
  if(modo==='pantalla')return miniatura(web)
  return (modo==='web'?web:drive).toDataURL('image/jpeg',.94).split(',')[1]
 }
}
