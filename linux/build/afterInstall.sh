#!/bin/bash
# Script posterior a la instalación (postinst) de KioskBrowser. Debe poder repetirse sin problemas.
set -e
APP=/opt/KioskBrowser

# Grupo del canal de actualizaciones: el usuario kiosk entra aquí; nada más.
getent group kioskbrowser >/dev/null || groupadd --system kioskbrowser

# Carpeta donde la app deja el paquete descargado; la de trabajo de root no es accesible para nadie más.
install -d -o root -g kioskbrowser -m 2770 /var/lib/kioskbrowser/updates
install -d -o root -g root -m 0700 /var/lib/kioskbrowser/staging

# Sandbox de Chromium (requiere setuid root) y permisos de los scripts del sistema.
[ -f "$APP/chrome-sandbox" ] && chmod 4755 "$APP/chrome-sandbox"
chmod 0755 "$APP/system/session.sh" "$APP/system/apply-update" "$APP/system/setup-kiosk.sh" "$APP/system/remove-kiosk.sh"
chmod 0644 "$APP/system/update-key.pem"

# Comando en el PATH.
ln -sf "$APP/kioskbrowser" /usr/bin/kioskbrowser
install -d /usr/local/sbin
ln -sf "$APP/system/setup-kiosk.sh" /usr/local/sbin/kioskbrowser-setup
ln -sf "$APP/system/remove-kiosk.sh" /usr/local/sbin/kioskbrowser-remove

# Sesión de inicio de sesión "KioskBrowser" para GDM.
install -d /usr/share/xsessions
install -m 0644 "$APP/system/kioskbrowser.desktop" /usr/share/xsessions/kioskbrowser.desktop

# Actualizaciones: .path vigila la solicitud y .service la aplica como root (no se reinicia el servicio aquí).
install -m 0644 "$APP/system/kioskbrowser-update.path" /etc/systemd/system/kioskbrowser-update.path
install -m 0644 "$APP/system/kioskbrowser-update.service" /etc/systemd/system/kioskbrowser-update.service
if [ -d /run/systemd/system ]; then
  systemctl daemon-reload || true
  systemctl enable --now kioskbrowser-update.path || true
fi
exit 0
