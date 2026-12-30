import { findReference, labels, normalizeReference, tracked } from '../tracking'

it('consulta hasta 500 referencias únicas por lote y conserva el orden original', async () => {
  const rows = Array.from({ length: 501 }, (_, i) => ({ id: String(i + 1) }))
  rows.push({ id: '1' })
  const rpc = jest.fn()
    .mockResolvedValueOnce({ data: { '1': 'DEP-1', '2': 'código inválido' } })
    .mockResolvedValueOnce({ data: { '501': 'DEP-501' } })
  const result = await tracked({ rpc }, 'ledger', rows, row => row.id)
  expect(rpc).toHaveBeenCalledTimes(2)
  expect(rpc).toHaveBeenLastCalledWith('tracking_labels', { p_kind: 'ledger', p_ids: ['501'] })
  expect(result[0]).toEqual({ id: '1', display_reference: 'DEP-1' })
  expect(result[1]).toEqual({ id: '2' })
  expect(result[500]?.display_reference).toBe('DEP-501')
  expect(result[501]).toEqual(result[0])
})

it('conserva los datos históricos si la consulta de etiquetas falla', async () => {
  const rpc = jest.fn().mockRejectedValueOnce(new Error('Sin red')).mockResolvedValue({ error: {} })
  await expect(labels({ rpc }, 'game', ['id'])).resolves.toEqual(new Map())
  await expect(tracked({ rpc }, 'room', [{ id: 'sala' }], r => r.id)).resolves.toEqual([{ id: 'sala' }])
})

it('solo acepta sufijo de asiento para manos y reconoce las operaciones reales', () => {
  for (const prefix of ['DEP','RET','BON','AJU','COMP','REE','TRF']) {
    expect(normalizeReference(prefix.toLowerCase() + '1')).toBe(prefix + '-1')
  }
  expect(normalizeReference(' man27/3 ')).toBe('MAN-27/3')
  for (const input of ['J-0', 'DEP01', 'TRF-2/1', 'MAN-1/0', 'BIE-1', 'REC-1']) {
    expect(normalizeReference(input)).toBeNull()
  }
})

it('distingue un error del buscador de una referencia inexistente', async () => {
  const rpc = jest.fn().mockResolvedValueOnce({ data: null, error: { message: 'sin conexión' } })
    .mockResolvedValueOnce({ data: null, error: null })
  await expect(findReference({ rpc }, 'J-8')).rejects.toThrow('No se pudo localizar la referencia')
  await expect(findReference({ rpc }, 'J-8')).resolves.toBeNull()
})
