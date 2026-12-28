-- Plaqueta nova para equipamento que ja estava no cliente antes do controle patrimonial.
-- No recolhimento, o sistema cria a plaqueta (proximo numero da sequencia do produto) ja no cliente;
-- o bem e cadastrado no Sankhya (Imobilizado / TCIBEM) quando a nota de retorno e gerada.

alter table public.cmd_bens
  add column if not exists sankhya boolean not null default true,       -- false = so no sistema, ainda nao cadastrada no Sankhya
  add column if not exists criado_na_oc bigint references public.cmd_ocorrencias (id) on delete set null,
  add column if not exists criado_por text,
  add column if not exists criado_em timestamptz;

-- Proximo codigo da sequencia do produto: usa o prefixo mais comum das plaquetas do produto
-- e o maior numero ja usado com esse prefixo (em qualquer produto), mantendo a quantidade de digitos.
create or replace function public.cmd_bem_proximo_codigo(p_codprod integer)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_prefixo text; v_max bigint; v_larg int; v_cod text; v_n bigint;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select pre into v_prefixo from (
    select regexp_replace(codbem, '[0-9]+$', '') pre, count(*) qtd, max(substring(codbem from '([0-9]+)$')::bigint) mx
      from public.cmd_bens where codprod = p_codprod and codbem ~ '[0-9]+$' group by 1) x
   order by qtd desc, mx desc limit 1;
  if v_prefixo is null then
    v_prefixo := upper(regexp_replace(left(coalesce((select descricao from public.cmd_produtos where codprod = p_codprod), 'BEM'), 6), '[^A-Za-z0-9]', '', 'g')) || '-';
  end if;
  select substring(codbem from '([0-9]+)$')::bigint, length(substring(codbem from '([0-9]+)$'))
    into v_max, v_larg
    from public.cmd_bens where regexp_replace(codbem, '[0-9]+$', '') = v_prefixo and codbem ~ '[0-9]+$'
   order by 1 desc, 2 desc limit 1;
  v_n := coalesce(v_max, 0) + 1;
  v_larg := greatest(coalesce(v_larg, 4), 4);
  loop
    v_cod := v_prefixo || lpad(v_n::text, v_larg, '0');
    exit when not exists (select 1 from public.cmd_bens where codbem = v_cod);
    v_n := v_n + 1;
  end loop;
  return v_cod;
end $$;
revoke all on function public.cmd_bem_proximo_codigo(integer) from public, anon;
grant execute on function public.cmd_bem_proximo_codigo(integer) to authenticated;

-- Cria a plaqueta no sistema, ja no cliente da ocorrencia (so para itens a recolher).
create or replace function public.cmd_bem_novo(p_ocorrencia_id bigint, p_codprod integer, p_codbem text default null)
returns text language plpgsql security definer set search_path = public as $$
declare o record; v_cod text := upper(trim(coalesce(p_codbem, ''))); v_desc text; v_codparc integer;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select * into o from public.cmd_ocorrencias where id = p_ocorrencia_id for update;
  if not found then raise exception 'ocorrencia % nao encontrada', p_ocorrencia_id; end if;
  if o.status not in ('PENDENTE', 'AGENDADA', 'EXECUTADA') then raise exception 'as plaquetas sao informadas depois da aprovacao'; end if;
  if exists (select 1 from public.cmd_oc_notas_sk where ocorrencia_id = p_ocorrencia_id and movimento = 'RETORNO' and status not in ('ERRO', 'EXCLUIDA')) then
    raise exception 'o retorno desta ocorrencia ja foi gerado no Sankhya';
  end if;
  if not exists (select 1 from public.cmd_ocorrencia_itens where ocorrencia_id = p_ocorrencia_id and movimento = 'RECOLHER' and codprod = p_codprod) then
    raise exception 'plaqueta nova so para equipamento a recolher desta ocorrencia';
  end if;
  if v_cod = '' then v_cod := public.cmd_bem_proximo_codigo(p_codprod); end if;
  if v_cod !~ '^[A-Z0-9][A-Z0-9_./-]{1,29}$' then raise exception 'codigo de plaqueta invalido: %', v_cod; end if;
  if exists (select 1 from public.cmd_bens where codprod = p_codprod and upper(codbem) = v_cod) then
    raise exception 'a plaqueta % ja existe para este equipamento', v_cod;
  end if;
  select codparc into v_codparc from public.cmd_clientes where id = o.cliente_id;
  v_desc := coalesce((select descricao from public.cmd_produtos where codprod = p_codprod), 'EQUIPAMENTO') || ' - ' || coalesce(substring(v_cod from '([0-9]+)$'), v_cod);
  insert into public.cmd_bens (codprod, codbem, descricao, codemp, situacao, cliente_id, codparc, confirmado, ultima_data,
                               sankhya, criado_na_oc, criado_por, criado_em, atualizado_em)
  values (p_codprod, v_cod, v_desc, public.cmd_cfg('comodato_codemp', '1')::int, 'CLIENTE', o.cliente_id, v_codparc, true, public.cmd_hoje(),
          false, p_ocorrencia_id, public.cmd_nomusu(), now(), now());
  insert into public.cmd_bem_movimentos (codprod, codbem, tipo, ocorrencia_id, cliente_id, usuario, observacao)
  values (p_codprod, v_cod, 'AJUSTE', p_ocorrencia_id, o.cliente_id, public.cmd_nomusu(),
          'Plaqueta criada para equipamento que estava no cliente sem controle patrimonial');
  perform public.cmd_ocorrencia_evento(p_ocorrencia_id, 'PLAQUETA_NOVA',
    format('Plaqueta nova %s criada para %s (equipamento sem patrimônio no cliente); será cadastrada no Sankhya ao gerar o retorno', v_cod, v_desc));
  return v_cod;
end $$;
revoke all on function public.cmd_bem_novo(bigint, integer, text) from public, anon;
grant execute on function public.cmd_bem_novo(bigint, integer, text) to authenticated;

-- Plaqueta nova que deixou de ser usada (trocada por outra, ou ocorrencia cancelada) e nunca foi ao Sankhya: apaga.
create or replace function public.cmd_trg_bem_novo_limpar()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.cmd_bens b
   where b.codprod = old.codprod and b.codbem = old.codbem and not b.sankhya and b.criado_na_oc = old.ocorrencia_id
     and not exists (select 1 from public.cmd_oc_item_bens ib where ib.codprod = b.codprod and ib.codbem = b.codbem);
  return null;
end $$;
drop trigger if exists cmd_oc_item_bens_limpar_novo on public.cmd_oc_item_bens;
create constraint trigger cmd_oc_item_bens_limpar_novo after delete on public.cmd_oc_item_bens
  deferrable initially deferred for each row execute function public.cmd_trg_bem_novo_limpar();

create or replace function public.cmd_trg_oc_cancelada_limpar()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('CANCELADA', 'REPROVADA') and old.status is distinct from new.status then
    delete from public.cmd_oc_item_bens ib using public.cmd_bens b
     where ib.ocorrencia_id = new.id and b.codprod = ib.codprod and b.codbem = ib.codbem and not b.sankhya and b.criado_na_oc = new.id;
  end if;
  return null;
end $$;
drop trigger if exists cmd_ocorrencias_limpar_novo on public.cmd_ocorrencias;
create trigger cmd_ocorrencias_limpar_novo after update of status on public.cmd_ocorrencias
  for each row execute function public.cmd_trg_oc_cancelada_limpar();

-- A view lista as colunas novas.
create or replace view public.cmd_v_bens with (security_invoker = true) as
select b.codprod, b.codbem, b.descricao, b.codemp, b.situacao, b.cliente_id, b.codparc, b.confirmado, b.ultima_nunota, b.ultima_data,
       b.atualizado_em, coalesce(p.descricao, b.descricao) as produto, c.nome as cliente,
       (select count(*) from public.cmd_oc_item_bens ib join public.cmd_ocorrencias o on o.id = ib.ocorrencia_id
         where ib.codprod = b.codprod and ib.codbem = b.codbem and o.status in ('PENDENTE', 'AGENDADA', 'EXECUTADA')
           and not exists (select 1 from public.cmd_oc_notas_sk n where n.ocorrencia_id = o.id and n.status = 'CONFIRMADA')) as reservas,
       b.sankhya, b.criado_na_oc, b.criado_por, b.criado_em
  from public.cmd_bens b
  left join public.cmd_produtos p on p.codprod = b.codprod
  left join public.cmd_clientes c on c.id = b.cliente_id;
revoke all on public.cmd_v_bens from anon;

-- (16b) data de cadastro no Sankhya e sequencia pela plaqueta mais recente do produto
alter table public.cmd_bens add column if not exists dtcompra date;
create or replace function public.cmd_bem_proximo_codigo(p_codprod integer)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_prefixo text; v_larg int; v_max bigint; v_cod text; v_n bigint;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select regexp_replace(codbem, '[0-9]+$', ''), length(substring(codbem from '([0-9]+)$'))
    into v_prefixo, v_larg
    from public.cmd_bens
   where codprod = p_codprod and codbem ~ '^[A-Z]+[A-Z0-9]*-[0-9]{1,5}$'
   order by dtcompra desc nulls last, substring(codbem from '([0-9]+)$')::int desc
   limit 1;
  if v_prefixo is null then
    v_prefixo := coalesce(upper(regexp_replace(left((select descricao from public.cmd_produtos where codprod = p_codprod), 6), '[^A-Za-z0-9]', '', 'g')), 'BEM') || '-';
  end if;
  select max(substring(codbem from '([0-9]+)$')::bigint) into v_max
    from public.cmd_bens where regexp_replace(codbem, '[0-9]+$', '') = v_prefixo and codbem ~ '-[0-9]{1,5}$';
  v_n := coalesce(v_max, 0) + 1;
  v_larg := greatest(coalesce(v_larg, 4), 4, length(v_n::text));
  loop
    v_cod := v_prefixo || lpad(v_n::text, v_larg, '0');
    exit when not exists (select 1 from public.cmd_bens where codbem = v_cod);
    v_n := v_n + 1;
  end loop;
  return v_cod;
end $$;
