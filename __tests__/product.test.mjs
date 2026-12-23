import { verifyScenarios } from './scenarios.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { product, check, uncovered } from './product.mjs'

test('mide entradas de producción, no auxiliares de pruebas', () => {
  for (const path of ['apps/web/src/types/replay.ts','apps/web/src/app/layout.tsx','apps/web/public/audio.mjs',
    'apps/game-server/src/index.ts','apps/game-server/src/workers/index.ts','packages/ui/src/button.tsx']) {
    assert.ok(product(path), path)
  }
  for (const path of ['apps/web/src/db.d.ts','apps/web/src/types/supabase.ts','apps/game-server/src/__tests__/helper.ts',
    'apps/web/src/auth.test.ts','apps/web/tutorial-videos/scripts/render.mjs']) assert.equal(product(path), false)
})

test('una rama omitida no se redondea al 100 % y la ausencia de informe falla', () => {
  const metric = { covered: 99999, total: 100000, pct: 100 }
  const summary = {a: {branches:metric, functions:metric, statements:metric, lines:metric}}
  const limit = { branches:1, functions:1, statements:1, lines:1 }
  assert.deepEqual(check(['a'],summary,limit),[])
  assert.match(check(['a','b'],summary,limit).join(), /b/)
  assert.match(check(['a'],summary,{...limit,branches:0}).join(), /branches/)
  assert.throws(() => check(['a'],{a:{}},limit))
})

test('marca entradas nuevas aunque se ubiquen fuera de src', () => {
  assert.equal(product('apps/web/instrumentation.ts'), true)
  assert.equal(product('apps/game-server/bootstrap.mjs'), true)
  assert.equal(product('packages/ui/entry.ts'), true)
  assert.equal(product('packages/otro/entry.ts'), true)
  assert.equal(product('apps/web/scripts/desconocido.js'), true)
  assert.equal(product('infra/cloudflare/nuevo.mjs'), true)
  assert.equal(product('__tests__/product.mjs'), false)
})

test('un contador V8 negativo y un else sin ubicación quedan pendientes', () => {
  const branch = {loc:{start:{line:190}}, locations:[{start:{line:190}}, {start:{}}]}
  const data = {s:{}, f:{}, b:{46:[2,-2]}, branchMap:{46:branch}}
  assert.deepEqual(uncovered(data),{branches:[190]})
  data.b[46] = [2,1]
  assert.deepEqual(uncovered(data),{})
})

test('los escenarios exigen una ejecución aprobada y detectan altas incluso fuera de la tabla', () => {
  const matrix = {'E-014':['TransferCommand','acuse único']}
  const suite = {name:'/pruebas/TransferCommand.test.ts',assertionResults:[{title:'acuse único',status:'passed'}]}
  const errors = []
  const rows = verifyScenarios('## E-014: envío',[suite],errors,matrix)
  assert.equal(rows['E-014'].title,'acuse único')
  assert.deepEqual(errors,[])
  suite.assertionResults[0].status = 'skipped'
  verifyScenarios('## E-014\n| E-099 | nuevo |',[suite],errors,matrix)
  assert.match(errors.join(),/E-014/)
  assert.match(errors.join(),/E-099/)
})

test('una línea con dos sentencias queda cubierta si se ejecuta una de ellas', () => {
  const statementMap = {0:{start:{line:3}},1:{start:{line:3}},2:{start:{line:8}},3:{start:{line:8}}}
  const gaps = uncovered({statementMap,s:{0:0,1:1,2:0,3:0},b:{},f:{}})
  assert.deepEqual(gaps.statements,[3,8,8])
  assert.deepEqual(gaps.lines,[8])
})

test('una mejora global no compensa una regresión en un módulo al 100 %', () => {
  const full = { total: 100000, covered: 100000 }
  const row = { branches: full, statements: full, functions: full, lines: full }
  const limits = { branches: 10, statements: 10, functions: 10, lines: 10 }
  const files = ['MesaRoom.ts','otro.ts']
  for (const key of Object.keys(limits)) {
    const pending = { ...row, [key]: { ...full, covered: 99999, pct: 100 } }
    const errors = check(files, {'MesaRoom.ts': pending, 'otro.ts': row}, limits, ['MesaRoom.ts'])
    assert.equal(errors.length, 1)
    assert.match(errors[0], /MesaRoom\.ts/)
    assert.ok(errors[0].includes(key))
    assert.deepEqual(check(files, {'MesaRoom.ts': row,'otro.ts': pending}, limits, ['MesaRoom.ts']), [])
  }
})

test('un módulo protegido no puede desaparecer ni quedar sin código medido', () => {
  const zero = { total: 0, covered: 0 }
  const row = { branches: zero, statements: zero, functions: zero, lines: zero }
  const limits = { branches: 0, statements: 0, functions: 0, lines: 0 }
  assert.match(check(['otro.ts'], {'otro.ts': row}, limits, ['MesaRoom.ts']).join(), /MesaRoom\.ts/)
  assert.match(check(['MesaRoom.ts'], {'MesaRoom.ts': row}, limits, ['MesaRoom.ts']).join(), /MesaRoom\.ts/)
})

test('las funciones con contador negativo se cuentan como pendientes', () => {
  const data = {s:{}, f:{1:-1}, fnMap:{1:{decl:{start:{line:8}}}}, b:{}}
  assert.deepEqual(uncovered(data), {functions:[8]})
})

test('un archivo nuevo sin instrumentar no acredita cobertura completa', () => {
  const zero = { total: 0, covered: 0 }
  const row = { branches: zero, statements: zero, functions: zero, lines: zero }
  const limits = { branches: 0, statements: 0, functions: 0, lines: 0 }
  const file = 'apps/game-server/src/nuevo.ts'
  assert.match(check([file], { [file]: row }, limits).join(), /Sin sentencias medidas en .*nuevo\.ts/)
  const types = 'apps/game-server/src/rooms/phases/IGamePhase.ts'
  const reviewed = new Set([types])
  assert.deepEqual(check([types], { [types]: row }, limits, [], reviewed), [])
  assert.match(check([file], { [file]: row }, limits, [], reviewed).join(), /nuevo\.ts/)
  assert.match(check([types], { [types]: row }, limits, [types], reviewed).join(), /IGamePhase\.ts/)
})
