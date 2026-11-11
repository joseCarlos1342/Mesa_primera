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
    if (!confirm("¿Limpiar partidas huérfanas (más de 2h sin actividad)?")) return;
    setPending(true);
    try {
      const result = await cleanupStaleGames();
      alert(`Limpieza completada: ${result.cleaned} partidas cerradas.`);
      router.refresh();
    } catch (err: any) {
      alert("Error: " + err.message);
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
