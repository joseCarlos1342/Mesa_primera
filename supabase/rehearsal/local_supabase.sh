#!/usr/bin/env bash
# Levanta Supabase local (Docker) con el esquema real de producción.
#
# Por qué: las migraciones antiguas no reconstruyen el esquema desde cero
# (p. ej. 20260402000000 usa wallets.balance_cents, que ninguna migración crea).
# Este script arma un proyecto aparte con:
#   1. el dump de esquema remoto como migración base, y
#   2. solo las migraciones del repo posteriores a la versión remota.
# No modifica supabase/migrations ni toca el proyecto remoto.
#
# Uso:
#   bash supabase/rehearsal/local_supabase.sh            # start (o reset si ya corre)
#   bash supabase/rehearsal/local_supabase.sh stop
#   bash supabase/rehearsal/local_supabase.sh status
# Variables opcionales: MESA_SCHEMA (dump), MESA_REMOTE_VERSION, MESA_SB_WORKDIR.
#
# El dump se obtiene con permiso explícito (operación remota de solo lectura):
#   pnpm exec supabase db dump --linked -f supabase/rehearsal/schema.sql
# supabase/rehearsal/*.sql está en .gitignore.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/supabase/rehearsal"
SCHEMA="${MESA_SCHEMA:-$HERE/schema.sql}"
REMOTE_VERSION="${MESA_REMOTE_VERSION:-$(tr -d '[:space:]' < "$HERE/remote-version")}"
WORK="${MESA_SB_WORKDIR:-$HOME/.cache/mesa-supabase-local}"
SB=(pnpm --dir "$ROOT" exec supabase --workdir "$WORK")
ACTION="${1:-start}"

case "$ACTION" in
  stop)   exec "${SB[@]}" stop --no-backup ;;
  status) exec "${SB[@]}" status ;;
  start)  ;;
  *) echo "Uso: $0 [start|stop|status]" >&2; exit 2 ;;
esac

[[ -f "$SCHEMA" ]] || { echo "Falta el dump de esquema: $SCHEMA" >&2; exit 1; }
[[ "$REMOTE_VERSION" =~ ^[0-9]{14}$ ]] || { echo "Versión remota inválida: $REMOTE_VERSION" >&2; exit 1; }
if grep -qE '^(COPY |INSERT INTO )' "$SCHEMA"; then
  echo "El dump contiene datos; usa un dump de solo esquema." >&2; exit 1
fi

mkdir -p "$WORK/supabase/migrations"
find "$WORK/supabase/migrations" -maxdepth 1 -name '*.sql' -delete
sed 's/^project_id = .*/project_id = "Mesa_primera_local"/' "$ROOT/supabase/config.toml" > "$WORK/supabase/config.toml"
cp "$SCHEMA" "$WORK/supabase/migrations/00000000000000_esquema_remoto.sql"

# El volcado de estructura excluye los objetos gestionados de Auth y las filas
# de Storage. Reponer solo los requisitos del ensayo, nunca usuarios ni sesiones.
cat > "$WORK/supabase/migrations/00000000000001_base_local.sql" <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='auth.users'::regclass
                 AND tgname='on_auth_user_created') THEN
    CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
  END IF;
END $$;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types) VALUES
  ('deposits','deposits',false,NULL,NULL),
  ('support-attachments','support-attachments',false,10485760,
    ARRAY['image/jpeg','image/png','image/webp','image/gif','application/pdf']),
  ('issue-attachments','issue-attachments',false,10485760,ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO NOTHING;
SQL

pending=0
for f in "$ROOT"/supabase/migrations/*.sql; do
  v="$(basename "$f" | cut -c1-14)"
  if [[ "$v" > "$REMOTE_VERSION" ]]; then
    cp "$f" "$WORK/supabase/migrations/"
    echo "Pendiente sobre el remoto: $(basename "$f")"
    pending=$((pending + 1))
  fi
done
echo "Base: dump remoto (hasta $REMOTE_VERSION) + $pending migración(es) pendiente(s)."

if "${SB[@]}" status >/dev/null 2>&1; then
  "${SB[@]}" db reset
else
  "${SB[@]}" start
fi
