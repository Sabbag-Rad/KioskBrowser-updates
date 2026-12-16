#!/bin/bash
# Script posterior a la desinstalación (postrm). Nunca falla: limpia lo que instaló afterInstall.sh.
# $1 = remove | purge | upgrade ... En una actualización no se toca nada.
case "${1:-}" in
  upgrade|failed-upgrade|abort-upgrade|abort-install|disappear) exit 0 ;;
esac

if [ -d /run/systemd/system ]; then
  systemctl disable --now kioskbrowser-update.path >/dev/null 2>&1 || true
fi
rm -f /etc/systemd/system/kioskbrowser-update.path /etc/systemd/system/kioskbrowser-update.service
rm -f /etc/systemd/system/multi-user.target.wants/kioskbrowser-update.path
rm -f /usr/share/xsessions/kioskbrowser.desktop /usr/bin/kioskbrowser /usr/local/sbin/kioskbrowser-setup /usr/local/sbin/kioskbrowser-remove
if [ -d /run/systemd/system ]; then
  systemctl daemon-reload >/dev/null 2>&1 || true
fi

if [ "${1:-}" = "purge" ]; then
  rm -rf /var/lib/kioskbrowser
  if getent group kioskbrowser >/dev/null 2>&1; then groupdel kioskbrowser >/dev/null 2>&1 || true; fi
fi
exit 0
