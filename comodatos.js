// Comodatos — solicitacao, aprovacao, plaquetas, notas no Sankhya (gerar e confirmar), termo de comodato, trocas e reforma.
// Usa sb, $, esc, num, moeda, dataBR, aviso e buscarTudo do app.js. Banco: cmd_ocorrencias + migration 15.
// Notas no Sankhya: Edge Function cmd-comodato.

const co = {
  carregado: false, aprovador: false, ocorrencias: [], bens: null, equipamentos: [], responsaveis: [], clausulas: '',
  aberta: null, bensDaOc: [],
}
const CO_TIPOS = { ENTREGA: 'Entrega', RECOLHIMENTO: 'Recolhimento', TROCA: 'Troca', MANUTENCAO: 'Manutenção', OUTRO: 'Outro' }
const CO_STATUS = {
  SOLICITADA: ['Aguardando aprovação', 'alerta'], REPROVADA: ['Reprovada', 'erro'], PENDENTE: ['Aprovada', 'ok'],
  AGENDADA: ['Agendada', 'ok'], EXECUTADA: ['Executada', 'ok'], CONCLUIDA: ['Concluída', 'cinza'], CANCELADA: ['Cancelada', 'cinza'],
}
const CO_NOTA = { GERANDO: ['Gerando...', 'alerta'], PENDENTE: ['Aguardando confirmação', 'alerta'], CONFIRMADA: ['Confirmada', 'ok'], ERRO: ['Erro', 'erro'], EXCLUIDA: ['Excluída no Sankhya', 'cinza'], CANCELADA: ['NF-e cancelada', 'erro'] }
const CO_SIT = { ESTOQUE: ['No estoque', 'ok'], CLIENTE: ['No cliente', 'alerta'], REFORMA: ['Em reforma', 'erro'], BAIXADO: ['Baixado', 'cinza'] }
const CO_CONDICOES = ['NOVO', 'REFORMADO', 'SEMINOVO', 'USADO', 'DEFEITO']
const coNum = (id) => 'OC-' + String(id).padStart(4, '0')
const coTag = (mapa, k) => `<span class="tag ${(mapa[k] || [])[1] || 'cinza'}">${esc((mapa[k] || [k])[0])}</span>`
const coErro = (e) => aviso('Erro: ' + (e?.message || e), 9000)
const coHoje = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)
const coQuando = (t) => (t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')

async function coFn(acao, corpo = {}) {
  const { data, error } = await sb.functions.invoke('cmd-comodato', { body: { acao, ...corpo } })
  let msg = data?.error
  if (error && !msg) msg = (await error.context?.json?.().catch(() => null))?.error || error.message
  if (error || !data?.ok) throw new Error(msg || 'falha na integração com o Sankhya')
  return data
}

// ---------- carregar ----------
async function coCarregar() {
  try {
    const [apr, ocs, eq, resp, cfg] = await Promise.all([
      sb.rpc('cmd_eh_aprovador'),
      buscarTudo(() => sb.from('cmd_v_ocorrencias').select('*').order('id', { ascending: false })),
      sb.from('cmd_v_equipamentos').select('codprod'),
      sb.rpc('cmd_responsaveis'),
      sb.from('cmd_config').select('valor').eq('chave', 'comodato_termo_clausulas').maybeSingle(),
    ])
    co.aprovador = !!apr.data
    co.ocorrencias = ocs
    co.responsaveis = (resp.data || []).map((r) => r.nome)
    co.clausulas = cfg.data?.valor || ''
    const cods = (eq.data || []).map((x) => x.codprod)
    const prods = []
    for (let i = 0; i < cods.length; i += 300) {
      const { data } = await sb.from('cmd_produtos').select('codprod, descricao').in('codprod', cods.slice(i, i + 300))
      prods.push(...(data || []))
    }
    co.equipamentos = prods.sort((a, b) => String(a.descricao).localeCompare(String(b.descricao)))
    co.carregado = true
    coResumo()
    coDesenharLista()
    if (co.bens) coDesenharBens()
  } catch (e) { coErro(e) }
}
async function coRecarregar(reabrir) {
  co.ocorrencias = await buscarTudo(() => sb.from('cmd_v_ocorrencias').select('*').order('id', { ascending: false }))
  coResumo()
  coDesenharLista()
  if (reabrir) await coAbrir(reabrir)
}
async function coCarregarBens() {
  co.bens = await buscarTudo(() => sb.from('cmd_v_bens').select('*').order('produto').order('codbem'))
  coResumo()
  coDesenharBens()
}

function coResumo() {
  const o = co.ocorrencias
  const aprovar = o.filter((x) => x.status === 'SOLICITADA').length
  const andamento = o.filter((x) => ['PENDENTE', 'AGENDADA', 'EXECUTADA'].includes(x.status)).length
  const notas = o.reduce((t, x) => t + (x.notas_sk || []).filter((n) => n.status === 'PENDENTE').length, 0)
  const reforma = co.bens ? co.bens.filter((b) => b.situacao === 'REFORMA').length : null
  const ico = {
    relogio: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    caminhao: '<path d="M1 3h15v13H1zM16 8h4l3 3v5h-7"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
    doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
    chave: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5z"/>',
  }
  const card = (cor, icone, rotulo, valor, extra = '') =>
    `<div class="kpi ${cor} ${extra}"><div class="kpi-icone"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icone}</svg></div>
     <div><span>${rotulo}</span><b>${valor}</b></div></div>`
  $('co-resumo').innerHTML =
    card('alerta', ico.relogio, 'Aguardando aprovação', num(aprovar), aprovar ? 'ativo' : '') +
    card('terracota', ico.caminhao, 'Em andamento', num(andamento)) +
    card('ouro', ico.doc, 'Notas a confirmar', num(notas), notas ? 'ativo' : '') +
    card('creme', ico.chave, 'Equipamentos em reforma', reforma == null ? '—' : num(reforma))
  $('qtd-comodatos').textContent = aprovar + notas || ''
}

// ---------- menu e sub-abas ----------
document.querySelector('.menu button[data-aba="comodatos"]').addEventListener('click', () => { if (!co.carregado) coCarregar() })
document.querySelectorAll('#co-subabas button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#co-subabas button').forEach((x) => x.classList.toggle('ativa', x === b))
  document.querySelectorAll('.co-sub').forEach((s) => s.classList.add('oculto'))
  $('co-' + b.dataset.co).classList.remove('oculto')
  if (b.dataset.co === 'plaquetas' && !co.bens) coCarregarBens().catch(coErro)
}))

// ---------- gaveta ----------
function coAbrirGaveta(html) {
  $('co-gaveta-conteudo').innerHTML = html
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {}) // mapa em tela cheia esconderia a gaveta
  $('co-gaveta').classList.remove('estreita')
  $('co-gaveta').classList.add('aberta')
  $('co-fundo').classList.remove('oculto')
  $('co-gaveta').scrollTop = 0
}
function coFecharGaveta() {
  $('co-gaveta').classList.remove('aberta')
  $('co-fundo').classList.add('oculto')
  co.aberta = null
}
$('co-fechar').addEventListener('click', coFecharGaveta)
$('co-fundo').addEventListener('click', coFecharGaveta)

// ---------- LISTA ----------
function coFiltradas() {
  const termo = $('co-busca').value.trim().toUpperCase()
  const st = $('co-filtro-status').value
  const tipo = $('co-filtro-tipo').value
  const grupos = {
    ABERTAS: ['SOLICITADA', 'PENDENTE', 'AGENDADA', 'EXECUTADA'], APROVAR: ['SOLICITADA'],
    FECHADAS: ['CONCLUIDA'], CANCELADAS: ['CANCELADA', 'REPROVADA'],
  }
  return co.ocorrencias.filter((o) => (!st || grupos[st].includes(o.status)) && (!tipo || o.tipo === tipo) &&
    (!termo || coNum(o.id).includes(termo) || String(o.id) === termo || String(o.cliente).toUpperCase().includes(termo) ||
      String(o.codparc) === termo || (o.itens || []).some((i) => String(i.descricao).toUpperCase().includes(termo) || (i.bens || []).some((b) => b.codbem.includes(termo)))))
}
function coResumoItens(o) {
  const ent = (o.itens || []).filter((i) => i.movimento === 'ENTREGAR')
  const rec = (o.itens || []).filter((i) => i.movimento === 'RECOLHER')
  const fmt = (l) => l.map((i) => `${num(i.qtd)} ${esc(i.descricao)}`).join(', ')
  return [ent.length ? `<span class="co-mov ent">↗ ${fmt(ent)}</span>` : '', rec.length ? `<span class="co-mov rec">↙ ${fmt(rec)}</span>` : ''].join('')
}
function coDesenharLista() {
  const l = coFiltradas()
  $('co-contador').textContent = `${num(l.length)} ocorrência(s)`
  $('co-tabela').innerHTML = `<thead><tr><th>Nº</th><th>Cliente</th><th>Tipo</th><th>Equipamentos</th><th>Situação</th><th>Previsão</th><th>Notas no Sankhya</th></tr></thead>
    <tbody>${l.map((o) => {
      const notas = (o.notas_sk || []).filter((n) => !['EXCLUIDA', 'CANCELADA'].includes(n.status) || n === (o.notas_sk || []).at(-1))
      return `<tr data-oc="${o.id}" class="clicavel">
        <td><b>${coNum(o.id)}</b>${o.prioridade !== 'NORMAL' ? ` <span class="tag erro">${esc(o.prioridade)}</span>` : ''}</td>
        <td>${esc(o.cliente)}<br><span class="sutil">cód. ${o.codparc ?? '—'}</span></td>
        <td>${esc(CO_TIPOS[o.tipo] || o.tipo)}</td>
        <td class="co-itens-cel">${coResumoItens(o)}</td>
        <td>${coTag(CO_STATUS, o.status)}${o.atrasada ? ' <span class="tag erro">atrasada</span>' : ''}</td>
        <td>${o.data_prevista ? dataBR(o.data_prevista) : '—'}${o.responsavel ? `<br><span class="sutil">${esc(o.responsavel)}</span>` : ''}</td>
        <td>${notas.map((n) => `<div>${n.movimento === 'REMESSA' ? 'Remessa' : 'Retorno'} ${n.numnota ? 'NF ' + n.numnota : n.nunota ? '#' + n.nunota : ''} ${coTag(CO_NOTA, n.status)}</div>`).join('') || '<span class="sutil">—</span>'}</td>
      </tr>`
    }).join('') || '<tr><td colspan="7" class="sutil">Nenhuma ocorrência. Use “Nova solicitação”.</td></tr>'}</tbody>`
  document.querySelectorAll('#co-tabela tr[data-oc]').forEach((tr) => tr.addEventListener('click', () => coAbrir(Number(tr.dataset.oc))))
}
;['co-busca', 'co-filtro-status', 'co-filtro-tipo'].forEach((id) => $(id).addEventListener('input', coDesenharLista))

// ---------- FORMULARIO (nova / editar) ----------
let coForm = null
$('co-nova').addEventListener('click', () => coFormulario(null))

function coFormulario(o) {
  coForm = o
    ? { id: o.id, codparc: o.codparc, cliente: o.cliente, tipo: o.tipo, itens: (o.itens || []).map((i) => ({ movimento: i.movimento, codprod: i.codprod, qtd: Number(i.qtd), condicao: i.condicao || '', observacao: i.observacao || '' })) }
    : { id: null, codparc: null, cliente: '', tipo: 'ENTREGA', itens: [{ movimento: 'ENTREGAR', codprod: null, qtd: 1, condicao: 'NOVO', observacao: '' }] }
  const opResp = co.responsaveis.map((n) => `<option value="${esc(n)}">`).join('')
  coAbrirGaveta(`
    <h2>${o ? 'Editar ' + coNum(o.id) : 'Nova solicitação de comodato'}</h2>
    <p class="sutil">${co.aprovador ? 'Como você aprova comodatos, a ocorrência já nasce aprovada.' : 'A solicitação vai para aprovação de quem libera comodatos.'}</p>
    <label>Cliente <div id="cof-cli" class="ut-loja-sel">${o ? `<b>${esc(o.cliente)}</b> <span class="sutil">cód. ${o.codparc}</span>` : '<span class="sutil">Escolha o cliente</span>'}</div>
      <input type="search" id="cof-busca" placeholder="Nome, código ou CNPJ..."><div id="cof-res" class="ut-resultados"></div></label>
    <div id="cof-no-cliente" class="co-no-cliente"></div>
    <div class="ut-campos">
      <label>Tipo <select id="cof-tipo">${Object.entries(CO_TIPOS).map(([k, v]) => `<option value="${k}" ${coForm.tipo === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Prioridade <select id="cof-prio">${['NORMAL', 'ALTA', 'URGENTE'].map((p) => `<option ${o?.prioridade === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      <label>Solicitante <input id="cof-solic" value="${esc(o?.solicitante || '')}" placeholder="Você, se ficar vazio"></label>
    </div>
    <div class="ut-campos">
      <label>Data prevista <input type="date" id="cof-data" value="${o?.data_prevista || ''}"></label>
      <label>Responsável pela entrega <input id="cof-resp" list="cof-lista-resp" value="${esc(o?.responsavel || '')}"><datalist id="cof-lista-resp">${opResp}</datalist></label>
      <label>Local de entrega <input id="cof-local" value="${esc(o?.local_entrega || '')}" placeholder="Se for diferente do endereço do cliente"></label>
    </div>
    <h3>Equipamentos</h3>
    <p class="sutil" id="cof-dica"></p>
    <div id="cof-itens"></div>
    <div class="linha-botoes"><button class="secundario" id="cof-mais-ent">+ Entregar</button><button class="secundario" id="cof-mais-rec">+ Recolher</button></div>
    <label>Motivo / observação <textarea id="cof-desc" rows="3">${esc(o?.descricao || '')}</textarea></label>
    <div class="linha-botoes ut-acoes"><button id="cof-salvar">${o ? 'Salvar' : co.aprovador ? 'Abrir ocorrência' : 'Enviar para aprovação'}</button></div>`)

  const dica = () => {
    $('cof-dica').textContent = {
      ENTREGA: 'Equipamentos que vão para o cliente (remessa em comodato).',
      RECOLHIMENTO: 'Equipamentos que voltam do cliente (retorno de comodato).',
      TROCA: 'Entregar o equipamento novo e recolher o antigo, que vai para reforma.',
      MANUTENCAO: 'Conserto no cliente. Inclua equipamentos só se algum for entregue ou recolhido.',
      OUTRO: '',
    }[$('cof-tipo').value]
  }
  dica()
  $('cof-tipo').addEventListener('change', () => {
    const t = $('cof-tipo').value
    coLerItensForm()
    if (t === 'TROCA' && !coForm.itens.some((i) => i.movimento === 'RECOLHER')) coForm.itens.push({ movimento: 'RECOLHER', codprod: null, qtd: 1, condicao: 'USADO', observacao: '' })
    if (t === 'RECOLHIMENTO') coForm.itens = coForm.itens.filter((i) => i.movimento === 'RECOLHER' || i.codprod).map((i) => (!i.codprod ? { ...i, movimento: 'RECOLHER', condicao: 'USADO' } : i))
    dica()
    coDesenharItensForm()
  })
  coDesenharItensForm()
  if (o) coMostrarNoCliente(o.codparc)
  $('cof-mais-ent').addEventListener('click', () => { coLerItensForm(); coForm.itens.push({ movimento: 'ENTREGAR', codprod: null, qtd: 1, condicao: 'NOVO', observacao: '' }); coDesenharItensForm() })
  $('cof-mais-rec').addEventListener('click', () => { coLerItensForm(); coForm.itens.push({ movimento: 'RECOLHER', codprod: null, qtd: 1, condicao: 'USADO', observacao: '' }); coDesenharItensForm() })

  let t
  $('cof-busca').addEventListener('input', (ev) => {
    clearTimeout(t)
    t = setTimeout(async () => {
      const termo = ev.target.value.trim()
      if (termo.length < 2) { $('cof-res').innerHTML = ''; return }
      const dig = termo.replace(/\D/g, '')
      let lista
      if (dig.length >= 11 && dig.length === termo.replace(/[./\-\s]/g, '').length) {
        const { data } = await sb.from('cmd_parceiros_sankhya').select('codparc, nomeparc, ativo').eq('cgc_cpf', dig)
        lista = (data || []).map((p) => ({ codparc: p.codparc, nome: p.nomeparc, ativo: p.ativo }))
      } else lista = (await sb.rpc('cmd_buscar_parceiro', { p_termo: termo })).data || []
      $('cof-res').innerHTML = lista.map((p) => `<button class="secundario" data-codparc="${p.codparc}" data-nome="${esc(p.nome)}">${esc(p.nome)} <span class="sutil">${p.codparc}${p.ativo === 'N' ? ' · inativo' : ''}</span></button>`).join('') || '<span class="sutil">Nada encontrado.</span>'
      document.querySelectorAll('#cof-res [data-codparc]').forEach((b) => b.addEventListener('click', () => {
        coForm.codparc = Number(b.dataset.codparc)
        coForm.cliente = b.dataset.nome
        $('cof-cli').innerHTML = `<b>${esc(coForm.cliente)}</b> <span class="sutil">cód. ${coForm.codparc}</span>`
        $('cof-res').innerHTML = ''
        $('cof-busca').value = ''
        coMostrarNoCliente(coForm.codparc)
      }))
    }, 300)
  })

  $('cof-salvar').addEventListener('click', async () => {
    coLerItensForm()
    if (!coForm.codparc) return aviso('Escolha o cliente.')
    const tipo = $('cof-tipo').value
    const itens = coForm.itens.filter((i) => i.codprod && i.qtd > 0)
    if (coForm.itens.some((i) => !i.codprod)) return aviso('Escolha o equipamento de cada linha (ou tire a linha).')
    if (['ENTREGA', 'RECOLHIMENTO', 'TROCA'].includes(tipo) && !itens.length) return aviso('Inclua pelo menos um equipamento.')
    if (tipo === 'TROCA' && (!itens.some((i) => i.movimento === 'ENTREGAR') || !itens.some((i) => i.movimento === 'RECOLHER'))) return aviso('Na troca, inclua o equipamento a entregar e o que será recolhido.')
    const b = $('cof-salvar')
    b.disabled = true
    const { data, error } = await sb.rpc('cmd_ocorrencia_salvar', { p: {
      id: coForm.id, codparc: coForm.codparc, tipo, prioridade: $('cof-prio').value, solicitante: $('cof-solic').value,
      data_prevista: $('cof-data').value, responsavel: $('cof-resp').value, local_entrega: $('cof-local').value,
      descricao: $('cof-desc').value, itens,
    } })
    b.disabled = false
    if (error) return coErro(error)
    aviso(coForm.id ? 'Ocorrência salva.' : co.aprovador ? `${coNum(data)} aberta.` : `${coNum(data)} enviada para aprovação.`)
    await coRecarregar(data)
  })
}

async function coMostrarNoCliente(codparc) {
  const box = $('cof-no-cliente')
  if (!box) return
  const [{ data: saldo }, { data: bens }] = await Promise.all([
    sb.from('cmd_v_saldo').select('codprod, produto, saldo').eq('codparc', codparc).gt('saldo', 0),
    sb.from('cmd_v_bens').select('codprod, codbem').eq('codparc', codparc).eq('situacao', 'CLIENTE'),
  ])
  if (!saldo?.length) { box.innerHTML = '<span class="sutil">Este cliente não tem equipamentos da Pannemix hoje.</span>'; return }
  box.innerHTML = `<span class="sutil">No cliente hoje (clique para recolher):</span> <div class="chips">${saldo.map((s) => {
    const pl = (bens || []).filter((b) => b.codprod === s.codprod).map((b) => b.codbem)
    return `<button class="chip co-chip" data-cod="${s.codprod}" title="${esc(pl.join(', '))}">${num(s.saldo)} × ${esc(s.produto)}${pl.length ? ` · ${pl.length} plaqueta(s)` : ''}</button>`
  }).join('')}</div>`
  box.querySelectorAll('[data-cod]').forEach((b) => b.addEventListener('click', () => {
    coLerItensForm()
    coForm.itens = coForm.itens.filter((i) => i.codprod)
    coForm.itens.push({ movimento: 'RECOLHER', codprod: Number(b.dataset.cod), qtd: 1, condicao: 'USADO', observacao: '' })
    coDesenharItensForm()
  }))
}

function coOpcoesEquip(sel) {
  const lista = [...co.equipamentos]
  if (sel && !lista.some((p) => p.codprod === sel)) lista.unshift({ codprod: sel, descricao: 'Produto ' + sel })
  return '<option value="">Escolha o equipamento...</option>' + lista.map((p) => `<option value="${p.codprod}" ${p.codprod === sel ? 'selected' : ''}>${p.codprod} · ${esc(p.descricao)}</option>`).join('')
}
function coDesenharItensForm() {
  $('cof-itens').innerHTML = coForm.itens.length ? `<table class="ut-itens-conf"><thead><tr><th></th><th>Equipamento</th><th class="n">Qtd.</th><th>Condição</th><th>Obs.</th><th></th></tr></thead>
    <tbody>${coForm.itens.map((i, k) => `<tr data-k="${k}">
      <td><select data-c="movimento"><option value="ENTREGAR" ${i.movimento === 'ENTREGAR' ? 'selected' : ''}>Entregar</option><option value="RECOLHER" ${i.movimento === 'RECOLHER' ? 'selected' : ''}>Recolher</option></select></td>
      <td><select data-c="codprod">${coOpcoesEquip(i.codprod)}</select></td>
      <td><input data-c="qtd" type="number" min="1" step="1" value="${i.qtd}" class="ut-num"></td>
      <td><select data-c="condicao"><option value="">—</option>${CO_CONDICOES.map((c) => `<option ${i.condicao === c ? 'selected' : ''}>${c}</option>`).join('')}</select></td>
      <td><input data-c="observacao" value="${esc(i.observacao)}"></td>
      <td><button class="secundario pequeno" data-tirar="${k}">✕</button></td></tr>`).join('')}</tbody></table>` : '<p class="sutil">Nenhum equipamento.</p>'
  document.querySelectorAll('#cof-itens [data-tirar]').forEach((b) => b.addEventListener('click', () => { coLerItensForm(); coForm.itens.splice(Number(b.dataset.tirar), 1); coDesenharItensForm() }))
}
function coLerItensForm() {
  document.querySelectorAll('#cof-itens tr[data-k]').forEach((tr) => {
    const i = coForm.itens[Number(tr.dataset.k)]
    i.movimento = tr.querySelector('[data-c=movimento]').value
    i.codprod = Number(tr.querySelector('[data-c=codprod]').value) || null
    i.qtd = Number(tr.querySelector('[data-c=qtd]').value) || 0
    i.condicao = tr.querySelector('[data-c=condicao]').value
    i.observacao = tr.querySelector('[data-c=observacao]').value
  })
}

// ---------- DETALHE ----------
function coEtapas(o) {
  const notas = (o.notas_sk || []).filter((n) => !['ERRO', 'EXCLUIDA', 'CANCELADA'].includes(n.status))
  const passos = [
    ['Solicitada', true],
    ['Aprovada', !['SOLICITADA', 'REPROVADA'].includes(o.status)],
    ['Nota gerada', notas.length > 0],
    ['Nota confirmada', notas.length > 0 && notas.every((n) => n.status === 'CONFIRMADA')],
    ['Executada', ['EXECUTADA', 'CONCLUIDA'].includes(o.status)],
    ['Concluída', o.status === 'CONCLUIDA'],
  ]
  if (o.status === 'CANCELADA' || o.status === 'REPROVADA') return `<div class="co-etapas parado">${coTag(CO_STATUS, o.status)}${o.motivo ? ' ' + esc(o.motivo) : ''}</div>`
  return `<div class="co-etapas">${passos.map(([n, ok]) => `<span class="${ok ? 'feito' : ''}">${n}</span>`).join('')}</div>`
}

async function coAbrir(id) {
  const o = co.ocorrencias.find((x) => x.id === Number(id))
  if (!o) return
  co.aberta = o.id
  const cods = [...new Set((o.itens || []).filter((i) => i.codprod).map((i) => i.codprod))]
  const [{ data: eventos }, bens] = await Promise.all([
    sb.from('cmd_ocorrencia_eventos').select('*').eq('ocorrencia_id', o.id).order('id', { ascending: false }),
    cods.length ? buscarTudo(() => sb.from('cmd_v_bens').select('codprod, codbem, situacao, cliente_id, cliente, confirmado, reservas, sankhya').in('codprod', cods).order('codbem')) : [],
  ])
  co.bensDaOc = bens
  const aprovada = ['PENDENTE', 'AGENDADA', 'EXECUTADA'].includes(o.status)
  const notasAtivas = (o.notas_sk || []).filter((n) => !['ERRO', 'EXCLUIDA', 'CANCELADA'].includes(n.status))
  const temItens = (o.itens || []).some((i) => i.codprod)
  const faltaNota = ['ENTREGAR', 'RECOLHER'].some((m) => (o.itens || []).some((i) => i.movimento === m && i.codprod) &&
    !notasAtivas.some((n) => n.movimento === (m === 'ENTREGAR' ? 'REMESSA' : 'RETORNO')))
  const podePlaquetas = aprovada && !notasAtivas.length && temItens
  const remessa = notasAtivas.find((n) => n.movimento === 'REMESSA')

  const blocoItens = (o.itens || []).map((i) => {
    const doProd = bens.filter((b) => b.codprod === i.codprod)
    const escolhidas = (i.bens || []).map((b) => b.codbem)
    let plaq
    if (!i.codprod) plaq = '<span class="sutil">sem produto do Sankhya</span>'
    else if (!doProd.length) plaq = '<span class="sutil">Produto sem plaqueta no Sankhya: vai por quantidade.</span>'
    else if (podePlaquetas) {
      plaq = Array.from({ length: Number(i.qtd) }, (_, u) => `<select class="co-plaq" data-item="${i.id}" data-codprod="${i.codprod}">${coOpcoesPlaqueta(doProd, i, o, escolhidas[u])}</select>`).join('')
    } else plaq = escolhidas.length ? escolhidas.map((c) => `<span class="chip">${esc(c)}</span>`).join(' ') : '<span class="sutil">nenhuma plaqueta informada</span>'
    const semNoCliente = podePlaquetas && i.movimento === 'RECOLHER' && doProd.length && !doProd.some((b) => b.situacao === 'CLIENTE' && b.cliente_id === o.cliente_id)
    const dicaNova = semNoCliente ? '<div class="co-dica">Nenhuma plaqueta deste equipamento consta neste cliente. Se ele estava lá antes do controle patrimonial, escolha <b>“+ Criar plaqueta nova”</b>.</div>' : ''
    const novas = (i.bens || []).filter((b) => doProd.some((d) => d.codbem === b.codbem && d.sankhya === false))
    const avisoNova = novas.length ? `<div class="co-dica">Plaqueta nova: ${novas.map((b) => esc(b.codbem)).join(', ')}. Ela é cadastrada no Sankhya quando o retorno for gerado.</div>` : ''
    const avisos = dicaNova + avisoNova + (i.bens || []).filter((b) => b.aviso).map((b) => `<div class="co-aviso">⚠ ${esc(b.codbem)}: ${esc(b.aviso)}</div>`).join('')
    return `<div class="co-item ${i.movimento === 'ENTREGAR' ? 'ent' : 'rec'}">
      <div class="co-item-topo"><b>${i.movimento === 'ENTREGAR' ? '↗ Entregar' : '↙ Recolher'} ${num(i.qtd)} × ${esc(i.descricao)}</b>
        <span class="sutil">${i.codprod ? 'cód. ' + i.codprod : ''}${i.condicao ? ' · ' + esc(i.condicao) : ''}${i.observacao ? ' · ' + esc(i.observacao) : ''}</span></div>
      <div class="co-plaquetas">${plaq}</div>${avisos}</div>`
  }).join('') || '<p class="sutil">Sem equipamentos.</p>'

  const todasNotas = o.notas_sk || []
  const notasVisiveis = todasNotas.filter((n, k) => n.status !== 'ERRO' || k === todasNotas.length - 1)
  const errosAntigos = todasNotas.length - notasVisiveis.length
  const blocoNotas = (errosAntigos ? `<p class="sutil">${errosAntigos} tentativa(s) anterior(es) com erro (detalhes no histórico).</p>` : '') + notasVisiveis.map((n) => `
    <div class="co-nota">
      <div><b>${n.movimento === 'REMESSA' ? 'Remessa' : 'Retorno'} · TOP ${n.codtipoper}</b> ${coTag(CO_NOTA, n.status)}
        ${n.nunota ? `<span class="sutil">nº único ${n.nunota}</span>` : ''} ${n.numnota ? `<b>NF ${n.numnota}</b>` : ''}
        ${n.statusnfe ? `<span class="sutil">NF-e: ${n.statusnfe === 'A' ? 'autorizada' : esc(n.statusnfe)}</span>` : ''}</div>
      ${(n.itens || []).length ? `<div class="sutil">${n.itens.map((x) => `${num(x.qtd)} × ${esc(x.descricao)}${x.codbem ? ' [' + esc(x.codbem) + ']' : ''}`).join(' · ')}</div>` : ''}
      ${n.chave_ref ? `<div class="sutil">NF-e referenciada: <span class="co-chave">${esc(n.chave_ref)}</span></div>` : ''}
      ${n.erro ? `<div class="co-aviso">⚠ ${esc(n.erro)}</div>` : ''}
      ${n.confirmado_por ? `<div class="sutil">Confirmada por ${esc(n.confirmado_por)} em ${coQuando(n.confirmado_em)}</div>` : ''}
      <div class="linha-botoes">
        ${n.status === 'PENDENTE' && co.aprovador ? `<button data-confirmar="${n.id}" data-nunota="${n.nunota}">Confirmar nota no Sankhya</button>` : ''}
        ${n.nunota && ['PENDENTE', 'CONFIRMADA'].includes(n.status) ? `<button class="secundario" data-atualizar="${n.id}">Reler no Sankhya</button>` : ''}
      </div>
    </div>`).join('') || '<p class="sutil">Nenhuma nota gerada ainda.</p>'

  const temRecolher = (o.itens || []).some((i) => i.movimento === 'RECOLHER' && i.codprod)
  const retornoAtivo = notasAtivas.find((n) => n.movimento === 'RETORNO')
  const blocoChave = !temRecolher || ['SOLICITADA', 'REPROVADA', 'CANCELADA'].includes(o.status) ? '' : retornoAtivo
    ? `<h3>NF-e de remessa referenciada</h3><p>Chave usada no retorno: <span class="co-chave">${esc(retornoAtivo.chave_ref || o.chave_nfe_ref || 'não informada')}</span></p>`
    : `<h3>NF-e de remessa referenciada</h3>
      <p class="sutil">O retorno referencia a NF-e da remessa que levou os equipamentos ao cliente. Ao gerar o retorno, o sistema procura no Sankhya a remessa das plaquetas recolhidas.
        Se não houver (comodato do sistema antigo), informe a chave aqui.</p>
      <div class="linha-botoes"><input id="coa-chave" inputmode="numeric" maxlength="60" placeholder="Chave da NF-e de remessa (44 dígitos)" value="${esc(o.chave_nfe_ref || '')}" class="co-chave-input">
        <button class="secundario" id="coa-chave-salvar">Salvar chave</button><button class="secundario" id="coa-chave-buscar">Procurar no Sankhya</button></div>
      <div id="coa-chave-res"></div>`

  const anexos = (o.anexos || []).map((a) => `<li><a href="#" data-anexo="${esc(a.path)}">${esc({ TERMO: 'Termo assinado', CANHOTO: 'Canhoto', FOTO: 'Foto', OUTRO: 'Arquivo' }[a.tipo] || a.tipo)}: ${esc(a.nome)}</a> <span class="sutil">${esc(a.criado_por || '')} · ${coQuando(a.criado_em)}</span></li>`).join('')

  const botoes = []
  if (o.status === 'SOLICITADA' && co.aprovador) botoes.push('<button id="coa-aprovar">Aprovar</button>', '<button class="secundario" id="coa-reprovar">Reprovar</button>')
  if (o.status === 'REPROVADA' && co.aprovador) botoes.push('<button class="secundario" id="coa-aprovar">Aprovar mesmo assim</button>')
  if ((o.status === 'SOLICITADA' || (co.aprovador && ['PENDENTE', 'AGENDADA'].includes(o.status))) && !notasAtivas.length) botoes.push('<button class="secundario" id="coa-editar">Editar</button>')
  if (['PENDENTE', 'AGENDADA'].includes(o.status)) botoes.push('<button class="secundario" id="coa-agendar">Agendar</button>')
  if (['PENDENTE', 'AGENDADA'].includes(o.status)) botoes.push('<button class="secundario" id="coa-executada">Marcar executada</button>')
  if (['PENDENTE', 'AGENDADA', 'EXECUTADA'].includes(o.status)) botoes.push('<button class="secundario" id="coa-concluir">Concluir</button>')
  if (!['CONCLUIDA', 'CANCELADA'].includes(o.status)) botoes.push('<button class="secundario perigo" id="coa-cancelar">Cancelar</button>')

  coAbrirGaveta(`
    <h2>${coNum(o.id)} · ${esc(CO_TIPOS[o.tipo] || o.tipo)} ${o.prioridade !== 'NORMAL' ? `<span class="tag erro">${esc(o.prioridade)}</span>` : ''}</h2>
    <p><b>${esc(o.cliente)}</b> <span class="sutil">cód. ${o.codparc ?? '—'}${o.cnpj ? ' · CNPJ ' + utCnpj(o.cnpj) : ''}</span></p>
    ${coEtapas(o)}
    <div class="co-info">
      <div><span class="sutil">Situação</span>${coTag(CO_STATUS, o.status)}${o.atrasada ? ' <span class="tag erro">atrasada</span>' : ''}</div>
      <div><span class="sutil">Solicitante</span>${esc(o.solicitante || o.criado_por || '—')}</div>
      <div><span class="sutil">Aprovado por</span>${esc(o.aprovado_por || '—')}</div>
      <div><span class="sutil">Previsão</span>${o.data_prevista ? dataBR(o.data_prevista) : '—'}${o.responsavel ? ' · ' + esc(o.responsavel) : ''}</div>
      ${o.data_execucao ? `<div><span class="sutil">Executada em</span>${dataBR(o.data_execucao)}</div>` : ''}
      ${o.local_entrega ? `<div><span class="sutil">Local</span>${esc(o.local_entrega)}</div>` : ''}
    </div>
    ${o.descricao ? `<p class="co-desc">${esc(o.descricao)}</p>` : ''}
    <div class="linha-botoes">${botoes.join('')}</div>

    <h3>Equipamentos e plaquetas</h3>
    ${podePlaquetas ? '<p class="sutil">Escolha a plaqueta de cada unidade. Para entregar, as do estoque aparecem primeiro. Para recolher, as que constam neste cliente, ou crie uma plaqueta nova se o equipamento estava lá antes do controle patrimonial.</p>' : ''}
    ${blocoItens}
    ${podePlaquetas && bens.length ? '<div class="linha-botoes"><button class="secundario" id="coa-salvar-plaq">Salvar plaquetas</button></div>' : ''}

    ${blocoChave}

    <h3>Notas no Sankhya</h3>
    ${blocoNotas}
    ${aprovada && faltaNota && co.aprovador ? `<div class="linha-botoes"><button id="coa-gerar">${(o.notas_sk || []).some((n) => ['ERRO', 'CANCELADA'].includes(n.status)) ? 'Gerar de novo' : 'Gerar nota' + (o.tipo === 'TROCA' ? 's (remessa e retorno)' : '')} no Sankhya</button></div>` : ''}
    ${aprovada && faltaNota && !co.aprovador ? '<p class="sutil">Quem aprova comodatos gera e confirma as notas no Sankhya.</p>' : ''}

    <h3>Termo de comodato</h3>
    <div class="linha-botoes">
      ${(o.itens || []).some((i) => i.movimento === 'ENTREGAR') && !['SOLICITADA', 'REPROVADA', 'CANCELADA'].includes(o.status) ? '<button class="secundario" id="coa-termo">Imprimir termo</button>' : ''}
      ${(o.itens || []).some((i) => i.movimento === 'RECOLHER') && !['SOLICITADA', 'REPROVADA', 'CANCELADA'].includes(o.status) ? '<button class="secundario" id="coa-recibo">Imprimir comprovante de recolhimento</button>' : ''}
      <label class="arquivo-mini">Anexar arquivo
        <select id="coa-anexo-tipo"><option value="TERMO">Termo assinado</option><option value="CANHOTO">Canhoto da nota</option><option value="FOTO">Foto do equipamento</option><option value="OUTRO">Outro</option></select>
        <input type="file" id="coa-anexo" accept="image/*,.pdf"></label>
    </div>
    ${remessa && remessa.status === 'CONFIRMADA' && !(o.anexos || []).some((a) => a.tipo === 'TERMO') ? '<p class="co-aviso">⚠ Remessa confirmada e o termo assinado ainda não foi anexado.</p>' : ''}
    ${anexos ? `<ul class="co-anexos">${anexos}</ul>` : ''}

    <h3>Histórico</h3>
    <div class="linha-botoes"><input id="coa-coment" placeholder="Escrever um comentário..." style="flex:1"><button class="secundario" id="coa-comentar">Comentar</button></div>
    <ul class="co-historico">${(eventos || []).map((e) => `<li><span class="sutil">${coQuando(e.criado_em)} · ${esc(e.usuario || '')}</span><br>${esc(e.texto)}</li>`).join('')}</ul>`)

  coLigarDetalhe(o)
}

async function coSalvarPlaquetas(o, prefixo = '') {
  const sel = [...document.querySelectorAll('#co-gaveta-conteudo .co-plaq')].map((s) => ({ item_id: Number(s.dataset.item), codbem: s.value })).filter((x) => x.codbem && x.codbem !== '__nova__')
  const repetidas = sel.map((x) => x.codbem).filter((c, k, a) => a.indexOf(c) !== k)
  if (repetidas.length) return aviso('Plaqueta repetida: ' + [...new Set(repetidas)].join(', '))
  const { data, error } = await sb.rpc('cmd_oc_definir_bens', { p_id: o.id, p: sel })
  if (error) throw error
  aviso((prefixo ? prefixo + ' ' : '') + ((data || []).length ? `Plaquetas salvas, com ${data.length} aviso(s): confira antes de gerar a nota.` : 'Plaquetas salvas.'), 6000)
  co.bens = null
  await coRecarregar(o.id)
}

function coOpcoesPlaqueta(doProd, item, o, atual) {
  const grupo = (b) => {
    if (item.movimento === 'RECOLHER') return b.situacao === 'CLIENTE' && b.cliente_id === o.cliente_id ? 0 : b.situacao === 'CLIENTE' ? 2 : 3
    return b.situacao === 'ESTOQUE' ? 0 : b.situacao === 'REFORMA' ? 1 : b.situacao === 'CLIENTE' ? 2 : 3
  }
  const nomes = item.movimento === 'RECOLHER' ? ['Neste cliente', '', 'Em outro cliente (registro do Sankhya)', 'No estoque / reforma'] : ['No estoque', 'Em reforma', 'Em cliente (registro do Sankhya)', 'Outras']
  if (item.movimento === 'RECOLHER') nomes[3] = 'No estoque / reforma (não use para recolher)'
  const lista = doProd.filter((b) => b.situacao !== 'BAIXADO')
  let html = '<option value="">— plaqueta —</option>'
  for (let g = 0; g < 4; g++) {
    const l = lista.filter((b) => grupo(b) === g)
    if (l.length) {
      html += `<optgroup label="${nomes[g]}">${l.map((b) => `<option value="${esc(b.codbem)}" ${b.codbem === atual ? 'selected' : ''}>${esc(b.codbem)}${b.sankhya === false ? ' · nova' : ''}${b.situacao === 'CLIENTE' && b.cliente_id !== o.cliente_id ? ' · ' + esc(b.cliente || '') : ''}${b.reservas > 0 && b.codbem !== atual ? ' · reservada em outra OC' : ''}</option>`).join('')}</optgroup>`
    }
    if (g === 0 && item.movimento === 'RECOLHER') html += '<option value="__nova__">+ Criar plaqueta nova (equipamento sem patrimônio no cliente)</option>'
  }
  return html
}

function coLigarDetalhe(o) {
  const clique = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', async () => { el.disabled = true; try { await fn() } catch (e) { coErro(e) } finally { el.disabled = false } }) }
  const rpc = async (nome, args, msg) => {
    const { error } = await sb.rpc(nome, args)
    if (error) throw error
    if (msg) aviso(msg)
    await coRecarregar(o.id)
  }
  clique('coa-aprovar', () => rpc('cmd_ocorrencia_aprovar', { p_id: o.id, p_aprovar: true, p_motivo: null }, `${coNum(o.id)} aprovada.`))
  clique('coa-reprovar', async () => {
    const m = prompt('Motivo da reprovação:')
    if (m && m.trim()) await rpc('cmd_ocorrencia_aprovar', { p_id: o.id, p_aprovar: false, p_motivo: m }, 'Solicitação reprovada.')
  })
  clique('coa-editar', async () => coFormulario(o))
  clique('coa-agendar', async () => {
    const d = prompt('Data da entrega/recolhimento (dd/mm/aaaa):', o.data_prevista ? dataBR(o.data_prevista) : '')
    if (!d) return
    const m = d.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
    if (!m) return aviso('Data inválida. Use dd/mm/aaaa.')
    const r = prompt(`Responsável (${co.responsaveis.slice(0, 6).join(', ')}${co.responsaveis.length > 6 ? '...' : ''}):`, o.responsavel || '')
    await rpc('cmd_ocorrencia_status', { p_id: o.id, p_status: 'AGENDADA', p_data: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, p_texto: null, p_responsavel: r || null }, 'Agendada.')
  })
  clique('coa-executada', () => rpc('cmd_ocorrencia_status', { p_id: o.id, p_status: 'EXECUTADA', p_data: coHoje(), p_texto: null, p_responsavel: null }, 'Marcada como executada.'))
  clique('coa-concluir', async () => {
    const temNota = (o.notas_sk || []).some((n) => n.status === 'CONFIRMADA') || (o.notas || []).length
    let txt = null
    if (!temNota && ['ENTREGA', 'RECOLHIMENTO', 'TROCA'].includes(o.tipo)) {
      txt = prompt('Nenhuma nota do Sankhya confirmada. Justifique para concluir sem nota:')
      if (!txt || !txt.trim()) return
    }
    await rpc('cmd_ocorrencia_status', { p_id: o.id, p_status: 'CONCLUIDA', p_data: null, p_texto: txt, p_responsavel: null }, `${coNum(o.id)} concluída.`)
  })
  clique('coa-cancelar', async () => {
    const m = prompt('Motivo do cancelamento:')
    if (m && m.trim()) await rpc('cmd_ocorrencia_status', { p_id: o.id, p_status: 'CANCELADA', p_data: null, p_texto: m, p_responsavel: null }, 'Ocorrência cancelada.')
  })
  clique('coa-comentar', async () => {
    const t = $('coa-coment').value.trim()
    if (t) await rpc('cmd_ocorrencia_comentar', { p_id: o.id, p_texto: t })
  })
  document.querySelectorAll('#co-gaveta-conteudo .co-plaq').forEach((sel) => {
    sel.dataset.anterior = sel.value
    sel.addEventListener('change', async () => {
      if (sel.value !== '__nova__') { sel.dataset.anterior = sel.value; return }
      const voltar = () => { sel.value = sel.dataset.anterior || '' }
      try {
        const codprod = Number(sel.dataset.codprod)
        const { data: sugestao, error: e1 } = await sb.rpc('cmd_bem_proximo_codigo', { p_codprod: codprod })
        if (e1) throw e1
        const cod = prompt(`Nova plaqueta para o equipamento que estava em ${o.cliente} sem controle patrimonial.\n\nO sistema sugere o próximo número da sequência; altere se a plaqueta física tiver outro código:`, sugestao || '')
        if (!cod || !cod.trim()) return voltar()
        const { data: criada, error: e2 } = await sb.rpc('cmd_bem_novo', { p_ocorrencia_id: o.id, p_codprod: codprod, p_codbem: cod.trim().toUpperCase() })
        if (e2) throw e2
        document.querySelectorAll(`#co-gaveta-conteudo .co-plaq[data-item="${sel.dataset.item}"]`).forEach((s) => {
          const op = document.createElement('option')
          op.value = criada
          op.textContent = criada + ' · nova'
          s.options[0].after(op)
        })
        sel.value = criada
        sel.dataset.anterior = criada
        await coSalvarPlaquetas(o, `Plaqueta ${criada} criada.`)
      } catch (e) { voltar(); coErro(e) }
    })
  })
  clique('coa-salvar-plaq', async () => coSalvarPlaquetas(o))
  const salvarChave = async (valor) => {
    const dig = String(valor || '').replace(/\D/g, '')
    if (dig && dig.length !== 44) return aviso('A chave da NF-e tem 44 dígitos (informados: ' + dig.length + ').')
    await rpc('cmd_oc_chave_ref', { p_id: o.id, p_chave: dig || null }, dig ? 'Chave da NF-e referenciada salva.' : 'Chave removida.')
  }
  clique('coa-chave-salvar', async () => salvarChave($('coa-chave').value))
  clique('coa-chave-buscar', async () => {
    $('coa-chave-res').innerHTML = '<p class="sutil">Procurando no Sankhya...</p>'
    const r = await coFn('chaves_ref', { ocorrencia_id: o.id })
    const lista = (titulo, l, rotulo) => l.length ? `<p class="sutil" style="margin-bottom:4px">${titulo}</p>` + l.map((x) =>
      `<div class="co-chave-op"><div><b>NF ${esc(x.numnota)}</b> de ${esc(x.data)} · ${rotulo}: ${esc(x.detalhe)}<br><span class="co-chave">${esc(x.chave)}</span></div>
        <button class="secundario pequeno" data-usar-chave="${esc(x.chave)}">Usar esta</button></div>`).join('') : ''
    const html = lista('Remessas que levaram as plaquetas recolhidas:', r.por_plaqueta, 'plaquetas') +
      lista('Remessas destes equipamentos para o cliente (confira se é a certa):', r.por_produto.filter((x) => !r.por_plaqueta.some((y) => y.chave === x.chave)), 'produtos')
    $('coa-chave-res').innerHTML = html || '<p class="co-aviso">Nenhuma remessa deste cliente com esses equipamentos no Sankhya. Informe a chave da NF-e do sistema antigo.</p>'
    document.querySelectorAll('#coa-chave-res [data-usar-chave]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true
      try { await salvarChave(b.dataset.usarChave) } catch (e) { coErro(e) } finally { b.disabled = false }
    }))
  })
  clique('coa-gerar', async () => {
    const ent = (o.itens || []).filter((i) => i.movimento === 'ENTREGAR' && i.codprod)
    const rec = (o.itens || []).filter((i) => i.movimento === 'RECOLHER' && i.codprod)
    const plaqAntes = document.querySelectorAll('.co-plaq')
    if (plaqAntes.length && [...plaqAntes].some((s) => s.value) && (o.itens || []).every((i) => !(i.bens || []).length)) return aviso('Clique em “Salvar plaquetas” antes de gerar a nota.')
    const linhas = []
    if (ent.length) linhas.push(`• Remessa em comodato (TOP 1156): ${ent.map((i) => `${num(i.qtd)} × ${i.descricao}`).join(', ')}`)
    if (rec.length) linhas.push(`• Retorno de comodato: ${rec.map((i) => `${num(i.qtd)} × ${i.descricao}`).join(', ')}`)
    const novas = co.bensDaOc.filter((b) => b.sankhya === false && (o.itens || []).some((i) => (i.bens || []).some((x) => x.codbem === b.codbem && i.codprod === b.codprod)))
    if (novas.length) linhas.push(`• Cadastrar no Sankhya as plaquetas novas: ${novas.map((b) => b.codbem).join(', ')}`)
    if (!confirm(`Criar no Sankhya, para ${o.cliente}:\n\n${linhas.join('\n')}\n\nA nota fica pendente no Sankhya até você clicar em "Confirmar nota".`)) return
    aviso('Criando a nota no Sankhya...', 30000)
    const r = await coFn('gerar_notas', { ocorrencia_id: o.id })
    aviso(`Nota gerada no Sankhya: ${r.geradas.map((g) => `${g.movimento === 'REMESSA' ? 'remessa' : 'retorno'} nº único ${g.nunota}`).join(', ')}. Confira e confirme.`, 8000)
    await coRecarregar(o.id)
  })
  document.querySelectorAll('#co-gaveta-conteudo [data-confirmar]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Confirmar a nota nº único ${b.dataset.nunota} no Sankhya?\n\nIsso confirma a nota e transmite a NF-e para a SEFAZ. Depois disso, só dá para desfazer cancelando a NF-e no Sankhya.`)) return
    b.disabled = true
    try {
      aviso('Confirmando no Sankhya...', 30000)
      const r = await coFn('confirmar_nota', { nota_id: Number(b.dataset.confirmar) })
      aviso(`Nota confirmada: NF ${r.numnota ?? '—'}${r.statusnfe === 'A' ? ', NF-e autorizada' : r.statusnfe ? ', NF-e ' + r.statusnfe : ''}.`, 8000)
      co.bens = null
      await coRecarregar(o.id)
    } catch (e) { coErro(e); await coRecarregar(o.id) } finally { b.disabled = false }
  }))
  document.querySelectorAll('#co-gaveta-conteudo [data-atualizar]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true
    try { const r = await coFn('atualizar_nota', { nota_id: Number(b.dataset.atualizar) }); aviso('Situação no Sankhya: ' + (CO_NOTA[r.status]?.[0] || r.status)); await coRecarregar(o.id) } catch (e) { coErro(e) } finally { b.disabled = false }
  }))
  document.querySelectorAll('#co-gaveta-conteudo [data-anexo]').forEach((a) => a.addEventListener('click', async (ev) => {
    ev.preventDefault()
    const { data, error } = await sb.storage.from('cmd-anexos').createSignedUrl(a.dataset.anexo, 3600)
    if (error) return coErro(error)
    window.open(data.signedUrl, '_blank')
  }))
  const arq = $('coa-anexo')
  if (arq) arq.addEventListener('change', async () => {
    const f = arq.files[0]
    if (!f) return
    if (f.size > 15 * 1024 * 1024) return aviso('Arquivo maior que 15 MB.')
    const nome = f.name.normalize('NFD').replace(/[^\w.\-]+/g, '_')
    const path = `ocorrencias/${o.id}/${Date.now()}-${nome}`
    aviso('Enviando arquivo...')
    const { error } = await sb.storage.from('cmd-anexos').upload(path, f, { contentType: f.type || undefined })
    if (error) return coErro(error)
    const { error: e2 } = await sb.rpc('cmd_oc_anexar', { p_id: o.id, p_tipo: $('coa-anexo-tipo').value, p_path: path, p_nome: f.name })
    if (e2) return coErro(e2)
    aviso('Arquivo anexado.')
    await coRecarregar(o.id)
  })
  clique('coa-termo', async () => coImprimirTermo(o, 'TERMO'))
  clique('coa-recibo', async () => coImprimirTermo(o, 'RECOLHIMENTO'))
}

// ---------- TERMO DE COMODATO / COMPROVANTE DE RECOLHIMENTO ----------
async function coImprimirTermo(o, modo) {
  const mov = modo === 'TERMO' ? 'ENTREGAR' : 'RECOLHER'
  const nota = (o.notas_sk || []).find((n) => n.movimento === (mov === 'ENTREGAR' ? 'REMESSA' : 'RETORNO') && !['ERRO', 'EXCLUIDA', 'CANCELADA'].includes(n.status))
  const cods = [...new Set((o.itens || []).map((i) => i.codprod).filter(Boolean))]
  const { data: ref } = cods.length ? await sb.from('cmd_v_saldo').select('codprod, vlr_unit_ref').in('codprod', cods).not('vlr_unit_ref', 'is', null).limit(500) : { data: [] }
  const vlrRef = new Map((ref || []).map((r) => [r.codprod, Number(r.vlr_unit_ref)]))
  const linhas = []
  for (const i of (o.itens || []).filter((x) => x.movimento === mov)) {
    const plaq = (i.bens || []).map((b) => b.codbem)
    const daNota = (nota?.itens || []).filter((x) => x.codprod === i.codprod)
    const vlr = daNota[0]?.vlrunit || vlrRef.get(i.codprod) || null
    if (plaq.length) plaq.forEach((p) => linhas.push({ qtd: 1, desc: i.descricao, cod: i.codprod, plaq: p, cond: i.condicao, vlr }))
    else linhas.push({ qtd: Number(i.qtd), desc: i.descricao, cod: i.codprod, plaq: '', cond: i.condicao, vlr })
  }
  const recolhidos = modo === 'TERMO' ? (o.itens || []).filter((x) => x.movimento === 'RECOLHER') : []
  const total = linhas.reduce((t, l) => t + (l.vlr || 0) * l.qtd, 0)
  const hoje = coHoje().split('-')
  const nf = nota?.numnota ? `NF ${nota.numnota}` : nota?.nunota ? `nota nº único ${nota.nunota} (aguardando confirmação)` : 'nota ainda não emitida'
  const cliente = `<b>${esc(o.cliente)}</b>${o.cnpj ? ', inscrito no CNPJ/CPF ' + utCnpj(o.cnpj) : ''}, código Pannemix ${o.codparc}`
  const clausulas = String(co.clausulas || '').split(/\n+/).filter((c) => c.trim()).map((c) => `<p class="co-clausula">${esc(c)}</p>`).join('')
  const tabela = `<table><thead><tr><th>Qtd.</th><th>Cód.</th><th>Equipamento</th><th>Plaqueta</th><th>Condição</th><th>Valor de referência</th></tr></thead>
    <tbody>${linhas.map((l) => `<tr><td>${num(l.qtd)}</td><td>${l.cod || ''}</td><td>${esc(l.desc)}</td><td>${esc(l.plaq)}</td><td>${esc(l.cond || '')}</td><td>${l.vlr ? moeda(l.vlr) : '—'}</td></tr>`).join('')}</tbody>
    ${total ? `<tfoot><tr><td colspan="5" style="text-align:right"><b>Total</b></td><td><b>${moeda(total)}</b></td></tr></tfoot>` : ''}</table>`
  const cab = `<div class="ut-cab"><div><div class="ut-marca">Pannemix</div><div>PANNEMIX MASSAS CONGELADAS LTDA · CNPJ 03.507.732/0001-60</div><div>Rua 307, nº 353, Conj. São Cristóvão · Fortaleza-CE · (85) 3269-5760</div></div>
      <div class="ut-num-nota">${coNum(o.id)}</div></div>`
  const assin = `<p class="ut-local">Fortaleza, ${Number(hoje[2])} de ${UT_MESES[Number(hoje[1]) - 1]} de ${hoje[0]}.</p>
      <div class="ut-assinaturas">
        <div><div class="ut-linha"></div><b>${esc(o.cliente)}</b><br>${modo === 'TERMO' ? 'COMODATÁRIO' : 'Cliente'}<br>Nome legível: ____________________<br>CPF: ____________________</div>
        <div><div class="ut-linha"></div><b>PANNEMIX MASSAS CONGELADAS LTDA</b><br>${modo === 'TERMO' ? 'COMODANTE' : 'Recebido por'}<br>${o.responsavel ? 'Responsável: ' + esc(o.responsavel) : ''}</div>
      </div>`
  $('ut-impressao').innerHTML = modo === 'TERMO' ? `
    <div class="ut-folha co-termo">${cab}
      <h1>TERMO DE COMODATO DE EQUIPAMENTOS</h1>
      <p><b>COMODANTE:</b> PANNEMIX MASSAS CONGELADAS LTDA, CNPJ 03.507.732/0001-60, com sede na Rua 307, nº 353, Conj. São Cristóvão, Fortaleza-CE.</p>
      <p><b>COMODATÁRIO:</b> ${cliente}${o.local_entrega ? ', com entrega em ' + esc(o.local_entrega) : ''}.</p>
      <p>As partes acima firmam o presente termo de comodato dos equipamentos abaixo, entregues por meio da ${esc(nf)}:</p>
      ${tabela}
      ${clausulas}
      ${recolhidos.length ? `<p><b>Equipamentos recolhidos nesta troca:</b> ${recolhidos.map((i) => `${num(i.qtd)} × ${esc(i.descricao)}${(i.bens || []).length ? ' (' + i.bens.map((b) => esc(b.codbem)).join(', ') + ')' : ''}`).join('; ')}. O comodato desses equipamentos fica encerrado com a sua devolução.</p>` : ''}
      ${assin}
      <div class="ut-assinaturas co-testemunhas"><div><div class="ut-linha"></div>Testemunha 1 · CPF:</div><div><div class="ut-linha"></div>Testemunha 2 · CPF:</div></div>
    </div>` : `
    <div class="ut-folha co-termo">${cab}
      <h1>COMPROVANTE DE RECOLHIMENTO DE EQUIPAMENTOS</h1>
      <p>A PANNEMIX MASSAS CONGELADAS LTDA recolheu de ${cliente} os equipamentos em comodato listados abaixo (${esc(nf)}):</p>
      ${tabela}
      <p>Estado dos equipamentos no recolhimento: ________________________________________________</p>
      <p>Com a devolução, fica encerrado o comodato destes equipamentos.</p>
      ${assin}
    </div>`
  window.print()
}

// ---------- PLAQUETAS ----------
function coDesenharBens() {
  if (!co.bens) return
  const termo = $('co-busca-bens').value.trim().toUpperCase()
  const sit = $('co-filtro-sit').value
  const l = co.bens.filter((b) => (!sit || b.situacao === sit) &&
    (!termo || String(b.codbem).toUpperCase().includes(termo) || String(b.produto).toUpperCase().includes(termo) || String(b.cliente || '').toUpperCase().includes(termo) || String(b.codprod) === termo))
  $('co-contador-bens').textContent = `${num(l.length)} de ${num(co.bens.length)} plaquetas`
  const vis = l.slice(0, 600)
  $('co-tabela-bens').innerHTML = `<thead><tr><th>Plaqueta</th><th>Equipamento</th><th>Situação</th><th>Onde</th><th>Última movimentação</th><th></th></tr></thead>
    <tbody>${vis.map((b) => `<tr>
      <td><b>${esc(b.codbem)}</b></td>
      <td>${esc(b.produto)}<br><span class="sutil">cód. ${b.codprod}${b.codemp === 5 ? ' · Teresina' : ''}</span></td>
      <td>${coTag(CO_SIT, b.situacao)}${b.reservas > 0 ? ' <span class="tag alerta">reservada</span>' : ''}${b.sankhya === false ? ' <span class="tag alerta" title="Criada pelo sistema; cadastrada no Sankhya ao gerar o retorno">nova · só no sistema</span>' : ''}</td>
      <td>${b.cliente ? esc(b.cliente) + ` <span class="sutil">cód. ${b.codparc}</span>` : '—'}${b.situacao === 'CLIENTE' && !b.confirmado ? '<br><span class="sutil">pelo histórico do Sankhya</span>' : ''}</td>
      <td>${b.ultima_data ? dataBR(b.ultima_data) : '—'}${b.ultima_nunota ? ` <span class="sutil">#${b.ultima_nunota}</span>` : ''}</td>
      <td>${co.aprovador ? `${b.situacao === 'REFORMA' ? `<button class="secundario pequeno" data-liberar="${b.codprod}|${esc(b.codbem)}">Reformado: liberar</button> ` : ''}<button class="secundario pequeno" data-ajustar="${b.codprod}|${esc(b.codbem)}">Ajustar</button>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="sutil">Nenhuma plaqueta.</td></tr>'}
    ${l.length > vis.length ? `<tr><td colspan="6" class="sutil">Mostrando ${vis.length}. Use a busca para achar as demais.</td></tr>` : ''}</tbody>`
  document.querySelectorAll('#co-tabela-bens [data-liberar]').forEach((b) => b.addEventListener('click', async () => {
    const [cod, bem] = b.dataset.liberar.split('|')
    const obs = prompt(`Plaqueta ${bem} reformada e pronta para uso. Observação (opcional):`, '')
    if (obs === null) return
    const { error } = await sb.rpc('cmd_bem_liberar', { p_codprod: Number(cod), p_codbem: bem, p_obs: obs || null })
    if (error) return coErro(error)
    aviso(`${bem} liberada para o estoque.`)
    await coCarregarBens()
  }))
  document.querySelectorAll('#co-tabela-bens [data-ajustar]').forEach((b) => b.addEventListener('click', async () => {
    const [cod, bem] = b.dataset.ajustar.split('|')
    const sit = (prompt(`Onde está a plaqueta ${bem}? Digite ESTOQUE, CLIENTE, REFORMA ou BAIXADO:`, '') || '').trim().toUpperCase()
    if (!sit) return
    if (!CO_SIT[sit]) return aviso('Situação inválida.')
    let codparc = null
    if (sit === 'CLIENTE') { codparc = Number(prompt('Código do parceiro (CODPARC) do cliente:', '')); if (!codparc) return }
    const obs = prompt('Motivo do ajuste:', '')
    if (!obs || !obs.trim()) return aviso('Informe o motivo do ajuste.')
    const { error } = await sb.rpc('cmd_bem_ajustar', { p_codprod: Number(cod), p_codbem: bem, p_situacao: sit, p_codparc: codparc, p_obs: obs })
    if (error) return coErro(error)
    aviso(`${bem} ajustada.`)
    await coCarregarBens()
  }))
}
;['co-busca-bens', 'co-filtro-sit'].forEach((id) => $(id).addEventListener('input', coDesenharBens))
$('co-sync-bens').addEventListener('click', async () => {
  const b = $('co-sync-bens')
  b.disabled = true
  try { const r = await coFn('bens_sync'); aviso(`${num(r.bens)} plaquetas lidas do Sankhya.`); await coCarregarBens() } catch (e) { coErro(e) } finally { b.disabled = false }
})
$('co-exportar-bens').addEventListener('click', () => {
  if (!co.bens) return
  utCsv('plaquetas', [['Plaqueta', 'Código', 'Equipamento', 'Situação', 'Cliente', 'CODPARC', 'Última data'],
    ...co.bens.map((b) => [b.codbem, b.codprod, b.produto, (CO_SIT[b.situacao] || [b.situacao])[0], b.cliente || '', b.codparc || '', b.ultima_data || ''])])
})

// carrega o contador do menu assim que o login termina
const coEspera = setInterval(() => {
  if ($('tela-app').classList.contains('oculto')) return
  clearInterval(coEspera)
  if (!co.carregado) coCarregar()
}, 1000)
