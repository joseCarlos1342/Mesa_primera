"use client";

import { Trash2 } from "lucide-react";
import { cleanupStaleGames } from "@/app/actions/admin-tables";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "./ui/button";

export function CleanupStaleGamesButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  const handleCleanup = async () => {
    if (!confirm("¿Cerrar solo esperas de más de dos horas sin jugadores, movimientos ni recuperación?")) return;
    setPending(true);
    try {
      const result = await cleanupStaleGames();
      alert(`Limpieza completada: ${result.cleaned} partidas cerradas.`);
      router.refresh();
    } catch (err: unknown) {
      alert("Error: " + (err instanceof Error ? err.message : "No se confirmó la limpieza."));
    } finally {
      setPending(false);
    }
  };

  return (
    <Button type="button" size="sm" disabled={pending} onClick={handleCleanup} icon={<Trash2 aria-hidden />}>
      {pending ? "Limpiando..." : "Limpiar huérfanas"}
    </Button>
  );
}
