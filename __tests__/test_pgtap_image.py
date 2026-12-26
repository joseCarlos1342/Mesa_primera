"""Prueba la preparación de CI sin descargar imágenes ni ejecutar Docker."""
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from textwrap import dedent
import unittest


ROOT = Path(__file__).resolve().parents[1]


class ImagenPgTap(unittest.TestCase):
    def run_prepare(self, mode):
        workflow = (ROOT / ".github/workflows/db-suites.yml").read_text()
        block = workflow.split("      - name: Preparar imagen de pgTAP\n", 1)
        self.assertEqual(len(block), 2, "La preparación debe terminar antes de ejecutar contratos")
        script = dedent(block[1].split("run: |\n", 1)[1].split("\n      - ", 1)[0])
        runner = (ROOT / "supabase/rehearsal/tap.py").read_text()
        image = re.search(r'^IMAGE = "([^"]+)"', runner, re.M).group(1)
        self.assertRegex(image, r"@sha256:[0-9a-f]{64}$")
        doubles = r"""
docker() {
  if [[ $1 == image && $2 == inspect && $3 == "$EXPECTED" ]]; then
    [[ $MODE == local ]]
    return
  fi
  [[ $1 == pull && $2 == "$EXPECTED" ]] || exit 90
  echo intento >&3
  if [[ $MODE == permanente ]]; then echo 'manifest unknown' >&2; return 1; fi
  if [[ $MODE == limite || ! -e aviso ]]; then
    touch aviso
    echo 'Error response from daemon: error from registry: Data limit exceeded' >&2
    return 1
  fi
}
sleep() { [[ "$1" -gt 0 ]] || exit 91; echo "pausa $1" >&3; }
exec 3>&1
"""
        with TemporaryDirectory() as folder:
            return subprocess.run(["bash", "-euo", "pipefail", "-c", doubles + script], cwd=folder,
                                  env={"PATH": "/usr/bin:/bin", "EXPECTED": image, "MODE": mode},
                                  capture_output=True, text=True, timeout=5)

    def test_imagen_disponible_no_consulta_el_registro(self):
        result = self.run_prepare("local")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("intento", result.stdout)

    def test_un_limite_transitorio_se_recupera_antes_de_lanzar_sql(self):
        result = self.run_prepare("temporal")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), ["intento", "pausa 30", "intento"])

    def test_no_oculta_un_manifest_invalido_ni_un_limite_persistente(self):
        for mode, attempts in [("permanente", 1), ("limite", 3)]:
            with self.subTest(mode=mode):
                result = self.run_prepare(mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout.count("intento"), attempts)
                pauses = [line for line in result.stdout.splitlines() if line.startswith("pausa")]
                self.assertEqual(pauses, ["pausa 30", "pausa 90"][:attempts - 1])

    def test_preparacion_anterior_al_esquema_y_contratos_obligatorios(self):
        workflow = (ROOT / ".github/workflows/db-suites.yml").read_text()
        job = workflow.split("  recovery-e2e:", 1)[0]
        steps = ["- name: Preparar imagen de pgTAP", "- name: Preparar dump de esquema",
                 "python3 supabase/rehearsal/rehearse.py", "python3 -B supabase/rehearsal/standalone.py",
                 "python3 -B supabase/rehearsal/tap.py"]
        positions = [job.index(step) for step in steps]
        self.assertEqual(positions, sorted(positions))
        self.assertEqual(job.count(steps[-1]), 1)
        self.assertNotIn("continue-on-error: true", job)
