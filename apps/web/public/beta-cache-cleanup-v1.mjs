// La versión anterior de next-pwa guardaba respuestas incluso con no-store.
// Retirar solo sus cachés dinámicas al activar el nuevo service worker.
self.addEventListener('activate', event => {
  const legacy = new Set([
    'start-url', 'apis', 'pages', 'pages-rsc', 'pages-rsc-prefetch', 'cross-origin',
    'next-data', 'static-data-assets', 'next-image', 'static-image-assets',
    'static-audio-assets', 'static-video-assets', 'static-font-assets', 'static-js-assets',
    'static-style-assets', 'next-static-js-assets', 'google-fonts-webfonts', 'google-fonts-stylesheets',
  ])
  event.waitUntil(caches.keys().then(names =>
    Promise.all(names.filter(name => legacy.has(name)).map(name => caches.delete(name)))
  ))
})
