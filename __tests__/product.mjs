import { verifyScenarios } from './scenarios.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const metrics = ['statements','branches','functions','lines']
const git = (...args) => execFileSync('git',args,{encoding:'utf8'})
const json = file => JSON.parse(readFileSync(file,'utf8'))

export function product(path) {
  if (!/\.[cm]?[jt]sx?$/.test(path) || /(?:^|\/)__(tests|mocks|fixtures)__\/|\.(test|spec|d)\.[cm]?[jt]sx?$/.test(path)) return false
  if (['apps/web/src/types/supabase.ts','apps/web/src/types/admin-search.ts'].includes(path)) return false
  if (/^(e2e|apps\/web\/tutorial-videos|packages\/eslint-config)\//.test(path)) return false
  if (['playwright.config.ts','apps/game-server/scripts/run-vitest.mjs',
    'apps/web/scripts/copy-maplibre-worker.mjs','apps/web/scripts/generate-icons.mjs',
    'apps/web/scripts/icon-version.mjs',
    'apps/web/scripts/check-beta-redis.mjs','apps/web/scripts/check-beta-target.mjs',
    // Cubiertos por test:coverage:infra con Node.
    'infra/cloudflare/coordination.mjs','infra/vps/prepare-beta1.mjs',
  ].includes(path)) return false
  // Cualquier otra entrada ejecutable, incluso en un paquete nuevo, exige informe.
  return !/^(?:apps\/(?:web|game-server)|packages\/ui)\/(?:eslint\.config\.mjs|postcss\.config\.mjs|jest\.config\.mjs|vitest\.config\.ts|jest\.setup\.ts)$/.test(path)
}

export function check(files, summary, limits, complete = [], typesOnly = new Set()) {
  const errors = []
  if (!files.length) throw new Error('Inventario vacío')
  for (const path of files) if (!Object.hasOwn(summary,path)) errors.push('Sin medir ' + path)
  const protectedFiles = new Set(complete)
  for (const path of protectedFiles) {
    if (!files.includes(path)) errors.push('Fuera del inventario protegido ' + path)
  }
  for (const [path,row] of Object.entries(summary)) {
    if (!row.statements.total && (protectedFiles.has(path) || !typesOnly.has(path))) {
      errors.push('Sin sentencias medidas en ' + path)
    }
  }
  for (const key of metrics) {
    let missing = 0
    for (const [path,row] of Object.entries(summary)) {
      const { total, covered } = row[key]
      if (![total,covered].every(Number.isSafeInteger) || covered < 0 || covered > total) throw new Error('Medición inválida ' + key)
      if (protectedFiles.has(path) && covered !== total) {
        errors.push(path + ' requiere el 100 % de ' + key + ' (' + covered + '/' + total + ')')
      }
      missing += total - covered
    }
    if (!Number.isSafeInteger(limits[key]) || missing > limits[key]) errors.push(key + ' pendiente ' + missing + ' (máximo ' + limits[key] + ')')
  }
  return errors
}

export function uncovered(data) {
  const result = {}
  // Istanbul considera la línea cubierta si al menos una sentencia de esa línea se ejecutó.
  const lineHits = new Map()
  for (const [id,hits] of Object.entries(data.s)) {
    const line = data.statementMap[id].start.line
    if (!(hits > 0)) (result.statements ??= []).push(line)
    lineHits.set(line, lineHits.get(line) || hits > 0)
  }
  for (const [line,hit] of lineHits) if (!hit) (result.lines ??= []).push(line)
  for (const [id,hits] of Object.entries(data.f)) if (!(hits > 0)) (result.functions ??= []).push(data.fnMap[id].decl.start.line)
  for (const [id,hits] of Object.entries(data.b)) hits.forEach((n,i) => {
    if (!(n > 0)) (result.branches ??= []).push(data.branchMap[id].locations[i].start.line ?? data.branchMap[id].loc.start.line)
  })
  return result
}

function addedLines(base, path) {
  const diff = git('diff','--no-ext-diff','--no-color','--unified=0',base,'--',path)
  const lines = new Set()
  for (const [,start,count] of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    for (let i=0;i<Number(count ?? 1);i++) lines.add(Number(start)+i)
  }
  return lines
}

export function verifyCoverage({app, files, policy, folder, report, untracked, base, strict}) {

  const {total,...raw} = json(folder+'/coverage-summary.json')
  const data = json(folder+'/coverage-final.json')
  const tests = json(folder+'/tests.json')
  if (app === 'game-server') {
    report.scenarios = verifyScenarios(readFileSync('docs/game/GAME_SCENARIOS.md','utf8'),tests.testResults,report.errors)
  }
  const summary = {}
  const pending = {}
  for (const [full,row] of Object.entries(raw)) {
    const path = relative(process.cwd(),full)
    summary[path] = row
    const gaps = uncovered(data[full])
    if (!Object.keys(gaps).length) continue
    pending[path] = gaps
    if (base) {
      const added = untracked.has(path) ? null : addedLines(base,path)
      for (const [key,lines] of Object.entries(gaps)) {
        const newGaps = [...new Set(lines.filter(line => !added || added.has(line)))]
        if (newGaps.length) report.errors.push(path+' '+key+' en líneas nuevas '+newGaps.join(','))
      }
    }
  }
  const skipped = tests.testResults.flatMap(suite=>suite.assertionResults
    .filter(t=>['skipped','pending','todo'].includes(t.status)).map(t=>relative(process.cwd(),suite.name)))
  // La matriz de PostgreSQL se ejecuta por separado con recovery_e2e.py.
  for (const path of new Set(skipped)) if (path !== 'apps/game-server/src/rooms/__tests__/recovery-e2e.pg.test.ts') report.errors.push('Prueba omitida en '+path)
  if (!tests.numPassedTests) report.errors.push('Sin pruebas ejecutadas en '+app)
  const limits = strict ? Object.fromEntries(metrics.map(k=>[k,0])) : policy[app]
  // Las declaraciones siguen en el inventario y se revisan si cambia su contenido.
  const typesOnly = new Set(Object.keys(policy.typesOnly))
  report.errors.push(...check(files,summary,limits,policy.complete[app],typesOnly).map(e=>app+' '+e))
  report.suites[app] = { files:files.length, total, pending, passed:tests.numPassedTests,
    skipped:skipped.length, excludedBySuite:[...new Set(skipped)] }
}

function main() {
  const policy = json('__tests__/limits.json')
  const untracked = new Set(git('ls-files','--others','--exclude-standard','-z').split('\0').filter(product))
  const candidates = git('ls-files','--cached','-z').split('\0').filter(product).filter(path => existsSync(path)).concat([...untracked])
  const base = process.env.COVERAGE_BASE
  if (base) git('rev-parse','--verify','--end-of-options',base+'^{commit}')
  const report = { edition:policy.edition, commit:git('rev-parse','HEAD').trim(),
    dirty:!!git('status','--porcelain').trim(), date:new Date().toISOString(), errors:[], suites:{} }
  for (const [path,hash] of Object.entries({...policy.exclusions,...policy.typesOnly})) {
    if (!existsSync(path) || git('hash-object',path).trim() !== hash) {
      report.errors.push('Revisar declaración de tipos modificada en '+path)
    }
  }
  const output = resolve('coverage/product')
  mkdirSync(output,{recursive:true})
  for (const app of ['web','game-server']) {
    const web = app === 'web'
    const files = candidates.filter(path => web !== path.startsWith('apps/game-server/'))
    const folder = output+'/'+app
    const args = web
      ? ['jest','--ci','--coverage','--maxWorkers=2','--coverageDirectory='+folder,'--openHandlesTimeout=5000','--json','--outputFile='+folder+'/tests.json']
      : ['vitest','run','--coverage','--maxWorkers=2','--coverage.reportsDirectory='+folder,'--reporter=default','--reporter=json','--outputFile.json='+folder+'/tests.json']
    const run = spawnSync('pnpm',['--filter',app,'exec',...args],{
      env:{...process.env,MESA_PRODUCT_COVERAGE:'1'},stdio:'inherit'
    })
    if (run.status !== 0) {
      report.errors.push('Falló la suite ' + app)
      continue
    }
    try {
      verifyCoverage({app, files, policy, folder, report, untracked, base, strict:process.argv.includes('--strict')})
    } catch (error) {
      report.errors.push('Informe inválido de '+app)
      process.stderr.write(String(error)+'\n')
    }
  }
  writeFileSync(output+'/report.json',JSON.stringify(report,null,2)+'\n')
  if (report.errors.length) throw new Error(report.errors.join('\n'))
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
