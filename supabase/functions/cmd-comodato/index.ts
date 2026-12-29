// cmd-comodato — Comodatos: notas no Sankhya geradas e confirmadas pelo sistema, e plaquetas (bens imobilizados).
// Acoes (POST { acao, ... }, Authorization = sessao do comodatos; bens_sync aceita x-cron-key):
//   bens_sync                      copia as plaquetas dos equipamentos do Sankhya (TCIBEM + ultima localizacao TCILOC)
//   gerar_notas   { ocorrencia_id } cria remessa (itens ENTREGAR) e/ou retorno (itens RECOLHER), uma linha por plaqueta,
//                                   com o bem imobilizado informado; a nota fica pendente no Sankhya
//   confirmar_nota { nota_id }      confirma no Sankhya (transmite a NF-e) e movimenta as plaquetas no sistema
//   atualizar_nota { nota_id }      relê a nota no Sankhya (confirmada ou excluida por la)
// Gerar e confirmar: so aprovadores (cmd_config.comodato_aprovadores). Mesmo caminho de API do sistema de transferencias.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SANKHYA_HOST = Deno.env.get('SANKHYA_HOST') || 'https://api.sankhya.com.br'
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key',
}
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
class Falha extends Error { constructor(public status: number, msg: string) { super(msg) } }

// ───────── Sankhya ─────────
let bearerCache: { token: string; exp: number } | null = null
async function sankhyaAuth(): Promise<string> {
  if (bearerCache && bearerCache.exp > Date.now()) return bearerCache.token
  const res = await fetch(`${SANKHYA_HOST}/authenticate`, {
    method: 'POST',
    headers: { 'X-Token': Deno.env.get('SANKHYA_XTOKEN')!, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: Deno.env.get('SANKHYA_CLIENT_ID')!, client_secret: Deno.env.get('SANKHYA_CLIENT_SECRET')!, grant_type: 'client_credentials' }).toString(),
  })
  if (!res.ok) throw new Error(`autenticacao Sankhya (${res.status}): ${(await res.text()).slice(0, 300)}`)
  const d = await res.json()
  const token = d.access_token || d.bearerToken || d.token
  if (!token) throw new Error('Sankhya nao devolveu access_token')
  bearerCache = { token, exp: Date.now() + 4 * 60 * 1000 }
  return token
}
function decodeMsg(m: string) {
  try { if (/^[A-Za-z0-9+/=]+$/.test(m) && m.length % 4 === 0) return new TextDecoder().decode(Uint8Array.from(atob(m), (c) => c.charCodeAt(0))) } catch { /* */ }
  return m
}
let fila: Promise<unknown> = Promise.resolve()
function emFila<T>(fn: () => Promise<T>): Promise<T> { const p = fila.then(fn, fn); fila = p.catch(() => {}); return p }
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function sk(modulo: 'mge' | 'mgecom', serviceName: string, requestBody: unknown): Promise<any> {
  return await emFila(async () => {
    for (let t = 1; ; t++) {
      const res = await fetch(`${SANKHYA_HOST}/gateway/v1/${modulo}/service.sbr?serviceName=${serviceName}&outputType=json`, {
        method: 'POST', headers: { Authorization: `Bearer ${await sankhyaAuth()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceName, requestBody }),
      })
      const txt = await res.text()
      let d: any
      try { d = JSON.parse(txt) } catch { throw new Error(`${serviceName}: resposta invalida (${res.status}) ${txt.slice(0, 300)}`) }
      if (String(d?.status) === '1') return d.responseBody
      const msg = d?.statusMessage ? decodeMsg(d.statusMessage) : JSON.stringify(d).slice(0, 500)
      if (t < 4 && /concorr[eê]ncia|simultaneamente/i.test(msg)) { await espera(400 * t); continue }
      throw new Error(`${serviceName}: ${msg}`)
    }
  })
}
async function q(sql: string): Promise<Record<string, any>[]> {
  const b = await sk('mge', 'DbExplorerSP.executeQuery', { sql })
  const meta: string[] = b?.fieldsMetadata?.map((f: any) => f.name) || []
  return (b?.rows || []).map((r: any[]) => Object.fromEntries(meta.map((n, i) => [n, r[i]])))
}
const v = (x: unknown) => ({ $: x == null ? '' : String(x) })
const inteiro = (x: unknown) => { const n = Number(x); if (!Number.isInteger(n) || n < 0) throw new Falha(400, 'codigo invalido'); return n }
const hojeBR = () => new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' })
const dataSk = (s: string | null) => (s ? `${s.slice(4, 8)}-${s.slice(2, 4)}-${s.slice(0, 2)}` : null) // DDMMYYYY -> ISO
// literal SQL sem aspas nem "--" (o gateway trata "--" como comentario)
const lit = (s: string) => `'${String(s).replace(/'/g, '').replace(/-/g, "'||CHR(45)||'")}'`
const lotes = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

// ───────── usuario e configuracao ─────────
async function usuario(req: Request) {
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data, error } = await db.auth.getUser(token)
  if (error || !data?.user) return null
  const { data: u } = await db.from('cmd_usuarios').select('nomusu, ativo').eq('user_id', data.user.id).maybeSingle()
  return u?.ativo ? String(u.nomusu) : null
}
async function config() {
  const { data } = await db.from('cmd_config').select('chave, valor')
  const c = Object.fromEntries((data || []).map((x: any) => [x.chave, x.valor]))
  return {
    aprovadores: String(c.comodato_aprovadores || '').toUpperCase().split(',').map((s) => s.trim()).filter(Boolean),
    codemp: Number(c.comodato_codemp || 1),
    topRemessa: Number(c.comodato_top_remessa || 1156),
    topRetorno: Number(c.comodato_top_retorno || 1997),
    codnat: String(c.comodato_codnat || '202010005'),
    cencusRemessa: String(c.comodato_cencus_remessa || '111000'),
    cencusRetorno: String(c.comodato_cencus_retorno || '126000'),
    local: Number(c.comodato_local || 301000),
    grupoEquip: String(c.estoque_grupo_equipamentos || '90000').replace(/[^0-9,]/g, '') || '90000',
  }
}
async function evento(ocorrencia_id: number, tipo: string, texto: string, usuario: string) {
  await db.from('cmd_ocorrencia_eventos').insert({ ocorrencia_id, tipo, texto, usuario })
}

// ───────── plaquetas ─────────
async function bensSync() {
  const c = await config()
  const [{ data: eq }, { data: est }] = await Promise.all([
    db.from('cmd_v_equipamentos').select('codprod'),
    db.from('cmd_estoque').select('codprod'),
  ])
  const cods = [...new Set([...(eq || []), ...(est || [])].map((x: any) => Number(x.codprod)))].filter(Boolean)
  if (!cods.length) return { bens: 0 }
  const linhas: Record<string, any>[] = []
  for (const l of lotes(cods, 400)) {
    linhas.push(...(await q(
      `SELECT B.CODPROD, B.CODBEM, B.DESCRBEM, B.CODEMP, B.DTBAIXA, B.DTCOMPRA, X.TOP, X.CODPARC, X.NUNOTA, X.DT
         FROM TCIBEM B
         LEFT JOIN (SELECT L.CODPROD, L.CODBEM,
                           MAX(C.CODTIPOPER) KEEP (DENSE_RANK LAST ORDER BY L.DTENTRADA, L.NUNOTA) TOP,
                           MAX(C.CODPARC) KEEP (DENSE_RANK LAST ORDER BY L.DTENTRADA, L.NUNOTA) CODPARC,
                           MAX(L.NUNOTA) KEEP (DENSE_RANK LAST ORDER BY L.DTENTRADA, L.NUNOTA) NUNOTA,
                           MAX(L.DTENTRADA) DT
                      FROM TCILOC L LEFT JOIN TGFCAB C ON C.NUNOTA = L.NUNOTA
                     WHERE L.CODPROD IN (${l.join(',')}) GROUP BY L.CODPROD, L.CODBEM) X
           ON X.CODPROD = B.CODPROD AND X.CODBEM = B.CODBEM
        WHERE B.CODBEM <> '<TODOS>' AND B.CODPROD IN (${l.join(',')})`)))
  }
  // clientes que aparecem como possuidores
  const codparcs = [...new Set(linhas.filter((r) => Number(r.TOP) === c.topRemessa && !r.DTBAIXA).map((r) => Number(r.CODPARC)))]
  const idPorCodparc = new Map<number, number>()
  for (const l of lotes(codparcs, 500)) {
    const { data } = await db.from('cmd_clientes').select('id, codparc').in('codparc', l)
    for (const x of data || []) idPorCodparc.set(Number(x.codparc), x.id)
    const faltam = l.filter((cp) => !idPorCodparc.has(cp))
    if (faltam.length) {
      const { data: ps } = await db.from('cmd_parceiros_sankhya').select('codparc, nomeparc, razaosocial, cgc_cpf').in('codparc', faltam)
      if (ps?.length) {
        const { data: novos } = await db.from('cmd_clientes').insert(ps.map((p: any) => ({ codparc: p.codparc, nome: p.nomeparc || p.razaosocial, cnpj_cpf: p.cgc_cpf }))).select('id, codparc')
        for (const x of novos || []) idPorCodparc.set(Number(x.codparc), x.id)
      }
    }
  }
  const { data: atuais } = await db.from('cmd_bens').select('codprod, codbem, confirmado')
  const confirmados = new Set((atuais || []).filter((b: any) => b.confirmado).map((b: any) => `${b.codprod}|${b.codbem}`))
  const agora = new Date().toISOString()
  const reg = linhas.map((r) => {
    const chave = `${Number(r.CODPROD)}|${r.CODBEM}`
    const base: any = { codprod: Number(r.CODPROD), codbem: String(r.CODBEM), descricao: r.DESCRBEM, codemp: Number(r.CODEMP) || null, dtcompra: dataSk(r.DTCOMPRA), sankhya: true, atualizado_em: agora }
    if (r.DTBAIXA) return { ...base, situacao: 'BAIXADO', cliente_id: null, codparc: null, confirmado: true }
    if (confirmados.has(chave)) return base
    const noCliente = Number(r.TOP) === c.topRemessa
    return {
      ...base, situacao: noCliente ? 'CLIENTE' : 'ESTOQUE', confirmado: false,
      cliente_id: noCliente ? idPorCodparc.get(Number(r.CODPARC)) ?? null : null, codparc: noCliente ? Number(r.CODPARC) : null,
      ultima_nunota: r.NUNOTA ? Number(r.NUNOTA) : null, ultima_data: dataSk(r.DT),
    }
  })
  // linhas com e sem situacao vao em upserts separados (upsert exige as mesmas colunas no lote)
  const completos = reg.filter((r) => 'situacao' in r), parciais = reg.filter((r) => !('situacao' in r))
  for (const l of lotes(completos, 500)) {
    const { error } = await db.from('cmd_bens').upsert(l, { onConflict: 'codprod,codbem' })
    if (error) throw new Error('cmd_bens: ' + error.message)
  }
  for (const l of lotes(parciais, 500)) {
    const { error } = await db.from('cmd_bens').upsert(l, { onConflict: 'codprod,codbem' })
    if (error) throw new Error('cmd_bens: ' + error.message)
  }
  return { bens: reg.length }
}

// ───────── notas ─────────
async function infoTop(top: number) {
  const r = await q(`SELECT T.TIPMOV, T.ATIVO, T.ATUALBEM, TO_CHAR(T.DHALTER,'DD/MM/YYYY HH24:MI:SS') DH FROM TGFTOP T
    WHERE T.CODTIPOPER = ${inteiro(top)} AND T.DHALTER = (SELECT MAX(X.DHALTER) FROM TGFTOP X WHERE X.CODTIPOPER = T.CODTIPOPER)`)
  if (!r.length) throw new Falha(400, `TOP ${top} nao encontrada no Sankhya`)
  if (r[0].ATIVO !== 'S') throw new Falha(400, `TOP ${top} esta inativa no Sankhya`)
  return r[0]
}
async function statusSk(nunota: number) {
  const r = await q(`SELECT NUNOTA, NUMNOTA, STATUSNOTA, STATUSNFE FROM TGFCAB WHERE NUNOTA = ${inteiro(nunota)}`)
  return r[0] || null
}
// nota que saiu da TGFCAB: cancelada (vai para a TGFCAN com o motivo) ou simplesmente excluida
async function canceladaSk(nunota: number) {
  const r = await q(`SELECT MOTCANCEL, TO_CHAR(DTCANC,'DD/MM/YYYY HH24:MI') DT FROM TGFCAN WHERE NUNOTA = ${inteiro(nunota)}`)
  return r[0] ? `${r[0].MOTCANCEL || 'sem motivo informado'} (cancelada em ${r[0].DT})` : null
}
async function notaSumiu(nota: any, user: string) {
  const canc = await canceladaSk(nota.nunota)
  if (canc) {
    const { error } = await db.rpc('cmd_oc_desfazer_nota', { p_nota_id: nota.id, p_usuario: user, p_motivo: canc })
    if (error) throw new Error('desfazer movimentacao: ' + error.message)
    return 'CANCELADA'
  }
  await db.from('cmd_oc_notas_sk').update({ status: 'EXCLUIDA', atualizado_em: new Date().toISOString() }).eq('id', nota.id)
  await evento(nota.ocorrencia_id, 'NOTA_EXCLUIDA', `A nota ${nota.nunota} foi excluída no Sankhya`, user)
  return 'EXCLUIDA'
}
// notas confirmadas pelo sistema nos ultimos 30 dias que foram canceladas no Sankhya
async function conferirCanceladas() {
  const desde = new Date(Date.now() - 30 * 86400000).toISOString()
  const { data } = await db.from('cmd_oc_notas_sk').select('*').eq('status', 'CONFIRMADA').gte('confirmado_em', desde).not('nunota', 'is', null)
  if (!data?.length) return 0
  const can = await q(`SELECT NUNOTA FROM TGFCAN WHERE NUNOTA IN (${data.map((n: any) => inteiro(n.nunota)).join(',')})`)
  const canc = new Set(can.map((r) => Number(r.NUNOTA)))
  let n = 0
  for (const nota of data.filter((x: any) => canc.has(Number(x.nunota)))) { await notaSumiu(nota, 'SISTEMA'); n++ }
  return n
}

// Plaqueta criada no sistema (equipamento sem patrimonio no cliente): cadastra o bem no Sankhya (Imobilizado / TCIBEM),
// como e feito na tela de cadastro de bens: sem nota de origem, valor de aquisicao igual ao do ultimo bem do produto.
async function cadastrarBemSankhya(b: any, codemp: number, user: string, ocId: number) {
  const ja = await q(`SELECT COUNT(*) N FROM TCIBEM WHERE CODPROD = ${inteiro(b.codprod)} AND CODBEM = ${lit(b.codbem)}`)
  if (!Number(ja[0]?.N)) {
    const ref = await q(`SELECT X.VLR, X.ABREV, (SELECT DESCRPROD FROM TGFPRO WHERE CODPROD = ${inteiro(b.codprod)}) PROD
        FROM (SELECT MAX(VLRAQUISICAO) KEEP (DENSE_RANK LAST ORDER BY DTCOMPRA NULLS FIRST) VLR,
                     MAX(DESCRABREV) KEEP (DENSE_RANK LAST ORDER BY DTCOMPRA NULLS FIRST) ABREV
                FROM TCIBEM WHERE CODPROD = ${inteiro(b.codprod)} AND CODBEM <> '<TODOS>' AND VLRAQUISICAO > 0) X`)
    const vlr = Number(ref[0]?.VLR) || 0
    const prod = String(ref[0]?.PROD || b.descricao || '')
    const num = (String(b.codbem).match(/(\d+)$/) || [])[1] || b.codbem
    const descr = `${prod} - ${num}`.slice(0, 100)
    const abrev = String(ref[0]?.ABREV || prod).slice(0, 40)
    const hoje = hojeBR()
    const campos: [string, unknown][] = [
      ['CODBEM', b.codbem], ['CODPROD', b.codprod], ['CODEMP', codemp], ['DESCRBEM', descr], ['DESCRABREV', abrev],
      ['DTCOMPRA', hoje], ['DTINICIODEP', hoje], ['VLRAQUISICAO', vlr], ['VLRDEP', vlr], ['TEMDEPRECIACAO', 'S'],
      ['TIPOENTCIAP', 'IM'], ['NUNOTA', 0],
    ]
    await sk('mge', 'DatasetSP.save', {
      entityName: 'Imobilizado', standAlone: false, fields: campos.map(([k]) => k),
      records: [{ values: Object.fromEntries(campos.map(([, v], i) => [String(i), String(v)])) }],
    })
    const conf = await q(`SELECT COUNT(*) N FROM TCIBEM WHERE CODPROD = ${inteiro(b.codprod)} AND CODBEM = ${lit(b.codbem)}`)
    if (!Number(conf[0]?.N)) throw new Error(`a plaqueta ${b.codbem} nao foi cadastrada no Sankhya`)
  }
  await db.from('cmd_bens').update({ sankhya: true, atualizado_em: new Date().toISOString() }).eq('codprod', b.codprod).eq('codbem', b.codbem)
  await evento(ocId, 'PLAQUETA_SANKHYA', `Plaqueta ${b.codbem} cadastrada no Sankhya (imobilizado)`, user)
}

// Produto sem preco de tabela: valor das ultimas notas de comodato confirmadas do produto; senao, valor de aquisicao do bem.
const cacheValor = new Map<number, number>()
async function valorReferencia(codprod: number, c: any): Promise<number> {
  if (cacheValor.has(codprod)) return cacheValor.get(codprod)!
  const r = await q(`SELECT (SELECT MAX(I.VLRUNIT) KEEP (DENSE_RANK LAST ORDER BY C.DTNEG, C.NUNOTA) FROM TGFITE I JOIN TGFCAB C ON C.NUNOTA = I.NUNOTA
        WHERE I.CODPROD = ${inteiro(codprod)} AND C.CODTIPOPER IN (${inteiro(c.topRemessa)}, ${inteiro(c.topRetorno)}, 1271, 1997) AND C.STATUSNOTA = 'L' AND I.VLRUNIT > 0) NOTA,
      (SELECT MAX(VLRAQUISICAO) KEEP (DENSE_RANK LAST ORDER BY DTCOMPRA NULLS FIRST) FROM TCIBEM WHERE CODPROD = ${inteiro(codprod)} AND VLRAQUISICAO > 0) BEM FROM DUAL`)
  const vlr = Number(r[0]?.NOTA) || Number(r[0]?.BEM) || 0
  if (vlr <= 0) throw new Error(`o produto ${codprod} nao tem preco de tabela nem valor de referencia em notas de comodato anteriores`)
  cacheValor.set(codprod, vlr)
  return vlr
}

// Remessas (TOP de remessa) no Sankhya que podem ser a NF-e referenciada do retorno:
// as que levaram as plaquetas recolhidas e, como pista, as que levaram os mesmos equipamentos para o cliente.
async function chavesRemessa(oc: any, c: any) {
  const rec = (oc.itens || []).filter((i: any) => i.movimento === 'RECOLHER' && i.codprod)
  const pares = rec.flatMap((i: any) => (i.bens || []).map((b: any) => `(L.CODPROD = ${inteiro(i.codprod)} AND L.CODBEM = ${lit(b.codbem)})`))
  const cods = [...new Set(rec.map((i: any) => inteiro(i.codprod)))]
  const porPlaqueta = pares.length ? await q(`SELECT C.CHAVENFE, C.NUMNOTA, C.NUNOTA, TO_CHAR(C.DTNEG,'DD/MM/YYYY') DT, COUNT(*) QTD,
        LISTAGG(L.CODBEM, ', ') WITHIN GROUP (ORDER BY L.CODBEM) BENS
      FROM TCILOC L JOIN TGFCAB C ON C.NUNOTA = L.NUNOTA
      WHERE C.CODTIPOPER = ${inteiro(c.topRemessa)} AND C.STATUSNOTA = 'L' AND C.CHAVENFE IS NOT NULL AND C.CODPARC = ${inteiro(oc.codparc)}
        AND (${pares.join(' OR ')})
      GROUP BY C.CHAVENFE, C.NUMNOTA, C.NUNOTA, C.DTNEG ORDER BY C.DTNEG DESC`) : []
  const porProduto = cods.length ? await q(`SELECT * FROM (SELECT C.CHAVENFE, C.NUMNOTA, C.NUNOTA, TO_CHAR(C.DTNEG,'DD/MM/YYYY') DT, SUM(I.QTDNEG) QTD,
        LISTAGG(I.CODPROD, ', ') WITHIN GROUP (ORDER BY I.CODPROD) PRODS
      FROM TGFITE I JOIN TGFCAB C ON C.NUNOTA = I.NUNOTA
      WHERE C.CODTIPOPER = ${inteiro(c.topRemessa)} AND C.STATUSNOTA = 'L' AND C.CHAVENFE IS NOT NULL AND C.CODPARC = ${inteiro(oc.codparc)}
        AND I.CODPROD IN (${cods.join(',')})
      GROUP BY C.CHAVENFE, C.NUMNOTA, C.NUNOTA, C.DTNEG ORDER BY C.DTNEG DESC) WHERE ROWNUM <= 20`) : []
  return {
    por_plaqueta: porPlaqueta.map((r) => ({ chave: String(r.CHAVENFE), numnota: r.NUMNOTA, nunota: r.NUNOTA, data: r.DT, qtd: Number(r.QTD), detalhe: r.BENS })),
    por_produto: porProduto.map((r) => ({ chave: String(r.CHAVENFE), numnota: r.NUMNOTA, nunota: r.NUNOTA, data: r.DT, qtd: Number(r.QTD), detalhe: r.PRODS })),
  }
}

// Observacao da nota, no padrao do comercial:
//   CLIENTE: RETORNO PARCIAL DE 1 UND FREEZER ... .
//   DATA: 29/12/2026
//   REF NF: 225415
//   CHAVE: 2326...
// Retorno TOTAL quando o cliente fica sem nenhum equipamento depois dele; senao PARCIAL.
async function observacaoNota(oc: any, mov: 'REMESSA' | 'RETORNO', itens: any[], chaveRef: string | null) {
  const qtdFmt = (n: number) => (Number.isInteger(n) ? String(n) : String(n).replace('.', ','))
  const desc = itens.map((i: any) => `${qtdFmt(Number(i.qtd))} UND ${String(i.descricao || '').trim()}`).join(', ')
  let acao = 'REMESSA EM COMODATO'
  if (mov === 'RETORNO') {
    const { data: saldo } = await db.from('cmd_v_saldo').select('saldo').eq('codparc', oc.codparc).gt('saldo', 0)
    const total = (saldo || []).reduce((t: number, x: any) => t + Number(x.saldo || 0), 0)
    const volta = itens.reduce((t: number, i: any) => t + Number(i.qtd || 0), 0)
    acao = total - volta <= 0 ? 'RETORNO TOTAL' : 'RETORNO PARCIAL'
  }
  const linhas = [`${String(oc.cliente || '').trim()}: ${acao} DE ${desc}.`, `DATA: ${hojeBR()}`]
  if (chaveRef) {
    linhas.push(`REF NF: ${Number(chaveRef.slice(25, 34))}`) // nNF: posicoes 26 a 34 da chave
    linhas.push(`CHAVE: ${chaveRef}`)
  }
  return linhas.join('\n').toUpperCase()
}

async function gerarNota(oc: any, mov: 'REMESSA' | 'RETORNO', c: Awaited<ReturnType<typeof config>>, user: string) {
  const itens = (oc.itens || []).filter((i: any) => i.movimento === (mov === 'REMESSA' ? 'ENTREGAR' : 'RECOLHER'))
  if (!itens.length) return null
  const top = mov === 'REMESSA' ? c.topRemessa : c.topRetorno
  for (const i of itens) if (!i.codprod) throw new Falha(400, `o item "${i.descricao}" nao tem produto do Sankhya`)

  // produtos com plaqueta cadastrada exigem uma plaqueta por unidade
  const cods = [...new Set(itens.map((i: any) => Number(i.codprod)))]
  const { data: comBem } = await db.from('cmd_bens').select('codprod').in('codprod', cods).limit(1000)
  const temBem = new Set((comBem || []).map((b: any) => Number(b.codprod)))
  for (const i of itens) {
    if (temBem.has(Number(i.codprod)) && (i.bens || []).length !== Number(i.qtd)) {
      throw new Falha(400, `informe as ${i.qtd} plaqueta(s) de "${i.descricao}" (informadas: ${(i.bens || []).length})`)
    }
  }

  // retorno: NF-e de remessa referenciada (informada na ocorrencia, ou a unica remessa das plaquetas no Sankhya)
  let chaveRef: string | null = null
  if (mov === 'RETORNO') {
    chaveRef = oc.chave_nfe_ref || null
    if (!chaveRef) {
      const ch = await chavesRemessa(oc, c)
      const unicas = [...new Set(ch.por_plaqueta.map((x: any) => x.chave))]
      if (unicas.length === 1) {
        chaveRef = unicas[0] as string
        await db.from('cmd_ocorrencias').update({ chave_nfe_ref: chaveRef }).eq('id', oc.id)
        await evento(oc.id, 'CHAVE_REF', `Chave da NF-e de remessa referenciada encontrada no Sankhya: ${chaveRef}`, user)
      } else {
        throw new Falha(400, unicas.length > 1
          ? 'as plaquetas recolhidas sairam em remessas diferentes: escolha a NF-e de remessa referenciada na ocorrencia'
          : 'nenhuma remessa destas plaquetas foi encontrada no Sankhya: informe na ocorrencia a chave da NF-e de remessa referenciada')
      }
    }
  }

  // nota de uma tentativa anterior que ficou so com o cabecalho (sem itens, nao confirmada): reaproveita
  let reaproveitar: number | null = null
  const { data: velhas } = await db.from('cmd_oc_notas_sk').select('id, nunota').eq('ocorrencia_id', oc.id).eq('movimento', mov)
    .eq('status', 'ERRO').not('nunota', 'is', null).order('id', { ascending: false }).limit(1)
  if (velhas?.[0]?.nunota) {
    const r = await q(`SELECT C.STATUSNOTA, (SELECT COUNT(*) FROM TGFITE I WHERE I.NUNOTA = C.NUNOTA) ITENS FROM TGFCAB C WHERE C.NUNOTA = ${inteiro(velhas[0].nunota)}`)
    if (r[0] && r[0].STATUSNOTA === 'A' && Number(r[0].ITENS) === 0) {
      reaproveitar = Number(velhas[0].nunota)
      await db.from('cmd_oc_notas_sk').update({ nunota: null, erro: `Nota ${velhas[0].nunota} reaproveitada na tentativa seguinte` }).eq('id', velhas[0].id)
    } else if (r[0]) {
      throw new Falha(409, `a nota ${velhas[0].nunota} da tentativa anterior ficou incompleta no Sankhya: exclua-a na Central de Notas antes de gerar de novo`)
    }
  }

  const { data: reg, error: eReg } = await db.from('cmd_oc_notas_sk')
    .insert({ ocorrencia_id: oc.id, movimento: mov, codtipoper: top, status: 'GERANDO', criado_por: user, chave_ref: chaveRef }).select('id').single()
  if (eReg) throw new Falha(409, /duplicate|unique/i.test(eReg.message) ? `ja existe ${mov.toLowerCase()} gerada para esta ocorrencia` : eReg.message)

  let nunota: number | null = null
  const linhas: any[] = []
  try {
    // plaquetas novas (so no sistema) precisam existir no Sankhya antes de entrar na nota
    const plaqs = itens.flatMap((i: any) => (i.bens || []).map((b: any) => ({ codprod: Number(i.codprod), codbem: b.codbem })))
    if (plaqs.length) {
      const { data: soSistema } = await db.from('cmd_bens').select('codprod, codbem, descricao').eq('sankhya', false).in('codbem', plaqs.map((p: any) => p.codbem))
      for (const b of (soSistema || []).filter((x: any) => plaqs.some((p: any) => p.codprod === Number(x.codprod) && p.codbem === x.codbem))) {
        await cadastrarBemSankhya(b, c.codemp, user, oc.id)
      }
    }
    const t = await infoTop(top)
    const sug = await sk('mgecom', 'CACSP.sugerirConfiguracoesParceiro', {
      nota: { CODPARC: String(oc.codparc), TIPMOV: t.TIPMOV, CODTIPOPER: String(top), DHTIPOPER: t.DH, NUFOP: '', ISSRETIDO: 'N' },
    })
    const cfgParc = sug?.configuracoes || {}
    // no retorno, usa o mesmo tipo de negociacao das ultimas notas confirmadas da TOP (como sao lancadas a mao)
    if (mov === 'RETORNO') {
      const tv = await q(`SELECT C.CODTIPVENDA, (SELECT TO_CHAR(MAX(T.DHALTER),'DD/MM/YYYY HH24:MI:SS') FROM TGFTPV T WHERE T.CODTIPVENDA = C.CODTIPVENDA) DH FROM TGFCAB C
        WHERE C.NUNOTA = (SELECT MAX(X.NUNOTA) FROM TGFCAB X WHERE X.CODTIPOPER = ${inteiro(top)} AND X.STATUSNOTA = 'L')`)
      if (tv[0]?.CODTIPVENDA != null) { cfgParc.CODTIPVENDA = tv[0].CODTIPVENDA; cfgParc.DHALTER = tv[0].DH }
    }
    const obs = await observacaoNota(oc, mov, itens, chaveRef)
    const cab: Record<string, unknown> = {
      NUNOTA: v(reaproveitar ?? ''), CODEMP: v(c.codemp), CODPARC: v(oc.codparc), TIPMOV: v(t.TIPMOV), CODTIPOPER: v(top), DHTIPOPER: v(t.DH),
      NUMNOTA: v(0), SERIENOTA: v(1), DTNEG: v(`${hojeBR()} 00:00:00`), CODNAT: v(c.codnat),
      CODCENCUS: v(mov === 'REMESSA' ? c.cencusRemessa : c.cencusRetorno),
      CODTIPVENDA: v(cfgParc.CODTIPVENDA ?? 0), CODVEND: v(cfgParc.CODVEND ?? 0), CIF_FOB: v('F'), TIPFRETE: v('N'),
      ISSRETIDO: v('N'), OBSERVACAO: v(obs.toUpperCase().slice(0, 3000)),
    }
    if (cfgParc.DHALTER) cab.DHTIPVENDA = v(cfgParc.DHALTER)
    if (chaveRef) cab.CHAVENFEREF = v(chaveRef)
    const cabRes = await sk('mgecom', 'CACSP.incluirAlterarCabecalhoNota', { nota: { cabecalho: cab } })
    nunota = Number(cabRes?.pk?.NUNOTA?.$) || reaproveitar
    if (!nunota) throw new Error('o Sankhya nao devolveu o numero da nota')
    await db.from('cmd_oc_notas_sk').update({ nunota, atualizado_em: new Date().toISOString() }).eq('id', reg.id)

    for (const i of itens) {
      const unidades: (string | null)[] = (i.bens || []).length ? i.bens.map((b: any) => b.codbem) : [null]
      for (const codbem of unidades) {
        const qtd = codbem ? 1 : Number(i.qtd)
        const ini = await sk('mgecom', 'CACSP.inicializaProdutoItemNota', {
          NOTA: {
            CODTIPOPER: String(top), CODTIPVENDA: String(cfgParc.CODTIPVENDA ?? 0), CODPARC: String(oc.codparc), CODEMP: String(c.codemp),
            CODVEND: String(cfgParc.CODVEND ?? 0), DTNEG: `${hojeBR()} 00:00:00`, CIF_FOB: 'F', CODEMPNEGOC: String(c.codemp),
            CODPROD: String(i.codprod), CODLOCALORIG: String(c.local), EHMATERIAPRIMA: 'false', NUNOTA: String(nunota),
          },
        })
        const n = ini?.NOTA || {}
        let vlrunit = Number(n.VLRUNIT?.$ || n.PRECOBASE?.$ || n.VLRCUS?.$ || 0) || 0
        if (vlrunit <= 0) vlrunit = await valorReferencia(Number(i.codprod), c)
        const item: Record<string, unknown> = {
          NUNOTA: v(nunota), SEQUENCIA: v(''), CODEMP: v(c.codemp), CODPROD: v(i.codprod), QTDNEG: v(qtd),
          CODVOL: v(String(n.CODVOL?.$ || 'UN')), VLRUNIT: v(vlrunit), VLRTOT: v((vlrunit * qtd).toFixed(2)), PERCDESC: v(0), VLRDESC: v(0),
          CODVEND: v(cfgParc.CODVEND ?? 0), CODLOCALORIG: v(c.local), CONTROLE: v(''), USOPROD: v(n.USOPROD?.$ || ''),
          CUSTO: v(n.CUSTO?.$ || ''), VLRCUS: v(n.VLRCUS?.$ || vlrunit), PRECOBASE: v(n.PRECOBASE?.$ || vlrunit),
          VLRUNITLIQ: v(vlrunit), VLRTOTLIQ: v((vlrunit * qtd).toFixed(2)), QTDVOL: v(qtd), STATUSNOTA: v('P'),
          OBSERVACAO: v(codbem ? `PLAQUETA ${codbem}` : ''),
        }
        const itRes = await sk('mgecom', 'CACSP.incluirAlterarItemNota', {
          nota: { NUNOTA: String(nunota), itens: { ATUALIZACAO_ONLINE: 'false', item } },
        })
        const sequencia = Number(itRes?.pk?.SEQUENCIA?.$)
        if (codbem) {
          await sk('mgecom', 'CACSP.salvarInformacoesImobilizado', {
            IMOBILIZADO: { RECORDS: {
              DTINIC: hojeBR(), CODPROD: String(i.codprod), NUNOTA: String(nunota), SEQUENCIA: String(sequencia), ATUALBEM: t.ATUALBEM || 'D',
              row: { CODBEM: codbem, DESCRBEM: '', DESCRABREV: '', CODEPTO: '0', ORDEM: '1', BEMNOVO: 'true' },
            } },
          })
        }
        linhas.push({ sequencia, codprod: i.codprod, descricao: i.descricao, qtd, codbem, vlrunit })
      }
    }
    await db.from('cmd_oc_notas_sk').update({ status: 'PENDENTE', itens: linhas, erro: null, atualizado_em: new Date().toISOString() }).eq('id', reg.id)
    await evento(oc.id, 'NOTA_GERADA', `${mov === 'REMESSA' ? 'Remessa' : 'Retorno'} gerada no Sankhya (nº único ${nunota}, TOP ${top}), aguardando confirmação`, user)
    return { id: reg.id, nunota }
  } catch (e) {
    const msg = String((e as Error).message || e).slice(0, 1000)
    await db.from('cmd_oc_notas_sk').update({ status: 'ERRO', erro: msg, itens: linhas, nunota, atualizado_em: new Date().toISOString() }).eq('id', reg.id)
    await evento(oc.id, 'NOTA_ERRO', `Erro ao gerar ${mov === 'REMESSA' ? 'a remessa' : 'o retorno'}: ${msg}`
      + (nunota ? ` — a nota ${nunota} ficou incompleta no Sankhya: exclua-a lá antes de gerar de novo` : ''), user)
    throw new Falha(502, msg + (nunota ? ` (a nota ${nunota} ficou incompleta no Sankhya: exclua-a antes de tentar de novo)` : ''))
  }
}

async function dispararSync() {
  try {
    const { data } = await db.from('cmd_segredos').select('valor').eq('chave', 'cron_secret').single()
    if (!data?.valor) return
    fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/cmd-sync-sankhya`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-key': data.valor }, body: JSON.stringify({ dias: 3 }),
    }).catch(() => {})
  } catch { /* a sincronizacao de 5 em 5 min traz a nota */ }
}

async function marcarConfirmada(nota: any, s: any, user: string) {
  await db.from('cmd_oc_notas_sk').update({
    status: 'CONFIRMADA', numnota: s.NUMNOTA != null ? Number(s.NUMNOTA) : null, statusnfe: s.STATUSNFE ?? null,
    confirmado_por: user, confirmado_em: new Date().toISOString(), erro: null, atualizado_em: new Date().toISOString(),
  }).eq('id', nota.id)
  const { error } = await db.rpc('cmd_oc_aplicar_nota', { p_nota_id: nota.id, p_usuario: user })
  if (error) throw new Error('movimentar plaquetas: ' + error.message)
  await evento(nota.ocorrencia_id, 'NOTA_CONFIRMADA',
    `${nota.movimento === 'REMESSA' ? 'Remessa' : 'Retorno'} confirmada: NF ${s.NUMNOTA ?? '-'} (nº único ${nota.nunota})` + (s.STATUSNFE ? `, NF-e ${s.STATUSNFE === 'A' ? 'autorizada' : 'status ' + s.STATUSNFE}` : ''), user)
  dispararSync()
}

async function carregarNota(id: number) {
  const { data, error } = await db.from('cmd_oc_notas_sk').select('*').eq('id', id).maybeSingle()
  if (error || !data) throw new Falha(404, 'nota nao encontrada')
  return data
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return J({ ok: false, error: 'use POST' }, 405)
  try {
    const corpo = await req.json().catch(() => ({}))
    const acao = String(corpo.acao || '')

    if (acao === 'bens_sync') {
      const chave = req.headers.get('x-cron-key')
      if (chave) {
        const { data } = await db.from('cmd_segredos').select('valor').eq('chave', 'cron_secret').single()
        if (!data || data.valor !== chave) return J({ ok: false, error: 'nao autorizado' }, 401)
      } else if (!(await usuario(req))) return J({ ok: false, error: 'nao autorizado' }, 401)
      const bens = corpo.so_canceladas ? {} : await bensSync()
      const canceladas = await conferirCanceladas().catch(() => 0)
      return J({ ok: true, ...bens, canceladas })
    }

    const user = await usuario(req)
    if (!user) return J({ ok: false, error: 'nao autorizado' }, 401)
    const c = await config()

    if (acao === 'chaves_ref') {
      const { data: oc } = await db.from('cmd_v_ocorrencias').select('*').eq('id', inteiro(corpo.ocorrencia_id)).maybeSingle()
      if (!oc) throw new Falha(404, 'ocorrencia nao encontrada')
      if (!oc.codparc) throw new Falha(400, 'o cliente nao esta ligado a um parceiro do Sankhya')
      return J({ ok: true, ...(await chavesRemessa(oc, c)) })
    }
    if (!c.aprovadores.includes(user.toUpperCase())) return J({ ok: false, error: 'so os aprovadores de comodato podem gerar e confirmar notas' }, 403)

    if (acao === 'gerar_notas') {
      const { data: oc } = await db.from('cmd_v_ocorrencias').select('*').eq('id', inteiro(corpo.ocorrencia_id)).maybeSingle()
      if (!oc) throw new Falha(404, 'ocorrencia nao encontrada')
      if (!['PENDENTE', 'AGENDADA', 'EXECUTADA'].includes(oc.status)) throw new Falha(400, 'a ocorrencia precisa estar aprovada')
      if (!oc.codparc) throw new Falha(400, 'o cliente nao esta ligado a um parceiro do Sankhya')
      const ativas = new Set((oc.notas_sk || []).filter((n: any) => !['ERRO', 'EXCLUIDA', 'CANCELADA'].includes(n.status)).map((n: any) => n.movimento))
      const geradas = []
      for (const mov of ['REMESSA', 'RETORNO'] as const) {
        if (ativas.has(mov)) continue
        const r = await gerarNota(oc, mov, c, user)
        if (r) geradas.push({ movimento: mov, ...r })
      }
      if (!geradas.length) throw new Falha(400, 'nao ha nota a gerar: as notas desta ocorrencia ja foram geradas')
      return J({ ok: true, geradas })
    }

    if (acao === 'confirmar_nota') {
      const nota = await carregarNota(inteiro(corpo.nota_id))
      if (nota.status !== 'PENDENTE' || !nota.nunota) throw new Falha(400, 'a nota nao esta pendente de confirmacao')
      const antes = await statusSk(nota.nunota)
      if (!antes) {
        const st = await notaSumiu(nota, user)
        throw new Falha(410, `a nota ${nota.nunota} ${st === 'CANCELADA' ? 'foi cancelada' : 'nao existe mais'} no Sankhya`)
      }
      if (antes.STATUSNOTA !== 'L') {
        await sk('mgecom', 'CACSP.confirmarNota', {
          nota: { confirmacaoCentralNota: 'true', ehPedidoWeb: 'false', atualizaPrecoItemPedCompra: 'false', NUNOTA: v(nota.nunota) },
        })
      }
      const s = await statusSk(nota.nunota)
      if (!s || s.STATUSNOTA !== 'L') throw new Falha(502, `a nota ${nota.nunota} nao ficou confirmada no Sankhya (status ${s?.STATUSNOTA ?? '?'}): veja na Central de Notas`)
      await marcarConfirmada(nota, s, user)
      return J({ ok: true, numnota: s.NUMNOTA, statusnfe: s.STATUSNFE })
    }

    if (acao === 'atualizar_nota') {
      const nota = await carregarNota(inteiro(corpo.nota_id))
      if (!nota.nunota) throw new Falha(400, 'a nota nao chegou a ser criada no Sankhya')
      if (['CANCELADA', 'EXCLUIDA'].includes(nota.status)) return J({ ok: true, status: nota.status })
      const s = await statusSk(nota.nunota)
      if (!s) return J({ ok: true, status: await notaSumiu(nota, user) })
      if (s.STATUSNOTA === 'L' && nota.status !== 'CONFIRMADA') { await marcarConfirmada(nota, s, user); return J({ ok: true, status: 'CONFIRMADA' }) }
      await db.from('cmd_oc_notas_sk').update({ numnota: s.NUMNOTA != null ? Number(s.NUMNOTA) : null, statusnfe: s.STATUSNFE ?? null, atualizado_em: new Date().toISOString() }).eq('id', nota.id)
      return J({ ok: true, status: nota.status, statusnfe: s.STATUSNFE })
    }

    return J({ ok: false, error: 'acao desconhecida' }, 400)
  } catch (e) {
    const st = e instanceof Falha ? e.status : 500
    return J({ ok: false, error: String((e as Error).message || e) }, st)
  }
})
