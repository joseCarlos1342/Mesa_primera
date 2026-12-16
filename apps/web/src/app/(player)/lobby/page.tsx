import { Lobby } from "@/components/game/Lobby";
import { getLobbyTables } from "@/app/actions/admin-tables";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function LobbyPage() {
  try {
    return <Lobby lobbyTables={await getLobbyTables()} />;
  } catch (err) {
    console.error("[LobbyPage] Error fetching lobby tables:", err);
    return <Lobby />;
  }
}
