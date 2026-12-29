import { Ban, ShieldAlert, Smartphone, Users } from "lucide-react";
import Link from "next/link";
import { formatCurrency } from "@/utils/format";
import { UserBanControl } from "@/components/admin/UserBanControl";
import { UserMessageControl } from "@/components/admin/UserMessageControl";
import { UserBalanceControl } from "@/components/admin/UserBalanceControl";
import { UserSearch } from "@/components/admin/UserSearch";
import { getUsersList, type AdminUserView as UserRow } from "@/app/actions/admin-users";
import { ResponsiveDataView, type ColumnDef } from "@/components/admin/ResponsiveDataView";
import { Badge } from "@/components/admin/ui/badge";
import { ButtonLink, buttonClasses } from "@/components/admin/ui/button";
import { Card } from "@/components/admin/ui/card";
import { EmptyState } from "@/components/admin/ui/empty-state";
import { PageHeader } from "@/components/admin/ui/page-header";
import { SegmentedTabs } from "@/components/admin/ui/segmented-tabs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type PageProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}

function directoryHref(query: string, shared: boolean, cursor?: UserRow) {
  const params = new URLSearchParams();
  if (shared) params.set("device", "shared");
  if (query) params.set("q", query);
  if (cursor) {
    params.set("before", cursor.id);
    if (cursor.created_at) params.set("at", cursor.created_at);
  }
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
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {user.is_banned ? <Badge tone="danger" dot>Sancionado</Badge> : <Badge tone="success" dot>Activo</Badge>}
      {user.sharesDevice && (
        <Badge tone="warning">
          <span className="inline-flex items-center gap-1"><Smartphone className="size-3" aria-hidden /> Uso compartido</span>
        </Badge>
      )}
      {user.is_banned && user.ban_reason && (
        <p className="w-full break-words text-[12px] text-adm-fg-muted" title={user.ban_reason}>&quot;{user.ban_reason}&quot;</p>
      )}
    </div>
  );
}

function balance(user: UserRow) {
  return user.balance_cents === null ? "Sin saldo verificado" : formatCurrency(user.balance_cents);
}

export default async function AdminUsersPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const raw = typeof searchParams.q === "string" ? searchParams.q.trim() : "";
  const legacy = !searchParams.device && raw.toLowerCase() === "fraud";
  const query = legacy ? "" : raw;
  const sharedOnly = legacy || searchParams.device === "shared";
  const before = typeof searchParams.before === "string" ? {
    id: searchParams.before,
    created_at: typeof searchParams.at === "string" ? searchParams.at : null,
  } : undefined;
  const header = (
    <PageHeader
      title="Usuarios"
      description={sharedOnly
        ? "Cuentas que compartieron un dispositivo de confianza en los últimos 30 días. Revisa el contexto antes de tomar medidas."
        : "Jugadores, saldos, sanciones y uso compartido de dispositivos."}
      actions={<UserSearch key={String(sharedOnly)} />}
    >
      <SegmentedTabs
        label="Filtro de usuarios"
        tabs={[
          { href: directoryHref(query, false), label: "Todos", active: !sharedOnly },
          { href: directoryHref(query, true), label: "Dispositivo compartido", active: sharedOnly },
        ]}
      />
    </PageHeader>
  );

  let page: Awaited<ReturnType<typeof getUsersList>>;
  try {
    page = await getUsersList({ query, sharedOnly, before });
  } catch (error: unknown) {
    const needsMfa = error instanceof Error && /multifactor/i.test(error.message);
    return (
      <div>
        {header}
        <Card>
          <EmptyState
            tone={needsMfa ? "neutral" : "danger"}
            icon={needsMfa ? <ShieldAlert /> : <Ban />}
            title={needsMfa ? "Verifica tu 2FA para ver los usuarios" : "No se pudo cargar el directorio"}
            description={needsMfa
              ? "Verifica el código de tu aplicación para consultar los saldos y teléfonos."
              : "No se pudo verificar la lista. Vuelve al directorio e inténtalo de nuevo."}
            action={needsMfa ? <ButtonLink href="/login/admin/mfa" variant="primary">Verificar código</ButtonLink>
              : <ButtonLink href="/admin/users">Volver al directorio</ButtonLink>}
          />
        </Card>
      </div>
    );
  }

  const rows = page.items;
  const next = page.more ? rows.at(-1) : undefined;

  const columns: ColumnDef<UserRow>[] = [
    { key: "user", header: "Usuario", render: (user) => <Identity user={user} /> },
    { key: "status", header: "Estado", render: (user) => <Status user={user} /> },
    {
      key: "balance",
      header: "Saldo",
      align: "right",
      render: (user) => <span className="font-mono tabular-nums text-adm-fg">{balance(user)}</span>,
    },
    {
      key: "activity",
      header: "Actividad",
      render: (user) => (
        <div className="text-[12px] text-adm-fg-muted">
          <p><span className="font-mono text-adm-fg">{user.games_played}</span> partidas</p>
          <p>Alta {user.created_at ? new Date(user.created_at).toLocaleDateString('es-CO') : 'N/A'}</p>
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
              {user.balance_cents !== null && <UserBalanceControl userId={user.id} userName={user.display_name} currentBalance={user.balance_cents} />}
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
        emptyMessage={query || sharedOnly ? "Ningún usuario coincide" : "No hay usuarios registrados."}
        emptyIcon={<Users />}
        rowClassName={(user) => user.is_banned ? 'bg-adm-danger/5' : ''}
        renderCard={(user) => (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <Identity user={user} />
              <p className="max-w-[46%] text-right font-mono text-[15px] tabular-nums text-adm-fg">{balance(user)}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Status user={user} />
              <p className="shrink-0 text-[12px] text-adm-fg-muted"><span className="font-mono text-adm-fg">{user.games_played}</span> partidas</p>
            </div>
            <Link href={`/admin/ledger/${user.id}`} className={buttonClasses({ className: "min-h-11 w-full" })}>
              Ver historial financiero
            </Link>
            {user.role !== 'admin' && (
              <div className="grid grid-cols-2 gap-2 [&_button]:min-h-11 [&_button]:px-1.5">
                <div className={user.balance_cents === null ? "col-span-2 grid" : "grid"}>
                  <UserMessageControl userId={user.id} userName={user.username || user.display_name} />
                </div>
                {user.balance_cents !== null && <UserBalanceControl userId={user.id} userName={user.display_name} currentBalance={user.balance_cents} layout="mobile-split" />}
                <UserBanControl userId={user.id} isBanned={user.is_banned} userName={user.display_name} layout="mobile-split" />
              </div>
            )}
          </div>
        )}
      />
      {(before || next) && (
        <nav aria-label="Páginas del directorio" className="mt-4 flex flex-wrap justify-end gap-2">
          {before && <ButtonLink href={directoryHref(query, sharedOnly)}>Primera página</ButtonLink>}
          {next && <ButtonLink href={directoryHref(query, sharedOnly, next)}>Siguiente</ButtonLink>}
        </nav>
      )}
    </div>
  );
}
