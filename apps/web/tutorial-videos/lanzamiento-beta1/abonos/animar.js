// El último encuadre de Registro continúa sobre el panel de Luna.
frame(29)
for(const id of ['estado','saldo','resalta'])put(id,0)
const guion=[
 [0,1.54,'Luna','¡Toño, mire!'],
 [1.54,3.56,'Luna','Ya tengo dieciséis millones,'],
 [3.56,5.48,'Luna','¡y ni he jugado!'],
 [5.7,7.67,'Toño','Son fichas de prueba.'],
 [7.76,11.6,'Toño','La beta está prevista para treinta días en total.'],
 [11.9,13.16,'Toño','Si está jugando,'],
 [13.16,15.92,'Toño','termine la mano y salga de la mesa.'],
 [15.99,17.21,'Luna','Voy a Billetera,'],
 [17.21,19.48,'Luna','toco «Recargar fichas demo»…'],
 [19.48,21.76,'Luna','¡Otros dieciséis millones!'],
 [21.9,24.01,'Toño','Toque «Confirmar recarga».'],
 [24.01,27,'Toño','Es gratis, una sola vez en toda la beta.'],
 [27.02,28.18,'Luna','¡Ahora sí!'],
 [28.18,31.04,'Luna','¡Treinta y dos millones de fichas de prueba!'],
 [31.22,34.38,'Toño','También puede enviar hasta cincuenta mil fichas,'],
 [34.38,37,'Toño','una vez en toda la beta.']
]
window.dialogos=guion
const fondos={}
for(const k of ['inicio','billetera','previa','recarga','confirmada','recibo','saldo','mesa','menu','salida']){
 const img=new Image()
 img.src='abonos/capturas/'+k+'.png'
 fondos[k]=img
}
for(const id of ['verde','rojo'])for(let i=0;i<8;i++)$(id).insertAdjacentHTML('beforeend','<i style="bottom:'+i*14+'px"></i>')
const pantalla=$('form').getContext('2d'),lupa=$('lupa').getContext('2d'),mesa=$('mesa').getContext('2d')
const cajas={inicio:[35,218,340,96],nav:[165,640,82,76],billetera:[43,388,326,63],
 monto:[36,101,340,88],recarga:[43,407,326,63],confirmada:[36,269,337,121],
 recibo:[15,315,382,77],volver:[16,528,380,63],saldo:[43,464,326,63]}
const detalles=[
 [15.9,'nav','EN LA BARRA INFERIOR','Abra Billetera','Está entre Mesas y Amigos'],
 [17.27,'billetera','BILLETERA','Recargue sus fichas','Busque el botón dorado'],
 [19.48,'monto','RECARGA GRATUITA','Otros 16 millones','Puede dejar la recarga para después'],
 [21.88,'recarga','UNA SOLA VEZ EN LA BETA','Confirme la recarga','Las fichas se abonan automáticamente'],
 [24.09,'confirmada','RECARGA CONFIRMADA','¡Ya se acreditaron!','Recibió su única recarga de la beta'],
 [25.55,'recibo','RECIBO DE LUNA','Saldo actualizado','16 millones iniciales más 16 de recarga'],
 [31,'saldo','ENVIAR FICHAS','Hasta 50.000 fichas','Un solo envío por jugador en la beta']
]
const botones=[[17.07,'nav'],[19.24,'billetera'],[23.85,'recarga'],[30.68,'volver']]
const horizontal=[[12.98,'mesa',[24,8,48,48],'Abra el menú de la mesa'],[14.24,'menu',[25,311,254,48],'Toque «Abandonar partida»'],[15.52,'salida',[449,243,250,50],'Confirme con «Sí, salir»']]
const pos=(x,y,s=1,rot=0)=>'translate('+x+'px,'+y+'px) scale('+s+') rotate('+rot+'deg)'
const cifras=n=>String(n).replace(/\B(?=(\d{3})+(?!\d))/g,'.')
function animar(t){
 const p=(a,b)=>clamp((t-a)/(b-a)),e=(a,b)=>.5-.5*Math.cos(Math.PI*p(a,b)),ventana=(a,b)=>e(a,a+.25)*(1-e(b-.22,b))
 const frase=guion.find(([a,b])=>t>=a&&t<b)
 if(frase)$('sub').innerHTML='<span>'+frase[2]+'</span>'+frase[3]
 $('sub').style.opacity=frase?1:0
 const demo=ventana(11.68,16.08)
 put('marca',1-demo)
 put('pie',1-demo)
 // Primero, bienvenida. Después, la misma pila junto a la recarga independiente.
 const segunda=t>=26.96,entrada=segunda?26.96:0
 const aparece=segunda?ventana(26.96,31.12):ventana(0,6.04)
 put('premio',aparece,pos(0,24*(1-e(entrada,entrada+.36))))
 $('motivo').textContent=segunda?'SALDO DE LUNA':'BIENVENIDA AUTOMÁTICA'
 $('leyenda').textContent='fichas de prueba'
 $('nota').textContent=segunda?'16 millones + 16 millones':'Al completar su registro'
 const suma=segunda?e(27.57,28.52):e(.09,2.43)
 $('valor').textContent=cifras((segunda?16000000:0)+Math.floor(suma*160)*100000)
 put('valor',segunda?1:p(.05,.28),pos(0,0,1+.035*Math.sin(Math.PI*p(segunda?28.72:2.55,segunda?29.2:3.03))))
 const brillo=p(segunda?28.48:2.43,segunda?29.5:3.45)
 $('valor').style.backgroundImage='linear-gradient(105deg,#e8af49 '+(brillo*140-41)+'%,#fff6c0 '+(brillo*140-21)+'%,#f5bf5e '+(brillo*140+2)+'%)'
 const distancia=segunda?132*e(27.19,27.8):0
 for(const [index,id] of ['verde','rojo'].entries()){
  put(id,index&&!segunda?0:1,pos(index?distancia:-distancia,0))
  todos('#'+id+' i').forEach((chip,i)=>{
   const a=(index?27.53:.12)+i*.105,q=p(a,a+.35)
   put(chip,clamp(q*3-.5),pos(0,-60*(1-ease(q))-Math.sin(q*Math.PI*3)*12*(1-q),1,13*(1-q)))
  })
 }
 put('reglas',ventana(5.8,11.95),pos(0,25*(1-e(5.79,6.34))))
 put(document.querySelector('#reglas .oro'),p(6.28,6.92),pos(0,0,.76+.24*ease(p(6.25,7.18))))
 put(document.querySelector('#reglas em'),p(6.28,6.92))
 put(document.querySelector('#reglas>div:last-child'),p(5.9,6.14),pos(0,-207*(1-e(6.1,6.72))))
 // El ejemplo de salida pertenece a Toño. Luna aún no ha gastado fichas.
 put('ejemplo',demo,pos(0,0,.93+.07*demo))
 const [momento,escena,rect,cartel]=horizontal.find(([a])=>t<a+.14)||horizontal[2]
 $('pasoMesa').textContent=cartel
 mesa.drawImage(fondos[escena],0,0)
 const [mx,my,mw,mh]=rect,r=1424/884
 Object.assign($('realce').style,{left:(mx-3)*r+'px',top:(my-3)*r+'px',width:(mw+6)*r+'px',height:(mh+6)*r+'px'})
 const pulso=clamp(1-Math.abs(t-momento)/.29)
 put('tacto',pulso*1.6,pos((mx+mw*.5)*r-50,(my+mh*.5)*r-50,.72+.38*e(momento-.15,momento+.23)))
 // Abrir el encuadre lo suficiente para que se vea la navegación inferior.
 const lejos=e(11.7,12.04)-.56*e(31,31.65)
 put('movil',1-demo,pos(460*demo,-35-36*lejos,1.05-.239*lejos))
 const foto=t<17.22?'inicio':t<19.44?'billetera':t<24.08?'previa':t<30.87?'confirmada':'saldo'
 pantalla.fillStyle='#0a0a0a';pantalla.fillRect(0,0,824,1560)
 const complementar=(otra,dy,q)=>{
  const sy=Math.round(dy*2*q)
  pantalla.drawImage(fondos[foto],0,sy,824,1280-sy,0,0,824,1280-sy)
  if(sy)pantalla.drawImage(fondos[otra],0,1280-2*dy,824,sy,0,1280-sy,824,sy)
  pantalla.drawImage(fondos[otra],0,1280,824,152,0,1280,824,152)
 }
 if(foto==='previa')complementar('recarga',169,e(19.49,19.96))
 else if(foto==='confirmada')complementar('recibo',218,e(25.3,25.81))
 else pantalla.drawImage(fondos[foto],0,0)
 const detalle=detalles.findLast(z=>z[0]<=t)||detalles[0]
 const [desde,clave,rotulo,titulo,consejo]=detalle
 const proximo=detalles.find(z=>z[0]>t)?.[0]||38
 $('rotulo').textContent=rotulo
 $('detalle').querySelector('h1').textContent=titulo
 $('consejo').textContent=consejo
 const mostrar=t>30.98?p(30.98,31.26):ventana(15.88,27.1)
 put('guia',mostrar)
 put('detalle',Math.min(p(desde,desde+.17),1-p(proximo-.12,proximo)),pos(0,21*(1-ease(p(desde,desde+.24)))))
 const zona=t<15.9?'inicio':t>=27&&t<30.27?'recibo':t>=30.27&&t<30.87?'volver':clave
 const [x,y,w,h]=cajas[zona],factor=520/412
 Object.assign($('foco').style,{left:(x-2)*factor+'px',top:115+(y-2)*factor+'px',width:(w+4)*factor+'px',height:(h+4)*factor+'px'})
 const quieto=!(t>19.22&&t<19.98||t>25.31&&t<25.83||t>30.87&&t<31.08)
 put('foco',quieto?.9+.09*Math.cos(t*8):0)
 const pulsacion=botones.find(([a])=>t>=a-.26&&t<a+.16)
 if(pulsacion){
  const [a,destino]=pulsacion,[u,v,b,c]=cajas[destino]
  put('dedo',Math.min(p(a-.26,a-.09),1-p(a+.02,a+.16)),pos((u+b/2)*factor-47,115+(v+c/2)*factor-47,.8+.5*e(a-.15,a+.14)))
 }else put('dedo',0)
 const acercar=clave==='nav'?[74,640,264,76]:cajas[clave]
 const [u,v,b,c]=acercar
 const fuente={nav:'inicio',monto:'recarga',confirmada:'confirmada',recibo:'recibo'}[clave]||clave
 const k=Math.min(1712/(b+8),440/(c+4))
 lupa.fillStyle='#071c14';lupa.fillRect(0,0,1712,440)
 lupa.drawImage(fondos[fuente],(u-4)*2,(v-2)*2,(b+8)*2,(c+4)*2,(1712-k*(b+8))/2,(440-k*(c+4))/2,k*(b+8),k*(c+4))
 if(clave==='nav'){
  lupa.strokeStyle='#ffe197';lupa.lineWidth=8;lupa.beginPath();lupa.roundRect(856-42*k,8,k*84,424,26);lupa.stroke()
 }
 todos('#brillos i').forEach((el,i)=>{
  const a=Math.max(0,Math.cos(3*(t+66)+i*1.83))**4
  put(el,a*.85,pos(0,0,.35+.72*a,15*(t+66)))
 })
}
const cursor={t:0}
const abonos=gsap.timeline({paused:true})
abonos.to(cursor,{t:37,duration:37,ease:'none',onUpdate:()=>animar(cursor.t)},0)
window.__timelines={abonos}
window.listo=Promise.all(Object.values(fondos).map(img=>img.decode())).then(()=>animar(0))
