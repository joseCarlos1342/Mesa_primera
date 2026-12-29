const onda='<div class="wave">'+Array.from({length:28},()=>'<i></i>').join('')+'</div>'
const baraja='<div class="fan">'+['oros','espadas','bastos','copas'].map(p=>'<img class="card" alt="" src="assets/01-'+p+'.webp">').join('')+'</div>'
function portada(inicio){
  return '<div class="cover">'+baraja+'<div class="label">Beta 1 · Gratis</div>'+
    (inicio?'<h1>¿Se apunta a una<br><em>de Primera?</em></h1><div class="speaker">Nota de voz '+onda+'</div>':
     '<h1 class="headline">Las fichas las ponemos nosotros.<br><em>La voz la pone usted.</em></h1>')+'</div>'
}
const calendario='<div class="cover"><div class="label">Duración estimada</div><h1>30 días <em>en total</em></h1>'+
  '<p class="desc">Una misma fecha de cierre para todos.<br>El plazo puede cambiar según los reportes.</p><div class="calendar">'+
  Array.from({length:30},(_,i)=>'<span>'+(i+1)+'</span>').join('')+'</div></div>'
const limite='<div class="cover"><div class="label">Por jugador y por mano</div><h1>100.000 <em>fichas</em></h1>'+
  '<div class="meter"><b></b></div><div class="numbers"><div>80.000<small>Ya jugadas</small></div>'+
  '<div class="left">20.000<small>Máximo restante</small></div></div><div class="balancecrop"><img src="assets/limite.png" alt=""></div>'+
  '<p class="desc">«Resto» usa el cupo disponible o su saldo si es menor.</p></div>'

export function secuencia(movil,toques){
  const tomas=[]
  const add=(t,html,clase='')=>tomas.push({t,html,clase})
  function movilUI(t,id,y,label,titulo,desc,pulsar=false){
    // El recorte indica el primer píxel visible en coordenadas CSS de la pantalla original.
    const [w,h]=movil?[712,826]:[520,654]
    const k=w/400
    const top=Math.min(y,790-h/k)*k
    const p=pulsar&&toques[id]
    const tap=p?'<i class="tap" style="left:'+p[0]*k+'px;top:'+(p[1]*k-top)+'px"></i>':''
    const audio=id.startsWith('nota')
    add(t,'<div class="copy"><div class="label">'+label+'</div><h2>'+titulo+'</h2><p class="desc">'+desc+'</p>'+
      (audio?onda:'')+'</div><div class="device" style="margin-top:'+(movil?0:-336)+'px;--y:-'+top+'px">'+
      '<img class="shot" src="assets/'+id+'.png" alt="">'+tap+'</div>',audio?'record':'phone')
  }
  function mesa(t,id,titulo,key,x,y,factor,pulsar=false){
    const p=pulsar&&toques[id]
    const tap=p?'<i class="tap" style="left:'+p[0]/8.84+'%;top:'+p[1]/4.2+'%"></i>':''
    const src='assets/'+id+'.png'
    const zoom=movil?'<div class="zoom"><img alt="" src="'+src+'" style="width:'+884*factor+'px;left:-'+x*factor+'px;top:-'+y*factor+'px"></div><p class="key">'+key+'</p>':''
    add(t,'<h2 class="wtitle">'+titulo+'</h2><div class="wide"><img class="shot" src="'+src+'" alt="">'+tap+'</div>'+zoom,'table')
  }
  add(0,portada(true),'intro')
  movilUI(7,'registro',0,'Desde el celular','Cree su <em>cuenta gratis</em>','Abra el enlace del club. Instalar la app es opcional.')
  movilUI(10.9,'registro',110,'Registro','Verifique <em>su celular</em>','Complete su perfil y cree su clave privada.')
  movilUI(14.15,'inicio',83,'Bienvenida','16.000.000 <em>de fichas</em>','Las recibe al verificar la cuenta y completar el perfil.')
  movilUI(18,'inicio',132,'Solo en la beta','Fichas <em>de prueba</em>','Sin depósitos, retiros ni canjes por dinero o premios reales.')
  add(21.85,calendario,'days')
  movilUI(26,'billetera',189,'Billetera','Recarga <em>gratuita</em>','Fuera de la mesa, toque «Recargar fichas demo».',true)
  movilUI(29.4,'recarga',0,'Una sola recarga','Otros <em>16.000.000</em>','Confirme cuando quiera usarlos.',true)
  movilUI(31.45,'recibo',0,'Recarga confirmada','Abono <em>automático</em>','Consulte el recibo en su historial.')
  movilUI(33.25,'envio',300,'Un solo envío','De 1.000 <em>a 50.000</em>','En múltiplos de 1.000. Ambos fuera de mesa, con el apodo exacto.',true)
  movilUI(36.45,'revision',320,'Revise el apodo','Un envío <em>en toda la beta</em>','Conserve 50.000 fichas o el mínimo de la sala si es mayor.')
  movilUI(39,'guia',200,'Guía opcional','Aprenda <em>practicando</em>','Seis pasos sin gastar fichas ni cupos.')
  movilUI(42,'amigos',0,'Amigos','¿Quién <em>se apunta?</em>','Invite a un amigo a la mesa.')
  movilUI(44,'inicio',120,'En Inicio','Jugar <em>ahora</em>','Elija una mesa disponible.',true)
  movilUI(45.3,'mesas',72,'Mesa de ejemplo','Entrada <em>50.000</em>','Pique de 5.000 fichas. La entrada exige saldo y no se descuenta.',true)
  mesa(46.95,'espera','Gire el celular','En la sala de espera, toque «Estoy listo».',12,220,2.05,true)
  mesa(49,'pique','El pique','Las dos primeras cartas',465,233,2.1)
  mesa(51.6,'voy','¿Va o pasa?','Pique de 5.000 fichas',475,233,2.09)
  mesa(54,'cuatro','Cuatro cartas','Ahora se disputa el pozo principal.',459,227,2.03)
  mesa(55.7,'bajada','La Bajada','Elija las cartas que quiere cambiar.',465,225,2.03)
  mesa(57.1,'guerra','Guerra','La ronda con las cartas definitivas',465,225,2.03)
  mesa(58,'revelar','¡A mostrar las cartas!','Se comparan las jugadas.',88,110,1.85)
  mesa(59,'limite','Máximo de 100.000 por mano','El límite es individual.',0,241,2.23)
  mesa(63.2,'limite','Todo suma al mismo límite','Solo una mano nueva renueva el cupo.',0,241,2.23)
  add(67.1,limite,'budget')
  mesa(73,'mesa','¿Algo falló?','Toque «Contar un problema».',0,0,2.72,true)
  mesa(76.7,'marcar','Cuéntenos qué pasó','Puede escribir. La partida continúa.',159,16,1.53)
  mesa(79.5,'marcar','¿Prefiere grabar al salir?','Marcar para contar después',153,15,1.51,true)
  movilUI(82,'pendiente',0,'Al salir de la mesa','Inicio <em>o Mesas</em>','Abra «Contar un problema». En Mesas verá su recordatorio.',true)
  movilUI(86.9,'grabar',134,'Elija el motivo','¿Algo <em>falló?</em>','También puede señalar una duda o hacer una sugerencia.')
  movilUI(89.35,'grabar',171,'Nota de voz','Grabar <em>audio</em>','Permita el micrófono. Si prefiere, puede escribir.',true)
  for(let i=0;i<7;i++)movilUI(93+i,'nota'+i,310,'Reporte de ejemplo','¿Qué intentó <em>y qué pasó?</em>','Evite compartir cartas, claves o datos privados.')
  movilUI(100,'nota6',310,'Hasta dos minutos','Toque <em>«Detener»</em>','Solo usted y soporte podrán escuchar la nota durante 30 días.',true)
  movilUI(102.85,'escuchar',310,'Revise la nota','Escuche <em>el audio</em>','Puede volver a grabarlo o descartarlo.')
  movilUI(105,'escuchar',310,'Cuando esté listo','Enviar <em>audio</em>','El envío requiere su confirmación.',true)
  movilUI(106.9,'enviado',310,'Reporte enviado','Guarde la <em>referencia</em>','Vuelva a escuchar la nota en Soporte → Mis reclamos.')
  add(111,portada(false),'outro')
  return tomas
}
