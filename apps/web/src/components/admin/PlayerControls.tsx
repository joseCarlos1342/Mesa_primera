"use client";

import { useState } from "react";
import { Ban } from "lucide-react";
import { kickPlayer } from "@/app/actions/admin-tables";
import { useRouter } from "next/navigation";
import { Button } from "./ui/button";

export function PlayerControls({ gameId, playerId }: { gameId: string, playerId: string }) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleKick = async () => {
    if (!confirm("¿Estás seguro de expulsar a este jugador de la partida en curso? Si hay una mano se cancelará y se devolverán los aportes pendientes, salvo la banda y los premios pagados.")) return;
    
    setLoading(true);
    try {
      const result = await kickPlayer(gameId, playerId);
      if (result?.warning) alert(result.warning);
      router.refresh();
    } catch (e: any) {
      alert("Error al expulsar: " + e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      size="icon"
      variant="ghost"
      onClick={handleKick}
      disabled={loading}
      className="hover:text-adm-danger"
      title="Expulsar jugador"
      aria-label="Expulsar jugador"
    >
      <Ban aria-hidden />
    </Button>
  );
}
