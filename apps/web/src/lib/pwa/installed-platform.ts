/** Detecta una app abierta en modo independiente, sin inferir el ícono instalado. */
export function getInstalledPlatform(): 'ios' | 'android' | null {
  const nav = navigator as Navigator & { standalone?: boolean }
  // iPadOS se presenta como "Macintosh" y se distingue por la pantalla táctil.
  const isIOS =
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1)
  if (isIOS) return nav.standalone === true ? 'ios' : null

  if (/Android/i.test(nav.userAgent) && window.matchMedia?.('(display-mode: standalone)').matches) {
    return 'android'
  }
  return null
}
