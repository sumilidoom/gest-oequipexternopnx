// cmd-rota — rota de visitas com a MENOR DISTÂNCIA de ida e volta (Google Routes API).
// 1) Matriz do Google entre a base e os clientes define a ordem com menos quilômetros (exata até 10 paradas).
// 2) Cada trecho pede ao Google o caminho mais curto (SHORTER_DISTANCE) e as alternativas; fica o de menor distância.
// POST { origem:{lat,lng}, paradas:[{id,lat,lng}] } com sessão do comodatos (ou x-cron-key).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' }
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
type P = { id?: number; lat: number; lng: number }
const wp = (p: P) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } })
const API = 'https://routes.googleapis.com/'
const seg = (d: unknown) => parseInt(String(d || '0'), 10) || 0

async function google(caminho: string, campos: string, corpo: unknown) {
  const r = await fetch(API + caminho, { method: 'POST', body: JSON.stringify(corpo),
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': (Deno.env.get('GOOGLE_MAPS_KEY') || '').trim(), 'X-Goog-FieldMask': campos } })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error('Google Rotas: ' + ((Array.isArray(d) ? d[0] : d)?.error?.message || r.status))
  return d
}
async function trecho(a: P, b: P) {
  const campos = 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.routeLabels'
  const base = { origin: wp(a), destination: wp(b), travelMode: 'DRIVE', languageCode: 'pt-BR', regionCode: 'BR', computeAlternativeRoutes: true }
  let d: any
  try { d = await google('directions/v2:computeRoutes', campos, { ...base, requestedReferenceRoutes: ['SHORTER_DISTANCE'] }) }
  catch { d = await google('directions/v2:computeRoutes', campos, base) }
  const rs = (d.routes || []).filter((r: any) => r.polyline?.encodedPolyline)
  // mesmo ponto (cliente ao lado): o Google pode devolver rota sem traçado
  if (!rs.length) { if (d.routes?.length) return { m: 0, s: 0, pts: [] as number[][], rapida_m: 0 }; throw new Error('o Google não achou caminho entre dois pontos da rota') }
  const c = rs.reduce((x: any, y: any) => ((y.distanceMeters || 0) < (x.distanceMeters || 0) ? y : x))
  const rapida = rs.find((r: any) => r.routeLabels?.includes('DEFAULT_ROUTE')) || rs[0]
  return { m: c.distanceMeters || 0, s: seg(c.duration), pts: decodificar(c.polyline.encodedPolyline), rapida_m: rapida.distanceMeters || 0 }
}
async function matriz(pts: P[]) {
  const n = pts.length, D = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)))
  const w = pts.map((p) => ({ waypoint: wp(p) }))
  // no máximo 625 elementos por chamada: divide as origens
  const passo = Math.max(1, Math.floor(625 / n))
  for (let i = 0; i < n; i += passo) {
    const l = await google('distanceMatrix/v2:computeRouteMatrix', 'originIndex,destinationIndex,distanceMeters,condition', { origins: w.slice(i, i + passo), destinations: w, travelMode: 'DRIVE' })
    for (const e of l) { const o = i + (e.originIndex || 0), k = e.destinationIndex || 0; if (o !== k && e.condition === 'ROUTE_EXISTS') D[o][k] = e.distanceMeters || 0 }
  }
  return D
}
// ordem dos pontos 1..n-1 saindo do 0 e voltando ao 0
function melhorOrdem(D: number[][]): number[] {
  const n = D.length - 1
  if (n <= 1) return n ? [1] : []
  if (n <= 10) {
    const N = 1 << n, custo = Array.from({ length: N }, () => new Array(n).fill(Infinity)), de = Array.from({ length: N }, () => new Array(n).fill(-1))
    for (let j = 0; j < n; j++) custo[1 << j][j] = D[0][j + 1]
    for (let S = 1; S < N; S++) for (let j = 0; j < n; j++) if (custo[S][j] < Infinity) for (let k = 0; k < n; k++) if (!(S & (1 << k))) {
      const T = S | (1 << k), c = custo[S][j] + D[j + 1][k + 1]
      if (c < custo[T][k]) { custo[T][k] = c; de[T][k] = j }
    }
    let S = N - 1, j = 0
    for (let k = 1; k < n; k++) if (custo[S][k] + D[k + 1][0] < custo[S][j] + D[j + 1][0]) j = k
    if (custo[S][j] === Infinity) throw new Error('o Google não achou caminho para algum cliente do dia')
    const o: number[] = []
    while (j >= 0) { o.unshift(j + 1); const a = de[S][j]; S ^= 1 << j; j = a }
    return o
  }
  const o: number[] = [], falta = new Set(Array.from({ length: n }, (_, i) => i + 1)); let at = 0
  while (falta.size) { const p = [...falta].reduce((a, b) => (D[at][b] < D[at][a] ? b : a)); o.push(p); falta.delete(p); at = p }
  const total = (x: number[]) => x.reduce((t, p, i) => t + D[i ? x[i - 1] : 0][p], 0) + D[x[x.length - 1]][0]
  for (let mudou = true; mudou;) { mudou = false
    for (let i = 0; i < n - 1; i++) for (let k = i + 1; k < n; k++) { const x = [...o.slice(0, i), ...o.slice(i, k + 1).reverse(), ...o.slice(k + 1)]; if (total(x) < total(o) - 1) { o.splice(0, n, ...x); mudou = true } } }
  return o
}
function decodificar(s: string) {
  const r: number[][] = []; let i = 0, a = 0, o = 0
  while (i < s.length) { const v = [0, 0]
    for (const k of [0, 1]) { let b, sh = 0, x = 0; do { b = s.charCodeAt(i++) - 63; x |= (b & 31) << sh; sh += 5 } while (b >= 32); v[k] = x & 1 ? ~(x >> 1) : x >> 1 }
    a += v[0]; o += v[1]; r.push([a, o]) }
  return r
}
function codificar(pts: number[][]) {
  let s = '', a = 0, o = 0
  const um = (v: number) => { let x = v < 0 ? ~(v << 1) : v << 1, t = ''; while (x >= 32) { t += String.fromCharCode((32 | (x & 31)) + 63); x >>= 5 } return t + String.fromCharCode(x + 63) }
  for (const [y, x] of pts) { s += um(y - a) + um(x - o); a = y; o = x }
  return s
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const corpo = await req.json().catch(() => ({}))
    const cron = req.headers.get('x-cron-key')
    let ok = false
    if (cron) { const { data } = await db.from('cmd_segredos').select('valor').eq('chave', 'cron_secret').single(); ok = !!data?.valor && data.valor === cron }
    if (!ok) {
      const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
      const { data: u } = token ? await db.auth.getUser(token) : { data: null }
      const { data: cu } = u?.user ? await db.from('cmd_usuarios').select('ativo').eq('user_id', u.user.id).maybeSingle() : { data: null }
      if (!cu?.ativo) return J({ ok: false, error: 'nao autorizado' }, 401)
    }
    const num = (p: any): P => ({ id: p.id, lat: Number(p.lat), lng: Number(p.lng) })
    const vale = (p: P) => Number.isFinite(p.lat) && Number.isFinite(p.lng)
    const base = num(corpo.origem || {}), l = (corpo.paradas || []).map(num).filter(vale)
    if (!vale(base) || !l.length) throw new Error('rota sem saída ou sem clientes')
    if (l.length > 25) throw new Error('no máximo 25 clientes por rota')
    const pts = [base, ...l]
    const ordem = l.length > 1 ? melhorOrdem(await matriz(pts)) : [1]
    const seq = [0, ...ordem, 0]
    const ts = await Promise.all(seq.slice(1).map((p, i) => trecho(pts[seq[i]], pts[p])))
    return J({ ok: true, ordem: ordem.map((k) => pts[k].id), distancia_m: ts.reduce((t, x) => t + x.m, 0), duracao_s: ts.reduce((t, x) => t + x.s, 0),
      rapida_m: ts.reduce((t, x) => t + x.rapida_m, 0), trechos: ts.map((x) => ({ m: x.m, s: x.s })), polyline: codificar(ts.flatMap((x) => x.pts)) })
  } catch (e) { return J({ ok: false, error: String((e as Error).message || e) }) }
})
