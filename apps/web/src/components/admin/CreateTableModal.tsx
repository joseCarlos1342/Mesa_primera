"use client";

import { useCallback, useRef, useState } from "react";
import { Plus, Info, Settings2 } from "lucide-react";
import { createTable, createCustomTable, updateTable } from "@/app/actions/admin-tables";
import type { TableCategory } from "@/app/actions/admin-tables";
import { useRouter } from "next/navigation";
import {
  BETA_HAND_LIMIT_CENTS, BETA_PIQUE_LIMIT_ERROR,
  COP_CENTS as UNITS_PER_CHIP,
  DEFAULT_ENTRY_PRESETS,
  DEFAULT_PIQUE_PRESETS,
  TABLE_AMOUNT_STEP_COP as CHIP_STEP,
} from "@/config/table-presets";
import { formatAdminChips, formatNumber } from "@/lib/admin-format";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { controlClasses } from "./ui/field";
import { AdminSheet } from "./ui/sheet";

const CHIP_DENOMS = [100000, 200000, 500000, 1000000, 2000000, 5000000] as const;

type FinancialField = "entry" | "pique";
type FinancialErrors = Partial<Record<FinancialField, string>>;

function parseCustomChipsAmount(value: string, fallbackCents: number, fieldName: string) {
  if (!value) return { cents: fallbackCents };
  if (!/^\d+$/.test(value)) return { error: `${fieldName} debe ser un monto entero de fichas.` };

  const chips = Number(value);
  const cents = chips * UNITS_PER_CHIP;
  if (!Number.isSafeInteger(cents) || chips <= 0) {
    return { error: `${fieldName} debe ser mayor a cero.` };
  }
  if (chips % CHIP_STEP !== 0) {
    return { error: `El monto debe ser múltiplo de ${CHIP_STEP.toLocaleString("es-CO")} fichas.` };
  }

  return { cents };
}

type EditableTable = {
  id: string;
  name: string;
  max_players: number;
  table_category: string | null;
  min_entry_cents?: number | null;
  min_pique_cents?: number | null;
  disabled_chips?: number[] | null;
};

export function CreateTableModal({ table }: { table?: EditableTable }) {
  const initialCategory = table?.table_category === "custom" ? "custom" : "common";
  const initialForm = {
    name: table?.name ?? "",
    max_players: table?.max_players ?? 7,
    min_entry_cents: table?.min_entry_cents ?? 5_000_000,
    min_pique_cents: table?.min_pique_cents ?? 500_000,
    disabled_chips: table?.disabled_chips ?? [],
  };
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const close = useCallback(() => { if (!loading) setIsOpen(false); }, [loading]);
  const opened = useRef(initialForm);
  const [category, setCategory] = useState<TableCategory>(initialCategory);
  const [customEntryChips, setCustomEntryChips] = useState("");
  const [customPiqueChips, setCustomPiqueChips] = useState("");
  const [financialErrors, setFinancialErrors] = useState<FinancialErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const entryInputRef = useRef<HTMLInputElement>(null);
  const piqueInputRef = useRef<HTMLInputElement>(null);
  const [formData, setFormData] = useState(initialForm);
  const router = useRouter();

  const toggleChip = (val: number) => {
    setFormData((prev) => {
      const disabled = prev.disabled_chips.includes(val)
        ? prev.disabled_chips.filter((c) => c !== val)
        : [...prev.disabled_chips, val];
      return { ...prev, disabled_chips: disabled };
    });
  };

  const enabledChipCount = CHIP_DENOMS.length - formData.disabled_chips.length;

  const resetForm = () => {
    setFormData({ name: "", max_players: 7, min_entry_cents: 5_000_000, min_pique_cents: 500_000, disabled_chips: [] });
    setCustomEntryChips("");
    setCustomPiqueChips("");
    setFinancialErrors({});
    setSubmitError(null);
  };

  const selectPreset = (field: FinancialField, cents: number) => {
    setFormData((previous) => ({
      ...previous,
      [field === "entry" ? "min_entry_cents" : "min_pique_cents"]: cents,
    }));
    if (field === "entry") setCustomEntryChips("");
    else setCustomPiqueChips("");
    setFinancialErrors((previous) => ({ ...previous, [field]: undefined }));
  };

  const updateCustomAmount = (field: FinancialField, value: string) => {
    if (field === "entry") setCustomEntryChips(value);
    else setCustomPiqueChips(value);
    setFinancialErrors((previous) => ({ ...previous, [field]: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setSubmitError(null);

    let minEntryCents = formData.min_entry_cents;
    let minPiqueCents = formData.min_pique_cents;
    if (category === "custom") {
      const entryResult = parseCustomChipsAmount(customEntryChips, minEntryCents, "El saldo mínimo");
      const piqueResult = parseCustomChipsAmount(customPiqueChips, minPiqueCents, "El pique mínimo");
      const errors: FinancialErrors = {};

      if ("error" in entryResult) errors.entry = entryResult.error;
      else minEntryCents = entryResult.cents;
      if ("error" in piqueResult) errors.pique = piqueResult.error;
      else if (piqueResult.cents > BETA_HAND_LIMIT_CENTS) errors.pique = BETA_PIQUE_LIMIT_ERROR;
      else minPiqueCents = piqueResult.cents;
      if (!errors.entry && !errors.pique && minEntryCents < minPiqueCents) {
        errors.entry = "El saldo mínimo debe ser mayor o igual al pique mínimo.";
      }
      if (Object.keys(errors).length > 0) {
        setFinancialErrors(errors);
        if (errors.entry) entryInputRef.current?.focus();
        else piqueInputRef.current?.focus();
        return;
      }
    }

    setLoading(true);
    try {
      if (table) {
        // Comparar con lo que se abrió, aunque llegue una actualización mientras se edita.
        const base = opened.current;
        const changes: Parameters<typeof updateTable>[1] = {};
        if (formData.name !== base.name) changes.name = formData.name;
        if (formData.max_players !== base.max_players) changes.max_players = formData.max_players;
        if (category === "custom") {
          if (minEntryCents !== base.min_entry_cents) changes.min_entry_cents = minEntryCents;
          if (minPiqueCents !== base.min_pique_cents) changes.min_pique_cents = minPiqueCents;
          if (CHIP_DENOMS.some(value => base.disabled_chips.includes(value) !== formData.disabled_chips.includes(value))) {
            changes.disabled_chips = formData.disabled_chips;
          }
        }
        const result = Object.keys(changes).length ? await updateTable(table.id, changes) : undefined;
        if (result?.warning) alert(result.warning);
      } else if (category === "common") {
        await createTable({ name: formData.name, max_players: formData.max_players });
      } else {
        await createCustomTable({
          name: formData.name,
          max_players: formData.max_players,
          min_entry_cents: minEntryCents,
          min_pique_cents: minPiqueCents,
          disabled_chips: formData.disabled_chips,
        });
      }
      setIsOpen(false);
      router.refresh();
      resetForm();
      setCategory(initialCategory);
    } catch {
      setSubmitError(table ? "No se pudieron guardar los cambios. Comprueba los datos." : "No se pudo crear la mesa. Intenta nuevamente.");
    } finally {
      setLoading(false);
    }
  };

  const isCommon = category === "common";
  const labelClass = "block text-[13px] font-medium text-adm-fg";
  const chip = (active: boolean) =>
    cn(
      "h-10 rounded-[6px] border px-3 text-[13px] font-medium transition-colors lg:h-9",
      active ? "border-adm-inverse bg-adm-inverse text-adm-inverse-fg" : "border-adm-line-strong bg-adm-surface text-adm-fg-muted hover:bg-adm-hover hover:text-adm-fg",
    );

  return (
    <>
      {table ? (
        <Button variant="ghost" size="icon" aria-label={`Editar ${table.name}`} title="Editar mesa" disabled={loading} onClick={() => {
          opened.current = initialForm;
          resetForm();
          setFormData(initialForm);
          if (!DEFAULT_ENTRY_PRESETS.some(p => p.valueCents === initialForm.min_entry_cents)) {
            setCustomEntryChips(String(initialForm.min_entry_cents / UNITS_PER_CHIP));
          }
          if (!DEFAULT_PIQUE_PRESETS.some(p => p.valueCents === initialForm.min_pique_cents)) {
            setCustomPiqueChips(String(initialForm.min_pique_cents / UNITS_PER_CHIP));
          }
          setIsOpen(true);
        }}><Settings2 aria-hidden /></Button>
      ) : <Button variant="primary" disabled={loading} onClick={() => setIsOpen(true)} icon={<Plus aria-hidden />}>
        Nueva mesa
      </Button>}
      <AdminSheet
        open={isOpen}
        onClose={close}
        title={table ? "Editar mesa" : "Nueva mesa"}
        description="Configuración del local para Primera."
        footer={
          <Button type="submit" form="create-table-form" variant="primary" loading={loading} className="w-full sm:w-auto">
            {table ? (loading ? "Guardando…" : "Guardar cambios") : (loading ? "Creando…" : "Crear mesa")}
          </Button>
        }
      >
        {!table && <div role="radiogroup" aria-label="Tipo de mesa" className="mb-5 grid grid-cols-2 gap-1 rounded-[6px] border border-adm-line-strong p-0.5">
          {(["common", "custom"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={category === value}
              onClick={() => setCategory(value)}
              className={cn(
                "h-9 rounded-[4px] text-[13px] font-medium transition-colors",
                category === value ? "bg-adm-hover text-adm-fg" : "text-adm-fg-muted hover:text-adm-fg",
              )}
            >
              {value === "common" ? "Común" : "Personalizada"}
            </button>
          ))}
        </div>}

        <form id="create-table-form" noValidate onSubmit={handleSubmit}>
          <fieldset disabled={loading} className="min-w-0 space-y-5">
            <div className="space-y-1.5">
              <label htmlFor="create-table-name" className={labelClass}>Nombre de la mesa</label>
              <input
                id="create-table-name"
                type="text"
                required
                placeholder={isCommon ? "Ej: Mesa #3" : "Ej: Mesa VIP"}
                className={cn(controlClasses, "h-10 px-3")}
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              />
            </div>

            <fieldset className="space-y-1.5">
              <legend className={labelClass}>Máx. jugadores</legend>
              <div className="grid grid-cols-5 gap-2">
                {[3, 4, 5, 6, 7].map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={formData.max_players === n}
                    onClick={() => setFormData({ ...formData, max_players: n })}
                    className={cn(chip(formData.max_players === n), "font-mono tabular-nums")}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </fieldset>

            {isCommon && (
              <div className="flex items-start gap-3 rounded-[6px] border border-adm-line bg-adm-surface-2 p-3">
                <Info className="mt-0.5 size-4 shrink-0 text-adm-fg-muted" aria-hidden />
                <p className="text-[13px] leading-relaxed text-adm-fg-muted">
                  Mesa común: saldo mínimo de entrada <span className="font-mono text-adm-fg">50.000 fichas</span>, pique{" "}
                  <span className="font-mono text-adm-fg">5.000 fichas</span> y todas las fichas habilitadas.
                </p>
              </div>
            )}

            {!isCommon && (
              <>
                <fieldset className="space-y-2">
                  <legend className={labelClass}>Saldo mínimo para ingresar</legend>
                  <div className="flex flex-wrap gap-2">
                    {DEFAULT_ENTRY_PRESETS.map((p) => (
                      <button
                        key={p.valueCents}
                        type="button"
                        aria-pressed={!customEntryChips && formData.min_entry_cents === p.valueCents}
                        onClick={() => selectPreset("entry", p.valueCents)}
                        className={chip(!customEntryChips && formData.min_entry_cents === p.valueCents)}
                      >
                        {formatNumber(p.valueCents / UNITS_PER_CHIP)}
                      </button>
                    ))}
                  </div>
                  <label className="block text-[12px] text-adm-fg-muted" htmlFor="custom-min-entry-chips">
                    Otro saldo mínimo (fichas)
                  </label>
                  <input
                    id="custom-min-entry-chips"
                    ref={entryInputRef}
                    name="custom-min-entry-chips"
                    type="number"
                    inputMode="numeric"
                    autoComplete="off"
                    min={CHIP_STEP}
                    step={CHIP_STEP}
                    value={customEntryChips}
                    onChange={(event) => updateCustomAmount("entry", event.currentTarget.value)}
                    aria-describedby={financialErrors.entry ? "custom-min-entry-error" : "custom-min-entry-help"}
                    aria-invalid={Boolean(financialErrors.entry)}
                    placeholder="Ej: 750000"
                    className={cn(controlClasses, "h-10 px-3 font-mono tabular-nums")}
                  />
                  <p id="custom-min-entry-help" className="text-[12px] text-adm-fg-muted">
                    Usa múltiplos de 1.000 fichas. Valor actual de {formatAdminChips(customEntryChips ? Number(customEntryChips) * UNITS_PER_CHIP : formData.min_entry_cents)}.
                  </p>
                  {financialErrors.entry && <p id="custom-min-entry-error" role="alert" className="text-[12px] text-adm-danger">{financialErrors.entry}</p>}
                </fieldset>

                <fieldset className="space-y-2">
                  <legend className={labelClass}>Pique mínimo</legend>
                  <div className="flex flex-wrap gap-2">
                    {DEFAULT_PIQUE_PRESETS.map((p) => (
                      <button
                        key={p.valueCents}
                        type="button"
                        aria-pressed={!customPiqueChips && formData.min_pique_cents === p.valueCents}
                        onClick={() => selectPreset("pique", p.valueCents)}
                        className={chip(!customPiqueChips && formData.min_pique_cents === p.valueCents)}
                      >
                        {formatNumber(p.valueCents / UNITS_PER_CHIP)}
                      </button>
                    ))}
                  </div>
                  <label className="block text-[12px] text-adm-fg-muted" htmlFor="custom-min-pique-chips">
                    Otro pique mínimo (fichas)
                  </label>
                  <input
                    id="custom-min-pique-chips"
                    ref={piqueInputRef}
                    name="custom-min-pique-chips"
                    type="number"
                    inputMode="numeric"
                    autoComplete="off"
                    min={CHIP_STEP}
                    step={CHIP_STEP}
                    max={BETA_HAND_LIMIT_CENTS / UNITS_PER_CHIP}
                    value={customPiqueChips}
                    onChange={(event) => updateCustomAmount("pique", event.currentTarget.value)}
                    aria-describedby={financialErrors.pique ? "custom-min-pique-error" : "custom-min-pique-help"}
                    aria-invalid={Boolean(financialErrors.pique)}
                    placeholder="Ej: 15000"
                    className={cn(controlClasses, "h-10 px-3 font-mono tabular-nums")}
                  />
                  <p id="custom-min-pique-help" className="text-[12px] text-adm-fg-muted">
                    Usa múltiplos de 1.000 hasta 100.000 fichas. Valor actual de {formatAdminChips(customPiqueChips ? Number(customPiqueChips) * UNITS_PER_CHIP : formData.min_pique_cents)}.
                  </p>
                  {financialErrors.pique && <p id="custom-min-pique-error" role="alert" className="text-[12px] text-adm-danger">{financialErrors.pique}</p>}
                </fieldset>

                <fieldset className="space-y-2">
                  <legend className={labelClass}>
                    Fichas habilitadas <span className="font-mono text-adm-fg-muted">({enabledChipCount}/{CHIP_DENOMS.length})</span>
                  </legend>
                  <div className="grid grid-cols-3 gap-2">
                    {CHIP_DENOMS.map((denom) => {
                      const isDisabled = formData.disabled_chips.includes(denom);
                      return (
                        <button
                          key={denom}
                          type="button"
                          aria-pressed={!isDisabled}
                          onClick={() => toggleChip(denom)}
                          disabled={!isDisabled && enabledChipCount <= 1}
                          className={cn(chip(!isDisabled), "font-mono", isDisabled && "line-through", "disabled:cursor-not-allowed disabled:opacity-50")}
                        >
                          {formatNumber(denom / UNITS_PER_CHIP)}
                        </button>
                      );
                    })}
                  </div>
                  {enabledChipCount <= 1 && <p className="text-[12px] text-adm-warning">Debe haber al menos 1 ficha habilitada.</p>}
                </fieldset>
              </>
            )}

            {submitError && (
              <p role="alert" className="rounded-[6px] border border-adm-danger/30 bg-adm-danger/10 px-3 py-2.5 text-[13px] text-adm-fg">
                {submitError}
              </p>
            )}
          </fieldset>
        </form>
      </AdminSheet>
    </>
  );
}
