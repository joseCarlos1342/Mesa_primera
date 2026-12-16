'use server'

import { createClient } from '@/utils/supabase/server'
import { z } from 'zod'
import { reserveBetaSms } from '@/lib/security/beta-campaign'
import { limitAttempts } from '@/app/(auth)/player-challenges'
import { revalidatePath } from 'next/cache'
import { nicknameSchema, fullNameSchema } from '@/lib/validations'

export async function updateMyProfile(input: {
  username: string
  full_name: string
}): Promise<{ success?: true; error?: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const usernameParsed = nicknameSchema.safeParse(input.username?.trim() ?? '')
  if (!usernameParsed.success) {
    return { error: 'Alias inválido. Solo letras, números y guión bajo. 3-20 caracteres.' }
  }

  const fullNameParsed = fullNameSchema.safeParse(input.full_name?.trim() ?? '')
  if (!fullNameParsed.success) {
    return { error: 'Nombre inválido. Solo letras, espacios y guiones. 2-80 caracteres.' }
  }

  const { error: updateError } = await supabase
    .from('profiles')
    .update({
      username: usernameParsed.data,
      full_name: fullNameParsed.data,
    })
    .eq('id', user.id)

  if (updateError) {
    console.error('[PROFILE] Error al actualizar perfil de %s: %s', user.id, updateError.message)
    return { error: 'No pudimos actualizar tu perfil. Intenta de nuevo.' }
  }

  revalidatePath('/profile')
  return { success: true }
}

export async function requestPhoneChange(phone: string): Promise<boolean> {
  const parsed = z.string().regex(/^\+573[0-9]{9}$/).safeParse(phone)
  if (!parsed.success) return false
  try {
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user || user.phone === parsed.data.slice(1) || user.phone === parsed.data) return false
    if (await limitAttempts('phone_change', 3, 300, user.id) ||
        await limitAttempts('sms', 1, 60, parsed.data) ||
        !await reserveBetaSms(parsed.data, 'phone_change')) return false
    const result = await supabase.auth.updateUser({ phone: parsed.data })
    return !result.error
  } catch {
    return false
  }
}
