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

const st = { eu: null, modo: 'dia', ref: hoje(), visitas: [], rotas: [], carregando: false }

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
$('t-sair').addEventListener('click', async () => { await sb.auth.signOut(); location.reload() })

async function entrar() {
  const { data: eu, error } = await sb.rpc('cmd_tec_eu')
  if (error || !eu?.length) { await sb.auth.signOut(); $('t-login').classList.remove('oculto'); $('t-erro').textContent = 'Acesso não liberado. Fale com o escritório.'; return }
  st.eu = eu[0]
  document.documentElement.style.setProperty('--cor', st.eu.cor || '#c9652a')
  $('t-nome').textContent = st.eu.nome
  $('t-login').classList.add('oculto'); $('t-app').classList.remove('oculto')
  carregar()
}

// ---------- dados ----------
function periodo() {
  if (st.modo === 'dia') return { ini: st.ref, fim: st.ref }
  if (st.modo === 'semana') { const ini = segunda(st.ref); return { ini, fim: somar(ini, 6) } }
  const d = data(st.ref)
  return { ini: iso(new Date(d.getFullYear(), d.getMonth(), 1)), fim: iso(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
}
async function carregar() {
  if (st.carregando) return
  st.carregando = true
  $('t-atualizar').disabled = true
  const { ini, fim } = periodo()
  // mês: inclui as semanas das pontas do calendário
  const i2 = st.modo === 'mes' ? segunda(ini) : ini
  const f2 = st.modo === 'mes' ? somar(segunda(fim), 6) : fim
  try {
    const { data: d, error } = await sb.rpc('cmd_tec_minhas_visitas', { p_ini: i2, p_fim: f2 })
    if (error) throw error
    st.visitas = d?.visitas || []; st.rotas = d?.rotas || []
    desenhar()
  } catch (e) {
    if (/JWT|sess|token/i.test(erroMsg(e))) { await sb.auth.signOut(); location.reload(); return }
    $('t-conteudo').innerHTML = `<p class="t-vazio">Não foi possível carregar: ${esc(erroMsg(e))}</p>`
  } finally { st.carregando = false; $('t-atualizar').disabled = false }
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
  const feitas = l.filter((v) => v.status === 'CONCLUIDA').length
  const url = linkRota(l.filter((v) => v.status === 'AGENDADA').length ? l.filter((v) => v.status === 'AGENDADA') : l)
  box.innerHTML = `
    <div class="t-resumo"><span class="t-pill">${l.length} visita(s)</span>${feitas ? `<span class="t-pill">${feitas} concluída(s)</span>` : ''}
      ${rota?.distancia_m ? `<span class="t-pill">${km(rota.distancia_m)} · ${tempo(rota.duracao_s)} dirigindo</span>` : ''}</div>
    ${url ? `<a class="t-bt-rota" href="${url}" target="_blank" rel="noopener">Abrir rota do dia no Google Maps</a>` : ''}
    ${l.map((v, k) => cartao(v, k + 1)).join('')}`
  box.querySelectorAll('[data-concluir]').forEach((b) => b.addEventListener('click', () => folha(Number(b.dataset.concluir), 'CONCLUIDA')))
  box.querySelectorAll('[data-nao]').forEach((b) => b.addEventListener('click', () => folha(Number(b.dataset.nao), 'NAO_REALIZADA')))
}
function cartao(v, n) {
  const fechada = v.status !== 'AGENDADA'
  const podeEncerrar = v.status === 'AGENDADA' && v.data <= hoje()
  const eq = (v.equipamentos || []).map((e) => esc((e.descricao || e.produto || 'Equipamento') + (e.codbem ? ` · plaqueta ${e.codbem}` : ''))).join('<br>')
  const nav = v.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${Number(v.lat)},${Number(v.lng)}&travelmode=driving`
    : v.endereco ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.endereco)}` : ''
  return `<article class="t-parada ${v.status === 'CONCLUIDA' ? 'concluida' : ''}">
    <div class="t-parada-cab"><div class="t-num">${v.status === 'CONCLUIDA' ? '✓' : n}</div>
      <div><div class="t-cli">${esc(v.cliente)}</div>${v.endereco ? `<div class="t-end">${esc(v.endereco)}</div>` : ''}</div></div>
    <div class="t-tags"><span class="t-tag">${esc(TIPOS[v.tipo] || v.tipo)}</span>
      ${PRIO[v.prioridade] ? `<span class="t-tag ${String(v.prioridade).toLowerCase()}">${PRIO[v.prioridade]}</span>` : ''}
      ${v.status === 'CONCLUIDA' ? '<span class="t-tag ok">Concluída</span>' : ''}</div>
    ${eq ? `<div class="t-bloco"><b>Equipamentos</b><p>${eq}</p></div>` : ''}
    ${v.defeito ? `<div class="t-bloco"><b>Defeito / o que fazer</b><p>${esc(v.defeito)}</p></div>` : ''}
    ${v.solucao ? `<div class="t-bloco"><b>O que foi feito</b><p>${esc(v.solucao)}</p></div>` : ''}
    ${!fechada || nav ? `<div class="t-acoes">
      ${nav ? `<a class="largo" href="${nav}" target="_blank" rel="noopener">Ir até o cliente (Google Maps)</a>` : ''}
      ${podeEncerrar ? `<button data-concluir="${v.id}">Concluir</button><button class="sec" data-nao="${v.id}">Não realizada</button>` : ''}
    </div>` : ''}
  </article>`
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

// ---------- concluir / não realizada ----------
function folha(id, status) {
  const v = st.visitas.find((x) => x.id === id)
  const concluir = status === 'CONCLUIDA'
  $('t-folha-caixa').innerHTML = `
    <h2>${concluir ? 'Concluir visita' : 'Visita não realizada'}</h2>
    <div class="t-end">${esc(v?.cliente || '')}</div>
    <label>${concluir ? 'O que foi feito' : 'Motivo'} <textarea id="t-texto" rows="4" placeholder="${concluir ? 'Ex.: trocado o termostato, equipamento gelando' : 'Ex.: loja fechada, responsável ausente'}"></textarea></label>
    ${concluir ? '' : '<p class="t-end">A visita volta para o escritório reagendar.</p>'}
    <div class="t-acoes"><button class="sec" id="t-cancelar">Voltar</button><button id="t-confirmar">${concluir ? 'Concluir' : 'Registrar'}</button></div>`
  $('t-folha').classList.remove('oculto')
  setTimeout(() => $('t-texto').focus(), 50)
  $('t-cancelar').onclick = () => $('t-folha').classList.add('oculto')
  $('t-confirmar').onclick = async (ev) => {
    const texto = $('t-texto').value.trim()
    if (!texto) return aviso(concluir ? 'Descreva o que foi feito.' : 'Informe o motivo.')
    ev.target.disabled = true
    const { error } = await sb.rpc('cmd_tec_visita_status', { p_id: id, p_status: status, p_texto: texto })
    ev.target.disabled = false
    if (error) return aviso(erroMsg(error), 7000)
    $('t-folha').classList.add('oculto')
    aviso(concluir ? 'Visita concluída.' : 'Registrado. O escritório vai reagendar.')
    carregar()
  }
}
$('t-folha').addEventListener('click', (e) => { if (e.target.id === 't-folha') $('t-folha').classList.add('oculto') })

// ---------- navegação ----------
document.querySelectorAll('#t-modos button').forEach((b) => b.addEventListener('click', () => { st.modo = b.dataset.modo; carregar() }))
$('t-ant').addEventListener('click', () => { st.ref = st.modo === 'dia' ? somar(st.ref, -1) : st.modo === 'semana' ? somar(st.ref, -7) : iso(new Date(data(st.ref).getFullYear(), data(st.ref).getMonth() - 1, 1)); carregar() })
$('t-prox').addEventListener('click', () => { st.ref = st.modo === 'dia' ? somar(st.ref, 1) : st.modo === 'semana' ? somar(st.ref, 7) : iso(new Date(data(st.ref).getFullYear(), data(st.ref).getMonth() + 1, 1)); carregar() })
$('t-periodo').addEventListener('click', () => { st.ref = hoje(); carregar() })
$('t-atualizar').addEventListener('click', () => carregar())
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.eu) carregar() })

iniciar()
