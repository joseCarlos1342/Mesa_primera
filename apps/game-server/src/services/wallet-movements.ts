/** Movimientos que ocurren fuera de la mesa y deben reflejarse en `player.chips` (recargas, ajustes y transferencias). */
export const EXTERNAL_WALLET_MOVEMENT_TYPES: readonly string[] = ['deposit', 'adjustment', 'transfer', 'demo_transfer'];
