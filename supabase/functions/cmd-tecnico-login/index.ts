// cmd-tecnico-login — entrada dos técnicos de conserto (celular) com usuário + PIN.
// O PIN é conferido no banco (cmd_tecnico_conferir_pin, com bloqueio após 5 erros) e nunca é gravado em texto.
// Devolve uma sessão de um usuário próprio do técnico (app_metadata.sistema = 'comodatos_tecnico'),
// que só enxerga a própria escala pelas funções cmd_tec_* (não tem acesso ao restante dos comodatos).
// Recebe: { login, pin }   Devolve: { access_token, refresh_token, nome } ou { error }
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
const novo = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return J({ error: 'metodo nao permitido' }, 405)
  try {
    const { login, pin } = await req.json().catch(() => ({}))
    if (!String(login || '').trim() || !String(pin || '').trim()) return J({ error: 'Informe usuário e PIN.' }, 400)
    const admin = novo()
    const { data: r, error: eP } = await admin.rpc('cmd_tecnico_conferir_pin', { p_login: String(login), p_pin: String(pin) })
    if (eP) throw new Error(eP.message)
    const t = r?.[0]
    if (!t?.id) return J({ error: (t?.motivo || 'usuário ou PIN inválido').replace(/^./, (c: string) => c.toUpperCase()) + '.' }, 401)

    const email = `tecnico-${t.id}@tecnicos.comodatos.pannemix.com.br`
    const meta = { sistema: 'comodatos_tecnico', tecnico_id: t.id }
    const { data: criado, error: eC } = await admin.auth.admin.createUser({ email, email_confirm: true, app_metadata: meta, user_metadata: { nome: t.nome } })
    let uid = criado?.user?.id
    if (eC && !/already|registered|exists/i.test(eC.message)) throw new Error('criar usuario: ' + eC.message)

    const { data: link, error: eL } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
    if (eL || !link?.properties?.hashed_token) throw new Error('gerar acesso: ' + (eL?.message || 'sem token'))
    uid = uid || link.user?.id
    // garante o vínculo certo mesmo se o usuário já existia
    await admin.auth.admin.updateUserById(uid!, { app_metadata: meta })
    await admin.from('cmd_tecnicos_manut').update({ user_id: uid }).eq('id', t.id)

    const { data: s, error: eS } = await novo().auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'email' })
    if (eS || !s?.session) throw new Error('abrir sessao: ' + (eS?.message || 'sem sessao'))
    return J({ access_token: s.session.access_token, refresh_token: s.session.refresh_token, nome: t.nome })
  } catch (e) {
    return J({ error: 'Erro ao entrar: ' + (e as Error).message }, 500)
  }
})
