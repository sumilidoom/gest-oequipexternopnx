// Visitas técnicas — mapa dos clientes (Google Maps), técnicos de conserto, visitas, escalas fixas e rotas pelo roteirizador do Google.
// Usa sb, $, esc, num, dataBR, aviso, buscarTudo (app.js) e coAbrirGaveta/coFecharGaveta (comodatos.js).
// Banco: migration 19 (cmd_visitas, cmd_tecnicos_manut, cmd_clientes_geo, cmd_visitas_escala, cmd_rotas).

const vt = {
  carregado: false, aprovador: false, chave: '', maxDia: 5, dias: [1, 2, 3, 4, 5, 6],
  tecnicos: [], clientes: [], visitas: [], rotas: [], escalas: [],
  modo: 'semana', ref: null, filtroTec: '', sel: null, // sel = { tec, data }
  mapa: null, marcadores: new Map(), basesMk: [], linha: null, paradas: [], info: null, ajuste: null, proposta: null,
}
const VT_TIPOS = { CONSERTO: 'Conserto', PREVENTIVA: 'Preventiva', INSTALACAO: 'Instalação', RETIRADA: 'Retirada', OUTRO: 'Outro' }
const VT_STATUS = { PENDENTE: ['Sem agenda', 'alerta'], AGENDADA: ['Agendada', 'ok'], CONCLUIDA: ['Concluída', 'cinza'], NAO_REALIZADA: ['Não realizada', 'erro'], CANCELADA: ['Cancelada', 'cinza'] }
// visita encerrada com a peça em conserto numa empresa terceira
const vtSit = (v) => (v.parcial ? ['Resolvida parcialmente', 'alerta'] : VT_STATUS[v.status])
const vtAberta = (v) => ['PENDENTE', 'AGENDADA'].includes(v.status)
const vtEspera = (v) => v.status === 'PENDENTE' && v.peca_instalar?.situacao === 'NO_TERCEIRO' // retorno esperando a peça
const vtPecas = () => vt.visitas.filter((v) => vtAberta(v) && ['NO_TERCEIRO', 'VOLTOU'].includes(v.peca_instalar?.situacao))
const VT_DIAS = ['', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
const VT_DIAS_LONGO = ['', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo']
const vtErro = (e) => aviso('Erro: ' + (e?.message || e), 9000)

// ---------- datas (fuso do navegador = Fortaleza) ----------
const vtIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const vtData = (s) => { const [a, m, d] = s.split('-').map(Number); return new Date(a, m - 1, d) }
const vtSomar = (s, n) => { const d = vtData(s); d.setDate(d.getDate() + n); return vtIso(d) }
const vtHoje = () => vtIso(new Date())
const vtDow = (s) => { const w = vtData(s).getDay(); return w === 0 ? 7 : w }
const vtSegunda = (s) => vtSomar(s, 1 - vtDow(s))
function vtPeriodo() {
  if (vt.modo === 'semana') { const ini = vtSegunda(vt.ref); return { ini, fim: vtSomar(ini, 6) } }
  const d = vtData(vt.ref)
  return { ini: vtIso(new Date(d.getFullYear(), d.getMonth(), 1)), fim: vtIso(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
}
const vtMes = (s) => { const t = vtData(s).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1) }
const vtKm = (m) => (m == null ? '' : `${(m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`)
const vtTempo = (s) => { if (s == null) return ''; const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h${String(m).padStart(2, '0')}` : `${m} min` }

const VT_TEC_COLS = 'id, nome, telefone, cor, base_endereco, base_lat, base_lng, ativo, login, tem_pin, ultimo_acesso'
const VT_APP_TEC = location.origin + location.pathname.replace(/[^/]*$/, '') + 'tecnico.html'

// ---------- carregar ----------
async function vtCarregar() {
  try {
    const [apr, cfg, tec, cli, vis, rot, esc_] = await Promise.all([
      sb.rpc('cmd_eh_aprovador'),
      sb.from('cmd_config').select('chave, valor').in('chave', ['comodato_maps_key', 'visitas_max_dia', 'visitas_dias']),
      sb.from('cmd_tecnicos_manut').select(VT_TEC_COLS).order('nome'),
      buscarTudo(() => sb.from('cmd_v_mapa_clientes').select('*').order('nome')),
      buscarTudo(() => sb.from('cmd_v_visitas').select('*').or(`status.in.(PENDENTE,AGENDADA),data.gte.${vtSomar(vtHoje(), -62)}`).order('data').order('ordem')),
      sb.from('cmd_rotas').select('*').gte('data', vtSomar(vtHoje(), -62)),
      sb.from('cmd_visitas_escala').select('*').eq('ativo', true).order('id'),
    ])
    vt.aprovador = !!apr.data
    const c = Object.fromEntries((cfg.data || []).map((x) => [x.chave, x.valor]))
    vt.chaveCfg = (c.comodato_maps_key || '').trim()
    vt.maxDia = Number(c.visitas_max_dia) || 5
    vt.dias = String(c.visitas_dias || '1,2,3,4,5,6').split(',').map(Number).filter(Boolean)
    vt.tecnicos = tec.data || []
    vt.clientes = cli
    vt.visitas = vis
    vt.rotas = rot.data || []
    vt.escalas = esc_.data || []
    if (!vt.ref) vt.ref = vtHoje()
    $('vt-filtro-tec').innerHTML = '<option value="">Todos os técnicos</option>' + vt.tecnicos.filter((t) => t.ativo).map((t) => `<option value="${t.id}">${esc(t.nome)}</option>`).join('')
    $('vt-filtro-tec').value = vt.filtroTec
    vt.carregado = true
    vtResumo()
    vtDesenhar()
    vtMapaIniciar()
    vtRotasPendentes()
    if (vt.clientes.some((x) => x.lat == null) || vt.tecnicos.some((t) => t.ativo && t.base_lat == null)) {
      const precisaEnd = vt.clientes.some((x) => x.lat == null && !x.endereco && x.codparc)
      ;(precisaEnd ? sb.functions.invoke('cmd-visitas', { body: { acao: 'enderecos' } }) : Promise.resolve())
        .catch(() => {}).then(() => vtLocalizarServidor(false))
    }
  } catch (e) { vtErro(e) }
}
async function vtRecarregarDados() {
  const [cli, vis, rot] = await Promise.all([
    buscarTudo(() => sb.from('cmd_v_mapa_clientes').select('*').order('nome')),
    buscarTudo(() => sb.from('cmd_v_visitas').select('*').or(`status.in.(PENDENTE,AGENDADA),data.gte.${vtSomar(vtHoje(), -62)}`).order('data').order('ordem')),
    sb.from('cmd_rotas').select('*').gte('data', vtSomar(vtHoje(), -62)),
  ])
  vt.clientes = cli; vt.visitas = vis; vt.rotas = rot.data || []
  vtResumo(); vtDesenhar(); vtMarcadores(); vtMostrarRota(false)
  vtRotasPendentes()
}

function vtResumo() {
  const { ini, fim } = vtPeriodo()
  const pend = vt.visitas.filter((v) => v.status === 'PENDENTE' && !vtEspera(v)).length
  const pecas = vtPecas()
  const noPeriodo = vt.visitas.filter((v) => v.data && v.data >= ini && v.data <= fim && v.status !== 'CANCELADA' && (!vt.filtroTec || String(v.tecnico_id) === vt.filtroTec))
  const feitas = noPeriodo.filter((v) => v.status === 'CONCLUIDA' && !v.parcial).length
  const semGeo = vt.clientes.filter((c) => c.lat == null).length
  const card = (cor, rot, val, extra = '') => `<div class="kpi ${cor} ${extra}"><div><span>${rot}</span><b>${val}</b></div></div>`
  $('vt-resumo').innerHTML = card('alerta', 'Demandas sem agenda', num(pend), pend ? 'ativo' : '') +
    card('terracota', vt.modo === 'semana' ? 'Visitas na semana' : 'Visitas no mês', num(noPeriodo.length)) +
    card('ouro', 'Concluídas no período', num(feitas)) +
    (semGeo ? card('creme', 'Clientes sem localização', num(semGeo)) : card('creme', 'Peças em conserto', num(pecas.length)))
  $('vt-qtd-pecas').textContent = pecas.length || ''
  $('qtd-visitas').textContent = pend || ''
}

// ---------- menu, filtros e sub-abas ----------
document.querySelector('.menu button[data-aba="visitas"]').addEventListener('click', () => {
  if (!vt.carregado) vtCarregar()
  else setTimeout(() => vt.mapa && google.maps.event.trigger(vt.mapa, 'resize'), 50)
})
document.querySelectorAll('#vt-subabas button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#vt-subabas button').forEach((x) => x.classList.toggle('ativa', x === b))
  document.querySelectorAll('.vt-sub').forEach((s) => s.classList.add('oculto'))
  $('vt-' + b.dataset.vt).classList.remove('oculto')
}))
document.querySelectorAll('#vt-modo button').forEach((b) => b.addEventListener('click', () => {
  vt.modo = b.dataset.modo
  document.querySelectorAll('#vt-modo button').forEach((x) => x.classList.toggle('ativa', x === b))
  vtMudouPeriodo()
}))
$('vt-ant').addEventListener('click', () => { vt.ref = vt.modo === 'semana' ? vtSomar(vt.ref, -7) : vtIso(new Date(vtData(vt.ref).getFullYear(), vtData(vt.ref).getMonth() - 1, 1)); vtMudouPeriodo() })
$('vt-prox').addEventListener('click', () => { vt.ref = vt.modo === 'semana' ? vtSomar(vt.ref, 7) : vtIso(new Date(vtData(vt.ref).getFullYear(), vtData(vt.ref).getMonth() + 1, 1)); vtMudouPeriodo() })
$('vt-hoje').addEventListener('click', () => { vt.ref = vtHoje(); vtMudouPeriodo() })
$('vt-filtro-tec').addEventListener('change', () => { vt.filtroTec = $('vt-filtro-tec').value; vtMudouPeriodo() })
$('vt-busca').addEventListener('input', () => vtDesenharClientes())
$('vt-nova').addEventListener('click', () => vtVisitaForm(null, {}))
$('vt-sugerir').addEventListener('click', () => vtSugerir())
$('vt-tecnicos').addEventListener('click', () => vtTecnicos())
$('vt-escalas').addEventListener('click', () => vtEscalas())

function vtMudouPeriodo() { vtResumo(); vtDesenhar(); vtMarcadores(); vtRotasPendentes() }
function vtDesenhar() { vtCalendario(); vtDesenharDemandas(); vtDesenharPecas(); vtDesenharClientes(); vtPainelRota() }

// ---------- agenda (semana / mês) ----------
function vtVisitasDia(data, tecId) {
  return vt.visitas.filter((v) => v.data === data && (tecId == null || v.tecnico_id === tecId) && v.status !== 'CANCELADA')
    .sort((a, b) => (a.ordem ?? 99) - (b.ordem ?? 99) || a.id - b.id)
}
function vtChip(v, k, l) {
  const n = l && v.tecnico_id ? l.filter((x) => x.status !== 'NAO_REALIZADA').indexOf(v) + 1 : 0
  const atrasada = v.status === 'AGENDADA' && v.data < vtHoje()
  const cls = v.parcial ? 'parcial' : v.status === 'CONCLUIDA' ? 'feita' : v.status === 'NAO_REALIZADA' ? 'falhou' : atrasada ? 'atrasada' : v.prioridade !== 'NORMAL' ? 'urgente' : ''
  return `<button class="vt-chip ${cls}" data-visita="${v.id}" title="${esc(VT_TIPOS[v.tipo] || v.tipo)} · ${esc(v.cliente)}${v.parcial ? ' (resolvida parcialmente)' : ''}${v.peca_instalar ? ' (instalar peça: ' + esc(v.peca_instalar.peca) + ')' : ''}${v.lat == null ? ' (sem localização)' : ''}${atrasada ? ' (passou do dia e não foi concluída)' : ''}">
    ${n ? `<b>${n}</b>` : ''}${esc(v.cliente)}${v.lat == null ? ' ⚠' : ''}</button>`
}
function vtCalendario() {
  const { ini, fim } = vtPeriodo()
  $('vt-periodo').textContent = vt.modo === 'semana' ? `${dataBR(ini).slice(0, 5)} a ${dataBR(vtSomar(ini, 5)).slice(0, 5)}` : vtMes(vt.ref)
  const tecs = (d) => vt.tecnicos.filter((t) => (t.ativo || vtVisitasDia(d, t.id).length) && (!vt.filtroTec || String(t.id) === vt.filtroTec))
  const hoje = vtHoje()
  let html = ''
  if (vt.modo === 'semana') {
    const dias = [0, 1, 2, 3, 4, 5, 6].map((k) => vtSomar(ini, k)).filter((d) => vt.dias.includes(vtDow(d)) || vtVisitasDia(d).length)
    html = `<div class="vt-semana" style="grid-template-columns: repeat(${dias.length}, minmax(150px, 1fr))">` + dias.map((d) => `
      <div class="vt-dia ${d === hoje ? 'hoje' : ''} ${d < hoje ? 'passado' : ''}">
        <div class="vt-dia-cab">${VT_DIAS[vtDow(d)]} <b>${dataBR(d).slice(0, 5)}</b></div>
        ${tecs(d).map((t) => {
          const l = vtVisitasDia(d, t.id)
          const rota = vtRota(t.id, d)
          const sel = vt.sel && vt.sel.tec === t.id && vt.sel.data === d
          return `<div class="vt-tec ${sel ? 'sel' : ''}" style="--cor:${esc(t.cor)}">
            <button class="vt-tec-cab" data-rota="${t.id}|${d}" title="Ver a rota no mapa"><span class="vt-ponto"></span>${esc(t.nome)}
              <span class="sutil">${l.length}/${vt.maxDia}${rota?.distancia_m ? ' · ' + vtKm(rota.distancia_m) : vt.calculando?.has(`${t.id}|${d}`) ? ' · calculando…' : ''}</span></button>
            ${l.map(vtChip).join('')}
          </div>`
        }).join('')}
        ${vtVisitasDia(d).filter((v) => !v.tecnico_id).map((v) => vtChip(v)).join('')}
      </div>`).join('') + '</div>'
  } else {
    const primeiro = vtSegunda(ini)
    const dom = vt.visitas.some((v) => v.data && v.data >= ini && v.data <= fim && v.status !== 'CANCELADA' && vtDow(v.data) === 7)
    html = `<div class="vt-mes" style="grid-template-columns: repeat(${dom ? 7 : 6}, minmax(0, 1fr))">` + (dom ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6]).map((k) => `<div class="vt-mes-cab">${VT_DIAS[k]}</div>`).join('')
    for (let d = primeiro; d <= fim; d = vtSomar(d, 1)) {
      if (vtDow(d) === 7 && !dom) continue
      const fora = d < ini
      html += `<div class="vt-mes-dia ${fora ? 'fora' : ''} ${d === hoje ? 'hoje' : ''}" data-dia="${d}"><span class="vt-mes-num">${Number(d.slice(8))}</span>
        ${fora ? '' : tecs(d).map((t) => { const n = vtVisitasDia(d, t.id).length; return n ? `<span class="vt-mes-tec" style="--cor:${esc(t.cor)}">${esc(t.nome.split(' ')[0])} ${n}</span>` : '' }).join('')}
      </div>`
    }
    html += '</div>'
  }
  $('vt-agenda').innerHTML = html
  document.querySelectorAll('#vt-agenda [data-visita]').forEach((b) => b.addEventListener('click', () => vtAbrirVisita(Number(b.dataset.visita))))
  document.querySelectorAll('#vt-agenda [data-rota]').forEach((b) => b.addEventListener('click', () => {
    const [t, d] = b.dataset.rota.split('|')
    vt.sel = { tec: Number(t), data: d }
    vtCalendario(); vtPainelRota(); vtMostrarRota()
  }))
  document.querySelectorAll('#vt-agenda [data-dia]').forEach((c) => c.addEventListener('click', () => {
    vt.ref = c.dataset.dia; vt.modo = 'semana'
    document.querySelectorAll('#vt-modo button').forEach((x) => x.classList.toggle('ativa', x.dataset.modo === 'semana'))
    vtMudouPeriodo()
  }))
}

// ---------- demandas sem agenda ----------
function vtDesenharDemandas() {
  const atrasada = (v) => v.status === 'AGENDADA' && v.data < vtHoje()
  const l = vt.visitas.filter((v) => ((v.status === 'PENDENTE' && !vtEspera(v)) || atrasada(v)) && (!vt.filtroTec || !v.tecnico_id || String(v.tecnico_id) === vt.filtroTec))
    .sort((a, b) => atrasada(b) - atrasada(a) || ['URGENTE', 'ALTA', 'NORMAL'].indexOf(a.prioridade) - ['URGENTE', 'ALTA', 'NORMAL'].indexOf(b.prioridade) || a.id - b.id)
  $('vt-demandas').innerHTML = l.length ? l.map((v) => `
    <div class="vt-item" data-visita="${v.id}">
      <div><b>${esc(v.cliente)}</b> ${atrasada(v) ? `<span class="tag erro">atrasada: era ${dataBR(v.data).slice(0, 5)}</span>` : ''} ${v.peca_instalar?.situacao === 'VOLTOU' ? '<span class="tag ok">peça pronta</span>' : ''} ${v.prioridade !== 'NORMAL' ? `<span class="tag erro">${v.prioridade}</span>` : ''} ${v.lat == null ? '<span class="tag alerta">sem localização</span>' : ''}</div>
      <div class="sutil">${esc(VT_TIPOS[v.tipo] || v.tipo)}${v.tecnico ? ' · ' + esc(v.tecnico) : ''}${(v.equipamentos || []).length ? ' · ' + v.equipamentos.map(vtEquipHtml).join(', ') : ''}</div>
      ${v.defeito ? `<div class="sutil vt-defeito">${esc(v.defeito)}</div>` : ''}
    </div>`).join('') : '<p class="sutil">Nenhuma demanda sem agenda. Crie uma visita em “Nova visita” ou clicando num cliente no mapa.</p>'
  document.querySelectorAll('#vt-demandas [data-visita]').forEach((b) => b.addEventListener('click', () => vtAbrirVisita(Number(b.dataset.visita))))
}

// ---------- peças em conserto em empresas terceiras ----------
function vtDesenharPecas() {
  const h = vtHoje()
  const l = vtPecas().filter((v) => !vt.filtroTec || String(v.tecnico_id) === vt.filtroTec)
    .sort((a, b) => (b.peca_instalar.situacao === 'VOLTOU') - (a.peca_instalar.situacao === 'VOLTOU') || String(a.peca_instalar.previsao || '9').localeCompare(String(b.peca_instalar.previsao || '9')))
  $('vt-pecas').innerHTML = l.map((v) => { const p = v.peca_instalar; const fora = p.situacao === 'NO_TERCEIRO'; return `
    <div class="vt-item vt-peca" data-peca="${p.id}">
      <div><b>${esc(v.cliente)}</b> ${fora ? (p.previsao && p.previsao < h ? '<span class="tag erro">atrasada</span>' : '<span class="tag alerta">em conserto</span>') : `<span class="tag ok">${v.data ? 'instalar ' + dataBR(v.data).slice(0, 5) : 'pronta, falta agendar'}</span>`}</div>
      <div>${esc(p.peca)} · ${esc(p.empresa)}</div>
      <div class="sutil">Levada em ${new Date(p.levada_em).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}${v.tecnico ? ' · ' + esc(v.tecnico) : ''} · ${p.previsao ? 'previsão ' + dataBR(p.previsao).slice(0, 5) : 'sem previsão'}</div>
      <div class="vt-peca-bt">${fora ? `<button data-voltou="${p.id}" data-v="${v.id}">A peça voltou</button><button class="secundario" data-prev="${p.id}">Mudar previsão</button>` : `<button data-abrir="${v.id}">${v.data ? 'Ver visita' : 'Agendar instalação'}</button>`}</div>
    </div>` }).join('') || '<p class="sutil">Nenhuma peça em conserto. Quando uma visita é resolvida parcialmente, a peça aparece aqui até ser instalada.</p>'
  $('vt-pecas').querySelectorAll('[data-abrir]').forEach((b) => b.addEventListener('click', () => vtAbrirVisita(Number(b.dataset.abrir))))
  $('vt-pecas').querySelectorAll('[data-voltou]').forEach((b) => b.addEventListener('click', () => { b.disabled = true; vtPecaVoltou(Number(b.dataset.voltou), Number(b.dataset.v)).finally(() => { b.disabled = false }) }))
  $('vt-pecas').querySelectorAll('[data-prev]').forEach((b) => b.addEventListener('click', () => {
    b.parentElement.innerHTML = `<input type="date" min="${h}" aria-label="Nova previsão"><button>Salvar</button>`
    const box = $('vt-pecas').querySelector(`[data-peca="${b.dataset.prev}"] .vt-peca-bt`)
    box.querySelector('input').focus()
    box.querySelector('button').addEventListener('click', async () => {
      const d = box.querySelector('input').value; if (!d) return aviso('Escolha a data.')
      const { error } = await sb.rpc('cmd_peca_previsao', { p_id: Number(b.dataset.prev), p_previsao: d })
      if (error) return vtErro(error)
      aviso('Previsão atualizada.'); vtRecarregarDados()
    })
  }))
}
// a peça chegou: marca e já abre o retorno para escolher o dia
async function vtPecaVoltou(id, visita) {
  const { error } = await sb.rpc('cmd_peca_voltou', { p_id: id })
  if (error) return vtErro(error)
  await vtRecarregarDados()
  aviso('Peça pronta. Escolha o dia para instalar.')
  vtAbrirVisita(visita)
}

// ---------- clientes ----------
function vtDesenharClientes() {
  const termo = $('vt-busca').value.trim().toUpperCase()
  const l = vt.clientes.filter((c) => !termo || String(c.nome).toUpperCase().includes(termo) || String(c.codparc) === termo)
    .sort((a, b) => (a.lat == null ? 0 : 1) - (b.lat == null ? 0 : 1) || String(a.nome).localeCompare(String(b.nome)))
  const semGeo = vt.clientes.filter((c) => c.lat == null).length
  $('vt-geo-acoes').innerHTML = semGeo ? `<button class="secundario" id="vt-geocodificar">Localizar ${semGeo} cliente(s) no Google</button>` : ''
  const b = $('vt-geocodificar'); if (b) b.addEventListener('click', () => vtLocalizarServidor(true))
  $('vt-clientes-lista').innerHTML = l.slice(0, 300).map((c) => `
    <div class="vt-item" data-cliente="${c.id}">
      <div><b>${esc(c.nome)}</b> <span class="sutil">${c.codparc ? 'cód. ' + c.codparc : 'sem código Sankhya'}</span>
        ${c.lat == null ? '<span class="tag alerta">sem localização</span>' : (c.geo_obs && /confira|representante/.test(c.geo_obs) ? `<span class="tag" title="${esc(c.geo_obs)}">confira a posição</span>` : '')} ${c.visitas_abertas ? `<span class="tag ok">${c.visitas_abertas} visita(s)</span>` : ''}</div>
      <div class="sutil">${num(c.equipamentos)} equipamento(s)${c.endereco ? ' · ' + esc(c.endereco) : ''}</div>
    </div>`).join('') || '<p class="sutil">Nenhum cliente.</p>'
  document.querySelectorAll('#vt-clientes-lista [data-cliente]').forEach((d) => d.addEventListener('click', () => vtFocarCliente(Number(d.dataset.cliente))))
}

// ---------- Google Maps ----------
function vtMapaIniciar() {
  if (vt.mapa) { vtMarcadores(); return }
  if (!vt.chaves) {
    // mesmas chaves do Google do sistema de pendências (guardadas no servidor)
    $('vt-mapa').innerHTML = '<div class="vt-sem-chave"><p class="sutil">Carregando o mapa…</p></div>'
    if (vt.buscandoChave) return
    vt.buscandoChave = true
    sb.functions.invoke('cmd-visitas', { body: { acao: 'config' } }).then(({ data }) => {
      vt.buscandoChave = false
      vt.chaves = [...new Set([data?.maps_key, vt.chaveCfg].filter(Boolean))]
      vtMapaIniciar()
    }).catch(() => { vt.buscandoChave = false; vt.chaves = []; vtMapaIniciar() })
    return
  }
  vtMapaTentar(0)
}
// Tenta cada chave do Google; se o Google recusar todas neste endereço, abre o mapa alternativo (OpenStreetMap)
// com tudo funcionando (rotas e localização continuam pelo Google no servidor).
function vtMapaTentar(i) {
  const chave = vt.chaves[i]
  if (!chave) return vtMapaAlternativo()
  vt.chave = chave
  if (!vtMapaTentar.ouvindo) {
    // guarda o motivo que o Google escreve no console quando recusa a chave
    vtMapaTentar.ouvindo = true
    const original = console.error.bind(console)
    console.error = (...x) => { const m = /Google Maps JavaScript API error: (\w+)/.exec(x.join(' ')); if (m) vt.erroGoogle = m[1]; original(...x) }
  }
  window.vtMapsPronto = () => { if (vt.chave === chave) vtMapaCriar() }
  window.gm_authFailure = () => {
    if (vt.chave !== chave) return
    vtMapaResetar()
    vtMapaTentar(i + 1)
  }
  const s = document.createElement('script')
  s.id = 'vt-gmaps-script'
  s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(chave)}&libraries=geometry&language=pt-BR&region=BR&callback=vtMapsPronto&loading=async`
  s.async = true
  s.onerror = () => { if (vt.chave === chave) { vtMapaResetar(); vtMapaTentar(i + 1) } }
  document.head.appendChild(s)
}
function vtMapaResetar() {
  vt.chave = null; vt.mapa = null; vt.info = null
  vt.marcadores = new Map(); vt.basesMk = []; vt.paradas = []; vt.linha = null; vtMarcadores.ajustou = false
  document.querySelectorAll('script[src*="maps.googleapis.com"], #vt-gmaps-script').forEach((x) => x.remove())
  try { delete window.google } catch { window.google = undefined }
  const el = $('vt-mapa'); const novo = el.cloneNode(false); el.replaceWith(novo)
}
function vtMapaAlternativo() {
  const pronto = () => { vtShimLeaflet(); vt.mapaAlternativo = true; vtMapaCriar() }
  if (window.L) return pronto()
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; document.head.appendChild(css)
  const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'
  s.onload = pronto
  s.onerror = () => { $('vt-mapa').innerHTML = '<div class="vt-sem-chave"><p class="co-aviso">Não foi possível carregar o mapa. A agenda e as rotas continuam funcionando.</p></div>' }
  document.head.appendChild(s)
}
// Imita a parte do google.maps que a tela usa, desenhando com Leaflet + OpenStreetMap.
function vtShimLeaflet() {
  const L = window.L
  const ll = (p) => (p && typeof p.lat === 'function' ? [p.lat(), p.lng()] : [Number(p.lat), Number(p.lng)])
  const ev = (e) => ({ latLng: { lat: () => e.latlng.lat, lng: () => e.latlng.lng } })
  const icone = (ic) => {
    if (!ic) return new L.Icon.Default()
    if (ic.url) { const a = ic.anchor || [8, 8]; return L.icon({ iconUrl: ic.url, iconSize: [a[0] * 2, a[1] * 2], iconAnchor: a, popupAnchor: [0, -a[1]] }) }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="-14 -16 28 28"><path d="${ic.path}" fill="${ic.fillColor || '#d9822b'}" stroke="${ic.strokeColor || '#1a1410'}" stroke-width="${ic.strokeWeight || 1.5}"/></svg>`
    return L.divIcon({ html: svg, className: 'vt-leaf-ic', iconSize: [28, 28], iconAnchor: [14, 16] })
  }
  class Mapa {
    constructor(el, o) {
      this.l = L.map(el, { zoomControl: true }).setView(ll(o.center), o.zoom || 11)
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(this.l)
    }
    addListener(n, fn) { this.l.on(n, (e) => fn(ev(e))) }
    fitBounds(b, pad) { if (b.pts.length) this.l.fitBounds(L.latLngBounds(b.pts), { padding: [pad || 20, pad || 20] }) }
    panTo(p) { this.alvo = ll(p); this.l.setView(this.alvo, this.l.getZoom(), { animate: false }) }
    setZoom(z) { this.l.setView(this.alvo || this.l.getCenter(), z, { animate: false }); this.alvo = null }
    getZoom() { return this.l.getZoom() }
  }
  class Marcador {
    constructor(o) { this.m = L.marker(ll(o.position), { icon: icone(o.icon), title: o.title || '', zIndexOffset: (o.zIndex || 0) * 100 }); if (o.map) this.m.addTo(o.map.l) }
    setPosition(p) { this.m.setLatLng(ll(p)) }
    setIcon(ic) { this.m.setIcon(icone(ic)) }
    setZIndex(z) { this.m.setZIndexOffset((z || 0) * 100) }
    setMap(m) { if (m) this.m.addTo(m.l); else this.m.remove() }
    addListener(n, fn) { this.m.on(n, () => fn()) }
  }
  class Balao {
    constructor() { this.p = L.popup({ maxWidth: 320, closeButton: false }); this.cb = [] }
    setContent(h) { this.p.setContent(h) }
    setPosition(p) { this.p.setLatLng(ll(p)) }
    open(o) { this.p.openOn(o.map.l); const cb = this.cb; this.cb = []; setTimeout(() => cb.forEach((f) => f()), 0) }
    close() { this.p.remove() }
  }
  class Limites { constructor() { this.pts = [] } extend(p) { this.pts.push(ll(p)) } isEmpty() { return !this.pts.length } }
  class Linha {
    constructor(o) { this.l = L.polyline(o.path.map(ll), { color: o.strokeColor, opacity: o.strokeOpacity ?? 0.9, weight: o.strokeWeight || 5 }); if (o.map) this.l.addTo(o.map.l) }
    setMap(m) { if (m) this.l.addTo(m.l); else this.l.remove() }
  }
  const decodificar = (str) => {
    const r = []; let i = 0, lat = 0, lng = 0
    while (i < str.length) {
      for (const k of [0, 1]) {
        let b, sh = 0, v = 0
        do { b = str.charCodeAt(i++) - 63; v |= (b & 31) << sh; sh += 5 } while (b >= 32)
        const d = v & 1 ? ~(v >> 1) : v >> 1
        if (k === 0) lat += d; else lng += d
      }
      r.push({ lat: lat / 1e5, lng: lng / 1e5 })
    }
    return r
  }
  window.google = { maps: {
    Map: Mapa, Marker: Marcador, InfoWindow: Balao, LatLngBounds: Limites, Polyline: Linha, Point: function (x, y) { return [x, y] },
    TravelMode: { DRIVING: 'DRIVING' },
    geometry: { encoding: { decodePath: decodificar } },
    Geocoder: class { geocode() { return Promise.reject(new Error('use a localização pelo servidor')) } },
    DirectionsService: class { route() { return Promise.reject(new Error('sem Directions no mapa alternativo')) } },
    event: {
      trigger: (m, n) => { if (n === 'resize' && m?.l) m.l.invalidateSize() },
      addListenerOnce: (o, n, fn) => { if (o instanceof Balao) o.cb.push(fn) },
    },
  } }
}
function vtMapaCriar() {
  vt.mapa = new google.maps.Map($('vt-mapa'), {
    center: { lat: -3.79, lng: -38.53 }, zoom: 11, mapTypeControl: false, streetViewControl: false, fullscreenControl: true,
    styles: [{ featureType: 'poi', stylers: [{ visibility: 'off' }] }],
  })
  vt.info = new google.maps.InfoWindow({ headerDisabled: true })
  vt.mapa.addListener('click', (ev) => {
    if (!vt.ajuste) return
    const c = vt.ajuste; vt.ajuste = null
    $('vt-mapa').classList.remove('ajustando')
    vtSalvarGeo(c, ev.latLng.lat(), ev.latLng.lng(), 'MANUAL')
  })
  vtMarcadores()
  vtBases()
  vtDesenharClientes()
  $('vt-mapa-aviso').textContent = vt.mapaAlternativo ? `Mapa provisório: o Google ainda não liberou este site na chave${vt.erroGoogle ? ' (' + vt.erroGoogle + ')' : ''}.` : ''
  if (vt.mapaAlternativo) setTimeout(() => google.maps.event.trigger(vt.mapa, 'resize'), 100)
}
function vtIcone(cor, txt, grande) {
  const r = grande ? 13 : 7
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${r * 2 + 4}" height="${r * 2 + 4}"><circle cx="${r + 2}" cy="${r + 2}" r="${r}" fill="${cor}" stroke="#1a1410" stroke-width="2"/>${txt ? `<text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="Arial" font-size="12" font-weight="700" fill="#fff">${txt}</text>` : ''}</svg>`
  return { url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg), anchor: new google.maps.Point(r + 2, r + 2) }
}
function vtCorCliente(c) {
  const { ini, fim } = vtPeriodo()
  const v = vt.visitas.filter((x) => x.cliente_id === c.id && ['PENDENTE', 'AGENDADA'].includes(x.status))
  const agendada = v.find((x) => x.status === 'AGENDADA' && x.data >= ini && x.data <= fim && (!vt.filtroTec || String(x.tecnico_id) === vt.filtroTec))
  if (agendada) return agendada.tecnico_cor || '#d9822b'
  if (v.some((x) => x.status === 'PENDENTE' && !vtEspera(x))) return '#e5484d'
  return '#8f8274'
}
function vtMarcadores() {
  if (!vt.mapa) return
  const vistos = new Set()
  const limites = new google.maps.LatLngBounds()
  for (const c of vt.clientes) {
    if (c.lat == null) continue
    vistos.add(c.id)
    const pos = { lat: Number(c.lat), lng: Number(c.lng) }
    limites.extend(pos)
    let mk = vt.marcadores.get(c.id)
    if (!mk) {
      mk = new google.maps.Marker({ map: vt.mapa, position: pos, title: c.nome })
      mk.addListener('click', () => vtInfoCliente(c.id))
      vt.marcadores.set(c.id, mk)
    } else mk.setPosition(pos)
    mk.setIcon(vtIcone(vtCorCliente(c)))
    mk.setZIndex(vtCorCliente(c) === '#8f8274' ? 1 : 10)
  }
  for (const [id, mk] of vt.marcadores) if (!vistos.has(id)) { mk.setMap(null); vt.marcadores.delete(id) }
  if (!vtMarcadores.ajustou && !limites.isEmpty()) { vt.mapa.fitBounds(limites); vtMarcadores.ajustou = true }
}
function vtBases() {
  vt.basesMk.forEach((m) => m.setMap(null)); vt.basesMk = []
  for (const t of vt.tecnicos.filter((x) => x.ativo)) {
    if (t.base_lat != null) {
      vt.basesMk.push(new google.maps.Marker({ map: vt.mapa, position: { lat: Number(t.base_lat), lng: Number(t.base_lng) }, title: 'Saída: ' + t.nome,
        icon: { path: 'M0,-14 L12,0 L7,0 L7,10 L-7,10 L-7,0 L-12,0 Z', fillColor: t.cor, fillOpacity: 1, strokeColor: '#1a1410', strokeWeight: 1.5, scale: 1 }, zIndex: 5 }))
    }
  }
}
function vtInfoCliente(id) {
  const c = vt.clientes.find((x) => x.id === id)
  if (!c || !vt.mapa) return
  const abertas = vt.visitas.filter((v) => v.cliente_id === id && ['PENDENTE', 'AGENDADA'].includes(v.status))
  vt.info.setContent(`<div class="vt-info"><button class="vt-info-x" data-fechar aria-label="Fechar">✕</button>
    <b>${esc(c.nome)}</b><br><span>${c.codparc ? 'cód. ' + c.codparc + ' · ' : ''}${num(c.equipamentos)} equipamento(s)</span>
    ${c.endereco ? `<div>${esc(c.endereco)}</div>` : ''}
    ${c.geo_obs && /confira|representante/.test(c.geo_obs) ? `<div class="co-aviso">${esc(c.geo_obs)}</div>` : ''}
    ${(c.itens || []).length ? `<div class="vt-info-itens">${c.itens.map((i) => `${num(i.qtd)} × ${esc(i.produto)}`).join('<br>')}</div>` : ''}
    ${abertas.length ? `<div class="vt-info-vis">${abertas.map((v) => `<a href="#" data-iv="${v.id}">${esc(VT_TIPOS[v.tipo])} · ${v.data ? dataBR(v.data) + ' · ' + esc(v.tecnico || '') : 'sem agenda'}</a>`).join('<br>')}</div>` : ''}
    ${c.ultima_visita ? `<div>Última visita: ${dataBR(c.ultima_visita)}</div>` : ''}
    <div class="vt-info-bt"><button data-nv="${c.id}">Nova visita</button><button data-aj="${c.id}" class="secundario">Corrigir posição</button></div>
  </div>`)
  vt.info.setPosition({ lat: Number(c.lat), lng: Number(c.lng) })
  google.maps.event.addListenerOnce(vt.info, 'domready', () => {
    document.querySelectorAll('.vt-info [data-fechar]').forEach((b) => b.addEventListener('click', () => vt.info.close()))
    document.querySelectorAll('.vt-info [data-nv]').forEach((b) => b.addEventListener('click', () => { vt.info.close(); vtVisitaForm(null, { cliente_id: c.id }) }))
    document.querySelectorAll('.vt-info [data-aj]').forEach((b) => b.addEventListener('click', () => { vt.info.close(); vtAjustar(c) }))
    document.querySelectorAll('.vt-info [data-iv]').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); vtAbrirVisita(Number(a.dataset.iv)) }))
  })
  vt.info.open({ map: vt.mapa })
}
function vtFocarCliente(id) {
  const c = vt.clientes.find((x) => x.id === id)
  if (!c) return
  if (c.lat == null) {
    if (!vt.mapa) return aviso('O mapa ainda não está disponível.')
    return vtAjustar(c)
  }
  vt.mapa?.panTo({ lat: Number(c.lat), lng: Number(c.lng) })
  vt.mapa?.setZoom(Math.max(vt.mapa.getZoom(), 14))
  vtInfoCliente(id)
}
function vtAjustar(c) {
  vt.ajuste = c
  $('vt-mapa').classList.add('ajustando')
  aviso(`Clique no mapa onde fica ${c.nome}.`, 8000)
}
async function vtSalvarGeo(c, lat, lng, origem, endereco = null) {
  const { error } = await sb.rpc('cmd_cliente_geo', { p_cliente_id: c.id, p_lat: lat, p_lng: lng, p_endereco: endereco, p_origem: origem })
  if (error) return vtErro(error)
  c.lat = lat; c.lng = lng; c.geo_origem = origem
  if (origem === 'MANUAL') c.geo_obs = null
  if (endereco) c.endereco = endereco
  vt.visitas.filter((v) => v.cliente_id === c.id).forEach((v) => { v.lat = lat; v.lng = lng })
  // a posição mudou: refaz as rotas de hoje em diante que passam por este cliente
  vt.visitas.filter((v) => v.cliente_id === c.id && v.data >= vtHoje()).forEach((v) => { const r = vt.rotas.find((x) => x.tecnico_id === v.tecnico_id && x.data === v.data); if (r) r.refazer = true })
  vtMarcadores(); vtResumo(); vtDesenhar(); vtMostrarRota(false); vtRotasPendentes()
  if (origem === 'MANUAL') aviso(`${c.nome}: posição salva.`)
}
async function vtLocalizarServidor(manual) {
  const b = $('vt-geocodificar'); if (b) b.disabled = true
  try {
    const { data, error } = await sb.functions.invoke('cmd-visitas', { body: { acao: 'localizar' } })
    if (error) throw error
    if (data?.localizados || manual) {
      vt.clientes = await buscarTudo(() => sb.from('cmd_v_mapa_clientes').select('*').order('nome'))
      const tec = await sb.from('cmd_tecnicos_manut').select(VT_TEC_COLS).order('nome'); if (tec.data) vt.tecnicos = tec.data
      vtResumo(); vtDesenharClientes(); if (vt.mapa) { vtMarcadores(); vtBases() }
    }
    if (manual) aviso(`${data?.localizados || 0} cliente(s) localizados no Google${data?.nao_encontrados ? `; ${data.nao_encontrados} não encontrados (use “Corrigir posição”)` : ''}.`, 8000)
  } catch (e) { if (manual) vtErro(e) } finally { if (b) b.disabled = false }
}
// ---------- rota do dia ----------
function vtParadasDia(tec, data) { return vtVisitasDia(data, tec).filter((v) => !['CANCELADA', 'NAO_REALIZADA'].includes(v.status)) }
// a rota guardada só vale se for exatamente das visitas que estão no dia
function vtRota(tec, data) {
  const r = vt.rotas.find((x) => x.tecnico_id === tec && x.data === data)
  if (!r || r.refazer) return null
  const ids = vtParadasDia(tec, data).filter((v) => v.lat != null).map((v) => v.id)
  return ids.length && ids.length === (r.ordem || []).length && ids.every((i) => r.ordem.map(Number).includes(i)) ? r : null
}
// calcula sozinho as rotas que faltam (de hoje em diante) no período da tela
async function vtRotasPendentes() {
  if (vt.calculando) { vt.calcularDeNovo = true; return }
  const { ini, fim } = vtPeriodo(), hoje = vtHoje()
  vt.falhas = vt.falhas || new Set()
  const fila = []
  for (const t of vt.tecnicos) for (let d = ini < hoje ? hoje : ini; d <= fim; d = vtSomar(d, 1)) {
    const l = vtParadasDia(t.id, d).filter((v) => v.lat != null && v.status === 'AGENDADA')
    const r = vtRota(t.id, d)
    if (l.length && t.base_lat != null && (!r || ('trechos' in r && !r.trechos)) && !vt.falhas.has(`${t.id}|${d}|${l.map((v) => v.id)}`)) fila.push([t.id, d, l.map((v) => v.id)])
  }
  if (!fila.length) return
  vt.calculando = new Set(fila.map(([t, d]) => `${t}|${d}`))
  vtCalendario()
  let erro = null
  for (const [t, d, ids] of fila) {
    try { await vtCalcularRota(t, d, false) } catch (e) { erro = e; vt.falhas.add(`${t}|${d}|${ids}`) }
    vt.calculando.delete(`${t}|${d}`)
    vtCalendario()
    if (vt.sel?.tec === t && vt.sel.data === d) { vtPainelRota(); vtMostrarRota(false) }
  }
  vt.calculando = null
  if (erro) aviso('Uma rota não pôde ser calculada: ' + (erro.message || erro), 8000)
  if (vt.calcularDeNovo) { vt.calcularDeNovo = false; vtRotasPendentes() }
}
const vtTrecho = (r, k) => (r?.trechos?.[k] ? `<span class="vt-trecho">${vtKm(r.trechos[k].m)} · ${vtTempo(r.trechos[k].s)}</span>` : '')
function vtPainelRota() {
  const box = $('vt-rota')
  if (!vt.sel) { box.innerHTML = '<p class="sutil">Clique no nome de um técnico num dia da agenda para ver a rota no mapa.</p>'; return }
  const t = vt.tecnicos.find((x) => x.id === vt.sel.tec)
  const l = vtParadasDia(vt.sel.tec, vt.sel.data)
  const rota = vtRota(vt.sel.tec, vt.sel.data)
  const comGeo = l.filter((v) => v.lat != null)
  const semGeo = l.filter((v) => v.lat == null)
  box.innerHTML = `<div class="vt-rota-cab" style="--cor:${esc(t?.cor || '#d9822b')}"><span class="vt-ponto"></span><b>${esc(t?.nome || '')}</b> · ${VT_DIAS_LONGO[vtDow(vt.sel.data)]}, ${dataBR(vt.sel.data)}
      ${rota?.distancia_m ? `<span class="sutil"> · ${vtKm(rota.distancia_m)} · ${vtTempo(rota.duracao_s)} dirigindo, ida e volta</span>` : ''}</div>
    ${!l.length ? '<p class="sutil">Nenhuma visita neste dia.</p>' : ''}
    ${l.length > vt.maxDia ? `<p class="co-aviso">⚠ ${l.length} visitas: acima do limite de ${vt.maxDia} por dia.</p>` : ''}
    ${semGeo.length ? `<p class="co-aviso">⚠ ${semGeo.length} cliente(s) sem localização ficam fora da rota.</p>` : ''}
    ${l.length ? `<ol class="vt-paradas">
      <li class="base">Saída: ${esc(t?.base_endereco || 'base do técnico')}</li>
      ${l.map((v, k) => `<li data-visita="${v.id}" value="${k + 1}"><b>${esc(v.cliente)}</b> <span class="sutil">${esc(VT_TIPOS[v.tipo])}${v.status === 'CONCLUIDA' ? ' · concluída' : ''}</span>${v.lat != null ? vtTrecho(rota, comGeo.indexOf(v)) : ''}${v.endereco ? `<br><span class="sutil">${esc(v.endereco)}</span>` : ''}</li>`).join('')}
      <li class="base">Volta para a base ${vtTrecho(rota, comGeo.length)}</li>
    </ol>
    <div class="linha-botoes">
      <button id="vt-calcular" ${l.filter((v) => v.lat != null).length ? '' : 'disabled'}>${rota ? 'Recalcular' : 'Calcular'} menor rota</button>
      <button class="secundario" id="vt-gmaps" ${comGeo.length ? '' : 'disabled'}>Abrir no Google Maps</button>
      <button class="secundario" id="vt-whats">Enviar ao técnico</button>
      <button class="secundario" id="vt-imprimir">Imprimir roteiro</button>
    </div>` : ''}`
  if (!l.length) return
  box.querySelectorAll('[data-visita]').forEach((li) => li.addEventListener('click', () => vtAbrirVisita(Number(li.dataset.visita))))
  $('vt-calcular').addEventListener('click', async (ev) => { ev.target.disabled = true; try { await vtCalcularRota(vt.sel.tec, vt.sel.data, true) } catch (e) { vtErro(e) } finally { ev.target.disabled = false } })
  $('vt-gmaps').addEventListener('click', () => window.open(vtLinkMaps(vt.sel.tec, vt.sel.data), '_blank'))
  $('vt-whats').addEventListener('click', () => {
    if (!t?.telefone) { aviso(`Cadastre o telefone de ${t?.nome || 'quem vai'} para enviar pelo WhatsApp.`, 6000); vtTecnicos(); return }
    const tel = String(t.telefone || '').replace(/\D/g, '')
    const l2 = vtParadasDia(vt.sel.tec, vt.sel.data)
    const txt = `Rota de visitas de ${dataBR(vt.sel.data)}:\n` + l2.map((v, k) => `${k + 1}. ${v.cliente}${v.endereco ? ' - ' + v.endereco : ''}${v.defeito ? ' (' + v.defeito + ')' : ''}`).join('\n') + `\n\nMapa: ${vtLinkMaps(vt.sel.tec, vt.sel.data)}`
    window.open(`https://wa.me/${tel.length <= 11 ? '55' + tel : tel}?text=${encodeURIComponent(txt)}`, '_blank')
  })
  $('vt-imprimir').addEventListener('click', () => vtImprimir(vt.sel.tec, vt.sel.data))
}
function vtBaseDe(tec) { const t = vt.tecnicos.find((x) => x.id === tec); return t?.base_lat != null ? { lat: Number(t.base_lat), lng: Number(t.base_lng) } : null }
function vtLinkMaps(tec, data) {
  const base = vtBaseDe(tec)
  const l = vtParadasDia(tec, data).filter((v) => v.lat != null)
  const p = (o) => `${o.lat},${o.lng}`
  const pts = l.map((v) => ({ lat: v.lat, lng: v.lng }))
  const origem = base || pts[0], destino = base || pts[pts.length - 1]
  const meio = base ? pts : pts.slice(1, -1)
  return `https://www.google.com/maps/dir/?api=1&origin=${p(origem)}&destination=${p(destino)}${meio.length ? '&waypoints=' + meio.map(p).join('|') : ''}&travelmode=driving`
}
function vtLimparRota() {
  if (vt.linha) { vt.linha.setMap(null); vt.linha = null }
  vt.paradas.forEach((m) => m.setMap(null)); vt.paradas = []
}
function vtMostrarRota(ajustar = true) {
  if (!vt.mapa) return
  vtLimparRota()
  if (!vt.sel) return
  const t = vt.tecnicos.find((x) => x.id === vt.sel.tec)
  const l = vtParadasDia(vt.sel.tec, vt.sel.data).filter((v) => v.lat != null)
  const rota = vtRota(vt.sel.tec, vt.sel.data)
  const limites = new google.maps.LatLngBounds()
  l.forEach((v, k) => {
    const pos = { lat: Number(v.lat), lng: Number(v.lng) }
    limites.extend(pos)
    const mk = new google.maps.Marker({ map: vt.mapa, position: pos, icon: vtIcone(t?.cor || '#d9822b', String(k + 1), true), zIndex: 50, title: v.cliente })
    mk.addListener('click', () => vtInfoCliente(v.cliente_id))
    vt.paradas.push(mk)
  })
  const base = vtBaseDe(vt.sel.tec)
  if (base) limites.extend(base)
  if (rota?.polyline && google.maps.geometry) {
    const path = google.maps.geometry.encoding.decodePath(rota.polyline)
    vt.linha = new google.maps.Polyline({ map: vt.mapa, path, strokeColor: t?.cor || '#d9822b', strokeOpacity: 0.9, strokeWeight: 5 })
    path.forEach((p) => limites.extend(p))
  }
  if (ajustar && l.length && !limites.isEmpty()) vt.mapa.fitBounds(limites, 60)
}
// Menor distância de ida e volta: a função cmd-rota acha a ordem com menos km e o caminho mais curto de cada trecho no Google.
async function vtCalcularRota(tec, data, mostrar) {
  const base = vtBaseDe(tec)
  if (!base) throw new Error('o técnico não tem endereço de saída localizado; confira em “Técnicos”')
  const l = vtParadasDia(tec, data).filter((v) => v.lat != null)
  if (!l.length) return
  const { data: rs, error: re } = await sb.functions.invoke('cmd-rota', { body: { origem: base, paradas: l.map((v) => ({ id: v.id, lat: Number(v.lat), lng: Number(v.lng) })) } })
  if (re || !rs?.ok) throw new Error(rs?.error || 'o Google não respondeu; tente de novo')
  const p = { p_tecnico: tec, p_data: data, p_ordem: rs.ordem, p_distancia: rs.distancia_m, p_duracao: rs.duracao_s, p_polyline: rs.polyline || null }
  let { error } = await sb.rpc('cmd_rota_salvar', { ...p, p_trechos: rs.trechos })
  if (error?.code === 'PGRST202') ({ error } = await sb.rpc('cmd_rota_salvar', p)) // banco ainda sem a coluna de trechos
  if (error) throw error
  const nova = { tecnico_id: tec, data, ordem: rs.ordem, distancia_m: rs.distancia_m, duracao_s: rs.duracao_s, polyline: rs.polyline, trechos: rs.trechos, refazer: false }
  const rr = vt.rotas.find((r) => r.tecnico_id === tec && r.data === data)
  if (rr) Object.assign(rr, nova); else vt.rotas.push(nova)
  rs.ordem.forEach((id, k) => { const v = vt.visitas.find((x) => x.id === id); if (v) v.ordem = k + 1 })
  if (mostrar) { vtCalendario(); vtPainelRota(); vtMostrarRota(); aviso(`Menor rota: ${vtKm(rs.distancia_m)}, ${vtTempo(rs.duracao_s)} dirigindo.`) }
}

function vtImprimir(tec, data) {
  const t = vt.tecnicos.find((x) => x.id === tec)
  const l = vtParadasDia(tec, data)
  const rota = vtRota(tec, data)
  $('ut-impressao').innerHTML = `<div class="ut-folha">
    <div class="ut-cab"><div><div class="ut-marca">Pannemix</div><div>Roteiro de visitas técnicas</div></div><div class="ut-num-nota">${dataBR(data)}</div></div>
    <p><b>Técnico:</b> ${esc(t?.nome || '')} · <b>Saída:</b> ${esc(t?.base_endereco || '')}${rota?.distancia_m ? ` · <b>Percurso:</b> ${vtKm(rota.distancia_m)}, ${vtTempo(rota.duracao_s)}` : ''}</p>
    <table><thead><tr><th>#</th><th>Cliente</th><th>Endereço</th><th>Serviço / equipamentos</th><th>Chegada</th><th>Assinatura do cliente</th></tr></thead>
    <tbody>${l.map((v, k) => `<tr><td>${k + 1}</td><td>${esc(v.cliente)}</td><td>${esc(v.endereco || '')}</td>
      <td>${esc(VT_TIPOS[v.tipo])}${(v.equipamentos || []).length ? ': ' + v.equipamentos.map((e) => esc((e.descricao || '') + (e.codbem ? ' [' + e.codbem + ']' : e.externo ? ' (da loja)' : ''))).join(', ') : ''}${v.defeito ? '<br>' + esc(v.defeito) : ''}</td>
      <td style="width:60px"></td><td style="width:150px"></td></tr>`).join('')}</tbody></table>
  </div>`
  window.print()
}

// ---------- visita (criar / editar / concluir) ----------
function vtAbrirVisita(id) {
  const v = vt.visitas.find((x) => x.id === id)
  if (v) vtVisitaForm(v, {})
}
// Formulário em 3 passos: cliente → o que arrumar → quando e quem. Nada de campo obrigatório escondido:
// sem dia escolhido, a visita fica em Demandas; com dia, já sugere o técnico mais livre.
// equipamento da própria loja (sem comodato): { codprod: null, codbem: null, descricao, externo: true }. Não entra em saldo, estoque nem notas.
const vtEquipHtml = (e) => esc(e.descricao || e.codbem || '') + (e.externo ? ' <span class="sutil">(da loja)</span>' : '')
const VT_DEFEITOS = ['Não liga', 'Não gela', 'Não esquenta', 'Vazando', 'Fazendo barulho', 'Porta ou borracha', 'Resistência', 'Termostato', 'Quebrado']
async function vtVisitaForm(v, padrao) {
  const st = v?.status || 'PENDENTE'
  const aberta = !v || ['PENDENTE', 'AGENDADA'].includes(st)
  const f = {
    cliente_id: v?.cliente_id || padrao.cliente_id || null, codparc: null, nome: v?.cliente || '', endereco: v?.endereco || '',
    equipamentos: [...(v?.equipamentos || [])], tipo: v?.tipo || padrao.tipo || 'CONSERTO', prioridade: v?.prioridade || 'NORMAL',
    tec: v?.tecnico_id || null, data: v?.data || null,
  }
  if (!v && f.cliente_id) { const c = vt.clientes.find((x) => x.id === f.cliente_id); f.nome = c?.nome || ''; f.codparc = c?.codparc || null; f.endereco = c?.endereco || '' }
  const cod = () => v?.codparc || f.codparc
  const temCliente = () => !!(f.cliente_id || f.codparc)

  coAbrirGaveta(aberta ? `<div class="vf">
    <h2>${v ? 'Visita técnica' : 'Nova visita'}</h2>
    <section id="vf-cliente"></section>
    ${v?.peca_instalar && ['NO_TERCEIRO', 'VOLTOU'].includes(v.peca_instalar.situacao) ? `<div class="vf-peca"><b>Retorno para instalar: ${esc(v.peca_instalar.peca)}</b>
      <span>${esc(v.peca_instalar.empresa)} · ${v.peca_instalar.situacao === 'VOLTOU' ? 'peça pronta' : 'em conserto' + (v.peca_instalar.previsao ? ', previsão ' + dataBR(v.peca_instalar.previsao).slice(0, 5) : '')}</span>
      ${v.peca_instalar.situacao === 'NO_TERCEIRO' ? '<button type="button" id="vf-voltou">A peça voltou</button>' : ''}</div>` : ''}
    ${v ? `<div class="vf-acoes" id="vf-acoes">
      <button class="vf-ok" data-acao="CONCLUIDA">Concluir</button>
      <button class="secundario" id="vf-parcial">Resolver parcialmente</button>
      <button class="secundario" data-acao="PENDENTE">Não foi feita</button>
      <button class="secundario" id="vf-mapa">Ver no mapa</button>
    </div><div id="vf-motivo"></div>` : ''}
    <div id="vf-corpo" class="${temCliente() ? '' : 'oculto'}">
      <section><h4>O que precisa de atenção?</h4><div id="vf-equip" class="vf-lista"></div>
        <div class="vf-fora"><label for="vf-fora">Equipamento da loja, que não é da Pannemix</label>
          <div><input id="vf-fora" maxlength="120" autocomplete="off" placeholder="Ex.: Forno Venâncio 5 telas"><button type="button" class="secundario" id="vf-fora-ok">Adicionar</button></div></div></section>
      <section><h4>Qual o problema?</h4>
        <div class="vf-pilulas" id="vf-defeitos">${VT_DEFEITOS.map((d) => `<button type="button" data-d="${d}">${d}</button>`).join('')}</div>
        <textarea id="vf-defeito" rows="2" aria-label="Descrição do problema" placeholder="Se quiser, descreva melhor">${esc(v?.defeito || '')}</textarea></section>
      <section><h4>Que dia?</h4><div class="vf-dias" id="vf-dias"></div><input type="date" id="vf-data" class="oculto" aria-label="Outra data"></section>
      <section id="vf-quem"></section>
      <section class="vf-duas">
        <div><h4>Prioridade</h4><div class="vf-pilulas" id="vf-prio">${[['NORMAL', 'Normal'], ['ALTA', 'Alta'], ['URGENTE', 'Urgente']].map(([k, n]) => `<button type="button" data-v="${k}">${n}</button>`).join('')}</div></div>
        <div><h4>Tipo de visita</h4><div class="vf-pilulas" id="vf-tipo">${Object.entries(VT_TIPOS).map(([k, n]) => `<button type="button" data-v="${k}">${n}</button>`).join('')}</div></div>
      </section>
      ${v ? `<p class="vf-rodape-info">Criada por ${esc(v.criado_por || '')} em ${new Date(v.criado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · <button type="button" class="vf-link" data-acao="CANCELADA">Cancelar esta visita</button></p>` : ''}
      <footer class="vf-pe"><div id="vf-resumo"></div><button id="vf-salvar"></button></footer>
    </div></div>` : `<div class="vf">
    <h2>Visita técnica</h2>
    <section id="vf-cliente"></section>
    <dl class="vf-dados">
      <dt>Situação</dt><dd><span class="tag ${vtSit(v)[1]}">${vtSit(v)[0]}</span></dd>
      <dt>Visita</dt><dd>${esc(VT_TIPOS[v.tipo] || v.tipo)}${v.data ? ' · ' + dataBR(v.data) : ''}${v.tecnico ? ' · ' + esc(v.tecnico) : ''}</dd>
      ${f.equipamentos.length ? `<dt>Equipamentos</dt><dd>${f.equipamentos.map((e) => vtEquipHtml(e) + (e.codbem ? ` <span class="chip">${esc(e.codbem)}</span>` : '')).join('<br>')}</dd>` : ''}
      ${v.defeito ? `<dt>Problema</dt><dd>${esc(v.defeito)}</dd>` : ''}
      ${v.solucao ? `<dt>O que foi feito</dt><dd>${esc(v.solucao)}</dd>` : ''}
      ${(v.fotos || []).length ? `<dt>Fotos</dt><dd class="vf-fotos" id="vf-fotos">Carregando…</dd>` : ''}
      ${v.peca_levada ? `<dt>Peça levada</dt><dd>${esc(v.peca_levada.peca)} para ${esc(v.peca_levada.empresa)}${v.peca_levada.previsao ? '\nPrevisão ' + dataBR(v.peca_levada.previsao) : ''}\n${{ NO_TERCEIRO: 'Ainda em conserto', VOLTOU: 'Pronta para instalar', INSTALADA: 'Instalada', ENCERRADA: 'Encerrada' }[v.peca_levada.situacao]} <button type="button" class="vf-link" data-ir="${v.peca_levada.retorno_id}">Ver retorno</button></dd>` : ''}
      ${v.origem_id ? `<dt>Peça instalada</dt><dd>${esc(v.peca_instalar?.peca || '')} <button type="button" class="vf-link" data-ir="${v.origem_id}">Ver primeira visita</button></dd>` : ''}
      ${v.concluido_por ? `<dt>${v.parcial ? 'Registrada por' : 'Concluída por'}</dt><dd>${esc(v.concluido_por)} em ${new Date(v.concluido_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</dd>` : ''}
    </dl></div>`)
  $('co-gaveta').classList.add('estreita')
  if ($('vf-fotos')) sb.storage.from('visitas-fotos').createSignedUrls(v.fotos, 3600).then(({ data }) => {
    const box = $('vf-fotos'); if (!box) return
    box.innerHTML = (data || []).filter((x) => x.signedUrl).map((x) => `<a href="${esc(x.signedUrl)}" target="_blank" rel="noopener"><img src="${esc(x.signedUrl)}" alt="Foto do conserto"></a>`).join('') || 'Não foi possível abrir as fotos.'
  })

  document.querySelectorAll('.vf [data-ir]').forEach((b) => b.addEventListener('click', () => vtAbrirVisita(Number(b.dataset.ir))))
  $('vf-voltou')?.addEventListener('click', () => vtPecaVoltou(v.peca_instalar.id, v.id))

  // ----- cliente -----
  const cartaoCliente = () => {
    $('vf-cliente').innerHTML = `<div class="vf-cli"><div><b>${esc(f.nome)}</b><span>${[cod() ? 'cód. ' + cod() : '', f.endereco].filter(Boolean).map(esc).join(' · ')}</span></div>
      ${v ? '' : '<button type="button" class="vf-link" id="vf-trocar">Trocar</button>'}</div>`
    const t = $('vf-trocar'); if (t) t.addEventListener('click', buscaCliente)
  }
  const escolher = (p) => {
    const c = vt.clientes.find((x) => x.id === p.cliente_id)
    if (p.cliente_id !== f.cliente_id || p.codparc !== f.codparc) { f.equipamentos = []; $('vf-fora').value = '' }
    f.cliente_id = p.cliente_id; f.codparc = p.codparc; f.nome = p.nome; f.endereco = c?.endereco || ''
    cartaoCliente(); $('vf-corpo').classList.remove('oculto'); equipamentos(); pe()
  }
  function buscaCliente() {
    $('vf-corpo').classList.add('oculto')
    $('vf-cliente').innerHTML = `<h4>Qual cliente?</h4><input type="search" id="vtf-busca" aria-label="Buscar cliente" placeholder="Digite o nome ou o código" autocomplete="off"><div id="vtf-res" class="vf-lista"></div>`
    const inp = $('vtf-busca'); let tmr, vez = 0, todos = []
    setTimeout(() => inp.focus(), 60)
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && todos.length) { ev.preventDefault(); escolher(todos[0]) } })
    inp.addEventListener('input', () => {
      clearTimeout(tmr)
      tmr = setTimeout(async () => {
        const n = ++vez, termo = inp.value.trim().toUpperCase()
        const box = $('vtf-res')
        if (termo.length < 2) { todos = []; if (box) box.innerHTML = ''; return }
        const locais = vt.clientes.filter((c) => String(c.nome).toUpperCase().includes(termo) || String(c.codparc) === termo)
          .sort((a, b) => !String(a.nome).toUpperCase().startsWith(termo) - !String(b.nome).toUpperCase().startsWith(termo)).slice(0, 8)
          .map((c) => ({ cliente_id: c.id, codparc: c.codparc, nome: c.nome, info: c.endereco }))
        const sk = locais.length < 5 ? ((await sb.rpc('cmd_buscar_parceiro', { p_termo: termo })).data || []).filter((p) => !locais.some((l) => l.codparc === p.codparc))
          .slice(0, 6).map((p) => ({ cliente_id: p.cliente_id || null, codparc: p.codparc, nome: p.nome, info: 'sem equipamento registrado' })) : []
        if (n !== vez || !$('vtf-res')) return
        todos = [...locais, ...sk]
        $('vtf-res').innerHTML = todos.map((p, k) => `<button type="button" class="vf-item" data-k="${k}"><span><b>${esc(p.nome)}</b><small>${[p.codparc ? 'cód. ' + p.codparc : '', p.info].filter(Boolean).map(esc).join(' · ')}</small></span></button>`).join('') || '<p class="sutil">Nenhum cliente encontrado.</p>'
        $('vtf-res').querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => escolher(todos[Number(b.dataset.k)])))
      }, 200)
    })
  }
  if (temCliente()) cartaoCliente(); else buscaCliente()
  if (!aberta) return

  // ----- equipamentos -----
  const nomeEq = (e) => String(e.descricao || '').trim().replace(/\s+/g, ' ').toUpperCase()
  const mesmo = (e, o) => (e.externo || o.externo ? !!e.externo === !!o.externo && nomeEq(e) === nomeEq(o) : e.codprod === o.codprod && (e.codbem || null) === (o.codbem || null))
  async function equipamentos() {
    const box = $('vf-equip'), cli = f.cliente_id
    if (!temCliente()) return
    const c = vt.clientes.find((x) => x.id === cli)
    const [{ data: bens }, { data: antes }] = cli ? await Promise.all([
      sb.from('cmd_v_bens').select('codprod, codbem, produto').eq('cliente_id', cli).eq('situacao', 'CLIENTE').order('codbem'),
      sb.from('cmd_v_visitas').select('equipamentos').eq('cliente_id', cli).order('id', { ascending: false }).limit(60), // da loja já atendidos: ficam prontos para marcar
    ]) : [{ data: [] }, { data: [] }]
    if (cli !== f.cliente_id || !box.isConnected) return
    const ops = [
      ...(bens || []).map((b) => ({ codprod: b.codprod, codbem: b.codbem, descricao: b.produto })),
      ...(c?.itens || []).filter((i) => !(bens || []).some((b) => b.codprod === i.codprod)).sort((a, b) => a.qtd - b.qtd).map((i) => ({ codprod: i.codprod, codbem: null, descricao: i.produto, qtd: i.qtd })),
    ]
    for (const e of (antes || []).flatMap((x) => x.equipamentos || [])) if (e.externo && !ops.some((o) => mesmo(e, o))) ops.push({ codprod: null, codbem: null, descricao: e.descricao, externo: true })
    f.equipamentos.forEach((e) => { if (!ops.some((o) => mesmo(e, o))) ops.unshift(e) })
    ops.sort((a, b) => f.equipamentos.some((e) => mesmo(e, b)) - f.equipamentos.some((e) => mesmo(e, a)))
    const curto = ops.length > 6 ? Math.max(5, f.equipamentos.length) : ops.length
    box.innerHTML = ops.map((o, k) => `<button type="button" class="vf-item marca ${k >= curto ? 'oculto' : ''}" data-k="${k}" aria-pressed="${f.equipamentos.some((e) => mesmo(e, o))}"><i></i><span><b>${esc(o.descricao)}</b>
      <small>${o.externo ? 'Da loja, não é da Pannemix' : o.codbem ? 'Plaqueta ' + esc(o.codbem) : o.qtd ? `${num(o.qtd)} no cliente` : ''}</small></span></button>`).join('') || '<p class="sutil">Nenhum equipamento da Pannemix neste cliente. Escreva abaixo o equipamento da loja.</p>'
    if (curto < ops.length) {
      box.insertAdjacentHTML('beforeend', `<button type="button" class="vf-link" id="vf-mais">Ver todos os ${ops.length} equipamentos</button>`)
      $('vf-mais').addEventListener('click', (ev) => { box.querySelectorAll('.oculto').forEach((x) => x.classList.remove('oculto')); ev.currentTarget.remove() })
    }
    box.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => {
      const o = ops[Number(b.dataset.k)], liga = b.getAttribute('aria-pressed') !== 'true'
      b.setAttribute('aria-pressed', liga)
      f.equipamentos = f.equipamentos.filter((e) => !mesmo(e, o))
      if (liga) f.equipamentos.push({ codprod: o.codprod, codbem: o.codbem, descricao: o.descricao, ...(o.externo ? { externo: true } : {}) })
    }))
  }
  equipamentos()
  const addFora = () => {
    const i = $('vf-fora'), novo = { codprod: null, codbem: null, descricao: i.value.trim().replace(/\s+/g, ' '), externo: true }
    if (!novo.descricao) return false
    if (!f.equipamentos.some((e) => mesmo(e, novo))) f.equipamentos.push(novo)
    i.value = ''; return true
  }
  $('vf-fora-ok').addEventListener('click', () => { if (addFora()) equipamentos(); $('vf-fora').focus() })
  $('vf-fora').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); if (addFora()) equipamentos() } })

  // ----- problema -----
  const txt = $('vf-defeito')
  const linhas = () => txt.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
  const pintarDefeitos = () => document.querySelectorAll('#vf-defeitos button').forEach((b) => b.setAttribute('aria-pressed', linhas().includes(b.dataset.d)))
  document.querySelectorAll('#vf-defeitos button').forEach((b) => b.addEventListener('click', () => {
    const d = b.dataset.d
    if (linhas().includes(d)) txt.value = txt.value.split('\n').map((l) => l.split(',').map((x) => x.trim()).filter((x) => x && x !== d).join(', ')).filter(Boolean).join('\n')
    else txt.value = txt.value.trim() ? `${txt.value.trim()}, ${d}` : d
    pintarDefeitos()
  }))
  txt.addEventListener('input', pintarDefeitos); pintarDefeitos()

  // ----- dia e técnico -----
  const tecs = vt.tecnicos.filter((t) => t.ativo || t.id === v?.tecnico_id)
  const carga = (d, t) => vtVisitasDia(d, t).filter((x) => x.id !== v?.id && !['CANCELADA', 'NAO_REALIZADA'].includes(x.status)).length
  const nomeDia = (d) => (d === vtHoje() ? 'Hoje' : d === vtSomar(vtHoje(), 1) ? 'Amanhã' : VT_DIAS[vtDow(d)])
  function dias() {
    const l = []
    for (let d = vtHoje(), k = 0; l.length < 6 && k < 30; d = vtSomar(d, 1), k++) if (vt.dias.includes(vtDow(d))) l.push(d)
    if (f.data && !l.includes(f.data)) l.unshift(f.data)
    $('vf-dias').innerHTML = `<button type="button" data-dia="" aria-pressed="${!f.data}"><b>Sem data</b><small>ver depois</small></button>`
      + l.map((d) => `<button type="button" data-dia="${d}" aria-pressed="${f.data === d}"><b>${nomeDia(d)}</b><small>${d.slice(8)}/${d.slice(5, 7)}</small></button>`).join('')
      + '<button type="button" data-dia="outra" aria-pressed="false"><b>Outra</b><small>data</small></button>'
    document.querySelectorAll('#vf-dias button').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.dia === 'outra') { const i = $('vf-data'); i.classList.remove('oculto'); i.focus(); try { i.showPicker() } catch { /* navegador sem seletor */ } return }
      $('vf-data').classList.add('oculto'); marcarDia(b.dataset.dia || null)
    }))
  }
  function marcarDia(d) {
    f.data = d
    // sugere o técnico mais livre no dia
    if (d && !f.tec && tecs.length) f.tec = [...tecs].sort((a, b) => carga(d, a.id) - carga(d, b.id))[0].id
    dias(); quem(); pe()
  }
  function quem() {
    const box = $('vf-quem')
    if (!f.data) { box.innerHTML = ''; return }
    const n = f.tec ? carga(f.data, f.tec) : 0
    box.innerHTML = `<h4>Quem vai?</h4><div class="vf-tecs">${tecs.map((t) => {
      const c = carga(f.data, t.id)
      return `<button type="button" data-t="${t.id}" aria-pressed="${f.tec === t.id}" style="--cor:${esc(t.cor)}"><i></i><span><b>${esc(t.nome)}</b><small>${c === 0 ? 'dia livre' : c >= vt.maxDia ? `dia cheio (${c} visitas)` : `${c} de ${vt.maxDia} visitas`}</small></span></button>`
    }).join('')}</div>
    ${n >= vt.maxDia ? `<p class="vf-alerta">Este técnico já está com o dia cheio. Dá para agendar mesmo assim.</p>` : ''}
    ${!vt.dias.includes(vtDow(f.data)) ? `<p class="vf-alerta">${dataBR(f.data)} é ${VT_DIAS_LONGO[vtDow(f.data)]}, fora dos dias de visita.</p>` : ''}`
    box.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => { f.tec = Number(b.dataset.t); quem(); pe() }))
  }
  $('vf-data').addEventListener('change', (ev) => { if (ev.target.value) { ev.target.classList.add('oculto'); marcarDia(ev.target.value) } })

  // ----- prioridade e tipo -----
  for (const [id, campo] of [['vf-prio', 'prioridade'], ['vf-tipo', 'tipo']]) {
    const bs = [...document.querySelectorAll(`#${id} button`)]
    const pintar = () => bs.forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === f[campo]))
    bs.forEach((b) => b.addEventListener('click', () => { f[campo] = b.dataset.v; pintar() })); pintar()
  }

  // ----- rodapé -----
  function pe() {
    const t = tecs.find((x) => x.id === f.tec)
    $('vf-resumo').innerHTML = f.data ? `<b>${esc(t?.nome || '')}</b><span>${nomeDia(f.data)}, ${dataBR(f.data)}</span>` : '<b>Sem data</b><span>fica em Demandas para agendar depois</span>'
    $('vf-salvar').textContent = v ? 'Salvar' : f.data ? 'Agendar visita' : 'Salvar em Demandas'
  }
  dias(); quem(); pe()

  $('vf-salvar').addEventListener('click', async (ev) => {
    const bt = ev.currentTarget
    if (addFora()) equipamentos() // escreveu e não tocou em Adicionar
    if (!f.equipamentos.length && !txt.value.trim()) { txt.focus(); return aviso('Marque o equipamento ou descreva o problema.') }
    if (f.data && !f.tec) return aviso('Escolha quem vai.')
    bt.disabled = true
    const { error } = await sb.rpc('cmd_visita_salvar', { p: {
      id: v?.id || null, cliente_id: f.cliente_id, codparc: f.codparc, tipo: f.tipo, prioridade: f.prioridade,
      tecnico_id: f.data ? f.tec : null, data: f.data, equipamentos: f.equipamentos, defeito: txt.value,
    } })
    bt.disabled = false
    if (error) return vtErro(error)
    aviso(v ? 'Visita salva.' : f.data ? 'Visita agendada.' : 'Visita salva em Demandas.')
    coFecharGaveta()
    await vtRecarregarDados()
  })

  // ----- concluir / não foi feita / cancelar -----
  if (!v) return
  const textos = {
    CONCLUIDA: ['O que foi feito?', 'Ex.: trocado o termostato', 'Concluir visita', 'Visita concluída.', false],
    PENDENTE: ['Por que não foi feita?', 'Ex.: loja fechada. A visita volta para Demandas.', 'Devolver para Demandas', 'Visita voltou para Demandas.', true],
    CANCELADA: ['Por que cancelar?', 'Ex.: cliente resolveu sozinho', 'Cancelar visita', 'Visita cancelada.', true],
  }
  document.querySelectorAll('.vf [data-acao]').forEach((b) => b.addEventListener('click', () => {
    const s = b.dataset.acao, [tit, ex, botao, feito, exige] = textos[s]
    $('vf-motivo').innerHTML = `<div class="vf-motivo"><h4>${tit}</h4><textarea id="vf-mot" rows="2" aria-label="${tit}" placeholder="${ex}"></textarea>
      <div><button type="button" class="secundario" id="vf-mot-nao">Fechar</button><button type="button" id="vf-mot-ok">${botao}</button></div></div>`
    $('vf-motivo').scrollIntoView({ block: 'center' }); $('vf-mot').focus()
    $('vf-mot-nao').addEventListener('click', () => { $('vf-motivo').innerHTML = '' })
    $('vf-mot-ok').addEventListener('click', async (ev) => {
      const bt = ev.currentTarget, m = $('vf-mot').value.trim()
      if (exige && !m) { $('vf-mot').focus(); return aviso('Informe o motivo.') }
      bt.disabled = true
      const { error } = await sb.rpc('cmd_visita_status', { p_id: v.id, p_status: s, p_texto: m })
      bt.disabled = false
      if (error) return vtErro(error)
      coFecharGaveta(); await vtRecarregarDados(); aviso(feito)
    })
  }))
  $('vf-parcial').addEventListener('click', () => {
    const empresas = [...new Set(vt.visitas.flatMap((x) => [x.peca_levada?.empresa, x.peca_instalar?.empresa]).filter(Boolean))].sort()
    $('vf-motivo').innerHTML = `<div class="vf-motivo"><h4>Levar peça para conserto</h4><p class="sutil">Esta visita é encerrada como parcial e um retorno fica aberto para instalar a peça.</p>
      <label>Peça levada <input id="vf-pc" autocomplete="off" placeholder="Ex.: compressor"></label>
      <label>Empresa que vai consertar <input id="vf-emp" list="vf-emps" autocomplete="off" placeholder="Nome da empresa"></label><datalist id="vf-emps">${empresas.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
      <label>Previsão de volta <input type="date" id="vf-prev" min="${vtHoje()}"></label>
      <label>O que já foi feito (opcional) <textarea id="vf-ptxt" rows="2"></textarea></label>
      <div><button type="button" class="secundario" id="vf-mot-nao">Fechar</button><button type="button" id="vf-par-ok">Registrar</button></div></div>`
    $('vf-motivo').scrollIntoView({ block: 'center' }); $('vf-pc').focus()
    $('vf-mot-nao').addEventListener('click', () => { $('vf-motivo').innerHTML = '' })
    $('vf-par-ok').addEventListener('click', async (ev) => {
      const bt = ev.currentTarget
      if (!$('vf-pc').value.trim()) { $('vf-pc').focus(); return aviso('Informe a peça levada.') }
      if (!$('vf-emp').value.trim()) { $('vf-emp').focus(); return aviso('Informe a empresa.') }
      bt.disabled = true
      const { error } = await sb.rpc('cmd_visita_parcial', { p_id: v.id, p_texto: $('vf-ptxt').value, p_peca: $('vf-pc').value, p_empresa: $('vf-emp').value, p_previsao: $('vf-prev').value || null })
      bt.disabled = false
      if (error) return vtErro(error)
      coFecharGaveta(); await vtRecarregarDados(); aviso('Registrado. A peça está na aba Peças.')
    })
  })
  $('vf-mapa').addEventListener('click', () => { coFecharGaveta(); vtFocarCliente(v.cliente_id) })
}

// ---------- sugerir escala (distribui as demandas pelos técnicos e dias, por região) ----------
function vtSugerir() {
  const { ini, fim } = vtPeriodo()
  const hoje = vtHoje()
  const tecs = vt.tecnicos.filter((t) => t.ativo && t.base_lat != null && (!vt.filtroTec || String(t.id) === vt.filtroTec))
  if (!tecs.length) return aviso('Nenhum técnico com endereço de saída localizado. Abra o mapa e confira em “Técnicos”.')
  const dias = []
  for (let d = ini < hoje ? vtSomar(hoje, 1) : ini; d <= fim; d = vtSomar(d, 1)) if (vt.dias.includes(vtDow(d))) dias.push(d)
  if (!dias.length) return aviso('Não há dias de visita pela frente neste período.')
  const dem = vt.visitas.filter((v) => v.status === 'PENDENTE' && !vtEspera(v) && v.lat != null && (!v.tecnico_id || tecs.some((t) => t.id === v.tecnico_id)))
  const semGeo = vt.visitas.filter((v) => v.status === 'PENDENTE' && !vtEspera(v) && v.lat == null).length
  if (!dem.length) return aviso(semGeo ? `As ${semGeo} demanda(s) estão em clientes sem localização no mapa.` : 'Não há demandas sem agenda.')
  // centro de partida (média das bases) e ângulo de cada cliente em volta dele: varredura em leque agrupa clientes vizinhos
  const cx = tecs.reduce((s, t) => s + Number(t.base_lat), 0) / tecs.length
  const cy = tecs.reduce((s, t) => s + Number(t.base_lng), 0) / tecs.length
  const ang = (v) => Math.atan2(Number(v.lat) - cx, Number(v.lng) - cy)
  const peso = { URGENTE: 0, ALTA: 1, NORMAL: 2 }
  const ordenadas = [...dem].sort((a, b) => peso[a.prioridade] - peso[b.prioridade] || ang(a) - ang(b))
  // vagas por técnico e dia (o que já está agendado ocupa vaga)
  const vagas = new Map()
  for (const d of dias) for (const t of tecs) vagas.set(`${t.id}|${d}`, Math.max(0, vt.maxDia - vtVisitasDia(d, t.id).length))
  const slots = []
  for (const d of dias) for (const t of tecs) slots.push({ tec: t.id, data: d })
  const proposta = []
  const urgentes = ordenadas.filter((v) => v.prioridade !== 'NORMAL')
  const normais = ordenadas.filter((v) => v.prioridade === 'NORMAL')
  const alocar = (v) => {
    for (const s of slots) {
      if (v.tecnico_id && v.tecnico_id !== s.tec) continue
      const k = `${s.tec}|${s.data}`
      if (vagas.get(k) > 0) { vagas.set(k, vagas.get(k) - 1); proposta.push({ id: v.id, tecnico_id: s.tec, data: s.data, v }); return true }
    }
    return false
  }
  urgentes.forEach(alocar)
  // normais: blocos contíguos no leque vão para o mesmo técnico/dia
  normais.forEach(alocar)
  const sobra = dem.length - proposta.length
  vt.proposta = proposta
  const porSlot = slots.map((s) => ({ ...s, itens: proposta.filter((p) => p.tecnico_id === s.tec && p.data === s.data) })).filter((s) => s.itens.length)
  coAbrirGaveta(`
    <h2>Escala sugerida</h2>
    <p class="sutil">${num(proposta.length)} de ${num(dem.length)} demanda(s) distribuída(s) entre ${tecs.map((t) => esc(t.nome)).join(' e ')},
      até ${vt.maxDia} visitas por técnico/dia, agrupando clientes da mesma região. Urgentes e de prioridade alta entram primeiro.
      ${sobra ? `<br><b>${sobra} ficaram sem vaga</b> neste período: avance para o próximo ou aumente o limite.` : ''}
      ${semGeo ? `<br>${semGeo} demanda(s) em clientes sem localização não entram na sugestão.` : ''}</p>
    ${porSlot.map((s) => { const t = vt.tecnicos.find((x) => x.id === s.tec); return `<div class="vt-sug" style="--cor:${esc(t.cor)}">
      <div class="vt-rota-cab"><span class="vt-ponto"></span><b>${esc(t.nome)}</b> · ${VT_DIAS_LONGO[vtDow(s.data)]}, ${dataBR(s.data)} <span class="sutil">(${s.itens.length + vtVisitasDia(s.data, s.tec).length} no dia)</span></div>
      <div class="sutil">${s.itens.map((p) => esc(p.v.cliente) + (p.v.prioridade !== 'NORMAL' ? ' ⚑' : '')).join(' · ')}</div></div>` }).join('')}
    <div class="linha-botoes ut-acoes"><button id="vt-sug-ok">Confirmar escala</button></div>`)
  $('vt-sug-ok').addEventListener('click', async (ev) => {
    ev.target.disabled = true
    try {
      const { error } = await sb.rpc('cmd_visitas_agendar', { p: proposta.map((p) => ({ id: p.id, tecnico_id: p.tecnico_id, data: p.data })) })
      if (error) throw error
      await vtRecarregarDados()
      coFecharGaveta()
      aviso(`Escala confirmada: ${proposta.length} visita(s) agendadas. As rotas estão sendo calculadas.`, 7000)
    } catch (e) { vtErro(e); ev.target.disabled = false }
  })
}

// ---------- técnicos ----------
function vtTecnicos() {
  coAbrirGaveta(`
    <h2>Técnicos de conserto</h2>
    <p class="sutil">A rota de cada dia sai do endereço de saída do técnico e volta para ele.</p>
    ${vt.tecnicos.map((t) => `<div class="vt-tec-form" data-id="${t.id}">
      <div class="ut-campos">
        <label>Nome <input data-c="nome" value="${esc(t.nome)}" ${vt.aprovador ? '' : 'disabled'}></label>
        <label>Telefone (WhatsApp) <input data-c="telefone" value="${esc(t.telefone || '')}" placeholder="85 9...." ${vt.aprovador ? '' : 'disabled'}></label>
        <label>Cor <input type="color" data-c="cor" value="${esc(t.cor)}" ${vt.aprovador ? '' : 'disabled'}></label>
      </div>
      <label>Endereço de saída <input data-c="base_endereco" value="${esc(t.base_endereco || '')}" ${vt.aprovador ? '' : 'disabled'}></label>
      <label class="check"><input type="checkbox" data-c="ativo" ${t.ativo ? 'checked' : ''} ${vt.aprovador ? '' : 'disabled'}> Ativo</label>
      <span class="sutil">${t.base_lat != null ? 'Saída localizada no mapa.' : 'Saída ainda não localizada (o mapa localiza ao abrir).'}</span>
      ${vt.aprovador ? `<div class="vt-acesso">
        <b>Acesso pelo celular</b> <span class="sutil">${t.tem_pin ? 'PIN definido' + (t.ultimo_acesso ? ' · último acesso ' + new Date(t.ultimo_acesso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ' · ainda não entrou') : 'sem PIN: defina para liberar'}</span>
        <div class="ut-campos">
          <label>Usuário <input data-c="login" value="${esc(t.login || t.nome)}" autocapitalize="characters"></label>
          <label>${t.tem_pin ? 'Novo PIN (deixe vazio para manter)' : 'PIN (4 a 8 números)'} <input data-c="pin" inputmode="numeric" maxlength="8" placeholder="••••"></label>
        </div>
        <div class="linha-botoes"><button type="button" class="secundario" data-enviar-acesso="${t.id}" ${t.telefone ? '' : 'disabled title="Cadastre o telefone"'}>Enviar link pelo WhatsApp</button></div>
      </div>` : ''}
    </div>`).join('')}
    <p class="sutil">Os técnicos entram pelo celular em <a href="${VT_APP_TEC}" target="_blank">${VT_APP_TEC.replace(/^https?:\/\//, '')}</a> com o usuário e o PIN.</p>
    ${vt.aprovador ? `<div class="linha-botoes"><button class="secundario" id="vt-tec-novo">+ Técnico</button></div>
      <h3>Agenda</h3>
      <div class="ut-campos"><label>Máximo de visitas por técnico/dia <input type="number" id="vt-max" min="1" max="20" value="${vt.maxDia}"></label></div>
      <div class="linha-botoes">${[1, 2, 3, 4, 5, 6].map((d) => `<label class="check"><input type="checkbox" data-dia="${d}" ${vt.dias.includes(d) ? 'checked' : ''}> ${VT_DIAS[d]}</label>`).join('')}</div>
      <div class="linha-botoes ut-acoes"><button id="vt-tec-salvar">Salvar</button></div>` : ''}`)
  document.querySelectorAll('[data-enviar-acesso]').forEach((b) => b.addEventListener('click', () => {
    const t = vt.tecnicos.find((x) => x.id === Number(b.dataset.enviarAcesso))
    const el = b.closest('.vt-tec-form')
    const login = el.querySelector('[data-c=login]').value.trim().toUpperCase() || t.login
    const fone = String(t.telefone || '').replace(/\D/g, '')
    const txt = `Olá, ${t.nome}! Sua escala de visitas técnicas da Pannemix fica aqui: ${VT_APP_TEC}\nUsuário: ${login}\nO PIN eu te passo pessoalmente.\nDica: no celular, toque em "Adicionar à tela inicial" para abrir como aplicativo.`
    window.open(`https://wa.me/${fone.length <= 11 ? '55' + fone : fone}?text=${encodeURIComponent(txt)}`, '_blank')
  }))
  const novo = $('vt-tec-novo')
  if (novo) novo.addEventListener('click', async () => {
    const nome = prompt('Nome do técnico:')
    if (!nome) return
    const { error } = await sb.rpc('cmd_tecnico_salvar', { p: { nome, base_endereco: vt.tecnicos[0]?.base_endereco || '' } })
    if (error) return vtErro(error)
    const { data } = await sb.from('cmd_tecnicos_manut').select(VT_TEC_COLS).order('nome'); vt.tecnicos = data || []
    vtTecnicos()
  })
  const salvar = $('vt-tec-salvar')
  if (salvar) salvar.addEventListener('click', async () => {
    salvar.disabled = true
    try {
      for (const el of document.querySelectorAll('.vt-tec-form')) {
        const t = vt.tecnicos.find((x) => x.id === Number(el.dataset.id))
        const g = (c) => el.querySelector(`[data-c=${c}]`)
        const endMudou = g('base_endereco').value.trim() !== (t.base_endereco || '')
        const { error } = await sb.rpc('cmd_tecnico_salvar', { p: { id: t.id, nome: g('nome').value, telefone: g('telefone').value, cor: g('cor').value,
          base_endereco: g('base_endereco').value, base_lat: endMudou ? '' : t.base_lat, base_lng: endMudou ? '' : t.base_lng, ativo: g('ativo').checked } })
        if (error) throw error
        if (endMudou) vt.rotas.filter((r) => r.tecnico_id === t.id).forEach((r) => { r.refazer = true })
        const login = g('login')?.value.trim().toUpperCase()
        const pin = g('pin')?.value.trim()
        if (login && (pin || login !== (t.login || ''))) {
          const r = await sb.rpc('cmd_tecnico_definir_acesso', { p_id: t.id, p_login: login, p_pin: pin || null })
          if (r.error) throw r.error
        }
      }
      const dias = [...document.querySelectorAll('[data-dia]')].filter((c) => c.checked).map((c) => c.dataset.dia).join(',')
      const max = Math.max(1, Math.min(20, Number($('vt-max').value) || 5))
      const r1 = await sb.rpc('cmd_config_salvar_visitas', { p_max: max, p_dias: dias })
      if (r1.error) throw r1.error
      coFecharGaveta()
      vt.carregado = false
      await vtCarregar()
      if (vt.mapa) vtBases()
      aviso('Técnicos e agenda salvos.')
    } catch (e) { vtErro(e) } finally { salvar.disabled = false }
  })
}

// ---------- escalas fixas (visitas recorrentes) ----------
function vtEscalas() {
  const nomeCli = (id) => vt.clientes.find((c) => c.id === id)?.nome || `cliente ${id}`
  const desc = (e) => e.frequencia === 'MENSAL' ? `${e.semana_mes}ª ${VT_DIAS_LONGO[e.dia_semana]} do mês` : `${e.frequencia === 'SEMANAL' ? 'toda' : 'a cada 2 semanas,'} ${VT_DIAS_LONGO[e.dia_semana]}`
  coAbrirGaveta(`
    <h2>Escalas fixas</h2>
    <p class="sutil">Visitas que se repetem (preventivas, limpeza de equipamento, acompanhamento). O sistema cria as visitas das próximas 6 semanas sozinho.</p>
    ${vt.escalas.length ? vt.escalas.map((e) => `<div class="vt-item"><div><b>${esc(nomeCli(e.cliente_id))}</b> · ${esc(VT_TIPOS[e.tipo] || e.tipo)}</div>
      <div class="sutil">${desc(e)} · ${esc(vt.tecnicos.find((t) => t.id === e.tecnico_id)?.nome || 'técnico a definir')}${e.obs ? ' · ' + esc(e.obs) : ''}</div>
      <div class="linha-botoes"><button class="secundario pequeno" data-rem="${e.id}">Encerrar escala</button></div></div>`).join('') : '<p class="sutil">Nenhuma escala fixa.</p>'}
    <h3>Nova escala</h3>
    <label>Cliente <select id="vte-cli"><option value="">Escolha...</option>${vt.clientes.map((c) => `<option value="${c.id}">${esc(c.nome)}</option>`).join('')}</select></label>
    <div class="ut-campos">
      <label>Frequência <select id="vte-freq"><option value="SEMANAL">Semanal</option><option value="QUINZENAL">Quinzenal</option><option value="MENSAL" selected>Mensal</option></select></label>
      <label>Dia <select id="vte-dia">${[1, 2, 3, 4, 5, 6].map((d) => `<option value="${d}">${VT_DIAS_LONGO[d]}</option>`).join('')}</select></label>
      <label>Semana do mês <select id="vte-sem">${[1, 2, 3, 4].map((s) => `<option value="${s}">${s}ª</option>`).join('')}</select></label>
    </div>
    <div class="ut-campos">
      <label>Técnico <select id="vte-tec"><option value="">— a definir —</option>${vt.tecnicos.filter((t) => t.ativo).map((t) => `<option value="${t.id}">${esc(t.nome)}</option>`).join('')}</select></label>
      <label>Tipo <select id="vte-tipo">${Object.entries(VT_TIPOS).map(([k, n]) => `<option value="${k}" ${k === 'PREVENTIVA' ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
    <label>Observação <input id="vte-obs"></label>
    <div class="linha-botoes ut-acoes"><button id="vte-salvar">Criar escala</button></div>`)
  const sinc = () => { $('vte-sem').disabled = $('vte-freq').value !== 'MENSAL' }
  $('vte-freq').addEventListener('change', sinc); sinc()
  $('vte-salvar').addEventListener('click', async () => {
    if (!$('vte-cli').value) return aviso('Escolha o cliente.')
    const { error } = await sb.rpc('cmd_escala_salvar', { p: { cliente_id: $('vte-cli').value, frequencia: $('vte-freq').value, dia_semana: $('vte-dia').value,
      semana_mes: $('vte-freq').value === 'MENSAL' ? $('vte-sem').value : null, tecnico_id: $('vte-tec').value || null, tipo: $('vte-tipo').value, obs: $('vte-obs').value } })
    if (error) return vtErro(error)
    const { data } = await sb.from('cmd_visitas_escala').select('*').eq('ativo', true).order('id'); vt.escalas = data || []
    await vtRecarregarDados()
    aviso('Escala criada e visitas geradas.')
    vtEscalas()
  })
  document.querySelectorAll('[data-rem]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Encerrar esta escala? As visitas futuras dela que ainda não foram feitas saem da agenda.')) return
    const { error } = await sb.rpc('cmd_escala_remover', { p_id: Number(b.dataset.rem) })
    if (error) return vtErro(error)
    const { data } = await sb.from('cmd_visitas_escala').select('*').eq('ativo', true).order('id'); vt.escalas = data || []
    await vtRecarregarDados()
    vtEscalas()
  }))
}

// ---------- aberto por uma notificação ----------
async function vtAbrirPorAviso(p) {
  document.querySelector('.menu button[data-aba="visitas"]').click()
  for (let i = 0; i < 100 && !(vt.carregado && vt.visitas.length + vt.clientes.length); i++) await new Promise((r) => setTimeout(r, 150))
  if (p.get('peca')) { await vtRecarregarDados(); document.querySelector('#vt-subabas [data-vt="pecas"]').click(); document.querySelector(`#vt-pecas [data-peca="${Number(p.get('peca'))}"]`)?.scrollIntoView({ block: 'center' }) }
  else if (p.get('visita')) { await vtRecarregarDados(); const id = Number(p.get('visita')); if (vt.visitas.some((v) => v.id === id)) vtAbrirVisita(id); else aviso('Esta visita não está mais na agenda.') }
}
