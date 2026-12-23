import {
	evaluateRequirements,
	getBlockingBrowserRequirements,
	hasBlockingRequirements,
	isInAppBrowser,
	isIOSUserAgent,
	MIN_CORES,
	MIN_DEVICE_MEMORY_GB,
	MIN_JS_HEAP_MB,
	type BrowserEnvironment,
	type PermissionSnapshot,
} from '../browser-requirements'

describe('isIOSUserAgent', () => {
	it.each([
		['Mozilla/5.0 (iPhone; CPU iPhone OS 16_0)', false, true],
		['Mozilla/5.0 (iPad; CPU OS 15_0)', false, true],
		['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', true, true],
		['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', false, false],
		['Mozilla/5.0 (Linux; Android 13)', true, false],
	])('%s (touch=%s) → %s', (ua, touch, expected) => {
		expect(isIOSUserAgent(ua, touch)).toBe(expected)
	})
})

const baseEnv: BrowserEnvironment = {
	isSecureContext: true,
	userAgent: 'Mozilla/5.0 (Linux; Android 13) Chrome/120.0 Mobile Safari/537.36',
	standalone: true,
	isIOS: false,
	hasWebSocket: true,
	hasRTCPeerConnection: true,
	hasGetUserMedia: true,
	hasAudioContext: true,
	hasNotificationApi: true,
	hasServiceWorker: true,
	hasPushManager: true,
	hasPublicKeyCredential: true,
	hasStorage: true,
	hardwareConcurrency: 8,
	deviceMemoryGb: 4,
	jsHeapSizeLimitMb: 2048,
}

const granted: PermissionSnapshot = { microphone: 'granted', notifications: 'granted' }

function item(items: ReturnType<typeof evaluateRequirements>, id: string) {
	const found = items.find((i) => i.id === id)
	if (!found) throw new Error(`falta el requisito ${id}`)
	return found
}

describe('isInAppBrowser', () => {
	it.each([
		['Mozilla/5.0 (iPhone) Instagram 320.0', true],
		['Mozilla/5.0 [FBAN/FBIOS;FBAV/400.0]', true],
		['Mozilla/5.0 TikTok 30.0', true],
		['Mozilla/5.0 WhatsApp/2.23', true],
		['Mozilla/5.0 (Linux) Chrome/120.0 Mobile Safari/537.36', false],
		['Mozilla/5.0 (iPhone) Version/17.0 Mobile/15E148 Safari/604.1', false],
		['Mozilla/5.0 (X11; Linux) Firefox/120.0', false],
	])('%s → %s', (ua, expected) => {
		expect(isInAppBrowser(ua)).toBe(expected)
	})
})

describe('evaluateRequirements', () => {
	it('con todo concedido y entorno completo no hay bloqueos', () => {
		const items = evaluateRequirements(baseEnv, granted)
		expect(hasBlockingRequirements(items)).toBe(false)
		expect(item(items, 'microphone').state).toBe('pass')
		expect(item(items, 'notifications').state).toBe('pass')
	})

	it('sin contexto seguro, HTTPS falla', () => {
		const items = evaluateRequirements({ ...baseEnv, isSecureContext: false }, granted)
		expect(item(items, 'https').state).toBe('fail')
		expect(hasBlockingRequirements(items)).toBe(true)
	})

	it('un navegador in-app bloquea', () => {
		const items = evaluateRequirements(
			{ ...baseEnv, userAgent: 'Mozilla/5.0 Instagram 320.0', standalone: false },
			granted
		)
		expect(item(items, 'browser').state).toBe('fail')
	})

	it('la app sin instalar queda pendiente, no bloqueante en Android', () => {
		const items = evaluateRequirements({ ...baseEnv, standalone: false }, granted)
		expect(item(items, 'app').state).toBe('pending')
		expect(item(items, 'app').mandatory).toBe(false)
		expect(hasBlockingRequirements(items)).toBe(false)
	})

	it('en iOS Safari sin app instalada ni push NO bloquea la entrada (UX-01)', () => {
		const items = evaluateRequirements(
			{ ...baseEnv, isIOS: true, standalone: false, hasPushManager: false, hasServiceWorker: false },
			{ microphone: 'pending', notifications: 'unavailable' }
		)
		expect(item(items, 'app').mandatory).toBe(false)
		expect(item(items, 'app').state).toBe('pending')
		expect(item(items, 'push').mandatory).toBe(false)
		expect(item(items, 'push').hint).toMatch(/instala la app/i)
		expect(hasBlockingRequirements(items)).toBe(false)
	})

	it('rechazar micrófono, notificaciones, voz o audio no bloquea el juego (UX-02)', () => {
		const items = evaluateRequirements(
			{
				...baseEnv,
				hasRTCPeerConnection: false,
				hasGetUserMedia: false,
				hasAudioContext: false,
				hasNotificationApi: false,
				hasServiceWorker: false,
				hasPushManager: false,
			},
			{ microphone: 'denied', notifications: 'denied' }
		)
		for (const id of ['webrtc', 'microphone', 'audio', 'notifications', 'push']) {
			expect(item(items, id).mandatory).toBe(false)
			expect(item(items, id).state).toBe('fail')
		}
		expect(hasBlockingRequirements(items)).toBe(false)
	})

	it('sin WebRTC o micrófono del navegador falla el chat de voz sin bloquear', () => {
		const items = evaluateRequirements({ ...baseEnv, hasGetUserMedia: false }, granted)
		expect(item(items, 'webrtc').state).toBe('fail')
		expect(item(items, 'webrtc').mandatory).toBe(false)
		expect(hasBlockingRequirements(items)).toBe(false)
	})

	it('micrófono pendiente queda pendiente; denegado falla sin bloquear', () => {
		expect(
			item(evaluateRequirements(baseEnv, { ...granted, microphone: 'pending' }), 'microphone').state
		).toBe('pending')
		const denied = evaluateRequirements(baseEnv, { ...granted, microphone: 'denied' })
		expect(item(denied, 'microphone').state).toBe('fail')
		expect(item(denied, 'microphone').mandatory).toBe(false)
		expect(item(denied, 'microphone').hint).toMatch(/ajustes/)
		expect(hasBlockingRequirements(denied)).toBe(false)
	})

	it('micrófono no disponible explica que hace falta https y sigue siendo opcional', () => {
		const items = evaluateRequirements(baseEnv, { ...granted, microphone: 'unavailable' })
		expect(item(items, 'microphone').hint).toMatch(/https/)
		expect(item(items, 'microphone').mandatory).toBe(false)
	})

	it('notificaciones denegadas o no disponibles fallan sin bloquear', () => {
		const denied = evaluateRequirements(baseEnv, { ...granted, notifications: 'denied' })
		expect(item(denied, 'notifications').state).toBe('fail')
		expect(item(denied, 'notifications').mandatory).toBe(false)
		expect(hasBlockingRequirements(denied)).toBe(false)
		expect(
			item(
				evaluateRequirements(baseEnv, { ...granted, notifications: 'unavailable' }),
				'notifications'
			).hint
		).toMatch(/no soporta/)
	})

	it('sin websocket o almacenamiento bloquea; sin audio o push no bloquea', () => {
		const items = evaluateRequirements(
			{
				...baseEnv,
				hasAudioContext: false,
				hasWebSocket: false,
				hasServiceWorker: false,
				hasStorage: false,
			},
			granted
		)
		for (const id of ['audio', 'websocket', 'push', 'storage']) {
			expect(item(items, id).state).toBe('fail')
		}
		expect(item(items, 'websocket').mandatory).toBe(true)
		expect(item(items, 'storage').mandatory).toBe(true)
		expect(item(items, 'audio').mandatory).toBe(false)
		expect(item(items, 'push').mandatory).toBe(false)
		expect(getBlockingBrowserRequirements({ ...baseEnv, hasWebSocket: false, hasStorage: false }).map((i) => i.id))
			.toEqual(['websocket', 'storage'])
	})

	it('dispositivo con pocos núcleos, memoria o heap advierte sin bloquear (UX-13)', () => {
		const cores = evaluateRequirements({ ...baseEnv, hardwareConcurrency: MIN_CORES - 1 }, granted)
		expect(item(cores, 'device').state).toBe('fail')
		expect(item(cores, 'device').mandatory).toBe(false)
		expect(item(cores, 'device').hint).toMatch(/núcleos/)
		expect(hasBlockingRequirements(cores)).toBe(false)

		const mem = evaluateRequirements({ ...baseEnv, deviceMemoryGb: MIN_DEVICE_MEMORY_GB - 1 }, granted)
		expect(item(mem, 'device').state).toBe('fail')
		expect(hasBlockingRequirements(mem)).toBe(false)

		const heap = evaluateRequirements({ ...baseEnv, jsHeapSizeLimitMb: MIN_JS_HEAP_MB - 1 }, granted)
		expect(item(heap, 'device').state).toBe('fail')
		expect(hasBlockingRequirements(heap)).toBe(false)
	})

	it('sin datos de dispositivo (null) no se bloquea', () => {
		const items = evaluateRequirements(
			{ ...baseEnv, hardwareConcurrency: null, deviceMemoryGb: null, jsHeapSizeLimitMb: null },
			granted
		)
		expect(item(items, 'device').state).toBe('pass')
	})
})

describe('detectBrowserEnvironment', () => {
	const { detectBrowserEnvironment } = jest.requireActual('../browser-requirements') as typeof import('../browser-requirements')
	const original = {
		audioContext: Object.getOwnPropertyDescriptor(window, 'AudioContext'),
		webkitAudioContext: Object.getOwnPropertyDescriptor(window, 'webkitAudioContext'),
		deviceMemory: Object.getOwnPropertyDescriptor(navigator, 'deviceMemory'),
		hardwareConcurrency: Object.getOwnPropertyDescriptor(navigator, 'hardwareConcurrency'),
		localStorage: Object.getOwnPropertyDescriptor(window, 'localStorage'),
	}

	afterEach(() => {
		delete (navigator as unknown as Record<string, unknown>).standalone
		delete (document as unknown as Record<string, unknown>).ontouchend
		for (const [key, descriptor] of Object.entries(original)) {
			const target = key === 'deviceMemory' || key === 'hardwareConcurrency' ? navigator : window
			if (descriptor) Object.defineProperty(target, key, descriptor)
			else delete (target as unknown as Record<string, unknown>)[key]
		}
		jest.restoreAllMocks()
	})

	it('detecta iOS clásico y standalone por navigator.standalone', () => {
		jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 16_0)')
		Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
		const env = detectBrowserEnvironment()
		expect(env.isIOS).toBe(true)
		expect(env.standalone).toBe(true)
	})

	it('detecta iPadOS 13+ que se presenta como Mac con pantalla táctil', () => {
		jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605')
		Object.defineProperty(document, 'ontouchend', { configurable: true, value: null })
		const env = detectBrowserEnvironment()
		expect(env.isIOS).toBe(true)
		expect(env.standalone).toBe(false)
	})

	it('reconoce la app instalada por display-mode standalone', () => {
		Object.defineProperty(window, 'matchMedia', {
			configurable: true,
			value: jest.fn((query: string) => ({ matches: query === '(display-mode: standalone)', media: query })),
		})
		try {
			expect(detectBrowserEnvironment().standalone).toBe(true)
		} finally {
			delete (window as unknown as Record<string, unknown>).matchMedia
		}
	})

	it('acepta webkitAudioContext cuando no existe AudioContext', () => {
		Object.defineProperty(window, 'AudioContext', { configurable: true, value: undefined })
		Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: jest.fn() })
		expect(detectBrowserEnvironment().hasAudioContext).toBe(true)
	})

	it('sin AudioContext ni webkitAudioContext no hay audio', () => {
		Object.defineProperty(window, 'AudioContext', { configurable: true, value: undefined })
		Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: undefined })
		expect(detectBrowserEnvironment().hasAudioContext).toBe(false)
	})

	it('marca almacenamiento no disponible si localStorage lanza', () => {
		Object.defineProperty(window, 'localStorage', {
			configurable: true,
			value: { setItem: () => { throw new Error('SecurityError') }, removeItem: () => {} },
		})
		expect(detectBrowserEnvironment().hasStorage).toBe(false)
	})

	it('lee deviceMemory, hardwareConcurrency y el heap cuando existen', () => {
		Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 8 })
		Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: 16 })
		const memory = Object.getOwnPropertyDescriptor(performance, 'memory')
		Object.defineProperty(performance, 'memory', { configurable: true, value: { jsHeapSizeLimit: 512 * 1024 * 1024 } })
		try {
			const env = detectBrowserEnvironment()
			expect(env.deviceMemoryGb).toBe(8)
			expect(env.hardwareConcurrency).toBe(16)
			expect(env.jsHeapSizeLimitMb).toBe(512)
		} finally {
			if (memory) Object.defineProperty(performance, 'memory', memory)
			else delete (performance as unknown as Record<string, unknown>).memory
		}
	})

	it('sin datos de memoria ni heap devuelve null', () => {
		Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: undefined })
		Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: undefined })
		delete (performance as unknown as Record<string, unknown>).memory
		const env = detectBrowserEnvironment()
		expect(env.hardwareConcurrency).toBeNull()
		expect(env.deviceMemoryGb).toBeNull()
		expect(env.jsHeapSizeLimitMb).toBeNull()
	})
})

it('detecta la disponibilidad de captura sin pedir permiso al usuario', async () => {
	const { detectBrowserEnvironment } = await import('../browser-requirements')
	const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
	const getUserMedia = jest.fn()
	try {
		Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
		expect(detectBrowserEnvironment().hasGetUserMedia).toBe(true)
		expect(getUserMedia).not.toHaveBeenCalled()
	} finally {
		if (previous) Object.defineProperty(navigator, 'mediaDevices', previous)
		else Reflect.deleteProperty(navigator, 'mediaDevices')
	}
})
