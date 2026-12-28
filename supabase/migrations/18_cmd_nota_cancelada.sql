-- NF-e cancelada no Sankhya (a nota sai da TGFCAB e vai para a TGFCAN): o sistema desfaz a movimentacao das plaquetas,
-- tira a nota do saldo e libera a ocorrencia para gerar a nota de novo ou ser cancelada.
alter table public.cmd_oc_notas_sk drop constraint if exists cmd_oc_notas_sk_status_check;
alter table public.cmd_oc_notas_sk add constraint cmd_oc_notas_sk_status_check
  check (status in ('GERANDO', 'PENDENTE', 'CONFIRMADA', 'ERRO', 'EXCLUIDA', 'CANCELADA'));
alter table public.cmd_oc_notas_sk
  add column if not exists cancelado_em timestamptz,
  add column if not exists motivo_cancel text;

drop index if exists public.cmd_oc_notas_sk_ativa_uk;
create unique index cmd_oc_notas_sk_ativa_uk on public.cmd_oc_notas_sk (ocorrencia_id, movimento) where status not in ('ERRO', 'EXCLUIDA', 'CANCELADA');

-- As funcoes que tratam "nota ativa" passam a ignorar tambem as canceladas.
do $$
declare f record; def text;
begin
  for f in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc like '%''ERRO'', ''EXCLUIDA'')%' loop
    def := pg_get_functiondef(f.oid);
    def := replace(def, '''ERRO'', ''EXCLUIDA'')', '''ERRO'', ''EXCLUIDA'', ''CANCELADA'')');
    execute def;
  end loop;
end $$;

create or replace function public.cmd_oc_desfazer_nota(p_nota_id bigint, p_usuario text, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare n record; o record; b record; v_cod int;
begin
  select * into n from public.cmd_oc_notas_sk where id = p_nota_id for update;
  if not found or n.status = 'CANCELADA' then return; end if;
  select * into o from public.cmd_ocorrencias where id = n.ocorrencia_id for update;
  select codparc into v_cod from public.cmd_clientes where id = o.cliente_id;
  if n.status = 'CONFIRMADA' then
    for b in select ib.* from public.cmd_oc_item_bens ib join public.cmd_ocorrencia_itens it on it.id = ib.item_id
              where ib.ocorrencia_id = n.ocorrencia_id
                and it.movimento = case n.movimento when 'REMESSA' then 'ENTREGAR' else 'RECOLHER' end loop
      if n.movimento = 'REMESSA' then
        update public.cmd_bens set situacao = 'ESTOQUE', cliente_id = null, codparc = null, confirmado = true, atualizado_em = now()
         where codprod = b.codprod and codbem = b.codbem;
      else
        update public.cmd_bens set situacao = 'CLIENTE', cliente_id = o.cliente_id, codparc = v_cod, confirmado = true, atualizado_em = now()
         where codprod = b.codprod and codbem = b.codbem;
      end if;
      insert into public.cmd_bem_movimentos (codprod, codbem, tipo, ocorrencia_id, nunota, cliente_id, usuario, observacao)
      values (b.codprod, b.codbem, 'AJUSTE', n.ocorrencia_id, n.nunota, o.cliente_id, p_usuario,
              format('NF %s cancelada no Sankhya: %s desfeito', coalesce(n.numnota::text, n.nunota::text), case n.movimento when 'REMESSA' then 'envio' else 'recolhimento' end));
    end loop;
  end if;
  update public.cmd_oc_notas_sk set status = 'CANCELADA', cancelado_em = now(), motivo_cancel = nullif(trim(p_motivo), ''), atualizado_em = now(),
         erro = 'NF-e cancelada no Sankhya' || coalesce(': ' || nullif(trim(p_motivo), ''), '')
   where id = p_nota_id;
  -- a nota sai do saldo agora (a sincronizacao completa da madrugada tambem faria isso)
  if n.nunota is not null then
    delete from public.cmd_ocorrencia_notas where nunota = n.nunota;
    delete from public.cmd_notas_itens where nunota = n.nunota;
    delete from public.cmd_notas where nunota = n.nunota;
  end if;
  if o.status in ('EXECUTADA', 'CONCLUIDA') then
    update public.cmd_ocorrencias set status = 'PENDENTE', data_execucao = null, concluida_em = null, atualizado_por = p_usuario, atualizado_em = now()
     where id = o.id;
  end if;
  insert into public.cmd_ocorrencia_eventos (ocorrencia_id, tipo, texto, usuario)
  values (n.ocorrencia_id, 'NOTA_CANCELADA',
          format('%s NF %s (nº único %s) cancelada no Sankhya%s. A movimentação das plaquetas foi desfeita: gere a nota de novo ou cancele a ocorrência.',
                 case n.movimento when 'REMESSA' then 'Remessa' else 'Retorno' end, coalesce(n.numnota::text, '-'), n.nunota,
                 coalesce(': ' || nullif(trim(p_motivo), ''), '')), p_usuario);
end $$;
revoke all on function public.cmd_oc_desfazer_nota(bigint, text, text) from public, anon, authenticated;
grant execute on function public.cmd_oc_desfazer_nota(bigint, text, text) to service_role;
