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

  it('cada tutorial tiene póster y, por tramo, video y subtítulos publicados', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      expect(existsSync(path.join(publicDir, tutorial.video.poster))).toBe(true)
      expect(tutorial.video.segments.length).toBeGreaterThan(0)
      for (const segment of tutorial.video.segments) {
        expect(existsSync(path.join(publicDir, segment.src))).toBe(true)
        expect(existsSync(path.join(publicDir, segment.captions))).toBe(true)
      }
      const total = tutorial.video.segments.reduce((sum, segment) => sum + segment.duration, 0)
      expect(Math.abs(total - tutorial.video.duration)).toBeLessThan(0.1)
    }
  })

  it('el conteo de pasos coincide con los subtítulos de todos los tramos', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      const total = tutorial.video.segments.reduce((sum, segment) => {
        const vtt = readFileSync(path.join(publicDir, segment.captions), 'utf8')
        expect(vtt.startsWith('WEBVTT')).toBe(true)
        return sum + cues(segment.captions).length
      }, 0)
      expect(total).toBe(tutorial.stepCount)
    }
  })

  it('la orientación del tutorial coincide con la de sus tramos', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      const kinds = new Set(tutorial.video.segments.map((segment) => segment.orientation))
      expect(kinds.size > 1 ? 'mixed' : [...kinds][0]).toBe(tutorial.orientation)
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
