#!/bin/bash
# Deshace lo que hizo setup-kiosk.sh: quita el inicio automático, restaura la configuración de GDM y la sesión
# del usuario "kiosk". El usuario solo se borra si lo confirmas.
#   sudo kioskbrowser-remove
set -euo pipefail

USUARIO=kiosk
GDM_CONF=/etc/gdm3/custom.conf
GDM_COPIA=/etc/gdm3/custom.conf.kioskbrowser.bak
ACCOUNTS=/var/lib/AccountsService/users/$USUARIO

paso() { printf '\n==> %s\n' "$1"; }
[ "$(id -u)" -eq 0 ] || { echo "ERROR: Ejecuta este script con sudo." >&2; exit 1; }

paso "Restaurando la configuración de GDM"
if [ -f "$GDM_COPIA" ]; then
  cp -p "$GDM_COPIA" "$GDM_CONF"
  rm -f "$GDM_COPIA"
  echo "Se restauró $GDM_CONF desde la copia de seguridad (sin inicio automático)."
elif [ -f "$GDM_CONF" ]; then
  tmp="$(mktemp)"
  grep -Ev '^[[:space:]]*(AutomaticLoginEnable|AutomaticLogin|WaylandEnable)[[:space:]]*=' "$GDM_CONF" > "$tmp" || true
  cat "$tmp" > "$GDM_CONF"
  rm -f "$tmp"
  echo "No había copia de seguridad: se quitaron las líneas de inicio automático de $GDM_CONF."
fi

paso "Quitando la sesión asignada al usuario"
rm -f "$ACCOUNTS"

paso "Usuario \"$USUARIO\""
if id "$USUARIO" >/dev/null 2>&1; then
  read -r -p "¿Borrar también el usuario $USUARIO y su carpeta personal? Se perderán sus datos. [s/N] " r
  if [ "$r" = "s" ] || [ "$r" = "S" ]; then
    deluser --remove-home "$USUARIO"
    echo "Usuario borrado."
  else
    echo "El usuario se conserva."
  fi
else
  echo "El usuario no existe."
fi

paso "Listo"
echo "Reinicia para volver al inicio de sesión normal:  sudo reboot"
