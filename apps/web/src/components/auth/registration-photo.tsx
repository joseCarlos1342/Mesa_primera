'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/utils/supabase/client'

const key = 'beta1.registration-photo'
const lifetime = 15 * 60 * 1000

export function clearPhoto() {
  try { sessionStorage.removeItem(key) } catch { /* almacenamiento restringido */ }
}

// Solo la vista recortada vive en esta pestaña. El formulario envía una referencia.
export async function preparePhoto(file: File, signal: AbortSignal) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw Error('Elige una foto JPG, PNG o WebP.')
  if (!file.size || file.size > 10 * 1024 * 1024) throw Error('Elige una foto de hasta 10 MB.')
  try {
    const data = await cropPhoto(file, signal)
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    sessionStorage.setItem(key, JSON.stringify({ id, data, until: Date.now() + lifetime }))
    return { id, data }
  } catch {
    throw Error('No pudimos preparar la foto. Prueba otra imagen o elige una identidad.')
  }
}

async function cropPhoto(file: File, signal: AbortSignal) {
  const img = new Image()
  const url = URL.createObjectURL(file)
  try {
    img.src = url
    await img.decode()
    signal.throwIfAborted()
    const { naturalWidth: w, naturalHeight: h } = img
    const side = Math.min(w, h)
    if (!side || w * h > 64000000) throw Error()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = Math.min(side, 512)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error()
    ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/jpeg', 0.86)
    if (!data.startsWith('data:image/jpeg;base64,')) throw Error()
    return data
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function saveRegistrationPhoto(userId: string, reference: string) {
  const item = sessionStorage.getItem(key)
  if (!item) return false
  const draft = JSON.parse(item)
  if (draft.id !== reference) return false
  clearPhoto()
  if (Date.now() >= draft.until || !draft.data.startsWith('data:image/jpeg;base64,') || draft.data.length > 800000) throw Error()
  const bytes = Uint8Array.from(atob(draft.data.split(',')[1]), c => c.charCodeAt(0))
  const supabase = createClient()
  const storage = supabase.storage.from('avatars')
  const path = userId + '/avatar-' + crypto.randomUUID() + '.jpg'
  const { error } = await storage.upload(path, bytes, { contentType: 'image/jpeg', upsert: false })
  if (error) throw Error()
  const { data: { publicUrl } } = storage.getPublicUrl(path)
  const saved = await supabase.from('profiles').update({ avatar_url: publicUrl })
    .eq('id', userId).eq('avatar_url', 'as-oros').select('id').single()
  if (saved.error || saved.data?.id !== userId) {
    await storage.remove([path])
    throw Error()
  }
  return true
}

// Solo se monta tras confirmar el teléfono, guardar la clave y vincular el dispositivo.
export function RegistrationPhoto({ userId, reference }: { userId: string; reference: string }) {
  const router = useRouter()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    void saveRegistrationPhoto(userId, reference).then(saved => {
      if (saved) router.refresh()
    }).catch(() => setFailed(true))
  }, [userId, reference, router])
  return failed ? <p role="alert" className="p-4 text-center text-brand-gold-light">Tu cuenta está lista. No se pudo guardar la foto. Puedes volver a elegirla en Perfil.</p> : null
}
