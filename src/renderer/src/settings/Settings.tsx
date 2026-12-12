// The settings: a dialog with the sections on the left and the chosen one on the right. The look-and-feel
// sections are in look.tsx; the setup ones reuse the setup steps' bodies, without the blobs and the step
// buttons. Everything saves as soon as it changes (accounts have a Save, as names are typed). A dialog keeps the sessions in view and closes with Escape, as the
// palette and New session do.
import { AppWindow, Bell, Bot, ClipboardCheck, Compass, FolderGit2, Info, KanbanSquare, Keyboard, MessageSquareText, PanelLeft, Plug, SlidersHorizontal, SquareKanban, Users, Workflow, X } from 'lucide-react'
import { type ComponentType, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AppInfo } from '../../../../shared/app'
import type { DaemonConfig } from '../../../../shared/protocol'
import { type Account, startDefaults } from '../../../../shared/accounts.mts'
import type { Approval, HelperMode, SharedGates } from '../../../../shared/helpers.mts'
import type { TrackerInfo, TrackerList } from '../../../../shared/board'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { COMPACT, ModelMenu, Seg } from '@/components/ComposerMenus'
import { AgyModelMenu, CodexModelMenu, useAgentList } from '@/components/AgentBits'
import { reloadAccounts } from '@/lib/accounts'
import { cn } from '@/lib/utils'
import { Reveal } from '@/components/Reveal'
import { AddBoards } from '../setup/boards'
import { Badge, BadgeBone, Bone, Btn, Command, errText, ErrorText, Head, Row, RowBone } from '../setup/parts'
import { remember, remembered } from '../setup/memo'
import { AccountsList, AgentsBody, ProjectsBody, RESTART_DAEMON, SessionsBody, preloadAgents, useAccountsEditor, useAgentChecks, useFadeIn } from '../setup/step-bodies'
import { openSetup } from '../setup/store'
import { closeSettings, openSettings, type SectionId, useSettingsOpen } from './store'
import { Board, General, Notifications, Sessions, type SettingsProps, Sidebar } from './look'
import { Group, Item, PrefSeg, Switch } from './ui'
import { SessionToolSettings } from './session-tools'
import { ManagerSettings } from './manager'
import { ReviewSettings } from './review'
import { ModelChoiceSettings } from './model-choice'
import { Shortcuts } from './keys'
import { ForgeSettings } from './forge'
import { WebApps } from './webapps'
import { ProjectList } from './projects'
import { CodexProfiles } from './codex-profiles'
import { BrandIcon, Wordmark } from '@/components/Brand'
import { TAGLINE } from '../../../../shared/brand.mts'

export type { SettingsProps }

type Section = { id: SectionId; label: string; Icon: ComponentType<{ size?: number }>; title: string; text: string }

const LOOK: Section[] = [
  { id: 'general', label: 'General', Icon: SlidersHorizontal, title: 'General', text: 'How LARP looks.' },
  { id: 'sidebar', label: 'Sidebar', Icon: PanelLeft, title: 'Sidebar', text: 'The entries and the list of sessions on the left.' },
  { id: 'chat', label: 'Sessions', Icon: MessageSquareText, title: 'Sessions', text: 'How a session shows: its chat, the composer and the terminal.' },
  { id: 'board', label: 'Board', Icon: SquareKanban, title: 'Board', text: 'What the cards and columns show, and how a ticket opens.' },
  { id: 'notifications', label: 'Notifications', Icon: Bell, title: 'Notifications', text: 'What LARP tells the desktop while you are in another window.' },
  { id: 'webapps', label: 'Web apps', Icon: AppWindow, title: 'Web apps', text: 'Web pages pinned as tabs of their own, like Outlook and Teams, with their own login.' },
  { id: 'keys', label: 'Keyboard shortcuts', Icon: Keyboard, title: 'Keyboard shortcuts', text: 'Every key LARP answers to.' }
]
const SETUP: Section[] = [
  {
    id: 'agents',
    label: 'Agents',
    Icon: Bot,
    title: 'Agents',
    text: 'The programs sessions run and whether they are signed in, what new sessions start with, and how the helpers a session starts run.'
  },
  {
    id: 'manager',
    label: 'Manager',
    Icon: Compass,
    title: 'Manager',
    text: 'An optional session that watches the others and suggests what to do next. Off by default.'
  },
  {
    id: 'review',
    label: 'Review',
    Icon: ClipboardCheck,
    title: 'Review',
    text: 'Finished work waits in To review on the Daily tab until you accept it, send it back or discard it. Works with the manager off.'
  },
  {
    id: 'accounts',
    label: 'Accounts',
    Icon: Users,
    title: 'Accounts',
    text: 'Manage the logins available to Claude Code and Codex sessions.'
  },
  {
    id: 'projects',
    label: 'Projects',
    Icon: FolderGit2,
    title: 'Projects',
    text: 'Projects group the sidebar by folder: a session belongs to the project with the longest folder that holds it. New sessions offer the git repos found in the folders further down.'
  },
  { id: 'boards', label: 'Boards', Icon: KanbanSquare, title: 'Boards', text: 'The QUEST and Jira boards LARP shows next to the sessions.' },
  {
    id: 'sessions',
    label: 'Session tools',
    Icon: Plug,
    title: 'QUEST in every session',
    text: "Sessions get QUEST's tools (cards, comments, moves) through LARP, signed in as you. This is a login of its own, named “LARP sessions” in QUEST's Connected apps."
  },
  {
    id: 'forge',
    label: 'Forge',
    Icon: Workflow,
    title: 'Forge',
    text: 'Pull and merge requests and their pipelines from GitHub and GitLab, in the Forge tab of a session’s side panel.'
  }
]
const ABOUT: Section = { id: 'about', label: 'About', Icon: Info, title: 'About LARP', text: 'This app, the daemon that runs the sessions, and where their files are.' }
const SECTIONS = [...LOOK, ...SETUP, ABOUT]

/**
 * How far each section was scrolled, for the next time it shows: a section mounts fresh on every pick and every
 * open of the dialog. A section whose rows load later is tried again once they are in, until the user scrolls.
 */
const scrolled = new Map<SectionId, number>()

function useSectionScroll(section: SectionId, open: boolean) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = el.current
    const want = scrolled.get(section) ?? 0
    if (!open || !box || !want) return
    box.scrollTop = want
    if (box.scrollTop >= want - 1) return
    const ro = new ResizeObserver(() => {
      box.scrollTop = want
      if (box.scrollTop >= want - 1) ro.disconnect()
    })
    ro.observe(box.firstElementChild ?? box)
    const stop = () => ro.disconnect()
    box.addEventListener('wheel', stop, { once: true, passive: true })
    box.addEventListener('pointerdown', stop, { once: true })
    const t = setTimeout(stop, 3000)
    return () => {
      ro.disconnect()
      clearTimeout(t)
    }
  }, [section, open])
  return { ref: el, onScroll: () => el.current && scrolled.set(section, el.current.scrollTop) }
}

export function Settings(p: SettingsProps) {
  const open = useSettingsOpen()
  // The last section stays while the dialog fades out.
  const [section, setSection] = useState<SectionId>('general')
  // A section picked in the nav fades in; the first one comes with the dialog's own fade.
  const [moved, setMoved] = useState(false)
  const pick = (id: SectionId): void => {
    setMoved(true)
    setSection(id)
  }
  useEffect(() => {
    if (open) setSection(open)
    if (open) setMoved(false)
    if (open) preloadAgents()
  }, [open])
  const s = SECTIONS.find((x) => x.id === section)!
  const scroll = useSectionScroll(section, !!open)
  return (
    <Dialog open={!!open} onOpenChange={(o) => !o && closeSettings()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        data-settings
        className="h-[min(640px,calc(100vh-4rem))] w-[880px] max-w-[calc(100vw-2rem)] grid-cols-[196px_minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl border-line-strong bg-surface p-0 shadow-[var(--shadow-lift)] sm:max-w-[880px]"
      >
        <nav className="flex min-h-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-surface-2/50 p-2">
          <DialogTitle className="px-2.5 pt-2.5 pb-3 text-[13px] font-semibold tracking-[-0.01em] text-fg">Settings</DialogTitle>
          {LOOK.map((x) => (
            <NavItem key={x.id} s={x} on={x.id === section} pick={pick} />
          ))}
          <div className="mt-3 mb-1 px-2.5 text-[11px] font-medium text-fg-3">Setup</div>
          {SETUP.map((x) => (
            <NavItem key={x.id} s={x} on={x.id === section} pick={pick} />
          ))}
          <div className="mt-auto">
            <NavItem s={ABOUT} on={section === 'about'} pick={pick} />
          </div>
        </nav>
        <div className="relative flex min-h-0 flex-col">
            <button
              onClick={closeSettings}
              aria-label="Close"
              className="absolute top-3.5 right-3.5 z-10 grid size-7 place-items-center rounded-md text-fg-3 transition-colors outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <X size={15} />
            </button>
          {/* A key per section: each starts fresh (its own polls and drafts) when it shows. */}
          <div key={section} ref={scroll.ref} onScroll={scroll.onScroll} data-settings-body className={cn('min-h-0 flex-1 overflow-y-auto px-7 pt-6 pb-7', moved && 'fade-in')}>
            <div className="pr-8">
              <Head title={s.title}>{s.text}</Head>
            </div>
            {section === 'general' && <General {...p} />}
            {section === 'sidebar' && <Sidebar {...p} />}
            {section === 'chat' && <Sessions />}
            {section === 'board' && <Board />}
            {section === 'notifications' && <Notifications />}
            {section === 'webapps' && <WebApps />}
            {section === 'keys' && <Shortcuts />}
            {section === 'agents' && <Agents />}
            {section === 'manager' && <ManagerSettings />}
            {section === 'review' && <ReviewSettings />}
            {section === 'accounts' && <Accounts />}
            {section === 'projects' && (
              <>
                <h3 className="mb-1.5 text-[11.5px] font-medium text-fg-3">In the sidebar</h3>
                <ProjectList />
                <Group title="Topic groups">
                  <PrefSeg
                    k="groups.doneKeep"
                    label="Keep done sessions"
                    text="An archived session in a topic group stays there, muted with a check mark, until then. After that it is in Archived."
                    width={280}
                    options={[
                      { v: 'off', label: 'No' },
                      { v: 'day', label: 'Today' },
                      { v: 'nextday', label: 'Till tomorrow' },
                      { v: 'week', label: 'A week' }
                    ]}
                  />
                </Group>
                <h3 className="mt-6 mb-1.5 text-[11.5px] font-medium text-fg-3">Where new sessions look for repos</h3>
                <ProjectsBody all />
              </>
            )}
            {section === 'boards' && <Boards />}
            {section === 'sessions' && <SessionsBody />}
            {section === 'forge' && <ForgeSettings />}
            {section === 'about' && <About />}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function NavItem({ s, on, pick }: { s: Section; on: boolean; pick: (id: SectionId) => void }) {
  return (
    <button
      onClick={() => pick(s.id)}
      data-section={s.id}
      aria-current={on ? 'page' : undefined}
      className={cn(
        'flex h-8 w-full shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[12.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
        on ? 'bg-surface text-fg shadow-[var(--shadow-card)]' : 'text-fg-2 hover:bg-hover hover:text-fg'
      )}
    >
      <span className={on ? 'text-brand' : 'text-fg-3'}>
        <s.Icon size={14} />
      </span>
      {s.label}
    </button>
  )
}

// ---- Agents

/** A model menu's stand-in while the config or agy's models load: as tall and about as wide as the menu. */
const MenuBone = () => <span aria-hidden className="skel block h-9 w-[150px] rounded-lg" />

function LocalVoiceSettings() {
  const [setup, setSetup] = useState<Awaited<ReturnType<typeof window.larp.localVoiceSetup>> | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.larp.localVoiceSetup().then(setSetup, (e) => setError(errText(e)))
  }, [])
  const change = async (action: 'choose' | 'remove'): Promise<void> => {
    setPending(true)
    setError(null)
    try {
      setSetup(await window.larp.localVoiceSetup(action))
      window.dispatchEvent(new Event('voice-settings-changed'))
    } catch (e) {
      setError(errText(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <Item label="Codex dictation" text={<>
      {setup?.model
        ? <span className="block truncate" title={setup.model}>{setup.model.split(/[\\/]/).at(-1)}</span>
        : 'Requires ffmpeg, whisper-cli and a local Whisper model.'}
      {setup?.model && setup.reason && <span className="block">{setup.reason}</span>}
      {error && <ErrorText>{error}</ErrorText>}
    </>}>
      <div className="flex items-center gap-1">
        {setup?.model && <Btn kind="ghost" disabled={pending} onClick={() => void change('remove')}>Remove</Btn>}
        <Btn disabled={pending || !setup} onClick={() => void change('choose')}>{setup?.model ? 'Change model' : 'Choose model'}</Btn>
      </div>
    </Item>
  )
}

function Agents() {
  const [cfg, setCfgState] = useState<DaemonConfig | null>(() => remembered<DaemonConfig>('config'))
  const [error, setError] = useState<string | null>(null)
  const checks = useAgentChecks()
  const daemonAgents = useAgentList()
  const agy = daemonAgents?.find((a) => a.kind === 'agy')
  const codex = daemonAgents?.find((a) => a.kind === 'codex')
  // The setup check finds agy in a moment; the daemon's list waits for `agy models`, which takes seconds. Once
  // the daemon has answered, its list decides: one that cannot run agy gets no menu for it.
  const agyFound = daemonAgents ? !!agy?.installed : !!checks[0]?.find((a) => a.kind === 'agy')?.found
  const setCfg = (c: DaemonConfig): void => setCfgState(remember('config', c))
  useEffect(() => {
    void window.larp.config().then(setCfg, (e) => setError(errText(e)))
  }, [])
  const change = (c: Partial<DaemonConfig> | { accounts: AccountPatch[] } | { modelChoice: unknown }): void => {
    setError(null)
    void window.larp.setConfig(c as Partial<DaemonConfig>).then((next) => {
      setCfg(next)
      if ('voice' in c) window.dispatchEvent(new Event('voice-settings-changed'))
    }, (e) => setError(errText(e)))
  }
  /** An account's own model and effort, or none (it follows the default again). */
  const own = (id: string, v: { model: string; effort: string } | null): void => {
    if (cfg) change({ accounts: cfg.accounts.map((a) => (a.id === id ? { ...a, model: v?.model ?? null, effort: v?.effort ?? null } : a)) })
  }
  const several = (cfg?.accounts.length ?? 0) > 1
  return (
    <>
      <AgentsBody checks={checks} />
      <Group title="New Claude Code sessions" className="mt-4">
        <Item
          label="Model and effort"
          text={several ? 'For accounts without their own (below). New session can pick others for one session.' : 'What a session starts with; New session can pick others for one session.'}
        >
          {cfg ? (
            <ModelMenu model={cfg.model} effort={cfg.effort} onModel={(model) => change({ model })} onEffort={(effort) => change({ effort })} bordered />
          ) : (
            <MenuBone />
          )}
        </Item>
        {cfg &&
          several &&
          cfg.accounts.map((a) => {
            const mine = !!(a.model || a.effort)
            const d = startDefaults(cfg, a.id)
            return (
              <Item key={a.id} label={a.name} text={mine ? <>Its own. <ResetLink onClick={() => own(a.id, null)} /></> : 'Same as above.'}>
                <div className={cn('transition-opacity', !mine && 'opacity-60 hover:opacity-100')}>
                  <ModelMenu
                    model={d.model}
                    effort={d.effort}
                    onModel={(model) => own(a.id, { ...d, model })}
                    onEffort={(effort) => own(a.id, { ...d, effort })}
                    bordered
                  />
                </div>
              </Item>
            )
          })}
        <Item
          label="Auto-compact at"
          text={
            cfg?.autoCompactWindow === null
              ? "Claude Code's default: on 1M models it compacts near 367k."
              : 'Compacts shortly before this many tokens. New and resumed sessions use it.'
          }
        >
          <div className="w-[228px]">
            <Seg options={COMPACT} value={cfg ? cfg.autoCompactWindow : undefined} onChange={(v) => change({ autoCompactWindow: v })} />
          </div>
        </Item>
        <Item label="Automatic titles" text="A session named after its first message gets a short title from Haiku, on the session's account.">
          <Switch label="Automatic titles" on={cfg?.autoTitles !== false} disabled={!cfg} onChange={(autoTitles) => change({ autoTitles })} />
        </Item>
      </Group>
      {codex?.installed && (
        <Group title="New Codex sessions">
          <Item label="Codex profiles" text="Add another Codex login and choose it when starting a session.">
            <Btn onClick={() => openSettings('accounts')}>Manage profiles</Btn>
          </Item>
          <Item label="Model and effort" text="Defaults for the main Codex login. Named profiles use their own Codex defaults. Any session can choose a model from its composer.">
            {cfg ? <CodexModelMenu models={codex.models} model={cfg.codex?.model ?? null} effort={cfg.codex?.effort ?? null}
              onPick={(model, effort) => change({ codex: { model, effort, compactAt: cfg.codex?.compactAt ?? null } })} /> : <MenuBone />}
          </Item>
          <Item label="Approvals" text="Approve for me sends eligible requests to Codex for review. Applies from the next turn in a top-level Codex session.">
            <div className="w-[228px]">
              <Seg options={[{ v: 'user', label: 'Ask me' }, { v: 'auto_review', label: 'Approve for me' }]}
                value={cfg?.codex?.approvalsReviewer ?? 'user'}
                onChange={(approvalsReviewer) => change({ codex: { model: cfg?.codex?.model ?? null, effort: cfg?.codex?.effort ?? null,
                  compactAt: cfg?.codex?.compactAt ?? null, approvalsReviewer } })} />
            </div>
          </Item>
          <Item label="Auto-compact at" text="Context threshold for new and reconnected sessions. Auto uses the Codex default.">
            <div className="w-[228px]">
              <Seg options={COMPACT} value={cfg ? cfg.codex?.compactAt ?? null : undefined}
                onChange={(compactAt) => change({ codex: { model: cfg?.codex?.model ?? null, effort: cfg?.codex?.effort ?? null, compactAt } })} />
            </div>
          </Item>
        </Group>
      )}
      <Group title="Dictation">
        <Item
          label="Voice dictation"
          text="Puts spoken words into the chat draft. Claude Code uses its own voice mode and a claude.ai login. Earlier Claude Code sessions need a restart."
        >
          <Switch label="Voice dictation" on={cfg?.voice === true} disabled={!cfg} onChange={(voice) => change({ voice })} />
        </Item>
        {codex?.installed && <LocalVoiceSettings />}
      </Group>
      <ModelChoiceSettings cfg={cfg} change={change} agy={agy} codex={codex} />
      <SessionToolSettings cfg={cfg} change={change} />
      <HelperSettings cfg={cfg} change={change} />
      {agyFound && (
        <Group title="New Antigravity sessions">
          <Item label="Model" text="Antigravity runs on its own login. Its models carry the effort in their name.">
            {cfg && agy?.installed ? (
              <span className="fade-in">
                <AgyModelMenu models={agy.models} model={cfg.agyModel} onModel={(agyModel) => change({ agyModel })} />
              </span>
            ) : (
              <MenuBone />
            )}
          </Item>
        </Group>
      )}
      {error && <div className="mt-2"><ErrorText>{error}</ErrorText></div>}
    </>
  )
}

// ---- Helpers (in Agents)

const MODES: { v: HelperMode; label: string }[] = [
  { v: 'auto', label: 'Auto' },
  { v: 'acceptEdits', label: 'Accept edits' },
  { v: 'manual', label: 'Ask' },
  { v: 'bypassPermissions', label: 'Bypass' }
]
const MODE_TEXT: Record<HelperMode, string> = {
  auto: 'Claude Code’s auto mode approves or blocks each action itself, so no helper waits for a click at night. Gates still stop merges, pushes to main and deploys.',
  acceptEdits: 'File edits run without asking; commands still ask. A helper can wait at a prompt until you answer.',
  manual: 'Every edit and command asks, as in a session of your own. Helpers wait for you.',
  bypassPermissions: 'Nothing asks. Only gates stop a step.',
  dontAsk: 'Anything not allowed in its settings is refused without asking.',
  plan: 'Helpers only plan and change nothing.'
}
const SHARED: { v: SharedGates; label: string }[] = [
  { v: 'when-shared', label: 'When shared' },
  { v: 'always', label: 'Always' },
  { v: 'off', label: 'Off' }
]
const SHARED_TEXT: Record<SharedGates, string> = {
  'when-shared': 'A helper asks before it merges while another helper works in the same repository.',
  always: 'A helper always asks before it merges.',
  off: 'Merges are not gated. Helpers work in their own worktrees.'
}
const APPROVE: { v: Approval | null; label: string }[] = [
  { v: null, label: 'Ask me' },
  { v: 'ci-green', label: 'CI green' },
  { v: 'always', label: 'Always' }
]

/**
 * How the helpers any session starts run: the mode they start in, and which gated steps need no answer from me. The
 * session picks how many and which agent; LARP keeps at most six running per session.
 */
function HelperSettings({ cfg, change }: { cfg: DaemonConfig | null; change: (c: Partial<DaemonConfig>) => void }) {
  const mode = cfg?.helperMode
  const merge = cfg ? (cfg.approve?.merge ?? null) : undefined
  return (
    <>
      <Group title="Helpers">
        <Item label="Start in" text={mode ? MODE_TEXT[mode] : ' '}>
          <div data-helper-mode className="w-[340px]">
            <Seg options={MODES} value={mode} onChange={(helperMode) => change({ helperMode })} />
          </div>
        </Item>
        <Item label="Merge gate" text={cfg?.sharedGates ? SHARED_TEXT[cfg.sharedGates] : ' '}>
          <div data-shared-gates className="w-[300px]">
            <Seg options={SHARED} value={cfg?.sharedGates} onChange={(sharedGates) => change({ sharedGates })} />
          </div>
        </Item>
        <Item
          label="Open without asking"
          text={
            merge === 'ci-green'
              ? 'The lead may open a merge gate once the PR’s checks all passed; LARP checks them itself. The helper’s card shows each one.'
              : merge === 'always'
                ? 'The lead may open every merge gate without your words. The helper’s card shows each one.'
                : 'The lead opens a merge gate only on your words.'
          }
        >
          <div data-approve-merge className="w-[300px]">
            <Seg options={APPROVE} value={merge} onChange={(v) => change({ approve: { merge: v } } as unknown as Partial<DaemonConfig>)} />
          </div>
        </Item>
      </Group>
      <p className="mt-3 mb-4 text-[11.5px] leading-relaxed text-fg-3">
        Every session can start helpers; it picks how many, which agent and which account. Merges, pushes to main, deploys and releases are gated on every helper. A repository can add gates and approvals of its own in <code className="font-mono text-[11px]">.larp/gates.json</code>, read when a session starts there. The mode applies whenever a helper starts or resumes, the rest at once.
      </p>
    </>
  )
}

/** What the Agents section sends for an account: null clears its own model or effort. */
type AccountPatch = Omit<Account, 'model' | 'effort'> & { model?: string | null; effort?: string | null }

const ResetLink = ({ onClick }: { onClick: () => void }) => (
  <button onClick={onClick} className="font-medium text-fg-2 underline-offset-2 hover:text-fg hover:underline">
    Use the default
  </button>
)

// ---- Accounts

function Accounts() {
  const ed = useAccountsEditor()
  return (
    <>
      <h3 className="mb-2 text-[12px] font-medium text-fg-3">Claude Code accounts</h3>
      <AccountsList ed={ed} />
      <div className="mt-4 flex items-center gap-2 border-t border-line pt-4">
        {/* Keyed: the other line fades in when the list turns dirty or is saved. */}
        <span key={ed.dirty ? 'dirty' : 'saved'} className="fade-in text-[11.5px] text-fg-3">
          {ed.dirty ? 'Not saved yet.' : 'Saved in config.json. Running sessions keep their account.'}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {ed.dirty && (
            <Btn kind="ghost" className="fade-in" onClick={ed.reset}>
              Undo
            </Btn>
          )}
          <Btn kind="primary" disabled={!ed.dirty || ed.busy} onClick={() => void ed.save().then((ok) => void (ok && reloadAccounts()))}>
            Save
          </Btn>
        </div>
      </div>
      <CodexProfiles />
    </>
  )
}

// ---- Boards

function Boards() {
  const [list, setListState] = useState<TrackerList | null>(() => remembered<TrackerList>('trackers'))
  const fade = useFadeIn(!!list)
  useEffect(() => {
    const setList = (l: TrackerList): void => setListState(remember('trackers', l))
    void window.board.trackers().then(setList)
    return window.board.onTrackers(setList)
  }, [])
  const trackers = list?.trackers ?? []
  return (
    <>
      {list?.error && <ErrorText>{list.error}</ErrorText>}
      {!list && <RowBone icon name="Garden Shed" line="QUEST · kanban.example.com" />}
      {trackers.length > 0 && (
        <div className={cn('space-y-2', fade)}>
          {trackers.map((t) => (
            <BoardRow key={t.id} t={t} />
          ))}
        </div>
      )}
      {list && !trackers.length && !list.error && (
        <div className="rounded-xl border border-dashed border-line-strong px-3.5 py-3 text-[12px] text-fg-3">No board yet. Add one below.</div>
      )}
      <h3 className="mt-6 mb-2 text-[11.5px] font-medium text-fg-3">Add a board</h3>
      <AddBoards />
    </>
  )
}

function BoardRow({ t }: { t: TrackerInfo }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const jira = t.kind === 'jira'
  const where = jira ? 'Jira' : t.kind === 'quest' ? 'QUEST' : null
  return (
    <Row>
      <div className="flex items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-fg-2">
          {jira ? <KanbanSquare size={15} /> : <SquareKanban size={15} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[13px] font-medium text-fg">
            {t.name}
            {t.prefixes.length > 0 && <span className="font-mono text-[11px] font-normal text-fg-3">{t.prefixes.join(' ')}</span>}
          </div>
          <div className="truncate font-mono text-[11px] text-fg-3">{[where ?? t.kind, t.site.replace(/^https?:\/\//, '')].filter(Boolean).join(' · ')}</div>
        </div>
        {where &&
          (confirm ? (
            <div className="fade-in flex items-center gap-1.5">
              <Btn kind="ghost" className="h-7 px-2 text-[11.5px]" onClick={() => setConfirm(false)} disabled={busy}>
                Cancel
              </Btn>
              <Btn
                kind="danger"
                className="h-7 px-2.5 text-[11.5px]"
                autoFocus
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  setError(null)
                  try {
                    await window.board.remove(t.id)
                  } catch (e) {
                    setError(errText(e))
                    setBusy(false)
                  }
                }}
              >
                Remove
              </Btn>
            </div>
          ) : (
            <Btn kind="ghost" className="fade-in h-7 px-2 text-[11.5px]" onClick={() => setConfirm(true)}>
              Remove…
            </Btn>
          ))}
      </div>
      <Reveal show={confirm && !error}>
        <p className="pt-2 pl-11 text-[11.5px] leading-relaxed text-fg-3">
          Its tab closes and LARP forgets its login. The board itself stays in {where}.
        </p>
      </Reveal>
      <div data-board-sessions={t.id} className="mt-3 flex items-center gap-4 border-t border-line pt-3 pl-11">
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium text-fg">Sessions may use this board</div>
          <div className="mt-0.5 text-[11.5px] leading-relaxed text-fg-3">
            {t.sessions === false
              ? 'Only you see it. Sessions LARP starts get no ticket tools for it.'
              : 'Sessions LARP starts can read, create, change, comment on and attach files to its tickets through LARP, on any account. The login stays in LARP.'}
          </div>
        </div>
        <Switch
          label="Sessions may use this board"
          on={t.sessions !== false}
          disabled={switching}
          onChange={async (on) => {
            setSwitching(true)
            setError(null)
            try {
              await window.board.setSessions(t.id, on)
            } catch (e) {
              setError(errText(e))
            } finally {
              setSwitching(false)
            }
          }}
        />
      </div>
      <Reveal show={!!error}>
        <div className="pt-2 pl-11">
          <ErrorText>{error}</ErrorText>
        </div>
      </Reveal>
    </Row>
  )
}

// ---- About

function About() {
  const [info, setInfo] = useState<AppInfo | null>(() => remembered<AppInfo>('app-info'))
  useEffect(() => {
    void window.larp.appInfo().then((i) => setInfo(remember('app-info', i)), () => setInfo(null))
  }, [])
  const d = info?.daemon
  const fade = useFadeIn(!!info)
  /** A value, or a grey stand-in of about its size while the app asks the daemon. */
  const or = (v: ReactNode, bone: string): ReactNode => (info ? <span className={fade}>{v}</span> : <Bone>{bone}</Bone>)
  return (
    <>
      <div className="mb-5 flex items-center gap-4">
        <BrandIcon size={64} />
        <div className="flex flex-col gap-2 text-fg">
          <Wordmark caps={26} />
          <span className="text-[12px] font-medium tracking-[0.02em] text-fg-3">{TAGLINE}</span>
        </div>
      </div>
      <Group>
        <Item label="Version" text={or(`Electron ${info?.electron}`, 'Electron 45.6.1')}>
          <span className="font-mono text-[12.5px] text-fg tabular-nums">{or(info?.version, '0.1.0')}</span>
        </Item>
        <Item
          label="Daemon"
          text={
            !d
              ? or(null, 'Runs the sessions, up since 12/8/2026, 10:00:00 PM.')
              : !d.up
                ? 'Not running. The app starts it when it starts.'
                : d.version
                  ? `Runs the sessions${d.startedAt ? `, up since ${new Date(d.startedAt).toLocaleString()}` : ''}.`
                  : 'Older than this app. Restart it when no session is busy; sessions come back on their own.'
          }
        >
          {!info && <BadgeBone width={56} />}
          {d && (
            <span className={fade}>
              {d.up ? d.version ? <Badge tone="ok">{d.version}</Badge> : <Badge tone="warn">Restart needed</Badge> : <Badge tone="off">Offline</Badge>}
            </span>
          )}
        </Item>
        {d?.up && !d.version && (
          <div className="px-3.5 py-3">
            <Command text={RESTART_DAEMON} />
          </div>
        )}
        <Item label="Socket" text={<span className="font-mono select-text">{or(d?.socket, '/run/user/1000/larp.sock')}</span>} />
        <Item label="Config folder" text={<span className="font-mono select-text">{or(info?.configDir, '/home/you/.config/larp')}</span>}>
          <Btn className="h-7 px-2.5 text-[11.5px]" onClick={() => window.larp.openConfigDir()}>
            Open
          </Btn>
        </Item>
      </Group>
      <Group title="Setup">
        <Item label="Run setup again" text="The first-start steps, one after the other: agents, accounts, projects, boards, sessions.">
          <Btn
            className="h-7 px-2.5 text-[11.5px]"
            onClick={() => {
              // The dialog lets go of focus first; the setup comes in over the app once it has closed.
              closeSettings()
              setTimeout(() => openSetup(), 180)
            }}
          >
            Run setup
          </Btn>
        </Item>
      </Group>
      <div className="mt-6 flex items-center gap-1">
        <Btn kind="ghost" className="h-7 px-2 text-[11.5px]" onClick={() => window.larp.openExternal('https://github.com/pxldi/larp')}>
          Source on GitHub
        </Btn>
      </div>
    </>
  )
}
