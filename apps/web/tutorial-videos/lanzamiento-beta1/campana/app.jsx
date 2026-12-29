import { createRoot } from 'react-dom/client'
import { LazyMotion, domAnimation, MotionConfig } from 'framer-motion'
import { PlayerDashboard } from '@/components/dashboard/PlayerDashboard'
import { LobbyTableCard } from '@/components/game/LobbyParts'
import { PageHeader } from '@/components/player/PlayerUI'
import { BugReport } from '@/components/player/bug-report'
import { Board } from '@/components/game/Board'
import { WaitingRoom } from '@/components/game/WaitingRoom'
import { GameHeader } from '@/components/game/game-header'
import { ShowdownCinematic } from '@/components/game/ShowdownCinematic'
import { BottomNav } from '@/components/navigation/BottomNav'
import {BETA_CREDIT_CENTS as credit} from '@/lib/beta-credits'

const noop=()=>{}
const toma=location.pathname.slice(1)
function Escena(){
 if(toma==='inicio')return <><PlayerDashboard initialData={{wallet:{balance_cents:credit*2},transactions:[{id:'DEMO-002',type:'demo_recharge',amount_cents:credit,balance_after_cents:2*credit,status:'completed',direction:'credit',created_at:'2026-12-01T12:30:00Z'}]}}/><BottomNav/></>
 if(toma==='mesas')return <>
  <PageHeader title="Mesas" action={<BugReport origin="Lobby" playerId="demo"/>}
     lead="Elige una mesa libre para abrirla o entra a una donde ya hay jugadores."/>
  <div className="space-y-5">{['Los Ases','La Ceiba'].map((name,i)=><LobbyTableCard key={name}
   table={{name,key:name,occupied:2-i,capacity:7,minEntryCents:5000000,minPiqueCents:500000,state:'waiting'}}
   busy={false} disabled={false} onPlay={noop}/>)}</div><BottomNav/></>
 const phase=({espera:'LOBBY',listos:'LOBBY',pique:'PIQUE',cuatro:'APUESTA_4_CARTAS',bajada:'DESCARTE',guerra:'GUERRA',cantar:'DECLARAR_JUEGO',revelar:'SHOWDOWN'})[toma]
 const fin=['guerra','cantar','revelar'].includes(toma)
 const mano=fin?'1-O,5-C,2-E,7-B':'1-O,5-C,2-E,4-C'
 const players=['LunaNeiva','TonoAses','Cata'].map((nickname,i)=>{
 const aporte=i===2||phase==='LOBBY'?0:toma==='pique'?i*500000:toma==='cuatro'?500000+i*500000:1500000
 return {nickname,id:String(i+1),avatarUrl:['copas-luxury','as-oros','reina-diamantes'][i],chips:credit*(i===0?2:1)-aporte,connected:true,
 isReady:i!==0||toma==='listos',turnOrder:[2,1,3][i],handBetCents:aporte,currentBet:i===1&&['pique','cuatro'].includes(toma)?500000:0,
 cardCount:phase==='LOBBY'?0:toma==='pique'?2:i===2?0:4,isFolded:i===2&&phase!=='LOBBY'&&toma!=='pique',isWaiting:false,isAllIn:false}})
 const room={sessionId:'1',onMessage:noop,send:noop,state:{phase,turnPlayerId:'1',activeManoId:'2',dealerId:'2',lastAction:'',players:new Map(players.map(p=>[p.id,p]))}}
 if (phase==='LOBBY')return <><GameHeader playerId="demo"/><WaitingRoom room={room} players={players} requiredPlayers={3}
 countdown={toma==='listos'?3:0} minPique={500000} proposedPique={0} proposedPiqueBy="" piqueVotesFor={0} piqueVotesAgainst={0}
 piqueVotersTotal={3} hasVotedPique={false} onVoted={noop} showPiqueOptions={false} onTogglePiqueOptions={noop} insufficientBalance={null}/></>
 if(toma==='revelar')return <ShowdownCinematic players={players.slice(0,2).map((p,i)=>({...p,revealedCards:i?'':mano}))}
 pot={2000000} piquePot={1000000} dealerId="2" results={{kind:'main',winnerIds:['1'],awards:[{winnerId:'1',potIndex:0,potAmount:2000000,payout:1925000,rake:75000}]}}/>
 return <><GameHeader playerId="demo"/><Board room={room} players={players} phase={phase}
 currentMaxBet={['pique','cuatro'].includes(toma)?500000:0}
 validJuegoOption={toma==='cantar'?{hasJuego:true,handType:'PRIMERA'}:null}
 pot={toma==='pique'?0:toma==='cuatro'?500000:2000000}
 piquePot={toma==='pique'?500000:1000000} myCards={toma==='pique'?'1-O,5-C':mano}/></>
}
createRoot(document.getElementById('app')).render(<LazyMotion features={domAnimation}><MotionConfig reducedMotion="always"><Escena/></MotionConfig></LazyMotion>)
