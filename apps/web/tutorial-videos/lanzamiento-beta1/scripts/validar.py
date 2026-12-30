"""Decodificar el QR con libzbar desde el fotograma completo, sin conexión."""
from ctypes import CDLL, c_int, c_uint, c_ulong, c_void_p, c_char_p, CFUNCTYPE
from pathlib import Path
import sys
import json
import subprocess
from PIL import Image
import io

root=Path(__file__).resolve().parents[1]
lib=CDLL('libzbar.so.0')

def funcion(name,res,*args):
    return CFUNCTYPE(res,*args)(('zbar_'+name,lib))

crear=funcion('image_scanner_create',c_void_p)
configurar=funcion('image_scanner_set_config',c_int,c_void_p,c_int,c_int,c_int)
borrar=funcion('image_scanner_destroy',None,c_void_p)
nueva=funcion('image_create',c_void_p)
destruir=funcion('image_destroy',None,c_void_p)
formato=funcion('image_set_format',None,c_void_p,c_ulong)
tamanio=funcion('image_set_size',None,c_void_p,c_uint,c_uint)
datos=funcion('image_set_data',None,c_void_p,c_char_p,c_ulong,c_void_p)
scan=funcion('scan_image',c_int,c_void_p,c_void_p)
primero=funcion('image_first_symbol',c_void_p,c_void_p)
valor=funcion('symbol_get_data',c_char_p,c_void_p)

def leer(img):
    detector=crear()
    foto=nueva()
    try:
        # ZBAR_CFG_ENABLE. Limitar la búsqueda al símbolo QR (64).
        configurar(detector,0,0,0)
        configurar(detector,64,0,1)
        raw=img.convert('L').tobytes()
        formato(foto,int.from_bytes(b'Y800','little'))
        tamanio(foto,*img.size)
        datos(foto,raw,len(raw),None)
        if scan(detector,foto)!=1:
            raise ValueError('El QR no se puede leer en el fotograma.')
        return valor(primero(foto))
    finally:
        destruir(foto)
        borrar(detector)


if __name__ == '__main__':
    video=Path(sys.argv[1]) if len(sys.argv)>1 else root/'entrega/Entrada-Navidad.mp4'
    base=root.parent/'node_modules'
    probe=base/'ffprobe-static/bin/linux/x64/ffprobe'
    ffmpeg=base/'ffmpeg-static/ffmpeg'
    streams=json.loads(subprocess.check_output([probe,'-v','error','-show_streams','-of','json',video]))['streams']
    v,a=streams
    assert (v['width'],v['height'],v['codec_name'],v['r_frame_rate'],v['nb_frames'])==(1920,1080,'h264','30/1','870')
    assert a['codec_name']=='aac' and a['channels']==2 and a['sample_rate']=='48000'
    assert abs(float(v['duration'])-29)<.001 and abs(float(a['duration'])-29)<.025
    print('1080p · 870 fotogramas · 30 fps · 29 s · AAC estéreo')
    web=b'https://primerariveradalos4ases.com/'
    assert leer(Image.open(root/'assets/qr.png'))==web
    def verificar(foto):
        for width in (1920,1280,854):
            height=round(width*9/16)
            scaled=foto.resize((width,height),Image.Resampling.LANCZOS)
            assert leer(scaled)==web
    for t in [11.35,12,13,14,15,16,16.8]:
        frame=subprocess.check_output([ffmpeg,'-v','error','-ss',str(t),'-i',video,'-frames:v','1','-f','image2pipe','-c:v','png','-'])
        img=Image.open(io.BytesIO(frame))
        # La cámara y el cartel muestran el mismo código. Verificar el cartel de forma independiente.
        img.paste('black',(1110,0,1920,1080))
        verificar(img)
        print('QR del cartel legible a 1080, 720 y 480 líneas en',t,'s')
    print(web.decode())
