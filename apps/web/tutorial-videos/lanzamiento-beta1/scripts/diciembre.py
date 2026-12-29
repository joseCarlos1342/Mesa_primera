"""Diciembre en el club · composición instrumental original y mezcla estéreo."""
import ctypes as ct
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter,sosfilt,resample_poly
from pathlib import Path
R=48000
N=29*R
rng=np.random.default_rng(410)
lib=ct.CDLL('libfluidsynth.so.3')
P,I,F,S=ct.c_void_p,ct.c_int,ct.c_double,ct.c_char_p
def bind(name, ret,*args):
    f=getattr(lib,name)
    f.argtypes=args
    f.restype=ret
    return f
settings=bind('new_fluid_settings',P)()
bind('fluid_settings_setnum',I,P,S,F)(settings,b'synth.sample-rate',R)
bind('fluid_settings_setint',I,P,S,I)(settings,b'synth.chorus.active',0)
s=bind('new_fluid_synth',P,P)(settings)
assert bind('fluid_synth_sfload',I,P,S,I)(s,b'/usr/share/sounds/sf2/TimGM6mb.sf2',1)>=0
on=bind('fluid_synth_noteon',I,P,I,I,I)
off=bind('fluid_synth_noteoff',I,P,I,I)
render=bind('fluid_synth_write_float',I,P,I,P,I,I,P,I,I)
for ch,(program,vol,pan) in enumerate([(24,115,34),(25,88,86),(32,112,64),(9,77,80),(21,75,53),(11,90,75),(45,99,70)]):
    bind('fluid_synth_program_change',I,P,I,I)(s,ch,program)
    for key,value in ((7,vol),(10,pan),(91,22)):
        bind('fluid_synth_cc',I,P,I,I,I)(s,ch,key,value)
events=[]
beat=.60
def note(t,ch,n,d,v):
    start=max(0,round(t*R*beat))
    events.append((start,1,ch,n,v+int(rng.integers(-3,4))))
    events.append((start+int(d*R*beat),0,ch,n,0))
# Do mayor. Bajo anticipado, respuesta de acordeón y campanitas.
C=(36,[55,60,64,67])
G=(31,[55,59,62,65])
Am=(33,[57,60,64,69])
Fa=(29,[53,57,60,65])
arr=[C,G,Am,Fa,C,G,Fa,G,C,Fa,G,C]
mel=[
[76,79,79,81,79,76,72,None],[74,None,71,74,79,None,None,76],
[76,72,69,None,72,76,79,76],[77,None,76,74,72,None,None,67],
[72,None,76,79,84,None,79,76],[74,None,71,67,71,74,77,None],
[77,76,77,81,79,77,76,72],[74,None,74,76,77,None,79,83],
[84,None,79,76,79,None,76,72],[72,77,77,79,81,None,79,77],
[74,71,74,77,79,None,83,81],[79,76,72,None,None,None,None,None]]
jingles=np.zeros((N,2))
for m,(b,chord) in enumerate(arr):
    t=m*4
    for at,pit,vel in [(0,b,95),(1.5,b+7,78),(2.5,b+12,81),(3.5,arr[(m+1)%12][0],68)]:
        if m==11 and at>2:continue
        note(t+at,2,pit,.69,vel)
    for j,n in enumerate(mel[m]):
        now=t+j*.5
        if m==11 and j>2:break
        if n:
            dur=.42 if j<7 and mel[m][j+1] else .81
            if m==11 and j==2:dur=1.6
            note(now,4 if m in [2,3,5,6,7,10] else 6,n-12,dur,81)
            if m not in [2,3,5,6] or j in (0,4):
                note(now,3,n+12,.58,64 if j%2 else 76)
            note(now+.007,5,n,dur,64)
        if j%2 or j==0:
            for k,x in enumerate(chord):
                note(now+.011*k,0,x,.23 if j else .54,64 if j else 80)
                if j!=3:note(now+.04-.009*k,1,x+12,.17,49 if j else 58)
        if j in (0,4):note(now,9,36,.26,82)
        if j in (2,6):note(now,9,37,.12,66)
        note(now,9,[64,63,62,64,64,63,60,62][j],.22,[70,50,75,66,76,59,70,57][j])
        if j in [1,3,5,7]:note(now+.25,9,70,.18,52)
        # Cascabeles de varios tamaños y guacharaca suave.
        for rep in range(3):
            start=int((now*beat+.014*rep+.004*rng.random())*R)
            u=np.arange(int(.26*R))/R
            a=sosfilt(butter(3,[4300,12400],btype='bandpass',fs=R,output='sos'),rng.normal(size=len(u)))
            ring=sum(np.sin(2*np.pi*u*(f+rng.normal(0,34))) for f in (3050,5160,6820,8430,9520))
            wave=(a*np.exp(-26*u)+.115*ring*np.exp(-18*u))*(1-np.exp(-u*800))
            jingles[start:start+len(u)]+=wave[:,None]*np.array([.9,1.1] if j%2 else [1.1,.9])*(.0024 if j%2 else .0043)
music=np.zeros((N,2),np.float32)
pos=0
for at,kind,ch,n,v in sorted(events+[(N,0,0,0,0)]):
    if at>pos:
        ptr=music[pos:].ctypes.data
        render(s,at-pos,ptr,0,2,ptr,1,2)
        pos=at
    if pos>=N:break
    if kind:on(s,ch,n,v)
    else:off(s,ch,n)
music+=jingles
fx=np.zeros_like(music)
def add(t,name,gain):
    fs,a=wavfile.read('assets/'+name+'.wav')
    a=a.astype(float)
    if a.ndim==1:a=np.column_stack([a,a])
    if fs!=R:a=resample_poly(a,R,fs,axis=0)
    i=round(t*R)
    fx[i:i+len(a)]+=a[:N-i]*gain/max(1e-5,abs(a).max())
for t in [1.99,3.87,8.42,11.91,15.65,27.63]:add(t,'ui-tap',.28)
for t in [2.13,10.78,16.85,21.69,26.61]:add(t,'soft-whoosh',.18)
for t in [0,.12,17.1,17.27,17.44,17.61]:add(t,'card-deal',.19)
for t in [8.9,14.11,16.12,19.12,25.78]:add(t,'confirm-warm',.16)
for t in [0.45,4.2,18.1,22.15,24.15]:
    for k in range(5 if t>22 else 1):add(t+.083*k,'chip-tap',.34-.035*k)
# Leve roce de silla y pulsaciones sincronizadas.
u=np.arange(int(R*.63))/R
raspado=sosfilt(butter(2,[96,490],fs=R,btype='bandpass',output='sos'),rng.normal(size=len(u)))
silla=(raspado*.12+.013*np.sin(2*np.pi*(122*u+29*u**2)))*np.sin(u*np.pi/.63)**2
fx[6500:6500+len(u)]+=silla[:,None]
for k in range(1,28):
    add(4.55+2.91*k/27,'ui-tap',.022+.014*rng.random())
def save(name,a):
    wavfile.write('assets/'+name+'.wav',R,np.int16(np.clip(a,-1,1)*32767))
music*=.106/np.sqrt(np.mean(music**2))
music*=np.minimum(1,np.arange(N)[::-1]/(R*.88))[:,None]
save('diciembre',music)
save('mesa-sonido',fx)
mix=music+fx
vox=Path('assets/dialogo.wav')
if vox.exists():
    fs,a=wavfile.read(vox)
    assert fs==R and len(a)==N and a.dtype==np.int16
    mix=mix*.52+a.reshape(N,-1)/32768.
save('mezcla',.945*np.tanh(mix*1.15))
