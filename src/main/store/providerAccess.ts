import type { AccountWallet } from '../../shared/ipc'

let accessUntil = 0

export function setProviderAccess(wallet: AccountWallet | null) {
  const end = wallet?.current_period_end
  const status = wallet?.subscription_status
  accessUntil = wallet?.lifetime_access === true ? Infinity
    : !wallet || !wallet.plan_id.trim() || wallet.plan_id === 'free' ? 0
    : status === 'active' && end === null ? Infinity
    : end && (status === 'active' || status === 'cancelled') ? Date.parse(end) : 0
  return accessUntil
}

export function canManageProviders() {
  return accessUntil > Date.now()
}
