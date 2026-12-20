# Product — subagent-live-status-plugin

Live subagent-model status for the OpenCode TUI: a panel shows the project's
subagent team — which roles exist, which are working, on which model, and how
fast each instance is producing output. The panel covers every tab of the
current OpenCode project (R14).

Requirements R1-R16 are the contract. Numbers here are binding: any change to
one moves its design section and its boundary test fixtures in the same
commit.

## R1 — Always-visible team panel

The sidebar renders a team panel whenever the host knows at least one
subagent-capable agent. The panel never hides while that is true.

- Title: `Project Team Members N/M` in the theme's base (white) colour.
  `N` = team roles with a working instance (R15: temporary rows of main or
  built-in agents are not counted); `M` = roles known — in
  charter mode the `.opencode/agents` definitions only, so `M` is stable for
  the whole session even as temporary built-in rows appear and vanish; in
  built-in mode the counted built-in agents.
- Placement: `sidebar.content` by default; `sidebar.footer` and
  `prompt.footer` selectable.
- Body: maximum 10 lines, excluding the title and the overflow line.
- `compact` mode replaces the panel with the single line `sub N`
  (N = running subagent count).

## R2 — Role rows

One row per subagent-capable agent of the panel's active member set. Member
selection is human decision A.8:

- The panel picks its mode once, as a snapshot at session start (or plugin
  activation): **charter mode** when at least one agent definition file
  exists in `.opencode/agents`, else **built-in mode**. Mid-session changes
  to `.opencode/agents` do not flip the mode until the next session.
- Built-in mode: rows are the host's built-in agents, excluding agents
  marked `hidden` and primary agents. They show idle rows the same as any
  role.
- Charter mode: rows are the `.opencode/agents` definitions only. Built-in
  agents get no idle row, even though their definitions exist in the host.
- Charter-mode exception: while a task dispatched to a built-in agent has at
  least one child session in flight, that built-in gets a temporary role row
  under the R3/R4 lifecycle. When no session of it remains, the row
  disappears entirely.
- A built-in agent's role row shows no model label (human decision A.9):
  where member rows show the definition's short model label, a built-in row
  — temporary in charter mode, permanent in built-in mode — instead carries
  a `[built-in]` tag beside the role name. Instance rows of a built-in keep
  their model label and never carry the tag.

Rows carry:

- Row: two-digit number (` 1.`, `20.`), agent name (on the A.11 dynamic
  path the name uses the full proportional name field and clips with `…`
  only when the string exceeds that field; on the fallback path it stays
  capped at 9 cells, clipped with `…`), the agent definition's model as the
  short `Provider/Model` label, an agent with no defined model shows blank
  model cells.
- Role rows carry no speed bar (human decision A.14): the five box columns
  and their separator belong to the name and model fields instead, so a role
  row's text reaches the row's last column.
- Idle state: grey (`theme.text.muted`).
- Working state: the colour defined on the agent definition, falling back to
  the theme's success green.

## R3 — Instance rows

One instance row per running session of that role, across every tab of the
current project (R14 replaces the earlier viewed-tab scope; R15 removes the
need for a parent session).

- Indented under the role with tree glyphs `├` (more follow) and `└` (last).
  Unnumbered.
- Fields in order: session title (max 8 cells, clipped with `…`), model
  short label (max 12 cells via R5's split rule), speed bar (5 boxes, R6).
  The model label renders only when it carries information (human decision
  A.10): when the instance's resolved model differs from the role's own
  resolved model, or when the instance's model is unknown. When the labels
  agree, the model cell is omitted. How the row lays out when the field is
  absent is a design decision; the comparison itself is done on the
  resolved labels before any clipping. When the model cell is omitted
  (human decision A.13), the title field absorbs the omitted cell's space:
  both row paths let the title text budget extend over the title field,
  its gap, and the model field — the whole space between the indent and
  the separator — and the title clips with `…` only beyond that budget (no
  8-cell cap applies to an omitted-model row). A shown model keeps the
  A.11 layout unchanged; role rows are unaffected by A.13.
- Colour: same rule as the working role row.
- A succeeded instance disappears immediately: its row collapses back into
  the role row. A failed or interrupted instance does not — it follows
  R4's grace window before the row collapses. For a temporary built-in row
  (R2, charter-mode exception) the collapse of the last instance removes the
  role row too.

## R4 — Failure grace window

A session that ended with `outcome: failed` or `interrupted` keeps its
instance row for 30 seconds in warning colour, then folds back into its role
row.

- The warning colour overrides the agent definition colour while it lasts.
- The role row shows warning too while every instance of that role is inside
  the window and none is working.
- Expiry is time-based: a one-second ticker runs only while a grace row is
  inside its window, and stops afterwards.
- The window applies to every instance row, including instances of a
  temporary built-in row (R2): a failed or interrupted built-in instance
  keeps its row in warning colour for the same 30 seconds before the built-in
  row disappears entirely.

## R5 — Layout arithmetic

Both row shapes are exactly `width` cells wide. Instance rows end with the
5 speed boxes in the last five columns; role rows carry no boxes (human
decision A.14), so the name and model fields use those columns.

- `width` option, default 35 cells.
- Dynamic width (human decision A.11, upgraded by A.12): the panel derives
  its row width from the host's rendered environment, never from a
  per-install config constant (A.12). Cell width is measured at runtime, in
  this priority order, all steps automatic: (1) the renderer's own layout
  tree, read in terminal cells — the authoritative value, since the panel
  lives inside it; (2) device pixels ÷ renderer cell columns, where terminal
  pixel resolution is reported; (3) the host's sidebar width in pixels ÷ the
  last-resort 8-pixels-per-cell assumption. The configured `width` stays as
  the fallback when every measurement path fails and as the cap when any
  succeeds — the panel is never wider than the `width` option. Detection is
  unavailable while none of the three paths produces a value (not loaded,
  sidebar closed/transitioning, or the panel not rendered in the side
  region); then the configured `width` governs, floor `MIN_ROW_CELLS` as
  before.
- Proportional fields (A.11, A.14): on a role row the "rest" (width − 3
  number − 1 name gap; no separator and no boxes since A.14) splits between
  the name field and the model field — name gets 40% rounded, model gets the
  remainder. On an instance row the rest (width − 3 indent − 1 title gap − 1
  separator − 5 boxes) splits between the title field and the model field,
  but the title field stays capped at its 8-cell maximum (any unused title
  cells go to the model field). Name/title floor 6 cells, model field floor
  4 cells; whenever a floor binds (or detection is unavailable), the
  previous fixed-field arithmetic governs instead.
- Fixed under A.11: the two-digit number (3 cells), the role name gap (1
  cell), the instance title gap and separator (1 each), the 5 instance speed
  boxes, and the `[built-in]` tag — the tag keeps its fixed 10-cell
  rendering inside whatever model field the split yields, it is never
  proportional. A.14 removes the role's separator and boxes.
- Model label rule: when `Provider/Model` overflows its field, the provider
  keeps at most half of it, and the model name gets whatever remains; the
  whole label clips to `field - 1` characters plus `…`.
- Exactly one separator cell sits between the instance model field and the
  first box glyph; role rows have no separator and no boxes (A.14; between
  box glyphs there is none).
- Role field (A.14): number 3 + name + space 1 + model, the two text fields
  splitting width − 4, with no separator and no boxes. Fallback: name 9,
  model width − 13, the model capped at 20. At the default width 35 the
  rest is 31 cells → name 12, model 19.
- Instance field: indent 3 (space, glyph, space) + title 8 + space 1 + model
  12 + padding to align + separator 1 + boxes 5.
- `One constant, one meaning`: each field has its own named constant; one
  constant never serves a second field.

## R6 — Speed bar (context bar removed by human decision A.3)

The 5 boxes show the instance's live output speed, not context usage.

- Fill is banded (human decisions A.6 and A.7): 5 boxes above 100 tokens/sec
  (strictly greater than 100, so 100.0 exactly stays in the 4-box band),
  4 at 70–100, 3 at 50–69.9, 2 at 20–49.9, 1 at 5–19.9, none below 5. The
  bands compress the range so slow flash models and fast agents both read
  visibly.
- All filled boxes use the theme's success green. No warning ramp — speed
  has no pressure semantics. Unknown speed: empty muted boxes.
- Speed = output tokens produced divided by the wall time producing them,
  measured over the instance's observed streaming messages, recomputed when
  a new message arrives or on the 1-second ticker. The exact arithmetic
  over the available message timestamps is a design decision and must be
  flagged for arbitration if the data cannot support it.
- Role rows carry no bar (human decision A.14): the boxes, the separator,
  and the role's derived speed are gone, so speed reads per instance only.
- Features removed with the context bar: the token-percentage calculation,
  the 50/70 colour bands, and every rule that needed `limit.context`. The
  G16 sync requirement survives untouched — messages still feed the boxes.

## R7 — Team ordering and overflow

Order: roles with instances first (oldest-instance-first between roles,
oldest-first inside a role), then idle roles alphabetically. Anything beyond
the 10-line body folds into one muted line `+N more · /subagents`. A role is
never separated from its instance rows; overflow counts whole sections.

## R8 — Model resolution

Per session, in order, first hit wins:

1. the session's own model,
2. the agent definition's model,
3. the nearest ancestor session's model,
4. `unknown model`.

An instance may therefore legitimately show a model different from its
role's definition. Theme fallbacks: missing provider name shows the provider
ID; the short label uses the provider's last word (`OpenCode Go` → `Go`) and
drops the variant.

## R9 — Subagent picker

`/subagents` (alias `/subagent-models`) lists running subagents only:
agent, resolved model (full label, clipped at 96), title, elapsed time,
session ID. Slash arguments pre-filter the picker (`/subagents explore`
filters by "explore" on open). Type-to-filter across those fields. Enter
opens the session; `alt+o` opens without closing the picker. Optional
keybind via `bind`.

## R10 — Palette commands

- `Show running subagent models` — opens the picker.
- `Toggle compact subagent status` — toggles compact between sessions,
  persisted, toast feedback, disabled (but still shown in the palette) when
  the config forces `compact`.

## R11 — Failure-free

Plugin errors surface as host toasts, never as missing rows: an exception in
panel building must not leave the sidebar blank.

## R12 — Verification

- Coder: unit tests in `src/lib/collect.test.ts` pin every contract number
  in this document with boundary fixtures on both sides (fits / does not
  fit).
- Code-reviewer: runs the unit suite, and re-checks fixtures before
  reporting either a clean state or findings.

## R13 — Active Sessions section (human decision A.15) — superseded by R14

Superseded by R14 (human decision A.16): the section is removed. The text
below is kept as history only; it is not part of the contract.


A second sidebar section, `Active Sessions`, sits directly below the team
panel and lists the project's sessions with the model running each one.

- Scope: every session of the current OpenCode project, across all tabs —
  root (parent) sessions and child sessions alike. A session belongs to the
  project when its `projectID` equals the current project's id (resolved
  from the viewed session, else from the current location). Unlike the team
  panel (R3) it is not scoped to the viewed tab. Archived sessions
  (`time.archived` set) never show, not even as the last-active fallback.
- Running state: while at least one session of the project is `running`,
  the section lists only running sessions; no idle or finished session is
  mixed in.
- Last-active fallback: while no session is running, the section shows the
  single most recently active session (latest `time.updated`, falling back
  to `time.created`), in grey (`theme.text.muted`), and the title says so.
  With no session at all, the section is hidden.
- Title: `Active Sessions N` (N = running sessions in the project, folded
  ones included) in the theme's base colour; in the fallback state
  `Active Sessions · last active`.
- Entry shape: a two-line tree, like the team panel's role/instance tree —
  the session title on the first line, and the session's model under it on
  a `└` line. The model is the R8-resolved short `Provider/Model` label;
  unresolved shows `unknown model`.
- Nesting: a listed child session nests under its nearest listed ancestor,
  indented one level per ancestor, deeper levels capped so a row keeps room
  for text. A session whose ancestors are not listed starts at the left.
- Order: tree order; sibling entries oldest-created first.
- Size: the body is capped at 6 lines (3 two-line entries). An entry never
  splits from its model line; entries beyond the cap fold into one muted
  line `+N more` (N = folded sessions). The body stops at the first entry
  that does not fit.
- Width: every line is exactly the team panel's row width (R5); text clips
  with `…`, the model label by R5's provider/model split rule.
- Colour: a running entry uses its agent definition colour, falling back to
  the theme's success green; fallback-state entries are muted.
- Visibility: hidden in `compact` mode; option `sessions: false` turns the
  section off (default on). It follows the plugin's `placement`.
- Failure-free: R11 applies to this section on its own; an error in it never
  blanks the team panel.
- Out of scope for now: opening a session from this section, and listing
  parent sessions in the `/subagents` picker.


## R14 — Project-wide team panel (human decision A.16)

The team panel covers every tab of the current OpenCode project, and the
Active Sessions section (R13) is removed. The human asked for R13 only
because team rows stayed idle for subagents running in another tab (for
example a session Claude started); R14 fixes that in the team panel itself.

- Scope: a child session (one with a parent) is in scope when it belongs to
  the current project — its `projectID` equals the current project's id,
  resolved as R13 did (from the viewed session, else from the current
  location) — whatever tab it runs in. Archived sessions are out of scope.
  With no resolvable project the panel has no instances, never every
  session of every project.
- Everything R2-R7 derives from instances uses this scope: role rows go
  working, instance rows (title, model per A.10, speed bar) appear, the R4
  grace window applies, `N` in `Project Team Members N/M` counts working
  roles project-wide, ordering and overflow (R7) run over the project-wide
  set, and compact mode's `sub N` counts running subagents project-wide.
- The `/subagents` picker (R9) lists the same project-wide running
  subagents, so every running subagent shown in the panel can be opened
  from it. A grace-window row (R4) is a finished session and stays out of
  the picker, as R9 already says.
- R15 extends this scope to sessions without a parent, and to agents
  outside the team. There is no last-active fallback: with nothing running,
  every role row is idle as before.
- Removed: the `Active Sessions` section with its title, entries, overflow
  line and unavailable line, and the `sessions` option (an existing
  `sessions` key in a user's config is ignored, never an error).
- Unchanged: row shapes and layout arithmetic (R5), colours, the 10-line
  body, placement, member selection (A.8), and model resolution (R8).


## R15 — Agents and their sessions, main agents included (human decision A.17)

The panel answers "which agent is working on which session", whether the
session is a parent or a child. It lists agents; each agent's running
sessions sit under it, whichever kind of session they are.

- Scope of sessions: any session of the current project (R14's project
  resolution; other projects, archived sessions and an unresolvable project
  never count), in any tab, with or without a parent, that is running or
  inside its R4 grace window. A session with no agent id, or whose agent is
  not in the host's agent list, gets no row. A successfully finished
  session shows nothing.
- Rows: the team roles (R2, A.8) always, as today. In addition, any other
  agent that has an in-scope session gets a temporary row for as long as it
  has one — main agents such as `build` and `plan`, and in charter mode
  the built-in agents, whether the session is a child or a top-level one.
  Agents marked `hidden` (background helpers) never get a row.
- Temporary rows: ordered, numbered and folded like working roles (R7);
  coloured by the agent's colour, else the theme's success green; a
  built-in keeps its `[built-in]` tag (A.9); a main agent's row has no
  model text, so its instance rows show their model (A.10, unknown role
  baseline). The row disappears when its last session ends, as the R2
  built-in exception already does.
- Instance rows: unchanged shape (R3, R5, R6) — title, model when it
  differs from the role's, speed bar. A role with several sessions lists all
  of them, parent and child alike, oldest first.
- Counting: `N` and `M` in `Project Team Members N/M` count team roles
  only; temporary rows never count in either. The compact `sub N` counts
  every in-scope running session, main-agent sessions included. The
  `/subagents` picker (R9) lists the same running sessions, main-agent
  sessions included.
- Unchanged: layout arithmetic (R5), the 10-line body and overflow (R7),
  placement, member selection (A.8), model resolution (R8), failure
  handling (R11).
- Known limit: jobs started with `opencode run --standalone` use a private
  server a TUI never sees; every other launch shares the background service
  and is visible (checked on OpenCode 2.6.4).


## R16 — Click a session row to open it (human decision A.18)

Clicking a session in the team panel opens it in the window that was
clicked, the same as choosing it with OpenCode's `/session` command or with
Enter in the `/subagents` picker (R9).

- Clickable: instance rows (R3), the session lines under an agent, for
  every in-scope session of R15 — child or top-level, team role, built-in
  or main agent, in any tab of the current project.
- Grace-window rows (R4) are clickable too: a failed or interrupted session
  opens while its row is still shown, so the failure can be read.
- Not clickable: role rows (agent rows, team or temporary). Clicking one
  does nothing.
- Target window: the session opens in the window the click happened in. A
  session running in another tab or window opens here as well; nothing
  happens in that other tab.
- Already viewed: clicking the row of the session already open does
  nothing, with no toast.
- Overflow line: clicking `+N more · /subagents` (R7) opens the
  `/subagents` picker.
- Compact mode: clicking `sub N` (R1) opens the `/subagents` picker.
- Affordance (amended by human decision A.19): a clickable line (instance
  row, overflow line, `sub N`) shows, while the mouse hovers over it, a
  white background with dark red text, and its text characters are
  underlined (not the empty padding cells after the text). The hovered line
  is drawn in these fixed colours whatever colour the row normally has
  (success, agent colour, warning), speed boxes included, so the line reads
  as one colour. The colours are fixed values, not theme tokens, so the
  highlight is visible in any theme. No new glyph or text is added, and row
  widths and layout arithmetic (R5) are unchanged. Reason: the earlier
  theme-token hover background was invisible in dark themes such as
  tokyonight.
  Underline (human decision, 2026-12-20): the visible underline is not
  required. In the human's terminal (Windows Terminal) the hovered line
  shows white and dark red with no underline, and the human accepted that
  look as final. The code keeps requesting underlined text characters as
  A.19 designs it; a terminal that draws underlines shows them, one that
  does not shows none, and both meet R16.
- Failure-free: R11 applies. If opening fails (for example the session was
  deleted between render and click), the error surfaces as a host toast and
  the panel stays drawn.
- Out of scope: keyboard focus or keyboard navigation inside the sidebar
  panel, and opening a session in a new tab or window.
