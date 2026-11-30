-- A mesma devolucao lancada duas vezes no Sankhya (ex.: Golden Beach, NF 231923 na TOP 1271 e NF 231924 na TOP 1997,
-- com a mesma chave de NF-e na observacao) abatia o saldo duas vezes. Agora o sistema detecta sozinho e deixa so uma.
--
-- Duas notas de retorno confirmadas, do mesmo cliente e com exatamente os mesmos itens, sao a mesma devolucao quando:
--   1) citam a mesma chave de NF-e ou o mesmo numero de NF na observacao (ate 60 dias de distancia); ou
--   2) sao duas notas da propria Pannemix (TOPs de retorno de comodato) no mesmo dia; ou
--   3) uma e a nota emitida pelo cliente (TOPs 1986/2025/2027) e a outra a da Pannemix, ate 45 dias de distancia.
-- Em 2 e 3, se as duas observacoes citam NFs e nenhuma coincide, sao devolucoes diferentes.
-- Fica valendo a nota da Pannemix e, entre elas, a lancada primeiro. A outra sai do saldo (ignorar) com o motivo.
-- duplicada_conferida = true numa nota faz o sistema nunca mais marca-la.

alter table public.cmd_notas
  add column if not exists ignorar_auto boolean not null default false,
  add column if not exists duplicada_conferida boolean not null default false;

-- Chaves de NF-e (44 digitos) e numeros de NF citados no texto.
create or replace function public.cmd_refs_obs(p text)
returns text[] language sql immutable set search_path = public as $$
  select coalesce(array_agg(distinct m[1]), '{}')
    from (select regexp_matches(regexp_replace(coalesce(p, ''), '[\s.]', '', 'g'), '([0-9]{44})', 'g') as m
          union all
          select regexp_matches(upper(coalesce(p, '')), '(?:NF|NOTA)[^0-9]{0,6}([0-9]{4,9})', 'g')) x;
$$;

create or replace function public.cmd_marcar_duplicadas()
returns integer language plpgsql security definer set search_path = public as $$
declare v_extras int[]; v_qtd int;
begin
  select string_to_array(replace(coalesce(valor, ''), ' ', ''), ',')::int[] into v_extras
    from public.cmd_config where chave = 'tops_retorno_so_equipamento';
  v_extras := coalesce(v_extras, '{}');

  create temp table if not exists _cmd_dup (nunota bigint primary key, motivo text) on commit drop;
  truncate _cmd_dup;

  with base as (
    select n.nunota, n.numnota, n.cliente_id, n.dtneg, n.codtipoper,
           (n.codtipoper = any (v_extras)) as extra,
           public.cmd_refs_obs(n.observacao) as refs,
           (select string_agg(s.codprod || 'x' || s.q, ',' order by s.codprod)
              from (select codprod, sum(qtd) as q from public.cmd_notas_itens i where i.nunota = n.nunota group by codprod) s) as assin
      from public.cmd_notas n
     where n.tipo = 'RETORNO' and n.statusnota = 'L' and n.cliente_id is not null
       and (not n.ignorar or n.ignorar_auto)
  )
  insert into _cmd_dup (nunota, motivo)
  select distinct on (d.nunota) d.nunota,
         format('Duplicada (automático): a mesma devolução já foi abatida pela NF %s (TOP %s) de %s.',
                coalesce(k.numnota::text, k.nunota::text), k.codtipoper, to_char(k.dtneg, 'DD/MM/YYYY'))
    from base d
    join base k on k.cliente_id = d.cliente_id and k.nunota <> d.nunota and k.assin = d.assin
     and (k.extra, k.nunota) < (d.extra, d.nunota)
     and ((k.refs && d.refs and abs(k.dtneg - d.dtneg) <= 60)
          or (not (cardinality(k.refs) > 0 and cardinality(d.refs) > 0 and not (k.refs && d.refs))
              and ((not k.extra and not d.extra and k.dtneg = d.dtneg)
                   or (k.extra <> d.extra and abs(k.dtneg - d.dtneg) <= 45))))
   where d.assin is not null
     and not exists (select 1 from public.cmd_notas x where x.nunota = d.nunota and x.duplicada_conferida)
   order by d.nunota, k.extra, k.nunota;

  -- Deixa de ser duplicada (ex.: a outra nota foi cancelada): volta a contar.
  -- Nota sem itens no momento (a sincronizacao troca os itens) fica como esta ate os itens voltarem.
  update public.cmd_notas n set ignorar = false, ignorar_auto = false, motivo_ignorar = null
   where n.ignorar_auto and n.nunota not in (select nunota from _cmd_dup)
     and exists (select 1 from public.cmd_notas_itens i where i.nunota = n.nunota);

  update public.cmd_notas n set ignorar = true, ignorar_auto = true, motivo_ignorar = d.motivo
    from _cmd_dup d
   where n.nunota = d.nunota and (not n.ignorar or n.ignorar_auto)
     and (not n.ignorar or n.motivo_ignorar is distinct from d.motivo);

  select count(*) into v_qtd from _cmd_dup;
  return v_qtd;
end $$;
revoke all on function public.cmd_marcar_duplicadas() from public, anon, authenticated;
grant execute on function public.cmd_marcar_duplicadas() to service_role;

-- Roda sozinho sempre que chegam notas/itens do Sankhya ou quando alguem vincula um retorno a um cliente.
create or replace function public.cmd_trg_duplicadas()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.cmd_marcar_duplicadas();
  return null;
end $$;
revoke all on function public.cmd_trg_duplicadas() from public, anon, authenticated;

create trigger cmd_notas_duplicadas
  after insert or update of cliente_id, statusnota, observacao on public.cmd_notas
  for each statement execute function public.cmd_trg_duplicadas();
create trigger cmd_notas_itens_duplicadas
  after insert or delete on public.cmd_notas_itens
  for each statement execute function public.cmd_trg_duplicadas();
