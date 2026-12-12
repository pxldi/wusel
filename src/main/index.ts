import type { CodexAccountStatus } from '../../shared/setup.ts'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  protocol,
  shell
} from 'electron'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type WebSocket from 'ws'
import type { AppInfo, Boot, NotifyPrefs, ThemeMode, WindowPrefs, WindowState } from '../../shared/app'
import { RingGap, ringFor } from '../../shared/held.mts'
import { blockedBody, endedBlocked } from '../../shared/blocked.mts'
import { notifyPrefs, setNotifyPrefs } from './notify-prefs'
import type { AccountChoice, AgentInfo, DaemonConfig, DaemonEvent, Session, StartRequest } from '../../shared/protocol'
import type { Project } from '../../shared/projects.mts'
import type { UndoStep } from '../../shared/protocol'
import { type AccountUsage, DEFAULT_ACCOUNTS } from '../../shared/accounts.mts'
import { api, ensureDaemon, followEvents, SOCKET, socket } from './daemon-client'
import { listAgyCommands, listCommands } from './commands'
import { missingDirs, noFolder, otherFolders, pickerStart } from './repos.mts'
import { demoUsage, UsagePoller } from './usage.mts'
import { DEMO } from './jira/demo'
import { boardTickets, checkTicketBrief, dailyTickets, onWindowFocus, openInApp, setupBoard, startTicketSession, stopBoard } from './board'
import { keyringName, listening, migrateFromAgentdash, migrateFromWusel, oldAppRunning, oldSocket, renamePairs } from '../../shared/migrate.mts'
import { baseDirs, cacheDir, configDir, stateDir } from '../../shared/paths.mts'
import { APP_NAME } from '../../shared/brand.mts'
import { codexDesktopLink } from '../../shared/codex-desktop.mts'
import { appEnv } from '../../shared/env.mts'
import { loopbackLogin, revoke } from '../../shared/quest-oauth.mts'
import type { McpConnection } from '../../shared/setup'
import { openBrowser } from './browser'
import { appsChanged, closePagesOf, hideAllPages, setupPages } from './pages'
import { normalizeApps, type WebApp } from '../../shared/webapps.mts'
import { checkAgents, claudeDirs, env as setupEnv, roots as setupRoots, setNoFolder, setRoots } from './setup.mts'
import { changes, defaultTextApp, editorCommand, locate, Mentions, readRef, Trees, type Where } from './files.mts'
import { adapterOf, findRepo, hgWorktree, isNode, rangeChanges, type Repo, repoText, resolveRange, revisions } from '../../shared/vcs.mts'
import { ReviewStore } from '../../shared/review-store.mts'
import { SessionMirror, unknownSession } from '../../shared/session-mirror.mts'
import { checkRoot, repoChoices } from './repo-choices.mts'
import { setupForge } from './forge'
import type { HeldReview, RangePick, Review } from '../../shared/review.mts'
import { ReviewOutbox } from '../../shared/review-outbox.mts'
import { setupReviewQueue } from './review-queue.mts'
import { localDictationSetup, transcribeDictation } from './local-dictation.mts'

const DATA = stateDir()
const STATE = join(DATA, 'app.json')
const BG = { light: '#f6f6f7', dark: '#0c0d0f' }

let win: BrowserWindow | null = null
let state: { theme: ThemeMode; bounds?: Electron.Rectangle; zoom?: number; notify?: NotifyPrefs; apps?: WebApp[]; localVoiceModel?: string } = { theme: 'system' }
/** The pinned web apps (Settings → Web apps), the presets first. */
let webApps: WebApp[] = normalizeApps([])
let daemonError: string | null = null
let transcribing: { id: string; abort: AbortController } | null = null
let microphone: { id: string; until: number } | null = null
const microphoneArmed = (): boolean => microphone !== null && microphone.until > Date.now()
const recordingId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
const attached = new Map<string, WebSocket>()
/** The daemon's sessions as this app knows them; a removed one cannot come back (see shared/session-mirror.mts). */
const mirror = new SessionMirror()
const known = mirror.known

/** `--session=<id>` (Electron may reorder argv, so the value travels inside the switch). */
const focusArg = (argv: string[]): string | null =>
  argv.find((a) => a.startsWith('--session='))?.slice('--session='.length) || null
let pendingFocus = focusArg(process.argv)

// The folders of the app's old names move over before Electron opens its own (Local Storage, cookies …), unless
// the old app still has them open. The state folder waits while the old daemon still writes to it.
const oldAppUp = oldAppRunning(renamePairs(baseDirs()).config[0])
if (!oldAppUp) {
  try {
    migrateFromWusel({ holdState: listening(oldSocket()) })
    migrateFromAgentdash()
  } catch (e) {
    console.error(`larp: moving the old folders failed: ${(e as Error).message}`)
  }
}
// Electron's own data lives in the config folder, whatever the app's name.
app.setPath('userData', configDir())
// safeStorage finds its key in the keyring under the app's name at startup. An install that came from LARP
// made that key as "wusel", so the name stays that until Electron has read it; the window, notifications and
// WM_CLASS get the real name once the app is ready.
app.setName(keyringName(configDir(), APP_NAME))

if (oldAppUp) {
  void app.whenReady().then(() => {
    dialog.showErrorBox(APP_NAME, `wusel is still running. Quit it, then start ${APP_NAME} again: it moves wusel's data over on its first start.`)
    app.quit()
  })
} else if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', (_e, argv) => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  const id = focusArg(argv)
  if (id) win.webContents.send('focus', id)
})

// Local pictures (paths in Claude's answers) load through adfile:///abs/path.png; only image and video files.
protocol.registerSchemesAsPrivileged([{ scheme: 'adfile', privileges: { secure: true, supportFetchAPI: true, stream: true } }])
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.avif'])
/** Videos a session attached as a result (attach_result) play through adfile too. */
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv'])
const IMAGES = join(DATA, 'images')

if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform-hint', 'auto')

async function saveState(): Promise<void> {
  await mkdir(DATA, { recursive: true })
  await writeFile(STATE, JSON.stringify(state))
}

const send = (channel: string, ...args: unknown[]): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

/** At most one "your turn" per session a minute; looking at the app starts afresh. */
const ringGap = new RingGap()

/**
 * Tell me when a session needs me and I'm not looking at the app. A turn that ended while its helpers or
 * background agents work on is no "your turn" yet, and neither is one a background event started (see ringFor).
 */
function notify(prev: Session | undefined, s: Session): void {
  const prefs = notifyPrefs()
  const kind = ringFor(prev, s, prefs.wakeups)
  // The manager's turn ends after every update it gets: only a prompt waiting on it rings.
  if (!kind || (s.manager && kind !== 'attention') || !prefs[kind] || win?.isFocused()) return
  if (!ringGap.take(s.id, kind, Date.now())) return
  const blocked = kind === 'waiting' ? endedBlocked(s) : null
  desktop(
    s.id,
    `${s.key ?? s.name} · ${kind === 'attention' ? 'needs you' : 'your turn'}`,
    (kind === 'attention' && s.ask
      ? [s.ask.title, s.ask.question, s.ask.detail].filter(Boolean).join('\n')
      : kind === 'attention' && s.asking?.gate
        ? `Gate "${s.asking.gate}": ${s.asking.question}`
        : blocked
        ? blockedBody(blocked)
        : s.last?.text) || s.dir.replace(homedir(), '~')
  )
}

/** A desktop notification about a session, only while I am not looking at the app; a click shows that session. */
function desktop(id: string, title: string, body: string): void {
  if (win?.isFocused() || !Notification.isSupported()) return
  const n = new Notification({ silent: !notifyPrefs().sound, title, body, icon: join(__dirname, '../../build/larp.png') })
  n.on('click', () => {
    win?.show()
    win?.focus()
    send('focus', id)
  })
  n.show()
}

/**
 * What a session's tool did (open_view, notify), for the window. An important notification also goes to the desktop,
 * under the "needs you" choice in Settings → Notifications; info stays in the app (shared/session-tools.mts).
 */
function toolEvent(e: Extract<DaemonEvent, { type: 'session-tool' }>): void {
  send('session-tool', e)
  const ev = e.event
  if (ev.tool !== 'notify' || ev.level !== 'important' || !notifyPrefs().attention) return
  const s = known.get(e.session)
  desktop(e.session, s ? `${s.key ?? s.name} · needs you` : APP_NAME, ev.text)
}

/** Ctrl+Q and the app's zoom keys. The side panel's pages pass their keys here too. True when it took one. */
function appKey(input: Electron.Input): boolean {
  if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return false
  if (input.key === 'q') {
    win?.close()
    return true
  }
  const z = state.zoom ?? 1.2
  const next = input.key === '+' || input.key === '=' ? z + 0.1 : input.key === '-' ? z - 0.1 : input.key === '0' ? 1.2 : null
  if (next == null) return false
  state.zoom = Math.round(Math.min(1.8, Math.max(0.8, next)) * 100) / 100
  win?.webContents.setZoomFactor(state.zoom)
  void saveState()
  return true
}

/**
 * When the user left (the window lost focus, the screen locked or the machine slept) and came back. The daemon
 * decides whether that earns the manager's away brief (long enough, something happened); the app only reports.
 */
const away = {
  since: null as number | null,
  leave(): void {
    this.since ??= Date.now()
  },
  back(): void {
    const since = this.since
    this.since = null
    if (since == null || Date.now() - since < 60_000) return
    void api('POST', '/manager/away', { since }).catch(() => {})
  }
}
app.whenReady().then(() => {
  powerMonitor.on('lock-screen', () => away.leave())
  powerMonitor.on('suspend', () => away.leave())
  powerMonitor.on('unlock-screen', () => win?.isFocused() && away.back())
  powerMonitor.on('resume', () => win?.isFocused() && away.back())
})

function createWindow(): void {
  const dark = state.theme === 'dark' || (state.theme === 'system' && nativeTheme.shouldUseDarkColors)
  win = new BrowserWindow({
    width: state.bounds?.width ?? 1500,
    height: state.bounds?.height ?? 940,
    minWidth: 760,
    minHeight: 480,
    show: false,
    frame: false,
    backgroundColor: dark ? BG.dark : BG.light,
    title: APP_NAME,
    icon: join(__dirname, '../../build/larp.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      spellcheck: false,
      zoomFactor: state.zoom ?? 1.2
    }
  })
  const desktop = win.webContents
  desktop.session.setPermissionRequestHandler((wc, permission, respond, details) => {
    respond(permission === 'media' && wc === desktop && details.isMainFrame && 'mediaTypes' in details
      && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio' && microphoneArmed())
  })
  desktop.session.setPermissionCheckHandler((wc, permission, _origin, details) =>
    permission === 'media' && wc === desktop && details.isMainFrame && details.mediaType === 'audio' && microphoneArmed())
  desktop.on('destroyed', () => {
    microphone = null
    transcribing?.abort.abort()
  })
  win.once('ready-to-show', () => win?.show())
  win.on('focus', onWindowFocus)
  // The manager's away brief: the window lost focus (or the screen locked) and came back.
  win.on('blur', () => away.leave())
  win.on('focus', () => {
    away.back()
    ringGap.reset()
  })
  win.on('close', () => {
    if (win) state.bounds = win.getBounds()
    void saveState()
  })
  win.on('closed', () => (win = null))
  // The title bar draws the maximize button: tell it whenever the window changes how it fills the screen.
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const)
    win.on(ev as 'maximize', () => win?.webContents.send('win:state', windowState()))
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Jira and Confluence of my site never go to the browser; the app shows them.
    if (!openInApp(url) && /^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // The side panel's pages are views over this page; a reload of it leaves nobody to place them.
  win.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) hideAllPages()
  })
  win.webContents.on('did-finish-load', () => win?.webContents.setZoomFactor(state.zoom ?? 1.2))
  win.webContents.on('before-input-event', (e, input) => {
    if (appKey(input)) e.preventDefault()
  })
  // The renderer cannot read env vars: LARP_INTRO=1 replays the first-start intro, demo gets the loader.
  const query: Record<string, string> = {}
  if (appEnv('INTRO') === '1') query.intro = '1'
  if (DEMO) query.demo = '1'
  if (process.env.ELECTRON_RENDERER_URL)
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}?${new URLSearchParams(query)}`)
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { query })
}

/** The daemon does not know this session (any more): every window and store here lets go of it. */
function drop(id: string): void {
  mirror.forget(id)
  mentions.forget(id)
  trees.forget(id)
  closePagesOf(id)
  send('removed', id)
}
/** Line up with the daemon's own list: a removal this app missed (it was away, or the event got lost) is done now. */
async function resync(): Promise<Session[]> {
  const before = mirror.snapshot()
  const list = await api<Session[]>('GET', '/sessions')
  for (const id of mirror.sync(list, before)) drop(id)
  return [...known.values()]
}
/**
 * A call about one session. The daemon's 404 "no such session" means the entry here is stale: it goes from every
 * window, and `gone` says what the caller gets instead (an Error is thrown, anything else is returned).
 */
async function onSession<T, G>(id: string, call: () => Promise<T>, gone: () => G): Promise<T | Exclude<G, Error>> {
  try {
    return await call()
  } catch (e) {
    if (!unknownSession(e)) throw e
    drop(id)
    const r = gone()
    if (r instanceof Error) throw r
    return r as Exclude<G, Error>
  }
}
const goneError = (): Error => new Error('This session no longer exists in the daemon (removed elsewhere). It is gone from the list now.')

ipcMain.handle('boot', async (): Promise<Boot> => {
  let sessions: Session[] = []
  let up = true
  try {
    sessions = await resync()
  } catch (e) {
    up = false
    daemonError = daemonError ?? (e as Error).message
  }
  const focus = pendingFocus
  pendingFocus = null
  // A daemon from before projects has no list: none then.
  const projects = up ? await api<Project[]>('GET', '/projects').catch(() => []) : []
  return { theme: state.theme, sessions, projects, error: sessions.length ? null : daemonError, focus, up }
})
ipcMain.handle('start', (_e, req: StartRequest) => startTicketSession(req))
ipcMain.handle('check', (_e, req: StartRequest) => checkTicketBrief(req))
ipcMain.handle('resume', (_e, id: string, cols: number, rows: number) =>
  onSession(id, () => api<Session>('POST', `/sessions/${encodeURIComponent(id)}/resume`, { cols, rows }), goneError)
)
// Stopping a session the daemon does not have: it is stopped, and its entry goes.
ipcMain.handle('kill', (_e, id: string) => onSession(id, () => api('POST', `/sessions/${encodeURIComponent(id)}/kill`), () => null))
ipcMain.handle('restart', (_e, id: string) => onSession(id, () => api('POST', `/sessions/${encodeURIComponent(id)}/restart`), goneError))
ipcMain.handle('config', () => api('GET', '/config'))
ipcMain.handle('set-config', (_e, c: Record<string, unknown>) => api('PATCH', '/config', c))
// Removing or archiving a session the daemon no longer has: it is gone already, so the entry goes without an error.
// remove: true when the daemon removed it, false when only the stale entry went.
ipcMain.handle('remove', (_e, id: string, worktree: boolean) =>
  onSession(
    id,
    () => api('DELETE', `/sessions/${encodeURIComponent(id)}${worktree ? '?worktree=1' : ''}`).then(() => true),
    () => false
  )
)
ipcMain.handle('archive', (_e, id: string, on: boolean, helpers: boolean) =>
  onSession(id, () => api<Session>('PATCH', `/sessions/${encodeURIComponent(id)}`, { archived: !!on, helpers: !!helpers }), () => null)
)
ipcMain.handle('archive-helpers', (_e, id: string) => api('POST', `/sessions/${encodeURIComponent(id)}/archive-helpers`))
// Helpers: the app acts for the user (no x-larp-caller), so the daemon notes a gate opened here as the user's.
const sid = (id: string): string => `/sessions/${encodeURIComponent(id)}`
ipcMain.handle('open-gate', (_e, id: string, gate: string, words: string) => api('POST', `${sid(id)}/open-gate`, { gate, words }))
ipcMain.handle('hold-gate', (_e, id: string, gate: string, words: string) => api('POST', `${sid(id)}/hold-gate`, { gate, words }))
ipcMain.handle('facts', (_e, id: string) => api('GET', `${sid(id)}/facts`))
ipcMain.handle('message-helper', (_e, id: string, text: string) => api('POST', `${sid(id)}/answer`, { text, mode: 'message' }))
ipcMain.handle('archive-helper', (_e, id: string, force: boolean, reason: string) =>
  api('POST', `${sid(id)}/archive-helper`, { force: !!force, reason: String(reason ?? '') })
)
// The session tools' lists (shared/session-tools.mts): results with whether their files are still there; the user's
// dismiss.
ipcMain.handle('tool-results', (_e, id: string) => api('GET', `${sid(id)}/results`))
ipcMain.handle('tool-drop', (_e, id: string, what: string, item: string) => {
  if (!['results', 'proposals'].includes(what)) throw new Error(`not a list: ${what}`)
  return api('DELETE', `${sid(id)}/${what}/${encodeURIComponent(item)}`)
})
// The review queue and the end-of-day report (src/main/review-queue.mts).
setupReviewQueue()
// The manager (daemon/manager.mts): the app acts for the user.
ipcMain.handle('manager-brief', () => api('POST', '/manager/brief'))
ipcMain.handle('manager-actions', () => api('GET', '/manager/actions'))
ipcMain.handle('manager-undo', (_e, id: string) => api('POST', `/manager/actions/${encodeURIComponent(String(id))}/undo`))
// Auto model choice: the escalation card's buttons and the history table in Settings.
ipcMain.handle('escalate', (_e, id: string, action: string) => {
  if (!['apply', 'dismiss', 'undo'].includes(action)) throw new Error(`not an escalation action: ${action}`)
  return api('POST', `${sid(id)}/escalate`, { action })
})
ipcMain.handle('model-stats', () => api('GET', '/models'))
ipcMain.handle('manager-costs', (_e, days: number) => api('GET', `/manager/costs/${Math.max(1, Math.min(31, Math.round(Number(days) || 7)))}`))
ipcMain.handle('manager-away-dismiss', () => api('DELETE', '/manager/away'))
ipcMain.handle('manager-pause', (_e, paused: unknown) => api('POST', '/manager/auto/pause', { paused: paused === true }))
ipcMain.handle('manager-daily', (_e, refresh: unknown) => api('POST', '/manager/daily', { tickets: dailyTickets(), refresh: refresh === true }))
ipcMain.handle('manager-daily-plan', () => api('POST', '/manager/daily/plan'))
ipcMain.handle('manager-daily-read', () => api('GET', '/manager/daily'))
ipcMain.handle('manager-soul', () => api('GET', '/manager/soul'))
ipcMain.handle('manager-soul-save', (_e, text: unknown) => api('PUT', '/manager/soul', { text: String(text) }))
ipcMain.handle('manager-soul-open', async () => {
  const { path } = await api<{ path: string }>('POST', '/manager/soul/file')
  const err = await shell.openPath(path)
  if (err) throw new Error(err)
})
ipcMain.handle('proposal-run', (_e, id: string) => api('POST', `/manager/proposals/${encodeURIComponent(id)}/run`))
ipcMain.handle('say', (_e, id: string, text: string, images?: string[], queue?: boolean) =>
  api('POST', `/sessions/${encodeURIComponent(id)}/send`, { text, images, queue }))
ipcMain.handle('interrupt', (_e, id: string) => api('POST', `/sessions/${encodeURIComponent(id)}/interrupt`))
ipcMain.handle('codex-approval', (_e, id: string, approval: string, decision: unknown) =>
  api('POST', `/sessions/${encodeURIComponent(id)}/codex-approval`, { id: approval, decision }))
ipcMain.handle('codex-compact', (_e, id: string) => api('POST', `/sessions/${encodeURIComponent(id)}/codex-compact`))
ipcMain.handle('codex-models', (_e, profile: string | null, session?: string) =>
  api('GET', session ? `/sessions/${encodeURIComponent(session)}/codex-models`
    : `/agents/codex/models${profile ? `?profile=${encodeURIComponent(profile)}` : ''}`))
ipcMain.handle('codex-account', (_e, profile: string, fresh = false) =>
  api<CodexAccountStatus>('GET', `/agents/codex/account?profile=${encodeURIComponent(profile)}&fresh=${fresh ? '1' : '0'}`))
ipcMain.handle('codex-background-start', (_e, session: string, command: string) =>
  api('POST', `/sessions/${encodeURIComponent(session)}/codex-background-start`, { command }))
ipcMain.handle('codex-background', (_e, session: string, itemId: string, processId: string) =>
  api('POST', `/sessions/${encodeURIComponent(session)}/codex-background`, { itemId, processId }))
ipcMain.handle('codex-child', (_e, session: string, id: string, turnId: string, action: unknown) =>
  api('POST', `/sessions/${encodeURIComponent(session)}/codex-child`, { id, turnId, action }))
ipcMain.handle('codex-model', (_e, id: string, model: string, effort: string | null) =>
  api('PATCH', `/sessions/${encodeURIComponent(id)}/codex-model`, { model, effort }))
ipcMain.handle('review-blocks', (_e, id: string) => api('POST', `/sessions/${encodeURIComponent(id)}/review-blocks`, {}))
ipcMain.handle('voice', (_e, id: string, action: string) => api('POST', `${sid(id)}/voice`, { action }))
ipcMain.handle('voice-check', (_e, id: string) => api('GET', `${sid(id)}/voice`))
ipcMain.handle('local-voice-check', async () => {
  const { voice } = await api<DaemonConfig>('GET', '/config')
  return { show: voice === true, reason: voice ? (await localDictationSetup(state.localVoiceModel)).reason : null }
})
ipcMain.handle('local-voice-setup', async (e, action: unknown) => {
  if (!win || e.senderFrame !== win.webContents.mainFrame) throw new Error('Dictation settings need the LARP window.')
  if (action === 'choose') {
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose a Whisper model',
      properties: ['openFile'],
      filters: [{ name: 'Whisper model', extensions: ['bin'] }],
      defaultPath: state.localVoiceModel ?? homedir()
    })
    if (!picked.canceled && picked.filePaths[0]) {
      state.localVoiceModel = picked.filePaths[0]
      await saveState()
    }
  } else if (action === 'remove') {
    delete state.localVoiceModel
    await saveState()
  }
  return { model: state.localVoiceModel ?? null, reason: (await localDictationSetup(state.localVoiceModel)).reason }
})
ipcMain.handle('local-voice-capture', async (e, id: unknown) => {
  if (!win || e.senderFrame !== win.webContents.mainFrame || !recordingId(id)) throw new Error('Dictation needs the LARP window.')
  const { voice } = await api<DaemonConfig>('GET', '/config')
  if (!voice) throw new Error('Enable Voice dictation in Settings → Agents.')
  const { reason } = await localDictationSetup(state.localVoiceModel)
  if (reason) throw new Error(reason)
  microphone = { id, until: Date.now() + 30_000 }
})
ipcMain.on('local-voice-capture-ended', (e, id: unknown) => {
  if (win && e.senderFrame === win.webContents.mainFrame && microphone?.id === id) microphone = null
})
ipcMain.handle('local-voice-transcribe', async (e, id: unknown, bytes: unknown) => {
  if (!win || e.senderFrame !== win.webContents.mainFrame || !recordingId(id)) {
    throw new Error('Dictation needs the LARP window.')
  }
  if (transcribing) throw new Error('LARP is already transcribing a recording.')
  const current = { id, abort: new AbortController() }
  transcribing = current
  try {
    const { voice } = await api<DaemonConfig>('GET', '/config')
    if (!voice) throw new Error('Enable Voice dictation in Settings → Agents.')
    const setup = await localDictationSetup(state.localVoiceModel)
    if (setup.reason !== null) throw new Error(setup.reason)
    return await transcribeDictation(setup, bytes, current.abort.signal)
  } finally {
    if (transcribing === current) transcribing = null
  }
})
ipcMain.on('local-voice-cancel', (e, id: unknown) => {
  if (!win || e.senderFrame !== win.webContents.mainFrame) return
  if (microphone?.id === id) microphone = null
  if (transcribing?.id === id) transcribing?.abort.abort()
})
// Projects (shared/projects.mts): the daemon keeps the list; changes come back to every window as a `projects` event.
ipcMain.handle('projects', () => api<Project[]>('GET', '/projects'))
ipcMain.handle('add-project', (_e, p: Record<string, unknown>) => api<Project>('POST', '/projects', p))
ipcMain.handle('update-project', (_e, id: string, patch: Record<string, unknown>) => api<Project>('PATCH', `/projects/${encodeURIComponent(id)}`, patch))
ipcMain.handle('order-projects', (_e, ids: string[]) => api<Project[]>('POST', '/projects/order', { ids }))
ipcMain.handle('remove-project', (_e, id: string) => api('DELETE', `/projects/${encodeURIComponent(id)}`))
// Topic groups: only their own routes.
ipcMain.handle('group-call', (_e, method: string, path: string, body?: Record<string, unknown>) => {
  if (!/^\/projects\/[^/]+\/(groups(\/[^/]+)?|move)$/.test(path) || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error(`not a group call: ${method} ${path}`)
  return api(method, path, body)
})
// The undo of a change a session made (project-change): only project calls and a session's project.
ipcMain.handle('undo-project-change', async (_e, steps: UndoStep[]) => {
  for (const st of steps) {
    const ok =
      (st.path.startsWith('/projects') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(st.method)) ||
      (/^\/sessions\/[^/]+$/.test(st.path) && st.method === 'PATCH' && Object.keys(st.body ?? {}).join() === 'project')
    if (!ok) throw new Error(`not an undo step: ${st.method} ${st.path}`)
    await api(st.method, st.path, st.body)
  }
})
ipcMain.handle('set-project', (_e, id: string, project: string | null) =>
  onSession(id, () => api<Session>('PATCH', `/sessions/${encodeURIComponent(id)}`, { project }), () => null)
)
ipcMain.handle('rename', (_e, id: string, name: string, key: string | null) =>
  onSession(id, () => api<Session>('PATCH', `/sessions/${encodeURIComponent(id)}`, { name, key }), goneError)
)
/** Sizes asked for while the attach socket was still connecting; sent once it is open. */
const pendingSize = new Map<string, { cols: number; rows: number }>()
const sendIfOpen = (id: string, frame: unknown): boolean => {
  const ws = attached.get(id)
  if (!ws || ws.readyState !== ws.OPEN) return false
  ws.send(JSON.stringify(frame))
  return true
}
ipcMain.handle('attach', (_e, id: string, cols: number, rows: number) => {
  attached.get(id)?.close()
  return new Promise<void>((ok, fail) => {
    const ws = socket(`/sessions/${encodeURIComponent(id)}/attach?cols=${cols}&rows=${rows}`)
    attached.set(id, ws)
    ws.on('open', () => {
      const size = pendingSize.get(id)
      pendingSize.delete(id)
      if (size) ws.send(JSON.stringify({ t: 'resize', ...size }))
      ok()
    })
    ws.on('message', (d) => send('data', id, String(d)))
    ws.on('close', (_code, reason) => {
      if (attached.get(id) === ws) attached.delete(id)
      // The daemon has no such session (daemon.mts closes with 4004): a stale entry, gone from the list now.
      if (String(reason) === 'no such session') drop(id)
      send('detached', id, String(reason))
    })
    ws.on('error', (e) => fail(e))
  })
})
ipcMain.handle('detach', (_e, id: string) => {
  attached.get(id)?.close()
  attached.delete(id)
})
ipcMain.on('input', (_e, id: string, data: string) => sendIfOpen(id, { t: 'in', d: data }))
ipcMain.on('resize', (_e, id: string, cols: number, rows: number) => {
  if (!sendIfOpen(id, { t: 'resize', cols, rows })) pendingSize.set(id, { cols, rows })
})
const following = new Map<string, WebSocket>()
ipcMain.handle('follow', (_e, id: string) => {
  following.get(id)?.close()
  // "<session>/agent/<agentId>": one subagent's own transcript.
  const [sid, , agent] = id.split('/')
  const ws = socket(
    agent
      ? `/sessions/${encodeURIComponent(sid)}/agents/${encodeURIComponent(agent)}/transcript`
      : `/sessions/${encodeURIComponent(id)}/transcript`
  )
  following.set(id, ws)
  ws.on('message', (d) => {
    const items = JSON.parse(String(d)) as { k: string; text?: unknown; args?: unknown }[]
    noteMentions(sid, items)
    send('transcript', id, items)
  })
  ws.on('close', (_code, reason) => {
    if (following.get(id) === ws) following.delete(id)
    if (!agent && String(reason) === 'no such session') drop(sid)
  })
  ws.on('error', () => ws.close())
})
ipcMain.handle('unfollow', (_e, id: string) => {
  following.get(id)?.close()
  following.delete(id)
})
// ---- The side panel's files: reads go through the path checks in files.mts, never straight from the renderer.
const mentions = new Mentions()
function noteMentions(id: string, items: { k: string; text?: unknown; args?: unknown }[]): void {
  const s = known.get(id)
  if (!s || !Array.isArray(items)) return
  const bases = [...new Set([s.cwd, s.worktree?.path, s.dir].filter((d): d is string => !!d))]
  for (const it of items) mentions.note(id, it, bases, homedir())
}
function whereOf(id: string): Where {
  const s = known.get(String(id))
  if (!s) throw new Error('Unknown session')
  const roots = [...new Set([s.dir, s.worktree?.path].filter((d): d is string => !!d))]
  return { roots, cwd: s.cwd ?? s.dir, home: homedir(), mentioned: (abs) => mentions.has(s.id, abs) }
}
ipcMain.handle('files:read', (_e, id: string, ref: string) => readRef(whereOf(id), String(ref)))
ipcMain.handle('files:media', async (_e, id: string, ref: string) => {
  const at = await locate(whereOf(id), String(ref))
  if (!at.ok || !at.real) return null
  const ext = extname(at.real).toLowerCase()
  if (!(IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext)) || !(await stat(at.real).catch(() => null))?.isFile()) return null
  return pathToFileURL(at.real).href.replace(/^file:/, 'adfile:')
})
ipcMain.handle('files:reveal', async (_e, id: string, ref: string) => {
  const at = await locate(whereOf(id), String(ref))
  if (!at.ok || !at.real) throw new Error(at.ok ? 'No such file' : 'This file is outside the session’s folder')
  shell.showItemInFolder(at.real)
})
/** The folder Changes shows for a session: a repository picked in its head, else the session's own folder. */
async function changesDir(id: string, root: unknown): Promise<string> {
  const s = known.get(String(id))
  if (!s) throw new Error('Unknown session')
  return root == null ? (s.worktree?.path ?? s.dir) : checkRoot(root)
}
ipcMain.handle('files:changes', async (_e, id: string, root: unknown) => {
  const dir = await changesDir(id, root)
  const repo = await findRepo(dir)
  return repo?.vcs === 'hg' ? hgWorktree(repo) : changes(dir)
})
// ---- Commit ranges and reviews. The repository is the session's, or one picked in the Changes head (a folder
// checkRoot accepts); the renderer names only full hashes main handed out, or text that resolveRange checks
// before any VCS sees it. Every command is read only.
async function repoOf(id: string, root?: unknown): Promise<Repo> {
  const repo = await findRepo(await changesDir(id, root))
  if (!repo) throw new Error('Not a git or Mercurial repository.')
  return repo
}
ipcMain.handle('files:diff', async (_e, id: string, from: unknown, to: unknown, root: unknown) => {
  if (!isNode(from) || (to !== null && !isNode(to))) throw new Error('Not a commit')
  return rangeChanges(await repoOf(id, root), from, to)
})
ipcMain.handle('files:revisions', async (_e, id: string, root: unknown) => revisions(await repoOf(id, root).catch(() => null)))
ipcMain.handle('files:resolve', async (_e, id: string, pick: RangePick, root: unknown) => {
  try {
    return await resolveRange(await repoOf(id, root), pick)
  } catch (e) {
    return { error: (e as Error).message }
  }
})
ipcMain.handle('files:commits', async (_e, id: string, from: unknown, to: unknown, root: unknown) => {
  if (!isNode(from) || (to !== null && !isNode(to))) throw new Error('Not a commit')
  const repo = await repoOf(id, root)
  return adapterOf(repo).commits(repo, from, to)
})
ipcMain.handle('files:show', async (_e, id: string, node: unknown, path: unknown, root: unknown) => {
  if (!isNode(node) || typeof path !== 'string' || !path || path.startsWith('-') || /[\0\n]/.test(path)) throw new Error('Not a file at a commit')
  const repo = await repoOf(id, root)
  return adapterOf(repo).show(repo, node, path)
})
ipcMain.handle('files:text', async (_e, id: string, path: unknown, root: unknown) => repoText(await repoOf(id, root), String(path)))
ipcMain.handle('files:repos', (_e, id: string) => {
  const s = known.get(String(id))
  if (!s) throw new Error('Unknown session')
  return repoChoices({ dir: s.worktree?.path ?? s.dir, more: [s.dir, s.cwd], configDir: s.configDir ?? null })
})
ipcMain.handle('files:pick-repo', async () => {
  if (!win) return null
  const r = await dialog.showOpenDialog(win, { title: 'A repository to review', defaultPath: await pickerStart(), properties: ['openDirectory'] })
  return r.canceled ? null : (r.filePaths[0] ?? null)
})
const reviews = new ReviewStore(join(DATA, 'reviews'))
// A session's LARP MCP server writes reviews too (review_reply, review_show): the panel hears of those here.
reviews.watch((session) => send('reviews', session))
ipcMain.handle('reviews:list', (_e, session: string) => reviews.list(String(session)))
ipcMain.handle('reviews:put', async (_e, review: Review) => {
  if (!known.has(review?.session)) throw new Error('Unknown session')
  await reviews.put(review)
  send('reviews', review.session)
})
ipcMain.handle('reviews:remove', async (_e, session: string, id: string) => {
  await reviews.remove(String(session), String(id))
  send('reviews', String(session))
})
// Send review: typed into the session at once, or held until no prompt waits there (shared/review-outbox.mts).
const outbox = new ReviewOutbox(join(DATA, 'review-outbox.json'), {
  session: (id) => known.get(id),
  review: async (session, id) => (await reviews.list(session)).find((r) => r.id === id),
  say: (id, text) => api('POST', `/sessions/${encodeURIComponent(id)}/send`, { text, unlessAsking: true }).then(() => {}),
  sent: async (session, id, ns, at) => {
    await reviews.update(session, id, (r) =>
      r ? { ...r, updated: at, comments: r.comments.map((c) => (ns.includes(c.n) ? { ...c, sent: at, status: 'open' as const, updated: at } : c)) } : undefined
    )
  },
  changed: (session) => send('reviews', session)
})
ipcMain.handle('reviews:send', (_e, h: Omit<HeldReview, 'at'>) => {
  if (!known.has(h?.session) || typeof h.review !== 'string' || !Array.isArray(h.ns)) throw new Error('Unknown session')
  return outbox.send({
    session: h.session,
    review: h.review,
    ns: h.ns.filter((n) => Number.isInteger(n)),
    followUp: h.followUp === true,
    ...(h.now && typeof h.now === 'object' ? { now: h.now } : {}),
    ...(typeof h.note === 'string' && h.note.trim() ? { note: h.note } : {})
  })
})
ipcMain.handle('reviews:held', (_e, session: string) => outbox.held(String(session)))
ipcMain.handle('reviews:cancel', (_e, session: string, id: string) => outbox.cancel(String(session), String(id)))
// The explorer lists the same folder Changes diffs; main keeps the file list, the renderer asks for folders.
const trees = new Trees()
function treeRoot(id: string): string {
  const s = known.get(String(id))
  if (!s) throw new Error('Unknown session')
  return s.worktree?.path ?? s.dir
}
ipcMain.handle('files:tree', (_e, id: string, dirs: unknown, fresh: unknown) =>
  trees.tree(String(id), treeRoot(id), Array.isArray(dirs) ? dirs.map(String) : [''], fresh === true)
)
ipcMain.handle('files:find', (_e, id: string, query: string, limit: number) => trees.find(String(id), treeRoot(id), String(query), Number(limit) || 500))
ipcMain.handle('files:open-editor', async (_e, id: string, ref: string, line: number | null) => {
  const at = await locate(whereOf(id), String(ref))
  if (!at.ok || !at.real) throw new Error(at.ok ? 'No such file' : 'This file is outside the session’s folder')
  const cmd = editorCommand(at.real, typeof line === 'number' ? line : null, process.env, await defaultTextApp())
  if (!cmd) {
    const err = await shell.openPath(at.real)
    if (err) throw new Error(err)
    return
  }
  await new Promise<void>((ok, fail) => {
    const child = spawn(cmd.cmd, cmd.args, { detached: true, stdio: 'ignore' })
    child.once('error', fail)
    child.once('spawn', () => {
      child.unref()
      ok()
    })
  })
})
setupForge(known)
ipcMain.handle('search', (_e, q: string) => api('GET', `/search?q=${encodeURIComponent(String(q))}`))
ipcMain.handle('folders:other', async (_e, seen: unknown, check: unknown) => ({
  other: await otherFolders(Array.isArray(seen) ? seen.slice(0, 200) : [], { skip: [app.getPath('userData')] }),
  missing: await missingDirs(Array.isArray(check) ? check.filter((d): d is string => typeof d === 'string').slice(0, 200) : [])
}))
ipcMain.handle('no-folder', () => noFolder())
// Usage per account: the last numbers right away, fresh ones through 'usage' when they arrive.
const USAGE_CACHE = join(cacheDir(), 'usage.json')
/** The readings behind the forecasts (percentages and times only), so a restart keeps the pace. */
const SAMPLES_CACHE = join(cacheDir(), 'usage-samples.json')
const usage = new UsagePoller(
  {
    // A daemon from before accounts has none in its config: then there is the one on ~/.claude.
    accounts: () => api<DaemonConfig>('GET', '/config').then((c) => c.accounts ?? DEFAULT_ACCOUNTS),
    readText: (p) => readFile(p, 'utf8').catch(() => null),
    fetch: (url, init) => fetch(url, init),
    home: homedir(),
    // An older daemon has no such route: then no Antigravity meter.
    agy: () => api<AccountUsage | null>('GET', '/agents/agy/usage'),
    codex: () => api<AccountUsage[]>('GET', '/agents/codex/quotas').catch((e) => {
      if (e?.status === 404) return api<AccountUsage | null>('GET', '/agents/codex/usage')
      throw e
    })
  },
  (u) => {
    send('usage', u)
    void mkdir(dirname(USAGE_CACHE), { recursive: true }).then(async () => {
      await writeFile(USAGE_CACHE, JSON.stringify(u))
      await writeFile(SAMPLES_CACHE, JSON.stringify(usage.samples()))
    })
    // The daemon picks helper accounts and warns the manager from these. An older daemon has no such route.
    void api('PUT', '/usage', { list: u }).catch(() => {})
  }
)
ipcMain.handle('usage', (): AccountUsage[] => {
  if (DEMO) return demoUsage()
  void usage.poll(true)
  return usage.list()
})
ipcMain.handle('accounts', (_e, dir?: string | null, key?: string | null) => {
  const q = new URLSearchParams()
  if (dir) q.set('dir', dir)
  if (key) q.set('key', key)
  return api<AccountChoice>('GET', `/accounts?${q}`)
})
// A daemon from before agy has no /agents: then only Claude Code.
ipcMain.handle('agents', () =>
  api<AgentInfo[]>('GET', '/agents').catch((): AgentInfo[] => [{ kind: 'claude', name: 'Claude Code', installed: true, models: [] }])
)
ipcMain.handle('tickets', () => boardTickets())

// ---- The setup steps.
const OLD_DAEMON = 'The running LARP daemon is older than this app. Restart it (systemctl --user restart larp) when no session is busy, then try again.'
const mcpApi = <T,>(method: string, body?: unknown): Promise<T> =>
  api<T>(method, '/quest-mcp', body).catch((e: Error) => {
    throw new Error(e.message === 'not found' ? OLD_DAEMON : e.message)
  })
// The app shows the rows at once and polls for agy's login, which takes seconds to ask.
ipcMain.handle('setup:agents', (_e, fresh: boolean) => checkAgents({
  ...setupEnv(),
  codex: (recheck) => api<CodexAccountStatus>('GET', `/agents/codex/account${recheck ? '?fresh=1' : ''}`)
}, !!fresh, false))
ipcMain.handle('setup:claude-dirs', () => claudeDirs(setupEnv()))
ipcMain.handle('setup:roots', () => setupRoots(setupEnv()))
ipcMain.handle('setup:set-roots', (_e, list: string[]) => setRoots(setupEnv(), Array.isArray(list) ? list.map(String) : []))
ipcMain.handle('setup:set-no-folder', (_e, path: unknown) => setNoFolder(setupEnv(), typeof path === 'string' ? path : null))
ipcMain.handle('setup:pick-root', async () => {
  if (!win) return null
  const r = await dialog.showOpenDialog(win, { title: 'A folder your repos are in', defaultPath: homedir(), properties: ['openDirectory'] })
  return r.canceled ? null : (r.filePaths[0] ?? null)
})
ipcMain.handle('setup:mcp', () => mcpApi<{ connection: McpConnection | null }>('GET').then((r) => r.connection))
ipcMain.handle('setup:mcp-login', async (_e, url: string) => {
  if (DEMO) throw new Error('Not in demo mode')
  await mcpApi('GET')
  const { grant, tokens } = await loopbackLogin({ url: String(url), name: `${APP_NAME} sessions`, open: openBrowser })
  try {
    return (await mcpApi<{ connection: McpConnection }>('PUT', { url: grant.url, grant, tokens })).connection
  } catch (e) {
    void revoke(grant)
    throw e
  }
})
ipcMain.handle('setup:mcp-token', async (_e, url: string, token: string) => {
  if (DEMO) throw new Error('Not in demo mode')
  return (await mcpApi<{ connection: McpConnection }>('PUT', { url: String(url), token: String(token) })).connection
})
ipcMain.handle('setup:mcp-off', () => mcpApi('DELETE'))
ipcMain.on('open-external', (_e, url: string) => {
  if (/^https:\/\//.test(url)) void shell.openExternal(url)
})
ipcMain.on('open-url', (_e, url: string) => {
  if (!openInApp(url) && /^https:\/\//.test(url)) void shell.openExternal(url)
})
ipcMain.handle('open-in-app', (_e, url: string) => openInApp(String(url)))
ipcMain.handle('open-codex-session', async (_e, id: string) => {
  const session = await api<Session>('GET', sid(id))
  const link = codexDesktopLink(session)
  if (!link) throw new Error('Open in Codex requires a stopped session on the default Codex profile.')
  await shell.openExternal(link).catch(() => {
    throw new Error('No desktop app could open the Codex link. You can copy the Codex resume command from the session menu.')
  })
})
ipcMain.on('copy', (_e, text: string) => clipboard.writeText(String(text)))
setupPages(
  () => win,
  appKey,
  (channel, f) => ipcMain.handle(channel, (_e, ...args) => (f as (...a: unknown[]) => unknown)(...args)),
  (channel, f) => ipcMain.on(channel, (_e, ...args) => (f as (...a: unknown[]) => void)(...args)),
  () => webApps
)
ipcMain.handle('webapps:list', () => webApps)
ipcMain.handle('webapps:save', async (_e, list: unknown) => {
  const before = webApps
  webApps = normalizeApps(list)
  appsChanged(before, webApps)
  state.apps = webApps
  await saveState()
  send('webapps', webApps)
  return webApps
})
ipcMain.handle('copy-image', async (_e, src: string) => {
  const img = src.startsWith('data:')
    ? nativeImage.createFromDataURL(src)
    : nativeImage.createFromPath(decodeURIComponent(new URL(src).pathname))
  if (!img.isEmpty())
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' }) })])
})
/** A pasted picture goes to a file; Claude Code attaches an image when its path is pasted in. */
ipcMain.handle('save-image', async (_e, bytes: Uint8Array, mime: string) => {
  const ext = { 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[mime] ?? 'png'
  await mkdir(IMAGES, { recursive: true })
  const path = join(IMAGES, `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}.${ext}`)
  await writeFile(path, Buffer.from(bytes))
  return path
})
ipcMain.handle('commands', async (_e, dir: string, agent?: string, session?: string) => {
  if (agent === 'codex') {
    const path = session ? `/sessions/${encodeURIComponent(session)}/codex-skills` : `/agents/codex/skills?dir=${encodeURIComponent(dir)}`
    const skills = await api<Awaited<ReturnType<typeof listCommands>>>('GET', path).catch(() => [])
    return [{ name: 'compact', description: 'Summarise the conversation to free context', source: 'built-in' }, ...skills]
  }
  return agent === 'agy' ? listAgyCommands(String(dir)) : listCommands(String(dir))
})
ipcMain.handle('pick-dir', async () => {
  if (!win) return null
  const r = await dialog.showOpenDialog(win, {
    title: 'Folder for the new session',
    defaultPath: await pickerStart(),
    properties: ['openDirectory']
  })
  return r.canceled ? null : (r.filePaths[0] ?? null)
})
// ---- The settings' About.
ipcMain.handle('app-info', async (): Promise<AppInfo> => {
  const daemon: AppInfo['daemon'] = { up: false, version: null, startedAt: null, socket: SOCKET }
  try {
    Object.assign(daemon, { up: true }, await api<{ version: string; startedAt: string }>('GET', '/version'))
  } catch (e) {
    // A daemon from before /version answers "not found"; one that is down does not answer at all.
    daemon.up = (e as Error).message === 'not found'
  }
  return { version: app.getVersion(), electron: process.versions.electron, daemon, configDir: configDir() }
})
ipcMain.on('open-config-dir', () => void shell.openPath(configDir()))
const windowPrefs = (): WindowPrefs => ({ zoom: state.zoom ?? 1.2, notify: notifyPrefs() })
ipcMain.handle('window-prefs', () => windowPrefs())
ipcMain.handle('set-window-prefs', async (_e, p: { zoom?: unknown; notify?: Partial<NotifyPrefs> }) => {
  if (typeof p?.zoom === 'number' && Number.isFinite(p.zoom)) {
    state.zoom = Math.round(Math.min(1.8, Math.max(0.8, p.zoom)) * 100) / 100
    win?.webContents.setZoomFactor(state.zoom)
  }
  if (p?.notify) state.notify = setNotifyPrefs(p.notify)
  await saveState()
  return windowPrefs()
})
// Window controls for the frameless window. The maximize button also leaves full screen (F11).
function windowState(): WindowState {
  return { maximized: !!win?.isMaximized(), fullscreen: !!win?.isFullScreen() }
}
ipcMain.on('win:minimize', () => win?.minimize())
ipcMain.on('win:toggle-maximize', () => {
  if (!win) return
  if (win.isFullScreen()) win.setFullScreen(false)
  else if (win.isMaximized()) win.unmaximize()
  else win.maximize()
})
ipcMain.on('win:close', () => win?.close())
ipcMain.handle('win:state', () => windowState())

ipcMain.handle('set-theme', async (_e, mode: ThemeMode) => {
  state.theme = mode
  nativeTheme.themeSource = mode
  await saveState()
})

app.whenReady().then(async () => {
  // safeStorage has its key by now (see the setName above).
  app.setName(APP_NAME)
  if (oldAppUp) return
  try {
    state = { ...state, ...(JSON.parse(await readFile(STATE, 'utf8')) as typeof state) }
  } catch {
    /* first start */
  }
  nativeTheme.themeSource = state.theme
  setNotifyPrefs(state.notify)
  webApps = normalizeApps(state.apps)
  protocol.handle('adfile', (req) => {
    let path: string
    try {
      path = fileURLToPath(req.url.replace(/^adfile:/, 'file:'))
    } catch {
      return new Response(null, { status: 404 })
    }
    const ext = extname(path).toLowerCase()
    if (!isAbsolute(path) || !(IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext))) return new Response(null, { status: 404 })
    return net.fetch(pathToFileURL(path).toString())
  })
  try {
    await ensureDaemon(app.getAppPath())
  } catch (e) {
    daemonError = (e as Error).message
  }
  await setupBoard(() => win, join(__dirname, '../../build/larp.png'), () => send('tickets'))
  createWindow()
  if (!DEMO) {
    usage.seed(await readFile(USAGE_CACHE, 'utf8').then((t) => JSON.parse(t) as AccountUsage[]).catch(() => []))
    usage.seedSamples(await readFile(SAMPLES_CACHE, 'utf8').then((t) => JSON.parse(t) as unknown).catch(() => null))
    usage.start()
  }
  followEvents(
    (e) => {
      if (e.type === 'session-tool') toolEvent(e)
      else if (e.type === 'projects') send('projects', e.projects)
      else if (e.type === 'project-change') send('project-change', e)
      else if (e.type === 'manager-action') send('manager-action', e)
      else if (e.type === 'ticket-change') send('ticket-change', e)
      else if (e.type === 'review-queue') send('review-queue', e)
      else if (e.type === 'session') {
        const was = known.get(e.session.id)
        // An update about a removed session (a daemon from before the fix sends one when its CLI exits late).
        if (!mirror.apply(e)) return
        notify(was, e.session)
        send('session', e.session)
        // A Send review held for this session goes out once its prompt is answered or it runs again.
        if (!e.session.ask && e.session.running) void outbox.deliver(e.session.id)
      } else drop(e.id)
    },
    (up) => {
      send('daemon', up)
      // Back in touch: what the daemon removed meanwhile goes now, and the projects come (again).
      if (up) {
        // Reviews held from before (an app restart) go once the sessions are known again.
        void resync().then(() => outbox.ready()).then(() => outbox.sessions().forEach((id) => void outbox.deliver(id)), () => {})
        void api<Project[]>('GET', '/projects').then((l) => send('projects', l), () => {})
      }
    }
  )
})

app.on('window-all-closed', () => {
  stopBoard()
  app.quit()
})
