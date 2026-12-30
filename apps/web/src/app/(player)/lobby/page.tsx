import { prepareBetaPlayer } from "@/lib/security/beta-campaign";
import { betaEndPanel } from "@/components/player/beta-end";
import { PageHeader, playerButton } from "@/components/player/PlayerUI";
import { Lobby } from "@/components/game/Lobby";
import { getLobbyTables } from "@/app/actions/admin-tables";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function LobbyPage() {
  const access = await prepareBetaPlayer();
  if ('error' in access) {
    const panel = await betaEndPanel();
    if (panel) return panel;
    return (
      <div className="max-w-xl">
        <PageHeader title="Mesas de Beta 1" lead={access.error} back={{ href: "/dashboard", label: "Volver al inicio" }} />
        <a href="/lobby" className={playerButton.primary}>Volver a intentar</a>
      </div>
    );
  }

  try {
    return <Lobby lobbyTables={await getLobbyTables()} />;
  } catch (err) {
    console.error("[LobbyPage] Error fetching lobby tables:", err);
    return <Lobby />;
  }
}
