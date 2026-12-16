// Requisitos para sentarse a la mesa.
//
// `evaluateRequirements` es pura para poder probarla con Jest: recibe lo que se
// detectó del navegador y el estado de los permisos, y devuelve la lista de
// requisitos. `detectBrowserEnvironment` lee los globals del navegador; nunca
// se llama en el servidor.

export type RequirementState = "pass" | "pending" | "fail"

export interface RequirementItem {
	id: RequirementId
	label: string
	hint: string
	state: RequirementState
	mandatory: boolean
}

export type RequirementId =
	| "https"
	| "browser"
	| "app"
	| "websocket"
	| "webrtc"
	| "microphone"
	| "audio"
	| "notifications"
	| "push"
	| "storage"
	| "device"

export interface PermissionSnapshot {
	microphone: "pending" | "granted" | "denied" | "unavailable"
	notifications: "pending" | "granted" | "denied" | "unavailable"
}

export interface BrowserEnvironment {
	isSecureContext: boolean
	userAgent: string
	/** App instalada (display-mode standalone o navigator.standalone en iOS). */
	standalone: boolean
	isIOS: boolean
	hasWebSocket: boolean
	hasRTCPeerConnection: boolean
	hasGetUserMedia: boolean
	hasAudioContext: boolean
	hasNotificationApi: boolean
	hasServiceWorker: boolean
	hasPushManager: boolean
	hasPublicKeyCredential: boolean
	hasStorage: boolean
	hardwareConcurrency: number | null
	deviceMemoryGb: number | null
	jsHeapSizeLimitMb: number | null
}

// Mínimos de dispositivo. Sin datos (Safari no expone deviceMemory ni heap) se
// confía en el navegador: los valores desconocidos no bloquean.
export const MIN_CORES = 2
export const MIN_DEVICE_MEMORY_GB = 2
export const MIN_JS_HEAP_MB = 256

const IN_APP_PATTERNS: RegExp[] = [
	/FBAN|FBAV|FB_IAB|Instagram|Messenger|Threads/i,
	/\bLine\//i,
	/musical_ly|BytedanceWebview|TikTok/i,
	/Twitter/i,
	/Snapchat/i,
	/Pinterest/i,
	/LinkedInApp/i,
	/WhatsApp/i,
	/MicroMessenger/i,
	/GSA\//i,
]

export function isInAppBrowser(userAgent: string): boolean {
	return IN_APP_PATTERNS.some((pattern) => pattern.test(userAgent))
}

export function isIOSUserAgent(userAgent: string, hasTouchEvents = false): boolean {
	return (
		/iPad|iPhone|iPod/.test(userAgent) ||
		// iPadOS 13+ se presenta como Mac con pantalla táctil.
		(/Macintosh/.test(userAgent) && hasTouchEvents)
	)
}

function deviceState(env: BrowserEnvironment): { state: RequirementState; hint: string } {
	const problems: string[] = []
	if (env.hardwareConcurrency !== null && env.hardwareConcurrency < MIN_CORES) {
		problems.push(`tu equipo tiene ${env.hardwareConcurrency} núcleos (mínimo ${MIN_CORES})`)
	}
	if (env.deviceMemoryGb !== null && env.deviceMemoryGb < MIN_DEVICE_MEMORY_GB) {
		problems.push(`solo ${env.deviceMemoryGb} GB de memoria (mínimo ${MIN_DEVICE_MEMORY_GB} GB)`)
	}
	if (env.jsHeapSizeLimitMb !== null && env.jsHeapSizeLimitMb < MIN_JS_HEAP_MB) {
		problems.push(`poca memoria disponible para el navegador (${env.jsHeapSizeLimitMb} MB)`)
	}
	if (problems.length > 0) {
		return {
			state: "fail",
			hint: `Advertencia: tu equipo reporta recursos limitados (${problems.join(", ")}). Puedes jugar, aunque el rendimiento puede variar.`,
		}
	}
	return { state: "pass", hint: "Tu dispositivo tiene recursos suficientes para jugar." }
}

export function evaluateRequirements(
	env: BrowserEnvironment,
	permissions: PermissionSnapshot
): RequirementItem[] {
	const items: RequirementItem[] = []

	items.push({
		id: "https",
		label: "Conexión segura",
		hint: env.isSecureContext
			? "Conexión cifrada (HTTPS)."
			: "Abre el juego con https://, no por una dirección IP o http://.",
		state: env.isSecureContext ? "pass" : "fail",
		mandatory: true,
	})

	const inApp = isInAppBrowser(env.userAgent)
	items.push({
		id: "browser",
		label: "Navegador compatible",
		hint: inApp
			? "Estás dentro de otra app (Instagram, Facebook, TikTok…). Abre el juego en tu navegador: menú ⋮ → «Abrir en Chrome» o «Abrir en Safari»."
			: "Chrome, Edge, Firefox o Safari actualizados.",
		state: inApp ? "fail" : "pass",
		mandatory: true,
	})

	items.push({
		id: "app",
		label: "App instalada",
		hint: env.standalone
			? "Estás usando la app instalada."
			: env.isIOS
				? "Opcional: puedes jugar desde Safari. Instala la app (Compartir → «Añadir a pantalla de inicio») si quieres avisos push."
				: "Opcional: instala la app para jugar a pantalla completa y recibir avisos.",
		state: env.standalone ? "pass" : "pending",
		mandatory: false,
	})

	items.push({
		id: "websocket",
		label: "Conexión en tiempo real",
		hint: env.hasWebSocket ? "Soporta la conexión con la mesa." : "Tu navegador no soporta WebSocket.",
		state: env.hasWebSocket ? "pass" : "fail",
		mandatory: true,
	})

	items.push({
		id: "webrtc",
		label: "Chat de voz",
		hint:
			env.hasRTCPeerConnection && env.hasGetUserMedia
				? "Soporta el chat de voz de la mesa."
				: "Opcional: tu navegador no soporta WebRTC o el micrófono. Puedes jugar sin voz.",
		state: env.hasRTCPeerConnection && env.hasGetUserMedia ? "pass" : "fail",
		mandatory: false,
	})

	const micState: RequirementState =
		permissions.microphone === "granted"
			? "pass"
			: permissions.microphone === "pending"
				? "pending"
				: "fail"
	items.push({
		id: "microphone",
		label: "Micrófono",
		hint:
			permissions.microphone === "granted"
				? "Permiso concedido."
				: permissions.microphone === "denied"
					? "Opcional: permiso bloqueado. Puedes jugar sin hablar o habilitarlo en los ajustes del navegador."
					: permissions.microphone === "unavailable"
						? "Opcional: no disponible (necesita https:// y un navegador compatible). Puedes jugar sin hablar."
						: "Opcional para hablar en la mesa.",
		state: micState,
		mandatory: false,
	})

	items.push({
		id: "audio",
		label: "Audio",
		hint: env.hasAudioContext
			? "Se activa con un toque al entrar."
			: "Opcional: tu navegador no soporta la reproducción de audio. Puedes jugar sin sonido.",
		state: env.hasAudioContext ? "pass" : "fail",
		mandatory: false,
	})

	const notificationState: RequirementState =
		permissions.notifications === "granted"
			? "pass"
			: permissions.notifications === "pending"
				? "pending"
				: "fail"
	items.push({
		id: "notifications",
		label: "Avisos de turno",
		hint:
			permissions.notifications === "granted"
				? "Permiso concedido."
				: permissions.notifications === "denied"
					? "Opcional: permiso bloqueado. Puedes jugar y habilitarlo después en los ajustes."
					: permissions.notifications === "unavailable"
						? "Opcional: tu navegador no soporta avisos."
						: "Opcional para recibir avisos de turno.",
		state: notificationState,
		mandatory: false,
	})

	items.push({
		id: "push",
		label: "Notificaciones push",
		hint:
			env.hasServiceWorker && env.hasPushManager
				? "Tu navegador soporta avisos push."
				: env.isIOS && !env.standalone
					? "Opcional: instala la app en tu iPhone si quieres recibir avisos."
					: "Opcional: tu navegador no soporta notificaciones push.",
		state: env.hasServiceWorker && env.hasPushManager ? "pass" : "fail",
		mandatory: false,
	})

	items.push({
		id: "storage",
		label: "Almacenamiento",
		hint: env.hasStorage
			? "Puede guardar tu sesión."
			: "Habilita las cookies o el almacenamiento local (y evita el modo privado).",
		state: env.hasStorage ? "pass" : "fail",
		mandatory: true,
	})

	const device = deviceState(env)
	items.push({
		id: "device",
		label: "Dispositivo suficiente",
		hint: device.hint,
		state: device.state,
		mandatory: false,
	})

	return items
}

export function hasBlockingRequirements(items: RequirementItem[]): boolean {
	return items.some((item) => item.mandatory && item.state !== "pass")
}

/** Comprueba de forma síncrona los requisitos indispensables antes de reservar asiento. */
export function getBlockingBrowserRequirements(
	env: BrowserEnvironment = detectBrowserEnvironment()
): RequirementItem[] {
	const items = evaluateRequirements(env, { microphone: "pending", notifications: "pending" })
	return items.filter((item) => item.mandatory && item.state !== "pass")
}

// Solo en navegador. Devuelve datos conservadores si algunos globals no existen.
export function detectBrowserEnvironment(): BrowserEnvironment {
	const nav = typeof navigator !== "undefined" ? navigator : undefined
	const userAgent = nav?.userAgent ?? ""
	const isIOS = isIOSUserAgent(
		userAgent,
		typeof document !== "undefined" && "ontouchend" in document
	)

	let standalone = false
	let hasStorage = false
	try {
		// matchMedia no existe en algunos entornos (p. ej. jsdom o navegadores viejos).
		const standaloneByDisplayMode =
			typeof window !== "undefined" && typeof window.matchMedia === "function"
				? window.matchMedia("(display-mode: standalone)").matches
				: false
		// Safari iOS no implementa display-mode en versiones antiguas.
		const standaloneBySafari =
			(nav as unknown as { standalone?: boolean } | undefined)?.standalone === true
		standalone = standaloneByDisplayMode || standaloneBySafari
		if (typeof window !== "undefined" && window.localStorage) {
			const key = "__mesa_storage_probe__"
			window.localStorage.setItem(key, "1")
			window.localStorage.removeItem(key)
			hasStorage = true
		}
	} catch {
		hasStorage = false
	}

	const perfMemory = (performance as Performance & {
		memory?: { jsHeapSizeLimit?: number }
	})?.memory

	return {
		isSecureContext: typeof window !== "undefined" ? window.isSecureContext : false,
		userAgent,
		standalone,
		isIOS,
		hasWebSocket: typeof WebSocket !== "undefined",
		hasRTCPeerConnection: typeof RTCPeerConnection !== "undefined",
		hasGetUserMedia: !!nav?.mediaDevices?.getUserMedia,
		hasAudioContext:
			typeof window !== "undefined" &&
			(typeof window.AudioContext !== "undefined" ||
				typeof (window as Window & { webkitAudioContext?: unknown }).webkitAudioContext !== "undefined"),
		hasNotificationApi: typeof Notification !== "undefined",
		hasServiceWorker: !!nav?.serviceWorker,
		hasPushManager: typeof PushManager !== "undefined",
		hasPublicKeyCredential: typeof PublicKeyCredential !== "undefined",
		hasStorage,
		hardwareConcurrency:
			typeof nav?.hardwareConcurrency === "number" ? nav.hardwareConcurrency : null,
		deviceMemoryGb:
			typeof (nav as Navigator & { deviceMemory?: number } | undefined)?.deviceMemory === "number"
				? ((nav as Navigator & { deviceMemory?: number }).deviceMemory as number)
				: null,
		jsHeapSizeLimitMb: perfMemory?.jsHeapSizeLimit
			? Math.round(perfMemory.jsHeapSizeLimit / (1024 * 1024))
			: null,
	}
}
