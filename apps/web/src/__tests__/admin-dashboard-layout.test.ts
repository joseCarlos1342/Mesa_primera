import fs from 'fs'
import path from 'path'

const source = () => fs.readFileSync(path.resolve(__dirname, '../app/(admin)/admin/page.tsx'), 'utf-8')

describe('Admin dashboard layout', () => {
  it('prioriza "Requiere atención" antes que salud, KPIs y tendencias', () => {
    const src = source()
    const order = ['Requiere atención', 'Salud del sistema', 'title="Ahora"', 'title="Tendencias"'].map((marker) => src.indexOf(marker))
    expect(order.every((index) => index > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('usa dos columnas de KPIs en móvil y cuatro en escritorio', () => {
    expect(source()).toContain('grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4')
  })

  it('no reintroduce el estilo anterior (degradados, blur, font-black)', () => {
    const src = source()
    expect(src).not.toMatch(/bg-gradient|bg-linear|backdrop-blur|font-black|rounded-\[2rem\]/)
  })
})
