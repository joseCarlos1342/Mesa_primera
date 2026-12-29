/* Reloj único para HyperFrames y las pruebas de encuadre. */
{
  const root = document.getElementById('film')
  const tl = gsap.timeline({paused:true})
  window.__timelines = window.__timelines || {}
  window.__timelines[root.dataset.compositionId] = tl
  tl.to('.rings',{rotation:45,duration:120,ease:'none'},0)
  for(const scene of document.querySelectorAll('section.clip')){
    const start=Number(scene.dataset.start)
    const length=Number(scene.dataset.duration)
    const find=s=>scene.querySelector(s)
    const all=s=>scene.querySelectorAll(s)
    const one=(s,from,offset=0)=>{
      if(find(s))tl.from(find(s),{duration:.48,ease:'power3.out',...from},start+offset)
    }
    if(scene.classList.contains('record') && start>93 && start<100){
      all('.wave i').forEach((el,i)=>tl.fromTo(el,{scaleY:.2+(i%7)/20},{scaleY:.6+(i%10)/26,duration:.18+(i%4)*.02,yoyo:true,repeat:3},start+.01*(i%6)))
      continue
    }
    one('.copy',{x:-22,opacity:0,duration:.31})
    one('.device',{x:28,opacity:0,duration:.35})
    one('.wtitle',{y:18,opacity:0,duration:.36})
    one('.wide',{scale:.96,duration:.48})
    one('.zoom',{scale:.93,y:18,opacity:0},.1)
    one('.cover h1',{y:35,opacity:0,duration:.58},.14)
    one('.cover .label',{opacity:0,y:12,duration:.42},.06)
    one('.cover .desc',{opacity:0,y:8,duration:.39},.22)
    if(find('.device') && !find('.tap') && !find('.wave')){
      tl.to(find('.device'),{scale:1.032,ease:'sine.inOut',duration:length-.45},start+.45)
    }
    if(find('.card')){
      all('.card').forEach((card,i)=>{
        const angle=(i-1.5)*23
        tl.fromTo(card,{rotation:-33,y:66,x:-106,opacity:0},{x:0,y:0,rotation:angle,opacity:1,duration:.72,ease:'power3.out'},start+i*.09)
        tl.to(card,{rotation:angle*1.09,y:-7,duration:length-1.6,ease:'sine.inOut'},start+1.1)
        tl.to(card,{rotation:-33,y:66,x:-106,opacity:0,duration:.36,ease:'power2.in'},start+length-.37)
      })
      tl.to(all('.cover h1,.cover .label,.speaker'),{opacity:0,duration:.27},start+length-.28)
    }
    if(find('.calendar'))tl.from(all('.calendar span'),{scale:.55,y:20,opacity:0,stagger:.062,duration:.37,ease:'back.out(1.4)'},start+.25)
    if(find('.meter')){
      one('.meter b',{scaleX:0,duration:1.42,ease:'power2.out'},.25)
      tl.to(find('.meter b'),{scaleX:.8,duration:.44},start+2.3)
      one('.left',{scale:.87,opacity:0},2.62)
      one('.balancecrop',{y:16,opacity:0},2.62)
    }
    if(find('.tap')){
      const when=start+length-.67
      tl.fromTo(find('.tap'),{scale:.5,opacity:0},{scale:1,opacity:1,duration:.18},when)
      tl.to(find('.tap'),{scale:1.6,opacity:0,duration:.42},when+.18)
    }
    if(find('.wave'))all('.wave i').forEach((el,i)=>{
      const repeat=length<2?2:Math.floor(length/.23)-1
      tl.fromTo(el,{scaleY:.13+((i*7)%11)/44},{scaleY:.52+((i*5)%13)/26,
        yoyo:true,repeat,ease:'sine.inOut',duration:.16+(i%5)*.015},start+.01*(i%5))
    })
  }
}
