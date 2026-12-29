-- 20: Google no servidor para as visitas técnicas (mesmas chaves do sistema de pendências: secrets GOOGLE_MAPS_BROWSER_KEY / GOOGLE_MAPS_KEY)
alter table public.cmd_clientes_geo add column if not exists tentado_em timestamptz, add column if not exists obs text;
alter table public.cmd_tecnicos_manut add column if not exists base_tentado_em timestamptz;

-- 20b: cmd_v_mapa_clientes ganha geo_obs (ex.: "localizado pelo nome no Google: confira a posição"); correção manual limpa o aviso;
-- rotinas diárias: endereços do Sankhya (09:40 UTC) e localização no Google (09:52 UTC) dos clientes novos e das bases dos técnicos.
-- (view recriada igual à da migração 19, com a coluna geo_obs no fim)
create or replace function public.cmd_geo_limpa_obs() returns trigger language plpgsql as $$
begin
  if new.origem = 'MANUAL' then new.obs := null; end if;
  return new;
end $$;
drop trigger if exists cmd_geo_limpa_obs on public.cmd_clientes_geo;
create trigger cmd_geo_limpa_obs before insert or update on public.cmd_clientes_geo for each row execute function public.cmd_geo_limpa_obs();
-- cron: cmd_visitas_enderecos_diario ('40 9 * * *', acao enderecos) e cmd_visitas_localizar_diario ('52 9 * * *', acao localizar), via net.http_post com x-cron-key de cmd_segredos.cron_secret

-- 20c: tec_locais tem RLS sem policies; a view do mapa (security_invoker) lia vazio para o usuário (367 clientes "sem localização").
-- Coordenadas do módulo de técnicos agora vêm por public.cmd_tec_locais_geo() (security definer, só para quem tem acesso aos comodatos),
-- e cmd_v_mapa_clientes usa essa função no CTE loc.
