const $=id=>document.getElementById(id),todos=s=>[...document.querySelectorAll(s)]
const dominio='primerariveradalos4ases.com'
const dialogos=[
 [0,2.15,'Luna','¿Cómo entro a la beta?'],
 [2.15,4.95,'Toño','Abra el navegador y toque la barra.'],
 [4.95,8.15,'Toño','Escriba la dirección que ve en pantalla.'],
 [8.15,10.95,'Toño','Toque «Ir» y listo.'],
 [10.95,12.55,'Luna','¿Y aquí en el club?'],
 [12.55,14.65,'Toño','Apunte la cámara al código.'],
 [14.65,16.95,'Toño','Toque el enlace que aparece.'],
 [16.95,18.94,'Toño','¡La espera terminó!'],
 [18.94,21.98,'Luna','¿Treinta y dos millones de fichas de prueba?'],
 [21.98,24.8,'Toño','Dieciséis millones al completar su registro'],
 [24.8,29,'Toño','y otros dieciséis con una sola recarga gratis.']
]
window.dialogos=dialogos
let seed=438
function rand(){seed=seed*16807%2147483647;return seed/2147483647}
const f=$('pano').getContext('2d')
function halo(ctx,x,y,size,color,end='#0000'){
 const g=ctx.createRadialGradient(x,y,0,x,y,size);g.addColorStop(0,color);g.addColorStop(1,end)
 ctx.fillStyle=g;ctx.fillRect(x-size,y-size,size*2,size*2)
}
f.fillStyle='#090504';f.fillRect(0,0,1920,1080)
for(let i=0;i<4700;i++){
 f.strokeStyle='rgba(169,78,24,'+(rand()*.09)+')';f.beginPath()
 const x=rand()*1920,y=rand()*1080
 f.moveTo(x,y);f.bezierCurveTo(x-170,y+300,x-440,y+310,x-460,y+640);f.stroke()
}
f.beginPath();f.roundRect(46,42,1828,996,88)
for (const [w,c] of [[53,'#381e1099'],[34,'#100a05'],[30,'#613723'],[25,'#2e180e'],[6,'#c28948'],[3,'#ffd997']]){
 f.strokeStyle=c;f.lineWidth=w;f.stroke()
}
f.save();f.clip();f.fillStyle='#051a15';f.fillRect(0,0,1920,1080)
halo(f,585,348,920,'#17553d','#021310')
halo(f,1440,468,720,'#27674980')
for(let i=0;i<220000;i++){
 f.fillStyle=i%2?'#fff2be0c':'#00000011';f.fillRect(rand()*1920,rand()*1080,rand()*3,rand()*2)
}
f.strokeStyle='#d3ad6644';f.lineWidth=2;f.beginPath();f.roundRect(64,60,1792,960,72);f.stroke()
f.restore()
const l=$('luces').getContext('2d')
function rama(x,y,r,d,depth){
 l.save();l.translate(x,y);l.rotate(r)
 l.beginPath();l.moveTo(0,0);l.lineTo(d,0);l.lineWidth=depth*2+1;l.strokeStyle='#362311';l.stroke()
 for(let i=0;i<d;i+=2.6){
  for(let s of [-1,1]){
   const h=rand()*27+13
   l.strokeStyle=['#04281d','#183c28','#416440','#628153','#173f2f'][Math.floor(rand()*5)]
   l.lineWidth=1+rand()*1.5;l.beginPath();l.moveTo(i,0);l.quadraticCurveTo(i+15,3*s,i+rand()*21+h*.66,h*s);l.stroke()
  }
 }
 if(depth)for(let j=1;j<9;j++)rama(j*d/10,0,(j%2?1:-1)*(.25+rand()*.65),d*(.2+rand()*.28),depth-1)
 l.restore()
}
for(const [x,y,r,d] of [[-25,-14,.04,510],[0,0,1.64,328],[1913,-30,3.07,720],[1930,0,1.49,526],[-21,1092,-.06,489],[0,1090,-1.64,318],[1923,1077,3.09,607],[1930,1085,-1.52,417]])rama(x,y,r,d,2)
function luz(x,y,k){
 halo(l,x,y,k*6,'#ff9c2755');halo(l,x,y,k*2.4,'#ffbb3fce');halo(l,x,y,k,'#fffee5','#ffe98800')
 l.beginPath();l.arc(x,y,k*.46,0,7);l.fillStyle='#fffbd7';l.fill()
}
for(let i=0;i<115;i++){
 const x=rand()*1920,y=rand()*90
 luz(x,i%2?y-20:1088-y,3+rand()*12)
}
for(let i=0;i<54;i++)luz((i%2?1898:18)+rand()*60-30,rand()*1080,6+rand()*12)
for(const [x,y,size] of [[921,126,34],[1028,192,44],[1111,102,25],[1810,151,38],[1757,244,25]]){
 l.fillStyle='#f5d791';l.fillRect(x,0,1.8,y);l.fillRect(x-size*.22,y-size-9,size*.44,14)
 const g=l.createRadialGradient(x-.42*size,y-.58*size,1,x,y,size)
 const red=size===44||size===25
 for(const [a,b] of [[0,'#fffadd'],[.16,red?'#f79764':'#ffe392'],[.45,red?'#be2921':'#c9852b'],[.84,red?'#590c08':'#633912'],[1,'#d89747']])g.addColorStop(a,b)
 l.fillStyle=g;l.beginPath();l.arc(x,y,size,0,7);l.fill()
}
for(const palo of ['espadas','copas','bastos','oros'])$('mano').insertAdjacentHTML('beforeend','<img src="assets/01-'+palo+'.webp">')
for(const tower of todos('.torre'))for(let i=0;i<8;i++)tower.insertAdjacentHTML('beforeend','<i style="bottom:'+i*14+'px"></i>')
for(const row of ['1234567890','qwertyuiop','asdfghjkl','⇧zxcvbnm⌫','?./_']){
 let html='<div>'
 for(const k of row)html+='<i>'+k+'</i>'
 if(row==='?./_')html+='<i style="width:145px"></i><i class="ir">Ir →</i>'
 $('teclado').insertAdjacentHTML('beforeend',html+'</div>')
}
for(const [x,y] of [[60,156],[437,41],[921,120],[1027,188],[1760,240],[1869,68],[1880,652],[1564,1025],[283,1020],[60,840]]){
 $('brillos').insertAdjacentHTML('beforeend','<i style="left:'+(x-48)+'px;top:'+(y-48)+'px"></i>')
}
const clamp=u=>Math.min(1,Math.max(0,u)),ease=u=>1-(1-clamp(u))**3
function put(el,alpha,transform=''){
 const s=(typeof el==='string'?$(el):el).style
 s.opacity=clamp(alpha);s.visibility=alpha<=0?'hidden':'visible';s.transform=transform
}
function frame(t){
 const p=(a,b)=>clamp((t-a)/(b-a)),e=(a,b)=>ease(p(a,b))
 const fade=(a,b)=>1-p(a,b),w=(a,b)=>p(a,a+.22)*fade(b-.19,b)
 const slide=(x,y=0,k=1,r=0)=>'translate('+x+'px,'+y+'px) scale('+k+') rotate('+r+'deg)'
 const quiz=t>=10.95&&t<17,full=w(16.9,22.02),bonus=p(21.89,22.15)
 const cam=t>=12&&t<15.94,browser=t>=2.12&&t<10.95||t>=15.94,home=t>=8.6&&t<10.95||t>=15.94
 const typing=t>=3.92&&t<8.63,zoom=e(3.9,4.6)-e(8.6,9.16)
 const a=dialogos.find(([start,end])=>t>=start&&t<end)
 if(a)$('sub').innerHTML='<span>'+a[2]+'</span>'+a[3]
 put('marca',1-full,slide(-75*(1-e(0,.6))))
 put('estado',1-full)
 put('gancho',fade(10.7,10.98),slide(0,38*(1-e(0,.61)),.93+.07*e(0,.61)))
 put('paso',w(.35,10.98),slide(0,34*(1-e(.35,.93))))
 $('forma').textContent='OPCIÓN 1   /   NAVEGADOR'
 $('accion').textContent=t<2.4?'Abra Chrome':t<4.34?'Toque la barra de arriba':t<8?'Escriba la dirección':'Entre a la página oficial'
 put('url',p(2.1,2.39))
 put('tv',w(10.92,17.11),slide(0,33*(1-e(10.9,11.36))))
 put('pie',1-full)
 put('movil',1-full,slide(420*(1-e(0,.63))+455*full,-42*zoom-35*bonus,1+.14*zoom+.05*bonus,5*(1-e(.05,.88))-2*w(10.97,12.87)))
 put('inicio',!browser&&!cam)
 put('web',browser,slide(0,0,t>15?1:.86+.14*e(2.12,2.47)))
 $('hora').style.color=browser?'#232934':'white'
 put(document.querySelector('.titulo'),fade(3.9,4.12))
 put('barra',browser&&!home,slide(0,-260*e(3.9,4.22)))
 $('barra').className=typing?'activo':''
 const letters=Math.floor(p(4.55,7.46)*dominio.length)
 $('texto').textContent=typing?dominio.slice(0,letters):'Buscar o escribir dirección'
 put('sugerencia',browser&&!home?p(7.48,7.64):0)
 put('teclado',typing?1:0,slide(0,387*(1-e(3.9,4.25))-110*e(4.2,4.86)))
 for(const k of todos('#teclado i'))k.style.backgroundColor=typing&&t<7.5&&k.textContent===dominio[letters-1]?'#9cbffd':''
 put('pagina',home,slide(0,home?18*(1-e(t<11?8.6:15.94,t<11?9:16.28)):0))
 put('camara',cam)
 put(document.querySelector('.pantalla'),1,slide(0,52*(1-e(12,13.38)),1.25-.25*e(12,13.56),-5*(1-e(12,13.4))))
 put(document.querySelector('.guias'),p(12.5,13),slide(0,0,1.35-.35*e(12.55,13.6)))
 put('aviso',p(13.86,14.1),slide(0,30*(1-e(13.86,14.23))))
 let touch=[0,0,0]
 for(const [time,x,y] of [[1.99,167,532],[3.87,247,367],[8.42,419,617],[11.91,353,532],[15.65,251,641]])if(t>time-.31&&t<time+.34)touch=[time,x,y]
 const [time,x,y]=touch
 put('dedo',time?w(time-.31,time+.34):0,slide(x-47,y-47,.46+.56*e(time-.25,time)+.4*e(time,time+.27)))
 put('resalta',p(27.13,27.52)*(.85+.15*Math.cos(t*11)))
 put('juego',w(17.48,21.94)*.51,slide(0,0,1.14-.14*e(17.45,22)))
 put('mano',full)
 todos('#mano img').forEach((card,i)=>{
  const k=e(16.91+i*.115,17.65+i*.115)
  put(card,k,slide((i-1.5)*50+(1-k)*690,500*(1-k),.77+.23*k,(i-1.5)*21+76*(1-k))+' rotateY('+(1-k)*80+'deg)')
 })
 put('anuncio',full)
 $('abierta').textContent='¡Beta 1 abierta!'
 put('cupos',w(17.65,18.89))
 todos('#brillos i').forEach((el,i)=>{
  const a=Math.max(0,Math.cos(3*t+i*1.83))**4
  put(el,a*.85,slide(0,0,.35+.72*a,15*t))
 })
 put('abierta',p(17.2,17.64),slide(0,41*(1-e(17.2,17.91))))
 put('cantidad',p(18.75,19.13),slide(0,0,.75+.25*e(18.75,19.25)))
 put('gratis',p(19,19.25))
 put('saldo',bonus,slide(0,34*(1-e(21.88,22.34))))
 todos('.fila').forEach((row,i)=>{
  const start=i?24.15:22.03
  put(row,p(start,start+.2),slide(-52*(1-e(start,start+.42))))
  ;[...row.querySelectorAll('i')].forEach((chip,j)=>{
    const q=p(start+j*.058,start+j*.058+.32)
    put(chip,q*4,slide(0,-164*(1-ease(q))-Math.sin(q*Math.PI*3)*12*(1-q),1,11*(1-q)))
  })
 })
}
const reloj={t:0}
const tl=gsap.timeline({paused:true})
tl.to(reloj,{t:29,duration:29,ease:'none',onUpdate:()=>frame(reloj.t)},0)
window.__timelines={lanzamiento:tl}
frame(0)
