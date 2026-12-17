-- Configuración remota de turneros: el turnero informa su config y el admin le manda 'set_config'.

-- Config que informa el turnero (el admin solo la lee: no tiene update sobre esta columna).
alter table public.devices
  add column config jsonb not null default '{}' check (pg_column_size(config) <= 16384);

-- Datos de la orden (set_config). Puede llevar un PIN en claro: se borra al terminar o caducar.
alter table public.commands
  add column payload jsonb check (payload is null or pg_column_size(payload) <= 16384);

alter table public.commands drop constraint commands_type_check;
alter table public.commands add constraint commands_type_check check (type in (
  'open_menu', 'back_to_kiosk', 'reload', 'restart', 'enable', 'disable', 'error_report', 'set_config'));

-- La política commands_insert no cambia: solo se añade la columna insertable.
grant insert (payload) on public.commands to authenticated;

-- ───────────── RPC del turnero ─────────────
drop function public.device_heartbeat(text, jsonb);
create function public.device_heartbeat(p_screen text, p_info jsonb, p_config jsonb default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_dev public.devices;
  v_cmds json := '[]'::json;
begin
  if auth.uid() is null then raise exception 'NO_AUTENTICADO'; end if;
  p_info := coalesce(p_info, '{}'::jsonb);
  if jsonb_typeof(p_info) <> 'object' or pg_column_size(p_info) > 8192 then raise exception 'INFO_INVALIDO'; end if;
  if p_config is not null and (jsonb_typeof(p_config) <> 'object' or pg_column_size(p_config) > 16384) then
    raise exception 'CONFIG_INVALIDA';
  end if;
  if p_screen is null or p_screen not in ('turnero', 'menu', 'cargando', 'error', 'recuperacion',
      'deshabilitado', 'configuracion_inicial', 'desconocido') then
    raise exception 'PANTALLA_INVALIDA';
  end if;

  update devices set last_seen = now(), screen = p_screen, info = p_info, config = coalesce(p_config, config)
    where auth_uid = auth.uid() returning * into v_dev;
  if not found then raise exception 'NO_REGISTRADO'; end if;

  -- Limpieza barata (con índice) y caducidad de órdenes.
  delete from reports where created_at < now() - interval '30 days';
  delete from commands where created_at < now() - interval '30 days';
  update commands set status = 'expired', payload = null
    where device_id = v_dev.id and status = 'pending' and created_at < now() - interval '2 minutes';

  if v_dev.status = 'approved' then
    with tomadas as (
      update commands set status = 'delivered', delivered_at = now()
        where id in (
          select id from commands
          where device_id = v_dev.id and status = 'pending'
            and type in ('open_menu', 'back_to_kiosk', 'reload', 'restart', 'error_report', 'set_config')
          order by id for update skip locked)
        returning id, type, payload
    )
    select coalesce(json_agg(json_build_object('id', id, 'type', type, 'payload', payload) order by id), '[]'::json)
      into v_cmds from tomadas;
  end if;

  return json_build_object('status', v_dev.status, 'enabled', v_dev.enabled, 'commands', v_cmds);
end $$;

create or replace function public.device_command_result(p_id bigint, p_ok boolean, p_result text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update commands c
    set status = case when p_ok then 'done' else 'failed' end,
        done_at = now(),
        result = left(p_result, 500),
        payload = null
    from devices d
    where c.id = p_id and c.device_id = d.id and d.auth_uid = auth.uid() and c.status = 'delivered';
end $$;

revoke execute on function public.device_heartbeat(text, jsonb, jsonb) from public, anon;
grant execute on function public.device_heartbeat(text, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
