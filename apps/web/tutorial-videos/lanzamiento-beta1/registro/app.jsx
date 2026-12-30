import {createRoot} from 'react-dom/client'
import {LazyMotion, domAnimation, MotionConfig} from 'framer-motion'
import Datos from '@/app/(auth)/register/player/page'
import Codigo from '@/app/(auth)/register/player/verify/page'
import Clave from '@/app/(auth)/register/player/pin/page'
import {PlayerDashboard} from '@/components/dashboard/PlayerDashboard'
import {BETA_CREDIT_CENTS as saldo} from '@/lib/beta-credits'
const demo={wallet:{balance_cents:saldo},transactions:[{id:'DEMO-001',type:'demo_welcome',amount_cents:saldo,
  balance_after_cents:saldo,status:'completed',direction:'credit',created_at:'2026-12-01T16:30:00-05:00'}]}
const pagina={datos:<Datos/>,codigo:<Codigo/>,clave:<Clave/>,inicio:<PlayerDashboard initialData={demo}/>}[location.pathname.slice(1)]
createRoot(document.getElementById('app')).render(<LazyMotion features={domAnimation}>
  <MotionConfig reducedMotion="always">{pagina}</MotionConfig>
</LazyMotion>)
