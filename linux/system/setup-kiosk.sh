#!/bin/bash
# Prepara Ubuntu para el kiosko: crea el usuario "kiosk" con inicio de sesión automático que solo ejecuta
# KioskBrowser. Se ejecuta UNA vez, con sudo, después de instalar el paquete .deb. Se puede repetir sin problema.
#   sudo kioskbrowser-setup [--forzar-x11]
set -euo pipefail

USUARIO=kiosk
GDM_CONF=/etc/gdm3/custom.conf
GDM_COPIA=/etc/gdm3/custom.conf.kioskbrowser.bak
ACCOUNTS=/var/lib/AccountsService/users/$USUARIO
FORZAR_X11=0

paso() { printf '\n==> %s\n' "$1"; }
fallo() { printf '\nERROR: %s\n' "$1" >&2; exit 1; }

for a in "$@"; do
  case "$a" in
    --forzar-x11) FORZAR_X11=1 ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) fallo "Opción desconocida: $a" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || fallo "Ejecuta este script con sudo."
[ -x /opt/KioskBrowser/kioskbrowser ] || fallo "KioskBrowser no está instalado. Instala primero el paquete: sudo apt install ./kioskbrowser_<versión>_<arquitectura>.deb"
[ -f /usr/share/xsessions/kioskbrowser.desktop ] || fallo "Falta la sesión KioskBrowser (/usr/share/xsessions/kioskbrowser.desktop). Reinstala el paquete."

# --- Comprobaciones: Ubuntu Desktop con GDM
paso "Comprobando que es Ubuntu con escritorio y GDM"
# shellcheck disable=SC1091
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || fallo "Este script es solo para Ubuntu (se detectó: ${PRETTY_NAME:-desconocido})."
if [ ! -d /etc/gdm3 ] || ! command -v gdm3 >/dev/null 2>&1; then fallo "No se encontró GDM (gdm3). Se necesita Ubuntu Desktop; en Ubuntu Server o con otro gestor de inicio no es compatible."; fi
echo "Sistema: ${PRETTY_NAME}. GDM encontrado."

# --- Usuario
paso "Creando el usuario sin privilegios \"$USUARIO\" (sin contraseña de acceso interactivo, sin sudo)"
if id "$USUARIO" >/dev/null 2>&1; then
  echo "El usuario ya existe: se conserva."
else
  adduser --disabled-password --gecos "Kiosko KioskBrowser" "$USUARIO"
fi
if id -nG "$USUARIO" | tr ' ' '\n' | grep -qx sudo; then
  deluser "$USUARIO" sudo
  echo "Se quitó al usuario del grupo sudo."
fi
getent group kioskbrowser >/dev/null || groupadd --system kioskbrowser
usermod -aG kioskbrowser "$USUARIO"
echo "El usuario pertenece al grupo kioskbrowser (solo para dejar actualizaciones descargadas)."

# --- Inicio de sesión automático
paso "Configurando el inicio de sesión automático en $GDM_CONF"
[ -f "$GDM_CONF" ] || printf '[daemon]\n' > "$GDM_CONF"
if [ ! -f "$GDM_COPIA" ]; then
  cp -p "$GDM_CONF" "$GDM_COPIA"
  echo "Copia de seguridad guardada en $GDM_COPIA"
else
  echo "Ya existe la copia de seguridad original ($GDM_COPIA): no se sobrescribe."
fi

# Fija clave=valor dentro de [daemon], reemplazando (o comentando duplicados) y creando la sección si falta.
fijar_daemon() { # clave valor
  local clave="$1" valor="$2" tmp
  tmp="$(mktemp)"
  awk -v k="$clave" -v v="$valor" '
    BEGIN { sec = ""; hecho = 0 }
    /^\[.*\]/ {
      if (sec == "daemon" && !hecho) { print k "=" v; hecho = 1 }
      sec = substr($0, 2, length($0) - 2)
      print; next
    }
    {
      linea = $0
      if (sec == "daemon" && linea ~ "^[#;]?[ \t]*" k "[ \t]*=") {
        if (!hecho) { print k "=" v; hecho = 1 }
        next
      }
      print
    }
    END {
      if (!hecho) {
        if (sec != "daemon") print "[daemon]"
        print k "=" v
      }
    }' "$GDM_CONF" > "$tmp"
  cat "$tmp" > "$GDM_CONF"
  rm -f "$tmp"
}
fijar_daemon AutomaticLoginEnable true
fijar_daemon AutomaticLogin "$USUARIO"
echo "Inicio de sesión automático: usuario $USUARIO."

# --- Sesión del usuario
paso "Asignando la sesión KioskBrowser al usuario (AccountsService)"
install -d -m 0755 /var/lib/AccountsService/users
cat > "$ACCOUNTS" <<EOF2
[User]
Session=kioskbrowser
XSession=kioskbrowser
SystemAccount=false
EOF2
chmod 0600 "$ACCOUNTS"
echo "Al iniciar, $USUARIO abre solo KioskBrowser (sin escritorio ni otras aplicaciones)."

# --- X11
if [ "$FORZAR_X11" -eq 1 ]; then
  paso "Forzando X11 (WaylandEnable=false) por la opción --forzar-x11"
  fijar_daemon WaylandEnable false
  echo "GDM usará X11 para todos los usuarios."
else
  paso "Sesión gráfica"
  echo "La sesión KioskBrowser es de tipo X11 (/usr/share/xsessions): GDM la inicia en X11 sin cambiar Wayland para los demás usuarios."
  echo "Si en tu equipo el inicio automático no funciona, vuelve a ejecutar con: sudo kioskbrowser-setup --forzar-x11"
fi

paso "Listo"
cat <<EOF2
Reinicia el equipo para entrar directamente al kiosko:  sudo reboot

Para salir como administrador: abre el panel (F2), pulsa «Cerrar sesión del kiosko» y entra con tu usuario.
Para deshacer todo: sudo kioskbrowser-remove
EOF2
