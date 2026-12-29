// Composición final. Mantiene el paño, los adornos y las fuentes de la apertura.
window.montar=async function(tipo,guiones){
 const vertical=tipo!=='Final', W=vertical?1080:1920,H=vertical?1920:1080
 const canvas=document.createElement('canvas');canvas.width=W;canvas.height=H
 const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true})
 const banco={},marfil='#fff3d6',oro='#f4cb77',verde='#053e2d',carbon='#090e0a',crema='#f5efe2'
 const URL='primerariveradalos4ases.com'
 const archivos={logo:'assets/logo.svg',qr:'assets/qr.png',portada:'assets/portada.png',icon:'campana/icono.png',dorso:'campana/dorso.svg'}
 const ases=['oros','copas','espadas','bastos'].map(p=>'01-'+p)
 for(const a of ases)archivos[a]='assets/'+a+'.webp'
 for(const a of ['05-copas','02-espadas','04-copas','07-bastos','06-copas','03-oros','03-espadas'])archivos[a]='campana/'+a+'.webp'
 function grupo(prefijo,dir,nombres){for(const n of nombres.split(' '))archivos[prefijo+n]=dir+'/capturas/'+n+'.png'}
 grupo('','campana','inicio mesas espera listos pique cuatro ficha subir bajada botar guerra cantar revelar problema escribir ayuda nota0 nota1 nota2 nota3 nota4 escuchar enviado')
 grupo('a','amigos','respuesta')
 if(vertical){
  grupo('r','registro','datos fullName nickname phone avatar foto adult terms codigo sms clave pin repetir inicio')
  grupo('b','abonos','inicio billetera recarga recibo saldo')
  grupo('a','amigos','amigos apodo8 resultado enviada avisado aceptar aceptada lista invitado texto')
 }
 await Promise.all(Object.entries(archivos).map(async ([id,path])=>{const im=new Image();im.src=path;await im.decode();banco[id]=im}))
 await Promise.all(['700 48px A','800 48px A','italic 700 48px A','650 48px S','750 48px S'].map(x=>document.fonts.load(x)))
 const clamp=x=>Math.max(0,Math.min(1,x)),s=(a,b,t)=>clamp((t-a)/(b-a)),e=(a,b,t)=>.5-.5*Math.cos(Math.PI*s(a,b,t)),out=x=>1-(1-clamp(x))**3
 const im=k=>typeof k==='string'?banco[k]:k
 function state(fn){ctx.save();fn();ctx.restore()}
 function alpha(q,fn){if(q>0)state(()=>{ctx.globalAlpha*=clamp(q);fn()})}
 function trans(x,y,k,r,fn){state(()=>{ctx.translate(x,y);ctx.scale(k,k);ctx.rotate(r);fn()})}
 function round(x,y,w,h,r=14){ctx.beginPath();ctx.roundRect(x,y,w,h,r)}
 function box(x,y,w,h,r,c,stroke,lw=2){
  round(x,y,w,h,r);if(c){ctx.fillStyle=c;ctx.fill()}if(stroke){ctx.lineWidth=lw;ctx.strokeStyle=stroke;ctx.stroke()}
 }
 function clip(x,y,w,h,r,fn){state(()=>{round(x,y,w,h,r);ctx.clip();fn()})}
 function img(k,x,y,w,h){ctx.drawImage(im(k),x,y,w,h??w*im(k).height/im(k).width)}
 function txt(a,x,y,size,style='700 S',color=marfil,wide=1850,align='center'){
  const family=style.slice(-1)
  ctx.font=style.slice(0,-1)+size+'px '+family
  ctx.textAlign=align;ctx.textBaseline='middle';ctx.fillStyle=color
  ctx.fillText(a,x,y,wide)
 }
 function gold(a,x,y,sz,max){
  const g=ctx.createLinearGradient(x,y-sz*.49,x,y+sz*.49)
  g.addColorStop(0,'#fff5c9');g.addColorStop(.5,'#fdd67c');g.addColorStop(1,'#e19d3f')
  state(()=>{ctx.shadowColor='#0008';ctx.shadowBlur=9;ctx.shadowOffsetY=6;txt(a,x,y,sz,'850 A',g,max)})
 }
 function light(x,y,w,h,r=14){
  state(()=>{ctx.shadowColor='#f6b335';ctx.shadowBlur=17;box(x,y,w,h,r,null,'#ffe28c',5)})
 }
 function tap(x,y,t,k=1){
  if(t<-.28||t>.34)return
  const pulse=s(-.22,.32,t)
  alpha(Math.sin(pulse*Math.PI)**.5,()=>trans(x,y,k,0,()=>{
   box(-18,-18,36,36,18,'#ffbe29','#fff',5)
   const radius=27+39*pulse
   box(-radius,-radius,2*radius,2*radius,radius,'#ffcb432d','#ffdb7c',5)
  }))
 }
 function sub(t){
  const cue=guiones[tipo].find(c=>t>=c[0]&&t<c[1]);if(!cue)return
  const [,,actor,line]=cue
  if(!vertical){
   const width=Math.min(1720,Math.max(520,line.length*24+204))
   box((W-width)/2,943,width,94,23,'#040909f7','#856d3e',1.4)
   txt(actor,(W-width)/2+92,990,43,'italic 700 A',oro,135)
   txt(line,W/2+74,991,46,'650 S','#fffaf0',width-216)
  }else{
   const words=line.split(' '),height=1608
   let a='',b=''
   ctx.font='650 59px S'
   for(const word of words){if(!b&&ctx.measureText((a+' '+word).trim()).width<907)a=(a+' '+word).trim();else b=(b+' '+word).trim()}
   box(48,height,984,180,28,'#060b09f5','#977541',2)
   txt(a,540,height+(b?57:90),59,'650 S',marfil,915)
   if(b)txt(b,540,height+124,59,'650 S',marfil,915)
  }
 }
 const base=document.createElement('canvas');base.width=W;base.height=H
 const b=base.getContext('2d')
 if(vertical){b.translate(W,0);b.rotate(Math.PI/2)}
 b.drawImage(document.getElementById('pano'),0,0);b.drawImage(document.getElementById('luces'),0,0)
 function fondo(t){
  img(base,0,0,W,H)
  for(let i=0;i<13;i++)alpha(.56*Math.max(0,Math.cos(3*t+2*i))**4,()=>{
   const x=i%2?W-47:47,y=104+i*(H-173)/13
   const g=ctx.createRadialGradient(x,y,0,x,y,55);g.addColorStop(0,'#fff7c7');g.addColorStop(.22,'#f9c34f9a');g.addColorStop(1,'#ef9d2000')
   ctx.fillStyle=g;ctx.fillRect(x-55,y-55,110,110)
  })
 }
 function marca(){
  if(vertical){img('logo',79,65,146,146);txt('Primera Riverada',231,119,56,'750 A',marfil,448,'left');txt('Los 4 Ases',232,175,50,'italic 750 A',oro,366,'left');txt('BETA 1   ·   +18',860,147,38,'750 S',oro,282)}
  else{img('logo',103,88,144,144);txt('Primera Riverada',264,155,51,'700 A',marfil,389,'left');txt('Los 4 Ases',650,155,51,'italic 700 A',oro,235,'left')}
 }
 function legal(){
  if(vertical)txt('+18   ·   Fichas de prueba sin valor en dinero',540,1552,41,'670 S',marfil,925)
  else txt('Solo para mayores de 18 años   ·   Fichas sin valor en dinero',119,897,31,'550 S','#eadcbb',962,'left')
 }
 function qr(x,y,d){
  state(()=>{box(x-9,y-9,d+18,d+18,6,carbon,oro,3);ctx.imageSmoothingEnabled=false;img('qr',x,y,d,d)})
 }
 function tarjeta(k,x,y,w,rad=0,flip=1){
  trans(x,y,1,rad,()=>{ctx.scale(Math.max(.025,Math.abs(flip)),1);ctx.shadowColor='#0008';ctx.shadowOffsetY=11;ctx.shadowBlur=18
   img(flip<0?'dorso':k,-w/2,-w*.766,w,w*1.532)
  })
 }
 function abanico(t,x,y,ancho,cartas=ases){
  cartas.forEach((id,i)=>{
   const j=i-1.5,q=out((t-i*.096)/.63)
   if(q>0)tarjeta(id,x+j*ancho*.55+370*(1-q),y+j*j*ancho*.067+268*(1-q),ancho,j*.285+1.33*(1-q),Math.cos(Math.PI*(1-q)))
  })
 }
 function recorte(k,x,y,w,h,caja,ancho=412){
  const foto=im(k),f=foto.width/ancho,[sx,sy,sw,sh]=caja
  ctx.drawImage(foto,sx*f,sy*f,sw*f,sh*f,x,y,w,h)
 }
 function telefono(k,x,y,w,scroll=0,highlight=null,delay=10,rotate=0){
  const r=w/412
  trans(x+w/2,y+388*r,r,rotate,()=>{
   ctx.translate(-206,-388)
   box(-12,-12,436,800,47,'#0b0a09','#dbb77a',4)
   clip(0,0,412,776,39,()=>{
    box(0,0,412,776,0,'#101111')
    if(typeof k==='function')k()
    else{
     img(k,0,60-scroll,412)
     box(0,0,412,60,0,'#fff')
     box(11,12,390,39,19,'#ecf1f5')
     txt(URL,197,32,22,'660 S','#202d37',325)
     txt('⋮',373,32,25,'700 S','#263135')
    }
    if(highlight){
     const [xx,yy,ww,hh]=highlight
     state(()=>{ctx.shadowColor='#ffd464';ctx.shadowBlur=16;box(xx-2,yy+58-scroll,ww+4,hh+4,11,null,'#ffd76c',3.5)})
     tap(xx+ww/2,yy+60+hh/2-scroll,delay,.69)
    }
   })
  })
 }
 function ampliar(k,caja,x,y,w,h,ancho=412){
  const scale=Math.min((w-16)/caja[2],(h-16)/caja[3]),dw=caja[2]*scale,dh=caja[3]*scale
  box(x,y,w,h,26,'#100d09','#d5ad60',3)
  clip(x+6,y+6,w-12,h-12,22,()=>recorte(k,x+(w-dw)/2,y+(h-dh)/2,dw,dh,caja,ancho))
 }
 function rotulo(palabra,titulo,detalle){
  txt(palabra,121,302,37,'740 S',oro,924,'left')
  box(120,341,906,2,0,'#ca9f56')
  txt(titulo,116,433,91,'780 A',marfil,955,'left')
  txt(detalle,121,538,47,'610 S',oro,960,'left')
 }
 function guia(t,k,txts,caja,tapTime,desde=0,crop=null){
  marca();legal();const q=out((t-desde)/.32)
  trans(0,17*(1-q),1,0,()=>rotulo(...txts))
  telefono(k,1235,98,432,0,caja,t-tapTime)
  if(crop||caja)ampliar(k,crop||caja,120,613,879,205)
 }
 function mesaVista(t,k,titulo,focus=null,tapTime=0){
  const w=1470,h=w*420/884,x=(1920-w)/2,y=197
  box(276,75,1368,111,19,'#071c14ee')
  txt(titulo,960,130,65,'740 A',oro,1302)
  box(x-12,y-12,w+24,h+24,35,'#100d0a','#bf995b',4)
  clip(x,y,w,h,22,()=>img(k,x,y,w,h))
  if(focus){
   const [a,b,c,d]=focus,r=w/884
   light(x+a*r,y+b*r,c*r,d*r)
   tap(x+(a+c/2)*r,y+(b+d/2)*r,t-tapTime)
  }
 }
 function sistema(iphone,paso){
  const a=iphone?'#0876eb':'#0b57d0'
  img('portada',0,0,412)
  if(iphone){
   box(0,658,412,118,0,'#f4f4f7');txt(URL,206,685,20,'600 S','#1b1d1f')
   txt('‹       ›                ▤       ⧉',206,738,34,'500 S',a)
   box(194,728,27,24,4,null,a,2);txt('↑',208,725,36,'600 S',a)
  }else{
   box(0,0,412,60,0,'#fff');txt(URL,190,32,21,'600 S','#29343f')
   txt('⋮',372,31,32,'780 S','#1e1e1e')
  }
  if(paso===0)return
  box(0,0,412,776,0,'#0007')
  if(paso===3){
   box(0,0,412,776,0,verde);img('icon',145,235,122,122);txt('4 Ases',206,395,38,'680 S',marfil);return
  }
  if(paso===1){
   if(iphone){
    box(5,267,402,529,27,'#f2f2f7')
    img('icon',23,290,57,57);txt('Primera Riverada',100,308,22,'710 S','#111',260,'left');txt(URL,100,335,17,'500 S','#54575e',276,'left')
    ;['Copiar','Añadir a favoritos','Añadir a pantalla de inicio','Buscar en la página'].forEach((v,i)=>{
      box(16,382+i*71,380,68,8,'#fff');txt(v,32,417+i*71,23,'550 S','#131414',333,'left')
    })
    txt('⊞',363,559,30,'600 S','#222')
   }else{
    box(63,16,342,486,21,'#f3f6fc')
    ;['Nueva pestaña','Historial','Descargas','Marcadores','Compartir…','Instalar aplicación','Configuración'].forEach((v,i)=>txt(v,93,60+i*66,24,'530 S','#101a25',290,'left'))
   }
  }else{
   box(18,235,376,268,26,iphone?'#fafafa':'#f1f5fa')
   txt(iphone?'Añadir a inicio':'Instalar aplicación',206,282,28,'690 S','#172330')
   img('icon',53,324,65,65);txt('4 Ases',144,342,23,'650 S','#171b22',213,'left')
   txt(URL,143,372,16,'500 S','#374152',215,'left')
   txt('Cancelar',126,450,22,'560 S',a);txt(iphone?'Agregar':'Instalar',292,450,23,'730 S',a)
  }
 }
 function instalar(t,ios){
  const dt=t-(ios?74:66),step=dt<2.72?0:dt<4.97?1:dt<6.61?2:3
  const labels=ios?['Compartir','Añadir a pantalla de inicio','Agregar','4 Ases']:['Menú de Chrome','Instalar aplicación','Instalar','4 Ases']
  const points=ios?[[185,651,47,48],[18,465,375,68],[232,360,119,54],[141,172,130,132]]:[[349,-50,48,44],[73,299,317,62],[232,360,119,54],[141,172,130,132]]
  const view=()=>sistema(ios,step)
  const rel=dt-[2.48,4.75,6.42,9][step]
  if(vertical){telefono(view,284,370,512,0,points[step],rel);txt(labels[step],540,1404,54,'700 S',marfil,905);return}
  marca();legal();rotulo(ios?'IPHONE  /  SAFARI':'ANDROID  /  CHROME',labels[step],['Abra el juego en su navegador',ios?'Deslice hacia arriba si no la ve':'También puede decir «Añadir a inicio»','Confirme en la ventana','Abra el juego con un toque'][step])
  telefono(view,1235,100,432,0,points[step],rel)
  img('icon',124,617,145,145)
  txt('Instalación opcional',311,655,56,'740 A',marfil,705,'left')
  txt('Los menús varían según el teléfono.',311,730,37,'570 S',oro,721,'left')
 }
 function cierre(t){
  recta(t);qr(1255,205,468)
  txt('Escanee para entrar',1489,750,53,'720 S',marfil,650)
  txt('Gratis   ·   +18   ·   Cupos limitados',1489,820,34,'660 S',oro)
  txt(URL,595,817,58,'680 S',oro,1000)
  txt('Fichas de prueba sin valor en dinero',595,880,35,'620 S',marfil)
 }
 function recta(t){
  abanico(t,591,278,205)
  txt('PRIMERA RIVERADA   ·   LOS 4 ASES',594,522,43,'750 S',oro)
  gold('La Primera de siempre.',598,612,93,1000)
  txt('Ahora en su celular.',600,713,86,'italic 740 A',marfil,1000)
 }
 function horizontal(t){
  if((t>=22.97&&t<28.03)||(t>=32.35&&t<34.04)||(t>=46.51&&t<49.12))box(254,117,1412,143,24,"#041911ed")
  if(t<3.18)guia(t,'inicio',['INICIO','Jugar ahora','Desde Inicio, abra la lista de mesas'],t<1.48?[0,640,82,76]:[43,329,326,63],t<1.48?1.1:2.78,0,t<1.48?[0,640,255,76]:null)
  else if(t<5.13)guia(t,'mesas',['MESAS','Los Ases','Elijan la mesa que acordaron'],[37,270,328,65],9,3.18,[35,255,343,80])
  else if(t<11.96)guia(t,'mesas',['PARA SENTARSE','Entrada mínima','El saldo requerido no se descuenta'],[37,319,115,94],18,5.13,[36,310,232,105])
  else if(t<17.83)guia(t,'mesas',['PRIMERA APUESTA','Pique mínimo','En Los Ases empieza en 5.000 fichas'],t<16?[144,320,94,90]:[43,458,326,65],16.86,11.96,t<16?[37,312,225,96]:null)
  else if(t<19){
   const q=e(17.83,18.96,t)
   txt('Gire el celular',960,147,70,'720 A',oro)
   trans(960,545,.71+.33*q,-Math.PI*.5*(1-q),()=>{
    box(-692,-337,1384,674,47,'#0a0b0c','#e4c888',5)
    clip(-667,-317,1334,634,28,()=>img('espera',-667,-317,1334,634))
   })
  }else if(t<21.06)mesaVista(t,'espera','Toque «Estoy listo»',[26,320,366,56],20.84)
  else if(t<22.97)mesaVista(t,'listos','Todos listos   ·   Comienza el reparto')
  else if(t<26.24){
   txt('¿Quién empieza?',960,184,89,'750 A',oro)
   ;['06-copas','03-espadas','03-oros'].forEach((id,i)=>{
    const q=out((t-22.95-i*.34)/.59),x=460+500*i
    if(q>0)tarjeta(id,x,496+(1-q)*330,251,(i-1)*.09,q*2-1)
    txt(['Luna','Cata','Toño'][i],x,787,66,'740 A',marfil)
   })
   alpha(e(24,24.32,t),()=>{light(1310,284,300,428,22);txt('Primer oro   ·   Toño es La Mano',960,881,47,'700 S',oro)})
  }else if(t<28.03){
   txt('El pique empieza con dos cartas',960,196,76,'770 A',oro)
   ;['01-oros','05-copas'].forEach((id,i)=>{
    const q=out((t-26.24-.28*i)/.54)
    if(q)tarjeta(id,776+363*i+600*(1-q),548,310,(i-.5)*.22,q*2-1)
   })
   txt('Las cartas de Luna',960,870,54,'650 S',marfil)
  }else if(t<32.35)mesaVista(t,'pique',t<30?'Toño fija el pique en 5.000':'Luna va con 5.000   ·   Cata pasa',t<30?[536,148,154,74]:[662,363,218,50],31.59)
  else if(t<34.04){
   txt('Toño y Luna completan cuatro cartas',960,202,72,'770 A',oro)
   abanico(t-32.3,960,502,280,['01-oros','05-copas','02-espadas','04-copas'])
   txt('Cata espera la próxima mano',960,855,51,'650 S',marfil)
  }else if(t<36.8)mesaVista(t,'cuatro','IR   ·   Igualar las 5.000 de Toño',[671,362,110,51])
  else if(t<38.29)mesaVista(t,'cuatro','Subir   ·   Elija la ficha de 10.000',[176,276,54,52],38.1)
  else if(t<39.24)mesaVista(t,'ficha','Toque el signo +',[173,221,51,51],39.1)
  else if(t<40.85)mesaVista(t,'subir','Confirme con «IR! 10.000»',[660,363,118,51],40.2)
  else if(t<46.51)mesaVista(t,'bajada',t<42.55?'Toño iguala   ·   10.000 cada uno':'5.000 + 10.000   ·   Le quedan 85.000',[4,332,264,36])
  else if(t<49.12){
   txt('La Bajada   ·   ¿Qué palo falta?',960,178,79,'760 A',oro)
   ;['01-oros','05-copas','02-espadas','04-copas'].forEach((id,i)=>{
    tarjeta(id,408+i*368,488,267)
    txt(['Oros','Copas','Espadas','Copas'][i],408+i*368,788,62,'710 A',i%2?oro:marfil)
   })
   alpha(pulse(t,47.53),()=>txt('Hay dos copas',960,872,50,'650 S',oro))
  }else if(t<51.23)mesaVista(t,'bajada','Toque el cuatro de copas',[621,268,101,145],51.1)
  else if(t<52.78)mesaVista(t,'botar','Cambie una carta',[769,361,112,55],52.45)
  else if(t<54.74){
    const q=out((t-52.78)/.65)
    tarjeta('07-bastos',612+490*(1-q),510,376,.37*(1-q)-.09,2*q-1)
    alpha(q,()=>{gold('¡Siete de bastos!',1265,452,85,713);txt('Ya tiene los cuatro palos',1265,573,49,'630 S',marfil,675)})
  }else if(t<58.03)mesaVista(t,'guerra','Guerra   ·   Ambos pasan sin apuesta pendiente',[776,363,101,50],57.25)
  else if(t<62.33)mesaVista(t,'cantar',t<59.86?'Toño declara «No Tengo Juego»':'Una carta de cada palo   ·   ¡Primera!',[746,362,134,55],61.13)
  else if(t<66)mesaVista(t,'revelar','Luna gana con Primera   ·   64 puntos',[87,103,348,222])
  else if(t<82)instalar(t,t>=74)
  else if(t<83.65)mesaVista(t,'espera','¿Algo falló?',[85,4,117,62],83.41)
  else if(t<85.71)mesaVista(t,'problema','Elija un motivo o márquelo para después',[185,101,516,65])
  else if(t<88)mesaVista(t,'escribir','Escriba lo ocurrido y toque «Enviar»',[185,341,516,66],87.5)
  else if(t<89.6)guia(t,'inicio',['FUERA DE LA MESA','Contar un problema','Desde Inicio puede enviar una nota'],[253,21,145,66],88.75,88)
  else if(t<93.48){
    guia(t,'ayuda',['NOTA DE VOZ','Grabar audio','Hasta dos minutos por mensaje'],t<90.43?[22,181,368,59]:[22,399,370,62],91.65,89.6)
    if(t>91.89)trans(1235,98,432/412,0,()=>{
      box(15,210,382,250,24,'#fcfcfd','#dfdfdf');txt('¿Permitir el micrófono?',206,284,25,'700 S','#1b292c',345)
      txt('Solo mientras usa el sitio',206,351,23,'660 S','#1253a0',333);txt('No permitir',206,417,21,'590 S','#39474d')
      tap(206,352,t-92.96,.75)
    })
  }else if(t<99.08){
   const k='nota'+Math.min(4,Math.max(0,Math.floor(t-93.71)))
   guia(t,k,['EJEMPLO DE REPORTE','Cuente qué pasó','Evite compartir claves o datos privados'],[23,634,366,61],98.85,93.48,[22,582,368,115])
   box(113,606,896,225,29,'#081914','#cfad65')
   for(let i=0;i<59;i++){
    const m=t>94&&t<96.95?12+90*Math.abs(Math.sin(i*10+t*9)*Math.cos(t*4+i*.7)):8
    box(152+i*14,695-m/2,7,m,4,i/59<(t-93.45)/5?oro:'#987345')
   }
   txt('00:0'+Math.min(4,Math.max(0,Math.floor(t-93.71)))+'   /   02:00',565,780,39,'680 S',marfil)
  }else if(t<101.25)guia(t,'escuchar',['REVISE SU NOTA',t<100.23?'Escuche el audio':'Enviar audio','Puede volver a grabar si lo necesita'],t<100.23?[22,392,366,63]:[22,632,368,67],t<100.23?99.7:101.03,99.08)
  else if(t<102.09)guia(t,'enviado',['REPORTE ENVIADO','Guarde la referencia','Ejemplo de confirmación'],[16,587,372,100],0,101.25)
  else cierre(t-102.09)
 }
 const pulse=(t,a)=>e(a,a+.25,t)
 window.dibujar=(t,modo)=>{
  fondo(t)
  if(modo==='portada')miniatura(t)
  else{
   if(vertical)redes(t)
   else horizontal(t)
   sub(t)
  }
  return canvas.toDataURL('image/jpeg',modo==='portada'?.99:.947).split(',')[1]
 }
}
