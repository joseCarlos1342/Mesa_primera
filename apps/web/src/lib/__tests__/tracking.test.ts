import { findReference, labels, normalizeReference, tracked } from '../tracking'

it('consulta hasta 500 referencias únicas por lote y conserva el orden original', async () => {
  const rows = Array.from({ length: 501 }, (_, i) => ({ id: String(i + 1) }))
  rows.push({ id: '1' })
  const rpc = jest.fn()
    .mockResolvedValueOnce({ data: { '1': 'REC-1', '2': 'código inválido' } })
    .mockResolvedValueOnce({ data: { '501': 'REC-501' } })
  const result = await tracked({ rpc }, 'ledger', rows, row => row.id)
  expect(rpc).toHaveBeenCalledTimes(2)
  expect(rpc).toHaveBeenLastCalledWith('tracking_labels', { p_kind: 'ledger', p_ids: ['501'] })
  expect(result[0]).toEqual({ id: '1', display_reference: 'REC-1' })
  expect(result[1]).toEqual({ id: '2' })
  expect(result[500]?.display_reference).toBe('REC-501')
  expect(result[501]).toEqual(result[0])
})

it('conserva los datos históricos si la consulta de etiquetas falla', async () => {
  const rpc = jest.fn().mockRejectedValueOnce(new Error('Sin red')).mockResolvedValue({ error: {} })
  await expect(labels({ rpc }, 'game', ['id'])).resolves.toEqual(new Map())
  await expect(tracked({ rpc }, 'room', [{ id: 'sala' }], r => r.id)).resolves.toEqual([{ id: 'sala' }])
})

it('solo acepta sufijo de asiento para manos y deja reservados los pagos reales', () => {
  expect(normalizeReference(' man27/3 ')).toBe('MAN-27/3')
  for (const input of ['J-0', 'REC01', 'TRF-2/1', 'MAN-1/0', 'DEP-1', 'RET-1', 'BON-1', 'AJU-1', 'COMP-1']) {
    expect(normalizeReference(input)).toBeNull()
  }
})

it('distingue una referencia ausente de una consulta fallida', async () => {
  const rpc = jest.fn().mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({
    data: null, error: new Error('privado'),
  })
  await expect(findReference({ rpc }, 'J-2')).resolves.toBeNull()
  await expect(findReference({ rpc }, 'J-2')).rejects.toThrow('No se pudo localizar la referencia')
})
