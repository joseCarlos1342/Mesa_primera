"""Contrato local de publicación. Sin credenciales, Docker ni llamadas de red."""
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

VPS = Path(__file__).resolve().parents[1]
ROOT = VPS.parents[1]
SHA = 'a' * 40
PACKAGE = 'ghcr.io/prueba/mesa-game-server-beta1-demo'
TAG = 'beta1-demo-sha-' + SHA
OWNER = 'josecarlos1342'
DIGEST = 'e' * 64
PINS = f'GHCR_OWNER={OWNER}\nBRIDGE_DIGEST={DIGEST}\n'
LOCAL = f'IMAGE_SOURCE=local\nGHCR_OWNER={OWNER}\nGHCR_USERNAME=\nGHCR_TOKEN=\n'


class Publication(unittest.TestCase):
    def setUp(self):
        self.ci = yaml.load((ROOT / '.github/workflows/main.yml').read_text(), Loader=yaml.BaseLoader)
        self.job = self.ci['jobs']['publish-game-server-image']

    def test_canales(self):
        self.assertEqual(self.ci['on']['push']['branches'], ['beta1-demo'])
        self.assertEqual(set(self.job['needs']), {'quality-gate', 'e2e-smoke'})
        self.assertEqual(' '.join(self.job['if'].split()),
                         "github.event_name == 'push' && github.ref == 'refs/heads/beta1-demo' && "
                         "github.event.deleted == false && vars.MESA_PUBLISH_BETA1_DEMO == 'true'")
        self.assertEqual(self.ci['permissions'], {'contents': 'read'})
        self.assertEqual(self.job['permissions'], {'contents': 'read', 'packages': 'write'})
        self.assertEqual([name for name, job in self.ci['jobs'].items()
                          if job.get('permissions', {}).get('packages') == 'write'], ['publish-game-server-image'])

    def test_imagen(self):
        steps = self.job['steps']
        meta = next(step['with'] for step in steps if step.get('id') == 'meta')
        self.assertEqual(meta['images'], PACKAGE.replace('prueba', '${{ github.repository_owner }}'))
        self.assertEqual(meta['tags'].splitlines(), ['type=raw,value=beta1-demo',
                                                    'type=sha,format=long,prefix=beta1-demo-sha-'])
        self.assertEqual(meta['flavor'], 'latest=false')
        self.assertIn('io.mesaprimera.channel=beta1-demo', meta['labels'])
        build = next(step['with'] for step in steps if step.get('uses', '').startswith('docker/build-push-action@'))
        self.assertEqual(build['tags'], '${{ steps.meta.outputs.tags }}')
        self.assertEqual(build['labels'], '${{ steps.meta.outputs.labels }}')
        self.assertIn('scope=beta1-demo', build['cache-to'])

    def test_rechazo_antes_del_login(self):
        # Ejecutar solo la comprobación Bash sin secretos, nunca las acciones de publicación.
        guard = self.job['steps'][0].get('run')
        self.assertIsNotNone(guard)
        valid = dict(GITHUB_REF='refs/heads/beta1-demo', GITHUB_EVENT_NAME='push',
                     GITHUB_SHA=SHA, PUBLISH_BETA='true', DELETED='false')
        invalid = [{'GITHUB_REF': ref} for ref in ('refs/heads/main', 'refs/heads/BETA1-DEMO',
                   'refs/heads/beta1-demo-v2', 'refs/tags/beta1-demo', 'refs/pull/2/merge')]
        invalid += [{'GITHUB_EVENT_NAME': event} for event in ('pull_request', 'workflow_dispatch')]
        invalid += [{'PUBLISH_BETA': ''}, {'PUBLISH_BETA': 'TRUE'}, {'DELETED': 'true'}, {'GITHUB_SHA': 'bad'}]
        for change in [{}, *invalid]:
            with self.subTest(change=change):
                result = subprocess.run(['bash', '-euc', guard], env={**valid, **change}, capture_output=True)
                self.assertEqual(result.returncode == 0, not change)

    def test_contexto_motor(self):
        dockerfile = (ROOT / 'apps/game-server/Dockerfile').read_text()
        self.assertNotIn('COPY apps/game-server ./', dockerfile)
        self.assertIn('REPLAY_STORAGE_DIR=/data/replays', dockerfile)
        patterns = (ROOT / '.dockerignore').read_text().splitlines()
        self.assertEqual(patterns[0], '**')
        self.assertIn('!apps/game-server/src/**/*.ts', patterns)
        self.assertNotIn('!apps/game-server/**', patterns)


class Coordinacion(unittest.TestCase):
    def setUp(self):
        self.stack = yaml.safe_load((VPS / 'compose.beta1.yml').read_text())
        self.services = self.stack['services']

    def test_tunel_opcional_sin_acceso_a_redis(self):
        self.assertEqual(self.stack['name'], 'mesa-beta1')
        self.assertEqual(set(self.services), {'redis', 'bridge', 'tunnel'})
        tunnel = self.services['tunnel']
        self.assertEqual(tunnel['profiles'], ['tunnel'])
        self.assertIn('--token-file', tunnel['command'])
        self.assertNotIn('env_file', tunnel)
        self.assertEqual(set(tunnel['networks']), {'edge', 'outbound'})
        self.assertEqual(set(self.services['redis']['networks']), {'engine', 'storage'})
        self.assertEqual(set(self.services['bridge']['networks']), {'storage', 'edge'})
        self.assertEqual(self.stack['networks']['engine'], {'external': True, 'name': 'mesa-beta1-internal'})
        for net in ['storage', 'edge']:
            self.assertIs(self.stack['networks'][net]['internal'], True)

    def test_sin_puertos_ni_credenciales_del_motor(self):
        for service in self.services.values():
            self.assertFalse({'ports', 'network_mode', 'privileged'} & service.keys())
            self.assertIn('@sha256:${', service['image'])
            self.assertEqual(service['pull_policy'], 'never')
            self.assertNotIn('runtime.env', str(service))
        bridge = self.services['bridge']
        self.assertEqual(bridge['command'], ['node','dist/beta-bridge.js'])
        self.assertEqual(bridge['env_file'], ['/etc/mesa-beta1/bridge.env'])
        self.assertIn('/mesa-game-server-beta1-demo@sha256:', bridge['image'])
        self.assertEqual(self.services['redis']['container_name'], 'mesa-beta1-redis')
        self.assertEqual(self.stack['volumes']['data']['name'], 'mesa-beta1-redis-data')


class Actualizador(unittest.TestCase):
    """Ejecuta el script con rutas temporales y una lista cerrada de comandos."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.trace = self.root / 'trace'
        self.new = 'sha256:' + 'b' * 64
        self.old = 'sha256:' + 'c' * 64
        for command in ('bash', 'mkdir', 'flock', 'find', 'tee', 'date', 'install', 'grep',
                        'seq', 'jq', 'rmdir', 'unlink'):
            (self.root / command).symlink_to('/usr/bin/' + command)

        self.stub('sleep', 'exit 0')
        self.stub('systemctl', '''
[[ "$UNITS" != error ]] || exit 1
case "$*" in
  "show --property=ActiveState --value mesa-deploy.service") echo "$UPDATER" ;;
  "show --property=ActiveState --value mesa-deploy.timer") echo "$TIMER" ;;
  "show --property=ActiveState --value mesa-beta1-deploy.timer") echo "$BETA_TIMER" ;;
  "show --property=UnitFileState --value mesa-deploy.timer") echo "$AUTOSTART" ;;
  "show --property=UnitFileState --value mesa-beta1-deploy.timer") echo "$BETA_AUTOSTART" ;;
  *) exit 1 ;;
esac
''')
        self.stub('stat', '[[ "$2" == "%a" ]] && echo 600 || echo root:root')
        self.stub('docker', '''
case "$*" in
  "login ghcr.io -u prueba --password-stdin")
    # Consumir la tubería como Docker. Si se cierra antes del printf, pipefail devuelve 141.
    IFS= read -r input || exit 1
    [[ "$input" == solo-simulacro ]] || exit 1 ;;
  "ps --format {{.Names}}")
    [[ "$STABLE" != error ]] || exit 1
    if [[ "$STABLE" == yes || ( "$STABLE" == late && -f "$STATE.pull" ) ]]; then echo mesa-backend; fi
    [[ "$FIRST" == yes ]] || echo mesa-beta1-backend ;;
  "pull "*) echo ok > "$STATE.pull" ;;
  "ps "*) [[ "$FIRST" == yes ]] || echo mesa-beta1-backend ;;
  "container inspect "*) echo "$OLD" ;;
  "image inspect "*".Id"*) [[ "$MISSING" != yes ]] || exit 1; echo "$NEW" ;;
  "image inspect "*"io.mesaprimera.channel"*)
    [[ "$*" == *"$OLD" ]] && echo "$OLD_CHANNEL" || echo "$CHANNEL" ;;
  "image inspect "*"org.opencontainers.image.revision"*)
    [[ "$*" == *"$OLD" ]] && echo "$OLD_REVISION" || echo "$REVISION" ;;
  "run --rm "*) exit "$PREFLIGHT" ;;
  "run -d "*)
    echo "$*" > "$STATE"
    if [[ "$*" == *"$NEW" ]]; then exit "$LAUNCH"; fi ;;
esac
''')
        self.stub('curl', '''
if [[ ! -f "$STATE" && "$OFFLINE" == yes ]]; then exit 7; fi
if [[ -f "$STATE" ]]; then
  if grep -q "$NEW" "$STATE" && [[ "$HEALTH" != 0 ]]; then exit "$HEALTH"; fi
  version="$OLD_REVISION"
  if grep -q "$NEW" "$STATE"; then version="${REPORTED:-$REVISION}"; fi
fi
echo '{"version":"'$version'","roomCountersReliable":'$RELIABLE',"activeRooms":1,"activeGames":'$GAMES',"activePlayers":'$PLAYERS'}'
''')

    def stub(self, name, body):
        path = self.root / name
        path.write_text('#!/bin/bash\n' + 'echo "' + name + ' $*" >> "$TRACE"\n' + body + '\nexit 0\n')
        path.chmod(0o700)

    def deploy(self, *args, settings='', pins='', **options):
        source = (VPS / 'mesa-deploy.sh').read_text().replace('[[ "${EUID}" -ne 0 ]]', 'false')
        for prefix in ('/etc/mesa', '/run/mesa', '/srv/mesa', '/var/log/mesa'):
            source = source.replace(prefix, str(self.root) + prefix)
        config = self.root / 'etc/mesa-beta1'
        config.mkdir(parents=True, exist_ok=True)
        (config / 'deploy.env').write_text(
            f'DEPLOY_CHANNEL=beta1-demo\nIMAGE_TAG={TAG}\nGHCR_OWNER=prueba\n'
            'GHCR_USERNAME=prueba\nGHCR_TOKEN=solo-simulacro\n' + settings)
        (config / 'runtime.env').touch()
        (config / 'images.conf').write_text(pins)
        (self.root / 'state.pull').unlink(missing_ok=True)
        self.trace.write_text('')
        env = dict(PATH=str(self.root), TRACE=str(self.trace), STATE=str(self.root / 'state'),
                   OFFLINE='no', RELIABLE='true', GAMES='0',
                   TIMER='inactive', BETA_TIMER='inactive', UPDATER='inactive', UNITS='ok',
                   STABLE='no', AUTOSTART='disabled', BETA_AUTOSTART='disabled',
                   NEW=self.new, OLD=self.old, CHANNEL='beta1-demo', OLD_CHANNEL='beta1-demo',
                   REVISION=SHA, OLD_REVISION='d' * 40, PREFLIGHT='0', LAUNCH='0', PLAYERS='0', HEALTH='0', FIRST='no')
        result = subprocess.run(['/bin/bash', '-c', source, 'actualizador', *args], cwd=self.root,
                                env={**env, **options}, capture_output=True, text=True, timeout=8)
        self.commands = self.trace.read_text()
        self.assertNotIn('solo-simulacro', result.stdout + result.stderr + self.commands)
        return result.returncode

    def test_local_por_digest_del_puente_sin_acceso_a_ghcr(self):
        manifest = PINS + 'REDIS_DIGEST=' + 'a' * 64 + '\nTUNNEL_DIGEST=' + 'f' * 64 + '\n'
        self.assertEqual(self.deploy(settings=LOCAL, pins=manifest), 0)
        self.assertIn(f'ghcr.io/{OWNER}/mesa-game-server-beta1-demo@sha256:{DIGEST}', self.commands)
        self.assertNotIn('docker login', self.commands)
        self.assertNotIn('docker logout', self.commands)
        self.assertNotIn('docker pull', self.commands)
        self.assertIn('--network none', self.commands)
        self.assertEqual(self.launches(), [self.new])
        self.assertTrue(all('--pull=never' in line for line in self.commands.splitlines()
                            if line.startswith('docker run ')))

    def test_local_revierte_por_id_sin_descargar_y_aplaza_con_jugadores(self):
        self.assertEqual(self.deploy(settings=LOCAL, pins=PINS, PLAYERS='1'), 75)
        self.assertNotIn('docker stop', self.commands)
        self.assertEqual(self.deploy(settings=LOCAL, pins=PINS, HEALTH='1'), 1)
        self.assertEqual(self.launches(), [self.new, self.old])
        self.assertNotIn('docker pull', self.commands)
        self.assertNotIn('docker login', self.commands)

    def test_local_rechaza_manifiesto_incompleto_ambiguo_o_ajeno(self):
        for pins in ['', PINS[:-2], PINS.replace(OWNER, 'otro'), PINS + PINS,
                     PINS + 'BRIDGE_DIGEST=' + DIGEST, PINS + 'OTRO=valor',
                     PINS.replace(DIGEST, 'sha256:' + DIGEST), PINS.replace(DIGEST, 'g' * 64)]:
            with self.subTest(pins=pins):
                self.assertNotEqual(self.deploy(settings=LOCAL, pins=pins), 0)
                self.assertNotIn('docker ', self.commands)

    def test_local_sin_descarga_al_fallar_imagen_revision_o_corte(self):
        for change in [dict(MISSING='yes'), dict(CHANNEL='main'), dict(REVISION='f' * 40),
                       dict(STABLE='yes'), dict(TIMER='active'), dict(PREFLIGHT='1')]:
            with self.subTest(change=change):
                self.assertNotEqual(self.deploy(settings=LOCAL, pins=PINS, **change), 0)
                for cmd in ['login', 'pull', 'stop', 'run -d']:
                    self.assertNotIn('docker ' + cmd, self.commands)

    def test_no_selecciona_modo_local_por_error_o_entorno(self):
        for settings in ['IMAGE_SOURCE=otro', 'GHCR_TOKEN=', LOCAL + 'GHCR_USERNAME=otro',
                         LOCAL + 'GHCR_TOKEN=otro', LOCAL + 'GHCR_OWNER=otro']:
            with self.subTest(settings=settings):
                self.assertNotEqual(self.deploy(settings=settings, pins=PINS, IMAGE_SOURCE='local'), 0)
                self.assertNotIn('docker ', self.commands)

    def test_identidad_y_aislamiento(self):
        self.assertEqual(self.deploy('--image-tag', TAG), 0)
        self.assertIn('docker login ghcr.io -u prueba --password-stdin', self.commands)
        self.assertIn('docker pull ' + PACKAGE + ':' + TAG, self.commands)
        self.assertIn('--network none', self.commands)
        self.assertIn('dist/services/beta-target.js', self.commands)
        self.assertLess(self.commands.index('docker run --rm'), self.commands.index('docker stop'))
        self.assertIn('docker stop --time 35 mesa-beta1-backend', self.commands)
        self.assertIn('--network mesa-beta1-internal', self.commands)
        self.assertIn('/srv/mesa-beta1/replays:/data/replays', self.commands)
        self.assertIn('127.0.0.1:2667:2567', self.commands)
        self.assertIn('127.0.0.1:2668:2568', self.commands)
        self.assertIn('http://127.0.0.1:2667/health', self.commands)
        self.assertEqual(self.launches(), [self.new])

    def launches(self):
        return [line.split()[-1] for line in self.commands.splitlines() if line.startswith('docker run -d ')]

    def test_rechaza_destinos_ajenos_antes_del_login(self):
        for setting in ['IMAGE_TAG=main', 'DEPLOY_CHANNEL=main', 'DEPLOY_CHANNEL=', 'GHCR_OWNER=x/y',
                        'DOCKER_NETWORK=mesa-internal', 'CONTAINER_NAME=mesa-backend',
                        'ENV_FILE=/etc/mesa/runtime.env', 'REPLAYS_VOLUME=/srv/mesa/replays',
                        'HEALTH_URL=http://127.0.0.1:2567/health']:
            with self.subTest(setting=setting):
                self.assertNotEqual(self.deploy('--force', '--image-tag', TAG, settings=setting), 0)
                self.assertNotIn('docker ', self.commands)
        for tag in ['main', 'latest', 'sha-' + SHA, TAG[:-1], TAG + 'a', TAG.upper(), 'beta1-demo-extra']:
            with self.subTest(tag=tag):
                self.assertNotEqual(self.deploy('--force', '--image-tag=' + tag), 0)
                self.assertNotIn('docker ', self.commands)

    def test_corte_exclusivo_antes_de_consultar_ghcr(self):
        for state in [dict(STABLE='yes'), dict(UPDATER='activating'), dict(TIMER='active'),
                      dict(BETA_TIMER='active'), dict(AUTOSTART='enabled'), dict(BETA_AUTOSTART='enabled'),
                      dict(UNITS='error'), dict(STABLE='error'), dict(TIMER='')]:
            with self.subTest(state=state):
                self.assertNotEqual(self.deploy('--force', FIRST='yes', **state), 0)
                self.assertNotIn('docker login', self.commands)
                self.assertNotIn('docker stop', self.commands)
                self.assertEqual(self.launches(), [])

    def test_revalida_motor_estable_despues_del_pull(self):
        self.assertNotEqual(self.deploy('--force', STABLE='late'), 0)
        self.assertNotIn('docker stop', self.commands)
        self.assertEqual(self.launches(), [])

    def test_exige_revision_fija_incluso_con_force(self):
        self.assertNotEqual(self.deploy(settings='IMAGE_TAG=beta1-demo'), 0)
        self.assertNotEqual(self.deploy('--force', '--image-tag', 'beta1-demo'), 0)
        self.assertNotIn('docker login', self.commands)

    def test_bloqueo_antes_de_parar(self):
        for change in [dict(CHANNEL='main'), dict(OLD_CHANNEL='main'), dict(NEW=''), dict(OLD=''),
                       dict(REVISION='f' * 40), dict(REVISION=''), dict(PREFLIGHT='1')]:
            with self.subTest(change=change):
                self.assertNotEqual(self.deploy('--force', '--image-tag', TAG, **change), 0)
                self.assertNotIn('docker stop', self.commands)
                self.assertEqual(self.launches(), [])

    def test_jugadores_activos(self):
        self.assertEqual(self.deploy(PLAYERS='1'), 75)
        self.assertNotIn('docker stop', self.commands)

    def test_no_interrumpe_partidas_ni_con_salud_incierta(self):
        for state in [dict(PLAYERS='1'), dict(GAMES='1'), dict(OFFLINE='yes'),
                      dict(RELIABLE='false'), dict(PLAYERS='-1'), dict(GAMES='0.5')]:
            with self.subTest(state=state):
                self.assertEqual(self.deploy('--force', **state), 75)
                self.assertNotIn('docker stop', self.commands)
                self.assertEqual(self.launches(), [])

    def test_primera_vez(self):
        self.assertEqual(self.deploy(FIRST='yes'), 0)
        self.assertNotIn('docker stop', self.commands)
        self.assertEqual(self.launches(), [self.new])

    def test_sin_cambios(self):
        self.assertEqual(self.deploy(OLD=self.new, OLD_REVISION=SHA), 0)
        self.assertNotIn('docker stop', self.commands)
        self.assertEqual(self.launches(), [])

    def test_reversion_por_fallo_de_arranque_o_salud(self):
        for failure in [dict(LAUNCH='1'), dict(HEALTH='1'), dict(REPORTED='e' * 40)]:
            with self.subTest(failure=failure):
                self.assertEqual(self.deploy(**failure), 1)
                self.assertEqual(self.launches(), [self.new, self.old])
                runs = [line for line in self.commands.splitlines() if line.startswith('docker run -d ')]
                self.assertIn('--env MESA_ENGINE_VERSION=' + SHA, runs[0])
                self.assertIn('--env MESA_ENGINE_VERSION=' + 'd' * 40, runs[1])

    def test_servicio_y_temporizador_separados(self):
        installer = (VPS / 'install.sh').read_text()
        service = (VPS / 'systemd/mesa-deploy.service').read_text()
        timer = (VPS / 'systemd/mesa-deploy.timer').read_text()
        self.assertNotIn('enable --now mesa-beta1-deploy.timer', installer)
        self.assertIn('Unit=mesa-beta1-deploy.service', timer)
        self.assertIn('ExecStart=/usr/local/bin/mesa-beta1-deploy', service)
        self.assertIn('RuntimeDirectory=mesa-beta1-deploy', service)
        self.assertIn('/etc/mesa-beta1/deploy.env', installer)
        self.assertIn('/srv/mesa-beta1/replays', installer)
        self.assertNotIn('/etc/mesa/', installer + service)
        for ext in ('timer', 'service'):
            self.assertIn('/etc/systemd/system/mesa-beta1-deploy.' + ext, installer)
            self.assertNotIn('/etc/systemd/system/mesa-deploy.' + ext, installer)
