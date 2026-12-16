#!/usr/bin/env bash
# Instalador de mesa-beta1-deploy. Ejecutar con sudo desde un checkout verificado.
# Es idempotente y no sobrescribe secretos existentes.
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "[install] Debe ejecutarse como root mediante sudo." >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="${1:-$SCRIPT_DIR}"
echo "[install] Fuente: $SRC_DIR"

# 1. Crear /etc/mesa-beta1
mkdir -p /etc/mesa-beta1
chown root:root /etc/mesa-beta1
chmod 700 /etc/mesa-beta1

# 2. Si no existe deploy.env, copiar plantilla con permisos restrictivos.
if [[ ! -f /etc/mesa-beta1/deploy.env ]]; then
  cp "$SRC_DIR/deploy.env.example" /etc/mesa-beta1/deploy.env
  chown root:root /etc/mesa-beta1/deploy.env
  chmod 600 /etc/mesa-beta1/deploy.env
  echo "[install] /etc/mesa-beta1/deploy.env creado desde plantilla. EDITAR antes del primer despliegue manual."
else
  echo "[install] /etc/mesa-beta1/deploy.env ya existe (no sobrescrito)."
fi

if [[ ! -f /etc/mesa-beta1/runtime.env ]]; then
  install -o root -g root -m 0600 /dev/null /etc/mesa-beta1/runtime.env
  echo "[install] /etc/mesa-beta1/runtime.env creado vacío. COMPLETAR antes del primer deploy."
else
  echo "[install] /etc/mesa-beta1/runtime.env ya existe (no sobrescrito)."
fi

# 3. Instalar el script
install -m 0755 "$SRC_DIR/mesa-deploy.sh" /usr/local/bin/mesa-beta1-deploy
echo "[install] /usr/local/bin/mesa-beta1-deploy instalado."

# 4. Instalar units systemd
install -m 0644 "$SRC_DIR/systemd/mesa-deploy.service" /etc/systemd/system/mesa-beta1-deploy.service
install -m 0644 "$SRC_DIR/systemd/mesa-deploy.timer"   /etc/systemd/system/mesa-beta1-deploy.timer
systemd-analyze verify mesa-beta1-deploy.service mesa-beta1-deploy.timer
systemctl daemon-reload
echo "[install] Units systemd instalados."

# 5. Crear directorio de logs
install -d -o root -g root -m 0750 /var/log/mesa-beta1-deploy
install -d -o root -g root -m 0750 /var/lib/mesa-beta1-deploy
# La imagen oficial node usa UID/GID 1000 para el usuario runtime `node`.
install -d -o 1000 -g 1000 -m 0750 /srv/mesa-beta1/replays

# 6. Reportar estado
echo ""
echo "──────────────────────────────────────────────────────────"
echo "Listo. Pasos pendientes (manuales):"
echo "  1. Completar /etc/mesa-beta1/deploy.env y /etc/mesa-beta1/runtime.env."
echo "  2. Verificar: stat -c '%U:%G %a %n' /etc/mesa-beta1/*.env"
echo "  3. Verificar revisión aprobada, motor estable detenido y ambos temporizadores deshabilitados."
echo "  4. Con autorización, iniciar manualmente mesa-beta1-deploy.service."
echo "──────────────────────────────────────────────────────────"
