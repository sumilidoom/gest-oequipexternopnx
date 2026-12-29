// cmd-visitas — apoio ao mapa de visitas técnicas.
// POST { acao: 'enderecos' } (sessão do comodatos): traz do Sankhya o endereço dos clientes do mapa que ainda não têm
// coordenada nem endereço, para o navegador localizar no Google.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SANKHYA_HOST = Deno.env.get('SANKHYA_HOST') || 'https://api.sankhya.com.br'
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })

async function sankhyaToken() {
  const res = await fetch(`${SANKHYA_HOST}/authenticate`, {
    method: 'POST',
    headers: { 'X-Token': Deno.env.get('SANKHYA_XTOKEN')!, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: Deno.env.get('SANKHYA_CLIENT_ID')!, client_secret: Deno.env.get('SANKHYA_CLIENT_SECRET')!, grant_type: 'client_credentials' }).toString(),
  })
  if (!res.ok) throw new Error(`autenticacao Sankhya (${res.status})`)
  const d = await res.json()
  return d.access_token || d.bearerToken || d.token
}
async function q(token: string, sql: string) {
  const res = await fetch(`${SANKHYA_HOST}/gateway/v1/mge/service.sbr?serviceName=DbExplorerSP.executeQuery&outputType=json`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ serviceName: 'DbExplorerSP.executeQuery', requestBody: { sql } }),
  })
  const d = await res.json()
  if (String(d?.status) !== '1') throw new Error('Sankhya: ' + String(d?.statusMessage || '').slice(0, 300))
  const meta: string[] = d.responseBody?.fieldsMetadata?.map((f: any) => f.name) || []
  return (d.responseBody?.rows || []).map((r: any[]) => Object.fromEntries(meta.map((n, i) => [n, r[i]])))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
    const { data: u } = token ? await db.auth.getUser(token) : { data: null }
    if (!u?.user) return J({ ok: false, error: 'nao autorizado' }, 401)
    const { data: cu } = await db.from('cmd_usuarios').select('nomusu, ativo').eq('user_id', u.user.id).maybeSingle()
    if (!cu?.ativo) return J({ ok: false, error: 'nao autorizado' }, 401)
    const corpo = await req.json().catch(() => ({}))
    if (corpo.acao !== 'enderecos') return J({ ok: false, error: 'acao desconhecida' }, 400)

    const { data: faltam } = await db.from('cmd_v_mapa_clientes').select('id, codparc').is('lat', null).is('endereco', null).not('codparc', 'is', null).limit(300)
    if (!faltam?.length) return J({ ok: true, enderecos: 0 })
    const tk = await sankhyaToken()
    const cods = [...new Set(faltam.map((f: any) => Number(f.codparc)).filter((n) => Number.isInteger(n) && n > 0))]
    const linhas = await q(tk, `SELECT P.CODPARC, E.TIPO, E.NOMEEND, P.NUMEND, P.COMPLEMENTO, B.NOMEBAI, C.NOMECID, U.UF, P.CEP
      FROM TGFPAR P LEFT JOIN TSIEND E ON E.CODEND = P.CODEND LEFT JOIN TSIBAI B ON B.CODBAI = P.CODBAI
      LEFT JOIN TSICID C ON C.CODCID = P.CODCID LEFT JOIN TSIUFS U ON U.CODUF = C.UF
      WHERE P.CODPARC IN (${cods.join(',')})`)
    const porCod = new Map(linhas.map((r: any) => [Number(r.CODPARC), r]))
    const tipos: Record<string, string> = { R: 'Rua', RUA: 'Rua', AV: 'Avenida', AVENIDA: 'Avenida', A: 'Avenida', TV: 'Travessa', T: 'Travessa', ROD: 'Rodovia', AL: 'Alameda', PC: 'Praça', EST: 'Estrada' }
    let n = 0
    for (const f of faltam) {
      const r: any = porCod.get(Number(f.codparc))
      if (!r || !r.NOMECID) continue
      const tp = String(r.TIPO || '').trim().toUpperCase()
      const rua = [tipos[tp] ?? (tp.length > 3 ? tp : ''), r.NOMEEND || ''].join(' ').trim()
      const endereco = [[rua, r.NUMEND].filter((x) => x && String(x).trim() && !/^(0+|S\/?N)$/i.test(String(x).trim())).join(', '), r.NOMEBAI,
        `${r.NOMECID}${r.UF ? ' - ' + r.UF : ''}`, r.CEP ? String(r.CEP).replace(/^(\d{5})(\d{3})$/, '$1-$2') : ''].filter(Boolean).join(', ')
      const { error } = await db.from('cmd_clientes_geo').upsert({ cliente_id: f.id, endereco, origem: 'SANKHYA', atualizado_por: 'SANKHYA', atualizado_em: new Date().toISOString() }, { onConflict: 'cliente_id', ignoreDuplicates: false })
      if (!error) n++
    }
    return J({ ok: true, enderecos: n })
  } catch (e) {
    return J({ ok: false, error: String((e as Error).message || e) }, 500)
  }
})
