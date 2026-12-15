import { betaTargetError } from './lib/security/beta-target'
import { assertBetaPublication } from './lib/security/beta-publication'

export function register() {
  // Next sustituye el acceso estático al compilar. Compararlo con el valor
  // leído en ejecución impide servir una compilación de otro entorno.
  // Webpack también sustituye env.NEXT_PUBLIC_* si env es un alias.
  const runtimeUrl = Reflect.get(process.env, 'NEXT_PUBLIC_SUPABASE_URL')
  const error = betaTargetError(runtimeUrl)
  if (error) throw new Error(error)
  if (runtimeUrl !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error('El destino Supabase cambió desde la compilación de Beta 1')
  }
  assertBetaPublication()
}
