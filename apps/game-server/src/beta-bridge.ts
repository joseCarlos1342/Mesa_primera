// Proceso independiente del motor. Solo se conecta a Redis y a la red del túnel.
import Redis from 'ioredis'
import { bridgeConfig, createBridge } from './services/beta-bridge'

const config = bridgeConfig(process.env)
const db = new Redis({
  host: 'mesa-beta1-redis', port: 6380, username: 'beta-web', password: config.password,
  enableOfflineQueue: false, autoResendUnfulfilledCommands: false, maxRetriesPerRequest: 0,
  enableReadyCheck: false, commandTimeout: 1800,
})
db.on('error', () => { console.error('Redis de coordinación no disponible') })
const server = createBridge(db, config)
server.listen(8080, '0.0.0.0')
process.once('SIGTERM', () => server.close(() => db.disconnect()))
