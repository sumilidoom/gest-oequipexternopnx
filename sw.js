// Recebe as notificações com o sistema fechado. Registrado como sw.js?app=escritorio ou sw.js?app=tecnico.
const TEC = new URL(self.location.href).searchParams.get('app') === 'tecnico'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('push', (e) => {
  let n = {}
  try { n = e.data.json() } catch { n = { titulo: 'Pannemix', corpo: e.data ? e.data.text() : '' } }
  e.waitUntil(self.registration.showNotification(n.titulo || 'Pannemix', {
    body: n.corpo || '', icon: 'icones/icone-192.png', badge: 'icones/selo-96.png', tag: 'cmd-' + (n.id || Date.now()), data: { url: n.url || '', id: n.id }, lang: 'pt-BR',
  }))
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const { url, id } = e.notification.data || {}
  e.waitUntil((async () => {
    const l = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const c = l.find((x) => /\/tecnico(\.html)?$/.test(new URL(x.url).pathname) === TEC)
    if (c) { await c.focus().catch(() => {}); c.postMessage({ tipo: 'cmd-abrir', url, id }); return }
    await self.clients.openWindow((TEC ? 'tecnico' : './') + (url || ''))
  })())
})
