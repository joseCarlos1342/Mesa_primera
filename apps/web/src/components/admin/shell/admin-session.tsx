'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { createClient } from '@/utils/supabase/client'

const AdminId = createContext<string | undefined>(undefined)

export function useAdminId() {
  return useContext(AdminId)
}

export function AdminSession({ adminId, children }: { adminId: string; children: ReactNode }) {
  const [expired, setExpired] = useState(false)

  useEffect(() => {
    const { data } = createClient().auth.onAuthStateChange((_event: AuthChangeEvent, session: Session | null) => {
      if (session?.user.id !== adminId) setExpired(true)
    })
    return () => data.subscription.unsubscribe()
  }, [adminId])

  // No volver a montar información anterior si se inicia otra sesión en la pestaña.
  if (expired) return (
    <p role="alert" className="p-6 text-adm-fg">
      Cambió la sesión. <a className="underline" href="/admin">Volver al panel</a>
    </p>
  )

  return <AdminId.Provider value={adminId}>{children}</AdminId.Provider>
}
