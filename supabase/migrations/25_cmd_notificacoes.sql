-- aplicada
create table if not exists public.cmd_notificacoes (
  id bigint generated always as identity primary key,
  user_id uuid not null, categoria text not null, titulo text not null, corpo text not null default '', url text not null default '',
  chave text, criado_em timestamptz not null default now(), lida_em timestamptz,
  push_estado text not null default 'FILA' check (push_estado in ('FILA','ENVIANDO','ENVIADA','SEM_APARELHO','DESLIGADA','FALHOU')),
  push_tentativas int not null default 0, push_em timestamptz, push_proxima timestamptz, push_erro text);
create index if not exists cmd_notificacoes_user_idx on public.cmd_notificacoes(user_id, id desc);
create index if not exists cmd_notificacoes_fila_idx on public.cmd_notificacoes(id) where push_estado in ('FILA','ENVIANDO');
create unique index if not exists cmd_notificacoes_chave_uk on public.cmd_notificacoes(user_id, chave) where chave is not null;
create table if not exists public.cmd_notif_aparelhos (
  id bigint generated always as identity primary key, user_id uuid not null, endpoint text not null unique, p256dh text not null, auth text not null,
  aparelho text, ativo boolean not null default true, falhas int not null default 0, ultimo_erro text, ultimo_ok timestamptz, criado_em timestamptz not null default now());
create index if not exists cmd_notif_aparelhos_user_idx on public.cmd_notif_aparelhos(user_id) where ativo;
create table if not exists public.cmd_notif_prefs (user_id uuid not null, categoria text not null, push boolean not null, primary key (user_id, categoria));
alter table public.cmd_notificacoes enable row level security;
alter table public.cmd_notif_aparelhos enable row level security;
alter table public.cmd_notif_prefs enable row level security;
revoke all on public.cmd_notificacoes, public.cmd_notif_aparelhos, public.cmd_notif_prefs from anon, authenticated;
grant select (id, user_id, categoria, titulo, corpo, url, criado_em, lida_em) on public.cmd_notificacoes to authenticated;
grant select on public.cmd_notif_prefs to authenticated;
create policy cmd_notificacoes_ler on public.cmd_notificacoes for select to authenticated using (user_id = (select auth.uid()));
create policy cmd_notif_prefs_ler on public.cmd_notif_prefs for select to authenticated using (user_id = (select auth.uid()));
alter publication supabase_realtime add table public.cmd_notificacoes;

-- ---------- destinatários ----------
create or replace function public.cmd_notif_escritorio() returns uuid[] language sql stable security definer set search_path = public as
$$ select coalesce(array_agg(user_id), '{}') from public.cmd_usuarios where ativo and user_id is not null $$;
create or replace function public.cmd_notif_aprovadores() returns uuid[] language sql stable security definer set search_path = public as
$$ select coalesce(array_agg(user_id), '{}') from public.cmd_usuarios where ativo and user_id is not null
    and nomusu = any (string_to_array(replace(upper(public.cmd_cfg('comodato_aprovadores', '')), ' ', ''), ',')) $$;
create or replace function public.cmd_notif_do_tecnico(p_id int) returns uuid[] language sql stable security definer set search_path = public as
$$ select coalesce(array_agg(user_id), '{}') from public.cmd_tecnicos_manut where id = p_id and ativo and user_id is not null $$;

-- cria o aviso para cada pessoa; quem fez a ação não é avisado
create or replace function public.cmd_notificar(p_para uuid[], p_categoria text, p_titulo text, p_corpo text, p_url text default '', p_chave text default null, p_ator uuid default null)
returns void language sql security definer set search_path = public as $$
  insert into public.cmd_notificacoes (user_id, categoria, titulo, corpo, url, chave, push_estado)
  select u, p_categoria, left(p_titulo, 120), left(coalesce(p_corpo, ''), 400), coalesce(p_url, ''), p_chave,
         case when exists (select 1 from public.cmd_notif_prefs f where f.user_id = u and f.categoria = p_categoria and not f.push) then 'DESLIGADA'
              when not exists (select 1 from public.cmd_notif_aparelhos a where a.user_id = u and a.ativo) then 'SEM_APARELHO' else 'FILA' end
    from (select distinct unnest(p_para) u) x
   where u is not null and u is distinct from coalesce(p_ator, auth.uid())
  on conflict (user_id, chave) where chave is not null do nothing
$$;

-- dispara o envio assim que a transação termina; a rotina de 5 min cobre qualquer falha
create or replace function public.cmd_notif_disparar() returns void language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(url := 'https://vwhfflldmgeowfaznddh.supabase.co/functions/v1/cmd-notificar',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-key',(select valor from public.cmd_segredos where chave = 'cron_secret')),
    body := '{"acao":"enviar"}'::jsonb, timeout_milliseconds := 30000);
exception when others then raise warning 'cmd_notif_disparar: %', sqlerrm;
end $$;
create or replace function public.cmd_trg_notif_enviar() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from novas where push_estado = 'FILA') then perform public.cmd_notif_disparar(); end if;
  return null;
end $$;
create or replace trigger cmd_notificacoes_enviar after insert on public.cmd_notificacoes referencing new table as novas for each statement execute function public.cmd_trg_notif_enviar();

create or replace function public.cmd_notif_pegar_fila(p_max int default 50) returns setof public.cmd_notificacoes
language plpgsql security definer set search_path = public as $$
begin
  update public.cmd_notificacoes set push_estado = 'FALHOU', push_erro = coalesce(push_erro, 'sem envio em 24 h ou 5 tentativas')
   where push_estado in ('FILA','ENVIANDO') and (criado_em < now() - interval '24 hours' or (push_tentativas >= 5 and coalesce(push_em, now()) < now() - interval '5 minutes'));
  return query update public.cmd_notificacoes n set push_estado = 'ENVIANDO', push_em = now(), push_tentativas = n.push_tentativas + 1
   where n.id in (select q.id from public.cmd_notificacoes q
     where ((q.push_estado = 'FILA' and coalesce(q.push_proxima, now()) <= now()) or (q.push_estado = 'ENVIANDO' and q.push_em < now() - interval '5 minutes'))
       and q.push_tentativas < 5 order by q.id limit p_max for update skip locked)
  returning n.*;
end $$;
create or replace function public.cmd_notif_reenviar() returns void language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.cmd_notificacoes where (push_estado = 'FILA' and coalesce(push_proxima, now()) <= now()) or (push_estado = 'ENVIANDO' and push_em < now() - interval '5 minutes')) then
    perform public.cmd_notif_disparar(); end if;
end $$;

-- ---------- ações da tela ----------
create or replace function public.cmd_notif_pode() returns boolean language sql stable security definer set search_path = public as
$$ select public.cmd_tem_acesso() or public.cmd_tecnico_atual() is not null $$;
create or replace function public.cmd_notif_ler(p_ids bigint[] default null) returns void language sql security definer set search_path = public as
$$ update public.cmd_notificacoes set lida_em = now() where user_id = auth.uid() and lida_em is null and (p_ids is null or id = any(p_ids)) $$;
create or replace function public.cmd_notif_pref(p_categoria text, p_push boolean) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_notif_pode() then raise exception 'sem acesso'; end if;
  if p_categoria not in ('APROVACAO','OCORRENCIA','NOTA','VISITA','PECA','UTENSILIO','SISTEMA','RESUMO','ESCALA') then raise exception 'categoria inválida'; end if;
  insert into public.cmd_notif_prefs values (auth.uid(), p_categoria, p_push) on conflict (user_id, categoria) do update set push = excluded.push;
end $$;
create or replace function public.cmd_notif_aparelho_salvar(p_endpoint text, p_p256dh text, p_auth text, p_aparelho text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_notif_pode() then raise exception 'sem acesso'; end if;
  -- só serviços de notificação conhecidos dos navegadores
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)/' or length(p_endpoint) > 1000
     or length(coalesce(p_p256dh,'')) not between 40 and 200 or length(coalesce(p_auth,'')) not between 10 and 100 then raise exception 'aparelho inválido'; end if;
  insert into public.cmd_notif_aparelhos (user_id, endpoint, p256dh, auth, aparelho) values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_aparelho, 80))
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, aparelho = excluded.aparelho, ativo = true, falhas = 0;
end $$;
create or replace function public.cmd_notif_aparelho_desligar(p_endpoint text) returns void language sql security definer set search_path = public as
$$ update public.cmd_notif_aparelhos set ativo = false where endpoint = p_endpoint and user_id = auth.uid() $$;
create or replace function public.cmd_notif_teste() returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.cmd_notif_pode() then raise exception 'sem acesso'; end if;
  perform public.cmd_notificar(array[auth.uid()], 'SISTEMA', 'Notificações funcionando', 'Este é um teste. Os próximos avisos chegam assim.', '', 'teste-' || to_char(now(), 'YYYYMMDDHH24MI'), '00000000-0000-0000-0000-000000000000');
end $$;

-- ---------- eventos: visitas ----------
create or replace function public.cmd_trg_visita_notif() returns trigger language plpgsql security definer set search_path = public as $$
declare cli text; dia text; u text; v_tec text; antes boolean; agora boolean; det text;
begin
  if coalesce(current_setting('cmd.lote', true), '') = '1' then return null; end if;
  select nome into cli from public.cmd_clientes where id = new.cliente_id;
  dia := to_char(new.data, 'DD/MM'); u := '#dia=' || coalesce(new.data::text, '') || '&visita=' || new.id;
  det := coalesce(nullif(split_part(new.defeito, E'\n', 1), ''), '');
  agora := new.status = 'AGENDADA' and new.tecnico_id is not null and new.data >= public.cmd_hoje();
  if tg_op = 'INSERT' then
    if agora and coalesce(new.criado_por, '') <> 'ESCALA' then
      perform public.cmd_notificar(public.cmd_notif_do_tecnico(new.tecnico_id), 'ESCALA', case when new.prioridade = 'URGENTE' then 'URGENTE: nova visita ' else 'Nova visita ' end || dia, concat_ws(' · ', cli, nullif(det, '')), u);
    end if;
    return null;
  end if;
  antes := old.status = 'AGENDADA' and old.tecnico_id is not null and old.data >= public.cmd_hoje();
  if public.cmd_tecnico_atual() is not null then
    select initcap(nome) into v_tec from public.cmd_tecnicos_manut where id = public.cmd_tecnico_atual();
    if old.status = 'AGENDADA' and new.status = 'CONCLUIDA' and not new.parcial then
      perform public.cmd_notificar(public.cmd_notif_escritorio(), 'VISITA', 'Visita concluída: ' || cli, v_tec || ': ' || coalesce(new.solucao, ''), '#visita=' || new.id);
    elsif old.status = 'AGENDADA' and new.status = 'PENDENTE' then
      perform public.cmd_notificar(public.cmd_notif_escritorio(), 'VISITA', 'Visita não realizada: ' || cli,
        v_tec || ': ' || coalesce(nullif(regexp_replace(split_part(new.defeito, E'\n', -1), '^\[[^]]*\]\s*', ''), ''), 'sem motivo') || '. Precisa reagendar.', '#visita=' || new.id);
    end if;
    return null;
  end if;
  if agora and (not antes or old.tecnico_id is distinct from new.tecnico_id) then
    perform public.cmd_notificar(public.cmd_notif_do_tecnico(new.tecnico_id), 'ESCALA', case when new.prioridade = 'URGENTE' then 'URGENTE: nova visita ' else 'Nova visita ' end || dia, concat_ws(' · ', cli, nullif(det, '')), u);
    if antes then perform public.cmd_notificar(public.cmd_notif_do_tecnico(old.tecnico_id), 'ESCALA', 'Visita passou para outro técnico', cli || ', que era sua em ' || to_char(old.data, 'DD/MM'), '#dia=' || old.data); end if;
  elsif agora and old.data is distinct from new.data then
    perform public.cmd_notificar(public.cmd_notif_do_tecnico(new.tecnico_id), 'ESCALA', 'Visita remarcada para ' || dia, cli || ', que era em ' || to_char(old.data, 'DD/MM'), u);
  elsif agora and new.prioridade = 'URGENTE' and old.prioridade <> 'URGENTE' then
    perform public.cmd_notificar(public.cmd_notif_do_tecnico(new.tecnico_id), 'ESCALA', 'Visita agora é URGENTE', cli || ' · ' || dia, u);
  elsif antes and new.status in ('CANCELADA', 'PENDENTE') then
    perform public.cmd_notificar(public.cmd_notif_do_tecnico(old.tecnico_id), 'ESCALA', case when new.status = 'CANCELADA' then 'Visita cancelada' else 'Visita saiu da sua escala' end, cli || ' · ' || to_char(old.data, 'DD/MM'), '#dia=' || old.data);
  end if;
  return null;
exception when others then raise warning 'cmd_trg_visita_notif: %', sqlerrm; return null;
end $$;
create or replace trigger cmd_visitas_notif after insert or update on public.cmd_visitas for each row execute function public.cmd_trg_visita_notif();

-- escala confirmada em lote: um aviso só por técnico
create or replace function public.cmd_visitas_agendar(p jsonb) returns integer language plpgsql security definer set search_path = public as $$
declare r jsonb; n int := 0; t record;
begin
  if not public.cmd_tem_acesso() then raise exception 'sem acesso aos comodatos'; end if;
  perform set_config('cmd.lote', '1', true);
  for r in select * from jsonb_array_elements(p) loop
    update public.cmd_visitas set tecnico_id = nullif(r->>'tecnico_id', '')::int, data = nullif(r->>'data', '')::date,
           ordem = nullif(r->>'ordem', '')::int,
           status = case when nullif(r->>'tecnico_id', '') is not null and nullif(r->>'data', '') is not null then 'AGENDADA' else 'PENDENTE' end,
           atualizado_por = public.cmd_nomusu(), atualizado_em = now()
     where id = (r->>'id')::bigint and status in ('PENDENTE', 'AGENDADA');
    n := n + 1;
  end loop;
  perform set_config('cmd.lote', '', true);
  for t in select tecnico_id, count(*) q, min(data) d1, max(data) d2 from public.cmd_visitas
            where id in (select (x->>'id')::bigint from jsonb_array_elements(p) x) and status = 'AGENDADA' and data >= public.cmd_hoje() group by 1 loop
    perform public.cmd_notificar(public.cmd_notif_do_tecnico(t.tecnico_id), 'ESCALA', t.q || case when t.q = 1 then ' visita nova na sua escala' else ' visitas novas na sua escala' end,
      case when t.d1 = t.d2 then 'Dia ' || to_char(t.d1, 'DD/MM') else 'De ' || to_char(t.d1, 'DD/MM') || ' a ' || to_char(t.d2, 'DD/MM') end, '#dia=' || t.d1);
  end loop;
  return n;
end $$;

-- ---------- eventos: peças ----------
create or replace function public.cmd_trg_peca_notif() returns trigger language plpgsql security definer set search_path = public as $$
declare cli text; quem text; tec boolean := public.cmd_tecnico_atual() is not null; para uuid[]; ret date;
begin
  select nome into cli from public.cmd_clientes where id = new.cliente_id;
  quem := initcap(replace(coalesce(new.atualizado_por, ''), 'TÉCNICO ', ''));
  para := case when tec then public.cmd_notif_escritorio() else public.cmd_notif_do_tecnico(new.tecnico_id) || public.cmd_notif_escritorio() end;
  if tg_op = 'INSERT' then
    perform public.cmd_notificar(para, 'PECA', 'Resolvida parcialmente: ' || cli, quem || ' levou ' || new.peca || ' para ' || new.empresa || coalesce('. Previsão ' || to_char(new.previsao, 'DD/MM'), '. Sem previsão'), '#peca=' || new.id);
  elsif new.situacao = 'VOLTOU' and old.situacao = 'NO_TERCEIRO' then
    select data into ret from public.cmd_visitas where id = new.retorno_id;
    perform public.cmd_notificar(para, 'PECA', 'Peça pronta: ' || cli, new.peca || ' voltou da ' || new.empresa || case when ret is not null then '. Instalação em ' || to_char(ret, 'DD/MM') else '. Falta agendar a instalação' end, '#peca=' || new.id);
  elsif new.situacao = 'NO_TERCEIRO' and new.previsao is distinct from old.previsao then
    perform public.cmd_notificar(para, 'PECA', 'Nova previsão da peça: ' || cli, new.peca || ' na ' || new.empresa || ': ' || to_char(new.previsao, 'DD/MM'), '#peca=' || new.id);
  end if;
  return null;
exception when others then raise warning 'cmd_trg_peca_notif: %', sqlerrm; return null;
end $$;
create or replace trigger cmd_pecas_notif after insert or update on public.cmd_pecas for each row execute function public.cmd_trg_peca_notif();

-- ---------- eventos: comodatos (ocorrências, aprovações e notas) ----------
create or replace function public.cmd_trg_oc_notif() returns trigger language plpgsql security definer set search_path = public as $$
declare o record; oc text; ator uuid; dono uuid[];
begin
  if new.tipo not in ('CRIADA','APROVADA','REPROVADA','STATUS','COMENTARIO','NOTA_GERADA','NOTA_CONFIRMADA','NOTA_CANCELADA','NOTA_ERRO') then return null; end if;
  select x.*, c.nome cliente into o from public.cmd_ocorrencias x join public.cmd_clientes c on c.id = x.cliente_id where x.id = new.ocorrencia_id;
  if not found then return null; end if;
  oc := 'OC-' || lpad(new.ocorrencia_id::text, 4, '0') || ' ' || o.cliente;
  ator := coalesce(auth.uid(), (select user_id from public.cmd_usuarios where nomusu = new.usuario));
  select coalesce(array_agg(user_id), '{}') into dono from public.cmd_usuarios where ativo and nomusu in (o.criado_por, o.solicitante);
  if new.tipo = 'CRIADA' and o.status = 'SOLICITADA' then
    perform public.cmd_notificar(public.cmd_notif_aprovadores(), 'APROVACAO', 'Solicitação para aprovar', oc || ' · pedida por ' || coalesce(o.solicitante, o.criado_por), '#ocorrencia=' || o.id, null, ator);
  elsif new.tipo in ('APROVADA','REPROVADA') then
    perform public.cmd_notificar(dono, 'APROVACAO', 'Solicitação ' || lower(new.tipo), oc || ': ' || new.texto, '#ocorrencia=' || o.id, null, ator);
  elsif new.tipo like 'NOTA_%' then
    perform public.cmd_notificar(public.cmd_notif_escritorio(), 'NOTA', case new.tipo when 'NOTA_GERADA' then 'Nota gerada, falta confirmar' when 'NOTA_CONFIRMADA' then 'Nota confirmada' when 'NOTA_CANCELADA' then 'Nota cancelada no Sankhya' else 'Erro ao gerar nota' end,
      oc || ': ' || new.texto, '#ocorrencia=' || o.id, null, ator);
  else
    perform public.cmd_notificar(public.cmd_notif_escritorio(), 'OCORRENCIA', case new.tipo when 'CRIADA' then 'Nova ocorrência' when 'COMENTARIO' then 'Novo comentário' else 'Ocorrência atualizada' end,
      oc || ': ' || new.texto, '#ocorrencia=' || o.id, null, ator);
  end if;
  return null;
exception when others then raise warning 'cmd_trg_oc_notif: %', sqlerrm; return null;
end $$;
create or replace trigger cmd_ocorrencia_eventos_notif after insert on public.cmd_ocorrencia_eventos for each row execute function public.cmd_trg_oc_notif();

-- ---------- eventos: utensílios ----------
create or replace function public.cmd_trg_ut_envio_notif() returns trigger language plpgsql security definer set search_path = public as $$
declare cli text;
begin
  select nome into cli from public.cmd_clientes where id = new.cliente_id;
  if tg_op = 'INSERT' then
    perform public.cmd_notificar(public.cmd_notif_escritorio(), 'UTENSILIO', 'Movimento de utensílios nº ' || new.numero, concat_ws(' · ', cli, initcap(new.tipo), 'por ' || new.criado_por), '#aba=utensilios');
  elsif new.cancelado_em is not null and old.cancelado_em is null then
    perform public.cmd_notificar(public.cmd_notif_escritorio(), 'UTENSILIO', 'Movimento de utensílios nº ' || new.numero || ' cancelado', concat_ws(' · ', cli, new.motivo_cancelamento), '#aba=utensilios');
  end if;
  return null;
exception when others then raise warning 'cmd_trg_ut_envio_notif: %', sqlerrm; return null;
end $$;
create or replace trigger cmd_ut_envios_notif after insert or update on public.cmd_ut_envios for each row execute function public.cmd_trg_ut_envio_notif();

-- ---------- avisos programados ----------
create or replace function public.cmd_notif_tecnicos_dia(p_quando text) returns void language plpgsql security definer set search_path = public as $$
declare t record; h date := public.cmd_hoje(); d date; n int; nomes text; falta int;
begin
  d := case when p_quando = 'manha' then h else h + 1 end;
  if p_quando <> 'manha' and extract(isodow from d) = 7 then d := d + 1; end if;
  for t in select id from public.cmd_tecnicos_manut where ativo and user_id is not null loop
    select count(*), string_agg(c.nome, ', ' order by v.ordem nulls last, v.id) into n, nomes from public.cmd_visitas v join public.cmd_clientes c on c.id = v.cliente_id
     where v.tecnico_id = t.id and v.data = d and v.status = 'AGENDADA';
    if n > 0 then
      perform public.cmd_notificar(public.cmd_notif_do_tecnico(t.id), 'RESUMO', case when d = h then 'Hoje: ' when d = h + 1 then 'Amanhã: ' else 'Segunda: ' end || n || case when n = 1 then ' visita' else ' visitas' end, nomes, '#dia=' || d, 'dia-' || p_quando || '-' || d);
    end if;
    if p_quando <> 'manha' then
      select count(*) into falta from public.cmd_visitas where tecnico_id = t.id and data <= h and status = 'AGENDADA';
      if falta > 0 then
        perform public.cmd_notificar(public.cmd_notif_do_tecnico(t.id), 'RESUMO', 'Falta encerrar ' || falta || case when falta = 1 then ' visita' else ' visitas' end, 'Marque como concluída, resolvida parcialmente ou não realizada.',
          '#dia=' || (select min(data) from public.cmd_visitas where tecnico_id = t.id and data <= h and status = 'AGENDADA'), 'falta-' || h);
      end if;
    end if;
  end loop;
end $$;
create or replace function public.cmd_notif_pecas_prazo() returns void language plpgsql security definer set search_path = public as $$
declare p record; h date := public.cmd_hoje(); atraso int;
begin
  for p in select x.*, c.nome cliente from public.cmd_pecas x join public.cmd_clientes c on c.id = x.cliente_id where x.situacao = 'NO_TERCEIRO' and x.previsao <= h loop
    atraso := h - p.previsao;
    -- no dia da previsão e depois a cada 3 dias
    perform public.cmd_notificar(public.cmd_notif_do_tecnico(p.tecnico_id) || public.cmd_notif_escritorio(), 'PECA', case when atraso = 0 then 'Peça prevista para hoje: ' else 'Peça atrasada: ' end || p.cliente,
      p.peca || ' na ' || p.empresa || case when atraso > 0 then ', previsão era ' || to_char(p.previsao, 'DD/MM') else '' end, '#peca=' || p.id, 'peca-' || p.id || '-' || p.previsao || '-' || (atraso + 2) / 3);
  end loop;
end $$;
create or replace function public.cmd_notif_resumo_escritorio() returns void language plpgsql security definer set search_path = public as $$
declare h date := public.cmd_hoje(); a int; b int; c int; d int; e int; f int; txt text;
begin
  select count(*) filter (where v.status = 'AGENDADA' and v.data < h), count(*) filter (where v.status = 'PENDENTE' and not exists (select 1 from public.cmd_pecas p where p.retorno_id = v.id and p.situacao = 'NO_TERCEIRO')), count(*) filter (where v.status = 'AGENDADA' and v.data = h)
    into a, b, c from public.cmd_visitas v;
  select count(*) into d from public.cmd_ocorrencias where status = 'SOLICITADA';
  select count(*) into e from public.cmd_oc_notas_sk where status = 'PENDENTE';
  select count(*) into f from public.cmd_pecas where situacao = 'NO_TERCEIRO';
  txt := concat_ws(' · ', case when c > 0 then c || ' visita(s) hoje' end, case when a > 0 then a || ' atrasada(s)' end, case when b > 0 then b || ' demanda(s) sem agenda' end,
    case when d > 0 then d || ' solicitação(ões) para aprovar' end, case when e > 0 then e || ' nota(s) para confirmar' end, case when f > 0 then f || ' peça(s) em conserto' end);
  if txt <> '' then perform public.cmd_notificar(public.cmd_notif_escritorio(), 'RESUMO', 'Resumo do dia ' || to_char(h, 'DD/MM'), txt, case when a + b + c + f > 0 then '#aba=visitas' else '#aba=comodatos' end, 'resumo-' || h); end if;
end $$;
create or replace function public.cmd_notif_vigia() returns void language plpgsql security definer set search_path = public as $$
declare u timestamptz; er text;
begin
  select max(finalizado_em) into u from public.cmd_sync_log where ok;
  if u < now() - interval '45 minutes' then
    select erro into er from public.cmd_sync_log where not ok and finalizado_em is not null order by id desc limit 1;
    perform public.cmd_notificar(public.cmd_notif_escritorio(), 'SISTEMA', 'Sankhya sem atualizar', 'Última atualização às ' || to_char(u at time zone 'America/Fortaleza', 'HH24:MI "de" DD/MM') || coalesce('. ' || left(er, 150), ''), '', 'sync-' || extract(epoch from u)::bigint);
  end if;
end $$;

revoke all on function public.cmd_notif_escritorio(), public.cmd_notif_aprovadores(), public.cmd_notif_do_tecnico(int), public.cmd_notificar(uuid[],text,text,text,text,text,uuid), public.cmd_notif_disparar(),
  public.cmd_trg_notif_enviar(), public.cmd_notif_pegar_fila(int), public.cmd_notif_reenviar(), public.cmd_trg_visita_notif(), public.cmd_trg_peca_notif(), public.cmd_trg_oc_notif(), public.cmd_trg_ut_envio_notif(),
  public.cmd_notif_tecnicos_dia(text), public.cmd_notif_pecas_prazo(), public.cmd_notif_resumo_escritorio(), public.cmd_notif_vigia() from public, anon, authenticated;
grant execute on function public.cmd_notif_pegar_fila(int) to service_role;
revoke all on function public.cmd_notif_pode(), public.cmd_notif_ler(bigint[]), public.cmd_notif_pref(text,boolean), public.cmd_notif_aparelho_salvar(text,text,text,text), public.cmd_notif_aparelho_desligar(text), public.cmd_notif_teste() from public, anon;
grant execute on function public.cmd_notif_pode(), public.cmd_notif_ler(bigint[]), public.cmd_notif_pref(text,boolean), public.cmd_notif_aparelho_salvar(text,text,text,text), public.cmd_notif_aparelho_desligar(text), public.cmd_notif_teste() to authenticated;

-- horários em UTC (Fortaleza = UTC-3)
select cron.schedule('cmd_notif_reenviar_5min', '*/5 * * * *', 'select public.cmd_notif_reenviar()');
select cron.schedule('cmd_notif_vigia_15min', '7,22,37,52 * * * *', 'select public.cmd_notif_vigia()');
select cron.schedule('cmd_notif_tecnicos_manha', '45 9 * * 1-6', $$select public.cmd_notif_tecnicos_dia('manha')$$);
select cron.schedule('cmd_notif_tecnicos_tarde', '30 20 * * 1-6', $$select public.cmd_notif_tecnicos_dia('tarde')$$);
select cron.schedule('cmd_notif_pecas_prazo', '0 11 * * 1-6', 'select public.cmd_notif_pecas_prazo()');
select cron.schedule('cmd_notif_resumo_escritorio', '5 11 * * 1-6', 'select public.cmd_notif_resumo_escritorio()');
