// What the app shows about a session's CLI: agy's model list in New Session, a tag on
// agy sessions, the model and effort menu of a running agy session, and the list of what an agy session cannot
// do in LARP.
import { Check, ChevronDown } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useMemo, useState } from 'react'
import { type AgentKind, AGENT_NAMES, UNSUPPORTED } from '../../../../shared/agent-kind.mts'
import { currentAgyModel, groupAgyModels, slugFor } from '../../../../shared/agy-models.mts'
import type { AgentInfo } from '../../../../shared/protocol'
import { EFFORT, EffortWord } from './ComposerMenus'

const panel = 'ad-pop z-50 p-3.5 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95'

let cache: AgentInfo[] | null = null

/** The CLIs the daemon can run; agy only when it is installed. */
export function useAgents(open = true): AgentInfo[] {
  return useAgentList(open) ?? []
}

/** The same, null until the daemon has answered (an old or stopped daemon answers Claude Code alone). */
export function useAgentList(open = true): AgentInfo[] | null {
  const [list, setList] = useState<AgentInfo[] | null>(cache)
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.larp
      .agents()
      .then((a) => {
        cache = a
        if (alive) setList(a)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open])
  return list
}

/** agy's models from `agy models` (the slug carries the effort); null = agy's own default. */
export function AgyModelMenu({
  models,
  model,
  onModel,
  onClosed
}: {
  models: AgentInfo['models']
  model: string | null
  onModel: (id: string | null) => void
  /** Where focus goes when the menu closes, in place of the trigger. */
  onClosed?: () => void
}) {
  const [open, setOpen] = useState(false)
  const name = models.find((m) => m.id === model)?.name ?? `${AGENT_NAMES.agy} default`
  const pick = (id: string | null): void => {
    onModel(id)
    setOpen(false)
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface-2/60 px-2.5 text-[12px] font-medium whitespace-nowrap text-fg-2 transition-colors outline-none hover:bg-surface hover:text-fg data-[state=open]:bg-surface data-[state=open]:text-fg"
      >
        <span className="truncate">{name}</span>
        <ChevronDown size={12} className="ml-auto shrink-0 text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          onCloseAutoFocus={(e) => {
            if (!onClosed) return
            e.preventDefault()
            onClosed()
          }}
          className={[panel, 'max-h-[360px] w-[290px] overflow-y-auto p-1.5'].join(' ')}
        >
          {[{ id: null, name: `${AGENT_NAMES.agy} default` }, ...models].map((m) => (
            <button
              key={m.id ?? 'default'}
              onClick={() => pick(m.id)}
              className={[
                'flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-fg transition-colors hover:bg-surface-2',
                m.id === model ? 'bg-surface-2/70' : ''
              ].join(' ')}
            >
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
              {m.id === model && <Check size={14} className="text-fg-2" />}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Codex publishes the supported effort levels for each model through its model catalog. */
export function CodexModelMenu({ models, model, effort, onPick, quiet, onClosed }: {
  models: AgentInfo['models']
  model: string | null
  effort: string | null
  onPick(model: string | null, effort: string | null): void
  quiet?: boolean
  onClosed?: () => void
}) {
  // The provider catalog's recommendation can differ from the profile's config.toml.
  const selected = models.find((m) => m.id === model)
  const level = selected?.efforts?.includes(effort ?? '') ? effort : selected?.defaultEffort
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label="Codex model and reasoning effort"
        disabled={!models.length}
        className={[
          'flex min-w-0 items-center gap-1.5 rounded-lg text-[12px] font-medium text-fg-2 outline-none hover:bg-surface',
          quiet ? 'h-6 px-1.5' : 'h-8 w-full border border-line bg-surface-2/60 px-2.5'
        ].join(' ')}
      >
        <span className="truncate">{selected?.name ?? model ?? 'Codex default'}</span>
        {level && <EffortWord level={level} />}
        {!!models.length && <ChevronDown size={12} className="ml-auto shrink-0 text-fg-3" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          onCloseAutoFocus={(event) => {
            if (!onClosed) return
            event.preventDefault()
            onClosed()
          }}
          className={[panel, 'flex w-64 flex-col gap-3 text-[12px]'].join(' ')}
        >
          <label className="grid gap-1">
            Model
            <select
              className="rounded-md border border-line bg-surface px-2 py-1.5"
              value={model ?? ''}
              onChange={(event) => {
                const next = models.find((m) => m.id === event.target.value)
                onPick(next?.id ?? null, next?.defaultEffort ?? null)
              }}
            >
              <option value="">Codex default</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          {!!selected?.efforts?.length && (
            <label className="grid gap-1">
              Reasoning effort
              <select
                className="rounded-md border border-line bg-surface px-2 py-1.5"
                value={level ?? ''}
                onChange={(event) => onPick(selected.id, event.target.value)}
              >
                {selected.efforts.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** A small tag on rows and tabs of sessions that do not run Claude Code. */
export function AgentTag({ agent }: { agent: AgentKind }) {
  if (agent === 'claude') return null
  return (
    <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-px text-[10px] font-medium text-fg-3 shadow-[inset_0_0_0_1px_var(--border)]">
      {AGENT_NAMES[agent]}
    </span>
  )
}

// The agents' own logos, as monochrome paths (Claude from simple-icons, Antigravity and OpenAI from Lobe Icons).
const LOGO: Record<AgentKind, string> = {
  claude: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z',
  agy: 'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z',
  codex: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z'
}

/** The sidebar's agent mark: the agent's logo, muted, so the status dot stays the loud part. */
export function AgentMark({ agent }: { agent: AgentKind }) {
  return (
      <svg role="img" aria-label={AGENT_NAMES[agent]} viewBox="0 0 24 24" width="11" height="11" fill="currentColor" className="shrink-0 text-fg-3">
        <path d={LOGO[agent]} fillRule={agent === 'codex' ? 'evenodd' : undefined} />
      </svg>
  )
}

/**
 * The model and effort of a running agy session, switched with agy's own /model and /effort. `name` is the
 * status line's model ("Gemini 4 Neon (High)"); what LARP cannot do for agy sits at the bottom.
 */
export function AgyModelSwitch({
  models,
  name,
  effort,
  onModel,
  onEffort,
  quiet
}: {
  models: AgentInfo['models']
  name: string | null
  effort: string | null
  onModel: (slug: string) => void
  onEffort: (level: string) => void
  /** As a quiet word in the line under the chat box. */
  quiet?: boolean
}) {
  const [open, setOpen] = useState(false)
  const grouped = useMemo(() => groupAgyModels(models), [models])
  // What was just picked shows at once; agy's status line confirms it a moment later.
  const [picked, setPicked] = useState<{ model: string; effort: string | null } | null>(null)
  useEffect(() => setPicked(null), [name, effort])
  const now = currentAgyModel(grouped, name)
  const model = grouped.find((m) => m.name === picked?.model) ?? now?.model ?? null
  const cur = picked ? picked.effort : (now?.effort ?? effort)
  const label = model?.name ?? name ?? AGENT_NAMES.agy
  const note = EFFORT.find((e) => e.v === cur)?.note
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label="Model and effort"
        className={
          quiet
            ? 'flex h-6 min-w-0 shrink items-center gap-1.5 rounded-md px-1.5 text-[11.5px] whitespace-nowrap text-fg-3 transition-colors outline-none hover:bg-surface-2 hover:text-fg-2 data-[state=open]:bg-surface-2 data-[state=open]:text-fg-2'
            : 'flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium whitespace-nowrap text-fg-2 transition-colors outline-none hover:bg-surface hover:text-fg data-[state=open]:bg-surface data-[state=open]:text-fg'
        }
      >
        {label}
        {cur && (
          <>
            <span className="text-fg-3">·</span>
            <EffortWord level={cur} />
          </>
        )}
        <ChevronDown size={12} className="text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align={quiet ? 'start' : 'end'} sideOffset={8} className={[panel, 'max-h-[min(560px,80vh)] w-[310px] overflow-y-auto p-1.5'].join(' ')}>
          <div className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium text-fg-3">Model</div>
          {grouped.map((m) => {
            const on = m === model
            return (
              <button
                key={m.name}
                onClick={() => {
                  const slug = slugFor(m, cur)
                  setPicked({ model: m.name, effort: m.efforts[m.slugs.indexOf(slug)] ?? null })
                  onModel(slug)
                  setOpen(false)
                }}
                className={[
                  'flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-fg transition-colors hover:bg-surface-2',
                  on ? 'bg-surface-2/70' : ''
                ].join(' ')}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{m.name}</span>
                {on && <Check size={14} className="text-fg-2" />}
              </button>
            )
          })}
          {!grouped.length && <div className="px-2.5 py-1.5 text-[12px] text-fg-3">Antigravity lists no models.</div>}
          {model && model.efforts.length > 0 && (
            <div className="mx-1 mt-1.5 border-t border-line px-1.5 pt-3 pb-1.5">
              <div className="mb-2 flex items-baseline justify-between">
                <span className="text-[11px] font-medium text-fg-3">Effort</span>
                <span className="text-[11px] text-fg-3">{note}</span>
              </div>
              <div className="flex rounded-lg bg-surface-2 p-0.5">
                {model.efforts.map((e) => (
                  <button
                    key={e}
                    onClick={() => {
                      setPicked({ model: model.name, effort: e })
                      onEffort(e)
                    }}
                    className={[
                      'h-7 flex-1 rounded-md px-1.5 text-[12px] font-medium transition-colors',
                      e === cur ? 'bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.12)]' : 'text-fg-3 hover:text-fg-2'
                    ].join(' ')}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="mx-1 mt-1.5 border-t border-line px-1.5 pt-3 pb-1.5">
            <Unsupported agent="agy" />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function Unsupported({ agent }: { agent: AgentKind }) {
  const items = UNSUPPORTED[agent]
  if (!items.length) return null
  return (
    <div className="text-[12px] text-fg-2">
      <div className="mb-1.5 font-medium text-fg">Not available for {AGENT_NAMES[agent]} sessions</div>
      <ul className="space-y-1">
        {items.map((t) => (
          <li key={t} className="flex gap-1.5">
            <span className="text-fg-3">–</span>
            {t}
          </li>
        ))}
      </ul>
    </div>
  )
}
