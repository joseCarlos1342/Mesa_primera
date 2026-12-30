#!/usr/bin/env python3
"""Ensayo local de las migraciones pendientes sobre un dump del esquema remoto.

Uso (desde la raíz del repositorio, sin red):
  python3 supabase/rehearsal/rehearse.py --schema /ruta/schema.sql \
      [--data /ruta/data.sql] [--after 20261107180947] [--restore-drill] [--benchmark]

- --schema: salida de `supabase db dump --linked`. No se commitea.
- --data: salida de `supabase db dump --linked --data-only --use-copy`. Solo se
  cargan las tablas y secuencias de `public`; los datos de auth y storage
  (credenciales, sesiones, archivos) se omiten a propósito. Comprueba que las
  migraciones se aplican y no alteran filas existentes. En este modo no se
  ejecuta la suite SQL, cuyos fixtures suponen tablas vacías: ejecutarla aparte
  sin --data.
- --after: versión de la última migración aplicada en el remoto.

Usa PostgreSQL en un directorio temporal, por socket privado y sin puerto TCP.
No equivale a restaurar un backup real con Vault y roles gestionados.
"""
import argparse, atexit, hashlib, json, os, pathlib, re, shutil, statistics, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
HERE = pathlib.Path(__file__).resolve().parent
MIGRATIONS = ROOT / 'supabase/migrations'
TESTS = ROOT / 'supabase/tests'
# Se ejecuta sobre el clon anterior a la migración, fuera de la suite posterior.
REFERENCE_UPGRADE_TEST = '20261216025709_referencias_previas.test.sql'

# Pruebas que se ejecutan tras las migraciones: (archivo, base). Las de una misma
# base comparten estado y se ejecutan en este orden.
SUITE = [
    ('20261222230000_bonus_races.test.sql', 'bonus_races'),
    ('20261215231252_admin_recovery_proof_estable.test.sql', 'recovery_proof'),
    ('20261215155114_admin_room_commands_estable_races.test.sql', 'room_commands'),
    ('20261215135700_admin_operaciones_estable.test.sql', 'admin_operaciones'),
    ('20261229215026_admin_broadcast_por_referencia.test.sql', 'broadcast_reference'),
    ('20261229181208_admin_ledger_finished_games.test.sql', 'admin_ledger_real'),
    ('20261216025709_referencias_dinero_real.test.sql', 'referencias_real'),
    ('20261118030000_pique_remote_equivalent_e2e.test.sql', 'postgres'),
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
    ('20261229125133_compatibilidad_premio_comercial.test.sql', 'pot_receipts_test'),
    ('20261229125133_compatibilidad_premio_comercial_races.test.sql', 'pot_receipts_test'),
    ('20261201000000_restore_admin_aggregate_rpcs.test.sql', 'admin_rpcs_test'),
    ('20261201010000_cancel_active_hand.test.sql', 'hand_cancel_test'),
    ('20261201010001_cancel_active_hand_races.test.sql', 'hand_cancel_races'),
    ('20261202000000_cancel_hand_after_pique.test.sql', 'hand_cancel_pique'),
    ('20261204000000_ledger_append_only_trigger.test.sql', 'ledger_append_only'),
    ('20261205000000_safe_player_transfers.test.sql', 'transfers_test'),
    ('20261205000001_safe_player_transfers_races.test.sql', 'transfers_races'),
    ('20261229131030_proteger_recibos_transferencias.test.sql', 'transfer_privacy'),
    ('20261229131327_validar_asientos_envio.test.sql', 'transfer_proofs'),
    ('20261229131400_confirmar_transferencia_comercial.test.sql', 'transfer_write'),
    ('20261229131400_confirmar_transferencia_comercial_races.test.sql', 'transfer_write_races'),
    ('20261206000000_fix_integrity_rpc_grants.test.sql', 'integrity_rpcs_test'),
    ('20261213000000_profile_privacy.test.sql', 'profile_privacy_test'),
    ('20261213184434_admin_aal2_guards.test.sql', 'aal2_races'),
    ('20261213185901_replay_rpc_only.test.sql', 'replay_rpc_test'),
    ('20261214034732_notification_read_state.test.sql', 'notification_read_test'),
    ('20261214135829_push_delivery_preferences.test.sql', 'push_preferences_test'),
    ('20261214133855_player_notification_events.test.sql', 'player_events_test'),
    ('20261214135834_support_atomic_ticket.test.sql', 'support_atomic_test'),
    ('20261214144134_notification_health.test.sql', 'notification_health_test'),
    ('20261214153000_complete_player_signup_profile.test.sql', 'signup_profile_test'),
    ('20261214185003_support_ticket_retry_races.test.sql', 'support_retry_races'),
    ('20261228185048_automatic_game_recovery.test.sql', 'automatic_recovery_test'),
    ('20261228185048_automatic_game_recovery_races.test.sql', 'automatic_recovery_races'),
    ('20261228213124_game_integrity.test.sql', 'game_integrity_test'),
    ('20261229011030_admin_alert_feed.test.sql', 'alert_feed_test'),
    ('20261229015051_transfer_lookup_limits.test.sql', 'lookup_limit_test'),
    ('20261229035800_player_recovery_receipt.test.sql', 'recovery_receipt_test'),
    ('20261229044902_commercial_ledger_reconciliation.test.sql', 'commercial_ledger_test'),
    ('20261229044902_commercial_ledger_reconciliation_races.test.sql', 'commercial_ledger_races'),
    ('20261229051314_admin_shared_device_directory.test.sql', 'shared_device_directory_test'),
    ('20261229055336_collusion_reviews_races.test.sql', 'collusion_reviews_races'),
    ('20261229084732_commercial_game_finished_at.test.sql', 'game_finished_at_test'),
]

BOOTSTRAP = '''CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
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


def public_data(dump: str) -> str:
    """Conserva los SET iniciales, los bloques COPY de public y sus secuencias."""
    out, keep, header = [], False, True
    for line in dump.splitlines(keepends=True):
        if line.startswith('COPY '):
            header = False
            keep = line.startswith('COPY "public".')
        if header and (line.startswith('SET ') or line.startswith('SELECT pg_catalog.set_config')):
            out.append(line)
        elif line.startswith("SELECT pg_catalog.setval('\"public\"."):
            out.append(line)
        elif keep:
            out.append(line)
            if line == '\\.\n':
                keep = False
    return ''.join(out)


def auth_user_ids(dump: str) -> list[str]:
    """Solo los id de auth.users, para conservar las FK sin cargar datos personales."""
    ids, cols = [], None
    for line in dump.splitlines():
        if cols is None:
            m = re.match(r'COPY "auth"\."users" \((.*)\) FROM stdin;$', line)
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


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--schema', required=True, type=pathlib.Path)
    ap.add_argument('--data', type=pathlib.Path)
    ap.add_argument('--after', default='20261107180947')
    ap.add_argument('--restore-drill', action='store_true')
    ap.add_argument('--benchmark', action='store_true', help='Medir recibos de recuperación, repeticiones e integridad con datos sintéticos')
    args = ap.parse_args()
    if args.benchmark and args.data:
        ap.error('El ensayo de rendimiento requiere una copia de solo esquema')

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

    def fingerprints(db: str, tables: list[str]) -> dict[str, str]:
        return {t: query(f"select count(*)||':'||encode(sha256(convert_to(coalesce(string_agg(x::text,'|' "
                         f"order by x::text),''),'UTF8')),'hex') from public.\"{t}\" x", db).strip()
                for t in tables}

    run('bootstrap sintético', BOOTSTRAP + (HERE / 'storage-stub.sql').read_text())
    schema = args.schema.read_text()
    if schema.count(VAULT) != 1:
        sys.exit('El dump no tiene la línea esperada de supabase_vault')
    run('esquema remoto ' + hashlib.sha256(schema.encode()).hexdigest()[:16], schema.replace(VAULT, ''))

    tables: list[str] = []
    before: dict[str, str] = {}
    if args.data:
        dump = args.data.read_text()
        ids = auth_user_ids(dump)
        run(f'{len(ids)} id de auth.users (sin otros campos)',
            'INSERT INTO auth.users(id) VALUES ' + ','.join(f"('{i}')" for i in ids) + ';' if ids else 'SELECT 1')
        run('datos de public (auth y storage omitidos)', public_data(dump))
        tables = query("select string_agg(tablename,',' order by tablename) from pg_tables "
                       "where schemaname='public'").strip().split(',')
        before = fingerprints('postgres', tables)
        rows = sum(int(v.split(':')[0]) for v in before.values())
        print(f'   {len(tables)} tablas, {rows} filas', flush=True)

    pending = sorted(p for p in MIGRATIONS.glob('*.sql') if p.name.split('_')[0] > args.after)
    for path in pending:
        if args.restore_drill and path.name == '20261215135700_admin_operaciones_estable.sql':
            subprocess.run([pg / 'pg_dump', '-Fc', '-f', tmp / 'admin_before.dump', 'postgres'], check=True)
        if not args.data and path.name == '20261216025709_referencias_dinero_real.sql':
            # La prueba instala la migración sobre una mano ya iniciada, en su propio clon.
            run('clon referencias_previas', 'CREATE DATABASE referencias_previas TEMPLATE postgres')
            test = TESTS / REFERENCE_UPGRADE_TEST
            run(test.name, test.read_text(), 'referencias_previas')
        run(f'{path.name} {hashlib.sha256(path.read_bytes()).hexdigest()[:16]}', path.read_text())
    print(f'   {len(pending)} migraciones aplicadas', flush=True)

    if args.data:
        after = fingerprints('postgres', tables)
        changed = [t for t in tables if before[t] != after[t]]
        if changed:
            sys.exit(f'Las migraciones alteraron datos existentes: {changed}')
        print('OK datos existentes intactos tras las migraciones', flush=True)

    base_tables = query("select string_agg(tablename,',' order by tablename) from pg_tables "
                        "where schemaname='public'").strip().split(',')
    snapshot = fingerprints('postgres', base_tables)
    # Plantilla intacta del estado migrado para el simulacro de restauración.
    run('plantilla del estado migrado', 'CREATE DATABASE postgres_migrated TEMPLATE postgres')
    created = {'postgres'}
    # Las pruebas de comportamiento usan fixtures que suponen tablas vacías;
    # con datos reales solo se comprueba aplicación, integridad y restauración.
    for name, db in ([] if args.data else SUITE):
        if not (TESTS / name).exists():
            sys.exit(f'Falta la prueba {name}')
        if db not in created:
            # Igual que el ensayo validado: el clon parte del estado actual de postgres.
            run(f'clon {db}', f'CREATE DATABASE {db} TEMPLATE postgres')
            created.add(db)
        sql = (TESTS / name).read_text().replace('\\set ON_ERROR_STOP on', '')
        if args.benchmark and db == 'recovery_receipt_test':
            sql = '\\set benchmark_recovery on\n' + sql
        run(name, sql, db)

    if args.restore_drill:
        archive = tmp / 'migrated.dump'
        subprocess.run([pg / 'pg_dump', '-Fc', '-f', archive, 'postgres_migrated'], check=True)
        subprocess.run([pg / 'createdb', '-T', 'template0', 'restored'], check=True)
        subprocess.run([pg / 'pg_restore', '--single-transaction', '--exit-on-error', '-d', 'restored', archive],
                       check=True)
        if fingerprints('restored', base_tables) != snapshot:
            sys.exit('La restauración no reproduce el contenido migrado')
        print('OK pg_dump -Fc / pg_restore reproduce el contenido migrado', flush=True)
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
            AND to_regclass('public.beta_campaign') IS NULL
            AND has_function_privilege('authenticated','public.admin_adjust_user_balance(uuid,integer,text)','EXECUTE')"""
        if query(legacy, 'admin_previous').strip() != 't':
            sys.exit('La copia previa no admite el contrato anterior del panel')
        # Las mismas migraciones deben poder aplicarse a la copia recuperada.
        for name in ('20261215135700_admin_operaciones_estable.sql','20261215155114_admin_room_commands_estable.sql',
                     '20261215165302_admin_recovery_estable.sql', '20261215231252_admin_recovery_proof_estable.sql',
                     '20261222230000_restore_bonus_ledger_type.sql'):
            run(f'reaplicación de {name}', (MIGRATIONS / name).read_text(), 'admin_previous')
        if query("""SELECT to_regprocedure('public.admin_issue_room_command(jsonb)') IS NOT NULL
                     AND NOT has_table_privilege('authenticated','public.broadcast_messages','INSERT')
                     AND NOT has_column_privilege('authenticated','public.admin_mfa_recovery_codes','code_hash','SELECT')
                     AND NOT has_column_privilege('service_role','public.admin_mfa_recovery_codes','code_hash','SELECT')
                     AND NOT has_function_privilege('authenticated','public.admin_rotate_recovery_codes_verified(uuid,uuid,text[])','EXECUTE')
                     AND has_function_privilege('service_role','public.admin_rotate_recovery_codes_verified(uuid,uuid,text[])','EXECUTE')
                     AND has_function_privilege('authenticated','public.admin_approve_recovery_batch(uuid,text[])','EXECUTE')
                     AND NOT has_table_privilege('service_role','public.admin_mfa_recovery_codes','INSERT,UPDATE,DELETE')
                     AND NOT has_function_privilege('authenticated','public.admin_claim_room_command(uuid,jsonb)','EXECUTE')
                     AND NOT has_function_privilege('authenticated','public.admin_adjust_user_balance(uuid,integer,text)','EXECUTE')
                     AND has_function_privilege('authenticated','public.admin_adjust_user_balance(uuid,integer,text,uuid)','EXECUTE')""", 'admin_previous').strip() != 't':
            sys.exit('No se recuperaron los permisos de la edición nueva')
        print('OK reversión previa a escrituras y reaplicación del panel', flush=True)
    elif args.restore_drill:
        print('AVISO: no se ensayó la reversión del panel. Falta el esquema previo.', flush=True)
    if args.benchmark:
        db = 'replay_benchmark'
        run('clon para la carga sintética', 'CREATE DATABASE replay_benchmark TEMPLATE postgres_migrated')
        run('conciliación de 4.000 solicitudes, 25.000 manos, 1.000 transferencias, 1.050 reintentos y 231.000 asientos', (HERE / 'benchmark.sql').read_text(), db)
        admin = query('SELECT id FROM bench.people WHERE n=0', db).strip()
        claims = json.dumps({'role': 'authenticated', 'sub': admin, 'aal': 'aal2'})
        auth = f"SET ROLE authenticated; SET request.jwt.claims='{claims}';"
        summary = 'SELECT * FROM public.get_admin_replays_summary();'
        # Reiniciar solo este clúster efímero. El sistema operativo conserva su caché.
        subprocess.run([pg / 'pg_ctl', '-D', data_dir, '-m', 'fast', '-l', tmp / 'pg.log', 'restart'],
                       check=True, stdout=subprocess.DEVNULL)

        def explain(prefix, sql):
            raw = query(prefix + 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql, db)
            return json.loads(raw[raw.index('['):])[0]

        results = [explain(auth, summary) for _ in range(31)]
        if query(auth + summary, db).splitlines()[-1] != '25000|75000000|2000':
            sys.exit('Resumen de repeticiones incorrecto')
        ordered = sorted(results[1:], key=lambda r: r['Execution Time'])
        p95 = ordered[28]  # Rango más próximo, ceil(30 * 0,95).
        sizes = query("SELECT pg_total_relation_size('game_replays'),pg_total_relation_size('ledger'),"
                      "current_setting('work_mem')", db).strip()
        print('RENDIMIENTO tamaños en bytes y work_mem', sizes)
        for name, plan in [('inicio', results[0]), ('p95', p95)]:
            print('RENDIMIENTO', name, json.dumps(plan))
        print('RENDIMIENTO mediana en ms', statistics.median(p['Execution Time'] for p in ordered))
        financial = fingerprints(db, ['wallets', 'player_transfers', 'deposit_requests', 'withdrawal_requests'])
        scan = "SET ROLE service_role; SET statement_timeout='30s';"
        expected = {
            'accounts': 2000, 'checked': 2000, 'ledger_entries': 231000, 'checked_entries': 231000,
            'invalid_accounts': 0, 'invalid_entries': 0, 'invalid_requests': 0, 'invalid_transfers': 0, 'invalid_games': 0,
            'wallet_cents': 49925000000, 'ledger_cents': 49925000000, 'difference_cents': 0,
            'rake_cents': 75000000, 'volume_24h_cents': 1750000000,
        }
        if json.loads(query(auth + 'SELECT public.commercial_ledger_snapshot()', db).splitlines()[-1]) != expected:
            sys.exit('El panel no concilia las operaciones del ensayo')
        audit = 'SELECT public.audit_commercial_ledger();'
        if json.loads(query(scan + audit, db).splitlines()[-1]) != {**expected, 'alerts_created': 0}:
            sys.exit('La auditoría no concilia las operaciones del ensayo')
        print('RENDIMIENTO conciliación comercial en ms',
              [explain(scan, audit)['Execution Time'] for _ in range(5)])
        print('RENDIMIENTO análisis de integridad en ms',
              [explain(scan, 'SELECT public.scan_game_integrity();')['Execution Time'] for _ in range(6)])
        # Los vecinos comparten 6 de cada 7 mesas. Solo la mitad de las parejas transfiere.
        counts = query("""
            WITH alerts AS (
                SELECT id,severity,metadata->>'player_1' AS p1,metadata->>'player_2' AS p2
                FROM public.server_alerts WHERE category='collusion'
            ), reviews AS (
                SELECT details->>'alert_id' AS alert_id
                FROM public.admin_audit_log WHERE action='SYSTEM_ANTI_COLLUSION_ALERT'
            )
            SELECT count(*),count(DISTINCT (p1,p2)),count(*) FILTER (WHERE severity='critical'),
                   count(*) FILTER (WHERE severity='warning'),count(alert_id)
            FROM alerts FULL JOIN reviews ON id::text=alert_id""", db).strip()
        if counts != '2000|2000|1000|1000|2000':
            sys.exit('Recuento de alertas o auditorías incorrecto tras seis análisis: ' + counts)
        if financial != fingerprints(db, list(financial)) or query('SELECT count(*) FROM public.ledger', db).strip() != '231000':
            sys.exit('Los análisis cambiaron las billeteras, las solicitudes, los envíos o el número de asientos')
        print('OK seis análisis, 1.000 avisos y 1.000 alertas críticas sin duplicados ni movimientos')
    print('ENSAYO COMPLETO')


if __name__ == '__main__':
    main()
