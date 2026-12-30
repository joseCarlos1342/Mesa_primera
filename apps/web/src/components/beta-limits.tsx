import { Plus } from 'lucide-react'
import { BETA_HAND_LIMIT_CENTS } from '@/config/table-presets'
import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { formatChips } from '@/utils/format'

const welcome = formatChips(BETA_CREDIT_CENTS)
const handLimit = formatChips(BETA_HAND_LIMIT_CENTS)

const limits = [
  {
    label: `${welcome} fichas de bienvenida`,
    detail: 'Las recibes una vez al verificar tu cuenta y completar tu perfil durante la beta.',
  },
  {
    label: `Hasta ${handLimit} fichas por mano`,
    detail: 'El pique, la banda y las subidas cuentan para el mismo límite. Si ya jugaste 80.000, te quedan hasta 20.000. Los premios, devoluciones y reinicios del pique no renuevan el cupo.',
  },
  {
    label: 'Una sola recarga gratuita',
    detail: `Fuera de la mesa, confirma la recarga en tu billetera. Recibes automáticamente otras ${welcome} fichas, sin pagar ni enviar comprobantes.`,
  },
  {
    label: 'Una sola transferencia de hasta 50.000 fichas',
    detail: 'Envía múltiplos de 1.000 desde la billetera si ambos están fuera de mesa, o desde la misma sala de espera antes de la cuenta atrás. Debes conservar 50.000 fichas o el mínimo de la sala si es mayor. Recibir fichas no consume tu envío.',
  },
]

/** Resumen compartido por la portada, el registro, las reglas y las condiciones. */
export function BetaLimits({ collapsible = false }: { readonly collapsible?: boolean }) {
  return (
    <div className="space-y-5 text-base leading-relaxed text-text-body-warm">
      <p>
        En la Beta 1 gratuita juegas con fichas de prueba sin valor en dinero. No puedes comprarlas,
        retirarlas ni canjearlas por dinero o premios reales.
      </p>
      {collapsible ? (
        <div className="divide-y divide-border-brass/50 border-y border-border-brass/50">
          {limits.map(({ label, detail }) => (
            <details key={label} className="group">
              <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 rounded-button py-4 text-lg font-bold leading-snug text-text-premium hover:text-brand-gold-light focus-visible:outline-2 focus-visible:outline-brand-gold-light [&::-webkit-details-marker]:hidden">
                {label}
                <Plus aria-hidden="true" className="size-5 shrink-0 text-brand-gold group-open:rotate-45" />
              </summary>
              <p className="pb-4">{detail}</p>
            </details>
          ))}
        </div>
      ) : (
        <dl className="divide-y divide-border-brass/50 border-y border-border-brass/50">
          {limits.map(({ label, detail }) => (
            <div key={label} className="py-4">
              <dt className="text-lg font-bold leading-snug text-brand-gold-light">{label}</dt>
              <dd className="mt-1">{detail}</dd>
            </div>
          ))}
        </dl>
      )}
      <p>
        La beta está prevista para 30 días en total. La duración puede cambiar según los reportes y
        la experiencia de los jugadores. La recarga y el envío son únicos para toda la beta, aunque se amplíe.
      </p>
    </div>
  )
}
