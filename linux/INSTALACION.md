# KioskBrowser para Ubuntu: instalación, configuración y actualizaciones

Esta guía sirve para dejar un equipo con Ubuntu funcionando como kiosko del turnero. Al terminarla, el equipo enciende, entra solo y muestra el turnero a pantalla completa. Si la app se cierra, vuelve a abrirse sola, y se actualiza sola desde GitHub.

Tiempo estimado: 20–30 minutos por equipo.

---

## 1. Qué necesitas

| Necesitas | Detalle |
| --- | --- |
| Equipo | Ubuntu **Desktop** 22.04, 24.04 o posterior, con la pantalla de inicio estándar (GDM). No sirve Ubuntu Server. |
| Usuario administrador | Un usuario con `sudo`, normalmente el que se creó al instalar Ubuntu. |
| Paquete | `kioskbrowser_<versión>_amd64.deb` (PC Intel/AMD) o `kioskbrowser_<versión>_arm64.deb` (equipos ARM). |
| Memoria USB | Para llevar el `.deb`, si el equipo no lo descarga directamente. |
| Red | Internet para el turnero y para las actualizaciones. |
| Datos del turnero | La URL, el nombre de la sede y el ID del equipo. |

Los `.deb` están en las publicaciones `linux-v…` de <https://github.com/Sabbag-Rad/KioskBrowser-updates/releases>. Las publicaciones `v1.x` son las de Android.

---

## 2. Preparar Ubuntu (antes de instalar)

Inicia sesión con el usuario administrador y abre una Terminal con **Ctrl + Alt + T**.

1. **Actualiza el sistema:**

   ```
   sudo apt update && sudo apt full-upgrade -y
   ```

2. **Averigua qué paquete necesitas:**

   ```
   dpkg --print-architecture
   ```

   Si responde `amd64`, usa el `.deb` que termina en `_amd64.deb`. Si responde `arm64`, usa el `_arm64.deb`.

3. **Comprueba que el equipo es Ubuntu Desktop con GDM:**

   ```
   grep PRETTY_NAME /etc/os-release
   systemctl status gdm3 --no-pager | head -3
   ```

   Debe aparecer `Ubuntu …` y `active (running)`.

4. **Pon la fecha y hora correctas.** Si el reloj está mal, las páginas https fallan porque los certificados no se pueden validar:

   ```
   timedatectl
   ```

   Debe aparecer `System clock synchronized: yes`. Si aparece `no`, ejecuta `sudo timedatectl set-ntp true`.

5. **Ajusta la energía (recomendado).** En Configuración → Energía, pon «Suspensión automática» en **Desactivada**. La sesión del kiosko evita que la pantalla se apague, pero así el equipo tampoco se suspende antes de entrar al kiosko.

---

## 3. Instalar el paquete

1. Copia el `.deb` a la carpeta **Descargas** del administrador, por ejemplo desde la USB.

2. *(Recomendado)* Comprueba que el archivo no se dañó al copiarlo:

   ```
   cd ~/Descargas
   sha256sum kioskbrowser_*.deb
   ```

   Compara el resultado con la suma publicada junto al paquete. Las de la versión 1.0.2 son:

   - amd64: `6d60ca8c9e80e494cfd3264092b24c415bb20bb8c115c1db7ee4b0169d8da157`
   - arm64: `a4d5e34dc2a2e2488cdc3acc8b8cca17e015d70ea74e20370797bfda4fbd3052`

3. Instala el paquete. Escribe `./` delante del nombre del archivo; sin él, `apt` busca el paquete en internet:

   ```
   sudo apt install ./kioskbrowser_1.0.2_amd64.deb
   ```

   `apt` instala solo las bibliotecas que faltan. El paquete deja:

   - la app en `/opt/KioskBrowser/`;
   - el comando `kioskbrowser`;
   - la sesión «KioskBrowser» en la pantalla de inicio;
   - el servicio de actualizaciones `kioskbrowser-update.path`;
   - los comandos `kioskbrowser-setup` y `kioskbrowser-remove`.

4. Comprueba la instalación:

   ```
   dpkg -s kioskbrowser | grep -E 'Status|Version'
   systemctl is-enabled kioskbrowser-update.path
   ```

   Debe aparecer `install ok installed`, la versión instalada y `enabled`.

---

## 4. Prueba rápida antes de convertirlo en kiosko (opcional)

Esta prueba no toca la configuración del sistema. Desde la sesión del administrador, ejecuta:

```
kioskbrowser
```

La app se abre a pantalla completa:

1. Pulsa **F2** y escribe el PIN `1234`. Se abre el panel.
2. Entra en **Configuración** y escribe la URL del turnero. Guarda. Esta configuración es solo del administrador; el usuario del kiosko se configura en el paso 6.
3. Comprueba que el turnero carga y que el **Monitor** y la **Conectividad** muestran datos.
4. Para cerrar la app, en el panel pulsa **Cerrar sesión del kiosko** y escribe el PIN. Fuera de la sesión del kiosko, ese botón solo cierra la app.

Las actualizaciones no se pueden probar desde el administrador porque no pertenece al grupo `kioskbrowser`. Es normal.

---

## 5. Convertir el equipo en kiosko (inicio automático)

Ejecuta una sola vez:

```
sudo kioskbrowser-setup
```

El script explica cada paso en pantalla:

1. Comprueba que el equipo es Ubuntu con GDM.
2. Crea el usuario **`kiosk`**: sin contraseña para iniciar sesión, sin `sudo` y miembro solo del grupo `kioskbrowser`, que le permite dejar actualizaciones descargadas.
3. Activa el **inicio de sesión automático** de `kiosk` en `/etc/gdm3/custom.conf` y guarda antes una copia en `/etc/gdm3/custom.conf.kioskbrowser.bak`.
4. Asigna a `kiosk` la sesión **KioskBrowser**. Es una sesión X11 sin escritorio ni gestor de ventanas, que solo ejecuta la app.

Puedes repetir el script sin problema. Después reinicia:

```
sudo reboot
```

El equipo debe entrar solo y mostrar la app a pantalla completa.

**Si después de reiniciar aparece la pantalla de inicio de sesión en lugar del kiosko:** algunos equipos con GDM y Wayland no arrancan la sesión X11 automática. Entra con el administrador y ejecuta:

```
sudo kioskbrowser-setup --forzar-x11
sudo reboot
```

Esta opción desactiva Wayland en todo el equipo, también para el administrador. En un kiosko no causa problemas.

### Cómo funciona la sesión del kiosko

- No hay escritorio, barra de tareas ni menús: solo la app.
- La pantalla nunca se apaga ni se bloquea.
- No hay teclado en pantalla: la sesión no tiene escritorio, así que no aparece el de Ubuntu.
- No funcionan los gestos (pellizco, deslizar para volver, arrastrar) ni los atajos del navegador (recargar, zoom, imprimir, atrás).
- **Ctrl + Alt + F1…F12 está desactivado en la sesión del kiosko**: no se puede cambiar a otra consola. Para trabajar como administrador, usa **Cerrar sesión del kiosko** en el panel (pide el PIN).
- Si la app se cierra o falla, se vuelve a abrir a los **2 segundos**.
- Si el equipo se queda sin luz, al volver la corriente entra solo al kiosko. Para que también se encienda solo, activa en la BIOS/UEFI la opción «Restore on AC power loss» o «Power On after power failure».

---

## 6. Primera configuración en el kiosko

Al primer arranque la app **no carga el turnero**: muestra la pantalla **Configuración inicial**, que pide el **ID de kiosko** (obligatorio: letras, números, punto, guion o guion bajo, máximo 40) y, si quieres, la **Sede**. No pide PIN porque todavía no hay nada que proteger. La pantalla trae un **teclado en pantalla** (no hace falta conectar un teclado; también funciona uno físico). Al pulsar **Guardar** se valida, se guarda y se carga el turnero. Este ID es el que identifica el equipo en la administración remota (sección 7.1), y no puede quedar vacío después.

Después, la app abre una página de ejemplo porque todavía no tiene la URL del turnero.

1. Pulsa **F2** y escribe el PIN `1234`.
2. Entra en **Configuración** y completa:

   | Campo | Qué poner |
   | --- | --- |
   | URL | `https://turnero.sabbagradiologos.com/frontdesk/check-in/welcome` |
   | Sede | El nombre o código de la sede. |
   | ID de kiosko (obligatorio) | Ya lo escribiste en la pantalla inicial; aquí se puede cambiar (único por equipo). |
   | Parámetros extra | Solo si el turnero los pide. |
   | Orientación | Por defecto «Mantener la del sistema» (no gira nada). La sesión del kiosko no tiene escritorio, así que **no aplica el giro que se configuró en Ajustes de Ubuntu con el administrador**: si en el kiosko la pantalla sale en su posición original, elige aquí «Girada 90° a la izquierda/derecha» o «180°» hasta que quede bien. Se recuerda y se aplica en cada arranque. |
   | Zoom | 100 % por defecto; 150 % para verlo más grande. |
   | Tema del panel | Sistema, claro u oscuro. |

3. **Cambia el PIN** en Configuración y anótalo en un lugar seguro. Se guarda cifrado con hash. Si se pierde, consulta la sección 9.
4. Si lo necesitas, cambia las teclas: **F2** abre el panel y **F12** es la tecla de salida. Pulsa **Asignar** y luego la tecla.
5. Guarda. El turnero se carga con la sede y el ID como parámetros.

La configuración se guarda en `/home/kiosk/.config/KioskBrowser/config.json` con permisos `0600`, legible solo por el usuario `kiosk`.

---

## 7. Uso diario y mantenimiento

| Acción | Cómo |
| --- | --- |
| Abrir el panel | **F2** y luego el PIN. |
| Volver al inicio del panel | **F12**. Cada herramienta pide el PIN. |
| Ver el estado de la página | Panel → **Monitor**. |
| Comprobar la red y el servidor | Panel → **Conectividad**. |
| Ver errores | Panel → **Centro de errores**. |
| Exportar un diagnóstico | Centro de errores → **Exportar diagnóstico**. Se guarda en la USB conectada o, si no hay, en `~/.config/KioskBrowser/exports/`. Nunca incluye el PIN, contraseñas ni cookies. |
| Trabajar como administrador | Panel → **Cerrar sesión del kiosko** y el PIN. Aparece la pantalla de inicio de Ubuntu; entra con el administrador. Al reiniciar, el equipo vuelve al kiosko. |

El **modo mantenimiento** deja usar el panel sin PIN. Desactívalo siempre al terminar.

---

### 7.1 Administración remota (opcional)

Desde otro dispositivo se puede ver el estado de cada turnero (en línea, habilitado, si está en el turnero o en el menú) y mandarle órdenes: abrir el menú (como F12), volver al turnero, recargar, reiniciar, habilitar o deshabilitar y pedir un reporte de fallas. Así no hace falta conectar un teclado al equipo. Usa Supabase: el contrato está en [`../supabase/CONTRATO.md`](../supabase/CONTRATO.md) y el panel de administración en [`../admin/README.md`](../admin/README.md).

- Se configura en el paquete (`main/remote-config.json`, con la URL del proyecto y la clave pública anon). Si está vacía, esta función no hace nada y el turnero funciona igual.
- Un equipo nuevo aparece en el panel como **pendiente**: hasta que un administrador lo apruebe solo informa su estado y no recibe órdenes.
- **Deshabilitar** muestra encima del turnero la pantalla «Fuera de servicio» (el turnero sigue cargado detrás y no se recarga). Se mantiene aunque no haya red y F2/F12 siguen funcionando.
- Las órdenes no piden PIN (ya vienen autenticadas por el administrador), pero el menú que abre «abrir menú» sigue pidiendo el PIN para cada herramienta.
- En el inicio del panel local, la fila **Administración remota** muestra el estado: no configurada, conectando, pendiente de aprobación, conectada, revocada o sin conexión (más el último error). Los fallos se anotan en el Centro de errores (categoría «Administración remota»).
- Si el aviso dice que el ID ya está registrado por otro equipo, elimina ese equipo desde el panel de administración o usa otro ID.

---

## 8. Actualizaciones

### Cómo se actualiza el equipo

1. Al abrir, la app consulta las publicaciones `linux-v…` de `Sabbag-Rad/KioskBrowser-updates`. Repite la consulta cada 6 horas y, si no hay red, a los 2 minutos. Si hay una versión nueva, aparece **un punto** en **Actualizaciones**. La app no muestra ventanas emergentes.
2. En **Actualizaciones**, el panel muestra la versión nueva y sus notas. Pulsa **Descargar e instalar**.
3. La app descarga el `.deb` y su firma `.sig` a `/var/lib/kioskbrowser/updates/` y comprueba el SHA-256.
4. El servicio del sistema `kioskbrowser-update.service` toma los archivos. Corre como root y nadie más puede modificarlos. Antes de instalar comprueba:
   - que la **firma Ed25519** coincide con la llave pública de `/opt/KioskBrowser/system/update-key.pem`;
   - que el paquete se llama `kioskbrowser`;
   - que la arquitectura es la del equipo;
   - que la versión es **más nueva** que la instalada.
5. Si todo es correcto, instala con `apt-get` y cierra la app, y la sesión la vuelve a abrir con la versión nueva. Si algo falla, no instala nada y el motivo aparece en el **Centro de errores**, en la categoría Actualizaciones.

El usuario `kiosk` nunca puede instalar nada por su cuenta: solo puede dejar el archivo descargado. Un paquete sin la firma correcta se rechaza siempre.

### Actualizar a mano (sin internet o por USB)

Entra con el administrador (sección 7) e instala el `.deb` nuevo igual que en el paso 3:

```
sudo apt install ./kioskbrowser_<versión>_amd64.deb
sudo reboot
```

La configuración y el PIN se conservan.

### Revisar el historial de actualizaciones

```
cat /var/lib/kioskbrowser/updates/status.json
journalctl -u kioskbrowser-update.service --no-pager | tail -30
```

### Publicar una versión nueva (para quien mantiene la app)

En el PC de compilación, dentro de WSL Ubuntu:

1. Sube `version` en `linux/package.json`, por ejemplo `1.0.1`, y escribe los cambios en `linux/release-notes.md`.
2. Genera los paquetes:

   ```
   cd linux && npm test && npm run dist
   ```

3. Firma y publica:

   ```
   linux/scripts/release.sh 1.0.1
   ```

   El script:
   - firma cada `.deb` con la llave privada `~/.kioskbrowser/update-signing.pem`;
   - verifica la firma;
   - crea la publicación `linux-v1.0.1` con los dos `.deb` y sus `.sig`.

   La publicación se marca como **no "latest"** para no tapar la de Android.

**La llave privada `update-signing.pem` es imprescindible.** Sin ella, los equipos no aceptan ninguna actualización automática y habría que reinstalarlos a mano. Guárdala respaldada junto con la `.jks` de Android y nunca la subas al repositorio.

---

## 9. Problemas frecuentes

| Problema | Solución |
| --- | --- |
| Pide usuario y contraseña al arrancar | Ejecuta `sudo kioskbrowser-setup --forzar-x11` y reinicia. |
| Pantalla negra con cursor | La app se está relanzando. Espera 10 s. Si sigue igual, sal con el panel (**Cerrar sesión del kiosko** y el PIN), entra con el administrador y revisa `journalctl -b _UID=$(id -u kiosk) --no-pager \| tail -50`. |
| «Error de certificado» o «SSL» en el Centro de errores | Revisa la fecha y hora (`timedatectl`). La app nunca acepta certificados inválidos, a propósito. |
| La pantalla sale girada o en su posición original | En Configuración → Orientación prueba «Girada 90° a la izquierda», «a la derecha» o «180°». «Mantener la del sistema» no toca el giro. |
| La actualización no se instala | Revisa el motivo en el Centro de errores. Comprueba que el servicio está activo con `systemctl status kioskbrowser-update.path`. |
| Se perdió el PIN | Reinicia el equipo; en el menú GRUB (mantén Shift o Esc al encender) elige «Opciones avanzadas → modo de recuperación → root». Ejecuta `mount -o remount,rw /` y `rm /home/kiosk/.config/KioskBrowser/config.json`, y después `reboot`. También sirve entrar por SSH, si el equipo lo tiene (`sudo rm …`). Al reiniciar, el PIN vuelve a `1234`, pero también se borran la URL, la sede y el ID. Configúralo de nuevo (sección 6). |

---

## 10. Quitar el kiosko o desinstalar

- **Volver a un Ubuntu normal**, sin inicio automático:

  ```
  sudo kioskbrowser-remove
  ```

  Restaura `/etc/gdm3/custom.conf` a partir de la copia. Pregunta antes de borrar el usuario `kiosk`.

- **Desinstalar la app:**

  ```
  sudo apt remove kioskbrowser
  ```

---

## 11. Lista de comprobación del equipo

Marca cada punto en la primera instalación:

- [ ] `dpkg --print-architecture` y el `.deb` correcto.
- [ ] `sudo apt install ./…deb` termina sin errores.
- [ ] `systemctl is-enabled kioskbrowser-update.path` responde `enabled`.
- [ ] `sudo kioskbrowser-setup` termina en «Listo».
- [ ] Al reiniciar entra solo al kiosko, sin escritorio.
- [ ] F2 + PIN abre el panel; la URL, la sede y el ID están configurados y el turnero carga.
- [ ] El PIN está cambiado y anotado.
- [ ] Monitor y Conectividad muestran datos.
- [ ] La orientación es correcta.
- [ ] «Cerrar sesión del kiosko» (con el PIN) lleva a la pantalla de inicio de sesión de Ubuntu.
- [ ] «Cerrar sesión del kiosko» lleva a la pantalla de inicio de Ubuntu, y al reiniciar el equipo vuelve al kiosko.
- [ ] Exportar diagnóstico a una USB funciona.
- [ ] La pantalla no se apaga después de 15 minutos sin uso.
