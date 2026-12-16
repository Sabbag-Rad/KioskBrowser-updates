# KioskBrowser

Navegador kiosko Android (WebView) para el turnero. Este repositorio tiene el código y publica los APK en Releases.

Compilar el APK firmado: `gradle assembleRelease` (deja `apk/KioskBrowser-v<versión>.apk`). La llave y sus contraseñas viven fuera del repo, en `~/.gradle/gradle.properties` (`KIOSK_RELEASE_*`); sin ellas el APK sale sin firmar.

La app consulta la última publicación (`releases/latest`) cada vez que se abre. Si hay una versión nueva, aparece un punto en **Actualizaciones** del panel de inicio. Desde ahí se ven las novedades y se instala sin salir de la app.

Cada publicación debe:
- Usar una etiqueta `vX.Y` igual a `versionName` del APK.
- Adjuntar un único archivo `.apk` firmado con la llave de publicación.
- Describir en las notas lo nuevo de la versión (la app las muestra tal cual).

**Versión para Ubuntu:** la guía está en [linux/README.md](linux/README.md). Las publicaciones de Android usan la etiqueta `vX.Y`; las de Ubuntu, `linux-vX.Y.Z` (cada una con sus `.deb` y firmas).
