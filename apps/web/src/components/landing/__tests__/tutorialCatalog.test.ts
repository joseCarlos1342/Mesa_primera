import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import {
  formatTutorialDuration,
  getTutorialDefinition,
  TUTORIAL_CATALOG,
  type TutorialKey,
} from '../tutorialCatalog'

const publicDir = path.join(__dirname, '../../../../public')

function cues(vttPath: string): string[] {
  return readFileSync(path.join(publicDir, vttPath), 'utf8')
    .split(/\r?\n\r?\n/)
    .filter((block) => block.includes('-->'))
}

describe('tutorialCatalog', () => {
  it('mantiene los tutoriales de la beta con claves únicas', () => {
    const keys = TUTORIAL_CATALOG.map((tutorial) => tutorial.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(TUTORIAL_CATALOG).toHaveLength(9)
  })

  it('cada tutorial tiene póster y, por tramo, video y subtítulos publicados', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      expect(existsSync(path.join(publicDir, tutorial.video.poster))).toBe(true)
      expect(tutorial.video.segments.length).toBeGreaterThan(0)
      for (const segment of tutorial.video.segments) {
        expect(segment.src).toMatch(/^\/noprecache\/guias-beta1\//)
        expect(existsSync(path.join(publicDir, segment.src))).toBe(true)
        expect(existsSync(path.join(publicDir, segment.src.replace('.mp4', '.jpg')))).toBe(true)
        expect(existsSync(path.join(publicDir, segment.captions))).toBe(true)
      }
      const total = tutorial.video.segments.reduce((sum, segment) => sum + segment.duration, 0)
      expect(Math.abs(total - tutorial.video.duration)).toBeLessThan(0.1)
    }
  })

  it('el conteo de pasos coincide con los subtítulos de todos los tramos', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      tutorial.video.segments.forEach((segment, i) => {
        const vtt = readFileSync(path.join(publicDir, segment.captions), 'utf8')
        expect(vtt.startsWith('WEBVTT')).toBe(true)
        expect(vtt).not.toMatch(/nequi|comprobante|depósito|retiro|\$[0-9]/i)
        const starts = new Map<number, number>()
        const seconds = (stamp: string) => stamp.split(':').reduce((sum, n) => sum * 60 + Number(n), 0)
        let last = 0
        for (const cue of cues(segment.captions)) {
          const [id, timing] = cue.split('\n')
          const [start, end] = timing.split(' --> ').map(seconds)
          expect(start).toBeCloseTo(last, 3)
          expect(end).toBeGreaterThan(start)
          last = end
          const step = Number(id.split('.')[0])
          if (!starts.has(step)) starts.set(step, start)
        }
        expect(last).toBeCloseTo(segment.duration, 3)
        const steps = tutorial.steps.filter(step => step.segment === i)
        expect(steps.length).toBe(starts.size)
        steps.forEach((step, j) => expect(starts.get(j + 1)).toBeCloseTo(step.start, 3))
      })
    }
  })

  it('la orientación del tutorial coincide con la de sus tramos', () => {
    for (const tutorial of TUTORIAL_CATALOG) {
      const kinds = new Set(tutorial.video.segments.map((segment) => segment.orientation))
      expect(kinds.size > 1 ? 'mixed' : [...kinds][0]).toBe(tutorial.orientation)
    }
  })

  it('no publica videos, pósteres ni subtítulos de la economía anterior por URL directa', () => {
    expect(readdirSync(publicDir).filter(name => name === 'promo')).toEqual([])
    const files = readdirSync(path.join(publicDir, 'tutorials'))
    expect(files.filter(name => /^(wallet|withdraw|transfer|first-game|login|game-menu|friends|install)-/.test(name))).toEqual([])
    expect(TUTORIAL_CATALOG.map(t => t.key)).not.toContain('withdraw')
    for (const file of files.filter(name => name.endsWith('.vtt'))) {
      expect(readFileSync(path.join(publicDir, 'tutorials', file), 'utf8')).not.toMatch(/nequi|comprobante|depósito|retiro|\$[0-9]/i)
    }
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
