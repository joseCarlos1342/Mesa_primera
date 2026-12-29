// La entrada queda inmóvil en su último fotograma. Seguimos en el mismo celular.
frame(29)
const guion=[
 [0,3.43,'Toño','Ahora toque «Crear cuenta gratis».'],
 [3.85,6.1,'Toño','Escriba su nombre real,'],
 [6.1,8.47,'Toño','el apodo que verán sus amigos'],
 [8.47,10.65,'Toño','y su celular.'],
 [10.86,13.20,'Luna','Toño, ¿y puedo poner mi foto?'],
 [13.24,17.18,'Toño','¡Claro! Escoja un avatar o toque «Usar mi foto».'],
 [17.24,20.06,'Toño','Confirme que tiene 18 años o más.'],
 [20.06,23.02,'Toño','Lea y acepte los términos de la beta.'],
 [23.02,25.7,'Luna','Toco «Reclamar mi lugar».'],
 [25.85,28.32,'Toño','Escriba el código del mensaje de texto'],
 [28.32,30.76,'Toño','y toque «Confirmar código».'],
 [30.91,33.04,'Toño','Cree su clave de seis dígitos,'],
 [33.04,35.88,'Toño','repítala y toque «Guardar mi clave».']
]
window.dialogos=guion
const tomas=['datos','fullName','nickname','phone','avatar','foto','adult','terms','codigo','sms','clave','pin','repetir','inicio']
for(const key of ['fullName','nickname','phone']){
 for(let i=1;i<(key==='phone'?10:9);i++)tomas.push(key+i)
}
const fotos={}
for(const toma of tomas){
 const img=new Image()
 img.src='capturas/'+toma+'.png'
 fotos[toma]=img
}
fotos.portada=document.querySelector('#pagina img')
const contenido=document.createElement('canvas')
contenido.width=824;contenido.height=4506
const ed=contenido.getContext('2d'),pantalla=$('form').getContext('2d'),lupa=$('lupa').getContext('2d')
const cajas={
 portada:[22,375,257,58],fullName:[20,614,372,56],nickname:[20,762,372,56],phone:[20,910,372,56],
 avatar:[20,1346,180,132],foto:[20,1066,372,64],previa:[20,1066,372,90],adult:[20,1566,372,40],terms:[20,1614,372,78],
 registro:[20,1797,372,56],sms:[20,525,372,64],confirmar:[20,617,372,56],pin:[20,554,372,64],
 repetir:[20,678,372,64],guardar:[20,770,372,56],inicio:[20,220,372,89]
}
const pasos=[
 [0,'portada','Cree su cuenta','Desde la página oficial'],
 [3.58,'fullName','Nombre real','Escriba su nombre y apellido'],
 [6.03,'nickname','Su apodo','Así lo verán sus amigos en la mesa'],
 [8.4,'phone','Número de celular','10 dígitos · Empieza por 3'],
 [10.74,'avatar','Su imagen en la mesa','Puede elegir un avatar'],
 [14.05,'foto','Usar mi foto','Elija una imagen de su celular'],
 [15.61,'previa','¡Así se verá!','La foto será pública al registrarse'],
 [17.18,'adult','Mayoría de edad','Solo para personas de 18 años o más'],
 [20.07,'terms','Términos de la beta','Léalos antes de marcar la casilla'],
 [22.93,'registro','Reclame su lugar','Espere la verificación de seguridad'],
 [25.54,'sms','Revise sus mensajes','No comparta el código de 6 dígitos'],
 [28.61,'confirmar','Confirme el código','Así verifica su número de celular'],
 [30.69,'pin','Cree su clave','Elija 6 dígitos y manténgalos en privado'],
 [32.97,'repetir','Repita su clave','Escriba los mismos 6 dígitos'],
 [34.39,'guardar','Guarde su clave','Entrará directamente al panel'],
 [35.96,'inicio','¡Bienvenida, Luna!','Su cuenta ya está lista']
]
const contactos=[[2.61,'portada'],[4.21,'fullName'],[6.49,'nickname'],[8.82,'phone'],[11.94,'avatar'],[15.40,'foto'],[19.27,'adult'],[21.92,'terms'],[25.01,'registro'],[30.16,'confirmar'],[35.57,'guardar']]
const escritura=[
 ['datos','fullName',4.5,5.53,9,104],['fullName','nickname',6.74,7.82,9,121],
 ['nickname','phone',9.1,10.18,10,163],['codigo','sms',27.12,28.45,6,372],
 ['clave','pin',31.57,32.75,6,372],['pin','repetir',33.1,34.04,6,372]]
const fila=t=>pasos.findLast(x=>x[0]<=t)
const suave=n=>.5-.5*Math.cos(Math.PI*clamp(n))
function ilustrar(t){
 const p=(a,b)=>clamp((t-a)/(b-a)),e=(a,b)=>suave(p(a,b))
 const [desde,k,titulo,consejo]=fila(t)
 const [x,y,w,h]=cajas[k]
 const sub=guion.find(([a,b])=>t>=a&&t<b)
 if(sub)$('sub').innerHTML='<span>'+sub[2]+'</span>'+sub[3]
 $('sub').style.opacity=sub?1:0
 put('saldo',1-p(0,.3),'translateY('+(-15*p(0,.3))+'px)')
 put('estado',1-p(0,.23))
 put('guia',p(.12,.43))
 put('resalta',1-p(2.61,2.85))
 const parte=t<25.54?0:t<30.69?1:t<35.96?2:3
 todos('#progreso span').forEach((el,i)=>{
  el.dataset.num=i+1
  el.className=i===parte?'activo':i<parte?'hecho':''
 })
 $('guia').querySelector('h1').textContent=titulo
 $('consejo').textContent=consejo
 const next=pasos.find(z=>z[0]>t)?.[0]||38
 put('detalle',Math.min(p(desde,desde+.15),1-p(next-.1,next)),'translateY('+18*(1-ease(p(desde,desde+.28)))+'px)')
 const zoom=.07*e(2.98,3.79)-.07*e(35.66,36.1)
 put('movil',1,'translateY('+(-35-24*zoom/.07)+'px) scale('+(1.05+zoom)+')')
 const corte=t<2.85?'portada':t<4.5?'datos':t<6.74?'fullName':t<9.1?'nickname':t<11.97?'phone':t<15.61?'avatar':t<19.29?'foto':t<21.95?'adult':t<25.54?'terms':t<27.12?'codigo':t<30.69?'sms':t<31.57?'clave':t<33.1?'pin':t<35.96?'repetir':'inicio'
 const scroll=t<2.85?0:t<25.54?438*e(3.08,3.99)+112*e(5.68,6.29)+159*e(8.1,8.71)+291*e(10.41,11.15)-166*e(13.78,14.37)+435*e(16.91,17.62)+25*e(22.46,23.1):
  t<30.69?232+57*e(28.41,28.99):t<35.96?246+119*e(32.68,33.16)+58*e(34.21,34.68):0
 ed.fillStyle='#0a0a0a';ed.fillRect(0,0,824,4506)
 ed.drawImage(fotos[corte],0,0)
 for(const [antes,despues,a,b,n,ancho] of escritura){
  if(t<a||t>=b)continue
  const [xx,yy,ww,hh]=cajas[despues]
  ed.drawImage(fotos[antes],0,0)
  const i=1+Math.floor((t-a)/(b-a)*(n-1))
  if(n!==6){
   ed.drawImage(fotos[despues+i],xx*2,yy*2,ww*2,hh*2)
   continue
  }
  const width=Math.round((ww+8)*i/n)-6
  ed.drawImage(fotos[despues],xx*2,yy*2,width*2,hh*2,xx*2,yy*2,width*2,hh*2)
 }
 // La pantalla del móvil y el acercamiento toman los píxeles de la misma captura.
 pantalla.drawImage(contenido,0,Math.round(scroll*2),824,1560,0,0,824,1560)
 $('form').style.opacity=t>=2.85?1:0
 const capa=$('foco').style
 const factor=520/412
 Object.assign(capa,{left:(x-3)*factor+'px',top:115+(y-scroll-3)*factor+'px',width:(w+6)*factor+'px',height:(h+6)*factor+'px'})
 const enPantalla=y-scroll>5&&y+h-scroll<568
 put('foco',t>=3.85&&enPantalla?p(desde,desde+.18)*(.92+.08*Math.cos(t*8)):0)
 let toque=false
 for(const [centro,key] of contactos){
  if(Math.abs(t-centro)>.29)continue
  const [xx,yy,ww,hh]=cajas[key],marca=['terms','adult'].includes(key),campo=['fullName','nickname','phone'].includes(key)
  const tx=xx+(marca?10:campo?64:ww/2),ty=yy+hh/2
  const a=1-Math.abs(t-centro)/.29
  put('dedo',Math.min(a*2,1),'translate('+(tx*factor-47)+'px,'+(115+(ty-scroll)*factor-47)+'px) scale('+(marca?.67:.95)*(.67+1-a*.65)+')')
  toque=true
 }
 if(!toque)put('dedo',0)
 const origen=k==='portada'?fotos.portada:k==='inicio'?fotos.inicio:contenido
 const [rx,ry,rw,rh]=k==='avatar'?[12,1336,388,151]:k==='foto'||k==='previa'?[12,y-7,388,h+14]:k==='inicio'?[20,213,372,95]:[x-7,y-10,w+14,h+20]
 const scale=Math.min(1712/rw,440/rh)
 lupa.fillStyle=k==='portada'?'#0a3020':'#0a0a0a';lupa.fillRect(0,0,1712,440)
 lupa.drawImage(origen,rx*2,ry*2,rw*2,rh*2,(1712-rw*scale)/2,(440-rh*scale)/2,rw*scale,rh*scale)
 if(t>25.78&&t<27.65){
  const g=pantalla
  g.save();g.translate(18,-170*(1-e(25.78,26.04)+e(27.38,27.65)))
  g.fillStyle='#f4f4f2';g.beginPath();g.roundRect(0,7,788,154,34);g.fill()
  g.fillStyle='#20252a';g.font='bold 35px S';g.fillText('Mensajes   ·   SMS de ejemplo',39,63)
  g.font='40px S';g.fillText('Su código es  • • • • • •',39,122);g.restore()
 }
 todos('#brillos i').forEach((el,i)=>{
  const a=Math.max(0,Math.cos(3*(t+29)+i*1.83))**4
  put(el,a*.85,'rotate('+(15*(t+29))+'deg) scale('+(.35+.72*a)+')')
 })
}
const relojRegistro={t:0}
const registro=gsap.timeline({paused:true})
registro.to(relojRegistro,{t:37,duration:37,ease:'none',onUpdate:()=>ilustrar(relojRegistro.t)},0)
window.__timelines={registro}
window.listo=Promise.all(Object.values(fotos).map(img=>img.decode())).then(()=>{ilustrar(0)})
