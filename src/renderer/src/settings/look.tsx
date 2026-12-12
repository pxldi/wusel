// The settings for how LARP looks and behaves: appearance, sidebar, sessions, board, notifications. Every
// default is how LARP worked before these settings existed.
import { useEffect, useState } from 'react'
import type { NotifyPrefs, ThemeMode, WindowPrefs } from '../../../../shared/app'
import type { Issue } from '../../../../shared/board'
import { Seg } from '@/components/ComposerMenus'
import { resetPrefs } from '@/lib/prefs'
import { resetNav } from '@/lib/nav.mts'
import { CardView } from '../board/Card'
import { IconContext } from '../board/context'
import { Btn } from '../setup/parts'
import { DONE_DEFAULT, DONE_DEFAULT_EVENT } from './store'
import { NavSwitches } from './nav'
import { SchemeRow } from './schemes'
import { ZenRow } from './zen'
import { Group, Item, PrefSeg, PrefSwitch, Switch } from './ui'

/** What the App lends the settings: the theme and the sidebar live there. */
export interface SettingsProps {
  theme: ThemeMode
  onTheme: (m: ThemeMode) => void
  sidebar: { width: number; standard: number; rail: boolean }
  onSidebarReset: () => void
  onRail: (rail: boolean) => void
}

/** Zoom and notifications live in main (app.json); this reads them once and writes every change back. */
function useWindowPrefs(): [WindowPrefs | null, (p: { zoom?: number; notify?: Partial<NotifyPrefs> }) => void] {
  const [w, setW] = useState<WindowPrefs | null>(null)
  useEffect(() => {
    void window.larp.windowPrefs().then(setW, () => setW(null))
  }, [])
  return [w, (p) => void window.larp.setWindowPrefs(p).then(setW)]
}

// ---- General

export function General({ theme, onTheme }: SettingsProps) {
  const [w, setW] = useWindowPrefs()
  const [reset, setReset] = useState(false)
  return (
    <>
      <Group title="Appearance">
        <Item label="Theme" text="System follows the desktop's light or dark setting.">
          <div className="w-[228px]">
            <Seg<ThemeMode>
              options={[
                { v: 'light', label: 'Light' },
                { v: 'dark', label: 'Dark' },
                { v: 'system', label: 'System' }
              ]}
              value={theme}
              onChange={onTheme}
            />
          </div>
        </Item>
        <SchemeRow />
        <Item label="Zoom" text="Everything in the window, larger or smaller. Ctrl + and Ctrl − change it too, Ctrl 0 goes back to 120 %.">
          <div className="w-[300px]">
            <Seg<number>
              options={[1, 1.1, 1.2, 1.3, 1.4].map((v) => ({ v, label: `${Math.round(v * 100)} %` }))}
              value={w ? Math.round(w.zoom * 10) / 10 : undefined}
              onChange={(zoom) => setW({ zoom })}
            />
          </div>
        </Item>
        <PrefSeg
          k="motion"
          label="Motion"
          text="Animations, confetti and the moving dots. System follows the desktop's reduce-motion setting."
          options={[
            { v: 'system', label: 'System' },
            { v: 'reduce', label: 'Reduced' },
            { v: 'full', label: 'Full' }
          ]}
        />
        <ZenRow />
      </Group>
      <Group title="Start over">
        <Item label="Reset the look" text="Every setting on Sidebar, Sessions and Board goes back to how LARP came. Theme, zoom, notifications and your boards stay.">
          {reset ? (
            <div className="flex items-center gap-1.5">
              <Btn kind="ghost" className="h-7 px-2 text-[11.5px]" onClick={() => setReset(false)}>
                Cancel
              </Btn>
              <Btn
                kind="danger"
                className="h-7 px-2.5 text-[11.5px]"
                autoFocus
                onClick={() => {
                  resetPrefs()
                  resetNav()
                  try {
                    localStorage.removeItem(DONE_DEFAULT)
                  } catch {
                    /* storage off */
                  }
                  dispatchEvent(new Event(DONE_DEFAULT_EVENT))
                  setReset(false)
                }}
              >
                Reset
              </Btn>
            </div>
          ) : (
            <Btn className="h-7 px-2.5 text-[11.5px]" onClick={() => setReset(true)}>
              Reset…
            </Btn>
          )}
        </Item>
      </Group>
    </>
  )
}

// ---- Sidebar

export function Sidebar({ sidebar, onSidebarReset, onRail }: SettingsProps) {
  const [width, setWidth] = useState(sidebar.width)
  const [rail, setRail] = useState(sidebar.rail)
  return (
    <>
      <Group title="Entries" text="What shows at the top, above your sessions. A hidden one still opens from the palette (Ctrl K).">
        <NavSwitches />
      </Group>
      <Group>
        <PrefSwitch
          k="sidebar.boardBadges"
          label="Board badges"
          text="How many tickets on each board someone else changed or commented on since you looked. On the board's entry and its tab."
        />
      </Group>
      <Group title="Size">
        <Item label="Width" text={`${width} px. Drag the sidebar's right edge to change it.`}>
          <Btn
            className="h-7 px-2.5 text-[11.5px]"
            disabled={width === sidebar.standard}
            onClick={() => {
              onSidebarReset()
              setWidth(sidebar.standard)
            }}
          >
            Reset to {sidebar.standard} px
          </Btn>
        </Item>
        <Item label="Icons only" text="The same as Ctrl B.">
          <Switch
            label="Icons only"
            on={rail}
            onChange={(v) => {
              setRail(v)
              onRail(v)
            }}
          />
        </Item>
      </Group>
      <Group title="Session rows">
        <PrefSeg
          k="sidebar.sort"
          label="Order"
          text="Latest activity puts the session you last wrote to or that just finished on top, and holds still while the pointer is over the list; newest first keeps each session in its place; by state puts the ones that need you on top."
          options={[
            { v: 'latest', label: 'Latest activity' },
            { v: 'new', label: 'Newest first' },
            { v: 'status', label: 'By state' }
          ]}
        />
        <PrefSwitch k="sidebar.agentMarks" label="Agent logos" text="Claude Code, Antigravity or Codex at the end of each row." />
        <PrefSwitch k="sidebar.pr" label="Pull request icons" text="A session's pull request and its state; a click opens it." />
        <PrefSwitch k="sidebar.dimStopped" label="Dim stopped sessions" />
      </Group>
      <Group title="Bottom">
        <PrefSwitch k="sidebar.usage" label="Plan usage" text="How much of each account's limits is used." />
      </Group>
    </>
  )
}

// ---- Sessions

export function Sessions() {
  return (
    <>
      <Group title="Panes">
        <PrefSeg
          k="pane.view"
          label="A session opens as"
          text="Panes you switched by hand keep their view."
          options={[
            { v: 'chat', label: 'Chat' },
            { v: 'terminal', label: 'Terminal' }
          ]}
          width={180}
        />
      </Group>
      <Group title="Side panel">
        <PrefSeg
          k="panel.side"
          label="Side"
          text="Where the File and Changes panel sits next to a session's chat."
          options={[
            { v: 'left', label: 'Left' },
            { v: 'right', label: 'Right' }
          ]}
          width={180}
        />
        <PrefSwitch
          k="panel.open"
          label="Open by default"
          text="For sessions you have not opened or closed the panel in yet."
        />
        <PrefSeg
          k="browser.links"
          label="Web links open in"
          text="Links in a session's chat and terminal. Ctrl+click opens a link in the other one."
          options={[
            { v: 'panel', label: 'Side panel' },
            { v: 'system', label: 'Your browser' }
          ]}
          width={220}
        />
      </Group>
      <Group title="Chat">
        <PrefSeg
          k="chat.toolsOpen"
          label="Tool calls"
          text="A run of tool calls as one line, or with its calls listed."
          options={[
            { v: false, label: 'Folded' },
            { v: true, label: 'Open' }
          ]}
          width={180}
        />
        <PrefSeg
          k="composer.send"
          label="Send with"
          text="The other key makes a new line. With Ctrl Enter, Ctrl Enter no longer maximizes the pane while you type."
          options={[
            { v: 'enter', label: 'Enter' },
            { v: 'ctrl-enter', label: 'Ctrl Enter' }
          ]}
          width={180}
        />
      </Group>
      <Group title="Terminal">
        <PrefSeg
          k="terminal.fontSize"
          label="Font size"
          options={[11, 12, 13, 14, 15, 16].map((v) => ({ v, label: String(v) }))}
          width={260}
        />
        <PrefSwitch k="terminal.cursorBlink" label="Blinking cursor" />
      </Group>
    </>
  )
}

// ---- Board

type DoneMode = 'show' | 'fade' | 'collapse'
const readDone = (): DoneMode => {
  try {
    const v = localStorage.getItem(DONE_DEFAULT)
    return v === 'show' || v === 'fade' ? v : 'collapse'
  } catch {
    return 'collapse'
  }
}

/** A made-up card with everything a card can show, so the switches below show what they do. */
const SAMPLE: Issue = {
  key: 'KITE-42',
  summary: 'Tie the tail ribbons so they do not tangle in a crosswind, and test them on the hill',
  statusId: '1',
  statusName: 'In progress',
  statusCategory: 'indeterminate',
  type: 'Story',
  priority: 'High',
  parent: { key: 'KITE-7', summary: 'Spring flying day' },
  points: 3,
  labels: ['ribbons', 'outdoor', 'spring'],
  updated: '2026-12-01T10:00:00.000Z',
  descriptionHtml: null,
  inSprint: true,
  subtask: false,
  assignee: 'Robin Vale',
  mine: true,
  typeIcon: null,
  priorityIcon: null,
  avatar: null,
  cover: 'sample-cover',
  checklist: { done: 1, total: 4 }
}
const COVER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="110"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#e9b02c"/><stop offset="1" stop-color="#c2603f"/></linearGradient></defs><rect width="320" height="110" fill="url(#g)"/><path d="M40 90 L120 20 L200 70 L280 30" stroke="#fff" stroke-opacity=".55" stroke-width="5" fill="none"/></svg>'
)}`

export function Board() {
  const [done, setDone] = useState(readDone)
  return (
    <>
      <Group title="Opening a ticket">
        <PrefSeg
          k="ticket.open"
          label="A card click shows the ticket"
          text="In the ticket panel next to the board, or in a popup over it. Middle-click still opens its own tab."
          options={[
            { v: 'panel', label: 'In the panel' },
            { v: 'popup', label: 'In a popup' }
          ]}
          width={228}
        />
      </Group>
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)_252px] items-start gap-4">
        <Group title="On a card" className="mt-0!">
          <PrefSwitch k="card.cover" label="Cover image" />
          <PrefSwitch k="card.typeIcon" label="Type icon" />
          <PrefSwitch k="card.key" label="Ticket key" />
          <PrefSwitch k="card.unread" label="Unread dot" text="Someone else changed it since you looked." />
          <PrefSwitch k="card.agents" label="Sessions on it" />
          <PrefSwitch k="card.points" label="Story points" />
          <PrefSwitch k="card.priority" label="Priority" text="Medium never shows." />
          <PrefSwitch k="card.assignee" label="Assignee" />
          <PrefSwitch k="card.parent" label="Epic or parent" />
          <PrefSeg
            k="card.labels"
            label="Labels"
            options={[
              { v: 0, label: 'None' },
              { v: 1, label: '1' },
              { v: 2, label: '2' },
              { v: 99, label: 'All' }
            ]}
            width={200}
          />
          <PrefSwitch k="card.checklist" label="Checklist count" />
          <PrefSwitch k="card.subtasks" label="Sub-task progress" />
          <PrefSeg
            k="card.lines"
            label="Title lines"
            options={[1, 2, 3, 4, 6].map((v) => ({ v, label: String(v) }))}
            width={200}
          />
        </Group>
        <div className="sticky top-0">
          <h3 className="mb-1.5 text-[11.5px] font-medium text-fg-3">Preview</h3>
          <div className="rounded-xl border border-line bg-surface-2/60 p-3">
            <IconContext.Provider value={{ 'sample-cover': COVER }}>
              <CardView issue={SAMPLE} unread progress={{ done: 2, total: 3 }} />
            </IconContext.Provider>
          </div>
        </div>
      </div>
      <Group title="Columns">
        <Item label="Done columns" text="For boards where you have not picked a mode in the board's header.">
          <div className="w-[228px]">
            <Seg<DoneMode>
              options={[
                { v: 'show', label: 'Show' },
                { v: 'fade', label: 'Fade' },
                { v: 'collapse', label: 'Collapse' }
              ]}
              value={done}
              onChange={(v) => {
                setDone(v)
                try {
                  localStorage.setItem(DONE_DEFAULT, v)
                } catch {
                  /* storage off */
                }
                dispatchEvent(new Event(DONE_DEFAULT_EVENT))
              }}
            />
          </div>
        </Item>
        <PrefSeg
          k="board.emptyColumns"
          label="Empty columns"
          text="Folded ones open while you drag a card."
          options={[
            { v: true, label: 'Show' },
            { v: false, label: 'Fold' }
          ]}
          width={180}
        />
      </Group>
      <Group title="Above the board">
        <PrefSwitch k="board.header.dates" label="Sprint dates" text="Each piece shows only when the board is wide enough for it." />
        <PrefSwitch k="board.header.progress" label="Progress bar" />
        <PrefSwitch k="board.header.counts" label="Counts and story points" />
        <PrefSwitch k="board.header.fetched" label="When it was fetched" />
      </Group>
      <Group title="Moving cards">
        <PrefSwitch k="board.confetti" label="Confetti" text="When a card lands in a done column." />
      </Group>
    </>
  )
}

// ---- Notifications

export function Notifications() {
  const [w, setW] = useWindowPrefs()
  const n = w?.notify
  const row = (k: keyof NotifyPrefs, label: string, text: string) => (
    <Item label={label} text={text}>
      {n ? <Switch label={label} on={n[k]} onChange={(v) => setW({ notify: { [k]: v } })} /> : <div className="h-5 w-9" />}
    </Item>
  )
  return (
    <>
      <Group title="When the window is not in front">
        {row('attention', 'A session needs you', 'It asks for a permission or a choice.')}
        {row('waiting', 'A session finished its turn', 'Your move.')}
        {row('wakeups', 'Also for background wake-ups', 'A turn that a Monitor event, a finished background command or a scheduled wake-up started. Off: only turns you started ring.')}
        {row('board', 'Others changed your tickets', 'A comment, a move or a new card. More than three at once come as one.')}
      </Group>
      <Group title="Sound">{row('sound', 'Play a sound', "The desktop's notification sound.")}</Group>
    </>
  )
}
