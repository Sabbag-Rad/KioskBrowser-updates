#!/bin/bash
# Publica una versión de KioskBrowser para Ubuntu en Sabbag-Rad/KioskBrowser-updates.
# Uso:  linux/scripts/release.sh <versión>      (por ejemplo 1.0.1)
# Requiere: los dos .deb en linux/dist/, openssl y gh con sesión iniciada en la cuenta correcta.
# La llave privada se toma de KIOSK_UPDATE_KEY (por defecto $HOME/.kioskbrowser/update-signing.pem); nunca se muestra.
set -euo pipefail

REPO=Sabbag-Rad/KioskBrowser-updates
RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST="$RAIZ/dist"
CLAVE_PUBLICA="$RAIZ/system/update-key.pem"
LLAVE="${KIOSK_UPDATE_KEY:-$HOME/.kioskbrowser/update-signing.pem}"

fallo() { echo "ERROR: $1" >&2; exit 1; }

[ $# -eq 1 ] || fallo "Uso: $0 <versión>   (por ejemplo 1.0.1)"
VERSION="$1"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fallo "La versión debe tener el formato X.Y.Z"
command -v openssl >/dev/null || fallo "Falta openssl"
command -v gh >/dev/null || fallo "Falta gh (GitHub CLI)"
[ -f "$LLAVE" ] || fallo "No se encontró la llave de firma (KIOSK_UPDATE_KEY o \$HOME/.kioskbrowser/update-signing.pem)"
[ -f "$CLAVE_PUBLICA" ] || fallo "Falta la clave pública del repositorio ($CLAVE_PUBLICA)"
[ -f "$RAIZ/release-notes.md" ] || fallo "Falta linux/release-notes.md"

DEBS=()
for arq in amd64 arm64; do
  deb="$DIST/kioskbrowser_${VERSION}_${arq}.deb"
  [ -f "$deb" ] || fallo "Falta $deb (compila primero con npm run dist)"
  [ "$(dpkg-deb -f "$deb" Version)" = "$VERSION" ] || fallo "La versión interna de $deb no es $VERSION"
  DEBS+=("$deb")
done

ARCHIVOS=()
for deb in "${DEBS[@]}"; do
  sig="$deb.sig"
  openssl pkeyutl -sign -inkey "$LLAVE" -rawin -in "$deb" -out "$sig"
  # Comprueba con la clave pública del repositorio antes de publicar nada.
  openssl pkeyutl -verify -pubin -inkey "$CLAVE_PUBLICA" -rawin -in "$deb" -sigfile "$sig" >/dev/null \
    || fallo "La firma de $(basename "$deb") no coincide con linux/system/update-key.pem"
  ARCHIVOS+=("$deb" "$sig")
done
echo "Firmas creadas y verificadas."

gh release create "linux-v$VERSION" "${ARCHIVOS[@]}" \
  --repo "$REPO" --title "KioskBrowser para Ubuntu v$VERSION" \
  --notes-file "$RAIZ/release-notes.md" --latest=false
echo "Publicada linux-v$VERSION en $REPO"
