'use client'

import { createContext, type ReactNode } from 'react'

export const InviteOnly = createContext(false)

export function InviteMode({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <InviteOnly.Provider value={enabled}>{children}</InviteOnly.Provider>
}
