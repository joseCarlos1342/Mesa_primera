// El navegador puede ofrecer la instalación mientras el jugador aún se registra.
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

declare global {
  interface Window {
    mesaInstallPrompt?: InstallPromptEvent
  }
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault()
  window.mesaInstallPrompt = event as InstallPromptEvent
})
window.addEventListener('appinstalled', () => { delete window.mesaInstallPrompt })
