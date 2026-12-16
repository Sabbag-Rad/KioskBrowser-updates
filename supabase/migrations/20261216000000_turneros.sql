-- Administración remota de turneros. Implementa supabase/CONTRATO.md.

-- ───────────── Tablas ─────────────
create table public.admins (
  user_id uuid primary key references auth.users on delete cascade
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  auth_uid uuid not null unique,
  kiosk_id text not null unique check (kiosk_id ~ '^[A-Za-z0-9._-]{1,40}$'),
  platform text not null check (platform in ('ubuntu', 'android')),
  sede text not null default '' check (char_length(sede) <= 80),
  app_version text not null default '' check (char_length(app_version) <= 40),
  status text not null default 'pending' check (status in ('pending', 'approved', 'revoked')),
  enabled boolean not null default true,
  screen text not null default 'desconocido' check (screen in (
    'desconocido', 'turnero', 'menu', 'cargando', 'error', 'recuperacion',
    'deshabilitado', 'configuracion_inicial')),
  info jsonb not null default '{}' check (pg_column_size(info) <= 8192),
  last_seen timestamptz,
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid
);
create index devices_status_idx on public.devices (status);

create table public.commands (
  id bigint generated always as identity primary key,
  device_id uuid not null references public.devices (id) on delete cascade,
  type text not null check (type in (
    'open_menu', 'back_to_kiosk', 'reload', 'restart', 'enable', 'disable', 'error_report')),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  status text not null default 'pending' check (status in (
    'pending', 'delivered', 'done', 'failed', 'expired')),
  delivered_at timestamptz,
  done_at timestamptz,
  result text check (char_length(result) <= 500)
);
create index commands_device_status_idx on public.commands (device_id, status);
create index commands_created_idx on public.commands (created_at);

create table public.reports (
  id bigint generated always as identity primary key,
  device_id uuid not null references public.devices (id) on delete cascade,
  command_id bigint references public.commands (id) on delete set null,
  created_at timestamptz not null default now(),
  content text not null check (char_length(content) <= 300000)
);
create index reports_device_idx on public.reports (device_id, created_at desc);
create index reports_created_idx on public.reports (created_at);

-- ───────────── Administradores ─────────────
create function public.is_admin() returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- ───────────── Permisos y RLS ─────────────
alter table public.admins enable row level security;
alter table public.devices enable row level security;
alter table public.commands enable row level security;
alter table public.reports enable row level security;

revoke all on public.admins, public.devices, public.commands, public.reports from public, anon, authenticated;
revoke usage on all sequences in schema public from public, anon, authenticated;

grant select, delete on public.devices to authenticated;
grant update (status, enabled, approved_at, approved_by) on public.devices to authenticated;
grant select on public.commands, public.reports to authenticated;
grant insert (device_id, type, created_by) on public.commands to authenticated;

create policy devices_select on public.devices for select to authenticated using (public.is_admin());
create policy devices_update on public.devices for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy devices_delete on public.devices for delete to authenticated using (public.is_admin());
create policy commands_select on public.commands for select to authenticated using (public.is_admin());
create policy commands_insert on public.commands for insert to authenticated
  with check (
    public.is_admin()
    and created_by = auth.uid()
    and exists (select 1 from public.devices d where d.id = device_id and d.status = 'approved')
  );
create policy reports_select on public.reports for select to authenticated using (public.is_admin());

-- ───────────── Triggers ─────────────
-- Al aprobar un dispositivo, se rellenan approved_at / approved_by.
create function public.devices_approve_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    new.approved_at := now();
    new.approved_by := auth.uid();
  end if;
  return new;
end $$;
create trigger devices_approve before update on public.devices
  for each row execute function public.devices_approve_trg();

-- enable / disable los aplica el servidor.
create function public.commands_enable_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.type in ('enable', 'disable') then
    update public.devices set enabled = (new.type = 'enable') where id = new.device_id;
    update public.commands set status = 'done', done_at = now() where id = new.id;
  end if;
  return null;
end $$;
create trigger commands_enable after insert on public.commands
  for each row execute function public.commands_enable_trg();

revoke execute on function public.devices_approve_trg(), public.commands_enable_trg() from public, anon, authenticated;

-- ───────────── RPC del turnero ─────────────
create function public.device_register(p_kiosk_id text, p_platform text, p_sede text, p_app_version text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_dev public.devices;
begin
  if v_uid is null then raise exception 'NO_AUTENTICADO'; end if;
  if p_kiosk_id is null or p_kiosk_id !~ '^[A-Za-z0-9._-]{1,40}$' then raise exception 'KIOSK_ID_INVALIDO'; end if;
  if p_platform is null or p_platform not in ('ubuntu', 'android') then raise exception 'PLATAFORMA_INVALIDA'; end if;
  p_sede := coalesce(p_sede, '');
  p_app_version := coalesce(p_app_version, '');
  if char_length(p_sede) > 80 or char_length(p_app_version) > 40 then raise exception 'DATOS_INVALIDOS'; end if;

  if exists (select 1 from devices where kiosk_id = p_kiosk_id and auth_uid <> v_uid) then
    raise exception 'KIOSK_ID_EN_USO';
  end if;

  select * into v_dev from devices where auth_uid = v_uid;
  if found then
    update devices set kiosk_id = p_kiosk_id, platform = p_platform, sede = p_sede, app_version = p_app_version
      where id = v_dev.id returning * into v_dev;
  else
    if (select count(*) from devices where status = 'pending') >= 100 then raise exception 'DEMASIADOS_PENDIENTES'; end if;
    insert into devices (auth_uid, kiosk_id, platform, sede, app_version)
      values (v_uid, p_kiosk_id, p_platform, p_sede, p_app_version) returning * into v_dev;
  end if;
  return json_build_object('device_id', v_dev.id, 'status', v_dev.status, 'enabled', v_dev.enabled);
exception when unique_violation then
  raise exception 'KIOSK_ID_EN_USO';
end $$;

create function public.device_heartbeat(p_screen text, p_info jsonb)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_dev public.devices;
  v_cmds json := '[]'::json;
begin
  if auth.uid() is null then raise exception 'NO_AUTENTICADO'; end if;
  p_info := coalesce(p_info, '{}'::jsonb);
  if jsonb_typeof(p_info) <> 'object' or pg_column_size(p_info) > 8192 then raise exception 'INFO_INVALIDO'; end if;
  if p_screen is null or p_screen not in ('turnero', 'menu', 'cargando', 'error', 'recuperacion',
      'deshabilitado', 'configuracion_inicial', 'desconocido') then
    raise exception 'PANTALLA_INVALIDA';
  end if;

  update devices set last_seen = now(), screen = p_screen, info = p_info
    where auth_uid = auth.uid() returning * into v_dev;
  if not found then raise exception 'NO_REGISTRADO'; end if;

  -- Limpieza barata (con índice) y caducidad de órdenes.
  delete from reports where created_at < now() - interval '30 days';
  delete from commands where created_at < now() - interval '30 days';
  update commands set status = 'expired'
    where device_id = v_dev.id and status = 'pending' and created_at < now() - interval '2 minutes';

  if v_dev.status = 'approved' then
    with tomadas as (
      update commands set status = 'delivered', delivered_at = now()
        where id in (
          select id from commands
          where device_id = v_dev.id and status = 'pending'
            and type in ('open_menu', 'back_to_kiosk', 'reload', 'restart', 'error_report')
          order by id for update skip locked)
        returning id, type
    )
    select coalesce(json_agg(json_build_object('id', id, 'type', type) order by id), '[]'::json)
      into v_cmds from tomadas;
  end if;

  return json_build_object('status', v_dev.status, 'enabled', v_dev.enabled, 'commands', v_cmds);
end $$;

create function public.device_command_result(p_id bigint, p_ok boolean, p_result text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update commands c
    set status = case when p_ok then 'done' else 'failed' end,
        done_at = now(),
        result = left(p_result, 500)
    from devices d
    where c.id = p_id and c.device_id = d.id and d.auth_uid = auth.uid() and c.status = 'delivered';
end $$;

create function public.device_upload_report(p_command_id bigint, p_content text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_dev uuid;
begin
  if p_content is null or char_length(p_content) > 300000 then raise exception 'CONTENIDO_INVALIDO'; end if;
  select d.id into v_dev
    from commands c join devices d on d.id = c.device_id
    where c.id = p_command_id and d.auth_uid = auth.uid() and c.type = 'error_report';
  if v_dev is null then raise exception 'ORDEN_INVALIDA'; end if;
  insert into reports (device_id, command_id, content) values (v_dev, p_command_id, p_content);
end $$;

revoke execute on function
  public.is_admin(),
  public.device_register(text, text, text, text),
  public.device_heartbeat(text, jsonb),
  public.device_command_result(bigint, boolean, text),
  public.device_upload_report(bigint, text)
  from public, anon;
grant execute on function
  public.is_admin(),
  public.device_register(text, text, text, text),
  public.device_heartbeat(text, jsonb),
  public.device_command_result(bigint, boolean, text),
  public.device_upload_report(bigint, text)
  to authenticated;

-- ───────────── Tiempo real ─────────────
alter publication supabase_realtime add table public.devices, public.commands, public.reports;
