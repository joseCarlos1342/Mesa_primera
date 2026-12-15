import { redirect } from 'next/navigation'

// Los enlaces guardados no pueden fijar un importe ni confirmar una recarga.
export default function DepositPage() {
  redirect('/wallet/recharge')
}
