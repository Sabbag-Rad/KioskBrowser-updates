#!/bin/bash
# Sesión gráfica del usuario "kiosk": sin escritorio ni gestor de ventanas, solo KioskBrowser.
# Si la app se cierra o falla, se relanza a los 2 s. El código 42 (cerrar sesión del panel) termina la sesión.
APP=/opt/KioskBrowser/kioskbrowser
SALIDA_SESION=42

# La pantalla nunca se apaga ni se bloquea.
xset s off -dpms s noblank 2>/dev/null || true

# Desactiva Ctrl+Alt+F1..F12 (cambio a consola) y Ctrl+Alt+Retroceso; solo afecta a esta sesión.
setxkbmap -option srvrkeys:none 2>/dev/null || true

export ELECTRON_OZONE_PLATFORM_HINT=x11
export XDG_CURRENT_DESKTOP=KioskBrowser

# Bus de sesión propio si la sesión no trae uno.
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && command -v dbus-run-session >/dev/null 2>&1; then
  exec dbus-run-session -- "$0" "$@"
fi

while true; do
  "$APP"
  codigo=$?
  [ "$codigo" -eq "$SALIDA_SESION" ] && break
  sleep 2
done
exit 0
