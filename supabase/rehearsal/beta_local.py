"""Prueba desechable de Auth, REST y Storage. Solo el proyecto Docker de Mesa Primera."""
import hashlib
import http.client
import io
import json
import os
import pathlib
import secrets
import subprocess
import uuid
import wave

HOST = '127.0.0.1'
PORT = 54321
WORK = pathlib.Path(os.environ.get('MESA_SB_WORKDIR', '~/.cache/mesa-supabase-local')).expanduser()


def exigir(condicion, paso):
    if not condicion:
        raise SystemExit(f'Falló el ensayo local en {paso}')


def sql(sentencia):
    resultado = subprocess.run(
        ['docker', 'exec', '-i', 'supabase_db_Mesa_primera_local', 'psql', '-XqAt',
         '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'],
        text=True, input=sentencia, capture_output=True)
    exigir(resultado.returncode == 0, 'preparación SQL del clon')
    return resultado.stdout.strip()


def api(ruta, token, datos=None, *, mime=None, denegar=False):
    # Sin redirecciones ni proxies. Los errores no incluyen cabeceras, rutas de objetos ni respuestas.
    conexion = http.client.HTTPConnection(HOST, PORT, timeout=10)
    headers = {'apikey': servicio if token == servicio else anon, 'Authorization': 'Bearer ' + token,
               'Content-Type': mime or 'application/json'}
    cuerpo = datos if mime or datos is None else json.dumps(datos)
    try:
        conexion.request('GET' if datos is None else 'POST', ruta, cuerpo, headers)
        respuesta = conexion.getresponse()
        contenido = respuesta.read()
        paso = ruta.split('/object/')[0].split('?')[0]
        if denegar:
            exigir(respuesta.status in (400, 403, 404), f'denegación {paso} HTTP {respuesta.status}')
            return
        exigir(200 <= respuesta.status < 300, f'{paso} HTTP {respuesta.status}')
        return json.loads(contenido) if contenido and 'json' in respuesta.getheader('Content-Type', '') else contenido
    finally:
        conexion.close()


def jugador(numero):
    telefono = f'1555010000{numero}'
    credenciales = {'phone': telefono, 'password': secrets.token_urlsafe(24)}
    usuario = api('/auth/v1/admin/users', servicio, {
        **credenciales, 'phone_confirm': True, 'user_metadata': {'username': f'prueba{numero}'}})
    sesion = api('/auth/v1/token?grant_type=password', anon, credenciales)
    token = sesion['access_token']
    api('/rest/v1/rpc/sync_my_auth_profile', token, {'p_confirm_pin': True})
    bienvenida = api('/rest/v1/rpc/claim_beta_credit', token, {'p_kind': 'welcome'})
    exigir(bienvenida['amount_cents'] == 1600000000, 'bienvenida')
    return usuario['id'], token


def economia(token, destino):
    recarga = {'p_kind': 'recharge', 'p_operation_id': str(uuid.uuid4())}
    ruta = '/rest/v1/rpc/claim_beta_credit'
    recibo = api(ruta, token, recarga)
    exigir(recibo['amount_cents'] == 1600000000 and api(ruta, token, recarga)['ledger_id'] == recibo['ledger_id'],
           'recarga única')
    api(ruta, token, dict(recarga, p_operation_id=str(uuid.uuid4())), denegar=True)
    ruta = '/rest/v1/rpc/transfer_beta_wallet'
    envio = {'p_operation_id': str(uuid.uuid4()), 'p_recipient_id': destino, 'p_amount_cents': 5000000}
    api(ruta, token, dict(envio, p_amount_cents=5100000), denegar=True)
    exigir(api(ruta, token, envio)['success'] and api(ruta, token, envio)['idempotent'], 'transferencia')
    api(ruta, token, dict(envio, p_operation_id=str(uuid.uuid4())), denegar=True)
    print('OK alta, bienvenida, recarga, transferencia y reintentos')


def soporte(autor, token, otro):
    ticket = str(uuid.uuid4())
    solicitud = {'p_ticket_id': ticket, 'p_message': 'Ensayo local de soporte'}
    ruta = '/rest/v1/rpc/create_support_ticket'
    exigir(api(ruta, token, solicitud) == api(ruta, token, solicitud), 'soporte idempotente')
    archivo = f'{autor}/{ticket}/{uuid.uuid4()}.pdf'
    objeto = '/storage/v1/object/support-attachments/' + archivo
    contenido = b'%PDF-1.4\n% prueba local\n%%EOF'
    api(objeto, token, contenido, mime='application/pdf')
    api('/rest/v1/rpc/register_support_attachment', token, {
        'p_ticket_id': ticket, 'p_storage_path': archivo, 'p_file_name': 'prueba.pdf'})
    exigir(api(objeto, token) == contenido, 'adjunto propio')
    api(objeto, otro, denegar=True)
    api('/storage/v1/object/deposits/' + archivo, token, contenido, mime='application/pdf', denegar=True)
    # La cuota incluye cargas que no llegaron a registrar el mensaje en la aplicación.
    for numero in range(2, 12):
        ruta_objeto = f'/storage/v1/object/support-attachments/{autor}/{ticket}/{uuid.uuid4()}.pdf'
        api(ruta_objeto, token, contenido, mime='application/pdf', denegar=numero == 11)
    print('OK soporte, adjunto propio, privacidad, comprobantes y cuota directa de archivos')


def voz(autor, token, otro):
    operacion = str(uuid.uuid4())
    archivo = f'{autor}/{operacion}/{uuid.uuid4()}.wav'
    ruta = '/storage/v1/object/beta-voice/' + archivo
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as audio:
        audio.setparams((1, 2, 12000, 0, 'NONE', ''))
        audio.writeframes(bytes(24000))
    contenido = buffer.getvalue()
    api(ruta, token, contenido, mime='audio/wav', denegar=True)
    api(ruta, servicio, contenido, mime='audio/wav')
    datos = {'p_user_id': autor, 'p_operation_id': operacion, 'p_message': '[Voz beta · Lobby] Ensayo local',
             'p_path': archivo, 'p_sha256': hashlib.sha256(contenido).hexdigest(), 'p_size': len(contenido)}
    crear = '/rest/v1/rpc/create_beta_voice_issue'
    recibo = api(crear, servicio, datos)
    exigir(recibo['success'] and recibo == api(crear, servicio, datos), 'reintento de voz')
    exigir(api(ruta, servicio) == contenido, 'bytes WAV')
    for jugador_token in (token, otro):
        api(ruta, jugador_token, denegar=True)
    print('OK WAV privado, acceso del servidor y referencia única')


if __name__ == '__main__':
    exigir('project_id = "Mesa_primera_local"' in (WORK / 'supabase/config.toml').read_text().splitlines(),
           'identidad del proyecto')
    estado = subprocess.run(['pnpm', 'exec', 'supabase', '--workdir', str(WORK), 'status', '-o', 'json'],
                            capture_output=True, text=True, check=True)
    config = json.loads(estado.stdout)
    exigir(config.get('API_URL') == f'http://{HOST}:{PORT}', 'destino local')
    anon, servicio = config['ANON_KEY'], config['SERVICE_ROLE_KEY']
    exigir(sql("SELECT NOT EXISTS (SELECT FROM auth.users) AND NOT EXISTS (SELECT FROM public.beta_campaign)"
               " AND NOT EXISTS (SELECT FROM public.ledger)") == 't', 'se necesita un clon nuevo')
    exigir(sql("SELECT count(*) FROM pg_trigger WHERE tgrelid='auth.users'::regclass "
               "AND tgname='on_auth_user_created' AND tgenabled='O'") == '1', 'disparador de alta')
    exigir(sql("SELECT count(*) FROM storage.buckets WHERE NOT public AND "
               "id IN ('support-attachments','deposits','beta-voice')") == '3', 'contenedores privados')
    preparacion = pathlib.Path(__file__).parents[1] / 'snippets' / 'prepare_beta1.sql'
    cargar = preparacion.read_text()
    sql(cargar + "\nSELECT pg_temp.prepare_beta1('local',now());")
    exigir(sql("SELECT count(*) FROM public.get_lobby_tables() WHERE table_category='common' AND max_players=7 "
               "AND min_entry_cents=5000000 AND min_pique_cents=500000") == '3', 'catálogo del piloto')
    exigir(sql("SELECT count(*) FROM public.beta_campaign WHERE NOT enabled AND target='local' "
               "AND ends_at-starts_at=interval '30 days'") == '1', 'preparación cerrada')
    sql(cargar + """
      DO $$ BEGIN
        PERFORM pg_temp.prepare_beta1('local',now());
        RAISE EXCEPTION 'Aceptó reiniciar una campaña existente';
      EXCEPTION WHEN SQLSTATE 'P0421' THEN NULL;
      END $$;
      UPDATE public.beta_campaign SET enabled=true WHERE target='local';""")
    try:
        autor, token = jugador(1)
        destino, otro = jugador(2)
        exigir(len(api('/rest/v1/rpc/get_lobby_tables', token, {})) == 3, 'mesas visibles con sesión')
        economia(token, destino)
        soporte(autor, token, otro)
        voz(autor, token, otro)
    finally:
        sql("UPDATE public.beta_campaign SET enabled=false WHERE target='local'")
    informe = api('/rest/v1/rpc/beta_reconcile_ledger', servicio, {})
    exigir(informe['checked'] == 2 and informe['checked_entries'] == 5 and informe['wallet_cents'] == 4800000000
           and all(informe[k] == 0 for k in ['difference_cents', 'invalid_accounts', 'invalid_entries',
                                             'invalid_credits', 'invalid_transfers', 'invalid_games']), 'conciliación')
    print('OK campaña local cerrada y conciliada')
