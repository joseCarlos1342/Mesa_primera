// Referencias mínimas de comportamiento por edición. Una prueba de motor
// enlazada no acredita por sí sola la experiencia de navegador o la base real.
const references = {
  'E-001': ['MesaRoom', 'P2 paso sin juego y jugadores detrás'],
  'E-002': ['MesaRoom', 'P2 con juego Llevo → sale de pozo principal'],
  'E-003': ['MesaRoom', 'P2 y P3 ambos con juego → pique resuelto por jerarquía'],
  'E-004': ['MesaRoom', 'nadie tiene juego → pique se suma al pozo principal'],
  'E-005': ['MesaRoom', 'Mano recibe turno de vuelta cuando P2 apuesta'],
  'E-006': ['MesaRoom', '7 jugadores: Mano pasa → cartas barajadas'],
  'E-007': ['MesaRoom', 'P2/P3 sin juego pasan → fold inmediato, cartas recogidas al naipe'],
  'E-008': ['recovery-boundary', 'ante una lectura parcial degrada la salud'],
  'E-009': ['invariants', 'E-009 conserva cada centésima'],
  'E-010': ['MesaRoom', 'dos órdenes simultáneas comparten una sola cancelación'],
  'E-011': ['MesaRoom', 'liquida refund y banda antes de rotar P1-P2-P3'],
  'E-012': ['ReemplazoDescartePhase', 'espera al jugador desconectado en gracia y reparte tras reconectar'],
  'E-013': ['MesaRoom', 'al vencer gracia en PIQUE retira el jugador sin cobrar banda'],
  'E-014': ['TransferCommand', 'un reintento con el mismo operationId no vuelve a mover fichas'],
  'E-015': ['WaitingRoomBroke', 'el jugador sin saldo queda en espera, ve sus opciones y no bloquea el arranque'],
  'E-016': ['MesaRoom', 'reopens turn for passers when only one player goes voy'],
  'E-017': ['MesaRoom', 'no liquida el mismo exceso desde segundo avance o reset concurrentes'],
  'E-018': ['beta-server', 'rechaza espectadores, suplantación, campaña inactiva'],
  'E-019': ['SupabaseWalletSync', 'reserva saldo y cursor en una sola RPC sin truncar la recarga'],
  'E-020': ['BetaTransferCommand', 'impide otro envío en vuelo y aplica el recibo a la identidad reconectada exactamente una vez'],
  'E-021': ['invariants', 'E-021 las apuestas y devoluciones conservan el compromiso bruto de la mano'],
}

export function verifyScenarios(markdown, suites, errors, matrix = references) {
  const ids = new Set([...markdown.matchAll(/^(?:#+ |\| )(E-\d+)\b/gm)].map(match => match[1]))
  if (!ids.size) errors.push('Sin escenarios documentados')
  const evidence = {}
  for (const id of ids) if (!matrix[id]) errors.push('Sin prueba vinculada a ' + id)
  for (const [id,[file,fragment]] of Object.entries(matrix)) {
    if (!ids.has(id)) errors.push('Falta el escenario documentado ' + id)
    const cases = suites.filter(s => s.name.endsWith('/'+file+'.test.ts'))
      .flatMap(s => s.assertionResults).filter(t => t.title.includes(fragment))
    if (cases.length !== 1 || cases[0].status !== 'passed') {
      errors.push('Se requiere una única prueba aprobada para ' + id + ' en ' + file)
      continue
    }
    evidence[id] = {file:file+'.test.ts', title:cases[0].title}
  }
  return evidence
}
