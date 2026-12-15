'use client'

import { useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronRight } from 'lucide-react'
import { BETA_HAND_LIMIT_CENTS, remainingHandLimit } from '@/config/table-presets'
import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { formatChips } from '@/utils/format'
import { PlayerSheet } from '../player/PlayerSheet'
import { playerButton } from '../player/PlayerUI'

const credit = formatChips(BETA_CREDIT_CENTS)
const limit = formatChips(BETA_HAND_LIMIT_CENTS)
const remaining = formatChips(remainingHandLimit(8_000_000))

const lessons = [
  {
    id: 'table',
    title: 'Entrar a una mesa',
    text: 'Pulsa «Jugar ahora» en Inicio. Revisa la entrada mínima y el pique antes de elegir mesa. Gira el celular en horizontal.',
    example: 'Mesa de práctica · Entrada de 50.000 y pique de 5.000 fichas.',
    action: 'Estoy listo',
    result: 'Cuando haya suficientes jugadores listos, empezará la cuenta atrás. Aquí solo estás practicando.',
  },
  {
    id: 'hand',
    title: 'Jugar una mano',
    text: `En tu turno puedes ir o pasar. El pique, la banda y las subidas cuentan para el máximo de ${limit} fichas por mano.`,
    example: 'Pusiste 5.000 de pique y 75.000 más. Si tienes saldo suficiente, ¿cuántas fichas más puedes jugar en esta mano?',
    action: remaining,
    result: `¡Correcto! Te quedan ${remaining}. Si tu saldo es menor, «Resto» solo usa lo que tienes disponible.`,
  },
  {
    id: 'history',
    title: 'Consultar el historial',
    text: 'En Inicio, busca «Últimos movimientos» y pulsa «Ver todo». Toca un movimiento para ver la fecha, la cantidad y el estado.',
    example: 'Busca el primer abono de la beta.',
    action: 'Ver recibo de ejemplo',
    result: `Bienvenida a Beta 1 · +${credit} fichas · Completado.`,
  },
  {
    id: 'recharge',
    title: 'Recargar fichas',
    text: 'Tienes una sola recarga gratuita en toda la beta. Fuera de la mesa, abre Billetera y elige «Recargar fichas demo».',
    example: 'Recibes automáticamente la misma cantidad que en la bienvenida.',
    action: 'Simular recarga',
    review: `Recibirías ${credit} fichas. Solo al confirmar en Billetera se usa tu única recarga.`,
    result: 'Recarga simulada. Tu saldo y tu cupo siguen igual.',
  },
  {
    id: 'transfer',
    title: 'Enviar fichas',
    text: 'Tienes un solo envío de 1.000 a 50.000 fichas, en múltiplos de 1.000. Conserva 50.000 o la entrada mínima si es mayor.',
    example: 'Si ambos están fuera de mesa, usa «Enviar fichas» en Billetera con el apodo exacto. También pueden hacerlo en la misma sala de espera antes de la cuenta atrás.',
    action: 'Revisar envío de ejemplo',
    review: 'Enviarías 10.000 fichas a Luna. Revisa el apodo y la cantidad antes de confirmar tu único envío.',
    result: 'Envío simulado. Nadie recibió fichas y tu cupo sigue igual.',
  },
  {
    id: 'help',
    title: 'Pedir ayuda',
    text: 'Pulsa «Contar un problema». En Inicio y en el lobby puedes escribir o grabar hasta dos minutos. En la mesa puedes escribir o marcar el problema para contarlo al salir.',
    example: 'Evita incluir contraseñas, códigos de acceso o datos personales.',
    action: 'Ver ejemplo de reporte',
    result: '«Intenté abrir el historial desde Inicio. Toqué Ver todo y la pantalla quedó en blanco. Volví a intentarlo y pasó lo mismo».',
  },
] as const

type Lesson = (typeof lessons)[number]

function Practice({ lesson }: { readonly lesson: Lesson }) {
  const [answer, setAnswer] = useState<'idle' | 'retry' | 'review' | 'done'>('idle')
  const feedback = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (answer === 'done') feedback.current?.focus({ preventScroll: true })
    if (answer !== 'idle') feedback.current?.scrollIntoView?.({ block: 'nearest' })
  }, [answer])

  return (
    <div className="space-y-4 text-lg leading-snug text-text-body-warm">
      <p>{lesson.text}</p>
      <div className="space-y-3 rounded-lg border border-border-brass/50 bg-surface-wood-rim/50 p-4">
        {answer !== 'review' && <p>{lesson.example}</p>}
        <p ref={feedback} tabIndex={-1} role="status" className="font-semibold text-brand-gold-light empty:hidden">
          {answer === 'retry' && 'Ya aportaste 80.000 fichas. Réstalas del límite de la mano e inténtalo de nuevo.'}
          {answer === 'review' && 'review' in lesson && lesson.review}
          {answer === 'done' && lesson.result}
        </p>
        {answer !== 'done' && (
          <div className="flex gap-2">
            {lesson.id === 'hand' && (
              <button type="button" className={`${playerButton.secondary} flex-1 px-2!`} onClick={() => setAnswer('retry')}>
                {limit}
              </button>
            )}
            <button
              type="button"
              className={`${playerButton.secondary} flex-1 px-2!`}
              onClick={() => setAnswer('review' in lesson && answer !== 'review' ? 'review' : 'done')}
            >
              {answer === 'review' ? 'Confirmar ejemplo' : lesson.action}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function BetaGuide({ welcomeId }: { readonly welcomeId: string }) {
  // La bienvenida es única por jugador y campaña. Solo se guarda el paso, nunca las respuestas.
  const storageKey = `mesa:beta1:guide:v1:${welcomeId}`
  const [progress, setProgress] = useState<string | null>(null)
  const [temporary, setTemporary] = useState(false)
  const [open, setOpen] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved === 'done' || lessons.some(lesson => lesson.id === saved)) setProgress(saved)
    } catch {
      setTemporary(true)
    }
  }, [storageKey])

  function save(step: Lesson['id'] | 'done') {
    setProgress(step)
    if (temporary) return
    try {
      localStorage.setItem(storageKey, step)
    } catch {
      setTemporary(true)
    }
  }

  const index = Math.max(0, lessons.findIndex(lesson => lesson.id === progress))
  const step = `Paso ${index + 1} de ${lessons.length}`
  const last = index === lessons.length - 1

  useEffect(() => {
    if (!open) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView?.({ block: 'start' })
  }, [open, index])

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className="mt-3 flex w-full items-center gap-3 rounded-lg border border-border-brass/50 px-3 py-2 text-left hover:border-brand-gold focus-visible:outline-2 focus-visible:outline-brand-gold-light"
        onClick={() => {
          save(lessons[index].id)
          setOpen(true)
        }}
      >
        <BookOpen aria-hidden="true" className="hidden size-6 shrink-0 text-brand-gold-light min-[380px]:block" />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold min-[380px]:text-lg">Conoce Mesa Primera</span>
          <span className="block text-base text-text-muted-warm">
            {progress === 'done' ? 'Guía completada · Repasar' : progress ? `Continuar · ${step}` : `Guía opcional · ${lessons.length} pasos`}
          </span>
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-brand-gold-light" />
      </button>
      <PlayerSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Conoce Mesa Primera"
        description={<span aria-live="polite">{step} · Sin gastar fichas ni cupos</span>}
        footer={(
          <div className="grid grid-cols-[2fr_3fr] gap-3">
            <button
              type="button"
              disabled={index === 0}
              className={`${playerButton.secondary} px-2! disabled:opacity-50`}
              onClick={() => save(lessons[index - 1].id)}
            >
              Anterior
            </button>
            <button
              type="button"
              className={`${playerButton.primary} px-2!`}
              onClick={() => {
                if (last) setOpen(false)
                save(last ? 'done' : lessons[index + 1].id)
              }}
            >
              {last ? 'Finalizar guía' : 'Siguiente'}
            </button>
          </div>
        )}
      >
        <h3 ref={heading} tabIndex={-1} className="mb-4 font-display text-2xl font-bold text-brand-gold-light">
          {lessons[index].title}
        </h3>
        {temporary && <p role="alert" className="mb-3 text-text-muted-warm">El avance se guarda solo mientras estés en Inicio.</p>}
        <Practice key={lessons[index].id} lesson={lessons[index]} />
      </PlayerSheet>
    </>
  )
}
