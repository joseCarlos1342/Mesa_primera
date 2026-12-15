"use client"

import { useEffect, useState } from "react"
import { Check, ChevronRight, Download, Loader2, X } from "lucide-react"

import { AccessHelp } from "@/components/auth/access-help"
import { useRequirementCheck } from "@/hooks/useRequirementCheck"
import { ConfirmDialog } from "@/components/player/ConfirmDialog"
import { isIOSUserAgent, type RequirementItem } from "@/lib/browser-requirements"

interface RequirementsGateProps {
	children: React.ReactNode
	/** Se llama al pulsar "Volver" cuando el jugador no puede cumplir los requisitos. */
	onExit?: () => void
}

function RequirementRow({ item }: { item: RequirementItem }) {
	const icon =
		item.state === "pass" ? (
			<Check className="h-5 w-5 text-[#5fd38d]" aria-hidden="true" />
		) : item.state === "pending" ? (
			<Loader2 className="h-5 w-5 text-brand-gold-light" aria-hidden="true" />
		) : (
			<X className="h-5 w-5 text-[#e74c3c]" aria-hidden="true" />
		)
	return (
		<li className="flex items-start gap-3 border-b border-[#8b6b2e]/30 py-3 last:border-b-0">
			<span className="mt-0.5 shrink-0">{icon}</span>
			<div className="min-w-0">
				<div className="flex flex-wrap items-center gap-2">
					<p className="text-lg font-semibold text-text-premium">{item.label}</p>
					{!item.mandatory && (
						<span className="rounded-full border border-[#8b6b2e]/50 px-2 py-0.5 text-xs font-semibold text-[#bdb7a6]">
							Opcional
						</span>
					)}
				</div>
				<p className="text-base text-[#bdb7a6]">{item.hint}</p>
			</div>
		</li>
	)
}

/**
 * Puerta bloqueante antes de sentarse a la mesa: comprueba navegador, permisos
 * (micrófono y avisos) y dispositivo. El jugador no entra hasta cumplirlos.
 */
export function RequirementsGate({ children, onExit }: RequirementsGateProps) {
	const { items, blocked, ready, requestPermissions } = useRequirementCheck()
	const [isRequesting, setIsRequesting] = useState(false)
	const [showIOSGuide, setShowIOSGuide] = useState(false)

	const appItem = items.find((item) => item.id === "app")
	const inAppBlocked = items.find((item) => item.id === "browser")?.state === "fail"
	const deviceBlocked = items.find((item) => item.id === "device" && item.mandatory)?.state === "fail"
	const needsPermission = items.some(
		(item) => item.mandatory && item.state !== "pass" && (item.id === "microphone" || item.id === "notifications")
	)
	const canRequestPermissions = !inAppBlocked && !deviceBlocked && needsPermission
	const needsInstall = appItem?.state !== "pass" && !inAppBlocked && !deviceBlocked && (needsPermission || Boolean(appItem?.mandatory))
	const isIOS = isIOSUserAgent(navigator.userAgent)

	useEffect(() => {
		// Desbloquea el audio del juego con el primer gesto, como exige Safari.
		const unlock = () => {
			const Ctor =
				window.AudioContext ??
				(window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
			if (!Ctor) return
			const context = new Ctor()
			void context.resume().then(() => context.close()).catch(() => {})
			window.removeEventListener("pointerdown", unlock)
		}
		window.addEventListener("pointerdown", unlock, { once: true })
		return () => window.removeEventListener("pointerdown", unlock)
	}, [])

	// Evita un parpadeo antes de la detección en el cliente.
	if (!ready) return null

	if (!blocked) return <>{children}</>

	const handleRequest = async () => {
		setIsRequesting(true)
		await requestPermissions()
		setIsRequesting(false)
	}

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="requisitos-titulo"
			className="fixed inset-0 z-[1000] flex flex-col overflow-y-auto bg-[#0a0a0a] px-5 py-8 text-text-premium"
		>
			<div className="mx-auto w-full max-w-md">
				<h1 id="requisitos-titulo" className="font-display text-3xl font-bold leading-tight">
					Antes de sentarte a la mesa
				</h1>
				<p className="mt-2 text-lg text-[#d9d3bf]">
					Tu navegador no cumple un requisito indispensable para conectarse a la mesa. El micrófono,
					la voz y los avisos son opcionales.
				</p>

				<ul className="mt-5 rounded-xl border border-[#8b6b2e]/70 bg-[#120806] px-4 py-1">
					{items.map((item) => (
						<RequirementRow key={item.id} item={item} />
					))}
				</ul>

				{canRequestPermissions && (
					<button
						type="button"
						onClick={handleRequest}
						disabled={isRequesting}
						aria-busy={isRequesting || undefined}
						className="mt-5 inline-flex min-h-14 w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b044] text-lg font-semibold text-[#0a0a0a] transition-colors hover:bg-[#f0d78c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-60"
					>
						{isRequesting ? "Pidiendo permiso…" : "Permitir micrófono y avisos"}
						{!isRequesting && <ChevronRight className="h-5 w-5" aria-hidden="true" />}
					</button>
				)}

				{needsInstall && (
					<button
						type="button"
						onClick={() => setShowIOSGuide(true)}
						className="mt-3 inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-lg border border-[#8b6b2e] text-lg font-semibold text-text-premium transition-colors hover:border-[#e2b044] hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
					>
						<Download className="h-5 w-5" aria-hidden="true" />
						Instalar la app
					</button>
				)}

				{onExit && (
					<button
						type="button"
						onClick={onExit}
						className="mt-3 inline-flex min-h-12 w-full items-center justify-center rounded-lg text-lg text-[#bdb7a6] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
					>
						Volver a las mesas
					</button>
				)}
				<AccessHelp />
			</div>

			<ConfirmDialog
				open={showIOSGuide}
				title={isIOS ? "Instalar en iPhone o iPad" : "Instalar la app"}
				confirmLabel="Entendido"
				cancelLabel={null}
				onConfirm={() => setShowIOSGuide(false)}
				onCancel={() => setShowIOSGuide(false)}
			>
				<ol className="space-y-3 text-lg text-[#d9d3bf]">
					{isIOS ? (
						<>
							<li>1. Toca el botón Compartir en Safari.</li>
							<li>2. Desliza y toca «Añadir a pantalla de inicio».</li>
							<li>3. Toca «Agregar» y abre el juego desde el icono nuevo.</li>
						</>
					) : (
						<>
							<li>1. Abre el menú del navegador (⋮ o ···).</li>
							<li>2. Toca «Instalar app» o «Añadir a pantalla de inicio».</li>
							<li>3. Abre el juego desde el icono nuevo.</li>
						</>
					)}
				</ol>
			</ConfirmDialog>
		</div>
	)
}
