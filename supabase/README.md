# Supabase: administración remota de turneros

Base de datos, autenticación y tiempo real del panel de administración (`../admin`) y de los agentes de los turneros.
El contrato entre las partes está en [`CONTRATO.md`](CONTRATO.md) (no se cambia sin acordarlo con el agente de Ubuntu y Android).

- `migrations/20261216000000_turneros.sql`: tablas, RLS, triggers, RPC y publicación de tiempo real.
- `config.jsonc`: configuración local (inicio de sesión anónimo activado; correo, almacenamiento, funciones y analítica apagados).
- `tests/remoto.test.mjs`: pruebas de la base (`node:test`, sin dependencias).
- `tests/crear-admin.mjs`: crea el admin de prueba **local**.
- `tests/simular-turnero.mjs`: simula un turnero para probar el panel.

## Levantarlo en local

Requisitos: Docker Desktop y Node 20 o superior.

```bash
npx --yes supabase start        # la primera vez descarga las imágenes
npx --yes supabase db reset     # aplica la migración desde cero
npx --yes supabase status       # URL, claves y Studio
```

- API: `http://127.0.0.1:54321` · Studio: `http://127.0.0.1:54323`
- Para detenerlo: `npx --yes supabase stop`.
- La `service_role` que muestra `status` es **solo para pruebas locales** (crear el admin de prueba). Nunca se pone en el panel ni en las apps.

### Pruebas

```bash
cd supabase
npm test        # node --test tests/*.test.mjs; usa `supabase status` para obtener URL y claves
```

Crean sus propios dispositivos con un sufijo aleatorio y los borran al terminar.

### Admin de prueba y simulador

```bash
node supabase/tests/crear-admin.mjs       # admin.prueba@turneros.local / Prueba-Local-2026 (solo local)
node supabase/tests/simular-turnero.mjs <kiosk_id> [sede] [--aprobado]
```

El simulador hace signup anónimo, `device_register` y un latido cada 5 s, y responde a las órdenes
(`open_menu`/`back_to_kiosk` cambian la pantalla, `reload`/`restart` pasan por «cargando», `error_report` sube un reporte de ejemplo).
Con `--aprobado` lo aprueba directamente con la `service_role` local; sin él queda `pending` hasta que lo apruebes en el panel.
Guarda su sesión en `tests/.sim/<kiosk_id>.json` (ignorado por git) para no crear usuarios anónimos nuevos en cada arranque.

## Instalarlo en la nube (Supabase)

1. **Crear el proyecto** en supabase.com, región **São Paulo (South America)**. Guarda la contraseña de la base de datos.
2. **Autenticación** (Authentication → Sign In / Providers):
   - Activa **Allow anonymous sign-ins**.
   - **No desactives «Allow new users to sign up».** Se comprobó en local (GoTrue de Supabase CLI 3.6): con el registro apagado, el inicio de sesión anónimo también falla con `422 signup_disabled`, así que los turneros no podrían registrarse. El ajuste es global para anónimos y correo.
   - Consecuencia y mitigación: cualquiera con la clave anon podría crear usuarios de correo o anónimos, pero **no ven ni modifican nada**: todas las políticas exigen `is_admin()` y los turneros solo usan las RPC. Lo único que crece es `auth.users` y la tabla `devices` (máximo 100 `pending` por la protección de la RPC). Revisa de vez en cuando los pendientes desde el panel y activa un CAPTCHA (Authentication → Attack Protection) si ves abuso.
   - Opcional: en Rate Limits sube «anonymous users» si instalas muchos turneros detrás de la misma IP (por defecto 30 por hora y por IP).
3. **Pegar la migración** `migrations/20261216000000_turneros.sql` en el SQL Editor y ejecutarla.
4. **Crear el admin**: Authentication → Users → Add user (correo y contraseña, marcando «Auto Confirm User»). Después, en el SQL Editor:
   ```sql
   insert into admins(user_id) select id from auth.users where email = 'tu@correo.com';
   ```
5. **Copiar la URL del proyecto y la clave anon** (Project Settings → API) a `admin/config.js` y a las apps de los turneros. Actualiza también `connect-src` en la CSP de `admin/index.html` (`https://<ref>.supabase.co` y `wss://<ref>.supabase.co`).

> **Advertencia:** la clave `service_role` (y la `secret`) da acceso total y se salta RLS. **Nunca** se comparte, ni se pone en el panel, en las apps o en el repositorio.
