"use client";

import { useState, useEffect } from "react";
import { Download, Share, X } from "lucide-react";
import { ConfirmDialog } from "@/components/player/ConfirmDialog";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function PWAInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [showBanner, setShowBanner] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    // Don't show if already installed (standalone mode)
    if (window.matchMedia("(display-mode: standalone)").matches) return;
    if ((navigator as any).standalone) return;

    // Check if dismissed recently (24h cooldown)
    let dismissed: string | null = null;
    try { dismissed = localStorage.getItem("pwa-install-dismissed"); } catch { /* modo privado */ }
    if (dismissed && Date.now() - parseInt(dismissed) < 86400000) return;

    // Detect iOS
    const ua = navigator.userAgent;
    const isiOS = /iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream;
    setIsIOS(isiOS);

    if (isiOS) {
      // iOS doesn't fire beforeinstallprompt — show manual guide
      const timer = window.setTimeout(() => setShowBanner(true), 3000);
      return () => window.clearTimeout(timer);
    }

    let timer: number;
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setShowBanner(true), 2000);
    };

    window.addEventListener("beforeinstallprompt", handler);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeinstallprompt", handler);
    };
  }, []);

  const handleInstall = async (prompt: BeforeInstallPromptEvent | null) => {
    if (!prompt) {
      setShowIOSGuide(true);
      return;
    }
    setDeferredPrompt(null);
    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      if (outcome === "accepted") setShowBanner(false);
    } catch {
      setShowBanner(false);
    }
  };

  const handleDismiss = () => {
    setShowBanner(false);
    setShowIOSGuide(false);
    try { localStorage.setItem("pwa-install-dismissed", Date.now().toString()); } catch { /* modo privado */ }
  };

  if (!showBanner) return null;

  return (
    <>
      <div
        hidden={showIOSGuide}
        role="region"
        aria-label="Instalar la app"
        className="fixed inset-x-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 mx-auto max-w-md lg:bottom-8"
      >
        <div className="relative rounded-lg border border-[#8b6b2e]/80 bg-[#120806] p-4 shadow-[0_16px_36px_-12px_rgba(0,0,0,0.9)]">
          <button
            type="button"
            onClick={handleDismiss}
            className="absolute right-1.5 top-1.5 inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#bdb7a6] transition-colors hover:text-text-premium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
            aria-label="Cerrar"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>

          <div className="flex items-center gap-3 pr-10">
            <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#8b6b2e]/70 bg-[#0a2c20] text-brand-gold-light">
              <Download className="h-6 w-6" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold text-text-premium">Instalar 4 Ases</p>
              <p className="text-base text-[#bdb7a6]">Juega a pantalla completa, sin la barra del navegador.</p>
            </div>
          </div>

          {(isIOS || deferredPrompt) && <button
            type="button"
            onClick={() => handleInstall(deferredPrompt)}
            className="mt-4 inline-flex min-h-12 w-full items-center justify-center rounded-lg border border-[#8b6b2e]/80 text-lg font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
          >
            {isIOS ? "Ver instrucciones" : "Instalar app"}
          </button>}
        </div>
      </div>

      <ConfirmDialog
        open={showIOSGuide}
        title="Instalar en iPhone o iPad"
        confirmLabel="Entendido"
        cancelLabel={null}
        onConfirm={handleDismiss}
        onCancel={handleDismiss}
      >
        <ol className="space-y-3 text-lg text-[#d9d3bf]">
          <li className="flex items-start gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#c5a059] font-mono text-base text-brand-gold-light">1</span>
            <span>
              Toca el botón <strong className="font-semibold text-text-premium">Compartir</strong>{" "}
              <Share className="inline h-5 w-5 align-text-bottom text-brand-gold-light" aria-hidden="true" /> en Safari
            </span>
          </li>
          <li className="flex items-start gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#c5a059] font-mono text-base text-brand-gold-light">2</span>
            <span>
              Desliza y toca <strong className="font-semibold text-text-premium">Añadir a pantalla de inicio</strong>
            </span>
          </li>
          <li className="flex items-start gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#c5a059] font-mono text-base text-brand-gold-light">3</span>
            <span>
              Toca <strong className="font-semibold text-text-premium">Agregar</strong>
            </span>
          </li>
        </ol>
      </ConfirmDialog>
    </>
  );
}
