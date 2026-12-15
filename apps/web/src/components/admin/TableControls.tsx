"use client";

import { useState } from "react";
import { Play, Pause, XCircle } from "lucide-react";
import { setGameStatus } from "@/app/actions/admin-tables";
import { useRouter } from "next/navigation";
import { Button } from "./ui/button";

export function TableControls({ gameId, currentStatus }: { gameId: string, currentStatus: string }) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleStatusChange = async (newStatus: "playing" | "paused" | "closed_by_admin") => {
    if (newStatus === "closed_by_admin" && !confirm("¿Cerrar sala? Se cancelará la mano y se devolverán los aportes pendientes. Se conservan los premios pagados y la banda.")) return;
    
    setLoading(true);
    try {
      const result = await setGameStatus(gameId, newStatus);
      if (result?.warning) alert(result.warning);
      router.refresh(); // Refresh the page to reflect new data
    } catch (e: any) {
      alert("Error al cambiar estado: " + e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-wrap gap-2">
      {currentStatus === 'playing' && (
        <Button size="sm" onClick={() => handleStatusChange("paused")} disabled={loading} icon={<Pause aria-hidden />}>
          Pausar
        </Button>
      )}
      {currentStatus === 'paused' && (
        <Button size="sm" onClick={() => handleStatusChange("playing")} disabled={loading} icon={<Play aria-hidden />}>
          Reanudar
        </Button>
      )}
      <Button size="sm" variant="danger" onClick={() => handleStatusChange("closed_by_admin")} disabled={loading} icon={<XCircle aria-hidden />}>
        Cerrar sala
      </Button>
    </div>
  );
}
