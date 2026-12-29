import { z } from 'zod'

// La RPC fija este importe tanto para la bienvenida como para la única recarga.
export const BETA_CREDIT_CENTS = 1_600_000_000
export const betaMovementTypes = ['demo_welcome', 'demo_recharge', 'demo_transfer'] as const

export const betaTransferAmount = z.int().min(100_000).max(5_000_000).multipleOf(100_000)
