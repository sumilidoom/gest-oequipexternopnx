// cmd-visitas — apoio ao mapa de visitas técnicas (sessão do comodatos). Usa as mesmas chaves do Google do sistema de pendências
// (secrets do projeto: GOOGLE_MAPS_BROWSER_KEY para o mapa na tela; GOOGLE_MAPS_KEY para rotas e localização no servidor).
// POST { acao: 'config' }     -> chaves do Google Maps para o navegador (a do navegador e, se o Google recusar o endereço, a do servidor)
// POST { acao: 'enderecos' }  -> traz do Sankhya o endereço dos clientes do mapa sem coordenada
// POST { acao: 'localizar' }  -> localiza no Google (pelo endereço ou, sem endereço, pelo nome) clientes e bases dos técnicos sem coordenada
// enderecos/localizar/rota também aceitam x-cron-key (rotina diária que localiza clientes novos)
// POST { acao: 'rota', origem:{lat,lng}, paradas:[{id,lat,lng}] } -> roteirizador do Google (Routes API, ordem otimizada)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SANKHYA_HOST = Deno.env.get('SANKHYA_HOST') || 'https://api.sankhya.com.br'
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' }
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

// ---------- Google ----------
function chaveServidor() {
  const env = Deno.env.toObject()
  if (env.GOOGLE_MAPS_KEY) return env.GOOGLE_MAPS_KEY.trim()
  const n = Object.keys(env).find((k) => /google|maps|places/i.test(k) && /(key|api|chave)/i.test(k) && !/BROWSER/i.test(k) && String(env[k] || '').trim().length > 20)
  return n ? env[n].trim() : (env.GOOGLE_MAPS_BROWSER_KEY || '').trim()
}
async function chaveNavegador() {
  const e = (Deno.env.get('GOOGLE_MAPS_BROWSER_KEY') || '').trim()
  if (e) return e
  const { data } = await db.from('pend_config').select('valor').eq('chave', 'google_maps_browser_key').maybeSingle()
  return String(data?.valor || '').trim() || chaveServidor()
}
// Ceará e arredores (Piauí/RN/PB) para não aceitar resultado em outro estado
const CAIXA = { low: { latitude: -10.0, longitude: -43.5 }, high: { latitude: -2.5, longitude: -34.7 } }
const dentro = (lat: number, lng: number) => lat >= CAIXA.low.latitude && lat <= CAIXA.high.latitude && lng >= CAIXA.low.longitude && lng <= CAIXA.high.longitude
async function localizarTexto(texto: string): Promise<{ lat: number; lng: number; endereco: string } | null> {
  const key = chaveServidor(); if (!key) throw new Error('sem chave do Google')
  try {
    const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.location,places.formattedAddress' },
      body: JSON.stringify({ textQuery: texto, regionCode: 'BR', languageCode: 'pt-BR', locationBias: { rectangle: CAIXA } }),
    })
    const d = await r.json()
    const p = d.places?.[0]
    if (p?.location && dentro(p.location.latitude, p.location.longitude)) return { lat: p.location.latitude, lng: p.location.longitude, endereco: p.formattedAddress || '' }
  } catch { /* tenta o Geocoding */ }
  try {
    const r = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?region=br&language=pt-BR&address=${encodeURIComponent(texto)}&key=${key}`)
    const d = await r.json()
    const g = d.results?.[0]
    if (g && dentro(g.geometry.location.lat, g.geometry.location.lng)) return { lat: g.geometry.location.lat, lng: g.geometry.location.lng, endereco: g.formatted_address || '' }
  } catch { /* sem resultado */ }
  return null
}
const limparNome = (n: string) => n.replace(/\(.*?\)/g, ' ').replace(/\b(INATIVAD[OA]|INATIVO|INATIV|INAT)\b/gi, ' ').replace(/[-–]/g, ' ').replace(/\s+/g, ' ').trim()

async function acaoLocalizar() {
  const agora = new Date().toISOString()
  const semana = new Date(Date.now() - 7 * 864e5).toISOString()
  let ok = 0, falha = 0
  // bases dos técnicos
  const { data: tecs } = await db.from('cmd_tecnicos_manut').select('id, base_endereco, base_lat, base_tentado_em').is('base_lat', null)
  for (const t of tecs || []) {
    if (!t.base_endereco || (t.base_tentado_em && t.base_tentado_em > semana)) continue
    const g = await localizarTexto(t.base_endereco)
    await db.from('cmd_tecnicos_manut').update(g ? { base_lat: g.lat, base_lng: g.lng, base_tentado_em: agora } : { base_tentado_em: agora }).eq('id', t.id)
  }
  // clientes
  const { data: faltam } = await db.from('cmd_v_mapa_clientes').select('id, nome, endereco').is('lat', null).limit(400)
  const ids = (faltam || []).map((f: any) => f.id)
  const { data: geos } = ids.length ? await db.from('cmd_clientes_geo').select('cliente_id, tentado_em').in('cliente_id', ids) : { data: [] }
  const tentado = new Map((geos || []).map((g: any) => [g.cliente_id, g.tentado_em]))
  const fila = (faltam || []).filter((f: any) => !(tentado.get(f.id) && tentado.get(f.id) > semana) && !/REPRESENTANTE/i.test(f.nome || ''))
  const t0 = Date.now()
  for (let i = 0; i < fila.length; i += 5) {
    if (Date.now() - t0 > 110000) break
    await Promise.all(fila.slice(i, i + 5).map(async (f: any) => {
      let g = f.endereco ? await localizarTexto(f.endereco) : null
      let obs = 'localizado pelo endereço'
      if (!g) { g = await localizarTexto(limparNome(f.nome || '') + ', Ceará'); obs = 'localizado pelo nome no Google: confira a posição' }
      const linha: any = { cliente_id: f.id, tentado_em: agora, atualizado_por: 'GOOGLE', atualizado_em: agora }
      if (g) { Object.assign(linha, { lat: g.lat, lng: g.lng, origem: 'GOOGLE', obs }); if (!f.endereco && g.endereco) linha.endereco = g.endereco; ok++ }
      else { Object.assign(linha, { obs: 'não encontrado no Google', origem: f.endereco ? 'SANKHYA' : 'GOOGLE' }); falha++ }
      await db.from('cmd_clientes_geo').upsert(linha, { onConflict: 'cliente_id' })
    }))
  }
  return { ok: true, localizados: ok, nao_encontrados: falha }
}

async function acaoRota(corpo: any) {
  const key = chaveServidor(); if (!key) throw new Error('sem chave do Google')
  const o = corpo.origem, l = (corpo.paradas || []).filter((p: any) => p && p.lat != null && p.lng != null)
  if (!o || !l.length) throw new Error('rota sem origem ou paradas')
  if (l.length > 25) throw new Error('o Google otimiza no máximo 25 paradas por rota')
  const wp = (p: any) => ({ location: { latLng: { latitude: Number(p.lat), longitude: Number(p.lng) } } })
  const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.optimizedIntermediateWaypointIndex' },
    body: JSON.stringify({ origin: wp(o), destination: wp(corpo.destino || o), intermediates: l.map(wp), travelMode: 'DRIVE',
      optimizeWaypointOrder: l.length > 1, languageCode: 'pt-BR', regionCode: 'BR' }),
  })
  const d = await r.json()
  if (!r.ok || !d.routes?.[0]) throw new Error('Google Rotas: ' + (d.error?.message || r.status))
  const rt = d.routes[0]
  const idx: number[] = rt.optimizedIntermediateWaypointIndex?.length && rt.optimizedIntermediateWaypointIndex[0] >= 0 ? rt.optimizedIntermediateWaypointIndex : l.map((_: any, k: number) => k)
  return { ok: true, ordem: idx.map((k) => l[k].id), distancia_m: rt.distanceMeters || 0,
    duracao_s: parseInt(String(rt.duration || '0').replace('s', ''), 10) || 0, polyline: rt.polyline?.encodedPolyline || null }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const corpo = await req.json().catch(() => ({}))
    const cron = req.headers.get('x-cron-key')
    let rotina = false
    if (cron && corpo.acao !== 'config') {
      const { data } = await db.from('cmd_segredos').select('valor').eq('chave', 'cron_secret').single()
      rotina = !!data?.valor && data.valor === cron
    }
    if (!rotina) {
      const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
      const { data: u } = token ? await db.auth.getUser(token) : { data: null }
      if (!u?.user) return J({ ok: false, error: 'nao autorizado' }, 401)
      const { data: cu } = await db.from('cmd_usuarios').select('nomusu, ativo').eq('user_id', u.user.id).maybeSingle()
      if (!cu?.ativo) return J({ ok: false, error: 'nao autorizado' }, 401)
    }
    if (corpo.acao === 'config') return J({ ok: true, maps_key: await chaveNavegador(), maps_key_srv: chaveServidor() })
    if (corpo.acao === 'localizar') return J(await acaoLocalizar())
    if (corpo.acao === 'rota') return J(await acaoRota(corpo))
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
