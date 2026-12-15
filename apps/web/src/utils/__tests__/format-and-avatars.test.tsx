import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'
import { AVATARS, getAvatarSvg } from '../avatars'
import { formatAmount, formatCurrency, formatChips } from '../format'

describe('format helpers', () => {
  it('muestra fichas sin redondear los premios ni añadir símbolos monetarios', () => {
    expect(formatChips(3_200_000_000)).toBe('32.000.000')
    expect(formatChips(500_001)).toBe('5.000,01')
    expect(formatChips(-500_010)).toBe('-5.000,1')
    expect(formatChips(0)).toBe('0')
  })

  it('formatea centavos colombianos sin decimales para saldos visibles', () => {
    expect(formatCurrency(123_456_78)).toBe('$ 123.457')
    expect(formatAmount(123_456_78)).toBe('123.457')
  })

  it('usa cero seguro cuando el monto no existe', () => {
    expect(formatCurrency(null)).toBe('$0')
    expect(formatCurrency(undefined)).toBe('$0')
    expect(formatAmount(null)).toBe('0')
    expect(formatAmount(undefined)).toBe('0')
  })
})

describe('avatar helpers', () => {
  it.each(AVATARS.map(({ id }) => id))('conserva la identidad %s con su ilustración WebP local', (id) => {
    const { container } = render(getAvatarSvg(id))
    const src = `/avatars/${id}.webp`
    expect(container.querySelector('img')).toHaveAttribute('src', src)
    expect(readFileSync(join(__dirname, '../../../public', src)).toString('ascii', 8, 12)).toBe('WEBP')
  })

  it('mantiene identificadores únicos en el catálogo', () => {
    expect(new Set(AVATARS.map(({ id }) => id)).size).toBe(AVATARS.length)
  })

  it('no inventa avatar cuando el id falta o es desconocido', () => {
    expect(getAvatarSvg(null)).toBeNull()
    expect(getAvatarSvg(undefined)).toBeNull()
    expect(getAvatarSvg('avatar-inexistente')).toBeNull()
  })
})
