import test from 'node:test'
import assert from 'node:assert/strict'
import { combine, validateCases } from './combined.mjs'

test('conserva un acierto en cualquiera de las dos matrices sin alterar la medición unitaria',()=>{
  const unit = {statementMap:{0:{start:{line:1}}},fnMap:{},branchMap:{},s:{0:1},f:{0:0},b:{0:[0,2,0]}}
  const pg = {...unit,s:{0:0},f:{0:1},b:{0:[1,-2,0]}}
  const combined = combine(unit,pg)
  assert.deepEqual(combined.b[0],[1,2,0])
  assert.equal(combined.f[0],1)
  assert.equal(combined.s[0],1)
  assert.deepEqual(unit.b[0],[0,2,0])
  assert.throws(()=>combine(unit,{...pg,statementMap:{}}),/Mapas/)
  assert.throws(()=>combine(unit,{...pg,f:{}}),/Contadores/)
  assert.throws(()=>combine(unit,{...pg,b:{0:[0]}}),/Ramas/)
})

test('comprueba los nombres y la multiplicidad de las pruebas reservadas a PostgreSQL',()=>{
  const pending = {fullName:'reconexión',status:'pending'}
  const suite = {name:'/src/rooms/__tests__/recovery-e2e.pg.test.ts',assertionResults:[pending,pending]}
  const tests = {success:true,numPassedTests:1,testResults:[suite]}
  const cases = ['reconexión','reconexión']
  validateCases(tests,cases)
  assert.throws(()=>validateCases(tests,['reconexión']),/matriz/)
  assert.throws(()=>validateCases(tests,['reconexión','distinta']),/matriz/)
  assert.throws(()=>validateCases(tests,[]),/Faltan/)
  suite.name = 'otro.test.ts'
  assert.throws(()=>validateCases(tests,cases),/ajeno/)
})
