'use client';

import { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';

type OneSignalClient = {
  init(options: {
    appId: string;
    serviceWorkerPath: string;
    serviceWorkerParam: { scope: string };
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
  // Acota cada operación para que una llamada colgada del SDK no bloquee la cola indefinidamente.
  identityQueue = identityQueue
    .then(() => withTimeout(operation(), IDENTITY_OP_TIMEOUT_MS))
    .catch(() => undefined);
  return identityQueue;
}

function subscribed(client: OneSignalClient) {
  const subscription = client.User.PushSubscription;
  return subscription.optedIn && Boolean(subscription.id);
}

export async function logoutOneSignalUser(): Promise<void> {
  desiredUserId = null;
  const myEpoch = ++identityEpoch;
  const client = activeOneSignalClient;
  activeOneSignalClient = null;
  activeUserId = null;

  // Un login() pendiente no debe bloquear el cierre de sesión; cuando resuelva verá
  // que cambió identityEpoch y cerrará sesión en OneSignal automáticamente.
  if (loginInFlight || !client) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const logoutTask = withIdentityLock(async () => {
    if (myEpoch !== identityEpoch) return;
    await client.logout();
  });
  try {
    await Promise.race([
      logoutTask,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, LOGOUT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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
    setError(null);
    if (!userId) return;
    const appId = getAppId();
    if (!appId) return;
    let cancelled = false;
    let initializedClient: OneSignalClient | null = null;

    const syncSubscription = () => {
      if (!initializedClient || cancelled) return;
      setPermission(initializedClient.Notifications.permissionNative);
      setActive(subscribed(initializedClient));
      setError(null);
    };
    const init = async (client: OneSignalClient) => {
      if (cancelled) return;
      let ready = initialized.get(client);
      if (!ready) {
        ready = client.init({ appId, serviceWorkerPath: '/sw.js', serviceWorkerParam: { scope: '/' } });
        initialized.set(client, ready);
      }
      try {
        await ready;
      } catch {
        if (initialized.get(client) === ready) initialized.delete(client);
        return;
      }
      desiredUserId = userId;
      const myEpoch = ++identityEpoch;
      await withIdentityLock(async () => {
        if (cancelled || myEpoch !== identityEpoch || desiredUserId !== userId) return;
        if (activeOneSignalClient === client && activeUserId === userId) {
          initializedClient = client;
          setOneSignal(client);
          setSupported(client.Notifications.isPushSupported());
          client.User.PushSubscription.addEventListener('change', syncSubscription);
          syncSubscription();
          return;
        }
        if (activeOneSignalClient === client && activeUserId && activeUserId !== userId) {
          await client.logout();
          activeUserId = null;
        }
        loginInFlight = true;
        try {
          await withTimeout(client.login(userId), IDENTITY_OP_TIMEOUT_MS);
        } finally {
          loginInFlight = false;
        }
        if (myEpoch !== identityEpoch) {
          if (desiredUserId === null) await client.logout();
          return;
        }
        activeOneSignalClient = client;
        activeUserId = userId;
        if (cancelled) return;
        initializedClient = client;
        setOneSignal(client);
        setSupported(client.Notifications.isPushSupported());
        client.User.PushSubscription.addEventListener('change', syncSubscription);
        syncSubscription();
      });
    };

    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(init);

    if (!document.querySelector('script[data-onesignal-sdk]')) {
      const script = document.createElement('script');
      script.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
      script.async = true;
      script.dataset.onesignalSdk = 'true';
      document.head.appendChild(script);
    }

    return () => {
      cancelled = true;
      initializedClient?.User.PushSubscription.removeEventListener('change', syncSubscription);
    };
  }, [userId]);

  const enablePush = async () => {
    if (!oneSignal) return;
    setBusy(true);
    setError(null);
    try {
      if (oneSignal.Notifications.permissionNative === 'default') {
        await oneSignal.Notifications.requestPermission();
      }
      if (oneSignal.Notifications.permissionNative !== 'granted') {
        setError('El navegador no concedió permiso para enviar avisos.');
        return;
      }
      if (!subscribed(oneSignal)) await oneSignal.User.PushSubscription.optIn();
      setPermission(oneSignal.Notifications.permissionNative);
      setActive(subscribed(oneSignal));
      if (!subscribed(oneSignal)) setError('La suscripción aún no se ha confirmado. Inténtalo de nuevo.');
    } catch {
      setError('No fue posible activar las notificaciones. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  };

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
