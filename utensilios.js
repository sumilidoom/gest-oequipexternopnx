// Utensilios de padaria — saldo nas lojas, leitura de recibos (RAR/ZIP/PDF) com IA, notas de envio gerenciais,
// estoque e cadastro/vinculo com o Sankhya. Usa sb, $, esc, num, dataBR, aviso e buscarTudo do app.js.
// Banco: tabelas/views cmd_ut_* (migration 13). Leitura dos recibos: Edge Function cmd-ut-ler-recibo.

const ut = {
  carregado: false,
  categorias: [], itens: [], saldo: [], estoque: [], recibos: [], envios: [], produtos: null,
  desde: null, parar: false, lendo: false,
}
const UT_TIPOS = { UTENSILIOS: 'Utensílios', EQUIPAMENTOS: 'Equipamentos', DINHEIRO: 'Dinheiro', OUTRO: 'Outro' }
const UT_PALAVRAS = /FORMA|BANDEJ|TALHER|PEGADOR|ASSADEIRA|TELA |TELAS|ESPATULA|PINCEL|CESTO|PINCA|FACA|GARFO|COLHER|CONCHA|MARCADOR|TABULEIRO|ROLO|ESCUMADEIRA|BACIA|PANELA|TABUA|CORTADOR|LUVA|ESTANTE|GRADE|CAIXA PLAST|VASILHA/
const utItem = (id) => ut.itens.find((i) => i.id === Number(id))
const utNomeItem = (id) => utItem(id)?.nome || '—'
const utErro = (e) => aviso('Erro: ' + (e?.message || e), 8000)

// ---------- carregar ----------
async function utCarregar() {
  try {
    const [cats, itens, saldo, estoque, envios, cfg] = await Promise.all([
      sb.from('cmd_ut_categorias').select('*').order('ordem'),
      buscarTudo(() => sb.from('cmd_v_ut_itens').select('*').order('categoria_ordem').order('nome')),
      buscarTudo(() => sb.from('cmd_v_ut_saldo_lojas').select('*')),
      buscarTudo(() => sb.from('cmd_v_ut_estoque').select('*').order('categoria_ordem').order('item')),
      buscarTudo(() => sb.from('cmd_v_ut_envios').select('*').order('numero', { ascending: false })),
      sb.from('cmd_config').select('valor').eq('chave', 'ut_estoque_desde').maybeSingle(),
    ])
    if (cats.error) throw cats.error
    ut.categorias = cats.data || []
    ut.itens = itens
    ut.saldo = saldo
    ut.estoque = estoque
    ut.envios = envios
    ut.desde = cfg.data?.valor || null
    await utCarregarRecibos()
    ut.carregado = true
    utPreencherCategorias()
    utResumo()
    utDesenharLojas()
    utDesenharEnvios()
    utDesenharEstoque()
    utDesenharItens()
    if (ut.produtos) utDesenharProdutos()
  } catch (e) { utErro(e) }
}

async function utCarregarRecibos() {
  ut.recibos = await buscarTudo(() => sb.from('cmd_v_ut_recibos').select('*').order('data_recibo', { ascending: false, nullsFirst: true }).order('id', { ascending: false }))
  const aConferir = ut.recibos.filter((r) => r.status === 'LIDO').length
  const c = $('ut-qtd-conferir')
  c.textContent = aConferir
  c.classList.toggle('oculto', !aConferir)
  const completos = ut.recibos.filter((r) => r.status === 'LIDO' && r.completo).length
  $('ut-confirmar-completos').textContent = `Confirmar os completos (${completos})`
  $('ut-confirmar-completos').disabled = !completos
  utDesenharRecibos()
}

function utPreencherCategorias() {
  const sel = $('ut-cat-lojas')
  const atual = sel.value
  sel.innerHTML = '<option value="">Todas as categorias</option>' + ut.categorias.map((c) => `<option>${esc(c.nome)}</option>`).join('')
  sel.value = atual
}

function utResumo() {
  const pos = ut.saldo.filter((s) => Number(s.saldo) > 0)
  const lojas = new Set(pos.map((s) => s.cliente_id)).size
  const nasLojas = pos.reduce((t, s) => t + Number(s.saldo), 0)
  const emEstoque = ut.estoque.reduce((t, e) => t + Math.max(0, Number(e.estoque)), 0)
  const aConferir = ut.recibos.filter((r) => r.status === 'LIDO').length
  const ico = {
    loja: '<path d="M3 9l1-5h16l1 5M4 9v11h16V9M9 20v-6h6v6"/>',
    garfo: '<path d="M7 2v8a3 3 0 0 0 6 0V2M10 2v20M17 2c-1.7 1.4-2.5 3.4-2.5 6.5 0 2.6 1 4 2.5 4.5V22"/>',
    galpao: '<path d="M3 21V8l9-5 9 5v13"/><path d="M7 21v-8h10v8M7 17h10"/>',
    doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
  }
  const card = (cor, icone, rotulo, valor, extra = '') =>
    `<div class="kpi ${cor} ${extra}"><div class="kpi-icone"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icone}</svg></div>
     <div><span>${rotulo}</span><b>${valor}</b></div></div>`
  $('ut-resumo').innerHTML =
    card('terracota', ico.loja, 'Lojas com utensílios', num(lojas)) +
    card('ouro', ico.garfo, 'Utensílios nas lojas', num(nasLojas)) +
    card('creme', ico.galpao, 'Em estoque', num(emEstoque)) +
    card('alerta', ico.doc, 'Recibos a conferir', num(aConferir), aConferir ? 'ativo' : '')
}

// ---------- sub-abas ----------
document.querySelectorAll('#ut-subabas button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#ut-subabas button').forEach((x) => x.classList.toggle('ativa', x === b))
  document.querySelectorAll('.ut-sub').forEach((s) => s.classList.add('oculto'))
  $('ut-' + b.dataset.ut).classList.remove('oculto')
  if (b.dataset.ut === 'cadastro') { if (ut.produtos) utDesenharProdutos(); else utCarregarProdutos() }
}))
document.querySelector('.menu button[data-aba="utensilios"]').addEventListener('click', () => { if (!ut.carregado) utCarregar() })

// ---------- gaveta ----------
function utAbrirGaveta(html) {
  $('ut-gaveta-conteudo').innerHTML = html
  $('ut-gaveta').classList.add('aberta')
  $('ut-fundo').classList.remove('oculto')
  $('ut-gaveta').scrollTop = 0
}
function utFecharGaveta() {
  $('ut-gaveta').classList.remove('aberta')
  $('ut-fundo').classList.add('oculto')
}
$('ut-fechar').addEventListener('click', utFecharGaveta)
$('ut-fundo').addEventListener('click', utFecharGaveta)

function utCsv(nome, linhas) {
  const csv = '\ufeff' + linhas.map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  a.download = `${nome}-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
}

// ---------- SALDO NAS LOJAS ----------
function utSaldoFiltrado() {
  const termo = $('ut-busca-lojas').value.trim().toUpperCase()
  const cat = $('ut-cat-lojas').value
  return ut.saldo.filter((s) => Number(s.saldo) !== 0 && (!cat || s.categoria === cat) &&
    (!termo || String(s.cliente).toUpperCase().includes(termo) || String(s.item).toUpperCase().includes(termo) || String(s.codparc) === termo))
}

function utDesenharLojas() {
  const tab = $('ut-tabela-lojas')
  const linhas = utSaldoFiltrado()
  if ($('ut-visao-lojas').value === 'item') {
    const m = new Map()
    for (const s of linhas) {
      const l = m.get(s.item_id) || { item_id: s.item_id, item: s.item, categoria: s.categoria, lojas: 0, total: 0 }
      if (Number(s.saldo) > 0) { l.lojas++; l.total += Number(s.saldo) }
      m.set(s.item_id, l)
    }
    const est = new Map(ut.estoque.map((e) => [e.item_id, Number(e.estoque)]))
    const lista = [...m.values()].sort((a, b) => b.total - a.total)
    tab.innerHTML = `<thead><tr><th>Utensílio</th><th>Categoria</th><th class="n">Lojas</th><th class="n">Nas lojas</th><th class="n">Em estoque</th></tr></thead>
      <tbody>${lista.map((l) => `<tr data-item="${l.item_id}" class="clicavel"><td>${esc(l.item)}</td><td>${esc(l.categoria || '—')}</td>
        <td class="n">${num(l.lojas)}</td><td class="n"><b>${num(l.total)}</b></td><td class="n">${num(est.get(l.item_id) || 0)}</td></tr>`).join('')
        || '<tr><td colspan="5" class="sutil">Nenhum utensílio nas lojas ainda. Confira os recibos para montar o saldo.</td></tr>'}</tbody>`
    tab.querySelectorAll('tr[data-item]').forEach((tr) => tr.addEventListener('click', () => utAbrirItemLojas(Number(tr.dataset.item))))
    return
  }
  const m = new Map()
  for (const s of linhas) {
    const l = m.get(s.cliente_id) || { cliente_id: s.cliente_id, cliente: s.cliente, codparc: s.codparc, itens: [], total: 0, ultima: '' }
    if (Number(s.saldo) > 0) { l.itens.push(s); l.total += Number(s.saldo) }
    if (s.ultima_movimentacao > l.ultima) l.ultima = s.ultima_movimentacao
    m.set(s.cliente_id, l)
  }
  const lista = [...m.values()].sort((a, b) => b.total - a.total)
  tab.innerHTML = `<thead><tr><th>Loja</th><th>Cód.</th><th>O que tem</th><th class="n">Peças</th><th>Última mov.</th></tr></thead>
    <tbody>${lista.map((l) => `<tr data-cli="${l.cliente_id}" class="clicavel"><td><b>${esc(l.cliente)}</b></td><td>${l.codparc ?? '—'}</td>
      <td class="ut-resumo-itens">${l.itens.sort((a, b) => b.saldo - a.saldo).slice(0, 4).map((i) => `${num(i.saldo)}× ${esc(i.item)}`).join(' · ')}${l.itens.length > 4 ? ` <span class="sutil">+${l.itens.length - 4}</span>` : ''}</td>
      <td class="n"><b>${num(l.total)}</b></td><td>${dataBR(l.ultima)}</td></tr>`).join('')
      || '<tr><td colspan="5" class="sutil">Nenhuma loja com utensílios ainda. Confira os recibos para montar o saldo.</td></tr>'}</tbody>`
  tab.querySelectorAll('tr[data-cli]').forEach((tr) => tr.addEventListener('click', () => utAbrirLoja(Number(tr.dataset.cli))))
}
;['ut-busca-lojas', 'ut-visao-lojas', 'ut-cat-lojas'].forEach((id) => $(id).addEventListener('input', utDesenharLojas))

$('ut-exportar-lojas').addEventListener('click', () => {
  const linhas = [['Loja', 'Cod. parceiro', 'Utensilio', 'Categoria', 'Saldo', 'Ultima movimentacao']]
  for (const s of utSaldoFiltrado()) linhas.push([s.cliente, s.codparc, s.item, s.categoria, num(s.saldo), dataBR(s.ultima_movimentacao)])
  utCsv('utensilios-nas-lojas', linhas)
})

async function utAbrirLoja(clienteId) {
  const itens = ut.saldo.filter((s) => s.cliente_id === clienteId && Number(s.saldo) !== 0).sort((a, b) => b.saldo - a.saldo)
  const nome = itens[0]?.cliente || ''
  utAbrirGaveta(`<h2>${esc(nome)}</h2><p class="sutil">Carregando movimentos...</p>`)
  const { data: mov, error } = await sb.from('cmd_v_ut_mov_lojas').select('*').eq('cliente_id', clienteId).order('data', { ascending: false })
  if (error) return utErro(error)
  utAbrirGaveta(`
    <h2>${esc(nome)}</h2>
    <p class="sutil">Cód. Sankhya ${itens[0]?.codparc ?? '—'}</p>
    <h3>Utensílios na loja</h3>
    <table><thead><tr><th>Utensílio</th><th>Categoria</th><th class="n">Saldo</th></tr></thead>
      <tbody>${itens.map((i) => `<tr class="${i.saldo < 0 ? 'negativo' : ''}"><td>${esc(i.item)}</td><td>${esc(i.categoria || '—')}</td><td class="n"><b>${num(i.saldo)}</b></td></tr>`).join('')}</tbody></table>
    <h3>Movimentos</h3>
    <table><thead><tr><th>Data</th><th>Documento</th><th>Utensílio</th><th class="n">Qtd.</th></tr></thead>
      <tbody>${(mov || []).map((m) => `<tr><td>${dataBR(m.data)}</td>
        <td><a href="#" data-doc="${m.origem}:${m.ref_id}">${esc(m.documento)}</a></td><td>${esc(utNomeItem(m.item_id))}</td>
        <td class="n">${m.qtd > 0 ? '+' : ''}${num(m.qtd)}</td></tr>`).join('')}</tbody></table>`)
  document.querySelectorAll('#ut-gaveta-conteudo [data-doc]').forEach((a) => a.addEventListener('click', (ev) => {
    ev.preventDefault()
    const [origem, id] = a.dataset.doc.split(':')
    if (origem === 'RECIBO') utAbrirRecibo(Number(id))
    else utImprimirEnvio(ut.envios.find((e) => e.id === Number(id)))
  }))
}

function utAbrirItemLojas(itemId) {
  const linhas = ut.saldo.filter((s) => s.item_id === itemId && Number(s.saldo) !== 0).sort((a, b) => b.saldo - a.saldo)
  utAbrirGaveta(`
    <h2>${esc(utNomeItem(itemId))}</h2>
    <p class="sutil">${num(linhas.filter((l) => l.saldo > 0).length)} lojas · ${num(linhas.reduce((t, l) => t + Math.max(0, Number(l.saldo)), 0))} peças</p>
    <table><thead><tr><th>Loja</th><th>Cód.</th><th class="n">Saldo</th><th>Última mov.</th></tr></thead>
      <tbody>${linhas.map((l) => `<tr class="${l.saldo < 0 ? 'negativo' : ''}"><td>${esc(l.cliente)}</td><td>${l.codparc ?? '—'}</td>
        <td class="n"><b>${num(l.saldo)}</b></td><td>${dataBR(l.ultima_movimentacao)}</td></tr>`).join('')}</tbody></table>`)
}

// ---------- RECIBOS: lista ----------
function utSituacao(r) {
  if (r.status === 'CONFERIDO') return '<span class="tag ok">Conferido</span>'
  if (r.status === 'DESCARTADO') return '<span class="tag cinza">Descartado</span>'
  if (r.status === 'ERRO') return '<span class="tag erro">Erro de leitura</span>'
  if (r.tipo_documento && r.tipo_documento !== 'UTENSILIOS') return `<span class="tag cinza">${UT_TIPOS[r.tipo_documento] || r.tipo_documento}</span>`
  if (r.completo) return '<span class="tag ok">Pronto para confirmar</span>'
  if (!r.codparc) return '<span class="tag alerta">Falta a loja</span>'
  return '<span class="tag alerta">Ligar itens</span>'
}

function utDesenharRecibos() {
  const termo = $('ut-busca-recibos').value.trim().toUpperCase()
  const st = $('ut-status-recibos').value
  const lista = ut.recibos.filter((r) => (!st || r.status === st) && (!termo ||
    [r.arquivo, r.cliente, r.loja_texto, ...(r.itens || []).map((i) => i.descricao)].some((t) => String(t || '').toUpperCase().includes(termo))))
  $('ut-tabela-recibos').innerHTML = `
    <thead><tr><th>Data</th><th>Arquivo</th><th>Loja</th><th>Itens</th><th>Situação</th></tr></thead>
    <tbody>${lista.slice(0, 500).map((r) => `<tr data-rec="${r.id}" class="clicavel">
      <td>${dataBR(r.data_recibo)}</td><td class="ut-arquivo">${esc(r.arquivo)}</td>
      <td>${r.cliente ? esc(r.cliente) : `<span class="sutil">${esc(r.loja_texto || '—')}</span>`}</td>
      <td class="ut-resumo-itens">${r.status === 'ERRO' ? `<span class="erro">${esc(r.erro || '')}</span>` : (r.itens || []).map((i) =>
        `<span class="${!i.item_id && !i.ignorar && r.tipo_documento === 'UTENSILIOS' ? 'ut-sem-vinculo' : ''}">${num(i.qtd)}× ${esc(i.descricao)}</span>`).join(' · ')}</td>
      <td>${utSituacao(r)}</td></tr>`).join('')
      || `<tr><td colspan="5" class="sutil">${ut.recibos.length ? 'Nenhum recibo nesse filtro.' : 'Nenhum recibo lido ainda. Envie o RAR acima.'}</td></tr>`}
    ${lista.length > 500 ? `<tr><td colspan="5" class="sutil">Mostrando 500 de ${num(lista.length)}. Use a busca para achar os outros.</td></tr>` : ''}</tbody>`
  document.querySelectorAll('#ut-tabela-recibos tr[data-rec]').forEach((tr) => tr.addEventListener('click', () => utAbrirRecibo(Number(tr.dataset.rec))))
}
;['ut-busca-recibos', 'ut-status-recibos'].forEach((id) => $(id).addEventListener('input', utDesenharRecibos))

$('ut-confirmar-completos').addEventListener('click', async () => {
  const n = ut.recibos.filter((r) => r.status === 'LIDO' && r.completo).length
  if (!confirm(`Confirmar ${n} recibos que já estão com a loja identificada e todos os itens ligados ao cadastro?`)) return
  const { data, error } = await sb.rpc('cmd_ut_recibos_confirmar_completos')
  if (error) return utErro(error)
  aviso(`${data} recibos confirmados.`)
  await utRecarregarSaldos()
})

async function utRecarregarSaldos() {
  const [saldo, estoque] = await Promise.all([
    buscarTudo(() => sb.from('cmd_v_ut_saldo_lojas').select('*')),
    buscarTudo(() => sb.from('cmd_v_ut_estoque').select('*').order('categoria_ordem').order('item')),
  ])
  ut.saldo = saldo
  ut.estoque = estoque
  await utCarregarRecibos()
  utResumo()
  utDesenharLojas()
  utDesenharEstoque()
}

// ---------- RECIBOS: conferencia ----------
let utConf = null // { recibo, codparc, loja, itens: [...] }

function utOpcoesItens(sel) {
  const grupos = new Map()
  for (const i of ut.itens.filter((x) => x.ativo || x.id === Number(sel))) {
    const g = i.categoria || 'Sem categoria'
    if (!grupos.has(g)) grupos.set(g, [])
    grupos.get(g).push(i)
  }
  return '<option value="">— escolha o utensílio —</option>' + [...grupos.entries()].map(([g, is]) =>
    `<optgroup label="${esc(g)}">${is.map((i) => `<option value="${i.id}" ${Number(sel) === i.id ? 'selected' : ''}>${i.codprod ? i.codprod + ' · ' : ''}${esc(i.nome)}</option>`).join('')}</optgroup>`).join('')
}

async function utAbrirRecibo(id) {
  const r = ut.recibos.find((x) => x.id === id)
  if (!r) return
  utConf = {
    recibo: r, codparc: r.codparc, loja: r.cliente,
    itens: (r.itens || []).map((i) => ({ descricao: i.descricao, qtd: i.qtd, unidade: i.unidade, valor_unit: i.valor_unit, item_id: i.item_id, fator: i.fator || 1, ignorar: !!i.ignorar })),
  }
  if (!utConf.itens.length) utConf.itens.push({ descricao: '', qtd: 1, item_id: null, fator: 1, ignorar: false })
  let img = ''
  if (r.imagem_path) {
    const { data } = await sb.storage.from('cmd-recibos').createSignedUrl(r.imagem_path, 3600)
    img = data?.signedUrl || ''
  }
  const tipo = r.tipo_documento || 'UTENSILIOS'
  utAbrirGaveta(`
    <h2>${esc(r.arquivo)}</h2>
    <p class="sutil">Lido por ${esc(r.modelo || 'IA')}${r.lido_em ? ' em ' + new Date(r.lido_em).toLocaleString('pt-BR') : ''}
      ${r.conferido_por ? ` · ${r.status === 'DESCARTADO' ? 'descartado' : 'conferido'} por ${esc(r.conferido_por)}` : ''}</p>
    <div class="ut-conf">
      <div class="ut-img">${img ? `<a href="${img}" target="_blank" rel="noopener"><img src="${img}" alt="Recibo"></a>` : '<p class="sutil">Sem imagem.</p>'}</div>
      <div>
        ${r.observacoes ? `<div class="ut-obs">IA: ${esc(r.observacoes)}</div>` : ''}
        ${r.status === 'DESCARTADO' ? `<div class="ut-obs">Descartado: ${esc(r.motivo_descarte || '')}</div>` : ''}
        ${r.status === 'ERRO' ? `<div class="ut-obs erro">${esc(r.erro || '')}</div>` : ''}
        <div class="ut-campos">
          <label>Tipo <select id="utc-tipo">${Object.entries(UT_TIPOS).map(([k, v]) => `<option value="${k}" ${k === tipo ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label>Movimento <select id="utc-direcao"><option value="ENTREGA">Entrega à loja</option><option value="DEVOLUCAO" ${r.direcao === 'DEVOLUCAO' ? 'selected' : ''}>Devolução da loja</option></select></label>
          <label>Data <input type="date" id="utc-data" value="${r.data_recibo || ''}"></label>
        </div>
        <label>Loja
          <div id="utc-loja" class="ut-loja-sel"></div>
          <input type="search" id="utc-busca-loja" placeholder="Trocar a loja: nome, código ou CNPJ...">
          <div id="utc-lojas-resultado" class="ut-resultados"></div>
        </label>
        <p class="sutil" style="margin:4px 0 0">Lido no recibo: ${esc(r.loja_texto || '—')} ${r.cnpj ? '· CNPJ ' + esc(r.cnpj) : ''}</p>
        <h3>Itens</h3>
        <div id="utc-itens"></div>
        <button class="secundario" id="utc-mais">+ Item</button>
        <div id="utc-novo-item" class="ut-novo oculto"></div>
        <div class="linha-botoes ut-acoes">
          <button id="utc-salvar">${r.status === 'CONFERIDO' ? 'Salvar correção' : 'Conferir e ir para o próximo'}</button>
          ${r.status !== 'DESCARTADO' ? '<button class="secundario" id="utc-descartar">Descartar</button>' : ''}
          ${r.status !== 'LIDO' && r.status !== 'ERRO' ? '<button class="secundario" id="utc-reabrir">Voltar para conferir</button>' : ''}
        </div>
      </div>
    </div>`)
  utDesenharLojaConf()
  utDesenharItensConf()
  $('utc-mais').addEventListener('click', () => { utLerItensConf(); utConf.itens.push({ descricao: '', qtd: 1, item_id: null, fator: 1, ignorar: false }); utDesenharItensConf() })
  $('utc-salvar').addEventListener('click', utSalvarConferencia)
  $('utc-descartar')?.addEventListener('click', async () => {
    const motivo = prompt('Por que descartar este recibo? (ex.: recibo de dinheiro, duplicado, ilegível)')
    if (!motivo) return
    const { error } = await sb.rpc('cmd_ut_recibo_status', { p_id: r.id, p_status: 'DESCARTADO', p_motivo: motivo })
    if (error) return utErro(error)
    aviso('Recibo descartado.')
    await utRecarregarSaldos()
    utProximoRecibo(r.id)
  })
  $('utc-reabrir')?.addEventListener('click', async () => {
    const { error } = await sb.rpc('cmd_ut_recibo_status', { p_id: r.id, p_status: 'LIDO' })
    if (error) return utErro(error)
    await utRecarregarSaldos()
    utAbrirRecibo(r.id)
  })
  let t
  $('utc-busca-loja').addEventListener('input', (ev) => {
    clearTimeout(t)
    t = setTimeout(async () => {
      const termo = ev.target.value.trim().replace(/[./-]/g, '')
      if (termo.length < 2) { $('utc-lojas-resultado').innerHTML = ''; return }
      const { data } = await sb.rpc('cmd_buscar_parceiro', { p_termo: /^\d{11,14}$/.test(termo) ? termo : ev.target.value.trim() })
      let lista = data || []
      if (/^\d{11,14}$/.test(termo)) {
        const { data: porCnpj } = await sb.from('cmd_parceiros_sankhya').select('codparc, nomeparc, cgc_cpf, ativo').eq('cgc_cpf', termo)
        lista = (porCnpj || []).map((p) => ({ codparc: p.codparc, nome: p.nomeparc, cnpj_cpf: p.cgc_cpf, ativo: p.ativo }))
      }
      $('utc-lojas-resultado').innerHTML = lista.map((p) => `<button class="secundario" data-codparc="${p.codparc}" data-nome="${esc(p.nome)}">
        ${esc(p.nome)} <span class="sutil">${p.codparc}${p.ativo !== 'S' ? ' · inativo' : ''}</span></button>`).join('') || '<span class="sutil">Nada encontrado.</span>'
      document.querySelectorAll('#utc-lojas-resultado [data-codparc]').forEach((b) => b.addEventListener('click', () => {
        utConf.codparc = Number(b.dataset.codparc)
        utConf.loja = b.dataset.nome
        $('utc-lojas-resultado').innerHTML = ''
        $('utc-busca-loja').value = ''
        utDesenharLojaConf()
      }))
    }, 300)
  })
}

function utDesenharLojaConf() {
  $('utc-loja').innerHTML = utConf.codparc
    ? `<b>${esc(utConf.loja || '')}</b> <span class="sutil">cód. ${utConf.codparc}</span>`
    : '<span class="erro">Loja não identificada: busque abaixo.</span>'
}

function utLerItensConf() {
  document.querySelectorAll('#utc-itens [data-i]').forEach((linha) => {
    const i = utConf.itens[Number(linha.dataset.i)]
    i.descricao = linha.querySelector('[data-c=descricao]').value
    i.qtd = Number(linha.querySelector('[data-c=qtd]').value)
    i.item_id = Number(linha.querySelector('[data-c=item]').value) || null
    i.fator = Number(linha.querySelector('[data-c=fator]').value) || 1
    i.ignorar = linha.querySelector('[data-c=ignorar]').checked
  })
}

function utDesenharItensConf() {
  $('utc-itens').innerHTML = utConf.itens.map((i, k) => `
    <div data-i="${k}" class="ut-linha-item ${!i.item_id && !i.ignorar ? 'ut-pendente' : ''}">
      <input data-c="descricao" value="${esc(i.descricao)}" title="Como está no recibo">
      <div class="ut-linha-ctl">
        <label>Qtd.<input data-c="qtd" type="number" min="0" step="any" value="${i.qtd}" class="ut-num"></label>
        <label class="ut-cresce">Utensílio<div class="ut-item-sel"><select data-c="item">${utOpcoesItens(i.item_id)}</select>
          <button class="secundario pequeno" data-buscar="${k}" title="Escolher outro produto do Sankhya">Buscar no Sankhya</button></div></label>
        <label title="Quantas unidades do utensílio cada item do recibo representa (ex.: 1 par = 2)">Fator<input data-c="fator" type="number" min="0" step="any" value="${i.fator || 1}" class="ut-num pequeno"></label>
        <label class="ut-ignorar" title="Não entra no saldo (ex.: equipamento, item que não é utensílio)"><input data-c="ignorar" type="checkbox" ${i.ignorar ? 'checked' : ''}> Ignorar</label>
      </div>
      <div class="ut-busca-prod oculto" data-busca="${k}">
        <input type="search" placeholder="Código ou descrição do produto no Sankhya...">
        <div class="ut-resultados"></div>
        <button class="secundario pequeno" data-novo="${k}">Não existe no Sankhya: criar utensílio com este nome</button>
      </div>
    </div>`).join('')
  document.querySelectorAll('#utc-itens select, #utc-itens input[type=checkbox]').forEach((el) => el.addEventListener('change', () => {
    utLerItensConf()
    const box = el.closest('[data-i]')
    const i = utConf.itens[Number(box.dataset.i)]
    box.classList.toggle('ut-pendente', !i.item_id && !i.ignorar)
  }))
  document.querySelectorAll('#utc-itens [data-novo]').forEach((b) => b.addEventListener('click', () => {
    utLerItensConf()
    utFormNovoItem(Number(b.dataset.novo))
  }))
  document.querySelectorAll('#utc-itens [data-buscar]').forEach((b) => b.addEventListener('click', async (ev) => {
    ev.preventDefault()
    const k = Number(b.dataset.buscar)
    const box = document.querySelector(`#utc-itens [data-busca="${k}"]`)
    box.classList.toggle('oculto')
    if (box.classList.contains('oculto')) return
    if (!ut.produtos) await utCarregarProdutos(false)
    const inp = box.querySelector('input')
    const res = box.querySelector('.ut-resultados')
    const desenhar = () => {
      const termo = inp.value.trim().toUpperCase()
      const palavras = termo.split(/\s+/).filter(Boolean)
      const lista = ut.produtos.filter((p) => !p.ignorar && (String(p.codprod) === termo ||
        (palavras.length && palavras.every((w) => String(p.descrprod).toUpperCase().includes(w))))).slice(0, 12)
      res.innerHTML = lista.map((p) => `<button class="secundario" data-cod="${p.codprod}">${p.codprod} · ${esc(p.descrprod)}${p.item_id ? '' : ' <span class="sutil">(novo utensílio)</span>'}</button>`).join('')
        || (termo ? '<span class="sutil">Nada encontrado no Sankhya.</span>' : '')
      res.querySelectorAll('[data-cod]').forEach((bt) => bt.addEventListener('click', async () => {
        const { data, error } = await sb.rpc('cmd_ut_item_do_produto', { p_codprod: Number(bt.dataset.cod) })
        if (error) return utErro(error)
        await utRecarregarItens()
        utLerItensConf()
        utConf.itens[k].item_id = data
        utConf.itens[k].ignorar = false
        utDesenharItensConf()
      }))
    }
    inp.value = utNomeSugerido(utConf.itens[k].descricao).split(' ').slice(0, 2).join(' ')
    inp.addEventListener('input', desenhar)
    desenhar()
    inp.focus()
  }))
}

async function utRecarregarItens() {
  const [itens, prods] = await Promise.all([
    buscarTudo(() => sb.from('cmd_v_ut_itens').select('*').order('categoria_ordem').order('nome')),
    ut.produtos ? buscarTudo(() => sb.from('cmd_ut_sk_produtos').select('codprod, descrprod, codvol, codgrupoprod, usoprod, item_id, fator, ignorar').order('descrprod')) : null,
  ])
  ut.itens = itens
  if (prods) ut.produtos = prods
  utDesenharItens()
  if (ut.produtos && !$('ut-cadastro').classList.contains('oculto')) utDesenharProdutos()
}

// Sugere um nome limpo para o utensilio a partir do texto do recibo.
const utNomeSugerido = (t) => String(t || '').toUpperCase().replace(/^[-\s\d]*(UND|UNID|UN|UNIDADES?)\b\.?\s*/, '').replace(/\s+/g, ' ').replace(/[.;,\s]+$/, '').trim()

function utFormNovoItem(k) {
  const box = $('utc-novo-item')
  box.classList.remove('oculto')
  box.innerHTML = `<b>Utensílio que não existe no Sankhya</b>
    <div class="ut-campos">
      <label>Nome <input id="utn-nome" value="${esc(utNomeSugerido(utConf.itens[k].descricao))}"></label>
      <label>Categoria <select id="utn-cat">${ut.categorias.map((c) => `<option value="${c.id}">${esc(c.nome)}</option>`).join('')}</select></label>
      <label>Unidade <input id="utn-un" value="UN" class="ut-num"></label>
    </div>
    <div class="linha-botoes"><button id="utn-criar">Criar e ligar</button><button class="secundario" id="utn-cancelar">Cancelar</button></div>`
  const d = ' ' + utConf.itens[k].descricao.toUpperCase() + ' '
  const palpite = [[/FORMA|TABULEIRO/, 'Formas'], [/BANDEJ/, 'Bandejas'], [/TALHER|GARFO|FACA|COLHER/, 'Talheres'], [/PEGADOR|PINCA|PINÇA/, 'Pegadores'],
    [/ESPATULA|ESPÁTULA|PINCEL/, 'Espátulas e pincéis'], [/TELA|ASSADEIRA|GRADE/, 'Telas e assadeiras'], [/CESTO/, 'Cestos']].find(([re]) => re.test(d))
  const cat = ut.categorias.find((c) => c.nome === (palpite ? palpite[1] : 'Outros'))
  if (cat) $('utn-cat').value = cat.id
  $('utn-cancelar').addEventListener('click', () => box.classList.add('oculto'))
  $('utn-criar').addEventListener('click', async () => {
    const { data, error } = await sb.rpc('cmd_ut_item_salvar', { p: { nome: $('utn-nome').value, categoria_id: $('utn-cat').value, unidade: $('utn-un').value } })
    if (error) return utErro(error)
    ut.itens = await buscarTudo(() => sb.from('cmd_v_ut_itens').select('*').order('categoria_ordem').order('nome'))
    utConf.itens[k].item_id = data
    utConf.itens[k].ignorar = false
    box.classList.add('oculto')
    utDesenharItensConf()
    utDesenharItens()
    aviso('Utensílio criado.')
  })
}

async function utSalvarConferencia() {
  utLerItensConf()
  const r = utConf.recibo
  const payload = {
    id: r.id, tipo_documento: $('utc-tipo').value, direcao: $('utc-direcao').value, data_recibo: $('utc-data').value,
    codparc: utConf.codparc, itens: utConf.itens.filter((i) => i.descricao.trim() && i.qtd > 0),
  }
  const b = $('utc-salvar')
  b.disabled = true
  const { error } = await sb.rpc('cmd_ut_recibo_conferir', { p: payload })
  b.disabled = false
  if (error) return utErro(error)
  aviso('Recibo conferido.')
  await utRecarregarSaldos()
  if (r.status === 'CONFERIDO') utAbrirRecibo(r.id)
  else utProximoRecibo(r.id)
}

function utProximoRecibo(atual) {
  const pend = ut.recibos.filter((x) => x.status === 'LIDO')
  const prox = pend.find((x) => x.id < atual) || pend[0]
  if (prox) utAbrirRecibo(prox.id)
  else { utFecharGaveta(); aviso('Não há mais recibos a conferir.') }
}

// ---------- RECIBOS: leitura do RAR/ZIP/PDF ----------
const zona = $('ut-zona-arquivo')
;['dragenter', 'dragover'].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.add('arrastando') }))
;['dragleave', 'drop'].forEach((ev) => zona.addEventListener(ev, () => zona.classList.remove('arrastando')))
zona.addEventListener('drop', (e) => { e.preventDefault(); utLerArquivos([...e.dataTransfer.files]) })
$('ut-arquivo').addEventListener('change', (e) => { utLerArquivos([...e.target.files]); e.target.value = '' })
$('ut-parar').addEventListener('click', () => { ut.parar = true; $('ut-parar').disabled = true })

const UT_EXT_DOC = /\.(pdf|jpe?g|png|webp)$/i
const UT_EXT_PACOTE = /\.(rar|zip|7z)$/i

async function utHash(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf)
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Transforma a primeira pagina (e a segunda, se houver) em JPEG para a IA ler.
async function utImagens(nome, buf) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const jpeg = () => canvas.toDataURL('image/jpeg', 0.8)
  if (/\.pdf$/i.test(nome)) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js'
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise
    const imgs = []
    for (let p = 1; p <= Math.min(pdf.numPages, 2); p++) {
      const pagina = await pdf.getPage(p)
      const v1 = pagina.getViewport({ scale: 1 })
      const vp = pagina.getViewport({ scale: Math.min(3, 1400 / v1.width) })
      canvas.width = vp.width
      canvas.height = vp.height
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await pagina.render({ canvasContext: ctx, viewport: vp }).promise
      imgs.push(jpeg())
    }
    const paginas = pdf.numPages
    pdf.destroy()
    return { imgs, paginas }
  }
  const bmp = await createImageBitmap(new Blob([buf]))
  const esc1 = Math.min(1, 1800 / Math.max(bmp.width, bmp.height))
  canvas.width = Math.round(bmp.width * esc1)
  canvas.height = Math.round(bmp.height * esc1)
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  return { imgs: [jpeg()], paginas: 1 }
}

async function utLerArquivos(arquivos) {
  if (ut.lendo) return aviso('Já tem uma leitura em andamento.')
  ut.lendo = true
  ut.parar = false
  $('ut-parar').disabled = false
  $('ut-progresso').classList.remove('oculto')
  const texto = (t) => { $('ut-progresso-texto').textContent = t }
  const fila = []
  try {
    for (const f of arquivos) {
      if (UT_EXT_PACOTE.test(f.name)) {
        texto(`Abrindo ${f.name}...`)
        const { Archive } = await import('./vendor/libarchive/libarchive.js')
        const pacote = await Archive.open(f)
        for (const e of await pacote.getFilesArray()) {
          const nome = (e.path || '') + e.file.name
          if (UT_EXT_DOC.test(nome)) fila.push({ nome: e.file.name, obter: () => e.file.extract() })
        }
      } else if (UT_EXT_DOC.test(f.name)) fila.push({ nome: f.name, obter: async () => f })
    }
  } catch (e) {
    ut.lendo = false
    $('ut-progresso').classList.add('oculto')
    return utErro('não consegui abrir o arquivo compactado: ' + (e.message || e))
  }
  if (!fila.length) { ut.lendo = false; $('ut-progresso').classList.add('oculto'); return aviso('Nenhum PDF ou imagem encontrado.') }

  const { data: jaLidos } = await sb.from('cmd_ut_recibos').select('hash').neq('status', 'ERRO')
  const lidos = new Set((jaLidos || []).map((x) => x.hash))
  const cont = { feitos: 0, lidos: 0, pulados: 0, erros: 0 }
  const errosLista = []
  const atualizar = () => {
    $('ut-barra').style.width = `${Math.round((cont.feitos / fila.length) * 100)}%`
    texto(`${num(cont.feitos)} de ${num(fila.length)} · ${num(cont.lidos)} lidos · ${num(cont.pulados)} já lidos antes · ${num(cont.erros)} com erro`)
  }
  atualizar()
  let pos = 0
  const trabalhador = async () => {
    while (pos < fila.length && !ut.parar) {
      const item = fila[pos++]
      try {
        const arq = await item.obter()
        const buf = await arq.arrayBuffer()
        const hash = await utHash(buf)
        if (lidos.has(hash)) { cont.pulados++; continue }
        const { imgs, paginas } = await utImagens(item.nome, buf)
        const { data, error } = await sb.functions.invoke('cmd-ut-ler-recibo', { body: { arquivo: item.nome, hash, paginas, imagens: imgs } })
        let msg = data?.error
        if (error && !msg) msg = (await error.context?.json?.().catch(() => null))?.error || error.message
        if (msg) throw new Error(msg)
        lidos.add(hash)
        if (data?.ja_lido) cont.pulados++
        else cont.lidos++
      } catch (e) {
        cont.erros++
        errosLista.push(`${item.nome}: ${e.message || e}`)
        if (/limite de .* leituras/.test(String(e.message))) ut.parar = true
      } finally {
        cont.feitos++
        atualizar()
      }
    }
  }
  await Promise.all([trabalhador(), trabalhador(), trabalhador()])
  ut.lendo = false
  $('ut-parar').disabled = true
  texto(`${ut.parar ? 'Parado. ' : 'Pronto. '}${num(cont.lidos)} recibos lidos · ${num(cont.pulados)} já lidos antes · ${num(cont.erros)} com erro`
    + (errosLista.length ? ` (primeiro erro: ${errosLista[0]})` : ''))
  await utCarregarRecibos()
  utResumo()
  $('ut-status-recibos').value = 'LIDO'
  utDesenharRecibos()
}

// ---------- NOTAS DE ENVIO ----------
function utDesenharEnvios() {
  const termo = $('ut-busca-envios').value.trim().toUpperCase()
  const lista = ut.envios.filter((e) => !termo || String(e.numero) === termo || String(e.cliente).toUpperCase().includes(termo) ||
    (e.itens || []).some((i) => i.item.toUpperCase().includes(termo)))
  $('ut-tabela-envios').innerHTML = `
    <thead><tr><th>Nº</th><th>Data</th><th>Tipo</th><th>Loja</th><th>Itens</th><th>Situação</th><th></th></tr></thead>
    <tbody>${lista.map((e) => `<tr class="${e.status === 'CANCELADO' ? 'ut-cancelada' : ''}"><td><b>${e.numero}</b></td><td>${dataBR(e.data)}</td>
      <td><span class="tag ${e.tipo === 'ENVIO' ? 'REMESSA' : 'RETORNO'}">${e.tipo === 'ENVIO' ? 'Envio' : 'Devolução'}</span></td>
      <td>${esc(e.cliente)}</td><td class="ut-resumo-itens">${(e.itens || []).map((i) => `${num(i.qtd)}× ${esc(i.item)}`).join(' · ')}</td>
      <td>${e.status === 'EMITIDO' ? 'Emitida' : `<span class="erro" title="${esc(e.motivo_cancelamento || '')}">Cancelada</span>`}</td>
      <td class="linha-botoes"><button class="secundario pequeno" data-imprimir="${e.id}">Imprimir</button>
        ${e.status === 'EMITIDO' ? `<button class="secundario pequeno" data-cancelar="${e.id}">Cancelar</button>` : ''}</td></tr>`).join('')
      || '<tr><td colspan="7" class="sutil">Nenhuma nota de envio emitida ainda.</td></tr>'}</tbody>`
  document.querySelectorAll('#ut-tabela-envios [data-imprimir]').forEach((b) => b.addEventListener('click', () =>
    utImprimirEnvio(ut.envios.find((e) => e.id === Number(b.dataset.imprimir)))))
  document.querySelectorAll('#ut-tabela-envios [data-cancelar]').forEach((b) => b.addEventListener('click', async () => {
    const motivo = prompt('Motivo do cancelamento da nota:')
    if (!motivo) return
    const { error } = await sb.rpc('cmd_ut_envio_cancelar', { p_id: Number(b.dataset.cancelar), p_motivo: motivo })
    if (error) return utErro(error)
    aviso('Nota cancelada.')
    await utRecarregarEnvios()
  }))
}
$('ut-busca-envios').addEventListener('input', utDesenharEnvios)

async function utRecarregarEnvios() {
  ut.envios = await buscarTudo(() => sb.from('cmd_v_ut_envios').select('*').order('numero', { ascending: false }))
  await utRecarregarSaldos()
  utDesenharEnvios()
}

let utNota = null
$('ut-nova-nota').addEventListener('click', () => {
  utNota = { codparc: null, loja: '', itens: [{ item_id: null, qtd: 1 }] }
  const hoje = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)
  utAbrirGaveta(`
    <h2>Nova nota de envio</h2>
    <p class="sutil">Documento gerencial, sem valor fiscal nem financeiro. Ao emitir, baixa o estoque de utensílios e soma no saldo da loja.</p>
    <div class="ut-campos">
      <label>Tipo <select id="utnn-tipo"><option value="ENVIO">Envio para a loja</option><option value="DEVOLUCAO">Devolução da loja (volta ao estoque)</option></select></label>
      <label>Data <input type="date" id="utnn-data" value="${hoje}"></label>
      <label>Responsável pela entrega <input id="utnn-resp" placeholder="Motorista, representante..."></label>
    </div>
    <label>Loja <div id="utnn-loja" class="ut-loja-sel"><span class="sutil">Escolha a loja</span></div>
      <input type="search" id="utnn-busca" placeholder="Nome, código ou CNPJ..."><div id="utnn-res" class="ut-resultados"></div></label>
    <h3>Utensílios</h3><div id="utnn-itens"></div><button class="secundario" id="utnn-mais">+ Utensílio</button>
    <label>Observação <input id="utnn-obs"></label>
    <div class="linha-botoes ut-acoes"><button id="utnn-emitir">Emitir e imprimir</button></div>`)
  const est = new Map(ut.estoque.map((e) => [e.item_id, Number(e.estoque)]))
  const desenhar = () => {
    $('utnn-itens').innerHTML = `<table class="ut-itens-conf"><thead><tr><th>Utensílio</th><th class="n">Em estoque</th><th class="n">Qtd.</th><th></th></tr></thead>
      <tbody>${utNota.itens.map((i, k) => `<tr data-k="${k}"><td><select data-c="item">${utOpcoesItens(i.item_id)}</select></td>
        <td class="n">${i.item_id ? num(est.get(i.item_id) || 0) : '—'}</td>
        <td><input data-c="qtd" type="number" min="1" step="any" value="${i.qtd}" class="ut-num"></td>
        <td><button class="secundario pequeno" data-tirar="${k}">✕</button></td></tr>`).join('')}</tbody></table>`
    document.querySelectorAll('#utnn-itens tr[data-k]').forEach((tr) => {
      const i = utNota.itens[Number(tr.dataset.k)]
      tr.querySelector('[data-c=item]').addEventListener('change', (ev) => { i.item_id = Number(ev.target.value) || null; desenhar() })
      tr.querySelector('[data-c=qtd]').addEventListener('input', (ev) => { i.qtd = Number(ev.target.value) })
      tr.querySelector('[data-tirar]').addEventListener('click', () => { utNota.itens.splice(Number(tr.dataset.k), 1); desenhar() })
    })
  }
  desenhar()
  $('utnn-mais').addEventListener('click', () => { utNota.itens.push({ item_id: null, qtd: 1 }); desenhar() })
  let t
  $('utnn-busca').addEventListener('input', (ev) => {
    clearTimeout(t)
    t = setTimeout(async () => {
      const termo = ev.target.value.trim()
      if (termo.length < 2) { $('utnn-res').innerHTML = ''; return }
      const dig = termo.replace(/\D/g, '')
      let lista
      if (dig.length >= 11 && dig.length === termo.replace(/[./\-\s]/g, '').length) {
        const { data } = await sb.from('cmd_parceiros_sankhya').select('codparc, nomeparc, ativo').eq('cgc_cpf', dig)
        lista = (data || []).map((p) => ({ codparc: p.codparc, nome: p.nomeparc, ativo: p.ativo }))
      } else lista = (await sb.rpc('cmd_buscar_parceiro', { p_termo: termo })).data || []
      $('utnn-res').innerHTML = lista.map((p) => `<button class="secundario" data-codparc="${p.codparc}" data-nome="${esc(p.nome)}">${esc(p.nome)} <span class="sutil">${p.codparc}</span></button>`).join('') || '<span class="sutil">Nada encontrado.</span>'
      document.querySelectorAll('#utnn-res [data-codparc]').forEach((b) => b.addEventListener('click', () => {
        utNota.codparc = Number(b.dataset.codparc)
        utNota.loja = b.dataset.nome
        $('utnn-loja').innerHTML = `<b>${esc(utNota.loja)}</b> <span class="sutil">cód. ${utNota.codparc}</span>`
        $('utnn-res').innerHTML = ''
        $('utnn-busca').value = ''
      }))
    }, 300)
  })
  $('utnn-emitir').addEventListener('click', async () => {
    if (!utNota.codparc) return aviso('Escolha a loja.')
    const itens = utNota.itens.filter((i) => i.item_id && i.qtd > 0)
    if (!itens.length) return aviso('Inclua pelo menos um utensílio.')
    const tipo = $('utnn-tipo').value
    if (tipo === 'ENVIO') {
      const falta = itens.filter((i) => (est.get(i.item_id) || 0) < i.qtd)
      if (falta.length && !confirm(`O estoque do sistema não cobre: ${falta.map((i) => utNomeItem(i.item_id)).join(', ')}. Emitir mesmo assim?`)) return
    }
    const b = $('utnn-emitir')
    b.disabled = true
    const { data, error } = await sb.rpc('cmd_ut_envio_emitir', { p: {
      tipo, codparc: utNota.codparc, data: $('utnn-data').value, responsavel: $('utnn-resp').value, observacao: $('utnn-obs').value, itens,
    } })
    b.disabled = false
    if (error) return utErro(error)
    aviso(`Nota nº ${data} emitida.`)
    utFecharGaveta()
    await utRecarregarEnvios()
    utImprimirEnvio(ut.envios.find((e) => e.numero === data))
  })
})

const UT_MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const utCnpj = (c) => { const d = String(c || '').replace(/\D/g, ''); return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : (c || '') }

function utImprimirEnvio(e) {
  if (!e) return
  const [a, m, d] = String(e.data).split('-')
  const envio = e.tipo === 'ENVIO'
  const texto = envio
    ? `Recebi de <b>PANNEMIX MASSAS CONGELADAS LTDA</b>, CNPJ 03.507.732/0001-60, os utensílios listados abaixo, que ficam sob a minha guarda para uso no preparo dos produtos Pannemix.`
    : `A <b>PANNEMIX MASSAS CONGELADAS LTDA</b>, CNPJ 03.507.732/0001-60, recebeu de <b>${esc(e.cliente)}</b> a devolução dos utensílios listados abaixo.`
  $('ut-impressao').innerHTML = `
    <div class="ut-folha">
      <div class="ut-cab"><div><div class="ut-marca">Pannemix</div><div>PANNEMIX MASSAS CONGELADAS LTDA</div><div>Rua 307, nº 353, Conj. São Cristóvão · Fortaleza-CE · (85) 3269-5760</div></div>
        <div class="ut-num-nota">Nº ${String(e.numero).padStart(6, '0')}</div></div>
      <h1>${envio ? 'NOTA DE ENVIO DE UTENSÍLIOS' : 'NOTA DE DEVOLUÇÃO DE UTENSÍLIOS'}</h1>
      <p class="ut-aviso-fiscal">Documento gerencial de controle interno · sem valor fiscal e sem valor financeiro</p>
      <p>${texto}</p>
      <table><thead><tr><th>Qtd.</th><th>Un.</th><th>Utensílio</th><th>Observação</th></tr></thead>
        <tbody>${(e.itens || []).map((i) => `<tr><td>${num(i.qtd)}</td><td>${esc(i.unidade || 'UN')}</td><td>${esc(i.item)}</td><td>${esc(i.observacao || '')}</td></tr>`).join('')}</tbody></table>
      ${e.observacao ? `<p><b>Observação:</b> ${esc(e.observacao)}</p>` : ''}
      ${e.status === 'CANCELADO' ? `<p class="ut-cancelada-imp">NOTA CANCELADA: ${esc(e.motivo_cancelamento || '')}</p>` : ''}
      <p class="ut-local">Fortaleza, ${Number(d)} de ${UT_MESES[Number(m) - 1]} de ${a}.</p>
      <div class="ut-assinaturas">
        <div><div class="ut-linha"></div><b>${esc(e.cliente)}</b><br>${e.cnpj ? 'CNPJ ' + utCnpj(e.cnpj) : 'Cód. ' + (e.codparc ?? '')}<br>Nome legível: ____________________</div>
        <div><div class="ut-linha"></div><b>PANNEMIX</b><br>${e.responsavel ? 'Entregue por: ' + esc(e.responsavel) : 'Responsável pela entrega'}<br>Emitido por ${esc(e.criado_por || '')}</div>
      </div>
    </div>`
  window.print()
}

// ---------- ESTOQUE ----------
function utDesenharEstoque() {
  const termo = $('ut-busca-estoque').value.trim().toUpperCase()
  $('ut-estoque-explica').textContent = `Estoque = compras do Sankhya dos produtos vinculados${ut.desde ? ' desde ' + dataBR(ut.desde) : ''} + ajustes e contagens − notas de envio + notas de devolução. Os recibos antigos não mexem no estoque: são o histórico do que já está nas lojas.`
  const lista = ut.estoque.filter((e) => !termo || e.item.toUpperCase().includes(termo))
  $('ut-tabela-estoque').innerHTML = `
    <thead><tr><th>Utensílio</th><th>Categoria</th><th class="n">Compras</th><th class="n">Ajustes</th><th class="n">Enviados</th><th class="n">Devolvidos</th><th class="n">Em estoque</th><th class="n">Nas lojas</th></tr></thead>
    <tbody>${lista.map((e) => `<tr class="${e.estoque < 0 ? 'negativo' : ''}"><td>${esc(e.item)}</td><td>${esc(e.categoria || '—')}</td>
      <td class="n">${num(e.compras)}</td><td class="n">${num(e.ajustes)}</td><td class="n">${num(e.enviado)}</td><td class="n">${num(e.devolvido)}</td>
      <td class="n"><b>${num(e.estoque)}</b></td><td class="n">${num(e.nas_lojas)}</td></tr>`).join('')
      || '<tr><td colspan="8" class="sutil">Marque os utensílios na aba Utensílios.</td></tr>'}</tbody>`
}
$('ut-busca-estoque').addEventListener('input', utDesenharEstoque)

$('ut-novo-ajuste').addEventListener('click', () => {
  utAbrirGaveta(`
    <h2>Ajuste de estoque</h2>
    <p class="sutil">Use "Contagem" para informar quanto existe de fato; o sistema calcula a diferença.</p>
    <div class="ut-campos">
      <label>Utensílio <select id="uta-item">${utOpcoesItens(null)}</select></label>
      <label>Tipo <select id="uta-tipo"><option value="contagem">Contagem (quanto tem)</option><option value="entrada">Entrada (+)</option><option value="saida">Saída (−)</option></select></label>
      <label>Quantidade <input id="uta-qtd" type="number" min="0" step="any" class="ut-num"></label>
      <label>Data <input id="uta-data" type="date" value="${new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)}"></label>
    </div>
    <p id="uta-atual" class="sutil"></p>
    <label>Motivo <input id="uta-motivo" placeholder="Contagem inicial, perda, compra sem nota..."></label>
    <div class="linha-botoes ut-acoes"><button id="uta-salvar">Salvar ajuste</button></div>`)
  const atual = () => Number(ut.estoque.find((e) => e.item_id === Number($('uta-item').value))?.estoque || 0)
  $('uta-item').addEventListener('change', () => { $('uta-atual').textContent = $('uta-item').value ? `Estoque atual no sistema: ${num(atual())}` : '' })
  $('uta-salvar').addEventListener('click', async () => {
    const item = Number($('uta-item').value)
    const q = Number($('uta-qtd').value)
    if (!item || !($('uta-qtd').value !== '')) return aviso('Escolha o utensílio e a quantidade.')
    const tipo = $('uta-tipo').value
    const qtd = tipo === 'contagem' ? q - atual() : tipo === 'entrada' ? q : -q
    if (!qtd) return aviso('A contagem bate com o estoque do sistema: nada a ajustar.')
    const motivo = $('uta-motivo').value || (tipo === 'contagem' ? `Contagem: ${num(q)}` : '')
    const { error } = await sb.rpc('cmd_ut_ajuste', { p: { item_id: item, qtd, data: $('uta-data').value, motivo } })
    if (error) return utErro(error)
    aviso(`Ajuste de ${qtd > 0 ? '+' : ''}${num(qtd)} salvo.`)
    utFecharGaveta()
    await utRecarregarSaldos()
  })
})

// ---------- CADASTRO E VINCULO ----------
function utDesenharItens() {
  const termo = $('ut-busca-itens').value.trim().toUpperCase()
  const lista = ut.itens.filter((i) => !termo || i.nome.includes(termo) || String(i.categoria).toUpperCase().includes(termo) || String(i.codprod) === termo)
  $('ut-tabela-itens').innerHTML = `
    <thead><tr><th>Cód. Sankhya</th><th>Utensílio</th><th>Categoria</th><th>Un.</th></tr></thead>
    <tbody>${lista.map((i) => `<tr data-item="${i.id}" class="clicavel ${i.ativo ? '' : 'ut-cancelada'}">
      <td>${i.codprod || (i.produtos_sankhya || []).map((p) => p.codprod).join(', ') || '<span class="ut-chip" title="Não existe no Sankhya">sem código</span>'}</td>
      <td><b>${esc(i.nome)}</b></td><td>${esc(i.categoria || '—')}</td><td>${esc(i.unidade)}</td></tr>`).join('')
      || '<tr><td colspan="4" class="sutil">Nenhum utensílio. Marque os produtos do Sankhya ao lado.</td></tr>'}</tbody>`
  document.querySelectorAll('#ut-tabela-itens tr[data-item]').forEach((tr) => tr.addEventListener('click', () => utEditarItem(Number(tr.dataset.item))))
}
$('ut-busca-itens').addEventListener('input', utDesenharItens)
$('ut-novo-item').addEventListener('click', () => utEditarItem(null))

function utEditarItem(id) {
  const i = id ? utItem(id) : { nome: '', categoria_id: ut.categorias[0]?.id, unidade: 'UN', ativo: true, observacao: '' }
  utAbrirGaveta(`
    <h2>${id ? 'Editar utensílio' : 'Novo utensílio'}</h2>
    <div class="ut-campos">
      <label>Nome <input id="uti-nome" value="${esc(i.nome)}"></label>
      <label>Categoria <select id="uti-cat">${ut.categorias.map((c) => `<option value="${c.id}" ${c.id === i.categoria_id ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}</select></label>
      <label>Unidade <input id="uti-un" value="${esc(i.unidade)}" class="ut-num"></label>
    </div>
    <label>Observação <input id="uti-obs" value="${esc(i.observacao || '')}"></label>
    <label class="check"><input type="checkbox" id="uti-ativo" ${i.ativo ? 'checked' : ''}> Ativo</label>
    ${id ? `<p class="sutil">${(i.produtos_sankhya || []).length ? 'Produto do Sankhya: ' + (i.produtos_sankhya || []).map((p) => `${p.codprod} · ${esc(p.descrprod)}`).join('<br>') : 'Não existe no Sankhya.'}</p>` : '<p class="sutil">Use só para utensílios que não existem no Sankhya. Os que existem, marque na lista de produtos do Sankhya.</p>'}
    <div class="linha-botoes ut-acoes"><button id="uti-salvar">Salvar</button></div>`)
  $('uti-salvar').addEventListener('click', async () => {
    const { error } = await sb.rpc('cmd_ut_item_salvar', { p: { id, nome: $('uti-nome').value, categoria_id: $('uti-cat').value, unidade: $('uti-un').value, observacao: $('uti-obs').value, ativo: $('uti-ativo').checked } })
    if (error) return utErro(error)
    aviso('Utensílio salvo.')
    utFecharGaveta()
    ut.itens = await buscarTudo(() => sb.from('cmd_v_ut_itens').select('*').order('categoria_ordem').order('nome'))
    utDesenharItens()
    if (ut.produtos) utDesenharProdutos()
  })
}

async function utCarregarProdutos(desenhar = true) {
  if (desenhar) $('ut-tabela-produtos').innerHTML = '<tbody><tr><td class="sutil">Carregando produtos do Sankhya...</td></tr></tbody>'
  try {
    ut.produtos = await buscarTudo(() => sb.from('cmd_ut_sk_produtos').select('codprod, descrprod, codvol, codgrupoprod, usoprod, item_id, fator, ignorar').order('descrprod'))
    if (desenhar) utDesenharProdutos()
  } catch (e) { utErro(e) }
}

function utDesenharProdutos() {
  const termo = $('ut-busca-produtos').value.trim().toUpperCase()
  const filtro = $('ut-filtro-produtos').value
  const palavras = termo.split(/\s+/).filter(Boolean)
  const lista = ut.produtos.filter((p) => {
    if (termo && String(p.codprod) !== termo && !palavras.every((w) => String(p.descrprod).toUpperCase().includes(w))) return false
    if (filtro === 'marcados') return !!p.item_id
    if (filtro === 'sugestao') return !p.item_id && UT_PALAVRAS.test(' ' + String(p.descrprod).toUpperCase() + ' ')
    return true
  })
  $('ut-qtd-produtos').textContent = `${num(ut.produtos.filter((p) => p.item_id).length)} marcados como utensílio`
  $('ut-tabela-produtos').innerHTML = `
    <thead><tr><th>Cód.</th><th>Descrição no Sankhya</th><th>Un.</th><th class="centro">É utensílio</th></tr></thead>
    <tbody>${lista.slice(0, 300).map((p) => `<tr data-cod="${p.codprod}"><td>${p.codprod}</td><td>${esc(p.descrprod)}</td><td>${esc(p.codvol || '')}</td>
      <td class="centro"><input type="checkbox" ${p.item_id ? 'checked' : ''}></td></tr>`).join('')
      || '<tr><td colspan="4" class="sutil">Nenhum produto nesse filtro.</td></tr>'}
    ${lista.length > 300 ? `<tr><td colspan="4" class="sutil">Mostrando 300 de ${num(lista.length)}. Refine a busca.</td></tr>` : ''}</tbody>`
  document.querySelectorAll('#ut-tabela-produtos tr[data-cod] input').forEach((cb) => cb.addEventListener('change', async () => {
    const tr = cb.closest('tr')
    const cod = Number(tr.dataset.cod)
    const { error } = cb.checked
      ? await sb.rpc('cmd_ut_item_do_produto', { p_codprod: cod })
      : await sb.rpc('cmd_ut_produto_desmarcar', { p_codprod: cod })
    if (error) { cb.checked = !cb.checked; return utErro(error) }
    tr.classList.add('ut-salvo')
    setTimeout(() => tr.classList.remove('ut-salvo'), 900)
    await utRecarregarItens()
  }))
}
;['ut-busca-produtos', 'ut-filtro-produtos'].forEach((id) => $(id).addEventListener('input', utDesenharProdutos))
