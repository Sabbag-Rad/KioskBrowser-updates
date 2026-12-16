# KioskBrowser para Ubuntu: instalación, configuración y actualizaciones

Esta guía sirve para dejar un equipo con Ubuntu funcionando como kiosko del turnero. Al terminarla:

- el equipo enciende, entra solo y muestra el turnero a pantalla completa;
- no aparecen el teclado en pantalla de Ubuntu ni los gestos táctiles, y no hay forma de salir sin el PIN;
- si la app se cierra, vuelve a abrirse sola;
- se actualiza sola desde GitHub;
- aparece en el panel de administración remota.

Tiempo estimado: 20–30 minutos por equipo.

> **Lo más importante:** el turnero tiene que correr en la **sesión del kiosko**, la que crea `sudo kioskbrowser-setup` (sección 5). Si abres la app desde el escritorio normal de Ubuntu (el del administrador), siguen activos el teclado en pantalla, los gestos de GNOME y la barra superior, y las actualizaciones fallan por permisos. Ese modo solo sirve para la prueba rápida de la sección 4.

### Resumen para un turnero nuevo

1. Prepara Ubuntu (sección 2).
2. Instala el `.deb` (sección 3).
3. Ejecuta `sudo kioskbrowser-setup` y reinicia (sección 5).
4. En la pantalla del kiosko, escribe el **ID de kiosko** y la **sede** (sección 6).
5. Con F2 y el PIN, ajusta la orientación y el zoom, y cambia el PIN (sección 6).
6. Aprueba el equipo en el panel de administración (sección 7.1).
7. Repasa la lista de comprobación (sección 11).

---

## 1. Qué necesitas

| Necesitas | Detalle |
| --- | --- |
| Equipo | Ubuntu **Desktop** 22.04, 24.04 o posterior, con la pantalla de inicio estándar (GDM). No sirve Ubuntu Server. |
| Usuario administrador | Un usuario con `sudo`, normalmente el que se creó al instalar Ubuntu. |
| Paquete | `kioskbrowser_<versión>_amd64.deb` (PC Intel/AMD) o `kioskbrowser_<versión>_arm64.deb` (equipos ARM). |
| Memoria USB | Para llevar el `.deb`, si el equipo no lo descarga directamente. |
| Red | Internet para el turnero y para las actualizaciones. |
| Datos del turnero | El **ID de kiosko** (único por equipo, por ejemplo `sede3-entrada-01`) y la **sede** (por ejemplo `3`). La URL ya viene puesta por defecto. |
| Pantalla táctil | Conectada y funcionando antes de empezar. No hace falta teclado físico: la configuración inicial trae teclado en pantalla. Para los pasos 2–5 sí conviene conectar un teclado. |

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

   Compara el resultado con la suma publicada junto al paquete. Las de la versión 1.0.4 son:

   - amd64: `11e3889839b390dbca3a541d596bf9bd83b3c996bcfd9154bcdeaec855d21123`
   - arm64: `55d7e905d80ccd1841388ef0a83c9e2ceaccd60066ae78c5a47863df2a8b7690`

3. Instala el paquete. Escribe `./` delante del nombre del archivo; sin él, `apt` busca el paquete en internet:

   ```
   sudo apt install ./kioskbrowser_1.0.4_amd64.deb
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

1. Si pide **Configuración inicial**, escribe un ID de prueba (por ejemplo `prueba-admin`) y guarda.
2. Comprueba que el turnero carga.
3. Pulsa **F2** y escribe el PIN `1234`. Comprueba que el **Monitor** y la **Conectividad** muestran datos.
4. Para cerrar la app, en el panel pulsa **Cerrar sesión del kiosko** y escribe el PIN. Fuera de la sesión del kiosko, ese botón solo cierra la app.

Lo que configures aquí es solo del administrador: el usuario `kiosk` tiene su propia configuración (sección 6). Si usaste un ID de prueba con la administración remota, elimina ese equipo del panel al terminar.

**En esta prueba es normal que aparezcan el teclado en pantalla y los gestos de Ubuntu.** Los pone el escritorio GNOME del administrador, no la app. En la sesión del kiosko no existen (sección 5).

**Las actualizaciones fallan aquí con «EACCES: permission denied»**: solo los miembros del grupo `kioskbrowser` pueden dejar una actualización en `/var/lib/kioskbrowser/updates`, y el administrador no lo es. Es lo esperado. Si de verdad necesitas probar las actualizaciones desde el administrador, agrégalo al grupo, cierra sesión y vuelve a entrar:

```
sudo usermod -aG kioskbrowser $USER
```

En un kiosko no hace falta: `kioskbrowser-setup` ya mete al usuario `kiosk` en ese grupo.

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

Comprueba que todo quedó bien:

```
id kiosk
```

Debe existir el usuario y aparecer `kioskbrowser` entre sus grupos. Si responde «no existe ese usuario», el script no se ejecutó: repítelo. Sin este paso, el equipo no entra solo al kiosko y las actualizaciones fallan con «EACCES».

### Cómo funciona la sesión del kiosko

Estas protecciones son las mismas que tiene hoy el kiosko en uso y vienen todas del paquete y de `kioskbrowser-setup`. No hay que tocar nada más.

| Protección | Cómo se consigue |
| --- | --- |
| Sin escritorio, barra superior, menús ni otras aplicaciones | La sesión KioskBrowser es una sesión X11 sin escritorio ni gestor de ventanas: solo ejecuta la app. |
| **Sin teclado en pantalla de Ubuntu** (ni al deslizar desde abajo) | Ese teclado y sus gestos son de GNOME, y en esta sesión GNOME no se ejecuta. El único teclado en pantalla es el de la configuración inicial de la app. |
| **Sin gestos** (pellizco, deslizar desde los bordes, tres dedos, volver atrás) | No hay GNOME que los interprete, y la app bloquea el zoom por pellizco y el de Ctrl + rueda. |
| Sin atajos del navegador (recargar, zoom, imprimir, atrás, herramientas de desarrollo) ni menú contextual | Los bloquea la app. |
| Sin salir a otra consola | **Ctrl + Alt + F1…F12** y **Ctrl + Alt + Retroceso** están desactivados en la sesión del kiosko. |
| Sin ventanas nuevas | Los enlaces que abren otra ventana se cargan en la misma vista. |
| La pantalla nunca se apaga ni se bloquea | La sesión desactiva el salvapantallas y el ahorro de energía de la pantalla. |
| La app se recupera sola | Si se cierra o falla, la sesión la vuelve a abrir a los **2 segundos**. |
| Solo se sale con PIN | Para trabajar como administrador: panel → **Cerrar sesión del kiosko** (pide el PIN). |

Si el equipo se queda sin luz, al volver la corriente entra solo al kiosko. Para que también se encienda solo, activa en la BIOS/UEFI la opción «Restore on AC power loss» o «Power On after power failure».

**Si en el kiosko ves el teclado de Ubuntu, la barra superior o funcionan los gestos**, el equipo no está en la sesión del kiosko: entró con el escritorio normal. Ejecuta `sudo kioskbrowser-setup` (y, si sigue igual, `sudo kioskbrowser-setup --forzar-x11`) y reinicia.

---

## 6. Primera configuración en el kiosko

### 6.1 Configuración inicial (en la pantalla táctil)

Al primer arranque la app **no carga el turnero**: muestra la pantalla **Configuración inicial**. Trae su propio **teclado en pantalla**, así que no hace falta conectar un teclado (si hay uno, también funciona). No pide PIN porque todavía no hay nada que proteger.

1. **ID de kiosko** (obligatorio): único por equipo. Solo letras, números, punto, guion y guion bajo, máximo 40 caracteres. Usa un nombre que se entienda en el panel, por ejemplo `sede3-entrada-01`.
2. **Sede**: el código de la sede, por ejemplo `3`. Es opcional, pero el turnero la necesita para saber dónde está. Sin ella, la página dice «No es posible continuar en este kiosko».
3. Pulsa **Guardar**. Se carga el turnero.

El ID identifica el equipo en la administración remota (sección 7.1) y ya no puede quedar vacío. Si dos equipos usan el mismo ID, el segundo no se puede registrar en el panel.

### 6.2 Ajustes con el PIN

Pulsa **F2** y escribe el PIN `1234`. En **Configuración** deja todo **igual que en el kiosko de referencia**:

| Campo | Valor de referencia | Notas |
| --- | --- | --- |
| URL | `https://checkin.sabbagradiologos.com/frontdesk/check-in/welcome` | Ya viene puesta por defecto. Comprueba que incluye `/frontdesk/`. |
| Sede | La de la 6.1 | Se envía al turnero como `?sede=…`. |
| ID de kiosko | El de la 6.1 | Se envía como `kiosk_id=…`. |
| Parámetros extra | Vacío | Solo si el turnero los pide. |
| Orientación | La que deje la pantalla bien | Ver abajo. |
| Zoom | **150 %** | Igual que el kiosko actual. Solo se cambia aquí: el pellizco y Ctrl + rueda están bloqueados. |
| Tema del panel | Sistema | Solo afecta al panel, no al turnero. |

**Orientación:** la sesión del kiosko **no aplica el giro configurado en Ajustes de Ubuntu** con el administrador. Por eso, aunque en el escritorio del administrador la pantalla se vea bien, en el kiosko puede salir en su posición original. Por defecto está «Mantener la del sistema», que no gira nada. Si sale girada, prueba «Girada 90° a la izquierda», «a la derecha» o «180°» hasta que quede bien. Al guardar, la app se reinicia sola (unos 3 s) para aplicarlo, y lo recuerda en cada arranque. Después, **toca las cuatro esquinas** y comprueba que la pantalla responde donde tocas.

Después:

1. **Cambia el PIN** en Configuración y anótalo en un lugar seguro. Se guarda cifrado con hash. Si se pierde, consulta la sección 9.
2. Si lo necesitas, cambia las teclas: **F2** abre el panel y **F12** es la tecla de salida. Pulsa **Asignar** y luego la tecla.
3. Guarda. El turnero se carga con la sede y el ID como parámetros.
4. Comprueba que el **Modo mantenimiento** está **desactivado**, en la herramienta **Mantenimiento**. El inicio del panel debe decir «Kiosko listo · Sesión dedicada» y no «Mantenimiento activo · salida libre». Con el modo activo, el panel y la salida no piden PIN.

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

### 7.1 Administración remota

Desde otro dispositivo (celular o PC) se puede ver el estado de cada turnero: en línea, habilitado, y si está en el turnero o en el menú. También se le pueden mandar órdenes: abrir el menú (como F2), volver al turnero, recargar, reiniciar la app, habilitar o deshabilitar y pedir un reporte de fallas. Así no hace falta conectar un teclado al equipo. Usa Supabase: el contrato está en [`../supabase/CONTRATO.md`](../supabase/CONTRATO.md) y el panel de administración en [`../admin/README.md`](../admin/README.md).

**Para un turnero nuevo:**

1. Termina la sección 6. Con internet, en pocos segundos el equipo aparece en el panel, en **Nuevos dispositivos**, como **Pendiente**, con su ID y su sede.
2. Comprueba que el ID es el que escribiste y pulsa **Aprobar**. Si no lo reconoces, pulsa **Rechazar**.
3. La tarjeta debe mostrar **En línea**, **Habilitado** y **Turnero operativo**.
4. Prueba **Abrir menú**: el menú se abre en el equipo. Después pulsa **Volver al turnero**.

Detalles:

- Viene configurada en el paquete desde la 1.0.3 (`main/remote-config.json`, con la URL del proyecto y la clave pública anon). Si está vacía, esta función no hace nada y el turnero funciona igual.
- Mientras un equipo está **pendiente**, solo informa su estado y no recibe órdenes.
- El panel marca un equipo como desconectado si pasa más de 30 s sin noticias de él: app cerrada, equipo apagado o sin red.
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

**Quién puede actualizar:** solo los usuarios del grupo `kioskbrowser` pueden dejar el archivo en `/var/lib/kioskbrowser/updates` (permisos `root:kioskbrowser 2770`). `kioskbrowser-setup` mete ahí al usuario `kiosk`. Si la actualización falla con **«EACCES: permission denied»**, la app está corriendo con un usuario que no es del grupo: casi siempre porque se abrió desde el escritorio del administrador o porque no se ejecutó `kioskbrowser-setup`. Ver sección 9.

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
| La actualización falla con «EACCES: permission denied, access '/var/lib/kioskbrowser/updates'» | La app corre con un usuario que no es del grupo `kioskbrowser`. Comprueba con `id kiosk` que el usuario existe y está en el grupo; si no, ejecuta `sudo kioskbrowser-setup` y reinicia. Si estabas probando desde el administrador, es lo esperado (sección 4). |
| Aparece el teclado en pantalla de Ubuntu, la barra superior o funcionan los gestos (deslizar desde abajo, tres dedos) | El equipo está en el escritorio normal, no en la sesión del kiosko. Ejecuta `sudo kioskbrowser-setup` y reinicia; si sigue igual, `sudo kioskbrowser-setup --forzar-x11` y reinicia. |
| El turnero dice «No es posible continuar en este kiosko» | Falta la sede o la URL no es la correcta. Revisa en Configuración la sede y que la URL incluya `/frontdesk/` (sección 6.2). |
| El turnero se queda con «Cargando» encima de los términos o la política de privacidad | Es un error de la página del check-in, no de la app (Sabbag-Rad/turnero-app#601). Desde el panel de administración pulsa **Recargar** o **Volver al turnero**. |
| El equipo no aparece en el panel de administración | Comprueba que tiene la 1.0.3 o posterior (Actualizaciones) y que hay internet (Conectividad). En el inicio del panel local, mira la fila **Administración remota**: muestra el estado y el último error. |
| En el panel aparece «Desconectado» | La app está cerrada, el equipo está apagado o no tiene red. Si alguien usó **Cerrar sesión del kiosko**, la app no se vuelve a abrir hasta reiniciar el equipo. |
| El toque no coincide con donde se ve | Revisa la orientación (sección 6.2) y vuelve a tocar las cuatro esquinas. |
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

**Instalación**

- [ ] `dpkg --print-architecture` y el `.deb` correcto.
- [ ] `sudo apt install ./…deb` termina sin errores.
- [ ] `systemctl is-enabled kioskbrowser-update.path` responde `enabled`.
- [ ] `sudo kioskbrowser-setup` termina en «Listo».
- [ ] `id kiosk` muestra el grupo `kioskbrowser`.
- [ ] Al reiniciar entra solo al kiosko, sin escritorio.

**Configuración (igual que el kiosko de referencia)**

- [ ] ID de kiosko único y sede escritos en la configuración inicial.
- [ ] URL `https://checkin.sabbagradiologos.com/frontdesk/check-in/welcome` y el turnero carga (sin «No es posible continuar en este kiosko»).
- [ ] Zoom al 150 %.
- [ ] Orientación correcta y el toque coincide en las cuatro esquinas.
- [ ] El PIN está cambiado y anotado.
- [ ] Modo mantenimiento desactivado («Kiosko listo · Sesión dedicada»).
- [ ] Monitor y Conectividad muestran datos.

**Bloqueos**

- [ ] Deslizar desde abajo y desde los bordes **no** abre el teclado de Ubuntu ni nada más.
- [ ] El pellizco no hace zoom.
- [ ] Ctrl + Alt + F3 no cambia de pantalla (con teclado conectado).
- [ ] F5 y Ctrl + R no recargan, y el clic derecho no abre menú.
- [ ] La pantalla no se apaga después de 15 minutos sin uso.

**Administración remota y salida**

- [ ] El equipo aparece en el panel de administración, está aprobado y en «En línea · Turnero operativo».
- [ ] «Abrir menú» y «Volver al turnero» desde el panel funcionan.
- [ ] «Cerrar sesión del kiosko» (con el PIN) lleva a la pantalla de inicio de Ubuntu, y al reiniciar el equipo vuelve al kiosko.
- [ ] Exportar diagnóstico a una USB funciona.
