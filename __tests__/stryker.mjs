import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const read = path => readFileSync(path, 'utf8')

// Para una lista vacía, el map final también devuelve [] sin invocar su callback.
// El cociente y el residuo sin destinatarios no se observan. Revisar si cambia la función.
function equivalent(name, source, mutant) {
  const { start, end } = mutant.location
  const body = source.split('\n').slice(153, 170).join('\n') + '\n'
  return name === 'src/rooms/combinations.ts' && mutant.status === 'Survived'
    && mutant.mutatorName === 'ConditionalExpression' && mutant.replacement === 'false'
    && start.line === 161 && end.line === 161 && start.column === 7 && end.column === 29
    && createHash('sha256').update(body).digest('hex') === '26c7c305c93e0cc660a4f6bdeb23269a1b4c18c75a039e6edc129506e265b2b3'
}

export function checkMutants(files, expected) {
  let killed = 0
  let equivalents = 0
  if (!expected.size || Object.keys(files).length !== expected.size) throw Error('Inventario incompleto')
  for (const [name,source] of expected) {
    const file = files[name]
    if (file?.source !== source || !file.mutants.length) throw Error('Informe incompleto o desactualizado de ' + name)
    for (const m of file.mutants) {
      if (m.status === 'Killed' && m.killedBy?.length) killed++
      else if (equivalent(name,source,m)) equivalents++
      else throw Error(name + ':' + m.location.start.line + ' ' + m.mutatorName + ' ' + m.status)
    }
  }
  return { killed, equivalents }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  for (const app of ['game-server','web']) {
    const cwd = resolve('apps', app)
    const config = JSON.parse(read(resolve(cwd,'stryker.config.json')))
    const expected = new Map(config.mutate.map(target => {
      const name = target.split(':')[0]
      return [name,read(resolve(cwd,name))]
    }))
    const json = resolve(cwd,config.jsonReporter.fileName)
    rmSync(json,{force:true})
    execFileSync('pnpm',['exec','stryker','run'],{
      cwd,stdio:'inherit',env:{ ...process.env,MESA_MUTATION:'replay' },
    })
    const {killed,equivalents} = checkMutants(JSON.parse(read(json)).files,expected)
    process.stdout.write(app + ' · detectados ' + killed + ', equivalentes justificados ' + equivalents + '\n')
  }
}
