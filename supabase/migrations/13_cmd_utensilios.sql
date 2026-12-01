-- Utensilios de padaria (formas, bandejas, talheres...): catalogo proprio ligado aos produtos do Sankhya,
-- recibos assinados lidos por IA e conferidos, notas de envio gerenciais (sem valor fiscal/financeiro),
-- estoque e saldo por loja.
--
-- Saldo na loja  = recibos conferidos (entrega +, devolucao -) + notas de envio emitidas (envio +, devolucao -)
-- Estoque        = compras do Sankhya dos produtos vinculados (desde cmd_config.ut_estoque_desde, x fator)
--                  + ajustes/contagens - notas de envio + notas de devolucao
-- Os recibos sao historico do que ja foi entregue: nao mexem no estoque.

insert into public.cmd_config (chave, valor) values ('ut_estoque_desde', '2026-12-01')
on conflict (chave) do nothing;

-- ---------- catalogo ----------
create table public.cmd_ut_categorias (
  id    bigint generated always as identity primary key,
  nome  text not null unique,
  ordem integer not null default 0
);
insert into public.cmd_ut_categorias (nome, ordem) values
  ('Formas', 1), ('Bandejas', 2), ('Talheres', 3), ('Pegadores', 4), ('Espátulas e pincéis', 5),
  ('Telas e assadeiras', 6), ('Cestos', 7), ('Outros', 99);

create table public.cmd_ut_itens (
  id           bigint generated always as identity primary key,
  categoria_id bigint references public.cmd_ut_categorias (id),
  nome         text not null,
  unidade      text not null default 'UN',
  ativo        boolean not null default true,
  observacao   text,
  criado_por   text,
  criado_em    timestamptz not null default now()
);
create unique index cmd_ut_itens_nome_uk on public.cmd_ut_itens (public.cmd_normaliza(nome));

-- Produtos do Sankhya (uso/consumo e imobilizado) para vincular ao catalogo, como no Estoque PI.
create table public.cmd_ut_sk_produtos (
  codprod       integer primary key,
  descrprod     text,
  codvol        text,
  codgrupoprod  integer,
  usoprod       text,
  ativo         text,
  item_id       bigint references public.cmd_ut_itens (id) on delete set null,
  fator         numeric not null default 1 check (fator > 0),
  ignorar       boolean not null default false,
  vinculado_por text,
  vinculado_em  timestamptz,
  atualizado_em timestamptz not null default now()
);
create index cmd_ut_sk_produtos_item_idx on public.cmd_ut_sk_produtos (item_id);

-- Textos lidos nos recibos ja ligados a um utensilio: a proxima leitura reconhece sozinha.
create table public.cmd_ut_apelidos (
  texto_norm    text primary key,
  item_id       bigint not null references public.cmd_ut_itens (id) on delete cascade,
  fator         numeric not null default 1 check (fator > 0),
  usos          integer not null default 1,
  criado_por    text,
  atualizado_em timestamptz not null default now()
);

create or replace function public.cmd_ut_norm(t text)
returns text language sql immutable set search_path = public as $$
  select trim(regexp_replace(public.cmd_normaliza(t), '[^A-Z0-9]+', ' ', 'g'))
$$;

-- ---------- recibos ----------
create table public.cmd_ut_recibos (
  id              bigint generated always as identity primary key,
  hash            text not null unique,
  arquivo         text not null,
  imagem_path     text,
  paginas         integer,
  status          text not null default 'LIDO' check (status in ('LIDO', 'CONFERIDO', 'DESCARTADO', 'ERRO')),
  tipo_documento  text check (tipo_documento in ('UTENSILIOS', 'EQUIPAMENTOS', 'DINHEIRO', 'OUTRO')),
  direcao         text not null default 'ENTREGA' check (direcao in ('ENTREGA', 'DEVOLUCAO')),
  data_recibo     date,
  loja_texto      text,
  cnpj            text,
  codparc         integer,
  cliente_id      bigint references public.cmd_clientes (id),
  valor_total     numeric,
  assinado        boolean,
  observacoes     text,
  leitura         jsonb,
  modelo          text,
  erro            text,
  motivo_descarte text,
  lido_por        text,
  lido_em         timestamptz,
  conferido_por   text,
  conferido_em    timestamptz,
  criado_em       timestamptz not null default now()
);
create index cmd_ut_recibos_status_idx on public.cmd_ut_recibos (status);
create index cmd_ut_recibos_cliente_idx on public.cmd_ut_recibos (cliente_id);

create table public.cmd_ut_recibo_itens (
  id         bigint generated always as identity primary key,
  recibo_id  bigint not null references public.cmd_ut_recibos (id) on delete cascade,
  ordem      integer not null default 0,
  descricao  text not null,
  qtd        numeric not null check (qtd > 0),
  unidade    text,
  valor_unit numeric,
  item_id    bigint references public.cmd_ut_itens (id),
  fator      numeric not null default 1 check (fator > 0),
  ignorar    boolean not null default false
);
create index cmd_ut_recibo_itens_rec_idx on public.cmd_ut_recibo_itens (recibo_id);

-- ---------- notas de envio gerenciais ----------
create sequence public.cmd_ut_envio_numero_seq;
create table public.cmd_ut_envios (
  id                  bigint generated always as identity primary key,
  numero              integer not null unique default nextval('public.cmd_ut_envio_numero_seq'),
  tipo                text not null default 'ENVIO' check (tipo in ('ENVIO', 'DEVOLUCAO')),
  cliente_id          bigint not null references public.cmd_clientes (id),
  data                date not null default public.cmd_hoje(),
  status              text not null default 'EMITIDO' check (status in ('EMITIDO', 'CANCELADO')),
  responsavel         text,
  observacao          text,
  criado_por          text,
  criado_em           timestamptz not null default now(),
  cancelado_por       text,
  cancelado_em        timestamptz,
  motivo_cancelamento text
);
create index cmd_ut_envios_cliente_idx on public.cmd_ut_envios (cliente_id);

create table public.cmd_ut_envio_itens (
  id         bigint generated always as identity primary key,
  envio_id   bigint not null references public.cmd_ut_envios (id) on delete cascade,
  item_id    bigint not null references public.cmd_ut_itens (id),
  qtd        numeric not null check (qtd > 0),
  observacao text
);
create index cmd_ut_envio_itens_env_idx on public.cmd_ut_envio_itens (envio_id);

-- ---------- estoque ----------
create table public.cmd_ut_ajustes (
  id         bigint generated always as identity primary key,
  item_id    bigint not null references public.cmd_ut_itens (id),
  qtd        numeric not null check (qtd <> 0),
  data       date not null default public.cmd_hoje(),
  motivo     text not null,
  criado_por text,
  criado_em  timestamptz not null default now()
);

-- Compras do Sankhya dos produtos vinculados (copiadas pela cmd-sync-sankhya).
create table public.cmd_ut_sk_entradas (
  nunota     bigint not null,
  sequencia  integer not null,
  codprod    integer not null,
  numnota    bigint,
  codtipoper integer,
  dtneg      date,
  codparc    integer,
  nomeparc   text,
  qtd        numeric not null,
  primary key (nunota, sequencia)
);

-- ---------- acesso: leitura so para quem entrou pelo Sankhya ----------
do $$
declare t text;
begin
  foreach t in array array['cmd_ut_categorias', 'cmd_ut_itens', 'cmd_ut_sk_produtos', 'cmd_ut_apelidos', 'cmd_ut_recibos',
                           'cmd_ut_recibo_itens', 'cmd_ut_envios', 'cmd_ut_envio_itens', 'cmd_ut_ajustes', 'cmd_ut_sk_entradas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.cmd_tem_acesso())', t || '_ler', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;
revoke all on sequence public.cmd_ut_envio_numero_seq from anon, authenticated;

-- ---------- views ----------
create view public.cmd_v_ut_itens with (security_invoker = true) as
select i.id, i.nome, i.unidade, i.ativo, i.observacao, i.categoria_id, c.nome as categoria, coalesce(c.ordem, 999) as categoria_ordem,
       coalesce((select jsonb_agg(jsonb_build_object('codprod', p.codprod, 'descrprod', p.descrprod, 'fator', p.fator) order by p.codprod)
                   from public.cmd_ut_sk_produtos p where p.item_id = i.id and not p.ignorar), '[]') as produtos_sankhya
  from public.cmd_ut_itens i left join public.cmd_ut_categorias c on c.id = i.categoria_id;

create view public.cmd_v_ut_mov_lojas with (security_invoker = true) as
select r.cliente_id, ri.item_id, r.data_recibo as data, 'RECIBO'::text as origem, r.id as ref_id, r.arquivo as documento,
       ri.qtd * ri.fator * case r.direcao when 'ENTREGA' then 1 else -1 end as qtd
  from public.cmd_ut_recibos r join public.cmd_ut_recibo_itens ri on ri.recibo_id = r.id
 where r.status = 'CONFERIDO' and r.tipo_documento = 'UTENSILIOS' and r.cliente_id is not null
   and ri.item_id is not null and not ri.ignorar
union all
select e.cliente_id, ei.item_id, e.data, 'ENVIO'::text, e.id, 'Nota de ' || lower(e.tipo) || ' nº ' || e.numero,
       ei.qtd * case e.tipo when 'ENVIO' then 1 else -1 end
  from public.cmd_ut_envios e join public.cmd_ut_envio_itens ei on ei.envio_id = e.id
 where e.status = 'EMITIDO';

create view public.cmd_v_ut_saldo_lojas with (security_invoker = true) as
select m.cliente_id, c.nome as cliente, c.codparc, m.item_id, i.nome as item, cat.nome as categoria,
       sum(m.qtd) as saldo, max(m.data) as ultima_movimentacao, count(*) as movimentos
  from public.cmd_v_ut_mov_lojas m
  join public.cmd_clientes c on c.id = m.cliente_id
  join public.cmd_ut_itens i on i.id = m.item_id
  left join public.cmd_ut_categorias cat on cat.id = i.categoria_id
 group by m.cliente_id, c.nome, c.codparc, m.item_id, i.nome, cat.nome;

create view public.cmd_v_ut_estoque with (security_invoker = true) as
with desde as (select coalesce(nullif((select valor from public.cmd_config where chave = 'ut_estoque_desde'), '')::date, date '2026-12-01') as d),
compras as (
  select p.item_id, sum(e.qtd * p.fator) as qtd
    from public.cmd_ut_sk_entradas e join public.cmd_ut_sk_produtos p on p.codprod = e.codprod
   where p.item_id is not null and not p.ignorar and e.dtneg >= (select d from desde)
   group by p.item_id),
ajustes as (select item_id, sum(qtd) as qtd from public.cmd_ut_ajustes group by item_id),
envios as (
  select ei.item_id, sum(ei.qtd) filter (where e.tipo = 'ENVIO') as enviado, sum(ei.qtd) filter (where e.tipo = 'DEVOLUCAO') as devolvido
    from public.cmd_ut_envios e join public.cmd_ut_envio_itens ei on ei.envio_id = e.id
   where e.status = 'EMITIDO' group by ei.item_id),
lojas as (select item_id, sum(saldo) filter (where saldo > 0) as qtd from public.cmd_v_ut_saldo_lojas group by item_id)
select i.id as item_id, i.nome as item, cat.nome as categoria, coalesce(cat.ordem, 999) as categoria_ordem, i.ativo,
       coalesce(c.qtd, 0) as compras, coalesce(a.qtd, 0) as ajustes,
       coalesce(v.enviado, 0) as enviado, coalesce(v.devolvido, 0) as devolvido,
       coalesce(c.qtd, 0) + coalesce(a.qtd, 0) - coalesce(v.enviado, 0) + coalesce(v.devolvido, 0) as estoque,
       coalesce(l.qtd, 0) as nas_lojas
  from public.cmd_ut_itens i
  left join public.cmd_ut_categorias cat on cat.id = i.categoria_id
  left join compras c on c.item_id = i.id
  left join ajustes a on a.item_id = i.id
  left join envios v on v.item_id = i.id
  left join lojas l on l.item_id = i.id;

create view public.cmd_v_ut_recibos with (security_invoker = true) as
select r.id, r.hash, r.arquivo, r.imagem_path, r.paginas, r.status, r.tipo_documento, r.direcao, r.data_recibo,
       r.loja_texto, r.cnpj, r.codparc, r.cliente_id, coalesce(c.nome, p.nomeparc) as cliente, r.valor_total, r.assinado,
       r.observacoes, r.modelo, r.erro, r.motivo_descarte, r.lido_em, r.conferido_por, r.conferido_em,
       coalesce((select jsonb_agg(jsonb_build_object('id', ri.id, 'descricao', ri.descricao, 'qtd', ri.qtd, 'unidade', ri.unidade,
                   'valor_unit', ri.valor_unit, 'item_id', ri.item_id, 'fator', ri.fator, 'ignorar', ri.ignorar) order by ri.ordem, ri.id)
                   from public.cmd_ut_recibo_itens ri where ri.recibo_id = r.id), '[]') as itens,
       (r.tipo_documento = 'UTENSILIOS' and r.codparc is not null
        and not exists (select 1 from public.cmd_ut_recibo_itens ri where ri.recibo_id = r.id and ri.item_id is null and not ri.ignorar)
        and exists (select 1 from public.cmd_ut_recibo_itens ri where ri.recibo_id = r.id)) as completo
  from public.cmd_ut_recibos r
  left join public.cmd_clientes c on c.id = r.cliente_id
  left join public.cmd_parceiros_sankhya p on p.codparc = r.codparc;

create view public.cmd_v_ut_envios with (security_invoker = true) as
select e.*, c.nome as cliente, c.codparc, p.cgc_cpf as cnpj,
       coalesce((select jsonb_agg(jsonb_build_object('item_id', ei.item_id, 'item', i.nome, 'unidade', i.unidade, 'qtd', ei.qtd, 'observacao', ei.observacao) order by ei.id)
                   from public.cmd_ut_envio_itens ei join public.cmd_ut_itens i on i.id = ei.item_id where ei.envio_id = e.id), '[]') as itens
  from public.cmd_ut_envios e
  join public.cmd_clientes c on c.id = e.cliente_id
  left join public.cmd_parceiros_sankhya p on p.codparc = c.codparc;

do $$
declare v text;
begin
  foreach v in array array['cmd_v_ut_itens', 'cmd_v_ut_mov_lojas', 'cmd_v_ut_saldo_lojas', 'cmd_v_ut_estoque', 'cmd_v_ut_recibos', 'cmd_v_ut_envios'] loop
    execute format('revoke all on public.%I from anon', v);
  end loop;
end $$;

-- ---------- funcoes ----------
-- Cliente do sistema para um parceiro do Sankhya (cria se ainda nao existe). Uso interno.
create or replace function public.cmd_ut_cliente(p_codparc integer)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_nome text; v_cnpj text;
begin
  if p_codparc is null then return null; end if;
  select id into v_id from public.cmd_clientes where codparc = p_codparc;
  if v_id is not null then return v_id; end if;
  select coalesce(nomeparc, razaosocial), cgc_cpf into v_nome, v_cnpj from public.cmd_parceiros_sankhya where codparc = p_codparc;
  if v_nome is null then raise exception 'parceiro % nao encontrado no Sankhya', p_codparc; end if;
  insert into public.cmd_clientes (codparc, nome, cnpj_cpf) values (p_codparc, v_nome, v_cnpj) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.cmd_ut_cliente(integer) from public, anon, authenticated;

create or replace function public.cmd_ut_item_salvar(p jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint := nullif(p->>'id', '')::bigint; v_cat bigint := nullif(p->>'categoria_id', '')::bigint;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if nullif(trim(p->>'nome'), '') is null then raise exception 'informe o nome do utensilio'; end if;
  if v_cat is null and nullif(trim(p->>'categoria'), '') is not null then
    select id into v_cat from public.cmd_ut_categorias where public.cmd_normaliza(nome) = public.cmd_normaliza(p->>'categoria');
    if v_cat is null then
      insert into public.cmd_ut_categorias (nome, ordem) values (trim(p->>'categoria'), 50) returning id into v_cat;
    end if;
  end if;
  if v_id is null then
    insert into public.cmd_ut_itens (categoria_id, nome, unidade, ativo, observacao, criado_por)
    values (v_cat, upper(trim(p->>'nome')), coalesce(nullif(upper(trim(p->>'unidade')), ''), 'UN'), coalesce((p->>'ativo')::boolean, true),
            nullif(trim(p->>'observacao'), ''), public.cmd_nomusu())
    returning id into v_id;
  else
    update public.cmd_ut_itens set categoria_id = v_cat, nome = upper(trim(p->>'nome')),
           unidade = coalesce(nullif(upper(trim(p->>'unidade')), ''), 'UN'), ativo = coalesce((p->>'ativo')::boolean, true),
           observacao = nullif(trim(p->>'observacao'), '')
     where id = v_id;
    if not found then raise exception 'utensilio % nao encontrado', v_id; end if;
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'ja existe um utensilio com o nome %', upper(trim(p->>'nome'));
end $$;
revoke all on function public.cmd_ut_item_salvar(jsonb) from public, anon;
grant execute on function public.cmd_ut_item_salvar(jsonb) to authenticated;

create or replace function public.cmd_ut_produto_vincular(p_codprod integer, p_item_id bigint, p_fator numeric default 1, p_ignorar boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  update public.cmd_ut_sk_produtos
     set item_id = case when p_ignorar then null else p_item_id end, fator = coalesce(nullif(p_fator, 0), 1),
         ignorar = coalesce(p_ignorar, false), vinculado_por = public.cmd_nomusu(), vinculado_em = now()
   where codprod = p_codprod;
  if not found then raise exception 'produto % nao esta na lista do Sankhya (sincronize)', p_codprod; end if;
end $$;
revoke all on function public.cmd_ut_produto_vincular(integer, bigint, numeric, boolean) from public, anon;
grant execute on function public.cmd_ut_produto_vincular(integer, bigint, numeric, boolean) to authenticated;

-- Grava a conferencia de um recibo: tipo, loja, data e cada item ligado ao catalogo.
-- p: {id, tipo_documento, direcao, data_recibo, codparc, itens: [{descricao, qtd, item_id, fator, ignorar}]}
create or replace function public.cmd_ut_recibo_conferir(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_id bigint := (p->>'id')::bigint; v_tipo text := coalesce(nullif(p->>'tipo_documento', ''), 'UTENSILIOS');
        v_codparc integer := nullif(p->>'codparc', '')::integer; v_cli bigint; r jsonb; v_ordem int := 0;
        v_item bigint; v_ign boolean; v_fator numeric; v_user text := public.cmd_nomusu();
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if not exists (select 1 from public.cmd_ut_recibos where id = v_id) then raise exception 'recibo % nao encontrado', v_id; end if;
  if v_tipo = 'UTENSILIOS' then
    if v_codparc is null then raise exception 'escolha a loja do recibo'; end if;
    v_cli := public.cmd_ut_cliente(v_codparc);
  elsif v_codparc is not null then
    v_cli := public.cmd_ut_cliente(v_codparc);
  end if;

  delete from public.cmd_ut_recibo_itens where recibo_id = v_id;
  for r in select * from jsonb_array_elements(coalesce(p->'itens', '[]')) loop
    if nullif(trim(r->>'descricao'), '') is null or coalesce(nullif(r->>'qtd', '')::numeric, 0) <= 0 then continue; end if;
    v_item := nullif(r->>'item_id', '')::bigint;
    v_ign := coalesce((r->>'ignorar')::boolean, false);
    v_fator := coalesce(nullif(r->>'fator', '')::numeric, 1);
    if v_tipo = 'UTENSILIOS' and v_item is null and not v_ign then
      raise exception 'ligue o item "%" a um utensilio do cadastro (ou marque para ignorar)', r->>'descricao';
    end if;
    v_ordem := v_ordem + 1;
    insert into public.cmd_ut_recibo_itens (recibo_id, ordem, descricao, qtd, unidade, valor_unit, item_id, fator, ignorar)
    values (v_id, v_ordem, trim(r->>'descricao'), (r->>'qtd')::numeric, nullif(r->>'unidade', ''), nullif(r->>'valor_unit', '')::numeric,
            case when v_ign then null else v_item end, v_fator, v_ign);
    if v_item is not null and not v_ign then
      insert into public.cmd_ut_apelidos (texto_norm, item_id, fator, usos, criado_por)
      values (public.cmd_ut_norm(r->>'descricao'), v_item, v_fator, 1, v_user)
      on conflict (texto_norm) do update set item_id = excluded.item_id, fator = excluded.fator,
        usos = cmd_ut_apelidos.usos + 1, atualizado_em = now();
    end if;
  end loop;

  update public.cmd_ut_recibos set
    status = 'CONFERIDO', tipo_documento = v_tipo, direcao = coalesce(nullif(p->>'direcao', ''), 'ENTREGA'),
    data_recibo = nullif(p->>'data_recibo', '')::date, codparc = v_codparc, cliente_id = v_cli,
    conferido_por = v_user, conferido_em = now(), motivo_descarte = null
  where id = v_id;
end $$;
revoke all on function public.cmd_ut_recibo_conferir(jsonb) from public, anon;
grant execute on function public.cmd_ut_recibo_conferir(jsonb) to authenticated;

create or replace function public.cmd_ut_recibo_status(p_id bigint, p_status text, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if p_status not in ('LIDO', 'DESCARTADO') then raise exception 'status invalido: %', p_status; end if;
  if p_status = 'DESCARTADO' and nullif(trim(p_motivo), '') is null then raise exception 'informe o motivo'; end if;
  update public.cmd_ut_recibos set status = p_status, motivo_descarte = case when p_status = 'DESCARTADO' then trim(p_motivo) end,
         conferido_por = case when p_status = 'DESCARTADO' then public.cmd_nomusu() end,
         conferido_em = case when p_status = 'DESCARTADO' then now() end
   where id = p_id;
end $$;
revoke all on function public.cmd_ut_recibo_status(bigint, text, text) from public, anon;
grant execute on function public.cmd_ut_recibo_status(bigint, text, text) to authenticated;

-- Confirma de uma vez os recibos lidos que ja estao completos (loja identificada e todos os itens ligados).
create or replace function public.cmd_ut_recibos_confirmar_completos()
returns integer language plpgsql security definer set search_path = public as $$
declare v_qtd int := 0; r record;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  for r in select id, codparc from public.cmd_v_ut_recibos where status = 'LIDO' and completo loop
    update public.cmd_ut_recibos set status = 'CONFERIDO', cliente_id = public.cmd_ut_cliente(r.codparc),
           conferido_por = public.cmd_nomusu(), conferido_em = now()
     where id = r.id;
    v_qtd := v_qtd + 1;
  end loop;
  return v_qtd;
end $$;
revoke all on function public.cmd_ut_recibos_confirmar_completos() from public, anon;
grant execute on function public.cmd_ut_recibos_confirmar_completos() to authenticated;

-- Emite a nota de envio (ou de devolucao) gerencial. Devolve o numero.
-- p: {tipo, codparc, data, responsavel, observacao, itens: [{item_id, qtd, observacao}]}
create or replace function public.cmd_ut_envio_emitir(p jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_num int; v_cli bigint; r jsonb; v_qtd int := 0;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  v_cli := coalesce(nullif(p->>'cliente_id', '')::bigint, public.cmd_ut_cliente(nullif(p->>'codparc', '')::integer));
  if v_cli is null then raise exception 'escolha a loja'; end if;
  insert into public.cmd_ut_envios (tipo, cliente_id, data, responsavel, observacao, criado_por)
  values (coalesce(nullif(p->>'tipo', ''), 'ENVIO'), v_cli, coalesce(nullif(p->>'data', '')::date, public.cmd_hoje()),
          nullif(upper(trim(p->>'responsavel')), ''), nullif(trim(p->>'observacao'), ''), public.cmd_nomusu())
  returning id, numero into v_id, v_num;
  for r in select * from jsonb_array_elements(coalesce(p->'itens', '[]')) loop
    if nullif(r->>'item_id', '') is null or coalesce(nullif(r->>'qtd', '')::numeric, 0) <= 0 then continue; end if;
    insert into public.cmd_ut_envio_itens (envio_id, item_id, qtd, observacao)
    values (v_id, (r->>'item_id')::bigint, (r->>'qtd')::numeric, nullif(trim(r->>'observacao'), ''));
    v_qtd := v_qtd + 1;
  end loop;
  if v_qtd = 0 then raise exception 'inclua pelo menos um utensilio'; end if;
  return v_num;
end $$;
revoke all on function public.cmd_ut_envio_emitir(jsonb) from public, anon;
grant execute on function public.cmd_ut_envio_emitir(jsonb) to authenticated;

create or replace function public.cmd_ut_envio_cancelar(p_id bigint, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if nullif(trim(p_motivo), '') is null then raise exception 'informe o motivo do cancelamento'; end if;
  update public.cmd_ut_envios set status = 'CANCELADO', cancelado_por = public.cmd_nomusu(), cancelado_em = now(),
         motivo_cancelamento = trim(p_motivo)
   where id = p_id and status = 'EMITIDO';
  if not found then raise exception 'nota nao encontrada ou ja cancelada'; end if;
end $$;
revoke all on function public.cmd_ut_envio_cancelar(bigint, text) from public, anon;
grant execute on function public.cmd_ut_envio_cancelar(bigint, text) to authenticated;

-- Ajuste de estoque (contagem inicial, perda, compra fora do Sankhya...). qtd com sinal.
create or replace function public.cmd_ut_ajuste(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  if nullif(trim(p->>'motivo'), '') is null then raise exception 'informe o motivo do ajuste'; end if;
  insert into public.cmd_ut_ajustes (item_id, qtd, data, motivo, criado_por)
  values ((p->>'item_id')::bigint, (p->>'qtd')::numeric, coalesce(nullif(p->>'data', '')::date, public.cmd_hoje()),
          trim(p->>'motivo'), public.cmd_nomusu());
end $$;
revoke all on function public.cmd_ut_ajuste(jsonb) from public, anon;
grant execute on function public.cmd_ut_ajuste(jsonb) to authenticated;

-- Imagens dos recibos: bucket privado, leitura so para quem tem acesso aos comodatos.
insert into storage.buckets (id, name, public) values ('cmd-recibos', 'cmd-recibos', false) on conflict (id) do nothing;
create policy cmd_recibos_ler on storage.objects for select to authenticated
  using (bucket_id = 'cmd-recibos' and public.cmd_tem_acesso());

-- Nome e CNPJ das lojas nas views (recibos e notas de envio).
create policy cmd_parceiros_sankhya_ler on public.cmd_parceiros_sankhya for select to authenticated using (public.cmd_tem_acesso());
