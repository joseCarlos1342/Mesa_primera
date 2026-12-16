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


def api(ruta, token, datos=None, *, mime=None, denegar=False, metodo=None, rechazo_sms=None, alta_cerrada=False):
    # Sin redirecciones ni proxies. Los errores no incluyen cabeceras, rutas de objetos ni respuestas.
    conexion = http.client.HTTPConnection(HOST, PORT, timeout=10)
    headers = {'apikey': servicio if token == servicio else anon, 'Authorization': 'Bearer ' + token,
               'Content-Type': mime or 'application/json'}
    cuerpo = datos if mime or datos is None else json.dumps(datos)
    try:
        conexion.request(metodo or ('GET' if datos is None else 'POST'), ruta, cuerpo, headers)
        respuesta = conexion.getresponse()
        contenido = respuesta.read()
        paso = ruta.split('/object/')[0].split('?')[0].split('/factors/')[0].split('/admin/users/')[0]
        if alta_cerrada:
            codigo = json.loads(contenido).get('error_code')
            exigir(respuesta.status in (400, 403, 422) and codigo == 'signup_disabled',
                   f'alta cerrada {paso} HTTP {respuesta.status} ({codigo})')
            return
        if rechazo_sms is not None:
            estado, motivo = rechazo_sms
            exigir(respuesta.status == estado and motivo in contenido, f'pausa de SMS {paso} HTTP {respuesta.status}')
            return
        if denegar:
            if ruta.startswith('/rest/v1/rpc/admin_'):
                permitidos = (403,)
            elif ruta == '/rest/v1/rpc/beta_reserve_sms':
                permitidos = (401, 403)
            else:
                permitidos = (400, 403, 404)
            exigir(respuesta.status in permitidos, f'denegación {paso} HTTP {respuesta.status}')
            return
        exigir(200 <= respuesta.status < 300, f'{paso} HTTP {respuesta.status}')
        return json.loads(contenido) if contenido and 'json' in respuesta.getheader('Content-Type', '') else contenido
    finally:
        conexion.close()


def comprobar_altas_cerradas():
    # Desactivar el hook solo en este clon evita confundir su rechazo con el
    # interruptor general que se usará antes de instalar el esquema de la beta.
    import tomllib
    auth = tomllib.loads((WORK / 'supabase/config.toml').read_text())['auth']
    exigir(not auth['hook']['before_user_created']['enabled'] and
           '573000000000' in auth['sms']['test_otp'], 'clon sin hook y con OTP local')
    exigir(api('/auth/v1/settings', anon).get('disable_signup') is True, 'cierre general de altas')
    clave = secrets.token_urlsafe(24)
    api('/auth/v1/signup', anon, {'email': 'alta@example.com', 'password': clave}, alta_cerrada=True)
    api('/auth/v1/otp', anon, {'phone': '+573000000000', 'create_user': True}, alta_cerrada=True)
    exigir(sql("SELECT count(*) FROM auth.users") == '0', 'sin altas directas')
    datos = {'phone': '15550100002', 'password': clave}
    cuenta = api('/auth/v1/admin/users', servicio, {
        **datos, 'phone_confirm': True, 'user_metadata': {'username': 'preexistente'}})
    acceso = api('/auth/v1/token?grant_type=password', anon, datos)
    exigir(acceso['user']['id'] == cuenta['id'], 'acceso de cuenta existente')
    print('OK altas directas cerradas por teléfono y correo, acceso de cuenta existente')


def alta_controlada():
    # Solo el mapa de prueba de Docker. Nunca pasar un número de usuario.
    import tomllib
    auth = tomllib.loads((WORK / 'supabase/config.toml').read_text())['auth']
    phone = '573000000000'
    exigir(phone in auth['sms']['test_otp'],
           'SMS local sin proveedor')
    data = {'phone': '+' + phone, 'create_user': True, 'data': {'username': 'ensayoalta'}}
    api('/auth/v1/otp', anon, data, denegar=True)
    exigir(sql("SELECT count(*) FROM auth.users") == '0', 'rechazo de alta directa')
    sql("INSERT INTO public.beta_sms_limits(enabled,total_cap,day_cap,phone_cap) VALUES(true,20,10,3)")
    ruta = '/rest/v1/rpc/beta_reserve_sms'
    argumentos = {'p_target': 'local', 'p_phone': data['phone'], 'p_purpose': 'register'}
    api(ruta, anon, argumentos, denegar=True)
    ticket = api(ruta, servicio, argumentos)
    exigir(bool(ticket), 'reserva de SMS')
    data['data']['beta1_ticket'] = ticket
    api('/auth/v1/otp', anon, data)
    exigir(sql("SELECT count(*) FROM public.beta_sms_attempts WHERE redeemed") == '1', 'consumo del permiso')
    sesion = api('/auth/v1/verify', anon, {
        'phone': data['phone'], 'type': 'sms', 'token': auth['sms']['test_otp'][phone]})
    exigir(bool(sesion.get('access_token')), 'OTP local')
    token = sesion['access_token']
    clave = f'{secrets.randbelow(1000000):06d}'
    api('/auth/v1/user', token, {'password': clave}, metodo='PUT')
    api('/rest/v1/rpc/sync_my_auth_profile', token, {'p_confirm_pin': True})
    api('/rest/v1/rpc/claim_beta_credit', token, {'p_kind': 'welcome'})
    dispositivo = str(uuid.uuid4())
    api('/rest/v1/rpc/register_trusted_device', token, {'p_device_id': dispositivo, 'p_trust_days': 30})
    sesion = api('/auth/v1/token?grant_type=password', anon, {'phone': data['phone'], 'password': clave})
    token = sesion['access_token']
    rotar = '/rest/v1/rpc/rotate_my_profile_device'
    actual = api(rotar, token, {})
    exigir(actual == api(rotar, token, {}), 'renovación de la misma sesión')
    nueva = api('/auth/v1/token?grant_type=password', anon, {'phone': data['phone'], 'password': clave})
    siguiente = api(rotar, nueva['access_token'], {})
    exigir(actual != siguiente, 'rotación con otra sesión de Auth')
    api(rotar, token, {}, denegar=True)
    api('/auth/v1/logout?scope=local', nueva['access_token'], {}, metodo='POST')
    exigir(api('/auth/v1/user', token)['id'] == sesion['user']['id'], 'la sesión anterior sigue en Auth')
    api(rotar, token, {}, denegar=True)
    token = api('/auth/v1/token?grant_type=password', anon, {'phone': data['phone'], 'password': clave})['access_token']
    exigir(api(rotar, token, {}) not in (actual, siguiente), 'ingreso posterior al cierre local')
    print('OK rechazo de la sesión desplazada antes y después del cierre local y acceso posterior')
    for referencia, esperado in [(dispositivo, True), (str(uuid.uuid4()), False)]:
        exigir(api('/rest/v1/rpc/is_device_trusted', token,
                   {'p_phone': data['phone'], 'p_device_id': referencia}) is esperado, 'reconocimiento de dispositivo')
    print('OK rechazo de alta directa, OTP simulado, PIN y distinción de dispositivos')
    return recuperar_pin(data['phone'], auth['sms']['test_otp'][phone], sesion['user']['id'], clave, dispositivo)


def recuperar_pin(telefono, otp, jugador_id, clave, dispositivo):
    ruta = '/rest/v1/rpc/beta_reserve_sms'
    argumentos = {'p_target': 'local', 'p_phone': telefono, 'p_purpose': 'recovery'}
    # Pausar los envíos debe preservar el acceso con PIN del dispositivo conocido.
    sql("UPDATE public.beta_sms_limits SET enabled=false")
    try:
        exigir(api(ruta, servicio, argumentos) is None, 'pausa de SMS')
        acceso = api('/auth/v1/token?grant_type=password', anon, {'phone': telefono, 'password': clave})
        exigir(api('/rest/v1/rpc/is_device_trusted', acceso['access_token'],
                   {'p_phone': telefono, 'p_device_id': dispositivo}) is True, 'acceso con SMS pausados')
        exigir(sql("SELECT count(*) FROM public.beta_sms_attempts") == '1', 'pausa sin consumo')
    finally:
        sql("UPDATE public.beta_sms_limits SET enabled=true")
    nueva = f'{(int(clave) + 1) % 1000000:06d}'
    exigir(bool(api(ruta, servicio, argumentos)), 'reserva de recuperación')
    api('/auth/v1/otp', anon, {'phone': telefono, 'create_user': False})
    recuperada = api('/auth/v1/verify', anon, {
        'phone': telefono, 'type': 'sms', 'token': otp})
    exigir(recuperada['user']['id'] == jugador_id, 'identidad de recuperación')
    api('/auth/v1/user', recuperada['access_token'], {'password': nueva}, metodo='PUT')
    api('/rest/v1/rpc/sync_my_auth_profile', recuperada['access_token'], {'p_confirm_pin': True})
    login = '/auth/v1/token?grant_type=password'
    api(login, anon, {'phone': telefono, 'password': clave}, denegar=True)
    final = api(login, anon, {'phone': telefono, 'password': nueva})
    exigir(final['user']['id'] == jugador_id and
           sql("SELECT count(*) FROM public.beta_sms_attempts") == '2', 'PIN nuevo sin SMS adicional')
    print('OK pausa sin bloquear el PIN, recuperación simulada y rechazo del PIN anterior')
    return final['user']['id'], final['access_token']


def probar_pausa_sms(credenciales, sesion, cuota):
    # El mapa test_otp elude tanto la cuota de Auth como el hook. Probar con
    # otra identidad ficticia y exigir el receptor local antes de solicitar nada.
    exigir(cuota in ('0', '30'), 'cuota de SMS del clon')
    esperados = [
        'GOTRUE_HOOK_SEND_SMS_ENABLED=true',
        'GOTRUE_HOOK_SEND_SMS_URI=pg-functions://postgres/public/ensayo_sms_local',
        'GOTRUE_RATE_LIMIT_SMS_SENT=' + cuota,
    ]
    filtro = ' '.join(f'(eq . "{valor}")' for valor in esperados)
    plantilla = '{{range .Config.Env}}{{if or ' + filtro + '}}{{println .}}{{end}}{{end}}'
    variables = subprocess.check_output([
        'docker', 'inspect', '--format', plantilla, 'supabase_auth_Mesa_primera_local',
    ], text=True).strip().splitlines()
    exigir(set(variables) == set(esperados), 'interceptor local y cuota de Auth')
    rechazo = (429, b'over_sms_send_rate_limit') if cuota == '0' else (403, b'ensayo-sms-local')
    sql("UPDATE public.beta_sms_limits SET enabled=false")
    try:
        api('/auth/v1/otp', anon, {'phone': credenciales['phone'], 'create_user': False}, rechazo_sms=rechazo)
        api('/auth/v1/user', sesion['access_token'], {'phone': '15550100003'}, metodo='PUT', rechazo_sms=rechazo)
        nueva = api('/auth/v1/token?grant_type=password', anon, credenciales)
        exigir(nueva['user']['id'] == sesion['user']['id'] and
               sql("SELECT count(*) FROM public.beta_sms_attempts") == '2', 'acceso y cuotas tras la pausa')
        print(f'OK Auth con cuota {cuota}, código y cambio de teléfono HTTP {rechazo[0]}, acceso conservado')
        return nueva
    finally:
        sql("UPDATE public.beta_sms_limits SET enabled=true")


def jugador(numero):
    telefono = f'1555010000{numero}'
    credenciales = {'phone': telefono, 'password': secrets.token_urlsafe(24)}
    usuario = api('/auth/v1/admin/users', servicio, {
        **credenciales, 'phone_confirm': True, 'user_metadata': {'username': f'prueba{numero}'}})
    sesion = api('/auth/v1/token?grant_type=password', anon, credenciales)
    if cuota := os.environ.get('MESA_TEST_SMS_RATE'):
        sesion = probar_pausa_sms(credenciales, sesion, cuota)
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


def verificar_totp(inicial):
    import base64
    import hmac
    import time

    factor = api('/auth/v1/factors', inicial, {'factor_type': 'totp', 'friendly_name': 'Ensayo B1'})
    ruta = '/auth/v1/factors/' + factor['id']
    desafio = api(ruta + '/challenge', inicial, {})
    secreto = base64.b32decode(factor['totp']['secret'])
    contador = (int(time.time()) // 30).to_bytes(8, 'big')
    digest = hmac.digest(secreto, contador, 'sha1')
    offset = digest[-1] & 15
    valor = int.from_bytes(digest[offset:offset + 4], 'big') & 0x7fffffff
    verificada = api(ruta + '/verify', inicial, {
        'challenge_id': desafio['id'], 'code': f'{valor % 1000000:06d}'})
    return factor['id'], verificada['access_token']


def recuperar_admin():
    """Ensayo del contrato de Auth y las RPC del panel B1 en el clon desechable."""
    exigir(sql("SELECT to_regprocedure('public.admin_approve_recovery_batch(uuid,text[])') IS NOT NULL") == 't',
           'faltan las migraciones del panel B1')
    correo = f'ensayo-{uuid.uuid4().hex}@example.invalid'
    usuario = api('/auth/v1/admin/users', servicio, {
        'email': correo, 'password': secrets.token_urlsafe(24), 'email_confirm': True})
    admin = str(uuid.UUID(usuario['id']))
    exigir(sql(f"UPDATE public.profiles SET role='admin' WHERE id='{admin}' RETURNING role") == 'admin',
           'perfil sintético de administración')
    # Generar y canjear solo en memoria. Sin SMTP, navegador ni redirecciones externas.
    enlace = api('/auth/v1/admin/generate_link', servicio, {'type': 'recovery', 'email': correo})
    datos = {'type': 'recovery', 'token_hash': enlace['hashed_token']}
    sesion = api('/auth/v1/verify', anon, datos)
    exigir(sesion['user']['id'] == admin, 'identidad del enlace')
    api('/auth/v1/verify', anon, datos, denegar=True)
    clave = secrets.token_urlsafe(24)
    api('/auth/v1/user', sesion['access_token'], {'password': clave}, metodo='PUT')
    login = '/auth/v1/token?grant_type=password'
    credenciales = {'email': correo, 'password': clave}
    inicial = api(login, anon, credenciales)['access_token']
    lote = {'p_batch': str(uuid.uuid4()), 'p_hashes': [secrets.token_hex(32) for _ in range(8)]}
    aprobar = '/rest/v1/rpc/admin_approve_recovery_batch'
    api(aprobar, inicial, lote, denegar=True)

    factor_id, verificada = verificar_totp(inicial)
    api(aprobar, verificada, lote)
    rotar = '/rest/v1/rpc/admin_rotate_recovery_codes_verified'
    api(rotar, servicio, dict(lote, p_admin_id=admin))
    api(rotar, servicio, dict(lote, p_admin_id=admin), denegar=True)

    acceso = api(login, anon, credenciales)['access_token']
    exigir(any(f['id'] == factor_id and f['status'] == 'verified'
               for f in api('/auth/v1/user', acceso)['factors']), 'factor activo')
    canjear = '/rest/v1/rpc/admin_consume_recovery_code'
    codigo = {'p_admin': admin, 'p_hash': lote['p_hashes'][0]}
    api(canjear, acceso, codigo, denegar=True)
    exigir(api(canjear, servicio, codigo) is True and api(canjear, servicio, codigo) is False,
           'canje único de recuperación')
    api(f"/auth/v1/admin/users/{admin}/factors/{factor_id}", servicio, metodo='DELETE')
    actual = api(login, anon, credenciales)
    exigir(actual['user']['id'] == admin and not actual['user'].get('factors'), 'retirada del factor perdido')
    nuevo_id, nueva_sesion = verificar_totp(actual['access_token'])
    exigir(nuevo_id != factor_id and any(f['id'] == nuevo_id and f['status'] == 'verified'
           for f in api('/auth/v1/user', nueva_sesion)['factors']), 'nuevo factor confirmado')
    print('OK enlace de un uso, contraseña, TOTP, lote autorizado, canje único y nuevo factor')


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
    if os.environ.get('MESA_TEST_SIGNUP_CLOSED') == '1':
        comprobar_altas_cerradas()
        raise SystemExit(0)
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
        autor, token = alta_controlada()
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
    if os.environ.get('MESA_TEST_ADMIN_RECOVERY') == '1':
        recuperar_admin()
