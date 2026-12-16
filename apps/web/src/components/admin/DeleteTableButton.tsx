"use client";

import { Trash2 } from "lucide-react";
import { deleteTable } from "@/app/actions/admin-tables";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "./ui/button";

/** `size` se mantiene por compatibilidad; el botón siempre es un icono de 40px (36px en escritorio). */
export function DeleteTableButton({ tableId }: { tableId: string; size?: "sm" | "md" }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  const handleDelete = async () => {
    if (!confirm("¿Eliminar configuración de mesa?")) return;
    setPending(true);
    try {
      const result = await deleteTable(tableId);
      if (result?.warning) alert(result.warning);
      router.refresh();
    } catch (err: any) {
      alert("Error: " + err.message);
    } finally {
      setPending(false);
    }
  };

  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      disabled={pending}
      onClick={handleDelete}
      className="hover:text-adm-danger"
      title="Eliminar mesa"
      aria-label="Eliminar mesa"
    >
      <Trash2 aria-hidden />
    </Button>
  );
}
