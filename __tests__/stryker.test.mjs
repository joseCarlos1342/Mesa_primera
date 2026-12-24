import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkMutants } from './stryker.mjs'

const name = 'src/rooms/combinations.ts'
const source = readFileSync('apps/game-server/'+name,'utf8')
const expected = new Map([[name,source]])
const mutation = {
  status:'Survived',mutatorName:'ConditionalExpression',replacement:'false',
  location:{start:{line:161,column:7},end:{line:161,column:29}},
}
const report = (changes={},text=source) => ({[name]:{source:text,mutants:[{...mutation,...changes}]}})

test('solo acepta el equivalente revisado y fallos con una prueba identificada',()=>{
  assert.deepEqual(checkMutants(report(),expected),{killed:0,equivalents:1})
  assert.deepEqual(checkMutants(report({status:'Killed',killedBy:['42']}),expected),{killed:1,equivalents:0})
  assert.throws(()=>checkMutants(report({replacement:'true'}),expected),/Survived/)
  const changed = source.replace('index < remainder','index <= remainder')
  assert.throws(()=>checkMutants(report({},changed),new Map([[name,changed]])),/Survived/)
})

test('rechaza informes sin mutaciones, ausentes o desactualizados',()=>{
  assert.throws(()=>checkMutants({},expected),/Inventario/)
  assert.throws(()=>checkMutants({[name]:{source,mutants:[]}},expected),/incompleto/)
  assert.throws(()=>checkMutants(report({},'otro'),expected),/desactualizado/)
})

for (const status of ['Timeout','RuntimeError','NoCoverage','CompileError','Ignored','Killed']) {
  test('rechaza '+status+' sin evidencia de detección',()=>{
    assert.throws(()=>checkMutants(report({status}),expected),new RegExp(status))
  })
}
