// Celular: barra de baixo, tabelas em cartões e botão voltar. O visual fica em celular.css, que só vale em tela de celular.
(() => {
  const cel = matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)'), corpo = document.body
  const menu = [...document.querySelectorAll('.menu button')]
  const NOMES = { saldo: 'Painel', comodatos: 'Comodatos', visitas: 'Visitas', estoque: 'Estoque' }

  // ---------- barra de baixo ----------
  const fundo = document.createElement('div'); fundo.id = 'cel-fundo'; fundo.hidden = false
  const barra = document.createElement('nav'); barra.id = 'cel-barra'; barra.setAttribute('aria-label', 'Menu')
  const itens = Object.entries(NOMES).map(([aba, nome]) => {
    const orig = menu.find((b) => b.dataset.aba === aba), b = document.createElement('button')
    orig.classList.add('na-barra'); b.dataset.vai = aba
    b.append(orig.querySelector('svg').cloneNode(true), nome)
    const selo = orig.querySelector('.selo')
    if (selo) { const s = b.appendChild(document.createElement('span')); s.className = 'selo'; const copia = () => { s.textContent = selo.textContent }; copia(); new MutationObserver(copia).observe(selo, { childList: true, characterData: true, subtree: true }) }
    b.addEventListener('click', () => { mais(false); if (orig.classList.contains('ativa')) scrollTo({ top: 0, behavior: 'smooth' }); else orig.click() })
    return barra.appendChild(b)
  })
  const bMais = barra.appendChild(document.createElement('button'))
  bMais.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>Mais<span class="selo"></span>'
  const pend = document.getElementById('qtd-pendentes'), seloMais = () => { bMais.querySelector('.selo').textContent = pend.textContent }
  seloMais(); new MutationObserver(seloMais).observe(pend, { childList: true, characterData: true, subtree: true })
  const mais = (abre) => { corpo.classList.toggle('cel-mais', abre); bMais.setAttribute('aria-expanded', abre) }
  bMais.addEventListener('click', () => mais(!corpo.classList.contains('cel-mais')))
  fundo.addEventListener('click', () => mais(false))
  const app = document.getElementById('tela-app'); app.append(fundo, barra)
  const marca = () => { const a = menu.find((b) => b.classList.contains('ativa'))?.dataset.aba; itens.forEach((b) => b.classList.toggle('ativa', b.dataset.vai === a)); bMais.classList.toggle('ativa', !NOMES[a]) }
  marca()
  menu.forEach((b) => b.addEventListener('click', () => { marca(); mais(false); if (cel.matches) scrollTo(0, 0) }))

  // ---------- tabelas em cartões ----------
  const TITULO = ['Plaqueta', 'Cliente que devolveu', 'Cliente', 'Cliente (planilha)', 'Loja', 'Utensílio', 'Equipamento', 'Descrição no Sankhya']
  const CANTO = ['Situação', 'Status', 'Qtd.', 'Saldo', 'Peças', 'Total', 'Em estoque', 'Tipo']
  const BLOCO = ['Equipamentos', 'Equipamentos na loja', 'O que tem', 'Itens', 'Equipamento', 'Utensílio', 'Arquivo', 'Onde', 'Notas no Sankhya', 'É utensílio']
  const ACAO = ['', 'CODPARC Sankhya']
  function cartoes(t) {
    if (t.closest('.ut-impressao, #vt-mapa')) return
    const cab = [...t.rows].find((r) => r.querySelector('th'))
    if (!cab) return
    const r = [...cab.cells].map((c) => c.textContent.trim())
    const form = t.classList.contains('ut-itens-conf')
    const ti = TITULO.find((x) => r.includes(x)), ca = CANTO.find((x) => r.includes(x) && x !== ti)
    if (!form) { t.classList.add('cel'); cab.classList.add('cab') }
    for (const linha of t.rows) {
      if (linha === cab) continue
      for (const [k, td] of [...linha.cells].entries()) {
        const n = r[k] ?? ''
        td.dataset.r = n
        if (form) continue
        const txt = td.textContent.trim()
        td.dataset.p = td.colSpan > 1 ? 'cheia' : n === ti ? 'titulo' : n === ca ? 'canto' : ACAO.includes(n) ? 'acao' : BLOCO.includes(n) ? 'bloco' : 'mini'
        td.classList.toggle('vazia', n !== ti && (!txt || txt === '—') && !td.querySelector('input,select,button,img'))
      }
    }
  }
  const varre = (no) => { if (no.nodeType !== 1) return; const t = no.closest('table'); if (t) cartoes(t); no.querySelectorAll('table').forEach(cartoes); no.querySelectorAll('.vt-mes-tec').forEach((e) => { const [nome, n] = e.textContent.trim().split(/\s+(?=\d+$)/); e.dataset.curto = `${nome[0]} ${n || ''}` }) }
  varre(corpo)
  new MutationObserver((ms) => { const t = new Set(); for (const m of ms) if (m.addedNodes.length) t.add(m.target); t.forEach(varre) }).observe(corpo, { childList: true, subtree: true })

  // tocar no técnico ou no dia da agenda: sobe até o mapa e a rota, que ficam acima
  document.getElementById('vt-agenda').addEventListener('click', (e) => { if (cel.matches && e.target.closest('[data-rota]')) document.querySelector('.vt-topo').scrollIntoView({ behavior: 'smooth', block: 'start' }) })

  // aba escolhida aparece inteira na faixa que rola para o lado
  document.addEventListener('click', (e) => { const b = cel.matches && e.target.closest('.subabas button'); if (b) b.parentElement.scrollTo({ left: b.offsetLeft - b.parentElement.offsetLeft - 60, behavior: 'smooth' }) })

  // ---------- botão voltar do celular fecha o que está aberto, em vez de sair do sistema ----------
  const FECHAR = [['pn-painel', () => document.getElementById('pn-fundo')?.click()], ['co-gaveta', () => document.getElementById('co-fechar').click()], ['ut-gaveta', () => document.getElementById('ut-fechar').click()], ['gaveta', () => document.getElementById('fechar-gaveta').click()]]
  const aberto = () => (corpo.classList.contains('cel-mais') ? () => mais(false) : FECHAR.find(([id]) => { const e = document.getElementById(id); return e && (id === 'pn-painel' ? !e.classList.contains('oculto') : e.classList.contains('aberta')) })?.[1])
  let marcado = false
  function confere() {
    const a = !!aberto()
    corpo.classList.toggle('cel-travado', a && cel.matches)
    if (a && !marcado && cel.matches) { marcado = true; history.pushState({ cel: 1 }, '') }
    else if (!a && marcado) { marcado = false; if (history.state?.cel) history.back() }
  }
  addEventListener('popstate', () => { if (!marcado) return; marcado = false; aberto()?.(); confere() })
  new MutationObserver(confere).observe(corpo, { attributes: true, attributeFilter: ['class'], subtree: true })
  cel.addEventListener('change', () => { mais(false); confere() })
})()
