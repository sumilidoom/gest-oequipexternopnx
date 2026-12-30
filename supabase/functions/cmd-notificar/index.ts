// cmd-notificar — envia as notificações do sistema de comodatos para os aparelhos (Web Push).
// POST { acao: 'chave' }   (sessão do escritório ou do técnico) -> chave pública para ativar o aparelho
// POST { acao: 'enviar' }  (x-cron-key) -> esvazia a fila de cmd_notificacoes, com nova tentativa em caso de falha
// O par de chaves é criado aqui na primeira vez e guardado em cmd_segredos; a chave privada nunca sai do servidor.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })

async function chaves() {
  const ler = async () => {
    const { data, error } = await db.from('cmd_segredos').select('valor').eq('chave', 'vapid').maybeSingle()
    if (error) throw new Error('chaves: ' + error.message)
    return data?.valor ? JSON.parse(data.valor) as { publicKey: string; privateKey: string } : null
  }
  const k = await ler()
  if (k) return k
  // se duas chamadas chegarem juntas, vale a primeira gravada
  await db.from('cmd_segredos').upsert({ chave: 'vapid', valor: JSON.stringify(webpush.generateVAPIDKeys()) }, { onConflict: 'chave', ignoreDuplicates: true })
  const novo = await ler()
  if (!novo) throw new Error('não foi possível criar as chaves')
  return novo
}

async function enviarFila() {
  const k = await chaves()
  webpush.setVapidDetails('https://gest-oequipexternopnx.pages.dev', k.publicKey, k.privateKey)
  let enviadas = 0, falhas = 0
  for (let volta = 0; volta < 5; volta++) {
    const { data: fila, error } = await db.rpc('cmd_notif_pegar_fila', { p_max: 50 })
    if (error) throw new Error('fila: ' + error.message)
    if (!fila?.length) break
    const { data: aps } = await db.from('cmd_notif_aparelhos').select('id, user_id, endpoint, p256dh, auth, falhas').eq('ativo', true).in('user_id', [...new Set(fila.map((n: any) => n.user_id))])
    await Promise.all(fila.map(async (n: any) => {
      const meus = (aps || []).filter((a: any) => a.user_id === n.user_id)
      let ok = 0, tentar = false, erro = ''
      await Promise.all(meus.map(async (a: any) => {
        try {
          await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
            JSON.stringify({ id: n.id, titulo: n.titulo, corpo: n.corpo, url: n.url }), { TTL: 86400, urgency: 'high', timeout: 10000 })
          ok++
          await db.from('cmd_notif_aparelhos').update({ ultimo_ok: new Date().toISOString(), falhas: 0, ultimo_erro: null }).eq('id', a.id)
        } catch (e) {
          const st = (e as { statusCode?: number }).statusCode
          erro = `${st || ''} ${(e as Error).message}`.trim().slice(0, 200)
          // 404/410: o aparelho cancelou as notificações
          if (st === 404 || st === 410) await db.from('cmd_notif_aparelhos').update({ ativo: false, ultimo_erro: erro }).eq('id', a.id)
          else { if (!st || st === 429 || st >= 500) tentar = true; await db.from('cmd_notif_aparelhos').update({ falhas: a.falhas + 1, ultimo_erro: erro }).eq('id', a.id) }
        }
      }))
      const p: any = ok ? { push_estado: 'ENVIADA', push_erro: null }
        : !meus.length ? { push_estado: 'SEM_APARELHO' }
        : tentar ? { push_estado: 'FILA', push_erro: erro, push_proxima: new Date(Date.now() + 60000 * 2 ** n.push_tentativas).toISOString() }
        : { push_estado: 'FALHOU', push_erro: erro }
      if (ok) enviadas++; else falhas++
      await db.from('cmd_notificacoes').update(p).eq('id', n.id)
    }))
  }
  return { ok: true, enviadas, falhas }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const { acao } = await req.json().catch(() => ({}))
    if (acao === 'enviar') {
      const cron = req.headers.get('x-cron-key')
      const { data } = await db.from('cmd_segredos').select('valor').eq('chave', 'cron_secret').single()
      if (!cron || !data?.valor || data.valor !== cron) return J({ ok: false, error: 'nao autorizado' }, 401)
      return J(await enviarFila())
    }
    if (acao === 'chave') {
      const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
      const { data: u } = token ? await db.auth.getUser(token) : { data: null }
      if (!u?.user || !['comodatos', 'comodatos_tecnico'].includes(u.user.app_metadata?.sistema)) return J({ ok: false, error: 'nao autorizado' }, 401)
      return J({ ok: true, chave: (await chaves()).publicKey })
    }
    return J({ ok: false, error: 'acao desconhecida' }, 400)
  } catch (e) { return J({ ok: false, error: String((e as Error).message || e) }, 500) }
})
