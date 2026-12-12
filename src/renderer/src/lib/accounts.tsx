// The accounts sessions run on, for the picker and the small name tag on a session's row and tab. The tag
// shows only when there is more than one account.
import { useEffect, useState } from 'react'
import type { Account } from '../../../../shared/accounts.mts'
import type { Session } from '../../../../shared/protocol'

let cache: Account[] = []
const subs = new Set<(a: Account[]) => void>()
let loading: Promise<void> | null = null

function load(): Promise<void> {
  loading ??= window.larp
    .accounts()
    .then((c) => {
      cache = c.accounts
      for (const f of subs) f(cache)
    })
    .catch(() => {})
    .finally(() => (loading = null))
  return loading
}

/** Read the accounts again now (the settings saved new names). */
export const reloadAccounts = (): Promise<void> => load()

/** The configured accounts; read again when the window comes back into focus (config.json may have changed). */
export function useAccounts(): Account[] {
  const [list, setList] = useState(cache)
  useEffect(() => {
    subs.add(setList)
    if (!cache.length) void load()
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      subs.delete(setList)
      window.removeEventListener('focus', onFocus)
    }
  }, [])
  return list
}

/** The account's name for a session, or null when there is only one account to run on. */
export function accountName(s: Pick<Session, 'account' | 'codexProfile'> | undefined, accounts: Account[]): string | null {
  if (s?.codexProfile) return s.codexProfile.name
  if (!s?.account || accounts.length < 2) return null
  return accounts.find((a) => a.id === s.account)?.name ?? s.account
}

export function AccountTag({ name }: { name: string | null }) {
  if (!name) return null
  return (
      <span data-zen-hide className="shrink-0 rounded-md bg-surface-2 px-1.5 py-px text-[10px] font-medium text-fg-3 shadow-[inset_0_0_0_1px_var(--border)]">
        {name}
      </span>
  )
}
