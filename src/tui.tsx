import { appendFileSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname } from "node:path"
import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { PanelFrame } from "@opencode/plugin/gui"
import type { ResolvedTheme } from "@opencode/theme/tui"
import { TextAttributes, parseColor, type MouseEvent, type RGBA, type TextRenderable } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import {
  BAR_CELLS,
  BAR_GLYPH_EMPTY,
  BAR_GLYPH_FILLED,
  BODY_MAX_LINES,
  DEFAULT_WIDTH,
  GRACE_MS,
  GRACE_TICK_MS,
  UNKNOWN_MODEL,
  activeProjectID,
  barFill,
  barTone,
  collect,
  debugDumpPath,
  elapsed,
  filterRows,
  hoverRow,
  hoverRuns,
  memberSet,
  modelRef,
  panel,
  pickerTitle,
  resolveCellPx,
  rowWidth,
  speedTps,
  type AgentInfo,
  type HoverRun,
  type MemberSet,
  type PanelRow,
  type RunningSubagent,
  type RuntimeMetrics,
  type Sources,
  type WidthProbe,
} from "./lib/collect"

/** One record per recompute, so the temporary dump stops after this many (D1, F40). */
const DEBUG_MAX_LINES = 2000

const WATCHED_EVENTS = [
  "session.created",
  "session.deleted",
  "session.moved",
  "session.forked",
  "session.renamed",
  "session.status",
  "session.idle",
  "session.agent.selected",
  "session.model.selected",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
] as const

type Placement = "sidebar.content" | "sidebar.footer" | "prompt.footer"

type Options = {
  placement: Placement
  compact?: boolean
  bind?: string
  width: number
  /** CSS pixels per cell for width detection (C37). */
  cellPx: number
  /** Debug log path when the diagnostic is on; undefined keeps it off. */
  debug?: string
}

type SlotInput = { sessionID?: string }

function readOptions(context: Context): Options {
  const raw = context.options ?? {}
  const placement: Placement =
    raw.placement === "sidebar.footer" || raw.placement === "prompt.footer"
      ? raw.placement
      : "sidebar.content"
  return {
    placement,
    compact: typeof raw.compact === "boolean" ? raw.compact : undefined,
    bind: typeof raw.bind === "string" ? raw.bind : undefined,
    width: typeof raw.width === "number" && raw.width > 0 ? raw.width : DEFAULT_WIDTH,
    cellPx: resolveCellPx(raw.cellPx),
    debug:
      raw.debug === true
        ? debugDumpPath(process.env.XDG_STATE_HOME, homedir())
        : typeof raw.debug === "string" && raw.debug.length > 0
          ? raw.debug
          : undefined,
  }
}

/** Reads every data source once, against the location the TUI is showing. */
function sources(context: Context, members?: MemberSet, sessionID?: string): Sources {
  const location = context.location ?? context.data.location.default()
  return {
    sessions: context.data.session,
    agents: context.data.location.agent.list(location) ?? [],
    models: context.data.location.model.list(location) ?? [],
    providers: context.data.location.provider.list(location) ?? [],
    members,
    // R14 (F42): the viewed session is step 1 of the active project id; the
    // location directory and the project list are step 2. The panel, the
    // compact count and the picker all read this one scope.
    viewedSessionID: sessionID,
    locationDirectory: location.directory,
    projects: (context.data.project.list() ?? []).map((project) => ({
      id: project.id as string,
      canonical: project.canonical as string,
    })),
  }
}

/**
 * A.8 snapshot: the mode and member roles are decided once per location, on the
 * first render whose agent list is loaded, and then read as data forever. A
 * later file change in `.opencode/agents` never moves the mode or `M` (F25).
 */
function memberSnapshot(context: Context, cache: Map<string, MemberSet>): MemberSet | undefined {
  const location = context.location ?? context.data.location.default()
  const cached = cache.get(location.directory)
  if (cached) return cached
  const list = context.data.location.agent.list(location)
  if (!Array.isArray(list)) return undefined
  // shortcut: a transient empty agent list would be cached as built-in mode for
  // the whole activation; upgrade when the host exposes a loaded hint.
  const snapshot = memberSet(list)
  cache.set(location.directory, snapshot)
  return snapshot
}

/** Sessions already asked of the host, so each one is synced once (G16). */
const syncedSessions = new Set<string>()

/** Per-session sync outcome for the temporary debug dump only. */
const syncState = new Map<string, "pending" | "ok" | "failed">()

/** True only when the diagnostic is on, so the off path writes no debug state. */
let debugEnabled = false

/** Records written this process, so the dump stops at `DEBUG_MAX_LINES` (D1, F40). */
let debugLines = 0

/** Last sync failure reported, so one broken host call toasts once. */
let lastSyncFailure: string | undefined

/**
 * Appends one JSON line to the debug log, creating its directory. A diagnostic
 * write never breaks the panel (R11). The explicit override keeps the same
 * 0700 directory / 0600 file modes as the default path, and an existing
 * directory or file keeps its mode: nothing here chmods.
 */
function debugLine(path: string, entry: unknown) {
  if (debugLines >= DEBUG_MAX_LINES) return
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    debugLines += 1
  } catch {
    // Silent on purpose: the diagnostic must not surface as a plugin error.
  }
}

/**
 * Temporary diagnostic: the exact host shape behind the speed bar. One line per
 * recompute with every in-scope session, its messages, and the derived speed.
 */
function debugDump(data: Sources, path: string) {
  try {
    const projectID = activeProjectID(data)
    const sessions = (data.sessions.list() ?? [])
      .filter(
        (session) =>
          projectID !== undefined &&
          session.projectID === projectID &&
          session.time?.archived === undefined,
      )
      .map((session) => {
        const messages = data.sessions.message?.list(session.id) ?? []
        const ref = modelRef(session, data)
        const tps = speedTps(messages)
        const newest = messages.slice(-6).map((entry) => {
          const message = entry as
            | { type?: unknown; tokens?: unknown; time?: unknown }
            | undefined
          return { type: message?.type, tokens: message?.tokens, time: message?.time }
        })
        return {
          sessionID: session.id,
          model: ref ? `${ref.providerID}/${ref.id}` : UNKNOWN_MODEL,
          messages: messages.length,
          newest,
          tps,
          filled: barFill(tps),
          sync: syncedSessions.has(session.id)
            ? (syncState.get(session.id) ?? "requested")
            : "not-requested",
        }
      })
    debugLine(path, { at: Date.now(), sessions })
  } catch {
    // Silent on purpose: a diagnostic failure must not become a panel failure.
  }
}

/**
 * Loads a session and its messages into the TUI data cache, then asks the panel
 * to recompute so the next pass reads the freshly landed cache. Best effort: a
 * sync failure is not a panel failure (R11, G16).
 */
async function syncSession(context: Context, sessionID: string, bump: () => void) {
  if (syncedSessions.has(sessionID)) return
  syncedSessions.add(sessionID)
  if (debugEnabled) syncState.set(sessionID, "pending")
  try {
    await context.data.session.sync(sessionID)
    bump()
    await context.data.session.message.sync(sessionID)
    bump()
    if (debugEnabled) syncState.set(sessionID, "ok")
    lastSyncFailure = undefined
  } catch (error) {
    if (debugEnabled) syncState.set(sessionID, "failed")
    const message = error instanceof Error ? error.message : String(error)
    if (message !== lastSyncFailure) {
      lastSyncFailure = message
      context.ui.toast.show({ message })
    }
  }
}

/**
 * Re-reads one instance's messages after a content update. The once-per-session
 * `syncedSessions` guard must not suppress this re-sync, so it takes its own
 * path: no session re-sync, no new timer (G16). Best effort like `syncSession`.
 */
async function resyncMessages(context: Context, sessionID: string, bump: () => void) {
  try {
    await context.data.session.message.sync(sessionID)
    bump()
    lastSyncFailure = undefined
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message !== lastSyncFailure) {
      lastSyncFailure = message
      context.ui.toast.show({ message })
    }
  }
}

/**
 * R3, §2, R15: a session syncs when its agent is a snapshot member role
 * (resolved first, so a member outlives its live-list entry and its bar does
 * not freeze at unknown) or any non-hidden agent of the live list. Parent and
 * main-agent sessions are admitted exactly like children.
 */
function isVisibleChild(
  members: MemberSet | undefined,
  agents: AgentInfo[] | undefined,
  session: { parentID?: string; agent?: string } | undefined,
): boolean {
  if (!session?.agent) return false
  if (members?.roles.some((role) => role.id === session.agent)) return true
  const agent = agents?.find((entry) => entry.id === session.agent)
  return agent !== undefined && !agent.hidden
}

/**
 * Reads the source once for a panel pass and queues every in-scope instance's
 * message sync (G16). The full-mode view and the compact count share it, so the
 * gate and the diagnostic dump have one code path.
 */
function readInstances(
  context: Context,
  sessionID: string | undefined,
  bump: () => void,
  members?: MemberSet,
  debug?: string,
) {
  const data = sources(context, members, sessionID)
  const rows = collect(data)
  if (debug) debugDump(data, debug)
  for (const row of rows) void syncSession(context, row.sessionID, bump)
  // F40: the guard set keeps only ids the host still lists, so a long-running
  // TUI does not accumulate dead sessions. Runs after the pass reads the list.
  for (const id of syncedSessions) {
    if (data.sessions.get(id) === undefined) {
      syncedSessions.delete(id)
      syncState.delete(id)
    }
  }
  // `total` is `panel()`'s member-role count, so compact shares the full gate.
  return { data, rows, total: data.members?.roles.length ?? 0 }
}

/** Box colour: the pure single-tone result mapped onto the theme (R6, C21). */
function barColor(theme: ResolvedTheme, filled: number) {
  return barTone(filled) === "success" ? theme.text.feedback.success.base : theme.text.muted
}

/** Row text colour: grey idle, warning in the failure grace, else agent colour. */
function rowColor(theme: ResolvedTheme, row: PanelRow): RGBA | string {
  if (row.state === "idle") return theme.text.muted
  if (row.state === "grace") return theme.text.feedback.warning.base
  if (row.agentColor) {
    // An unparseable colour is data, not a plugin error (R11).
    try {
      return parseColor(row.agentColor)
    } catch {
      return theme.text.feedback.success.base
    }
  }
  return theme.text.feedback.success.base
}

/**
 * Inline coloured text inside a single `<text>` block. The style always
 * carries all three keys: Solid's style patch never clears an omitted key, so
 * a dropped `bg` or `attributes` would keep its last value (A.19).
 */
function Seg(props: { fg: RGBA | string; bg?: RGBA | string; attributes: number; children: string }) {
  return (
    <span style={{ fg: props.fg, bg: props.bg, attributes: props.attributes } as never}>
      {props.children}
    </span>
  )
}

/** A.19: one `Seg` per hover run, underlined exactly when the run is. */
function HoverSegs(props: { runs: HoverRun[] }) {
  return (
    <For each={props.runs}>
      {(run) => (
        <Seg
          fg={run.fg}
          bg={run.bg}
          attributes={run.underline ? TextAttributes.UNDERLINE : TextAttributes.NONE}
        >
          {run.text}
        </Seg>
      )}
    </For>
  )
}

type GoodView = ReturnType<typeof panel>

/**
 * Per-activation render state shared by the full-mode panel and the compact
 * line: the last good view, the last counts, and the last reported failure
 * (one toast per message).
 */
type GoodState = {
  view?: GoodView
  running?: number
  total?: number
  failure?: string
}

/** R11: one toast per distinct message. */
function reportFailure(state: GoodState, error: unknown, context: Context) {
  const message = error instanceof Error ? error.message : String(error)
  if (message === state.failure) return
  state.failure = message
  context.ui.toast.show({ message })
}

/** A.18: the one target a rendered line resolves to; inert lines resolve none. */
type ClickTarget = { kind: "session"; sessionID: string } | { kind: "picker" }

/** A.18: press and release pair on the resolved target, never on a line index. */
function sameTarget(left: ClickTarget | undefined, right: ClickTarget | undefined): boolean {
  if (left === undefined || right === undefined) return false
  if (left.kind === "picker" || right.kind === "picker") return left.kind === right.kind
  return left.sessionID === right.sessionID
}

/** A.18: the rendered line a mouse event hit, `event.y − node.y` (both 0-based rows). */
function mouseLine(event: MouseEvent): number | undefined {
  const node = event.target
  return node === null ? undefined : event.y - node.y
}

/**
 * A.18: one guarded runner for every mouse action (R11). A synchronous throw
 * and a rejected returned promise both reach `reportFailure` once; the last
 * good view is untouched, so the panel stays drawn.
 */
function runGuarded(state: GoodState, context: Context, action: () => unknown) {
  try {
    const result = action()
    const pending = result as Promise<unknown> | undefined
    if (pending && typeof pending.then === "function") {
      void pending.then(undefined, (error) => reportFailure(state, error, context))
    }
  } catch (error) {
    reportFailure(state, error, context)
  }
}

/**
 * Full-mode panel. It owns the layout handle for the C51 read: the ref fires on
 * mount only, so node identity — never absence — is the mount signal, and this
 * subtree's cleanup clears the handle when compact wins or the region goes.
 */
function FullPanel(props: {
  context: Context
  sessionID?: string
  tick: () => number
  bump: () => void
  width: () => number
  cellPx: () => number
  members: () => MemberSet | undefined
  debug?: string
  state: GoodState
  lastAccepted: () => number | undefined
  accept: (next?: number) => void
  frameOf?: () => PanelFrame
}) {
  const [beat, setBeat] = createSignal(0)

  // §1.4: a slot outside `Panel.render` throws here; detection then degrades to
  // the configured-width path instead of the R11 toast (F34). The cached
  // accessor is called per pass, never at setup: `usePanel()` needs a render.
  const resolveFrame = (): PanelFrame | undefined => {
    try {
      return props.frameOf?.()
    } catch {
      return undefined
    }
  }

  // §1.4: one layout handle, never a width value.
  let panelNode: TextRenderable | undefined
  // Refs fire on mount only (@opentui/solid/index.js:430, :884); the removal
  // path never calls back (_removeNode, :557). A different node is a new
  // full-mode mount and bumps once; a repeated call for the same node does
  // nothing.
  const attachPanel = (node: TextRenderable) => {
    if (node !== panelNode) {
      panelNode = node
      props.bump()
    }
  }
  // Compact swap, sidebar close, or region teardown unmounts this subtree:
  // clear the handle so no pass reads a detached node (§7 G24).
  onCleanup(() => {
    panelNode = undefined
  })

  // Source reads and view building share one guard: a thrown error keeps the
  // last good view, reports once per message, and never blanks the slot (R11).
  const guarded = createMemo(() => {
    props.tick()
    beat()
    try {
      // §1.4: the accessors are read inside this memo, so `sidebar.width()` is
      // tracked and a resize re-runs the pass. The value is never snapshotted.
      const frame = resolveFrame()
      const probe: WidthProbe | undefined = (() => {
        if (!frame) return undefined
        try {
          return {
            placement: frame.placement(),
            visible: frame.visible(),
            opened: frame.sidebar.opened(),
            loaded: frame.sidebar.transition(),
            cssWidth: frame.sidebar.width(),
          }
        } catch {
          // A detection failure is a layout fallback, never a panel failure.
          return undefined
        }
      })()
      // §1.4: one read of `A.width` per pass, projected twice (C51 truth,
      // C53 equality); `rowsCells` is the node's own separate getter read.
      const metrics: RuntimeMetrics | undefined = (() => {
        try {
          const renderer = props.context.renderer
          const parent = panelNode?.parent ?? undefined
          const boxCells =
            panelNode &&
            parent &&
            parent !== renderer.root &&
            Number.isFinite(parent.width) &&
            parent.width > 0
              ? parent.width
              : undefined
          return {
            layoutCells:
              panelNode && boxCells !== undefined && boxCells > panelNode.width
                ? boxCells
                : undefined,
            boxCells,
            rowsCells: panelNode?.width,
            resolutionWidth: renderer.resolution?.width,
            rendererColumns: renderer.width,
          }
        } catch {
          // A width failure is a fallback, never a toast.
          return undefined
        }
      })()
      const { W, dynamic, accepted } = rowWidth(
        props.width(),
        props.cellPx(),
        probe,
        metrics,
        props.lastAccepted(),
      )
      props.accept(accepted)
      const { data, rows: runningRows } = readInstances(
        props.context,
        props.sessionID,
        props.bump,
        props.members(),
        props.debug,
      )

      const view = panel(data, W, BODY_MAX_LINES, Date.now(), GRACE_MS, dynamic)
      // Compact counts running subagents; the title counts roles with a
      // working instance. Two fields, two derivations, never one shared
      // value (R1).
      props.state.running = runningRows.length
      props.state.total = view.total
      props.state.failure = undefined
      props.state.view = view
      return view
    } catch (error) {
      reportFailure(props.state, error, props.context)
      return props.state.view
    }
  })

  const view = () => guarded()

  // A.18: hover is render state resolved from a stored line on every render;
  // the press record is a target, never a line index, so a row list that
  // changes between press and release cannot retarget the click.
  const [hoverLine, setHoverLine] = createSignal<number | undefined>()
  let pressed: ClickTarget | undefined

  const targetAt = (line: number | undefined): ClickTarget | undefined => {
    const current = view()
    if (!current || line === undefined || line < 1) return undefined
    const row = current.rows[line - 1]
    if (row) {
      return row.sessionID === undefined
        ? undefined
        : { kind: "session", sessionID: row.sessionID }
    }
    return current.more > 0 && line === current.rows.length + 1 ? { kind: "picker" } : undefined
  }

  const clearPointer = () => {
    pressed = undefined
    setHoverLine(undefined)
  }

  const act = (target: ClickTarget) => {
    runGuarded(props.state, props.context, () => {
      if (target.kind === "picker") return showDetails(props.context)
      // R16: an already-viewed click returns first and reports nothing.
      if (target.sessionID === props.sessionID) return
      if (props.context.data.session.get(target.sessionID) === undefined) {
        throw new Error(`Session not found: ${target.sessionID}`)
      }
      props.context.ui.router.navigate({ type: "session", sessionID: target.sessionID })
    })
  }

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    pressed = targetAt(mouseLine(event))
  }

  const onMouseUp = (event: MouseEvent) => {
    const target = pressed
    clearPointer()
    // A right or middle release never acts, even after a left press; the SGR
    // parser normalises a legacy release to 0, so the recorded press gates an
    // isolated click too.
    if (event.button !== 0 || target === undefined) return
    if (!sameTarget(targetAt(mouseLine(event)), target)) return
    act(target)
  }

  const onMouseMove = (event: MouseEvent) => setHoverLine(mouseLine(event))

  // A failed row expires on a clock, not on an event: tick once per second
  // for as long as any row sits inside the 30s grace window.
  createEffect(() => {
    if (!view()?.rows.some((row) => row.state === "grace")) return
    const timer = setInterval(() => setBeat((value) => value + 1), GRACE_TICK_MS)
    onCleanup(() => clearInterval(timer))
  })

  const theme = props.context.theme

  return (
    <>
      <Show
        when={view()}
        fallback={
          <text fg={theme.text.muted} selectable={false}>
            subagent status unavailable
          </text>
        }
      >
        {(current) => (
          <Show when={current().total > 0}>
            <text
              wrapMode="none"
              ref={attachPanel}
              selectable={false}
              onMouseDown={onMouseDown}
              onMouseUp={onMouseUp}
              onMouseMove={onMouseMove}
              onMouseOut={clearPointer}
            >
              <span
                style={{
                  fg: theme.text.base,
                  bg: undefined,
                  attributes: TextAttributes.NONE,
                } as never}
              >
                {`Project Team Members ${current().working}/${current().total}`}
              </span>
              <For each={current().rows}>
                {(row, index) => {
                  // Resolved from the stored line against the current rows on
                  // every render; hoverRow returns undefined for a role row,
                  // the one inert-line gate (A.19).
                  const runs = () => (hoverLine() === index() + 1 ? hoverRow(row) : undefined)
                  return (
                    <>
                      <br />
                      <Show
                        when={runs()}
                        fallback={
                          <>
                            <Seg fg={rowColor(theme, row)} bg={undefined} attributes={TextAttributes.NONE}>
                              {row.head}
                            </Seg>
                            {row.filled === undefined ? undefined : (
                              <>
                                <Seg
                                  fg={barColor(theme, row.filled)}
                                  bg={undefined}
                                  attributes={TextAttributes.NONE}
                                >
                                  {BAR_GLYPH_FILLED.repeat(row.filled)}
                                </Seg>
                                <Seg fg={theme.text.muted} bg={undefined} attributes={TextAttributes.NONE}>
                                  {BAR_GLYPH_EMPTY.repeat(BAR_CELLS - row.filled)}
                                </Seg>
                              </>
                            )}
                          </>
                        }
                      >
                        {(hovered) => <HoverSegs runs={hovered()} />}
                      </Show>
                    </>
                  )
                }}
              </For>
              <Show when={current().more > 0}>
                <br />
                <Show
                  when={hoverLine() === current().rows.length + 1}
                  fallback={
                    <Seg fg={theme.text.muted} bg={undefined} attributes={TextAttributes.NONE}>
                      {`+${current().more} more · /subagents`}
                    </Seg>
                  }
                >
                  <HoverSegs runs={hoverRuns(`+${current().more} more · /subagents`)} />
                </Show>
              </Show>
            </text>
          </Show>
        )}
      </Show>
    </>
  )
}

/**
 * Compact line: `sub N`, with the R11 fallback and the same per-activation
 * failure dedupe. Compact does no width arithmetic and captures no node.
 */
function CompactLine(props: {
  context: Context
  sessionID?: string
  tick: () => number
  bump: () => void
  members: () => MemberSet | undefined
  debug?: string
  state: GoodState
}) {
  const current = createMemo(() => {
    props.tick()
    try {
      const { rows, total } = readInstances(
        props.context,
        props.sessionID,
        props.bump,
        props.members(),
        props.debug,
      )
      props.state.running = rows.length
      props.state.total = total
      props.state.failure = undefined
      return { running: rows.length, total }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message !== props.state.failure) {
        props.state.failure = message
        props.context.ui.toast.show({ message })
      }
      if (props.state.running === undefined) return undefined
      return { running: props.state.running, total: props.state.total ?? 0 }
    }
  })

  const theme = props.context.theme

  // A.18: the compact line is one target; hover is render state and the press
  // record is cleared by every release and by leaving the line.
  const [hovered, setHovered] = createSignal(false)
  let pressed = false

  const clearPointer = () => {
    pressed = false
    setHovered(false)
  }

  const onMouseDown = (event: MouseEvent) => {
    if (event.button === 0 && mouseLine(event) === 0) pressed = true
  }

  const onMouseUp = (event: MouseEvent) => {
    const wasPressed = pressed
    clearPointer()
    if (event.button !== 0 || !wasPressed || mouseLine(event) !== 0) return
    runGuarded(props.state, props.context, () => showDetails(props.context))
  }

  return (
    <Show
      when={current()}
      fallback={
        <text fg={theme.text.muted} selectable={false}>
          subagent status unavailable
        </text>
      }
    >
      {(result) => (
        <Show when={result().total > 0}>
          <text
            selectable={false}
            onMouseDown={onMouseDown}
            onMouseUp={onMouseUp}
            onMouseOver={() => setHovered(true)}
            onMouseOut={clearPointer}
          >
            <Show
              when={hovered()}
              fallback={
                <Seg
                  fg={theme.text.feedback.success.base}
                  bg={undefined}
                  attributes={TextAttributes.NONE}
                >
                  {`sub ${result().running}`}
                </Seg>
              }
            >
              <HoverSegs runs={hoverRuns(`sub ${result().running}`)} />
            </Show>
          </text>
        </Show>
      )}
    </Show>
  )
}

function Status(props: {
  context: Context
  sessionID?: string
  tick: () => number
  bump: () => void
  compact: () => boolean
  width: () => number
  cellPx: () => number
  members: () => MemberSet | undefined
  debug?: string
  frameOf?: () => PanelFrame
}) {
  // §1.4 / C53: one adopted-width record per activation, held here so a compact
  // swap (FullPanel unmount) does not reset the dampener.
  let lastAccepted: number | undefined
  // R11 state is per activation too, so a compact/full swap keeps the last good
  // result and the deduplicated failure.
  const state: GoodState = {}

  return (
    <Show
      when={!props.compact()}
      fallback={
        <CompactLine
          context={props.context}
          sessionID={props.sessionID}
          tick={props.tick}
          bump={props.bump}
          members={props.members}
          debug={props.debug}
          state={state}
        />
      }
    >
      <FullPanel
        context={props.context}
        sessionID={props.sessionID}
        tick={props.tick}
        bump={props.bump}
        width={props.width}
        cellPx={props.cellPx}
        members={props.members}
        debug={props.debug}
        state={state}
        lastAccepted={() => lastAccepted}
        accept={(next) => {
          lastAccepted = next
        }}
        frameOf={props.frameOf}
      />
    </Show>
  )
}

function claim(context: Context, placement: Placement, render: (input: SlotInput) => JSX.Element) {
  switch (placement) {
    case "sidebar.footer":
      return context.ui.slot({ append: "sidebar.footer", render })
    case "prompt.footer":
      return context.ui.slot({ append: "prompt.footer", render })
    default:
      return context.ui.slot({ append: "sidebar.content", render })
  }
}

function openSession(context: Context, sessionID: string) {
  const session = context.data.session.get(sessionID)
  // Tabs only hold root sessions: focusing a child would focus its parent.
  if (!session?.parentID && context.ui.tabs.focus(sessionID)) return
  context.ui.router.navigate({ type: "session", sessionID })
}

function describe(row: RunningSubagent) {
  return [row.title, elapsed(row.since)].filter(Boolean).join(" · ")
}

async function showDetails(context: Context, query?: string) {
  // R9/R14: the picker lists the project-wide running set, never one tab's.
  const rows = filterRows(collect(sources(context)), query)
  if (rows.length === 0) {
    await context.ui.dialog.alert({
      title: "Subagent models",
      message: query ? `No running subagent matches "${query}".` : "No subagent is running.",
    })
    return
  }

  const choice = await context.ui.dialog.select<string>({
    title: `Subagents (${rows.length})`,
    placeholder: "Filter by agent, model, or title",
    options: rows.map((row) => ({
      title: pickerTitle(row.agent, row.model),
      value: row.sessionID,
      description: describe(row),
      footer: row.sessionID,
    })),
    actions: [
      {
        bind: "alt+o",
        title: "Open session",
        side: "right",
        // R9: alt+o opens without closing the picker, so no dialog clear here.
        onTrigger: (value) => {
          openSession(context, value)
        },
      },
    ],
    // R9: filter the raw records, never the clipped display strings, so a term
    // that only matches a clipped-away tail still finds its row.
    search: (value, options) => {
      const keep = new Set(filterRows(rows, value).map((row) => row.sessionID))
      return options.filter((option) => keep.has(option.value))
    },
  })

  if (choice) openSession(context, choice)
}

export default Plugin.define({
  id: "subagent-live-status-plugin.tui",
  async setup(context) {
    // §1.4 (F38): the TUI loader forbids static gui submodule imports — one
    // fails the whole plugin. Resolve the accessor per activation; any failure
    // (loader rejection, unshipped module, wrong shape) caches undefined and
    // the probe degrades silently to rung-1-only. Cache the function, not a
    // frame: `usePanel()` throws outside `Panel.render`.
    let frameOf: (() => PanelFrame) | undefined
    try {
      const gui = await import("@opencode/plugin/gui")
      frameOf = typeof gui.usePanel === "function" ? gui.usePanel : undefined
    } catch {
      frameOf = undefined
    }
    const options = readOptions(context)
    debugEnabled = options.debug !== undefined
    // Temporary diagnostic: the agent ids the host reports, dumped once.
    if (options.debug) {
      try {
        const agentIDs = (sources(context).agents ?? []).map((entry) => entry.id)
        debugLine(options.debug, { at: Date.now(), agents: agentIDs })
      } catch {
        // Silent on purpose: a diagnostic failure must not block setup.
      }
    }
    const [settings, updateSettings] = context.storage.store("subagent-live-status-plugin", {
      initial: { compact: false },
    })
    const compact = () => options.compact ?? settings.compact

    // A.8: one frozen member set per location directory, for this activation.
    const memberSnapshots = new Map<string, MemberSet>()
    const members = () => memberSnapshot(context, memberSnapshots)

    const [tick, setTick] = createSignal(0)
    const bump = () => setTick((value) => value + 1)
    // §1.4: one layout invalidation per activation; getter reads do not
    // subscribe, so the renderer's resize event is the terminal trigger.
    context.renderer.on("resize", bump)
    const stops = WATCHED_EVENTS.map((type) => context.data.on(type, bump))
    // New sessions and executions of an attributable agent load their usage
    // so the bars have data to read (G16, section 2). Parent and main-agent
    // sessions sync too (R15); unattributable sessions never reach the data
    // layer here.
    const syncStops = [
      context.data.on("session.created", (event) => {
        if (!isVisibleChild(members(), sources(context).agents, event.data)) return
        void syncSession(context, event.data.sessionID, bump)
      }),
      context.data.on("session.execution.started", (event) => {
        const session = context.data.session.get(event.data.sessionID)
        if (!isVisibleChild(members(), sources(context).agents, session)) return
        void syncSession(context, event.data.sessionID, bump)
      }),
      // A step ending finalises `tokens.output`, so the speed bar's data is
      // stale until the instance's messages are re-read. Same gate as above:
      // unattributable sessions never reach the data layer (G16).
      context.data.on("session.step.ended", (event) => {
        const session = context.data.session.get(event.data.sessionID)
        if (!isVisibleChild(members(), sources(context).agents, session)) return
        void resyncMessages(context, event.data.sessionID, bump)
      }),
      // Belt-and-braces trigger: a new message must reach the cache before the
      // next panel pass; the once-per-session guard above is deliberately
      // bypassed (G16). The typed `on` map does not expose this host event, so
      // it arrives here; delivery is unverified, so `session.step.ended` above
      // is the trigger that is known to fire.
      context.data.listen((event) => {
        const details = event.details as { type: string; data?: { sessionID?: string } }
        if (details.type !== "session.message.content.updated") return
        const sessionID = details.data?.sessionID
        if (!sessionID) return
        const session = context.data.session.get(sessionID)
        if (!isVisibleChild(members(), sources(context).agents, session)) return
        void resyncMessages(context, sessionID, bump)
      }),
    ]

    const removeSlot = claim(context, options.placement, (input) => (
      <Status
        context={context}
        sessionID={input.sessionID}
        tick={tick}
        bump={bump}
        compact={compact}
        width={() => options.width}
        cellPx={() => options.cellPx}
        members={members}
        debug={options.debug}
        frameOf={frameOf}
      />
    ))

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "subagent-live-status-plugin.show",
          title: "Show running subagent models",
          group: "Subagents",
          bind: options.bind,
          palette: true,
          slash: { name: "subagents", aliases: ["subagent-models"], arguments: true },
          enabled: () => true,
          run: (input) => showDetails(context, input),
        },
        {
          id: "subagent-live-status-plugin.toggleCompact",
          title: "Toggle compact subagent status",
          group: "Subagents",
          palette: true,
          enabled: options.compact === undefined,
          run: async () => {
            await updateSettings((draft) => {
              draft.compact = !draft.compact
            })
            context.ui.toast.show({
              message: settings.compact ? "Subagent status: compact" : "Subagent status: full",
            })
          },
        },
      ],
    }))

    return () => {
      context.renderer.off("resize", bump)
      for (const stop of [...stops, ...syncStops]) stop()
      removeSlot()
    }
  },
})
