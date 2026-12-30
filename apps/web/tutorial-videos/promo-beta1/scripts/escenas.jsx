// Solo lo monta el capturador local. Las acciones del servidor se sustituyen al empaquetar.
import { createRoot } from 'react-dom/client'
import { LazyMotion, domAnimation, MotionConfig } from 'framer-motion'
import { FriendsList } from '@/app/(player)/friends/_components/FriendsList'
import { PlayerDashboard } from '@/components/dashboard/PlayerDashboard'
import { WalletContent } from '@/components/wallet/WalletContent'
import { RechargePanel } from '@/components/wallet/RechargePanel'
import { LobbyTableCard } from '@/components/game/LobbyParts'
import { PageHeader } from '@/components/player/PlayerUI'
import { BugReport } from '@/components/player/bug-report'
import { Board } from '@/components/game/Board'
import { WaitingRoom } from '@/components/game/WaitingRoom'
import { GameHeader } from '@/components/game/game-header'
import { ShowdownCinematic } from '@/components/game/ShowdownCinematic'
import { BETA_CREDIT_CENTS as credit } from '@/lib/beta-credits'

const snapshot = {wallet:{balance_cents:credit}, transactions:[
  {id:'DEMO-041', type:'demo_welcome', amount_cents:credit, balance_after_cents:credit,
    status:'completed', direction:'credit', created_at:'2026-12-01T16:30:00-05:00'}]}
const mesas = [{name:'Los Ases',occupied:3},{name:'La Ceiba',occupied:2}]
const noop = () => {}
const fases = {pique:'PIQUE', cuatro:'APUESTA_4_CARTAS', bajada:'DESCARTE', guerra:'GUERRA', limite:'GUERRA', mesa:'DESCARTE'}
const nombres = ['Luna','Toño','Cata','Mauro']
const fotos = ['reina-diamantes','as-oros','copas-luxury','rey-espadas']
function partida(toma) {
  const phase = fases[toma]
  const aporte = toma==='limite'?8000000:toma==='pique'?0:toma==='cuatro'?500000:1000000
  const players = nombres.map((nickname,i)=>({
    nickname, id:String(i+1), avatarUrl:fotos[i], chips:credit-aporte, connected:true,
    isReady:i!==0, turnOrder:i+1, handBetCents:aporte, currentBet:0, cardCount:phase==='PIQUE'?2:4,
    isFolded:false, isWaiting:false, isAllIn:false,
  }))
  const room = {sessionId:'1',onMessage:noop,send:noop,state:{phase,turnPlayerId:'1',dealerId:'2',lastAction:'', players:new Map(players.map(p=>[p.id,p]))}}
  if(toma==='espera') return <WaitingRoom room={room} players={players} requiredPlayers={2} countdown={0}
    minPique={500000} proposedPique={0} proposedPiqueBy="" piqueVotesFor={0} piqueVotesAgainst={0}
    piqueVotersTotal={4} hasVotedPique={false} onVoted={noop} showPiqueOptions={false}
    onTogglePiqueOptions={noop} insufficientBalance={null} />
  if(toma==='revelar') return <ShowdownCinematic players={players.map((p,i)=>({...p,
    revealedCards:['7-O,6-O,1-O,3-C','4-B,3-B,1-E,6-C','5-O,6-B,2-E,1-C','5-E,4-E,3-O,7-C'][i]}))}
    pot={2000000} piquePot={0} dealerId="2" results={{kind:'main',winnerIds:['1'],awards:[{winnerId:'1',potIndex:0,potAmount:2000000,payout:1925000,rake:75000}]}} />
  return <><GameHeader playerId="demo" /><Board players={players} room={room} phase={phase}
    pot={Math.max(0,aporte-500000)*4} piquePot={aporte?2000000:0}
    myCards={phase==='PIQUE'?'7-O,6-O':phase==='GUERRA'?'7-O,6-O,1-O,3-C':'7-O,6-O,2-B,3-C'} /></>
}
function Escena({toma}){
  if (toma==='amigos')return <><PageHeader title="Amigos"/><FriendsList friends={nombres.slice(1).map((username,i)=>({
    friendshipId:String(i),status:'online',profile:{id:String(i),username,level:1,avatar_url:fotos[i+1]}}))}
    onChat={noop} onRemove={noop} onRefresh={noop} onAction={noop}/></>
  if (toma==='inicio') return <PlayerDashboard initialData={snapshot}/>
  if (toma==='billetera') return <WalletContent {...snapshot}/>
  if (toma==='recarga') return <RechargePanel currentBalance={credit}/>
  if (toma==='mesas') return <>
    <PageHeader title="Mesas" action={<BugReport origin="Lobby" playerId="demo"/>}
      lead="Elige una mesa libre para abrirla o entra a una donde ya hay jugadores."/>
    <div className="space-y-5">{mesas.map((t,i)=><LobbyTableCard key={t.name}
      table={{...t,key:String(i),capacity:7,minEntryCents:5000000,minPiqueCents:500000,state:'waiting'}}
      busy={false} disabled={false} onPlay={noop} />)}</div></>
  return partida(toma)
}
const toma = location.pathname.slice(1)
createRoot(document.getElementById('app')).render(<LazyMotion features={domAnimation}>
  <MotionConfig reducedMotion="always"><Escena toma={toma}/></MotionConfig>
</LazyMotion>)
