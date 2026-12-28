-- Utensilios passam a ser os proprios produtos do Sankhya: ninguem precisa cadastrar e vincular na mao.
-- * cmd_ut_itens.codprod = produto do Sankhya que e o utensilio. Marcar um produto como utensilio cria o item sozinho.
-- * Os utensilios que nao existem no Sankhya (forma tabuleiro, n18 magico, marcador de torta...) ficam com codprod nulo.
-- * Regras (cmd_ut_regras) casam as descricoes lidas nos recibos com o utensilio; kits (cmd_ut_kits) sao desmontados em pecas.
-- * cmd_ut_processar_recibo roda depois de cada leitura e foi aplicada nos recibos ja lidos.

alter table public.cmd_ut_itens add column if not exists codprod integer unique;

-- Categoria pelo nome.
create or replace function public.cmd_ut_categoria_palpite(p_texto text)
returns bigint language sql stable set search_path = public as $$
  select id from public.cmd_ut_categorias where nome = (
    select case
      when t ~ '(^| )(FORMA|FORMAS|FORMINHA|TABULEIRO|ASSADEIRA)( |$)' then 'Formas'
      when t ~ '(^| )BANDE' then 'Bandejas'
      when t ~ '(^| )(TALHER|TALHERES|GARFO|GARFOS|FACA|FACAS|COLHER|COLHERES)( |$)' then 'Talheres'
      when t ~ '(^| )(PEGADOR|PEGADORES|PINCA)( |$)' then 'Pegadores'
      when t ~ '(^| )(ESPATULA|ESPATULAS|PINCEL)( |$)' then 'Espátulas e pincéis'
      when t ~ '(^| )(TELA|TELAS|GRADE)( |$)' then 'Telas e assadeiras'
      when t ~ '(^| )CESTO' then 'Cestos'
      else 'Outros' end
    from (select public.cmd_ut_norm(p_texto) as t) x)
$$;

-- Utensilio de um produto do Sankhya (cria na primeira vez). Uso interno e pela tela.
create or replace function public.cmd_ut_item_do_produto(p_codprod integer)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint; p record;
begin
  if auth.uid() is not null and not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select * into p from public.cmd_ut_sk_produtos where codprod = p_codprod;
  if not found then raise exception 'produto % nao esta na lista do Sankhya', p_codprod; end if;
  if p.item_id is not null and not p.ignorar then return p.item_id; end if;
  select id into v_id from public.cmd_ut_itens where codprod = p_codprod;
  if v_id is null then
    insert into public.cmd_ut_itens (categoria_id, nome, unidade, codprod, criado_por)
    values (public.cmd_ut_categoria_palpite(p.descrprod), upper(trim(p.descrprod)), coalesce(nullif(upper(trim(p.codvol)), ''), 'UN'),
            p_codprod, coalesce(public.cmd_nomusu(), 'SISTEMA'))
    on conflict do nothing
    returning id into v_id;
    if v_id is null then -- ja existe utensilio com o mesmo nome: usa ele
      select id into v_id from public.cmd_ut_itens where public.cmd_normaliza(nome) = public.cmd_normaliza(p.descrprod);
      update public.cmd_ut_itens set codprod = coalesce(codprod, p_codprod) where id = v_id;
    end if;
  end if;
  update public.cmd_ut_sk_produtos set item_id = v_id, fator = 1, ignorar = false,
         vinculado_por = coalesce(public.cmd_nomusu(), 'SISTEMA'), vinculado_em = now()
   where codprod = p_codprod;
  return v_id;
end $$;
revoke all on function public.cmd_ut_item_do_produto(integer) from public, anon;
grant execute on function public.cmd_ut_item_do_produto(integer) to authenticated, service_role;

-- Desmarca um produto do Sankhya como utensilio. O utensilio some se nunca foi usado.
create or replace function public.cmd_ut_produto_desmarcar(p_codprod integer)
returns void language plpgsql security definer set search_path = public as $$
declare v_item bigint;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  select item_id into v_item from public.cmd_ut_sk_produtos where codprod = p_codprod;
  update public.cmd_ut_sk_produtos set item_id = null, ignorar = false, vinculado_por = public.cmd_nomusu(), vinculado_em = now()
   where codprod = p_codprod;
  if v_item is not null
     and not exists (select 1 from public.cmd_ut_sk_produtos where item_id = v_item)
     and not exists (select 1 from public.cmd_ut_recibo_itens where item_id = v_item)
     and not exists (select 1 from public.cmd_ut_envio_itens where item_id = v_item)
     and not exists (select 1 from public.cmd_ut_ajustes where item_id = v_item) then
    delete from public.cmd_ut_apelidos where item_id = v_item;
    delete from public.cmd_ut_itens where id = v_item;
  elsif v_item is not null then
    update public.cmd_ut_itens set codprod = null where id = v_item and codprod = p_codprod;
  end if;
end $$;
revoke all on function public.cmd_ut_produto_desmarcar(integer) from public, anon;
grant execute on function public.cmd_ut_produto_desmarcar(integer) to authenticated;

-- ---------- regras de leitura ----------
create table public.cmd_ut_regras (
  id      bigint generated always as identity primary key,
  ordem   integer not null,
  padrao  text not null,                 -- expressao regular sobre cmd_ut_norm(descricao)
  item_id bigint not null references public.cmd_ut_itens (id) on delete cascade,
  fator   numeric not null default 1
);
create table public.cmd_ut_kits (
  id          bigint generated always as identity primary key,
  ordem       integer not null,
  padrao      text not null,
  componentes jsonb not null             -- [{item_id, qtd}] por kit
);
alter table public.cmd_ut_regras enable row level security;
alter table public.cmd_ut_kits enable row level security;
create policy cmd_ut_regras_ler on public.cmd_ut_regras for select to authenticated using (public.cmd_tem_acesso());
create policy cmd_ut_kits_ler on public.cmd_ut_kits for select to authenticated using (public.cmd_tem_acesso());
revoke all on public.cmd_ut_regras, public.cmd_ut_kits from anon;

-- Utensilio para um texto lido: primeiro o que ja foi conferido (apelidos), depois as regras.
create or replace function public.cmd_ut_casar(p_texto text, out item_id bigint, out fator numeric)
language sql stable set search_path = public as $$
  select x.item_id, x.fator from (
    select a.item_id, a.fator, 0 as o, 0 as ordem from public.cmd_ut_apelidos a where a.texto_norm = public.cmd_ut_norm(p_texto)
    union all
    select r.item_id, r.fator, 1, r.ordem from public.cmd_ut_regras r where public.cmd_ut_norm(p_texto) ~ r.padrao
  ) x order by x.o, x.ordem limit 1
$$;

-- Desmonta kits e liga os itens ainda sem utensilio. Devolve quantos itens ficaram sem utensilio.
create or replace function public.cmd_ut_processar_recibo(p_id bigint)
returns integer language plpgsql security definer set search_path = public as $$
declare it record; k record; c jsonb; v_ordem int; v_falta int;
begin
  for it in select ri.* from public.cmd_ut_recibo_itens ri where ri.recibo_id = p_id and ri.item_id is null and not ri.ignorar loop
    select * into k from public.cmd_ut_kits kk where public.cmd_ut_norm(it.descricao) ~ kk.padrao order by kk.ordem limit 1;
    if found then
      v_ordem := it.ordem * 10;
      for c in select * from jsonb_array_elements(k.componentes) loop
        v_ordem := v_ordem + 1;
        insert into public.cmd_ut_recibo_itens (recibo_id, ordem, descricao, qtd, unidade, item_id, fator)
        select p_id, v_ordem, 'Do kit: ' || i.nome, it.qtd * (c->>'qtd')::numeric, i.unidade, i.id, 1
          from public.cmd_ut_itens i where i.id = (c->>'item_id')::bigint;
      end loop;
      delete from public.cmd_ut_recibo_itens where id = it.id;
    end if;
  end loop;

  update public.cmd_ut_recibo_itens ri set item_id = m.item_id, fator = m.fator
    from (select r2.id, (public.cmd_ut_casar(r2.descricao)).* from public.cmd_ut_recibo_itens r2
           where r2.recibo_id = p_id and r2.item_id is null and not r2.ignorar) m
   where ri.id = m.id and m.item_id is not null;

  select count(*) into v_falta from public.cmd_ut_recibo_itens where recibo_id = p_id and item_id is null and not ignorar;
  return v_falta;
end $$;
revoke all on function public.cmd_ut_processar_recibo(bigint) from public, anon;
grant execute on function public.cmd_ut_processar_recibo(bigint) to authenticated, service_role;

-- ---------- utensilios iniciais ----------
-- Produtos do Sankhya que sao utensilios de padaria/loja (aparecem nos recibos).
do $$
declare c integer;
begin
  foreach c in array array[9819, 20020, 11290, 20021, 10652, 10362, 1726, 20374, 9150, 6233, 11464, 9950, 9784, 9131, 7303,
                           7716, 9733, 9629, 7700, 8705, 8706, 8720, 11465, 11566, 10560, 10261, 10121, 7715, 7717, 10821,
                           8836, 7713, 7879, 7880, 9725, 6154, 9260, 9261, 8835, 10631, 11075] loop
    if exists (select 1 from public.cmd_ut_sk_produtos where codprod = c) then perform public.cmd_ut_item_do_produto(c); end if;
  end loop;
end $$;

-- Utensilios que nao existem no Sankhya.
insert into public.cmd_ut_itens (categoria_id, nome, unidade, criado_por)
select public.cmd_ut_categoria_palpite(n), n, 'UN', 'SISTEMA' from unnest(array[
  'FORMA Nº18 BOLO MÁGICO', 'FORMA Nº10 PUDIM', 'FORMA TABULEIRO', 'FORMA TORTA FOLHADA', 'FORMA COSTELA DE ADÃO',
  'MARCADOR DE TORTA GRANDE', 'MARCADOR DE TORTA PEQUENO', 'BORRIFADOR / PULVERIZADOR', 'PLAQUINHAS DE IDENTIFICAÇÃO DE PRODUTOS',
  'SUPORTE DE ACRÍLICO PARA PLAQUINHAS', 'BISTURI PARA CORTE DE PÃO', 'CAIXA BRANCA VAZADA PARA TRANSPORTE DE PÃO',
  'BANDEJA PLUS BRANCA', 'PENEIRA', 'RALADOR']) n
on conflict do nothing;

-- Regras (ordem importa: a primeira que casar vale). Codigo do Sankhya ou nome do utensilio sem codigo.
create temp table _r (ordem int, padrao text, codprod int, nome text) on commit drop;
insert into _r values
  (10,  '(^| )COSTELA( |$)', null, 'FORMA COSTELA DE ADÃO'),
  (20,  'TORTA FOLHADA', null, 'FORMA TORTA FOLHADA'),
  (30,  'MARCADO.*TORTA.*( G( |$)|GRANDE)', null, 'MARCADOR DE TORTA GRANDE'),
  (40,  'MARCADO.*TORTA.*( P( |$)|PEQUEN)', null, 'MARCADOR DE TORTA PEQUENO'),
  (50,  'CUPCAKE|CUP CAKE|QUEIJADINHA', 11290, null),
  (60,  '^FORMA.*(EMPADA|EMPATO)', 20021, null),
  (70,  '^FORMA.*INGLES', 20020, null),
  (80,  '^FORMA.*(TABULEIRO|TABOLEIRO)', null, 'FORMA TABULEIRO'),
  (90,  '^FORMA.*( 18( |$)|18CM)', null, 'FORMA Nº18 BOLO MÁGICO'),
  (100, '^FORMA.*( 12( |$)|MONO)', 9819, null),
  (110, '^FORMA.*MAGICO', null, 'FORMA Nº18 BOLO MÁGICO'),
  (120, '^FORMA.*( 10( |$)|PUDIM)', null, 'FORMA Nº10 PUDIM'),
  (130, '^ASSADEIRA RETANGULAR', 10362, null),
  (140, '^TELAS?( DE| PARA)?( PAO)? SOVADO', 1726, null),
  (150, '^TELAS?( DE)? CARIOCA', 20374, null),
  (160, '^BANDE?I?JAS?.*PLUS', null, 'BANDEJA PLUS BRANCA'),
  (170, '^BANDE?I?JAS?.*(INOX|BRINOX|32X15)', 9150, null),
  (180, '^PEGADOR', 9784, null),
  (190, 'PILOT|PINCEU', 7303, null),
  (200, '^PINCEL', 9131, null),
  (210, '^ESPATULA.*BOLO', 7716, null),
  (220, '^ESPATULAS?( |$)', 9733, null),
  (230, '^FACA.*(PAO|SERRA)|^SERRA DE PAO|^FACA COOK', 7700, null),
  (240, '^FACA CHURRASCO', 8705, null),
  (250, '^(GARFO|GARFOS|FARFO)( |$)', 8706, null),
  (260, '^COLHER(ES)?( |$)(?!.*PROFISSIONAL)', 8720, null),
  (270, '^TALHERES', 11566, null),
  (280, 'PORTA TALHERES|ORGANIZADORA TALHERES', 10560, null),
  (290, '^CONCHA', 10261, null),
  (300, '^ESCUMADEIRA', 10121, null),
  (310, '^TABUA', 7715, null),
  (320, 'CORTADOR DE PIZZA', 7717, null),
  (330, 'PRATO.*BOLO', 8836, null),
  (340, '^PRATO SOBREMESA', 7713, null),
  (350, 'LUVA GRAFATEX', 6154, null),
  (360, 'BIOPRATIK.*ORGANIZADORA|ORGANIZADORA BIOPRATIK', 9261, null),
  (370, 'CAIXA BIOPRATIKA C TAMPA', 9260, null),
  (380, 'PANELA DE PRESSAO', 10631, null),
  (390, 'BORRIFADOR|BURIFADO|PULVERIZADOR', null, 'BORRIFADOR / PULVERIZADOR'),
  (400, 'SUPORTE.*PLAQUINHAS', null, 'SUPORTE DE ACRÍLICO PARA PLAQUINHAS'),
  (410, 'PLAQUINHAS|PLACAS? DE (IDENTIFICACAO|PRECO|ALERGENICOS)', null, 'PLAQUINHAS DE IDENTIFICAÇÃO DE PRODUTOS'),
  (420, 'BISTURI|GILETE', null, 'BISTURI PARA CORTE DE PÃO'),
  (430, '^CAIXAS?.*(TRANSPORT|VAZADA)', null, 'CAIXA BRANCA VAZADA PARA TRANSPORTE DE PÃO'),
  (440, '^PENEIRA', null, 'PENEIRA'),
  (450, '^RALAD', null, 'RALADOR');
insert into public.cmd_ut_regras (ordem, padrao, item_id)
select r.ordem, r.padrao, coalesce((select p.item_id from public.cmd_ut_sk_produtos p where p.codprod = r.codprod),
                                   (select i.id from public.cmd_ut_itens i where i.nome = r.nome))
  from _r r
 where coalesce((select p.item_id from public.cmd_ut_sk_produtos p where p.codprod = r.codprod),
                (select i.id from public.cmd_ut_itens i where i.nome = r.nome)) is not null;

-- Kits: o kit de formas e sempre 1 marcador G + 1 P + 2 torta folhada + 2 costela de adao + 5 bolo ingles.
insert into public.cmd_ut_kits (ordem, padrao, componentes)
select 10, '^KIT FORMAS', jsonb_build_array(
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'MARCADOR DE TORTA GRANDE'), 'qtd', 1),
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'MARCADOR DE TORTA PEQUENO'), 'qtd', 1),
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'FORMA TORTA FOLHADA'), 'qtd', 2),
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'FORMA COSTELA DE ADÃO'), 'qtd', 2),
  jsonb_build_object('item_id', (select item_id from public.cmd_ut_sk_produtos where codprod = 20020), 'qtd', 5))
union all
select 20, '^KIT MARCADOR.*INGLES', jsonb_build_array(
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'MARCADOR DE TORTA GRANDE'), 'qtd', 1),
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'MARCADOR DE TORTA PEQUENO'), 'qtd', 1),
  jsonb_build_object('item_id', (select item_id from public.cmd_ut_sk_produtos where codprod = 20020), 'qtd', 5))
union all
select 30, '^KIT MARCADOR', jsonb_build_array(
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'MARCADOR DE TORTA GRANDE'), 'qtd', 1),
  jsonb_build_object('item_id', (select id from public.cmd_ut_itens where nome = 'MARCADOR DE TORTA PEQUENO'), 'qtd', 1));

-- Aplica nos recibos que ainda estao para conferir.
do $$
declare r record;
begin
  for r in select id from public.cmd_ut_recibos where status = 'LIDO' loop
    perform public.cmd_ut_processar_recibo(r.id);
  end loop;
end $$;

-- Itens com o codigo do Sankhya na listagem.
create or replace view public.cmd_v_ut_itens with (security_invoker = true) as
select i.id, i.nome, i.unidade, i.ativo, i.observacao, i.categoria_id, c.nome as categoria, coalesce(c.ordem, 999) as categoria_ordem,
       coalesce((select jsonb_agg(jsonb_build_object('codprod', p.codprod, 'descrprod', p.descrprod, 'fator', p.fator) order by p.codprod)
                   from public.cmd_ut_sk_produtos p where p.item_id = i.id and not p.ignorar), '[]') as produtos_sankhya,
       i.codprod
  from public.cmd_ut_itens i left join public.cmd_ut_categorias c on c.id = i.categoria_id;
revoke all on public.cmd_v_ut_itens from anon;
