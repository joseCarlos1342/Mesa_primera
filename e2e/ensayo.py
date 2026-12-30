"""Ensayo Linux aislado contra un clon desechable ya iniciado con local_supabase.sh."""
import argparse
import json
import os
from pathlib import Path
from datetime import datetime, timezone
import secrets
import signal
import subprocess as sp
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import urlopen
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager

ROOT = Path(__file__).resolve().parents[1]
HOST = "http://127.0.0.1:"
EDITION = json.loads((ROOT / "__tests__/limits.json").read_text())["edition"]
INTERRUPTIONS = {
    "recovery": signal.SIGKILL, "recovery-seven": signal.SIGKILL,
    "refund": signal.SIGKILL, "restart": signal.SIGTERM,
}


def recovery_settings(env, mode):
    return dict(env, E2E_RECOVERY_ABSENCE="1" if mode == "refund" else "0",
                E2E_RECOVERY_PLAYERS="7" if mode == "recovery-seven" else "3")


def require(value, message):
    if not value:
        raise SystemExit("Validación incompleta. " + message)


@contextmanager
def service(*command, env, log):
    with log.open("wb") as output:
        process = sp.Popen(command, env=env, stdout=output, stderr=sp.STDOUT, start_new_session=True)
        try:
            yield process
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=15)
                except sp.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()


def ready(process, address):
    deadline = time.monotonic() + 90
    while process.poll() is None and time.monotonic() < deadline:
        try:
            with urlopen(address, timeout=30) as response:
                if response.status == 200:
                    return
        except OSError:
            time.sleep(0.5)
    raise SystemExit("No se pudo iniciar el servicio local en " + address)


# Solo estas etiquetas fijas pueden salir del clon. Un título libre de Playwright
# puede contener selectores, usuarios o datos de la sesión.
PUBLIC_PHASES = {
    "ID-38/cuentas", "ID-38/asientos", "ID-38/mano", "ID-38/validación", "ID-38/salida",
    "ID-40/cuentas", "ID-40/asientos", "ID-40/inicio", "ID-40/mano",
    "ID-40/recarga", "ID-40/reparto", "ID-40/cierre", "ID-40/saldos", "ID-40/salida",
}


def failed_step(attempt):
    """El paso interrumpido puede tener duración -1 sin incluir un error propio."""
    for index, step in enumerate(attempt.get("steps", []), 1):
        child, phase = failed_step(step)
        if child or step.get("error") or step.get("duration") == -1:
            title = step.get("title")
            return index, phase or (title if title in PUBLIC_PHASES else None)
    return None, None


def results(suites):
    for suite in suites:
        for spec in suite.get("specs", []):
            for test in spec["tests"]:
                attempts = test["results"]
                # No exponer mensajes, solicitudes, direcciones privadas ni tokens.
                failed_attempt = next((a for a in attempts if a["status"] != "passed"), {})
                location = ((failed_attempt.get("error") or {}).get("location")
                            or failed_attempt.get("errorLocation") or {})
                index, phase = failed_step(failed_attempt)
                yield {
                    "durationMs": sum(a.get("duration", 0) for a in attempts),
                    "failedStep": index, "failurePhase": phase,
                    "failureFile": Path(location.get("file", "")).name,
                    "failureLine": location.get("line"),
                    "file": spec["file"], "line": spec["line"], "title": spec["title"],
                    "project": test["projectName"], "runs": len(attempts),
                    "status": attempts[0]["status"] if attempts else "missing",
                }
        yield from results(suite.get("suites", []))


def case_ids(cases):
    return {(c["file"], c["line"], c["title"], c["project"]) for c in cases}


def prepare_browser_replay(env, browser_suite):
    """El recorrido del panel exige una repetición terminada, incluso en un clon vacío."""
    require(env.get("PGHOST") == "127.0.0.1" and env.get("PGPORT") == "54322"
            and env.get("PGDATABASE") == "postgres" and not env.get("PGHOSTADDR")
            and not env.get("PGSERVICE"), "La preparación requiere el clon local")

    def has_replay():
        check = sp.run(["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-c",
                        "select exists(select from public.game_replays r "
                        "join public.games g on g.id=r.game_id where g.status='finished')"],
                       env=env, capture_output=True)
        require(check.returncode == 0 and check.stdout.strip() in (b"t", b"f"),
                "No se pudo comprobar el inventario de repeticiones del clon")
        return check.stdout.strip() == b"t"

    if not has_replay():
        browser_suite("preparar-repeticion", ["qa-etapa3-lote12.spec.ts"], env, 1)
        require(has_replay(), "ID-36 terminó sin preparar una repetición para el panel")


def discover(selector, minimum):
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "lista.json"
        env = dict(os.environ, PLAYWRIGHT_JSON_OUTPUT_NAME=str(output), E2E_LOCAL_FIXTURES="player,admin,deal")
        result = sp.run(["pnpm", "test:e2e", "--list", "--reporter=json", selector, "@multiplayer"],
                        env=env, capture_output=True)
        require(result.returncode == 0 and output.is_file(), "No se pudo inventariar " + selector)
        raw = json.loads(output.read_text())
        cases = list(results(raw["suites"]))
        ids = case_ids(cases)
        require(not raw["errors"] and len(ids) == len(cases) >= minimum, "Inventario inválido " + selector)
        return ids


def verify_series(root, sha, multi, other):
    require(multi and other and multi.isdisjoint(other), "Inventarios vacíos o solapados")
    runs = sorted(p for p in root.iterdir() if p.is_dir())[-3:] if root.is_dir() else []
    require(len(runs) == 3, "Se necesitan tres ejecuciones del mismo commit")
    expected = {f"multijugador-{i}": multi for i in range(1, 11)}
    expected["navegador"] = other
    total = 0
    previous = None
    for run in runs:
        try:
            close = json.loads((run / "cierre.json").read_text())
            start = datetime.fromisoformat(close["started"])
            require(start.tzinfo == timezone.utc and run.name.startswith(start.strftime("%Y%m%dT%H%M%SZ-"))
                    and close["run"] == run.name, "Identificador de ejecución incorrecto")
            end = datetime.fromisoformat(close["finished"])
            require(start < end and (previous is None or previous < start), "Orden de ejecución inválido")
            require(close["commit"] == sha and close["edition"] == EDITION and close["mode"] == "full",
                    "Cierre ajeno o parcial en " + run.name)
            previous = end
            for name, ids in expected.items():
                data = json.loads((run / (name + ".json")).read_text())
                cases = data["cases"]
                require(data["commit"] == sha and data["edition"] == EDITION and data["run"] == run.name
                        and data["suite"] == name
                        and data["ok"] is True and len(cases) == len(ids) and case_ids(cases) == ids
                        and all(c["status"] == "passed" and c["runs"] == 1 for c in cases),
                        f"Informe inválido en {run.name}/{name}")
                total += len(cases)
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise SystemExit("Validación incompleta. Evidencia ausente o dañada en " + run.name) from error
    return total


def verify_candidate():
    sha = sp.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    require(not sp.check_output(["git", "status", "--porcelain"]), "Se necesita un checkout limpio")
    total = verify_series(ROOT / "coverage/e2e" / sha, sha, discover("--grep", 12), discover("--grep-invert", 60))
    require(sha == sp.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
            and not sp.check_output(["git", "status", "--porcelain"]), "El código cambió durante la verificación")
    print(f"{EDITION} · {sha} · tres matrices de navegador completas · {total} casos aprobados")


def run_suite(name, selectors, env, work, sha, evidence, minimum, expected=None):
    print(f"Iniciando {name} en {EDITION} · {sha[:12]}", flush=True)
    output = work / (name + ".json")
    # Chromium necesita crear la base de Crashpad incluso en modo headless.
    # HOME es de solo lectura y la configuración de cada vuelta es desechable.
    with tempfile.TemporaryDirectory(dir=work) as config, (work / (name + ".log")).open("wb") as log:
        env = dict(env, PLAYWRIGHT_JSON_OUTPUT_NAME=str(output), XDG_CONFIG_HOME=config)
        result = sp.run(["pnpm", "test:e2e", "--workers=1", "--retries=0", "--max-failures=1",
                         "--reporter=json", "--output=/tmp/test-results", *selectors],
                        stdout=log, stderr=sp.STDOUT, env=env)
    require(output.exists(), "Playwright no produjo un informe de " + name)
    raw = json.loads(output.read_text())
    cases = list(results(raw["suites"]))
    failed = [case for case in cases if case["status"] != "passed" or case["runs"] != 1]
    inventory = case_ids(cases)
    complete = len(cases) == len(inventory) >= minimum and (expected is None or inventory == expected)
    ok = result.returncode == 0 and not raw["errors"] and complete and not failed
    report = dict(edition=EDITION, commit=sha, run=evidence.name, suite=name, ok=bool(ok), cases=cases)
    (evidence / (name + ".json")).write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"{name} · {len(cases) - len(failed)} de {len(cases)} aprobadas", flush=True)
    for case in sorted(failed, key=lambda c: c["status"] in ("skipped", "missing"))[:5]:
        print(case["file"], case["line"], case["status"],
              case["failureFile"], case["failureLine"] or "", "paso", case["failedStep"] or "-",
              case["failurePhase"] or "-", case["durationMs"], "ms", flush=True)
    require(complete, "Inventario incompleto, duplicado o distinto en " + name)
    require(ok, "Fallos, omisiones o reintentos en " + name)
    return inventory


def interrupt_engine(game, mode, log):
    # El PID proviene del hijo creado con start_new_session. El navegador
    # solo marca el momento del corte, nunca el proceso ni la señal.
    require(mode in INTERRUPTIONS and game.poll() is None and os.getpgid(game.pid) == game.pid,
            "El motor de ensayo no tiene un grupo propio o el modo es inválido")
    os.killpg(game.pid, INTERRUPTIONS[mode])
    if INTERRUPTIONS[mode] == signal.SIGKILL:
        require(game.wait(timeout=10) == -signal.SIGKILL, "No se pudo confirmar la caída")
    else:
        # pnpm puede terminar por la señal antes de que el proceso Node
        # complete onDispose. El motor tiene un límite interno de 30 s.
        deadline = time.monotonic() + 35
        game.wait(timeout=35)
        while "[shutdown] Saliendo con código 0".encode() not in log.read_bytes().splitlines():
            require(time.monotonic() < deadline, "El motor no confirmó el cierre de las salas")
            time.sleep(0.1)
    print(f"Corte confirmado con {INTERRUPTIONS[mode].name} tras la apuesta de pique", flush=True)


def exercise(work, mode, sha, evidence):
    env = dict(os.environ)
    with ExitStack() as stack:
        def start(name, *command):
            return stack.enter_context(service(*command, env=env, log=work / (name + ".log")))

        for port in (54321, 54322):
            start(f"proxy-{port}", "socat", f"TCP4-LISTEN:{port},bind=127.0.0.1,reuseaddr,fork",
                  f"UNIX-CONNECT:{work}/{port}")
        redis = start("redis", "redis-server", "--save", "", "--dir", "/tmp", "--bind", "127.0.0.1")
        ready_redis = False
        for _ in range(50):
            if redis.poll() is not None:
                break
            if sp.run(["redis-cli", "ping"], capture_output=True).stdout.strip() == b"PONG":
                ready_redis = True
                break
            time.sleep(0.1)
        require(ready_redis, "Redis local no confirmó PONG")
        if EDITION == "beta1-demo":
            with (work / "campaign.log").open("wb") as log:
                enabled = sp.run(["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1",
                                  "-f", "supabase/snippets/prepare_beta1.sql", "-c",
                                  "select pg_temp.prepare_beta1('local',now()) where not exists "
                                  "(select from public.beta_campaign); "
                                  "update public.beta_campaign set enabled=true where target='local'; "
                                  "select public.beta_campaign_active('local')"],
                                 env=env, stdout=sp.PIPE, stderr=log)
            require(enabled.returncode == 0 and enabled.stdout.strip() == b"t", "Campaña local inactiva")

        def motor(name):
            proc = start(name, "pnpm", "--filter", "game-server", "exec", "tsx", "../../e2e/helpers/servidor-local.ts")
            ready(proc, HOST + "2567/health")
            return proc

        if mode in INTERRUPTIONS:
            require(EDITION == "main" and env.get("E2E_SCRIPTED_DEALS") == "local",
                    "La caída controlada requiere el ensayo comercial local")
            env["MESA_AUTOMATIC_RECOVERY"] = "true"
        game = motor("game")
        # Liberar las compilaciones de Next entre vueltas. Redis y el motor se
        # conservan para que una fuga de plazas afecte a las siguientes pruebas.
        def browser_suite(name, selectors, settings, minimum, expected=None):
            nonlocal game
            with service("env", "NODE_OPTIONS=--max-old-space-size=6144",
                         "pnpm", "--filter", "web", "exec", "next", "dev", "--turbopack",
                         "--hostname", "127.0.0.1", "--port", "3000",
                         env=env, log=work / ("web-" + name + ".log")) as web:
                ready(web, HOST + "3000/login/player")
                if mode in INTERRUPTIONS:
                    marker = work / "pique-confirmado"
                    require(not marker.exists(), "Ya existe una marca de caída")
                    with ThreadPoolExecutor(max_workers=1) as pool:
                        suite = pool.submit(run_suite, name, selectors, dict(settings, E2E_CRASH_MARKER=str(marker)),
                                            work, sha, evidence, minimum, expected)
                        while not marker.exists() and not suite.done():
                            time.sleep(0.05)
                        if suite.done():
                            suite.result()
                            require(False, "El escenario terminó sin pedir la caída")
                        interrupt_engine(game, mode, work / "game.log")
                        # Permitir que el cliente encuentre el motor aún fuera de servicio.
                        time.sleep(6)
                        game = motor("game-reinicio")
                        cases = suite.result()
                else:
                    cases = run_suite(name, selectors, settings, work, sha, evidence, minimum, expected)
                require(all(proc.poll() is None for proc in (redis, game, web)),
                        "Un servicio se detuvo durante la prueba")
                return cases

        if mode in INTERRUPTIONS:
            browser_suite("recuperacion", ["--project=recuperacion"], recovery_settings(env, mode), 1)
        if mode in ("full", "multiplayer", "once"):
            expected = None
            for number in range(1, 2 if mode == "once" else 11):
                expected = browser_suite(f"multijugador-{number}", ["--grep", "@multiplayer"], env, 12, expected)
        if mode == "browser":
            prepare_browser_replay(env, browser_suite)
        if mode in ("full", "browser", "once"):
            browser_suite("navegador", ["--grep-invert", "@multiplayer"],
                          dict(env, E2E_LOCAL_FIXTURES="player,admin,deal"), 60)


def launch(mode):
    require(not sp.check_output(["git", "status", "--porcelain"]), "Se necesita un commit sin cambios pendientes")
    sha = sp.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    workdir = os.environ.get("MESA_SB_WORKDIR")
    require(workdir, "Indica el directorio del clon desechable en MESA_SB_WORKDIR")
    config = Path(workdir) / "supabase/config.toml"
    require(config.exists() and 'project_id = "Mesa_primera_local"' in config.read_text().splitlines(),
            "El proyecto no corresponde al ensayo local")
    env = {key: os.environ[key] for key in ("HOME", "PATH")}
    env.update(DOCKER_HOST="unix:///var/run/docker.sock", SUPABASE_TELEMETRY_DISABLED="1", PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN="false")
    result = sp.run(["pnpm", "exec", "supabase", "--workdir", workdir, "status", "-o", "json"],
                    env=env, capture_output=True)
    require(result.returncode == 0, "Arranca primero el clon desechable")
    sb = json.loads(result.stdout)
    db = urlsplit(sb["DB_URL"])
    require(sb["API_URL"] == HOST + "54321" and db.scheme == "postgresql" and db.hostname == "127.0.0.1"
            and db.port == 54322 and db.username == "postgres" and db.path == "/postgres"
            and db.password and not db.query and not db.fragment, "Destinos locales no válidos")
    require(not any((ROOT / folder / (".env" + suffix)).exists()
                    for folder in ("", "apps/web", "apps/game-server")
                    for suffix in ("", ".local", ".development", ".development.local", ".e2e.local")),
            "Usa un checkout limpio sin archivos de entorno")
    internal = secrets.token_urlsafe(42)
    env.update(CI="true", NODE_ENV="development", NEXT_TELEMETRY_DISABLED="1",
               NEXT_PUBLIC_SUPABASE_URL=sb["API_URL"], SUPABASE_URL=sb["API_URL"],
               NEXT_PUBLIC_SUPABASE_ANON_KEY=sb["ANON_KEY"], SUPABASE_ANON_KEY=sb["ANON_KEY"],
               SUPABASE_SERVICE_ROLE_KEY=sb["SERVICE_ROLE_KEY"], E2E_SUPABASE_SERVICE_ROLE_KEY=sb["SERVICE_ROLE_KEY"],
               PGHOST=db.hostname, PGPORT=str(db.port), PGDATABASE="postgres", PGUSER=db.username, PGPASSWORD=db.password,
               E2E_SUPABASE_URL=sb["API_URL"], E2E_PG_URL=sb["DB_URL"],
               REDIS_URL="redis://127.0.0.1:6379", REDIS_HOST="127.0.0.1", REDIS_PORT="6379",
               GAME_SERVER_URL=HOST + "2567", NEXT_PUBLIC_GAME_SERVER_URL=HOST + "2567",
               SOCKET_URL=HOST + "2568", SOCKET_PORT="2568", NEXT_PUBLIC_SOCKET_URL=HOST + "2568",
               APP_URL=HOST + "3000", PLAYWRIGHT_BASE_URL=HOST + "3000", E2E_GAME_SERVER_URL=HOST + "2567",
               INTERNAL_API_SECRET=internal, E2E_INTERNAL_SECRET=internal, E2E_SCRIPTED_DEALS="local",
               REPLAY_STORAGE_DIR="/tmp/replays")
    if EDITION == "beta1-demo":
        env["MESA_BETA_TARGET"] = "local"

    # Los únicos enlaces de la red aislada son sockets Unix privados hacia el clon.
    with tempfile.TemporaryDirectory(prefix="mesa-") as tmp, ExitStack() as stack:
        work = Path(tmp)
        for port in (54321, 54322):
            link = work / str(port)
            proxy = stack.enter_context(service("socat", f"UNIX-LISTEN:{link},fork",
                                                 f"TCP4:127.0.0.1:{port}", env=env, log=work / f"link-{port}.log"))
            for _ in range(50):
                if link.is_socket():
                    break
                time.sleep(0.1)
            require(proxy.poll() is None and link.is_socket(), "No se creó el canal local")
        started = datetime.now(timezone.utc)
        stamp = started.strftime("%Y%m%dT%H%M%SZ")
        folder = "coverage/e008" if mode in INTERRUPTIONS else "coverage/e2e"
        evidence = ROOT / folder / sha / (stamp + "-" + secrets.token_hex(4))
        evidence.mkdir(parents=True, exist_ok=False)
        paths = [evidence, work]
        cmd = ["bwrap", "--ro-bind", "/", "/", "--unshare-net", "--dev", "/dev", "--proc", "/proc",
               "--tmpfs", "/tmp", "--tmpfs", "/dev/shm", "--die-with-parent"]
        for path in paths:
            cmd.extend(["--bind", str(path), str(path)])
        for folder in ("qa-artifacts", "apps/web/.next"):
            directory = ROOT / folder
            directory.mkdir(parents=True, exist_ok=True)
            cmd.extend(["--tmpfs", str(directory)])
        for name in ("next-env.d.ts", "tsconfig.json"):
            path = ROOT / "apps/web" / name
            if not path.exists():
                require(name == "next-env.d.ts", "No se encontró tsconfig.json")
                path.touch(exist_ok=False)
                stack.callback(path.unlink, missing_ok=True)
            clone = work / name
            clone.write_bytes(path.read_bytes())
            cmd.extend(["--bind", str(clone), str(path)])
        cmd.extend(["--", "python3", "-B", "-c",
                    "from pathlib import Path; from e2e.ensayo import exercise; import sys; "
                    "Path('/tmp/replays').mkdir(); Path('/tmp/repartos').mkdir(); "
                    "exercise(Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4]))",
                    tmp, mode, sha, str(evidence)])
        require(sp.run(cmd, env=env).returncode == 0, "Falló la matriz de navegador")
    finish(evidence, sha, mode, started)


def finish(evidence, sha, mode, started):
    require(sha == sp.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
            and not sp.check_output(["git", "status", "--porcelain"]), "El código cambió durante el ensayo")
    record = dict(commit=sha, edition=EDITION, mode=mode, run=evidence.name,
                  started=started.isoformat(), finished=datetime.now(timezone.utc).isoformat())
    (evidence / "cierre.json").write_text(json.dumps(record, indent=2))


if __name__ == "__main__":
    os.chdir(ROOT)
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("full", "browser", "multiplayer", "once", *INTERRUPTIONS, "verify"), default="full", nargs="?")
    mode = parser.parse_args().mode
    if mode == "verify":
        verify_candidate()
    else:
        launch(mode)
