/** Movimientos que ocurren fuera de la mesa y deben reflejarse en `player.chips` (recargas, ajustes, transferencias y bonos). */
export const EXTERNAL_WALLET_MOVEMENT_TYPES: readonly string[] = ['deposit', 'adjustment', 'transfer', 'bonus'];
