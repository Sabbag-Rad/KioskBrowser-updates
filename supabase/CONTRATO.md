# Contrato: administración remota de turneros (Supabase)

Lo comparten (A) `supabase/` + `admin/` y (B) los agentes de Ubuntu (`linux/`) y, más adelante, Android.

## Autenticación
- **Administradores**: usuarios de Supabase Auth con email y contraseña, que se crean a mano (no hay registro público). Son admin si existe una fila en `public.admins(user_id uuid primary key references auth.users on delete cascade)`. La función `public.is_admin()` (`security definer`, `stable`) devuelve `exists(select 1 from admins where user_id = auth.uid())`.
- **Turneros**: inicio de sesión **anónimo** de Supabase Auth.
  - `POST {URL}/auth/v1/signup` con `{}` y la cabecera `apikey: <anon>` devuelve `access_token` y `refresh_token`.
  - El turnero guarda solo el `refresh_token`, en un archivo con permisos 0600.
  - Para renovar: `POST {URL}/auth/v1/token?grant_type=refresh_token` con `{"refresh_token": "…"}`. El `refresh_token` cambia en cada renovación: hay que guardar el nuevo.
  - Hay que activar el inicio de sesión anónimo: en local, `[auth] enable_anonymous_sign_ins = true` en `supabase/config.toml`; en la nube, desde el panel de Supabase.
- Los turneros **nunca** acceden directamente a las tablas, solo a través de las RPC de abajo (`security definer`, con `auth.uid()` y validación de todo). Las tablas tienen RLS activado: los admins pueden `select` en todo, `update` en `devices` (solo las columnas `status`, `enabled`, `approved_*`), `delete` en `devices` e `insert` en `commands`. Los anónimos no tienen ningún acceso directo.

## Tablas (`public`)
```
devices(
  id uuid pk default gen_random_uuid(),
  auth_uid uuid not null unique,                 -- usuario anónimo del turnero
  kiosk_id text not null unique,                 -- ^[A-Za-z0-9._-]{1,40}$
  platform text not null check (platform in ('ubuntu','android')),
  sede text not null default '' (máx 80),
  app_version text not null default '' (máx 40),
  status text not null default 'pending' check (status in ('pending','approved','revoked')),
  enabled boolean not null default true,
  screen text not null default 'desconocido',    -- ver «Pantalla» abajo
  info jsonb not null default '{}',              -- estado libre (máx ~8 KB), ver «Estado»
  config jsonb not null default '{}',            -- config que informa el turnero (máx 16 KB), ver «Configuración remota»; el admin solo la lee
  last_seen timestamptz,
  created_at timestamptz not null default now(),
  approved_at timestamptz, approved_by uuid
)
commands(
  id bigint generated always as identity pk,
  device_id uuid not null references devices(id) on delete cascade,
  type text not null check (type in ('open_menu','back_to_kiosk','reload','restart','enable','disable','error_report','set_config')),
  payload jsonb (máx 16 KB, null si no aplica),  -- datos de la orden; se pone a null al terminar o caducar
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','delivered','done','failed','expired')),
  delivered_at timestamptz, done_at timestamptz,
  result text (máx 500)
)
reports(
  id bigint generated always as identity pk,
  device_id uuid not null references devices(id) on delete cascade,
  command_id bigint references commands(id) on delete set null,
  created_at timestamptz not null default now(),
  content text not null (máx 300000)
)
```
- `enable`/`disable` los aplica el **servidor**: un trigger `after insert` en `commands` cambia `devices.enabled` y marca la orden como `done`. El turnero se entera en el siguiente latido, por el campo `enabled`.
- Publicación de tiempo real (`supabase_realtime`) para `devices`, `commands` y `reports`; el panel la usa para ver todo en vivo.

## RPC para el turnero (`POST {URL}/rest/v1/rpc/<nombre>`, cabeceras `apikey: <anon>` y `Authorization: Bearer <access_token>`)
1. `device_register(p_kiosk_id text, p_platform text, p_sede text, p_app_version text) returns json`
   - Valida los formatos. Si ya existe una fila con `auth_uid = auth.uid()`, actualiza `kiosk_id`, `sede`, `app_version` y `platform`.
   - Si no existe, la crea con `status = 'pending'`.
   - Si el `kiosk_id` pertenece a **otro** `auth_uid`: `raise exception 'KIOSK_ID_EN_USO'`.
   - Antiabuso: si ya hay 100 o más filas `pending`, `raise exception 'DEMASIADOS_PENDIENTES'`.
   - Devuelve `{"device_id", "status", "enabled"}`.
2. `device_heartbeat(p_screen text, p_info jsonb, p_config jsonb default null) returns json`
   - Fila de `auth.uid()`; si no existe, `raise exception 'NO_REGISTRADO'`.
   - Actualiza `last_seen = now()`, `screen` y `info`; si `p_config` no es nulo, también `config` (si es nulo se conserva; los turneros 1.0.4 llaman sin él).
   - Marca como `expired` las órdenes `pending` de más de 2 minutos.
   - **Solo si `status = 'approved'`**: toma las órdenes `pending` de tipo `open_menu`, `back_to_kiosk`, `reload`, `restart`, `error_report` y `set_config`, las marca `delivered` (`delivered_at = now()`) y las devuelve.
   - Devuelve `{"status", "enabled", "commands": [{"id", "type", "payload"}]}`.
3. `device_command_result(p_id bigint, p_ok boolean, p_result text) returns void`
   - Solo para órdenes de su propio dispositivo en estado `delivered`. Pasan a `done` o `failed`, con `done_at` y `result` recortado a 500 caracteres, y se pone `payload = null` (puede llevar un PIN). Al caducar una orden (`expired`) el `payload` también se borra.
4. `device_upload_report(p_command_id bigint, p_content text) returns void`
   - La orden debe ser de su dispositivo y de tipo `error_report`. Inserta en `reports`, con `content` de 300000 caracteres como máximo.

## Pantalla (`screen`)
`turnero` (página cargada, sin panel) · `menu` (panel abierto) · `cargando` · `error` (la página no cargó o no hay red) · `recuperacion` (el motor de la página falló) · `deshabilitado` · `configuracion_inicial`.

## Estado (`info`, jsonb)
`{"browserState", "connectivity", "url_host", "uptime_s", "version", "os", "model", "ip_local", "last_error": {"at", "category", "message"} | null, "errors_24h": n}`. No incluye parámetros de la URL, PIN, cookies ni datos de pacientes.

## En línea
Desde el panel: `last_seen` de hace menos de 30 s = «En línea». El turnero envía un latido cada 5 s; si falla, reintenta cada 15 s, sin límite y sin afectar nunca al turnero.

## Configuración pública
URL del proyecto y clave anon. No son secretos; RLS y las RPC protegen los datos. **Nunca** se usa la `service_role` en las apps ni en el panel.

## Reglas para el turnero
- Si Supabase no está configurado, no responde o rechaza la petición, el turnero sigue funcionando exactamente igual. La parte remota nunca bloquea ni recarga la página por sí sola.
- `pending` y `revoked` no bloquean el turnero: solo impiden recibir órdenes. `revoked` deja de enviar latidos hasta que se reinicie la app.
- `enabled = false` muestra la pantalla «Fuera de servicio» encima del turnero, que sigue cargado detrás. El último valor se guarda localmente para que se mantenga aunque no haya red. F2 sigue funcionando.

## Configuración remota
- El turnero informa su configuración en cada latido (`p_config`): `{targetUrl, sede, deviceId, customParams, settingsKey, exitKey, showProgress, orientation, theme, zoom, qaMode, pinIsDefault}`. **Nunca** incluye el PIN. El panel la lee de `devices.config`.
- Orden `set_config`: el admin la inserta con `payload` = **solo los campos que cambian** (los de arriba salvo `pinIsDefault`, más `pin` opcional; `pin` vacío o ausente = no cambiar). El turnero completa el resto con lo actual, valida con las mismas reglas de la pantalla Ajustes y responde con `device_command_result`: `done` («configuración aplicada») o `failed` (mensajes de validación). `qaMode` = modo mantenimiento (el menú se abre sin PIN). Cambiar la orientación reinicia la app; cambiar `deviceId` cambia cómo aparece en el panel.
- El `payload` no se registra en logs y se borra del servidor al terminar la orden.
