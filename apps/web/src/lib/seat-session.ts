// La reserva solo se comparte entre el lobby y la mesa de la misma cuenta.
export function clearSeatSession(roomId: string) {
  for (const key of ['reconnectionToken', 'seatOwner', 'reconnectUntil', 'nickname', 'avatarUrl', 'chips', 'minEntry', 'returnOnly']) {
    sessionStorage.removeItem(`${key}_${roomId}`)
  }
}

export function saveSeatToken(roomId: string, userId: string, token: string) {
  // No asociar un token anterior al nuevo titular si el almacenamiento falla.
  sessionStorage.removeItem(`reconnectionToken_${roomId}`)
  sessionStorage.setItem(`seatOwner_${roomId}`, userId)
  sessionStorage.setItem(`reconnectionToken_${roomId}`, token)
}

export function ownsSeat(roomId: string, userId: string | undefined) {
  return Boolean(userId && sessionStorage.getItem(`seatOwner_${roomId}`) === userId)
}

export function findSeat(userId: string) {
  for (const key of Object.keys(sessionStorage)) {
    if (!key.startsWith('reconnectionToken_')) continue
    const roomId = key.slice('reconnectionToken_'.length)
    if (ownsSeat(roomId, userId)) return roomId
    clearSeatSession(roomId)
  }
}
