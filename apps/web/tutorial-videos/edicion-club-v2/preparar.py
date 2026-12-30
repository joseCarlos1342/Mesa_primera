"""Empaquetar guiones en el documento para respetar el orden de montaje de HyperFrames."""
from pathlib import Path
from shutil import copyfile

for d,key,ident in [(Path('.'),'lanzamiento','tl'),(Path('registro'),'registro','registro')]:
 gsap=d/'assets/gsap.min.js'
 if not gsap.exists():
  copyfile('../../node_modules/gsap/dist/gsap.min.js',gsap)
 src=d/'portada.tpl'
 html=src.read_text()
 start=html.index('<script src="escenas.js"')
 frag=Path('escenas.js').read_text()
 if key=='registro':frag=frag.split('const reloj={t:0}')[0] + '\n'+(d/'animar.js').read_text()
 html=html[:start]+'<script>\n{\n'+frag+'\nwindow.__timelines["'+key+'"]='+ident+';\n}\n</script></body></html>\n'
 (d/'index.html').write_text(html)
