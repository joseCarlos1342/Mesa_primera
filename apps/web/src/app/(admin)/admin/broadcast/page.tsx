"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, History, Send, Settings, ShieldAlert, Sparkles, Zap } from "lucide-react";
import { sendBroadcast } from "@/app/actions/admin-broadcast";
import type { BroadcastInput, BroadcastType } from "@/lib/broadcast";
import { Badge, type Tone } from "@/components/admin/ui/badge";
import { Button, ButtonLink } from "@/components/admin/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/admin/ui/card";
import { Input, Textarea } from "@/components/admin/ui/field";
import { PageHeader } from "@/components/admin/ui/page-header";
import { cn } from "@/lib/utils";

const NOTIFICATION_TYPES: { [K in BroadcastType]: { id: K; label: string; short: string; icon: typeof Sparkles; tone: Tone } } = {
  system_announcement: { id: "system_announcement", label: "Anuncio del Sistema", short: "Anuncio", icon: Sparkles, tone: "accent" },
  maintenance: { id: "maintenance", label: "Mantenimiento", short: "Mantenimiento", icon: Settings, tone: "warning" },
  promo: { id: "promo", label: "Promoción / Bono", short: "Promoción", icon: Zap, tone: "success" },
  security: { id: "security", label: "Alerta de Seguridad", short: "Seguridad", icon: ShieldAlert, tone: "danger" },
};

const TITLE_MAX = 80;
const BODY_MAX = 500;

export default function AdminBroadcastPage() {
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState<number | null>(null);
  const [formData, setFormData] = useState<BroadcastInput>({
    title: "",
    body: "",
    type: "system_announcement",
  });

  useEffect(() => {
    if (success === null) return;
    const timer = setTimeout(() => setSuccess(null), 5000);
    return () => clearTimeout(timer);
  }, [success]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || !confirm("¿Confirmas el envío masivo? Esta acción notificará a todos los jugadores y no se puede deshacer.")) return;

    setLoading(true);
    setSuccess(null);
    try {
      const result = await sendBroadcast(formData);
      setSuccess(result.audienceCount);
      // Si se empezó otro aviso mientras llegaba la respuesta, conservarlo.
      setFormData(current => current === formData ? { title: "", body: "", type: "system_announcement" } : current);
    } catch (error: unknown) {
      alert("Error al enviar broadcast: " + (error instanceof Error ? error.message : "No se pudo confirmar el envío."));
    } finally {
      setLoading(false);
    }
  };

  const selectedType = NOTIFICATION_TYPES[formData.type];
  const SelectedIcon = selectedType.icon;

  return (
    <div>
      <PageHeader
        title="Broadcast"
        description="Notificación global a todos los jugadores: llega como push y queda en su bandeja."
        actions={<ButtonLink href="/admin/broadcast/history" size="sm" icon={<History aria-hidden />}>Historial</ButtonLink>}
      />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <form onSubmit={handleSubmit}>
            <CardHeader title="Nuevo mensaje" description="Úsalo solo para avisos importantes: cada envío interrumpe a todos los jugadores." />
            <CardBody className="space-y-5">
              <fieldset>
                <legend className="mb-1.5 text-[13px] font-medium text-adm-fg">Tipo</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {Object.values(NOTIFICATION_TYPES).map((type) => {
                    const Icon = type.icon;
                    const isActive = formData.type === type.id;
                    return (
                      <button
                        key={type.id}
                        type="button"
                        aria-pressed={isActive}
                        aria-label={type.label}
                        onClick={() => setFormData({ ...formData, type: type.id })}
                        className={cn(
                          "flex h-10 items-center justify-center gap-2 rounded-[6px] border px-2 text-[13px] font-medium transition-colors",
                          isActive ? "border-adm-inverse bg-adm-inverse text-adm-inverse-fg" : "border-adm-line-strong text-adm-fg-muted hover:bg-adm-hover hover:text-adm-fg",
                        )}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden />
                        <span className="truncate">{type.short}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <label htmlFor="broadcast-title" className="text-[13px] font-medium text-adm-fg">Título</label>
                  <span className="font-mono text-[12px] text-adm-fg-subtle">{formData.title.length}/{TITLE_MAX}</span>
                </div>
                <Input
                  id="broadcast-title"
                  type="text"
                  required
                  maxLength={TITLE_MAX}
                  placeholder="Ej: Nuevo Gran Torneo el viernes..."
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <label htmlFor="broadcast-body" className="text-[13px] font-medium text-adm-fg">Mensaje</label>
                  <span className="font-mono text-[12px] text-adm-fg-subtle">{formData.body.length}/{BODY_MAX}</span>
                </div>
                <Textarea
                  id="broadcast-body"
                  required
                  rows={5}
                  maxLength={BODY_MAX}
                  placeholder="Escribe los detalles aquí... Recuerda ser conciso e impactante."
                  className="min-h-36 resize-none"
                  value={formData.body}
                  onChange={(e) => setFormData({ ...formData, body: e.target.value })}
                />
              </div>
            </CardBody>
            <CardFooter
              hint={
                success !== null ? (
                  <span role="status" className="inline-flex items-center gap-1.5 text-adm-success">
                    <CheckCircle2 className="size-4" aria-hidden />
                    <span><span className="font-mono">{success}</span> destinatarios en la aplicación.</span>
                  </span>
                ) : (
                  "Se pedirá confirmación antes de enviar."
                )
              }
            >
              {success !== null ? (
                <Button onClick={() => setSuccess(null)}>Entendido</Button>
              ) : null}
              <Button type="submit" variant="primary" loading={loading} disabled={!formData.title || !formData.body} icon={<Send aria-hidden />}>
                {loading ? "Enviando…" : "Ejecutar envío"}
              </Button>
            </CardFooter>
          </form>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Vista previa" description="Así lo verá el jugador." />
            <CardBody>
              <div className="rounded-xl border border-adm-line bg-adm-surface-2 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2">
                    <span className="flex size-7 items-center justify-center rounded-[6px] border border-adm-line-strong bg-adm-surface">
                      <SelectedIcon className="size-3.5 text-adm-fg" aria-hidden />
                    </span>
                    <Badge tone={selectedType.tone}>{selectedType.label}</Badge>
                  </span>
                  <span className="font-mono text-[11px] text-adm-fg-subtle">ahora</span>
                </div>
                <p className="break-words text-[14px] font-semibold text-adm-fg">{formData.title || "Tu título de impacto"}</p>
                <p className="mt-1 line-clamp-4 break-words text-[13px] leading-relaxed text-adm-fg-muted">
                  {formData.body || "Aquí se mostrará el cuerpo del mensaje. Los jugadores verán esto al entrar al lobby o durante su sesión activa de juego."}
                </p>
              </div>
            </CardBody>
            <CardFooter>
              <ButtonLink href="/admin/broadcast/history" size="sm" variant="ghost">
                Ver detalles de envíos
              </ButtonLink>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader title="Antes de enviar" />
            <CardBody className="pt-3">
              <ul className="space-y-2 text-[13px] text-adm-fg-muted">
                <li><span className="font-medium text-adm-fg">Global:</span> se publica en la bandeja de los jugadores.</li>
                <li><span className="font-medium text-adm-fg">Bandeja:</span> queda en el historial de cada jugador.</li>
                <li><span className="font-medium text-adm-fg">Sin spam:</span> resérvalo para avisos críticos.</li>
              </ul>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
