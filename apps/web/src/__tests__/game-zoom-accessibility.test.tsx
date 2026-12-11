/**
 * RED phase — Tests for unrestricted zoom in the game route.
 * These must FAIL before implementing fixes.
 *
 * Covers:
 * - useGamePermissions must not call requestFullscreen() automatically
 * - PermissionsGate must always render children immediately (non-blocking)
 * - RequirementsGate may block until the player meets the requirements
 * - Game page shell must not trap zoom with h-screen + overflow-hidden
 */
import { render, screen } from '@testing-library/react'
import fs from 'fs'
import path from 'path'

// ────────────────────────────────────────────────
// 1. useGamePermissions — no auto-fullscreen
// ────────────────────────────────────────────────
describe('useGamePermissions hook', () => {
  it('requestAll must not call document.documentElement.requestFullscreen()', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../hooks/useGamePermissions.ts'),
      'utf-8'
    )
    // The hook must NOT contain requestFullscreen calls — fullscreen should be manual only
    expect(source).not.toMatch(/requestFullscreen/)
  })

  it('requestAll must not call screen.orientation.lock()', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../hooks/useGamePermissions.ts'),
      'utf-8'
    )
    // Orientation lock should not be forced as a prerequisite
    expect(source).not.toMatch(/\.lock\s*\(\s*['"]landscape['"]\s*\)/)
  })
})

// ────────────────────────────────────────────────
// 2. PermissionsGate (aviso secundario) — no bloquea
// ────────────────────────────────────────────────
describe('PermissionsGate', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    jest.resetModules()
  })

  it('always renders children immediately without blocking overlay', async () => {
    // Mock the hook to return "pending" state (worst case)
    jest.mock('@/hooks/useGamePermissions', () => ({
      useGamePermissions: () => ({
        orientation: 'pending',
        notifications: 'pending',
        microphone: 'pending',
        isMobile: true,
        allGranted: false,
        requestAll: jest.fn(),
      })
    }))

    // Dynamic import so the mock is applied first
    const { PermissionsGate } = await import('@/components/game/PermissionsGate')

    render(
      <PermissionsGate>
        <div data-testid="game-content">Game loaded</div>
      </PermissionsGate>
    )

    expect(screen.getByTestId('game-content')).toBeVisible()
  })
})

// ────────────────────────────────────────────────
// 3. Game page shell — no global zoom-trapping layout
// ────────────────────────────────────────────────
describe('Game page layout shell', () => {
  it('outer div uses dynamic viewport height for LOBBY and gameplay via play-room-shell helper', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../app/play/[id]/page.tsx'),
      'utf-8'
    )
    // page.tsx must delegate shell className to the helper
    expect(source).toMatch(/getPlayRoomShellClassName/)

    // The helper must conditionally switch between dynamic viewport heights.
    const shellSource = fs.readFileSync(
      path.resolve(__dirname, '../app/play/[id]/play-room-shell.ts'),
      'utf-8'
    )
    expect(shellSource).toMatch(/min-h-\[100dvh\]/)
    expect(shellSource).toMatch(/h-\[100dvh\] overflow-hidden/)
  })

  it('loading state must not use a fixed h-screen + overflow-hidden together', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../app/play/[id]/page.tsx'),
      'utf-8'
    )
    // Loading and error states should not trap zoom with a FIXED h-screen +
    // overflow-hidden. `min-h-screen` (que permite crecer el contenido) sí es
    // aceptable, por lo que excluimos esa variante del chequeo.
    // Only check static className="..." strings (not template literals with conditionals)
    const staticClassLines = source.split('\n').filter(line =>
      line.includes('className="')
      && /(?<!min-)h-screen/.test(line)
      && line.includes('overflow-hidden')
    )
    expect(staticClassLines).toHaveLength(0)
  })
})
