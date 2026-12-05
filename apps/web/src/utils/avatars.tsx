import Image from 'next/image'

export const AVATARS = [
  { id: 'as-oros', name: 'As de Oros', description: 'La fortuna sonríe a los audaces.' },
  { id: 'rey-espadas', name: 'Rey de Espadas', description: 'Dominio absoluto y justicia gélida.' },
  { id: 'copas-luxury', name: 'Copa Real', description: 'Brinda por la victoria eterna.' },
  { id: 'ficha-maestra', name: 'Ficha Elite', description: 'El peso del oro en cada apuesta.' },
  { id: 'reina-diamantes', name: 'Reina de Diamantes', description: 'Elegancia letal bajo presión.' },
  { id: 'dados-dorados', name: 'Dados Dorados', description: 'El azar favorece a los que arriesgan.' },
  { id: 'mascara-elite', name: 'Máscara Élite', description: 'Incógnito, impredecible, infalible.' },
  { id: 'poker-real', name: 'Poker Real', description: 'La mano perfecta para el trono.' },
].map(avatar => ({
  ...avatar,
  artwork: (
    <Image
      src={`/avatars/${avatar.id}.webp`}
      alt=""
      width={256}
      height={256}
      unoptimized
      className="block h-full w-full object-contain"
    />
  ),
}))

/** Nombre histórico del resolvedor compartido por mesa, perfil y soporte. */
export function getAvatarSvg(id: string | null | undefined) {
  return AVATARS.find(avatar => avatar.id === id)?.artwork ?? null
}
