import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AccountUsage, AgentApi, ManagerActionEvent, SessionToolEventOf, TicketChange, WindowState } from '../../shared/app'
import type { Activity, BoardApi, Snapshot, TrackerList } from '../../shared/board'
import type { CursorMessage } from '../../shared/cursors.mts'
import { EXT_NAME, type ExtApi } from '../../shared/extensions.mts'
import type { JiraApi } from '../../shared/jira'
import type { SetupApi } from '../../shared/setup'
import type { FilesApi } from '../../shared/files.mts'
import type { ReviewsApi } from '../../shared/review.mts'
import type { PagesApi } from '../../shared/browser.mts'
import type { ForgeApi } from '../../shared/forge.mts'
import type { WebAppsApi } from '../../shared/webapps.mts'
import type { Session, TranscriptItem } from '../../shared/protocol'
import type { Project } from '../../shared/projects.mts'
import type { ProjectChange } from '../../shared/app'
import type { ReviewDecision, ReviewItem, ReviewQueueApi } from '../../shared/review-queue.mts'

const on =
  <A extends unknown[]>(channel: string) =>
  (cb: (...args: A) => void): (() => void) => {
    const h = (_: unknown, ...args: unknown[]): void => cb(...(args as A))
    ipcRenderer.on(channel, h)
    return () => ipcRenderer.off(channel, h)
  }

const api: AgentApi = {
  boot: () => ipcRenderer.invoke('boot'),
  start: (req) => ipcRenderer.invoke('start', req),
  check: (req) => ipcRenderer.invoke('check', req),
  resume: (id, cols, rows) => ipcRenderer.invoke('resume', id, cols, rows),
  kill: (id) => ipcRenderer.invoke('kill', id),
  restart: (id) => ipcRenderer.invoke('restart', id),
  config: () => ipcRenderer.invoke('config'),
  setConfig: (c) => ipcRenderer.invoke('set-config', c),
  remove: (id, worktree) => ipcRenderer.invoke('remove', id, !!worktree),
  say: (id, text, images, queue) => ipcRenderer.invoke('say', id, text, images, queue),
  interrupt: (id) => ipcRenderer.invoke('interrupt', id),
  approveCodex: (id, approval, decision) => ipcRenderer.invoke('codex-approval', id, approval, decision),
  codexModels: (profile, session) => ipcRenderer.invoke('codex-models', profile, session),
  codexAccount: (profile, fresh) => ipcRenderer.invoke('codex-account', profile, fresh),
  setCodexModel: (id, model, effort) => ipcRenderer.invoke('codex-model', id, model, effort),
  compactCodex: (id) => ipcRenderer.invoke('codex-compact', id),
  startCodexBackground: (session, command) => ipcRenderer.invoke('codex-background-start', session, command),
  stopCodexBackground: (session, itemId, processId) => ipcRenderer.invoke('codex-background', session, itemId, processId),
  controlCodexChild: (session, id, turnId, action) => ipcRenderer.invoke('codex-child', session, id, turnId, action),
  reviewBlocks: (id) => ipcRenderer.invoke('review-blocks', id),
  voice: (id, action) => ipcRenderer.invoke('voice', id, action),
  voiceCheck: (id) => ipcRenderer.invoke('voice-check', id),
  localVoiceCheck: () => ipcRenderer.invoke('local-voice-check'),
  localVoiceSetup: (action) => ipcRenderer.invoke('local-voice-setup', action),
  beginLocalVoiceCapture: (id) => ipcRenderer.invoke('local-voice-capture', id),
  endLocalVoiceCapture: (id) => ipcRenderer.send('local-voice-capture-ended', id),
  transcribeLocalVoice: (id, audio) => ipcRenderer.invoke('local-voice-transcribe', id, audio),
  cancelLocalVoice: (id) => ipcRenderer.send('local-voice-cancel', id),
  rename: (id, name, key) => ipcRenderer.invoke('rename', id, name, key),
  projects: () => ipcRenderer.invoke('projects'),
  addProject: (p) => ipcRenderer.invoke('add-project', p),
  updateProject: (id, patch) => ipcRenderer.invoke('update-project', id, patch),
  orderProjects: (ids) => ipcRenderer.invoke('order-projects', ids),
  removeProject: (id) => ipcRenderer.invoke('remove-project', id),
  groupCall: (method, path, body) => ipcRenderer.invoke('group-call', method, path, body),
  setProject: (id, project) => ipcRenderer.invoke('set-project', id, project),
  onProjects: on<[Project[]]>('projects'),
  onProjectChange: on<[ProjectChange]>('project-change'),
  undoProjectChange: (steps) => ipcRenderer.invoke('undo-project-change', steps),
  archive: (id, on, helpers) => ipcRenderer.invoke('archive', id, on, !!helpers),
  archiveHelpers: (id) => ipcRenderer.invoke('archive-helpers', id),
  openGate: (id, gate, words) => ipcRenderer.invoke('open-gate', id, gate, words),
  holdGate: (id, gate, words) => ipcRenderer.invoke('hold-gate', id, gate, words),
  facts: (id) => ipcRenderer.invoke('facts', id),
  messageHelper: (id, text) => ipcRenderer.invoke('message-helper', id, text),
  archiveHelper: (id, force, reason) => ipcRenderer.invoke('archive-helper', id, !!force, reason ?? ''),
  attach: (id, cols, rows) => ipcRenderer.invoke('attach', id, cols, rows),
  detach: (id) => ipcRenderer.invoke('detach', id),
  input: (id, data) => ipcRenderer.send('input', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('resize', id, cols, rows),
  follow: (id) => ipcRenderer.invoke('follow', id),
  unfollow: (id) => ipcRenderer.invoke('unfollow', id),
  onTranscript: on<[string, TranscriptItem[]]>('transcript'),
  search: (q) => ipcRenderer.invoke('search', q),
  otherFolders: (seen, check) => ipcRenderer.invoke('folders:other', seen, check),
  noFolder: () => ipcRenderer.invoke('no-folder'),
  usage: () => ipcRenderer.invoke('usage'),
  onUsage: on<[AccountUsage[]]>('usage'),
  accounts: (dir, key) => ipcRenderer.invoke('accounts', dir ?? null, key ?? null),
  agents: () => ipcRenderer.invoke('agents'),
  tickets: () => ipcRenderer.invoke('tickets'),
  onTickets: on<[]>('tickets'),
  openUrl: (url) => ipcRenderer.send('open-url', url),
  openInApp: (url) => ipcRenderer.invoke('open-in-app', url),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  openCodexSession: (id) => ipcRenderer.invoke('open-codex-session', id),
  copy: (text) => ipcRenderer.send('copy', text),
  copyImage: (src) => ipcRenderer.invoke('copy-image', src),
  saveImage: (bytes, mime) => ipcRenderer.invoke('save-image', bytes, mime),
  pathFor: (file) => webUtils.getPathForFile(file),
  commands: (dir, agent, session) => ipcRenderer.invoke('commands', dir, agent, session),
  pickDir: () => ipcRenderer.invoke('pick-dir'),
  setTheme: (mode) => ipcRenderer.invoke('set-theme', mode),
  appInfo: () => ipcRenderer.invoke('app-info'),
  windowPrefs: () => ipcRenderer.invoke('window-prefs'),
  setWindowPrefs: (p) => ipcRenderer.invoke('set-window-prefs', p),
  openConfigDir: () => ipcRenderer.send('open-config-dir'),
  onData: on<[string, string]>('data'),
  onDetached: on<[string, string]>('detached'),
  onSession: on<[Session]>('session'),
  onSessionTool: on<[SessionToolEventOf]>('session-tool'),
  toolResults: (id) => ipcRenderer.invoke('tool-results', id),
  toolDrop: (id, what, item) => ipcRenderer.invoke('tool-drop', id, what, item),
  managerBrief: () => ipcRenderer.invoke('manager-brief'),
  proposalRun: (id) => ipcRenderer.invoke('proposal-run', id),
  managerActions: () => ipcRenderer.invoke('manager-actions'),
  managerUndo: (id) => ipcRenderer.invoke('manager-undo', id),
  escalate: (id, action) => ipcRenderer.invoke('escalate', id, action),
  modelStats: () => ipcRenderer.invoke('model-stats'),
  managerCosts: (days) => ipcRenderer.invoke('manager-costs', days),
  managerAwayDismiss: () => ipcRenderer.invoke('manager-away-dismiss'),
  managerPause: (paused) => ipcRenderer.invoke('manager-pause', paused === true),
  managerDaily: (refresh) => ipcRenderer.invoke('manager-daily', refresh === true),
  managerDailyPlan: () => ipcRenderer.invoke('manager-daily-plan'),
  managerDailyRead: () => ipcRenderer.invoke('manager-daily-read'),
  managerSoul: () => ipcRenderer.invoke('manager-soul'),
  managerSoulSave: (text) => ipcRenderer.invoke('manager-soul-save', text),
  managerSoulOpen: () => ipcRenderer.invoke('manager-soul-open'),
  onManagerAction: on<[ManagerActionEvent]>('manager-action'),
  onTicketChange: on<[TicketChange]>('ticket-change'),
  onRemoved: on<[string]>('removed'),
  onDaemon: on<[boolean]>('daemon'),
  onFocus: on<[string]>('focus'),
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  closeWindow: () => ipcRenderer.send('win:close'),
  windowState: () => ipcRenderer.invoke('win:state'),
  onWindowState: on<[WindowState]>('win:state')
}

contextBridge.exposeInMainWorld('larp', api)

// The review queue and the end-of-day report (src/main/review-queue.mts).
const reviewQueue: ReviewQueueApi = {
  list: () => ipcRenderer.invoke('review-list'),
  onChange: on<[{ items: ReviewItem[]; decisions: ReviewDecision[] }]>('review-queue'),
  act: (session, action, text) => ipcRenderer.invoke('review-act', session, action, text ?? ''),
  undo: (id) => ipcRenderer.invoke('review-undo', id),
  settings: () => ipcRenderer.invoke('review-settings'),
  saveSettings: (patch) => ipcRenderer.invoke('review-settings-save', patch),
  evening: (refresh) => ipcRenderer.invoke('review-evening', refresh === true),
  eveningSummary: () => ipcRenderer.invoke('review-evening-summary'),
  eveningRead: () => ipcRenderer.invoke('review-evening-read')
}
contextBridge.exposeInMainWorld('reviewQueue', reviewQueue)

// The board, for every tracker (channels `board:*` in main), and the Jira-only parts (`jira:*`).
const board: BoardApi = {
  trackers: () => ipcRenderer.invoke('board:trackers'),
  onTrackers: on<[TrackerList]>('board:trackers'),
  boot: (tracker) => ipcRenderer.invoke('board:boot', tracker),
  refresh: (tracker) => ipcRenderer.invoke('board:refresh', tracker),
  transition: (tracker, key, statusId) => ipcRenderer.invoke('board:transition', tracker, key, statusId),
  comments: (tracker, key) => ipcRenderer.invoke('board:comments', tracker, key),
  issue: (tracker, key) => ipcRenderer.invoke('board:issue', tracker, key),
  addComment: (tracker, key, text) => ipcRenderer.invoke('board:add-comment', tracker, key, text),
  createSubtask: (tracker, parentKey, summary) => ipcRenderer.invoke('board:create-subtask', tracker, parentKey, summary),
  assignable: (tracker, key, query) => ipcRenderer.invoke('board:assignable', tracker, key, query),
  assign: (tracker, key, accountId) => ipcRenderer.invoke('board:assign', tracker, key, accountId),
  browser: (tracker, key) => ipcRenderer.invoke('board:browser', tracker, key),
  open: (key) => ipcRenderer.invoke('board:open', key),
  onSnapshot: on<[string, Snapshot]>('board:snapshot'),
  onRefreshing: on<[string, boolean]>('board:refreshing'),
  onActivity: on<[string, Activity[]]>('board:activity'),
  onSelect: on<[string]>('board:select'),
  agentSessions: () => ipcRenderer.invoke('board:agent-sessions'),
  agentOpen: (id) => ipcRenderer.invoke('board:agent-open', id),
  onAgentSession: on<[Session]>('session'),
  onAgentRemoved: on<[string]>('removed'),
  claudeDirs: (tracker, key, epic) => ipcRenderer.invoke('board:claude-dirs', tracker, key, epic),
  startClaude: (tracker, key, epic, dir, account) => ipcRenderer.invoke('board:claude-start', tracker, key, epic, dir, account ?? null),
  claudeUsed: (key, epic, dir) => ipcRenderer.invoke('board:claude-used', key, epic, dir),
  pickDir: () => ipcRenderer.invoke('board:pick-dir'),
  checklists: (tracker, key) => ipcRenderer.invoke('board:checklists', tracker, key),
  checkItem: (tracker, key, itemId, done) => ipcRenderer.invoke('board:check-item', tracker, key, itemId, done),
  archive: (tracker, key) => ipcRenderer.invoke('board:archive', tracker, key),
  attachments: (tracker, key) => ipcRenderer.invoke('board:attachments', tracker, key),
  attachmentImage: (tracker, key, id, thumb) => ipcRenderer.invoke('board:attachment-image', tracker, key, id, thumb),
  openAttachment: (tracker, key, id) => ipcRenderer.invoke('board:open-attachment', tracker, key, id),
  saveAttachment: (tracker, key, id) => ipcRenderer.invoke('board:save-attachment', tracker, key, id),
  questProbe: (url, token) => ipcRenderer.invoke('board:quest-probe', url, token),
  questAdd: (req) => ipcRenderer.invoke('board:quest-add', req),
  questLogin: (url) => ipcRenderer.invoke('board:quest-login', url),
  questCancelLogin: () => ipcRenderer.invoke('board:quest-cancel-login'),
  jiraProbe: (site, email, token) => ipcRenderer.invoke('board:jira-probe', site, email, token),
  jiraAdd: (req) => ipcRenderer.invoke('board:jira-add', req),
  remove: (tracker) => ipcRenderer.invoke('board:remove', tracker),
  setSessions: (tracker, on) => ipcRenderer.invoke('board:sessions', tracker, on),
  // Fire and forget: a pointer goes out about 20 times a second and needs no answer.
  cursorShow: (tracker, on) => ipcRenderer.send('board:cursor-show', tracker, on),
  cursorSend: (tracker, frame) => ipcRenderer.send('board:cursor-send', tracker, frame),
  onCursor: on<[string, CursorMessage | null]>('board:cursor')
}
contextBridge.exposeInMainWorld('board', board)

const setup: SetupApi = {
  agents: (fresh) => ipcRenderer.invoke('setup:agents', !!fresh),
  claudeDirs: () => ipcRenderer.invoke('setup:claude-dirs'),
  roots: () => ipcRenderer.invoke('setup:roots'),
  setRoots: (list) => ipcRenderer.invoke('setup:set-roots', list),
  pickRoot: () => ipcRenderer.invoke('setup:pick-root'),
  setNoFolder: (path) => ipcRenderer.invoke('setup:set-no-folder', path),
  mcp: () => ipcRenderer.invoke('setup:mcp'),
  mcpLogin: (url) => ipcRenderer.invoke('setup:mcp-login', url),
  mcpToken: (url, token) => ipcRenderer.invoke('setup:mcp-token', url, token),
  mcpOff: () => ipcRenderer.invoke('setup:mcp-off')
}
contextBridge.exposeInMainWorld('setup', setup)

const jira: JiraApi = {
  confluence: (tracker, url) => ipcRenderer.invoke('jira:confluence', tracker, url),
  onPage: on<[string]>('jira:page')
}
contextBridge.exposeInMainWorld('jira', jira)

// The side panel's files; main checks every path against the session's folder and its chat.
const files: FilesApi = {
  read: (session, ref) => ipcRenderer.invoke('files:read', session, ref),
  media: (session, ref) => ipcRenderer.invoke('files:media', session, ref),
  reveal: (session, ref) => ipcRenderer.invoke('files:reveal', session, ref),
  changes: (session, root) => ipcRenderer.invoke('files:changes', session, root ?? null),
  diff: (session, from, to, root) => ipcRenderer.invoke('files:diff', session, from, to, root ?? null),
  revisions: (session, root) => ipcRenderer.invoke('files:revisions', session, root ?? null),
  resolve: (session, pick, root) => ipcRenderer.invoke('files:resolve', session, pick, root ?? null),
  commits: (session, from, to, root) => ipcRenderer.invoke('files:commits', session, from, to, root ?? null),
  show: (session, node, path, root) => ipcRenderer.invoke('files:show', session, node, path, root ?? null),
  text: (session, path, root) => ipcRenderer.invoke('files:text', session, path, root ?? null),
  repos: (session) => ipcRenderer.invoke('files:repos', session),
  pickRepo: () => ipcRenderer.invoke('files:pick-repo'),
  tree: (session, dirs, fresh) => ipcRenderer.invoke('files:tree', session, dirs, fresh),
  find: (session, query, limit) => ipcRenderer.invoke('files:find', session, query, limit),
  openInEditor: (session, ref, line) => ipcRenderer.invoke('files:open-editor', session, ref, line)
}
contextBridge.exposeInMainWorld('files', files)

// Reviews of a session's changes; main keeps them in the state folder.
const reviews: ReviewsApi = {
  list: (session) => ipcRenderer.invoke('reviews:list', session),
  put: (review) => ipcRenderer.invoke('reviews:put', review),
  remove: (session, id) => ipcRenderer.invoke('reviews:remove', session, id),
  onChange: on<[string]>('reviews'),
  send: (held) => ipcRenderer.invoke('reviews:send', held),
  held: (session) => ipcRenderer.invoke('reviews:held', session),
  cancel: (session, id) => ipcRenderer.invoke('reviews:cancel', session, id)
}
contextBridge.exposeInMainWorld('reviews', reviews)

// The side panel's browser. Its pages are views of their own in main; nothing of this preload reaches them.
const pages: PagesApi = {
  show: (id, session, url, rect, owner, bg) => ipcRenderer.send('page:show', id, session, url, rect, owner, bg),
  bounds: (id, rect) => ipcRenderer.send('page:bounds', id, rect),
  hide: (id, owner) => ipcRenderer.send('page:hide', id, owner),
  cover: (id) => ipcRenderer.invoke('page:cover', id),
  load: (id, url) => ipcRenderer.send('page:load', id, url),
  go: (id, how) => ipcRenderer.send('page:go', id, how),
  focus: (id) => ipcRenderer.send('page:focus', id),
  close: (id) => ipcRenderer.send('page:close', id),
  closeSession: (session) => ipcRenderer.send('page:close-session', session),
  state: (id) => ipcRenderer.invoke('page:state', id),
  external: (url) => ipcRenderer.send('page:external', url),
  onState: on('page:state'),
  onOpen: on('page:open'),
  onBlocked: on('page:blocked'),
  onDownload: on('page:download'),
  onAddress: on('page:address'),
  onKey: on('page:key')
}
contextBridge.exposeInMainWorld('pages', pages)

// The Forge panel: a session's pull or merge request and pipelines. The renderer names sessions and numeric ids.
const forge: ForgeApi = {
  view: (session, fresh) => ipcRenderer.invoke('forge:view', session, !!fresh),
  jobs: (session, pipeline) => ipcRenderer.invoke('forge:jobs', session, pipeline),
  log: (session, job) => ipcRenderer.invoke('forge:log', session, job),
  act: (session, what, target, id) => ipcRenderer.invoke('forge:act', session, what, target, id),
  dots: (sessions) => ipcRenderer.invoke('forge:dots', sessions),
  inbox: () => ipcRenderer.invoke('forge:inbox'),
  gitlab: () => ipcRenderer.invoke('forge:gitlab'),
  setGitlab: (url, token) => ipcRenderer.invoke('forge:set-gitlab', url, token),
  removeGitlab: () => ipcRenderer.invoke('forge:remove-gitlab'),
  testGitlab: (url, token) => ipcRenderer.invoke('forge:test-gitlab', url, token)
}
contextBridge.exposeInMainWorld('forge', forge)

// Pinned web apps. Main keeps the list and decides what each app's page may do; their pages are pages as above.
const webapps: WebAppsApi = {
  list: () => ipcRenderer.invoke('webapps:list'),
  save: (apps) => ipcRenderer.invoke('webapps:save', apps),
  warm: (id, bg) => ipcRenderer.send('webapps:warm', id, bg),
  onChanged: on('webapps'),
  onShow: on('webapps:show')
}
contextBridge.exposeInMainWorld('webapps', webapps)

// Extensions reach only their own `ext:<id>:<channel>` channels, never the app's.
const extChannel = (id: string, channel: string): string => {
  if (!EXT_NAME.test(id) || !EXT_NAME.test(channel)) throw new Error(`Bad extension channel ${id}:${channel}`)
  return `ext:${id}:${channel}`
}
const ext: ExtApi = {
  list: () => ipcRenderer.invoke('ext:list'),
  invoke: (id, channel, ...args) => ipcRenderer.invoke(extChannel(id, channel), ...args),
  on: (id, channel, cb) => on(extChannel(id, channel))(cb as (...args: unknown[]) => void)
}
contextBridge.exposeInMainWorld('ext', ext)
