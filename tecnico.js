// App dos técnicos de conserto (celular): cada técnico vê só a própria escala (dia, semana e mês),
// abre a rota do dia no Google Maps e registra a visita como concluída ou não realizada.
// Entrada: usuário + PIN (função cmd-tecnico-login). Dados: funções cmd_tec_* (só do técnico logado).
const sb = window.supabase.createClient(window.CMD_CONFIG.supabaseUrl, window.CMD_CONFIG.supabaseKey, {
  auth: { storageKey: 'pnx-tecnico-sessao', persistSession: true, autoRefreshToken: true },
})
const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const TIPOS = { CONSERTO: 'Conserto', PREVENTIVA: 'Preventiva', INSTALACAO: 'Instalação', RETIRADA: 'Retirada', OUTRO: 'Outro' }
const PRIO = { URGENTE: 'Urgente', ALTA: 'Prioridade alta', NORMAL: '', BAIXA: 'Prioridade baixa' }

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const data = (s) => { const [a, m, d] = s.split('-').map(Number); return new Date(a, m - 1, d) }
const somar = (s, n) => { const d = data(s); d.setDate(d.getDate() + n); return iso(d) }
const hoje = () => iso(new Date())
const dow = (s) => { const w = data(s).getDay(); return w === 0 ? 7 : w }
const segunda = (s) => somar(s, 1 - dow(s))
const km = (m) => (m == null ? '' : `${(m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`)
const tempo = (s) => { if (s == null) return ''; const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h${String(m).padStart(2, '0')}` : `${m} min` }
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1)
const diaLongo = (s) => cap(data(s).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' }))

const st = { eu: null, modo: 'dia', ref: hoje(), visitas: [], rotas: [], pecas: [], carregando: false }

function aviso(msg, ms = 4000) {
  const el = $('t-aviso'); el.textContent = msg; el.classList.remove('oculto')
  clearTimeout(aviso.t); aviso.t = setTimeout(() => el.classList.add('oculto'), ms)
}
const erroMsg = (e) => String(e?.message || e || '').replace(/^.*?ERROR:\s*/, '')

// ---------- entrada ----------
async function iniciar() {
  try { const u = localStorage.getItem('pnx-tecnico-usuario'); if (u) $('t-usuario').value = u } catch { /* sem armazenamento */ }
  const { data: s } = await sb.auth.getSession()
  if (s.session && s.session.user?.app_metadata?.sistema === 'comodatos_tecnico') return entrar()
  if (s.session) await sb.auth.signOut()
  $('t-login').classList.remove('oculto')
}
$('t-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const bt = e.target.querySelector('button'); bt.disabled = true; bt.textContent = 'Entrando…'; $('t-erro').textContent = ''
  try {
    const { data: d, error } = await sb.functions.invoke('cmd-tecnico-login', { body: { login: $('t-usuario').value.trim(), pin: $('t-pin').value.trim() } })
    let msg = d?.error
    if (error && !msg) msg = (await error.context?.json?.().catch(() => null))?.error
    if (error || !d?.access_token) throw new Error(msg || 'Não foi possível entrar.')
    const { error: e2 } = await sb.auth.setSession({ access_token: d.access_token, refresh_token: d.refresh_token })
    if (e2) throw e2
    try { localStorage.setItem('pnx-tecnico-usuario', $('t-usuario').value.trim().toUpperCase()) } catch { /* sem armazenamento */ }
    $('t-pin').value = ''
    entrar()
  } catch (err) { $('t-erro').textContent = erroMsg(err) } finally { bt.disabled = false; bt.textContent = 'Entrar' }
})
$('t-sair').addEventListener('click', async () => { await PnxNotif.sair(); await sb.auth.signOut(); location.reload() })

async function entrar() {
  const { data: eu, error } = await sb.rpc('cmd_tec_eu')
  if (error || !eu?.length) { await sb.auth.signOut(); $('t-login').classList.remove('oculto'); $('t-erro').textContent = 'Acesso não liberado. Fale com o escritório.'; return }
  st.eu = eu[0]
  document.documentElement.style.setProperty('--cor', st.eu.cor || '#c9652a')
  $('t-nome').textContent = st.eu.nome
  $('t-login').classList.add('oculto'); $('t-app').classList.remove('oculto')
  carregar()
  PnxNotif.iniciar({ sb, app: 'tecnico', alvo: $('pn-alvo'), convite: $('t-convite'), abrir: abrirPorAviso, categorias: {
    ESCALA: ['Minha escala', 'Visita nova, remarcada ou cancelada'],
    PECA: ['Peças em conserto', 'Peça pronta, atrasada ou com nova previsão'],
    RESUMO: ['Resumo do dia', 'De manhã as visitas de hoje, no fim da tarde as de amanhã'],
  } }).catch((e) => console.warn('notificacoes', e))
}

// abre o dia ou a peça ao tocar numa notificação
async function abrirPorAviso(p) {
  if (p.get('peca')) { st.modo = 'pecas'; return carregar() }
  if (/^\d{4}-\d\d-\d\d$/.test(p.get('dia') || '')) { st.modo = 'dia'; st.ref = p.get('dia'); await carregar(); document.querySelector(`[data-v="${Number(p.get('visita')) || 0}"]`)?.scrollIntoView({ block: 'center' }) }
}

// ---------- dados ----------
function periodo() {
  if (st.modo === 'dia' || st.modo === 'pecas') return { ini: st.ref, fim: st.ref }
  if (st.modo === 'semana') { const ini = segunda(st.ref); return { ini, fim: somar(ini, 6) } }
  const d = data(st.ref)
  return { ini: iso(new Date(d.getFullYear(), d.getMonth(), 1)), fim: iso(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
}
async function carregar() {
  if (st.carregando) { st.deNovo = true; return }
  st.carregando = true
  $('t-atualizar').disabled = true
  const { ini, fim } = periodo()
  // mês: inclui as semanas das pontas do calendário
  const i2 = st.modo === 'mes' ? segunda(ini) : ini
  const f2 = st.modo === 'mes' ? somar(segunda(fim), 6) : fim
  try {
    const { data: d, error } = await sb.rpc('cmd_tec_minhas_visitas', { p_ini: i2, p_fim: f2 })
    if (error) throw error
    st.visitas = d?.visitas || []; st.rotas = d?.rotas || []; st.pecas = d?.pecas || []
    $('t-qtd-pecas').textContent = st.pecas.length || ''
    desenhar()
  } catch (e) {
    if (/JWT|sess|token/i.test(erroMsg(e))) { await sb.auth.signOut(); location.reload(); return }
    $('t-conteudo').innerHTML = `<p class="t-vazio">Não foi possível carregar: ${esc(erroMsg(e))}</p>`
  } finally { st.carregando = false; $('t-atualizar').disabled = false }
  if (st.deNovo) { st.deNovo = false; return carregar() }
}
// só mostra km se a rota guardada for das visitas que estão no dia
const rotaValida = (s) => { const r = st.rotas.find((x) => x.data === s), l = doDia(s).filter((v) => v.lat != null); return r && l.length === (r.ordem || []).length && l.every((v) => r.ordem.map(Number).includes(v.id)) ? r : null }
const doDia = (s) => st.visitas.filter((v) => v.data === s).sort((a, b) => (a.ordem ?? 99) - (b.ordem ?? 99) || a.id - b.id)

// ---------- telas ----------
function desenhar() {
  document.querySelectorAll('#t-modos button').forEach((b) => b.classList.toggle('ativo', b.dataset.modo === st.modo))
  const { ini, fim } = periodo()
  const txt = st.modo === 'dia' ? (st.ref === hoje() ? 'Hoje · ' : '') + diaLongo(st.ref)
    : st.modo === 'semana' ? `${data(ini).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} a ${data(fim).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`
      : cap(data(ini).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }))
  $('t-periodo').textContent = txt
  document.querySelector('.t-periodo').classList.toggle('oculto', st.modo === 'pecas')
  if (st.modo === 'pecas') return telaPecas()
  if (st.modo === 'dia') return telaDia()
  if (st.modo === 'semana') return telaSemana(ini)
  return telaMes(ini)
}

function linkRota(l) {
  const p = (x) => `${Number(x.lat)},${Number(x.lng)}`
  const pts = l.filter((v) => v.lat != null)
  if (!pts.length) return ''
  const base = st.eu.base_lat != null ? { lat: st.eu.base_lat, lng: st.eu.base_lng } : null
  const origem = base || pts[0]
  const destino = base || pts[pts.length - 1]
  const meio = base ? pts : pts.slice(1, -1)
  return `https://www.google.com/maps/dir/?api=1&origin=${p(origem)}&destination=${p(destino)}${meio.length ? '&waypoints=' + meio.map(p).join('|') : ''}&travelmode=driving`
}

function telaDia() {
  const l = doDia(st.ref)
  const box = $('t-conteudo')
  if (!l.length) { box.innerHTML = '<p class="t-vazio">Nenhuma visita neste dia.</p>'; return }
  const rota = rotaValida(st.ref)
  const feitas = l.filter((v) => v.status === 'CONCLUIDA' && !v.parcial).length
  const url = linkRota(l.filter((v) => v.status === 'AGENDADA').length ? l.filter((v) => v.status === 'AGENDADA') : l)
  box.innerHTML = `
    <div class="t-resumo"><span class="t-pill">${l.length} visita(s)</span>${feitas ? `<span class="t-pill">${feitas} concluída(s)</span>` : ''}
      ${rota?.distancia_m ? `<span class="t-pill">${km(rota.distancia_m)} · ${tempo(rota.duracao_s)} dirigindo</span>` : ''}</div>
    ${url ? `<a class="t-bt-rota" href="${url}" target="_blank" rel="noopener">Abrir rota do dia no Google Maps</a>` : ''}
    ${l.map((v, k) => cartao(v, k + 1)).join('')}`
  box.querySelectorAll('[data-concluir]').forEach((b) => b.addEventListener('click', () => folha(Number(b.dataset.concluir), 'CONCLUIDA')))
  box.querySelectorAll('[data-fotos]').forEach((el) => mostrarFotos(el, st.visitas.find((v) => v.id === Number(el.dataset.fotos)).fotos))
  box.querySelectorAll('[data-parcial]').forEach((b) => b.addEventListener('click', () => folha(Number(b.dataset.parcial), 'PARCIAL')))
  box.querySelectorAll('[data-nao]').forEach((b) => b.addEventListener('click', () => folha(Number(b.dataset.nao), 'NAO_REALIZADA')))
}
function cartao(v, n) {
  const fechada = v.status !== 'AGENDADA'
  const podeEncerrar = v.status === 'AGENDADA' && v.data <= hoje()
  const eq = (v.equipamentos || []).map((e) => esc((e.descricao || e.produto || 'Equipamento') + (e.codbem ? ` · plaqueta ${e.codbem}` : e.externo ? ' · da loja, não é da Pannemix' : ''))).join('<br>')
  const nav = v.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${Number(v.lat)},${Number(v.lng)}&travelmode=driving`
    : v.endereco ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.endereco)}` : ''
  const pi = v.status === 'AGENDADA' ? v.peca_instalar : null, pl = v.peca_levada
  return `<article class="t-parada ${v.status === 'CONCLUIDA' ? 'concluida' : ''} ${v.parcial ? 'parcial' : ''}" data-v="${v.id}">
    <div class="t-parada-cab"><div class="t-num">${v.status === 'CONCLUIDA' ? '✓' : n}</div>
      <div><div class="t-cli">${esc(v.cliente)}</div>${v.endereco ? `<div class="t-end">${esc(v.endereco)}</div>` : ''}</div></div>
    <div class="t-tags"><span class="t-tag">${esc(TIPOS[v.tipo] || v.tipo)}</span>
      ${PRIO[v.prioridade] ? `<span class="t-tag ${String(v.prioridade).toLowerCase()}">${PRIO[v.prioridade]}</span>` : ''}
      ${v.status === 'CONCLUIDA' ? `<span class="t-tag ${v.parcial ? 'meio' : 'ok'}">${v.parcial ? 'Resolvida parcialmente' : 'Concluída'}</span>` : ''}</div>
    ${pi ? `<div class="t-peca-aviso"><b>Levar para instalar: ${esc(pi.peca)}</b><span>${pi.situacao === 'NO_TERCEIRO' ? `Ainda está na ${esc(pi.empresa)}` : `Voltou da ${esc(pi.empresa)}`}</span></div>` : ''}
    ${pl ? `<div class="t-peca-aviso"><b>Peça em conserto: ${esc(pl.peca)}</b><span>${esc(pl.empresa)} · ${{ NO_TERCEIRO: pl.previsao ? 'previsão ' + dm(pl.previsao) : 'sem previsão', VOLTOU: 'pronta para instalar', INSTALADA: 'instalada', ENCERRADA: 'encerrada' }[pl.situacao]}</span></div>` : ''}
    ${eq ? `<div class="t-bloco"><b>Equipamentos</b><p>${eq}</p></div>` : ''}
    ${v.defeito ? `<div class="t-bloco"><b>Defeito / o que fazer</b><p>${esc(v.defeito)}</p></div>` : ''}
    ${v.solucao ? `<div class="t-bloco"><b>O que foi feito</b><p>${esc(v.solucao)}</p></div>` : ''}
    ${(v.fotos || []).length ? `<div class="t-bloco"><b>Fotos do conserto</b><div class="t-fotos" data-fotos="${v.id}">${v.fotos.map(() => '<span class="t-foto"></span>').join('')}</div></div>` : ''}
    ${!fechada || nav ? `<div class="t-acoes">
      ${nav ? `<a class="largo" href="${nav}" target="_blank" rel="noopener">Ir até o cliente (Google Maps)</a>` : ''}
      ${podeEncerrar ? `<button class="largo" data-concluir="${v.id}">Concluir</button><button class="sec" data-parcial="${v.id}">Resolver parcialmente</button><button class="sec" data-nao="${v.id}">Não realizada</button>` : ''}
    </div>` : ''}
  </article>`
}

// ---------- peças em conserto ----------
const dm = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '')
function telaPecas() {
  const h = hoje()
  $('t-conteudo').innerHTML = `<h2 class="t-tit">Peças em conserto</h2>` + (st.pecas.map((p) => { const fora = p.situacao === 'NO_TERCEIRO'; const tarde = fora && p.previsao && p.previsao < h; return `<article class="t-parada" data-p="${p.id}">
    <div class="t-cli">${esc(p.peca)}</div><div class="t-end">${esc(p.cliente)}</div>
    <div class="t-tags"><span class="t-tag ${fora ? (tarde ? 'alta' : 'meio') : 'ok'}">${fora ? (tarde ? 'Atrasada' : 'Em conserto') : p.retorno_data ? 'Instalar em ' + dm(p.retorno_data) : 'Pronta, falta marcar o dia'}</span></div>
    <div class="t-bloco"><p>${esc(p.empresa)}\nLevada em ${dm(iso(new Date(p.levada_em)))} · ${p.previsao ? 'previsão ' + dm(p.previsao) : 'sem previsão'}</p></div>
    <div class="t-acoes">${fora ? `<button data-voltou="${p.id}">Peguei a peça</button><button class="sec" data-prev="${p.id}">Mudar previsão</button>` : `<button class="largo ${p.retorno_data ? 'sec' : ''}" data-voltou="${p.id}">${p.retorno_data ? 'Mudar o dia' : 'Marcar o dia de instalar'}</button>`}</div>
  </article>` }).join('') || '<p class="t-vazio">Nenhuma peça em conserto.</p>')
  document.querySelectorAll('[data-voltou]').forEach((b) => b.addEventListener('click', () => folhaPeca(st.pecas.find((p) => p.id === Number(b.dataset.voltou)), true)))
  document.querySelectorAll('[data-prev]').forEach((b) => b.addEventListener('click', () => folhaPeca(st.pecas.find((p) => p.id === Number(b.dataset.prev)), false)))
}
function folhaPeca(p, voltou) {
  let dia = null
  $('t-folha-caixa').innerHTML = `<h2>${voltou ? 'Quando vai instalar?' : 'Nova previsão'}</h2><div class="t-end">${esc(p.peca)} · ${esc(p.cliente)}</div>
    ${voltou ? `<div class="t-dias">${[[hoje(), 'Hoje'], [somar(hoje(), 1), 'Amanhã'], ['', 'Ainda não sei']].map(([d, n]) => `<button type="button" class="sec" data-d="${d}" aria-pressed="false">${n}</button>`).join('')}</div>` : ''}
    <label>${voltou ? 'Ou outro dia' : 'Dia'} <input type="date" id="t-dia" min="${hoje()}"></label>
    <p class="t-erro" id="t-folha-erro" role="alert"></p>
    <div class="t-acoes"><button class="sec" id="t-cancelar">Voltar</button><button id="t-confirmar">Salvar</button></div>`
  $('t-folha').classList.remove('oculto')
  const fechar = () => { $('t-folha').classList.add('oculto'); fecharFolha = () => {} }
  fecharFolha = fechar; $('t-cancelar').onclick = fechar
  const bs = [...document.querySelectorAll('.t-dias button')]
  bs.forEach((b) => b.addEventListener('click', () => { dia = b.dataset.d; $('t-dia').value = ''; bs.forEach((x) => x.setAttribute('aria-pressed', x === b)) }))
  $('t-dia').addEventListener('change', () => { dia = $('t-dia').value || null; bs.forEach((x) => x.setAttribute('aria-pressed', 'false')) })
  $('t-confirmar').onclick = async () => {
    if (dia == null || (!voltou && !dia)) { $('t-folha-erro').textContent = 'Escolha o dia.'; return }
    const bt = $('t-confirmar'); bt.disabled = true
    const { error } = voltou ? await sb.rpc('cmd_peca_voltou', { p_id: p.id, p_data: dia || null }) : await sb.rpc('cmd_peca_previsao', { p_id: p.id, p_previsao: dia })
    bt.disabled = false
    if (error) { $('t-folha-erro').textContent = erroMsg(error); return }
    fechar(); aviso(voltou ? (dia ? `Instalação marcada para ${dm(dia)}.` : 'Peça marcada como pronta.') : 'Previsão atualizada.'); carregar()
  }
}

function telaSemana(ini) {
  const dias = Array.from({ length: 7 }, (_, k) => somar(ini, k)).filter((d) => dow(d) <= 6 || doDia(d).length)
  $('t-conteudo').innerHTML = dias.map((d) => {
    const l = doDia(d)
    const r = rotaValida(d)
    return `<div class="t-dia ${d === hoje() ? 'hoje' : ''}" data-dia="${d}">
      <div class="t-dia-cab">${diaLongo(d)}<span>${l.length ? `${l.length} visita(s)${r?.distancia_m ? ' · ' + km(r.distancia_m) : ''}` : 'livre'}</span></div>
      ${l.length ? `<ol>${l.map((v) => `<li class="${v.status === 'CONCLUIDA' ? 'concluida' : ''}">${esc(v.cliente)}</li>`).join('')}</ol>` : ''}
    </div>`
  }).join('')
  document.querySelectorAll('[data-dia]').forEach((el) => el.addEventListener('click', () => { st.modo = 'dia'; st.ref = el.dataset.dia; desenhar() }))
}

function telaMes(ini) {
  const mes = data(ini).getMonth()
  const ini2 = segunda(ini)
  const fimMes = iso(new Date(data(ini).getFullYear(), mes + 1, 0))
  const ultimo = somar(segunda(fimMes), 6)
  const cels = []
  for (let d = ini2; d <= ultimo; d = somar(d, 1)) cels.push(d)
  $('t-conteudo').innerHTML = `<div class="t-mes">${['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((x) => `<div class="cab">${x}</div>`).join('')}
    ${cels.map((d) => {
      const l = doDia(d); const ab = l.filter((v) => v.status === 'AGENDADA').length
      return `<button data-dia="${d}" class="${data(d).getMonth() !== mes ? 'fora' : ''} ${d === hoje() ? 'hoje' : ''}">${data(d).getDate()}
        ${l.length ? `<i class="${ab ? '' : 'ok'}">${l.length}</i>` : ''}</button>`
    }).join('')}</div>
    <p class="t-vazio" style="padding:16px 0">Toque num dia para ver as visitas.</p>`
  document.querySelectorAll('[data-dia]').forEach((el) => el.addEventListener('click', () => { st.modo = 'dia'; st.ref = el.dataset.dia; carregar() }))
}

// ---------- fotos ----------
async function mostrarFotos(el, fotos) {
  const { data: l } = await sb.storage.from('visitas-fotos').createSignedUrls(fotos, 3600)
  if (!el.isConnected) return
  el.innerHTML = (l || []).filter((x) => x.signedUrl).map((x) => `<a class="t-foto" href="${esc(x.signedUrl)}" target="_blank" rel="noopener"><img src="${esc(x.signedUrl)}" alt="Foto do conserto" loading="lazy"></a>`).join('') || '<p>Não foi possível abrir as fotos agora.</p>'
}
// reduz para até 1600 px em JPEG: envia rápido mesmo com sinal fraco
async function reduzirFoto(arq) {
  const url = URL.createObjectURL(arq)
  try {
    const img = await new Promise((ok, erro) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => erro(new Error('formato')); i.src = url })
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight))
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k)
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
    const b = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.82))
    if (!b) throw new Error('formato')
    return b
  } catch {
    // o navegador não abriu a imagem: envia o original se for uma foto aceita
    if (/^image\/(jpeg|png|webp|heic|heif)$/.test(arq.type) && arq.size <= 10485760) return arq
    throw new Error('Não consegui abrir esta foto. Tire outra pelo botão “Tirar foto”.')
  } finally { URL.revokeObjectURL(url) }
}

// ---------- concluir / não realizada ----------
const MAX_FOTOS = 6
const rascunho = {
  ler: (id) => { try { return localStorage.getItem('pnx-tec-texto-' + id) || '' } catch { return '' } },
  gravar: (id, t) => { try { if (t) localStorage.setItem('pnx-tec-texto-' + id, t); else localStorage.removeItem('pnx-tec-texto-' + id) } catch { /* sem armazenamento */ } },
}
const empresas = {
  ler: () => { let l = []; try { l = JSON.parse(localStorage.getItem('pnx-tec-empresas') || '[]') } catch { /* sem armazenamento */ } return [...new Set([...l, ...st.pecas.map((p) => p.empresa)])] },
  gravar: (n) => { try { localStorage.setItem('pnx-tec-empresas', JSON.stringify([...new Set([n, ...empresas.ler()])].slice(0, 20))) } catch { /* sem armazenamento */ } },
}
let fecharFolha = () => {}
function folha(id, status) {
  const v = st.visitas.find((x) => x.id === id)
  const concluir = status === 'CONCLUIDA', parcial = status === 'PARCIAL', comFoto = concluir || parcial
  const fotos = [] // { blob, url, caminho }
  let enviando = false
  $('t-folha-caixa').innerHTML = `
    <h2>${concluir ? 'Concluir visita' : parcial ? 'Resolver parcialmente' : 'Visita não realizada'}</h2>
    <div class="t-end">${esc(v?.cliente || '')}</div>
    ${parcial ? `<p class="t-end">Você leva a peça para consertar e volta para instalar. Um retorno fica aberto para você.</p>
    <label>Peça levada <input id="t-peca" autocomplete="off" placeholder="Ex.: compressor"></label>
    <label>Empresa que vai consertar <input id="t-empresa" list="t-empresas" autocomplete="off" placeholder="Nome da empresa"></label><datalist id="t-empresas">${empresas.ler().map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    <label>Previsão de volta <input type="date" id="t-previsao" min="${hoje()}"></label>` : ''}
    ${comFoto ? `<div class="t-foto-area">
      <b>${parcial ? 'Foto da peça ou do equipamento (opcional)' : 'Foto do conserto'}</b>
      <div class="t-fotos" id="t-fotos"></div>
      <div class="t-foto-bt">
        <label class="t-bt-foto" id="t-lb-camera">Tirar foto<input type="file" id="t-camera" accept="image/*" capture="environment"></label>
        <label class="t-bt-foto sec" id="t-lb-galeria">Escolher da galeria<input type="file" id="t-galeria" accept="image/*" multiple></label>
      </div></div>` : ''}
    <label>${concluir ? 'O que foi feito' : parcial ? 'O que já foi feito (opcional)' : 'Motivo'} <textarea id="t-texto" rows="3" placeholder="${concluir ? 'Ex.: trocado o termostato, equipamento gelando' : parcial ? 'Ex.: equipamento desligado até a peça voltar' : 'Ex.: loja fechada, responsável ausente'}">${esc(comFoto ? rascunho.ler(id) : '')}</textarea></label>
    ${comFoto ? '' : '<p class="t-end">A visita volta para o escritório reagendar.</p>'}
    <p class="t-erro" id="t-folha-erro" role="alert"></p>
    <div class="t-acoes"><button class="sec" id="t-cancelar">Voltar</button><button id="t-confirmar">${concluir ? 'Concluir' : 'Registrar'}</button></div>`
  $('t-folha').classList.remove('oculto')
  const erro = (m) => { $('t-folha-erro').textContent = m || '' }
  $('t-folha-caixa').oninput = () => erro('')
  const fechar = () => { fotos.forEach((f) => URL.revokeObjectURL(f.url)); $('t-folha').classList.add('oculto'); fecharFolha = () => {} }
  // toque fora só fecha se não houver foto para perder
  fecharFolha = () => { if (!enviando && !fotos.length) fechar() }
  $('t-cancelar').onclick = () => { if (!enviando && (!fotos.length || confirm('Sair sem concluir? As fotos tiradas serão descartadas.'))) fechar() }
  if (!comFoto) setTimeout(() => $('t-texto').focus(), 50)
  else {
    $('t-texto').addEventListener('input', () => rascunho.gravar(id, $('t-texto').value))
    const desenharFotos = () => {
      $('t-fotos').innerHTML = fotos.map((f, k) => `<span class="t-foto"><img src="${f.url}" alt="Foto ${k + 1}"><button type="button" data-tirar="${k}" aria-label="Remover foto ${k + 1}">✕</button></span>`).join('')
      $('t-lb-camera').firstChild.textContent = fotos.length ? 'Tirar outra foto' : 'Tirar foto'
      document.querySelector('.t-foto-bt').classList.toggle('oculto', fotos.length >= MAX_FOTOS)
      $('t-fotos').querySelectorAll('[data-tirar]').forEach((b) => b.addEventListener('click', () => { if (enviando) return; URL.revokeObjectURL(fotos.splice(Number(b.dataset.tirar), 1)[0].url); desenharFotos() }))
    }
    const receber = async (ev) => {
      const l = [...ev.target.files]; ev.target.value = ''; erro('')
      if (l.length > MAX_FOTOS - fotos.length) erro(`São no máximo ${MAX_FOTOS} fotos por visita.`)
      for (const arq of l.slice(0, MAX_FOTOS - fotos.length)) {
        try { const blob = await reduzirFoto(arq); fotos.push({ blob, url: URL.createObjectURL(blob), caminho: null }) } catch (e) { erro(e.message) }
      }
      desenharFotos()
    }
    $('t-camera').addEventListener('change', receber); $('t-galeria').addEventListener('change', receber)
  }
  $('t-confirmar').onclick = async () => {
    const bt = $('t-confirmar'), texto = $('t-texto').value.trim()
    if (concluir && !fotos.length) return erro('Tire a foto do conserto para concluir.')
    if (parcial) for (const [i, m] of [['t-peca', 'Informe a peça levada.'], ['t-empresa', 'Informe a empresa que vai consertar.']]) if (!$(i).value.trim()) { $(i).focus(); return erro(m) }
    if (!texto && !parcial) { $('t-texto').focus(); return erro(concluir ? 'Descreva o que foi feito.' : 'Informe o motivo.') }
    erro(''); enviando = true; bt.disabled = true; $('t-cancelar').disabled = true
    try {
      if (comFoto) {
        for (const [k, f] of fotos.entries()) {
          if (f.caminho) continue // já subiu numa tentativa anterior
          bt.textContent = `Enviando foto ${k + 1} de ${fotos.length}…`
          const ext = { 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' }[f.blob.type] || 'jpg'
          const caminho = `${id}/${Date.now()}-${k + 1}.${ext}`
          const { error } = await sb.storage.from('visitas-fotos').upload(caminho, f.blob, { contentType: f.blob.type || 'image/jpeg' })
          if (error) throw new Error('A foto não foi enviada. Confira o sinal do celular e toque no botão de novo.')
          f.caminho = caminho
        }
        bt.textContent = 'Salvando…'
      }
      const { error } = concluir ? await sb.rpc('cmd_tec_visita_concluir', { p_id: id, p_texto: texto, p_fotos: fotos.map((f) => f.caminho) })
        : parcial ? await sb.rpc('cmd_tec_visita_parcial', { p_id: id, p_texto: texto, p_peca: $('t-peca').value, p_empresa: $('t-empresa').value, p_previsao: $('t-previsao').value || null, p_fotos: fotos.map((f) => f.caminho) })
        : await sb.rpc('cmd_tec_visita_status', { p_id: id, p_status: status, p_texto: texto })
      if (error) throw error
      if (parcial) empresas.gravar($('t-empresa').value.trim())
      rascunho.gravar(id, ''); fechar()
      aviso(concluir ? 'Visita concluída.' : parcial ? 'Registrado. A peça está em “Peças”.' : 'Registrado. O escritório vai reagendar.')
      carregar()
    } catch (e) {
      const m = erroMsg(e)
      erro(/fetch|network|load failed/i.test(m) ? 'Sem conexão. Nada foi perdido: tente de novo quando o sinal voltar.' : m.charAt(0).toUpperCase() + m.slice(1))
      bt.disabled = false; bt.textContent = concluir ? 'Concluir' : 'Registrar'; $('t-cancelar').disabled = false
    } finally { enviando = false }
  }
}
$('t-folha').addEventListener('click', (e) => { if (e.target.id === 't-folha') fecharFolha() })

// ---------- navegação ----------
document.querySelectorAll('#t-modos button').forEach((b) => b.addEventListener('click', () => { st.modo = b.dataset.modo; carregar() }))
$('t-ant').addEventListener('click', () => { st.ref = st.modo === 'dia' ? somar(st.ref, -1) : st.modo === 'semana' ? somar(st.ref, -7) : iso(new Date(data(st.ref).getFullYear(), data(st.ref).getMonth() - 1, 1)); carregar() })
$('t-prox').addEventListener('click', () => { st.ref = st.modo === 'dia' ? somar(st.ref, 1) : st.modo === 'semana' ? somar(st.ref, 7) : iso(new Date(data(st.ref).getFullYear(), data(st.ref).getMonth() + 1, 1)); carregar() })
$('t-periodo').addEventListener('click', () => { st.ref = hoje(); carregar() })
$('t-atualizar').addEventListener('click', () => carregar())
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.eu) carregar() })

iniciar()
