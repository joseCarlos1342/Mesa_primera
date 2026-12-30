'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { LOCAL_LOCATION } from '@/components/landing/landingLocation'
import { LandingNav } from './LandingNav'
import { DeckBoard } from './sections/DeckBoard'
import { ClubVideo } from './sections/ClubVideo'
import { StartSteps } from './sections/StartSteps'
import { ClubSection } from './sections/ClubSection'
import { PromoSection } from './sections/PromoSection'
import type { TutorialKey } from './tutorialCatalog'
import { TutorialsSection, TutorialDialog } from './sections/TutorialsSection'
import { FaqSection, LocationSection } from './sections/FaqLocation'
import { ClosingTable, LandingFooter } from './sections/ClosingFooter'

const PAGE_BACKGROUND = '#0a0a0a'

export function LandingContent() {
  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const previousHtml = html.style.backgroundColor
    const previousBody = body.style.backgroundColor
    html.style.backgroundColor = PAGE_BACKGROUND
    body.style.backgroundColor = PAGE_BACKGROUND
    return () => {
      html.style.backgroundColor = previousHtml
      body.style.backgroundColor = previousBody
    }
  }, [])

  const [tutorial, setTutorial] = useState<TutorialKey | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)

  function openTutorial(key: TutorialKey, button: HTMLButtonElement) {
    trigger.current = button
    setTutorial(key)
  }

  const closeTutorial = useCallback(() => {
    setTutorial(null)
    const button = trigger.current
    queueMicrotask(() => {
      // Al girar el teléfono puede quedar visible el otro acceso de instalación.
      if (button?.hasAttribute('data-install-hint') && getComputedStyle(button).display === 'none') {
        const hints = document.querySelectorAll<HTMLButtonElement>('[data-install-hint]')
        Array.from(hints).find(hint => getComputedStyle(hint).display !== 'none')?.focus()
      } else {
        button?.focus({ preventScroll: true })
      }
    })
  }, [])

  return (
    <div className="landing-layout relative min-h-screen overflow-x-clip bg-[#0a0a0a] font-sans text-text-premium selection:bg-brand-gold/35 selection:text-text-premium">
      <LandingNav />
      <main id="contenido-principal" tabIndex={-1}>
        <DeckBoard onInstallHint={button => openTutorial('install', button)} />
        <ClubVideo />
        <StartSteps />
        <ClubSection address={LOCAL_LOCATION.address} />
        <PromoSection />
        <TutorialsSection onOpen={openTutorial} />
        <FaqSection />
        <LocationSection />
        <ClosingTable />
      </main>
      <LandingFooter address={LOCAL_LOCATION.address} />
      {tutorial && (
        <TutorialDialog key={tutorial} tutorial={tutorial} onSelect={setTutorial} onClose={closeTutorial} />
      )}
    </div>
  )
}
