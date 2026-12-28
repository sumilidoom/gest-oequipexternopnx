-- Chave da NF-e de remessa referenciada no retorno (campo "Chave NF-e referenciada" / TGFCAB.CHAVENFEREF).
-- O sistema procura a remessa (TOP 1156) no Sankhya; quando nao ha (comodato do sistema antigo), o usuario informa.
alter table public.cmd_ocorrencias add column if not exists chave_nfe_ref text;
alter table public.cmd_oc_notas_sk add column if not exists chave_ref text;

create or replace function public.cmd_chave_nfe_valida(p text)
returns boolean language plpgsql immutable as $$
declare s int := 0; w int := 2; i int; dv int;
begin
  if p is null or p !~ '^[0-9]{44}$' then return false; end if;
  for i in reverse 43..1 loop
    s := s + substr(p, i, 1)::int * w;
    w := case when w = 9 then 2 else w + 1 end;
  end loop;
  dv := 11 - s % 11;
  if dv >= 10 then dv := 0; end if;
  return dv = substr(p, 44, 1)::int;
end $$;

create or replace function public.cmd_oc_chave_ref(p_id bigint, p_chave text)
returns void language plpgsql security definer set search_path = public as $$
declare o record; v text := nullif(regexp_replace(coalesce(p_chave, ''), '[^0-9]', '', 'g'), '');
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select * into o from public.cmd_ocorrencias where id = p_id for update;
  if not found then raise exception 'ocorrencia % nao encontrada', p_id; end if;
  if exists (select 1 from public.cmd_oc_notas_sk where ocorrencia_id = p_id and movimento = 'RETORNO' and status not in ('ERRO', 'EXCLUIDA')) then
    raise exception 'o retorno ja foi gerado no Sankhya: a chave referenciada nao pode mais mudar por aqui';
  end if;
  if v is not null and not public.cmd_chave_nfe_valida(v) then raise exception 'chave de NF-e invalida (precisa ter 44 digitos e o digito verificador certo)'; end if;
  update public.cmd_ocorrencias set chave_nfe_ref = v, atualizado_por = public.cmd_nomusu(), atualizado_em = now() where id = p_id;
  perform public.cmd_ocorrencia_evento(p_id, 'CHAVE_REF', case when v is null then 'Chave da NF-e referenciada removida'
    else 'Chave da NF-e de remessa referenciada: ' || v end);
end $$;
revoke all on function public.cmd_oc_chave_ref(bigint, text) from public, anon;
grant execute on function public.cmd_oc_chave_ref(bigint, text) to authenticated;

drop view public.cmd_v_ocorrencias;
create view public.cmd_v_ocorrencias with (security_invoker = true) as
select o.*, c.nome as cliente, c.codparc, ps.cgc_cpf as cnpj,
       (o.status in ('PENDENTE', 'AGENDADA') and o.data_prevista < public.cmd_hoje()) as atrasada,
       coalesce(it.itens, '[]'::jsonb) as itens,
       coalesce(it.itens_codprod, 0) as itens_codprod,
       coalesce(it.itens_conferidos, 0) as itens_conferidos,
       coalesce(nt.notas, '[]'::jsonb) as notas,
       coalesce(sg.qtd, 0) as qtd_sugestoes,
       coalesce(ns.notas_sk, '[]'::jsonb) as notas_sk,
       coalesce(ax.anexos, '[]'::jsonb) as anexos
  from public.cmd_ocorrencias o
  join public.cmd_clientes c on c.id = o.cliente_id
  left join public.cmd_parceiros_sankhya ps on ps.codparc = c.codparc
  left join lateral (
    select jsonb_agg(jsonb_build_object('id', i.id, 'movimento', i.movimento, 'codprod', i.codprod, 'descricao', i.descricao,
                                        'qtd', i.qtd, 'condicao', i.condicao, 'observacao', i.observacao, 'qtd_nota', q.qtd_nota,
                                        'bens', coalesce((select jsonb_agg(jsonb_build_object('codbem', ib.codbem, 'aviso', ib.aviso) order by ib.codbem)
                                                            from public.cmd_oc_item_bens ib where ib.item_id = i.id), '[]'))
                     order by i.ordem, i.id) as itens,
           count(*) filter (where i.codprod is not null) as itens_codprod,
           count(*) filter (where i.codprod is not null and q.qtd_nota >= i.qtd) as itens_conferidos
      from public.cmd_ocorrencia_itens i
      left join lateral (
        select coalesce(sum(ni.qtd), 0) as qtd_nota
          from public.cmd_ocorrencia_notas k
          join public.cmd_notas n on n.nunota = k.nunota
          join public.cmd_notas_itens ni on ni.nunota = n.nunota
         where k.ocorrencia_id = o.id and ni.codprod = i.codprod
           and n.tipo = case i.movimento when 'ENTREGAR' then 'REMESSA' else 'RETORNO' end) q on true
     where i.ocorrencia_id = o.id) it on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('nunota', n.nunota, 'numnota', n.numnota, 'tipo', n.tipo, 'dtneg', n.dtneg,
                                        'codtipoper', n.codtipoper, 'statusnota', n.statusnota) order by n.dtneg, n.nunota) as notas
      from public.cmd_ocorrencia_notas k join public.cmd_notas n on n.nunota = k.nunota
     where k.ocorrencia_id = o.id) nt on true
  left join lateral (
    select count(*) as qtd from public.cmd_v_ocorrencia_sugestoes s where s.ocorrencia_id = o.id) sg on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('id', s.id, 'movimento', s.movimento, 'codtipoper', s.codtipoper, 'nunota', s.nunota,
                                        'numnota', s.numnota, 'status', s.status, 'statusnfe', s.statusnfe, 'erro', s.erro,
                                        'criado_por', s.criado_por, 'confirmado_por', s.confirmado_por, 'confirmado_em', s.confirmado_em,
                                        'itens', s.itens, 'chave_ref', s.chave_ref) order by s.id) as notas_sk
      from public.cmd_oc_notas_sk s where s.ocorrencia_id = o.id) ns on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('id', a.id, 'tipo', a.tipo, 'path', a.path, 'nome', a.nome, 'criado_por', a.criado_por,
                                        'criado_em', a.criado_em) order by a.id) as anexos
      from public.cmd_oc_anexos a where a.ocorrencia_id = o.id) ax on true;
revoke all on public.cmd_v_ocorrencias from anon;
