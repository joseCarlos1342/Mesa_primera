// @vercel/analytics se distribuye como ESM; en Jest basta con un componente vacío.
export type BeforeSendEvent = { type: 'pageview' | 'event'; url: string }

export function Analytics(_props: { beforeSend?: (event: BeforeSendEvent) => BeforeSendEvent | null }) {
  return null
}
