"""Contrato del arranque del clon. Sustituye Docker y pnpm sin acceder a servicios."""
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("local_supabase.sh")
NETWORK = "mesa-primera-ensayo-local"


class RedLocal(unittest.TestCase):
    def ejecutar(self, **opciones):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / "schema.sql").write_text("-- estructura vacía\n")
            for nombre, acciones in {
                "docker": """
case "$1 $2" in
  'ps -a') if [[ -f "$TMP/started" ]]; then echo "$AFTER"; else echo "$BEFORE"; fi ;;
  'network inspect') echo "$NETWORK_CONFIG" ;;
  'network create') exit 0 ;;
  *) exit 1 ;;
esac
""",
                "pnpm": """
case "$*" in
  *' status') [[ -n "$BEFORE" ]] ;;
  *' start') touch "$TMP/started"; exit "${START_RESULT:-0}" ;;
  *' db reset'|*' stop') exit 0 ;;
  *) exit 1 ;;
esac
""",
            }.items():
                ruta = base / nombre
                ruta.write_text('#!/bin/bash\necho "$*" >> "$TMP/calls"\n' + acciones)
                ruta.chmod(0o700)
            entorno = dict(PATH=f"{tmp}:/usr/bin:/bin", TMP=tmp, HOME=tmp,
                           MESA_SCHEMA=str(base / "schema.sql"), MESA_SB_WORKDIR=str(base / "clone"),
                           MESA_REMOTE_VERSION="29990101000000", NETWORK_CONFIG="bridge|127.0.0.1",
                           AFTER=f"{NETWORK}|8001/tcp, 127.0.0.1:54321->8000/tcp")
            prueba = subprocess.run(["bash", SCRIPT], env={**entorno, **opciones}, capture_output=True)
            return prueba.returncode, (base / "calls").read_text()

    def test_arranca_en_red_restringida(self):
        resultado, llamadas = self.ejecutar()
        self.assertEqual(resultado, 0)
        self.assertIn(f"--network-id {NETWORK} start", llamadas)

    def test_rechaza_red_con_publicacion_global(self):
        resultado, llamadas = self.ejecutar(NETWORK_CONFIG="bridge|0.0.0.0")
        self.assertNotEqual(resultado, 0)
        self.assertNotIn(" start", llamadas)

    def test_no_reinicia_clon_expuesto(self):
        for puertos in ["0.0.0.0:54321->8000/tcp", "127.0.0.1:54321->8000/tcp, [::]:54321->8000/tcp"]:
            with self.subTest(puertos=puertos):
                resultado, llamadas = self.ejecutar(BEFORE=f"{NETWORK}|{puertos}")
                self.assertNotEqual(resultado, 0)
                self.assertNotIn("db reset", llamadas)

    def test_fallo_parcial_tambien_detiene_puertos_expuestos(self):
        resultado, llamadas = self.ejecutar(START_RESULT="1", AFTER=f"{NETWORK}|[::]:54323->3000/tcp")
        self.assertNotEqual(resultado, 0)
        self.assertIn(" stop", llamadas)

    def test_no_oculta_fallo_del_arranque(self):
        resultado, llamadas = self.ejecutar(START_RESULT="7")
        self.assertEqual(resultado, 7)
        self.assertNotIn(" stop", llamadas)

    def test_reinicia_solo_un_clon_aislado(self):
        resultado, llamadas = self.ejecutar(BEFORE=f"{NETWORK}|127.0.0.1:54322->5432/tcp")
        self.assertEqual(resultado, 0)
        self.assertIn(f"--network-id {NETWORK} db reset", llamadas)

    def test_revisa_los_puertos_despues_del_arranque(self):
        resultado, llamadas = self.ejecutar(AFTER=f"{NETWORK}|0.0.0.0:54322->5432/tcp")
        self.assertNotEqual(resultado, 0)
        self.assertIn(" stop", llamadas)
        self.assertNotIn("--no-backup", llamadas)
