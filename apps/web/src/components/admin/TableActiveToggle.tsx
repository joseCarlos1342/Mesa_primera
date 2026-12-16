"use client";

import { useState } from "react";
import { Power } from "lucide-react";
import { toggleTableActive } from "@/app/actions/admin-tables";
import { useRouter } from "next/navigation";
import { Button } from "./ui/button";

export function TableActiveToggle({ tableId, isActive }: { tableId: string; isActive: boolean }) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleToggle = async () => {
    const action = isActive ? "desactivar" : "activar";
    if (!confirm(`¿${isActive ? "Desactivar" : "Activar"} esta mesa?`)) return;

    setLoading(true);
    try {
      const result = await toggleTableActive(tableId, !isActive);
      if (result?.warning) alert(result.warning);
      router.refresh();
    } catch (e: any) {
      alert(`Error al ${action}: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      size="icon"
      variant="ghost"
      onClick={handleToggle}
      disabled={loading}
      aria-pressed={isActive}
      className={isActive ? "text-adm-success" : "text-adm-fg-subtle"}
      title={isActive ? "Desactivar mesa" : "Activar mesa"}
      aria-label={isActive ? "Desactivar mesa" : "Activar mesa"}
    >
      <Power aria-hidden />
    </Button>
  );
}
