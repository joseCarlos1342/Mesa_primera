import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { EmptyState } from "./ui/empty-state";

/* ─── Column definition ─────────────────────────────────────── */

export type ColumnDef<T> = {
  /** Header label (shown in table head and as card field label) */
  header: string;
  /** Unique key for React keying */
  key: string;
  /** Render the cell content for both table and card */
  render: (row: T, index: number) => ReactNode;
  /** Header alignment — defaults to "left" */
  headerAlign?: "left" | "center" | "right";
  /** Cell alignment — defaults to "left" */
  align?: "left" | "center" | "right";
  /** Hide this column label in the card view (useful for self-evident values) */
  hideCardLabel?: boolean;
  /** Span full width in the card grid (useful for detail/action columns) */
  cardFullWidth?: boolean;
  /** Additional className for <td> */
  className?: string;
};

/* ─── Component props ────────────────────────────────────────── */

type ResponsiveDataViewProps<T> = {
  columns: ColumnDef<T>[];
  data: T[];
  keyExtractor: (row: T, index: number) => string;
  emptyMessage?: string;
  /** Optional secondary line for the empty state */
  emptyDescription?: ReactNode;
  emptyIcon?: ReactNode;
  /** Optional header bar (filters, title, etc.) rendered above the data */
  header?: ReactNode;
  /** Optional footer (pagination, totals) rendered below */
  footer?: ReactNode;
  /** Optional custom card renderer — overrides the default label/value grid */
  renderCard?: (row: T, index: number) => ReactNode;
  className?: string;
  rowClassName?: (row: T, index: number) => string;
  cardClassName?: (row: T, index: number) => string;
  /** Accessible table caption */
  caption?: string;
};

const alignClass = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

/**
 * Tabla densa en escritorio (≥1024px) y lista de tarjetas-fila en móvil.
 * Ambas vistas comparten columnas y estado vacío.
 */
export function ResponsiveDataView<T>({
  columns,
  data,
  keyExtractor,
  emptyMessage = "Sin registros.",
  emptyDescription,
  emptyIcon,
  header,
  footer,
  renderCard,
  className,
  rowClassName,
  cardClassName,
  caption,
}: ResponsiveDataViewProps<T>) {
  const isEmpty = data.length === 0;
  const empty = <EmptyState title={emptyMessage} description={emptyDescription} icon={emptyIcon} />;

  return (
    <div className={cn("min-w-0 overflow-hidden rounded-xl border border-adm-line bg-adm-surface", className)}>
      {header}

      {/* ─── Desktop table (lg+) ─────────────────────── */}
      <div className="hidden overflow-x-auto lg:block">
        {isEmpty ? (
          empty
        ) : (
          <table className="w-full text-[13px] text-adm-fg">
            {caption ? <caption className="sr-only">{caption}</caption> : null}
            <thead className="border-b border-adm-line bg-adm-surface-2 text-[12px] font-medium text-adm-fg-muted">
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    className={cn("h-10 whitespace-nowrap px-4 font-medium", alignClass[col.headerAlign ?? col.align ?? "left"])}
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-adm-line">
              {data.map((row, i) => (
                <tr
                  key={keyExtractor(row, i)}
                  className={cn("transition-colors duration-150 hover:bg-adm-hover/50", rowClassName?.(row, i))}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={cn("px-4 py-3 align-middle", alignClass[col.align ?? "left"], col.className)}
                    >
                      {col.render(row, i)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* ─── Mobile cards (<lg) ──────────────────────── */}
      <div className="lg:hidden">
        {isEmpty ? (
          empty
        ) : (
          <ul className="divide-y divide-adm-line">
            {data.map((row, i) =>
              renderCard ? (
                <li key={keyExtractor(row, i)} className={cn("p-4", cardClassName?.(row, i))}>
                  {renderCard(row, i)}
                </li>
              ) : (
                <li key={keyExtractor(row, i)} className={cn("p-4", cardClassName?.(row, i))}>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                    {columns.map((col) => (
                      <div key={col.key} className={cn("min-w-0", col.cardFullWidth && "col-span-2")}>
                        {!col.hideCardLabel && (
                          <dt className="mb-0.5 text-[12px] text-adm-fg-subtle">{col.header}</dt>
                        )}
                        <dd className="min-w-0 text-[13px] text-adm-fg">{col.render(row, i)}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              )
            )}
          </ul>
        )}
      </div>

      {footer}
    </div>
  );
}
