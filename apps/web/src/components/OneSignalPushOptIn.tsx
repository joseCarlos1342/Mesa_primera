'use client';

import { useCallback, useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';

type OneSignalClient = {
  init(options: {
    appId: string;
    serviceWorkerPath: string;
    serviceWorkerParam: { scope: string };
    promptOptions: { slidedown: { prompts: [{ type: 'push'; autoPrompt: false }] } };
  }): Promise<void>;
  login(externalId: string): Promise<void>;
  logout(): Promise<void>;
  Notifications: {
    isPushSupported(): boolean;
    permissionNative: NotificationPermission;
    requestPermission(): Promise<void>;
  };
  User: {
    PushSubscription: {
      optedIn: boolean;
      id: string | null;
      addEventListener(event: 'change', listener: () => void): void;
      removeEventListener(event: 'change', listener: () => void): void;
      optIn(): Promise<void>;
    };
  };
};

declare global {
  interface Window {
    OneSignalDeferred?: Array<(oneSignal: OneSignalClient) => void | Promise<void>>;
  }
}

type OneSignalPushOptInProps = {
  userId: string;
  compact?: boolean;
  /** `admin` usa los tokens neutros del panel en lugar del dorado del jugador. */
  appearance?: 'player' | 'admin';
};

const LOGOUT_TIMEOUT_MS = 1_500;
const IDENTITY_OP_TIMEOUT_MS = 10_000;

let activeOneSignalClient: OneSignalClient | null = null;
let activeUserId: string | null = null;
let desiredUserId: string | null = null;
let identityEpoch = 0;
let loginInFlight = false;
const initialized = new WeakMap<OneSignalClient, Promise<void>>();
let identityQueue = Promise.resolve();

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function withIdentityLock(operation: () => Promise<void>) {
  identityQueue = identityQueue.then(operation).catch(() => undefined);
  return identityQueue;
}

async function applyIdentity(client: OneSignalClient, target: string | null, confirmed?: () => void) {
  activeUserId = null;
  loginInFlight = target !== null;
  let released = false;
  try {
    const operation = target === null ? client.logout() : client.login(`beta1:${target}`);
    // El plazo libera la cola, pero solo la promesa real confirma la identidad.
    await withTimeout(operation.then(() => {
      activeUserId = target;
      if (target === desiredUserId) {
        confirmed?.();
      } else if (released) {
        // El SDK terminó fuera de orden. Releer el destino al recuperar el turno.
        void withIdentityLock(() => applyIdentity(client, desiredUserId));
      }
    }), IDENTITY_OP_TIMEOUT_MS);
  } finally {
    released = true;
    loginInFlight = false;
  }
}

function subscribed(client: OneSignalClient) {
  const subscription = client.User.PushSubscription;
  return subscription.optedIn && Boolean(subscription.id);
}

function deferClient(callback: (client: OneSignalClient) => Promise<void>) {
  window.OneSignalDeferred ??= [];
  window.OneSignalDeferred.push(callback);
  if (document.querySelector('script[data-onesignal-sdk]')) return;
  const script = document.createElement('script');
  script.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
  script.async = true;
  script.dataset.onesignalSdk = 'true';
  document.head.appendChild(script);
}

async function ensureInitialized(client: OneSignalClient, appId: string) {
  let ready = initialized.get(client);
  if (!ready) {
    ready = client.init({
      appId, serviceWorkerPath: '/sw.js', serviceWorkerParam: { scope: '/' },
      promptOptions: { slidedown: { prompts: [{ type: 'push', autoPrompt: false }] } },
    });
    initialized.set(client, ready);
  }
  try {
    await ready;
  } catch (error) {
    if (initialized.get(client) === ready) initialized.delete(client);
    throw error;
  }
}

export async function logoutOneSignalUser(): Promise<void> {
  desiredUserId = null;
  const myEpoch = ++identityEpoch;
  const client = activeOneSignalClient;
  activeOneSignalClient = null;
  activeUserId = null;
  const close = async (sdk: OneSignalClient) => {
    await initialized.get(sdk);
    await withIdentityLock(async () => {
      if (myEpoch === identityEpoch) await applyIdentity(sdk, null);
    });
  };

  if (client) {
    const task = close(client).catch(() => undefined);
    if (!loginInFlight) await withTimeout(task, LOGOUT_TIMEOUT_MS);
    return;
  }

  // Tras recargar /play puede persistir una identidad aunque no se haya montado el CTA.
  if (typeof window === 'undefined') return;
  const appId = getAppId();
  if (!appId) return;
  const task = new Promise<void>((resolve) => {
    deferClient(async sdk => {
      if (myEpoch === identityEpoch) {
        await ensureInitialized(sdk, appId).then(() => close(sdk)).catch(() => undefined);
      }
      resolve();
    });
  });
  await withTimeout(task, LOGOUT_TIMEOUT_MS).catch(() => undefined);
}

function getAppId(): string | null {
  return process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID?.trim()
    || window.__MESA_PRIMERA_RUNTIME_ENV__?.NEXT_PUBLIC_ONESIGNAL_APP_ID?.trim()
    || null;
}

export function OneSignalPushOptIn({ userId, compact = false, appearance = 'player' }: OneSignalPushOptInProps) {
  const [oneSignal, setOneSignal] = useState<OneSignalClient | null>(null);
  const [supported, setSupported] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>('default');
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOneSignal(null);
    setBusy(false);
    setError(null);
    if (!userId) return;
    const appId = getAppId();
    if (!appId) return;
    desiredUserId = userId;
    const myEpoch = ++identityEpoch;
    let cancelled = false;
    let initializedClient: OneSignalClient | null = null;

    const syncSubscription = () => {
      if (!initializedClient || cancelled) return;
      setPermission(initializedClient.Notifications.permissionNative);
      setActive(subscribed(initializedClient));
      setError(null);
    };
    const init = async (client: OneSignalClient) => {
      if (cancelled || myEpoch !== identityEpoch) return;
      if (activeOneSignalClient !== client) activeUserId = null;
      activeOneSignalClient = client;
      try {
        await ensureInitialized(client, appId);
      } catch {
        return;
      }
      const confirmed = () => {
        if (cancelled || myEpoch !== identityEpoch) return;
        initializedClient = client;
        // El SDK web entrega una clase. React trata las funciones como actualizadores de estado.
        setOneSignal(() => client);
        setSupported(client.Notifications.isPushSupported());
        client.User.PushSubscription.addEventListener('change', syncSubscription);
        syncSubscription();
      };
      await withIdentityLock(async () => {
        if (cancelled || myEpoch !== identityEpoch) return;
        if (activeUserId === userId) return confirmed();
        if (activeUserId) await applyIdentity(client, null);
        if (myEpoch === identityEpoch) await applyIdentity(client, userId, confirmed);
      });
    };

    deferClient(init);

    return () => {
      cancelled = true;
      initializedClient?.User.PushSubscription.removeEventListener('change', syncSubscription);
    };
  }, [userId]);

  const enablePush = useCallback(async () => {
    if (!oneSignal || activeUserId !== userId) return;
    const epoch = identityEpoch;
    setBusy(true);
    setError(null);
    try {
      if (oneSignal.Notifications.permissionNative === 'default') {
        await oneSignal.Notifications.requestPermission();
        if (epoch !== identityEpoch) return;
      }
      if (oneSignal.Notifications.permissionNative !== 'granted') {
        setError('El navegador no concedió permiso para enviar avisos.');
        return;
      }
      if (!subscribed(oneSignal)) await oneSignal.User.PushSubscription.optIn();
      if (epoch !== identityEpoch) return;
      setPermission(oneSignal.Notifications.permissionNative);
      setActive(subscribed(oneSignal));
      if (!subscribed(oneSignal)) setError('La suscripción aún no se ha confirmado. Inténtalo de nuevo.');
    } catch {
      if (epoch === identityEpoch) setError('No fue posible activar las notificaciones. Inténtalo de nuevo.');
    } finally {
      if (epoch === identityEpoch) setBusy(false);
    }
  }, [oneSignal, userId]);

  // El permiso puede llegar antes de que el SDK termine de vincular al jugador.
  const [requestedFor, setRequestedFor] = useState<string | null>(null);
  useEffect(() => {
    if (appearance !== 'player' || !getAppId()) return;
    const granted = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === userId) setRequestedFor(userId);
    };
    window.addEventListener('mesa:push-granted', granted);
    return () => window.removeEventListener('mesa:push-granted', granted);
  }, [userId, appearance]);

  useEffect(() => {
    if (!oneSignal || !supported || requestedFor !== userId || activeUserId !== userId) return;
    setRequestedFor(null);
    if (oneSignal.Notifications.permissionNative === 'granted') void enablePush();
  }, [oneSignal, supported, requestedFor, userId, enablePush]);

  if (!oneSignal || !supported || permission === 'denied' || (permission === 'granted' && active)) return null;

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => void enablePush()}
        disabled={busy}
        aria-label="Activar notificaciones push"
        title="Activar notificaciones push"
        className={appearance === 'admin'
          ? 'inline-flex size-10 items-center justify-center rounded-[6px] text-adm-fg-muted transition-colors hover:bg-adm-hover hover:text-adm-fg disabled:opacity-50 lg:size-9'
          : compact
          ? 'inline-flex h-12 w-12 items-center justify-center rounded-lg border border-brand-gold/80 bg-[#0a2c20] text-brand-gold-light transition-colors hover:border-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-50'
          : 'flex items-center gap-2 rounded-button border border-brand-gold/30 bg-black/30 px-4 py-3 text-sm font-bold text-brand-gold transition hover:bg-brand-gold/10 disabled:opacity-50'}
      >
        <BellRing className={appearance === 'admin' ? 'h-4 w-4' : compact ? 'h-6 w-6' : 'h-4 w-4'} aria-hidden="true" />
        {appearance !== 'admin' && !compact && (busy ? 'Activando…' : 'Activar avisos')}
      </button>
      {error && <span role="alert" className={appearance === 'admin' ? 'sr-only' : 'text-xs text-danger'}>{error}</span>}
    </div>
  );
}
