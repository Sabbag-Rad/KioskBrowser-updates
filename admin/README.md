# Panel de administración de turneros

Web estática instalable (PWA) para ver el estado de cada turnero y mandarle órdenes sin teclado: abrir el menú (como F2),
volver al turnero, recargar, reiniciar la app, habilitar/deshabilitar y pedir un reporte de fallas. También muestra los
dispositivos nuevos para aprobarlos o rechazarlos. Habla directamente con Supabase (`../supabase`); no hay servidor propio.

Archivos: `index.html`, `app.js`, `styles.css`, `config.js` (URL y clave anon, públicas), `manifest.webmanifest`, `sw.js`,
iconos PNG y `vendor/supabase.js`.

- **supabase-js incluido:** `@supabase/supabase-js` **2.120.1** (bundle UMD copiado de `dist/umd/supabase.js`, sin CDN).
  Para actualizarlo: `npm pack @supabase/supabase-js`, extraer y copiar `package/dist/umd/supabase.js` a `vendor/`.
- Los iconos se generan con `node admin/generar-iconos.mjs` (sin dependencias).

## Probarlo en local

1. Levanta Supabase y crea el admin de prueba (ver `../supabase/README.md`).
2. Sirve la carpeta con cualquier servidor estático:
   ```bash
   npx --yes http-server admin -p 5173 -c-1
   ```
3. Abre `http://127.0.0.1:5173` (usa 127.0.0.1, no `localhost`, porque la CSP de `index.html` lo permite así).
   Admin de prueba local: `admin.prueba@turneros.local` / `Prueba-Local-2026`.
4. Para ver turneros: `node supabase/tests/simular-turnero.mjs demo-01 "Sede Norte" --aprobado`.

## Publicarlo en GitHub Pages (fase posterior)

1. Cambia `config.js` a la URL y clave anon del proyecto en la nube, y ajusta `connect-src` en la CSP de `index.html`.
2. Publica la carpeta `admin/` (por ejemplo, rama `gh-pages` o Pages desde `/admin`). Debe servirse por HTTPS.
3. Si cambias archivos, sube la constante `CACHE` de `sw.js` para forzar la actualización.

## Instalarlo en el celular

Ábrelo en Chrome (Android) o Safari (iPhone) con HTTPS y elige **Añadir a pantalla de inicio** / **Instalar app**.
El service worker solo guarda los archivos propios; las respuestas de Supabase nunca se cachean.

## Seguridad

- Solo entran cuentas que estén en la tabla `admins`; las demás ven «Esta cuenta no tiene permiso» y se cierra su sesión.
- Los datos de la base se muestran con `textContent` (sin `innerHTML`) y la CSP no admite scripts ni estilos en línea.
