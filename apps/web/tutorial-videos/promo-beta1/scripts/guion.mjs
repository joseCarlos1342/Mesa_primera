// Cada frase comparte reloj con su subtítulo y su toma de voz. Las cifras se pronuncian completas.
export const escenas=[
  [0,'La invitación','Una nota de voz y cuatro ases abren el juego.'],
  [7,'Bienvenida','Registro, verificación y abono en Inicio.'],
  [18,'Duración','Calendario común de 30 días y fichas sin valor monetario.'],
  [26,'Billetera','Ejemplos independientes de recarga, recibo y envío a Mauro.'],
  [39,'Primera partida','Guía, Amigos, Jugar ahora, Mesas y sala de espera.'],
  [49,'La mano','Pique, cuatro cartas, Bajada, Guerra y revelación.'],
  [59,'El límite','Hasta 100.000 por jugador y mano. Ejemplo de 80.000 aportadas.'],
  [73,'Algo falló','Abrir el formulario sin pausar el juego y guardar un recordatorio.'],
  [82,'Contar un problema','Al salir, abrir Mesas, elegir motivo y permitir el micrófono.'],
  [93,'La nota','Ejemplo dramatizado en la voz de Luna.'],
  [100,'Confirmación','Detener, escuchar, repetir o enviar. Referencia y Mis reclamos.'],
  [111,'La invitación vuelve','Enlace para redes o QR en el televisor. Volvemos a la baraja inicial.']
]
export function guion(vertical,url){
  const cierre=vertical?'Abra el enlace del club y cree su cuenta gratis.':url?
    'Escanee el código y cree su cuenta gratis.':'Pida el enlace en el club y cree su cuenta gratis.'
  const texto=[
    [0.2,3.2,1,'¿Quiubo, se apunta a una de Primera?'],
    [3.3,5.4,2,'¿Y cuánto hay que poner?'],
    [5.55,6.95,1,'¡Ni un peso!'],
    [7,10.9,1,'Los Cuatro Ases de Neiva lo invita a probar la beta.'],
    [11,14.15,1,'Verifique su celular y complete su perfil.'],
    [14.2,17.95,1,'Arranque con dieciséis millones de fichas de prueba.'],
    [18.1,21.85,1,'Son fichas para practicar, sin plata de por medio.'],
    [22,25.95,1,'La beta está prevista para treinta días en total.'],
    [26.1,29.45,1,'Fuera de la mesa, abra su billetera.'],
    [29.5,33.15,1,'Puede recargar otros dieciséis millones gratis, una sola vez.'],
    [33.3,38.9,1,'También tiene un único envío de hasta cincuenta mil fichas para un amigo.'],
    [39,42,1,'¿Primera vez? Ensaye con la guía sin gastar fichas.'],
    [42.05,43.9,1,'Invite a sus amigos.'],
    [44,46.8,1,'Toque «Jugar ahora» y escoja mesa.'],
    [46.9,48.95,1,'Gire el celular y toque «Estoy listo».'],
    [49.05,51.6,1,'Con dos cartas arranca el pique.'],
    [51.65,52.95,1,'¿Va o pasa?'],
    [53,53.95,2,'¡Voy!'],
    [54,55.7,1,'Ahora completa cuatro.'],
    [55.75,58.95,1,'En la Bajada cambia las que quiera.'],
    [59.1,63.1,1,'Cada jugador puede apostar hasta cien mil fichas por mano.'],
    [63.2,67.1,1,'Cuentan el pique, la banda, las igualadas y las subidas.'],
    [67.2,70.1,2,'¿Y si ya puse ochenta mil?'],
    [70.2,72.9,1,'¡Le quedan hasta veinte mil!'],
    [73.1,76.65,2,'Oiga, ¿y si encuentro algo que no funciona bien?'],
    [76.7,79.55,1,'¡Cuéntenos! En la mesa puede escribir…'],
    [79.6,81.95,1,'o marcarlo para después.'],
    [82.1,86.85,1,'Desde Inicio o Mesas, toque «Contar un problema».'],
    [87,89.3,1,'Elija el motivo.'],
    [89.4,92.95,1,'Toque «Grabar audio» y permita el micrófono.'],
    [93.25,99.5,2,'En la Bajada toqué una carta para cambiarla y no quedó marcada.'],
    [100,102.8,1,'Tiene hasta dos minutos. Toque «Detener».'],
    [102.95,106.8,1,'Escuche y, si quedó bien, toque «Enviar audio».'],
    [106.95,110.85,1,'Guarde la referencia. Puede consultarla en «Mis reclamos».'],
    [111,115.3,1,cierre],
    [115.4,117.75,1,'Las fichas las ponemos nosotros.'],
    [117.8,119.85,2,'La voz la pone usted.']
  ]
  return texto.map(([start,end,voz,line],i)=>({
    start,end,voz,line,id:i===34?(vertical?'35-redes':url?'35-tv':'35-local'):String(i+1).padStart(2,'0')
  }))
}
export const nombre=v=>'mesa-beta1-'+(v?'9x16':'16x9')
export const reloj=t=>new Date(t*1000).toISOString().slice(11,23)
export function vtt(frases){
  return 'WEBVTT\n\n'+frases.map(({start,end,voz,line})=>
    reloj(start)+' --> '+reloj(end)+'\n<v '+(voz===1?'Toño':'Luna')+'>'+line+'</v>\n').join('\n')
}
