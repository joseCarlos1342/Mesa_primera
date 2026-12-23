import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

type Job = { name: string, id: number }
const job = { name:'reconcile', id:42 }
let processJob: (job:Job) => Promise<unknown>
let channels: EventEmitter[]
const queue = vi.fn()
class Channel extends EventEmitter {
  constructor(name: string, options: unknown) {
    super()
    queue(name, options)
    channels.push(this)
  }
}
class Worker extends Channel {
  constructor(name:string, handler:typeof processJob, options:unknown) {
    super(name, options)
    processJob = handler
  }
}
vi.mock('bullmq', () => ({ Queue:Channel, QueueEvents:Channel, Worker }))
const reconcileLedger = vi.fn()
vi.mock('../../services/ledger-reconciliation', () => ({reconcileLedger}))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  channels = []
  for (const key of ['REDIS_PORT','REDIS_HOST','REDIS_PASSWORD','SUPABASE_URL']) vi.stubEnv(key, undefined)
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','solo-prueba')
  vi.spyOn(console,'warn').mockImplementation(() => {})
  vi.spyOn(console,'error').mockImplementation(() => {})
  vi.spyOn(console,'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Conciliación de BullMQ', () => {
  it('usa el mismo destino en cola, eventos y worker y registra errores de conexión', async () => {
    await import('../index')
    expect(queue.mock.calls).toEqual(Array(3).fill(['ledgerProcessing', {connection:{
      host:'localhost',port:6379,password:undefined,
    }}]))
    for (const emitter of channels) emitter.emit('error',new Error('offline'))
    expect(console.error).toHaveBeenCalledTimes(3)
    channels[2].emit('failed', undefined, new Error('conexión perdida'))
    expect(console.error).toHaveBeenCalledWith(JSON.stringify({event:'ledger_worker_failed'}))
  })

  it('respeta el destino Redis configurado y aísla trabajos ajenos', async () => {
    vi.stubEnv('REDIS_HOST','127.0.0.1')
    vi.stubEnv('REDIS_PORT','6380')
    vi.stubEnv('REDIS_PASSWORD','prueba')
    await import('../index')
    expect(queue).toHaveBeenCalledWith('ledgerProcessing',{connection:{host:'127.0.0.1',port:6380,password:'prueba'}})
    await expect(processJob({...job,name:'otro'})).rejects.toThrow('desconocido')
    expect(reconcileLedger).not.toHaveBeenCalled()
  })

  it('solo confirma el snapshot que el conciliador verificó', async () => {
    await import('../index')
    const snapshot = {checked:2}
    reconcileLedger.mockResolvedValueOnce({status:'verified',snapshot})
    await expect(processJob(job)).resolves.toEqual(snapshot)
    expect(reconcileLedger).toHaveBeenCalledTimes(1)
  })

  it.each([['incomplete','incompleta'],['mismatch','Descuadre']])(
    'marca el trabajo como fallido ante %s',async (status,message) => {
      await import('../index')
      reconcileLedger.mockResolvedValueOnce({status})
      await expect(processJob(job)).rejects.toThrow(message)
    },
  )
})
