"use client";

import { useState, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { Download, X } from "lucide-react";
import type { InstallPromptEvent } from "@/instrumentation-client";
import { ConfirmDialog } from "@/components/player/ConfirmDialog";
import { playerButton } from "@/components/player/PlayerUI";

const guides = {
  ios: {
    title: "Instalar en iPhone o iPad",
    steps: ["Abre el juego en Safari y toca Compartir.", "Selecciona Añadir a pantalla de inicio.", "Activa Abrir como app web si aparece y toca Agregar."],
  },
  android: {
    title: "Instalar en Android",
    steps: ["Abre el juego en Chrome y toca el menú de tres puntos.", "Toca Añadir a la pantalla de inicio y elige Instalar.", "Confirma y abre 4 Ases desde el nuevo icono."],
  },
  mac: {
    title: "Instalar en Mac",
    steps: ["Abre el juego en Safari.", "En el menú Archivo, elige Añadir al Dock y confirma.", "Si no ves la opción, abre el juego en Chrome y busca Instalar en la barra de direcciones."],
  },
  desktop: {
    title: "Instalar en tu computador",
    steps: ["Abre el juego en Chrome o Edge.", "Busca el icono de instalación en la barra de direcciones o la opción Instalar en el menú del navegador.", "Confirma la instalación y abre 4 Ases desde tus aplicaciones."],
  },
};

function platform() {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Edg/.test(ua)) return "mac";
  return "desktop";
}

const dismissal = "pwa-install-dismissed";

export function PWAInstallPrompt({ loginAt }: { loginAt?: string }) {
  const dashboard = usePathname() === "/dashboard";
  const [deferredPrompt, setDeferredPrompt] = useState<InstallPromptEvent | null>(null);
  const [showBanner, setShowBanner] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [busy, setBusy] = useState(false);
  const bannerTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!dashboard || window.matchMedia?.("(display-mode: standalone)").matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone) return;
    try {
      const last = localStorage.getItem(dismissal);
      if (last && (loginAt ? last === loginAt : Date.now() - Number(last) < 86400000)) return;
    } catch { /* Algunos navegadores restringen el almacenamiento. */ }

    bannerTimer.current = window.setTimeout(() => {
      if (window.mesaInstallPrompt) setDeferredPrompt(window.mesaInstallPrompt);
      setShowBanner(true);
    }, 1500);
    const handler = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as InstallPromptEvent);
    };
    const installed = () => {
      window.clearTimeout(bannerTimer.current);
      setShowBanner(false);
      setShowGuide(false);
      setDeferredPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", handler);
    window.addEventListener("appinstalled", installed);
    return () => {
      window.clearTimeout(bannerTimer.current);
      window.removeEventListener("beforeinstallprompt", handler);
      window.removeEventListener("appinstalled", installed);
    };
  }, [dashboard, loginAt]);

  const handleDismiss = () => {
    window.clearTimeout(bannerTimer.current);
    setShowBanner(false);
    setShowGuide(false);
    try {
      localStorage.setItem(dismissal, loginAt ?? String(Date.now()));
    } catch { /* El cierre sigue funcionando sin almacenamiento. */ }
  };

  const handleInstall = async () => {
    if (busy) return;
    if (!deferredPrompt) {
      setShowGuide(true);
      return;
    }
    setBusy(true);
    delete window.mesaInstallPrompt;
    setDeferredPrompt(null);
    try {
      await deferredPrompt.prompt();
      if ((await deferredPrompt.userChoice).outcome === "accepted") handleDismiss();
    } catch {
      setShowGuide(true);
    } finally {
      setBusy(false);
    }
  };

  if (!dashboard || !showBanner) return null;
  const guide = guides[platform()];

  return (
    <>
      <div
        hidden={showGuide}
        role="region"
        aria-label="Instalar la app"
        className="fixed inset-x-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 mx-auto max-w-md lg:bottom-8"
      >
        <div className="relative rounded-lg border border-border-brass/80 bg-surface-wood p-4 shadow-[0_16px_36px_-12px_rgba(0,0,0,0.9)]">
          <button
            type="button"
            onClick={handleDismiss}
            className="absolute right-1.5 top-1.5 inline-flex h-11 w-11 items-center justify-center rounded-lg text-text-muted-warm transition-colors hover:text-text-premium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
            aria-label="Cerrar"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>

          <div className="flex items-center gap-3 pr-10">
            <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-border-brass/70 bg-surface-leather text-brand-gold-light">
              <Download className="h-6 w-6" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold text-text-premium">Instalar 4 Ases</p>
              <p className="text-base text-text-muted-warm">Abre el juego con un toque y disfruta de la mesa a pantalla completa.</p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleInstall}
            disabled={busy}
            className={`${playerButton.primary} mt-4 w-full`}
          >
            {busy ? "Instalando…" : deferredPrompt ? "Instalar app" : "Ver instrucciones"}
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={showGuide}
        title={guide.title}
        confirmLabel="Entendido"
        cancelLabel={null}
        onConfirm={handleDismiss}
        onCancel={handleDismiss}
      >
        <ol className="list-decimal space-y-3 pl-6 text-lg text-text-body-warm marker:font-bold marker:text-brand-gold-light">
          {guide.steps.map(step => <li key={step}>{step}</li>)}
        </ol>
      </ConfirmDialog>
    </>
  );
}
