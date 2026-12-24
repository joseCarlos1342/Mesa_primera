import { betaWebOrigin, validPushId } from './beta-integrations';

type OneSignalNotification = {
  id?: string;
};

type PushPayload = {
  title: string;
  body: string;
  data?: Record<string, unknown> | null;
};

export class OneSignalDeliveryError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'OneSignalDeliveryError';
    this.retryable = retryable;
  }
}

const ONE_SIGNAL_API_URL = 'https://api.onesignal.com/notifications';

function internalPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return undefined;
  if (value.includes('\\') || /[\x00-\x1f\x7f]/.test(value)) return undefined;
  return value;
}

function getOneSignalConfig() {
  const appId = process.env.ONESIGNAL_APP_ID;
  const apiKey = process.env.ONESIGNAL_REST_API_KEY?.trim();

  if (process.env.ONESIGNAL_APP_ID && process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID
    && process.env.ONESIGNAL_APP_ID !== process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID) {
    throw new OneSignalDeliveryError('OneSignal app IDs do not match between server and web configuration', false);
  }

  if (!appId || !apiKey) {
    throw new OneSignalDeliveryError('OneSignal is not configured: ONESIGNAL_APP_ID and ONESIGNAL_REST_API_KEY are required', false);
  }

  const origin = betaWebOrigin();
  if (process.env.MESA_BETA_TARGET !== 'beta1-demo' || !origin || !validPushId(appId)) {
    throw new OneSignalDeliveryError('Destino de notificaciones incompatible con Beta 1', false);
  }
  return { appId, apiKey, origin };
}

export function isOneSignalConfigured(): boolean {
  try {
    getOneSignalConfig();
    return true;
  } catch {
    return false;
  }
}

export async function sendOneSignalPush(userId: string, payload: PushPayload, idempotencyKey?: string): Promise<string> {
  const { appId, apiKey, origin } = getOneSignalConfig();
  const safePath = internalPath(payload.data?.url);
  const safeUrl = safePath ? `${origin}${safePath}` : undefined;
  const safeData = payload.data
    ? Object.fromEntries(Object.entries(payload.data).filter(([key, value]) => key !== 'url' || safePath === value))
    : undefined;
  let response: Response;
  try {
    response = await fetch(ONE_SIGNAL_API_URL, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Key ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        app_id: appId,
        target_channel: 'push',
        include_aliases: { external_id: [`beta1:${userId}`] },
        headings: { en: payload.title, es: payload.title },
        contents: { en: payload.body, es: payload.body },
        data: safeData,
        url: safeUrl,
        idempotency_key: idempotencyKey,
      }),
    });
  } catch {
    throw new OneSignalDeliveryError('OneSignal request failed', true);
  }

  const responseBody = (await response.json().catch(() => null) ?? {}) as OneSignalNotification;
  if (!response.ok) {
    throw new OneSignalDeliveryError(
      `OneSignal rejected notification: HTTP ${response.status}`,
      response.status === 429 || response.status >= 500,
    );
  }

  if (typeof responseBody.id !== 'string' || responseBody.id.trim() === '') {
    throw new OneSignalDeliveryError('OneSignal accepted notification without a message id', true);
  }

  return responseBody.id;
}
