"use client";

import { useId, useState } from "react";
import type { AlertPage, ReviewOutcome, ServerAlert } from "@/app/actions/admin-server-alerts";
import { Badge } from "./ui/badge";
import { Button, ButtonLink } from "./ui/button";
import { Field, Select } from "./ui/field";

type Summary = NonNullable<AlertPage["review_summary"]>;
const signals: Record<keyof Summary, string> = {
  all: "Todos los avisos",
  frequent: "Alta coincidencia",
  full_table: "Alta coincidencia solo en mesas de siete",
  device: "Dispositivo compartido",
  one_way: "Ganancias en una dirección",
  direct: "Transferencias entre ambos",
  indirect: "Envíos con intermediario",
};
const results: Record<ReviewOutcome, string> = {
  no_evidence: "Sin indicios",
  insufficient: "Información insuficiente",
  investigation: "Se abrió investigación",
};
const totals = { pending: "Pendientes", ...results, unclassified: "Sin clasificar" };
const target = "h-auto min-h-11 max-w-full whitespace-normal py-1 lg:min-h-8";

export function ReviewSummary({ data }: { data: Summary }) {
  const [signal, setSignal] = useState<keyof Summary>("all");
  return (
    <details className="rounded-xl border border-adm-line bg-adm-surface px-4">
      <summary className="cursor-pointer py-3 text-sm font-medium text-adm-fg">Revisión de colusión · 30 días</summary>
      <div role="group" aria-label="Avisos de los últimos 30 días" className="space-y-3 pb-4">
        <p className="text-[13px] text-adm-fg-muted">
          Incluye pendientes y resueltos creados en los últimos 30 días. Un aviso puede tener varias señales y cuenta una sola vez en el total.
        </p>
        <Field label="Desglosar por señal" className="max-w-sm">
          {({ id }) => (
            <Select id={id} value={signal} className="min-h-11 lg:min-h-9"
              onChange={event => setSignal(event.target.value as keyof Summary)}>
              {Object.entries(signals).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </Select>
          )}
        </Field>
        <dl aria-live="polite" className="grid gap-2 text-[13px] sm:grid-cols-2 xl:grid-cols-5">
          {Object.entries(totals).map(([key, label]) => (
            <div key={key} className="flex items-center justify-between gap-2 rounded-lg bg-adm-surface-2 px-3 py-2">
              <dt className="text-adm-fg-muted">{label}</dt>
              <dd className="font-medium tabular-nums text-adm-fg">{data[signal][key as keyof typeof totals]}</dd>
            </div>
          ))}
        </dl>
      </div>
    </details>
  );
}

export function CaseLink({ id }: { id: string }) {
  return <ButtonLink className={target} size="sm" prefetch={false} href={`/admin/disputes/${id}`}>Ver investigación</ButtonLink>;
}

type ReviewProps = {
  alert: ServerAlert;
  canInvestigate: boolean;
  pending: boolean;
  onConfirm: (id: string, outcome: ReviewOutcome) => void;
};

export function CollusionReview({ alert, canInvestigate, pending, onConfirm }: ReviewProps) {
  const name = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<ReviewOutcome>();
  if (alert.resolved) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-adm-fg">
        <Badge tone="success" dot>Resuelta</Badge>
        <span>{alert.review_outcome ? results[alert.review_outcome] : "Sin clasificar"}</span>
        {alert.review_case_id && <CaseLink id={alert.review_case_id} />}
      </div>
    );
  }

  const options = (Object.keys(results) as ReviewOutcome[]).filter(key => key !== "investigation" || canInvestigate);
  return (
    <div className="mt-2">
      <Button size="sm" className={target} aria-expanded={open} disabled={pending}
        onClick={() => { setChoice(undefined); setOpen(!open); }}>
        {open ? "Cancelar" : "Revisar aviso"}
      </Button>
      {open && (
        <fieldset disabled={pending} className="mt-3 min-w-0 space-y-2 text-[13px] text-adm-fg">
          <legend className="font-medium">Resultado de la revisión</legend>
          <div className="flex flex-wrap gap-x-5">
            {options.map(key => (
              <label key={key} className="inline-flex min-h-11 cursor-pointer items-center gap-2">
                <input type="radio" name={name} value={key} checked={choice === key}
                  onChange={() => setChoice(key)} className="size-4 shrink-0 accent-adm-accent" />
                {key === "investigation" ? "Abrir investigación" : results[key]}
              </label>
            ))}
          </div>
          <p className="text-adm-fg-muted">
            {canInvestigate
              ? "El aviso se cerrará sin aplicar sanciones ni modificar saldos."
              : "Faltan referencias válidas para abrir una investigación desde este aviso."}
          </p>
          <Button variant="primary" size="sm" className={target} disabled={!choice || !options.includes(choice)}
            onClick={() => choice && onConfirm(alert.id, choice)}>
            {choice === "investigation" ? "Confirmar y abrir expediente" : "Confirmar cierre"}
          </Button>
        </fieldset>
      )}
    </div>
  );
}
