import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'
import { getAvatarSvg } from '../avatars'
import { formatAmount, formatCurrency } from '../format'

describe('format helpers', () => {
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
  it.each([
    'as-oros', 'rey-espadas', 'copas-luxury', 'ficha-maestra',
    'reina-diamantes', 'dados-dorados', 'mascara-elite', 'poker-real',
  ])('conserva la identidad %s con su ilustración WebP local', (id) => {
    const { container } = render(getAvatarSvg(id))
    const src = `/avatars/${id}.webp`
    expect(container.querySelector('img')).toHaveAttribute('src', src)
    expect(readFileSync(join(process.cwd(), 'public', src)).toString('ascii', 8, 12)).toBe('WEBP')
  })

  it('no inventa avatar cuando el id falta o es desconocido', () => {
    expect(getAvatarSvg(null)).toBeNull()
    expect(getAvatarSvg(undefined)).toBeNull()
    expect(getAvatarSvg('avatar-inexistente')).toBeNull()
  })
})
