// Reloj local de los 75 segundos que siguen al tutorial.
function preguntas(t){
 const centro=616,izq=116
 const band=(tag,head,subt)=>{
  txt(tag,izq,156,38,'750 S',oro,930,'left')
  box(izq,195,989,2,0,'#be9655')
  txt(head,izq,276,79,'780 A',marfil,982,'left')
  txt(subt,izq,367,49,'630 S',oro,982,'left')
 }
 function nombre(i){return 'LAS PREGUNTAS DE LUNA     /     0'+i+'   DE   05'}
 function foco(key,rect,focus,instante,alto=389,ancho=967,y=445){
  const [a,b,w,h]=rect,ratio=Math.min((ancho-20)/w,(alto-18)/h)
  const x=centro-ancho/2
  box(x,y,ancho,alto,30,'#11100ce8','#cdac6a',3)
  const x0=centro-w*ratio/2,y0=y+alto/2-h*ratio/2
  clip(x+8,y+8,ancho-16,alto-16,22,()=>recorte(key,x0,y0,w*ratio,h*ratio,rect))
  if(focus){
   const [l,u,r,d]=focus,xx=x0+(l-a)*ratio,yy=y0+(u-b)*ratio
   alpha(.78+.2*Math.sin(t*5),()=>light(xx,yy,r*ratio,d*ratio,15))
   tap(xx+r*ratio/2,yy+d*ratio/2,t-instante,1.32)
  }
 }
 function placa(){
  qr(1255,205,468)
  txt('Escanee para entrar',1489,750,53,'720 S',marfil,650)
  txt('Gratis   ·   +18   ·   Fichas de prueba',1489,820,34,'660 S',oro,612)
  txt(URL,1489,890,36,'650 S',marfil,634)
 }
 const tiempos=[0,10,24,39,53,65,75]
 const idx=tiempos.findLastIndex(a=>a<=t)
 const desde=tiempos[idx],fin=tiempos[idx+1]??75,u=t-desde
 if(t<.54)alpha(1-e(.03,.52,t),()=>{recta(9);txt(URL,595,817,58,'680 S',oro,1000)})
 if(t>=.45&&t<65){
  const entrada=e(desde,desde+.42,t)*(idx===0?e(.43,.78,t):1)
  const salida=e(fin-.28,fin,t)
  alpha(entrada*(1-salida),()=>trans(0,(1-entrada)*32-22*salida,1,0,()=>{
   if(idx===0){
    txt(nombre(1),centro-70,154,35,'740 S',oro,925)
    txt('¿Cuánto hay que poner?',centro-10,268,80,'750 A',marfil,980)
    abanico(u-.6,centro,492,185)
    alpha(e(3.59,4.06,t),()=>trans(centro,731,1+.12*Math.sin(Math.PI*s(3.65,4.36,t)),0,()=>{
     gold('¡Ni un peso!',0,0,116,943)
    }))
    txt('Beta gratis para mayores de edad',centro,832,45,'600 S',marfil,969)
   }else if(idx===1){
    band(nombre(2),'¿Puedo practicar?',u<5.7?'En Inicio, toque «Conoce Mesa Primera»':'Practique sin gastar fichas ni cupos')
    if(u<5.7)foco('qinicio',[1,38,410,155],[16,97,380,79],15.48)
    else if(u<11)foco('qpracticar',[0,237,412,169],null,0)
    else foco('qmano',[1,215,410,169],null,0)
   }else if(idx===2){
    band(nombre(3),'¿Llegaron mis fichas?',u<7.22?'En Inicio, busque «Últimos movimientos»':u<9.78?'Toque el movimiento':'Revise el recibo y el estado del abono')
    if(u<7.22)foco('qinicio',[1,807,410,192],[330,822,68,47],30.96)
    else if(u<9.78)foco('qhistorial',[1,229,410,177],[12,287,388,105],33.48)
    else foco('qmovimiento',[0,302,412,168],null,0)
   }else if(idx===3){
    band(nombre(4),'¿Cuánto me queda?','Límite de 100.000 fichas por jugador y mano')
    const r=out((u-1.34)/.96),f=out((u-4.76)/.62)
    gold('80.000',366,533,107,450)
    txt('Ya jugadas',366,628,45,'620 S',marfil,420)
    alpha(f,()=>{gold('20.000',857,533,107,434);txt('Si tiene saldo',857,628,45,'620 S',marfil,420)})
    for(let i=0;i<10;i++){
     const lit=i<8, on=clamp((lit?r*8-i:f*2-i+8)*1.6)
     const color=lit?'#e7b552':'#65dfb3'
     box(140+96*i,715,82,82,12,'#071d16','#a78c56',2)
     alpha(on,()=>{box(145+96*i,720,72,72,9,color);txt('10 mil',181+96*i,757,25,'790 S','#061913',64)})
    }
    if(u>9.95)alpha(e(9.95,10.22,u),()=>foco('qacierto',[0,581,412,127],null,0,310,974,490))
   }else{
    band(nombre(5),'¿Cómo va mi reporte?',u<6.24?'Guarde el número de referencia':u<8.12?'En Soporte, abra «Mis reclamos»':'Busque su referencia y consulte el estado')
    if(u<6.24)foco('enviado',[0,565,412,146],null,0)
    else if(u<8.12)foco('qsoporte',[0,331,412,168],[23,359,367,115],60.81)
    else foco('qreclamos',[0,6,412,192],null,0)
   }
  }))
  txt('Solo para mayores de 18 años   ·   Fichas sin valor en dinero',centro,896,34,'570 S','#f6e9cf',980)
 }else if(t>=65){
  const q=e(65,65.35,t),c=e(70.13,70.62,t)
  abanico(u,592,275,208)
  alpha(q,()=>txt('PRIMERA RIVERADA   ·   LOS 4 ASES',598,523,44,'750 S',oro))
  alpha(q*(1-c),()=>{
   gold('Las fichas las ponemos',599,619,83,1005)
   gold('nosotros.',599,716,97,951)
   alpha(e(67.84,68.34,t),()=>txt('¡La jugada la pone usted!',599,824,66,'italic 730 A',marfil,980))
  })
  alpha(c,()=>{
   gold('La Primera de siempre.',598,610,93,1000)
   txt('Ahora en su celular.',600,713,86,'italic 740 A',marfil,1000)
   txt('Fichas de prueba sin valor en dinero',600,836,41,'640 S',oro,990)
  })
  if(t>74.24)for(let i=0;i<4;i++){
   const p=clamp((t-74.24-.072*i)/.52)
   if(p>0&&p<1)tarjeta(ases[i],1460-1870*p,1370-1730*p,326,2.2*p+.1*i,Math.cos(p*Math.PI))
  }
 }
 placa()
}
