import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  formatTutorialDuration,
  getTutorialDefinition,
  TUTORIAL_CATALOG,
  VISIBLE_TUTORIALS,
  type TutorialKey,
} from '../tutorialCatalog'

const publicDir = path.join(__dirname, '../../../../public')

function cues(vttPath: string): string[] {
  return readFileSync(path.join(publicDir, vttPath), 'utf8')
    .split(/\r?\n\r?\n/)
    .filter((block) => block.includes('-->'))
}

describe('tutorialCatalog', () => {
  it('mantiene los 9 tutoriales con claves únicas', () => {
    const keys = TUTORIAL_CATALOG.map((tutorial) => tutorial.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(TUTORIAL_CATALOG).toHaveLength(9)
  })

  it('cada tutorial tiene su video, póster y subtítulos publicados', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      for (const asset of [tutorial.video.src, tutorial.video.poster, tutorial.video.captions]) {
        expect(asset.startsWith('/tutorials/')).toBe(true)
        expect(existsSync(path.join(publicDir, asset))).toBe(true)
      }
      expect(tutorial.video.duration).toBeGreaterThan(0)
    }
  })

  it('el conteo de pasos coincide con los subtítulos del video', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      const vtt = readFileSync(path.join(publicDir, tutorial.video.captions), 'utf8')
      expect(vtt.startsWith('WEBVTT')).toBe(true)
      expect(cues(tutorial.video.captions)).toHaveLength(tutorial.stepCount)
    }
  })

  it('oculta la transferencia mientras siga desactivada', () => {
    expect(getTutorialDefinition('transfer').hidden).toBe(true)
    expect(VISIBLE_TUTORIALS.map((tutorial) => tutorial.key)).not.toContain('transfer')
    expect(VISIBLE_TUTORIALS).toHaveLength(8)
  })

  it('resuelve un tutorial por clave y rechaza claves desconocidas', () => {
    expect(getTutorialDefinition('register').title).toBe('Cómo registrarte')
    expect(() => getTutorialDefinition('missing' as TutorialKey)).toThrow(/tutorial desconocido/i)
  })

  it('formatea la duración como minutos y segundos', () => {
    expect(formatTutorialDuration(16.4)).toBe('0:16')
    expect(formatTutorialDuration(102.3)).toBe('1:42')
    expect(formatTutorialDuration(59.6)).toBe('1:00')
  })
})
