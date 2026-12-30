-- aplicada
create or replace function public.cmd_trg_peca_notif() returns trigger language plpgsql security definer set search_path = public as $$
declare cli text; quem text; tec boolean := public.cmd_tecnico_atual() is not null; para uuid[]; ret date;
begin
  select nome into cli from public.cmd_clientes where id = new.cliente_id;
  quem := case when tec then ', levada por ' || initcap(replace(coalesce(new.atualizado_por, ''), 'TÉCNICO ', '')) else '' end;
  para := case when tec then public.cmd_notif_escritorio() else public.cmd_notif_do_tecnico(new.tecnico_id) || public.cmd_notif_escritorio() end;
  if tg_op = 'INSERT' then
    perform public.cmd_notificar(para, 'PECA', 'Resolvida parcialmente: ' || cli, new.peca || ' em conserto: ' || new.empresa || quem || coalesce('. Previsão ' || to_char(new.previsao, 'DD/MM'), '. Sem previsão'), '#peca=' || new.id);
  elsif new.situacao = 'VOLTOU' and old.situacao = 'NO_TERCEIRO' then
    select data into ret from public.cmd_visitas where id = new.retorno_id;
    perform public.cmd_notificar(para, 'PECA', 'Peça pronta: ' || cli, new.peca || ' (' || new.empresa || ')' || case when ret is not null then '. Instalação em ' || to_char(ret, 'DD/MM') else '. Falta agendar a instalação' end, '#peca=' || new.id);
  elsif new.situacao = 'NO_TERCEIRO' and new.previsao is distinct from old.previsao then
    perform public.cmd_notificar(para, 'PECA', 'Nova previsão da peça: ' || cli, new.peca || ' (' || new.empresa || '): ' || to_char(new.previsao, 'DD/MM'), '#peca=' || new.id);
  end if;
  return null;
exception when others then raise warning 'cmd_trg_peca_notif: %', sqlerrm; return null;
end $$;
