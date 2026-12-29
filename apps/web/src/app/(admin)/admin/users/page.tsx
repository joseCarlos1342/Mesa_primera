import { normalizeReference } from '@/lib/tracking'
import { Ban, ShieldAlert, Smartphone, Users } from "lucide-react";
import Link from "next/link";
import { formatAdminChips } from "@/lib/admin-format";
import { UserBanControl } from "@/components/admin/UserBanControl";
import { UserMessageControl } from "@/components/admin/UserMessageControl";
import { UserSearch } from "@/components/admin/UserSearch";
import { getUsersList } from "@/app/actions/admin-users";
import { ResponsiveDataView, type ColumnDef } from "@/components/admin/ResponsiveDataView";
import { Badge } from "@/components/admin/ui/badge";
import { ButtonLink, buttonClasses } from "@/components/admin/ui/button";
import { Card } from "@/components/admin/ui/card";
import { EmptyState } from "@/components/admin/ui/empty-state";
import { PageHeader } from "@/components/admin/ui/page-header";
import { SegmentedTabs } from "@/components/admin/ui/segmented-tabs";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { ADMIN_PAGE_SIZE, adminPage } from "@/lib/admin-pagination";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type PageProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}

type UserRow = Awaited<ReturnType<typeof getUsersList>>[number];

function directoryHref(query: string, page: number) {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (page > 1) params.set("pagina", String(page));
  return params.size ? `/admin/users?${params}` : "/admin/users";
}

function Avatar({ user }: { user: UserRow }) {
  return (
    <span
      aria-hidden
      className="flex size-9 shrink-0 items-center justify-center rounded-full border border-adm-line-strong bg-adm-surface-2 text-[12px] font-semibold text-adm-fg-muted"
    >
      {user.display_name.substring(0, 2).toUpperCase()}
    </span>
  );
}

function Identity({ user }: { user: UserRow }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar user={user} />
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-1.5 font-medium text-adm-fg">
          <span className="truncate">{user.display_name}</span>
          {user.role === "admin" && <Badge tone="accent">Admin</Badge>}
        </p>
        <p className="truncate font-mono text-[12px] text-adm-fg-subtle">{user.display_reference && `${user.display_reference} · `}{user.phone || user.id.substring(0, 8)}</p>
      </div>
    </div>
  );
}

function Status({ user }: { user: UserRow }) {
  if (user.is_banned) {
    return (
      <div className="min-w-0 space-y-1">
        <Badge tone="danger" dot>Sancionado</Badge>
        {user.ban_reason ? <p className="break-words text-[12px] text-adm-fg-muted" title={user.ban_reason}>&quot;{user.ban_reason}&quot;</p> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone="success" dot>Activo</Badge>
      {user.sharesDevice && (
        <Badge tone="warning">
          <span className="inline-flex items-center gap-1"><Smartphone className="size-3" aria-hidden /> Dispositivo compartido</span>
        </Badge>
      )}
    </div>
  );
}

export default async function AdminUsersPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const query = typeof searchParams.q === 'string' ? searchParams.q : '';
  const q = query.toLowerCase();
  const page = adminPage(searchParams.pagina);
  const header = (
    <PageHeader
      title="Usuarios"
      description="Jugadores, saldos, sanciones y señales de multi-cuenta."
      actions={<UserSearch key={String(q === "fraud")} />}
    >
      <SegmentedTabs
        label="Filtro de usuarios"
        tabs={[
          { href: "/admin/users", label: "Todos", active: q !== "fraud" },
          { href: "/admin/users?q=fraud", label: "Dispositivo compartido", active: q === "fraud" },
        ]}
      />
    </PageHeader>
  );

  let users: Awaited<ReturnType<typeof getUsersList>>;
  try {
    users = await getUsersList();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Error desconocido";
    const needsMfa = /multifactor/i.test(message);
    return (
      <div>
        {header}
        <Card>
          <EmptyState
            tone={needsMfa ? "neutral" : "danger"}
            icon={needsMfa ? <ShieldAlert /> : <Ban />}
            title={needsMfa ? "Verifica tu 2FA para ver los usuarios" : "No se pudo cargar el directorio"}
            description={needsMfa ? "El directorio muestra saldos y teléfonos: exige una sesión verificada con el código de tu app autenticadora." : message}
            action={needsMfa ? <ButtonLink href="/login/admin/mfa" variant="primary">Verificar código</ButtonLink> : undefined}
          />
        </Card>
      </div>
    );
  }

  if (q === 'fraud') {
    users = users.filter(u => u.sharesDevice);
  } else if (q) {
    users = users.filter(u =>
      u.display_name.toLowerCase().includes(q) ||
      (u.display_reference && u.display_reference === normalizeReference(q)) ||
      (u.phone && u.phone.toLowerCase().includes(q)) ||
      u.id.toLowerCase().includes(q)
    );
  }

  // El servidor compara los titulares antes de aplicar el filtro y la paginación.
  const start = (page - 1) * ADMIN_PAGE_SIZE;
  const rows = users.slice(start, start + ADMIN_PAGE_SIZE);

  const columns: ColumnDef<UserRow>[] = [
    { key: "user", header: "Usuario", render: (user) => <Identity user={user} /> },
    { key: "status", header: "Estado", render: (user) => <Status user={user} /> },
    {
      key: "balance",
      header: "Saldo",
      align: "right",
      render: (user) => <span className="whitespace-nowrap font-mono tabular-nums text-adm-fg">{formatAdminChips(user.balance_cents)}</span>,
    },
    {
      key: "activity",
      header: "Actividad",
      render: (user) => (
        <div className="text-[12px] text-adm-fg-muted">
          <p><span className="font-mono text-adm-fg">{user.stats?.games_played || 0}</span> partidas</p>
          <p>Alta {user.last_login ? new Date(user.last_login).toLocaleDateString('es-CO') : 'N/A'}</p>
        </div>
      ),
    },
    {
      key: "moderation",
      header: "Moderación",
      align: "right",
      render: (user) => (
        <div className="flex flex-wrap items-center justify-end gap-1">
          <Link href={`/admin/ledger/${user.id}`} className={buttonClasses({ size: "sm", variant: "ghost" })}>
            Historial
          </Link>
          {user.role !== 'admin' && (
            <>
              <UserMessageControl userId={user.id} userName={user.username || user.display_name} />
              <UserBanControl userId={user.id} isBanned={user.is_banned} userName={user.display_name} />
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      {header}
      <ResponsiveDataView
        caption="Directorio de usuarios"
        columns={columns}
        data={rows}
        keyExtractor={(user) => user.id}
        emptyMessage={page > 1 ? "No hay usuarios en esta página" : q ? "Ningún usuario coincide" : "No hay usuarios registrados."}
        emptyIcon={<Users />}
        rowClassName={(user) => user.is_banned ? 'bg-adm-danger/5' : ''}
        renderCard={(user) => (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <Identity user={user} />
              <p className="shrink-0 font-mono text-[15px] tabular-nums text-adm-fg">{formatAdminChips(user.balance_cents)}</p>
            </div>
            <div className="flex items-center justify-between gap-3">
              <Status user={user} />
              <p className="shrink-0 text-[12px] text-adm-fg-muted"><span className="font-mono text-adm-fg">{user.stats?.games_played || 0}</span> partidas</p>
            </div>
            <Link href={`/admin/ledger/${user.id}`} className={buttonClasses({ className: "w-full" })}>
              Ver historial financiero
            </Link>
            {user.role !== 'admin' && (
              <div className="grid grid-cols-2 gap-2">
                <div className="col-span-2 grid">
                  <UserMessageControl userId={user.id} userName={user.username || user.display_name} />
                </div>
                <UserBanControl userId={user.id} isBanned={user.is_banned} userName={user.display_name} layout="mobile-split" />
              </div>
            )}
          </div>
        )}
      />
      <AdminPagination
        label="Páginas del directorio" page={page} count={Math.max(0, users.length - start)}
        href={(target) => directoryHref(query, target)}
      />
    </div>
  );
}
