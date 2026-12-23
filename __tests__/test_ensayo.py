"""La evidencia pública solo acredita matrices completas del mismo checkout."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from e2e import ensayo


class Evidencia(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.target = self.work / "evidence"
        self.target.mkdir()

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

    def test_detecta_omisiones_reintentos_y_cambios_de_inventario(self):
        for attempts in [[], ["skipped"], ["failed"], ["failed", "passed"], ["passed", "passed"]]:
            with self.subTest(attempts=attempts), self.assertRaises(SystemExit):
                self.suite(*attempts)
        for kwargs in [{"minimum": 2}, {"expected": {("otro.ts", 3, "alta", "general")}}]:
            with self.subTest(kwargs=kwargs), self.assertRaises(SystemExit):
                self.suite("passed", **kwargs)
            data = json.loads((self.target / "juego.json").read_text())
            self.assertFalse(data["ok"])

    def test_un_fallo_solo_indica_el_origen(self):
        with self.assertRaises(SystemExit):
            self.suite("failed")
        text = (self.target / "juego.json").read_text()
        self.assertNotIn("dato privado", text)
        self.assertNotIn("/directorio", text)
        case = json.loads(text)["cases"][0]
        self.assertEqual((case["durationMs"], case["failedStep"]), (3050, 2))
        self.assertEqual((case["failureFile"], case["failureLine"]), ("ayuda.ts", 4))

    def test_conserva_el_inventario_de_la_primera_vuelta(self):
        expected = {("mesa.spec.ts", 12, "reserva", "general")}
        self.assertEqual(self.suite("passed"), expected)
        self.assertEqual(self.suite("passed", expected=expected), expected)

    def test_cambiar_de_commit_o_editar_impide_emitir_el_cierre(self):
        for status, commit in [("", "def"), (" M archivo", "abc")]:
            with patch.object(ensayo.sp, "check_output", side_effect=[commit, status]), self.assertRaises(SystemExit):
                ensayo.finish(self.target, "abc", "once")
            self.assertFalse((self.target / "cierre.json").exists())
        with patch.object(ensayo.sp, "check_output", side_effect=["abc", ""]):
            ensayo.finish(self.target, "abc", "once")
        self.assertEqual(json.loads((self.target / "cierre.json").read_text())["commit"], "abc")
