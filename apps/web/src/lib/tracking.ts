import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

const prefix = /^(J|DEP|RET|BON|AJU|COMP|REE|TRF|M|SAL|MAN|CAS|INV|INC|ALE|SAN|AUD|DIF)-?([1-9]\d{0,18})(\/[1-9]\d{0,18})?$/i

export function normalizeReference(value: string): string | null {
  const parts = prefix.exec(value.trim())
  if (!parts) return null
  const kind = parts[1]!.toUpperCase()
  if (parts[3] && kind !== 'MAN') return null
  return kind + '-' + parts[2] + (parts[3] ?? '')
}

export type Tracked = { display_reference?: string }
type Client = Pick<SupabaseClient, 'rpc'>
const kinds = ['deposit','withdrawal','ledger','player','table','room','game','ticket','issue','help','dispute',
  'incident','alert','sanction','audit','broadcast','transfer'] as const
type Kind = typeof kinds[number]

/** Proyección opcional en lote. Un fallo de lectura no invalida un recibo ya confirmado. */
export async function labels(client: Client, kind: Kind | 'incident_game' | 'bonus_claim', ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))]
  const result = new Map<string, string>()
  for (let i = 0; i < unique.length; i += 500) {
    const batch = unique.slice(i, i + 500)
    try {
      const { data, error } = await client.rpc('tracking_labels', { p_kind: kind, p_ids: batch })
      if (error || !data) continue
      for (const id of batch) {
        const code = data[id]
        if (typeof code === 'string' && normalizeReference(code) === code) result.set(id, code)
      }
    } catch {
      // Historial y clientes anteriores conservan el identificador original.
    }
  }
  return result
}

export async function tracked<T extends object>(client: Client, kind: Kind, rows: T[], key: (row: T) => string): Promise<(T & Tracked)[]> {
  const refs = await labels(client, kind, rows.map(key))
  return rows.map(row => {
    const display_reference = refs.get(key(row))
    return { ...row, ...(display_reference ? { display_reference } : {}) }
  })
}

const hit = z.object({
  kind: z.enum(kinds), id: z.string().min(1), target: z.string().nullable(),
  replay: z.uuid().nullable(), created_at: z.string(), entries: z.array(z.uuid()).max(2),
})

export async function findReference(client: Client, code: string) {
  const { data, error } = await client.rpc('admin_tracking_find', { p_reference: code })
  if (error) throw new Error('No se pudo localizar la referencia')
  return data == null ? null : hit.parse(data)
}
