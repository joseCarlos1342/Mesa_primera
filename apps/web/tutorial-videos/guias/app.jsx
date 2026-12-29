import Huella from '@/app/(auth)/register/player/biometric/page'
// Solo para el navegador aislado del estudio de tutoriales.
import {createRoot} from 'react-dom/client'
import {LazyMotion,domAnimation,MotionConfig} from 'framer-motion'
import Datos from '@/app/(auth)/register/player/page'
import Codigo from '@/app/(auth)/register/player/verify/page'
import Clave from '@/app/(auth)/register/player/pin/page'
import Login from '@/app/(auth)/login/player/page'
import Verificar from '@/app/(auth)/login/player/verify/page'
import {DeckBoard} from '@/components/landing/sections/DeckBoard'
import {WalletContent} from '@/components/wallet/WalletContent'
import {PlayerDashboard} from '@/components/dashboard/PlayerDashboard'
import {PWAInstallPrompt} from '@/components/PWAInstallPrompt'
import {GameHeader} from '@/components/game/game-header'
import {WaitingRoom} from '@/components/game/WaitingRoom'
import {BottomNav} from '@/components/navigation/BottomNav'
import { LobbyTableCard } from '@/components/game/LobbyParts'
import { PageHeader } from '@/components/player/PlayerUI'
import { Board } from '@/components/game/Board'
import { ShowdownCinematic } from '@/components/game/ShowdownCinematic'
import Deposito from '@/app/(player)/wallet/deposit/page'
import Retiro from '@/app/(player)/wallet/withdraw/page'
const credit=10000000
const noop=()=>{}
const toma=location.pathname.slice(1)
function Escena(){
 if(toma==='mesas')return <>
  <PageHeader title="Mesas"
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
 if (phase==='LOBBY')return <><GameHeader /><WaitingRoom room={room} players={players} requiredPlayers={3}
 countdown={toma==='listos'?3:0} minPique={500000} proposedPique={0} proposedPiqueBy="" piqueVotesFor={0} piqueVotesAgainst={0}
 piqueVotersTotal={3} hasVotedPique={false} onVoted={noop} showPiqueOptions={false} onTogglePiqueOptions={noop} insufficientBalance={null}/></>
 if(toma==='revelar')return <ShowdownCinematic players={players.slice(0,2).map((p,i)=>({...p,revealedCards:i?'':mano}))}
 pot={2000000} piquePot={1000000} dealerId="2" results={{kind:'main',winnerIds:['1'],awards:[{winnerId:'1',potIndex:0,potAmount:2000000,payout:1925000,rake:75000}]}}/>
 return <><GameHeader /><Board room={room} players={players} phase={phase}
 currentMaxBet={['pique','cuatro'].includes(toma)?500000:0}
 validJuegoOption={toma==='cantar'?{hasJuego:true,handType:'PRIMERA'}:null}
 pot={toma==='pique'?0:toma==='cuatro'?500000:2000000}
 piquePot={toma==='pique'?500000:1000000} myCards={toma==='pique'?'1-O,5-C':mano}/></>
}

window.mesaInstallPrompt = {prompt:noop}
const demo={wallet:{balance_cents:credit*2},transactions:[]}
const pantalla={
 inicio:<><PlayerDashboard initialData={demo}/><BottomNav/></>,
 bienvenida:<><PlayerDashboard initialData={{wallet:{balance_cents:0},transactions:[]}}/><BottomNav/></>,
 instalar:<><PlayerDashboard initialData={demo}/><BottomNav/><PWAInstallPrompt/></>,
 huella:<Huella/>,datos:<Datos/>,codigo:<Codigo/>,clave:<Clave/>,login:<Login/>,verificar:<Verificar/>,
 portada:<div className="landing-layout"><DeckBoard onInstallHint={()=>{}}/></div>,
 billetera:<><WalletContent {...demo}/><BottomNav/></>,deposito:<Deposito/>,retiro:<Retiro/>
}[toma] || <Escena/>
createRoot(document.getElementById('app')).render(<LazyMotion features={domAnimation}>
  <MotionConfig reducedMotion="always">{pantalla}</MotionConfig>
</LazyMotion>)
