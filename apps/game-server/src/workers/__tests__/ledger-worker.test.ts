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
const from = vi.fn()
const discrepancy = vi.fn()
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from }) }))
vi.mock('../../services/AlertService', () => ({ AlertService: {discrepancy} }))

function ledger(record:unknown, error:unknown = null) {
  const builder = { select:vi.fn().mockReturnThis(), eq:vi.fn().mockReturnThis(),
    order:vi.fn().mockReturnThis(), limit:vi.fn().mockReturnThis(),
    maybeSingle:vi.fn().mockResolvedValue({data:record,error}) }
  from.mockReturnValueOnce(builder)
  return builder
}
function wallets(data: unknown, error:unknown = null) {
  from.mockReturnValueOnce({select:vi.fn().mockResolvedValue({data,error})})
}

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
    expect(console.warn).toHaveBeenCalledTimes(3)
    channels[2].emit('failed', undefined, new Error('conexión perdida'))
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('falló'),expect.any(Error))
    channels[2].emit('completed',job)
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('42'))
  })

  it('respeta el destino Redis configurado y aísla trabajos ajenos', async () => {
    vi.stubEnv('REDIS_HOST','127.0.0.1')
    vi.stubEnv('REDIS_PORT','6380')
    vi.stubEnv('REDIS_PASSWORD','prueba')
    await import('../index')
    expect(queue).toHaveBeenCalledWith('ledgerProcessing',{connection:{host:'127.0.0.1',port:6380,password:'prueba'}})
    await expect(processJob({...job,name:'otro'})).resolves.toBeUndefined()
    expect(from).not.toHaveBeenCalled()
  })

  it('sin credencial no lee la base ni confirma una conciliación', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', undefined)
    await import('../index')
    await expect(processJob(job)).resolves.toEqual({skipped:true})
    expect(from).not.toHaveBeenCalled()
  })

  it('solo compara contra el último asiento de cada usuario y alerta el descuadre exacto', async () => {
    await import('../index')
    wallets([{user_id:'a',balance_cents:99},{user_id:'b',balance_cents:null}])
    const query = ledger({balance_after_cents:100})
    ledger(null)
    await expect(processJob(job)).resolves.toEqual({
      checked:2, discrepancies:[{userId:'a',walletBalance:99,ledgerBalance:100}],
    })
    expect(from.mock.calls).toEqual([['wallets'],['ledger'],['ledger']])
    expect(query.eq).toHaveBeenCalledWith('user_id','a')
    expect(query.order).toHaveBeenCalledWith('sequence',{ascending:false})
    expect(query.limit).toHaveBeenCalledWith(1)
    expect(discrepancy).toHaveBeenCalledExactlyOnceWith('a',99,100)
  })

  it('distingue inventario vacío de una lectura fallida', async () => {
    await import('../index')
    wallets([], null)
    wallets(null, {message:'sin conexión'})
    await expect(processJob(job)).resolves.toEqual({checked:0,discrepancies:[]})
    await expect(processJob(job)).rejects.toThrow('Conciliación incompleta')
    wallets(null)
    await expect(processJob(job)).rejects.toThrow('Conciliación incompleta')
    expect(discrepancy).not.toHaveBeenCalled()
  })

  it('no certifica un saldo cuando falló la consulta de su último asiento', async () => {
    await import('../index')
    wallets([{user_id:'a',balance_cents:99}])
    ledger(null, {message:'sin conexión'})
    await expect(processJob(job)).rejects.toThrow('Conciliación incompleta')
    expect(discrepancy).not.toHaveBeenCalled()
  })
})
