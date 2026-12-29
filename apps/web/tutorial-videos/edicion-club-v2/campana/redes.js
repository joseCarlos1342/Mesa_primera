// Se incorpora dentro de montar, con los mismos recursos que la versión horizontal.
function titulo(a){gold(a,540,277,81,942)}
function pie(a){txt(a,540,1421,52,'700 S',oro,942)}
function celular(t,k,encabezado,abajo,caja,toque,scroll=0){
 titulo(encabezado)
 telefono(k,284,365,512,scroll,caja,t-toque)
 pie(abajo)
}
function mesa(t,k,a,frase,caja,tapTime){
 titulo(a)
 box(54,391,972,482,40,'#070b08','#f9db97',4)
 clip(72,410,936,445,26,()=>img(k,72,410,936,445))
 const [x,y,w,h]=caja,m=936/884
 light(72+x*m,410+y*m,w*m,h*m,8)
 tap(72+(x+w*(k==='pique'?.25:.5))*m,410+(y+h/2)*m,t-tapTime)
 ampliar(k,caja,101,969,878,315,884)
 pie(frase)
}
function oferta(t){
 titulo('¡Beta 1 abierta!')
 abanico(t,540,604,267)
 gold('32 MILLONES',540,963,148,945)
 txt('DE FICHAS DE PRUEBA',540,1092,69,'790 S',marfil,907)
 box(174,1182,732,3,1,oro)
 txt('16 millones + 16 millones',540,1266,51,'650 S',marfil,940)
 pie('Participe gratis')
}
function entrada(t){
 titulo('Entre desde su celular')
 telefono('portada',334,562,412,0,[24,375,255,58],10)
 box(50,358,980,135,64,'#fff8e8','#f1c057',4)
 const contenido=URL.slice(0,Math.floor(URL.length*s(3.47,5.26,t)))
 txt(contenido+(t<5.29?'|':''),540,429,57,'720 S','#0d2417',923)
 pie('Escriba la dirección en su navegador')
}
function bono(t,extra){
 const k=extra?'brecarga':'binicio'
 titulo(extra?'Otros 16 millones':'16 millones')
 telefono(k,296,360,488,0,extra?[43,407,326,63]:[43,261,326,39],8)
 box(95,1199,890,136,26,'#0d281c','#f5d084',4)
 gold('+16.000.000',540,1266,102,823)
 pie(extra?'Una recarga gratis en toda la beta':'Al completar su registro')
}
function despedida(t,frase){
 titulo('¡Beta 1 abierta!')
 abanico(t+.65,540,509,191)
 qr(291,737,498)
 txt(URL,540,1321,56,'700 S',marfil,966)
 pie(frase)
}
function primera(t){
 titulo('¡Tengo Primera!')
 abanico(t,540,682,305,['01-oros','05-copas','02-espadas','07-bastos'])
 txt('Oros, copas, espadas y bastos',540,1089,62,'750 A',marfil,917)
 gold('64 puntos',540,1236,119,905)
 pie('Una carta de cada palo')
}
function redes(t){
 marca()
 legal()
 txt('Sin depósitos, retiros ni premios en dinero',540,1835,39,'610 S',marfil,932)
 if(tipo==='Teaser'){
  if(t<4.04)oferta(t)
  else if(t<6.37)bono(t,false)
  else if(t<9.21)bono(t,true)
  else despedida(t-9.21,t<12.6?'¡La mesa está lista!':'Solo falta usted')
  return
 }
 if(tipo==='Anuncio'){
  if(t<4.06)oferta(t)
  else if(t<7.18)bono(t,false)
  else if(t<10.04)celular(t,'portada','Cree su cuenta','Registro gratuito',[22,372,258,62],9.65)
  else if(t<12.62)celular(t,'bbilletera','Billetera','Fuera de la mesa',[43,388,326,63],12.42)
  else if(t<15.94)bono(t,true)
  else if(t<19.05)mesa(t,'pique','¿Va o pasa?','El pique de Toño es de 5.000',[661,363,218,51],18.23)
  else if(t<21.2)primera(t-19.05)
  else despedida(t-21.2,t<25.9?'Escanee para entrar gratis':'La Primera de siempre. Ahora en su celular.')
  return
 }
 const cel=(...args)=>celular(t,...args)
 if(t<3.46)oferta(t)
 else if(t<6.01)entrada(t)
 else if(t<13.07)bono(t,t>=9.34)
 else if(t<16.7)cel('portada','Crear cuenta gratis',URL,[22,372,258,62],16.52)
 else if(t<20.14){
  const j=t<18?0:t<19?1:2
  cel(['rfullName','rnickname','rphone'][j],'Sus datos',['Nombre','Apodo','Número de celular'][j],[20,614+j*148,372,56],0,475)
 }
 else if(t<22.09)cel(t<21.13?'ravatar':'rfoto','Foto o avatar',t<21.13?'Toque «Usar mi foto»':'Su foto será pública',[20,1066,372,t<21.13?64:90],20.98,910)
 else if(t<23.85)cel('radult','Mayoría de edad','Solo para mayores de 18 años',[18,1568,372,50],22.68,1250)
 else if(t<25.63)cel('rterms','Lea las condiciones','Acepte los términos',[18,1638,372,50],24.56,1250)
 else if(t<28.22)cel('rterms','Reclamar mi lugar','Revise los datos antes de continuar',[20,1797,372,56],27.82,1250)
 else if(t<30.86)cel('rsms','Código por SMS','Escriba el código que recibió',[20,617,372,56],30.58,190)
 else if(t<33.22)cel('rpin','Clave de seis dígitos','Manténgala en secreto',[20,554,372,56],0,292)
 else if(t<35.02)cel('rrepetir','Repita la clave','Toque para guardar',[20,770,372,56],34.79,292)
 else if(t<38.57)cel('binicio',t<36.1?'¡Ya entró!':'Billetera','Salga de la mesa antes de recargar',t<36.1?[43,261,326,39]:[165,640,82,74],38.35)
 else if(t<40.41)cel('bbilletera','Recargar fichas demo','Una vez durante la beta',[43,388,326,63],40.2)
 else if(t<42.28)cel('brecarga','Confirmar recarga','Recarga gratuita',[43,407,326,63],42.03)
 else if(t<45.09)cel(t<43.47?'brecibo':'bsaldo','¡32 millones en total!','16 millones + 16 millones',t<43.47?[16,362,380,32]:[43,277,326,39],0)
 else if(t<46.19)cel('inicio','Amigos','Desde el menú de Inicio',[247,640,82,74],46.05)
 else if(t<47.5)cel('aamigos','Agregar','Busque a su amigo',[246,28,150,54],47.28)
 else if(t<49.78)cel('aapodo8','Escriba el apodo','Toque la lupa',[327,604,63,63],49.52)
 else if(t<51.78)cel('aresultado','Enviar solicitud','Toque «Agregar» junto a su amigo',[269,618,120,54],51.49)
 else if(t<52.89)cel('aavisado','En el celular de Toño','Abra las solicitudes',[208,215,182,54],52.68)
 else if(t<54.48)cel('aaceptar','Aceptar solicitud','Toño acepta a Luna',[211,401,186,54],54.14)
 else if(t<56.05)cel('alista','Invitar a la mesa','Desde la lista de amigos',[179,419,154,54],55.85)
 else if(t<58.46)cel('arespuesta','Acuerden la mesa','Usen el chat para elegir',[32,128,343,155],0)
 else if(t<59.97)cel('inicio','Jugar ahora','Cada uno entra desde Inicio',[43,329,326,63],59.77)
 else if(t<61.25)cel('mesas','Los Ases','Elijan la misma mesa',[43,458,326,65],61.03)
 else if(t<62.77){
  titulo('Gire el celular')
  trans(540,858,1,-Math.PI/2*(1-e(61.34,62.68,t)),()=>{
   box(-480,-239,960,478,40,'#070b08','#f9db97',4)
   clip(-465,-221,930,442,27,()=>img('espera',-465,-221,930,442))
  })
  pie('Ponga la pantalla horizontal')
 }
 else if(t<64.61)mesa(t,'espera','Estoy listo','Confirme que quiere jugar',[26,320,366,56],64.34)
 else if(t<66.22){
  titulo('El reparto')
  ;['01-oros','05-copas'].forEach((a,i)=>tarjeta(a,353+369*i,819,361,(i-.5)*.28,2*out((t-64.61-i*.3)/.68)-1))
  pie('Primero recibe dos cartas')
 }
 else if(t<70.22)mesa(t,'pique','¿Va o pasa?','Pique de 5.000 fichas',[661,363,218,51],68.56)
 else if(t<74.39)mesa(t,'bajada','Tope de 100.000','Por jugador y por mano',[4,332,264,36],0)
 else if(t<75.88)mesa(t,'bajada','La Bajada','Toque la carta que va a cambiar',[620,268,100,145],75.73)
 else if(t<77.06)mesa(t,'botar','Confirme el cambio','Luna descarta el cuatro de copas',[769,361,112,55],76.84)
 else if(t<79.18){
  titulo('¡Siete de bastos!')
  tarjeta('07-bastos',540,840,523,-.07,out((t-77.06)/.66)*2-1)
  pie('Era el palo que faltaba')
 }
 else if(t<80.98)primera(t-79.18)
 else if(t<82.85)mesa(t,'cantar','Declare su juego','Toque «Tengo PRIMERA»',[746,362,134,55],82.53)
 else if(t<85.51)mesa(t,'revelar','¡Ganó Luna!','Primera de 64 puntos',[87,103,348,222],0)
 else if(t<92.11){
  const ios=t>=88.79
  titulo(ios?'iPhone con Safari':'Android con Chrome')
  instalar((ios?74:66)+(t-(ios?88.79:85.51))*2.29,ios)
 }
 else if(t<95.2)cel('inicio','Contar un problema','Desde Inicio',[253,21,145,66],94.9)
 else if(t<98.54)cel('ayuda','Texto o nota de voz','Elija un motivo y explique qué pasó',t<96.7?[22,500,367,108]:[22,399,370,62],98.27)
 else if(t<100.53)cel('nota2','Grabe su mensaje','Hasta dos minutos por nota',[23,634,366,61],100.31)
 else if(t<102.18)cel('escuchar','Revise y envíe','No comparta datos privados',[22,632,368,67],101.89)
 else despedida(t-102.18,t<108?'Escanee para entrar gratis':'La Primera de siempre. Ahora en su celular.')
}
function miniatura(){
 marca()
 if(!vertical){
  abanico(3,1438,530,275)
  gold('32 MILLONES',576,421,150,968)
  txt('DE FICHAS DE PRUEBA',576,559,71,'770 S',marfil,907)
  txt('¡La Beta 1 ya está abierta!',576,739,76,'italic 720 A',oro,947)
  legal()
 }else{
  if(tipo==='Vertical')oferta(3)
  else{
   titulo('¡Beta 1 abierta!')
   if(tipo==='Anuncio')tarjeta('07-bastos',540,777,462,.095)
   else abanico(3,540,753,298)
   gold(tipo==='Anuncio'?'¿Va o pasa?':'Solo falta usted',540,1282,131,938)
   pie('La Primera de siempre. Ahora en su celular.')
  }
  legal()
  txt(URL,540,1684,53,'680 S',oro,940)
 }
}
