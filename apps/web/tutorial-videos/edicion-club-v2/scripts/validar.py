"""Decodificar el QR con libzbar desde el fotograma completo, sin conexión."""
from ctypes import CDLL, c_int, c_uint, c_ulong, c_void_p, c_char_p, CFUNCTYPE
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
