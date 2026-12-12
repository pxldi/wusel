import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { AgentMark } from '@/components/AgentBits'
import { codexShellCommand, codexShellPlatform } from '@/lib/codex-shell.mts'
import { DEFAULT_CODEX_PROFILE, type CodexProfile } from '../../../../shared/codex-profiles.mts'
import type { CodexAccountStatus } from '../../../../shared/setup'
import { Btn, Command, errText, ErrorText, Row } from '../setup/parts'

const input = 'h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-2.5 text-[12px] text-fg outline-none focus-visible:border-[var(--ring)]'
const shell = codexShellPlatform(navigator.platform)

function ProfileLogin({ profile }: { profile: CodexProfile }) {
  const [status, setStatus] = useState<CodexAccountStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = status?.loggedIn === true ? 'Signed in' : status?.loggedIn === false ? 'Sign-in needed' : status?.found === false ? 'Codex unavailable' : status ? 'Status unavailable' : null

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <AgentMark agent="codex" />
        <span className="text-[13px] font-medium text-fg">{profile.name}</span>
        {!profile.home && <span className="text-[11.5px] text-fg-3">Default login</span>}
        <span className="ml-auto text-[11.5px] text-fg-3" role="status">{label}</span>
        <Btn kind="ghost" disabled={checking} onClick={async () => {
          setChecking(true)
          setError(null)
          try {
            setStatus(await window.larp.codexAccount(profile.id, true))
          } catch (e) {
            setError(errText(e))
          } finally {
            setChecking(false)
          }
        }}>{checking ? 'Checking…' : 'Check sign-in'}</Btn>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      <Command text={codexShellCommand(profile, shell)} />
    </div>
  )
}

export function CodexProfiles() {
  const [saved, setSaved] = useState<CodexProfile[] | null>(null)
  const [rows, setRows] = useState<CodexProfile[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirty = saved != null && JSON.stringify(saved) !== JSON.stringify(rows)
  useEffect(() => {
    let alive = true
    void window.larp.config().then((c) => {
      if (!alive) return
      const named = (c.codexProfiles ?? []).filter((p) => p.home != null)
      setSaved(named)
      setRows(named)
    }).catch((e) => { if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [])

  const change = (id: string, patch: Partial<CodexProfile>): void =>
    setRows((current) => current.map((p) => p.id === id ? { ...p, ...patch } : p))

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const c = await window.larp.setConfig({ codexProfiles: rows })
      const named = (c.codexProfiles ?? []).filter((p) => p.home != null)
      setSaved(named)
      setRows(named)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mt-7 space-y-2" aria-label="Codex profiles">
      <h3 className="text-[12px] font-medium text-fg-3">Codex profiles</h3>
      <p className="text-[12px] text-fg-3">Choose a profile in New session. Each named profile has its own Codex login, settings, and conversation history.</p>
      <Row><ProfileLogin profile={DEFAULT_CODEX_PROFILE} /></Row>
      {rows.map((p) => {
        const original = saved?.find((profile) => profile.id === p.id)
        return (
          <Row key={p.id} className="space-y-2">
            {original && <ProfileLogin profile={original} />}
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-32 flex-1 flex-col gap-1 text-[11.5px] text-fg-2">
                Profile name
                <input className={input} value={p.name} onChange={(e) => change(p.id, { name: e.target.value })} disabled={busy} placeholder="Work" />
              </label>
              <label className="flex min-w-44 flex-[2] flex-col gap-1 text-[11.5px] text-fg-2">
                Codex directory
                <input className={input} value={p.home ?? ''} onChange={(e) => change(p.id, { home: e.target.value })} disabled={busy} readOnly={!!original} placeholder="~/.codex-work" />
              </label>
              <Btn kind="ghost" disabled={busy} onClick={() => setRows((current) => current.filter((entry) => entry.id !== p.id))}>Remove</Btn>
            </div>
          </Row>
        )
      })}
      {error && <ErrorText>{error}</ErrorText>}
      {saved && <div className="flex items-center gap-2">
        <Btn disabled={busy} onClick={() => setRows((current) => [...current, { id: `profile-${crypto.randomUUID()}`, name: '', home: '' }])}>
          <Plus size={14} /> Add profile
        </Btn>
        {dirty && <Btn kind="ghost" className="ml-auto" disabled={busy} onClick={() => { setRows(saved); setError(null) }}>Undo</Btn>}
        <Btn kind="primary" className={dirty ? undefined : 'ml-auto'} disabled={!dirty || busy} onClick={() => void save()}>Save profiles</Btn>
      </div>}
    </section>
  )
}
