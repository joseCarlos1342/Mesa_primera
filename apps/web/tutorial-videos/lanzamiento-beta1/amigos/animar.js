frame(29)
for(const id of ['estado','saldo','resalta'])put(id,0)
const guion=[
 [0,1.6,'Luna','A ver, Toño…'],[1.6,3.29,'Luna','Entro a «Amigos»,'],
 [3.29,5.98,'Luna','toco «Agregar» y busco su apodo.'],
 [5.98,7.04,'Luna','¡Aquí está!'],[7.04,9.46,'Luna','Toco «Agregar» junto a su nombre.'],
 [9.74,11.85,'Toño','Y yo abro «Solicitudes»'],[11.85,13.84,'Toño','y le doy a «Aceptar».'],
 [14.43,15.94,'Luna','Toco «Invitar»'],[15.94,18,'Luna','y por mensaje acordamos la mesa.'],
 [18,20,'Luna','¿En Los Ases?']]
window.dialogos=guion
const pasos=[
 [0,'saldo','Abra Amigos','En la barra inferior, junto a Perfil',[247,640,82,76],[160,640,251,76]],
 [2.73,'amigos','Agregue a un amigo','Toque el botón de arriba',[246,28,150,54],[229,18,181,77]],
 [4.33,'apodo','Busque el apodo','Escriba TonoAses y toque la lupa',[327,604,63,63],[16,596,380,80]],
 [6,'resultado','¿Es su amigo?','Revise el apodo y toque «Agregar»',[269,618,120,54],[17,600,378,89]],
 [8.64,'enviada','Solicitud enviada','Ahora le toca a Toño',[289,615,104,57],[17,600,378,89]],
 [9.65,'avisado','Abra Solicitudes','Aquí aparecen las solicitudes nuevas',[208,215,182,54],[14,205,384,75]],
 [11.68,'aceptar','Acepte la solicitud','LunaNeiva quiere ser su amiga',[211,401,186,54],[12,393,390,71]],
 [13.39,'aceptada','¡Ya son amigos!','Toño aceptó la solicitud de Luna',[17,555,378,61],[16,555,380,62]],
 [14.48,'lista','Invite a Toño','Toque «Invitar» bajo su apodo',[179,419,154,54],[9,409,334,74]],
 [15.7,'invitado','Invitación enviada','El aviso abre la lista de mesas',[16,554,378,61],[16,555,380,62]],
 [16.48,'lista','Toque Mensaje','Acuerden el nombre de la mesa',[16,419,154,54],[9,409,334,74]],
 [17.19,'chat','Escriba el nombre','Busquen la misma mesa en la lista',[327,635,63,63],[16,627,379,78]],
 [18.5,'pregunta','Mesa Los Ases','Cada uno elige la misma mesa',[238,129,151,80],[225,122,182,92]],
 [19,'respuesta','Mesa Los Ases','Cada uno elige la misma mesa',[22,219,159,80],[8,212,194,95]]
]
const fotos={}
for(const k of [...new Set(pasos.map(x=>x[1])),'apodo3','apodo5','apodo8','texto']){
 const img=new Image()
 img.src=(k==='saldo'?'abonos':'amigos')+'/capturas/'+k+'.png'
 fotos[k]=img
}
$('rotulo').innerHTML='<img src="amigos/copas-luxury.webp"><img src="amigos/as-oros.webp"><span></span>'
const pantalla=$('form').getContext('2d'),lupa=$('lupa').getContext('2d')
const suave=q=>.5-.5*Math.cos(Math.PI*clamp(q))
function social(t){
 const p=(a,b)=>clamp((t-a)/(b-a)),e=(a,b)=>suave(p(a,b))
 const frase=guion.find(([a,b])=>t>=a&&t<b)
 if(frase)$('sub').innerHTML='<span>'+frase[2]+'</span>'+frase[3]
 $('sub').style.opacity=frase?1:0
 const [desde,k,titulo,consejo,box,zoom]=pasos.findLast(z=>z[0]<=t)
 const tono=t>=9.65&&t<14.48
 const giro=(centro)=>Math.sin(Math.PI*e(centro-.24,centro+.24))
 const cambio=giro(9.65)+giro(14.48)
 todos('#rotulo img').forEach((el,i)=>el.style.display=Boolean(i)===tono?'block':'none')
 document.querySelector('#rotulo span').textContent='CELULAR DE '+(tono?'TOÑO':'LUNA')
 $('detalle').querySelector('h1').textContent=titulo
 $('consejo').textContent=consejo
 put('detalle',desde===19?1:p(desde,desde+.12),'translateY('+(desde===19?0:16*(1-ease(p(desde,desde+.24))))+'px)')
 const cerca=1-e(0,.7)+.95*(e(9.45,9.94)-e(13.01,13.36))+.8*(e(14.32,14.65)-e(15.37,15.71))+.78*e(18.36,18.76)
 put('movil',1,'translateY('+(-71+23*cerca)+'px) scale('+(.811+.134*cerca)+') perspective(1800px) rotateY('+(88*cambio)+'deg)')
 $('movil').style.filter=tono?'drop-shadow(0 0 19px #e9b154aa)':''
 let toma=k
 if(k==='apodo')toma=t<4.62?'apodo':t<4.94?'apodo3':t<5.22?'apodo5':'apodo8'
 if(k==='chat'&&t>17.43)toma='texto'
 pantalla.fillStyle='#080908';pantalla.fillRect(0,0,824,1560);pantalla.drawImage(fotos[toma],0,0)
 const [x,y,w,h]=box,f=520/412
 Object.assign($('foco').style,{left:(x-2)*f+'px',top:115+(y-2)*f+'px',width:(w+4)*f+'px',height:(h+4)*f+'px'})
 put('foco',.93+.06*Math.cos(t*9))
 const momento=[2.58,4.22,5.86,8.51,11.52,13.25,15.57,17.04,18.38].find(a=>a>=desde&&t>a-.25&&t<a+.15)
 if(momento)put('dedo',Math.min(p(momento-.25,momento-.07),1-p(momento,momento+.15)),'translate('+((x+w/2)*f-47)+'px,'+(115+(y+h/2)*f-47)+'px) scale('+(.79+.46*p(momento-.09,momento+.16))+')')
 else put('dedo',0)
 const [u,v,b,c]=zoom,r=Math.min(1712/b,440/c)
 lupa.fillStyle='#100b08';lupa.fillRect(0,0,1712,440)
 lupa.drawImage(fotos[toma],u*2,v*2,b*2,c*2,(1712-r*b)/2,(440-r*c)/2,b*r,c*r)
 if(k==='saldo'){
  lupa.strokeStyle='#f3d685';lupa.lineWidth=9;lupa.beginPath();lupa.roundRect(856-39*r,7,r*85,425,29);lupa.stroke()
 }
 todos('#brillos i').forEach((el,i)=>{
  const a=Math.max(0,Math.cos(3*(t+103)+i*1.83))**4
  put(el,a*.85,'scale('+(.35+.72*a)+') rotate('+(15*t)+'deg)')
 })
}
const cursor={t:0},amigos=gsap.timeline({paused:true})
amigos.to(cursor,{t:20,duration:20,ease:'none',onUpdate:()=>social(cursor.t)},0)
window.__timelines={amigos}
window.listo=Promise.all(Object.values(fotos).map(img=>img.decode())).then(()=>social(0))
