<p align="center"><img src="build/larp.png" width="96" alt=""></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="build/wordmark-dark.svg">
    <img src="build/wordmark-light.svg" height="40" alt="LARP">
  </picture>
</p>

<p align="center"><b>Live Agent Runtime Panel</b></p>

<p align="center">Agent sessions that keep running, side by side, next to your boards and pipelines.</p>

![LARP: board, ticket, and a session with its review subagent](docs/screenshots/overview.png)

A small daemon owns the `claude` processes (one pty each), knows what each of them is doing and lets any
client attach: the LARP app and the `larp` CLI. The app puts the Jira sprint board, a ticket and the
sessions working on it side by side, as panes and tabs you arrange yourself.

## What it does

**Sessions that survive.** Closing the app or the terminal does not stop a session; a stopped one resumes
with `claude --resume`, and a daemon restart resumes the ones that were running. Status comes from hooks
given to each `claude` via `--settings` (only that process, nothing global): `working`, `attention` (a
permission or a question waits) or `waiting` (my turn).

**The real Claude Code, shown as a chat.** Each pane runs Claude Code hidden in a headless terminal; what
you see is its transcript (markdown, diffs, tool calls, images) plus what only the screen has:

- **Prompts as cards.** Permissions, questions (single and multiple choice, "type something else"), plan
  approval and folder trust become buttons; digits pick numbered choices. While a prompt waits nothing
  else reaches the session, so a stray digit cannot approve anything.
- **What it is doing right now.** Above the chat box: a dot-matrix pattern per kind of work (thinking, a
  command, reading, editing, the web, an agent), what exactly ("Editing server.ts"), how long the turn
  has taken, and behind the arrow the command itself. Commands and agents left in the background stay
  listed until they report back.
- **Subagents as cards.** Each Agent call is a card with its type, model, tool count and state; open it
  for the subagent's own conversation and result.
- **Recaps and turn times.** Claude Code's recap while you were away, and "Worked for 4m 07s · done 15:20"
  under each turn.
- **Context and model.** Click the context ring for what fills the context and how it grew; auto-compact
  at 250k for every session (set per process, your own Claude settings stay untouched). The model menu
  switches model and effort in the running session.

<p>
<img src="docs/screenshots/question.png" width="49%" alt="A question from Claude as a card with numbered choices">
<img src="docs/screenshots/subagent.png" width="24%" alt="A review subagent's card with its findings">
</p>

**The sprint board in the same window.** Board and Ticket are panes like the sessions:

- Cards show their sessions; the Claude button on a ticket starts a session in the ticket's own worktree
  (`<repo>-proj123-wt` on `feat/proj-123-<title>`). "Wrap up ticket" asks the session to commit, push, open
  the merge request and move the ticket to In Review.
- Drag a card into a chat to hand Claude the ticket as context; drag it onto an empty pane for a new
  session. Middle click on a ticket opens it in a tab of its own.
- Change status, assignee and sub-tasks from the ticket pane. Jira and Confluence links open as tabs in
  the app, never in the browser.

**Around it.** Ctrl+K searches sessions, commands and every prompt and answer, and Settings → Keyboard
shortcuts lists every key (Ctrl+PageUp/PageDown step through a pane's tabs, Ctrl+Shift+PageUp/PageDown and
Alt+Shift+arrows move one). Images pasted or dropped into the chat box go to Claude Code as files, and
images in a conversation open in a viewer. Plan usage
sits at the bottom of the sidebar, one row per account with the limit closest to running out; hover it for
all the limits its plan has. Light, dark, or whatever the system uses.

![The same in light mode](docs/screenshots/light.png)

**A side panel per session.** The toggle in a session's header opens a panel next to the chat, with its
own tabs: Changes (the session's diff, file by file), Files (the worktree as a tree with git marks, a
filter, and a reader for code, markdown and images), Terminal (the session's Claude Code screen, next to
the chat) and Background tasks (subagents, background commands and helpers). Ctrl+Shift+D, Ctrl+Shift+F
and Ctrl+` open them directly. The panel can pop out into a pane of its own, and each session keeps its
own width and tabs.

![A session with its side panel open](docs/screenshots/side-panel.png)

**The office.** A pane where every session sits at a desk and shows what it is doing: typing, reading,
running a command, on the web, thinking, a raised hand when it needs you, awake when it is your turn,
asleep when idle. A lead and its helpers share a corner, and the lead walks over to a helper when it
messages one.

**A short sidebar.** Under New session the sidebar lists Board, Ticket, Office, Forge and extension panels.
Each one can be switched off in Settings → Sidebar or in the setup's Sidebar step; New session cannot.
A switched-off view still opens from the palette (Ctrl K). A new install starts with Board (once a
board is set up) and Office; an install from before keeps every entry it showed.

![The office](docs/screenshots/office.png)

**Codex sessions.** Pick **Codex** in New Session or run `larp new [dir] --agent codex`. Sign in first
with `codex login` on the machine that runs the LARP daemon. Codex uses the App Server for chat, tool
activity, and conversation history. Paste or drop images into the chat to attach them. **Stop** interrupts the
active turn and keeps the conversation open. Choose the model and reasoning effort in New Session or the chat
composer. Edits link to the Changes panel. Sessions use workspace-write permissions in their selected
folder. Codex requests command, file, and supported MCP approvals in LARP's chat when needed.
Sending a message while Codex works adds it to the current turn. Use **Queue for next turn** to let
the current turn finish first. Messages sent while an approval is pending wait in the queue.

Settings → Agents shows sign-in status and configures model, reasoning effort, Auto tiers and automatic
compaction. **Approve for me** sends eligible requests to Codex's automatic reviewer from the next turn in a top-level session. Add a named Codex profile there to use a separate `CODEX_HOME` and choose it in New Session.
Sessions keep their chosen profile when resumed. Codex helpers inherit their lead's profile and use
LARP's gate checks before running shell commands. Native Codex subagents appear in Background tasks
with their own transcript and **Message** and **Stop** actions while they work. When a direct subagent
finishes, an idle lead can continue on a background turn to read its report. The panel also lists
and stops background terminals reported by Codex. On Linux and macOS, **Start background command**
runs a shell command from that panel in the session's workspace sandbox, independent of the chat.
This action is available in ordinary top-level Codex sessions. The panel retains the most recent
command results while the session runs. Choose **Compact** or type `/compact`, and type `$` to
complete Codex skills. The sidebar displays Codex plan usage when available.

**Remote Control** opens an existing LARP session in the Claude mobile or web app. For a stopped,
top-level Codex session, the session menu copies a local `codex resume` command for its profile.
**Open in Codex** opens a stopped session from the default profile in the desktop app registered
for Codex links. The desktop app needs access to the same Codex history on the same computer.
**Manager** stays on Claude Code because its role requires a strict allowlist of LARP tools. Even
with no environments and an empty MCP override, Codex App Server exposes built-in tools and can
inherit configured MCP servers. Codex App Server currently provides no way to move an already
running tool call to the background.

**Codex dictation.** Install `ffmpeg` and [whisper.cpp](https://github.com/ggml-org/whisper.cpp#quick-start)
so that both `ffmpeg` and `whisper-cli` are on LARP's PATH. Download a Whisper GGML model such as
`ggml-base.bin` for multilingual dictation, choose the file in Settings → Agents → Codex dictation,
and enable Voice dictation. Click the composer microphone to record up to two minutes, then click
again to transcribe. Esc discards the recording. Speech is processed on the desktop and inserted
into the draft. Sending the message is a separate action.

**Antigravity CLI.** When `agy` is installed, New Session asks which agent to run.
An agy session gets the same chat, prompt cards, live task list, status dot, ticket worktrees, helpers
under a lead, and resume after a daemon restart. LARP gives each agy process its status line and
notifications through `--settings`, and its hooks and the LARP MCP server through a folder of its own
(`~/.local/state/larp/agy/<id>/`) passed with `--add-dir`. The status line carries the account's email;
larp keeps only the fields it needs and never writes the email to disk. Model and effort switch in the
running session through agy's own `/model` and `/effort`; agy saves the pick as its default for new
sessions, and LARP resumes a session on the model it last ran. Subagents are cards with their own
conversation, `/compact` and slash completion work, and the sidebar shows Antigravity's quota from
`agy usage`. What does not map is listed in the session: no Remote Control, no auto-compact window, cost
or turn time, and the LARP MCP tools work from the second message on because agy loads workspace MCP
servers after the first turn.

## Install

Linux with systemd, Node ≥ 23.6 and Claude Code installed.

```
./install.sh        # CLI, app launcher, desktop entry, systemd user service
```

That gives you `larp` (CLI), `larp-app` (the app), `larp.desktop` and `larp.service` (the daemon).

The icon has one source, `build/larp.svg`, and the wordmark one, `build/wordmark.svg` (in `currentColor`; the
app draws it inline). `scripts/icons.sh` renders the icon into `build/larp.png` (the window's icon) and
`build/icons/<size>.png` (what install.sh puts into the icon theme), and writes the wordmark in the two theme
colours for this README.

### Windows (work in progress)

The native Windows port has started. CI runs the tests on `windows-latest`, but nobody has run the app on
Windows yet. What is there so far: the daemon listens on the named pipe `\\.\pipe\larp-<user>`, keeps its config in
`%APPDATA%\larp` and its state in `%LOCALAPPDATA%\larp`, and the app starts it as a detached `node` process (no
installer, no autostart yet). Sessions run the native `claude.exe` from `%USERPROFILE%\.local\bin`, and its status
hooks run without Git Bash. Claude Code voice dictation and agy are off. From a checkout with Node ≥ 23.6: `npm ci`,
`npm run build`, `npm start`.

### Try it without Jira

```
LARP_DEMO=1 larp-app
```

A made-up team board (ACME) and a Confluence page, all in memory: nothing is read from or written to a
real Jira. The screenshots above are from it. `LARP_DEMO=2` adds a second,
smaller board (SIDE) to try two trackers side by side.

### Config

`~/.config/larp/config.json`, all optional:

```json
{
  "claude": "/path/to/claude",
  "agy": "/path/to/agy",
  "agyArgs": [],
  "model": "opus",
  "effort": "medium",
  "remoteControl": false,
  "mcp": true,
  "autoCompactWindow": 250000,
  "taskList": true,
  "autoTitles": true,
  "projectRoots": ["~/projects"],
  "noFolderDir": "~/projects",
  "args": ["--permission-mode", "acceptEdits"],
  "accounts": [
    { "id": "personal", "name": "Personal", "provider": "claude", "configDir": "~/.claude" },
    { "id": "team", "name": "Team", "provider": "claude", "configDir": "~/.claude-team" }
  ]
}
```

`projectRoots` are the folders whose git repos the start screens offer, newest first. Without it LARP
looks in `~/projects`, `~/work/projects`, `~/code`, `~/src`, `~/dev`, `~/git`, `~/repos` and `~/Projects`.

New sessions start with "No folder". Such a session runs in `noFolderDir` (Settings → Projects). Without
it LARP uses the folder the repos found share below your home, else `~/projects`, else your home.

`accounts` are the Claude logins sessions can run on; without it there is one, "Default", on
`~/.claude`. Each one is a Claude Code config dir: a session on it runs with `CLAUDE_CONFIG_DIR` set to
that dir (left unset for `~/.claude`, where Claude Code keeps its main config in `~/.claude.json`). Sign
an account in once with `CLAUDE_CONFIG_DIR=~/.claude-team claude /login`. The new-session dialog and the
ticket's Claude button ask which account to use, and default to the one last used in that repo; helpers
run on their lead's account. A session keeps its account when it is resumed or the daemon restarts. With
more than one account, a session's tab and list row show its account's name.

The usage meters come from Anthropic's usage endpoint, asked every 5 minutes with each account's own
login from `<configDir>/.credentials.json`. LARP never renews a login: when one has run out, the meter
says "Sign-in expired" until a session on that account lets Claude Code renew it. `provider` is `claude`
for now.

`agy` is the Antigravity CLI (default `~/.local/bin/agy`); `agyArgs` go
before LARP's own arguments to every agy process. agy runs on its own login, so `accounts` does not
apply to it.

`taskList` asks every session, through `--append-system-prompt`, to keep a task list with
`TaskCreate`/`TaskUpdate` for requests with more than one step, and sets
`CLAUDE_CODE_ENABLE_TODO_TOOLS=1` for its process, without which Claude Code offers those tools to
few models. The chat pins that list, and the tab
and the session list show the step being worked on. `false` turns the request off; a string replaces
its text. Claude Code records the system prompt once per conversation, so a change applies to new
sessions. An `--append-system-prompt` in `args` takes the place of LARP's.

**Session names.** A name typed in New session, a rename in the app, `larp new --name`, a ticket key and a
name a lead gives its helper stay as they are. A session without one is named after the first words of its
first message, or after its folder until that message comes. After the first message LARP asks Haiku once
for a 2 to 5 word title in the message's language and puts it in place of that fallback, unless the session
was renamed in the meantime. It runs `claude -p --model haiku --output-format json --no-session-persistence
--safe-mode --setting-sources '' --strict-mcp-config --disable-slash-commands --tools ''` with a system prompt
of its own, on the session's account, in an empty folder, with the first 2,000 characters of the message on
stdin: no tools, no MCP servers, no hooks, nothing saved. One title costs about 740 input and 26 output
tokens (US$0.00016 at list price). An Antigravity session uses the first signed-in Claude account, or gets
no title. If the call fails or takes over 30 seconds, the name stays. `autoTitles: false` (Settings → Agents →
Automatic titles) turns it off. Like a rename, the new name reaches Claude Code's own session name
(`--name`) when the session is next resumed.

**Ask before starting.** The Haiku call that picks a model for an Auto start also names up to four questions
a brief leaves open (scope, target, what counts as done, constraints); a clear brief gets none. With "Clarify
first" on, New session makes that call when you press Start and shows the questions on one card, with likely
answers as chips. Start adds the answers to the brief as a short "Clarified:" block, Start anyway keeps the
brief as it is, Esc goes back to it. The start reuses the call's result, so a start makes one call in all. A
helper started with `ask_first` (or with Settings → Agents → Ask before starting → Helpers on) is not
started when its brief leaves questions open: `start_helper` returns them to the lead, which answers them
or asks you and calls again with `answers`. A ticket the manager would start from the board stays put
instead, with one line in its log and a card that opens New session on the questions. When a folder has
notes under `research/` or a "Research" section in its README, the same call may name up to two of them,
and LARP adds "Relevant notes: <paths>" to the brief. Measured with Haiku on 10 briefs, two runs: US$0.00019 per
call before, US$0.00030 to 0.00032 with the questions, US$0.00035 to 0.00037 with a research index.

The board lists its trackers in `~/.config/larp/trackers.json`. Each tracker gets its own board,
which opens as a pane or tab. Ticket keys are routed by prefix, so two trackers must not share one.

```json
{
  "trackers": [
    {
      "id": "jira",
      "kind": "jira",
      "name": "Jira",
      "site": "https://example.atlassian.net",
      "email": "me@example.com",
      "tokenFile": "~/.config/larp/jira-token",
      "board": 42,
      "jql": "project = PROJ AND sprint in openSprints() ORDER BY Rank ASC",
      "prefixes": ["PROJ"]
    }
  ],
  "projectsDir": "~/work/projects",
  "extensions": {}
}
```

`board` is the id of the Jira board (the number in its URL) and `jql` the query for the sprint board;
both are required. `backlogJql` defaults to my open tickets of the same project outside the sprint, and
`null` turns the backlog off. `tokenFile` names a file that holds the API token. If trackers.json does not exist and
`~/.config/jiradash/config.toml` does, LARP converts it once on start, moves the token into
`~/.config/larp/secrets.json` encrypted with the system keyring, and leaves the old files in place.
Without a keyring the token stays in its file. Deleting trackers.json makes LARP convert again. Boards
cache in `~/.local/share/larp/board/`. With no trackers the board shows an empty state.

A QUEST board is a tracker of kind `quest`:

```json
{ "id": "quest", "kind": "quest", "name": "Side project", "url": "https://kanban.example.com", "board": 3, "prefixes": ["SN"] }
```

`board` is the board id (`/p/SN/b/3` in QUEST's URL); without it LARP shows the first board the
token sees. The token is a personal token from QUEST's Settings → Tokens. "Add a board…" in
the command palette (or the button on the empty board) tests URL and token, lets you pick the board,
and writes the entry plus the token (keyring, or a `tokenFile` without one). The board stays current
over QUEST's WebSocket, catches up on what changed while LARP was closed (`GET /events?since=`,
cursor in `~/.local/share/larp/board/<id>.cursor`), and notifies about changes by other people and by
your own agents' tokens. Cards show their cover and checklist progress, the ticket pane ticks
checklist items, and a session started from a card adds the session and its branch to the card's links.

QUEST was called schnipsel before. On the first start of this version LARP turns trackers of kind
`schnipsel` into `quest` and renames the ids its setup gave them (`schnipsel` → `quest`, `schnipsel-2` →
`quest-2`). Their secrets, token files, caches, cursors, browser logins and the sessions' connection
(`schnipsel-mcp.json` → `quest-mcp.json`) move along, and so do unread marks, card order and board tabs.
The server URL stays as it was.

`extensions` turns on optional panels, one section each; without a section an extension does not run
(every extension is on in the demo). LARP ships with none. Extensions live in `src/extensions/<id>/` and are listed once in
`src/main/extensions.ts` and once in `src/renderer/src/extensions.tsx`. A panel's sidebar entry gets a
switch in Settings → Sidebar and in the setup; its `PANELS` line can add `text` (the line under the
switch) and `nav: false` (off until the person switches it on).

`LARP_JIRA_READONLY=1` refuses every write to a tracker (status, comments, sub-tasks, assignee): use
it for trying things against a real board.

On the first start the hat of the icon drops in, looks around, greets you and becomes the icon; every later start
shows it as a short loading screen that flies into the title bar once the app is ready.
`LARP_INTRO=1` plays the first-start intro again. The demo gets the loading screen, never the intro.

## CLI

```
larp                                list sessions
larp new [dir] --key PROJ-123 --prompt "/ticket PROJ-123" [--name N] [--account A]
larp attach PROJ-123                attach (resumes a stopped one); Ctrl+] detaches
larp kill PROJ-123 | rm PROJ-123
larp watch                          follow status changes
```

## Helper sessions

With `"mcp": true` every session gets the `larp` MCP server, so any session can hand work to helper
sessions that run like any other (visible in the app, with their own worktree if it asks for one):
`sessions`, `start_helper`, `message_helper`, `read_session`, `read_report`, `wait_for_helpers`,
`stop_helper`, `crew`, `helper_status`, `mark_verified`, `archive_helper`, `answer_helper` and `open_gate`.
The session decides when a helper fits better than one of Claude Code's own subagents (work that should be
visible, runs long, needs its own worktree, runs on agy or another account, or that the user may want to
steer), and picks the agent, model, account and worktree for it. Each helper starts at once; LARP sets no
limit on how many run. Every session, helpers included, also gets `archive_self`: asked by the user, it archives that session alone once its turn ends
(a new message calls it off, a daemon restart too), and the app offers Undo.
Every session also gets `rename_session`: it renames that session, or one of its own helpers, in LARP.
Every session and the manager also get `usage`: each account's plan limits as the app last fetched them
(percent used, reset, forecast at this pace, how old the reading is), the account a new helper would get,
and today's estimated spend per account. It reads only, and shows account names, never logins or folders.
Every session also gets `show_in_panel`: it puts a card into the session's chat that opens a file at its
lines, a commit range in Changes, a web page or a background task in the side panel when clicked.

Helpers sit under their lead in the sidebar, in a group that folds, each with its state, branch and pull
request (looked up with `gh` when a turn ends; nothing shows without it). A folded group shows the state of
its most urgent helper. In the lead's chat each `start_helper` call is a card for that helper, like a
subagent's: name, agent, state and what it does now. A click opens the helper; a gate it asks to run shows on
the card with Go and Hold, and its details hold the gate log and what LARP observed. A helper's chat starts
with the brief its lead gave it.

When a helper ends a turn, LARP types a note into its lead: the helper's name and the start of its last
answer, quoted and marked as a report. The note waits until the lead sits idle at its prompt with no
question on screen, and it is dropped if the lead has read that helper through the MCP server in the
meantime. A lead's menu archives its finished helpers, or the lead with all of them. A note quotes up to
2000 characters of the report and says when it cut it; `read_report` gives the lead the whole report.

Every session also gets three code review tools, each on its own reviews only (the ones made in its side
panel's Changes tab). `review_get` lists them: per comment its R number, status, where it sits in the file
now, kind, text, quoted lines and replies. `review_reply` answers one comment and can mark it `addressed`
(with the commit, a link in the panel) or `wontfix` (with the reason); the user then marks it done or asks to
discuss further. `review_show` puts a review of a range into the chat as a card that opens it in Changes, with
the agent's own comments on its lines if it passes any. Archiving a session with open comments asks first,
and `archive_self` tells the agent about them.

### Helpers and gates

A lead checks its helpers' reports against the branch and the PR (`helper_status`), marks them verified, and
opens their gates. Settings → Agents writes these keys to `config.json`:

```json
{
  "helperMode": "auto",
  "sharedGates": "when-shared",
  "approve": { "merge": "ci-green" }
}
```

Sessions saved as orchestrators (a lead kind before 2026-12-11) load as plain sessions with their helpers;
`maxHelpers` and `delegation` in `config.json` are ignored.

- `helperMode` is the `--permission-mode` helpers start and resume in: `auto` (default), `acceptEdits`,
  `manual`, `bypassPermissions`, `dontAsk` or `plan`. agy helpers get `--mode auto`, `--mode accept-edits`,
  `--mode plan` or `--dangerously-skip-permissions`; agy has nothing for `manual` and `dontAsk`. The lead
  itself keeps the account's own mode.
- `sharedGates` is how the merge gate applies: `when-shared` (only while another helper of the same lead
  works in the same repository), `always`, or `off`. A brief can set it per helper.
- `approve` holds standing approvals by gate name: `ci-green` lets the lead open that gate once the
  helper's PR has checks and all of them passed (LARP checks them itself), `always` without a condition.
  A helper card's details show which rule opened which gate and the command that ran.

Helpers ask before merges, pushes to main or master (also `git -C dir push origin HEAD:main`), `kubectl
apply|delete`, `helm upgrade|install|uninstall|rollback`, `flux reconcile`, `docker push` and `gh release
create`. A repository adds its own in `.larp/gates.json`, read once when a session starts in it:

```json
{
  "gates": [{ "name": "ship", "pattern": "\\bship\\.py\\b" }],
  "approve": { "ship": "ci-green" },
  "sharedGates": "off"
}
```

Its gates only add: one named like a default is ignored. Its `approve` and `sharedGates` apply to that
lead's helpers; `config.json`'s approvals win over it. A Claude Code helper's gates are a hook before each
Bash command; agy helpers have no such hook and are only told their gates in the brief.

## Manager

An optional Claude Code session that watches the others and suggests what to do. Off by default; Settings →
Manager turns it on. It is pinned at the top of the sidebar under its own name and icon, and runs in
`~/.local/state/larp/manager` with no built-in tools and only LARP's MCP server.

```json
{
  "manager": { "on": true, "model": "opus", "effort": "medium", "everyMin": 5, "stuckMin": 15, "errorRepeat": 3, "name": "Manager", "icon": "compass" }
}
```

- The daemon tells it when a session finishes a turn, waits at a prompt, looks stuck, stops or changes its PR.
  Changes are collected and typed in as one message, at most one per `everyMin` minutes and only at its free
  turn. With nothing new it gets nothing, so an idle manager costs no tokens.
- It acts only through cards you click: start a session, send a message, archive or open a session. A message
  is never typed into a session that waits at a prompt.
- Stuck marks need no model: working with nothing new for `stuckMin` minutes, the same tool error
  `errorRepeat` times in a row, or context over 90 %. They show on the row with the manager on or off.
- The inbox above the projects lists every question and permission prompt across sessions, also with the
  manager off.

## Protocol

HTTP and WebSocket on `$XDG_RUNTIME_DIR/larp.sock` (mode 600, or `$LARP_SOCKET`); see
`shared/protocol.ts`. State lives in `~/.local/state/larp/` (session list, status files, per-session
settings, pasted images).

Clients only talk to the socket, so a daemon on another machine should be reachable through a forwarded
socket, e.g. `ssh -N -L $XDG_RUNTIME_DIR/larp-bob.sock:/run/user/<uid>/larp.sock bob` and then
`LARP_SOCKET=$XDG_RUNTIME_DIR/larp-bob.sock larp-app`. Not tried yet; pasted images, the repo list and
slash-command completion would still come from the local machine.

## Development

```
npm run dev                                  the app with hot reload
npm test                                     screen reader and worktree tests
npm run typecheck
node scripts/capture.mts <name> <dir> '<steps>' [claude args]   record a screen as a test fixture
```

The daemon runs on plain Node (TypeScript is stripped at load, no build step); the app is Electron,
React 19 and Tailwind 4.

## License

[GPL-3.0](LICENSE).
