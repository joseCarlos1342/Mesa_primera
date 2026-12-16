#!/usr/bin/env bash
# mesa-beta1-deploy solo gestiona la demo. Las rutas y la red están reservadas.
# Publicación manual por revisión, con los dos temporizadores deshabilitados.
# --force solo permite reinstalar la misma imagen tras comprobar que no hay actividad.

set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "[mesa-beta1-deploy] Debe ejecutarse como root mediante systemd o sudo." >&2
  exit 1
fi

FORCE=0
CLI_IMAGE_TAG=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --force)
      FORCE=1
      shift
      ;;
    --image-tag)
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "--image-tag requiere un valor" >&2; exit 2; }
      CLI_IMAGE_TAG="$2"
      shift 2
      ;;
    --image-tag=*)
      CLI_IMAGE_TAG="${1#*=}"
      [[ -n "$CLI_IMAGE_TAG" ]] || { echo "--image-tag requiere un valor" >&2; exit 2; }
      shift
      ;;
    --help|-h)
      echo "Uso: mesa-beta1-deploy [--force] [--image-tag beta1-demo-sha-<git-sha>]"
      exit 0
      ;;
    *)
      echo "Argumento desconocido: $1" >&2
      exit 2
      ;;
  esac
done

# ── Config ────────────────────────────────────────────────────────────
validate_secret_file() {
  local file="$1"
  local owner mode
  [[ -f "$file" && ! -L "$file" ]] || { echo "[mesa-beta1-deploy] Archivo inválido o ausente: $file" >&2; exit 1; }
  owner="$(stat -c '%U:%G' "$file")"
  mode="$(stat -c '%a' "$file")"
  if [[ "$owner" != "root:root" || "$mode" != "600" ]]; then
    echo "[mesa-beta1-deploy] $file debe pertenecer a root:root y tener modo 600 (actual: $owner $mode)." >&2
    exit 1
  fi
}

readonly ENV_FILE_DEPLOY=/etc/mesa-beta1/deploy.env
validate_secret_file "$ENV_FILE_DEPLOY"
# Las instalaciones anteriores sin selector conservan la descarga autenticada.
IMAGE_SOURCE=ghcr
unset GHCR_USERNAME GHCR_TOKEN
# shellcheck disable=SC1090
source "$ENV_FILE_DEPLOY"

: "${GHCR_OWNER:?GHCR_OWNER requerido}"

valid_tag() {
  [[ "$1" =~ ^beta1-demo-sha-[0-9a-f]{40}$ ]]
}

if [[ "${DEPLOY_CHANNEL:-}" != beta1-demo || ! "$GHCR_OWNER" =~ ^[a-z0-9][a-z0-9-]*$ ]] ||
   ! valid_tag "${IMAGE_TAG:-}" || ! valid_tag "${CLI_IMAGE_TAG:-$IMAGE_TAG}"; then
  echo "[mesa-beta1-deploy] Canal, propietario o etiqueta incompatibles con Beta 1." >&2
  exit 1
fi
# Una configuración heredada de main debe fallar antes del primer acceso a Docker.
for key in MESA_DEPLOY_CONFIG MESA_DEPLOY_LOCK_DIR CONTAINER_NAME DOCKER_NETWORK ENV_FILE REPLAYS_VOLUME HEALTH_URL FORCE_LOG_DIR; do
  if [[ -v "$key" ]]; then
    echo "[mesa-beta1-deploy] La demo no admite redefinir $key." >&2
    exit 1
  fi
done

IMAGE_TAG="${CLI_IMAGE_TAG:-$IMAGE_TAG}"
readonly PACKAGE="ghcr.io/${GHCR_OWNER}/mesa-game-server-beta1-demo"
case "$IMAGE_SOURCE" in
  local)
    if [[ "$GHCR_OWNER" != josecarlos1342 || -n "${GHCR_USERNAME:-}${GHCR_TOKEN:-}" ]]; then
      echo "El modo local exige el propietario oficial y credenciales vacías." >&2
      exit 1
    fi
    # Leer como datos. No ejecutar el manifiesto ni aceptar claves duplicadas.
    readonly PINS=/etc/mesa-beta1/images.conf
    validate_secret_file "$PINS"
    owner="" digest=""
    while IFS= read -r line || [[ -n "$line" ]]; do
      case "$line" in
        GHCR_OWNER=*) [[ -z "$owner" && "$line" == "GHCR_OWNER=$GHCR_OWNER" ]] || exit 1
          owner="$GHCR_OWNER" ;;
        BRIDGE_DIGEST=*) [[ -z "$digest" && "$line" =~ ^BRIDGE_DIGEST=([0-9a-f]{64})$ ]] || exit 1
          digest="${BASH_REMATCH[1]}" ;;
        REDIS_DIGEST=*|TUNNEL_DIGEST=*) ;;
        *) echo "Entrada desconocida en images.conf." >&2; exit 1 ;;
      esac
    done < "$PINS"
    [[ -n "$owner" && -n "$digest" ]] || { echo "Falta el propietario o digest del puente." >&2; exit 1; }
    IMAGE_REF="$PACKAGE@sha256:$digest"
    ;;
  ghcr)
    : "${GHCR_USERNAME:?GHCR_USERNAME requerido}"
    : "${GHCR_TOKEN:?GHCR_TOKEN requerido}"
    IMAGE_REF="$PACKAGE:$IMAGE_TAG"
    ;;
  *) echo "Origen de imagen desconocido." >&2; exit 1 ;;
esac
readonly IMAGE_REF
readonly CONTAINER_NAME=mesa-beta1-backend
readonly DOCKER_NETWORK=mesa-beta1-internal
readonly ENV_FILE=/etc/mesa-beta1/runtime.env
readonly REPLAYS_VOLUME=/srv/mesa-beta1/replays
readonly HEALTH_URL=http://127.0.0.1:2667/health
readonly LOG_DIR=/var/log/mesa-beta1-deploy
readonly LOCK_DIR=/run/mesa-beta1-deploy
CONTAINER_MEMORY="${CONTAINER_MEMORY:-2g}"
CONTAINER_CPUS="${CONTAINER_CPUS:-2}"
CONTAINER_PIDS="${CONTAINER_PIDS:-512}"
CONTAINER_NOFILE="${CONTAINER_NOFILE:-65536}"

validate_secret_file "$ENV_FILE"

# No detener servicios de la versión estable desde el instalador de la beta.
# Fallar también si no se puede comprobar el estado o queda un reinicio programado.
require_manual_cutover() {
  local unit state containers
  for unit in mesa-deploy.service mesa-deploy.timer mesa-beta1-deploy.timer; do
    state="$(systemctl show --property=ActiveState --value "$unit")" || return 1
    [[ "$state" == inactive ]] || return 1
    if [[ "$unit" == *.timer ]]; then
      state="$(systemctl show --property=UnitFileState --value "$unit")" || return 1
      [[ "$state" == disabled || "$state" == masked ]] || return 1
    fi
  done
  containers="$(docker ps --format '{{.Names}}')" || return 1
  [[ $'\n'"$containers"$'\n' != *$'\nmesa-backend\n'* ]]
}

check_cutover() {
  if ! require_manual_cutover; then
    echo "[mesa-beta1-deploy] No se pudo confirmar el corte del motor estable y de ambos temporizadores." >&2
    exit 75
  fi
}

check_cutover
if ! docker network inspect "$DOCKER_NETWORK" >/dev/null 2>&1; then
  echo "[mesa-beta1-deploy] Falta la red Docker privada $DOCKER_NETWORK. Créala durante el bootstrap del VPS." >&2
  exit 1
fi

mkdir -p "$LOCK_DIR"
exec 9>"$LOCK_DIR/deploy.lock"
if ! flock -n 9; then
  echo "[mesa-beta1-deploy] Ya existe otro despliegue en ejecución." >&2
  exit 75
fi

mkdir -p "$LOG_DIR"
mkdir -p "$REPLAYS_VOLUME"
find "$LOG_DIR" -type f -name '*.log' -mtime +30 -delete
LOG_FILE="$LOG_DIR/$(date -u +%Y%m%dT%H%M%SZ).log"
exec > >(tee -a "$LOG_FILE") 2>&1

echo "──────────────────────────────────────────────────────────"
echo "[mesa-beta1-deploy] $(date -u +'%Y-%m-%d %H:%M:%S UTC')"
echo "[mesa-beta1-deploy] image     = $IMAGE_REF"
echo "[mesa-beta1-deploy] container = $CONTAINER_NAME"
echo "──────────────────────────────────────────────────────────"

# ── 1. Login a GHCR (read-only) ───────────────────────────────────────
cleanup() {
  docker logout ghcr.io >/dev/null 2>&1 || true
  if [[ -f "$DOCKER_CONFIG/config.json" ]]; then
    unlink "$DOCKER_CONFIG/config.json"
  fi
  rmdir "$DOCKER_CONFIG"
}
if [[ "$IMAGE_SOURCE" == ghcr ]]; then
  export DOCKER_CONFIG="$LOCK_DIR/docker-auth-$$"
  install -d -m 0700 "$DOCKER_CONFIG"
  trap cleanup EXIT
  printf '%s\n' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USERNAME" --password-stdin >/dev/null
fi

# ── 2. Pull y comparación con la imagen realmente activa ─────────────
validate_image() {
  local id="$1" tag="$2" channel revision
  [[ "$id" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  channel="$(docker image inspect --format='{{index .Config.Labels "io.mesaprimera.channel"}}' "$id")" || return 1
  revision="$(docker image inspect --format='{{index .Config.Labels "org.opencontainers.image.revision"}}' "$id")" || return 1
  [[ "$channel" == beta1-demo && "$revision" =~ ^[0-9a-f]{40}$ ]] || return 1
  [[ "$tag" == beta1-demo || "$tag" == "beta1-demo-sha-$revision" ]] || return 1
  printf '%s' "$revision"
}

PREV_IMAGE=""
CONTAINERS="$(docker ps -a --format '{{.Names}}')"
if grep -Fxq "$CONTAINER_NAME" <<<"$CONTAINERS"; then
  PREV_IMAGE="$(docker container inspect --format='{{.Image}}' "$CONTAINER_NAME")"
  PREV_REVISION="$(validate_image "$PREV_IMAGE" beta1-demo)" || { echo "Imagen previa ajena a la beta." >&2; exit 1; }
fi
if [[ "$IMAGE_SOURCE" == ghcr ]]; then
  docker pull "$IMAGE_REF"
fi
NEW_IMAGE="$(docker image inspect --format='{{.Id}}' "$IMAGE_REF")"
NEW_REVISION="$(validate_image "$NEW_IMAGE" "$IMAGE_TAG")" || { echo "Imagen de destino incompatible." >&2; exit 1; }

# Validar el módulo compilado sin red ni procesos de juego antes de detener la mesa.
RUNTIME=(--env-file "$ENV_FILE" --env NODE_ENV=production --env REPLAY_STORAGE_DIR=/data/replays)
docker run --rm --pull=never --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  "${RUNTIME[@]}" --env "MESA_ENGINE_VERSION=$NEW_REVISION" --entrypoint node "$NEW_IMAGE" -e '
    if (process.env.MESA_BETA_TARGET !== "beta1-demo") process.exit(1)
    require("./dist/services/beta-target.js")
  '

if [[ "$PREV_IMAGE" == "$NEW_IMAGE" && "$FORCE" -eq 0 ]]; then
  echo "[mesa-beta1-deploy] Imagen sin cambios. Nada que hacer."
  exit 0
fi

run_container() {
  local image="$1" revision="$2"
  docker run -d --pull=never \
    --name "$CONTAINER_NAME" \
    --restart unless-stopped \
    --network "$DOCKER_NETWORK" \
    --publish 127.0.0.1:2667:2567 \
    --publish 127.0.0.1:2668:2568 \
    "${RUNTIME[@]}" \
    --env "MESA_ENGINE_VERSION=$revision" \
    --volume "$REPLAYS_VOLUME":/data/replays \
    --stop-timeout 35 \
    --init \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    --pids-limit "$CONTAINER_PIDS" \
    --ulimit nofile="${CONTAINER_NOFILE}":${CONTAINER_NOFILE} \
    --memory "$CONTAINER_MEMORY" \
    --cpus "$CONTAINER_CPUS" \
    --log-driver local \
    --log-opt max-size=10m \
    --log-opt max-file=5 \
    "$image"
}

health_is_reliable() {
  local health_json="$1"
  jq -se '
    length == 1 and (.[0] |
      .roomCountersReliable == true and
      ([.activeRooms, .activePlayers, .activeGames] |
        all(type == "number" and isfinite and . >= 0 and . == floor)))
  ' >/dev/null <<<"$health_json"
}

# ── 3. Guardrail: chequear /health del contenedor activo ──────────────
check_cutover
RUNNING="$(docker ps --format '{{.Names}}')"
if grep -Fxq "$CONTAINER_NAME" <<<"$RUNNING"; then
  [[ -n "$PREV_IMAGE" ]] || { echo "El contenedor cambió durante la validación." >&2; exit 1; }
  echo "[mesa-beta1-deploy] Verificando /health del contenedor activo..."
  if ! HEALTH_JSON="$(curl -fsS --max-time 5 "$HEALTH_URL")" || ! health_is_reliable "$HEALTH_JSON"; then
    echo "[mesa-beta1-deploy] No se pudo confirmar la actividad. Se aplaza la actualización." >&2
    exit 75
  fi
  if ! jq -e '.activePlayers == 0 and .activeGames == 0' >/dev/null <<<"$HEALTH_JSON"; then
    echo "[mesa-beta1-deploy] Hay jugadores o partidas. Esperar a que termine la actividad." >&2
    exit 75
  fi
else
  echo "[mesa-beta1-deploy] No hay contenedor activo. Procediendo a primer arranque."
fi

# ── 4. Recrear el contenedor ──────────────────────────────────────────
check_cutover
echo "[mesa-beta1-deploy] Recreando contenedor..."

if [[ -n "$PREV_IMAGE" ]]; then
  [[ "$(docker container inspect --format='{{.Image}}' "$CONTAINER_NAME")" == "$PREV_IMAGE" ]] || exit 1
  docker stop --time 35 "$CONTAINER_NAME"
  docker rm "$CONTAINER_NAME"
fi

wait_for_health() {
  local health i revision="$1"
  for i in {1..30}; do
    if health="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null)" && health_is_reliable "$health" &&
      jq -e --arg revision "$revision" '.version == $revision' >/dev/null <<<"$health"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# Se arranca el ID verificado, aunque la etiqueta haya cambiado tras el pull.
if run_container "$NEW_IMAGE" "$NEW_REVISION" && wait_for_health "$NEW_REVISION"; then
  echo "[mesa-beta1-deploy] Despliegue saludable: $NEW_IMAGE"
  exit 0
fi

echo "[mesa-beta1-deploy] Falló el arranque o la salud. Revirtiendo..." >&2
docker stop --time 35 "$CONTAINER_NAME" || true
docker rm "$CONTAINER_NAME" || true
if [[ -z "$PREV_IMAGE" ]]; then
  echo "[mesa-beta1-deploy] No había imagen previa." >&2
elif run_container "$PREV_IMAGE" "$PREV_REVISION" && wait_for_health "$PREV_REVISION"; then
  echo "[mesa-beta1-deploy] Reversión saludable: $PREV_IMAGE"
else
  echo "[mesa-beta1-deploy] La reversión tampoco superó la comprobación de salud." >&2
fi
exit 1
