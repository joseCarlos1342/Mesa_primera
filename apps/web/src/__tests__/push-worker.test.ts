it('el worker compartido carga una sola vez el SDK de notificaciones de OneSignal', () => {
  const load = jest.fn()
  const original = Object.getOwnPropertyDescriptor(self, 'importScripts')
  Object.defineProperty(self, 'importScripts', {configurable:true, value:load})
  try {
    jest.isolateModules(() => {
      jest.requireActual('../../worker/index.ts')
      jest.requireActual('../../worker/index.ts')
    })
    expect(load.mock.calls).toEqual([['https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js']])
  } finally {
    if (original) Object.defineProperty(self,'importScripts',original)
    else Reflect.deleteProperty(self,'importScripts')
  }
})
