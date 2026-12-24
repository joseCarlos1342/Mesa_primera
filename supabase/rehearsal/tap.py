"""Ejecutar cada contrato pgTAP en un clon local de la estructura migrada, sin datos."""
import os
from pathlib import Path
import re
import subprocess

from rehearse import BOOTSTRAP, HERE, MIGRATIONS, TESTS, VAULT
from standalone import inventory

# La imagen de Supabase ya debe estar en Docker local. Nunca descargar ni publicar puertos.
IMAGE = "public.ecr.aws/supabase/postgres@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7"
DOCKER = ["docker", "--host", "unix:///var/run/docker.sock"]


def main():
    schema = Path(os.environ["MESA_SCHEMA"]).read_text()
    version = os.environ["MESA_REMOTE_VERSION"]
    if not re.fullmatch(r"\d{14}", version) or schema.count(VAULT) != 1:
        raise SystemExit("Revisar la copia local de estructura y su versión")
    _, files = inventory()
    if not files:
        raise SystemExit("Inventario pgTAP vacío")
    container = subprocess.check_output([
        *DOCKER, "run", "--rm", "-d", "--pull=never", "--network=none", "--user=postgres",
        "--tmpfs", "/tmp:rw,mode=1777", "--entrypoint", "sh", IMAGE, "-ec",
        "initdb -D /tmp/pg -U postgres --no-locale -A trust >/dev/null && "
        "exec postgres -D /tmp/pg -k /tmp -c listen_addresses= -c wal_level=logical",
    ], text=True).strip()

    def execute(sql, db="postgres"):
        return subprocess.run([
            *DOCKER, "exec", "-i", container, "psql", "-XqAtw", "-h", "/tmp",
            "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1",
        ], text=True, input=sql, timeout=180, capture_output=True)

    def prepare(name, sql):
        result = execute(sql)
        if result.returncode:
            # El esquema privado y sus sentencias nunca se escriben en el registro.
            raise SystemExit("Error preparando pgTAP en " + name)

    failed = []
    try:
        subprocess.run([*DOCKER, "exec", container, "sh", "-c",
                        "until pg_isready -h /tmp -U postgres; do sleep 0.2; done"],
                       check=True, capture_output=True, timeout=45)
        prepare("roles", BOOTSTRAP + (HERE / "storage-stub.sql").read_text())
        prepare("estructura", schema.replace(VAULT, ""))
        # El dump solo contiene estructura. Ejecutar los INSERT originales, sin
        # reproducir las políticas antiguas ni fabricar datos en las aserciones.
        for migration, table in [
            ("20260412200000_bonus_system.sql", "public.bonus_tiers"),
            ("20260726000000_restore_support_attachment_storage.sql", "storage.buckets"),
        ]:
            source = (MIGRATIONS / migration).read_text()
            seed = re.findall(r"^INSERT INTO " + re.escape(table) + r" [^;]+;", source, re.M)
            if len(seed) != 1:
                raise SystemExit(f"Revisar datos iniciales de {migration}")
            prepare(migration, seed[0])
        for path in sorted(MIGRATIONS.glob("*.sql")):
            if path.name.split("_")[0] > version:
                prepare(path.name, path.read_text())
        prepare("extensión", """
          CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
          GRANT USAGE ON SCHEMA extensions, auth TO authenticated, anon, service_role;
          ALTER TABLE auth.users ADD COLUMN email_confirmed_at timestamptz;
          -- Los contratos anteriores a PostgREST 10 fijan claim.sub por separado.
          CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
            SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                            auth.jwt()->>'sub')::uuid
          $$;
          INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
            VALUES('local',true,now()-interval '1 hour',now()+interval '1 day');
        """)
        for index, name in enumerate(files):
            db = f"tap_{index}"
            prepare(name, f"CREATE DATABASE {db} TEMPLATE postgres")
            result = execute("SET search_path=public,extensions;\n" + (TESTS / name).read_text(), db)
            plan = re.findall(r"^1\.\.(\d+)$", result.stdout, re.M)
            numbers = re.findall(r"^ok (\d+)\b", result.stdout, re.M)
            if (result.returncode or len(plan) != 1 or not numbers
                    or list(map(int, numbers)) != list(range(1, int(plan[0]) + 1))
                    or re.search(r"^Bail out!|^not ok|#\s*(?:skip|todo)\b", result.stdout, re.M | re.I)):
                failed.append(name)
                print("FALLO", name, "SQL" if result.returncode else "TAP", len(numbers), plan, flush=True)
            else:
                print("OK", name, len(numbers), flush=True)
            prepare(name, f"DROP DATABASE {db}")
    finally:
        subprocess.run([*DOCKER, "stop", "--time=5", container], check=True, stdout=subprocess.DEVNULL)
    if failed:
        raise SystemExit(f"Fallaron {len(failed)} de {len(files)} archivos pgTAP")


if __name__ == "__main__":
    main()
