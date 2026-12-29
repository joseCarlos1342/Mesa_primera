#!/usr/bin/env python3
"""Ensayo local de las migraciones pendientes sobre un dump del esquema remoto.

Uso (desde la raíz del repositorio, sin red):
  python3 supabase/rehearsal/rehearse.py --schema /ruta/schema.sql \
      [--data /ruta/data.sql] [--after 20261107180947] [--restore-drill]

- --schema: salida de `supabase db dump --linked`. No se commitea.
- --data: salida de `supabase db dump --linked --data-only --use-copy`. Solo se
  cargan las tablas y secuencias de `public`; los datos de auth y storage
  (credenciales, sesiones, archivos) se omiten a propósito. Comprueba que las
  migraciones se aplican y no alteran filas existentes. En este modo no se
  ejecuta la suite SQL, cuyos fixtures suponen tablas vacías: ejecutarla aparte
  sin --data.
- --after: versión de la última migración aplicada en el remoto.
- --restore-drill: restaura antes y después de migrar. Sin --data también restaura y
  vuelve a conciliar la campaña sintética cerrada, si se ensayó.

Usa PostgreSQL en un directorio temporal, por socket privado y sin puerto TCP.
No equivale a restaurar un backup real con Vault y roles gestionados.
"""
import argparse, atexit, hashlib, os, pathlib, re, shutil, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
HERE = pathlib.Path(__file__).resolve().parent
MIGRATIONS = ROOT / 'supabase/migrations'
TESTS = ROOT / 'supabase/tests'

# Los contratos históricos que exigen depósitos, ajustes o transferencias
# reales se ensayan sobre el último esquema que permite esas operaciones.
BETA_ONLY = {'20261229103340_beta1_campaign_clock.sql',
             '20261216195121_beta1_session_device.sql',
             '20261216024310_beta1_sms_admission.sql', '20261216030326_beta1_sms_budget.sql',
             '20261214205130_beta1_demo_economy.sql', '20261214212401_beta1_reserve_seat.sql',
             '20261214231006_beta1_demo_transfer.sql', '20261214234803_beta1_hand_limit.sql',
             '20261215010755_beta1_voice_reports.sql', '20261215013358_beta1_ledger_reconciliation.sql',
             '20261215015122_beta1_campaign_close.sql', '20261215031711_beta1_support_limits.sql',
             '20261215041001_beta1_access_review.sql', '20261215041002_beta1_storage_quota.sql',
             '20261215041003_beta1_settlement_review.sql',
             '20261215124930_admin_operaciones_b1.sql', '20261215155113_admin_room_commands_b1.sql',
             '20261215165301_admin_recovery_b1.sql', '20261215231249_admin_recovery_proof_b1.sql',
             '20261216023333_referencias_beta1.sql',
             '20261229115139_beta1_integridad_partidas.sql',
             '20261229120846_beta1_revision_alertas.sql',
             '20261229131407_confirmar_envio_beta1.sql'}
REAL_FIXTURES = {
    'pique_test', 'nextturn_test', 'ledger_fence_test', 'hand_cancel_test',
    'hand_cancel_races', 'hand_cancel_pique', 'ledger_append_only',
    'transfers_test', 'transfers_races', 'integrity_rpcs_test', 'aal2_races',
}

# Pruebas que se ejecutan tras las migraciones: (archivo, base). Las de una misma
# base comparten estado y se ejecutan en este orden.
SUITE = [
    ('20261229103340_beta1_campaign_clock.test.sql', 'beta_clock'),
    ('20261216023333_referencias_beta1.test.sql', 'referencias'),
    ('20261215231249_admin_recovery_proof_b1.test.sql', 'recovery_proof'),
    ('20261215155113_admin_room_commands_b1_races.test.sql', 'room_commands'),
    ('20261215124930_admin_operaciones_b1.test.sql', 'admin_operaciones'),
    ('20261118030000_pique_remote_equivalent_e2e.test.sql', 'pique_test'),
    ('20261119040000_record_recovery_next_turn.test.sql', 'nextturn_test'),
    ('20261121000000_resumed_lease.test.sql', 'nextturn_test'),
    ('20261122010000_claim_recovery_successor.test.sql', 'nextturn_test'),
    ('20261123000000_successor_check.test.sql', 'nextturn_test'),
    ('20261123010000_materialize_successor_discard.test.sql', 'nextturn_test'),
    ('20261124000000_apply_recovered_discard.test.sql', 'nextturn_test'),
    ('20261203000000_apply_recovered_replacements.test.sql', 'nextturn_test'),
    ('20261203000000_recovered_replacements_oracle.test.sql', 'replacements_oracle'),
    ('20261122000000_fence_game_ledger.test.sql', 'ledger_fence_test'),
    ('20261229123038_validar_recibo_premio.test.sql', 'pot_receipts_test'),
    ('20261229123038_validar_recibo_premio_races.test.sql', 'pot_receipts_races'),
    ('20261201000000_restore_admin_aggregate_rpcs.test.sql', 'admin_rpcs_test'),
    ('20261201010000_cancel_active_hand.test.sql', 'hand_cancel_test'),
    ('20261201010001_cancel_active_hand_races.test.sql', 'hand_cancel_races'),
    ('20261202000000_cancel_hand_after_pique.test.sql', 'hand_cancel_pique'),
    ('20261204000000_ledger_append_only_trigger.test.sql', 'ledger_append_only'),
    ('20261205000000_safe_player_transfers.test.sql', 'transfers_test'),
    ('20261205000001_safe_player_transfers_races.test.sql', 'transfers_races'),
    ('20261229131030_proteger_recibos_transferencias.test.sql', 'transfer_privacy'),
    ('20261229131327_validar_asientos_envio.test.sql', 'transfer_proofs'),
    ('20261229131407_confirmar_envio_beta1.test.sql', 'transfer_write'),
    ('20261229131407_confirmar_envio_beta1_races.test.sql', 'transfer_write_races'),
    ('20261206000000_fix_integrity_rpc_grants.test.sql', 'integrity_rpcs_test'),
    ('20261216195121_beta1_session_device.test.sql', 'session_device_test'),
    ('20261229115139_beta1_integridad_partidas_races.test.sql', 'beta_integrity'),
    ('20261229120846_beta1_revision_alertas.test.sql', 'beta_alert_feed'),
    ('20261229120846_beta1_revision_alertas_races.test.sql', 'beta_reviews_races'),
    ('20261213000000_profile_privacy.test.sql', 'profile_privacy_test'),
    ('20261213184434_admin_aal2_guards.test.sql', 'aal2_races'),
    ('20261213185901_replay_rpc_only.test.sql', 'replay_rpc_test'),
    ('20261214034732_notification_read_state.test.sql', 'notification_read_test'),
    ('20261214135829_push_delivery_preferences.test.sql', 'push_preferences_test'),
    ('20261214133855_player_notification_events.test.sql', 'player_events_test'),
    ('20261214135834_support_atomic_ticket.test.sql', 'support_atomic_test'),
    ('20261214144134_notification_health.test.sql', 'notification_health_test'),
    ('20261214144932_beta_bug_report_limits.test.sql', 'beta_reports_test'),
    ('20261214153000_complete_player_signup_profile.test.sql', 'signup_profile_test'),
    ('20261214185003_support_ticket_retry_races.test.sql', 'support_retry_races'),
    ('20261214205130_beta1_demo_economy.test.sql', 'beta_economy'),
    ('20261214205130_beta1_demo_economy_races.test.sql', 'beta_races'),
    ('20261214212401_beta1_reserve_seat.test.sql', 'beta_seat'),
    ('20261214212401_beta1_reserve_seat_races.test.sql', 'beta_seat_races'),
    ('20261214231006_beta1_demo_transfer.test.sql', 'beta_transfer'),
    ('20261214231006_beta1_demo_transfer_races.test.sql', 'beta_transfer_races'),
    ('20261214234803_beta1_hand_limit.test.sql', 'beta_hand'),
    ('20261214234803_beta1_hand_limit_races.test.sql', 'beta_hand_races'),
    ('20261215010755_beta1_voice_reports.test.sql', 'beta_voice'),
    ('20261215010755_beta1_voice_reports_races.test.sql', 'beta_voice_races'),
    ('20261215013358_beta1_ledger_reconciliation.test.sql', 'beta_reconcile'),
    ('20261215013358_beta1_ledger_reconciliation_races.test.sql', 'beta_reconcile_races'),
    ('20261215015122_beta1_campaign_close.test.sql', 'beta_close'),
    ('20261215015122_beta1_campaign_close_races.test.sql', 'beta_close_races'),
    ('20261215031711_beta1_support_limits.test.sql', 'beta_support'),
    ('20261215041001_beta1_access_review.test.sql', 'beta_access_review'),
    ('20261215041002_beta1_storage_quota.test.sql', 'beta_storage_quota'),
    ('20261215041003_beta1_settlement_review.test.sql', 'beta_settlement_review'),
    ('20261215041003_beta1_settlement_review_races.test.sql', 'beta_settlement_review_races'),
    ('20261215041003_beta1_preparation.test.sql', 'beta_preparation'),
    ('20261216024310_beta1_sms_admission.test.sql', 'beta_sms'),
    ('20261216024310_beta1_sms_admission_races.test.sql', 'beta_sms_races'),
    ('20261216030326_beta1_sms_budget.test.sql', 'beta_sms_budget'),
]

BOOTSTRAP = '''CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE supabase_auth_admin;
CREATE SCHEMA extensions; CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE PUBLICATION supabase_realtime;
CREATE TABLE auth.users(id uuid PRIMARY KEY,instance_id uuid,aud text,role text,email text,created_at timestamptz,updated_at timestamptz,phone text,raw_user_meta_data jsonb);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'role' $$;
'''
VAULT = 'CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";'


def pg_bin() -> pathlib.Path:
    for v in ('18', '17'):
        p = pathlib.Path(f'/usr/lib/postgresql/{v}/bin')
        if (p / 'initdb').exists():
            return p
    found = shutil.which('initdb')
    if not found:
        sys.exit('No se encontró initdb de PostgreSQL 17 o 18')
    return pathlib.Path(found).parent


def public_data(dump: str, *, required: set[str] | None = None) -> str:
    """Conserva los SET iniciales, los bloques COPY de public y sus secuencias."""
    out = []
    tables = set()
    copying = keep = False
    header = True
    for line in dump.splitlines(keepends=True):
        if copying:
            if keep:
                out.append(line)
            if line.rstrip('\r\n') == '\\.':
                copying = False
            continue
        if line.startswith('COPY '):
            if not line.rstrip().endswith(' FROM stdin;'):
                sys.exit('Formato COPY no reconocido')
            header, copying = False, True
            match = re.match(r'COPY (?:"public"|public)\.(?:"((?:[^"]|"")+)"|(\w+)) \(', line)
            keep = match is not None
            if match:
                tables.add((match.group(1) or match.group(2)).replace('""', '"'))
                out.append(line)
        elif header and line.startswith(('SET ', 'SELECT pg_catalog.set_config')):
            out.append(line)
        elif line.startswith(("SELECT pg_catalog.setval('\"public\".", "SELECT pg_catalog.setval('public.")):
            out.append(line)
    if copying or not tables:
        sys.exit('Volcado incompleto o sin bloques COPY de public')
    if required and required - tables:
        sys.exit(f'Volcado parcial: faltan {len(required - tables)} tablas de public')
    return ''.join(out)


def auth_user_ids(dump: str) -> list[str]:
    """Solo los id de auth.users, para conservar las FK sin cargar datos personales."""
    ids, cols = [], None
    for line in dump.splitlines():
        if cols is None:
            m = re.match(r'COPY (?:"auth"|auth)\.(?:"users"|users) \((.*)\) FROM stdin;$', line)
            if m:
                cols = [c.strip().strip('"') for c in m.group(1).split(',')]
                idx = cols.index('id')
            continue
        if line == '\\.':
            break
        ids.append(line.split('\t')[idx])
    if not all(re.fullmatch(r'[0-9a-f-]{36}', i) for i in ids):
        sys.exit('auth.users con id inesperado')
    return ids


def schema_hash(ddl: bytes) -> str:
    """Huella del DDL de pg_dump, sin imprimir funciones ni privilegios."""
    ddl = re.sub(rb'^\\(?:un)?restrict [A-Za-z0-9]+\r?$', b'', ddl, flags=re.M)
    # PostgreSQL descompone BETWEEN en dos comparaciones y al restaurar
    # elimina el paréntesis que las agrupa dentro de una cadena de AND.
    ddl = re.sub(rb'^(    CONSTRAINT \w+ CHECK \(\()\((\((\w+) >= \d+\) AND \(\3 <= \d+\))\) AND ',
                 rb'\1\2 AND ', ddl, flags=re.M)
    return hashlib.sha256(ddl).hexdigest()


ADMIN_FIRST = '20261215124930_admin_operaciones_b1.sql'


def apply_migrations(run, after: str, *, stable_db: str | None, beta_db: str = 'postgres', before_admin=None) -> bool:
    """A partir de la primera migración exclusiva, conservar los dos contratos."""
    pending = sorted(p for p in MIGRATIONS.glob('*.sql') if p.name.split('_')[0] > after)
    split = False
    for path in pending:
        if stable_db and not split and path.name in BETA_ONLY:
            clone = stable_db if beta_db == 'postgres' else beta_db
            run(f'plantilla {clone}', f'CREATE DATABASE {clone} TEMPLATE postgres')
            split = True
        if before_admin and path.name == ADMIN_FIRST:
            before_admin()
        sql = path.read_text()
        if split and path.name not in BETA_ONLY:
            run(f'estable: {path.name}', sql, stable_db)
        run(f'{path.name} {hashlib.sha256(path.read_bytes()).hexdigest()[:16]}', sql,
            beta_db if split else 'postgres')
    print(f'   {len(pending)} migraciones aplicadas', flush=True)
    return split


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--schema', required=True, type=pathlib.Path)
    ap.add_argument('--data', type=pathlib.Path)
    ap.add_argument('--after', default='20261107180947')
    ap.add_argument('--restore-drill', action='store_true')
    args = ap.parse_args()

    pg = pg_bin()
    tmp = pathlib.Path(tempfile.mkdtemp(prefix='mesa-rehearsal-'))
    os.chmod(tmp, 0o700)
    data_dir, sock = tmp / 'data', tmp / 'sock'
    sock.mkdir()
    for k in ('PGHOSTADDR', 'PGPASSWORD', 'PGSERVICE', 'DATABASE_URL'):
        os.environ.pop(k, None)
    os.environ.update(PGHOST=str(sock), PGPORT='5432', PGUSER='postgres', PGDATABASE='postgres')
    subprocess.run([pg / 'initdb', '-D', data_dir, '--no-locale', '-U', 'postgres', '-A', 'trust'],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run([pg / 'pg_ctl', '-D', data_dir, '-o', f'-k {sock} -c listen_addresses= -c wal_level=logical',
                    '-l', tmp / 'pg.log', 'start'], check=True, stdout=subprocess.DEVNULL)
    atexit.register(shutil.rmtree, tmp, True)
    atexit.register(subprocess.run, [pg / 'pg_ctl', '-D', data_dir, '-m', 'fast', 'stop'],
                    stdout=subprocess.DEVNULL)

    def run(name: str, sql: str, db: str = 'postgres') -> None:
        subprocess.run([pg / 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-d', db], input=sql, text=True,
                       check=True, timeout=600, stdout=subprocess.DEVNULL, cwd=TESTS)
        print('OK', name, flush=True)

    def query(sql: str, db: str = 'postgres') -> str:
        return subprocess.check_output([pg / 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', sql],
                                       text=True)

    def fingerprints(db: str, tables: list[str], schema: str = 'public') -> dict[str, str]:
        # Ordenar huellas de longitud fija evita ambigüedades si una fila contiene separadores.
        return {table: query(f"""
            SELECT count(*) || ':' || encode(sha256(convert_to(coalesce(string_agg(h, '' ORDER BY h), ''), 'UTF8')), 'hex')
            FROM (SELECT encode(sha256(convert_to(x::text, 'UTF8')), 'hex') AS h
                  FROM "{schema}"."{table.replace('"', '""')}" x) rows
        """, db).strip() for table in tables}

    def schema_digest(db: str) -> str:
        return schema_hash(subprocess.check_output([pg / 'pg_dump', '--schema-only', db]))

    def inventory(db: str) -> dict:
        result = {'esquema': schema_digest(db)}
        for schema in ('public', 'auth', 'storage'):
            tables = query(f"SELECT tablename FROM pg_tables WHERE schemaname='{schema}' ORDER BY 1", db)
            result[schema] = fingerprints(db, tables.splitlines(), schema)
        sequences = query("""SELECT format('%I.%I', schemaname, sequencename) FROM pg_sequences
                             WHERE schemaname IN ('public','storage','auth') ORDER BY 1""", db)
        result['secuencias'] = {seq: query(f'SELECT last_value,is_called FROM {seq}', db)
                                for seq in sequences.splitlines()}
        return result

    def restore(source: str, target: str) -> None:
        expected = inventory(source)
        archive = tmp / f'{source}.dump'
        subprocess.run([pg / 'pg_dump', '-Fc', '-f', archive, source], check=True)
        subprocess.run([pg / 'createdb', '-T', 'template0', target], check=True)
        subprocess.run([pg / 'pg_restore', '--single-transaction', '--exit-on-error', '-d', target, archive],
                       check=True)
        actual = inventory(target)
        for part in expected:
            if expected[part] != actual[part]:
                sys.exit(f'La restauración de {source} difiere en {part}')
        census = query("""
            SELECT format('%s tablas con RLS, %s políticas en public, %s tablas Realtime, triggers en auth.users=%s',
              (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')
                 AND relrowsecurity),
              (SELECT count(*) FROM pg_policies WHERE schemaname='public'),
              (SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime'),
              (SELECT count(*) FROM pg_trigger WHERE tgrelid='auth.users'::regclass AND NOT tgisinternal))
        """, target).strip()
        print(f"OK restauración {target}: {len(actual['public'])} tablas de public, "
              f"{len(actual['secuencias'])} secuencias, {census} (Auth y Storage simulados)", flush=True)

    run('bootstrap sintético', BOOTSTRAP + (HERE / 'storage-stub.sql').read_text())
    schema = args.schema.read_text()
    if schema.count(VAULT) != 1:
        sys.exit('El dump no tiene la línea esperada de supabase_vault')
    run('esquema remoto ' + hashlib.sha256(schema.encode()).hexdigest()[:16], schema.replace(VAULT, ''))

    tables: list[str] = []
    before: dict[str, str] = {}
    if args.data:
        dump = args.data.read_text()
        tables = query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1").splitlines()
        data = public_data(dump, required=set(tables) if args.restore_drill else None)
        ids = auth_user_ids(dump)
        run(f'{len(ids)} id de auth.users (sin otros campos)',
            'INSERT INTO auth.users(id) VALUES ' + ','.join(f"('{i}')" for i in ids) + ';' if ids else 'SELECT 1')
        run('datos de public (auth y storage omitidos)', data)
        before = fingerprints('postgres', tables)
        rows = sum(int(v.split(':')[0]) for v in before.values())
        print(f'   {len(tables)} tablas, {rows} filas', flush=True)

    if args.restore_drill:
        restore('postgres', 'baseline_restored')

    def save_admin_baseline() -> None:
        subprocess.run([pg / 'pg_dump', '-Fc', '-f', tmp / 'admin_before.dump', 'postgres'], check=True)

    already_beta = query("SELECT to_regclass('public.beta_campaign') IS NOT NULL").strip() == 't'
    if already_beta and not args.data:
        print('Esquema de campaña: las pruebas del contrato anterior requieren una copia previa a B1.', flush=True)
    pre_beta = apply_migrations(run, args.after, stable_db=None if args.data or already_beta else 'pre_beta',
                                before_admin=save_admin_baseline if args.restore_drill else None)

    if args.data:
        after = fingerprints('postgres', tables)
        changed = [t for t in tables if before[t] != after[t]]
        if changed:
            sys.exit(f'Las migraciones alteraron datos existentes: {changed}')
        print('OK datos existentes intactos tras las migraciones', flush=True)

    if args.restore_drill:
        # Restaurar antes de que los fixtures escriban en los clones.
        restore('postgres', 'restored')
        print('OK pg_dump -Fc / pg_restore reproduce el contenido migrado', flush=True)
    created = {'postgres'}
    # Las pruebas de comportamiento usan fixtures que suponen tablas vacías;
    # con datos reales solo se comprueba aplicación, integridad y restauración.
    for name, db in ([] if args.data else SUITE):
        if already_beta and db in REAL_FIXTURES:
            print(f'NO APLICA (contrato anterior a B1) {name}', flush=True)
            continue
        if not (TESTS / name).exists():
            sys.exit(f'Falta la prueba {name}')
        if db not in created:
            template = 'pre_beta' if pre_beta and db in REAL_FIXTURES else 'postgres'
            run(f'clon {db} de {template}', f'CREATE DATABASE {db} TEMPLATE {template}')
            created.add(db)
        sql = (TESTS / name).read_text().replace('\\set ON_ERROR_STOP on', '')
        run(name, sql, db)

    if args.restore_drill:
        if 'beta_close' in created:
            if pre_beta and query("SELECT to_regclass('public.beta_campaign') IS NULL AND "
                                  "to_regprocedure('public.beta_reconcile_ledger()') IS NULL", 'pre_beta').strip() != 't':
                sys.exit('El esquema común contiene objetos exclusivos de la campaña')
            restore('beta_close', 'beta_close_restored')
            run('campaña restaurada y conciliada tras el cierre', (TESTS / 'fixtures' / 'beta_archive.sql').read_text() + """
                BEGIN READ ONLY;
                SET LOCAL request.jwt.claims='{"role":"service_role"}';
                DO $$ BEGIN
                  IF pg_temp.beta_ready_for_archive() IS NOT TRUE OR public.beta_campaign_active('local')
                    OR (SELECT count(*) FROM public.ledger)=0
                  THEN RAISE EXCEPTION 'La copia restaurada no acredita un cierre completo'; END IF;
                END $$;
                ROLLBACK;
            """, 'beta_close_restored')
    # Antes de abrir escrituras, probar la vuelta al contrato inmediatamente anterior
    # al panel. El respaldo se restaura en otra base sin tocar la que ya se migró.
    prior = tmp / 'admin_before.dump'
    if args.restore_drill and prior.exists():
        subprocess.run([pg / 'createdb', '-T', 'template0', 'admin_previous'], check=True)
        subprocess.run([pg / 'pg_restore', '--single-transaction', '--exit-on-error', '-d', 'admin_previous', prior],
                       check=True)
        legacy = """SELECT has_table_privilege('authenticated','public.broadcast_messages','INSERT')
            AND has_table_privilege('authenticated','public.broadcast_deliveries','INSERT')
            AND has_table_privilege('authenticated','public.admin_mfa_recovery_codes','INSERT')
            AND has_table_privilege('authenticated','public.admin_mfa_recovery_codes','DELETE')
            AND has_table_privilege('authenticated','public.admin_mfa_recovery_codes','UPDATE')
            AND has_column_privilege('authenticated','public.admin_mfa_recovery_codes','code_hash','SELECT')
            AND to_regprocedure('public.admin_issue_room_command(jsonb)') IS NULL
            AND to_regclass('public.beta_campaign') IS NOT NULL"""
        if query(legacy, 'admin_previous').strip() != 't':
            sys.exit('La copia previa no admite el contrato anterior del panel')
        # La copia se hizo justo antes del panel. Repetir también las migraciones
        # posteriores para que la recuperación siga cubriendo la campaña completa.
        for path in sorted(MIGRATIONS.glob('*.sql')):
            if path.name >= ADMIN_FIRST:
                run(f'reaplicación de {path.name}', path.read_text(), 'admin_previous')
        if schema_digest('admin_previous') != schema_digest('restored'):
            sys.exit('El esquema tras la reaplicación no coincide con el de la campaña')
        if query("""SELECT to_regprocedure('public.admin_issue_room_command(jsonb)') IS NOT NULL
                     AND NOT has_table_privilege('authenticated','public.broadcast_messages','INSERT')
                     AND NOT has_column_privilege('authenticated','public.admin_mfa_recovery_codes','code_hash','SELECT')
                     AND NOT has_column_privilege('service_role','public.admin_mfa_recovery_codes','code_hash','SELECT')
                     AND NOT has_function_privilege('authenticated','public.admin_rotate_recovery_codes_verified(uuid,uuid,text[])','EXECUTE')
                     AND has_function_privilege('service_role','public.admin_rotate_recovery_codes_verified(uuid,uuid,text[])','EXECUTE')
                     AND has_function_privilege('authenticated','public.admin_approve_recovery_batch(uuid,text[])','EXECUTE')
                     AND NOT has_table_privilege('service_role','public.admin_mfa_recovery_codes','INSERT,UPDATE,DELETE')
                     AND NOT has_function_privilege('authenticated','public.admin_claim_room_command(uuid,jsonb)','EXECUTE')""", 'admin_previous').strip() != 't':
            sys.exit('No se recuperaron los permisos de la edición nueva')
        print('OK reversión previa a escrituras y reaplicación del panel', flush=True)
    elif args.restore_drill:
        print('AVISO: no se ensayó la reversión del panel. Falta el esquema previo.', flush=True)
    print('ENSAYO COMPLETO')


if __name__ == '__main__':
    main()
