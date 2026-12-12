// Settings → Agents → Model choice (shared/model-choice.mts): which agent, model and effort each tier of "Auto"
// starts with, whether helpers get Auto, the escalation card, and what worked so far per task label on this machine.
import { useEffect, useState } from 'react'
import type { AgentInfo, DaemonConfig } from '../../../../shared/protocol'
import { type LabelStat, type ModelStats, type Tier, type TierChoice, MODEL_CHOICE_DEFAULTS, TIER_NAMES, TIER_TEXT, TIERS } from '../../../../shared/model-choice.mts'
import type { AskConfig } from '../../../../shared/clarify.mts'
import { usd } from '../../../../shared/costs.mts'
import { ModelMenu, Seg } from '@/components/ComposerMenus'
import type { AgentKind } from '../../../../shared/agent-kind.mts'
import { AgyModelMenu, CodexModelMenu } from '@/components/AgentBits'
import { Group, Item, Switch } from './ui'

type Change = (c: Partial<DaemonConfig> | { modelChoice: unknown }) => void

export function ModelChoiceSettings({ cfg, change, agy, codex }: {
  cfg: DaemonConfig | null; change: Change; agy?: AgentInfo; codex?: AgentInfo
}) {
  const mc = cfg?.modelChoice ?? MODEL_CHOICE_DEFAULTS
  const agents: { v: AgentKind; label: string }[] = [{ v: 'claude', label: 'Claude' }]
  if (agy?.installed || TIERS.some((tier) => mc.tiers[tier].agent === 'agy')) agents.push({ v: 'agy', label: 'Antigravity' })
  if (codex?.installed || TIERS.some((tier) => mc.tiers[tier].agent === 'codex')) agents.push({ v: 'codex', label: 'Codex' })
  const set = (tier: Tier, c: TierChoice): void => change({ modelChoice: { tiers: { [tier]: c } } })
  return (
    <>
      <Group
        title="Model choice"
        text="“Auto” in New session, and helpers started without a model: a small model reads the task and a few facts about the folder (file names only) and picks a tier. Each pick costs a fraction of a cent on the session's account. Any failure starts on Standard."
      >
        {TIERS.map((t) => {
          const c = mc.tiers[t]
          return (
            <Item key={t} label={TIER_NAMES[t]} text={TIER_TEXT[t]}>
              <div data-tier={t} className="flex items-center gap-1.5">
                {agents.length > 1 && (
                  <div className="min-w-[155px]">
                    <Seg
                      options={agents}
                      value={c.agent}
                      onChange={(agent) => set(t, agent === 'claude' ? MODEL_CHOICE_DEFAULTS.tiers[t] : { agent, model: null, effort: null })}
                    />
                  </div>
                )}
                <div className="w-[170px]">
                  {c.agent === 'agy' ? (
                    <AgyModelMenu models={agy?.models ?? []} model={c.model} onModel={(model) => set(t, { agent: 'agy', model, effort: null })} />
                  ) : c.agent === 'codex' ? (
                    <CodexModelMenu models={codex?.models ?? []} model={c.model} effort={c.effort} onPick={(model, effort) => set(t, { agent: 'codex', model, effort })} />
                  ) : (
                    <ModelMenu model={c.model} effort={c.effort} onModel={(model) => set(t, { ...c, agent: 'claude', model })} onEffort={(effort) => set(t, { ...c, agent: 'claude', effort })} bordered />
                  )}
                </div>
              </div>
            </Item>
          )
        })}
        <Item label="Helpers" text="A helper a session starts without naming a model gets Auto too. Off: the account's default, as before.">
          <Switch label="Auto for helpers" on={mc.helpers} disabled={!cfg} onChange={(helpers) => change({ modelChoice: { helpers } })} />
        </Item>
        <Item
          label="Stronger model when stuck"
          text="A session that started on Light or Standard and gets stuck, repeats the same failure twice or is asked for a stronger model gets a card to switch to the next tier, once. The manager's Auto level can do it itself."
        >
          <Switch label="Stronger model when stuck" on={mc.escalate} disabled={!cfg} onChange={(escalate) => change({ modelChoice: { escalate } })} />
        </Item>
      </Group>
      <AskSettings cfg={cfg} change={change} />
      <ModelHistory />
    </>
  )
}

/** Clarify before start (shared/clarify.mts): where the same call's questions stop a start until they are answered. */
function AskSettings({ cfg, change }: { cfg: DaemonConfig | null; change: Change }) {
  const ask = (cfg?.modelChoice ?? MODEL_CHOICE_DEFAULTS).ask
  const set = (k: keyof AskConfig, on: boolean): void => change({ modelChoice: { ask: { [k]: on } } })
  return (
    <Group
      title="Ask before starting when the task is unclear"
      text="The call that picks the tier also names what a brief leaves open (scope, target, what counts as done), up to four questions. A clear brief gets none and starts at once. The answers go into the brief as a short Clarified block."
    >
      <Item label="New session" text="One card with the questions before the session starts; Start anyway keeps the brief as it is. Each start has its own Clarify first switch.">
        <Switch label="Ask in New session" on={ask.newSession} disabled={!cfg} onChange={(on) => set('newSession', on)} />
      </Item>
      <Item label="Helpers" text="The questions go back to the lead as start_helper's result; it answers them or asks you. A lead can ask for this on a single start too.">
        <Switch label="Ask for helpers" on={ask.helpers} disabled={!cfg} onChange={(on) => set('helpers', on)} />
      </Item>
      <Item label="Board starts" text="A ticket the manager would start from the board stays put instead, with one line in its log and a card that opens New session with the questions.">
        <Switch label="Ask for board starts" on={ask.board} disabled={!cfg} onChange={(on) => set('board', on)} />
      </Item>
    </Group>
  )
}

const pct = (n: number): string => `${Math.round(n * 100)} %`

/** "label → tier that worked, success rate, avg cost", from sessions started with Auto and archived since. */
function ModelHistory() {
  const [stats, setStats] = useState<ModelStats | null>(null)
  useEffect(() => {
    void window.larp.modelStats().then(setStats, () => setStats({ labels: [], recent: [], records: 0 }))
  }, [])
  return (
    <Group title="What worked" text="Sessions started with Auto, once archived: the tier that finished the work per kind of task. The picks use it. Kept on this machine only.">
      {!stats ? (
        <div className="h-[46px]" />
      ) : !stats.labels.length ? (
        <div data-model-history="empty" className="px-3.5 py-3 text-[12px] text-fg-3">
          Nothing yet. Archive a session started with Auto and it shows here.
        </div>
      ) : (
        <table data-model-history className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-[11px] text-fg-3">
              <th className="px-3.5 pt-2.5 pb-1.5 font-medium">Task</th>
              <th className="px-2 pt-2.5 pb-1.5 font-medium">Worked on</th>
              <th className="px-2 pt-2.5 pb-1.5 text-right font-medium">Finished first time</th>
              <th className="px-2 pt-2.5 pb-1.5 text-right font-medium">Avg cost</th>
              <th className="px-3.5 pt-2.5 pb-1.5 text-right font-medium">Sessions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {stats.labels.map((l) => (
              <Row key={l.label} l={l} />
            ))}
          </tbody>
        </table>
      )}
    </Group>
  )
}

function Row({ l }: { l: LabelStat }) {
  return (
    <tr data-label={l.label} className="text-fg-2">
      <td className="px-3.5 py-2 font-mono text-[11.5px] text-fg">{l.label}</td>
      <td className="px-2 py-2">{l.worked ? TIER_NAMES[l.worked] : <span className="text-fg-3">none yet</span>}</td>
      <td className="px-2 py-2 text-right tabular-nums">{pct(l.rate)}</td>
      <td className="px-2 py-2 text-right tabular-nums">{l.avgUsd == null ? <span className="text-fg-3">n/a</span> : usd(l.avgUsd)}</td>
      <td className="px-3.5 py-2 text-right tabular-nums">{l.runs}</td>
    </tr>
  )
}
