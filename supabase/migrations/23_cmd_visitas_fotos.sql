-- 23 (aplicada): foto obrigatória do conserto para o técnico concluir a visita pelo celular.
alter table public.cmd_visitas add column if not exists fotos text[] not null default '{}';
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('visitas-fotos', 'visitas-fotos', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','image/heif'])
on conflict (id) do nothing;
-- arquivo fica em <id da visita>/<nome>
create or replace function public.cmd_tec_foto_da_visita(p_nome text, p_enviar boolean) returns boolean
language sql stable security definer set search_path = public as $$
  select case when p_nome ~ '^\d{1,15}/[A-Za-z0-9._-]+$' then exists (
    select 1 from public.cmd_visitas v where v.id = split_part(p_nome, '/', 1)::bigint
       and v.tecnico_id = public.cmd_tecnico_atual() and (not p_enviar or v.status = 'AGENDADA')) else false end
$$;
revoke all on function public.cmd_tec_foto_da_visita(text, boolean) from public, anon;
grant execute on function public.cmd_tec_foto_da_visita(text, boolean) to authenticated;
create policy visitas_fotos_enviar on storage.objects for insert to authenticated
  with check (bucket_id = 'visitas-fotos' and public.cmd_tec_foto_da_visita(name, true));
create policy visitas_fotos_ler on storage.objects for select to authenticated
  using (bucket_id = 'visitas-fotos' and (public.cmd_tem_acesso() or public.cmd_tec_foto_da_visita(name, false)));
-- cmd_v_visitas: mesma view (security_invoker) com v.fotos no fim.
-- cmd_tec_minhas_visitas(ini, fim): cada visita devolve também 'fotos'.
-- cmd_tec_visita_status(id, status, texto): só NAO_REALIZADA; CONCLUIDA é recusada.
create or replace function public.cmd_tec_visita_concluir(p_id bigint, p_texto text, p_fotos text[])
returns void language plpgsql security definer set search_path = public as $$
declare v_tec int := public.cmd_tecnico_atual(); v public.cmd_visitas; v_nome text; f text;
begin
  if v_tec is null then raise exception 'acesso só para técnicos'; end if;
  select * into v from public.cmd_visitas where id = p_id and tecnico_id = v_tec for update;
  if not found then raise exception 'visita não encontrada na sua escala'; end if;
  if v.status <> 'AGENDADA' then raise exception 'esta visita já foi encerrada'; end if;
  if v.data > public.cmd_hoje() then raise exception 'só é possível encerrar visitas de hoje ou de dias anteriores'; end if;
  if coalesce(trim(p_texto), '') = '' then raise exception 'descreva o que foi feito'; end if;
  if coalesce(array_length(p_fotos, 1), 0) = 0 then raise exception 'tire a foto do conserto para concluir'; end if;
  if array_length(p_fotos, 1) > 6 then raise exception 'no máximo 6 fotos por visita'; end if;
  foreach f in array p_fotos loop
    if f is null or f not like p_id || '/%' or not exists (select 1 from storage.objects o where o.bucket_id = 'visitas-fotos' and o.name = f) then
      raise exception 'uma das fotos não chegou ao servidor; envie de novo';
    end if;
  end loop;
  select 'TÉCNICO ' || nome into v_nome from public.cmd_tecnicos_manut where id = v_tec;
  update public.cmd_visitas set status = 'CONCLUIDA', solucao = trim(p_texto), fotos = p_fotos, concluido_por = v_nome, concluido_em = now(),
         atualizado_por = v_nome, atualizado_em = now() where id = p_id;
end $$;
revoke all on function public.cmd_tec_visita_concluir(bigint, text, text[]) from public, anon;
grant execute on function public.cmd_tec_visita_concluir(bigint, text, text[]) to authenticated;
