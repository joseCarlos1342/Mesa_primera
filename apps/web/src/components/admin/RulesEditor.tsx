"use client";

import { useState } from "react";
import { updateRulebook } from "@/app/actions/admin-settings";
import { Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "./ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "./ui/card";
import { Textarea } from "./ui/field";

export function RulesEditor({ initialContent }: { initialContent: string }) {
  const [content, setContent] = useState(initialContent);
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleSave = async () => {
    setLoading(true);
    try {
      await updateRulebook(content);
      alert("Reglamento guardado exitosamente.");
      router.refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Error desconocido";
      alert("Error guardando el reglamento: " + message);
    } finally {
      setLoading(false);
    }
  };

  const dirty = content !== initialContent;

  return (
    <Card>
      <CardHeader title="Reglamento" description="Se publica en la sección de reglas del jugador." />
      <CardBody>
        <label htmlFor="rules-editor" className="sr-only">Reglamento en Markdown</label>
        <Textarea
          id="rules-editor"
          className="min-h-[420px] resize-y font-mono text-[13px]"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Escribe el reglamento en formato Markdown..."
        />
      </CardBody>
      <CardFooter hint={dirty ? "Hay cambios sin guardar." : "Sin cambios pendientes."}>
        <Button variant="primary" onClick={handleSave} disabled={!dirty} loading={loading} icon={<Save aria-hidden />}>
          Guardar cambios
        </Button>
      </CardFooter>
    </Card>
  );
}
