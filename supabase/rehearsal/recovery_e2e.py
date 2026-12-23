#!/usr/bin/env python3
"""E2E local de la recuperación tras una caída: PostgreSQL real + motor Colyseus real.

Uso (desde la raíz del repositorio, sin red):
  python3 supabase/rehearsal/recovery_e2e.py --schema /ruta/schema.sql [--after 20261107180947]

- --schema: salida de `supabase db dump --linked` (igual que rehearse.py). No se
  commitea. Hace falta porque el historial de migraciones no se puede reproducir
  desde cero: varias migraciones antiguas fallan sobre una base vacía (ver
  docs/testing/TESTING.md).
- --after: versión de la última migración incluida en el dump; se aplican las
  posteriores en orden. La economía exclusiva de Beta 1 se ensaya en otro clon.

Arranca PostgreSQL en un directorio temporal, por socket privado y sin puerto
TCP, y ejecuta la prueba vitest `recovery-e2e.pg.test.ts` con RECOVERY_E2E=1. La
prueba sustituye el `fetch` de supabase-js por llamadas a psql sobre esa base:
las RPC del ledger y de recuperación son las reales. Sin RECOVERY_E2E la prueba
se omite y la suite normal no la ejecuta.
"""
import argparse, atexit, hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE))
import rehearse  # noqa: E402  (mismo bootstrap sintético y mismo binario de PostgreSQL)

GAME_SERVER = ROOT / 'apps/game-server'
TEST = 'src/rooms/__tests__/recovery-e2e.pg.test.ts'


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--schema', required=True, type=pathlib.Path)
    ap.add_argument('--after', default='20261107180947')
    ap.add_argument('--recovery-only', action='store_true',
                    help='Solo recuperación de tres clientes y campaña demo, sin la matriz de juego')
    args = ap.parse_args()

    pg = rehearse.pg_bin()
    tmp = pathlib.Path(tempfile.mkdtemp(prefix='mesa-recovery-e2e-'))
    os.chmod(tmp, 0o700)
    data_dir, sock = tmp / 'data', tmp / 'sock'
    sock.mkdir()
    for k in ('PGHOSTADDR', 'PGPASSWORD', 'PGSERVICE', 'DATABASE_URL', 'PGOPTIONS'):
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
                       check=True, timeout=600, stdout=subprocess.DEVNULL)
        print('OK', name, flush=True)

    run('bootstrap sintético', rehearse.BOOTSTRAP + (HERE / 'storage-stub.sql').read_text())
    schema = args.schema.read_text()
    if schema.count(rehearse.VAULT) != 1:
        sys.exit('El dump no tiene la línea esperada de supabase_vault')
    run('esquema ' + hashlib.sha256(schema.encode()).hexdigest()[:16], schema.replace(rehearse.VAULT, ''))
    # El E2E clásico exige depósitos, ajustes y transferencias reales simuladas.
    # Verificar también la variante demo sin habilitar esas rutas en la beta.
    if rehearse.apply_migrations(run, args.after, stable_db='postgres', beta_db='beta_economy'):
        test = rehearse.TESTS / '20261214205130_beta1_demo_economy.test.sql'
        run(test.name, test.read_text(), 'beta_economy')

    env = dict(os.environ, RECOVERY_E2E='1', PSQL=str(pg / 'psql'),
               SUPABASE_URL='https://recovery-e2e.invalid', SUPABASE_SERVICE_ROLE_KEY='synthetic-test-only',
               PGOPTIONS='-c statement_timeout=30000')
    env.pop('NEXT_PUBLIC_SUPABASE_URL', None)
    vitest = GAME_SERVER / 'node_modules/.bin/vitest'
    # La matriz de reconexión N=2–7 ejecuta más de mil casos con PostgreSQL real.
    report = tmp / 'cases.json'
    command = [vitest, 'run', TEST, '--maxWorkers=3', '--reporter=default', '--reporter=json',
               f'--outputFile.json={report}']
    if args.recovery_only:
        command.extend(['-t', 'E2E recuperación tras caída|E2E campaña demo'])
    if os.environ.get('MESA_RECOVERY_COVERAGE') == '1':
        env['MESA_PRODUCT_COVERAGE'] = '1'
        command.extend(['--coverage', '--coverage.reportsDirectory=coverage/recovery'])
    result = subprocess.run(command, cwd=GAME_SERVER, env=env, timeout=600)
    if result.returncode:
        sys.exit(result.returncode)
    result_json = json.loads(report.read_text())
    cases = [case for suite in result_json['testResults'] for case in suite['assertionResults']]
    if args.recovery_only:
        cases = [case for case in cases if 'E2E recuperación tras caída' in case['fullName']
                 or 'E2E campaña demo' in case['fullName']]
    if not cases or any(case['status'] != 'passed' for case in cases):
        sys.exit('Recuperación incompleta. Hay casos sin ejecutar o sin aprobar.')
    if os.environ.get('MESA_RECOVERY_COVERAGE') == '1':
        target = GAME_SERVER / 'coverage/recovery/cases.json'
        target.write_text(json.dumps(sorted(case['fullName'] for case in cases)))
    print('E2E DE RECUPERACIÓN COMPLETO')


if __name__ == '__main__':
    main()
