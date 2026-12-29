// Cronología de cuatro minutos para celular. Se reutilizan los dibujos de lienzo y redes.
function navegador(t){
 if(t<2.15){
  titulo('¿Cómo entro a la beta?')
  abanico(t,540,672,279)
  gold('¡La mesa está lista!',540,1100,100,956)
  pie('Entre desde su celular')
 }else if(t<9.08){
  titulo(t<4.92?'Abra su navegador':'Escriba la dirección')
  const dir=URL.slice(0,Math.ceil(URL.length*s(4.92,7.73,t)))
  box(55,389,970,140,62,'#fff7e9',oro,4)
  txt(dir+(t<7.73?'|':''),540,461,59,'690 S','#153429',923)
  if(!dir)txt('Buscar o escribir dirección',540,461,49,'580 S','#5c676e')
  light(55,389,970,140,62)
  tap(680,460,t-4.42)
  trans(540,971,1,0,()=>{
   box(-476,-304,952,613,41,'#dae1e7','#b8a169')
   const filas=['qwertyuiop','asdfghjklñ','zxcvbnm']
   filas.forEach((fila,j)=>[...fila].forEach((c,i)=>{
    const x=(i-(fila.length-1)/2)*91
    box(x-41,-271+j*141,82,120,14,dir&&dir.at(-1)===c&&t<7.73?oro:'#fff')
    txt(c,x,-215+j*141,55,'570 S','#14242f')
   }))
   for(const [x,w,a] of [[-450,166,'123'],[-269,422,'espacio'],[168,89,'.'],[272,175,'Ir']]){
    box(x,152,w,122,26,a==='Ir'?'#1265c8':'#fff')
    txt(a,x+w/2,212,47,'660 S',a==='Ir'?'#fff':'#273344')
   }
   tap(361,210,t-8.81)
  })
  pie(t<4.92?'Toque la barra de dirección':t<7.99?URL:'Toque «Ir»')
 }else if(t<10.93)celular(t,'portada','Ya está en Los 4 Ases',URL,null,0)
 else if(t<16.96){
  titulo(t<14.61?'Escanee con la cámara':'Toque el enlace')
  box(128,376,824,958,68,'#040b09',oro,4)
  qr(222,458,636)
  const q=e(12.9,13.46,t)
  alpha(q,()=>{
   box(159,1156,762,111,54,'#ffda78')
   txt(URL,540,1213,47,'700 S','#091811',715)
   tap(592,1206,t-16.37)
  })
  pie(t<14.61?'Apunte al código QR del club':URL)
 }else if(t<18.94)celular(t,'portada','¡La espera terminó!','Registro gratuito',[22,373,258,62],0)
 else if(t<21.98)oferta(t-18.94)
 else bono(t,t>=24.8)
}
function registroLargo(t){
 const cel=(...args)=>celular(t,...args)
 if(t<32.77)cel('portada','Crear cuenta gratis',URL,[22,374,258,62],32.53)
 else if(t<39.81){
  const i=t<35.1?0:t<37.47?1:2,a=[32.77,35.1,37.47][i],k=['fullName','nickname','phone'][i]
  const n=Math.floor(s(a+.21,a+1.68,t)*9)
  const key=n===0?['datos','fullName','nickname'][i]:k+(n===9?'':n)
  cel('r'+key,'Complete sus datos',['Su nombre real','El apodo que verán sus amigos','Su número de celular'][i],[20,614+148*i,372,56],a+.17,451)
 }else if(t<43.1)cel(t<40.95?'rphone':'ravatar','Su imagen en la mesa','Puede elegir un avatar',[20,1346,180,132],40.94,451+535*e(39.81,40.37,t))
 else if(t<46.2)cel(t<44.61?'ravatar':'rfoto',t<44.61?'Usar mi foto':'¡Así se verá!',t<44.61?'Elija una foto del celular':'Su foto será pública al registrarse',[20,1066,372,t<44.61?64:90],44.4,986-150*e(43.1,43.52,t))
 else if(t<49.06)cel(t<47.7?'rfoto':'radult','Mayoría de edad','Solo para mayores de 18 años',[18,1567,372,52],47.71,1228)
 else if(t<52.02)cel(t<50.85?'radult':'rterms','Términos de la beta','Léalos antes de aceptar',[18,1638,372,50],50.84,1228)
 else if(t<54.85)cel('rterms','Reclamar mi lugar','Revise sus datos antes de continuar',[20,1797,372,56],54.54,1228)
 else if(t<59.91)cel(t<55.98?'rcodigo':'rsms','Código por SMS','No comparta el código',t<57.32?[20,525,372,64]:[20,617,372,56],59.6,192)
 else if(t<65.43)cel(t<60.76?'rclave':t<62.77?'rpin':'rrepetir',t<62.04?'Clave de seis dígitos':'Repita su clave','Use una clave que solo usted conozca',t<62.04?[20,554,372,64]:t<63.85?[20,678,372,64]:[20,770,372,56],65.16,285)
 else cel('binicio','¡Ya entró!','Su panel se abre automáticamente',null,0)
}
function fichasLargo(t){
 const cel=(...args)=>celular(t,...args)
 if(t<71.65||t>=93&&t<97.22){
  const dos=t>=93
  titulo(dos?'¡32 millones en total!':'Fichas de bienvenida')
  telefono(dos?'bsaldo':'binicio',296,360,488,0,dos?[43,277,326,39]:[43,261,326,39])
  box(78,1198,924,138,29,'#0d281c',oro,4)
  const saldo=Math.round(16000000*((dos?1:0)+out((t-(dos?93:66))/1.61)))
  gold(saldo.toLocaleString('es-CO'),540,1268,105,823)
  pie(dos?'16 millones + 16 millones':'Se acreditan al registrarse')
 }else if(t<77.89){
  titulo('Beta gratuita')
  abanico(t-71.44,540,620,267)
  gold(t<73.7?'Fichas de prueba':'30 días',540,1066,134,913)
  txt(t<73.7?'Sin valor monetario':'Duración prevista de la beta',540,1216,58,'700 S',marfil,942)
  pie('Solo para mayores de 18 años')
 }else if(t<79.54)mesa(t,'bmesa','Termine la mano','Abra el menú de la mesa',[24,8,48,48],79.28)
 else if(t<80.83)mesa(t,'bmenu','Salir de la mesa','Toque la opción para salir',[25,311,254,48],80.62)
 else if(t<81.97)mesa(t,'bsalida','Confirme la salida','Vuelva al panel del jugador',[449,243,250,50],81.72)
 else if(t<83.22)cel('binicio','Billetera','Abra la billetera desde Inicio',[165,640,82,74],82.99)
 else if(t<85.48)cel('bbilletera','Recargar fichas demo','Hágalo fuera de la mesa',[43,388,326,63],85.22)
 else if(t<90.03)cel('brecarga',t<87.9?'Otros 16 millones':'Confirmar recarga','Una recarga gratis durante la beta',[43,407,326,63],89.71)
 else if(t<93)cel('brecibo','¡Recarga confirmada!','Una sola vez en toda la beta',[16,362,380,32],0)
 else cel('bsaldo','Hasta 50.000 fichas','Un solo envío durante toda la beta',[43,464,326,63],0)
}
function amigosLargo(t){
 const cel=(...args)=>celular(t,...args)
 if(t<105.72)cel('inicio','Amigos','Abra Amigos desde el menú inferior',[247,640,82,74],105.46)
 else if(t<107.19)cel('aamigos','Agregar amigo','Toque «Agregar»',[246,28,150,54],106.98)
 else if(t<108.98)cel(t<107.45?'aapodo':t<107.8?'aapodo3':t<108.12?'aapodo5':'aapodo8','Busque por apodo','Escriba el apodo y toque la lupa',[327,604,63,63],108.75)
 else if(t<111.9)cel('aresultado','Enviar solicitud','Toque «Agregar» junto a su amigo',[269,618,120,54],111.63)
 else if(t<112.73)cel('aenviada','Solicitud enviada','Ahora le toca a Toño',null,0)
 else if(t<114.84)cel('aavisado','En el celular de Toño','Abra «Solicitudes»',[208,215,182,54],114.64)
 else if(t<116.67)cel('aaceptar','Aceptar solicitud','Toño acepta a Luna',[211,401,186,54],116.45)
 else if(t<117.41)cel('aaceptada','¡Ya son amigos!','Vuelva a la lista de amigos',null,0)
 else if(t<118.59)cel('alista','Invitar','Luna invita a Toño',[179,419,154,54],118.33)
 else if(t<119.24)cel('ainvitado','Invitación enviada','Acuerden a qué mesa van a entrar',null,0)
 else if(t<120.24)cel('alista','Enviar mensaje','Abra el chat',[16,419,154,54],120.03)
 else if(t<121.34)cel('atexto','¿En Los Ases?','Acuerden la mesa por mensaje',[327,635,63,63],121.15)
 else cel(t<122.31?'apregunta':'arespuesta','¡En Los Ases!','Elijan la misma mesa',[32,128,343,155],0)
}
function completo(t){
 marca();legal()
 txt('Sin depósitos, retiros ni premios en dinero',540,1835,39,'610 S',marfil,932)
 if(t<29)navegador(t)
 else if(t<66)registroLargo(t)
 else if(t<103)fichasLargo(t)
 else if(t<123)amigosLargo(t)
 else partidaYFinal(t)
}
function partidaYFinal(t){
 const cel=(...args)=>celular(t,...args),m=(...args)=>mesa(t,...args)
 if(t<125.84)cel('inicio','Jugar ahora','Cada uno entra desde Inicio',[43,329,326,63],125.6)
 else if(t<128.22)cel('mesas','Los Ases','Busque la mesa que acordaron',[37,270,328,65],0)
 else if(t<134.98)cel('mesas','Entrada mínima',t<132?'Necesita un saldo de 50.000 fichas':'Ese saldo no se descuenta',[37,319,115,94],0)
 else if(t<140.84)cel('mesas','Pique mínimo','En Los Ases empieza en 5.000 fichas',t<139.54?[144,320,94,90]:[43,458,326,65],140.59)
 else if(t<142.35)redes(61.26+(t-140.84)*.99)
 else if(t<144.13)m('espera','Estoy listo','Confirme que quiere jugar',[26,320,366,56],143.86)
 else if(t<145.94)m('listos','¡Todos listos!','Se inicia el reparto',[23,322,372,91],0)
 else if(t<149.23){
  titulo('¿Quién empieza?')
  ;['06-copas','03-espadas','03-oros'].forEach((id,i)=>{
   const q=out((t-145.94-i*.38)/.62),x=235+305*i
   if(q>0)tarjeta(id,x,737+(1-q)*410,266,(i-1)*.045,q*2-1)
   txt(['Luna','Cata','Toño'][i],x,1060,68,'730 A',marfil)
  })
  alpha(e(147.08,147.45,t),()=>{light(698,504,288,465,26);gold('Primer oro',540,1242,110,867)})
  pie('Toño es La Mano')
 }else if(t<151.06)redes(64.62+(t-149.23)*.86)
 else if(t<153.79)m('pique','Toño fija el pique','Primera apuesta de 5.000 fichas',[536,148,154,74],0)
 else if(t<155.43)m('pique','¿Va o pasa?','Luna va con 5.000 y Cata pasa',[661,363,218,51],154.7)
 else if(t<157.04){
  titulo('Cuatro cartas')
  abanico(t-155.43,540,780,311,['01-oros','05-copas','02-espadas','04-copas'])
  pie('Cata espera la siguiente mano')
 }else if(t<159.85)m('cuatro','Ir','Iguale las 5.000 fichas de Toño',[671,362,110,51],0)
 else if(t<161.35)m('cuatro','Subir','Elija la ficha de 10.000',[176,276,54,52],161.13)
 else if(t<162.43)m('ficha','Toque el signo +','Añada la ficha a la apuesta',[173,221,51,51],162.18)
 else if(t<163.94)m('subir','Confirme la subida','Toque «IR! 10.000»',[660,363,118,51],163.55)
 else if(t<169.54)m('bajada','Tope de 100.000',t<166?'5.000 + 10.000 y le quedan 85.000':'Por jugador y por mano',[4,332,264,36],0)
 else if(t<172.18){
  titulo('¿Qué palo falta?')
  ;['01-oros','05-copas','02-espadas','04-copas'].forEach((id,i)=>{
   const x=360+360*(i%2),y=573+501*Math.floor(i/2)
   tarjeta(id,x,y,239)
   txt(['Oros','Copas','Espadas','Copas'][i],x,y+219,53,'690 A',i%2?oro:marfil)
  })
  pie('Hay dos copas y falta un basto')
 }else if(t<174.31)m('bajada','La Bajada','Marque el cuatro de copas',[620,268,100,145],174.05)
 else if(t<175.79)m('botar','Botar uno','Confirme para cambiar la carta',[769,361,112,55],175.56)
 else if(t<177.73)redes(77.07+(t-175.79))
 else if(t<181.08)m('guerra','Guerra',t<179.53?'No hay apuesta pendiente':'Luna también pasa',[776,363,101,50],180.4)
 else if(t<183.27)primera(t-181.08)
 else if(t<185.38)m('cantar','Declare el juego','Toque «Tengo PRIMERA»',[746,362,134,55],184.72)
 else if(t<189)m('revelar','¡Ganó Luna!','Primera de 64 puntos',[87,103,348,222],0)
 else if(t<205){
  const ios=t>=197
  titulo(ios?'iPhone con Safari':'Android con Chrome')
  instalar(t-123,ios)
 }else if(t<206.65)m('espera','¿Algo falló?','Toque «Contar un problema»',[85,4,117,62],206.41)
 else if(t<208.76)m('problema','Desde la mesa','Elija un motivo o márquelo para después',[185,101,516,65],0)
 else if(t<211)m('escribir','Cuente qué pasó','Escriba y toque «Enviar»',[185,341,516,66],210.63)
 else if(t<212.64)cel('inicio','Contar un problema','Desde Inicio puede grabar audio',[253,21,145,66],212.42)
 else if(t<216.74){
  cel('ayuda','Grabar audio','Hasta dos minutos por nota',t<213.48?[22,181,368,59]:[22,399,370,62],214.94)
  if(t>215.11){
   box(297,639,486,324,35,'#fafafd','#dcdcdc')
   txt('¿Permitir el micrófono?',540,734,37,'670 S','#101820',448)
   box(332,808,416,94,46,'#1265c8')
   txt('Permitir',540,853,41,'720 S','#fff')
   tap(540,854,t-216.48)
  }
 }else if(t<222.08){
  const k='nota'+Math.min(4,Math.floor(t-216.74))
  cel(k,t<221?'Ejemplo de reporte':'Detener grabación','Evite compartir datos privados',[23,634,366,61],221.85)
 }else if(t<224.52)cel('escuchar',t<223.32?'Escuche la nota':'Enviar audio','Puede volver a grabar si lo necesita',t<223.32?[22,392,366,63]:[22,632,368,67],t<223.32?222.83:224.29)
 else if(t<225.23)cel('enviado','Reporte enviado','Guarde la referencia',[16,587,372,100],0)
 else despedida(t-225.23,t<230.39?'Escanee para entrar gratis':t<235.15?'La Primera de siempre. Ahora en su celular.':t<236.94?'¡La mesa está lista!':'Solo falta usted')
}
