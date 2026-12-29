import { getActiveGames, getTablesList, getTableFinancials } from "@/app/actions/admin-tables";
import { EyeOff, Gamepad2, LayoutGrid } from "lucide-react";
import { formatAdminChips } from "@/lib/admin-format";
import { TableControls } from "@/components/admin/TableControls";
import { PlayerControls } from "@/components/admin/PlayerControls";
import { CreateTableModal } from "@/components/admin/CreateTableModal";
import { DeleteTableButton } from "@/components/admin/DeleteTableButton";
import { CleanupStaleGamesButton } from "@/components/admin/CleanupStaleGamesButton";
import { ResponsiveDataView } from "@/components/admin/ResponsiveDataView";
import { Badge, StatusDot, type Tone } from "@/components/admin/ui/badge";
import { Card } from "@/components/admin/ui/card";
import { EmptyState } from "@/components/admin/ui/empty-state";
import { PageHeader, SectionHeading } from "@/components/admin/ui/page-header";
import Link from "next/link";
import { TableActiveToggle } from "@/components/admin/TableActiveToggle";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { ADMIN_PAGE_SIZE, adminPage } from "@/lib/admin-pagination";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const STATUS: Record<string, { label: string; tone: Tone }> = {
  review: { label: "Revisión pendiente", tone: "danger" },
  playing: { label: "En juego", tone: "success" },
  paused: { label: "Pausada", tone: "warning" },
  waiting: { label: "Esperando", tone: "neutral" },
};

const formatDate = (iso: string | null | undefined, withTime = true) =>
  iso
    ? new Date(iso).toLocaleDateString("es-CO", { day: "2-digit", month: "short", ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}) })
    : "Sin actividad";

type PageProps = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

function tablesHref(results: number, catalog: number, anchor: "fin-title" | "cfg-title") {
  const params = new URLSearchParams();
  if (results > 1) params.set("resultados", String(results));
  if (catalog > 1) params.set("catalogo", String(catalog));
  return `/admin/tables${params.size ? "?" + params : ""}#${anchor}`;
}

export default async function AdminTablesPage({ searchParams }: PageProps = {}) {
  const params = await searchParams;
  const resultsPage = adminPage(params?.resultados);
  const catalogPage = adminPage(params?.catalogo);
  let games: Awaited<ReturnType<typeof getActiveGames>> = [];
  let tables: Awaited<ReturnType<typeof getTablesList>> = [];
  let financials: Awaited<ReturnType<typeof getTableFinancials>> = [];
  const [live, catalog, totals] = await Promise.allSettled([
    getActiveGames({ requireComplete: true }),
    getTablesList(undefined, catalogPage),
    getTableFinancials(resultsPage),
  ]);
  if (live.status === "fulfilled") games = live.value;
  if (catalog.status === "fulfilled") tables = catalog.value.slice(0, ADMIN_PAGE_SIZE);
  if (totals.status === "fulfilled") financials = totals.value.slice(0, ADMIN_PAGE_SIZE);
  const catalogDescription = catalog.status === "rejected" ? "Catálogo no disponible"
    : catalogPage > 1 || catalog.value.length > ADMIN_PAGE_SIZE ? `Página ${catalogPage} del catálogo`
    : tables.length === 1 ? "1 mesa en el local" : `${tables.length} mesas en el local`;

  return (
    <div className="space-y-10">
      <PageHeader
        title="Mesas"
        description="Salas en vivo, resultados por mesa y configuración del local."
        actions={<CreateTableModal />}
      />

      <section aria-labelledby="live-title">
        <SectionHeading
          id="live-title"
          title="Salas en vivo"
          description={live.status === "rejected" ? "Sin conexión al motor" : `${games.length} ${games.length === 1 ? "sala activa" : "salas activas"}`}
          actions={<CleanupStaleGamesButton />}
        />

        {live.status === "rejected" ? <p role="alert">No se pudieron consultar las salas en vivo.</p> : games.length === 0 ? (
          <Card>
            <EmptyState
              icon={<Gamepad2 />}
              title="Sin partidas en vivo"
              description="Cuando un jugador se siente en una mesa, la sala aparece aquí con sus potes y jugadores."
            />
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {games.map((game) => {
              const status = STATUS[game.status] ?? { label: game.status, tone: "neutral" as Tone };
              return (
                <Card key={game.id} className="flex flex-col">
                  <div className="flex flex-col gap-3 border-b border-adm-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <StatusDot tone={status.tone} pulse={game.status === "playing"} />
                        <p className="truncate text-[14px] font-semibold text-adm-fg">{game.name}</p>
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </div>
                      <p className="mt-0.5 font-mono text-[12px] text-adm-fg-subtle">{game.table_reference && `${game.table_reference} · `}Sala {game.display_reference ?? game.id.split("-")[0]}</p>
                    </div>
                    <Link className="text-sm text-adm-accent" href={`/admin/spectate/${game.id}`}>Supervisar</Link>
                    <TableControls gameId={`${game.id}:${game.gameId}`} currentStatus={game.status} />
                  </div>

                  <dl className="border-b border-adm-line px-4 py-3">
                    <dt className="text-[12px] text-adm-fg-muted">Entrada mín.</dt>
                    <dd className="mt-1 font-mono text-[15px] tabular-nums text-adm-fg">{formatAdminChips(game.min_bet_cents)}</dd>
                  </dl>

                  <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-3">
                    <p className="text-[13px] font-medium text-adm-fg">
                      Jugadores <span className="font-mono text-adm-fg-muted">{game.players.length}/{game.max_players}</span>
                    </p>
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-adm-fg-subtle" title="El admin no ve cartas ni manos activas">
                      <EyeOff className="size-3.5" aria-hidden /> Cartas ocultas
                    </span>
                  </div>
                  {game.players.length === 0 ? (
                    <p className="px-4 pb-4 text-[13px] text-adm-fg-muted">Mesa libre, esperando jugadores.</p>
                  ) : (
                    <ul className="divide-y divide-adm-line">
                      {game.players.map((player) => (
                        <li key={player.id} className="group flex items-center gap-3 px-4 py-2.5">
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-adm-line-strong font-mono text-[11px] text-adm-fg-muted">
                            {player.seat_number}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-medium text-adm-fg">{player.display_name}</p>
                          </div>
                          <Badge>{player.status}</Badge>
                          <PlayerControls gameId={`${game.id}:${game.gameId}`} playerId={player.id} />
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="fin-title">
        <SectionHeading id="fin-title" title="Resultados por mesa" description="Apuestas, premios y rake acumulados" />
        <ResponsiveDataView
          caption="Resultados por mesa"
          columns={[
            {
              key: "table",
              header: "Mesa",
              render: (f) => (
                <div className="min-w-0">
                  <p className="truncate font-medium text-adm-fg">{f.table_name}</p>
                  <p className="font-mono text-[12px] text-adm-fg-subtle">{f.game_type}</p>
                </div>
              ),
            },
            { key: "games", header: "Partidas", align: "right", render: (f) => <span className="font-mono tabular-nums">{f.total_games}</span> },
            { key: "players", header: "Jugadores", align: "right", render: (f) => <span className="font-mono tabular-nums">{f.unique_players}</span> },
            { key: "bets", header: "Apostado", align: "right", render: (f) => <span className="font-mono tabular-nums">{formatAdminChips(f.total_bets_cents)}</span> },
            { key: "winnings", header: "Premios", align: "right", render: (f) => <span className="font-mono tabular-nums">{formatAdminChips(f.total_winnings_cents)}</span> },
            { key: "rake", header: "Rake", align: "right", render: (f) => <span className="font-mono tabular-nums text-adm-success">{formatAdminChips(f.total_rake_cents)}</span> },
            { key: "activity", header: "Última actividad", align: "right", render: (f) => <span className="text-adm-fg-muted">{formatDate(f.last_activity)}</span> },
          ]}
          data={financials}
          keyExtractor={(f) => f.table_id}
          emptyMessage={totals.status === "rejected" ? "No se pudieron cargar los resultados" : resultsPage > 1 ? "No hay resultados en esta página" : "Aún no hay resultados"}
          emptyDescription={totals.status === "fulfilled" && resultsPage === 1 ? "Los totales aparecen cuando se juega la primera partida en una mesa." : undefined}
          renderCard={(f) => (
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-adm-fg">{f.table_name}</p>
                  <p className="font-mono text-[12px] text-adm-fg-subtle">{f.game_type}</p>
                </div>
                <p className="shrink-0 font-mono text-[14px] tabular-nums text-adm-success">{formatAdminChips(f.total_rake_cents)}</p>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px]">
                <dt className="text-adm-fg-muted">Partidas</dt><dd className="text-right font-mono tabular-nums">{f.total_games}</dd>
                <dt className="text-adm-fg-muted">Jugadores</dt><dd className="text-right font-mono tabular-nums">{f.unique_players}</dd>
                <dt className="text-adm-fg-muted">Apostado</dt><dd className="text-right font-mono tabular-nums">{formatAdminChips(f.total_bets_cents)}</dd>
                <dt className="text-adm-fg-muted">Premios</dt><dd className="text-right font-mono tabular-nums">{formatAdminChips(f.total_winnings_cents)}</dd>
              </dl>
              <p className="text-[12px] text-adm-fg-subtle">Última actividad: {formatDate(f.last_activity, false)}</p>
            </div>
          )}
        />
        <AdminPagination
          label="Páginas de resultados" page={resultsPage} count={totals.status === "fulfilled" ? totals.value.length : 0}
          href={(page) => tablesHref(page, catalogPage, "fin-title")}
        />
      </section>

      <section aria-labelledby="cfg-title">
        <SectionHeading id="cfg-title" title="Configuración de mesas" description={catalogDescription} />
        <ResponsiveDataView
          caption="Mesas configuradas"
          columns={[
            {
              key: "name",
              header: "Mesa",
              render: (table) => (
                <div className="min-w-0">
                  <p className="truncate font-medium text-adm-fg">{table.name}</p>
                  <p id={`table-${table.id}`} className="font-mono text-[12px] text-adm-fg-subtle">{table.display_reference ?? table.id.substring(0, 8)}</p>
                </div>
              ),
            },
            { key: "game_type", header: "Tipo", render: (table) => <Badge>{table.game_type}</Badge> },
            { key: "capacity", header: "Capacidad", align: "right", render: (table) => <span className="font-mono tabular-nums">{table.max_players} jugadores</span> },
            {
              key: "min_entry",
              header: "Entrada mín.",
              align: "right",
              render: (table) => <span className="font-mono tabular-nums">{formatAdminChips(table.min_entry_cents || table.min_bet)}</span>,
            },
            {
              key: "actions",
              header: "Acciones",
              align: "right",
              render: (table) => (
                <div className="flex justify-end gap-1">
                  <CreateTableModal table={table} />
                  <TableActiveToggle tableId={table.id} isActive={!!table.is_active} />
                  <DeleteTableButton tableId={table.id} />
                </div>
              ),
            },
          ]}
          data={tables}
          keyExtractor={(table) => table.id}
          emptyMessage={catalog.status === "rejected" ? "No se pudo cargar el catálogo" : catalogPage > 1 ? "No hay mesas en esta página" : "No hay mesas configuradas"}
          emptyDescription={catalog.status === "fulfilled" && catalogPage === 1 ? "Crea la primera mesa con el botón Nueva mesa." : undefined}
          emptyIcon={<LayoutGrid />}
          renderCard={(table) => (
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate font-medium text-adm-fg">{table.name}</p>
                  <Badge>{table.game_type}</Badge>
                </div>
                <p className="mt-0.5 font-mono text-[12px] tabular-nums text-adm-fg-muted">
                  {table.display_reference && `${table.display_reference} · `}{table.max_players} jugadores · entrada {formatAdminChips(table.min_entry_cents || table.min_bet)}
                </p>
              </div>
              <CreateTableModal table={table} />
              <TableActiveToggle tableId={table.id} isActive={!!table.is_active} />
              <DeleteTableButton tableId={table.id} size="sm" />
            </div>
          )}
        />
        <AdminPagination
          label="Páginas de configuración" page={catalogPage} count={catalog.status === "fulfilled" ? catalog.value.length : 0}
          href={(page) => tablesHref(resultsPage, page, "cfg-title")}
        />
      </section>
    </div>
  );
}
