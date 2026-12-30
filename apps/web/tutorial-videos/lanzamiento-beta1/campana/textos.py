"""Crear los subtítulos individuales y los de las piezas unidas a partir de las tomas."""
from pathlib import Path
import re,json
from zipfile import ZipFile,ZIP_DEFLATED
dst=Path('entrega')
def ms(c):
    h,m,s,f=map(int,re.split('[:,.]',c))
    return ((h*60+m)*60+s)*1000+f
def reloj(n):
    return f'{n//3600000:02}:{(n//60000)%60:02}:{(n//1000)%60:02},{n%1000:03}'
def leer(p):
    for bloque in p.read_text().strip().split('\n\n'):
        if '-->' not in bloque:continue
        linea,cuerpo=bloque.split('-->',1)
        fin,*texto=cuerpo.strip().splitlines()
        frase=' '.join(texto)
        frase=re.sub(r'<v ([^>]+)>',r'\1 — ',frase).replace('</v>','')
        yield ms(linea.strip().splitlines()[-1]),ms(fin),frase
def mover(datos,s):
    return [(a+1000*s,b+1000*s,c) for a,b,c in datos]
def exportar(nombre,datos,n):
    last=0
    partes=[]
    for i,(a,b,c) in enumerate(datos,1):
        assert last<=a<b<=1000*n,(nombre,i,last,a,b)
        partes.append(f'{i}\n{reloj(a)} --> {reloj(b)}\n{c}\n')
        last=b
    srt='\n'.join(partes)
    if nombre!='Amigos':(dst/(nombre+'.srt')).write_text(srt)
    (dst/(nombre+'.vtt')).write_text('WEBVTT\n\n'+re.sub(r'(\d\d:\d\d:\d\d),',r'\1.',srt))
    print(nombre,len(partes))
guiones=json.load(open('campana/subtitulos.json'))
datos={}
for nombre,n in zip(['Final','Vertical','Anuncio','Teaser'],[117,114,30,15]):
    datos[nombre]=[(round(a*1000),round(b*1000),f'{s} — {c}') for a,b,s,c in guiones[nombre]]
    exportar(nombre,datos[nombre],n)
todo=[]
for nombre,t in zip(['Entrada','Registro','Abonos','Amigos'],[0,29,66,103]):
    bloque=list(leer(dst/(nombre+'.srt')))
    if nombre=='Amigos':exportar(nombre,bloque,20)
    todo+=mover(bloque,t)
todo+=mover(datos['Final'],123)
exportar('Lanzamiento-Beta-1',todo,240)
previo=leer(Path('../promo-beta1/captions/mesa-beta1-16x9.es.vtt'))
exportar('TV-Los-4-Ases',todo+mover(previo,240),360)
with ZipFile(dst/'Miniaturas-y-subtitulos.zip','w',ZIP_DEFLATED) as z:
    for nombre in ['Final','Vertical','Anuncio','Teaser','Lanzamiento-Beta-1','TV-Los-4-Ases','Amigos']:
        for ext in ['srt','vtt']:
            f=dst/(nombre+'.'+ext)
            z.write(f,'Subtitulos/'+f.name)
    for foto in dst.glob('Portada-*.jpg'):
        z.write(foto,'Miniaturas/'+foto.name.replace('Final','Lanzamiento-Beta-1'))
