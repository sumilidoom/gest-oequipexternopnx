// Central de notificações (escritório e app dos técnicos): sino, lista, preferências e aviso no aparelho.
// Uso: PnxNotif.iniciar({ sb, alvo, app: 'escritorio' | 'tecnico', categorias: {...}, abrir(params), convite })
;(() => {
  const $e = (html) => { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const SINO = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>'
  const iOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const instalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
  const guardar = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch { /* sem armazenamento */ } }
  const lerLocal = (k) => { try { return localStorage.getItem(k) } catch { return null } }
  let c = null, uid = null, lista = [], naoLidas = 0, ultimo = 0, prefs = {}, estado = 'carregando', reg = null, aberto = false, vista = 'lista', titulo = ''

  const quando = (iso) => {
    const d = new Date(iso), s = (Date.now() - d) / 1000
    if (s < 60) return 'agora'
    if (s < 3600) return `há ${Math.floor(s / 60)} min`
    const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    return d.toDateString() === new Date().toDateString() ? `hoje, ${hora}` : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${hora}`
  }
  // Navegador Pannemix com avisos em segundo plano: a página avisos.html dá sinal de vida
  const fundoVivo = () => Date.now() - Number(lerLocal('pn-fundo') || 0) < 120000
  const params = (url) => new URLSearchParams(String(url || '').replace(/^#/, ''))

  async function carregar(avisarNovas) {
    const { data, error } = await c.sb.from('cmd_notificacoes').select('id, categoria, titulo, corpo, url, criado_em, lida_em').order('id', { ascending: false }).limit(60)
    if (error) return
    const { count } = await c.sb.from('cmd_notificacoes').select('id', { count: 'exact', head: true }).is('lida_em', null)
    const novas = avisarNovas ? data.filter((n) => n.id > ultimo && !n.lida_em) : []
    lista = data; naoLidas = count || 0; ultimo = Math.max(ultimo, data[0]?.id || 0)
    if (novas.length) chegou(novas)
    desenhar()
  }
  function chegou(novas) {
    if (document.hasFocus()) guardar('pn-visto', String(Math.max(Number(lerLocal('pn-visto') || 0), ...novas.map((n) => n.id))))
    const n = novas[0]
    const t = $e(`<button class="pn-toast" type="button"><b>${esc(novas.length > 1 ? `${novas.length} avisos novos` : n.titulo)}</b><span>${esc(novas.length > 1 ? novas.map((x) => x.titulo).slice(0, 3).join(' · ') : n.corpo)}</span></button>`)
    t.addEventListener('click', () => { t.remove(); novas.length > 1 ? abrirPainel(true) : ir(n) })
    document.querySelectorAll('.pn-toast').forEach((x) => x.remove())
    document.body.appendChild(t); setTimeout(() => t.remove(), 9000)
    // sem push neste navegador (ex.: Navegador Pannemix): o próprio sistema mostra o aviso enquanto está aberto
    if (estado === 'local' && !fundoVivo() && !document.hasFocus()) for (const x of novas.slice(0, 3)) try { const w = new Notification(x.titulo, { body: x.corpo, icon: 'icones/icone-192.png', tag: 'cmd-' + x.id }); w.onclick = () => { window.focus(); w.close(); ir(x) } } catch { /* navegador sem suporte */ }
  }
  async function ler(ids) {
    const agora = new Date().toISOString()
    lista.forEach((n) => { if (!n.lida_em && (!ids || ids.includes(n.id))) { n.lida_em = agora; naoLidas = Math.max(0, naoLidas - 1) } })
    if (!ids) naoLidas = 0
    desenhar()
    await c.sb.rpc('cmd_notif_ler', { p_ids: ids || null })
  }
  function ir(n) { abrirPainel(false); if (!n.lida_em) ler([n.id]); if (n.url) c.abrir(params(n.url)) }

  // ---------- aparelho ----------
  const temPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  async function registrar() {
    reg = await navigator.serviceWorker.register('sw.js?app=' + c.app, { scope: c.app === 'tecnico' ? './tecnico' : './' })
    if (!reg.active) await new Promise((ok, erro) => {
      const w = reg.installing || reg.waiting; const t = setTimeout(() => erro(new Error('o navegador não ativou as notificações')), 10000)
      w?.addEventListener('statechange', () => { if (w.state === 'activated') { clearTimeout(t); ok() } })
    })
  }
  const nomeAparelho = () => {
    const u = navigator.userAgent
    const s = /android/i.test(u) ? 'Android' : iOS ? 'iPhone/iPad' : /windows/i.test(u) ? 'Windows' : /linux/i.test(u) ? 'Linux' : /mac/i.test(u) ? 'Mac' : 'Outro'
    const n = /electron/i.test(u) ? 'Navegador Pannemix' : /edg/i.test(u) ? 'Edge' : /firefox/i.test(u) ? 'Firefox' : /chrome|crios/i.test(u) ? 'Chrome' : 'Safari'
    return `${n} · ${s}`
  }
  async function inscrever() {
    await registrar()
    const { data: k, error } = await c.sb.functions.invoke('cmd-notificar', { body: { acao: 'chave' } })
    if (error || !k?.chave) throw new Error('servidor')
    const b = atob(k.chave.replace(/-/g, '+').replace(/_/g, '/')), chave = Uint8Array.from(b, (x) => x.charCodeAt(0))
    let s = await reg.pushManager.getSubscription()
    // chave antiga: refaz a inscrição
    if (s?.options?.applicationServerKey && String(new Uint8Array(s.options.applicationServerKey)) !== String(chave)) { await s.unsubscribe(); s = null }
    if (!s) s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chave })
    const j = s.toJSON()
    const { error: e2 } = await c.sb.rpc('cmd_notif_aparelho_salvar', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_aparelho: nomeAparelho() })
    if (e2) throw new Error('servidor')
  }
  async function verEstado() {
    if (!('Notification' in window)) { estado = iOS && !instalado() ? 'ios' : 'sem'; return }
    if (Notification.permission === 'denied') { estado = 'bloqueado'; return }
    if (Notification.permission === 'default' || lerLocal('pn-desligado-' + c.app)) { estado = 'desligado'; return }
    if (fundoVivo()) { estado = 'fundo'; return }
    if (!temPush()) { estado = 'local'; return }
    try { await inscrever(); estado = 'ligado' } catch (e) { estado = e.message === 'servidor' ? 'falha' : 'local' }
  }
  async function ativar(bt) {
    if (bt) { bt.disabled = true; bt.textContent = 'Ativando…' }
    guardar('pn-desligado-' + c.app, null)
    try { if (Notification.permission === 'default') await Notification.requestPermission() } catch { /* segue para o estado */ }
    await verEstado()
    if (estado === 'local' && c.app === 'escritorio') await ligarFundo()
    desenhar(); convite()
    if (['ligado', 'local', 'fundo'].includes(estado)) await c.sb.rpc('cmd_notif_teste')
  }
  // pede ao Navegador Pannemix para continuar avisando depois de fechar a janela
  async function ligarFundo() {
    window.open(new URL('avisos.html?ligar=1', location.href).href, '_blank')
    for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 1000)); if (fundoVivo()) { estado = 'fundo'; return } }
  }
  async function desligar(manual) {
    if (manual && estado === 'fundo') { window.open(new URL('avisos.html?desligar=1', location.href).href, '_blank'); guardar('pn-fundo', null) }
    try { const s = await reg?.pushManager?.getSubscription(); if (s) { await c.sb.rpc('cmd_notif_aparelho_desligar', { p_endpoint: s.endpoint }); await s.unsubscribe() } } catch { /* já desligado */ }
  }
  const AVISO = {
    desligado: ['Receba os avisos neste aparelho', 'Mesmo com o sistema fechado.', 'Ativar notificações'],
    ios: ['No iPhone, instale primeiro', 'Toque em Compartilhar, depois em “Adicionar à Tela de Início”. Abra pelo ícone novo e ative aqui.', ''],
    bloqueado: ['Notificações bloqueadas', 'Toque no cadeado ao lado do endereço do site, libere as notificações e recarregue a página.', ''],
    local: ['Este computador só avisa com o sistema aberto', 'Ligue para receber também com a janela fechada.', 'Avisar com a janela fechada'],
    falha: ['Não deu para ativar agora', 'O servidor não respondeu.', 'Tentar de novo'],
    sem: ['Este navegador não tem notificações', 'Use o Chrome ou o Edge atualizado. A lista aqui continua funcionando.', ''],
  }
  const blocoAviso = (e) => { const a = AVISO[e]; return a ? `<div class="pn-ativar"><div><b>${a[0]}</b><span>${a[1]}</span></div>${a[2] ? `<button type="button" data-pn="ativar">${a[2]}</button>` : ''}</div>` : '' }
  // convite na tela principal, até ativar ou dispensar por 7 dias
  function convite() {
    if (!c.convite) return
    const mostrar = ['desligado', 'ios', 'local'].includes(estado) && Date.now() - Number(lerLocal('pn-convite') || 0) > 7 * 864e5
    c.convite.innerHTML = mostrar ? `<div class="pn-convite">${blocoAviso(estado)}<button type="button" class="pn-x" data-pn="depois" aria-label="Agora não">✕</button></div>` : ''
    c.convite.querySelector('[data-pn=ativar]')?.addEventListener('click', (ev) => ativar(ev.currentTarget))
    c.convite.querySelector('[data-pn=depois]')?.addEventListener('click', () => { guardar('pn-convite', String(Date.now())); convite() })
  }

  // ---------- desenho ----------
  function abrirPainel(v) { aberto = v; if (v) vista = 'lista'; desenhar(); c.alvo.querySelector('.pn-sino').setAttribute('aria-expanded', v) }
  function desenhar() {
    const s = c.alvo.querySelector('.pn-qtd'); s.textContent = naoLidas > 99 ? '99+' : naoLidas || ''
    c.alvo.querySelector('.pn-sino').setAttribute('aria-label', naoLidas ? `Notificações, ${naoLidas} não lidas` : 'Notificações')
    document.title = (naoLidas ? `(${naoLidas}) ` : '') + titulo
    try { naoLidas ? navigator.setAppBadge?.(naoLidas) : navigator.clearAppBadge?.() } catch { /* sem selo */ }
    const p = document.getElementById('pn-painel'); p.classList.toggle('oculto', !aberto); document.getElementById('pn-fundo').classList.toggle('oculto', !aberto)
    if (!aberto) return
    const topo = p.querySelector('.pn-corpo')?.scrollTop || 0
    if (vista === 'prefs') {
      p.innerHTML = `<header><button type="button" class="pn-link" data-pn="voltar">‹ Voltar</button><b>O que avisar no aparelho</b><button type="button" class="pn-x" data-pn="fechar" aria-label="Fechar">✕</button></header>
        <div class="pn-corpo">${blocoAviso(estado)}${Object.entries(c.categorias).map(([k, [n, d]]) => `<label class="pn-pref"><span><b>${esc(n)}</b><small>${esc(d)}</small></span><input type="checkbox" role="switch" data-cat="${k}" ${prefs[k] === false ? '' : 'checked'}></label>`).join('')}
        <p class="pn-nota">O que você desligar continua aparecendo na lista do sino.</p>
        ${['ligado', 'local', 'fundo'].includes(estado) ? '<div class="pn-bts"><button type="button" class="pn-sec" data-pn="teste">Enviar um teste</button><button type="button" class="pn-sec" data-pn="desligar">Desativar neste aparelho</button></div>' : ''}</div>`
    } else {
      p.innerHTML = `<header><b>Notificações</b>${naoLidas ? '<button type="button" class="pn-link" data-pn="todas">Ler todas</button>' : ''}<button type="button" class="pn-link" data-pn="prefs">Ajustes</button><button type="button" class="pn-x" data-pn="fechar" aria-label="Fechar">✕</button></header>
        <div class="pn-corpo">${blocoAviso(estado)}${lista.map((n) => `<button type="button" class="pn-item ${n.lida_em ? '' : 'nova'}" data-n="${n.id}"><i></i><span><b>${esc(n.titulo)}</b>${n.corpo ? `<span>${esc(n.corpo)}</span>` : ''}<small>${quando(n.criado_em)}</small></span></button>`).join('') || '<p class="pn-vazio">Nenhum aviso ainda.</p>'}</div>`
    }
    p.querySelector('.pn-corpo').scrollTop = topo
    p.querySelectorAll('[data-n]').forEach((b) => b.addEventListener('click', () => ir(lista.find((n) => n.id === Number(b.dataset.n)))))
    p.querySelectorAll('[data-cat]').forEach((i) => i.addEventListener('change', async () => {
      prefs[i.dataset.cat] = i.checked
      const { error } = await c.sb.rpc('cmd_notif_pref', { p_categoria: i.dataset.cat, p_push: i.checked })
      if (error) { prefs[i.dataset.cat] = !i.checked; i.checked = !i.checked }
    }))
    const acao = { ativar: (b) => ativar(b), fechar: () => abrirPainel(false), voltar: () => { vista = 'lista'; desenhar() }, prefs: () => { vista = 'prefs'; desenhar() }, todas: () => ler(null),
      teste: async (b) => { b.disabled = true; await c.sb.rpc('cmd_notif_teste'); b.textContent = 'Teste enviado' },
      desligar: async () => { guardar('pn-desligado-' + c.app, '1'); await desligar(true); estado = 'desligado'; desenhar() } }
    p.querySelectorAll('[data-pn]').forEach((b) => b.addEventListener('click', () => acao[b.dataset.pn](b)))
  }

  window.PnxNotif = {
    async iniciar(cfg) {
      c = cfg; titulo = document.title
      uid = (await c.sb.auth.getSession()).data.session?.user?.id
      c.alvo.innerHTML = `<button type="button" class="pn-sino" aria-haspopup="dialog" aria-expanded="false">${SINO}<span class="pn-qtd"></span></button>`
      document.body.append($e('<div id="pn-fundo" class="oculto"></div>'), $e('<section id="pn-painel" class="oculto" role="dialog" aria-label="Notificações"></section>'))
      c.alvo.firstChild.addEventListener('click', () => { abrirPainel(!aberto); if (aberto) carregar(false) })
      document.getElementById('pn-fundo').addEventListener('click', () => abrirPainel(false))
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && aberto) abrirPainel(false) })
      navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.tipo !== 'cmd-abrir') return; if (e.data.id) ler([e.data.id]); if (e.data.url) c.abrir(params(e.data.url)); carregar(false) })
      const { data: pf } = await c.sb.from('cmd_notif_prefs').select('categoria, push'); (pf || []).forEach((x) => { prefs[x.categoria] = x.push })
      await carregar(false)
      // na hora pelo Realtime; a conferência a cada minuto cobre queda de conexão
      let tmr; const puxar = () => { clearTimeout(tmr); tmr = setTimeout(() => carregar(true), 400) }
      c.sb.channel('cmd-notif-' + uid).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'cmd_notificacoes', filter: 'user_id=eq.' + uid }, puxar).subscribe()
      setInterval(() => carregar(true), 60000)
      document.addEventListener('visibilitychange', () => { if (!document.hidden) carregar(true) })
      const doFundo = () => { let a = null; try { a = JSON.parse(lerLocal('pn-abrir')) } catch { /* vazio */ } if (!a || Date.now() - a.em > 60000) return; guardar('pn-abrir', null); if (a.id) ler([a.id]); if (a.url) c.abrir(params(a.url)); else if (a.painel) abrirPainel(true) }
      if (c.app === 'escritorio') { addEventListener('storage', (e) => { if (e.key === 'pn-abrir' && e.newValue) doFundo() }); doFundo() }
      if (location.hash.includes('=')) { const h = location.hash; history.replaceState(null, '', location.pathname + location.search); c.abrir(params(h)) }
      await verEstado(); desenhar(); convite()
    },
    // ao sair, este aparelho deixa de receber os avisos da pessoa
    async sair() { await Promise.race([desligar(), new Promise((r) => setTimeout(r, 3000))]); try { navigator.clearAppBadge?.() } catch { /* sem selo */ } },
  }
})()
