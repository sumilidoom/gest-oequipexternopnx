-- Comodato completo sobre as Ocorrencias: solicitacao -> aprovacao -> separacao das plaquetas ->
-- nota no Sankhya (gerada e confirmada pelo sistema) -> termo assinado -> conclusao. Trocas geram remessa + retorno
-- e o equipamento recolhido vai para reforma.
--
-- Plaquetas (bens imobilizados do Sankhya, TCIBEM): o historico do Sankhya nao e confiavel (a mesma plaqueta "saiu"
-- para varios clientes sem retorno). cmd_bens guarda onde cada plaqueta esta; o que veio do Sankhya fica com
-- confirmado = false e passa a confirmado = true quando o sistema movimenta a plaqueta.

insert into public.cmd_config (chave, valor) values
  ('comodato_aprovadores', 'ANTONY.CLEVERY,DIOGO.MARIANO'),
  ('comodato_codemp', '1'),
  ('comodato_top_remessa', '1156'),
  ('comodato_top_retorno', '1997'),
  ('comodato_codnat', '202010005'),
  ('comodato_cencus_remessa', '111000'),
  ('comodato_cencus_retorno', '126000'),
  ('comodato_local', '301000'),
  ('comodato_termo_clausulas', $t$1. A COMODANTE cede ao COMODATÁRIO, a título de comodato gratuito (arts. 579 a 585 do Código Civil), os equipamentos descritos neste termo, para uso exclusivo no armazenamento, preparo e exposição dos produtos PANNEMIX.
2. O COMODATÁRIO declara ter recebido os equipamentos em perfeito estado de funcionamento e conservação, comprometendo-se a mantê-los limpos, ligados à rede elétrica adequada e em local apropriado.
3. É vedado ao COMODATÁRIO armazenar nos equipamentos produtos de outras marcas, emprestar, ceder, sublocar, vender ou retirar os equipamentos do endereço de entrega sem autorização por escrito da COMODANTE.
4. Defeitos devem ser comunicados à COMODANTE, que providenciará o reparo. Danos causados por mau uso, queda de energia sem proteção, furto ou sinistro serão de responsabilidade do COMODATÁRIO, que ressarcirá a COMODANTE pelo valor de referência indicado neste termo.
5. A COMODANTE poderá, a qualquer tempo, vistoriar, substituir ou recolher os equipamentos, especialmente se o COMODATÁRIO deixar de adquirir os produtos PANNEMIX, encerrar suas atividades ou descumprir este termo, devendo o COMODATÁRIO permitir o recolhimento imediato.
6. Os valores indicados servem apenas de referência para fins de ressarcimento e não representam venda ou locação.$t$)
on conflict (chave) do nothing;

create or replace function public.cmd_cfg(p_chave text, p_padrao text default null)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(valor, '') from public.cmd_config where chave = p_chave), p_padrao)
$$;
revoke all on function public.cmd_cfg(text, text) from public, anon;
grant execute on function public.cmd_cfg(text, text) to authenticated, service_role;

create or replace function public.cmd_eh_aprovador()
returns boolean language sql stable security definer set search_path = public as $$
  select public.cmd_tem_acesso() and public.cmd_nomusu() = any (string_to_array(replace(upper(public.cmd_cfg('comodato_aprovadores', '')), ' ', ''), ','))
$$;
revoke all on function public.cmd_eh_aprovador() from public, anon;
grant execute on function public.cmd_eh_aprovador() to authenticated;

-- ---------- ocorrencias: solicitacao e aprovacao ----------
alter table public.cmd_ocorrencias drop constraint cmd_ocorrencias_status_check;
alter table public.cmd_ocorrencias add constraint cmd_ocorrencias_status_check
  check (status in ('SOLICITADA', 'REPROVADA', 'PENDENTE', 'AGENDADA', 'EXECUTADA', 'CONCLUIDA', 'CANCELADA'));
alter table public.cmd_ocorrencias
  add column aprovado_por text,
  add column aprovado_em timestamptz;

-- ---------- plaquetas ----------
create table public.cmd_bens (
  codprod       integer not null,
  codbem        text not null,
  descricao     text,
  codemp        integer,
  situacao      text not null default 'ESTOQUE' check (situacao in ('ESTOQUE', 'CLIENTE', 'REFORMA', 'BAIXADO')),
  cliente_id    bigint references public.cmd_clientes (id),
  codparc       integer,
  confirmado    boolean not null default false,
  ultima_nunota bigint,
  ultima_data   date,
  atualizado_em timestamptz not null default now(),
  primary key (codprod, codbem)
);
create index cmd_bens_cliente_idx on public.cmd_bens (cliente_id);
create index cmd_bens_situacao_idx on public.cmd_bens (codprod, situacao);

create table public.cmd_bem_movimentos (
  id            bigint generated always as identity primary key,
  codprod       integer not null,
  codbem        text not null,
  data          timestamptz not null default now(),
  tipo          text not null check (tipo in ('SAIDA', 'RETORNO', 'REFORMA', 'LIBERADO', 'AJUSTE')),
  ocorrencia_id bigint references public.cmd_ocorrencias (id) on delete set null,
  nunota        bigint,
  cliente_id    bigint references public.cmd_clientes (id),
  usuario       text,
  observacao    text
);
create index cmd_bem_movimentos_bem_idx on public.cmd_bem_movimentos (codprod, codbem, data);

-- Plaquetas separadas para cada item da ocorrencia (uma linha por unidade).
create table public.cmd_oc_item_bens (
  id            bigint generated always as identity primary key,
  ocorrencia_id bigint not null references public.cmd_ocorrencias (id) on delete cascade,
  item_id       bigint not null references public.cmd_ocorrencia_itens (id) on delete cascade,
  codprod       integer not null,
  codbem        text not null,
  aviso         text,
  unique (item_id, codbem)
);
create index cmd_oc_item_bens_oc_idx on public.cmd_oc_item_bens (ocorrencia_id);

-- ---------- notas geradas no Sankhya ----------
create table public.cmd_oc_notas_sk (
  id             bigint generated always as identity primary key,
  ocorrencia_id  bigint not null references public.cmd_ocorrencias (id) on delete cascade,
  movimento      text not null check (movimento in ('REMESSA', 'RETORNO')),
  codtipoper     integer not null,
  nunota         bigint,
  numnota        bigint,
  status         text not null default 'GERANDO' check (status in ('GERANDO', 'PENDENTE', 'CONFIRMADA', 'ERRO', 'EXCLUIDA')),
  statusnfe      text,
  itens          jsonb,
  erro           text,
  criado_por     text,
  criado_em      timestamptz not null default now(),
  confirmado_por text,
  confirmado_em  timestamptz,
  atualizado_em  timestamptz not null default now()
);
create unique index cmd_oc_notas_sk_ativa_uk on public.cmd_oc_notas_sk (ocorrencia_id, movimento) where status not in ('ERRO', 'EXCLUIDA');
create index cmd_oc_notas_sk_nunota_idx on public.cmd_oc_notas_sk (nunota);

-- ---------- anexos (termo assinado, fotos) ----------
create table public.cmd_oc_anexos (
  id            bigint generated always as identity primary key,
  ocorrencia_id bigint not null references public.cmd_ocorrencias (id) on delete cascade,
  tipo          text not null check (tipo in ('TERMO', 'CANHOTO', 'FOTO', 'OUTRO')),
  path          text not null,
  nome          text,
  criado_por    text,
  criado_em     timestamptz not null default now()
);
create index cmd_oc_anexos_oc_idx on public.cmd_oc_anexos (ocorrencia_id);

do $$
declare t text;
begin
  foreach t in array array['cmd_bens', 'cmd_bem_movimentos', 'cmd_oc_item_bens', 'cmd_oc_notas_sk', 'cmd_oc_anexos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.cmd_tem_acesso())', t || '_ler', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

insert into storage.buckets (id, name, public) values ('cmd-anexos', 'cmd-anexos', false) on conflict (id) do nothing;
create policy cmd_anexos_ler on storage.objects for select to authenticated
  using (bucket_id = 'cmd-anexos' and public.cmd_tem_acesso());
create policy cmd_anexos_enviar on storage.objects for insert to authenticated
  with check (bucket_id = 'cmd-anexos' and public.cmd_tem_acesso());

-- Nota gerada pelo sistema que chegou pela sincronizacao: liga a ocorrencia automaticamente.
create or replace function public.cmd_trg_ligar_nota_gerada()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_oc bigint; v_cli bigint;
begin
  select ocorrencia_id into v_oc from public.cmd_oc_notas_sk where nunota = new.nunota and status <> 'EXCLUIDA' limit 1;
  if v_oc is null then return null; end if;
  select cliente_id into v_cli from public.cmd_ocorrencias where id = v_oc;
  if new.cliente_id is null and v_cli is not null then
    update public.cmd_notas set cliente_id = v_cli, vinculo_manual = true where nunota = new.nunota;
  end if;
  insert into public.cmd_ocorrencia_notas (nunota, ocorrencia_id, vinculado_por) values (new.nunota, v_oc, 'SISTEMA')
  on conflict (nunota) do nothing;
  return null;
end $$;
revoke all on function public.cmd_trg_ligar_nota_gerada() from public, anon, authenticated;
create trigger cmd_notas_ligar_gerada after insert on public.cmd_notas
  for each row execute function public.cmd_trg_ligar_nota_gerada();

-- ---------- funcoes ----------
-- Salvar: quem nao aprova abre como SOLICITADA; aprovador abre ja aprovada. So edita antes de gerar nota.
create or replace function public.cmd_ocorrencia_salvar(p jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_id      bigint := nullif(p->>'id', '')::bigint;
  v_cli     bigint := nullif(p->>'cliente_id', '')::bigint;
  v_codparc integer := nullif(p->>'codparc', '')::integer;
  v_user    text := public.cmd_nomusu();
  v_apr     boolean := public.cmd_eh_aprovador();
  v_nome    text; v_cnpj text; v_status text; v_ordem int := 0; v_qtd int := 0; v_atual record;
  r jsonb; v_cod integer; v_desc text;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;

  if v_cli is null then
    if v_codparc is null then raise exception 'escolha o cliente'; end if;
    select id into v_cli from public.cmd_clientes where codparc = v_codparc;
    if v_cli is null then
      select coalesce(nomeparc, razaosocial), cgc_cpf into v_nome, v_cnpj from public.cmd_parceiros_sankhya where codparc = v_codparc;
      if v_nome is null then raise exception 'parceiro % nao encontrado no Sankhya', v_codparc; end if;
      insert into public.cmd_clientes (codparc, nome, cnpj_cpf) values (v_codparc, v_nome, v_cnpj) returning id into v_cli;
    end if;
  elsif not exists (select 1 from public.cmd_clientes where id = v_cli) then
    raise exception 'cliente % nao encontrado', v_cli;
  end if;
  if not exists (select 1 from public.cmd_clientes where id = v_cli and codparc is not null) then
    raise exception 'o cliente precisa estar ligado a um parceiro do Sankhya';
  end if;

  if v_id is null then
    v_status := case when not v_apr then 'SOLICITADA'
                     when nullif(p->>'data_prevista', '') is not null and nullif(trim(p->>'responsavel'), '') is not null then 'AGENDADA'
                     else 'PENDENTE' end;
    insert into public.cmd_ocorrencias (cliente_id, tipo, status, prioridade, descricao, local_entrega, solicitante, responsavel,
                                        data_prevista, criado_por, atualizado_por, aprovado_por, aprovado_em)
    values (v_cli, p->>'tipo', v_status, coalesce(nullif(p->>'prioridade', ''), 'NORMAL'), nullif(trim(p->>'descricao'), ''),
            nullif(trim(p->>'local_entrega'), ''), coalesce(nullif(upper(trim(p->>'solicitante')), ''), v_user),
            nullif(upper(trim(p->>'responsavel')), ''), nullif(p->>'data_prevista', '')::date, v_user, v_user,
            case when v_apr then v_user end, case when v_apr then now() end)
    returning id into v_id;
  else
    select * into v_atual from public.cmd_ocorrencias where id = v_id for update;
    if not found then raise exception 'ocorrencia % nao encontrada', v_id; end if;
    if v_atual.status not in ('SOLICITADA', 'PENDENTE', 'AGENDADA') then raise exception 'esta ocorrencia nao pode mais ser editada'; end if;
    if exists (select 1 from public.cmd_oc_notas_sk where ocorrencia_id = v_id and status not in ('ERRO', 'EXCLUIDA')) then
      raise exception 'ja existe nota gerada no Sankhya: exclua a nota antes de editar';
    end if;
    if v_atual.status <> 'SOLICITADA' and not v_apr then raise exception 'so quem aprova pode editar uma ocorrencia aprovada'; end if;
    update public.cmd_ocorrencias set
      cliente_id = v_cli, tipo = p->>'tipo', prioridade = coalesce(nullif(p->>'prioridade', ''), 'NORMAL'),
      descricao = nullif(trim(p->>'descricao'), ''), local_entrega = nullif(trim(p->>'local_entrega'), ''),
      solicitante = coalesce(nullif(upper(trim(p->>'solicitante')), ''), solicitante),
      responsavel = nullif(upper(trim(p->>'responsavel')), ''), data_prevista = nullif(p->>'data_prevista', '')::date,
      status = case when status = 'PENDENTE' and nullif(p->>'data_prevista', '') is not null and nullif(trim(p->>'responsavel'), '') is not null
                    then 'AGENDADA' else status end,
      atualizado_por = v_user, atualizado_em = now()
    where id = v_id;
    delete from public.cmd_ocorrencia_itens where ocorrencia_id = v_id;
  end if;

  for r in select * from jsonb_array_elements(coalesce(p->'itens', '[]'::jsonb)) loop
    v_cod := nullif(r->>'codprod', '')::integer;
    v_desc := nullif(trim(r->>'descricao'), '');
    if v_cod is not null and not exists (select 1 from public.cmd_produtos where codprod = v_cod) then v_cod := null; end if;
    if v_desc is null and v_cod is not null then select descricao into v_desc from public.cmd_produtos where codprod = v_cod; end if;
    if v_desc is null then continue; end if;
    v_ordem := v_ordem + 1;
    insert into public.cmd_ocorrencia_itens (ocorrencia_id, ordem, movimento, codprod, descricao, qtd, condicao, observacao)
    values (v_id, v_ordem, r->>'movimento', v_cod, v_desc, coalesce(nullif(r->>'qtd', '')::numeric, 1),
            nullif(r->>'condicao', ''), nullif(trim(r->>'observacao'), ''));
  end loop;

  select count(*) into v_qtd from public.cmd_ocorrencia_itens where ocorrencia_id = v_id;
  if v_qtd = 0 and p->>'tipo' in ('ENTREGA', 'RECOLHIMENTO', 'TROCA') then raise exception 'inclua pelo menos um equipamento'; end if;
  perform public.cmd_ocorrencia_evento(v_id, case when nullif(p->>'id', '') is null then 'CRIADA' else 'EDITADA' end,
    case when nullif(p->>'id', '') is null then case when v_apr then 'Ocorrência aberta e aprovada' else 'Solicitação aberta, aguardando aprovação' end
         else 'Ocorrência editada' end || format(' (%s itens)', v_qtd));
  return v_id;
end $$;

create or replace function public.cmd_ocorrencia_aprovar(p_id bigint, p_aprovar boolean, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  if not public.cmd_eh_aprovador() then raise exception 'voce nao esta entre os aprovadores de comodato'; end if;
  select * into o from public.cmd_ocorrencias where id = p_id for update;
  if not found then raise exception 'ocorrencia % nao encontrada', p_id; end if;
  if o.status not in ('SOLICITADA', 'REPROVADA') then raise exception 'esta ocorrencia nao esta aguardando aprovacao'; end if;
  if not p_aprovar and nullif(trim(p_motivo), '') is null then raise exception 'informe o motivo da reprovacao'; end if;
  update public.cmd_ocorrencias set
    status = case when p_aprovar then case when data_prevista is not null and responsavel is not null then 'AGENDADA' else 'PENDENTE' end else 'REPROVADA' end,
    aprovado_por = case when p_aprovar then public.cmd_nomusu() end, aprovado_em = case when p_aprovar then now() end,
    motivo = case when p_aprovar then null else trim(p_motivo) end,
    atualizado_por = public.cmd_nomusu(), atualizado_em = now()
  where id = p_id;
  perform public.cmd_ocorrencia_evento(p_id, case when p_aprovar then 'APROVADA' else 'REPROVADA' end,
    case when p_aprovar then 'Solicitação aprovada' else 'Solicitação reprovada: ' || trim(p_motivo) end
    || case when p_aprovar and nullif(trim(p_motivo), '') is not null then ': ' || trim(p_motivo) else '' end);
end $$;
revoke all on function public.cmd_ocorrencia_aprovar(bigint, boolean, text) from public, anon;
grant execute on function public.cmd_ocorrencia_aprovar(bigint, boolean, text) to authenticated;

-- Status: aprovacao tem funcao propria; concluir uma entrega/troca exige as notas do sistema confirmadas.
create or replace function public.cmd_ocorrencia_status(p_id bigint, p_status text, p_data date default null, p_texto text default null,
                                                         p_responsavel text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o record; v_notas int; v_sem_nota boolean := false; v_txt text := nullif(trim(p_texto), ''); v_pend int;
  nomes jsonb := '{"SOLICITADA":"Solicitada","REPROVADA":"Reprovada","PENDENTE":"Aprovada","AGENDADA":"Agendada","EXECUTADA":"Executada","CONCLUIDA":"Concluída","CANCELADA":"Cancelada"}';
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select * into o from public.cmd_ocorrencias where id = p_id for update;
  if not found then raise exception 'ocorrencia % nao encontrada', p_id; end if;
  if p_status not in ('PENDENTE', 'AGENDADA', 'EXECUTADA', 'CONCLUIDA', 'CANCELADA') then raise exception 'status invalido: %', p_status; end if;
  if o.status in ('SOLICITADA', 'REPROVADA') and p_status <> 'CANCELADA' then raise exception 'a solicitacao precisa ser aprovada primeiro'; end if;

  if p_status = 'CANCELADA' and v_txt is null then raise exception 'informe o motivo do cancelamento'; end if;
  if p_status = 'CANCELADA' and exists (select 1 from public.cmd_oc_notas_sk where ocorrencia_id = p_id and status in ('PENDENTE', 'CONFIRMADA', 'GERANDO')) then
    raise exception 'ha nota gerada no Sankhya para esta ocorrencia: exclua ou faca o retorno antes de cancelar';
  end if;
  if p_status = 'AGENDADA' and coalesce(p_data, o.data_prevista) is null then raise exception 'informe a data'; end if;
  if p_status in ('EXECUTADA', 'CONCLUIDA') then
    select count(*) into v_pend from public.cmd_oc_notas_sk where ocorrencia_id = p_id and status in ('GERANDO', 'PENDENTE');
    if v_pend > 0 then raise exception 'confirme no sistema as notas geradas antes de marcar como %', lower(nomes->>p_status); end if;
  end if;
  if p_status = 'CONCLUIDA' then
    select count(*) into v_notas from public.cmd_ocorrencia_notas where ocorrencia_id = p_id;
    select v_notas + count(*) into v_notas from public.cmd_oc_notas_sk where ocorrencia_id = p_id and status = 'CONFIRMADA';
    v_sem_nota := v_notas = 0 and o.tipo in ('ENTREGA', 'RECOLHIMENTO', 'TROCA');
    if v_sem_nota and v_txt is null then raise exception 'nenhuma nota do Sankhya: informe a justificativa para concluir sem nota'; end if;
  end if;

  update public.cmd_ocorrencias set
    status = p_status,
    data_prevista = case when p_status = 'AGENDADA' then coalesce(p_data, data_prevista) else data_prevista end,
    responsavel = coalesce(nullif(upper(trim(p_responsavel)), ''), responsavel),
    data_execucao = case when p_status in ('EXECUTADA', 'CONCLUIDA') then coalesce(p_data, data_execucao, public.cmd_hoje())
                         when p_status in ('PENDENTE', 'AGENDADA') then null else data_execucao end,
    concluida_em = case when p_status = 'CONCLUIDA' then now() else null end,
    concluida_sem_nota = (p_status = 'CONCLUIDA' and v_sem_nota),
    motivo = case when p_status = 'CANCELADA' or (p_status = 'CONCLUIDA' and v_sem_nota) then v_txt else null end,
    atualizado_por = public.cmd_nomusu(), atualizado_em = now()
  where id = p_id;

  perform public.cmd_ocorrencia_evento(p_id, 'STATUS',
    format('%s → %s', nomes->>o.status, nomes->>p_status)
    || case when p_status = 'AGENDADA' then ' para ' || to_char(coalesce(p_data, o.data_prevista), 'DD/MM/YYYY')
                 || coalesce(' com ' || nullif(upper(trim(p_responsavel)), ''), '')
            when p_status in ('EXECUTADA', 'CONCLUIDA') and p_data is not null then ' em ' || to_char(p_data, 'DD/MM/YYYY') else '' end
    || case when v_sem_nota then ' (sem nota do Sankhya)' else '' end
    || case when v_txt is not null then ': ' || v_txt else '' end);
end $$;

-- Plaquetas de cada item. p = [{item_id, codbem}]. Substitui as plaquetas ja informadas. Devolve os avisos.
create or replace function public.cmd_oc_definir_bens(p_id bigint, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o record; r jsonb; it record; b record; v_bem text; v_aviso text; v_avisos jsonb := '[]';
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select * into o from public.cmd_ocorrencias where id = p_id for update;
  if not found then raise exception 'ocorrencia % nao encontrada', p_id; end if;
  if o.status not in ('PENDENTE', 'AGENDADA', 'EXECUTADA') then raise exception 'as plaquetas sao informadas depois da aprovacao'; end if;
  if exists (select 1 from public.cmd_oc_notas_sk where ocorrencia_id = p_id and status not in ('ERRO', 'EXCLUIDA')) then
    raise exception 'ja existe nota gerada no Sankhya: as plaquetas nao podem mais mudar';
  end if;
  delete from public.cmd_oc_item_bens where ocorrencia_id = p_id;
  for r in select * from jsonb_array_elements(coalesce(p, '[]')) loop
    v_bem := upper(trim(r->>'codbem'));
    if coalesce(v_bem, '') = '' then continue; end if;
    select * into it from public.cmd_ocorrencia_itens where id = (r->>'item_id')::bigint and ocorrencia_id = p_id;
    if not found then raise exception 'item nao encontrado'; end if;
    if it.codprod is null then raise exception 'o item "%" nao tem produto do Sankhya', it.descricao; end if;
    select * into b from public.cmd_bens where codprod = it.codprod and upper(codbem) = v_bem;
    if not found then raise exception 'a plaqueta % nao existe no Sankhya para o produto %', v_bem, it.codprod; end if;
    v_aviso := null;
    if b.situacao = 'BAIXADO' then raise exception 'a plaqueta % esta baixada no Sankhya', v_bem; end if;
    if it.movimento = 'ENTREGAR' and b.situacao = 'REFORMA' then v_aviso := 'consta em reforma';
    elsif it.movimento = 'ENTREGAR' and b.situacao = 'CLIENTE' then
      v_aviso := 'consta no cliente ' || coalesce((select nome from public.cmd_clientes where id = b.cliente_id), 'cód. ' || b.codparc)
                 || case when b.confirmado then '' else ' (registro antigo do Sankhya)' end;
    elsif it.movimento = 'RECOLHER' and (b.situacao <> 'CLIENTE' or b.cliente_id is distinct from o.cliente_id) then
      v_aviso := case b.situacao when 'CLIENTE' then 'consta em outro cliente: ' || coalesce((select nome from public.cmd_clientes where id = b.cliente_id), 'cód. ' || b.codparc)
                                 else 'consta ' || lower(case b.situacao when 'ESTOQUE' then 'no estoque' else 'em reforma' end) end;
    end if;
    if (select count(*) from public.cmd_oc_item_bens where item_id = it.id) >= it.qtd then
      raise exception 'o item "%" tem % unidade(s): plaquetas demais', it.descricao, it.qtd;
    end if;
    insert into public.cmd_oc_item_bens (ocorrencia_id, item_id, codprod, codbem, aviso) values (p_id, it.id, it.codprod, b.codbem, v_aviso);
    if v_aviso is not null then v_avisos := v_avisos || jsonb_build_object('codbem', b.codbem, 'aviso', v_aviso); end if;
  end loop;
  perform public.cmd_ocorrencia_evento(p_id, 'PLAQUETAS',
    'Plaquetas: ' || coalesce((select string_agg(codbem, ', ' order by codbem) from public.cmd_oc_item_bens where ocorrencia_id = p_id), 'nenhuma'));
  return v_avisos;
end $$;
revoke all on function public.cmd_oc_definir_bens(bigint, jsonb) from public, anon;
grant execute on function public.cmd_oc_definir_bens(bigint, jsonb) to authenticated;

-- Nota confirmada no Sankhya (chamada pela funcao de integracao): movimenta as plaquetas.
create or replace function public.cmd_oc_aplicar_nota(p_nota_id bigint, p_usuario text)
returns void language plpgsql security definer set search_path = public as $$
declare n record; o record; b record;
begin
  select * into n from public.cmd_oc_notas_sk where id = p_nota_id;
  select * into o from public.cmd_ocorrencias where id = n.ocorrencia_id;
  for b in select ib.*, it.condicao from public.cmd_oc_item_bens ib join public.cmd_ocorrencia_itens it on it.id = ib.item_id
            where ib.ocorrencia_id = n.ocorrencia_id
              and it.movimento = case n.movimento when 'REMESSA' then 'ENTREGAR' else 'RECOLHER' end loop
    if n.movimento = 'REMESSA' then
      update public.cmd_bens set situacao = 'CLIENTE', cliente_id = o.cliente_id, codparc = (select codparc from public.cmd_clientes where id = o.cliente_id),
             confirmado = true, ultima_nunota = n.nunota, ultima_data = public.cmd_hoje(), atualizado_em = now()
       where codprod = b.codprod and codbem = b.codbem;
      insert into public.cmd_bem_movimentos (codprod, codbem, tipo, ocorrencia_id, nunota, cliente_id, usuario)
      values (b.codprod, b.codbem, 'SAIDA', n.ocorrencia_id, n.nunota, o.cliente_id, p_usuario);
    else
      update public.cmd_bens set situacao = case when o.tipo = 'TROCA' or b.condicao = 'DEFEITO' then 'REFORMA' else 'ESTOQUE' end,
             cliente_id = null, codparc = null, confirmado = true, ultima_nunota = n.nunota, ultima_data = public.cmd_hoje(), atualizado_em = now()
       where codprod = b.codprod and codbem = b.codbem;
      insert into public.cmd_bem_movimentos (codprod, codbem, tipo, ocorrencia_id, nunota, cliente_id, usuario, observacao)
      values (b.codprod, b.codbem, 'RETORNO', n.ocorrencia_id, n.nunota, o.cliente_id, p_usuario,
              case when o.tipo = 'TROCA' or b.condicao = 'DEFEITO' then 'Recolhido para reforma' end);
    end if;
  end loop;
end $$;
revoke all on function public.cmd_oc_aplicar_nota(bigint, text) from public, anon, authenticated;
grant execute on function public.cmd_oc_aplicar_nota(bigint, text) to service_role;

-- Reforma concluida: a plaqueta volta a ficar disponivel.
create or replace function public.cmd_bem_liberar(p_codprod integer, p_codbem text, p_obs text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  update public.cmd_bens set situacao = 'ESTOQUE', confirmado = true, atualizado_em = now()
   where codprod = p_codprod and codbem = p_codbem and situacao = 'REFORMA';
  if not found then raise exception 'a plaqueta % nao esta em reforma', p_codbem; end if;
  insert into public.cmd_bem_movimentos (codprod, codbem, tipo, usuario, observacao)
  values (p_codprod, p_codbem, 'LIBERADO', public.cmd_nomusu(), coalesce(nullif(trim(p_obs), ''), 'Reforma concluída'));
end $$;
revoke all on function public.cmd_bem_liberar(integer, text, text) from public, anon;
grant execute on function public.cmd_bem_liberar(integer, text, text) to authenticated;

-- Correcao manual de onde a plaqueta esta (ex.: achada fisicamente em outro lugar).
create or replace function public.cmd_bem_ajustar(p_codprod integer, p_codbem text, p_situacao text, p_codparc integer, p_obs text)
returns void language plpgsql security definer set search_path = public as $$
declare v_cli bigint;
begin
  if not public.cmd_eh_aprovador() then raise exception 'so quem aprova comodatos pode ajustar plaquetas'; end if;
  if nullif(trim(p_obs), '') is null then raise exception 'informe o motivo do ajuste'; end if;
  if p_situacao not in ('ESTOQUE', 'CLIENTE', 'REFORMA') then raise exception 'situacao invalida'; end if;
  if p_situacao = 'CLIENTE' then
    if p_codparc is null then raise exception 'informe o cliente'; end if;
    v_cli := public.cmd_ut_cliente(p_codparc);
  end if;
  update public.cmd_bens set situacao = p_situacao, cliente_id = v_cli, codparc = case when p_situacao = 'CLIENTE' then p_codparc end,
         confirmado = true, atualizado_em = now()
   where codprod = p_codprod and codbem = p_codbem;
  if not found then raise exception 'plaqueta % nao encontrada', p_codbem; end if;
  insert into public.cmd_bem_movimentos (codprod, codbem, tipo, cliente_id, usuario, observacao)
  values (p_codprod, p_codbem, 'AJUSTE', v_cli, public.cmd_nomusu(), trim(p_obs));
end $$;
revoke all on function public.cmd_bem_ajustar(integer, text, text, integer, text) from public, anon;
grant execute on function public.cmd_bem_ajustar(integer, text, text, integer, text) to authenticated;

create or replace function public.cmd_oc_anexar(p_id bigint, p_tipo text, p_path text, p_nome text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if p_path not like 'ocorrencias/' || p_id || '/%' then raise exception 'arquivo invalido'; end if;
  insert into public.cmd_oc_anexos (ocorrencia_id, tipo, path, nome, criado_por) values (p_id, p_tipo, p_path, p_nome, public.cmd_nomusu())
  returning id into v_id;
  perform public.cmd_ocorrencia_evento(p_id, 'ANEXO', case p_tipo when 'TERMO' then 'Termo de comodato assinado anexado'
    when 'CANHOTO' then 'Canhoto da nota anexado' else 'Foto anexada' end);
  return v_id;
end $$;
revoke all on function public.cmd_oc_anexar(bigint, text, text, text) from public, anon;
grant execute on function public.cmd_oc_anexar(bigint, text, text, text) to authenticated;

-- ---------- views ----------
create view public.cmd_v_bens with (security_invoker = true) as
select b.*, coalesce(p.descricao, b.descricao) as produto, c.nome as cliente,
       (select count(*) from public.cmd_oc_item_bens ib join public.cmd_ocorrencias o on o.id = ib.ocorrencia_id
         where ib.codprod = b.codprod and ib.codbem = b.codbem and o.status in ('PENDENTE', 'AGENDADA', 'EXECUTADA')
           and not exists (select 1 from public.cmd_oc_notas_sk n where n.ocorrencia_id = o.id and n.status = 'CONFIRMADA')) as reservas
  from public.cmd_bens b
  left join public.cmd_produtos p on p.codprod = b.codprod
  left join public.cmd_clientes c on c.id = b.cliente_id;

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
                                        'itens', s.itens) order by s.id) as notas_sk
      from public.cmd_oc_notas_sk s where s.ocorrencia_id = o.id) ns on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('id', a.id, 'tipo', a.tipo, 'path', a.path, 'nome', a.nome, 'criado_por', a.criado_por,
                                        'criado_em', a.criado_em) order by a.id) as anexos
      from public.cmd_oc_anexos a where a.ocorrencia_id = o.id) ax on true;

revoke all on public.cmd_v_bens, public.cmd_v_ocorrencias from anon;
