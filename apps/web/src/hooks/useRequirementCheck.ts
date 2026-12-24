"use client"

import { useCallback, useEffect, useState } from "react"

import {
	detectBrowserEnvironment,
	evaluateRequirements,
	hasBlockingRequirements,
	type BrowserEnvironment,
	type PermissionSnapshot,
	type RequirementItem,
} from "@/lib/browser-requirements"

export interface RequirementCheck {
	items: RequirementItem[]
	blocked: boolean
	/** false hasta que corremos la detección en el cliente. */
	ready: boolean
	requestPermissions: () => Promise<void>
}

const initialPermissions: PermissionSnapshot = {
	microphone: "pending",
	notifications: "pending",
}

export function useRequirementCheck(): RequirementCheck {
	const [env, setEnv] = useState<BrowserEnvironment | null>(null)
	const [permissions, setPermissions] = useState<PermissionSnapshot>(initialPermissions)

	// La detección toca window/navigator: solo en el cliente, tras montar.
	useEffect(() => {
		const detected = detectBrowserEnvironment()
		setEnv(detected)

		const current: PermissionSnapshot = { microphone: "pending", notifications: "pending" }
		if (!detected.hasNotificationApi) current.notifications = "unavailable"
		else if (Notification.permission === "granted") current.notifications = "granted"
		else if (Notification.permission === "denied") current.notifications = "denied"

		if (!detected.isSecureContext || !detected.hasGetUserMedia) current.microphone = "unavailable"
		let disposed = false
		let unsubscribe: (() => void) | undefined
		navigator.permissions
			?.query({ name: "microphone" as PermissionName })
			.then((result) => {
				if (disposed) return
				const apply = (state: PermissionState) =>
					setPermissions((prev) => ({
						...prev,
						microphone: state === "granted" ? "granted" : state === "denied" ? "denied" : "pending",
					}))
				apply(result.state)
				// Si el jugador cambia el permiso en los ajustes mientras ve la puerta.
				const sync = () => apply(result.state)
				result.addEventListener("change", sync)
				unsubscribe = () => result.removeEventListener?.("change", sync)
			})
			.catch(() => {
				// Algunos navegadores no permiten consultar el micrófono: queda pendiente.
			})

		setPermissions(current)
		return () => {
			disposed = true
			unsubscribe?.()
		}
	}, [])

	const requestPermissions = useCallback(async () => {
		if (typeof window === "undefined") return

		if (typeof Notification !== "undefined" && Notification.permission === "default") {
			try {
				const result = await Notification.requestPermission()
				setPermissions((prev) => ({
					...prev,
					notifications: result === "granted" ? "granted" : "denied",
				}))
			} catch {
				setPermissions((prev) => ({ ...prev, notifications: "denied" }))
			}
		}

		if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
			setPermissions((prev) => ({ ...prev, microphone: "unavailable" }))
			return
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
			stream.getTracks().forEach((track) => track.stop())
			setPermissions((prev) => ({ ...prev, microphone: "granted" }))
		} catch {
			setPermissions((prev) => ({ ...prev, microphone: "denied" }))
		}
	}, [])

	const items = env ? evaluateRequirements(env, permissions) : []

	return {
		items,
		blocked: env ? hasBlockingRequirements(items) : true,
		ready: env !== null,
		requestPermissions,
	}
}
