// Perfiles de ejemplo. El chat y las solicitudes solo viven en esta pestaña.
const receptor=location.pathname==='/tono'
const tono={id:'t',username:'TonoAses',level:1,avatar_url:'as-oros'}
const luna={id:'l',username:'LunaNeiva',level:1,avatar_url:'copas-luxury'}
const cata={id:'c',username:'Cata',level:1,avatar_url:'reina-diamantes'}
const amigo=profile=>({profile,status:'online',friendshipId:profile.id})
let aceptada=location.pathname==='/amigos'
export const getFriendships=async()=>({friends:aceptada?[amigo(receptor?luna:tono),amigo(cata)]:[amigo(cata)],pendingIncoming:receptor&&!aceptada?[amigo(luna)]:[],pendingOutgoing:[]})
export const searchUsers=async q=>q===tono.username?[tono]:[]
export const sendFriendRequest=async id=>({success:id===tono.id})
export const acceptFriendRequest=async id=>({success:aceptada=id===luna.id})
export const inviteToPlay=async id=>({success:id===tono.id})
export const updateFriendNickname=async()=>({}),removeFriendship=async()=>({})
export const getDirectMessages=async()=>[]

const emitir=(content,id,desde,hasta)=>window.recibir({new:{content,id,sender_id:desde,receiver_id:hasta,created_at:'2026-12-01T12:30:00Z'}})
export const sendDirectMessage=async (id,content)=>{emitir(content,'a','l',id);return {success:true}}
window.responder=()=>emitir('¡De una, Luna!','b','t','l')
const local={auth:{getUser:async()=>({data:{user:luna}})},channel:name=>({
 on(event,filter,cb){if(name.startsWith('chat-'))window.recibir=cb;return this},subscribe(){return this}
}),removeChannel(){}}
export const createClient=()=>local
export const usePresence=()=>({getStatus:()=> 'online'})
export const useSearchParams=()=>new URLSearchParams()
export const useRouter=()=>({}),usePathname=()=>'/friends'
