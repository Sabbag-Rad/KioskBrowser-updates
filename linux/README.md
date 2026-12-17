# KioskBrowser para Ubuntu

Versión para Ubuntu del navegador kiosko del turnero. Muestra una sola web a pantalla completa en una sesión dedicada, con un panel de administración protegido por PIN. Está hecha con Electron (JavaScript) y se instala con un paquete `.deb` para `amd64` y `arm64`.

## Requisitos

- Ubuntu Desktop 22.04 o superior con GDM (el inicio de sesión por defecto de Ubuntu Desktop).
- Un equipo `amd64` (PC normal) o `arm64`. Comprueba cuál es con: `dpkg --print-architecture`
- Conexión a Internet para el turnero y para las actualizaciones.

## Instalación

> Guía completa paso a paso (preparación, inicio automático, configuración, actualizaciones, problemas frecuentes y lista de comprobación): [INSTALACION.md](INSTALACION.md).

1. Copia a la PC el `.deb` que corresponde a tu arquitectura (por ejemplo por USB). Se publica en las versiones `linux-vX.Y.Z` de `Sabbag-Rad/KioskBrowser-updates`.
2. Instálalo (resuelve solo sus dependencias):

   ```
   sudo apt install ./kioskbrowser_1.0.5_<arq>.deb
   ```

3. Prepara el kiosko (una sola vez). Crea el usuario `kiosk`, activa su inicio de sesión automático y le asigna la sesión de KioskBrowser. Explica en pantalla cada cambio y guarda una copia de `/etc/gdm3/custom.conf`:

   ```
   sudo kioskbrowser-setup
   ```

   Es seguro repetirlo. Si el inicio automático no arranca en tu equipo, usa `sudo kioskbrowser-setup --forzar-x11`.
4. Reinicia: `sudo reboot`. El equipo entra solo al kiosko.

Para deshacerlo: `sudo kioskbrowser-remove` (restaura GDM; el usuario solo se borra si lo confirmas). Para desinstalar la app: `sudo apt remove kioskbrowser`.

### Cómo está aislado

- El usuario `kiosk` no tiene contraseña de acceso interactivo ni `sudo`. La sesión no tiene escritorio ni gestor de ventanas: solo se ejecuta la app y, si se cierra, se relanza a los 2 s.
- La app corre con el sandbox de Chromium, sin acceso del panel a archivos ni a la consola, sin permisos de cámara, micrófono ni ubicación, sin descargas, y nunca acepta certificados inválidos.
- En el turnero no funcionan los gestos (pellizco, deslizar para volver, arrastrar) ni los atajos del navegador (recargar, zoom, imprimir, atrás), y Ctrl + Alt + F1…F12 está desactivado en la sesión del kiosko.
- El PIN se guarda con hash (scrypt) y sal. Tras 5 fallos seguidos hay una espera que crece.

## Uso

| Tecla | Acción |
| --- | --- |
| **F2** | Abre el panel y pide el PIN (por defecto `1234`; cámbialo en Configuración). |
| **F12** | Tecla de salida: abre el inicio del panel; cada herramienta pide el PIN. |

Ambas teclas se pueden cambiar en Configuración: pulsa **Asignar** y luego la tecla (con Ctrl, Alt o Shift si quieres). Esc cancela.

El panel se abre encima del turnero; al cerrarlo, la página sigue cargada y no se recarga (salvo que hayas cambiado la URL o los parámetros). Todo el panel se maneja con teclado, ratón o pantalla táctil.

El tamaño del turnero se ajusta en Configuración → Zoom de la página (100 % por defecto; por ejemplo 150 % para verlo más grande). Se aplica al guardar.

### Primer arranque: ID de kiosko

El **ID de kiosko es obligatorio**. Si está vacío, la app no carga el turnero y muestra la pantalla de configuración inicial (ID de kiosko y sede, sin PIN) con un **teclado en pantalla**, por si el equipo no tiene teclado. Al guardar, se carga el turnero. Después el ID se cambia en Configuración (no puede quedar vacío).

### Administración remota

Un panel de administración en otro dispositivo (Supabase) muestra el estado de cada turnero y puede abrir el menú, volver al turnero, recargar, reiniciar, habilitar/deshabilitar y pedir un reporte de fallas. Contrato: [`../supabase/CONTRATO.md`](../supabase/CONTRATO.md). Panel: [`../admin/README.md`](../admin/README.md). Se activa con la URL y la clave pública en `main/remote-config.json` (vacía = desactivada). Un equipo deshabilitado muestra «Fuera de servicio» sobre el turnero. El inicio del panel local tiene la fila **Administración remota** con el estado de la conexión.

Para probar sin empaquetar contra un Supabase local: `KB_SUPABASE_URL=http://127.0.0.1:54321 KB_SUPABASE_ANON_KEY=<anon> npm start` (las variables se ignoran en la app empaquetada).

### Salir al administrador

En el panel, pulsa **Cerrar sesión del kiosko** y escribe el PIN. Se termina la sesión gráfica y aparece la pantalla de inicio de sesión de Ubuntu, donde el administrador entra con su propio usuario. (Con el modo mantenimiento activo no se pide el PIN: desactívalo al terminar.)

### Pantalla vertical

Por defecto la app no toca el giro de la pantalla («Mantener la del sistema»). En Configuración → Orientación se puede elegir sin girar, 90° a la izquierda, 90° a la derecha o 180°, siempre respecto a la posición original del panel. Se aplica con `xrandr` a la pantalla principal al iniciar y al cambiar el ajuste. La sesión del kiosko no tiene escritorio y no aplica el giro configurado en Ajustes de Ubuntu: si hace falta, se elige aquí una vez.

### Exportar un diagnóstico

Centro de errores → Exportar diagnóstico. Se guarda en la memoria USB conectada (`/media/<usuario>/…`) o, si no hay, en la carpeta de datos de la app; la pantalla muestra la ruta y se puede copiar el contenido al portapapeles. Nunca incluye PIN, contraseñas, cookies ni datos de formularios.

## Actualizaciones

La app consulta `Sabbag-Rad/KioskBrowser-updates` al abrir y muestra un punto en **Actualizaciones**. Al instalar:

1. La app descarga el `.deb` y su firma `.sig` a `/var/lib/kioskbrowser/updates/` y comprueba el SHA-256 publicado.
2. Un servicio del sistema (`kioskbrowser-update.service`, como root, activado por `kioskbrowser-update.path`) mueve los archivos a una carpeta solo de root y verifica la firma Ed25519 con la clave pública `/opt/KioskBrowser/system/update-key.pem`, que el paquete se llame `kioskbrowser`, que su arquitectura sea la del equipo y que la versión sea más nueva.
3. Si todo cuadra, instala con `apt-get` y cierra la app para que la sesión la relance. Si algo falla, no instala nada y el error aparece en el Centro de errores (categoría Actualizaciones).

El usuario `kiosk` nunca tiene `sudo`: solo puede dejar el archivo descargado.

## Compilar

Se compila en Linux (en Windows, dentro de WSL con Ubuntu). Hace falta Node.js 20 o superior.

```
cd linux
npm install
npm test          # pruebas
npm start         # ejecuta la app (usa la URL de Configuración; el panel con F2)
npm run dist      # genera linux/dist/kioskbrowser_<versión>_amd64.deb y _arm64.deb
```

El script de monitorización de la página (`kiosk_monitor.js`) se reutiliza tal cual desde `app/src/main/assets/`, por eso el repositorio completo debe estar presente al compilar.

## Publicar una versión

1. Sube `version` en `linux/package.json` y actualiza `linux/release-notes.md`.
2. `npm run dist`
3. `linux/scripts/release.sh <versión>` firma cada `.deb` con la llave privada (`$HOME/.kioskbrowser/update-signing.pem` o `KIOSK_UPDATE_KEY`; nunca se muestra ni va al repositorio), verifica la firma con `linux/system/update-key.pem` y crea la publicación `linux-v<versión>` en `Sabbag-Rad/KioskBrowser-updates` con los dos `.deb` y sus `.sig`.

Las publicaciones de Android usan la etiqueta `vX.Y`; las de Ubuntu, `linux-vX.Y.Z`. No se mezclan.

## Licencias

- **Electron**: licencia MIT.
- **Chromium** (incluido en Electron): licencia BSD y licencias de terceros; el paquete incluye `LICENSES.chromium.html` con todas.
- **electron-builder** (solo para compilar): MIT; no forma parte de la app instalada.
- No se usa software de terceros con licencias restrictivas.
