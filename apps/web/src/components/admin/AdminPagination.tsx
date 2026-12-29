import { ADMIN_PAGE_SIZE } from "@/lib/admin-pagination";
import { ButtonLink } from "./ui/button";

type Props = {
  label: string;
  page: number;
  count: number;
  href: (page: number) => string;
};

export function AdminPagination({ label, page, count, href }: Props) {
  const hasMore = count > ADMIN_PAGE_SIZE;
  if (page === 1 && !hasMore) return null;

  return (
    <nav aria-label={label} className="mt-4 flex flex-wrap items-center justify-end gap-3">
      {page > 1 && (
        <ButtonLink href={href(count === 0 ? 1 : page - 1)}>
          {count === 0 ? "Primera página" : "Anterior"}
        </ButtonLink>
      )}
      <span aria-current="page" className="text-[13px] tabular-nums text-adm-fg-muted">Página {page}</span>
      {hasMore && <ButtonLink href={href(page + 1)}>Siguiente</ButtonLink>}
    </nav>
  );
}
