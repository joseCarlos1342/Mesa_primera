export type TableAmountPreset = {
  valueCents: number;
  label: string;
};

export const BETA_HAND_LIMIT_CENTS = 10_000_000;
export const BETA_PIQUE_LIMIT_ERROR = 'El pique mínimo no puede superar las 100.000 fichas por mano de Beta 1.';

/** El motor conserva los aportes de la mano incluso después de un reinicio del pique. */
export function remainingHandLimit(handBetCents: number) {
  if (!Number.isSafeInteger(handBetCents) || handBetCents < 0) return 0;
  return Math.max(0, BETA_HAND_LIMIT_CENTS - handBetCents);
}

export const COP_CENTS = 100;
export const TABLE_AMOUNT_STEP_COP = 1_000;
export const TABLE_AMOUNT_STEP_CENTS = TABLE_AMOUNT_STEP_COP * COP_CENTS;

export const DEFAULT_ENTRY_PRESETS: readonly TableAmountPreset[] = [
  { valueCents: 5_000_000, label: "$50K" },
  { valueCents: 10_000_000, label: "$100K" },
  { valueCents: 20_000_000, label: "$200K" },
  { valueCents: 50_000_000, label: "$500K" },
];

export const DEFAULT_PIQUE_PRESETS: readonly TableAmountPreset[] = [
  { valueCents: 500_000, label: "$5K" },
  { valueCents: 1_000_000, label: "$10K" },
  { valueCents: 2_000_000, label: "$20K" },
  { valueCents: 5_000_000, label: "$50K" },
];
