-- Visitas técnicas de conserto: mapa dos clientes, técnicos, visitas, escalas recorrentes e rotas (roteirizador do Google).

insert into public.cmd_config (chave, valor) values
  ('comodato_maps_key', ''),
  ('visitas_max_dia', '5'),
  ('visitas_dias', '1,2,3,4,5,6')
on conflict (chave) do nothing;

create table if not exists public.cmd_tecnicos_manut (
  id serial primary key,
  nome text not null unique,
  telefone text,
  cor text not null default '#d9822b',
  base_endereco text,
  base_lat numeric,
  base_lng numeric,
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);
insert into public.cmd_tecnicos_manut (nome, cor, base_endereco) values
  ('ALEXANDRE', '#3b82f6', 'Rua 307, 353 - Conjunto São Cristóvão, Jangurussu, Fortaleza - CE, 60866-340'),
  ('IELDO', '#10b981', 'Rua 307, 353 - Conjunto São Cristóvão, Jangurussu, Fortaleza - CE, 60866-340')
on conflict (nome) do nothing;

-- coordenadas próprias do cliente (localização feita no mapa ou endereço vindo do Sankhya)
create table if not exists public.cmd_clientes_geo (
  cliente_id bigint primary key references public.cmd_clientes (id) on delete cascade,
  lat numeric,
  lng numeric,
  endereco text,
  origem text not null default 'SANKHYA' check (origem in ('SANKHYA', 'GOOGLE', 'MANUAL')),
  atualizado_por text,
  atualizado_em timestamptz not null default now()
);

create table if not exists public.cmd_visitas_escala (
  id bigserial primary key,
  cliente_id bigint not null references public.cmd_clientes (id) on delete cascade,
  tecnico_id int references public.cmd_tecnicos_manut (id),
  frequencia text not null check (frequencia in ('SEMANAL', 'QUINZENAL', 'MENSAL')),
  dia_semana smallint not null check (dia_semana between 1 and 6),       -- 1 = segunda ... 6 = sábado
  semana_mes smallint check (semana_mes between 1 and 4),                -- só na mensal: 1ª a 4ª semana
  tipo text not null default 'PREVENTIVA',
  inicio date not null default current_date,
  ativo boolean not null default true,
  obs text,
  criado_por text,
  criado_em timestamptz not null default now()
);

create table if not exists public.cmd_visitas (
  id bigserial primary key,
  cliente_id bigint not null references public.cmd_clientes (id),
  tecnico_id int references public.cmd_tecnicos_manut (id),
  data date,
  ordem int,
  tipo text not null default 'CONSERTO' check (tipo in ('CONSERTO', 'PREVENTIVA', 'INSTALACAO', 'RETIRADA', 'OUTRO')),
  prioridade text not null default 'NORMAL' check (prioridade in ('NORMAL', 'ALTA', 'URGENTE')),
  status text not null default 'PENDENTE' check (status in ('PENDENTE', 'AGENDADA', 'CONCLUIDA', 'NAO_REALIZADA', 'CANCELADA')),
  equipamentos jsonb not null default '[]',
  defeito text,
  solucao text,
  escala_id bigint references public.cmd_visitas_escala (id) on delete set null,
  ocorrencia_id bigint references public.cmd_ocorrencias (id) on delete set null,
  criado_por text,
  criado_em timestamptz not null default now(),
  atualizado_por text,
  atualizado_em timestamptz not null default now(),
  concluido_por text,
  concluido_em timestamptz
);
create index if not exists cmd_visitas_data_idx on public.cmd_visitas (data, tecnico_id);
create index if not exists cmd_visitas_cliente_idx on public.cmd_visitas (cliente_id);
create unique index if not exists cmd_visitas_escala_uk on public.cmd_visitas (escala_id, data) where escala_id is not null;

create table if not exists public.cmd_rotas (
  id bigserial primary key,
  tecnico_id int not null references public.cmd_tecnicos_manut (id),
  data date not null,
  ordem bigint[] not null default '{}',
  distancia_m int,
  duracao_s int,
  polyline text,
  calculado_por text,
  calculado_em timestamptz not null default now(),
  unique (tecnico_id, data)
);

alter table public.cmd_tecnicos_manut enable row level security;
alter table public.cmd_clientes_geo enable row level security;
alter table public.cmd_visitas_escala enable row level security;
alter table public.cmd_visitas enable row level security;
alter table public.cmd_rotas enable row level security;
do $$ declare t text; begin
  foreach t in array array['cmd_tecnicos_manut','cmd_clientes_geo','cmd_visitas_escala','cmd_visitas','cmd_rotas'] loop
    execute format('drop policy if exists %I on public.%I', t || '_ler', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.cmd_tem_acesso())', t || '_ler', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- Clientes no mapa: os que têm equipamento ou alguma visita. Coordenada própria ou a do módulo de técnicos (tec_locais).
create or replace view public.cmd_v_mapa_clientes with (security_invoker = true) as
with saldo as (
  select cliente_id, sum(saldo) qtd,
         jsonb_agg(jsonb_build_object('codprod', codprod, 'produto', produto, 'qtd', saldo) order by produto) itens
    from public.cmd_v_saldo where saldo > 0 group by cliente_id
), vis as (
  select cliente_id, count(*) filter (where status in ('PENDENTE', 'AGENDADA')) abertas, max(data) filter (where status = 'CONCLUIDA') ultima
    from public.cmd_visitas group by cliente_id
), loc as (
  select distinct on (codparc) codparc, lat, lng,
         concat_ws(', ', nullif(trim(concat_ws(' ', logradouro, numero)), ''), bairro, cidade || coalesce(' - ' || uf, '')) endereco
    from public.tec_locais where lat is not null and ativo order by codparc, (tipo = 'principal') desc
)
select c.id, c.nome, c.codparc, coalesce(g.lat, l.lat) lat, coalesce(g.lng, l.lng) lng,
       coalesce(nullif(g.endereco, ''), l.endereco) endereco,
       case when g.lat is not null then g.origem when l.lat is not null then 'TECNICOS' end geo_origem,
       coalesce(s.qtd, 0) equipamentos, coalesce(s.itens, '[]') itens,
       coalesce(v.abertas, 0) visitas_abertas, v.ultima ultima_visita
  from public.cmd_clientes c
  left join saldo s on s.cliente_id = c.id
  left join vis v on v.cliente_id = c.id
  left join public.cmd_clientes_geo g on g.cliente_id = c.id
  left join loc l on l.codparc = c.codparc
 where s.qtd > 0 or v.cliente_id is not null;
revoke all on public.cmd_v_mapa_clientes from anon;

create or replace view public.cmd_v_visitas with (security_invoker = true) as
select v.*, c.nome cliente, c.codparc, t.nome tecnico, t.cor tecnico_cor, m.lat, m.lng, m.endereco
  from public.cmd_visitas v
  join public.cmd_clientes c on c.id = v.cliente_id
  left join public.cmd_tecnicos_manut t on t.id = v.tecnico_id
  left join public.cmd_v_mapa_clientes m on m.id = v.cliente_id;
revoke all on public.cmd_v_visitas from anon;

-- ---------- funções ----------
create or replace function public.cmd_tecnico_salvar(p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_id int := nullif(p->>'id', '')::int;
begin
  if not public.cmd_eh_aprovador() then raise exception 'só os aprovadores de comodato cadastram técnicos'; end if;
  if coalesce(trim(p->>'nome'), '') = '' then raise exception 'informe o nome do técnico'; end if;
  if v_id is null then
    insert into public.cmd_tecnicos_manut (nome, telefone, cor, base_endereco, base_lat, base_lng, ativo)
    values (upper(trim(p->>'nome')), nullif(trim(p->>'telefone'), ''), coalesce(nullif(p->>'cor', ''), '#d9822b'),
            nullif(trim(p->>'base_endereco'), ''), nullif(p->>'base_lat', '')::numeric, nullif(p->>'base_lng', '')::numeric, coalesce((p->>'ativo')::boolean, true))
    returning id into v_id;
  else
    update public.cmd_tecnicos_manut set nome = upper(trim(p->>'nome')), telefone = nullif(trim(p->>'telefone'), ''),
           cor = coalesce(nullif(p->>'cor', ''), cor), base_endereco = nullif(trim(p->>'base_endereco'), ''),
           base_lat = nullif(p->>'base_lat', '')::numeric, base_lng = nullif(p->>'base_lng', '')::numeric,
           ativo = coalesce((p->>'ativo')::boolean, ativo)
     where id = v_id;
  end if;
  return v_id;
end $$;

-- coordenada do técnico calculada no navegador (geocodificação da base)
create or replace function public.cmd_tecnico_base(p_id int, p_lat numeric, p_lng numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  update public.cmd_tecnicos_manut set base_lat = p_lat, base_lng = p_lng where id = p_id;
end $$;

create or replace function public.cmd_cliente_geo(p_cliente_id bigint, p_lat numeric, p_lng numeric, p_endereco text, p_origem text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if p_origem not in ('SANKHYA', 'GOOGLE', 'MANUAL') then raise exception 'origem inválida'; end if;
  insert into public.cmd_clientes_geo (cliente_id, lat, lng, endereco, origem, atualizado_por, atualizado_em)
  values (p_cliente_id, p_lat, p_lng, p_endereco, p_origem, public.cmd_nomusu(), now())
  on conflict (cliente_id) do update set
    lat = coalesce(excluded.lat, cmd_clientes_geo.lat), lng = coalesce(excluded.lng, cmd_clientes_geo.lng),
    endereco = coalesce(nullif(excluded.endereco, ''), cmd_clientes_geo.endereco),
    origem = case when excluded.lat is null then cmd_clientes_geo.origem else excluded.origem end,
    atualizado_por = excluded.atualizado_por, atualizado_em = now();
end $$;

create or replace function public.cmd_visita_salvar(p jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint := nullif(p->>'id', '')::bigint; v_cli bigint; v_tec int := nullif(p->>'tecnico_id', '')::int;
        v_data date := nullif(p->>'data', '')::date; v_status text;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  v_cli := nullif(p->>'cliente_id', '')::bigint;
  if v_cli is null and nullif(p->>'codparc', '') is not null then
    select id into v_cli from public.cmd_clientes where codparc = (p->>'codparc')::int order by id limit 1;
    if v_cli is null then
      insert into public.cmd_clientes (codparc, nome, cnpj_cpf)
      select codparc, coalesce(nomeparc, razaosocial), cgc_cpf from public.cmd_parceiros_sankhya where codparc = (p->>'codparc')::int
      returning id into v_cli;
    end if;
  end if;
  if v_cli is null then raise exception 'escolha o cliente'; end if;
  v_status := case when v_tec is not null and v_data is not null then 'AGENDADA' else 'PENDENTE' end;
  if v_id is null then
    insert into public.cmd_visitas (cliente_id, tecnico_id, data, tipo, prioridade, status, equipamentos, defeito, ocorrencia_id, criado_por, atualizado_por)
    values (v_cli, v_tec, v_data, coalesce(nullif(p->>'tipo', ''), 'CONSERTO'), coalesce(nullif(p->>'prioridade', ''), 'NORMAL'), v_status,
            coalesce(p->'equipamentos', '[]'), nullif(trim(p->>'defeito'), ''), nullif(p->>'ocorrencia_id', '')::bigint,
            public.cmd_nomusu(), public.cmd_nomusu())
    returning id into v_id;
  else
    update public.cmd_visitas set cliente_id = v_cli, tecnico_id = v_tec, data = v_data,
           ordem = case when tecnico_id is distinct from v_tec or data is distinct from v_data then null else ordem end,
           tipo = coalesce(nullif(p->>'tipo', ''), tipo), prioridade = coalesce(nullif(p->>'prioridade', ''), prioridade),
           status = case when status in ('PENDENTE', 'AGENDADA') then v_status else status end,
           equipamentos = coalesce(p->'equipamentos', equipamentos), defeito = nullif(trim(p->>'defeito'), ''),
           atualizado_por = public.cmd_nomusu(), atualizado_em = now()
     where id = v_id;
  end if;
  return v_id;
end $$;

-- agenda várias visitas de uma vez (escala sugerida, arrastar no calendário): [{id, tecnico_id, data, ordem}]
create or replace function public.cmd_visitas_agendar(p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare r jsonb; n int := 0;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  for r in select * from jsonb_array_elements(p) loop
    update public.cmd_visitas set tecnico_id = nullif(r->>'tecnico_id', '')::int, data = nullif(r->>'data', '')::date,
           ordem = nullif(r->>'ordem', '')::int,
           status = case when nullif(r->>'tecnico_id', '') is not null and nullif(r->>'data', '') is not null then 'AGENDADA' else 'PENDENTE' end,
           atualizado_por = public.cmd_nomusu(), atualizado_em = now()
     where id = (r->>'id')::bigint and status in ('PENDENTE', 'AGENDADA');
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.cmd_visita_status(p_id bigint, p_status text, p_texto text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if p_status not in ('CONCLUIDA', 'NAO_REALIZADA', 'CANCELADA', 'PENDENTE') then raise exception 'situação inválida'; end if;
  if p_status in ('NAO_REALIZADA', 'CANCELADA') and coalesce(trim(p_texto), '') = '' then raise exception 'informe o motivo'; end if;
  update public.cmd_visitas set status = p_status,
         solucao = case when p_status = 'CONCLUIDA' then nullif(trim(p_texto), '') else solucao end,
         defeito = case when p_status in ('NAO_REALIZADA', 'CANCELADA') then concat_ws(E'\n', defeito, '[' || p_status || '] ' || p_texto) else defeito end,
         data = case when p_status = 'PENDENTE' then null else data end, ordem = case when p_status = 'PENDENTE' then null else ordem end,
         concluido_por = case when p_status = 'CONCLUIDA' then public.cmd_nomusu() end,
         concluido_em = case when p_status = 'CONCLUIDA' then now() end,
         atualizado_por = public.cmd_nomusu(), atualizado_em = now()
   where id = p_id;
end $$;

create or replace function public.cmd_rota_salvar(p_tecnico int, p_data date, p_ordem bigint[], p_distancia int, p_duracao int, p_polyline text)
returns void language plpgsql security definer set search_path = public as $$
declare i int;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  insert into public.cmd_rotas (tecnico_id, data, ordem, distancia_m, duracao_s, polyline, calculado_por, calculado_em)
  values (p_tecnico, p_data, p_ordem, p_distancia, p_duracao, p_polyline, public.cmd_nomusu(), now())
  on conflict (tecnico_id, data) do update set ordem = excluded.ordem, distancia_m = excluded.distancia_m, duracao_s = excluded.duracao_s,
     polyline = excluded.polyline, calculado_por = excluded.calculado_por, calculado_em = now();
  for i in 1 .. coalesce(array_length(p_ordem, 1), 0) loop
    update public.cmd_visitas set ordem = i where id = p_ordem[i] and tecnico_id = p_tecnico and data = p_data;
  end loop;
end $$;

create or replace function public.cmd_escala_salvar(p jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint := nullif(p->>'id', '')::bigint;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if nullif(p->>'cliente_id', '') is null then raise exception 'escolha o cliente'; end if;
  if v_id is null then
    insert into public.cmd_visitas_escala (cliente_id, tecnico_id, frequencia, dia_semana, semana_mes, tipo, inicio, obs, criado_por)
    values ((p->>'cliente_id')::bigint, nullif(p->>'tecnico_id', '')::int, p->>'frequencia', (p->>'dia_semana')::smallint,
            nullif(p->>'semana_mes', '')::smallint, coalesce(nullif(p->>'tipo', ''), 'PREVENTIVA'), coalesce(nullif(p->>'inicio', '')::date, current_date),
            nullif(trim(p->>'obs'), ''), public.cmd_nomusu())
    returning id into v_id;
  else
    update public.cmd_visitas_escala set tecnico_id = nullif(p->>'tecnico_id', '')::int, frequencia = p->>'frequencia',
           dia_semana = (p->>'dia_semana')::smallint, semana_mes = nullif(p->>'semana_mes', '')::smallint,
           tipo = coalesce(nullif(p->>'tipo', ''), tipo), obs = nullif(trim(p->>'obs'), ''), ativo = coalesce((p->>'ativo')::boolean, ativo)
     where id = v_id;
    -- visitas futuras ainda não feitas são refeitas pela nova regra
    delete from public.cmd_visitas where escala_id = v_id and status in ('PENDENTE', 'AGENDADA') and data > public.cmd_hoje();
  end if;
  perform public.cmd_escala_gerar(public.cmd_hoje() + 42);
  return v_id;
end $$;

create or replace function public.cmd_escala_remover(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  delete from public.cmd_visitas where escala_id = p_id and status in ('PENDENTE', 'AGENDADA') and data >= public.cmd_hoje();
  update public.cmd_visitas_escala set ativo = false where id = p_id;
end $$;

-- gera as visitas das escalas ativas até a data (semanal, quinzenal a partir do início, mensal na N-ésima semana)
create or replace function public.cmd_escala_gerar(p_ate date)
returns int language plpgsql security definer set search_path = public as $$
declare e record; d date; n int := 0;
begin
  for e in select * from public.cmd_visitas_escala where ativo loop
    for d in select g::date from generate_series(greatest(public.cmd_hoje(), e.inicio), p_ate, interval '1 day') g loop
      continue when extract(isodow from d)::int <> e.dia_semana;
      if e.frequencia = 'QUINZENAL' and ((d - e.inicio) / 7) % 2 <> 0 then continue; end if;
      if e.frequencia = 'MENSAL' and ((extract(day from d)::int - 1) / 7 + 1) <> coalesce(e.semana_mes, 1) then continue; end if;
      insert into public.cmd_visitas (cliente_id, tecnico_id, data, tipo, status, escala_id, criado_por, atualizado_por, defeito)
      values (e.cliente_id, e.tecnico_id, d, e.tipo, case when e.tecnico_id is null then 'PENDENTE' else 'AGENDADA' end, e.id, 'ESCALA', 'ESCALA', e.obs)
      on conflict do nothing;
      if found then n := n + 1; end if;
    end loop;
  end loop;
  return n;
end $$;

do $$ declare f text; begin
  foreach f in array array['cmd_tecnico_salvar(jsonb)','cmd_tecnico_base(int,numeric,numeric)','cmd_cliente_geo(bigint,numeric,numeric,text,text)',
    'cmd_visita_salvar(jsonb)','cmd_visitas_agendar(jsonb)','cmd_visita_status(bigint,text,text)',
    'cmd_rota_salvar(int,date,bigint[],int,int,text)','cmd_escala_salvar(jsonb)','cmd_escala_remover(bigint)','cmd_escala_gerar(date)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- a chave do Google Maps pode ser gravada pelos aprovadores na própria tela
create or replace function public.cmd_maps_key_salvar(p_chave text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_eh_aprovador() then raise exception 'só os aprovadores de comodato gravam a chave'; end if;
  update public.cmd_config set valor = trim(coalesce(p_chave, '')) where chave = 'comodato_maps_key';
end $$;
revoke all on function public.cmd_maps_key_salvar(text) from public, anon;
grant execute on function public.cmd_maps_key_salvar(text) to authenticated;

-- (19b) limite e dias de visita gravados pelos aprovadores; "não realizada" volta para Demandas registrando o motivo
create or replace function public.cmd_config_salvar_visitas(p_max int, p_dias text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_eh_aprovador() then raise exception 'só os aprovadores de comodato alteram a agenda'; end if;
  if p_max < 1 or p_max > 20 then raise exception 'limite inválido'; end if;
  if coalesce(p_dias, '') !~ '^[1-6](,[1-6])*$' then raise exception 'escolha ao menos um dia de visita'; end if;
  update public.cmd_config set valor = p_max::text where chave = 'visitas_max_dia';
  update public.cmd_config set valor = p_dias where chave = 'visitas_dias';
end $$;
revoke all on function public.cmd_config_salvar_visitas(int, text) from public, anon;
grant execute on function public.cmd_config_salvar_visitas(int, text) to authenticated;

create or replace function public.cmd_visita_status(p_id bigint, p_status text, p_texto text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if p_status not in ('CONCLUIDA', 'NAO_REALIZADA', 'CANCELADA', 'PENDENTE') then raise exception 'situação inválida'; end if;
  if p_status in ('NAO_REALIZADA', 'CANCELADA', 'PENDENTE') and coalesce(trim(p_texto), '') = '' then raise exception 'informe o motivo'; end if;
  update public.cmd_visitas set status = p_status,
         solucao = case when p_status = 'CONCLUIDA' then nullif(trim(p_texto), '') else solucao end,
         defeito = case when p_status = 'CANCELADA' then concat_ws(E'\n', defeito, '[CANCELADA] ' || p_texto)
                        when p_status in ('NAO_REALIZADA', 'PENDENTE') then concat_ws(E'\n', defeito, '[NÃO REALIZADA ' || to_char(coalesce(data, public.cmd_hoje()), 'DD/MM') || '] ' || p_texto)
                        else defeito end,
         data = case when p_status = 'PENDENTE' then null else data end, ordem = case when p_status = 'PENDENTE' then null else ordem end,
         concluido_por = case when p_status = 'CONCLUIDA' then public.cmd_nomusu() end,
         concluido_em = case when p_status = 'CONCLUIDA' then now() end,
         atualizado_por = public.cmd_nomusu(), atualizado_em = now()
   where id = p_id;
end $$;
