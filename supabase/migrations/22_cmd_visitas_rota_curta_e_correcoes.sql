-- 22: PENDENTE DE APLICAR (o Supabase pediu confirmação do Antony por causa do "drop").
-- 1) o servidor (service_role) volta a enxergar as posições do módulo de técnicos
create or replace function public.cmd_tec_locais_geo()
returns table (codparc integer, lat numeric, lng numeric, endereco text)
language sql stable security definer set search_path = public as $$
  select distinct on (t.codparc) t.codparc, t.lat, t.lng,
    concat_ws(', ', nullif(trim(concat_ws(' ', t.logradouro, t.numero)), ''), t.bairro, (t.cidade || coalesce(' - ' || t.uf, '')))
  from public.tec_locais t
  where t.lat is not null and t.ativo
    and (coalesce(auth.role(), 'service_role') = 'service_role' or public.cmd_tem_acesso() or public.cmd_tecnico_atual() is not null)
    and t.codparc in (select c.codparc from public.cmd_clientes c where c.codparc is not null)
  order by t.codparc, (t.tipo = 'principal') desc
$$;

-- 2) rota: guarda cada trecho (ida, entre clientes, volta). trechos nulo = a tela recalcula
alter table public.cmd_rotas add column if not exists trechos jsonb;
drop function if exists public.cmd_rota_salvar(integer, date, bigint[], integer, integer, text);
create or replace function public.cmd_rota_salvar(p_tecnico integer, p_data date, p_ordem bigint[], p_distancia integer, p_duracao integer, p_polyline text, p_trechos jsonb default null)
returns void language plpgsql security definer set search_path = public as $$
declare i int;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  insert into public.cmd_rotas (tecnico_id, data, ordem, distancia_m, duracao_s, polyline, trechos, calculado_por, calculado_em)
  values (p_tecnico, p_data, p_ordem, p_distancia, p_duracao, p_polyline, p_trechos, public.cmd_nomusu(), now())
  on conflict (tecnico_id, data) do update set ordem = excluded.ordem, distancia_m = excluded.distancia_m, duracao_s = excluded.duracao_s,
     polyline = excluded.polyline, trechos = excluded.trechos, calculado_por = excluded.calculado_por, calculado_em = now();
  for i in 1 .. coalesce(array_length(p_ordem, 1), 0) loop
    update public.cmd_visitas set ordem = i where id = p_ordem[i] and tecnico_id = p_tecnico and data = p_data;
  end loop;
end $$;
revoke all on function public.cmd_rota_salvar(integer, date, bigint[], integer, integer, text, jsonb) from public, anon;
grant execute on function public.cmd_rota_salvar(integer, date, bigint[], integer, integer, text, jsonb) to authenticated, service_role;

-- 3) mudou a posição do cliente ou a saída do técnico: rotas de hoje em diante são refeitas
create or replace function public.cmd_geo_refazer_rotas() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.lat is not distinct from old.lat and new.lng is not distinct from old.lng then return null; end if;
  update public.cmd_rotas r set trechos = null where r.data >= public.cmd_hoje()
     and exists (select 1 from public.cmd_visitas v where v.cliente_id = new.cliente_id and v.tecnico_id = r.tecnico_id and v.data = r.data);
  return null;
end $$;
drop trigger if exists cmd_geo_refazer_rotas on public.cmd_clientes_geo;
create trigger cmd_geo_refazer_rotas after insert or update on public.cmd_clientes_geo for each row execute function public.cmd_geo_refazer_rotas();
create or replace function public.cmd_tecnico_base_mudou() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.base_endereco is distinct from old.base_endereco then new.base_tentado_em := null; end if;
  if new.base_lat is distinct from old.base_lat or new.base_lng is distinct from old.base_lng then
    update public.cmd_rotas set trechos = null where tecnico_id = new.id and data >= public.cmd_hoje();
  end if;
  return new;
end $$;
drop trigger if exists cmd_tecnico_base_mudou on public.cmd_tecnicos_manut;
create trigger cmd_tecnico_base_mudou before update on public.cmd_tecnicos_manut for each row execute function public.cmd_tecnico_base_mudou();
revoke all on function public.cmd_geo_refazer_rotas() from public, anon, authenticated;
revoke all on function public.cmd_tecnico_base_mudou() from public, anon, authenticated;

-- 4) escala fixa: visita remarcada para outro dia não é criada de novo na data original
alter table public.cmd_visitas add column if not exists escala_data date;
update public.cmd_visitas set escala_data = data where escala_id is not null and escala_data is null;
create unique index if not exists cmd_visitas_escala_data_uk on public.cmd_visitas (escala_id, escala_data) where escala_id is not null;
drop index if exists public.cmd_visitas_escala_uk;
create or replace function public.cmd_escala_gerar(p_ate date) returns integer
language plpgsql security definer set search_path = public as $$
declare e record; d date; n int := 0;
begin
  for e in select * from public.cmd_visitas_escala where ativo loop
    for d in select g::date from generate_series(greatest(public.cmd_hoje(), e.inicio), p_ate, interval '1 day') g loop
      continue when extract(isodow from d)::int <> e.dia_semana;
      if e.frequencia = 'QUINZENAL' and ((d - e.inicio) / 7) % 2 <> 0 then continue; end if;
      if e.frequencia = 'MENSAL' and ((extract(day from d)::int - 1) / 7 + 1) <> coalesce(e.semana_mes, 1) then continue; end if;
      insert into public.cmd_visitas (cliente_id, tecnico_id, data, escala_data, tipo, status, escala_id, criado_por, atualizado_por, defeito)
      values (e.cliente_id, e.tecnico_id, d, d, e.tipo, case when e.tecnico_id is null then 'PENDENTE' else 'AGENDADA' end, e.id, 'ESCALA', 'ESCALA', e.obs)
      on conflict do nothing;
      if found then n := n + 1; end if;
    end loop;
  end loop;
  return n;
end $$;
