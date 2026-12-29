"""Decodificar el QR con libzbar desde el fotograma completo, sin conexión."""
from ctypes import CDLL, c_int, c_uint, c_ulong, c_void_p, c_char_p, CFUNCTYPE
from pathlib import Path
import sys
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

original=leer(Image.open(root/'assets/qr.png'))
if len(sys.argv)>2 and original!=sys.argv[2].encode('utf-8'):
    raise ValueError('El QR de referencia no coincide con el enlace solicitado.')
archivo=Path(sys.argv[1])
if archivo.suffix=='.mp4':
    for t in (0,3,11,22,28,43,56,70,77,85,97,104,115,119.9):
        frame=subprocess.check_output([str(root.parent/'node_modules/ffmpeg-static/ffmpeg'),
          '-v','error','-ss',str(t),'-i',str(archivo),'-frames:v','1','-f','image2pipe','-c:v','png','-'])
        if leer(Image.open(io.BytesIO(frame)))!=original:raise ValueError(f'QR incorrecto en {t} s.')
else:
    if leer(Image.open(archivo))!=original:raise ValueError('QR incorrecto en el cartel.')
print('QR legible en '+archivo.name+' · '+('acceso' if original.startswith(b'https://') else 'informativo'))
