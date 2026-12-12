import { Hint } from "@/components/ui/tooltip";
import { HelperGates } from "./HelperCard";
import { EscalationBar, PickBadge } from "./ModelPick";
import { getPref, reducedMotion, sendKey, sendKeys, usePref } from "@/lib/prefs";
import { actedWithin, layoutTransition } from "@/lib/zen.mts";
import { dockInstant, SLIDE } from "@/lib/sidedock.mts";
import {
  ArrowUp,
  Check,
  ClipboardList,
  Columns3,
  FastForward,
  FilePen,
  FileText,
  Hand,
  ListEnd,
  Maximize2,
  MessageSquareText,
  Minimize2,
  Play,
  ShieldOff,
  Square,
  X,
  XCircle,
  Bot,
  PanelRight,
  PanelLeft,
  Plus,
  SquareArrowOutDownLeft,
  SquareArrowOutUpRight,
} from "lucide-react";
import { memo, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  Session,
  StartRequest,
  TranscriptItem,
} from "../../../../shared/protocol";
import { ChatView } from "./ChatView";
import { SessionBar } from "./SessionTools";
import { DockedPanel, PoppedPanel, type SideCtx } from "./side/SidePanel";
import { closeTab as closeSideTab, togglePanel, useSide, useSideDefaults } from "@/lib/sidepanel";
import { Armchair, Moon, Sunrise, Workflow } from "lucide-react";
import { Office } from "../office/Office";
import { ForgePage } from "./ForgePage";
import { DailyPane } from "./DailyPane";
import { EveningPane } from "./ReviewEvening";
import { LocalVoiceButton, VoiceButton } from "./VoiceButton";
import { ForgeDot } from "./ForgeDot";
import { ManagerGlyph } from './ManagerIcon';
import { StatusIcon } from "./StatusIcon";
import { BoardPane, PagePane, TicketPane } from "../board/Panes";
import { ExtensionPane, useExtensions } from "../extensions";
import { ConfluenceGlyph, usePageTitle } from "../board/Confluence";
import { HoldBoards, useBoards, useTicketDrag } from "../board/store";
import { boardBadge } from "../board/unread.mts";
import { WebAppPane } from "./WebAppPane";
import { useAppBadges, useWebApps } from "@/lib/webapps";
import { APP_ICON } from "@/lib/webapp-nav.mts";
import { KEY } from "../../../../shared/keys.mts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";
import {
  type DragItem,
  justDragged,
  pressToDrag,
  type Target,
  useDrag,
} from "@/lib/drag";
import {
  BOARD,
  isBoardTab,
  trackerOfBoardTab,
  isPage,
  isTicketTab,
  APP,
  isAppTab,
  isTool,
  isSideTab,
  isAgentTab,
  parseAgentTab,
  isDraftTab,
  keptTabs,
  ownerOf,
  type Node,
  type Pane,
  PAGE,
  type Split,
  TICKET,
  OFFICE,
  FORGE,
  DAILY,
  EVENING,
  type View,
  TICKET_TAB,
} from "@/lib/layout";
import { AnimatePresence, motion } from "motion/react";
import { backgroundOf, base, COLOR, groupOf, labelOf, stepOf } from "@/lib/session";
import {
  type Choice,
  formKeys,
  modalUp,
  type FormRow,
  keysFor,
  readScreen,
  type ScreenState,
} from "../../../../shared/screen.mts";
import { PromptCard } from "./PromptCard";
import { DialogCard, FormCard } from "./DialogCards";
import { selectOptions, stepToward } from "@/lib/dialogcard.mts";
import { composerKey, promptKey } from "@/lib/promptcard.mts";
import { fits } from "../../../../shared/pending.mts";
import { agyKeysFor, readAgyScreen } from "../../../../shared/agy-screen.mts";
import { agentOf, AGENT_SHORT, FEATURES } from "../../../../shared/agent-kind.mts";
import { failedExit } from "../../../../shared/exit.mts";
import { CONTINUE_TEXT } from "../../../../shared/blocked.mts";
import { SELF_ARCHIVED_LINE } from "../../../../shared/self-archive.mts";
import { AgentTag, AgyModelSwitch, CodexModelMenu, useAgents } from "./AgentBits";
import { AgentView } from "./AgentView";
import { AgentMark } from "./AgentCard";
import { useAgents as useSessionAgents } from "@/lib/agents";
import { agentHeadWithoutText, agentStatus } from "../../../../shared/agent-view.mts";
import {
  focus as focusTerm,
  holdFits,
  reprioritize,
  key,
  keys,
  mount,
  onDraw,
  screen,
  setDragging,
  submit,
} from "@/lib/terms";
import { onTicketContext, ticketContext } from "@/lib/ticketctx";
import { TicketContext } from "@/lib/tickets";
import { clearQuotes, onQuoteAdded, removeQuote, useQuotes } from "@/lib/quotes";
import { withQuotes } from "../../../../shared/quotes.mts";
import { QuoteChips } from "./Quotes";
import { useTranscript } from "@/lib/transcripts";
import { afterPaint, HIDDEN, PARKED, Shown, useLetGo, useShown } from "@/lib/shown";
import { overlay, useLatest } from "@/lib/stable";
import { wakeIn } from "./dots/engine";
import { sentAlive, shownWaiting, unsent, waiting, type Sent } from "../../../../shared/queue.mts";
import {
  fileUrl,
  PictureStrip,
  pastedFiles,
  sendWhenReady,
  useEarlyPasteGuard,
  usePictureFiles,
} from "./Pictures";
import { firstPrompt, isMiddle } from "@/lib/firstprompt.mts";
import { ContextMenu as ContextUsage, ModelMenu } from "./ComposerMenus";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { toast } from "sonner";
import { WorkingLine } from "./WorkingLine";
import { Fade, Reveal, still } from "./Reveal";
import { AccountTag, accountName, useAccounts } from "@/lib/accounts";
import { landIn, lastPlace, PlaceChips, rememberPlace, splitOrigin, usePlaces } from "./Place";
import { firstPlace, NOWHERE, type Place, placeOfSession, placeOfTicket, settle } from "@/lib/place.mts";

export interface PaneActions {
  sessions: Record<string, Session>;
  /** The daemon answers; null until the app has asked it once. */
  online: boolean | null;
  /** Ticket title for a session, from jiradash. */
  title: (s: Session) => string | null;
  ticketTitle: (key: string) => string | null;
  focused: string | null;
  maximized: string | null;
  setFocused: (paneId: string) => void;
  /** A tab or session was dragged onto a pane's side, middle or tab bar. */
  drop: (item: DragItem, target: Target) => void;
  /** `draft`: the new-session tab it was picked in, which it replaces. */
  activate: (paneId: string, session: string, draft?: string | null) => void;
  /**
   * Starts a session in that pane; null when it did not start (the user was told). `draft`: the new-session tab
   * it was started from, which it replaces.
   */
  startIn: (paneId: string, req: StartRequest, draft?: string | null) => Promise<Session | null>;
  /** Only one, empty pane: the quick start becomes the welcome screen. */
  only: boolean;
  closeTab: (paneId: string, session: string) => void;
  close: (paneId: string) => void;
  toggleMax: (paneId: string) => void;
  resize: (splitId: string, sizes: number[]) => void;
  setView: (paneId: string, view: View) => void;
  setStrip: (paneId: string, px: number) => void;
  /** The session's context menu items (the same as in the list). */
  sessionMenu: (s: Session) => React.ReactNode;
  stop: (session: string) => void;
  resume: (session: string) => void;
  /**
   * Bring a session into view (as a click in the list does). `from`: the pane whose content asked, so a new tab
   * there opens right after its current one.
   */
  show: (session: string, from?: string) => void;
  /** Move a session's side panel into a pane of its own, or back next to its chat. */
  popOut: (session: string) => void;
  popIn: (session: string) => void;
  /** Whether the session's side panel is in a pane of its own. */
  isPopped: (session: string) => boolean;
}

/**
 * `a` is one object for the app's life that reads the latest actions; `stamp` changes with the data in them. A
 * pane, a tab or a shown tab's content renders when its own part of the layout or that data changes, not on every
 * change elsewhere in the app.
 */
export const NodeView = memo(function NodeView({ node, a, stamp, nested = false }: { node: Node; a: PaneActions; stamp: object; nested?: boolean }) {
  // The root is always a split, a lone pane one of one kid: a pane split in two, or the last of two, stays at the
  // same place in the tree, so it stays mounted (its terminals, chats and scroll places with it). A pane in a
  // split that goes the other way still moves one level and mounts again.
  if (node.t === "pane") return nested ? <PaneView pane={node} a={a} stamp={stamp} /> : <SplitView split={alone(node)} a={a} stamp={stamp} />;
  return <SplitView split={node} a={a} stamp={stamp} />;
});

const alone = (p: Pane): Split => ({ t: "split", id: `${p.id}:alone`, dir: "row", kids: [p], sizes: [1] });

/** How long a split takes to give a new pane its room or a closed pane's room to the others. */
const RESIZE_MS = 200;

function SplitView({ split, a, stamp }: { split: Split; a: PaneActions; stamp: object }) {
  const box = useRef<HTMLDivElement>(null);
  const row = split.dir === "row";
  const cells = useRef<(HTMLDivElement | null)[]>([]);
  // A kid that came grows from nothing while the others make room; a kid that went gives its room back the same
  // way (CSS: .sm-cell, .sm-grow). Not on the first render, under reduced motion, or in zen when I did not just
  // do it. Terminals fit once at the end.
  const ids = split.kids.map((k) => k.id);
  const kidsBefore = useRef<string[] | null>(null);
  const growing = useRef<Set<string>>(new Set());
  const movingUntil = useRef(0);
  const before = kidsBefore.current;
  if (before && (ids.length !== before.length || ids.some((id, i) => id !== before[i]))) {
    const on = !reducedMotion() && !still();
    growing.current = new Set(on ? ids.filter((id) => !before.includes(id)) : []);
    movingUntil.current = on ? performance.now() + RESIZE_MS + 40 : 0;
  }
  kidsBefore.current = ids;
  const moving = performance.now() < movingUntil.current;
  const [, settle] = useState(0);
  const key = ids.join(" ");
  useLayoutEffect(() => {
    const left = movingUntil.current - performance.now();
    if (left <= 0) return;
    holdFits(left);
    const t = setTimeout(() => {
      growing.current = new Set();
      settle((n) => n + 1);
    }, left);
    return () => clearTimeout(t);
  }, [key]);
  // Dragging moves the two neighbours directly in the DOM (smooth); the layout is saved on release.
  const drag = (i: number) => (e: React.PointerEvent) => {
    const el = box.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const total = row ? rect.width : rect.height;
    const start = row ? e.clientX : e.clientY;
    const sizes = [...split.sizes];
    const pair = sizes[i] + sizes[i + 1];
    const min = 120 / total;
    let next = sizes;
    setDragging(true);
    const move = (ev: PointerEvent): void => {
      const d = ((row ? ev.clientX : ev.clientY) - start) / total;
      const left = Math.min(pair - min, Math.max(min, sizes[i] + d));
      next = [...sizes];
      next[i] = left;
      next[i + 1] = pair - left;
      const a0 = cells.current[i];
      const a1 = cells.current[i + 1];
      if (a0) a0.style.flex = `${next[i]} 1 0`;
      if (a1) a1.style.flex = `${next[i + 1]} 1 0`;
    };
    const up = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      setDragging(false);
      a.resize(split.id, next);
    };
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div
      ref={box}
      className={[
        "flex h-full w-full min-h-0 min-w-0",
        row ? "flex-row" : "flex-col",
      ].join(" ")}
    >
      {split.kids.map((k, i) => (
        <div key={k.id} className="contents">
          <div
            ref={(el) => void (cells.current[i] = el)}
            className={["min-h-0 min-w-0", moving ? "sm-cell" : "", moving && growing.current.has(k.id) ? "sm-grow" : ""].join(" ")}
            style={{ flex: `${split.sizes[i]} 1 0` }}
          >
            <NodeView node={k} a={a} stamp={stamp} nested />
          </div>
          {i < split.kids.length - 1 && (
            <div
              onPointerDown={drag(i)}
              className={[
                "group relative shrink-0",
                row ? "w-[7px] cursor-col-resize" : "h-[7px] cursor-row-resize",
              ].join(" ")}
            >
              <span
                className={[
                  "absolute rounded-full bg-transparent transition-colors group-hover:bg-brand/50 group-active:bg-brand",
                  row
                    ? "inset-y-2 left-[3px] w-px"
                    : "inset-x-2 top-[3px] h-px",
                ].join(" ")}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** How a board tab looks in a tab bar. */
const TOOL: Record<string, { label: string; icon: React.ReactNode }> = {
  [BOARD]: { label: "Board", icon: <Columns3 size={12} /> },
  [TICKET]: { label: "Ticket", icon: <FileText size={12} /> },
  [OFFICE]: { label: "Office", icon: <Armchair size={12} /> },
  [FORGE]: { label: "Forge", icon: <Workflow size={12} /> },
  [DAILY]: { label: "Daily", icon: <Sunrise size={12} /> },
  [EVENING]: { label: "End of day", icon: <Moon size={12} /> },
};

/** Tabs slide when one is moved, inserted or closed. */
const TAB_MOVE = { type: "spring", stiffness: 560, damping: 40 } as const;
/** The same, with the fade and grow of a tab that opens or closes. */
const TAB_IN = { ...TAB_MOVE, opacity: { duration: 0.15 }, scale: { duration: 0.18, ease: [0.2, 0, 0, 1] } } as const;
const TAB_LOOK = {
  in: { opacity: 1, scale: 1, pointerEvents: "auto" as const },
  dragged: { opacity: 0.35, scale: 1, pointerEvents: "auto" as const },
  // A tab that goes takes no clicks while it fades.
  out: (h: { none: boolean }) => (h.none ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.92, pointerEvents: "none" as const }),
};

/**
 * Whether a press in a pane's header lands where a double-click maximizes the pane: a tab or the strip's empty
 * space, never a button or a field. Menus and tooltips opened from the header are portals: React passes their
 * events up through the header, but they are not inside it.
 */
function maxSpot(e: React.SyntheticEvent<HTMLElement>): boolean {
  const t = e.target;
  if (!(t instanceof Element) || !e.currentTarget.contains(t)) return false;
  if (t.closest("button, a, input, textarea, select, [role=button], [role=menuitem], [contenteditable]")) return false;
  return t === e.currentTarget || !!t.closest("[data-tabbar]");
}

/** Maximize and restore take as long as the side panel's slide. */
const MAX_MS = SLIDE.duration * 1000;

/** Pane ids that have shown in this window. */
const seenPanes = new Set<string>();

function PaneView({ pane, a, stamp }: { pane: Pane; a: PaneActions; stamp: object }) {
  const tool = isTool(pane.session) ? pane.session : null;
  const s = pane.session && !tool ? a.sessions[pane.session] : undefined;
  const ref = useRef<HTMLDivElement>(null);
  const focused = a.focused === pane.id;
  const defaultView = usePref("pane.view");
  // A pane saved with the crew view (gone since helpers show as cards in the chat) shows the chat.
  const want: View = (pane.view as string) === "crew" ? "chat" : (pane.view ?? defaultView);
  const view = want;
  // The tabs that stay mounted, hidden, after a switch away: in a stable order, since moving a kept view in the
  // DOM would lose its scroll position. A session tab waits until its session is known.
  const kept = useRef<string[]>([]);
  kept.current = keptTabs(kept.current, pane.session, pane.tabs, KEEP, (t) => isTool(t) || !!a.sessions[t]);
  const keptOrder = [...kept.current].sort();
  // Another pane is maximized: this one stays mounted under it, hidden, with every tab it keeps. While that pane
  // grows over it, it still shows.
  const coverNow = !!a.maximized && a.maximized !== pane.id;
  const [coverLate, setCoverLate] = useState(coverNow);
  useEffect(() => {
    if (!coverNow) return setCoverLate(false);
    if (reducedMotion() || still()) return setCoverLate(true);
    const t = setTimeout(() => setCoverLate(true), MAX_MS + 20);
    return () => clearTimeout(t);
  }, [coverNow]);
  const covered = coverNow && coverLate;
  // Maximize and restore move the pane's box between its place in the split and the whole pane area. Restoring,
  // it stays over the others until it is back in its place.
  const maxedNow = a.maximized === pane.id;
  const [restoring, setRestoring] = useState(false);
  const maxedBefore = useRef(maxedNow);
  if (maxedBefore.current !== maxedNow) {
    maxedBefore.current = maxedNow;
    if (!maxedNow && !reducedMotion() && !still()) setRestoring(true);
  }
  const maxed = maxedNow || restoring;
  const maxAnim = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || (!maxedNow && !restoring)) return;
    const full = el.getBoundingClientRect();
    const cell = el.parentElement?.getBoundingClientRect();
    if (!cell || (maxedNow && (reducedMotion() || still()))) return;
    const place = { top: `${cell.top - full.top}px`, right: `${full.right - cell.right}px`, bottom: `${full.bottom - cell.bottom}px`, left: `${cell.left - full.left}px` };
    const whole = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
    // A browser page in any pane is a native view on top of the window: a picture of it stands in while this moves.
    const area = el.offsetParent;
    area?.setAttribute("data-sliding", "");
    holdFits(MAX_MS + 40);
    maxAnim.current?.cancel();
    const an = el.animate(maxedNow ? [place, whole] : [whole, place], { duration: MAX_MS, easing: `cubic-bezier(${SLIDE.ease.join(",")})`, fill: maxedNow ? "none" : "forwards" });
    maxAnim.current = an;
    an.onfinish = () => {
      area?.removeAttribute("data-sliding");
      if (!maxedNow) setRestoring(false);
    };
    an.oncancel = () => area?.removeAttribute("data-sliding");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxedNow]);
  // Back in its place: the box the animation held goes.
  useLayoutEffect(() => {
    if (!restoring && !maxedNow && maxAnim.current) {
      maxAnim.current.cancel();
      maxAnim.current = null;
    }
  }, [restoring, maxedNow]);
  useEffect(() => {
    if (maxedNow && restoring) setRestoring(false);
  }, [maxedNow, restoring]);
  const side = useSide(s?.id);
  const defaults = useSideDefaults();
  const popped = !!s && a.isPopped(s.id);
  const docked = !!s && !!side?.open && !popped;
  // The pane of a popped-out panel has the button that puts it back next to its chat.
  const sideOf = tool && isSideTab(tool) ? a.sessions[ownerOf(tool)] : undefined;
  // What this pane's content opens (a helper from its lead, a session from the office) is a tab opened from
  // the current one. The same object for the pane's life: its other fields read App's latest actions when used.
  const paneId = useLatest({ id: pane.id });
  const bodyA = useMemo(() => overlay(a, { show: (id: string) => a.show(id, paneId.id) }), [a, paneId]);

  // The active tab stays in view when the strip scrolls: after a key steps or moves it, or a tab opens.
  // offsetLeft (the strip is its offset parent) ignores the transform of a tab that is still sliding.
  const strip = useRef<HTMLDivElement>(null);
  // Whether the last two presses in the header were on a tab or the strip. A button that closes a tab or the pane
  // moves what is under the pointer, so the second press of a quick double-click on it lands on a tab.
  const presses = useRef<boolean[]>([]);
  useEffect(
    () =>
      afterPaint(() => {
        const bar = strip.current;
        const tab = pane.session ? bar?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(pane.session)}"]`) : null;
        if (!bar || !tab) return;
        const left = tab.offsetLeft;
        const right = left + tab.offsetWidth;
        if (left < bar.scrollLeft) bar.scrollLeft = left;
        else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth;
      }),
    [pane.session, pane.tabs],
  );

  // A pane fades in once, when it is new. One that mounts again (moved a level in the tree) is not new.
  const [isNew] = useState(() => !seenPanes.has(pane.id));
  useEffect(() => void seenPanes.add(pane.id), [pane.id]);
  useLetGo(ref, !covered);
  return (
    <section
      ref={ref}
      data-pane={pane.id}
      data-pane-hidden={covered ? "" : undefined}
      data-tab-hidden={covered ? "" : undefined}
      style={covered ? HIDDEN : undefined}
      onMouseDown={() => a.setFocused(pane.id)}
      className={[
        "group/pane @container/pane flex min-h-0 flex-col overflow-hidden rounded-xl border bg-surface transition-[border-color,box-shadow] duration-200",
        // Maximized: over the whole pane area (App's area is the positioned box), its place in the split left empty.
        maxed ? "absolute inset-0 z-20" : "relative h-full",
        focused ? "border-line-strong" : "border-line",
        isNew ? "pane-in" : "",
      ].join(" ")}
    >
      <header
        onPointerDownCapture={(e) => {
          presses.current = [presses.current[presses.current.length - 1] ?? false, maxSpot(e)];
        }}
        onDoubleClick={(e) => {
          if (presses.current.every(Boolean) && maxSpot(e)) a.toggleMax(pane.id);
        }}
        className="relative flex h-9 shrink-0 items-center gap-0.5 px-1.5 select-none"
      >
        <div
          ref={strip}
          data-tabbar
          className="relative flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-x-auto [scrollbar-width:none]"
        >
          {/* A tab that opens fades and grows in; one that closes leaves the row at once (popLayout) and fades
              while the others slide into its place. */}
          <AnimatePresence mode="popLayout" initial={false} custom={{ none: still() }}>
            {pane.tabs.map((id) => (
              <TabFor
                key={id}
                id={id}
                paneId={pane.id}
                active={id === pane.session}
                tabs={pane.tabs}
                a={a}
                stamp={stamp}
              />
            ))}
          </AnimatePresence>
        </div>
        {/* The pane's buttons have a place of their own at the end of the strip, so no tab ever sits under them;
            the strip scrolls before it reaches them. The place is as wide as the most buttons any tab of the pane
            brings, so switching tabs does not resize the tabs. */}
        <div
          data-pane-tools
          style={{ minWidth: toolsWidth(pane, a, pane.view ?? defaultView) }}
          className={[
            "flex h-6 shrink-0 items-center justify-end gap-0.5 pl-1 transition-opacity",
            a.only ? "hidden" : "",
            docked
              ? "opacity-100"
              : "opacity-0 group-hover/pane:opacity-100 focus-within:opacity-100",
          ].join(" ")}
        >
          {/* Pop-out sits left of the panel's toggle, and only while the panel is open beside the chat. */}
          {s && docked && (
            <Icon label="Pop out the side panel into its own pane" onClick={() => a.popOut(s.id)}>
              <SquareArrowOutUpRight size={12} />
            </Icon>
          )}
          {sideOf && (
            <Icon label="Put the side panel back next to the chat" onClick={() => a.popIn(sideOf.id)}>
              <SquareArrowOutDownLeft size={12} />
            </Icon>
          )}
          {s && (
            <Icon
              label={docked ? "Close side panel" : popped ? "Show side panel" : "Side panel"}
              on={docked || popped}
              onClick={() => (popped ? a.popOut(s.id) : togglePanel(s.id))}
            >
              {defaults.side === "left" ? <PanelLeft size={12} /> : <PanelRight size={12} />}
            </Icon>
          )}
          {s && view === "terminal" && (
            <Icon label="Chat view" onClick={() => a.setView(pane.id, "chat")}>
              <MessageSquareText size={12} />
            </Icon>
          )}
          <Icon
            label={a.maximized === pane.id ? "Restore" : "Maximize"}
            onClick={() => a.toggleMax(pane.id)}
          >
            {a.maximized === pane.id ? (
              <Minimize2 size={11} />
            ) : (
              <Maximize2 size={11} />
            )}
          </Icon>
          <Icon
            label="Close pane (sessions keep running)"
            onClick={() => a.close(pane.id)}
          >
            <X size={12} />
          </Icon>
        </div>
      </header>
      <TicketDropHint pane={pane} s={s} />
      {/* A session's side panel sits in its tab's body (SessionBody), so a kept tab keeps its panel too. */}
      <div className="@container/pane relative min-h-0 min-w-0 flex-1">
        {!tool && !s && (
          a.online === false ? (
            <DaemonDown />
          ) : a.online ? (
            <QuickStart paneId={pane.id} big={a.only} a={a} />
          ) : null
        )}
        {keptOrder.map((id) => {
          const active = id === pane.session && !covered;
          if (isTool(id))
            return <ToolBody key={id} tool={id} paneId={pane.id} active={active} a={bodyA} stamp={stamp} />;
          const k = a.sessions[id];
          return (
            k && (
              <SessionBody
                key={id}
                s={k}
                paneId={pane.id}
                view={want}
                focused={focused}
                active={active}
                a={bodyA}
                stamp={stamp}
              />
            )
          );
        })}
      </div>
    </section>
  );
}

/**
 * How many tabs a pane keeps mounted, of any kind: the one it shows and the ones shown last before it. A tab past
 * it mounts again when it shows, from the transcripts the store still follows (lib/transcripts.ts) and the
 * place its chat was scrolled to.
 */
const KEEP = 8;

/** A hidden tab does not render. A shown one renders when one of its props changes. */
function sameBody<P extends { active: boolean }>(prev: P, next: P): boolean {
  if (!prev.active && !next.active) return true;
  for (const k of Object.keys(next) as (keyof P)[]) if (prev[k] !== next[k]) return false;
  return true;
}

/**
 * The app-wide values a hidden tab keeps from when it hid: the tickets and the boards. A new one renders every
 * consumer, and every chat row with Markdown is one: a board refresh re-rendered all rows of every kept chat,
 * 1.7 s of work in one go while idle. A tab that shows again takes the current values.
 */
function HoldWhileHidden({ children }: { children: ReactNode }) {
  const shown = useShown();
  const now = useContext(TicketContext);
  const held = useRef(now);
  if (shown) held.current = now;
  return (
    <TicketContext.Provider value={held.current}>
      <HoldBoards>{children}</HoldBoards>
    </TicketContext.Provider>
  );
}

/**
 * A session tab's content: its chat or terminal view, or the resume button. A pane keeps this mounted
 * while the tab is hidden, so a switch back shows it at once and where it was scrolled to. While hidden it does
 * not render (the comparator below) and what is in it holds still (`Shown`): new transcript lines, timers and
 * loaders wait until it shows. Inert, it takes no focus, keys or find-in-page hits.
 */
const SessionBody = memo(
  function SessionBody({
    s,
    paneId,
    view,
    focused,
    active,
    a,
  }: {
    s: Session;
    paneId: string;
    view: View;
    focused: boolean;
    /** The tab the pane shows. */
    active: boolean;
    /** Changes with the data in `a` (see PaneView). */
    stamp: object;
    a: PaneActions;
  }) {
    const box = useRef<HTMLDivElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const running = !!s.running;
    // The chat's hidden host yields the terminal to the side panel's Terminal tab; the terminal view keeps it.
    // A hidden tab keeps its host at the lowest priority: the terminal stays in the document across switches.
    const prio = active && view !== "chat" ? 2 : 0;
    const prioNow = useRef(prio);
    prioNow.current = prio;
    useEffect(() => {
      if (!running || !host.current) return;
      return mount(s.id, host.current, prioNow.current);
    }, [s.id, running, view]);
    useEffect(() => {
      if (running && host.current) reprioritize(s.id, host.current, prio);
    }, [s.id, running, prio]);
    useEffect(() => {
      if (active && focused && running && view === "terminal") focusTerm(s.id);
    }, [active, focused, s.id, running, view]);
    // Loaders in it left the frame loop while it was hidden.
    useLayoutEffect(() => {
      if (active && box.current) wakeIn(box.current);
    }, [active]);
    useLetGo(box, active);
    // The side panel docked beside the chat. It belongs to the tab, so a switch to another session tab and back
    // finds it as it was, with every view in it (SidePanel.tsx). It slides only when it opens or closes here.
    const side = useSide(s.id);
    const defaults = useSideDefaults();
    const popped = a.isPopped(s.id);
    const docked = !!side?.open && !popped;
    const zen = usePref("zen");
    const instant = dockInstant({ was: s.id, now: s.id, popped, zen, acted: actedWithin(performance.now()) });
    // The same object while nothing in it changed, so a side tab switch does not render the view it shows.
    const sessions = a.sessions;
    const ctx: SideCtx = useMemo(
      () => ({
        sessions,
        show: a.show,
        paneTerminal: view === "terminal",
        toPaneTerminal: () => {
          a.setView(paneId, "terminal");
          closeSideTab(s.id, "terminal");
        },
      }),
      [sessions, a, view, paneId, s.id],
    );
    const dock = (at: "left" | "right") => (
      // Positioned (the body): a closing panel leaves the layout at once and slides out over the chat from here.
      <AnimatePresence initial={false} mode="popLayout" custom={instant}>
        {docked && side && defaults.side === at && (
          <DockedPanel key="dock" s={s} state={side} ctx={ctx} side={at} instant={instant} />
        )}
      </AnimatePresence>
    );
    return (
      <div
        ref={box}
        data-tab-body={s.id}
        data-tab-hidden={active ? undefined : ""}
        className="absolute inset-0 flex"
        style={active ? undefined : HIDDEN}
      >
        <Shown.Provider value={active}>
          <HoldWhileHidden>
          {dock("left")}
          {/* Its own container, so the chat's container queries measure the chat, not chat plus panel. */}
          <div className="@container/pane relative min-h-0 min-w-0 flex-1">
          {view === "chat" ? (
            <ChatPane s={s} running={running} focused={focused} active={active} host={host} a={a} paneId={paneId} />
          ) : running ? (
            <div ref={host} className="absolute inset-0 pr-1 pb-1 pl-2.5" style={active ? undefined : PARKED} />
          ) : (
            <div className="grid h-full place-items-center text-[12.5px] text-fg-3">
              <button onClick={() => a.resume(s.id)} className="flex items-center gap-1.5 hover:text-fg">
                <Play size={12} /> Resume {s.key ?? s.name}
              </button>
            </div>
          )}
          </div>
          {dock("right")}
          </HoldWhileHidden>
        </Shown.Provider>
      </div>
    );
  },
  // A tab that stays hidden does not render; it does once it shows, with what changed meanwhile.
  sameBody,
);

/**
 * A tool tab's content (a board, the ticket, the office, the Forge, a page, a web app, a popped-out
 * side panel, a new-session form), kept mounted like a session tab: hidden, it does not render from its pane,
 * and what runs in it holds still through `Shown` (polls, cursors, the web page's native view, loops).
 */
const ToolBody = memo(
  function ToolBody({
    tool,
    paneId,
    active,
    a,
  }: {
    tool: string;
    paneId: string;
    active: boolean;
    a: PaneActions;
    /** Changes with the data in `a` (see PaneView). */
    stamp: object;
  }) {
    const box = useRef<HTMLDivElement>(null);
    const ext = useExtensions().panelOf(tool);
    const sideOwner = isSideTab(tool) ? a.sessions[ownerOf(tool)] : undefined;
    const agentOwner = isAgentTab(tool) ? a.sessions[ownerOf(tool)] : undefined;
    useLayoutEffect(() => {
      if (active && box.current) wakeIn(box.current);
    }, [active]);
    useLetGo(box, active);
    return (
      <div
        ref={box}
        data-tab-body={tool}
        data-tab-hidden={active ? undefined : ""}
        className="absolute inset-0"
        style={active ? undefined : HIDDEN}
      >
        <Shown.Provider value={active}>
          <HoldWhileHidden>
          {isDraftTab(tool) ? (
            a.online === false ? <DaemonDown /> : <QuickStart paneId={paneId} draft={tool} big={false} a={a} />
          ) : sideOwner ? (
            <PoppedPanel s={sideOwner} ctx={{ sessions: a.sessions, show: a.show, paneTerminal: false }} />
          ) : isSideTab(tool) ? (
            <div className="grid h-full place-items-center text-[12.5px] text-fg-3">That session is gone.</div>
          ) : isAgentTab(tool) ? (
            agentOwner ? (
              <AgentView s={agentOwner} agentId={parseAgentTab(tool)?.agentId ?? ""} where="tab" />
            ) : (
              <div className="grid h-full place-items-center text-[12.5px] text-fg-3">That session is gone.</div>
            )
          ) : isBoardTab(tool) ? (
            <BoardPane tracker={trackerOfBoardTab(tool)} />
          ) : tool === TICKET ? (
            <TicketPane />
          ) : tool === OFFICE ? (
            <Office sessions={a.sessions} online={a.online} onOpen={a.show} />
          ) : tool === FORGE ? (
            <ForgePage sessions={a.sessions} onOpen={a.show} />
          ) : tool === DAILY ? (
            <DailyPane onOpen={a.show} sessions={a.sessions} />
          ) : tool === EVENING ? (
            <EveningPane onOpen={a.show} />
          ) : ext ? (
            <ExtensionPane ext={ext} />
          ) : isTicketTab(tool) ? (
            <TicketPane fixed={tool.slice(TICKET_TAB.length)} />
          ) : isPage(tool) ? (
            <PagePane url={tool.slice(PAGE.length)} />
          ) : isAppTab(tool) ? (
            <WebAppPane id={tool.slice(APP.length)} />
          ) : null}
          </HoldWhileHidden>
        </Shown.Provider>
      </div>
    );
  },
  sameBody,
);

/**
 * Room for the pane's buttons: maximize and close, plus the side panel and chat view buttons its tabs bring.
 * A session tab needs the side panel's toggle and its pop-out. The pop-out shows only while the panel is open, but
 * its place is kept, so opening the panel does not resize the tabs. A popped-out panel's tab needs the button
 * that puts it back.
 */
function toolsWidth(pane: Pane, a: PaneActions, view: View): number {
  const sessions = pane.tabs.map((t) => a.sessions[t]).filter(Boolean);
  const n =
    2 +
    (sessions.length ? 2 : pane.tabs.some(isSideTab) ? 1 : 0) +
    (sessions.length && view === "terminal" ? 1 : 0);
  // size-6 buttons, gap-0.5 between them, pl-1 before them.
  return n * 24 + (n - 1) * 2 + 4;
}

const draftKey = (id: string): string => `larp.draft.${id}`;
function loadDraft(id: string): string {
  try {
    return localStorage.getItem(draftKey(id)) ?? "";
  } catch {
    return "";
  }
}
function saveDraft(id: string, text: string): void {
  try {
    if (text) localStorage.setItem(draftKey(id), text);
    else localStorage.removeItem(draftKey(id));
  } catch {
    /* storage off: the draft just is not kept */
  }
}


/**
 * How long a prompt card stays after the prompt left Claude Code's screen. A redraw takes the prompt away for one
 * or two of the screen reads (onDraw is throttled to 120 ms); a prompt that is really gone leaves this much later.
 */
const PROMPT_HOLD_MS = 150;

/**
 * `v`, or for `ms` after it went null the last value it had, unless `now()` says to let it go at once. A new
 * value shows at once.
 */
function useLinger<T>(v: T | null, ms: number, now: () => boolean): T | null {
  const last = useRef(v);
  if (v != null) last.current = v;
  const gone = v == null;
  const [over, setOver] = useState(true);
  useEffect(() => {
    if (!gone) {
      setOver(false);
      return;
    }
    if (now()) {
      setOver(true);
      return;
    }
    const t = setTimeout(() => setOver(true), ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone, ms]);
  return gone ? (over || now() ? null : last.current) : v;
}

/** The conversation, Claude's spinner line, its prompts as cards, and an input box; the terminal stays hidden. */
function ChatPane({
  s,
  running,
  focused,
  active,
  host,
  a,
  paneId,
}: {
  s: Session;
  running: boolean;
  focused: boolean;
  /** The pane it shows in: "Review in terminal" switches it to the Terminal view. */
  paneId: string;
  /** The tab its pane shows; a hidden one does not read the terminal or take focus. */
  active: boolean;
  host: React.RefObject<HTMLDivElement | null>;
  a: PaneActions;
}) {
  const [live, setLive] = useState<ScreenState>({
    working: null,
    mode: null,
    effort: null,
    prompt: null,
  });
  const [text, setTextRaw] = useState(() => loadDraft(s.id));
  const setText = (t: string): void => {
    setTextRaw(t);
    saveDraft(s.id, t);
  };
  useEffect(() => setTextRaw(loadDraft(s.id)), [s.id]);
  const pictures = usePictureFiles();
  const atts = pictures.files;
  const earlyPaste = useEarlyPasteGuard();
  // Tickets dropped onto this chat, sent along as context with the next message.
  const [ctx, setCtx] = useState<string[]>([]);
  const boards = useBoards();
  useEffect(
    () =>
      onTicketContext(s.id, (k) => {
        setCtx((c) => (c.includes(k) ? c : [...c, k]));
        input.current?.focus();
      }),
    [s.id],
  );
  const [dropping, setDropping] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const sendingCodex = useRef(false);
  // Text quoted from the chat, sent as blockquotes in front of the next message.
  const quotes = useQuotes(s.id);
  const childTarget = quotes.find((q) => q.codexChild)?.codexChild;
  const childUnavailable = childTarget && s.codexChildTurns?.[childTarget.id] !== childTarget.turnId;
  const childDraftEmpty = childTarget && !text.trim() && !atts.length;
  useEffect(() => onQuoteAdded(s.id, () => input.current?.focus()), [s.id]);
  const items = useTranscript(s.id);
  // The latest of each: context use, cost so far.
  const history = useMemo(() => {
    // One point per API call, but not twice for the same call (a message with several blocks).
    const out: number[] = [];
    let lastAt = "";
    for (const it of items)
      if (it.k === "usage" && it.at !== lastAt) {
        out.push(it.context);
        lastAt = it.at;
      }
    return out;
  }, [items]);
  const { usage, cost } = useMemo(() => {
    let usage: Extract<TranscriptItem, { k: "usage" }> | null = null;
    let cost: number | null = null;
    for (
      let i = items.length - 1;
      i >= 0 && (!usage || cost == null);
      i--
    ) {
      const it = items[i];
      if (it.k === "usage" && !usage) usage = it;
      else if (it.k === "cost" && cost == null) cost = it.usd;
    }
    return { usage, cost };
  }, [items]);
  // Slash commands: skills and commands of the user and the repo, plus built-ins.
  const [cmds, setCmds] = useState<
    { name: string; description: string; source: string }[] | null
  >(null);
  const [pick, setPick] = useState(0);
  const agent = agentOf(s);
  const can = FEATURES[agent];
  const keysForPrompt = agent === "agy" ? agyKeysFor : keysFor;
  const commandPrefix = agent === "codex" && text.startsWith("$") ? "$" : "/";
  const slash =
    !childTarget && can.slashCommands && (agent === "codex" ? /^[$/][\w:-]*$/ : /^\/[\w:-]*$/).test(text)
      ? text.slice(1).toLowerCase()
      : null;
  useEffect(() => { setCmds(null); }, [s.id, s.dir, agent]);
  useEffect(() => {
    if (slash == null || cmds) return;
    let current = true;
    void window.larp.commands(s.dir, agent, s.codexProfile ? s.id : undefined).then((list) => { if (current) setCmds(list); }, () => { if (current) setCmds([]); });
    return () => { current = false; };
  }, [slash, cmds, s.id, s.dir, agent]);
  const catalog = useAgents(agent === "agy" || agent === "codex");
  const agyModels = catalog.find((a) => a.kind === "agy")?.models ?? [];
  const [profileCatalog, setProfileCatalog] = useState<{ session: string; models: (typeof agyModels) } | null>(null);
  useEffect(() => {
    if (!s.codexProfile) return;
    let current = true;
    void window.larp.codexModels(null, s.id).then(
      (models) => { if (current) setProfileCatalog({ session: s.id, models }); },
      () => { if (current) setProfileCatalog({ session: s.id, models: [] }); }
    );
    return () => { current = false; };
  }, [s.id, s.codexProfile?.home]);
  const codexModels = s.codexProfile
    ? profileCatalog?.session === s.id ? profileCatalog.models : []
    : catalog.find((a) => a.kind === "codex")?.models ?? [];
  const matches = useMemo(() => {
    if (slash == null || !cmds) return [];
    const commands = agent === "codex" ? cmds.filter((c) => (c.source === "skill") === (commandPrefix === "$")) : cmds;
    const starts = commands.filter((c) => c.name.toLowerCase().startsWith(slash));
    const has = commands.filter(
      (c) =>
        !c.name.toLowerCase().startsWith(slash) &&
        c.name.toLowerCase().includes(slash),
    );
    return [...starts, ...has].slice(0, 8);
  }, [slash, cmds, agent, commandPrefix]);
  useEffect(() => setPick(0), [slash, commandPrefix]);
  const complete = (name: string): void => {
    setText(`${commandPrefix}${name} `);
    input.current?.focus();
  };
  useEffect(() => {
    if (!running || !active || agent === "codex") return;
    // The mode line is hidden while a prompt is up: keep the last one seen.
    const update = (): void =>
      setLive((prev) => {
        const next = (agent === "agy" ? readAgyScreen : readScreen)(
          screen(s.id),
        );
        const live = {
          ...next,
          mode: next.mode ?? prev.mode,
          effort: next.effort ?? prev.effort,
        };
        // Most draws change nothing this reads (output scrolling by): keep the old state, so the pane does not render.
        return JSON.stringify(live) === JSON.stringify(prev) ? prev : live;
      });
    update();
    return onDraw(s.id, update);
  }, [s.id, running, agent, active]);
  useEffect(() => {
    if (focused && running && active) return afterPaint(() => input.current?.focus());
  }, [focused, running, active]);

  const busy = running && (s.status === "working" || !!live.working);
  // What I sent, greyed until the transcript has it. Sent while Claude works, it waits in Claude Code's queue and
  // shows as queued until Claude Code hands it over mid-turn or makes it the next prompt. The transcript logs that
  // queue, so it also holds messages typed in the terminal view; a message of mine shows from the transcript once
  // its enqueue is there.
  const [sent, setSent] = useState<Sent[]>([]);
  useEffect(() => setSent([]), [s.id]);
  // A turn held at a permission prompt or question still holds the queue.
  const midTurn =
    busy || (running && (s.status === "attention" || !!live.prompt || !!live.form || !!live.dialog));
  const idleSince = useRef<number | null>(midTurn ? null : Date.now());
  useEffect(() => {
    idleSince.current = midTurn ? null : Date.now();
  }, [midTurn]);
  const inQueue = useMemo(() => waiting(items).length > 0, [items]);
  const [now, setNow] = useState(() => Date.now());
  const ticking = active && (sent.length > 0 || inQueue);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  const left = useMemo(
    () => unsent(sent, items).filter((x) => sentAlive(x, now, idleSince.current)),
    [sent, items, now],
  );
  // Forget what the transcript has taken or what timed out.
  useEffect(() => {
    if (left.length !== sent.length) setSent(left);
  }, [left, sent]);
  const pending = useMemo(
    () => left.filter((x) => !x.queued).map((x) => ({ id: x.id, text: x.shown ?? x.text, images: x.images })),
    [left],
  );
  const queued = useMemo(
    () =>
      running
        ? [
            ...shownWaiting(items, midTurn, now).map((w) => ({ id: w.id, text: w.text, images: w.images ?? [] })),
            ...left.filter((x) => x.queued).map((x) => ({ id: x.id, text: x.shown ?? x.text, images: x.images })),
          ]
        : [],
    [running, items, midTurn, now, left],
  );
  const codexAsk = useMemo((): ScreenState["prompt"] => {
    const approval = s.codexApproval;
    if (!approval) return null;
    return {
      title: approval.title,
      body: [approval.cwd, ...approval.detail.split("\n")].filter((line): line is string => !!line),
      question: "Allow this action?",
      reason: approval.reason,
      choices: ["Allow", "Decline"].map((label, i) => ({
        i, label, n: String(i + 1), desc: null, checked: null, other: false, submit: false
      })),
      cursor: 1,
      multi: false
    };
  }, [s.codexApproval]);
  const ask = running ? agent === "codex" ? codexAsk : live.prompt : null;
  // What the card shows: the prompt, and for a moment after it went, the last one. Claude Code's screen drops a
  // prompt for a draw or two while it redraws; the card stays through that instead of going and coming back. Keys
  // and clicks go by `ask` only, so nothing reaches a CLI that no longer asks. My own answer lets it go at once.
  const answered = useRef(0);
  const card = useLinger(ask, PROMPT_HOLD_MS, () => performance.now() - answered.current < 1000);
  const call = card && s.ask?.call && fits(card, s.ask.call) ? s.ask.call : null;
  // Claude Code's own dialogs: a settings form the chat can drive, or one it can only show (shared/screen.mts).
  const form = running ? (live.form ?? null) : null;
  const dialog = running ? (live.dialog ?? null) : null;
  const formCard = useLinger(form, PROMPT_HOLD_MS, () => performance.now() - answered.current < 1000);
  const dialogCard = useLinger(dialog, PROMPT_HOLD_MS, () => false);
  const modal = !!(ask || form || dialog);
  const anyCard = !!(card || formCard || dialogCard);
  const [formBusy, setFormBusy] = useState(false);
  // A form row changes by keys: the arrows to it, then Space, Enter or a step. A select's values are not on the
  // screen, so it steps one at a time and reads the screen again until the value picked shows, as modeTo does.
  const formDo = async (r: FormRow, how: { value?: string; step?: 1 | -1; cancel?: boolean }): Promise<void> => {
    if (formBusy || !readScreen(screen(s.id)).form) return;
    setFormBusy(true);
    answered.current = performance.now();
    try {
      if (how.cancel) {
        key(s.id, "\x1b");
        return;
      }
      if (how.value == null) {
        const f = readScreen(screen(s.id)).form!;
        const now = f.rows[r.i];
        if (!now || now.label !== r.label) return;
        const before = JSON.stringify(f);
        await keys(s.id, formKeys(f, now, how.step ?? 1));
        await drawn(s.id, () => JSON.stringify(readScreen(screen(s.id)).form ?? null) !== before, 900);
        return;
      }
      for (let i = 0; i < 8; i++) {
        const f = readScreen(screen(s.id)).form;
        const now = f?.rows[r.i];
        if (!f || !now || now.label !== r.label || now.value === how.value) return;
        const dir = stepToward(selectOptions(now), now.value, how.value);
        if (!dir) return;
        await keys(s.id, formKeys(f, now, dir));
        await drawn(s.id, () => readScreen(screen(s.id)).form?.rows[r.i]?.value !== now.value, 900);
      }
    } finally {
      setFormBusy(false);
    }
  };
  // Which command the card shows whole. Kept here: the card goes while the screen redraws and comes back.
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const other = ask?.choices.find((c) => c.other) ?? null;
  // The card's highlighted row, moved by the arrows in the empty composer or by the focus on the card. Only the
  // card shows it: Claude Code's own cursor stays where it is until a pick. A new prompt starts without one.
  const [hi, setHi] = useState<number | null>(null);
  const askKey = promptKey(ask);
  // The row just picked, by click or key, shows as picked while the card leaves; if Claude Code did not take
  // the key and the prompt stays, it lets go after a moment.
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    setHi(null);
    setPicked(null);
  }, [askKey]);
  useEffect(() => {
    if (picked == null) return;
    const t = setTimeout(() => setPicked(null), 1500);
    return () => clearTimeout(t);
  }, [picked]);
  // "Type your own answer" without text: the composer lights up for a moment, where the answer goes.
  const [cue, setCue] = useState(0);
  useEffect(() => {
    if (!cue) return;
    const t = setTimeout(() => setCue(0), 900);
    return () => clearTimeout(t);
  }, [cue]);
  // Picking a permission mode: Claude Code only cycles them (Shift+Tab), so press it until the footer shows
  // the one picked. A mode this session does not offer comes round again without being reached.
  const cycling = useRef(false);
  const modeTo = async (target: string): Promise<void> => {
    if (cycling.current) return;
    cycling.current = true;
    // A frame drawn without the footer says nothing about the mode: keep the last one read.
    let last = live.mode ?? "manual";
    const now = (): string => (last = readScreen(screen(s.id)).mode ?? last);
    // Shift+Tab in a permission prompt answers it: stop as soon as one is up.
    const step = async (): Promise<boolean> => {
      if (modalUp(readScreen(screen(s.id)))) return false;
      const before = now();
      key(s.id, "\x1b[Z");
      await drawn(s.id, () => now() !== before, 900);
      return true;
    };
    try {
      const start = now();
      for (let i = 0; i < 6 && now() !== target; i++) if (!(await step())) return;
      if (now() !== target) {
        // Not offered: go round to where it started, so a miss changes nothing.
        for (let i = 0; i < 6 && now() !== start; i++) if (!(await step())) return;
        toast(`${MODE[target]?.label ?? target} is not available in this session`);
      }
    } finally {
      cycling.current = false;
    }
  };

  const decideCodex = (decision: "accept" | "decline"): void => {
    if (!s.codexApproval) return;
    void window.larp.approveCodex(s.id, s.codexApproval.id, decision).catch((error: Error) => {
      toast.error("Could not send the approval decision", { description: error.message });
    });
  };

  const answer = (c: Choice): void => {
    if (!ask) return;
    answered.current = performance.now();
    // A tick in a multi-select keeps the highlight where it is, for the next tick; any other pick lets it go, so a
    // second Enter cannot answer the prompt that comes next.
    if (!ask.multi || c.submit || c.other) setHi(null);
    // A tick and "type your own" without text keep the card: nothing to show as picked.
    if (!(ask.multi && !c.submit && !c.other) && !(c.other && !text.trim())) setPicked(c.i);
    if (agent === "codex") {
      decideCodex(c.i === 0 ? "accept" : "decline");
      return;
    }
    if (c.other) {
      const t = text.trim();
      if (!t) {
        input.current?.focus();
        setCue(Date.now());
        return;
      }
      void keys(s.id, keysForPrompt(ask, c, t));
      setText("");
      return;
    }
    void keys(s.id, keysForPrompt(ask, c));
  };

  const stop = (): void => {
    if (agent === "codex") void window.larp.interrupt(s.id).catch((error: Error) => {
      toast.error("Could not stop the Codex turn", { description: error.message });
    });
    else key(s.id, "\x1b");
  };

  const canSend = !!(text.trim() || atts.length || ctx.length || quotes.length)
    && !childUnavailable && !childDraftEmpty && !agentHeadWithoutText(quotes, text);
  const codexMain = agent === "codex" && !childTarget;
  const compact = codexMain && text.trim() === "/compact" && !atts.length && !ctx.length && !quotes.length;
  const sendLabel = codexMain && midTurn && !compact ? (ask ? "Queue for next turn" : "Send to current turn") : "Send";
  const sendButton =
    busy && !text.trim() && !atts.length && !quotes.length ? (
      <motion.button
        layoutId={`send-${s.id}`}
        transition={getPref("zen") ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40 }}
        onClick={stop}
        aria-label="Stop"
        className="ml-0.5 grid size-8 place-items-center rounded-xl border border-line-strong text-fg-2 transition-colors hover:bg-surface hover:text-fg"
      >
        <Square size={11} fill="currentColor" />
      </motion.button>
    ) : (
      <motion.button
        layoutId={`send-${s.id}`}
        transition={getPref("zen") ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40 }}
        onClick={() => send()}
        disabled={!canSend}
        title={childUnavailable ? "This Codex agent turn has ended. Remove the recipient to send elsewhere." : sendLabel}
        aria-label={sendLabel}
        className="ml-0.5 grid size-8 place-items-center rounded-xl bg-fg text-[var(--bg)] transition-[opacity,background-color,color] hover:opacity-90 disabled:bg-[var(--border)] disabled:text-fg-3 disabled:opacity-100"
      >
        <ArrowUp size={15} strokeWidth={2.4} />
      </motion.button>
    );

  const send = (queue = false): void => {
    const typed = text.trim();
    if ((!typed && !atts.length && !ctx.length && !quotes.length) || !running)
      return;
    // A message for an agent needs its text; the head alone would spend a turn on nothing.
    if (childUnavailable || childDraftEmpty || agentHeadWithoutText(quotes, typed)) return;
    const blocks = ctx
      .map((k) => {
        const board = boards.boardFor(k);
        const i =
          board?.lookup(k) ??
          (board?.focus?.key === k ? board.focus : undefined);
        return i && board
          ? ticketContext(
              i,
              board.subsByParent[k] ?? [],
              board.tracker.issueUrl || null,
            )
          : `## ${k}`;
      })
      .join("\n\n");
    const said = withQuotes(quotes.filter((q) => !q.codexChild), typed);
    const t = ctx.length
      ? `Context from ${boardName(boards, ctx)}:\n\n${blocks}\n\n---\n\n${said || `Have a look at ${ctx.join(", ")}.`}`
      : said;
    if (ask && !childTarget && agent !== "codex") {
      // While a prompt waits, typing would land in it (a digit could approve something): only free answers.
      if (other && t) answer(other);
      return;
    }
    // A dialog of Claude Code's own takes keys too: the text stays in the composer until it closes.
    if (!childTarget && (form || dialog)) {
      toast("Claude Code shows a dialog: answer it first");
      return;
    }
    if (agent === "codex") {
      if (sendingCodex.current) return;
      sendingCodex.current = true;
      const sent = childTarget
        ? window.larp.controlCodexChild(s.id, childTarget.id, childTarget.turnId, { type: "message", text: t, images: atts })
        : t.trim() === "/compact" && !atts.length
          ? window.larp.compactCodex(s.id) : window.larp.say(s.id, t, atts, queue || !!ask);
      void sent.then(() => {
        if (input.current?.value === text) setText("");
        atts.forEach(pictures.remove);
        setCtx((current) => current.filter((k) => !ctx.includes(k)));
        quotes.forEach((q) => removeQuote(s.id, q.id));
      }).catch((error: Error) => {
        toast.error("Could not send the Codex message", { description: error.message });
      }).finally(() => { sendingCodex.current = false; });
      return;
    }
    void submit(s.id, t, atts);
    if (!t.startsWith("/")) {
      const at = Date.now();
      setSent((l) => [
        ...l,
        {
          id: `sent-${at}-${l.length}`,
          text: t,
          shown: ctx.length ? `${ctx.join(", ")} · ${said}` : t,
          images: atts.map(fileUrl),
          from: items.length,
          queued: busy,
          at,
        },
      ]);
    }
    setText("");
    pictures.clear();
    setCtx([]);
    clearQuotes(s.id);
  };

  const addFiles = async (files: File[]): Promise<void> => {
    const plain = await pictures.add(files);
    if (plain.length)
      setText(
        `${text}${text && !text.endsWith(" ") ? " " : ""}${plain.join(" ")} `,
      );
  };

  return (
    <div
      className="absolute inset-0 flex flex-col"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files") || !running) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node))
          setDropping(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDropping(false);
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      {/* The real Claude Code runs here, invisible; it keeps Remote Control and the rest. The pane's Terminal view
          shows it. It takes the whole pane, as the Terminal view does: sized to the chat above the composer, it
          lost rows to a tall prompt card, Claude Code then drew the prompt cut, the card shrank, and round again. */}
      <div className="pointer-events-none absolute inset-0 -z-10 opacity-0">
        <div ref={host} className="absolute inset-0 pr-1 pb-1 pl-2.5" style={PARKED} />
      </div>
      <SessionBar s={s} />
      <div className="relative min-h-0 flex-1">
        <ChatView
          id={s.id}
          brief={
            s.parent && s.prompt
              ? {
                  text: s.prompt,
                  lead: a.sessions[s.parent]?.name ?? null,
                  onLead: a.sessions[s.parent] ? () => a.show(s.parent!) : undefined,
                }
              : null
          }
          working={busy}
          tasks={s.tasks}
          pending={pending}
          queued={queued}
          starting={
            running &&
            s.status === "new" &&
            Date.now() - Date.parse(s.createdAt) < 120_000
          }
          agent={agent}
          exit={!running && failedExit(s.exit) ? s.exit : null}
          endNote={s.archived && s.archivedBySelf ? SELF_ARCHIVED_LINE : null}
          foldLastTurn={running && !anyCard}
          background={running && !anyCard && can.runInBackground ? s.id : null}
          blockActions={
            running && !busy && !modal && s.status === "waiting" && agent === "claude"
              ? {
                  review: async () => {
                    const r = await window.larp.reviewBlocks(s.id);
                    if (r.open) a.setView(paneId, "terminal");
                    return r.open ? "open" : r.empty ? "empty" : "busy";
                  },
                  carryOn: () => {
                    void submit(s.id, CONTINUE_TEXT, []);
                    const at = Date.now();
                    setSent((l) => [
                      ...l,
                      { id: `sent-${at}-${l.length}`, text: CONTINUE_TEXT, shown: CONTINUE_TEXT, images: [], from: items.length, queued: false, at },
                    ]);
                  },
                }
              : null
          }
          tail={
            running &&
            !anyCard && (
              <WorkingLine
                items={items}
                word={live.working}
                busy={busy}
                onStop={stop}
                session={can.runInBackground ? s.id : null}
              />
            )
          }
        />
        <Fade
          show={dropping}
          className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-xl border border-dashed border-brand/70 bg-brand/[0.06] text-[12.5px] text-fg-2"
        >
          Drop to attach
        </Fade>
      </div>

      <div className="shrink-0 px-4 pb-2.5">
        <div data-composer-wrap className="mx-auto max-w-[760px]">
          <HelperGates lead={s.id} sessions={a.sessions} />
          <EscalationBar s={s} />
          {/* Comes and goes in height, so the chat above moves instead of jumping. */}
          <Reveal show={!!card} clip="moving" className={ask ? undefined : "pointer-events-none"}>
            {card && (
              <PromptCard
                sid={s.id}
                p={card}
                call={call}
                all={!!call && unfolded === call.command}
                setAll={(on) => setUnfolded(on && call ? call.command : null)}
                onPick={answer}
                onCancel={() => {
                  if (!ask) return;
                  answered.current = performance.now();
                  if (agent === "codex") decideCodex("decline");
                  else key(s.id, "\x1b");
                }}
                typed={text}
                hi={ask ? hi : null}
                setHi={setHi}
                picked={picked}
              />
            )}
          </Reveal>
          <Reveal show={!card && !!formCard} clip="moving" className={form ? undefined : "pointer-events-none"}>
            {!card && formCard && (
              <FormCard
                f={formCard}
                busy={formBusy || !form}
                onToggle={(r) => void formDo(r, {})}
                onSelect={(r, value) => void formDo(r, { value })}
                onStep={(r, step) => void formDo(r, { step })}
                onAction={(r) => void formDo(r, {})}
                onCancel={() => void formDo(formCard.rows[0], { cancel: true })}
                onTerminal={() => a.setView(paneId, "terminal")}
              />
            )}
          </Reveal>
          <Reveal show={!card && !formCard && !!dialogCard} clip="moving" className={dialog ? undefined : "pointer-events-none"}>
            {!card && !formCard && dialogCard && <DialogCard d={dialogCard} onTerminal={() => a.setView(paneId, "terminal")} />}
          </Reveal>
          <Reveal show={running && matches.length > 0}>
            <div className="mb-1.5 overflow-hidden rounded-xl border border-line-strong bg-surface shadow-[var(--shadow-lift)]">
              {matches.map((c, i) => (
                <button
                  key={c.name}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => complete(c.name)}
                  onMouseEnter={() => setPick(i)}
                  className={[
                    "flex w-full items-baseline gap-3 px-3 py-1.5 text-left",
                    i === pick ? "bg-surface-2" : "",
                  ].join(" ")}
                >
                  <span className="shrink-0 font-mono text-[12.5px] text-fg">
                    {commandPrefix}{c.name}
                  </span>
                  <span className="min-w-0 truncate text-[11.5px] text-fg-3">
                    {c.description}
                  </span>
                  <span className="ml-auto shrink-0 text-[10.5px] text-fg-3/70">
                    {c.source}
                  </span>
                </button>
              ))}
            </div>
          </Reveal>
          {/* The composer and the Resume button give way to each other in height: one shrinks while the other grows. */}
          <Reveal show={running} clip="moving">
            <div
              data-composer
              className={[
                "rounded-2xl border bg-surface-2/50 shadow-[0_1px_2px_rgb(0_0_0/0.06)] transition-[border-color,box-shadow] focus-within:border-[var(--ring)]",
                cue && ask ? "border-[var(--ring)] ring-3 ring-[var(--ring)]/35" : "border-line",
              ].join(" ")}
            >
              <Reveal show={ctx.length > 0 || quotes.length > 0} clip="moving">
                <div className="flex flex-wrap gap-1.5 px-3 pt-3">
                  <QuoteChips session={s.id} quotes={quotes} />
                  {ctx.map((k) => (
                    <span
                      key={k}
                      className="sm-swap flex h-7 max-w-[320px] items-center gap-1.5 rounded-lg border border-line bg-surface px-2 text-[12px]"
                    >
                      <FileText size={12} className="shrink-0 text-fg-3" />
                      <span className="shrink-0 font-mono font-medium text-fg">
                        {k}
                      </span>
                      <span className="min-w-0 truncate text-fg-3">
                        {boards.boardFor(k)?.lookup(k)?.summary ?? ""}
                      </span>
                      <button
                        aria-label="Remove"
                        onClick={() => setCtx((c) => c.filter((x) => x !== k))}
                        className="grid size-4 shrink-0 place-items-center rounded text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              </Reveal>
              <PictureStrip
                files={atts}
                onRemove={pictures.remove}
                className="px-3 pt-3"
              />
              {/* One row: the text (it grows with what is typed, never on focus) and send. */}
              <div className="flex items-end gap-0.5 p-[5px]">
                <textarea
                  ref={input}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onPaste={(e) => {
                    if (earlyPaste(e)) return;
                    const files = pastedFiles(e);
                    if (!files.length) return;
                    e.preventDefault();
                    void addFiles(files);
                  }}
                  onKeyDown={(e) => {
                    if (matches.length) {
                      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                        e.preventDefault();
                        setPick(
                          (p) =>
                            (p +
                              (e.key === "ArrowDown"
                                ? 1
                                : matches.length - 1)) %
                            matches.length,
                        );
                        return;
                      }
                      if (
                        e.key === "Tab" ||
                        (e.key === "Enter" &&
                          !e.shiftKey &&
                          text !== `${commandPrefix}${matches[pick]?.name}`)
                      ) {
                        e.preventDefault();
                        complete((matches[pick] ?? matches[0]).name);
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setText("");
                        return;
                      }
                    }
                    if (!childTarget && ask && !text && !matches.length) {
                      const act = composerKey(e, hi, ask.choices.map((c) => c.i));
                      if (act) {
                        e.preventDefault();
                        if ("move" in act) setHi(act.move);
                        else {
                          const c = ask.choices.find((x) => x.i === act.pick);
                          if (c) answer(c);
                        }
                        return;
                      }
                    }
                    if (!childTarget && ask && !text && !other && /^[1-9]$/.test(e.key)) {
                      const c = ask.choices.find((x) => x.n === e.key);
                      if (c) {
                        e.preventDefault();
                        answer(c);
                        return;
                      }
                    }
                    if (!childTarget && e.key === "Tab" && e.shiftKey && !modal) {
                      e.preventDefault();
                      key(s.id, "\x1b[Z");
                      return;
                    }
                    if (sendKey(e)) {
                      e.preventDefault();
                      send();
                    } else if (!childTarget && e.key === "Escape" && (busy || ask)) {
                      if (ask) answered.current = performance.now();
                      stop();
                    }
                  }}
                  rows={1}
                  aria-activedescendant={ask && hi != null ? `pc-${s.id}-${hi}` : undefined}
                  placeholder={
                    childTarget
                      ? childUnavailable ? "This agent turn has ended. Your draft is still here." : "Your message for the agent …"
                      : card
                      ? card.choices.some((c) => c.other)
                        ? "Your own answer …"
                        : card.choices.some((c) => c.n)
                          ? "Answer above, or press a digit or ↑/↓ …"
                          : "Answer above, or press ↑/↓ …"
                      : agentHeadWithoutText(quotes, text)
                        ? "Your message for the agent …"
                        : busy
                          ? codexMain
                            ? "Send a message to the current turn …"
                            : `${AGENT_SHORT[agent]} is working … ${sendKeys().join(" ")} queues the message`
                          : "Describe a task or ask a question"
                  }
                  className="field-sizing-content block max-h-56 min-h-8 w-full min-w-0 flex-1 resize-none bg-transparent px-2.5 py-[6px] text-[13.5px] leading-[1.5] text-fg outline-none placeholder:text-fg-3 select-text focus-visible:outline-none"
                />
                {agent === "claude" && (
                  <VoiceButton id={s.id} voice={!!s.voice} running={running} disabled={!!ask} input={input} setText={setText} />
                )}
                {agent === "codex" && <LocalVoiceButton key={s.id} disabled={!!ask} input={input} setText={setText} />}
                {codexMain && busy && !ask && !compact && canSend && (
                  <Hint label="Queue for next turn">
                    <button type="button" aria-label="Queue for next turn" onClick={() => send(true)}
                      className="grid size-8 shrink-0 place-items-center rounded-xl text-fg-3 transition-colors hover:bg-surface hover:text-fg">
                      <ListEnd size={15} />
                    </button>
                  </Hint>
                )}
                <div className="shrink-0">{sendButton}</div>
              </div>
            </div>
            {/* Under the box, always the same: model and effort, the permission mode, the context. */}
            <div
              data-composer-status
              className="mt-1 flex h-7 min-w-0 items-center gap-0.5 px-1"
            >
              {agent === "agy" ? (
                <AgyModelSwitch
                  quiet
                  models={agyModels}
                  name={s.live?.modelName || s.live?.model || null}
                  effort={s.live?.effort ?? live.effort ?? null}
                  onModel={(m) => void submit(s.id, `/model ${m}`, [])}
                  onEffort={(e) =>
                    void submit(s.id, `/effort ${e}`, [])
                  }
                />
              ) : agent === "codex" ? (
                <CodexModelMenu
                  quiet
                  models={codexModels}
                  model={s.live?.model || null}
                  effort={s.live?.effort ?? null}
                  onPick={(choice, level) => {
                    const model = choice ?? codexModels.find((entry) => entry.isDefault)?.id ?? codexModels[0]?.id;
                    if (model) void window.larp.setCodexModel(s.id, model, level).catch((error: Error) => {
                      toast.error("Could not change the Codex model", { description: error.message });
                    });
                  }}
                />
              ) : (
                <ModelMenu
                  quiet
                  model={s.live?.model || usage?.model || null}
                  modelName={s.live?.modelName || null}
                  effort={s.live?.effort ?? live.effort}
                  onModel={(m) => void submit(s.id, `/model ${m}`, [])}
                  onEffort={(e) =>
                    void submit(s.id, `/effort ${e}`, [])
                  }
                />
              )}
              <PickBadge s={s} />
              {agent === "claude" && (
                <ModeMenu mode={live.mode ?? "manual"} onPick={(m) => void modeTo(m)} />
              )}
              <div data-zen-hide className="ml-auto flex items-center">
                {usage && can.compact && (
                  <ContextUsage
                    usage={usage}
                    history={history}
                    cost={can.autoCompact ? cost : null}
                    compactAt={s.compactAt ?? null}
                    window={agent === "claude" ? null : s.live?.window || null}
                    autoCompact={can.autoCompact}
                    onCompact={() => {
                      if (agent !== "codex") void submit(s.id, "/compact", []);
                      else void window.larp.compactCodex(s.id).catch((error: Error) =>
                        toast.error("Could not compact the Codex session", { description: error.message }));
                    }}
                    onRestart={() =>
                      void window.larp
                        .restart(s.id)
                        .then(() =>
                          toast("Session restarted", {
                            description:
                              "New auto-compact window applies; the conversation goes on.",
                          }),
                        )
                        .catch((e: Error) =>
                          toast.error("Restart failed", {
                            description: e.message,
                          }),
                        )
                    }
                  />
                )}
              </div>
            </div>
          </Reveal>
          <Reveal show={!running}>
            <button
              onClick={() => a.resume(s.id)}
              className="flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl border border-line text-[12.5px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg"
            >
              <Play size={12} /> Resume
            </button>
          </Reveal>
        </div>
      </div>
    </div>
  );
}

/** Claude Code's permission modes, as the composer shows them. */
const MODE: Record<
  string,
  { label: string; icon: React.ReactNode; quiet: string }
> = {
  manual: {
    label: "Ask first",
    icon: <Hand size={12} />,
    quiet: "text-fg-3 hover:text-fg-2",
  },
  auto: {
    label: "Auto",
    icon: <FastForward size={12} />,
    quiet: "text-brand",
  },
  "accept edits": {
    label: "Accept edits",
    icon: <FilePen size={12} />,
    quiet: "text-[var(--ok-text)]",
  },
  plan: {
    label: "Plan",
    icon: <ClipboardList size={12} />,
    quiet: "text-[var(--blue)]",
  },
  "bypass permissions": {
    label: "Bypass",
    icon: <ShieldOff size={12} />,
    quiet: "text-[var(--bad-text)]",
  },
};

/** Resolves once `ok()` holds after the session's screen redraws, or after `ms`. */
function drawn(id: string, ok: () => boolean, ms: number): Promise<void> {
  return new Promise((done) => {
    let off = (): void => {};
    const t = setTimeout(finish, ms);
    function finish(): void {
      clearTimeout(t);
      off();
      done();
    }
    off = onDraw(id, () => ok() && finish());
  });
}

/** Claude Code's modes in the order Shift+Tab goes through them. */
const MODE_ORDER = ["manual", "accept edits", "plan", "auto", "bypass permissions"];

/** The permission mode under the box: the current one, quiet; a click lists the others. */
function ModeMenu({ mode, onPick }: { mode: string; onPick: (m: string) => void }) {
  const m = MODE[mode] ?? { label: mode, icon: <Hand size={12} />, cls: "" };
  const all = MODE_ORDER.includes(mode) ? MODE_ORDER : [...MODE_ORDER, mode];
  return (
    <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`Permission mode: ${m.label}`}
          className={[
            "flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] whitespace-nowrap transition-colors outline-none hover:bg-surface-2 data-[state=open]:bg-surface-2",
            m.quiet,
          ].join(" ")}
        >
          {m.icon}
          <span className="hidden @[380px]/pane:inline">{m.label}</span>
        </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-48">
        {all.map((k) => {
          const x = MODE[k] ?? { label: k, icon: <Hand size={12} /> };
          return (
            <DropdownMenuItem key={k} onSelect={() => k !== mode && onPick(k)}>
              {x.icon}
              {x.label}
              {k === mode && <Check size={12} className="ml-auto text-fg-3" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const TICKET_KEY = KEY;

/** Where dropped tickets come from, for the context block ("Jira"; several trackers: all their names). */
function boardName(
  boards: ReturnType<typeof useBoards>,
  keys: string[],
): string {
  const names = [
    ...new Set(keys.map((k) => boards.boardFor(k)?.tracker.name ?? "Jira")),
  ];
  return names.join(" and ");
}

/** An empty pane: say what Claude should do, pick a repo, go. Or pull in a running session. */
/** An empty pane while the daemon is away: a session could not start, so it offers none. */
function DaemonDown() {
  return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div className="max-w-[360px]">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-fg">The daemon is not running</h2>
        <p className="mt-1 text-[12.5px] leading-[1.5] text-fg-3">
          New sessions start here once it is back. The app reconnects by itself.
        </p>
      </div>
    </div>
  );
}

function QuickStart({
  paneId,
  draft = null,
  big,
  a,
}: {
  paneId: string;
  /** The new-session tab this form is in; null in an empty pane. */
  draft?: string | null;
  big: boolean;
  a: PaneActions;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const pictures = usePictureFiles();
  const earlyPaste = useEarlyPasteGuard();
  const boards = useBoards();
  const all = useMemo(() => Object.values(a.sessions), [a.sessions]);
  const places = usePlaces(true, all);
  const [place, setPlace] = useState<Place>(NOWHERE);
  /** Picked by hand here: a ticket key typed later does not change it. */
  const [byHand, setByHand] = useState(false);
  // The session this pane was split from, else the last start's place. Again once the folder checks are back, so a
  // remembered folder that is gone is not kept.
  useEffect(() => {
    if (byHand) return;
    const from = splitOrigin(paneId);
    const s = from ? a.sessions[from] : undefined;
    // Only a session in a project lends its place: a loose one may run in the "No folder" folder, a worktree or
    // LARP's own state folder, which the folder lists leave out.
    setPlace(
      firstPlace(
        [s && places.of.get(s.id) ? placeOfSession(s, places.of, places.groups) : null, lastPlace()],
        places.projects,
        places.missing,
      ),
    );
  }, [places.checked, places.projects.map((p) => p.id).join()]);
  const repo = place.dir ?? places.noFolder;
  const typedKey = TICKET_KEY.test(text.trim().toUpperCase()) ? text.trim().toUpperCase() : "";
  // A ticket key typed in: the project (and group) its ticket or its board works in, unless one was picked by hand.
  useEffect(() => {
    if (!typedKey || byHand) return;
    let alive = true;
    void window.board
      .claudeDirs(boards.boardFor(typedKey)?.tracker.id ?? "", typedKey, null)
      .then((d) => d.suggested, () => null)
      .then((suggested) => {
        const t = placeOfTicket(typedKey, { sessions: all, of: places.of, groups: places.groups, projects: places.projects, suggested });
        const next = t && settle(t, places.projects, places.missing);
        if (alive && next) setPlace(next);
      });
    return () => {
      alive = false;
    };
  }, [typedKey]);
  const addFiles = async (files: File[]): Promise<void> => {
    const plain = await pictures.add(files);
    if (plain.length)
      setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}${plain.join(" ")} `);
  };
  const elsewhere = Object.values(a.sessions)
    .filter((x) => x.running && !x.manager)
    .slice(0, 6);
  const go = async (): Promise<void> => {
    const t = text.trim();
    if (!repo || busy) return;
    setBusy(true);
    // "PROJ-123" alone starts the ticket workflow; anything else is the first prompt.
    const key = TICKET_KEY.test(t.toUpperCase()) ? t.toUpperCase() : undefined;
    // With "No folder" a ticket goes to the folder it was last started in, if there is one.
    const suggested =
      key && !place.dir
        ? await window.board
            .claudeDirs(boards.boardFor(key)?.tracker.id ?? "", key, null)
            .then((d) => d.suggested, () => null)
        : null;
    const where = place.dir ?? suggested ?? null;
    const first = firstPrompt(key ? `/ticket ${key}` : t, pictures.files);
    const s = await a.startIn(paneId, {
      dir: where ?? repo,
      key,
      prompt: first.prompt,
      name: first.name,
      // The prompt's first words only: the daemon may give the session a better title.
      autoName: first.name ? true : undefined,
      // A ticket gets its own worktree and branch next to the repo; the projects folder is no repo.
      worktree: !!key && !!where,
      title: key ? (a.ticketTitle(key) ?? undefined) : undefined,
    }, draft);
    if (s) {
      landIn(s, place);
      rememberPlace(place);
    }
    if (s && first.send) void sendWhenReady(s, first.send.text, first.send.images);
    setBusy(false);
  };
  return (
    // One column that may shrink below the form's widest chip: a narrow pane or tab squeezes the form, it does
    // not cut it off on the right.
    <div className="grid h-full grid-cols-[minmax(0,1fr)] place-items-center overflow-y-auto p-3 @min-[360px]/pane:p-6">
      <div
        className={["w-full min-w-0", big ? "max-w-[620px]" : "max-w-[460px]"].join(
          " ",
        )}
      >
        {big && (
          <div className="mb-6 text-center">
            <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-fg">
              What should Claude do?
            </h2>
            <p className="mt-1 text-[12.5px] text-fg-3">
              A ticket key like PROJ-123 starts the ticket workflow, in its
              own worktree once its repo is picked or known.
            </p>
          </div>
        )}
        <div
          className="rounded-2xl border border-line bg-surface-2/60 p-1.5 pl-3.5 transition-colors focus-within:border-[var(--ring)]"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            void addFiles([...e.dataTransfer.files]);
          }}
        >
          <PictureStrip
            files={pictures.files}
            onRemove={pictures.remove}
            className="pt-2 pr-2"
          />
          <textarea
            // A form that opens in the focused pane (a new tab or pane just made) takes the keys at once.
            autoFocus={big || a.focused === paneId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              if (earlyPaste(e)) return;
              const files = pastedFiles(e);
              if (!files.length) return;
              e.preventDefault();
              void addFiles(files);
            }}
            onKeyDown={(e) => {
              if (sendKey(e)) {
                e.preventDefault();
                void go();
              }
            }}
            rows={big ? 2 : 1}
            placeholder={
              big
                ? "Describe the task, or type a ticket key …"
                : "New session here: task or ticket key …"
            }
            className="field-sizing-content block max-h-40 min-h-[34px] w-full resize-none bg-transparent py-2 text-[13.5px] leading-[1.45] text-fg outline-none placeholder:text-fg-3 select-text"
          />
          {/* Too narrow for the chips beside Start: Start moves under them, to the right. */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1 pb-0.5">
            <div className="min-w-0 flex-1 basis-[180px]">
              <PlaceChips
                place={place}
                pick={(p) => {
                  setPlace(p);
                  setByHand(true);
                }}
                data={places}
                max={big ? 6 : 4}
              />
            </div>
            <button
              onClick={() => void go()}
              disabled={!repo || busy}
              className="ml-auto flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-fg text-[var(--bg)] hover:opacity-90 px-3 text-[12.5px] font-medium transition-opacity disabled:opacity-40"
            >
              <Play size={12} /> {busy ? "Starting …" : "Start"}
            </button>
          </div>
        </div>
        {elsewhere.length > 0 && (
          <div className="mt-4">
            <div className="mb-1.5 px-1 text-[12px] text-fg-3">
              Or open a running one
            </div>
            <div className="flex flex-wrap gap-1.5">
              {elsewhere.map((x) => (
                <button
                  key={x.id}
                  onClick={() => a.activate(paneId, x.id, draft)}
                  className="flex max-w-full min-w-0 items-center gap-2 rounded-lg border border-line px-2.5 py-1 text-[12px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
                >
                  <StatusIcon group={groupOf(x)} size={10} background={backgroundOf(x)} />
                  <span className="min-w-0 truncate">{x.key ?? x.name}</span>
                  <span className="max-w-[160px] truncate text-fg-3">
                    {a.title(x) ?? base(x.dir)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** While a board card hovers this pane: what dropping it would do. */
function TicketDropHint({ pane, s }: { pane: Pane; s: Session | undefined }) {
  const drag = useTicketDrag();
  const on = drag.key && drag.pane === pane.id;
  const what = s
    ? `Add ${drag.key} to this chat as context`
    : !pane.session || isDraftTab(pane.session)
      ? `Start a session for ${drag.key}`
      : null;
  return (
    <AnimatePresence>
      {on && what && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="pointer-events-none absolute inset-1.5 z-30 flex items-start justify-center rounded-xl border border-brand/70 bg-brand/[0.08] pt-16"
        >
          <span className="rounded-full border border-brand/40 bg-surface px-3 py-1 text-[12px] font-medium text-fg-2 shadow-[var(--shadow-lift)]">
            {what}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** An agent's own tab: its state, what it is for, and the session it belongs to. */
function AgentTabFor({ id, paneId, active, tabs, a }: { id: string; paneId: string; active: boolean; tabs: string[]; a: PaneActions }) {
  const ref = parseAgentTab(id);
  const owner = ref ? a.sessions[ref.session] : undefined;
  const info = useSessionAgents(ref?.session ?? "").get(ref?.agentId ?? "");
  const name = owner ? (owner.key ?? owner.name) : null;
  return (
    <Tab
      id={id}
      paneId={paneId} active={active} tabs={tabs}
      a={a}
      icon={info ? <AgentMark status={agentStatus({}, info, false)} size={12} quiet /> : <Bot size={12} />}
      label={info?.description || "Agent"}
      sub={name}
      badge={0}
    />
  );
}

/** What a tab shows for its id: a session, a board pane, or a Confluence page. */
const TabFor = memo(function TabFor({
  id,
  paneId,
  active,
  tabs,
  a,
  ref,
}: {
  id: string;
  paneId: string;
  active: boolean;
  tabs: string[];
  a: PaneActions;
  /** Changes with the data in `a` (see App). */
  stamp: object;
  /** The tab's element, for the tab bar's AnimatePresence (popLayout measures the tab that leaves). */
  ref?: React.Ref<HTMLDivElement>;
}) {
  const all = useBoards();
  const x = useExtensions();
  const boardBadges = usePref("sidebar.boardBadges");
  const pageTitle = usePageTitle(isPage(id) ? id.slice(PAGE.length) : "");
  const apps = useWebApps();
  const appBadge = useAppBadges();
  if (isDraftTab(id))
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId}
        active={active}
        tabs={tabs}
        a={a}
        icon={<Plus size={12} />}
        label="New session"
      />
    );
  if (isAppTab(id)) {
    const app = apps?.find((x) => x.id === id.slice(APP.length));
    const Icon = app ? APP_ICON[app.icon] : APP_ICON.globe;
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId} active={active} tabs={tabs}
        a={a}
        icon={<Icon size={12} />}
        label={app?.name ?? "Web app"}
        badge={app ? appBadge(app.id) : 0}
      />
    );
  }
  if (isPage(id))
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId} active={active} tabs={tabs}
        a={a}
        icon={<ConfluenceGlyph size={12} />}
        label={pageTitle ?? "Confluence"}
      />
    );
  if (isTicketTab(id)) {
    const key = id.slice(TICKET_TAB.length);
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId} active={active} tabs={tabs}
        a={a}
        icon={<FileText size={12} />}
        label={key}
        keyLike
        sub={all.boardFor(key)?.issueFor(key)?.summary ?? null}
      />
    );
  }
  if (isBoardTab(id)) {
    // One board: "Board", as always. Several: each by its tracker's name.
    const t = trackerOfBoardTab(id);
    const name =
      all.trackers.length > 1
        ? ((t ? all.boards[t] : all.primary)?.tracker.name ?? "Board")
        : "Board";
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId} active={active} tabs={tabs}
        a={a}
        icon={TOOL[BOARD].icon}
        label={name}
        badge={boardBadge((t ? all.boards[t] : all.primary)?.unreadCount ?? 0, boardBadges)}
      />
    );
  }
  const tool = TOOL[id];
  if (tool) {
    const extra = id === TICKET ? (all.ticketBoard?.focusKey ?? null) : null;
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId} active={active} tabs={tabs}
        a={a}
        icon={tool.icon}
        label={tool.label}
        sub={extra}
        badge={0}
      />
    );
  }
  if (isAgentTab(id))
    return <AgentTabFor id={id} paneId={paneId} active={active} tabs={tabs} a={a} />;
  if (isSideTab(id)) {
    const owner = a.sessions[ownerOf(id)];
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId} active={active} tabs={tabs}
        a={a}
        icon={<PanelRight size={12} />}
        label="Panel"
        sub={owner ? (owner.key ?? owner.name) : null}
        badge={0}
      />
    );
  }
  const ext = x.panelOf(id);
  if (ext)
    return (
      <Tab
        ref={ref}
        id={id}
        paneId={paneId} active={active} tabs={tabs}
        a={a}
        icon={<ext.Icon size={12} />}
        label={ext.label}
        badge={x.unread[ext.id] ?? 0}
      />
    );
  const t = a.sessions[id];
  if (!t) return null;
  const g = groupOf(t);
  const step = stepOf(t);
  return (
    <Tab
      ref={ref}
      id={id}
      paneId={paneId} active={active} tabs={tabs}
      a={a}
      icon={t.manager ? <ManagerGlyph s={t} size={12} /> : <StatusIcon group={g} size={10} background={backgroundOf(t)} />}
      label={t.key ?? t.name}
      keyLike={!!t.key}
      sub={t.manager ? '' : (a.title(t) ?? base(t.dir))}
      step={step}
      color={COLOR[g]}
      agents={t.agents ?? 0}
      state={labelOf(t)}
    />
  );
});

/**
 * One tab, the way browsers do it: every tab has the same width and shows the same text, active or not, so
 * switching moves nothing; they shrink evenly when the strip runs out of room. The close button sits in a slot
 * of its own (no text under it), visible on the active tab and on hover; middle click closes; dragging moves it.
 */
function Tab({
  ref,
  id,
  paneId,
  active,
  tabs,
  a,
  icon,
  label,
  sub,
  step = null,
  keyLike,
  badge = 0,
  agents = 0,
  color = null,
  state,
}: {
  ref?: React.Ref<HTMLDivElement>;
  id: string;
  paneId: string;
  /** The tab its pane shows. */
  active: boolean;
  /** Every tab in its pane, for Close other tabs. */
  tabs: string[];
  a: PaneActions;
  icon: React.ReactNode;
  label: string;
  sub?: string | null;
  /** The step the session works on: it takes the place of `sub`. */
  step?: { text: string; progress: string } | null;
  keyLike?: boolean;
  badge?: number;
  agents?: number;
  color?: string | null;
  /** A session's state in words, for its status icon, which has no text beside it. */
  state?: string;
}) {
  const drag = useDrag();
  const session = a.sessions[id];
  const accounts = useAccounts();
  const zen = usePref("zen");
  return (
    <ContextMenu modal={false}>
      {/* The whole label, only while the tab cuts it. */}
      <Hint label={[label, step ? `${step.progress} ${step.text}` : sub].filter(Boolean).join(" · ")} cut side="bottom">
      <ContextMenuTrigger asChild>
        <motion.div
          ref={ref}
          data-tab={id}
          data-zen-hover-host
          // Zen: tabs slide only when I moved, opened or closed one.
          layout="position"
          // Measured only when the tabs change: a switch moves no tab, and each measure lays the page out.
          layoutDependency={tabs}
          transition={layoutTransition(zen, TAB_IN)}
          // Opening and closing: a fade and a small grow (TabFor's AnimatePresence); the dragged tab dims.
          custom={{ none: false }}
          variants={TAB_LOOK}
          initial={still() ? false : "out"}
          animate={drag?.item.id === id ? "dragged" : "in"}
          exit="out"
          onPointerDown={(e) =>
            pressToDrag(e, { id, from: paneId, label, color })
          }
          // The middle button closes on auxclick, after the button is up: closing on the press put the empty
          // pane's text field under the pointer, and X11 pasted the primary selection into it on release.
          onMouseDown={(e) => {
            if (isMiddle(e)) e.preventDefault();
          }}
          onAuxClick={(e) => {
            if (!isMiddle(e)) return;
            e.preventDefault();
            a.closeTab(paneId, id);
          }}
          onClick={() => !justDragged() && a.activate(paneId, id)}
          className={[
            // One basis and one maximum for every tab: the width comes from the strip, never from the text, so
            // the active tab is as wide as the others. Size containment keeps the content out of the sizing. The
            // minimum still fits a ticket key; below it the strip scrolls, as tabs cut to a few letters of their
            // key cannot be told apart.
            "group/tab @container/tab relative flex h-7 max-w-[240px] min-w-[96px] shrink grow-0 basis-[240px] cursor-default items-center gap-1.5 overflow-hidden rounded-lg pr-1 pl-2.5 transition-[background-color,color] duration-150",
            active
              ? "bg-surface-2 text-fg shadow-[inset_0_0_0_1px_var(--border)]"
              : "text-fg-3 hover:bg-surface-2/60 hover:text-fg-2",
          ].join(" ")}
        >
          <Hint label={state && state.charAt(0).toUpperCase() + state.slice(1)}>
          <span
            // A session's icon is its state; the other tabs' icons are decoration, which zen shows on hover only.
            data-zen-hover={session ? undefined : ""}
            className={[
              "grid shrink-0 place-items-center transition-opacity",
              active ? "text-fg-2" : "",
            ].join(" ")}
          >
            {icon}
          </span>
          </Hint>
          {/* The label keeps its room first; the title or step gets what is left and truncates. */}
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="min-w-0 truncate text-[12px] font-medium">
              {label}
            </span>
            {step ? (
              <span key={step.text} className="sm-swap min-w-0 flex-1 truncate text-[11.5px] text-fg-3">
                <span className="tabular-nums">{step.progress}</span> {step.text}
              </span>
            ) : sub && (
              <span
                className={[
                  "min-w-0 flex-1 truncate text-fg-3",
                  keyLike ? "text-[11.5px]" : "font-mono text-[11px]",
                ].join(" ")}
              >
                {sub}
              </span>
            )}
          </span>
          {session && <ForgeDot session={id} size={6} />}
          {/* A narrow tab gives the room of its account and agent tags to the key. */}
          <span data-zen-hide className="flex shrink-0 items-center gap-1.5 empty:hidden @max-[200px]/tab:hidden">
            <AccountTag name={accountName(session, accounts)} />
            <AgentTag agent={agentOf(session)} />
          </span>
          {agents > 0 && (
            <span
              key={agents}
              data-zen-hide
              className="sm-pop flex shrink-0 items-center gap-0.5 text-[10.5px] font-medium text-[var(--warn-text)]"
            >
              <Bot size={11} />
              {agents}
            </span>
          )}
          {badge > 0 && (
            <span key={badge} data-zen-hide className="sm-pop grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-brand px-1 text-[10px] font-semibold text-on-brand">
              {badge}
            </span>
          )}
          <button
            aria-label="Close tab"
            // Marked as a trigger of its own, so the tab's name tooltip does not open over the × (TooltipTrigger).
            data-tooltip-trigger=""
            data-zen-hover
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              a.closeTab(paneId, id);
            }}
            className={[
              // A tab too narrow for its key and the close slot drops the slot, active or not: middle click and
              // the context menu still close it.
              "grid size-5 shrink-0 place-items-center rounded-md text-fg-3 transition-opacity hover:bg-[var(--border)] hover:text-fg @max-[120px]/tab:hidden",
              active ? "opacity-70" : "opacity-0 group-hover/tab:opacity-100",
            ].join(" ")}
          >
            <X size={11} />
          </button>
        </motion.div>
      </ContextMenuTrigger>
      </Hint>
      <ContextMenuContent>
        {session && (
          <>
            <Later render={() => a.sessionMenu(session)} />
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem onSelect={() => a.closeTab(paneId, id)}>
          <X /> Close tab
        </ContextMenuItem>
        {tabs.length > 1 && (
          <ContextMenuItem
            onSelect={() =>
              tabs
                .filter((t) => t !== id)
                .forEach((t) => a.closeTab(paneId, t))
            }
          >
            <XCircle /> Close other tabs
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Renders `render()` when it mounts. In a menu's content it makes the items when the menu opens, from the app
 * as it is then: the memo'd row or tab around it may not have rendered since.
 */
export function Later({ render }: { render: () => React.ReactNode }) {
  return <>{render()}</>;
}

/** A pane button. `label` is its accessible name; `hint` shows it as a tooltip, for an icon that does not say what it does. */
function Icon({
  label,
  hint,
  onClick,
  children,
  on,
}: {
  label: string;
  hint?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  on?: boolean;
}) {
  return (
    <Hint label={hint ? label : null}>
      <button
        aria-label={label}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        className={[
          "grid size-6 place-items-center rounded-md transition-colors hover:bg-surface-2 hover:text-fg",
          on ? "bg-surface-2 text-fg" : "text-fg-3",
        ].join(" ")}
      >
        {children}
      </button>
    </Hint>
  );
}
