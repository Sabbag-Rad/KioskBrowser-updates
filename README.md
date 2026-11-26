# KioskBrowser — actualizaciones

Este repositorio solo publica los APK de KioskBrowser. El código fuente está en un repositorio privado.

La app consulta la última publicación (`releases/latest`) cada vez que se abre. Si hay una versión nueva, aparece un punto en **Actualizaciones** del panel de inicio. Desde ahí se ven las novedades y se instala sin salir de la app.

Cada publicación debe:
- Usar una etiqueta `vX.Y` igual a `versionName` del APK.
- Adjuntar un único archivo `.apk` firmado con la llave de publicación.
- Describir en las notas lo nuevo de la versión (la app las muestra tal cual).
