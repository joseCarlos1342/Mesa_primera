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

# Solo en un clon nuevo. Un reset de la base no sustituye la configuración
# de un proceso de Auth que ya esté en marcha.
SMS_RATE="${MESA_TEST_SMS_RATE:-}"
if [[ "${MESA_TEST_SIGNUP_CLOSED:-}" == 1 ]]; then
  SMS_RATE=30  # El clon de cierre también usa el receptor local de SMS.
fi
if [[ -n "$SMS_RATE" ]]; then
  [[ "$SMS_RATE" == 0 || "$SMS_RATE" == 30 ]] || { echo "Cuota de ensayo inválida" >&2; exit 1; }
  if docker container inspect supabase_auth_Mesa_primera_local >/dev/null 2>&1; then
    echo "Detén primero el clon local para ensayar la cuota de Auth." >&2
    exit 1
  fi
  export TWILIO_ACCOUNT_SID=AC00000000000000000000000000000000
  export TWILIO_VERIFY_SERVICE_SID=VA00000000000000000000000000000000
  export TWILIO_AUTH_TOKEN=solo-ensayo-local
fi

[[ -f "$SCHEMA" ]] || { echo "Falta el dump de esquema: $SCHEMA" >&2; exit 1; }
[[ "$REMOTE_VERSION" =~ ^[0-9]{14}$ ]] || { echo "Versión remota inválida: $REMOTE_VERSION" >&2; exit 1; }
if grep -qE '^(COPY |INSERT INTO )' "$SCHEMA"; then
  echo "El dump contiene datos; usa un dump de solo esquema." >&2; exit 1
fi

# La URL que anuncia la CLI puede ser local aunque Docker publique en todas
# las interfaces. Fijar el enlace antes de arrancar y comprobarlo en el host.
NETWORK=mesa-primera-ensayo-local
if ! docker network inspect "$NETWORK" >/dev/null 2>&1; then
  docker network create --driver bridge --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 "$NETWORK" >/dev/null
fi
binding=$(docker network inspect --format '{{.Driver}}|{{index .Options "com.docker.network.bridge.host_binding_ipv4"}}' "$NETWORK")
if [[ "$binding" != 'bridge|127.0.0.1' ]]; then
  echo "La red de ensayo no está restringida a 127.0.0.1." >&2
  exit 1
fi
SB+=(--network-id "$NETWORK")

comprobar_puertos_locales() {
  local estado red puertos puerto
  local -a entradas
  estado=$(docker ps -a --filter 'name=^/supabase_.*_Mesa_primera_local$' --format '{{.Networks}}|{{.Ports}}') || return 1
  if [[ -z "$estado" ]]; then
    [[ "$1" == antes ]]
    return
  fi
  while IFS='|' read -r red puertos; do
    [[ "$red" == "$NETWORK" ]] || return 1
    read -ra entradas <<< "${puertos//,/ }"
    for puerto in "${entradas[@]}"; do
      [[ "$puerto" != *'->'* || "$puerto" == 127.0.0.1:* ]] || return 1
    done
  done <<< "$estado"
}

if ! comprobar_puertos_locales antes; then
  echo "Revisa la red y los puertos del clon existente antes de reiniciarlo." >&2
  exit 1
fi

mkdir -p "$WORK/supabase/migrations"
find "$WORK/supabase/migrations" -maxdepth 1 -name '*.sql' -delete
sed 's/^project_id = .*/project_id = "Mesa_primera_local"/' "$ROOT/supabase/config.toml" > "$WORK/supabase/config.toml"
if [[ "${MESA_TEST_SIGNUP_CLOSED:-}" == 1 ]]; then
  # Reproducir el estado anterior a las migraciones. Solo editar la copia local.
  sed -i -e '/^\[auth\]$/,/^\[/s/^enable_signup = true$/enable_signup = false/' \
         -e '/^\[auth.hook.before_user_created\]$/,/^\[/s/^enabled = true$/enabled = false/' \
         "$WORK/supabase/config.toml"
fi
# Docker ya concede permisos al crear objetos en public. pg_dump restaura
# las concesiones del origen, pero no revoca las que solo existen en el destino.
# Partir de una base neutra en el clon. El dump repone los valores por defecto
# al final, antes de aplicar las migraciones pendientes.
cat > "$WORK/supabase/migrations/00000000000000_permisos_locales.sql" <<'SQL'
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
SQL
cp "$SCHEMA" "$WORK/supabase/migrations/00000000000001_esquema_remoto.sql"

# El volcado de estructura excluye los objetos gestionados de Auth y las filas
# de Storage. Reponer solo los requisitos del ensayo, nunca usuarios ni sesiones.
cat > "$WORK/supabase/migrations/00000000000002_base_local.sql" <<'SQL'
DO $check$
DECLARE
  ledger_rpc regprocedure := 'public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)'::regprocedure;
BEGIN
  IF has_function_privilege('anon', ledger_rpc, 'EXECUTE')
     OR has_function_privilege('authenticated', ledger_rpc, 'EXECUTE')
     OR NOT has_function_privilege('service_role', ledger_rpc, 'EXECUTE') THEN
    RAISE EXCEPTION 'El clon no reproduce los permisos de la RPC del ledger';
  END IF;
END $check$;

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

if [[ -n "$SMS_RATE" ]]; then
  sed -i "s/^sms_sent = .*/sms_sent = $SMS_RATE/" "$WORK/supabase/config.toml"
  cat >> "$WORK/supabase/config.toml" <<'TOML'

[auth.hook.send_sms]
enabled = true
uri = "pg-functions://postgres/public/ensayo_sms_local"
TOML
  # Este receptor nunca entrega un mensaje ni registra su contenido.
  cat >> "$WORK/supabase/migrations/00000000000002_base_local.sql" <<'SQL'
CREATE FUNCTION public.ensayo_sms_local(event jsonb) RETURNS jsonb
LANGUAGE sql SET search_path='' AS $$
  SELECT '{"error":{"http_code":403,"message":"ensayo-sms-local"}}'::jsonb
$$;
REVOKE ALL ON FUNCTION public.ensayo_sms_local(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ensayo_sms_local(jsonb) TO supabase_auth_admin;
SQL
fi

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

# Incluso un arranque fallido puede dejar contenedores en ejecución.
resultado=0
if "${SB[@]}" status >/dev/null 2>&1; then
  "${SB[@]}" db reset || resultado=$?
else
  "${SB[@]}" start || resultado=$?
fi
if ! comprobar_puertos_locales despues; then
  echo "No se pudo verificar el aislamiento. Deteniendo el clon con respaldo local." >&2
  "${SB[@]}" stop
  exit 1
fi
exit "$resultado"
