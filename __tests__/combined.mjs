// Complemento para entornos de confianza. La puerta de los PR sigue exigiendo la suite sin la base privada.
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { check, product, uncovered } from './product.mjs'

const read = file => JSON.parse(readFileSync(file,'utf8'))
const keys = obj => Object.keys(obj).sort()

export function combine(unit, pg) {
  const hits = structuredClone(unit)
  for (const field of ['statementMap','fnMap','branchMap']) {
    if (!isDeepStrictEqual(unit[field],pg[field])) throw Error('Mapas distintos en ' + field)
  }
  for (const field of ['s','f','b']) {
    if (!isDeepStrictEqual(keys(unit[field]),keys(pg[field]))) throw Error('Contadores incompatibles')
    for (const [id,value] of Object.entries(unit[field])) {
      const other = pg[field][id]
      // La cobertura es una unión. Un contador negativo de V8 no debe anular una ejecución real.
      if (field === 'b') {
        if (value.length !== other.length) throw Error('Ramas incompatibles')
        hits.b[id] = value.map((v,i)=>Math.max(v,other[i]))
      } else hits[field][id] = Math.max(value,other)
    }
  }
  return hits
}

export function validateCases(tests, cases) {
  if (!tests.success || !tests.numPassedTests || !cases.length) throw Error('Faltan resultados de pruebas')
  const pending = []
  for (const suite of tests.testResults) {
    for (const test of suite.assertionResults) {
      if (test.status === 'passed') continue
      if (!suite.name.endsWith('/rooms/__tests__/recovery-e2e.pg.test.ts') || !['skipped','pending'].includes(test.status)) {
        throw Error('Caso ajeno a la recuperación sin aprobar')
      }
      pending.push(test.fullName)
    }
  }
  if (!isDeepStrictEqual(pending.sort(),[...cases].sort())) throw Error('La matriz PostgreSQL no coincide con las pruebas pendientes')
}

export function summarize(folder) {
  const root = 'apps/game-server/coverage/recovery/'
  const cases = read(root+'cases.json')
  const tests = read(folder+'/tests.json')
  validateCases(tests,cases)
  const unit = read(folder+'/coverage-final.json')
  const pg = read(root+'coverage-final.json')
  if (!Object.keys(unit).length || !isDeepStrictEqual(keys(unit),keys(pg))) throw Error('Inventarios incompatibles')
  const report = {
    edition:read('__tests__/limits.json').edition,
    commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
    dirty:!!execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),
    date:new Date().toISOString(),unit:tests.numPassedTests,recovery:cases.length,
    total:{},pending:{},
  }
  const inventory = execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z','apps/game-server'],{encoding:'utf8'})
  for (const path of inventory.split('\0').filter(product)) {
    if (!unit[resolve(path)]) throw Error('Falta medir '+path)
  }
  for (const name of keys(unit)) {
    const file = combine(unit[name],pg[name])
    const gaps = uncovered(file)
    if (keys(gaps).length) report.pending[relative(process.cwd(),name)] = gaps
    const counts = {
      statements:keys(file.s).length,branches:Object.values(file.b).flat().length,functions:keys(file.f).length,
      lines:new Set(Object.values(file.statementMap).map(item=>item.start.line)).size,
    }
    for (const [metric,count] of Object.entries(counts)) {
      const row = report.total[metric] ??= {total:0,covered:0}
      row.total += count
      row.covered += count - (gaps[metric]?.length ?? 0)
    }
  }
  report.errors = check(['motor'],{motor:report.total},read('__tests__/limits.json').postgres)
  writeFileSync('coverage/combined.json',JSON.stringify(report,null,2)+'\n')
  process.stdout.write(JSON.stringify(report.total)+'\n')
  if (report.errors.length) throw Error(report.errors.join('\n'))
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const {MESA_SCHEMA,MESA_REMOTE_VERSION} = process.env
  if (!MESA_SCHEMA || !MESA_REMOTE_VERSION) throw Error('Indicar MESA_SCHEMA y MESA_REMOTE_VERSION de la copia local')
  const folder = resolve('coverage/unit-for-recovery')
  execFileSync('pnpm',['--filter','game-server','exec','vitest','run','--coverage','--maxWorkers=2',
    '--coverage.reportsDirectory='+folder,'--reporter=default','--reporter=json','--outputFile.json='+folder+'/tests.json'],
    {stdio:'inherit',env:{...process.env,MESA_PRODUCT_COVERAGE:'1'}})
  execFileSync('python3',['-B','supabase/rehearsal/recovery_e2e.py','--schema',MESA_SCHEMA,'--after',MESA_REMOTE_VERSION],
    {stdio:'inherit',env:{...process.env,MESA_RECOVERY_COVERAGE:'1'}})
  summarize(folder)
}
