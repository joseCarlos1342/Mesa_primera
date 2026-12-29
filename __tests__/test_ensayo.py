"""La evidencia pública solo acredita matrices completas del mismo checkout."""
import json
from datetime import datetime, timezone
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from e2e import ensayo


class Evidencia(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.target = self.work / "evidence"
        self.target.mkdir()

    def test_el_piloto_solo_usa_destinos_del_mapa_de_prueba(self):
        config = self.work / "config.toml"
        original = (ensayo.ROOT / "supabase/config.toml").read_text()
        config.write_text(original)
        mapped = ensayo.pilot_numbers(config)
        self.assertTrue(mapped)
        for change in ("[auth.sms.test_otp]", "[auth.hook.before_user_created]"):
            config.write_text(original.replace(change, change.replace("auth.", "otra.")))
            with self.assertRaises(SystemExit):
                ensayo.pilot_numbers(config)
        for invalid in (original.replace(next(iter(mapped)), "ajeno"),
                        original + "\n[auth.hook.send_sms]\nenabled = true\n",
                        original.replace("enable_signup = true", "enable_signup = false"),
                        "[auth]\nenabled = true\n"):
            config.write_text(invalid)
            with self.assertRaises(SystemExit):
                ensayo.pilot_numbers(config)
        config.write_text(original)
        with patch.object(ensayo, "EDITION", "main"), self.assertRaises(SystemExit):
            ensayo.pilot_numbers(config)

    def test_el_piloto_cierra_su_cupo_si_falla_el_navegador(self):
        with patch.object(ensayo.sp, "run", return_value=ensayo.sp.CompletedProcess([], 0, b"t")) as run:
            with self.assertRaisesRegex(RuntimeError, "navegador"), ensayo.pilot_budget({}):
                raise RuntimeError("navegador")
            self.assertEqual(run.call_count, 2)
            self.assertIn("enabled=false", run.call_args.args[0][-1])
            run.reset_mock()
            run.return_value = ensayo.sp.CompletedProcess([], 0, b"")
            with self.assertRaises(SystemExit), ensayo.pilot_budget({}):
                self.fail("No se puede continuar sin cupo propio")
            self.assertEqual(run.call_count, 1)

    def test_solo_el_piloto_de_cierre_vence_la_campana_local(self):
        def respuesta(command, **_kwargs):
            return ensayo.sp.CompletedProcess(command, 0, b"PONG" if command[0] == "redis-cli" else b"t")

        proc = MagicMock()
        proc.__enter__.return_value.poll.return_value = None
        env = {"MESA_BETA_TARGET": "local", "E2E_PILOT_SMS": "simulado", "E2E_PILOT_END": "expire"}
        with (patch.dict(ensayo.os.environ, env, clear=True),
              patch.object(ensayo, "service", return_value=proc) as services,
              patch.object(ensayo, "ready"), patch.object(ensayo.sp, "run", side_effect=respuesta),
              patch.object(ensayo, "run_suite") as suite):
            for mode, name, state in [("pilot", "piloto", "keep"), ("pilot-close", "fin-beta", "expire")]:
                ensayo.exercise(self.work, mode, "abc", self.target)
                self.assertEqual(suite.call_args.args[:2], (name, ["--project=piloto"]))
                self.assertEqual(suite.call_args.args[2]["E2E_PILOT_END"], state)
                self.assertEqual(suite.call_args.args[2]["E2E_PILOT_SMS"], "simulado")
            self.assertEqual(suite.call_count, 2)
            for start in services.call_args_list:
                self.assertNotIn("E2E_PILOT_SMS", start.kwargs["env"])
            with patch.dict(ensayo.os.environ, {"MESA_BETA_TARGET": "beta1-demo"}), self.assertRaises(SystemExit):
                ensayo.exercise(self.work, "pilot-close", "abc", self.target)
            self.assertEqual(suite.call_count, 2)

    def suite(self, *statuses, minimum=1, expected=None):
        test = {"projectName": "general", "results": [{"status": s} for s in statuses]}
        if statuses and statuses[0] == "failed":
            test["results"][0].update(duration=3050, steps=[
                {"duration": 300}, {"duration": 2750, "title": "dato privado", "error": {"message": "dato privado"}}])
            test["results"][0]["error"] = {"message": "dato privado", "location": {
                "file": "/directorio/ayuda.ts", "line": 4}}
        spec = {"file": "mesa.spec.ts", "title": "reserva", "line": 12, "tests": [test]}
        report = {"suites": [{"suites": [{"specs": [spec]}]}], "errors": []}
        (self.work / "juego.json").write_text(json.dumps(report))
        with patch.object(ensayo.sp, "run", return_value=ensayo.sp.CompletedProcess([], 0)):
            return ensayo.run_suite("juego", [], {}, self.work, "abc", self.target, minimum, expected)

    def test_browser_prepara_solo_la_repeticion_que_falta(self):
        env = {"PGHOST": "127.0.0.1", "PGPORT": "54322", "PGDATABASE": "postgres"}
        yes = ensayo.sp.CompletedProcess([], 0, b"t\n")
        no = ensayo.sp.CompletedProcess([], 0, b"f\n")
        with (patch.object(ensayo.sp, "run", side_effect=[yes, no, yes]) as sql,
              patch.object(ensayo, "run_suite") as suite):
            ensayo.prepare_browser_replay(env, suite)
            suite.assert_not_called()
            ensayo.prepare_browser_replay(env, suite)
            suite.assert_called_once_with("preparar-repeticion", ["qa-etapa3-lote12.spec.ts"], env, 1)
            self.assertEqual(sql.call_count, 3)
            query = sql.call_args.args[0][-1]
            self.assertIn("public.game_replays", query)
            self.assertIn("g.status='finished'", query)

    def test_browser_no_prepara_datos_fuera_del_clon_ni_ante_un_fallo_sql(self):
        env = {"PGHOST": "127.0.0.1", "PGPORT": "54322", "PGDATABASE": "postgres"}
        with patch.object(ensayo.sp, "run") as sql, patch.object(ensayo, "run_suite") as suite:
            for invalid in ({"PGHOST": "db.invalid"}, {"PGPORT": "5500"}, {"PGDATABASE": "otra"},
                            {"PGHOSTADDR": "192.0.2.1"}, {"PGSERVICE": "otro"}):
                with self.assertRaises(SystemExit):
                    ensayo.prepare_browser_replay({**env, **invalid}, suite)
            sql.assert_not_called()
            for response in (ensayo.sp.CompletedProcess([], 1, b"f"), ensayo.sp.CompletedProcess([], 0, b"")):
                sql.return_value = response
                with self.assertRaises(SystemExit):
                    ensayo.prepare_browser_replay(env, suite)
            suite.assert_not_called()
            sql.return_value = ensayo.sp.CompletedProcess([], 0, b"f")
            with self.assertRaisesRegex(SystemExit, "ID-36"):
                ensayo.prepare_browser_replay(env, suite)
            self.assertEqual(suite.call_count, 1)

    def test_detecta_omisiones_reintentos_y_cambios_de_inventario(self):
        for attempts in [[], ["skipped"], ["failed"], ["failed", "passed"], ["passed", "passed"]]:
            with self.subTest(attempts=attempts), self.assertRaises(SystemExit):
                self.suite(*attempts)
        for kwargs in [{"minimum": 2}, {"expected": {("otro.ts", 3, "alta", "general")}}]:
            with self.subTest(kwargs=kwargs), self.assertRaises(SystemExit):
                self.suite("passed", **kwargs)
            data = json.loads((self.target / "juego.json").read_text())
            self.assertFalse(data["ok"])
            self.assertEqual(data["run"], self.target.name)

    def test_chromium_puede_escribir_sin_modificar_el_directorio_del_usuario(self):
        def navegador(*args, env, **kwargs):
            config = Path(env["XDG_CONFIG_HOME"])
            self.assertTrue(config.is_relative_to(self.work))
            self.assertFalse(config.is_relative_to(self.target))
            (config / "Crash Reports").mkdir()
            return ensayo.sp.CompletedProcess([], 0)

        with patch.object(ensayo.sp, "run", side_effect=navegador) as launch:
            with self.assertRaisesRegex(SystemExit, "no produjo un informe"):
                ensayo.run_suite("mesa", [], {"HOME": "/solo-lectura"}, self.work, "abc", self.target, 1)
        self.assertFalse(Path(launch.call_args.kwargs["env"]["XDG_CONFIG_HOME"]).exists())

    def test_un_fallo_solo_indica_el_origen(self):
        with self.assertRaises(SystemExit):
            self.suite("failed")
        text = (self.target / "juego.json").read_text()
        self.assertNotIn("dato privado", text)
        self.assertNotIn("/directorio", text)
        case = json.loads(text)["cases"][0]
        self.assertEqual((case["durationMs"], case["failedStep"]), (3050, 2))
        self.assertEqual((case["failureFile"], case["failureLine"]), ("ayuda.ts", 4))

    def test_ubica_el_paso_interrumpido_sin_exponer_el_contenido(self):
        # Playwright no incluye error.location cuando vence el tiempo total.
        steps = [{"title": "terminado", "duration": 55},
                 {"title": "ID-40/mano", "duration": -1, "steps": [
                     {"title": "ID-40/recarga", "duration": -1, "steps": [
                         {"title": "ID-40/recarga dato privado", "duration": -1}]}]}]
        attempt = {"status": "timedOut", "duration": 1201343, "steps": steps,
                   "error": {"message": "dato privado"}}
        spec = {"file": "mesa.spec.ts", "line": 7, "title": "empate",
                "tests": [{"projectName": "general", "results": [attempt]}]}
        attempt["errorLocation"] = {"file": "/dato privado/mesa.spec.ts", "line": 19}
        case, = ensayo.results([{"specs": [spec]}])
        self.assertEqual((case["failureFile"], case["failureLine"]), ("mesa.spec.ts", 19))
        self.assertEqual(case["failedStep"], 2)
        self.assertEqual(case["failurePhase"], "ID-40/recarga")
        self.assertNotIn("dato privado", json.dumps(case))
        attempt["status"] = "passed"
        case, = ensayo.results([{"specs": [spec]}])
        self.assertIsNone(case["failedStep"])
        self.assertIsNone(case["failurePhase"])

    def test_distingue_la_validacion_de_cuatro_asientos_sin_publicar_respuestas(self):
        validation = {"title": "ID-38/validación", "duration": -1}
        attempt = {"steps": [{"title": "ID-38/mano", "steps": [validation]}]}
        self.assertEqual(ensayo.failed_step(attempt), (1, "ID-38/validación"))
        validation["title"] += " con datos privados"
        self.assertEqual(ensayo.failed_step(attempt), (1, "ID-38/mano"))

    def test_localiza_el_error_anidado_aunque_el_cierre_posterior_termine_bien(self):
        step = {"title": "ID-40/reparto", "duration": 150, "error": {"message": "dato privado"}}
        attempt = {"status": "failed", "steps": [
            {"title": "ID-40/mano", "steps": [step]}, {"title": "ID-40/salida", "duration": 40}]}
        self.assertEqual(ensayo.failed_step(attempt), (1, "ID-40/reparto"))
        step["title"] = "dato privado"
        self.assertEqual(ensayo.failed_step(attempt), (1, "ID-40/mano"))

    def test_conserva_el_inventario_de_la_primera_vuelta(self):
        expected = {("mesa.spec.ts", 12, "reserva", "general")}
        self.assertEqual(self.suite("passed"), expected)
        self.assertEqual(self.suite("passed", expected=expected), expected)

    def test_cambiar_de_commit_o_editar_impide_emitir_el_cierre(self):
        for status, commit in [("", "def"), (" M archivo", "abc")]:
            with patch.object(ensayo.sp, "check_output", side_effect=[commit, status]), self.assertRaises(SystemExit):
                ensayo.finish(self.target, "abc", "once", datetime.now(timezone.utc))
            self.assertFalse((self.target / "cierre.json").exists())
        with patch.object(ensayo.sp, "check_output", side_effect=["abc", ""]):
            ensayo.finish(self.target, "abc", "once", datetime.now(timezone.utc))
        close = json.loads((self.target / "cierre.json").read_text())
        self.assertEqual((close["commit"], close["run"]), ("abc", self.target.name))
        self.assertLessEqual(close["started"], close["finished"])

    def prepare_series(self):
        self.multi = {("mesa.spec.ts", 1, "reserva", "general")}
        self.other = {("admin.spec.ts", 2, "lectura", "admin")}
        self.series = []
        for i in range(3):
            run = self.target / f"20261223T0{i}0000Z-0000000{i}"
            run.mkdir()
            self.series.append(run)
            common = dict(commit="abc", edition=ensayo.EDITION, run=run.name)
            close = dict(common, mode="full", started=f"2026-12-23T0{i}:00:00.900000+00:00",
                         finished=f"2026-12-23T0{i}:45:00+00:00")
            (run / "cierre.json").write_text(json.dumps(close))
            for n in range(11):
                name = f"multijugador-{n}" if n else "navegador"
                cases = [dict(file=f, line=l, title=t, project=p, runs=1, status="passed")
                         for f, l, t, p in (self.multi if n else self.other)]
                data = dict(common, suite=name, ok=True, cases=cases)
                (run / (name + ".json")).write_text(json.dumps(data))

    def test_tres_matrices_del_candidato_y_sin_saltos(self):
        self.prepare_series()
        self.assertEqual(ensayo.verify_series(self.target, "abc", self.multi, self.other), 33)
        # Una cuarta ejecución interrumpida impide aprovechar tres cierres anteriores.
        (self.target / "20261223T030000Z-00000003").mkdir()
        with self.assertRaises(SystemExit):
            ensayo.verify_series(self.target, "abc", self.multi, self.other)

    def test_no_valen_cierres_parciales_ajenos_o_reutilizados(self):
        self.prepare_series()
        path = self.series[1] / "cierre.json"
        original = json.loads(path.read_text())
        for change in [dict(run=self.series[0].name), dict(commit="def"), dict(edition="otra"), dict(mode="once"),
                       dict(finished="2026-12-23T00:45:00+00:00"), dict(finished="inválida")]:
            path.write_text(json.dumps(dict(original, **change)))
            with self.subTest(change=change), self.assertRaises(SystemExit):
                ensayo.verify_series(self.target, "abc", self.multi, self.other)

    def test_contrasta_cada_vuelta_con_el_inventario_del_candidato(self):
        self.prepare_series()
        for suite in ("navegador", "multijugador-9"):
            path = self.series[1] / (suite + ".json")
            original = json.loads(path.read_text())
            case, = original["cases"]
            for change in [dict(ok=False), dict(suite="otra"), dict(edition="otra"), dict(commit="def"),
                           dict(cases=[]), dict(cases=[case, case]), dict(cases=[dict(case, status="skipped")]),
                           dict(cases=[dict(case, runs=2)]), dict(cases=[dict(case, title="sustituto")])]:
                path.write_text(json.dumps(dict(original, **change)))
                with self.subTest(suite=suite, change=change), self.assertRaises(SystemExit):
                    ensayo.verify_series(self.target, "abc", self.multi, self.other)
            path.write_text(json.dumps(original))

    def test_no_admite_una_vuelta_copiada_de_otra_serie(self):
        self.prepare_series()
        name = "multijugador-9.json"
        (self.series[2] / name).write_bytes((self.series[0] / name).read_bytes())
        with self.assertRaises(SystemExit):
            ensayo.verify_series(self.target, "abc", self.multi, self.other)

    def test_distingue_dos_series_separadas_por_menos_de_un_segundo(self):
        self.prepare_series()
        path = self.series[0] / "cierre.json"
        close = json.loads(path.read_text())
        close["finished"] = "2026-12-23T01:00:00.200000+00:00"
        path.write_text(json.dumps(close))
        self.assertEqual(ensayo.verify_series(self.target, "abc", self.multi, self.other), 33)
