import {
  adminPasswordResetSchema,
  adminRecoveryCodeSchema,
  setPinSchema,
  depositAmountSchema,
  flattenZodErrors,
  observationsSchema,
  validateImageFile,
} from '../validations'

describe('validación de entradas del jugador y administración', () => {
  it('sitúa cada discrepancia en el campo de confirmación', () => {
    const password = 'solo-para-pruebas'
    const pin = '135790'
    const results = [
      adminPasswordResetSchema.safeParse({ password, passwordConfirm: 'clave-distinta' }),
      setPinSchema.safeParse({ pin, pinConfirm: '246801' }),
    ]
    expect(results.map(result => result.error?.issues[0].path)).toEqual([['passwordConfirm'], ['pinConfirm']])
    expect(adminPasswordResetSchema.parse({ password, passwordConfirm: password }).password).toBe(password)
    expect(setPinSchema.parse({ pin, pinConfirm: pin }).pin).toBe(pin)
  })

  it('normaliza el código sin confundir caracteres ambiguos', () => {
    expect(adminRecoveryCodeSchema.parse(' abcd efgh-jklm ')).toBe('ABCD-EFGH-JKLM')
    for (const code of ['ABCD-EFGH-JKL', 'ABCD-EFGH-JKLO', 'ABCD-EFGH-JKL1', 'ABCD-EFGH-JKLM2']) {
      expect(adminRecoveryCodeSchema.safeParse(code).success).toBe(false)
    }
  })

  it('normaliza observaciones opcionales y aplica el límite de caracteres', () => {
    expect(observationsSchema.parse(undefined)).toBe('')
    expect(observationsSchema.parse('  recibido  ')).toBe('recibido')
    expect(observationsSchema.parse('a'.repeat(500))).toHaveLength(500)
    expect(observationsSchema.safeParse('a'.repeat(501)).success).toBe(false)
  })

  it('acepta importes en miles completos dentro de los límites inclusivos', () => {
    for (const value of [10000, 11000, 50000000]) expect(depositAmountSchema.parse(value)).toBe(value)
    for (const value of [9000, 10001, 10000.5, 50001000, Infinity, NaN, '10000']) {
      expect(depositAmountSchema.safeParse(value).success).toBe(false)
    }
  })

  it('conserva solo el primer mensaje por ruta, también con errores heredados', () => {
    const issues = [
      { path: ['recibos', 0, 'valor'], message: 'Importe inválido' },
      { path: ['recibos', 0, 'valor'], message: 'Otro error' },
      { path: ['recibos', 1, 'valor'], message: 'Importe ausente' },
    ]
    for (const error of [{ issues }, { errors: issues }]) {
      expect(flattenZodErrors(error)).toEqual({
        'recibos.0.valor': 'Importe inválido',
        'recibos.1.valor': 'Importe ausente',
      })
    }
    expect(flattenZodErrors({})).toEqual({})
  })

  it('no descarta campos cuyos nombres coinciden con propiedades heredadas', () => {
    const issues = [{ path: ['constructor'], message: 'Campo desconocido' }]
    expect(flattenZodErrors({ issues })).toEqual({ constructor: 'Campo desconocido' })
  })

  it.each(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])('admite exactamente 5 MiB de %s', type => {
    const file = new File([new Uint8Array(5 * 1024 * 1024)], 'recibo', { type })
    expect(validateImageFile(file)).toBeNull()
  })

  it('rechaza una extensión engañosa y el primer byte por encima del límite', () => {
    expect(validateImageFile(new File(['x'], 'recibo.jpg', { type: 'text/plain' }))).toMatch(/Solo se aceptan imágenes/)
    const grande = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'recibo.png', { type: 'image/png' })
    expect(validateImageFile(grande)).toMatch(/5 MB/)
  })
})
