// The New session dialog: the prompt first, then one row of chips (folder, agent, account, model) that
// keep their places, then the session's name and an optional ticket. Every part has a fixed size, so the dialog
// does not move while choices change or data arrives; a choice that does not apply is disabled with a reason.
// With "Clarify first" on, Start reads the brief first (shared/clarify.mts): a brief that leaves questions open gets
// them as one card in the same frame, a clear one starts at once.
import { Hint } from '@/components/ui/tooltip'
import { sendKey, usePref } from '@/lib/prefs'
import { Check, ChevronDown, CircleHelp, Folder, FolderGit2, FolderOpen, Gauge, ImagePlus, Layers, Play, Ticket, UserRound, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { Session, StartRequest } from '../../../../shared/protocol'
import { PictureStrip, pastedFiles, sendWhenReady, usePictureFiles } from './Pictures'
import { type Account, startDefaults } from '../../../../shared/accounts.mts'
import { DEFAULT_CODEX_PROFILE } from '../../../../shared/codex-profiles.mts'
import type { AccountChoice, AgentInfo, DaemonConfig } from '../../../../shared/protocol'
import { base, branchFor, home } from '@/lib/session'
import { ModelMenu } from './ComposerMenus'
import { AgentMark, AgyModelMenu, CodexModelMenu, Unsupported, useAgents } from './AgentBits'
import { AGENT_KINDS, AGENT_NAMES, type AgentKind } from '../../../../shared/agent-kind.mts'
import { useBoards } from '../board/store'
import { KEY } from '../../../../shared/keys.mts'
import { AUTO_MODEL } from '../../../../shared/model-choice.mts'
import { LAST_KEY, agentFrom, agyModelFrom, autoName, autoPrompt, lastOf, modelFrom, parseLast, promptFor, startRequest, type Form } from '@/lib/newsession.mts'
import { clarifiedLines, type Question, withClarified } from '../../../../shared/clarify.mts'
import { ClarifyCard } from './ClarifyCard'
import { firstPlace, mainFolder, NOWHERE, type Place, placeOfTicket, settle } from '@/lib/place.mts'
import { getSessions } from '@/lib/projects'
import { lastPlace, rememberPlace, usePlaces } from './Place'
import { ProjectMark } from './ProjectSections'

const panel = 'ad-pop z-50 origin-(--radix-popover-content-transform-origin) outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95'
const chipClass =
  'flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface-2/60 px-2.5 text-[12px] font-medium whitespace-nowrap text-fg-2 transition-colors outline-none hover:bg-surface hover:text-fg focus-visible:border-[var(--ring)] data-[state=open]:bg-surface data-[state=open]:text-fg'
const readLast = () => {
  try {
    return parseLast(localStorage.getItem(LAST_KEY))
  } catch {
    return {}
  }
}

export function NewSession({
  open,
  onOpenChange,
  onStart,
  ticketTitle,
  prefix,
  ticket: forTicket = null,
  place: given = null,
  draft = null
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  /** The session, or null when it did not start (the user was told). `place`: the project and group it goes in. */
  onStart: (req: StartRequest, place: Place) => Promise<Session | null>
  ticketTitle: (key: string) => string | null
  /** The project prefix most tickets have ("PROJ-"), typed in already when a ticket is linked. */
  prefix: string
  /** Opened from a ticket's session button: the ticket comes linked, its project, group and folder preselected. */
  ticket?: { key: string; epic: string | null } | null
  /** Opened from a project's or a group's "+", or from a proposal: that project, group or folder comes preselected. */
  place?: Partial<Place> | null
  /** Opened from a session's proposal (propose_session): its brief and title come filled in (its folder as `place`).
   * A board start the manager held brings its questions: the dialog opens on them. */
  draft?: { prompt: string; name: string; questions?: Question[] } | null
}) {
  const boards = useBoards()
  const agents = useAgents(open)
  const send = usePref('composer.send')
  const text = useRef<HTMLTextAreaElement>(null)
  const refocus = (): void => text.current?.focus()
  const [prompt, setPrompt] = useState('')
  /** A name typed by hand; null follows the ticket key or the prompt. */
  const [name, setName] = useState<string | null>(null)
  const [ticket, setTicket] = useState('')
  const [own, setOwn] = useState(true)
  const [agent, setAgent] = useState<AgentKind>('claude')
  const [agyModel, setAgyModel] = useState<string | null>(null)
  const [profileId, setProfileId] = useState(DEFAULT_CODEX_PROFILE.id)
  const [profileCatalog, setProfileCatalog] = useState<{ id: string; models: AgentInfo['models'] } | null>(null)
  const [codexModel, setCodexModel] = useState<string | null>(null)
  const [codexEffort, setCodexEffort] = useState<string | null>(null)
  const [codexByHand, setCodexByHand] = useState(false)
  const [model, setModel] = useState('opus')
  const [effort, setEffort] = useState('medium')
  /** The daemon config: the defaults Settings edits, per account and for Antigravity. */
  const [cfg, setCfg] = useState<DaemonConfig | null>(null)
  /** Model or effort picked by hand in this dialog: switching the account then keeps them. */
  const [modelByHand, setModelByHand] = useState(false)
  const [agyByHand, setAgyByHand] = useState(false)
  // The sessions as the sidebar last showed them, read when the dialog opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sessions = useMemo(() => getSessions(), [open])
  const places = usePlaces(open, sessions)
  /** Project, group and folder; folder null: "No folder", the session runs in `places.noFolder`. */
  const [place, setPlace] = useState<Place>(NOWHERE)
  /** Picked by hand in this dialog: a ticket linked later does not change it. */
  const [placeByHand, setPlaceByHand] = useState(false)
  const pick = (p: Place): void => (setPlace(p), setPlaceByHand(true))
  const dir = place.dir
  const inProject = place.project ? places.projects.find((p) => p.id === place.project) : undefined
  const [busy, setBusy] = useState(false)
  const pictures = usePictureFiles()
  const addFiles = async (files: File[]): Promise<void> => {
    const plain = await pictures.add(files)
    if (plain.length) setPrompt((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}${plain.join(' ')} `)
  }
  const [accounts, setAccounts] = useState<Account[]>([])
  /** The account picked by hand; null follows the suggestion for the folder and ticket. */
  const [picked, setPicked] = useState<string | null>(null)
  const [suggested, setSuggested] = useState<string | null>(null)
  /** The account with the most headroom on its plan limits, for the "Best account" choice (picked === BEST). */
  const [best, setBest] = useState<AccountChoice['best']>(null)
  /** Read the brief before the start (Settings → Agents → Ask before starting, and this switch per start). */
  const [askFirst, setAskFirst] = useState(true)
  /** form; reading: the check runs (a second Start starts at once); questions: the card is up. */
  const [phase, setPhase] = useState<'form' | 'reading' | 'questions'>('form')
  const [check, setCheck] = useState<{ id: string | null; questions: Question[] } | null>(null)
  const [answers, setAnswers] = useState<string[]>([])
  /** Bumped when a check's answer no longer matters: the user started anyway, went back or closed the dialog. */
  const reading = useRef(0)

  useEffect(() => {
    // Closed or opened again: a check still running belongs to the last time.
    reading.current++
    if (!open) return
    const last = readLast()
    setPrompt(draft?.prompt ?? '')
    setName(draft?.name ?? null)
    setTicket(forTicket?.key ?? '')
    setOwn(true)
    pictures.clear()
    setPicked(null)
    setBusy(false)
    setAgent(last.agent ?? 'claude')
    setProfileId(last.codexProfile ?? DEFAULT_CODEX_PROFILE.id)
    setProfileCatalog(null)
    setCfg(null)
    setCodexModel(last.codexProfile ? null : last.codexModel ?? null)
    setCodexEffort(last.codexProfile ? null : last.codexEffort ?? null)
    setCodexByHand(false)
    setModelByHand(false)
    setAgyByHand(false)
    setPlaceByHand(false)
    const held = draft?.questions?.length ? draft.questions : null
    setCheck(held ? { id: null, questions: held } : null)
    setAnswers(held ? held.map(() => '') : [])
    setPhase(held ? 'questions' : 'form')
    let alive = true
    void window.larp.config().then((c) => {
      if (!alive) return
      setCfg(c)
      setProfileId((id) => c.codexProfiles?.some((p) => p.id === id) ? id : DEFAULT_CODEX_PROFILE.id)
      setAskFirst(c.modelChoice?.ask?.newSession ?? true)
    }).catch(() => {})
    return () => { alive = false }
  }, [open])
  // The place it opened with (a project's or group's "+", a proposal), else the last start's; a ticket's comes below.
  // Again once the folder checks are back, so a remembered folder that is gone is not kept.
  useEffect(() => {
    if (!open || placeByHand) return
    // A proposal names its folder: it stays, also outside the project's folders.
    if (draft && given?.dir) setPlace({ project: given.project ?? null, group: null, dir: given.dir })
    else setPlace(firstPlace([given, lastPlace()], places.projects, places.missing))
  }, [open, places.checked, places.projects.map((p) => p.id).join()])

  // An agent that is no longer installed falls back to Claude Code.
  useEffect(() => {
    if (!open || !agents.length) return
    setAgent((a) => agentFrom({ agent: a }, agents.filter((x) => x.installed).map((x) => x.kind)))
  }, [open, agents])

  const raw = ticket.trim().toUpperCase()
  const key = KEY.test(raw) ? raw : ''
  const title = key ? ticketTitle(key) : null
  // A linked ticket: the project and group its sessions or its board work in (lib/place.mts), with the repo it was
  // last started in. None known: the place stays as it is. A place picked by hand stays too.
  useEffect(() => {
    // A proposal names its folder and a project's or group's "+" its place: the ticket's does not replace them.
    if (!open || !key || (draft && given?.dir) || given?.project || placeByHand || !places.checked) return
    let alive = true
    void window.board
      .claudeDirs(boards.boardFor(key)?.tracker.id ?? '', key, forTicket?.key === key ? forTicket.epic : null)
      .then((d) => {
        if (!alive) return
        const t = placeOfTicket(key, { sessions, of: places.of, groups: places.groups, projects: places.projects, suggested: d.suggested })
        const next = settle(t, places.projects, places.missing) ?? (d.suggested ? { project: null, group: null, dir: d.suggested } : null)
        if (next) setPlace(next)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, key, places.checked])
  // The account a start here gets by default: the one last used in this repo (or for this project's tickets).
  const where = dir ?? places.noFolder
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.larp
      .accounts(where, key || null)
      .then((c) => {
        if (!alive) return
        setAccounts(c.accounts)
        setSuggested(c.suggested)
        setBest(c.best ?? null)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, where, key])

  const claude = agent === 'claude'
  const profiles = cfg?.codexProfiles ?? [DEFAULT_CODEX_PROFILE]
  const profile = profiles.find((p) => p.id === profileId)
  const namedProfile = profileId !== DEFAULT_CODEX_PROFILE.id
  useEffect(() => {
    if (!open || agent !== 'codex' || !namedProfile || !profile) return
    let alive = true
    void window.larp.codexModels(profile.id).then(
      (models) => { if (alive) setProfileCatalog({ id: profile.id, models }) },
      () => { if (alive) setProfileCatalog({ id: profile.id, models: [] }) }
    )
    return () => { alive = false }
  }, [open, agent, namedProfile, profile?.id, profile?.home])
  const codexModels = namedProfile
    ? profileCatalog?.id === profileId ? profileCatalog.models : []
    : agents.find((a) => a.kind === 'codex')?.models ?? []
  const chooseProfile = (id: string): void => {
    if (profileId === id) return
    setProfileId(id)
    setProfileCatalog(null)
    setCodexModel(null)
    setCodexEffort(null)
    setCodexByHand(false)
  }

  const account = picked === BEST ? (best?.id ?? suggested) : (picked ?? suggested)
  const defaults = cfg ? startDefaults(cfg, account) : null
  // The account's default model and effort, or the last ones picked for it, until a model is picked by hand here.
  useEffect(() => {
    if (!open || !defaults || modelByHand) return
    const m = modelFrom(readLast(), defaults, account)
    setModel(m.model)
    setEffort(m.effort)
  }, [open, defaults?.model, defaults?.effort, account, modelByHand])
  useEffect(() => {
    if (!open || !cfg || agyByHand) return
    setAgyModel(agyModelFrom(readLast(), cfg.agyModel))
  }, [open, cfg, agyByHand])
  useEffect(() => {
    if (!open || !cfg || codexByHand) return
    const last = readLast()
    if (namedProfile) {
      const match = profileCatalog?.id === profileId && last.codexProfile === profileId
        ? profileCatalog.models.find((m) => m.id === last.codexModel) : undefined
      setCodexModel(match?.id ?? null)
      setCodexEffort(match?.efforts?.includes(last.codexEffort ?? '') ? last.codexEffort ?? null : null)
      return
    }
    const base = cfg.codex
    if (!base) return
    const same = !last.codexProfile && last.codexBase?.model === base.model && last.codexBase?.effort === base.effort
    setCodexModel(same ? last.codexModel ?? base.model : base.model)
    setCodexEffort(same ? last.codexEffort ?? base.effort : base.effort)
  }, [open, cfg, profileId, profileCatalog, codexByHand])
  const shownName = name ?? autoName(prompt, key)
  const form = (nf: string): Form => ({
    dir,
    noFolder: nf,
    prompt,
    images: pictures.files,
    key,
    title,
    name,
    worktree: own,
    agent,
    model,
    effort,
    agyModel,
    codexProfile: namedProfile ? profileId : undefined,
    codexModel,
    codexEffort,
    account
  })
  const begin = async (f: Form, checked: string | null): Promise<void> => {
    const { req, send } = startRequest(f)
    if (checked) req.checked = checked
    const s = await onStart(req, place)
    if (s) {
      rememberPlace(place)
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify(lastOf(f, defaults ?? { model: f.model, effort: f.effort }, cfg?.agyModel ?? null, cfg?.codex)))
      } catch {
        /* storage off */
      }
      if (send) void sendWhenReady(s, send.text, send.images)
      // The folder this ticket's project starts in next time (the ticket's session button preselects it).
      // "No folder" is no folder of the project's, so it is not remembered.
      if (req.key && f.dir) void window.board.claudeUsed(req.key, forTicket?.key === req.key ? forTicket.epic : null, f.dir).catch(() => {})
    }
  }
  const submit = async (): Promise<void> => {
    if (!where || (agent === 'codex' && namedProfile && !profile)) return
    if (phase === 'questions') return answer(true)
    // Start while the brief is read: the answer no longer matters, the session starts as it is.
    if (phase === 'reading') {
      reading.current++
      setPhase('form')
      await begin(form(places.noFolder ?? where), null)
      setBusy(false)
      return
    }
    if (busy) return
    setBusy(true)
    const f = form(places.noFolder ?? where)
    const brief = promptFor(f.agent, f.key, f.prompt)
    if (askFirst && brief) {
      const token = ++reading.current
      setPhase('reading')
      // The text the session will get, also when pictures hold the prompt back; any failure starts without a card.
      const r = await window.larp.check({ ...startRequest(f).req, prompt: brief }).catch(() => null)
      if (token !== reading.current) return
      if (r?.questions.length) {
        setCheck({ id: r.id, questions: r.questions })
        setAnswers(r.questions.map(() => ''))
        setPhase('questions')
        setBusy(false)
        return
      }
      setPhase('form')
      await begin(f, r?.id ?? null)
    } else await begin(f, null)
    setBusy(false)
  }
  /** The card's Start (answers into the brief) and Start anyway (the brief as it is). */
  const answer = async (withAnswers: boolean): Promise<void> => {
    if (!where || busy || !check) return
    setBusy(true)
    const f = form(places.noFolder ?? where)
    const lines = withAnswers ? clarifiedLines(check.questions, answers) : ''
    await begin(lines ? { ...f, prompt: withClarified(f.prompt, lines) } : f, check.id)
    setBusy(false)
  }
  const back = (): void => {
    reading.current++
    setPhase('form')
    setCheck(null)
    setBusy(false)
    refocus()
  }
  const asking = phase === 'questions' && !!check

  const installed = (k: AgentKind): boolean => agents.find((a) => a.kind === k)?.installed ?? k === 'claude'
  const nameOf = (id: string | null | undefined): string | undefined => accounts.find((a) => a.id === id)?.name
  const accountName = `${picked === BEST && best ? 'Best: ' : ''}${nameOf(account) ?? accounts[0]?.name ?? 'Default'}`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-new-session
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          if (phase === 'form') refocus()
        }}
        onEscapeKeyDown={(e) => {
          // Esc leaves the questions (or the reading) for the form; a second Esc closes the dialog.
          if (phase === 'form') return
          e.preventDefault()
          back()
        }}
        // Three or four questions get room to show without scrolling; the form keeps its fixed height.
        style={asking ? { height: `min(${Math.max(408, 164 + check!.questions.length * 97)}px, calc(100vh - 4rem))` } : undefined}
        className="flex h-[408px] w-[760px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-2xl border-line-strong bg-surface p-0 shadow-[var(--shadow-lift)] sm:max-w-[min(760px,calc(100%-2rem))]"
      >
        <div className="shrink-0 px-5 pt-4 pb-3">
          <DialogTitle className="text-[15px] font-semibold tracking-[-0.01em]">{asking ? 'Before it starts' : 'New session'}</DialogTitle>
          <DialogDescription className="mt-0.5 truncate text-[12.5px] text-fg-3">
            {asking
              ? `The brief leaves ${check!.questions.length === 1 ? 'this' : 'these'} open. Answers go into it as a short Clarified block.`
              : 'Keeps running in the daemon, even with this window closed.'}
          </DialogDescription>
        </div>

        {asking && (
          <div className="flex min-h-0 flex-1 flex-col px-5 pb-3">
            <ClarifyCard questions={check!.questions} answers={answers} setAnswers={setAnswers} onStart={() => void answer(true)} />
          </div>
        )}
        <div className={['min-h-0 flex-1 flex-col gap-2.5 px-5', asking ? 'hidden' : 'flex'].join(' ')}>
          <div
            className="flex h-[188px] shrink-0 flex-col rounded-xl border border-line bg-surface-2/40 transition-colors focus-within:border-[var(--ring)]"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) e.preventDefault()
            }}
            onDrop={(e) => {
              if (!e.dataTransfer.files.length) return
              e.preventDefault()
              void addFiles([...e.dataTransfer.files])
            }}
          >
            <textarea
              ref={text}
              aria-label="First prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onPaste={(e) => {
                const files = pastedFiles(e)
                if (!files.length) return
                e.preventDefault()
                void addFiles(files)
              }}
              onKeyDown={(e) => {
                // Settings → Sessions → Send with: Enter, or Ctrl+Enter (then Enter is a new line).
                if (e.nativeEvent.isComposing || !sendKey(e)) return
                e.preventDefault()
                void submit()
              }}
              placeholder={
                autoPrompt(agent, key)
                  ? `Runs ${autoPrompt(agent, key)}. Anything typed here goes along with it.`
                  : 'What should it do? Leave empty for a blank session.'
              }
              className="min-h-0 w-full flex-1 resize-none bg-transparent px-3.5 pt-3 pb-1 text-[13.5px] leading-[1.5] text-fg outline-none placeholder:text-fg-3"
            />
            <div className="flex h-[56px] shrink-0 items-center overflow-x-auto overflow-y-hidden px-3 [&_img]:max-h-10! [&>div]:flex-nowrap!">
              {pictures.files.length ? (
                <PictureStrip files={pictures.files} onRemove={pictures.remove} className="pt-1.5" />
              ) : (
                <span className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
                  <ImagePlus size={13} /> Paste or drop pictures to send them with it
                </span>
              )}
            </div>
          </div>

          <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_128px_116px_144px] gap-1.5">
            <Menu
              label="Project"
              icon={inProject ? <ProjectMark color={inProject.color} /> : dir ? <FolderGit2 size={13} className="shrink-0 text-fg-3" /> : <Folder size={13} className="shrink-0 text-fg-3" />}
              value={inProject ? (inProject.folders.length > 1 && dir ? `${inProject.name} · ${base(dir)}` : inProject.name) : dir ? base(dir) : 'No folder'}
              onClosed={refocus}
              width={380}
            >
              {(close) => (
                <div data-folder-menu className="p-1.5">
                  <Item on={!place.project && dir === null} onClick={() => (pick({ ...NOWHERE }), close())}>
                    <Folder size={14} className={!place.project && dir === null ? 'text-brand' : 'text-fg-3'} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">No folder</span>
                      <span data-no-folder-path className="block truncate font-mono text-[11px] text-fg-3">
                        {places.noFolder ? `Runs in ${home(places.noFolder)}` : 'Runs in your projects folder'}
                      </span>
                    </span>
                  </Item>
                  <div className="max-h-[248px] overflow-y-auto">
                    {places.projects.length > 0 && <div className="mx-1 my-1 border-t border-line" />}
                    {places.projects.map((p) => {
                      const fs = p.folders.filter((f) => !places.missing.has(f))
                      return (
                        <div key={p.id} data-place-project={p.id}>
                          <Item on={place.project === p.id && fs.length < 2} onClick={() => (pick({ project: p.id, group: null, dir: mainFolder(p, places.missing) }), close())}>
                            <span className="grid w-3.5 shrink-0 place-items-center">
                              <ProjectMark color={p.color} />
                            </span>
                            <span className="shrink-0 font-medium">{p.name}</span>
                            <span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-fg-3">{fs.length === 1 ? home(fs[0]) : fs.length ? `${fs.length} folders` : p.folders.length ? 'folder gone' : 'no folder'}</span>
                          </Item>
                          {/* Several folders: each is a choice of its own, one step in. */}
                          {fs.length > 1 &&
                            fs.map((f) => (
                              <Item key={f} on={place.project === p.id && dir === f} onClick={() => (pick({ project: p.id, group: place.project === p.id ? place.group : null, dir: f }), close())}>
                                <FolderGit2 size={13} className={['ml-4', place.project === p.id && dir === f ? 'text-brand' : 'text-fg-3'].join(' ')} />
                                <span className="shrink-0">{base(f)}</span>
                                <span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-fg-3">{home(f)}</span>
                              </Item>
                            ))}
                        </div>
                      )
                    })}
                    {(places.other.length > 0 || (!place.project && dir && !places.other.includes(dir))) && (
                      <>
                        <div className="mx-1 my-1 border-t border-line" />
                        <div className="px-2.5 pt-0.5 pb-1 text-[11px] text-fg-3">Other folders</div>
                      </>
                    )}
                    {[...(!place.project && dir && !places.other.includes(dir) ? [dir] : []), ...places.other].map((r) => (
                      <Item key={r} on={!place.project && r === dir} onClick={() => (pick({ project: null, group: null, dir: r }), close())}>
                        <FolderGit2 size={14} className={!place.project && r === dir ? 'text-brand' : 'text-fg-3'} />
                        <span className="shrink-0 font-medium">{base(r)}</span>
                        <span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-fg-3">{home(r)}</span>
                      </Item>
                    ))}
                  </div>
                  <div className="mx-1 my-1 border-t border-line" />
                  <Item
                    onClick={() => {
                      close()
                      void window.larp.pickDir().then((d) => d && pick(settle({ dir: d }, places.projects) ?? { project: null, group: null, dir: d }))
                    }}
                  >
                    <FolderOpen size={14} className="text-fg-3" />
                    <span className="text-fg-2">Choose folder …</span>
                  </Item>
                </div>
              )}
            </Menu>

            <Menu
              label="Agent"
              value={AGENT_NAMES[agent]}
              onClosed={refocus}
              width={320}
            >
              {(close) => (
                <div className="p-1.5">
                  {AGENT_KINDS.map((k) => (
                    <Item
                      key={k}
                      on={k === agent}
                      disabled={!installed(k)}
                      onClick={() => (setAgent(k), close())}
                    >
                      <AgentMark agent={k} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{AGENT_NAMES[k]}</span>
                        <span className="block text-[11.5px] text-fg-3">
                          {!installed(k) ? 'Not installed' : k === 'claude' ? 'Every LARP feature' : k === 'codex' ? 'Uses your Codex login' : 'Model fixed at start, own login'}
                        </span>
                      </span>
                    </Item>
                  ))}
                  {agent !== 'claude' && (
                    <div className="mx-1 mt-1.5 border-t border-line px-1.5 pt-2.5 pb-1 [&_li]:text-[11.5px] [&_li]:text-fg-3">
                      <Unsupported agent={agent} />
                    </div>
                  )}
                </div>
              )}
            </Menu>

            {agent === 'codex' ? (
              <Menu label="Codex profile" icon={<UserRound size={13} className="shrink-0 text-fg-3" />}
                value={profile?.name ?? 'Loading…'} onClosed={refocus} width={280}
                disabled={profiles.length < 2 ? 'Add named Codex profiles in Settings → Accounts' : null}>
                {(close) => <div className="p-1.5">
                  {profiles.map((p) => (
                    <Item key={p.id} on={p.id === profileId} onClick={() => (chooseProfile(p.id), close())}>
                      <UserRound size={14} className={p.id === profileId ? 'text-brand' : 'text-fg-3'} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{p.name}</span>
                        <span className="block truncate text-[11px] text-fg-3">{p.home ?? 'Default Codex login'}</span>
                      </span>
                    </Item>
                  ))}
                </div>}
              </Menu>
            ) : <Menu
              label="Account"
              icon={<UserRound size={13} className="shrink-0 text-fg-3" />}
              value={claude ? accountName : 'Own login'}
              disabled={
                !claude ? `${AGENT_NAMES[agent]} runs on its own login` : accounts.length < 2 ? `Only one ${AGENT_NAMES.claude} account is set up` : null
              }
              onClosed={refocus}
              width={280}
            >
              {(close) => (
                <div className="p-1.5">
                  <Item on={picked === BEST} disabled={!best} onClick={() => (setPicked(BEST), close())}>
                    <Gauge size={14} className={picked === BEST ? 'text-brand' : 'text-fg-3'} />
                    <span data-best-account={best?.id ?? ''} className="min-w-0 flex-1">
                      <span className="block font-medium">Best account{best ? ` · ${nameOf(best.id) ?? best.id}` : ''}</span>
                      <span className="block text-[11px] leading-[1.35] text-fg-3">{best ? best.why.charAt(0).toUpperCase() + best.why.slice(1) : 'No fresh plan usage numbers yet'}</span>
                    </span>
                  </Item>
                  {accounts.map((a) => (
                    <Item key={a.id} on={picked !== BEST && a.id === account} onClick={() => (setPicked(a.id), close())}>
                      <UserRound size={14} className={a.id === account ? 'text-brand' : 'text-fg-3'} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{a.name}</span>
                        <span className="block truncate font-mono text-[11px] text-fg-3">{a.configDir}</span>
                      </span>
                    </Item>
                  ))}
                </div>
              )}
            </Menu>}

              <div className="min-w-0">
                {claude ? (
                  <ModelMenu
                    model={model === AUTO_MODEL ? null : model}
                    effort={effort}
                    auto={model === AUTO_MODEL}
                    onAuto={() => (setModel(AUTO_MODEL), setModelByHand(true))}
                    onModel={(m) => (setModel(m), setModelByHand(true))}
                    onEffort={(e) => (setEffort(e), setModelByHand(true))}
                    chip
                    onClosed={refocus}
                  />
                ) : agent === 'agy' ? (
                  <AgyModelMenu
                    models={agents.find((a) => a.kind === 'agy')?.models ?? []}
                    model={agyModel}
                    onModel={(m) => (setAgyModel(m), setAgyByHand(true))}
                    onClosed={refocus}
                  />
                ) : (
                  <CodexModelMenu
                    models={codexModels}
                    model={codexModel}
                    effort={codexEffort}
                    onPick={(next, level) => { setCodexModel(next); setCodexEffort(level); setCodexByHand(true) }}
                    onClosed={refocus}
                  />
                )}
              </div>
          </div>

          <div className="flex shrink-0 gap-1.5">
            <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface-2/60 px-2.5 transition-colors focus-within:border-[var(--ring)]">
              <span className="shrink-0 text-[12px] font-medium text-fg-3">Name</span>
              <input
                value={shownName}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  void submit()
                }}
                placeholder={where ? `${base(where)} (from the prompt or ticket)` : 'From the prompt or ticket'}
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-fg-3"
              />
              {name !== null && (
                  <button type="button" aria-label="Name it after the ticket or prompt again" onClick={() => setName(null)} className="shrink-0 rounded p-0.5 text-fg-3 hover:text-fg">
                    <X size={12} />
                  </button>
              )}
            </label>
            <div className="w-[160px] shrink-0">
              <Menu
                label="Group"
                icon={<Layers size={13} className={['shrink-0', place.group ? 'text-brand' : 'text-fg-3'].join(' ')} />}
                value={inProject?.groups?.find((g) => g.id === place.group)?.name ?? 'No group'}
                disabled={!inProject ? 'Groups belong to a project: pick one first' : !inProject.groups?.length ? `${inProject.name} has no groups` : null}
                onClosed={refocus}
                width={240}
              >
                {(close) => (
                  <div data-group-menu className="p-1.5">
                    <Item on={!place.group} onClick={() => (pick({ ...place, group: null }), close())}>
                      <Folder size={14} className="text-fg-3" />
                      <span className="text-fg-2">No group</span>
                    </Item>
                    <div className="mx-1 my-1 border-t border-line" />
                    {(inProject?.groups ?? []).map((g) => (
                      <Item key={g.id} on={g.id === place.group} onClick={() => (pick({ ...place, group: g.id }), close())}>
                        <Layers size={13} className={g.id === place.group ? 'text-brand' : 'text-fg-3'} />
                        <span className="min-w-0 truncate">{g.name}</span>
                      </Item>
                    ))}
                  </div>
                )}
              </Menu>
            </div>
            <div className="w-[200px] shrink-0">
              <TicketMenu
                ticket={ticket}
                setTicket={setTicket}
                prefix={prefix}
                linked={key}
                title={title}
                own={own}
                setOwn={setOwn}
                dir={dir}
                onClosed={refocus}
              />
            </div>
          </div>
        </div>

        <div className="flex h-[52px] shrink-0 items-center gap-2 border-t border-line px-5">
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-fg-3">
            {asking ? (
              <>
                <Key>Enter</Key> starts · <Key>Esc</Key> back to the brief · empty fields are left out
              </>
            ) : phase === 'reading' ? (
              <span data-clarify-reading>Reading the brief … Start now skips the questions.</span>
            ) : send === 'enter' ? (
              <>
                <Key>Enter</Key> starts · <Key>Shift</Key> <Key>Enter</Key> new line
              </>
            ) : (
              <>
                <Key>Ctrl</Key> <Key>Enter</Key> starts · <Key>Enter</Key> new line
              </>
            )}
          </span>
          {asking ? (
            <>
              <button onClick={back} className="h-8 rounded-lg px-3 text-[12.5px] text-fg-2 transition-colors hover:bg-surface-2">
                Back
              </button>
              <button
                data-clarify-skip
                onClick={() => void answer(false)}
                disabled={busy}
                className="h-8 rounded-lg border border-line px-3 text-[12.5px] text-fg-2 transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
              >
                Start anyway
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                data-ask-first={askFirst ? 'on' : 'off'}
                aria-pressed={askFirst}
                disabled={phase === 'reading'}
                onClick={() => (setAskFirst((a) => !a), refocus())}
                className={[
                  'flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors disabled:opacity-50',
                  askFirst ? 'border-line-strong text-fg' : 'border-line text-fg-3 hover:text-fg-2'
                ].join(' ')}
              >
                <CircleHelp size={13} className={askFirst ? 'text-brand' : ''} /> Clarify first
              </button>
              <button
                onClick={() => onOpenChange(false)}
                className="h-8 rounded-lg px-3 text-[12.5px] text-fg-2 transition-colors hover:bg-surface-2"
              >
                Cancel
              </button>
            </>
          )}
          <button
            data-start
            onClick={() => void (asking ? answer(true) : submit())}
            disabled={!where || (busy && phase !== 'reading') || (agent === 'codex' && namedProfile && !profile)}
            className="flex h-8 w-[104px] items-center justify-center gap-1.5 rounded-lg bg-fg text-[12.5px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Play size={13} /> {phase === 'reading' ? 'Start now' : busy ? (claude && model === AUTO_MODEL ? 'Picking …' : 'Starting …') : 'Start'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Key({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-surface-2 px-1 py-px font-sans text-[10.5px] text-fg-2">{children}</kbd>
}

/** One choice in a chip's menu. */
/** The "Best account" choice: the account with the most headroom, as the daemon saw it when the dialog asked. */
const BEST = '@best'

function Item({ on, disabled, onClick, children }: { on?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={[
        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-fg transition-colors hover:bg-surface-2 disabled:pointer-events-none disabled:opacity-50',
        on ? 'bg-surface-2/70' : ''
      ].join(' ')}
    >
      {children}
      {on && <Check size={14} className="ml-auto shrink-0 text-fg-2" />}
    </button>
  )
}

/**
 * A chip that opens a menu below it. It fills its slot in the row, so a longer value truncates and nothing
 * moves; the whole value shows on hover while it is cut. `disabled` keeps it in place, greyed, with the reason as
 * its tooltip (a disabled button gets no pointer events, so it is aria-disabled instead).
 */
function Menu({
  label,
  icon,
  value,
  disabled,
  onClosed,
  width,
  children
}: {
  label: string
  icon?: ReactNode
  value: string
  disabled?: string | null
  onClosed: () => void
  width: number
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const face = (
    <>
      {icon}
      <span className="truncate">{value}</span>
      <ChevronDown size={12} className="ml-auto shrink-0 text-fg-3" />
    </>
  )
  if (disabled)
    return (
      <Hint label={disabled}>
        <button type="button" aria-label={label} aria-disabled className={[chipClass, 'cursor-default opacity-50 hover:bg-surface-2/60 hover:text-fg-2'].join(' ')}>
          {face}
        </button>
      </Hint>
    )
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Hint label={value} cut>
        <Popover.Trigger aria-label={label} className={chipClass}>
          {face}
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            onClosed()
          }}
          style={{ width }}
          className={panel}
        >
          {children(() => setOpen(false))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** "Link ticket": a key field with the ticket's title and its own worktree, all inside the menu. */
function TicketMenu({
  ticket,
  setTicket,
  prefix,
  linked,
  title,
  own,
  setOwn,
  dir,
  onClosed
}: {
  ticket: string
  setTicket: (t: string) => void
  prefix: string
  linked: string
  title: string | null
  own: boolean
  setOwn: (o: boolean) => void
  dir: string | null
  onClosed: () => void
}) {
  const [open, setOpen] = useState(false)
  // A worktree needs a repo: with "No folder" the session runs in the projects folder itself.
  const can = !!linked && !!dir
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        // The project's prefix is typed in already; left as it is, it links nothing.
        if (o && !ticket) setTicket(prefix)
        if (!o && !linked) setTicket('')
      }}
    >
      <Hint label={linked ? (title ?? linked) : null}>
        <Popover.Trigger aria-label="Ticket" className={chipClass}>
          <Ticket size={13} className={['shrink-0', linked ? 'text-brand' : 'text-fg-3'].join(' ')} />
          <span className={['truncate', linked ? 'font-mono text-fg' : ''].join(' ')}>{linked || 'Link ticket'}</span>
          <ChevronDown size={12} className="ml-auto shrink-0 text-fg-3" />
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            onClosed()
          }}
          className={[panel, 'w-[320px] p-3'].join(' ')}
        >
          <input
            autoFocus
            onFocus={(e) => {
              const el = e.currentTarget
              requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length))
            }}
            value={ticket}
            onChange={(e) => setTicket(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), setOpen(false), onClosed())}
            placeholder="PROJ-123"
            aria-label="Ticket key"
            className="h-8 w-full rounded-lg border border-line bg-surface-2/60 px-2.5 font-mono text-[12.5px] text-fg outline-none placeholder:text-fg-3 focus:border-[var(--ring)]"
          />
          <div className="mt-2 h-[34px] text-[12px] leading-[17px] text-fg-3">
            <span className="line-clamp-2">{linked ? (title ?? 'Not on the board; the key names the session.') : 'A ticket key like PROJ-123.'}</span>
          </div>
          <label
            className={[
              'mt-1 flex items-start gap-2.5 rounded-lg border border-line px-2.5 py-2',
              can ? 'cursor-pointer' : 'pointer-events-none opacity-50'
            ].join(' ')}
          >
            <input type="checkbox" checked={own && !!dir} disabled={!can} onChange={(e) => setOwn(e.target.checked)} className="mt-[3px] accent-[var(--accent)]" />
            <span className="min-w-0">
              <span className="block text-[12.5px] text-fg">Own worktree{linked ? ` for ${linked}` : ''}</span>
              <span className="block truncate font-mono text-[11px] text-fg-3">
                {linked && dir
                  ? `${base(dir)}-${linked.toLowerCase().replace(/-/g, '')}-wt · ${branchFor(linked, title)}`
                  : linked
                    ? 'needs a repo: pick a folder first'
                    : 'next to the repo, on its own branch'}
              </span>
            </span>
          </label>
          {linked && (
            <button
              type="button"
              onClick={() => (setTicket(''), setOpen(false))}
              className="mt-2 h-7 w-full rounded-lg text-[12px] text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg-2"
            >
              Unlink ticket
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
