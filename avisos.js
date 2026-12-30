// Avisos com a janela fechada no Navegador Pannemix: ele mantém esta página aberta e invisível (#fundo).
// Usa o login já feito no sistema. Aberta como aba comum, só mostra as instruções.
if (location.hash === '#fundo') (() => {
  const sb = window.supabase.createClient(window.CMD_CONFIG.supabaseUrl, window.CMD_CONFIG.supabaseKey)
  const ler = (k) => localStorage.getItem(k), por = (k, v) => localStorage.setItem(k, String(v))
  let uid = null, canal = null, ocupado = false, deNovo = false
  const vivos = new Set() // mantém os avisos na memória até o clique

  function mostrar(titulo, corpo, n) {
    const w = new Notification(titulo, { body: corpo, icon: 'icones/icone-192.png', tag: 'cmd-' + (n?.id || 'varios') })
    vivos.add(w); w.onclose = () => vivos.delete(w)
    w.onclick = () => {
      // o sistema lê isto e abre a visita, a peça ou a ocorrência
      por('pn-abrir', JSON.stringify({ url: n?.url || '', id: n?.id || null, painel: !n, em: Date.now() }))
      w.close(); window.open(new URL('./', location.href).href)
    }
  }
  async function conferir() {
    if (ocupado) { deNovo = true; return }
    ocupado = true
    try {
      const { data: { session } } = await sb.auth.getSession()
      const novo = session?.user?.app_metadata?.sistema === 'comodatos' ? session.user.id : null
      if (novo !== uid) {
        uid = novo
        if (canal) { sb.removeChannel(canal); canal = null }
        if (uid) canal = sb.channel('cmd-fundo-' + uid).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'cmd_notificacoes', filter: 'user_id=eq.' + uid }, conferir).subscribe()
      }
      if (!uid) { localStorage.removeItem('pn-fundo'); return }
      const chave = 'pn-fundo-ultimo-' + uid, ultimo = ler(chave)
      const { data: l, error } = await sb.from('cmd_notificacoes').select('id, categoria, titulo, corpo, url, lida_em').gt('id', Number(ultimo || 0)).gte('criado_em', new Date(Date.now() - 864e5).toISOString()).order('id', { ascending: false }).limit(50)
      if (error) return
      por('pn-fundo', Date.now()) // sinal de vida: o sistema sabe que este computador avisa
      if (!l.length) { if (ultimo == null) por(chave, 0); return }
      por(chave, l[0].id)
      if (ultimo == null) return // primeira vez: não repete avisos antigos
      const { data: pf } = await sb.from('cmd_notif_prefs').select('categoria, push')
      const off = new Set((pf || []).filter((p) => !p.push).map((p) => p.categoria))
      await new Promise((r) => setTimeout(r, 1500)) // dá tempo da tela em uso marcar que já mostrou
      const teste = (n) => n.titulo === 'Notificações funcionando'
      const novas = l.filter((n) => !n.lida_em && !off.has(n.categoria) && (teste(n) || n.id > Number(ler('pn-visto') || 0)))
      if (novas.length > 4) mostrar(`${novas.length} avisos novos`, novas.slice(0, 3).map((n) => n.titulo).join('\n'), null)
      else novas.reverse().forEach((n) => mostrar(n.titulo, n.corpo, n))
    } catch (e) { console.warn('avisos', e) } finally { ocupado = false; if (deNovo) { deNovo = false; conferir() } }
  }
  conferir(); setInterval(conferir, 30000)
  addEventListener('online', conferir)
})()
