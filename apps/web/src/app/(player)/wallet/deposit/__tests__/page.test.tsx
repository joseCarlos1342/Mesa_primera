import { redirect } from 'next/navigation'
import DepositPage from '../page'
import WithdrawPage from '../../withdraw/page'

jest.mock('next/navigation', () => ({ redirect: jest.fn() }))

it('los enlaces antiguos de depósitos y retiros no montan formularios ni conservan importes', () => {
  DepositPage()
  expect(redirect).toHaveBeenCalledWith('/wallet/recharge')
  WithdrawPage()
  expect(redirect).toHaveBeenLastCalledWith('/wallet')
})
