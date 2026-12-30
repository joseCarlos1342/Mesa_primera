'use client'

import { createContext, type ReactNode } from 'react'

export const InviteOnly = createContext(false)
export const RegistrationNotice = createContext<ReactNode>(null)

export function InviteMode({ enabled, notice = null, children }: {
  enabled: boolean
  notice?: ReactNode
  children: ReactNode
}) {
  return (
    <InviteOnly.Provider value={enabled}>
      <RegistrationNotice.Provider value={notice}>{children}</RegistrationNotice.Provider>
    </InviteOnly.Provider>
  )
}
