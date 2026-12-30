-- aplicada
-- Resolver parcialmente: a peça vai para uma empresa terceira e uma visita de retorno fica aberta para instalar e concluir.
alter table public.cmd_visitas add column if not exists parcial boolean not null default false,
  add column if not exists origem_id bigint references public.cmd_visitas(id);
create table if not exists public.cmd_pecas (
  id bigint generated always as identity primary key,
  visita_id bigint not null references public.cmd_visitas(id),
  retorno_id bigint references public.cmd_visitas(id),
  cliente_id bigint not null references public.cmd_clientes(id),
  tecnico_id integer references public.cmd_tecnicos_manut(id),
  peca text not null, empresa text not null, previsao date,
  situacao text not null default 'NO_TERCEIRO' check (situacao in ('NO_TERCEIRO','VOLTOU','INSTALADA','ENCERRADA')),
  levada_em timestamptz not null default now(), voltou_em timestamptz, instalada_em timestamptz,
  criado_por text, atualizado_por text, atualizado_em timestamptz not null default now());
create index if not exists cmd_pecas_visita_idx on public.cmd_pecas(visita_id);
create index if not exists cmd_pecas_retorno_idx on public.cmd_pecas(retorno_id);
create index if not exists cmd_pecas_abertas_idx on public.cmd_pecas(situacao) where situacao in ('NO_TERCEIRO','VOLTOU');
alter table public.cmd_pecas enable row level security;
revoke all on public.cmd_pecas from anon, authenticated;
grant select on public.cmd_pecas to authenticated;
create policy cmd_pecas_ler on public.cmd_pecas for select to authenticated using (public.cmd_tem_acesso());

create or replace function public.cmd_int_visita_parcial(v public.cmd_visitas, p_nome text, p_texto text, p_peca text, p_empresa text, p_previsao date, p_fotos text[], p_tecnico int)
returns bigint language plpgsql security definer set search_path = public as $$
declare r bigint;
begin
  if coalesce(trim(p_peca),'') = '' then raise exception 'informe qual peça foi levada'; end if;
  if coalesce(trim(p_empresa),'') = '' then raise exception 'informe a empresa que vai consertar a peça'; end if;
  if p_previsao is not null and p_previsao < public.cmd_hoje() then raise exception 'a previsão não pode ser antes de hoje'; end if;
  -- novo envio numa visita de retorno: a peça anterior é encerrada
  update public.cmd_pecas set situacao = 'ENCERRADA', atualizado_por = p_nome, atualizado_em = now() where retorno_id = v.id and situacao in ('NO_TERCEIRO','VOLTOU');
  update public.cmd_visitas set status = 'CONCLUIDA', parcial = true, tecnico_id = p_tecnico, data = coalesce(data, public.cmd_hoje()),
         solucao = coalesce(nullif(trim(p_texto),''), 'Peça retirada para conserto'), fotos = coalesce(p_fotos, '{}'),
         concluido_por = p_nome, concluido_em = now(), atualizado_por = p_nome, atualizado_em = now() where id = v.id;
  insert into public.cmd_visitas (cliente_id, tecnico_id, tipo, prioridade, status, equipamentos, defeito, ocorrencia_id, origem_id, criado_por, atualizado_por)
  values (v.cliente_id, p_tecnico, v.tipo, v.prioridade, 'PENDENTE', v.equipamentos,
          concat_ws(E'\n', 'Instalar a peça consertada: ' || trim(p_peca) || ' (' || trim(p_empresa) || ')', case when v.origem_id is null then v.defeito end),
          v.ocorrencia_id, v.id, p_nome, p_nome) returning id into r;
  insert into public.cmd_pecas (visita_id, retorno_id, cliente_id, tecnico_id, peca, empresa, previsao, criado_por, atualizado_por)
  values (v.id, r, v.cliente_id, p_tecnico, trim(p_peca), trim(p_empresa), p_previsao, p_nome, p_nome);
  return r;
end $$;
revoke all on function public.cmd_int_visita_parcial(public.cmd_visitas, text, text, text, text, date, text[], int) from public, anon, authenticated;

create or replace function public.cmd_tec_visita_parcial(p_id bigint, p_texto text, p_peca text, p_empresa text, p_previsao date default null, p_fotos text[] default '{}')
returns bigint language plpgsql security definer set search_path = public as $$
declare v_tec int := public.cmd_tecnico_atual(); v public.cmd_visitas; f text; v_nome text;
begin
  if v_tec is null then raise exception 'acesso só para técnicos'; end if;
  select * into v from public.cmd_visitas where id = p_id and tecnico_id = v_tec for update;
  if not found then raise exception 'visita não encontrada na sua escala'; end if;
  if v.status <> 'AGENDADA' then raise exception 'esta visita já foi encerrada'; end if;
  if v.data > public.cmd_hoje() then raise exception 'só é possível encerrar visitas de hoje ou de dias anteriores'; end if;
  if coalesce(array_length(p_fotos,1),0) > 6 then raise exception 'no máximo 6 fotos por visita'; end if;
  foreach f in array coalesce(p_fotos,'{}') loop
    if f is null or f not like p_id || '/%' or not exists (select 1 from storage.objects o where o.bucket_id = 'visitas-fotos' and o.name = f) then
      raise exception 'uma das fotos não chegou ao servidor; envie de novo'; end if;
  end loop;
  select 'TÉCNICO ' || nome into v_nome from public.cmd_tecnicos_manut where id = v_tec;
  return public.cmd_int_visita_parcial(v, v_nome, p_texto, p_peca, p_empresa, p_previsao, p_fotos, v_tec);
end $$;
create or replace function public.cmd_visita_parcial(p_id bigint, p_texto text, p_peca text, p_empresa text, p_previsao date default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v public.cmd_visitas;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select * into v from public.cmd_visitas where id = p_id for update;
  if not found then raise exception 'visita não encontrada'; end if;
  if v.status not in ('PENDENTE','AGENDADA') then raise exception 'esta visita já foi encerrada'; end if;
  return public.cmd_int_visita_parcial(v, public.cmd_nomusu(), p_texto, p_peca, p_empresa, p_previsao, '{}', v.tecnico_id);
end $$;

-- peça voltou da empresa; com data, já agenda a visita de retorno
create or replace function public.cmd_peca_voltou(p_id bigint, p_data date default null, p_tecnico int default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_tec int := public.cmd_tecnico_atual(); p public.cmd_pecas; v_nome text; v_quem int;
begin
  if v_tec is null and not public.cmd_tem_acesso() then raise exception 'sem acesso'; end if;
  select * into p from public.cmd_pecas where id = p_id and (v_tec is null or tecnico_id = v_tec) for update;
  if not found then raise exception 'peça não encontrada'; end if;
  if p.situacao not in ('NO_TERCEIRO','VOLTOU') then raise exception 'esta peça já foi encerrada'; end if;
  if p_data is not null and p_data < public.cmd_hoje() then raise exception 'escolha hoje ou um dia à frente'; end if;
  v_nome := coalesce((select 'TÉCNICO ' || nome from public.cmd_tecnicos_manut where id = v_tec), public.cmd_nomusu());
  v_quem := coalesce(v_tec, p_tecnico, p.tecnico_id);
  if p_data is not null then
    if v_quem is null then raise exception 'escolha o técnico'; end if;
    update public.cmd_visitas set status = 'AGENDADA', data = p_data, tecnico_id = v_quem, ordem = null, atualizado_por = v_nome, atualizado_em = now()
     where id = p.retorno_id and status in ('PENDENTE','AGENDADA');
  end if;
  update public.cmd_pecas set situacao = 'VOLTOU', voltou_em = coalesce(voltou_em, now()), tecnico_id = v_quem, atualizado_por = v_nome, atualizado_em = now() where id = p_id;
end $$;
create or replace function public.cmd_peca_previsao(p_id bigint, p_previsao date)
returns void language plpgsql security definer set search_path = public as $$
declare v_tec int := public.cmd_tecnico_atual();
begin
  if v_tec is null and not public.cmd_tem_acesso() then raise exception 'sem acesso'; end if;
  if p_previsao < public.cmd_hoje() then raise exception 'a previsão não pode ser antes de hoje'; end if;
  update public.cmd_pecas set previsao = p_previsao, atualizado_em = now(),
         atualizado_por = coalesce((select 'TÉCNICO ' || nome from public.cmd_tecnicos_manut where id = v_tec), public.cmd_nomusu())
   where id = p_id and situacao = 'NO_TERCEIRO' and (v_tec is null or tecnico_id = v_tec);
  if not found then raise exception 'peça não encontrada'; end if;
end $$;

-- retorno concluído = peça instalada; retorno cancelado = peça encerrada
create or replace function public.cmd_trg_visita_peca() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and ((new.status = 'CONCLUIDA' and not new.parcial) or new.status = 'CANCELADA') then
    update public.cmd_pecas set situacao = case when new.status = 'CONCLUIDA' then 'INSTALADA' else 'ENCERRADA' end,
           instalada_em = case when new.status = 'CONCLUIDA' then now() end, atualizado_por = new.atualizado_por, atualizado_em = now()
     where retorno_id = new.id and situacao in ('NO_TERCEIRO','VOLTOU');
  end if;
  return null;
end $$;
revoke all on function public.cmd_trg_visita_peca() from public, anon, authenticated;
create or replace trigger cmd_visitas_peca after update of status on public.cmd_visitas for each row execute function public.cmd_trg_visita_peca();

create or replace view public.cmd_v_visitas with (security_invoker = true) as
 select v.id, v.cliente_id, v.tecnico_id, v.data, v.ordem, v.tipo, v.prioridade, v.status, v.equipamentos, v.defeito, v.solucao,
    v.escala_id, v.ocorrencia_id, v.criado_por, v.criado_em, v.atualizado_por, v.atualizado_em, v.concluido_por, v.concluido_em,
    c.nome as cliente, c.codparc, t.nome as tecnico, t.cor as tecnico_cor, m.lat, m.lng, m.endereco, v.fotos, v.parcial, v.origem_id,
    (select to_jsonb(p) - 'criado_por' from public.cmd_pecas p where p.visita_id = v.id order by p.id desc limit 1) as peca_levada,
    (select to_jsonb(p) - 'criado_por' from public.cmd_pecas p where p.retorno_id = v.id order by p.id desc limit 1) as peca_instalar
   from public.cmd_visitas v
     join public.cmd_clientes c on c.id = v.cliente_id
     left join public.cmd_tecnicos_manut t on t.id = v.tecnico_id
     left join public.cmd_v_mapa_clientes m on m.id = v.cliente_id;

create or replace function public.cmd_tec_minhas_visitas(p_ini date, p_fim date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tec int := public.cmd_tecnico_atual();
begin
  if v_tec is null then raise exception 'acesso só para técnicos'; end if;
  if p_fim - p_ini > 62 then raise exception 'período muito longo'; end if;
  return jsonb_build_object(
    'visitas', coalesce((select jsonb_agg(jsonb_build_object(
        'id', v.id, 'data', v.data, 'ordem', v.ordem, 'tipo', v.tipo, 'prioridade', v.prioridade, 'status', v.status,
        'equipamentos', v.equipamentos, 'defeito', v.defeito, 'solucao', v.solucao, 'fotos', v.fotos, 'parcial', v.parcial,
        'peca_levada', v.peca_levada, 'peca_instalar', v.peca_instalar,
        'cliente', v.cliente, 'codparc', v.codparc, 'lat', v.lat, 'lng', v.lng, 'endereco', v.endereco)
        order by v.data, v.ordem nulls last, v.id)
      from public.cmd_v_visitas v
     where v.tecnico_id = v_tec and v.data between p_ini and p_fim and v.status <> 'CANCELADA'), '[]'::jsonb),
    'pecas', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'peca', p.peca, 'empresa', p.empresa, 'previsao', p.previsao, 'situacao', p.situacao,
        'levada_em', p.levada_em, 'voltou_em', p.voltou_em, 'cliente', c.nome, 'retorno_data', r.data) order by p.previsao nulls last, p.id)
      from public.cmd_pecas p join public.cmd_clientes c on c.id = p.cliente_id left join public.cmd_visitas r on r.id = p.retorno_id
     where p.tecnico_id = v_tec and p.situacao in ('NO_TERCEIRO','VOLTOU')), '[]'::jsonb),
    'rotas', coalesce((select jsonb_agg(jsonb_build_object('data', r.data, 'ordem', r.ordem, 'distancia_m', r.distancia_m, 'duracao_s', r.duracao_s))
      from public.cmd_rotas r where r.tecnico_id = v_tec and r.data between p_ini and p_fim), '[]'::jsonb));
end $$;

revoke all on function public.cmd_tec_visita_parcial(bigint,text,text,text,date,text[]), public.cmd_visita_parcial(bigint,text,text,text,date),
  public.cmd_peca_voltou(bigint,date,int), public.cmd_peca_previsao(bigint,date) from public, anon;
grant execute on function public.cmd_tec_visita_parcial(bigint,text,text,text,date,text[]), public.cmd_visita_parcial(bigint,text,text,text,date),
  public.cmd_peca_voltou(bigint,date,int), public.cmd_peca_previsao(bigint,date) to authenticated;
