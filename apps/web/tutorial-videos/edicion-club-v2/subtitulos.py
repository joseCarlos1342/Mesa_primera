"""Montar las pistas desde los guiones, conservando el reloj de cada versión."""
from pathlib import Path
import json,re
D=Path('entrega');L=Path('../lanzamiento-beta1/entrega');P=Path('../promo-beta1/entrega')
def read(f):
    cues=[]
    def tm(x):
        h,m,s=x.replace(',','.').split(':')
        return int(h)*3600+int(m)*60+float(s)
    for block in f.read_text().strip().split('\n\n'):
        if '-->' not in block:continue
        lines=block.splitlines()
        ix=next(i for i,t in enumerate(lines) if '-->' in t)
        a,b=map(tm,lines[ix].split(' --> '))
        line=' '.join(lines[ix+1:])
        line=re.sub(r'<v ([^>]+)>',r'\1 — ',line).replace('</v>','')
        who,what=line.split(' — ',1)
        cues.append([a,b,who,what])
    return cues
def save(title,cues):
    def fmt(t):
        t=round(t*1000)
        return f'00:{t//60000:02}:{t//1000%60:02},{t%1000:03}'
    out='';vtt='WEBVTT\n\n';prev=0
    for i,(a,b,name,text) in enumerate(cues):
        assert a+0.001>=prev and b>a,(title,a,b,prev)
        prev=b
        block=fmt(a)+' --> '+fmt(b)
        out+=str(i+1)+'\n'+block+'\n'+name+' — '+text+'\n\n'
        vtt+=block.replace(',','.')+'\n<v '+name+'>'+text+'</v>\n\n'
    (D/(title+'.srt')).write_text(out)
    (D/(title+'.vtt')).write_text(vtt)
def shift(cues,s):return [[round(a+s,3),round(b+s,3),n,t] for a,b,n,t in cues]
m=read(L/'Lanzamiento-Beta-1.srt')
m=[r for r in m if r[0]<29]+shift(read(D/'Registro.srt'),29)+[r for r in m if r[0]>=66]
save('01-Tutorial-HD',m);save('02-Tutorial-vertical',m)
v=read(L/'Vertical.srt')
v[6][3]='Elijo mi foto o un avatar, confirmo que soy mayor de edad,'
v[6][1]=24.05;v[7][0]=24.05
save('03-Redes',v)
for h in [True,False]:
    a=read(P/('mesa-beta1-'+('16x9' if h else '9x16')+'.es.vtt'))
    a[3][3]='El Club Los Cuatro Ases de Neiva lo invita a probar la beta.'
    a[4][3]='Elija su foto o un avatar y verifique su celular.'
    if h:save('04-Anuncio-TV',a)
    else:save('05-Anuncio-vertical',a);save('06-WhatsApp',a)
Path('campana/subtitulos.json').write_text(json.dumps({'Largo':m,'Vertical':v},ensure_ascii=False))
if Path('edicion/dudas.json').exists():save('07-TV-Los-4-Ases',m+shift(json.loads(Path('edicion/dudas.json').read_text()),240))
