import assert from "node:assert/strict"
import test from "node:test"
import {
  BAR_CELLS,
  BAR_GLYPH_EMPTY,
  BAR_GLYPH_FILLED,
  BODY_MAX_LINES,
  BUILTIN_AGENT_IDS,
  BUILTIN_TAG_TEXT,
  CELL_PX,
  DEFAULT_WIDTH,
  ELLIPSIS_CELLS,
  FILL_BANDS,
  FILL_MAX_BOXES,
  FILL_MIN_BOXES,
  GRACE_MS,
  GRACE_TICK_MS,
  HOVER_BACKGROUND_HEX,
  HOVER_TEXT_HEX,
  INSTANCE_BAR_GAP_CELLS,
  INSTANCE_FIXED_CELLS,
  INSTANCE_INDENT_CELLS,
  INSTANCE_MODEL_CELLS,
  INSTANCE_MODEL_MIN_CELLS,
  INSTANCE_REST_FIXED_CELLS,
  INSTANCE_TITLE_CELLS,
  INSTANCE_TITLE_GAP_CELLS,
  INSTANCE_TITLE_MIN_CELLS,
  INSTANCE_TITLE_SHARE_DEN,
  INSTANCE_TITLE_SHARE_NUM,
  PICKER_AGENT_CELLS,
  PICKER_MODEL_CELLS,
  PROVIDER_MAX_SHARE,
  ROLE_FIXED_CELLS,
  ROLE_MODEL_MAX_CELLS,
  ROLE_MODEL_MIN_CELLS,
  ROLE_NAME_CELLS,
  ROLE_NAME_GAP_CELLS,
  ROLE_NAME_MIN_CELLS,
  ROLE_NAME_SHARE_DEN,
  ROLE_NAME_SHARE_NUM,
  ROLE_NUMBER_CELLS,
  ROLE_NUMBER_DIGITS,
  ROLE_REST_FIXED_CELLS,
  UNKNOWN_AGENT,
  UNKNOWN_MODEL,
  activeProjectID,
  barFill,
  barTone,
  cellWidth,
  cleanTitle,
  clip,
  collect,
  debugDumpPath,
  detectedCells,
  elapsed,
  fitModel,
  filterRows,
  hoverRow,
  hoverRuns,
  instanceSplit,
  labeler,
  isVisibleRole,
  memberSet,
  panel,
  matches,
  pickerTitle,
  resolveCellPx,
  resolveModel,
  roleSplit,
  rowWidth,
  runtimeCellPx,
  selectCells,
  speedTps,
  type AgentInfo,
  type HoverRun,
  type MemberSet,
  type PanelRow,
  type RunningSubagent,
  type RuntimeMetrics,
  type SessionInfo,
  type SessionSource,
  type Sources,
  type WidthProbe,
} from "./collect.ts"

/** One message fixture, shaped like the host's assistant messages (R6, §2). */
type TestMessage = {
  type?: string
  tokens?: { output?: number }
  time?: { created?: number; streamed?: number; completed?: number }
}

/** One counted assistant message: `ms = completed - streamed`. */
function assistant(
  output: number,
  streamed: number,
  completed: number,
  extra: Partial<TestMessage> = {},
): TestMessage {
  return {
    type: "assistant",
    tokens: { output },
    time: { created: streamed, streamed, completed },
    ...extra,
  }
}

/**
 * A session fixture. `projectID` is part of the host contract (R14), so
 * `fakeSessions` fills it for fixtures that do not scope a project.
 */
type TestSession = Omit<SessionInfo, "projectID"> & { projectID?: string }

/** Default project of the fixtures; A.16 scenarios override it explicitly. */
const FIXTURE_PROJECT_ID = "p1"

function fakeSessions(
  sessions: TestSession[],
  running: string[] = [],
  messages: Record<string, ReadonlyArray<TestMessage>> = {},
): SessionSource {
  const list: SessionInfo[] = sessions.map((session) => ({
    ...session,
    projectID: session.projectID ?? FIXTURE_PROJECT_ID,
  }))
  const byID = new Map(list.map((session) => [session.id, session]))
  return {
    list: () => list,
    get: (id) => byID.get(id),
    status: (id) => (running.includes(id) ? "running" : "idle"),
    message: { list: (id) => messages[id] ?? [] },
  }
}

const models = [
  { id: "deepseek-flash", modelID: "deepseek-flash", providerID: "deepseek", name: "DeepSeek Flash" },
]
const providers = [{ id: "deepseek", name: "DeepSeek" }]

/** An agent that survives the R2 filter. */
function agent(id: string, name: string, extra: Partial<AgentInfo> = {}): AgentInfo {
  return { id, name, mode: "subagent", ...extra }
}

/** A child session of `root`, drawn with a created time. */
function child(
  id: string,
  agentID: string,
  created: number,
  extra: Partial<SessionInfo> = {},
): SessionInfo {
  return {
    id,
    parentID: "root",
    agent: agentID,
    title: id,
    projectID: FIXTURE_PROJECT_ID,
    time: { created },
    ...extra,
  }
}

/** Sources whose project resolves through the `root` session (R14). */
function rootSources(
  sessions: SessionInfo[],
  agents: AgentInfo[],
  running: string[] = [],
  messages: Record<string, ReadonlyArray<TestMessage>> = {},
  members: MemberSet = memberSet(agents),
): Sources {
  return {
    sessions: fakeSessions([{ id: "root" }, ...sessions], running, messages),
    agents,
    models,
    providers,
    members,
    viewedSessionID: "root",
  }
}

test("labeler formats provider/model and appends the variant", () => {
  const label = labeler(models, providers)
  assert.equal(label({ id: "deepseek-flash", providerID: "deepseek" }), "DeepSeek/DeepSeek Flash")
  assert.equal(
    label({ id: "deepseek-flash", providerID: "deepseek", variant: "high" }),
    "DeepSeek/DeepSeek Flash (high)",
  )
})

test("labeler falls back to raw ids", () => {
  const label = labeler([], [])
  assert.equal(label({ id: "mystery", providerID: "unknown-provider" }), "unknown-provider/mystery")
})

test("short labeler keeps the provider's last word and drops the variant", () => {
  const label = labeler(
    [{ id: "kimi", modelID: "kimi", providerID: "go", name: "Kimi K3.1 Pro" }],
    [{ id: "go", name: "OpenCode Go" }],
    true,
  )
  assert.equal(label({ id: "kimi", providerID: "go", variant: "high" }), "Go/Kimi K3.1 Pro")
})

test("speedTps uses only assistant messages with a measured stream window", () => {
  assert.equal(speedTps([assistant(200, 1000, 2000)]), 200)
  // Skipped whole: no tokens, no timing, a backwards window, or a wrong type.
  assert.equal(speedTps([{ type: "assistant", time: { created: 0, streamed: 0, completed: 1_000 } }]), undefined)
  assert.equal(speedTps([{ type: "assistant", tokens: { output: 200 } }]), undefined)
  assert.equal(speedTps([assistant(200, 1000, 500)]), undefined)
  assert.equal(speedTps([{ ...assistant(200, 0, 1_000), type: "user" }]), undefined)
  // streamed must be at or after created.
  assert.equal(
    speedTps([
      { type: "assistant", tokens: { output: 200 }, time: { created: 1_000, streamed: 500, completed: 2_000 } },
    ]),
    undefined,
  )
  // A counted zero-output message is a known 0, not unknown.
  assert.equal(speedTps([assistant(0, 0, 1_000)]), 0)
  // An invalid message contributes neither tokens nor time.
  assert.equal(speedTps([assistant(100, 0, 1_000), assistant(900, 1_000, 500)]), 100)
})

test("resolveModel prefers the session model", () => {
  const sources: Sources = {
    sessions: fakeSessions([{ id: "s1", model: { id: "deepseek-flash", providerID: "deepseek" } }]),
    models,
    providers,
  }
  assert.equal(
    resolveModel(sources.sessions.list()[0], sources),
    "DeepSeek/DeepSeek Flash",
  )
})

test("resolveModel falls back to the agent model", () => {
  const sources: Sources = {
    sessions: fakeSessions([{ id: "s1", agent: "explore" }]),
    agents: [{ id: "explore", model: { id: "deepseek-flash", providerID: "deepseek", variant: "high" } }],
    models,
    providers,
  }
  assert.equal(
    resolveModel(sources.sessions.list()[0], sources),
    "DeepSeek/DeepSeek Flash (high)",
  )
})

test("resolveModel walks to the nearest ancestor with a model", () => {
  const sources: Sources = {
    sessions: fakeSessions([
      { id: "root", model: { id: "deepseek-flash", providerID: "deepseek" } },
      { id: "mid", parentID: "root" },
      { id: "leaf", parentID: "mid" },
    ]),
    models,
    providers,
  }
  const leaf = sources.sessions.get("leaf")!
  assert.equal(resolveModel(leaf, sources), "DeepSeek/DeepSeek Flash")
})

test("resolveModel survives a parent cycle", () => {
  const sessions: SessionInfo[] = [
    { id: "a", parentID: "b", projectID: FIXTURE_PROJECT_ID },
    { id: "b", parentID: "a", projectID: FIXTURE_PROJECT_ID },
  ]
  const sources: Sources = { sessions: fakeSessions(sessions) }
  assert.equal(resolveModel(sessions[0], sources), "unknown model")
})

test("collect lists running sessions of the active project across tabs (R9, R14)", () => {
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root" },
        { id: "child", parentID: "root", agent: "explore", title: "Inspect\nrepo" },
        { id: "idle-child", parentID: "root", agent: "explore" },
        { id: "other-child", parentID: "other", agent: "general" },
      ],
      ["child", "other-child"],
    ),
    models,
    providers,
    viewedSessionID: "root",
  }

  // The tab is not a scope input: a child of another root of the same project
  // is listed exactly like one of the viewed tab.
  const rows = collect(sources)
  assert.deepEqual(
    rows.map((row) => row.sessionID),
    ["child", "other-child"],
  )
  assert.equal(rows[0].title, "Inspect repo")

  // An unresolved project id lists nothing, never every session.
  assert.deepEqual(collect({ ...sources, viewedSessionID: undefined }), [])
})

test("fitModel gives the provider half at most and the model the rest", () => {
  assert.equal(fitModel("Go/Kimi K3.1 Pro", 16), "Go/Kimi K3.1 Pro")
  assert.equal(fitModel("Go/MiniMax M3.1 Flash", 16), "Go/MiniMax M3.1…")
  assert.equal(fitModel("SomeVeryBigName/Model", 16), "SomeVe…/Model")
  assert.equal(fitModel("SomeVeryBigName/SomeVeryLongModelNameRight", 16), "SomeVe…/SomeVer…")
  assert.equal(fitModel("NoSlashModelNameLongerThanBudget", 16), "NoSlashModelNam…")
})

test("instance rows show an 8-cell title and a 12-cell model", () => {
  const NOW = 1_000_000
  // The role has no baseline model, so the instance label is shown (A.10).
  const agents = [{ id: "aa", name: "Alpha", mode: "subagent" }]
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root" },
        {
          id: "long-title",
          parentID: "root",
          agent: "aa",
          title: "Inspect modules thoroughly",
          model: { id: "deepseek-flash", providerID: "deepseek" },
          time: { created: NOW },
        },
      ],
      ["long-title"],
    ),
    agents,
    models,
    providers,
    members: memberSet(agents),
    viewedSessionID: "root",
  }

  const view = panel(sources, 35, 10, NOW)
  const instance = view.rows.find((row) => row.head.startsWith(" └"))!
  assert.equal(instance.head, " └ Inspect… Deep…/DeepS…      ")
  assert.equal(cellWidth(instance.head) + 5, 35)
})

test("elapsed buckets seconds, minutes, and hours", () => {
  assert.equal(elapsed(undefined), "")
  assert.equal(elapsed(1_000, 43_000), "42s")
  assert.equal(elapsed(0, 43_000), "")
  assert.equal(elapsed(1_000, 181_000), "3m")
  assert.equal(elapsed(1_000, 3_721_000), "1h 2m")
})

test("cleanTitle collapses whitespace", () => {
  assert.equal(cleanTitle("  a\n\nb\t c "), "a b c")
})

test("panel lists roles, nests working instances, and hides expired failures", () => {
  const agents = [
    { id: "zz", name: "Zeta", mode: "subagent" },
    { id: "aa", name: "Alpha", mode: "subagent", color: "#00ff00", model: { id: "deepseek-flash", providerID: "deepseek" } },
    { id: "hidden", name: "Hidden", mode: "subagent", hidden: true },
    { id: "primary", name: "Lead", mode: "primary" },
  ]
  const NOW = 1_000_000
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root", parentID: undefined },
        {
          id: "work",
          parentID: "root",
          agent: "aa",
          title: "Doing work",
          model: { id: "deepseek-flash", providerID: "deepseek" },
          time: { created: NOW - 12_000, updated: NOW - 1_000 },
        },
        {
          id: "failed-a",
          parentID: "root",
          agent: "zz",
          title: "Broke",
          outcome: "failed",
          time: { created: NOW - 20_000, updated: NOW - 15_000 },
        },
        {
          id: "failed-old",
          parentID: "root",
          agent: "zz",
          title: "Old failure",
          outcome: "failed",
          time: { created: NOW - 120_000, updated: NOW - 60_000 },
        },
      ],
      ["work"],
    ),
    agents,
    models,
    providers,
    members: memberSet(agents),
    viewedSessionID: "root",
  }

  const view = panel(sources, 35, 10, NOW)
  assert.equal(view.working, 1)
  assert.equal(view.total, 2)
  assert.deepEqual(
    view.rows.map((row) => [row.state, row.agentColor]),
    [
      ["grace", undefined],
      ["grace", undefined],
      ["active", "#00ff00"],
      ["active", "#00ff00"],
    ],
  )
  // Grace-bearing roles order with active roles by their oldest instance (F2).
  assert.match(view.rows[0].head, /^ 1\.Zeta /)
  assert.match(view.rows[1].head, /^ └ Broke/)
  assert.match(view.rows[2].head, /^ 2\.Alpha /)
  assert.match(view.rows[3].head, /^ └ Doing w/)
  // A.14: the role row carries no bar; only its instance has one.
  assert.equal(view.rows[2].filled, undefined)
  assert.equal(view.rows[3].filled, 0)
  for (const [index, row] of view.rows.entries()) {
    const isRole = index % 2 === 0
    assert.equal(cellWidth(row.head), isRole ? 35 : 30)
    assert.equal(cellWidth(row.head) + (isRole ? 0 : 5), 35)
  }
})

test("panel caps the body and folds nothing under an incomplete role", () => {
  const agents = Array.from({ length: 12 }, (_, index) => ({
    id: `agent${index}`,
    name: `Agent${index}`,
    mode: "subagent" as const,
  }))
  const sources: Sources = { sessions: fakeSessions([]), agents, members: memberSet(agents) }
  const view = panel(sources, 35, 10, 0)
  assert.equal(view.rows.length, 10)
  assert.equal(view.more, 2)
  assert.equal(view.rows[0].head, " 1.Agent0" + " ".repeat(26))
})

test("panel falls back to the agent or session model for the role row", () => {
  const agents = [{ id: "alpha", name: "Alpha", mode: "subagent", model: { id: "deepseek-flash", providerID: "deepseek" } }]
  const sources: Sources = { sessions: fakeSessions([]), agents, models, providers, members: memberSet(agents) }
  const view = panel(sources, 35, 10, 0)
  assert.match(view.rows[0].head, /DeepSe/)
})

test("filterRows matches agent, model, and title case-insensitively", () => {
  const rows = [
    { sessionID: "ses_1", agent: "explore", model: "DeepSeek/Flash", title: "Inspect repo" },
    { sessionID: "ses_2", agent: "general", model: "OpenAI/GPT", title: "Write tests" },
  ]
  assert.equal(filterRows(rows, "EXPLORE").length, 1)
  assert.equal(filterRows(rows, "gpt")[0].sessionID, "ses_2")
  assert.equal(filterRows(rows, "tests")[0].sessionID, "ses_2")
  assert.equal(filterRows(rows, "   ").length, 2)
})

test("filterRows matches the elapsed text", () => {
  const rows: RunningSubagent[] = [
    { sessionID: "ses_1", agent: "explore", model: "DeepSeek/Flash", title: "a", since: 1_000 },
  ]
  assert.equal(filterRows(rows, "42s", 43_000).length, 1)
  assert.equal(filterRows(rows, "43s", 43_000).length, 0)
})

test("matches spans every field and ignores case and padding", () => {
  assert.equal(matches("EXPLORE", "explore · DeepSeek/Flash", "Inspect repo"), true)
  assert.equal(matches(" ses_2 ", "general · OpenAI/GPT", "Write tests", "ses_2"), true)
  assert.equal(matches("missing", "general · OpenAI/GPT"), false)
  assert.equal(matches(undefined, "anything"), true)
  assert.equal(matches("", "anything"), true)
})

/* ------------------------------------------------------------------ */
/* §6 contract numbers, C1-C29, each with a fits and a does-not-fit side. */
/* ------------------------------------------------------------------ */

function runningRole(id: string, name: string, count: number, start: number) {
  const sessions = Array.from({ length: count }, (_, index) =>
    child(`${id}-${index}`, id, start + index),
  )
  return { agent: agent(id, name), sessions, running: sessions.map((session) => session.id) }
}

function roleWithModel(providerName: string, modelName: string): Sources {
  const agents = [agent("a", "A", { model: { id: "m", providerID: "p" } })]
  return {
    sessions: fakeSessions([{ id: "root" }]),
    agents,
    models: [{ id: "m", modelID: "m", providerID: "p", name: modelName }],
    providers: [{ id: "p", name: providerName }],
    members: memberSet(agents),
    viewedSessionID: "root",
  }
}

test("C1 BODY_MAX_LINES = 10 caps the body and counts folded lines", () => {
  assert.equal(BODY_MAX_LINES, 10)
  const names = (count: number) => Array.from({ length: count }, (_, index) => `A${index}`)

  const fits = panel(rootSources([], names(10).map((name, index) => agent(`a${index}`, name))), 35, BODY_MAX_LINES, 0)
  assert.equal(fits.rows.length, 10)
  assert.equal(fits.more, 0)

  const overflow = panel(rootSources([], names(11).map((name, index) => agent(`a${index}`, name))), 35, BODY_MAX_LINES, 0)
  assert.equal(overflow.rows.length, 10)
  assert.equal(overflow.more, 1)
})

test("C2 DEFAULT_WIDTH = 35 when the width option is absent", () => {
  assert.equal(DEFAULT_WIDTH, 35)
  const role = runningRole("aa", "Alpha", 1, 100)
  const sources = rootSources(role.sessions, [role.agent], role.running)

  const unset = panel(sources)
  // A.14: role head is W cells with no boxes; instance head is W - 5.
  assert.equal(cellWidth(unset.rows[0].head), 35)
  assert.equal(cellWidth(unset.rows[1].head), 30)

  const narrow = panel(sources, 30)
  assert.equal(cellWidth(narrow.rows[0].head), 30)
  assert.equal(cellWidth(narrow.rows[1].head), 25)
})

test("C3 ROLE_NUMBER_DIGITS = 2", () => {
  assert.equal(ROLE_NUMBER_DIGITS, 2)
  const agents = Array.from({ length: 10 }, (_, index) => agent(`a${index}`, `A${index}`))
  const view = panel(rootSources([], agents), 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[8].head.slice(0, 3), " 9.")
  // The tenth role is the highest emitted number: the body cap stops at 10.
  assert.equal(view.rows[9].head.slice(0, 3), "10.")
  assert.equal(view.rows.length, 10)
})

test("C4 ROLE_NUMBER_CELLS = 3", () => {
  assert.equal(ROLE_NUMBER_CELLS, 3)
  const agents = Array.from({ length: 10 }, (_, index) => agent(`a${index}`, `A${index}`))
  const view = panel(rootSources([], agents), 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[0].head.slice(0, 3), " 1.")
  assert.equal(view.rows[9].head.slice(0, 3), "10.")
  assert.equal(cellWidth(view.rows[9].head.slice(0, 3)), ROLE_NUMBER_CELLS)
})

test("C5 ROLE_NAME_CELLS = 9 clips names with an ellipsis", () => {
  assert.equal(ROLE_NAME_CELLS, 9)
  const nameAt = (value: string) =>
    panel(rootSources([], [agent("a", value)]), 35, BODY_MAX_LINES, 0).rows[0].head.slice(3, 12)

  assert.equal(nameAt("explore"), "explore  ")
  assert.equal(nameAt("123456789"), "123456789")
  assert.equal(nameAt("1234567890"), "12345678…")
  // Hostile width: a 10-cell wide name must still fit the 9-cell field.
  assert.equal(clip("调研团队组", ROLE_NAME_CELLS), "调研团队…")
  const wideHead = panel(rootSources([], [agent("a", "调研团队组")]), 35, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(wideHead.startsWith(" 1.调研团队…"), true)
  assert.equal(cellWidth("调研团队…"), 9)

  // Dynamic twin at W 35: the budget is the full N = 12 (C48, F31).
  const dynamicName = (value: string) =>
    panel(rootSources([], [agent("a", value)]), 35, BODY_MAX_LINES, 0, GRACE_MS, true).rows[0]
      .head
  assert.equal(dynamicName("1234567890").slice(3, 15), "1234567890  ")
  assert.equal(dynamicName("design-review").slice(3, 15), "design-revi…")
})

test("C6 ROLE_NAME_GAP_CELLS = 1 keeps the gap column clear", () => {
  assert.equal(ROLE_NAME_GAP_CELLS, 1)
  // A non-builtin id: built-in role rows show the tag instead (A.9).
  const agents = [agent("coder", "explore", { model: { id: "kimi", providerID: "go" } })]
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }]),
    agents,
    models: [{ id: "kimi", modelID: "kimi", providerID: "go", name: "Kimi K3.1 Pro" }],
    providers: [{ id: "go", name: "OpenCode Go" }],
    members: memberSet(agents),
  }
  const head = panel(sources, 35, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(head, " 1.explore   Go/Kimi K3.1 Pro      ")
  assert.equal(cellWidth(head), 35)
  // Column 13 is the gap: a gap-less row would start the model there.
  assert.equal(head[12], " ")
  assert.notEqual(head, " 1.explore  Go/Kimi K3.1 Pro       ")
  assert.equal(cellWidth(" 1.explore  Go/Kimi K3.1 Pro       "), 35)
})

test("C7 ROLE_MODEL_MAX_CELLS = 20 caps the role label text", () => {
  assert.equal(ROLE_MODEL_MAX_CELLS, 20)
  // Width 40: the role column is 21 cells but the label text stops at 20.
  const twenty = panel(roleWithModel("P", "123456789012345678"), 40, BODY_MAX_LINES, 0)
  assert.equal(twenty.rows[0].head.slice(13, 33), "P/123456789012345678")
  assert.equal(cellWidth(twenty.rows[0].head), 40)

  const twentyOne = panel(roleWithModel("P", "1234567890123456789"), 40, BODY_MAX_LINES, 0)
  assert.equal(twentyOne.rows[0].head.slice(13, 33), "P/12345678901234567…")
  assert.equal(cellWidth(twentyOne.rows[0].head), 40)
})

test("C8 ROLE_FIXED_CELLS = 13 leaves the model column and raises narrow widths", () => {
  assert.equal(ROLE_FIXED_CELLS, 13)
  const at19 = panel(rootSources([], [agent("a", "A")]), 19, BODY_MAX_LINES, 0)
  assert.equal(cellWidth(at19.rows[0].head), 19)
  // Model field W - 13 = 6 cells (A.14: no separator, no boxes).
  assert.equal(cellWidth(at19.rows[0].head.slice(13)), 6)

  const at18 = panel(rootSources([], [agent("a", "A")]), 18, BODY_MAX_LINES, 0)
  assert.equal(cellWidth(at18.rows[0].head), 19)
})

test("C9 BAR_CELLS = 5 boxes", () => {
  assert.equal(BAR_CELLS, 5)
  assert.equal(barFill(1000), BAR_CELLS)
  assert.equal(barFill(undefined), 0)
  assert.equal(BAR_CELLS - barFill(undefined), 5)
})

test("C10 INSTANCE_INDENT_CELLS = 3 with the tree glyphs", () => {
  assert.equal(INSTANCE_INDENT_CELLS, 3)
  const agents = [agent("a", "A")]
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root" },
        {
          id: "i1",
          parentID: "root",
          agent: "a",
          title: "Inspect modules",
          model: { id: "grok47", providerID: "go" },
          time: { created: 100 },
        },
        {
          id: "i2",
          parentID: "root",
          agent: "a",
          title: "Inspect modules",
          model: { id: "grok47", providerID: "go" },
          time: { created: 200 },
        },
      ],
      ["i1", "i2"],
    ),
    agents,
    models: [{ id: "grok47", modelID: "grok47", providerID: "go", name: "Grok 4.7" }],
    providers: [{ id: "go", name: "OpenCode Go" }],
    members: memberSet(agents),
    viewedSessionID: "root",
  }
  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  const first = view.rows[1].head
  const last = view.rows[2].head
  assert.equal(first, " ├ Inspect… Go/Grok 4.7       ")
  assert.equal(cellWidth(first), 30)
  assert.equal(first.slice(0, 3), " ├ ")
  assert.equal(first[3], "I")
  assert.equal(last, " └ Inspect… Go/Grok 4.7       ")
  // Both failure directions: └ on a non-last row, ├ on the last row.
  assert.notEqual(first.slice(0, 3), " └ ")
  assert.notEqual(last.slice(0, 3), " ├ ")
  // A two-cell indent would shift the title into the glyph column.
  assert.notEqual(first.slice(0, 3), " ├I")
})

test("C11 INSTANCE_TITLE_CELLS = 8 clips title text", () => {
  assert.equal(INSTANCE_TITLE_CELLS, 8)
  assert.equal(clip("Inspect modules", 8), "Inspect…")
  assert.equal(clip("abcdefgh", 8), "abcdefgh")
  assert.equal(clip("abcdefghi", 8), "abcdefg…")
  // Hostile width: a 10-cell wide title clips to 7 cells.
  assert.equal(clip("调研团队组", 8), "调研团…")

  const role = runningRole("aa", "Alpha", 1, 100)
  const session = {
    ...role.sessions[0],
    title: "abcdefghi",
    // A.10 shows the label because the role has no model, so C11's 8-cell
    // shown-row cap applies (A.13 scopes it to shown-model rows).
    model: { id: "deepseek-flash", providerID: "deepseek" },
  }
  const view = panel(rootSources([session], [role.agent], role.running), 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[1].head.slice(3, 11), "abcdefg…")
})

test("C12 INSTANCE_TITLE_GAP_CELLS = 1 after the title field", () => {
  assert.equal(INSTANCE_TITLE_GAP_CELLS, 1)
  const role = runningRole("aa", "Alpha", 1, 100)
  const session = {
    ...role.sessions[0],
    title: "abcdefghi",
    // Shown-model row: the gap column follows the 8-cell title field (C12).
    model: { id: "deepseek-flash", providerID: "deepseek" },
  }
  const view = panel(rootSources([session], [role.agent], role.running), 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[1].head[11], " ")
  assert.equal(view.rows[1].head.slice(3, 11), "abcdefg…")
})

test("C13 INSTANCE_MODEL_CELLS = 12 uses the split rule", () => {
  assert.equal(INSTANCE_MODEL_CELLS, 12)
  assert.equal(fitModel("OpenCode/Kimi K3.1 Pro", 12), "Open…/Kimi …")
  assert.equal(clip("OpenCode/Kimi K3.1 Pro", 12), "OpenCode/Ki…")
  assert.notEqual(fitModel("OpenCode/Kimi K3.1 Pro", 12), clip("OpenCode/Kimi K3.1 Pro", 12))

  const agents = [agent("a", "A")]
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root" },
        {
          id: "kimi",
          parentID: "root",
          agent: "a",
          title: "x",
          model: { id: "kimi-k31", providerID: "opencode" },
          time: { created: 100 },
        },
      ],
      ["kimi"],
    ),
    agents,
    models: [{ id: "kimi-k31", modelID: "kimi-k31", providerID: "opencode", name: "Kimi K3.1 Pro" }],
    providers: [{ id: "opencode", name: "OpenCode" }],
    members: memberSet(agents),
    viewedSessionID: "root",
  }
  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[1].head.slice(12, 30), "Open…/Kimi …      ")
  assert.equal(cellWidth(view.rows[1].head.slice(12, 30)), 18)
})

test("C14 INSTANCE_FIXED_CELLS = 18 leaves the model column", () => {
  assert.equal(INSTANCE_FIXED_CELLS, 18)
  const role = runningRole("aa", "Alpha", 1, 100)
  const wide = panel(rootSources(role.sessions, [role.agent], role.running), 35, BODY_MAX_LINES, 0)
  assert.equal(cellWidth(wide.rows[1].head.slice(12, 30)), 18)

  const narrow = panel(rootSources(role.sessions, [role.agent], role.running), 18, BODY_MAX_LINES, 0)
  assert.equal(cellWidth(narrow.rows[1].head), 14)
  assert.equal(cellWidth(narrow.rows[1].head.slice(12, 14)), 2)
})

test("C15 one separator cell sits between the instance model column and the boxes", () => {
  assert.equal(INSTANCE_BAR_GAP_CELLS, 1)

  const roleHead = (id: string, name: string) => {
    // A non-builtin id keeps the member model rule under test (A.9).
    const agents = [agent("coder", "explore", { model: { id, providerID: "go" } })]
    return panel(
      {
        sessions: fakeSessions([{ id: "root" }]),
        agents,
        models: [{ id, modelID: id, providerID: "go", name }],
        providers: [{ id: "go", name: "OpenCode Go" }],
        members: memberSet(agents),
      },
      35,
      BODY_MAX_LINES,
      0,
    ).rows[0].head
  }

  // A.14: a role row has no separator and no boxes; its head is W cells.
  assert.equal(roleHead("grok47", "Grok 4.7"), " 1.explore   Go/Grok 4.7           ")
  assert.equal(cellWidth(roleHead("grok47", "Grok 4.7")), 35)
  // The 16-cell label fills the 22-cell field and pads 6, with no separator.
  assert.equal(roleHead("kimi", "Kimi K3.1 Pro"), " 1.explore   Go/Kimi K3.1 Pro      ")
  assert.equal(cellWidth(roleHead("kimi", "Kimi K3.1 Pro")), 35)
  // The widened field takes the 17-cell label whole with 5 pad cells.
  assert.equal(roleHead("grok47f", "Grok 4.7 Flash"), " 1.explore   Go/Grok 4.7 Flash     ")
  assert.equal(cellWidth(roleHead("grok47f", "Grok 4.7 Flash")), 35)
  // The pre-A.14 30-cell role head (separator, no box) must fail the width pin.
  assert.notEqual(roleHead("kimi", "Kimi K3.1 Pro"), " 1.explore   Go/Kimi K3.1 Pro ")
  assert.equal(cellWidth(" 1.explore   Go/Kimi K3.1 Pro "), 30)

  const instanceHead = (id: string, name: string) => {
    const agents = [agent("a", "A")]
    return panel(
      {
        sessions: fakeSessions(
          [
            { id: "root" },
            {
              id: "g",
              parentID: "root",
              agent: "a",
              title: "Inspect modules",
              model: { id, providerID: "go" },
              time: { created: 100 },
            },
            {
              id: "g2",
              parentID: "root",
              agent: "a",
              title: "Inspect modules",
              model: { id, providerID: "go" },
              time: { created: 200 },
            },
          ],
          ["g", "g2"],
        ),
        agents,
        models: [{ id, modelID: id, providerID: "go", name }],
        providers: [{ id: "go", name: "OpenCode Go" }],
        members: memberSet(agents),
        viewedSessionID: "root",
      },
      35,
      BODY_MAX_LINES,
      0,
    ).rows[1].head
  }

  // Fits: 12-cell text + 5 pad + 1 separator in the 17-cell column.
  assert.equal(instanceHead("grok47", "Grok 4.7"), " ├ Inspect… Go/Grok 4.7       ")
  assert.equal(cellWidth(instanceHead("grok47", "Grok 4.7")), 30)
  assert.equal(instanceHead("kimi", "Kimi K3.1"), " ├ Inspect… Go/Kimi K3.1      ")
  assert.equal(cellWidth(instanceHead("kimi", "Kimi K3.1")), 30)
  // Does not fit: a 13-cell label clips to 12, then 5 pad + separator.
  assert.equal(instanceHead("grok471", "Grok 4.7.1"), " ├ Inspect… Go/Grok 4.7…      ")
  assert.equal(cellWidth(instanceHead("grok471", "Grok 4.7.1")), 30)
  // A.3's 13-cell text keeps the label whole and must fail.
  assert.notEqual(instanceHead("grok471", "Grok 4.7.1"), " ├ Inspect… Go/Grok 4.7.1     ")
  assert.equal(cellWidth(" ├ Inspect… Go/Grok 4.7.1     "), 30)
})

test("F21 above width 35 the instance text stays 12 cells and the column pads", () => {
  const at = (id: string, modelName: string) => {
    const agents = [agent("a", "A")]
    const sources: Sources = {
      sessions: fakeSessions(
        [
          { id: "root" },
          {
            id: "g",
            parentID: "root",
            agent: "a",
            title: "x",
            model: { id, providerID: "go" },
            time: { created: 100 },
          },
        ],
        ["g"],
      ),
      agents,
      models: [{ id, modelID: id, providerID: "go", name: modelName }],
      providers: [{ id: "go", name: "OpenCode Go" }],
      members: memberSet(agents),
      viewedSessionID: "root",
    }
    return panel(sources, 39, BODY_MAX_LINES, 0).rows[1].head
  }

  // Width 39: instance column 21, but the text cap stays 12, so the other 9
  // cells are padding and the separator precedes the boxes (F21, C13/C14).
  const head = at("kimi", "Kimi K3.1")
  assert.equal(head, " └ x        Go/Kimi K3.1          ")
  assert.equal(cellWidth(head), 39 - BAR_CELLS)
  assert.equal(head.length, 39 - BAR_CELLS)
  assert.equal(head.slice(12, 24), "Go/Kimi K3.1")
  assert.equal(head.slice(24, 33), " ".repeat(9))
  assert.equal(head.slice(33, 34), " ")
  assert.equal(cellWidth(head) + BAR_CELLS, 39)

  // Does not fit the 12-cell text cap: the 21-cell column has room, but the
  // text still clips at 12. A wider-text implementation (column-sized text)
  // would keep the 13-cell label whole.
  const long = at("grok471", "Grok 4.7.1")
  assert.equal(long.slice(12, 24), "Go/Grok 4.7…")
  assert.notEqual(long.slice(12, 24), "Go/Grok 4.7.1")
  assert.equal(cellWidth(long), 39 - BAR_CELLS)
  assert.equal(long.slice(24, 33), " ".repeat(9))
  assert.equal(cellWidth(long) + BAR_CELLS, 39)
})

test("C16 FILL_MIN_BOXES = 0 clamps the lower edge", () => {
  assert.equal(FILL_MIN_BOXES, 0)
  assert.equal(barFill(0), 0)
  assert.equal(barFill(4.99), 0)
  assert.equal(barFill(-1), 0)
})

test("C17 FILL_MAX_BOXES = 5 clamps the upper edge", () => {
  assert.equal(FILL_MAX_BOXES, 5)
  assert.equal(barFill(1000), 5)
  // Exclusive top floor: 100 exactly stays in the 4-box band.
  assert.equal(barFill(100), 4)
})

test("C18 FILL_BANDS = [5, 20, 50, 70, 100] fills one box at its lowest floor", () => {
  assert.deepEqual(FILL_BANDS, [5, 20, 50, 70, 100])
  assert.equal(barFill(4.99), 0)
  assert.equal(barFill(5), 1)
  assert.equal(barFill(20), 2)
  assert.equal(barFill(50), 3)
  assert.equal(barFill(70), 4)
  assert.equal(barFill(100), 4)
  assert.equal(barFill(100.01), 5)
})

test("C19 the fill formula counts the bands reached and clamps", () => {
  // Each inclusive floor reached exactly.
  assert.equal(barFill(5), 1)
  assert.equal(barFill(20), 2)
  assert.equal(barFill(50), 3)
  assert.equal(barFill(70), 4)
  // One hair below each inclusive floor keeps the previous band.
  assert.equal(barFill(4.99), 0)
  assert.equal(barFill(19.99), 1)
  assert.equal(barFill(49.99), 2)
  assert.equal(barFill(69.99), 3)
  // Exclusive top floor: strictly greater is required for the fifth box.
  assert.equal(barFill(100), 4)
  assert.equal(barFill(100.01), 5)
  assert.equal(barFill(1000), 5)
  // In-band values for the 5-19.9, 20-49.9 and 50-69.9 bands.
  assert.equal(barFill(19.9), 1)
  assert.equal(barFill(49.9), 2)
  assert.equal(barFill(69.9), 3)
  // Live sanity points from the R6 diagnostic (D1).
  assert.equal(barFill(5.59), 1)
  assert.equal(barFill(14.04), 1)
  assert.equal(barFill(undefined), 0)
})

test("fill stays inside the bar: 0 boxes at the low extreme, BAR_CELLS at the high", () => {
  assert.equal(barFill(0), 0)
  assert.equal(barFill(1000), BAR_CELLS)
})

test("C20 tps formula sums tokens over the summed stream window", () => {
  assert.equal(speedTps([assistant(200, 1000, 2000)]), 200)
  // 200 tokens over 4000 ms; the average of the per-message rates is 66.67.
  const two = [assistant(100, 0, 1000), assistant(100, 0, 3000)]
  assert.equal(speedTps(two), 50)
  assert.notEqual(speedTps(two), 66.67)

  // Does-not-fit: no completed time, no tokens, or a zero window.
  assert.equal(
    speedTps([{ type: "assistant", tokens: { output: 200 }, time: { created: 1000, streamed: 1000 } }]),
    undefined,
  )
  assert.equal(
    speedTps([{ type: "assistant", time: { created: 1000, streamed: 1000, completed: 2000 } }]),
    undefined,
  )
  assert.equal(speedTps([assistant(200, 1000, 1000)]), undefined)
  assert.equal(barFill(speedTps([assistant(200, 2000, 2000)])), 0)
})

test("C21 barTone is single green or muted", () => {
  assert.equal(barTone(barFill(5)), "success")
  assert.equal(barTone(barFill(300)), "success")
  // Five boxes never take a warning or error tone.
  assert.equal(barTone(barFill(1000)), "success")
  assert.equal(barTone(barFill(4.99)), "muted")
  assert.equal(barTone(barFill(undefined)), "muted")
  for (const filled of [0, 1, 2, 3, 4, 5]) {
    const tone = barTone(filled)
    assert.equal(tone === "success" || tone === "muted", true)
    assert.notEqual(tone, "warning")
    assert.notEqual(tone, "error")
  }
})

test("C30/C31 bar glyphs are the pinned pair, one cell each and flush", () => {
  const bar = (filled: number) =>
    BAR_GLYPH_FILLED.repeat(filled) + BAR_GLYPH_EMPTY.repeat(BAR_CELLS - filled)

  // Exact constants, not just the composed strings.
  assert.equal(BAR_GLYPH_FILLED, "▓")
  assert.equal(BAR_GLYPH_EMPTY, "░")
  assert.equal(cellWidth(BAR_GLYPH_FILLED), 1)
  assert.equal(cellWidth(BAR_GLYPH_EMPTY), 1)

  assert.equal(bar(5), "▓▓▓▓▓")
  assert.equal(bar(0), "░░░░░")
  assert.equal(bar(4), "▓▓▓▓░")
  assert.equal(cellWidth(bar(5)), BAR_CELLS)
  assert.equal(cellWidth(bar(0)), BAR_CELLS)
  assert.equal(cellWidth(bar(4)), BAR_CELLS)

  // The fits side: a run of zero glyphs is empty, no leftover literal.
  assert.equal(BAR_GLYPH_FILLED.repeat(0), "")
  assert.equal(BAR_GLYPH_EMPTY.repeat(0), "")

  // The retired pair (U+25AE/U+25AF) must not appear anywhere in the bar.
  assert.notEqual(BAR_GLYPH_FILLED, "▮")
  assert.notEqual(BAR_GLYPH_EMPTY, "▯")
  assert.equal(bar(5).includes("▮"), false)
  assert.equal(bar(0).includes("▯"), false)
})

test("C22 GRACE_MS = 30000 is a half-open window", () => {
  assert.equal(GRACE_MS, 30_000)
  const NOW = 1_000_000
  const graceAt = (elapsed: number) => {
    const session = child("f", "aa", NOW - elapsed, {
      outcome: "failed",
      time: { created: NOW - elapsed, updated: NOW - elapsed },
    })
    return panel(rootSources([session], [agent("aa", "Alpha")]), 35, BODY_MAX_LINES, NOW)
  }

  const inside = graceAt(29_999)
  assert.equal(inside.rows[1].state, "grace")
  assert.equal(inside.rows[0].state, "grace")

  const folded = graceAt(30_000)
  assert.equal(folded.rows.some((row) => row.state === "grace"), false)
  assert.equal(folded.rows.length, 1)
  assert.equal(folded.rows[0].state, "idle")
})

test("C23 GRACE_TICK_MS = 1000 moves a grace row past the boundary", () => {
  assert.equal(GRACE_TICK_MS, 1_000)
  const session = child("f", "aa", 0, {
    outcome: "failed",
    time: { created: 0, updated: 0 },
  })
  const sources = rootSources([session], [agent("aa", "Alpha")])

  const before = panel(sources, 35, BODY_MAX_LINES, GRACE_MS - GRACE_TICK_MS)
  assert.equal(before.rows[1].state, "grace")

  const after = panel(sources, 35, BODY_MAX_LINES, GRACE_MS - GRACE_TICK_MS + GRACE_TICK_MS)
  assert.equal(after.rows.some((row) => row.state === "grace"), false)
})

test("C24 PICKER_MODEL_CELLS = 96 clips the picker model label", () => {
  assert.equal(PICKER_MODEL_CELLS, 96)
  const label = "a".repeat(96)
  assert.equal(clip(label, PICKER_MODEL_CELLS), label)
  assert.equal(clip(`${label}a`, PICKER_MODEL_CELLS), `${"a".repeat(95)}…`)
})

test("C25 ELLIPSIS_CELLS = 1 is reserved by every clip", () => {
  assert.equal(ELLIPSIS_CELLS, 1)
  assert.equal(clip("abc", 5), "abc")
  assert.equal(clip("abcdef", 4), "abc…")
  assert.equal(clip("abc", 1), "…")
  assert.equal(clip("abc", 0), "")
})

test("C26 PROVIDER_MAX_SHARE = 1/2 caps the provider side", () => {
  assert.equal(PROVIDER_MAX_SHARE, 1 / 2)
  // Budget 15: provider `Go` (2 cells) fits inside the 6-cell provider text cap.
  assert.equal(fitModel("Go/Kimi K3.1 Pro", 15), "Go/Kimi K3.1 P…")
  // Provider text 6 cells + `/` = 7 = floor(15 / 2).
  assert.equal(fitModel("SomeVeryBigName/Model", 15), "SomeV…/Model")
})

test("C27 UNKNOWN_MODEL is the last resolution fallback", () => {
  assert.equal(UNKNOWN_MODEL, "unknown model")
  const sources: Sources = { sessions: fakeSessions([{ id: "s1" }]) }
  assert.equal(resolveModel(sources.sessions.list()[0], sources), "unknown model")

  // A known snapshot baseline keeps the unknown instance label visible (A.10);
  // the live definition carries no model, so R8 falls through to `unknown model`.
  const knownRole = agent("aa", "Alpha", {
    model: { id: "deepseek-flash", providerID: "deepseek" },
  })
  const liveRole = agent("aa", "Alpha")
  const unknown = (width: number) =>
    panel(
      {
        sessions: fakeSessions([{ id: "root" }, child("u", "aa", 100)], ["u"]),
        agents: [liveRole],
        models,
        providers,
        members: memberSet([knownRole]),
        viewedSessionID: "root",
      },
      width,
      BODY_MAX_LINES,
      0,
    )
  // Width 30 leaves a 12-cell instance column: the 13-cell text clips.
  assert.equal(unknown(30).rows[1].head.slice(12, 24), "unknown mod…")
  // Width 29 leaves an 11-cell column, so the column binds.
  assert.equal(unknown(29).rows[1].head.slice(12, 23), "unknown mo…")
  // Width 39 leaves a 21-cell column, but the text cap stays 12.
  assert.equal(unknown(39).rows[1].head.slice(12, 24), "unknown mod…")
  assert.notEqual(unknown(39).rows[1].head.slice(12, 24), UNKNOWN_MODEL)
  assert.equal(clip(UNKNOWN_MODEL, 13), "unknown model")
  assert.equal(clip(UNKNOWN_MODEL, 12), "unknown mod…")
})

test("C28 PICKER_AGENT_CELLS = 24 clips the agent on its own budget", () => {
  assert.equal(PICKER_AGENT_CELLS, 24)
  assert.equal(clip("explore-deep-review-qa", PICKER_AGENT_CELLS), "explore-deep-review-qa")
  assert.equal(clip("explore-deep-review-qa12", PICKER_AGENT_CELLS), "explore-deep-review-qa12")
  assert.equal(clip("explore-deep-review-qa123", PICKER_AGENT_CELLS), "explore-deep-review-qa1…")
  assert.equal(pickerTitle("explore-deep-review-qa123", "m"), "explore-deep-review-qa1… · m")
})

test("C29 picker agent and model budgets are independent", () => {
  const model = "m".repeat(PICKER_MODEL_CELLS)

  const fits = pickerTitle("explore-deep-review-qa12", model)
  assert.equal(fits, `explore-deep-review-qa12 · ${model}`)
  assert.equal(cellWidth(fits.split(" · ")[1]), PICKER_MODEL_CELLS)

  // 25-cell agent: 24 cells + ellipsis, and the model keeps its full 96 cells (not 95).
  const clipped = pickerTitle("explore-deep-review-qa123", model)
  assert.equal(clipped, `explore-deep-review-qa1… · ${model}`)
  assert.equal(clipped.split(" · ")[1], model)
  assert.equal(cellWidth(clipped.split(" · ")[1]), PICKER_MODEL_CELLS)
})

test("R6 unknown speed keeps the instance boxes empty and the role row barless", () => {
  const NOW = 1_000_000
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root" },
        child("a-1", "aa", NOW, { model: { id: "deepseek-flash", providerID: "deepseek" } }),
      ],
      ["a-1"],
      { "a-1": [{ type: "assistant", tokens: { output: 1_000 } }] },
    ),
    agents: [agent("aa", "Alpha")],
    models,
    providers,
    members: memberSet([agent("aa", "Alpha")]),
    viewedSessionID: "root",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, NOW)
  // A.14: the role row carries neither field.
  assert.equal(view.rows[0].tps, undefined)
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[1].tps, undefined)
  assert.equal(view.rows[1].filled, 0)
  assert.equal(barTone(view.rows[1].filled), "muted")
})

test("A.14 a role row carries neither tps nor filled; only its instances do", () => {
  const NOW = 1_000_000
  const sessions = [child("a-1", "aa", NOW), child("a-2", "aa", NOW + 1)]
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }, ...sessions], ["a-1", "a-2"], {
      "a-1": [assistant(20, 0, 1000)],
      "a-2": [assistant(60, 0, 1000)],
    }),
    agents: [agent("aa", "Alpha", { model: { id: "deepseek-flash", providerID: "deepseek" } })],
    models,
    providers,
    members: memberSet([
      agent("aa", "Alpha", { model: { id: "deepseek-flash", providerID: "deepseek" } }),
    ]),
    viewedSessionID: "root",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, NOW)
  // G13 is closed: no role-level speed and no role fill, not even the busiest.
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[0].tps, undefined)
  assert.equal(view.rows[1].tps, 20)
  assert.equal(view.rows[1].filled, 2)
  assert.equal(view.rows[2].tps, 60)
  assert.equal(view.rows[2].filled, 3)
})

test("F18 a grace instance and its role show empty boxes", () => {
  const NOW = 1_000_000
  const session = child("g", "aa", NOW - 1_000, {
    outcome: "failed",
    time: { created: NOW - 1_000, updated: NOW - 1_000 },
  })
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }, session], [], {
      g: [assistant(200, 0, 1000)],
    }),
    agents: [agent("aa", "Alpha")],
    models,
    providers,
    members: memberSet([agent("aa", "Alpha")]),
    viewedSessionID: "root",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, NOW)
  assert.equal(view.rows[0].state, "grace")
  // A.14: the grace role row has no boxes at all.
  assert.equal(view.rows[0].tps, undefined)
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[1].state, "grace")
  assert.equal(view.rows[1].tps, undefined)
  assert.equal(view.rows[1].filled, 0)
})

test("F22 speed never reads now and an in-flight message never counts", () => {
  const session = child("a-1", "aa", 0)
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }, session], ["a-1"], {
      "a-1": [assistant(60, 0, 1000)],
    }),
    agents: [agent("aa", "Alpha")],
    models,
    providers,
    members: memberSet([agent("aa", "Alpha")]),
    viewedSessionID: "root",
  }

  const early = panel(sources, 35, BODY_MAX_LINES, 0)
  const late = panel(sources, 35, BODY_MAX_LINES, 9_999_999)
  assert.equal(early.rows[1].tps, 60)
  assert.equal(late.rows[1].tps, 60)
  assert.equal(early.rows[1].filled, late.rows[1].filled)

  const incomplete: Sources = {
    sessions: fakeSessions([{ id: "root" }, session], ["a-1"], {
      "a-1": [{ type: "assistant", tokens: { output: 500 }, time: { created: 0, streamed: 0 } }],
    }),
    agents: [agent("aa", "Alpha")],
    models,
    providers,
    members: memberSet([agent("aa", "Alpha")]),
    viewedSessionID: "root",
  }
  const view = panel(incomplete, 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[1].tps, undefined)
  assert.equal(view.rows[1].filled, 0)
})

/* ------------------------------------------------------------------ */
/* §4 orderings and overflow stop-rule fixtures.                       */
/* ------------------------------------------------------------------ */

test("stop rule: a non-fitting section blocks every later section", () => {
  const a = runningRole("aa", "A", 7, 100)
  const b = runningRole("bb", "B", 2, 200)
  const c = agent("cc", "C")
  const view = panel(
    rootSources([...a.sessions, ...b.sessions], [a.agent, b.agent, c], [...a.running, ...b.running]),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.rows.length, 8)
  assert.equal(view.more, 4)
  assert.equal(view.rows[0].head.startsWith(" 1.A"), true)
  assert.equal(view.rows.some((row) => /^ \d+\.(B|C) /.test(row.head)), false)
  assert.equal(view.working, 2)
  assert.equal(view.total, 3)
})

test("stop rule: a fitting body stops nothing", () => {
  const a = runningRole("aa", "A", 7, 100)
  const roles = [agent("x", "RoleX"), agent("y", "RoleY")]
  const view = panel(
    rootSources(a.sessions, [a.agent, ...roles], a.running),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.rows.length, 10)
  assert.equal(view.more, 0)
})

test("stop rule: a single oversized section folds whole", () => {
  const a = runningRole("aa", "A", 10, 100)
  const view = panel(
    rootSources(a.sessions, [a.agent, agent("b", "B")], a.running),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.rows.length, 0)
  assert.equal(view.more, 12)
})

test("stop rule: five instances leave room for four idle roles", () => {
  const a = runningRole("aa", "A", 5, 100)
  const idle = Array.from({ length: 10 }, (_, index) => agent(`i${index}`, `Idle${index}`))
  const view = panel(
    rootSources(a.sessions, [a.agent, ...idle], a.running),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.rows.length, 10)
  assert.equal(view.more, 6)
})

/* ------------------------------------------------------------------ */
/* Additional exact-value fixtures that carry no number.               */
/* ------------------------------------------------------------------ */

test("role row at width 35 fills the model column exactly", () => {
  const agents = [agent("coder", "coder", { model: { id: "kimi", providerID: "go" } })]
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }]),
    agents,
    models: [{ id: "kimi", modelID: "kimi", providerID: "go", name: "Kimi K3.1 Pro" }],
    providers: [{ id: "go", name: "OpenCode Go" }],
    members: memberSet(agents),
  }
  const head = panel(sources, 35, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(head, " 1.coder     Go/Kimi K3.1 Pro      ")
  assert.equal(cellWidth(head), 35)
})

test("instance row at width 35 pads the model column", () => {
  const agents = [agent("a", "A")]
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root" },
        {
          id: "grok",
          parentID: "root",
          agent: "a",
          title: "Inspect modules",
          model: { id: "grok47", providerID: "go" },
          time: { created: 100 },
        },
        {
          id: "later",
          parentID: "root",
          agent: "a",
          title: "second",
          model: { id: "grok47", providerID: "go" },
          time: { created: 200 },
        },
      ],
      ["grok", "later"],
    ),
    agents,
    models: [{ id: "grok47", modelID: "grok47", providerID: "go", name: "Grok 4.7" }],
    providers: [{ id: "go", name: "OpenCode Go" }],
    members: memberSet(agents),
    viewedSessionID: "root",
  }
  const head = panel(sources, 35, BODY_MAX_LINES, 0).rows[1].head
  assert.equal(head, " ├ Inspect… Go/Grok 4.7       ")
  assert.equal(cellWidth(head), 30)
})

test("speed bar follows the separator at width 35 (filled = 3)", () => {
  const NOW = 1_000_000
  const agents = [agent("explore", "explore", { model: { id: "kimi", providerID: "go" } })]
  const sources: Sources = {
    sessions: fakeSessions(
      [
        { id: "root" },
        { id: "i", parentID: "root", agent: "explore", title: "x", time: { created: NOW } },
      ],
      ["i"],
      { i: [assistant(50, 0, 1_000)] },
    ),
    agents,
    models: [{ id: "kimi", modelID: "kimi", providerID: "go", name: "Kimi K3.1 Pro" }],
    providers: [{ id: "go", name: "OpenCode Go" }],
    members: memberSet(agents),
    viewedSessionID: "root",
  }
  const role = panel(sources, 35, BODY_MAX_LINES, NOW).rows[0]
  // A.9: the built-in role row carries the tag; A.14: no bar on a role row.
  assert.equal(role.head, " 1.explore   [built-in]            ")
  assert.equal(role.filled, undefined)
  assert.equal(role.tps, undefined)
  assert.equal(cellWidth(role.head), 35)
})

test("title counts and compact count follow the view", () => {
  const running = runningRole("aa", "Alpha", 1, 100)
  const idle = [agent("b", "Beta"), agent("c", "Gamma"), agent("d", "Delta"), agent("e", "Epsilon")]
  const sources = rootSources(running.sessions, [running.agent, ...idle], running.running)
  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.equal(view.total, 5)

  const three = runningRole("aa", "Alpha", 3, 100)
  assert.equal(collect(rootSources(three.sessions, [three.agent], three.running)).length, 3)

  // Two different fields: title N = roles with a working instance, compact N =
  // running subagents in scope. Two running children -> 1 and 2.
  const pair = runningRole("aa", "Alpha", 2, 100)
  const pairSources = rootSources(pair.sessions, [pair.agent], pair.running)
  assert.equal(panel(pairSources, 35, BODY_MAX_LINES, 0).working, 1)
  assert.equal(collect(pairSources).length, 2)

  // A non-member runner syncs for the compact count but cannot enter the title.
  const members = memberSet([agent("coder", "coder")])
  const helper = child("h-1", "helper", 1_000)
  const runnerSources = rootSources(
    [helper],
    [agent("coder", "coder"), agent("helper", "helper")],
    ["h-1"],
    {},
    members,
  )
  const runnerView = panel(runnerSources, 35, BODY_MAX_LINES, 0)
  assert.equal(runnerView.working, 0)
  assert.equal(runnerView.total, 1)
  assert.equal(collect(runnerSources).length, 1)
})

test("ordering: oldest instance first between and inside roles", () => {
  const late = runningRole("late", "Late", 1, 20)
  const early = runningRole("early", "Early", 1, 10)
  const between = panel(
    rootSources([...late.sessions, ...early.sessions], [late.agent, early.agent], [...late.running, ...early.running]),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(between.rows[0].head.startsWith(" 1.Early"), true)
  assert.equal(between.rows[2].head.startsWith(" 2.Late"), true)

  const role = runningRole("aa", "Alpha", 1, 30)
  const second = child("second", "aa", 10)
  const inside = panel(
    rootSources([...role.sessions, second], [role.agent], [...role.running, "second"]),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(inside.rows[1].head.startsWith(" ├ second"), true)
  assert.equal(inside.rows[2].head.startsWith(" └ aa-0"), true)

  const idle = panel(
    rootSources([], [agent("z", "Zeta"), agent("a", "alpha")]),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(idle.rows[0].head.startsWith(" 1.alpha"), true)
  assert.equal(idle.rows[1].head.startsWith(" 2.Zeta"), true)
})

test("isVisibleRole excludes hidden and primary agents only (R2)", () => {
  assert.equal(isVisibleRole({ id: "sub", mode: "subagent" }), true)
  assert.equal(isVisibleRole({ id: "unset" }), true)
  assert.equal(isVisibleRole({ id: "all", mode: "all" }), true)
  assert.equal(isVisibleRole({ id: "hidden", hidden: true }), false)
  assert.equal(isVisibleRole({ id: "lead", mode: "primary" }), false)
  assert.equal(isVisibleRole({ id: "hidden-lead", mode: "primary", hidden: true }), false)
})

/* ------------------------------------------------------------------ */
/* A.8 member-selection scenarios S1-S12, exact values.                */
/* ------------------------------------------------------------------ */

const CHARTER_LIST = [
  agent("build", "build", { mode: "primary" }),
  agent("general", "general"),
  agent("explore", "explore"),
  agent("coder", "coder"),
  agent("designer", "designer"),
]

/** A role row with a blank model field at width 35: number, name, gap, 22 pad (A.14). */
function blankRoleHead(number: number, name: string): string {
  const column = DEFAULT_WIDTH - ROLE_FIXED_CELLS
  const padding = ROLE_NAME_CELLS - name.length
  return `${String(number).padStart(ROLE_NUMBER_DIGITS)}.${name}${" ".repeat(padding + 1 + column)}`
}

/** A built-in role row at width 35: number, name, gap, tag, 12 pad (C33, C34, A.14). */
function tagRoleHead(number: number, name: string): string {
  const column = DEFAULT_WIDTH - ROLE_FIXED_CELLS
  const tag = clip(BUILTIN_TAG_TEXT, column)
  const padding = ROLE_NAME_CELLS - name.length
  return `${String(number).padStart(ROLE_NUMBER_DIGITS)}.${name}${" ".repeat(padding + 1)}${tag}${" ".repeat(column - cellWidth(tag))}`
}

test("C32 BUILTIN_AGENT_IDS is the host builtin registry", () => {
  assert.deepEqual(BUILTIN_AGENT_IDS, [
    "build",
    "compaction",
    "explore",
    "general",
    "summary",
    "title",
  ])
  // Fits: one id outside the set selects charter mode.
  assert.equal(memberSet([agent("general", "general"), agent("coder", "coder")]).mode, "charter")
  // Does not fit: every id is builtin, so built-in mode is selected.
  assert.equal(memberSet([agent("general", "general"), agent("title", "title")]).mode, "builtin")
})

test("S1 charter snapshot keeps M and member rows stable", () => {
  const snapshot = memberSet(CHARTER_LIST)
  assert.equal(snapshot.mode, "charter")
  assert.deepEqual(
    snapshot.roles.map((role) => role.id),
    ["coder", "designer"],
  )

  const view = panel(
    rootSources([], CHARTER_LIST, [], {}, snapshot),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(view.mode, "charter")
  assert.equal(view.working, 0)
  assert.equal(view.total, 2)
  assert.equal(view.more, 0)
  assert.equal(view.rows.length, 2)
  // Idle rows are alphabetical by display name.
  assert.equal(view.rows[0].head, blankRoleHead(1, "coder"))
  assert.equal(view.rows[1].head, blankRoleHead(2, "designer"))

  // A helper definition and a running helper appear: helper is not a member,
  // but it is a non-hidden live agent, so R15 gives it a temporary row while it
  // has an instance. N stays 0 and M stays 2 (temporary rows count in neither).
  const laterAgents = [...CHARTER_LIST, agent("helper", "helper")]
  const helperRun = child("h-1", "helper", 1_000)
  const later = panel(
    rootSources([helperRun], laterAgents, ["h-1"], {}, snapshot),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(later.total, 2)
  assert.equal(later.working, 0)
  assert.equal(later.rows.length, 4)
  assert.equal(later.rows[0].head, blankRoleHead(1, "helper"))
  assert.equal(later.rows[1].head, " └ h-1" + " ".repeat(24))
  assert.equal(later.rows[2].head, blankRoleHead(2, "coder"))
  assert.equal(later.rows[3].head, blankRoleHead(3, "designer"))

  // coder disappears from the live list: the snapshot definition keeps its row.
  const deleted = CHARTER_LIST.filter((entry) => entry.id !== "coder")
  const afterDelete = panel(
    rootSources([], deleted, [], {}, snapshot),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(afterDelete.total, 2)
  assert.equal(afterDelete.rows[0].head, blankRoleHead(1, "coder"))
  assert.equal(afterDelete.rows[1].head, blankRoleHead(2, "designer"))
})

test("S2 built-in mode lists visible builtins only", () => {
  const agents = [
    agent("build", "build", { mode: "primary" }),
    agent("general", "general"),
    agent("explore", "explore"),
    agent("title", "title", { mode: "primary", hidden: true }),
    agent("summary", "summary", { mode: "primary", hidden: true }),
    agent("compaction", "compaction", { mode: "primary", hidden: true }),
  ]
  const snapshot = memberSet(agents)
  assert.equal(snapshot.mode, "builtin")
  assert.deepEqual(snapshot.roles.map((role) => role.id).sort(), ["explore", "general"])

  const view = panel(rootSources([], agents, [], {}, snapshot), 35, BODY_MAX_LINES, 0)
  assert.equal(view.mode, "builtin")
  assert.equal(view.total, 2)
  assert.equal(view.rows.length, 2)
  assert.equal(view.rows[0].head, tagRoleHead(1, "explore"))
  assert.equal(view.rows[1].head, tagRoleHead(2, "general"))
})

test("S3 charter mode suppresses builtin idle rows", () => {
  const agents = [agent("general", "general"), agent("explore", "explore"), agent("coder", "coder")]
  const snapshot = memberSet(agents)
  assert.equal(snapshot.mode, "charter")
  assert.deepEqual(snapshot.roles.map((role) => role.id), ["coder"])

  const view = panel(rootSources([], agents, [], {}, snapshot), 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  assert.equal(view.rows.length, 1)
  assert.equal(view.rows[0].head, blankRoleHead(1, "coder"))
})

test("S4 temporary builtin and member both work gives 1/1 (R15)", () => {
  const agents = [agent("general", "general"), agent("explore", "explore"), agent("coder", "coder")]
  const snapshot = memberSet(agents)
  const audit = child("a-1", "general", 1_000, { title: "Audit" })
  const check = child("c-1", "coder", 2_000, { title: "Check" })
  const view = panel(
    rootSources([audit, check], agents, ["a-1", "c-1"], {}, snapshot),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.mode, "charter")
  // A temporary row never counts: only coder is a team role with a working
  // instance (R15).
  assert.equal(view.working, 1)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "1/1")
  assert.equal(view.rows.length, 4)
  assert.equal(view.rows[0].head, tagRoleHead(1, "general"))
  assert.equal(view.rows[0].state, "active")
  // 8-cell title field pads without an ellipsis when it fits.
  // A.10: both sides are unknown, so the model cell is omitted (C35, F29).
  assert.equal(view.rows[1].head, " └ Audit" + " ".repeat(22))
  assert.equal(view.rows[1].head.slice(3, 11), "Audit   ")
  assert.equal(view.rows[2].head, blankRoleHead(2, "coder"))
  assert.equal(view.rows[3].head, " └ Check" + " ".repeat(22))
  assert.equal(view.rows[3].head.slice(3, 11), "Check   ")
})

test("R8 a temporary builtin resolves its live definition model", () => {
  const general = agent("general", "general", {
    model: { id: "deepseek-flash", providerID: "deepseek" },
  })
  const members = memberSet([general, agent("coder", "coder")])
  const audit = child("a-1", "general", 1_000, { title: "Audit" })
  const view = panel(rootSources([audit], [general, agent("coder", "coder")], ["a-1"], {}, members), 35, BODY_MAX_LINES, 0)

  assert.equal(view.total, 1)
  // A.9: the built-in role row carries the tag even when the live definition
  // resolves a model. A.10: the instance resolves the same live definition
  // model, so its label is equal to the baseline and the cell is omitted.
  assert.equal(view.rows[0].head, tagRoleHead(1, "general"))
  assert.equal(view.rows[1].head, " └ Audit" + " ".repeat(22))
})

test("S5 a succeeded temporary last instance removes both rows", () => {
  const agents = [agent("general", "general"), agent("explore", "explore"), agent("coder", "coder")]
  const snapshot = memberSet(agents)
  const succeeded = child("a-1", "general", 1_000, {
    title: "Audit",
    outcome: "succeeded",
    time: { created: 1_000, updated: 2_000 },
  })
  const view = panel(
    rootSources([succeeded], agents, [], {}, snapshot),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "0/1")
  assert.equal(view.rows.length, 1)
  assert.equal(view.rows[0].head, blankRoleHead(1, "coder"))
  assert.equal(view.rows[0].state, "idle")
})

test("S6 a failed temporary keeps both rows for exactly 30 s", () => {
  const agents = [agent("general", "general"), agent("explore", "explore"), agent("coder", "coder")]
  const snapshot = memberSet(agents)
  const ended = 100_000
  const failed = child("a-1", "general", 1_000, {
    title: "Audit",
    outcome: "failed",
    time: { created: 1_000, updated: ended },
  })

  const inside = panel(
    rootSources([failed], agents, [], {}, snapshot),
    35,
    BODY_MAX_LINES,
    ended + 29_999,
  )
  assert.equal(inside.working, 0)
  assert.equal(inside.total, 1)
  assert.equal(`${inside.working}/${inside.total}`, "0/1")
  assert.equal(inside.rows.length, 3)
  assert.equal(inside.rows[0].head, tagRoleHead(1, "general"))
  assert.equal(inside.rows[0].state, "grace")
  // A.10: role and instance are both unknown, so the model cell is omitted.
  assert.equal(inside.rows[1].head, " └ Audit" + " ".repeat(22))
  assert.equal(inside.rows[1].state, "grace")
  assert.equal(inside.rows[2].head, blankRoleHead(2, "coder"))
  assert.equal(inside.rows[2].state, "idle")

  const boundary = panel(
    rootSources([failed], agents, [], {}, snapshot),
    35,
    BODY_MAX_LINES,
    ended + 30_000,
  )
  assert.equal(boundary.working, 0)
  assert.equal(boundary.total, 1)
  assert.equal(`${boundary.working}/${boundary.total}`, "0/1")
  assert.equal(boundary.rows.length, 1)
  assert.equal(boundary.rows[0].head, blankRoleHead(1, "coder"))
})

test("S7 several temporary rows order with a member by instance start", () => {
  const agents = [agent("general", "general"), agent("explore", "explore"), agent("coder", "coder")]
  const snapshot = memberSet(agents)
  const sessions = [
    child("e-1", "explore", 1_000),
    child("g-1", "general", 2_000),
    child("c-1", "coder", 3_000),
  ]
  const view = panel(
    rootSources(sessions, agents, sessions.map((session) => session.id), {}, snapshot),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.working, 1)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "1/1")
  assert.equal(view.rows[0].head, tagRoleHead(1, "explore"))
  assert.equal(view.rows[2].head, tagRoleHead(2, "general"))
  assert.equal(view.rows[4].head, blankRoleHead(3, "coder"))
})

test("S8 a non-member custom runner gets a temporary row (R15)", () => {
  const members = memberSet([agent("general", "general"), agent("coder", "coder")])
  const live = [agent("general", "general"), agent("coder", "coder"), agent("helper", "helper")]
  const helper = child("h-1", "helper", 1_000)
  const view = panel(rootSources([helper], live, ["h-1"], {}, members), 35, BODY_MAX_LINES, 0)

  // R15 generalises A.8's builtin exception: helper is a non-hidden live agent,
  // so it gets a temporary section. N stays 0 and M stays 1.
  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  assert.equal(view.rows.length, 3)
  assert.equal(view.rows[0].head, blankRoleHead(1, "helper"))
  assert.equal(view.rows[1].head, " └ h-1" + " ".repeat(24))
  assert.equal(view.rows[2].head, blankRoleHead(2, "coder"))
})

test("S9 built-in mode gives a custom runner a temporary row (R15)", () => {
  const members = memberSet([agent("general", "general"), agent("explore", "explore")])
  const live = [agent("general", "general"), agent("explore", "explore"), agent("coder", "coder")]
  const coder = child("c-1", "coder", 1_000)
  const view = panel(rootSources([coder], live, ["c-1"], {}, members), 35, BODY_MAX_LINES, 0)

  assert.equal(view.mode, "builtin")
  assert.equal(view.total, 2)
  assert.equal(view.working, 0)
  assert.equal(view.rows.length, 4)
  assert.equal(view.rows[0].head, blankRoleHead(1, "coder"))
  assert.equal(view.rows[1].head, " └ c-1" + " ".repeat(24))
  assert.equal(view.rows[2].head, tagRoleHead(2, "explore"))
  assert.equal(view.rows[3].head, tagRoleHead(3, "general"))
})

test("S10 a temporary section folds whole and keeps M", () => {
  const a = runningRole("a", "A", 7, 100)
  const general = runningRole("general", "general", 2, 200)
  const b = agent("b", "B")
  const members = memberSet([general.agent, a.agent, b])
  const view = panel(
    rootSources([...a.sessions, ...general.sessions], [general.agent, a.agent, b], [...a.running, ...general.running], {}, members),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.total, 2)
  // Only A is a working team role; the folded temporary general never counts (R15).
  assert.equal(view.working, 1)
  assert.equal(view.rows.length, 8)
  assert.equal(view.more, 4)
  assert.equal(view.rows.some((row) => row.head.includes("general")), false)
  assert.equal(view.rows.some((row) => row.head.includes("B")), false)
})

test("S11 C32 boundary and the total = 0 guard", () => {
  const builtin = memberSet([agent("general", "general")])
  assert.equal(builtin.mode, "builtin")
  assert.deepEqual(builtin.roles.map((role) => role.id), ["general"])
  assert.equal(builtin.roles.length, 1)

  const charter = memberSet([agent("general", "general"), agent("coder", "coder")])
  assert.equal(charter.mode, "charter")
  assert.deepEqual(charter.roles.map((role) => role.id), ["coder"])
  assert.equal(charter.roles.length, 1)

  const titleOnly = memberSet([agent("title", "title", { mode: "primary", hidden: true })])
  assert.equal(titleOnly.mode, "builtin")
  assert.deepEqual(titleOnly.roles, [])

  const primaryOnly = memberSet([agent("general", "general"), agent("helper", "helper", { mode: "primary" })])
  assert.equal(primaryOnly.mode, "charter")
  assert.deepEqual(primaryOnly.roles, [])

  const running = child("g-1", "general", 1_000)
  const hidden = panel(
    rootSources([running], [agent("general", "general")], ["g-1"], {}, primaryOnly),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(hidden.total, 0)
  // The pure layer still emits the temporary section; the F27 hide gate is
  // `total > 0`, so a total of 0 renders nothing (docs/design.md §3, F27).
  // R15: the temporary row counts in neither N nor M.
  assert.equal(hidden.working, 0)
  assert.equal(hidden.rows.length, 2)
  assert.equal(hidden.rows[0].head, tagRoleHead(1, "general"))
  assert.equal(hidden.rows[0].state, "active")
  // A.10: both sides are unknown, so the model cell is omitted.
  assert.equal(hidden.rows[1].head, " └ g-1" + " ".repeat(24))
  assert.equal(hidden.rows[1].state, "active")
  assert.equal(hidden.total > 0, false)
})

test("a missing member snapshot yields total = 0 and no rows", () => {
  const view = panel(
    { sessions: fakeSessions([{ id: "root" }]), agents: [agent("coder", "coder")] },
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(view.mode, "builtin")
  assert.equal(view.total, 0)
  assert.equal(view.working, 0)
  assert.deepEqual(view.rows, [])
})

test("an empty agent list locks built-in mode with no members", () => {
  // Pinned shortcut: a transient empty list is cached as builtin mode.
  const empty = memberSet([])
  assert.deepEqual(empty, { mode: "builtin", roles: [] })

  const general = agent("general", "general")
  const running = child("g-1", "general", 1_000)
  const view = panel(rootSources([running], [general], ["g-1"], {}, empty), 35, BODY_MAX_LINES, 0)
  assert.equal(view.mode, "builtin")
  assert.equal(view.total, 0)
  assert.equal(view.working, 0)
  // R15: a running non-hidden live agent still gets a temporary section in
  // built-in mode; the F27 `total > 0` gate is what hides the panel.
  assert.equal(view.rows.length, 2)
  assert.equal(view.rows[0].head, tagRoleHead(1, "general"))
  assert.equal(view.rows[1].head, " └ g-1" + " ".repeat(24))

  // Built-in mode with a loaded builtin list does list its idle row.
  const loaded = memberSet([general])
  assert.deepEqual(loaded, { mode: "builtin", roles: [general] })
  const idle = panel(rootSources([], [general], [], {}, loaded), 35, BODY_MAX_LINES, 0)
  assert.equal(idle.total, 1)
  assert.equal(idle.rows.length, 1)
  assert.equal(idle.rows[0].head, tagRoleHead(1, "general"))
})

test("S12 the snapshot is frozen; the next activation re-decides", () => {
  const snapshot = memberSet([agent("general", "general"), agent("coder", "coder")])
  assert.equal(snapshot.mode, "charter")
  assert.deepEqual(snapshot.roles.map((role) => role.id), ["coder"])

  const live = [agent("general", "general"), agent("designer", "designer")]
  const general = child("g-1", "general", 1_000)
  const designer = child("d-1", "designer", 2_000)
  const frozen = panel(
    rootSources([general, designer], live, ["g-1", "d-1"], {}, snapshot),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(frozen.mode, "charter")
  assert.equal(frozen.total, 1)
  // Both runners are temporary rows (general is a builtin, designer a
  // non-member custom), so neither counts in N (R15).
  assert.equal(frozen.working, 0)
  assert.equal(frozen.rows.length, 5)
  assert.equal(frozen.rows[0].head, tagRoleHead(1, "general"))
  assert.equal(frozen.rows[1].head, " └ g-1" + " ".repeat(24))
  // R15: designer is a non-hidden live agent, no longer ignored.
  assert.equal(frozen.rows[2].head, blankRoleHead(2, "designer"))
  assert.equal(frozen.rows[3].head, " └ d-1" + " ".repeat(24))
  assert.equal(frozen.rows[4].head, blankRoleHead(3, "coder"))

  const next = memberSet(live)
  assert.equal(next.mode, "charter")
  assert.deepEqual(next.roles.map((role) => role.id), ["designer"])
  assert.equal(next.roles.length, 1)
})

test("F28 an out-of-scope builtin instance cannot materialise a temporary row", () => {
  const members = memberSet([agent("general", "general"), agent("coder", "coder")])
  // R14: another tab of the same project is in scope (T54); another project is not.
  const elsewhere = child("g-1", "general", 1_000, { parentID: "other-root", projectID: "p2" })
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }, { id: "other-root", projectID: "p2" }, elsewhere], ["g-1"]),
    agents: [agent("general", "general"), agent("coder", "coder")],
    models,
    providers,
    members,
    viewedSessionID: "root",
  }
  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  assert.equal(view.rows.length, 1)
  assert.equal(view.rows[0].head, blankRoleHead(1, "coder"))
})

test("G20 the picker predicate still sees a running temporary builtin", () => {
  const members = memberSet([agent("general", "general"), agent("coder", "coder")])
  const general = child("g-1", "general", 1_000)
  const sources = rootSources([general], [agent("general", "general"), agent("coder", "coder")], ["g-1"], {}, members)
  assert.deepEqual(
    collect(sources).map((row) => row.sessionID),
    ["g-1"],
  )
})

/* ------------------------------------------------------------------ */
/* A.9 built-in tag: C33/C34 and scenarios T1-T5, exact values.        */
/* ------------------------------------------------------------------ */

const GO_MODELS = [
  { id: "kimi", modelID: "kimi", providerID: "go", name: "Kimi K3.1 Pro" },
  { id: "grok47", modelID: "grok47", providerID: "go", name: "Grok 4.7" },
  { id: "kimi-max", modelID: "kimi-max", providerID: "go", name: "Kimi K3.1 Pro Max" },
  { id: "kimi-maxx", modelID: "kimi-maxx", providerID: "go", name: "Kimi K3.1 Pro Maxx" },
]
const GO_PROVIDERS = [{ id: "go", name: "OpenCode Go" }]

/** A panel source with the `Go/*` model catalog used by the A.9 fixtures. */
function goSources(
  sessions: SessionInfo[],
  agents: AgentInfo[],
  running: string[] = [],
  members: MemberSet = memberSet(agents),
): Sources {
  return {
    sessions: fakeSessions([{ id: "root" }, ...sessions], running),
    agents,
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members,
    viewedSessionID: "root",
  }
}

test("C33 BUILTIN_TAG_TEXT = '[built-in]' clips by the ordinary rule", () => {
  assert.equal(BUILTIN_TAG_TEXT, "[built-in]")
  assert.equal(cellWidth(BUILTIN_TAG_TEXT), 10)
  assert.equal(clip(BUILTIN_TAG_TEXT, 10), "[built-in]")
  assert.equal(clip(BUILTIN_TAG_TEXT, 9), "[built-i…")
  assert.equal(clip(BUILTIN_TAG_TEXT, 1), "…")
  assert.equal(clip(BUILTIN_TAG_TEXT, 0), "")

  const headAt = (width: number) =>
    panel(rootSources([], [agent("explore", "explore")]), width, BODY_MAX_LINES, 0)
      .rows[0].head

  // Fits at the 10-cell field and above; the tag plus pad fills the field.
  assert.equal(headAt(35), " 1.explore   [built-in]            ")
  assert.equal(headAt(29), " 1.explore   [built-in]      ")
  // Does not fit: the field clips the tag, and the head stays W cells.
  assert.equal(headAt(28), " 1.explore   [built-in]     ")
  assert.equal(headAt(22), " 1.explore   [built-i…")
  assert.equal(headAt(20), " 1.explore   [built…")
  assert.equal(headAt(19), " 1.explore   [buil…")
})

test("C34 built-in slot holds the tag; member and instance rows keep the model", () => {
  // Built-in role: the tag fills the model field and there is no bar (A.14).
  const explore = agent("explore", "explore", { model: { id: "kimi", providerID: "go" } })
  const run = child("e-1", "explore", 1_000, {
    title: "Inspect modules",
    model: { id: "grok47", providerID: "go" },
  })
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }, run], ["e-1"], {
      "e-1": [assistant(50, 0, 1_000)],
    }),
    agents: [explore],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([explore]),
    viewedSessionID: "root",
  }
  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[0].head, " 1.explore   [built-in]            ")
  assert.equal(cellWidth(view.rows[0].head), 35)
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[0].tps, undefined)
  // The built-in instance row keeps R8's model label and never carries the tag.
  assert.equal(view.rows[1].head, " └ Inspect… Go/Grok 4.7       ")
  assert.equal(view.rows[1].filled, 3)
  assert.equal(view.rows[1].head.includes(BUILTIN_TAG_TEXT), false)

  // Member regression twin: the same 16-cell label still renders in the field.
  const coder = agent("coder", "coder", { model: { id: "kimi", providerID: "go" } })
  const memberView = panel(
    goSources([], [coder]),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(memberView.rows[0].head, " 1.coder     Go/Kimi K3.1 Pro      ")
  assert.equal(memberView.rows[0].filled, undefined)
  assert.equal(memberView.rows[0].head.includes(BUILTIN_TAG_TEXT), false)
})

test("T1 permanent built-in rows show the tag in built-in mode", () => {
  const agents = [
    agent("build", "build", { mode: "primary" }),
    agent("general", "general"),
    agent("explore", "explore"),
    agent("title", "title", { mode: "primary", hidden: true }),
  ]
  const view = panel(rootSources([], agents), 35, BODY_MAX_LINES, 0)
  assert.equal(view.mode, "builtin")
  assert.equal(view.total, 2)
  assert.equal(view.rows.length, 2)
  assert.equal(view.rows[0].head, " 1.explore   [built-in]            ")
  assert.equal(view.rows[1].head, " 2.general   [built-in]            ")
  assert.equal(cellWidth(view.rows[0].head), 35)
  assert.equal(cellWidth(view.rows[1].head), 35)
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[1].filled, undefined)
  assert.equal(view.rows[0].state, "idle")
  assert.equal(view.rows[1].state, "idle")
})

test("T2 temporary built-in row shows the tag; its instance keeps the model", () => {
  const general = agent("general", "general", { color: "#00ff00" })
  const coder = agent("coder", "coder", { model: { id: "kimi", providerID: "go" } })
  const members = memberSet([general, coder])
  const audit = child("a-1", "general", 1_000, {
    title: "Audit",
    model: { id: "grok47", providerID: "go" },
  })
  const view = panel(
    goSources([audit], [general, coder], ["a-1"], members),
    35,
    BODY_MAX_LINES,
    0,
  )

  assert.equal(view.rows.length, 3)
  assert.equal(view.rows[0].head, " 1.general   [built-in]            ")
  assert.equal(view.rows[0].state, "active")
  assert.equal(view.rows[0].filled, undefined)
  // The tag rides in the head, so it inherits the same row colour.
  assert.equal(view.rows[0].agentColor, "#00ff00")
  assert.equal(view.rows[1].head, " └ Audit    Go/Grok 4.7       ")
  assert.equal(view.rows[1].head.includes(BUILTIN_TAG_TEXT), false)
  assert.equal(view.rows[2].head, " 2.coder     Go/Kimi K3.1 Pro      ")
})

test("T3 a live definition model is ignored on a built-in role row", () => {
  const explore = agent("explore", "explore", { model: { id: "kimi", providerID: "go" } })
  const coder = agent("coder", "coder", { model: { id: "kimi", providerID: "go" } })
  // Charter member set: explore can only appear as a temporary built-in row.
  const members = memberSet([coder, explore])
  const run = child("e-1", "explore", 1_000, { title: "x" })
  const view = panel(
    goSources([run], [explore, coder], ["e-1"], members),
    35,
    BODY_MAX_LINES,
    0,
  )

  // explore resolves a definition model, yet its role row is still the tag.
  assert.equal(view.rows[0].head, " 1.explore   [built-in]            ")
  // The same 16-cell label on the member row renders unchanged.
  assert.equal(view.rows[2].head, " 2.coder     Go/Kimi K3.1 Pro      ")
})

test("T4 the name clip never eats the tag", () => {
  const view = panel(
    rootSources([], [agent("explore", "1234567890")]),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(view.rows[0].head, " 1.12345678… [built-in]            ")
  assert.equal(cellWidth(view.rows[0].head), 35)
})

test("T5 the tag follows the width series and a member row keeps the model rule", () => {
  const builtinHead = (width: number) =>
    panel(rootSources([], [agent("explore", "explore")]), width, BODY_MAX_LINES, 0)
      .rows[0].head
  assert.equal(builtinHead(35), " 1.explore   [built-in]            ")
  assert.equal(builtinHead(29), " 1.explore   [built-in]      ")
  assert.equal(builtinHead(28), " 1.explore   [built-in]     ")
  assert.equal(builtinHead(23), " 1.explore   [built-in]")
  assert.equal(builtinHead(22), " 1.explore   [built-i…")
  assert.equal(builtinHead(20), " 1.explore   [built…")
  assert.equal(builtinHead(19), " 1.explore   [buil…")

  const coder = agent("coder", "coder", { model: { id: "kimi", providerID: "go" } })
  const memberHead = panel(goSources([], [coder]), 22, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(memberHead, " 1.coder     Go/Kimi …")
  assert.equal(memberHead.includes(BUILTIN_TAG_TEXT), false)
})

/* ------------------------------------------------------------------ */
/* A.10 instance-model visibility: C35/C36 and scenarios T6-T14.       */
/* ------------------------------------------------------------------ */

const KIMI = { id: "kimi", providerID: "go" }
const GROK = { id: "grok47", providerID: "go" }

/** Panel sources for the A.10 fixtures, with message data for the bars. */
function a10Sources(
  sessions: SessionInfo[],
  agents: AgentInfo[],
  running: string[],
  messages: Record<string, ReadonlyArray<TestMessage>> = {},
  members: MemberSet = memberSet(agents),
): Sources {
  return {
    sessions: fakeSessions([{ id: "root" }, ...sessions], running, messages),
    agents,
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members,
    viewedSessionID: "root",
  }
}

/**
 * A.13/C36: an omitted-model instance head — indent, title padded to the
 * absorption budget `B = W − 9`, then the separator.
 */
function absorbedHead(text: string, width = DEFAULT_WIDTH, glyph: "├" | "└" = "└"): string {
  const budget = width - INSTANCE_REST_FIXED_CELLS + INSTANCE_TITLE_GAP_CELLS
  return ` ${glyph} ${text}${" ".repeat(budget - cellWidth(text))} `
}

test("T6 equal member models omit the instance model cell (C35)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules" })
  const sources = a10Sources([run], [coder], ["c-1"], { "c-1": [assistant(50, 0, 1_000)] }, members)
  const view = panel(sources, 35, BODY_MAX_LINES, 0)

  assert.equal(view.rows[0].head, " 1.coder     Go/Kimi K3.1 Pro      ")
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[0].tps, undefined)
  assert.equal(view.rows[1].head, absorbedHead("Inspect modules"))
  assert.equal(cellWidth(view.rows[1].head), 30)
  assert.equal(view.rows[1].filled, 3)

  // Dynamic twin: the role head takes the A.14 split; the instance is unchanged.
  const dynamic = dynamicPanel(sources, 35)
  assert.equal(dynamic.rows[0].head, " 1.coder        Go/Kimi K3.1 Pro   ")
  assert.equal(dynamic.rows[1].head, absorbedHead("Inspect modules"))
})

test("T7 differing member models render; the comparison precedes clipping", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])

  const differing = child("c-1", "coder", 1_000, { title: "Inspect modules", model: GROK })
  const shown = panel(
    a10Sources([differing], [coder], ["c-1"], { "c-1": [assistant(50, 0, 1_000)] }, members),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(shown.rows[1].head, " └ Inspect… Go/Grok 4.7       ")
  assert.equal(cellWidth(shown.rows[1].head), 30)

  // Both labels clip to `Go/Kimi K3.…`; only the unclipped comparison differs.
  const capped = child("c-2", "coder", 1_000, { title: "Inspect modules", model: { id: "kimi-max", providerID: "go" } })
  const view = panel(a10Sources([capped], [coder], ["c-2"], {}, members), 35, BODY_MAX_LINES, 0)
  assert.equal(view.rows[1].head, " └ Inspect… Go/Kimi K3.…      ")
  assert.equal(fitModel("Go/Kimi K3.1 Pro Max", 12), "Go/Kimi K3.…")
  assert.equal(fitModel("Go/Kimi K3.1 Pro", 12), "Go/Kimi K3.…")
})

test("T8 a temporary built-in baseline is the live model, not the tag", () => {
  const general = agent("general", "general", { model: GROK })
  const coder = agent("coder", "coder")
  const members = memberSet([coder])
  const audit = child("g-1", "general", 1_000, { title: "Audit" })

  const equal = panel(a10Sources([audit], [general, coder], ["g-1"], {}, members), 35, BODY_MAX_LINES, 0)
  assert.equal(equal.rows[0].head, " 1.general   [built-in]            ")
  assert.equal(equal.rows[0].filled, undefined)
  assert.equal(equal.rows[1].head, " └ Audit" + " ".repeat(22))
  assert.equal(equal.rows[1].head.includes(BUILTIN_TAG_TEXT), false)

  // Differing twin: the child's own session model is not the baseline.
  const own = child("g-2", "general", 1_000, { title: "Audit", model: KIMI })
  const differs = panel(a10Sources([own], [general, coder], ["g-2"], {}, members), 35, BODY_MAX_LINES, 0)
  assert.equal(differs.rows[1].head, " └ Audit    Go/Kimi K3.…      ")
})

test("T9 unknown == unknown is omitted; the asymmetric twin shows (C35, F29)", () => {
  const coder = agent("coder", "coder")
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules" })

  const equal = panel(a10Sources([run], [coder], ["c-1"], {}, members), 35, BODY_MAX_LINES, 0)
  assert.equal(equal.rows[0].head, " 1.coder" + " ".repeat(27))
  assert.equal(equal.rows[1].head, absorbedHead("Inspect modules"))

  // Known snapshot baseline, live definition and session both without a model.
  const known = agent("coder", "coder", { model: KIMI })
  const knownMembers = memberSet([known])
  const asymmetric = panel(a10Sources([run], [coder], ["c-1"], {}, knownMembers), 35, BODY_MAX_LINES, 0)
  assert.equal(asymmetric.rows[1].head, " └ Inspect… unknown mod…      ")
})

test("T10 an instance that resolves shows; churn re-evaluates every pass", () => {
  const unknownRole = agent("coder", "coder")
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules", model: GROK })

  const before = panel(
    a10Sources([run], [unknownRole], ["c-1"], {}, memberSet([unknownRole])),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(before.rows[0].head, " 1.coder" + " ".repeat(27))
  assert.equal(before.rows[1].head, " └ Inspect… Go/Grok 4.7       ")
  assert.equal(before.rows[1].state, "active")

  // The next snapshot gains the same model: the row loses the cell with no
  // stored flag, no grace, and no timer side effect (A.8, A.10).
  const knownRole = agent("coder", "coder", { model: GROK })
  const after = panel(
    a10Sources([run], [unknownRole], ["c-1"], {}, memberSet([knownRole])),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(after.rows[1].head, absorbedHead("Inspect modules"))
  assert.equal(after.rows[1].state, "active")
  assert.equal(after.rows[1].tps, undefined)
})

test("T11 width pressure on the absorbed title (C36)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules" })

  const at29 = panel(a10Sources([run], [coder], ["c-1"], {}, members), 29, BODY_MAX_LINES, 0)
  assert.equal(at29.rows[1].head, absorbedHead("Inspect modules", 29))
  assert.equal(cellWidth(at29.rows[1].head), 24)

  const at19 = panel(a10Sources([run], [coder], ["c-1"], {}, members), 19, BODY_MAX_LINES, 0)
  assert.equal(at19.rows[1].head, absorbedHead("Inspect m…", 19))
  assert.equal(cellWidth(at19.rows[1].head), 14)
  assert.equal(
    at19.rows[1].head + BAR_GLYPH_EMPTY.repeat(BAR_CELLS - at19.rows[1].filled!),
    " └ Inspect m… ░░░░░",
  )

  // Shown at width 19: same geometry, different content.
  const own = child("c-2", "coder", 1_000, { title: "Inspect modules", model: GROK })
  const shown = panel(a10Sources([own], [coder], ["c-2"], {}, members), 19, BODY_MAX_LINES, 0)
  assert.equal(shown.rows[1].head, " └ Inspect… … ")
  assert.equal(cellWidth(shown.rows[1].head), 14)
})

test("T12 mixed rows keep every bar in the last five columns", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])
  const sessions = [
    child("c-1", "coder", 1_000, { title: "Inspect modules" }),
    child("c-2", "coder", 2_000, { title: "Audit", model: GROK }),
  ]
  const view = panel(a10Sources(sessions, [coder], ["c-1", "c-2"], {}, members), 35, BODY_MAX_LINES, 0)

  assert.equal(view.rows[0].head, " 1.coder     Go/Kimi K3.1 Pro      ")
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[1].head, absorbedHead("Inspect modules", DEFAULT_WIDTH, "├"))
  assert.equal(view.rows[2].head, " └ Audit    Go/Grok 4.7       ")
  assert.equal(cellWidth(view.rows[0].head), 35)
  for (const row of view.rows.slice(1)) {
    assert.equal(cellWidth(row.head), 30)
    assert.equal(cellWidth(row.head) + BAR_CELLS, 35)
    assert.equal(row.head.slice(-1), " ")
  }
})

test("T13 the role rendering cap is not the comparison operand (C35)", () => {
  const coder = agent("coder", "coder", { model: { id: "kimi-maxx", providerID: "go" } })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules" })
  const view = dynamicPanel(
    a10Sources([run], [coder], ["c-1"], { "c-1": [assistant(50, 0, 1_000)] }, members),
    40,
  )

  // Width 40: the role text clips at 20 cells, the 21-cell resolved label is
  // still equal to the instance's, so the instance cell is omitted.
  assert.equal(view.rows[0].head, " 1.coder          Go/Kimi K3.1 Pro Ma…  ")
  assert.equal(cellWidth(view.rows[0].head), 40)
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[1].head, absorbedHead("Inspect modules", 40))
  assert.equal(cellWidth(view.rows[1].head), 35)
  assert.equal(view.rows[1].filled, 3)
})

test("T14 variant-only difference compares equal on the short label", () => {
  const coder = agent("coder", "coder", { model: { id: "kimi", providerID: "go", variant: "high" } })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules", model: KIMI })
  const view = panel(
    a10Sources([run], [coder], ["c-1"], { "c-1": [assistant(50, 0, 1_000)] }, members),
    35,
    BODY_MAX_LINES,
    0,
  )

  const full = labeler(GO_MODELS, GO_PROVIDERS)
  const short = labeler(GO_MODELS, GO_PROVIDERS, true)
  assert.equal(full({ id: "kimi", providerID: "go", variant: "high" }), "OpenCode Go/Kimi K3.1 Pro (high)")
  assert.equal(full(KIMI), "OpenCode Go/Kimi K3.1 Pro")
  assert.notEqual(full({ id: "kimi", providerID: "go", variant: "high" }), full(KIMI))
  assert.equal(short({ id: "kimi", providerID: "go", variant: "high" }), "Go/Kimi K3.1 Pro")
  assert.equal(short(KIMI), "Go/Kimi K3.1 Pro")

  assert.equal(view.rows[0].head, " 1.coder     Go/Kimi K3.1 Pro      ")
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[1].head, absorbedHead("Inspect modules"))
  assert.equal(view.rows[1].filled, 3)
})

test("T26 absorption on a member row is path-invariant (A.13, C36)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules" })
  const sources = a10Sources([run], [coder], ["c-1"], { "c-1": [assistant(50, 0, 1_000)] }, members)

  const fallback = panel(sources, 35, BODY_MAX_LINES, 0)
  const dynamic = dynamicPanel(sources, 35)

  // Equal labels → omitted; both paths use the same absorbed budget B = 26.
  assert.equal(fallback.rows[1].head, " └ Inspect modules            ")
  assert.equal(dynamic.rows[1].head, " └ Inspect modules            ")
  assert.equal(fallback.rows[1].head, absorbedHead("Inspect modules"))
  assert.equal(cellWidth(fallback.rows[1].head), 30)
  assert.equal(cellWidth(dynamic.rows[1].head), 30)
  assert.equal(fallback.rows[1].head.slice(-1), " ")
  assert.equal(fallback.rows[1].filled, 3)
  assert.equal(dynamic.rows[1].filled, 3)

  // Role rows keep their own path (A.11, A.14); the instance row is absorbed.
  assert.equal(fallback.rows[0].head, " 1.coder     Go/Kimi K3.1 Pro      ")
  assert.equal(dynamic.rows[0].head, " 1.coder        Go/Kimi K3.1 Pro   ")
  assert.equal(fallback.rows[0].filled, undefined)
  assert.equal(dynamic.rows[0].filled, undefined)
})

test("T27 absorption on a temporary built-in row; the tag is not the operand", () => {
  const general = agent("general", "general", { model: GROK })
  const coder = agent("coder", "coder")
  const members = memberSet([coder])
  const run = child("g-1", "general", 1_000, { title: "Inspect modules" })
  const sources = a10Sources([run], [general, coder], ["g-1"], {}, members)

  const fallback = panel(sources, 35, BODY_MAX_LINES, 0)
  const dynamic = dynamicPanel(sources, 35)

  assert.equal(fallback.rows[0].head, " 1.general   [built-in]            ")
  assert.equal(dynamic.rows[0].head, " 1.general      [built-in]         ")
  assert.equal(fallback.rows[0].filled, undefined)
  assert.equal(dynamic.rows[0].filled, undefined)
  assert.equal(fallback.rows[1].head, " └ Inspect modules            ")
  assert.equal(dynamic.rows[1].head, " └ Inspect modules            ")
  assert.equal(fallback.rows[1].head.includes(BUILTIN_TAG_TEXT), false)
  assert.equal(cellWidth(fallback.rows[1].head), 30)
  assert.equal(cellWidth(dynamic.rows[1].head), 30)
})

test("T28 a short title keeps the old filler string byte for byte", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Audit" })
  const view = panel(a10Sources([run], [coder], ["c-1"], {}, members), 35, BODY_MAX_LINES, 0)

  // `Audit` is 5 cells, so the absorbed B = 26 pads exactly as the old filler
  // did: 22 spaces after the title (21 pad + 1 separator).
  assert.equal(view.rows[1].head, " └ Audit                      ")
  assert.equal(view.rows[1].head, " └ Audit" + " ".repeat(22))
  assert.equal(view.rows[1].head, absorbedHead("Audit"))
  assert.equal(cellWidth(view.rows[1].head), 30)
})

test("T29 shown-model rows are byte-for-byte unchanged (A.13 regression)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules", model: GROK })
  const sources = a10Sources([run], [coder], ["c-1"], {}, members)

  const fallback = panel(sources, 35, BODY_MAX_LINES, 0)
  const dynamic = dynamicPanel(sources, 35)

  assert.equal(fallback.rows[1].head, " └ Inspect… Go/Grok 4.7       ")
  assert.equal(dynamic.rows[1].head, " └ Inspect… Go/Grok 4.7       ")
  assert.equal(fallback.rows[1].head, dynamic.rows[1].head)
  // Still the C11 8-cell title field, not the absorbed budget.
  assert.equal(fallback.rows[1].head.slice(3, 11), "Inspect…")

  // The built-in-instance twin also keeps the shown layout (C34).
  const explore = agent("explore", "explore")
  const own = child("e-1", "explore", 1_000, { title: "Inspect modules", model: GROK })
  const builtin = a10Sources([own], [explore], ["e-1"], {}, memberSet([explore]))
  assert.equal(panel(builtin, 35, BODY_MAX_LINES, 0).rows[1].head, " └ Inspect… Go/Grok 4.7       ")
})

test("T30 width pressure and the fallback-takeover edge (C36, C49)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])

  const at = (width: number) => {
    const run = child("c-1", "coder", 1_000, { title: "Inspect modules" })
    const sources = a10Sources([run], [coder], ["c-1"], {}, members)
    return {
      fallback: panel(sources, width, BODY_MAX_LINES, 0).rows[1].head,
      dynamic: dynamicPanel(sources, width).rows[1].head,
    }
  }

  // Omitted rows are path-invariant at every width.
  const cases: Array<[number, string]> = [
    [30, absorbedHead("Inspect modules", 30)],
    [29, absorbedHead("Inspect modules", 29)],
    [28, absorbedHead("Inspect modules", 28)],
    [24, absorbedHead("Inspect modules", 24)],
    [23, absorbedHead("Inspect modul…", 23)],
    [19, absorbedHead("Inspect m…", 19)],
  ]
  for (const [width, expected] of cases) {
    const rows = at(width)
    assert.equal(rows.fallback, expected, `fallback at W ${width}`)
    assert.equal(rows.dynamic, expected, `dynamic at W ${width}`)
    assert.equal(rows.fallback, rows.dynamic)
    assert.equal(cellWidth(rows.fallback), width - BAR_CELLS)
    assert.equal(rows.fallback.slice(-1), " ")
  }

  // The pinned design strings: W 24 fits whole, W 23 clips one cell over.
  assert.equal(at(24).fallback, " └ Inspect modules ")
  assert.equal(at(23).fallback, " └ Inspect modul… ")
  assert.equal(at(19).fallback, " └ Inspect m… ")
})

test("T31 long-title clip boundary at W 35 (C36)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])

  const at = (title: string) => {
    const run = child("c-1", "coder", 1_000, { title })
    return panel(a10Sources([run], [coder], ["c-1"], {}, members), 35, BODY_MAX_LINES, 0).rows[1].head
  }

  // 16 cells fit B = 26 whole.
  assert.equal(at("Inspect modules!"), absorbedHead("Inspect modules!"))
  assert.equal(at("Inspect modules!"), " └ Inspect modules!           ")
  // Exactly B = 26 fits whole: no ellipsis.
  assert.equal(at("Inspect modules and audits"), absorbedHead("Inspect modules and audits"))
  assert.equal(at("Inspect modules and audits"), " └ Inspect modules and audits ")
  // B + 1 = 27 clips to the 25-cell prefix plus `…`.
  assert.equal(clip("Inspect modules and auditsX", 26), "Inspect modules and audit…")
  assert.equal(at("Inspect modules and auditsX"), absorbedHead("Inspect modules and audit…"))
  // A longer title clips to the same 26-cell string.
  assert.equal(at("Inspect modules and audit logs"), absorbedHead("Inspect modules and audit…"))
  for (const head of [
    at("Inspect modules!"),
    at("Inspect modules and audits"),
    at("Inspect modules and auditsX"),
    at("Inspect modules and audit logs"),
  ]) {
    assert.equal(cellWidth(head), 30)
    assert.equal(head.slice(-1), " ")
  }
})

/* ------------------------------------------------------------------ */
/* A.14 role-bar removal: T32-T37, exact values.                       */
/* ------------------------------------------------------------------ */

test("T32 a working role at W 35 dynamic carries no bar (12/19)", () => {
  const explore = agent("coder", "explore", { model: KIMI })
  const members = memberSet([explore])
  const run = child("e-1", "coder", 1_000, { title: "Inspect modules" })
  const sources = a10Sources([run], [explore], ["e-1"], { "e-1": [assistant(50, 0, 1_000)] }, members)
  const view = dynamicPanel(sources, 35)

  assert.equal(view.rows[0].head, " 1.explore      Go/Kimi K3.1 Pro   ")
  assert.equal(cellWidth(view.rows[0].head), 35)
  assert.equal(view.rows[0].state, "active")
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[0].tps, undefined)
  assert.equal(view.rows[1].head, absorbedHead("Inspect modules"))
  assert.equal(
    view.rows[1].head +
      BAR_GLYPH_FILLED.repeat(view.rows[1].filled!) +
      BAR_GLYPH_EMPTY.repeat(BAR_CELLS - view.rows[1].filled!),
    " └ Inspect modules            ▓▓▓░░",
  )
  assert.equal(cellWidth(view.rows[1].head), 30)
  assert.equal(view.rows[1].filled, 3)
})

test("T33 an idle role at W 35 fallback carries no fill to tone (9/22)", () => {
  const agents = [agent("designer", "designer", { model: { id: "kimi-only", providerID: "go" } })]
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }]),
    agents,
    models: [{ id: "kimi-only", modelID: "kimi-only", providerID: "go", name: "Kimi" }],
    providers: GO_PROVIDERS,
    members: memberSet(agents),
  }
  const view = panel(sources, 35, BODY_MAX_LINES, 0)

  assert.equal(view.rows[0].head, " 1.designer  Go/Kimi               ")
  assert.equal(cellWidth(view.rows[0].head), 35)
  assert.equal(view.rows[0].state, "idle")
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[0].tps, undefined)
})

test("T34 the built-in tag sits in the wider field on both paths", () => {
  const agents = [agent("explore", "explore")]
  const sources = goSources([], agents)

  const fallback = panel(sources, 35, BODY_MAX_LINES, 0).rows[0]
  assert.equal(fallback.head, " 1.explore   [built-in]            ")
  assert.equal(cellWidth(fallback.head), 35)
  assert.equal(fallback.filled, undefined)

  const dynamic = dynamicPanel(sources, 35).rows[0]
  assert.equal(dynamic.head, " 1.explore      [built-in]         ")
  assert.equal(cellWidth(dynamic.head), 35)
  assert.equal(dynamic.filled, undefined)
})

test("T35 the W 19 floor case keeps the tag-free role head at W cells (6/9)", () => {
  const agents = [memberRole("coder", "explore")]

  const dynamic = dynamicPanel(goSources([], agents), 19).rows[0]
  assert.equal(dynamic.head, " 1.explo… Go/Kimi …")
  assert.equal(cellWidth(dynamic.head), 19)
  assert.equal(dynamic.filled, undefined)

  const fallback = panel(goSources([], agents), 19, BODY_MAX_LINES, 0).rows[0]
  assert.equal(fallback.head, " 1.explore   Go/Ki…")
  assert.equal(cellWidth(fallback.head), 19)
  assert.equal(fallback.filled, undefined)
})

test("T36 the W 40 role model clip stops at 20 cells, field 22", () => {
  const agents = [memberRole("coder", "explore", { id: "kimi-maxx", providerID: "go" })]
  const view = dynamicPanel(goSources([], agents), 40)

  assert.equal(view.rows[0].head, " 1.explore        Go/Kimi K3.1 Pro Ma…  ")
  assert.equal(cellWidth(view.rows[0].head), 40)
  assert.equal(view.rows[0].filled, undefined)
})

test("T37 a role row and an instance row have different right edges", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const members = memberSet([coder])
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules", model: GROK })
  const sources = a10Sources([run], [coder], ["c-1"], { "c-1": [assistant(50, 0, 1_000)] }, members)
  const view = panel(sources, 35, BODY_MAX_LINES, 0)

  // Role head reaches column 35 with no boxes; instance head reaches column 30.
  assert.equal(view.rows[0].head, " 1.coder     Go/Kimi K3.1 Pro      ")
  assert.equal(cellWidth(view.rows[0].head), 35)
  assert.equal(view.rows[0].filled, undefined)
  assert.equal(view.rows[1].head, " └ Inspect… Go/Grok 4.7       ")
  assert.equal(cellWidth(view.rows[1].head), 30)
  assert.equal(
    view.rows[1].head +
      BAR_GLYPH_FILLED.repeat(view.rows[1].filled!) +
      BAR_GLYPH_EMPTY.repeat(BAR_CELLS - view.rows[1].filled!),
    " └ Inspect… Go/Grok 4.7       ▓▓▓░░",
  )
})

test("R9 live filter matches the full model behind the clipped picker title", () => {
  // 98 cells: the 96-cell display clips after 95 cells, losing the tail.
  const model = `${"a".repeat(92)}TAILZZ`
  const row: RunningSubagent = {
    sessionID: "ses_tail",
    agent: "explore",
    model,
    title: "Inspect repo",
    since: 1_000,
  }
  const title = pickerTitle(row.agent, row.model)
  const shownModel = title.split(" · ")[1]
  assert.equal(cellWidth(shownModel), PICKER_MODEL_CELLS)
  assert.equal(shownModel, `${"a".repeat(92)}TAI…`)
  assert.equal(title.includes("TAILZZ"), false)

  // Fits: a term only in the clipped-away tail still finds the raw record.
  assert.equal(filterRows([row], "tailzz").length, 1)
  // Does not fit: a term in neither the full fields nor the clipped display.
  assert.equal(filterRows([row], "zzzz").length, 0)
  assert.equal(title.toLowerCase().includes("zzzz"), false)
})

/* ------------------------------------------------------------------ */
/* A.11 dynamic width: C37-C50 and scenarios T15-T23, exact values.    */
/* ------------------------------------------------------------------ */

/** The one probe shape C46 accepts as available. */
const SIDE_PROBE: WidthProbe = {
  placement: "side",
  visible: true,
  opened: true,
  loaded: true,
  cssWidth: 280,
}

/** A panel pass on the proportional path. */
function dynamicPanel(sources: Sources, width: number, now = 0) {
  return panel(sources, width, BODY_MAX_LINES, now, GRACE_MS, true)
}

/** A non-builtin member with a display name and a model (member rows print it). */
function memberRole(id: string, name: string, model = KIMI): AgentInfo {
  return agent(id, name, { model })
}

test("C37 CELL_PX = 8 divides the detected CSS width, half-up", () => {
  assert.equal(CELL_PX, 8)
  assert.equal(resolveCellPx(undefined), CELL_PX)
  assert.equal(resolveCellPx(null), CELL_PX)
  assert.equal(resolveCellPx(0), CELL_PX)
  assert.equal(resolveCellPx(-2), CELL_PX)
  assert.equal(resolveCellPx(Number.NaN), CELL_PX)
  assert.equal(resolveCellPx(Number.POSITIVE_INFINITY), CELL_PX)
  assert.equal(resolveCellPx(8), 8)
  assert.equal(resolveCellPx(10), 10)

  const probe = (cssWidth: number): WidthProbe => ({ ...SIDE_PROBE, cssWidth })
  assert.equal(detectedCells(probe(280), CELL_PX), 35)
  assert.equal(detectedCells(probe(288), CELL_PX), 36)
  // 260 / 8 = 32.5 rounds up; truncating or half-even gives 32.
  assert.equal(detectedCells(probe(260), CELL_PX), 33)
  assert.equal(detectedCells(probe(259), CELL_PX), 32)
})

test("D1/F40 debug dump path: XDG_STATE_HOME wins, empty is unset, home fallback", () => {
  const file = "opencode/subagent-model-debug.jsonl"
  // Set: the state path wins outright, no home segment.
  assert.equal(debugDumpPath("/state/live", "/home/u"), `/state/live/${file}`)
  // Unset: the home fallback, never a relative path.
  assert.equal(debugDumpPath(undefined, "/home/u"), `/home/u/.local/state/${file}`)
  // Set but empty is unset per the XDG spec, so the home fallback wins.
  assert.equal(debugDumpPath("", "/home/u"), `/home/u/.local/state/${file}`)
  // Whitespace-only trims to empty, so it is unset too: no relative path.
  assert.equal(debugDumpPath("   ", "/home/u"), `/home/u/.local/state/${file}`)
  // Surrounding spaces are trimmed off the joined value, not kept.
  assert.equal(debugDumpPath("  /state/padded  ", "/home/u"), `/state/padded/${file}`)
  // A trailing slash does not double up; an existing file is still one segment.
  assert.equal(debugDumpPath("/state/live/", "/home/u"), `/state/live/${file}`)
  // A symlink-looking value is just a string: no canonicalisation, no special case.
  assert.equal(
    debugDumpPath("/tmp/opencode/../state", "/home/u"),
    `/tmp/opencode/../state/${file}`,
  )
  assert.equal(debugDumpPath("/tmp/link", "/home/u"), `/tmp/link/${file}`)
})

test("C38 ROLE_REST_FIXED_CELLS = 4 gives rest W - 4", () => {
  assert.equal(ROLE_REST_FIXED_CELLS, 4)
  assert.deepEqual(roleSplit(35, true), { leading: 12, model: 19, proportional: true })
  assert.deepEqual(roleSplit(24, true), { leading: 8, model: 12, proportional: true })
  // W 19: rest 15, no role floor binds (A.14).
  assert.deepEqual(roleSplit(19, true), { leading: 6, model: 9, proportional: true })
})

test("C39 INSTANCE_REST_FIXED_CELLS = 10 gives the title/model rest", () => {
  assert.equal(INSTANCE_REST_FIXED_CELLS, 10)
  assert.deepEqual(instanceSplit(35, true), { leading: 8, model: 17, proportional: true })
  assert.deepEqual(instanceSplit(24, true), { leading: 6, model: 8, proportional: true })
  assert.deepEqual(instanceSplit(19, true), { leading: INSTANCE_TITLE_CELLS, model: 1, proportional: false })
})

test("C40 ROLE_NAME_SHARE = 2/5 rounds half-up on the W - 4 rest", () => {
  assert.equal(ROLE_NAME_SHARE_NUM, 2)
  assert.equal(ROLE_NAME_SHARE_DEN, 5)
  assert.equal(roleSplit(35, true).leading, 12) // rest 31 → 12.4
  assert.equal(roleSplit(37, true).leading, 13) // rest 33 → 13.2
  assert.equal(roleSplit(50, true).leading, 18) // rest 46 → 18.4
  assert.equal(roleSplit(19, true).leading, 6) // rest 15 → 6.0
  // The role floors never bind in-domain: W 19 is the first reachable width.
  assert.equal(roleSplit(19, true).proportional, true)
  assert.equal(roleSplit(19, true).model, 9)
})

test("C41 INSTANCE_TITLE_SHARE = 2/5 rounds half-up, capped at 8", () => {
  assert.equal(INSTANCE_TITLE_SHARE_NUM, 2)
  assert.equal(INSTANCE_TITLE_SHARE_DEN, 5)
  assert.equal(instanceSplit(28, true).leading, 7) // rest 18 → 7.2
  assert.equal(instanceSplit(29, true).leading, 8) // rest 19 → 7.6
  assert.equal(instanceSplit(50, true).leading, INSTANCE_TITLE_CELLS) // rest 40 → 16, capped 8
  assert.equal(instanceSplit(50, true).model, 32)
  assert.equal(instanceSplit(23, true).proportional, false) // rest 13 → 5, floor binds
  assert.equal(instanceSplit(24, true).leading, 6) // rest 14 → 5.6
})

test("C42 ROLE_NAME_MIN_CELLS = 6 is a guard that never binds at W 19", () => {
  assert.equal(ROLE_NAME_MIN_CELLS, 6)
  const agents = [agent("designer", "designer", { model: { id: "kimi-only", providerID: "go" } })]
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }]),
    agents,
    models: [{ id: "kimi-only", modelID: "kimi-only", providerID: "go", name: "Kimi" }],
    providers: GO_PROVIDERS,
    members: memberSet(agents),
  }
  // W 19 rest 15 → name 6; the split applies at the first reachable width.
  const fits = dynamicPanel(sources, 19)
  assert.equal(fits.rows[0].head, " 1.desig… Go/Kimi  ")
  assert.equal(cellWidth(fits.rows[0].head), 19)
  assert.equal(roleSplit(19, true).proportional, true)
  // The rest-13 synthetic guard (W 17) is below MIN_ROW_CELLS and never renders.
  assert.equal(roleSplit(19, true).leading, 6)
})

test("C43 ROLE_MODEL_MIN_CELLS = 4 guards the model field", () => {
  assert.equal(ROLE_MODEL_MIN_CELLS, 4)
  // Fits: W 19 rest 15 → model 9, above the floor.
  assert.equal(roleSplit(19, true).model, 9)
  // The floors never bind in-domain; no reachable W gives rest < 15.
  assert.deepEqual(roleSplit(19, true), { leading: 6, model: 9, proportional: true })
})

test("C44 INSTANCE_TITLE_MIN_CELLS = 6 binds at rest 13", () => {
  assert.equal(INSTANCE_TITLE_MIN_CELLS, 6)
  const fits = instanceSplit(24, true)
  assert.equal(fits.leading, 6)
  assert.equal(fits.proportional, true)
  const floor = instanceSplit(23, true)
  assert.equal(floor.leading, INSTANCE_TITLE_CELLS)
  assert.equal(floor.proportional, false)
})

test("C45 INSTANCE_MODEL_MIN_CELLS = 4 guards the model field", () => {
  assert.equal(INSTANCE_MODEL_MIN_CELLS, 4)
  assert.equal(instanceSplit(24, true).model, 8)
  assert.deepEqual(instanceSplit(19, true), {
    leading: INSTANCE_TITLE_CELLS,
    model: 1,
    proportional: false,
  })
})

test("C46 detection is available only for an open, loaded, visible side region", () => {
  assert.deepEqual(rowWidth(35, CELL_PX, SIDE_PROBE), { W: 35, dynamic: true, rung: 3 })
  assert.equal(detectedCells({ ...SIDE_PROBE, cssWidth: 260 }, CELL_PX), 33)

  const unavailable: Array<WidthProbe | undefined> = [
    undefined,
    { ...SIDE_PROBE, loaded: false },
    { ...SIDE_PROBE, opened: false },
    { ...SIDE_PROBE, visible: false },
    { ...SIDE_PROBE, placement: "mobile" },
    { ...SIDE_PROBE, cssWidth: 0 },
    { ...SIDE_PROBE, cssWidth: Number.NaN },
  ]
  for (const probe of unavailable) {
    assert.equal(detectedCells(probe, CELL_PX), undefined)
    assert.deepEqual(rowWidth(35, CELL_PX, probe), { W: 35, dynamic: false })
  }
})

test("C47 rowWidth caps by declared width and floors at 19", () => {
  const probe = (cssWidth: number): WidthProbe => ({ ...SIDE_PROBE, cssWidth })
  // Detection can only narrow, never widen.
  assert.deepEqual(rowWidth(35, CELL_PX, probe(400)), { W: 35, dynamic: true, rung: 3 })
  assert.deepEqual(rowWidth(35, CELL_PX, probe(224)), { W: 28, dynamic: true, rung: 3 })
  // A detected 12 is floored to 19 exactly as a configured 12 is.
  assert.deepEqual(rowWidth(35, CELL_PX, probe(96)), { W: 19, dynamic: true, rung: 3 })
  assert.deepEqual(rowWidth(18, CELL_PX, undefined), { W: 19, dynamic: false })
  assert.deepEqual(rowWidth(35, CELL_PX, undefined), { W: 35, dynamic: false })
})

test("C48 role split strings: dynamic and fallback at the same and other widths", () => {
  const agents = [memberRole("coder", "explore")]
  const at = (width: number, dynamic: boolean) =>
    dynamic
      ? dynamicPanel(goSources([], agents), width).rows[0].head
      : panel(goSources([], agents), width, BODY_MAX_LINES, 0).rows[0].head

  assert.equal(at(35, true), " 1.explore      Go/Kimi K3.1 Pro   ")
  assert.equal(cellWidth(at(35, true)), 35)
  assert.equal(at(35, false), " 1.explore   Go/Kimi K3.1 Pro      ")
  assert.equal(cellWidth(at(35, false)), 35)
  assert.equal(at(50, true), " 1.explore            Go/Kimi K3.1 Pro            ")
  assert.equal(cellWidth(at(50, true)), 50)
  assert.equal(at(19, true), " 1.explo… Go/Kimi …")
  assert.equal(cellWidth(at(19, true)), 19)

  // W 40 dynamic: N 14 / M 22; the 21-cell label clips at the 20-cell text cap.
  const long = [memberRole("coder", "explore", { id: "kimi-maxx", providerID: "go" })]
  const wide = dynamicPanel(goSources([], long), 40).rows[0].head
  assert.equal(wide, " 1.explore        Go/Kimi K3.1 Pro Ma…  ")
  assert.equal(cellWidth(wide), 40)
})

test("C49 instance split strings: cap, unused title cells, and the floor", () => {
  const coder = memberRole("coder", "coder")
  const at = (width: number, dynamic: boolean) => {
    const run = child("c-1", "coder", 1_000, { title: "Inspect modules", model: GROK })
    const sources = a10Sources([run], [coder], ["c-1"], {})
    return dynamic
      ? dynamicPanel(sources, width).rows[1].head
      : panel(sources, width, BODY_MAX_LINES, 0).rows[1].head
  }

  assert.equal(at(28, true), " └ Inspec… Go/Grok 4.7 ")
  assert.equal(cellWidth(at(28, true)), 23)
  assert.equal(at(28, false), " └ Inspect… Go/Grok 4… ")
  assert.equal(cellWidth(at(28, false)), 23)
  // W 35: T caps at 8, so both paths agree.
  assert.equal(at(35, true), " └ Inspect… Go/Grok 4.7       ")
  assert.equal(at(35, true), at(35, false))
  // W 24: T 6, M 8.
  assert.equal(at(24, true), " └ Inspe… Go/Grok… ")
  assert.equal(cellWidth(at(24, true)), 19)
  // W 23: the title floor binds and the fallback fields govern.
  assert.equal(at(23, true), at(23, false))
})

test("C50 the tag rides in the derived model field, whole at M >= 10", () => {
  const agents = [agent("explore", "explore")]
  const at = (width: number, dynamic: boolean) =>
    dynamic
      ? dynamicPanel(goSources([], agents), width).rows[0].head
      : panel(goSources([], agents), width, BODY_MAX_LINES, 0).rows[0].head

  // The tag edge moved to role M 10/9: W 20 whole, W 19 clipped.
  assert.equal(at(20, true), " 1.explo… [built-in]")
  assert.equal(at(20, true).includes(BUILTIN_TAG_TEXT), true)
  assert.equal(at(19, true), " 1.explo… [built-i…")
  assert.equal(at(19, true).includes(BUILTIN_TAG_TEXT), false)
  assert.equal(at(35, true), " 1.explore      [built-in]         ")
  assert.equal(at(35, false), " 1.explore   [built-in]            ")
  // Fallback W 22: field 9 clips the tag.
  assert.equal(at(22, false), " 1.explore   [built-i…")
  assert.equal(cellWidth(at(20, true)), 20)
  assert.equal(cellWidth(at(22, false)), 22)
})

test("the §1.4 width ladder: role N/M and instance T/M", () => {
  const ladder = [
    { W: 19, role: { leading: 6, model: 9, proportional: true }, instance: { leading: 8, model: 1, proportional: false } },
    { W: 23, role: { leading: 8, model: 11, proportional: true }, instance: { leading: 8, model: 5, proportional: false } },
    { W: 24, role: { leading: 8, model: 12, proportional: true }, instance: { leading: 6, model: 8, proportional: true } },
    { W: 26, role: { leading: 9, model: 13, proportional: true }, instance: { leading: 6, model: 10, proportional: true } },
    { W: 28, role: { leading: 10, model: 14, proportional: true }, instance: { leading: 7, model: 11, proportional: true } },
    { W: 29, role: { leading: 10, model: 15, proportional: true }, instance: { leading: 8, model: 11, proportional: true } },
    { W: 35, role: { leading: 12, model: 19, proportional: true }, instance: { leading: 8, model: 17, proportional: true } },
    { W: 50, role: { leading: 18, model: 28, proportional: true }, instance: { leading: 8, model: 32, proportional: true } },
    { W: 80, role: { leading: 30, model: 46, proportional: true }, instance: { leading: 8, model: 62, proportional: true } },
  ]
  for (const row of ladder) {
    assert.deepEqual(roleSplit(row.W, true), row.role, `role at W ${row.W}`)
    assert.deepEqual(instanceSplit(row.W, true), row.instance, `instance at W ${row.W}`)
  }
})

test("T15 proportional role split at W 35 (C48)", () => {
  const agents = [memberRole("coder", "explore")]
  const head = dynamicPanel(goSources([], agents), 35).rows[0].head
  assert.equal(head, " 1.explore      Go/Kimi K3.1 Pro   ")
  assert.equal(cellWidth(head), 35)

  const fallback = panel(goSources([], agents), 35, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(fallback, " 1.explore   Go/Kimi K3.1 Pro      ")
})

test("T16 cap and narrowing (C47)", () => {
  const agents = [memberRole("coder", "explore")]
  const sources = goSources([], agents)

  const capped = rowWidth(35, CELL_PX, { ...SIDE_PROBE, cssWidth: 400 })
  assert.deepEqual(capped, { W: 35, dynamic: true, rung: 3 })
  assert.equal(dynamicPanel(sources, capped.W).rows[0].head, " 1.explore      Go/Kimi K3.1 Pro   ")

  const wider = rowWidth(40, CELL_PX, { ...SIDE_PROBE, cssWidth: 400 })
  assert.deepEqual(wider, { W: 40, dynamic: true, rung: 3 })
  assert.equal(dynamicPanel(sources, wider.W).rows[0].head, " 1.explore        Go/Kimi K3.1 Pro      ")
  assert.equal(cellWidth(dynamicPanel(sources, wider.W).rows[0].head), 40)

  const narrower = rowWidth(35, CELL_PX, { ...SIDE_PROBE, cssWidth: 224 })
  assert.deepEqual(narrower, { W: 28, dynamic: true, rung: 3 })
  assert.equal(dynamicPanel(sources, narrower.W).rows[0].head, " 1.explore    Go/Kimi K3.1 …")
  assert.equal(cellWidth(dynamicPanel(sources, narrower.W).rows[0].head), 28)
})

test("T17 tag field at W 28 and the edge (C50)", () => {
  const agents = [agent("explore", "explore")]
  const sources = goSources([], agents)
  assert.equal(
    panel(sources, 28, BODY_MAX_LINES, 0).rows[0].head,
    " 1.explore   [built-in]     ",
  )
  assert.equal(dynamicPanel(sources, 28).rows[0].head, " 1.explore    [built-in]    ")
  assert.equal(cellWidth(dynamicPanel(sources, 28).rows[0].head), 28)
  // The tag edge moved to role M 10/9: W 20 whole, W 19 clipped.
  assert.equal(dynamicPanel(sources, 20).rows[0].head, " 1.explo… [built-in]")
  assert.equal(dynamicPanel(sources, 19).rows[0].head, " 1.explo… [built-i…")
})

test("T18 proportional instance split at W 28 (C49)", () => {
  const coder = memberRole("coder", "coder")
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules", model: GROK })
  const sources = a10Sources([run], [coder], ["c-1"], {})

  assert.equal(dynamicPanel(sources, 28).rows[1].head, " └ Inspec… Go/Grok 4.7 ")
  assert.equal(
    panel(sources, 28, BODY_MAX_LINES, 0).rows[1].head,
    " └ Inspect… Go/Grok 4… ",
  )
})

test("T19 the title cap sends unused share cells to the model field (C49)", () => {
  const coder = memberRole("coder", "coder")
  const run = child("c-1", "coder", 1_000, { title: "Inspect modules", model: GROK })
  const sources = a10Sources([run], [coder], ["c-1"], {})

  const at35 = dynamicPanel(sources, 35).rows[1].head
  assert.equal(at35, " └ Inspect… Go/Grok 4.7       ")
  assert.equal(cellWidth(at35), 30)

  const at50 = dynamicPanel(sources, 50).rows[1].head
  assert.equal(at50, " └ Inspect… Go/Grok 4.7" + " ".repeat(22))
  assert.equal(cellWidth(at50), 45)
  assert.equal(at50.slice(12, 23), "Go/Grok 4.7")
  // A title field left at the uncapped share would start the label 8 cells later.
  assert.notEqual(at50.slice(12, 23), " ".repeat(8) + "Go/")
})

test("T20 role floor guard at the width floor (C42, C43, C48)", () => {
  const agents = [
    agent("designer", "designer", { model: { id: "kimi-only", providerID: "go" } }),
  ]
  const sources: Sources = {
    sessions: fakeSessions([{ id: "root" }]),
    agents,
    models: [{ id: "kimi-only", modelID: "kimi-only", providerID: "go", name: "Kimi" }],
    providers: GO_PROVIDERS,
    members: memberSet(agents),
  }
  assert.deepEqual(roleSplit(19, true), { leading: 6, model: 9, proportional: true })
  const dynamic = dynamicPanel(sources, 19).rows[0].head
  assert.equal(dynamic, " 1.desig… Go/Kimi  ")
  assert.equal(cellWidth(dynamic), 19)
  // The pre-A.14 floor rule would have selected the fallback here.
  assert.notEqual(dynamic, " 1.designer  Go/Ki…")

  const fallback = panel(sources, 19, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(fallback, " 1.designer  Go/Ki…")
  assert.equal(cellWidth(fallback), 19)
})

test("T21 a live width change rebuilds rows and nothing else", () => {
  const NOW = 100_000
  const coder = memberRole("coder", "coder")
  const active = child("a-1", "coder", 1_000, { title: "Active", model: GROK })
  const grace = child("g-1", "coder", 2_000, {
    title: "Broke",
    outcome: "failed",
    time: { created: 2_000, updated: NOW - 29_999 },
  })
  const sources = a10Sources([active, grace], [coder], ["a-1"], {
    "a-1": [assistant(50, 0, 1_000)],
  })

  const at35 = dynamicPanel(sources, 35, NOW)
  const at50 = dynamicPanel(sources, 50, NOW)

  for (const view of [at35, at50]) {
    assert.equal(view.working, 1)
    assert.equal(view.total, 1)
    assert.equal(view.more, 0)
    assert.deepEqual(
      view.rows.map((row) => row.state),
      ["active", "active", "grace"],
    )
    assert.deepEqual(
      view.rows.map((row) => row.filled),
      [undefined, 3, 0],
    )
    // A.14: the role row has no tps; only the active instance does.
    assert.equal(view.rows[0].tps, undefined)
    assert.equal(view.rows[1].tps, 50)
    assert.equal(view.rows[2].tps, undefined)
    assert.equal(view.rows[0].head.startsWith(" 1.coder"), true)
  }

  assert.equal(cellWidth(at35.rows[0].head), 35)
  assert.equal(cellWidth(at35.rows[1].head), 30)
  assert.equal(cellWidth(at50.rows[0].head), 50)
  assert.equal(cellWidth(at50.rows[1].head), 45)
  assert.equal(cellWidth(at50.rows[1].head) + BAR_CELLS, 50)
})

test("T22 every unavailable probe yields the configured-width fallback (C46)", () => {
  const agents = [memberRole("coder", "explore")]
  const sources = goSources([], agents)
  // The TUI resolves `usePanel` once at setup and invokes that accessor per
  // pass through `resolveFrame()` inside the guarded memo (§1.4); these probes
  // are what it passes on.
  const unavailable: Array<WidthProbe | undefined> = [
    undefined,
    { ...SIDE_PROBE, loaded: false },
    { ...SIDE_PROBE, opened: false },
    { ...SIDE_PROBE, visible: false },
    { ...SIDE_PROBE, placement: "mobile" },
    { ...SIDE_PROBE, cssWidth: 0 },
    { ...SIDE_PROBE, cssWidth: Number.NaN },
  ]
  for (const probe of unavailable) {
    const width = rowWidth(35, CELL_PX, probe)
    assert.equal(width.dynamic, false)
    assert.equal(width.W, 35)
    assert.equal(
      panel(sources, width.W, BODY_MAX_LINES, 0, GRACE_MS, width.dynamic).rows[0].head,
      " 1.explore   Go/Kimi K3.1 Pro      ",
    )
  }

  const available = rowWidth(35, CELL_PX, SIDE_PROBE)
  assert.equal(available.dynamic, true)
  assert.equal(
    panel(sources, available.W, BODY_MAX_LINES, 0, GRACE_MS, available.dynamic).rows[0]
      .head,
    " 1.explore      Go/Kimi K3.1 Pro   ",
  )
})

test("T23 the name budget is the full proportional field (C5, C48, F31)", () => {
  const agents = [memberRole("coder", "design-review")]

  const dynamic = dynamicPanel(goSources([], agents), 35).rows[0].head
  assert.equal(dynamic, " 1.design-revi… Go/Kimi K3.1 Pro   ")
  assert.equal(cellWidth(dynamic), 35)

  const fallback = panel(goSources([], agents), 35, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(fallback, " 1.design-r… Go/Kimi K3.1 Pro      ")
  assert.equal(cellWidth(fallback), 35)

  const wide = dynamicPanel(goSources([], agents), 50).rows[0].head
  assert.equal(wide, " 1.design-review      Go/Kimi K3.1 Pro            ")
  assert.equal(wide.slice(3, 21), "design-review     ")
  assert.equal(cellWidth(wide), 50)
  // A 9-cell name clip would underfill the dynamic head.
  assert.notEqual(dynamic, " 1.design-r… Go/Kimi K3.1 Pro   ")
})

test("T4 dynamic twin: a 10-cell built-in name fills the N=10 field beside the tag", () => {
  const agents = [agent("explore", "1234567890")]
  const sources = goSources([], agents)

  const dynamic = dynamicPanel(sources, 35).rows[0].head
  assert.equal(dynamic, " 1.1234567890   [built-in]         ")
  assert.equal(cellWidth(dynamic), 35)
  assert.equal(dynamic.slice(3, 15), "1234567890  ")
  assert.equal(dynamic.includes(BUILTIN_TAG_TEXT), true)

  // Does not fit: the fallback path clips the name to its 9-cell field.
  const fallback = panel(sources, 35, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(fallback, " 1.12345678… [built-in]            ")
  assert.equal(cellWidth(fallback), 35)
  assert.notEqual(dynamic, fallback)
  // A dynamic name budget miscounted as 9 would render a 32-cell head.
  assert.equal(cellWidth(" 1.12345678… [built-in]         "), 32)
  assert.notEqual(dynamic, " 1.12345678… [built-in]         ")
})

test("C5 dynamic twin: a 10-cell name renders whole in the N=12 field", () => {
  const fits = [agent("coder", "1234567890")]
  const dynamic = dynamicPanel(goSources([], fits), 35).rows[0].head
  assert.equal(dynamic, " 1.1234567890" + " ".repeat(22))
  assert.equal(cellWidth(dynamic), 35)
  assert.equal(dynamic.slice(3, 15), "1234567890  ")

  const fallback = panel(goSources([], fits), 35, BODY_MAX_LINES, 0).rows[0].head
  assert.equal(fallback, " 1.12345678…" + " ".repeat(23))
  assert.equal(cellWidth(fallback), 35)

  // Does not fit on the dynamic path: a 13-cell name clips to the 12-cell field.
  const long = [agent("coder", "design-review")]
  const clipped = dynamicPanel(goSources([], long), 35).rows[0].head
  assert.equal(clipped, " 1.design-revi…" + " ".repeat(20))
  assert.equal(cellWidth(clipped), 35)
  assert.equal(clipped.slice(3, 15), "design-revi…")
})

/* ------------------------------------------------------------------ */
/* A.12 three-rung width: C51-C53 and scenarios T24-T25, exact values. */
/* ------------------------------------------------------------------ */

/** Rung 2's divisor: 1600 device pixels over 100 terminal columns. */
const RUNG2_METRICS: RuntimeMetrics = {
  resolutionWidth: 1600,
  rendererColumns: 100,
}

test("C51 rung 1 accepts a strictly wider box and falls through on equality or overflow", () => {
  const probe = { ...SIDE_PROBE, cssWidth: 280 }

  // Fits: a strictly wider ancestor is the authoritative cell count.
  assert.deepEqual(selectCells(probe, { layoutCells: 40 }, CELL_PX), { cells: 40, rung: 1 })
  // The one-cell strict edge.
  assert.deepEqual(
    selectCells(probe, { layoutCells: 36, boxCells: 36, rowsCells: 35 }, CELL_PX),
    { cells: 36, rung: 1 },
  )

  // Does not fit: equality is not authority; rows wider than the box. The host
  // projects both to `layoutCells: undefined`, which falls to the next rung.
  assert.deepEqual(
    selectCells(probe, { layoutCells: undefined, boxCells: 35, rowsCells: 35 }, CELL_PX),
    { cells: 35, rung: 3 },
  )
  assert.deepEqual(
    selectCells(probe, { layoutCells: undefined, boxCells: 30, rowsCells: 35 }, CELL_PX),
    { cells: 35, rung: 3 },
  )

  // A non-positive or non-finite ancestor width is never authority.
  for (const layoutCells of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(
      selectCells(probe, { layoutCells, boxCells: layoutCells, rowsCells: 35 }, CELL_PX),
      { cells: 35, rung: 3 },
      `layoutCells ${layoutCells}`,
    )
  }

  // C47 carries the strict win into W and the record.
  assert.deepEqual(
    rowWidth(40, CELL_PX, probe, { layoutCells: 36, boxCells: 36, rowsCells: 35 }),
    { W: 36, dynamic: true, rung: 1, accepted: 36 },
  )
})

test("C52 runtimeCellPx is resolution pixels over renderer columns, both positive", () => {
  // Fits: the divisor is measured, never assumed.
  assert.equal(runtimeCellPx({ resolutionWidth: 1600, rendererColumns: 200 }), 8)
  assert.equal(runtimeCellPx({ resolutionWidth: 1000, rendererColumns: 120 }), 1000 / 120)
  assert.deepEqual(
    selectCells(
      { ...SIDE_PROBE, cssWidth: 280 },
      { resolutionWidth: 1600, rendererColumns: 200 },
      CELL_PX,
    ),
    { cells: 35, rung: 2 },
  )
  assert.deepEqual(
    selectCells(
      { ...SIDE_PROBE, cssWidth: 250 },
      { resolutionWidth: 1000, rendererColumns: 120 },
      CELL_PX,
    ),
    { cells: 30, rung: 2 },
  )

  // Does not fit: no metrics, no pixel resolution, a zero or non-finite side.
  const unavailable: Array<RuntimeMetrics | undefined> = [
    undefined,
    {},
    { resolutionWidth: undefined, rendererColumns: 100 },
    { resolutionWidth: 1600, rendererColumns: 0 },
    { resolutionWidth: 0, rendererColumns: 100 },
    { resolutionWidth: Number.NaN, rendererColumns: 100 },
    { resolutionWidth: 1600, rendererColumns: Number.NaN },
    { resolutionWidth: Number.POSITIVE_INFINITY, rendererColumns: 100 },
  ]
  for (const metrics of unavailable) {
    assert.equal(runtimeCellPx(metrics), undefined)
    // Rung 2 skips; the css width still reaches rung 3.
    assert.deepEqual(
      selectCells({ ...SIDE_PROBE, cssWidth: 280 }, metrics, CELL_PX),
      { cells: 35, rung: 3 },
    )
  }
})

test("C53 stable box keeps only a record written in this activation", () => {
  const probe = { ...SIDE_PROBE, cssWidth: 360 }

  // Fits: rows, box and the record agree; rung 1 keeps the adopted width and
  // does not consult rung 2 even though it would say 23.
  assert.deepEqual(
    rowWidth(40, CELL_PX, probe, { boxCells: 40, rowsCells: 40, ...RUNG2_METRICS }, 40),
    { W: 40, dynamic: true, rung: 1, accepted: 40 },
  )
  // The stable box reads `boxCells`, not `layoutCells`: no strict win needed.
  assert.deepEqual(
    rowWidth(40, CELL_PX, probe, { boxCells: 40, rowsCells: 40 }, 40),
    { W: 40, dynamic: true, rung: 1, accepted: 40 },
  )

  // Does not fit: no record, a stale record, a narrower box, or failed gates.
  const noRecord = rowWidth(40, CELL_PX, probe, {
    boxCells: 40,
    rowsCells: 40,
    ...RUNG2_METRICS,
  })
  assert.deepEqual(noRecord, { W: 23, dynamic: true, rung: 2 })
  assert.equal(noRecord.accepted, undefined)

  const stale = rowWidth(40, CELL_PX, probe, {
    boxCells: 40,
    rowsCells: 40,
    ...RUNG2_METRICS,
  }, 35)
  assert.deepEqual(stale, { W: 23, dynamic: true, rung: 2 })
  assert.equal(stale.accepted, undefined)

  const shrink = rowWidth(40, CELL_PX, probe, {
    boxCells: 30,
    rowsCells: 35,
    ...RUNG2_METRICS,
  }, 40)
  assert.deepEqual(shrink, { W: 23, dynamic: true, rung: 2 })
  assert.equal(shrink.accepted, undefined)

  const closed = rowWidth(
    40,
    CELL_PX,
    { ...probe, loaded: false },
    { boxCells: 40, rowsCells: 40 },
    40,
  )
  assert.deepEqual(closed, { W: 40, dynamic: false })
  assert.equal(closed.accepted, undefined)
})

test("T24 rung 1 wins, then the cap, the floor, and the dampener (C51, C46, C47, C53)", () => {
  const probe = { ...SIDE_PROBE, cssWidth: 360 }
  const agents = [memberRole("coder", "explore")]
  const sources = goSources([], agents)

  // The slot box is 50, the configured width caps it at 40.
  assert.deepEqual(selectCells(probe, { layoutCells: 50 }, CELL_PX), { cells: 50, rung: 1 })
  assert.deepEqual(
    rowWidth(40, CELL_PX, probe, { layoutCells: 50 }),
    { W: 40, dynamic: true, rung: 1, accepted: 40 },
  )
  assert.equal(
    dynamicPanel(sources, 40).rows[0].head,
    " 1.explore        Go/Kimi K3.1 Pro      ",
  )

  // The strict edge: A.width 36 vs rows 35 is the smallest accepted ancestor.
  assert.deepEqual(
    rowWidth(40, CELL_PX, probe, { layoutCells: 36, boxCells: 36, rowsCells: 35 }),
    { W: 36, dynamic: true, rung: 1, accepted: 36 },
  )

  // A narrower box narrows the row.
  assert.deepEqual(
    rowWidth(40, CELL_PX, probe, { layoutCells: 28 }),
    { W: 28, dynamic: true, rung: 1, accepted: 28 },
  )
  assert.equal(
    dynamicPanel(sources, 28).rows[0].head,
    " 1.explore    Go/Kimi K3.1 …",
  )

  // The floor adopts 19, and the record is the adopted width (19, not 12).
  assert.deepEqual(
    rowWidth(40, CELL_PX, probe, { layoutCells: 12 }),
    { W: 19, dynamic: true, rung: 1, accepted: 19 },
  )

  // Dampener, two passes, same result: pass 1 wins rung 1 and records 40.
  const pass1 = rowWidth(
    40,
    CELL_PX,
    probe,
    { layoutCells: 40, boxCells: 40, rowsCells: 35, ...RUNG2_METRICS },
    undefined,
  )
  assert.deepEqual(pass1, { W: 40, dynamic: true, rung: 1, accepted: 40 })
  // Pass 2: the box now equals the rows, so no strict win; the record keeps it.
  const pass2 = rowWidth(
    40,
    CELL_PX,
    probe,
    { boxCells: 40, rowsCells: 40, ...RUNG2_METRICS },
    pass1.accepted,
  )
  assert.deepEqual(pass2, { W: 40, dynamic: true, rung: 1, accepted: 40 })

  // A stale record (not the rows' width) falls to rung 2 and clears.
  const stale = rowWidth(
    40,
    CELL_PX,
    probe,
    { boxCells: 40, rowsCells: 40, ...RUNG2_METRICS },
    35,
  )
  assert.deepEqual(stale, { W: 23, dynamic: true, rung: 2 })
  assert.equal(stale.accepted, undefined)

  // Shrink clears: a narrower box never wins and never keeps the record.
  const shrink = rowWidth(
    40,
    CELL_PX,
    probe,
    { boxCells: 30, rowsCells: 35, ...RUNG2_METRICS },
    40,
  )
  assert.deepEqual(shrink, { W: 23, dynamic: true, rung: 2 })
  assert.equal(shrink.accepted, undefined)

  // Equality without a record invents nothing: it falls to rung 2.
  const equalNoRecord = rowWidth(
    40,
    CELL_PX,
    probe,
    { boxCells: 35, rowsCells: 35, ...RUNG2_METRICS },
    undefined,
  )
  assert.deepEqual(equalNoRecord, { W: 23, dynamic: true, rung: 2 })
  assert.equal(equalNoRecord.accepted, undefined)

  // Provenance: `rowsCells` is P.width, never A.width. Rows shrank to 35 in an
  // unchanged 40-cell box; an implementation reading rowsCells from A.width
  // would see a stable box and wrongly keep 40.
  const rowsShrank = rowWidth(
    40,
    CELL_PX,
    probe,
    { boxCells: 40, rowsCells: 35, ...RUNG2_METRICS },
    40,
  )
  assert.deepEqual(rowsShrank, { W: 23, dynamic: true, rung: 2 })
  assert.equal(rowsShrank.accepted, undefined)

  // Ambiguity falls through to rung 3 with the T15 probe.
  assert.deepEqual(
    selectCells(SIDE_PROBE, { layoutCells: undefined, boxCells: 30, rowsCells: 35 }, CELL_PX),
    { cells: 35, rung: 3 },
  )
  assert.deepEqual(
    rowWidth(40, CELL_PX, SIDE_PROBE, { boxCells: 30, rowsCells: 35 }),
    { W: 35, dynamic: true, rung: 3 },
  )
  assert.equal(
    dynamicPanel(sources, 35).rows[0].head,
    " 1.explore      Go/Kimi K3.1 Pro   ",
  )

  // Rung 1 is asked before rung 2 at the same input.
  assert.deepEqual(
    selectCells(
      { ...SIDE_PROBE, cssWidth: 280 },
      { layoutCells: 40, resolutionWidth: 1600, rendererColumns: 200 },
      CELL_PX,
    ),
    { cells: 40, rung: 1 },
  )
})

test("T25 rung 2 versus rung 3, and which rung reads the option (C52, C46, C37)", () => {
  const probe = { ...SIDE_PROBE, cssWidth: 360 }

  // 360 / 16 = 22.5 rounds half-up to 23.
  assert.deepEqual(
    selectCells(probe, { resolutionWidth: 1600, rendererColumns: 100 }, CELL_PX),
    { cells: 23, rung: 2 },
  )
  const rung2 = rowWidth(50, CELL_PX, probe, {
    resolutionWidth: 1600,
    rendererColumns: 100,
  })
  assert.deepEqual(rung2, { W: 23, dynamic: true, rung: 2 })
  assert.equal(rung2.accepted, undefined)

  // No pixel resolution: rung 3 with the option's default 8.
  assert.deepEqual(
    rowWidth(50, CELL_PX, probe, { resolutionWidth: undefined, rendererColumns: 100 }),
    { W: 45, dynamic: true, rung: 3 },
  )

  // Option 10 with the resolution present: rung 2 never reads it.
  assert.deepEqual(
    rowWidth(50, 10, probe, { resolutionWidth: 1600, rendererColumns: 100 }),
    { W: 23, dynamic: true, rung: 2 },
  )
  // The same input without a resolution: rung 3 reads the option, 360 / 10 = 36.
  assert.deepEqual(
    rowWidth(50, 10, probe, { resolutionWidth: undefined, rendererColumns: 100 }),
    { W: 36, dynamic: true, rung: 3 },
  )

  // A zero column count skips rung 2 (no Infinity/NaN cell count).
  assert.deepEqual(
    rowWidth(50, CELL_PX, probe, { resolutionWidth: 1600, rendererColumns: 0 }),
    { W: 45, dynamic: true, rung: 3 },
  )
})

/* ------------------------------------------------------------------ */
/* A.16 project-wide scope: T46-T54, exact values.                     */
/* ------------------------------------------------------------------ */

/**
 * A.16: a session of the fixture project with an explicit title and creation
 * time. `parentID`, `agent`, `projectID`, `outcome` and `time` overrides are
 * always stated by the scenario that needs them.
 */
function teamSession(id: string, created: number, extra: Partial<SessionInfo> = {}): SessionInfo {
  return { id, projectID: FIXTURE_PROJECT_ID, title: id, time: { created }, ...extra }
}

test("T46 another tab of the active project is in; another project is out (R14)", () => {
  // The live coder definition carries the same model as the snapshot, so R8
  // step 2 resolves each child to the baseline and A.10 omits both model cells.
  const coder = agent("coder", "coder", { model: KIMI })
  const sources: Sources = {
    sessions: fakeSessions(
      [
        teamSession("R1", 10),
        teamSession("a", 20, { parentID: "R1", agent: "coder", title: "Inspect modules" }),
        teamSession("R2", 30),
        teamSession("b", 40, { parentID: "R2", agent: "coder", title: "Audit" }),
        teamSession("R3", 45, { projectID: "p2" }),
        teamSession("x", 50, { parentID: "R3", projectID: "p2", agent: "coder", title: "Other" }),
      ],
      ["a", "b", "x"],
      {
        a: [assistant(50, 0, 1_000)],
        b: [assistant(50, 0, 1_000)],
        x: [assistant(50, 0, 1_000)],
      },
    ),
    agents: [coder],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    viewedSessionID: "a",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.equal(view.total, 1)
  assert.equal(view.more, 0)
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      absorbedHead("Inspect modules", DEFAULT_WIDTH, "├"),
      absorbedHead("Audit"),
    ],
  )
  assert.deepEqual(
    view.rows.map((row) => row.filled),
    [undefined, 3, 3],
  )
  // A tab scope would see only `a`, which would then be the last instance
  // (glyph `└`); the project filter must not add `x` as a third instance.
  assert.notEqual(view.rows[1].head, absorbedHead("Inspect modules"))
  assert.equal(view.rows.some((row) => row.head.includes("Other")), false)
})

test("T47 archived sessions are out, even at time.archived = 0 (R14)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const sources: Sources = {
    sessions: fakeSessions(
      [
        teamSession("R1", 1),
        teamSession("a", 10, { parentID: "R1", agent: "coder", title: "Audit" }),
        teamSession("z", 5, {
          parentID: "R1",
          agent: "coder",
          title: "Gone",
          time: { created: 5, archived: 0 },
        }),
      ],
      ["a", "z"],
      { a: [assistant(50, 0, 1_000)], z: [assistant(50, 0, 1_000)] },
    ),
    agents: [coder],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    viewedSessionID: "a",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [" 1.coder     Go/Kimi K3.1 Pro      ", absorbedHead("Audit")],
  )
  // A truthiness check would keep `z` (archived 0), ordered first at created 5.
  assert.equal(view.rows.some((row) => row.head.includes("Gone")), false)
  assert.equal(view.rows.length, 2)

  // Other side: only the archived session. The project resolves from the
  // location, never from the archived session, so the panel is the idle role.
  const onlyArchived: Sources = {
    sessions: fakeSessions([
      teamSession("z", 5, {
        parentID: "R1",
        agent: "coder",
        title: "Gone",
        time: { created: 5, archived: 0 },
      }),
    ]),
    agents: [coder],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    locationDirectory: "D:\\work\\app",
    projects: [{ id: FIXTURE_PROJECT_ID, canonical: "D:\\work\\app" }],
  }
  const idle = panel(onlyArchived, 35, BODY_MAX_LINES, 0)
  assert.equal(idle.working, 0)
  assert.equal(idle.total, 1)
  assert.deepEqual(idle.rows.map((row) => row.head), [" 1.coder     Go/Kimi K3.1 Pro      "])
})

test("T48 a parent session is an instance (R15 supersedes A.16's parent exclusion)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const sources: Sources = {
    sessions: fakeSessions(
      [
        teamSession("R1", 10, { agent: "coder", title: "Root task" }),
        teamSession("a", 20, { parentID: "R1", agent: "coder", title: "Audit" }),
      ],
      ["R1", "a"],
      { a: [assistant(50, 0, 1_000)] },
    ),
    agents: [coder],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    viewedSessionID: "R1",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.equal(view.rows.length, 3)
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      absorbedHead("Root task", DEFAULT_WIDTH, "├"),
      absorbedHead("Audit"),
    ],
  )
  assert.equal(view.rows[1].head, " ├ Root task" + " ".repeat(18))
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 0, 3])
  // The A.16 parentID check would emit only the Audit row, with └.
  assert.notEqual(view.rows[1].head, absorbedHead("Root task"))
})

test("T49 active project id: viewed session, location match, unresolved (R14, F42)", () => {
  // The live coder definition carries KIMI, so both children resolve to the
  // snapshot baseline and their model cells are omitted.
  const coder = agent("coder", "coder", { model: KIMI })
  const sessions = [
    teamSession("a", 10, { parentID: "R1", agent: "coder", title: "Audit" }),
    teamSession("y", 20, { parentID: "R2", projectID: "p2", agent: "coder", title: "Other" }),
  ]
  const projects = [
    { id: "p1", canonical: "D:\\work\\app" },
    { id: "p2", canonical: "D:\\work\\other" },
  ]
  const base = (extra: Partial<Sources>): Sources => ({
    sessions: fakeSessions(sessions, ["a", "y"], {
      a: [assistant(50, 0, 1_000)],
      y: [assistant(50, 0, 1_000)],
    }),
    agents: [coder],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    ...extra,
  })

  // The viewed session wins over a location that maps elsewhere.
  const viewed = panel(
    base({ viewedSessionID: "a", locationDirectory: "D:\\work\\other", projects }),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.equal(viewed.working, 1)
  assert.deepEqual(
    viewed.rows.map((row) => row.head),
    [" 1.coder     Go/Kimi K3.1 Pro      ", absorbedHead("Audit")],
  )

  // No viewed id: the longest path-boundary prefix of the location.
  const prefix = panel(base({ locationDirectory: "D:\\work\\app\\packages\\ui", projects }), 35, BODY_MAX_LINES, 0)
  assert.deepEqual(prefix.rows.map((row) => row.head), viewed.rows.map((row) => row.head))

  // Exact canonical match.
  const exact = panel(base({ locationDirectory: "D:\\work\\other", projects }), 35, BODY_MAX_LINES, 0)
  assert.deepEqual(
    exact.rows.map((row) => row.head),
    [" 1.coder     Go/Kimi K3.1 Pro      ", absorbedHead("Other")],
  )

  // Path boundary: `application` is not inside `app`, so nothing resolves.
  const boundary = panel(base({ locationDirectory: "D:\\work\\application", projects }), 35, BODY_MAX_LINES, 0)
  assert.equal(boundary.working, 0)
  assert.equal(boundary.total, 1)
  assert.deepEqual(boundary.rows.map((row) => row.head), [" 1.coder     Go/Kimi K3.1 Pro      "])

  // Unresolved never widens: both running sessions stay invisible.
  const unresolved = base({ locationDirectory: "D:\\elsewhere", projects })
  assert.deepEqual(
    panel(unresolved, 35, BODY_MAX_LINES, 0).rows.map((row) => row.head),
    [" 1.coder     Go/Kimi K3.1 Pro      "],
  )
  assert.deepEqual(collect(unresolved), [])

  // Called directly (F42/R3): a trailing separator is stripped, and a missing
  // project list leaves the pure layer total instead of throwing.
  assert.equal(activeProjectID(base({ locationDirectory: "D:\\work\\other\\", projects })), "p2")
  assert.equal(activeProjectID(base({ locationDirectory: "D:\\work\\app" })), undefined)

  // A stale viewed id falls through to the location instead of hiding.
  const stale = panel(
    base({ viewedSessionID: "ghost", locationDirectory: "D:\\work\\other", projects }),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.deepEqual(stale.rows.map((row) => row.head), exact.rows.map((row) => row.head))

  // Longest prefix wins, not the first match: p3 has no session.
  const nested = [
    { id: "p3", canonical: "D:\\work" },
    { id: "p1", canonical: "D:\\work\\app" },
  ]
  const longest = panel(
    base({ locationDirectory: "D:\\work\\app\\packages\\ui", projects: nested }),
    35,
    BODY_MAX_LINES,
    0,
  )
  assert.deepEqual(longest.rows.map((row) => row.head), viewed.rows.map((row) => row.head))
})

test("T50 a grace instance from another tab keeps its row (R14)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const T = 100_000
  const sources: Sources = {
    sessions: fakeSessions(
      [
        teamSession("R1", 5),
        teamSession("a", 10, { parentID: "R1", agent: "coder", title: "Work" }),
        teamSession("R2", 15),
        teamSession("g", 20, {
          parentID: "R2",
          agent: "coder",
          title: "Broken",
          outcome: "failed",
          time: { created: 20, updated: T },
        }),
        teamSession("R3", 25, { projectID: "p2" }),
        teamSession("h", 30, {
          parentID: "R3",
          projectID: "p2",
          agent: "coder",
          title: "Foreign",
          outcome: "failed",
          time: { created: 30, updated: T },
        }),
      ],
      ["a"],
      { a: [assistant(50, 0, 1_000)] },
    ),
    agents: [coder],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    viewedSessionID: "a",
  }

  const inside = panel(sources, 35, BODY_MAX_LINES, T + 29_999)
  assert.equal(inside.working, 1)
  assert.deepEqual(
    inside.rows.map((row) => row.state),
    ["active", "active", "grace"],
  )
  assert.deepEqual(
    inside.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      " ├ Work" + " ".repeat(23),
      " └ Broken" + " ".repeat(21),
    ],
  )
  assert.deepEqual(
    inside.rows.map((row) => row.filled),
    [undefined, 3, 0],
  )
  // `h` is another project's grace session: no second grace row.
  assert.equal(inside.rows.length, 3)

  const folded = panel(sources, 35, BODY_MAX_LINES, T + 30_000)
  assert.deepEqual(
    folded.rows.map((row) => row.head),
    [" 1.coder     Go/Kimi K3.1 Pro      ", " └ Work" + " ".repeat(23)],
  )
})

test("T51 overflow runs over instances spread across tabs (R14, R7)", () => {
  // Both live definitions carry their snapshot models, so every child's label
  // equals its role baseline and the model cells are omitted.
  const coder = agent("coder", "coder", { model: KIMI })
  const designer = agent("designer", "designer", { model: { id: "kimi-only", providerID: "go" } })
  const sessions = [
    teamSession("R1", 1),
    teamSession("R2", 2),
    teamSession("A1", 10, { parentID: "R1", agent: "coder", title: "A1" }),
    teamSession("B1", 15, { parentID: "R1", agent: "designer", title: "B1" }),
    teamSession("A2", 20, { parentID: "R2", agent: "coder", title: "A2" }),
    teamSession("B2", 25, { parentID: "R2", agent: "designer", title: "B2" }),
    teamSession("A3", 30, { parentID: "R1", agent: "coder", title: "A3" }),
    teamSession("B3", 35, { parentID: "R1", agent: "designer", title: "B3" }),
    teamSession("A4", 40, { parentID: "R2", agent: "coder", title: "A4" }),
    teamSession("B4", 45, { parentID: "R2", agent: "designer", title: "B4" }),
    teamSession("A5", 50, { parentID: "R1", agent: "coder", title: "A5" }),
  ]
  const running = sessions.filter((session) => session.agent !== undefined).map((session) => session.id)
  const sources: Sources = {
    sessions: fakeSessions(sessions, running),
    agents: [coder, designer],
    models: [...GO_MODELS, { id: "kimi-only", modelID: "kimi-only", providerID: "go", name: "Kimi" }],
    providers: GO_PROVIDERS,
    members: memberSet([coder, designer]),
    viewedSessionID: "A1",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 2)
  assert.equal(view.total, 2)
  // coder (oldest 10) fits with 6 lines; designer (oldest 15) needs 5 more and
  // folds whole.
  assert.equal(view.more, 5)
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      " ├ A1" + " ".repeat(25),
      " ├ A2" + " ".repeat(25),
      " ├ A3" + " ".repeat(25),
      " ├ A4" + " ".repeat(25),
      " └ A5" + " ".repeat(25),
    ],
  )
})

test("T52 compact counts project-wide (R14)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const sources: Sources = {
    sessions: fakeSessions(
      [
        teamSession("a1", 10, { parentID: "R1", agent: "coder", title: "A1" }),
        teamSession("a2", 20, { parentID: "R1", agent: "coder", title: "A2" }),
        teamSession("b1", 30, { parentID: "R2", agent: "coder", title: "B1" }),
        teamSession("x1", 40, { parentID: "R3", projectID: "p2", agent: "coder", title: "Other" }),
        teamSession("z", 5, {
          parentID: "R1",
          agent: "coder",
          title: "Zed",
          time: { created: 5, archived: 0 },
        }),
      ],
      ["a1", "a2", "b1", "x1", "z"],
    ),
    agents: [coder],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    viewedSessionID: "a1",
  }

  // Host order, not creation order.
  assert.deepEqual(
    collect(sources).map((row) => row.sessionID),
    ["a1", "a2", "b1"],
  )
  // `total = 1` > 0, so compact renders `sub 3`.
  assert.equal(panel(sources, 35, BODY_MAX_LINES, 0).total, 1)
  assert.equal(collect(sources).length, 3)

  // Every wrong scope has a different count: tab 2, no project filter 5,
  // project filter without the archived exclusion 4, unresolved 0.
  assert.notEqual(collect(sources).length, 2)
  assert.notEqual(collect(sources).length, 5)
  assert.notEqual(collect(sources).length, 4)
  assert.deepEqual(collect({ ...sources, viewedSessionID: undefined }), [])
})

test("T53 the picker lists the project-wide running set (R9, R14)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const helper = agent("helper", "helper")
  const sources: Sources = {
    sessions: fakeSessions(
      [
        teamSession("a1", 10, { parentID: "R1", agent: "coder", title: "A1" }),
        teamSession("a2", 20, { parentID: "R1", agent: "coder", title: "A2" }),
        teamSession("b1", 30, { parentID: "R2", agent: "coder", title: "B1" }),
        teamSession("x1", 40, { parentID: "R3", projectID: "p2", agent: "coder", title: "Other" }),
        teamSession("z", 5, {
          parentID: "R1",
          agent: "coder",
          title: "Zed",
          time: { created: 5, archived: 0 },
        }),
        teamSession("h1", 50, { parentID: "R2", agent: "helper", title: "H1" }),
      ],
      ["a1", "a2", "b1", "x1", "z", "h1"],
    ),
    agents: [coder, helper],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    viewedSessionID: "a1",
  }

  const rows = collect(sources)
  assert.deepEqual(
    rows.map((row) => row.sessionID),
    ["a1", "a2", "b1", "h1"],
  )

  // The panel shows a1/a2/b1 under coder and h1 under helper's temporary row
  // (R15); each is openable from the picker.
  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      " ├ A1" + " ".repeat(25),
      " ├ A2" + " ".repeat(25),
      " └ B1" + " ".repeat(25),
      " 2.helper" + " ".repeat(26),
      " └ H1" + " ".repeat(25),
    ],
  )
  for (const id of ["a1", "a2", "b1"]) {
    assert.equal(rows.some((row) => row.sessionID === id), true)
  }

  // No member filter: the non-member helper stays listed and searchable.
  assert.deepEqual(
    filterRows(rows, "helper").map((row) => row.sessionID),
    ["h1"],
  )
  // x1 is another project's: its title never reaches the picker.
  assert.deepEqual(filterRows(rows, "Other"), [])
})

test("T54 a temporary built-in row materialised by another tab (R14)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const general = agent("general", "general", { model: GROK })
  const sources: Sources = {
    sessions: fakeSessions(
      [
        teamSession("R1", 1),
        teamSession("R2", 2),
        teamSession("g", 10, { parentID: "R2", agent: "general", title: "Audit" }),
      ],
      ["g"],
      { g: [assistant(50, 0, 1_000)] },
    ),
    agents: [coder, general],
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet([coder]),
    viewedSessionID: "R1",
  }

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  // R15: the temporary general row does not count in N.
  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  // The instance resolves the live definition model, which is also the
  // temporary row's baseline, so the model cell is omitted.
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.general   [built-in]            ",
      absorbedHead("Audit"),
      " 2.coder     Go/Kimi K3.1 Pro      ",
    ],
  )
  assert.deepEqual(
    view.rows.map((row) => row.filled),
    [undefined, 3, undefined],
  )
})

/* ------------------------------------------------------------------ */
/* A.17 agent-centric scenarios: T55-T63, exact values.                */
/* ------------------------------------------------------------------ */

/** The Go catalog plus the Kimi-only entry the A.17 role heads quote. */
const A17_MODELS = [
  ...GO_MODELS,
  { id: "kimi-only", modelID: "kimi-only", providerID: "go", name: "Kimi" },
]

/** A.17 sources: charter snapshot, explicit viewed session, Go catalog. */
function a17Sources(
  sessions: SessionInfo[],
  agents: AgentInfo[],
  running: string[],
  members: MemberSet,
  viewedSessionID: string,
  messages: Record<string, ReadonlyArray<TestMessage>> = {},
): Sources {
  return {
    sessions: fakeSessions(sessions, running, messages),
    agents,
    models: A17_MODELS,
    providers: GO_PROVIDERS,
    members,
    viewedSessionID,
  }
}

test("T55 a built-in main agent gets a temporary row and counts in neither N nor M", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const build = agent("build", "build", { mode: "primary" })
  const r = teamSession("r", 10, { agent: "build", title: "Fix the build", model: GROK })
  const sources = a17Sources([r], [coder, build], ["r"], memberSet([coder]), "r", {
    r: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "0/1")
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.build     [built-in]            ",
      " └ Fix the… Go/Grok 4.7       ",
      " 2.coder     Go/Kimi K3.1 Pro      ",
    ],
  )
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, undefined])
  assert.equal(view.rows[0].state, "active")
  assert.equal(view.rows[1].state, "active")
  assert.equal(view.rows[2].state, "idle")

  // The picker row for the main-agent session is ordinary: its own ref wins (R8).
  const picker = collect(sources)
  assert.equal(picker.length, 1)
  assert.equal(picker[0].sessionID, "r")
  assert.equal(picker[0].agent, "build")
  assert.equal(picker[0].model, "OpenCode Go/Grok 4.7")
  assert.equal(picker[0].title, "Fix the build")
})

test("T56 a non-built-in main agent prints no model text; its instance shows its model", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const plan = agent("plan", "plan", { mode: "primary", model: KIMI })
  const r = teamSession("r", 10, { agent: "plan", title: "Plan the work" })
  const sources = a17Sources([r], [coder, plan], ["r"], memberSet([coder]), "r", {
    r: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "0/1")
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.plan                            ",
      " └ Plan th… Go/Kimi K3.…      ",
      " 2.coder     Go/Kimi K3.1 Pro      ",
    ],
  )
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, undefined])
  // The definition model is suppressed on the role row but is not the baseline:
  // R8 step 2 resolves it for the instance, and the baseline is UNKNOWN_MODEL.
  assert.notEqual(view.rows[1].head, absorbedHead("Plan the work"))
})

test("T57 a parent and a child of the same agent are both listed, oldest first", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const P = teamSession("P", 10, { agent: "coder", title: "Root" })
  const C = teamSession("C", 20, { parentID: "P", agent: "coder", title: "Child" })
  const sources = a17Sources([P, C], [coder], ["P", "C"], memberSet([coder]), "P", {
    P: [assistant(50, 0, 1_000)],
    C: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "1/1")
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      " ├ Root                       ",
      " └ Child                      ",
    ],
  )
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, 3])
  // The A.16 parent check emits only the Child row, with └.
  assert.notEqual(view.rows[1].head, absorbedHead("Root"))
})

test("T58 one agent in two tabs is one role with two rows", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const R1 = teamSession("R1", 1)
  const R2 = teamSession("R2", 2)
  const a = teamSession("a", 20, { parentID: "R1", agent: "coder", title: "Tab one" })
  const b = teamSession("b", 10, { parentID: "R2", agent: "coder", title: "Tab two" })
  const sources = a17Sources([R1, R2, a, b], [coder], ["a", "b"], memberSet([coder]), "a", {
    a: [assistant(50, 0, 1_000)],
    b: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "1/1")
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      " ├ Tab two                    ",
      " └ Tab one                    ",
    ],
  )
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, 3])
})

test("T59 hidden, unknown and no-agent sessions get no panel row", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const titleAgent = agent("title", "title", { mode: "primary", hidden: true })
  const h = teamSession("h", 10, { agent: "title" })
  const u = teamSession("u", 20, { agent: "ghost" })
  const n = teamSession("n", 30)
  const sources = a17Sources(
    [h, u, n],
    [coder, titleAgent],
    ["h", "u", "n"],
    memberSet([coder]),
    "n",
  )

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 0)
  assert.equal(view.total, 1)
  assert.equal(`${view.working}/${view.total}`, "0/1")
  assert.deepEqual(view.rows.map((row) => row.head), [" 1.coder     Go/Kimi K3.1 Pro      "])
})

test("T60 compact and picker keep the project's running sessions (F43 reading)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const titleAgent = agent("title", "title", { mode: "primary", hidden: true })
  const h = teamSession("h", 10, { agent: "title" })
  const u = teamSession("u", 20, { agent: "ghost" })
  const n = teamSession("n", 30)
  const sources = a17Sources(
    [h, u, n],
    [coder, titleAgent],
    ["h", "u", "n"],
    memberSet([coder]),
    "n",
  )

  // collect() keeps R14's project/archived/running filter with no agent
  // filter, so compact renders `sub 3` (total = 1 > 0) and the picker lists
  // the same three, in host order.
  assert.deepEqual(
    collect(sources).map((row) => row.sessionID),
    ["h", "u", "n"],
  )
  assert.deepEqual(
    collect(sources).map((row) => row.agent),
    ["title", "ghost", UNKNOWN_AGENT],
  )
  assert.deepEqual(
    collect(sources).map((row) => row.model),
    [UNKNOWN_MODEL, UNKNOWN_MODEL, UNKNOWN_MODEL],
  )
  assert.equal(collect(sources).length, 3)
  assert.equal(panel(sources, 35, BODY_MAX_LINES, 0).total, 1)
  // Does not fit: an attributable-only collect gives 0, a hidden filter 2, a
  // member filter 0.
  assert.notEqual(collect(sources).length, 0)
  assert.notEqual(collect(sources).length, 2)
})

test("T61 grace boundary on a temporary row: 29 999 keeps, 30 000 removes", () => {
  const T = 100_000
  const coder = agent("coder", "coder", { model: KIMI })
  const plan = agent("plan", "plan", { mode: "primary" })
  const g = teamSession("g", 10, {
    agent: "plan",
    title: "Audit",
    outcome: "failed",
    time: { created: 10, updated: T },
  })
  const sources = a17Sources([g], [coder, plan], [], memberSet([coder]), "g")

  const inside = panel(sources, 35, BODY_MAX_LINES, T + 29_999)
  assert.equal(inside.working, 0)
  assert.equal(inside.total, 1)
  assert.deepEqual(
    inside.rows.map((row) => row.head),
    [
      " 1.plan                            ",
      " └ Audit                      ",
      " 2.coder     Go/Kimi K3.1 Pro      ",
    ],
  )
  assert.deepEqual(inside.rows.map((row) => row.state), ["grace", "grace", "idle"])
  assert.deepEqual(inside.rows.map((row) => row.filled), [undefined, 0, undefined])

  const boundary = panel(sources, 35, BODY_MAX_LINES, T + 30_000)
  assert.equal(boundary.working, 0)
  assert.equal(boundary.total, 1)
  assert.deepEqual(boundary.rows.map((row) => row.head), [" 1.coder     Go/Kimi K3.1 Pro      "])
})

test("T62 overflow folds a temporary row; N/M stay team-only", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const designer = agent("designer", "designer", { model: { id: "kimi-only", providerID: "go" } })
  const plan = agent("plan", "plan", { mode: "primary" })
  const coderKids = Array.from({ length: 7 }, (_, index) =>
    teamSession(`A${index + 1}`, 10 * (index + 1), {
      agent: "coder",
      title: `A${index + 1}`,
    }),
  )
  const planKids = [
    teamSession("P1", 100, { agent: "plan", title: "P1" }),
    teamSession("P2", 110, { agent: "plan", title: "P2" }),
  ]
  const running = [...coderKids, ...planKids].map((session) => session.id)
  const messages = Object.fromEntries(
    coderKids.map((session) => [session.id, [assistant(50, 0, 1_000)]]),
  )
  const sources = a17Sources(
    [...coderKids, ...planKids],
    [coder, designer, plan],
    running,
    memberSet([coder, designer]),
    "A1",
    messages,
  )

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.equal(view.total, 2)
  assert.equal(`${view.working}/${view.total}`, "1/2")
  assert.equal(view.more, 4)
  assert.equal(view.rows.length, 8)
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.coder     Go/Kimi K3.1 Pro      ",
      " ├ A1" + " ".repeat(25),
      " ├ A2" + " ".repeat(25),
      " ├ A3" + " ".repeat(25),
      " ├ A4" + " ".repeat(25),
      " ├ A5" + " ".repeat(25),
      " ├ A6" + " ".repeat(25),
      " └ A7" + " ".repeat(25),
    ],
  )
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, 3, 3, 3, 3, 3, 3])
  // Numbers stop at the one emitted section; plan and designer fold.
  assert.equal(view.rows.some((row) => row.head.startsWith(" 2.")), false)
  // Counting the temporary plan row would give 2/2.
  assert.notEqual(`${view.working}/${view.total}`, "2/2")
})

test("T63 only temporary rows working: 0/M", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const designer = agent("designer", "designer", { model: { id: "kimi-only", providerID: "go" } })
  const build = agent("build", "build", { mode: "primary" })
  const r = teamSession("r", 10, { agent: "build", title: "Audit", model: GROK })
  const sources = a17Sources([r], [coder, designer, build], ["r"], memberSet([coder, designer]), "r", {
    r: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 0)
  assert.equal(view.total, 2)
  assert.deepEqual(
    view.rows.map((row) => row.head),
    [
      " 1.build     [built-in]            ",
      " └ Audit    Go/Grok 4.7       ",
      " 2.coder     Go/Kimi K3.1 Pro      ",
      " 3.designer  Go/Kimi               ",
    ],
  )
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, undefined, undefined])
  assert.deepEqual(view.rows.map((row) => row.state), ["active", "active", "idle", "idle"])
})

test("R11 a missing session list yields no instances, never a throw", () => {
  // A hostile host list: the pure layer treats it as empty (R11).
  const broken: SessionSource = {
    ...fakeSessions([]),
    list: () => undefined as unknown as SessionInfo[],
  }
  const agents = [agent("coder", "coder", { model: KIMI })]
  const sources: Sources = {
    sessions: broken,
    agents,
    models: GO_MODELS,
    providers: GO_PROVIDERS,
    members: memberSet(agents),
    locationDirectory: "D:\\work\\app",
    projects: [{ id: FIXTURE_PROJECT_ID, canonical: "D:\\work\\app" }],
  }

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 0)
  assert.deepEqual(view.rows.map((row) => row.head), [" 1.coder     Go/Kimi K3.1 Pro      "])
  assert.deepEqual(collect(sources), [])
})

/* ------------------------------------------------------------------ */
/* A.18 click payload: T64-T67, exact values (R16, G28).               */
/* ------------------------------------------------------------------ */

test("T64 instance lines carry their session id; role lines do not", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const a = teamSession("a", 10, { agent: "coder", title: "Inspect modules" })
  const b = teamSession("b", 20, { agent: "coder", title: "Audit" })
  const sources = a17Sources([a, b], [coder], ["a", "b"], memberSet([coder]), "a", {
    a: [assistant(50, 0, 1_000)],
    b: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  // Oldest first: the role row, then a (├), then b (└).
  assert.deepEqual(view.rows.map((row) => row.sessionID), [undefined, "a", "b"])
  assert.deepEqual(view.rows.map((row) => row.head), [
    " 1.coder     Go/Kimi K3.1 Pro      ",
    absorbedHead("Inspect modules", DEFAULT_WIDTH, "├"),
    absorbedHead("Audit"),
  ])
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, 3])
  // Does not fit: a role row carrying the first instance's id, or an instance
  // row with no id.
  assert.notEqual(view.rows[0].sessionID, "a")
  assert.equal(view.rows[0].sessionID, undefined)
  assert.equal(
    view.rows.slice(1).every((row) => row.sessionID !== undefined),
    true,
  )
})

test("T65 a grace line keeps its id until it folds (R4)", () => {
  const T = 100_000
  const coder = agent("coder", "coder", { model: KIMI })
  const g = teamSession("g", 10, {
    agent: "coder",
    title: "Broken",
    outcome: "failed",
    time: { created: 10, updated: T },
  })
  const sources = a17Sources([g], [coder], [], memberSet([coder]), "g")

  // Fits: one millisecond before the half-open window closes.
  const inside = panel(sources, 35, BODY_MAX_LINES, T + 29_999)
  assert.equal(inside.rows.length, 2)
  assert.deepEqual(inside.rows.map((row) => row.sessionID), [undefined, "g"])
  assert.deepEqual(inside.rows.map((row) => row.state), ["grace", "grace"])
  assert.equal(inside.rows[1].head, absorbedHead("Broken"))
  assert.deepEqual(inside.rows.map((row) => row.filled), [undefined, 0])

  // Does not fit: exactly GRACE_MS folds the instance and its id.
  const boundary = panel(sources, 35, BODY_MAX_LINES, T + 30_000)
  assert.equal(boundary.rows.length, 1)
  assert.equal(boundary.rows[0].sessionID, undefined)
  assert.equal(boundary.rows[0].state, "idle")
  assert.notEqual(boundary.rows.some((row) => row.sessionID === "g"), true)
})

test("T66 temporary rows, main agents included (R15)", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const build = agent("build", "build", { mode: "primary" })
  const r = teamSession("r", 10, { agent: "build", title: "Fix the build", model: GROK })
  const sources = a17Sources([r], [coder, build], ["r"], memberSet([coder]), "r", {
    r: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.deepEqual(view.rows.map((row) => row.sessionID), [undefined, "r", undefined])
  assert.deepEqual(view.rows.map((row) => row.head), [
    " 1.build     [built-in]            ",
    " └ Fix the… Go/Grok 4.7       ",
    " 2.coder     Go/Kimi K3.1 Pro      ",
  ])
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, undefined])
  // Does not fit: the build role row carrying r (a role click would open), or
  // the main-agent instance missing it.
  assert.notEqual(view.rows[0].sessionID, "r")
  assert.notEqual(view.rows[1].sessionID, undefined)
})

test("T67 a folded section adds no click target", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const designer = agent("designer", "designer", { model: { id: "kimi-only", providerID: "go" } })
  const plan = agent("plan", "plan", { mode: "primary" })
  const coderKids = Array.from({ length: 7 }, (_, index) =>
    teamSession(`A${index + 1}`, 10 * (index + 1), {
      agent: "coder",
      title: `A${index + 1}`,
    }),
  )
  const planKids = [
    teamSession("P1", 100, { agent: "plan", title: "P1" }),
    teamSession("P2", 110, { agent: "plan", title: "P2" }),
  ]
  const running = [...coderKids, ...planKids].map((session) => session.id)
  const messages = Object.fromEntries(
    coderKids.map((session) => [session.id, [assistant(50, 0, 1_000)]]),
  )
  const sources = a17Sources(
    [...coderKids, ...planKids],
    [coder, designer, plan],
    running,
    memberSet([coder, designer]),
    "A1",
    messages,
  )

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.equal(view.working, 1)
  assert.equal(view.total, 2)
  // Coder fits (8 lines); plan needs 3 more and designer 1: all fold.
  assert.equal(view.more, 4)
  assert.equal(view.rows.length, 8)
  assert.deepEqual(view.rows.map((row) => row.sessionID), [
    undefined,
    "A1",
    "A2",
    "A3",
    "A4",
    "A5",
    "A6",
    "A7",
  ])
  // No row carries a folded instance's id, and no id repeats or reverses.
  assert.equal(view.rows.some((row) => row.sessionID === "P1" || row.sessionID === "P2"), false)
  assert.deepEqual(
    view.rows.map((row) => row.sessionID).filter((id) => id !== undefined),
    ["A1", "A2", "A3", "A4", "A5", "A6", "A7"],
  )
  // Does not fit: skipping the non-fitting section would emit plan and give 3.
  assert.notEqual(view.more, 3)
})

/* ------------------------------------------------------------------ */
/* A.19 hover style: C63/C64 and T68-T76, exact values (R16, G29).     */
/* ------------------------------------------------------------------ */

/** Expected runs: every hover run is `#B00020` on `#FFFFFF` (C63, C64). */
function hover(spec: ReadonlyArray<readonly [string, boolean]>): HoverRun[] {
  return spec.map(([text, underline]) => ({ text, fg: "#B00020", bg: "#FFFFFF", underline }))
}

function joined(runs: ReadonlyArray<HoverRun>): string {
  return runs.map((run) => run.text).join("")
}

function boxes(filled: number): string {
  return BAR_GLYPH_FILLED.repeat(filled) + BAR_GLYPH_EMPTY.repeat(BAR_CELLS - filled)
}

test("C63 HOVER_TEXT_HEX and C64 HOVER_BACKGROUND_HEX pin exact strings", () => {
  assert.equal(HOVER_TEXT_HEX, "#B00020")
  assert.equal(HOVER_BACKGROUND_HEX, "#FFFFFF")
  // Does not fit: another spelling of either colour (exact string equality),
  // or one colour standing in for the other (white on white).
  assert.notEqual(HOVER_TEXT_HEX, "#b00020")
  assert.notEqual(HOVER_BACKGROUND_HEX, "#FFF")
  assert.notEqual(HOVER_BACKGROUND_HEX, "#ffffff")
  assert.notEqual(HOVER_TEXT_HEX, HOVER_BACKGROUND_HEX)
})

test("T68 agent-colour row: one colour, interior gap underlined, boxes plain", () => {
  const row: PanelRow = {
    head: " └ Audit    Go/Grok 4.7       ",
    filled: 3,
    tps: 50,
    state: "active",
    agentColor: "#00FF00",
    sessionID: "b",
  }
  assert.equal(cellWidth(row.head), 30)
  const runs = hoverRow(row)
  assert.deepStrictEqual(
    runs,
    hover([
      [" ", false],
      ["└ Audit    Go/Grok 4.7", true],
      ["       ", false],
      ["▓▓▓", false],
      ["░░", false],
    ]),
  )
  assert.ok(runs)
  assert.equal(joined(runs), row.head + boxes(3))
  assert.equal(cellWidth(joined(runs)), 35)
  // Does not fit: the agent colour kept, a hole in the background, or the
  // interior spaces split out as plain runs (7 runs instead of 5).
  assert.equal(runs.some((run) => run.fg === "#00FF00"), false)
  assert.equal(runs.every((run) => run.bg === "#FFFFFF"), true)
  assert.equal(runs.length, 5)
  assert.equal(runs[0].underline, false)
  assert.equal(runs[2].underline, false)
})

test("T69 warning grace row with no filled box", () => {
  const row: PanelRow = {
    head: " └ Broken" + " ".repeat(21),
    filled: 0,
    state: "grace",
    sessionID: "g",
  }
  const runs = hoverRow(row)
  assert.deepStrictEqual(
    runs,
    hover([
      [" ", false],
      ["└ Broken", true],
      [" ".repeat(21), false],
      ["░░░░░", false],
    ]),
  )
  assert.ok(runs)
  assert.equal(joined(runs), row.head + boxes(0))
  assert.equal(cellWidth(joined(runs)), 35)
  // Does not fit: an empty filled run, or the grace row treated as inert.
  assert.equal(runs.some((run) => run.text === ""), false)
  assert.notEqual(runs, undefined)
})

test("T70 text fills its field: the separator is the whole trail", () => {
  const row: PanelRow = {
    head: " ├ abcdefghijklmnopqrstuvwxyz ",
    filled: 5,
    tps: 100,
    state: "active",
    sessionID: "c",
  }
  const runs = hoverRow(row)
  assert.deepStrictEqual(
    runs,
    hover([
      [" ", false],
      ["├ abcdefghijklmnopqrstuvwxyz", true],
      [" ", false],
      ["▓▓▓▓▓", false],
    ]),
  )
  assert.ok(runs)
  assert.equal(runs[1].text.length, 28)
  assert.equal(joined(runs), row.head + boxes(5))
  assert.equal(cellWidth(joined(runs)), 35)
  // Does not fit: an empty empty-box run at filled === BAR_CELLS.
  assert.equal(runs.some((run) => run.text === ""), false)
})

test("T71 a hovered role row stays unstyled in every state", () => {
  const head = " 1.coder" + " ".repeat(27)
  assert.equal(cellWidth(head), 35)
  for (const state of ["active", "idle", "grace"] as const) {
    const row: PanelRow = { head, state, agentColor: "#00FF00" }
    assert.equal(hoverRow(row), undefined, state)
  }
})

test("T72 overflow line is one underlined core run", () => {
  assert.deepStrictEqual(
    hoverRuns("+4 more · /subagents"),
    hover([["+4 more · /subagents", true]]),
  )
})

test("T73 compact line is one underlined core run", () => {
  const runs = hoverRuns("sub 3")
  assert.deepStrictEqual(runs, hover([["sub 3", true]]))
  assert.notDeepStrictEqual(
    runs,
    hover([
      ["sub", true],
      [" ", false],
      ["3", true],
    ]),
  )
})

test("T74 degenerate and non-U+0020 inputs", () => {
  assert.deepStrictEqual(hoverRuns(""), [])
  assert.deepStrictEqual(hoverRuns("   "), hover([["   ", false]]))
  assert.deepStrictEqual(
    hoverRuns("  x  "),
    hover([
      ["  ", false],
      ["x", true],
      ["  ", false],
    ]),
  )
  const nbsp = hoverRuns("a\u00a0")
  assert.deepStrictEqual(nbsp, hover([["a\u00a0", true]]))
  // Does not fit: a trim-based split, or an empty core run for "".
  assert.notDeepStrictEqual(
    nbsp,
    hover([
      ["a", true],
      ["\u00a0", false],
    ]),
  )
  assert.notDeepStrictEqual(hoverRuns(""), hover([["", true]]))
})

test("T75 round trip through panel(): T64's rows", () => {
  const coder = agent("coder", "coder", { model: KIMI })
  const a = teamSession("a", 10, { agent: "coder", title: "Inspect modules" })
  const b = teamSession("b", 20, { agent: "coder", title: "Audit" })
  const sources = a17Sources([a, b], [coder], ["a", "b"], memberSet([coder]), "a", {
    a: [assistant(50, 0, 1_000)],
    b: [assistant(50, 0, 1_000)],
  })

  const view = panel(sources, 35, BODY_MAX_LINES, 0)
  assert.deepEqual(view.rows.map((row) => row.head), [
    " 1.coder     Go/Kimi K3.1 Pro      ",
    " ├ Inspect modules" + " ".repeat(12),
    " └ Audit" + " ".repeat(22),
  ])
  assert.deepEqual(view.rows.map((row) => row.filled), [undefined, 3, 3])

  assert.equal(hoverRow(view.rows[0]), undefined)

  const first = hoverRow(view.rows[1])
  assert.deepStrictEqual(
    first,
    hover([
      [" ", false],
      ["├ Inspect modules", true],
      [" ".repeat(12), false],
      ["▓▓▓", false],
      ["░░", false],
    ]),
  )
  const second = hoverRow(view.rows[2])
  assert.deepStrictEqual(
    second,
    hover([
      [" ", false],
      ["└ Audit", true],
      [" ".repeat(22), false],
      ["▓▓▓", false],
      ["░░", false],
    ]),
  )
  for (const [index, runs] of [
    [1, first],
    [2, second],
  ] as const) {
    assert.ok(runs)
    const row = view.rows[index]
    assert.equal(joined(runs), row.head + boxes(row.filled ?? 0))
    assert.equal(cellWidth(joined(runs)), 35)
    // Does not fit: a model cell in the head (A.10's omission broken).
    assert.equal(joined(runs).includes("Go/Kimi K3.1 Pro"), false)
  }
})

test("T76 wide and clipped titles: the split is by code unit, not cell", () => {
  // (a) Wide, unclipped.
  const wide: PanelRow = {
    head: " └ 審査モジュール" + " ".repeat(13),
    filled: 3,
    state: "active",
    sessionID: "w",
  }
  assert.equal(wide.head.length, 23)
  assert.equal(cellWidth(wide.head), 30)
  const wideRuns = hoverRow(wide)
  assert.deepStrictEqual(
    wideRuns,
    hover([
      [" ", false],
      ["└ 審査モジュール", true],
      [" ".repeat(13), false],
      ["▓▓▓", false],
      ["░░", false],
    ]),
  )
  assert.ok(wideRuns)
  assert.equal(joined(wideRuns), wide.head + boxes(3))
  assert.equal(cellWidth(joined(wideRuns)), 35)
  assert.equal(joined(wideRuns).length, 28)
  // Does not fit: a cell-indexed split slices the head at cell 17.
  assert.notDeepStrictEqual(
    wideRuns.slice(0, 3),
    hover([
      [" ", false],
      ["└ 審査モジュール" + " ".repeat(7), true],
      [" ".repeat(6), false],
    ]),
  )

  // (b) Wide, clipped: `…` is text, not padding.
  const clipped: PanelRow = {
    head: " ├ 審査モジュールの再設計を…" + "  ",
    filled: 5,
    state: "active",
    sessionID: "x",
  }
  assert.equal(clipped.head.length, 18)
  assert.equal(cellWidth(clipped.head), 30)
  const clippedRuns = hoverRow(clipped)
  assert.deepStrictEqual(
    clippedRuns,
    hover([
      [" ", false],
      ["├ 審査モジュールの再設計を…", true],
      ["  ", false],
      ["▓▓▓▓▓", false],
    ]),
  )
  assert.ok(clippedRuns)
  assert.equal(joined(clippedRuns), clipped.head + boxes(5))
  assert.equal(cellWidth(joined(clippedRuns)), 35)
  assert.equal(joined(clippedRuns).length, 23)

  // (c) ASCII, clipped, no pad: the separator alone is the trail.
  const ascii: PanelRow = {
    head: " └ Refactor the hover render… ",
    filled: 1,
    state: "active",
    sessionID: "y",
  }
  assert.equal(cellWidth(ascii.head), 30)
  const asciiRuns = hoverRow(ascii)
  assert.deepStrictEqual(
    asciiRuns,
    hover([
      [" ", false],
      ["└ Refactor the hover render…", true],
      [" ", false],
      ["▓", false],
      ["░░░░", false],
    ]),
  )
  assert.ok(asciiRuns)
  assert.equal(joined(asciiRuns), ascii.head + boxes(1))
  assert.equal(cellWidth(joined(asciiRuns)), 35)
  // Does not fit: `…` treated as padding (core ending at `r`).
  assert.notEqual(asciiRuns[1].text, "└ Refactor the hover render")
})
