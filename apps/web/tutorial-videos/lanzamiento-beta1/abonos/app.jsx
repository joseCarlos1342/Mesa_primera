// Componentes reales del jugador con acciones simuladas en el navegador aislado.
import {createRoot} from 'react-dom/client'
import {LazyMotion,domAnimation,MotionConfig} from 'framer-motion'
import {PlayerDashboard} from '@/components/dashboard/PlayerDashboard'
import {BottomNav} from '@/components/navigation/BottomNav'
import {WalletContent} from '@/components/wallet/WalletContent'
import {RechargePanel} from '@/components/wallet/RechargePanel'
import {GameHeader} from '@/components/game/game-header'
import {WaitingRoom} from '@/components/game/WaitingRoom'
import {PageHeader} from '@/components/player/PlayerUI'
import {BETA_CREDIT_CENTS as saldo} from '@/lib/beta-credits'

const pagina=location.pathname.slice(1)
const abono=(recarga=false)=>({
 id:recarga?'DEMO-002':'DEMO-001',type:recarga?'demo_recharge':'demo_welcome',
 amount_cents:saldo,balance_after_cents:recarga?2*saldo:saldo,status:'completed',direction:'credit',
 created_at:recarga?'2026-12-01T16:31:00-05:00':'2026-12-01T16:30:00-05:00'})
const datos={wallet:{balance_cents:saldo},transactions:[abono()]}
const final={wallet:{balance_cents:2*saldo},transactions:[abono(true),abono()]}
function Ejemplo(){
 const noop=()=>{}
 const players=['Toño','Cata','Mauro'].map((nickname,i)=>({
  nickname,id:String(i+1),avatarUrl:['as-oros','reina-diamantes','rey-espadas'][i],chips:saldo,
  connected:true,isReady:false,turnOrder:i+1,handBetCents:0,currentBet:0,cardCount:0,isFolded:false,isAllIn:false}))
 const room={sessionId:'1',send:noop,onMessage:noop,state:{phase:'WAITING',players:new Map(players.map(p=>[p.id,p]))}}
 return <><GameHeader playerId="demo" onMenuClick={()=>{document.body.dataset.salio='si'}}/>
  <WaitingRoom room={room} players={players} requiredPlayers={2} countdown={0} minPique={500000}
   proposedPique={0} proposedPiqueBy="" piqueVotesFor={0} piqueVotesAgainst={0} piqueVotersTotal={3}
   hasVotedPique={false} onVoted={noop} showPiqueOptions={false} onTogglePiqueOptions={noop} insufficientBalance={null}/>
 </>}
const escenas={
 inicio:<PlayerDashboard initialData={datos}/>,billetera:<WalletContent {...datos}/>,
 recarga:<div className="max-w-xl">
  <PageHeader title="Recarga gratuita" back={{href:'/wallet',label:'Billetera'}} lead="Las fichas de Beta 1 solo sirven para jugar durante la prueba. No tienen valor en dinero."/>
  <RechargePanel currentBalance={saldo}/></div>,
 saldo:<WalletContent {...final}/>,mesa:<Ejemplo/>}
createRoot(document.getElementById('app')).render(<LazyMotion features={domAnimation}>
 <MotionConfig reducedMotion="always">{escenas[pagina]}{pagina!=='mesa'&&<BottomNav/>}</MotionConfig>
</LazyMotion>)
