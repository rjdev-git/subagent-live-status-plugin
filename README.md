# subagent-live-status-plugin

[![License: MIT](https://img.shields.io/github/license/rjdev-git/subagent-live-status-plugin.svg?style=flat-square)](https://github.com/rjdev-git/subagent-live-status-plugin/blob/main/LICENSE)
[![npm version](https://img.shields.io/npm/v/subagent-live-status-plugin.svg)](https://www.npmjs.com/package/subagent-live-status-plugin)
[![TypeScript](https://img.shields.io/badge/TypeScript-100%25-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

A live status panel for agents and subagents in the [OpenCode](https://opencode.ai) terminal UI.

When your agents work in several sessions at once, OpenCode hides what each one is doing. This plugin puts it in the sidebar as one list by agent: which agents exist, which are working right now and on which session, which model each session actually runs on, and how fast it is producing output. Main agents such as `build` and `plan` are listed alongside your subagents, parent and child sessions alike, across every tab of the current project.

It is most useful when your subagents run on different models from your main agent: you can confirm at a glance that each one is using the model you configured, without opening its session. This includes if you use different harness as main orchestrator (ex.Claude Code) and opencode CLI as workers.

<img src="./docs/images/opencode-window.png" alt="OpenCode with the main Build agent and three subagents running, the team panel in the right-hand sidebar" width="90%" />

<p>
  <img src="./docs/images/panel-working.png" alt="The team panel while Build and three subagents are working" width="48%" />
</p>

Real capture from OpenCode 2.6.4 with the plugin, in a project with four agent definitions. The main `Build` agent has launched all four role agents in parallel on a trivial task. The sidebar lists `Build` first, with its own session under it, then `coder`, `design-reviewer` and `code-reviewer`, each with its session and a speed bar. `designer` has already finished, so its row is grey again, and the title reads `3/4` for the three team roles still working. The footer's `3 subagents` is OpenCode's own count. Colours follow your OpenCode theme and each agent's `color`.

Version in this repo: `1.8.1`. Latest on npm: see the badge above.

## Click a row to open it

<p>
  <img src="./docs/images/panel-hover.png" alt="The team panel with the mouse over the coder session row: the row is white with dark red underlined text" width="48%" />
</p>

The mouse is over the `coder` session row: the row turns white with dark red text, and its text is underlined. This picture is rendered from the plugin's hover rule in the same theme colours as the capture above, not captured from OpenCode.

The panel is clickable with the left mouse button:

- A session row (`├`/`└`), including a failed one still inside its 30-second window, opens that session in the window you clicked. Clicking the session you are already looking at does nothing.
- The `+N more · /subagents` line opens the `/subagents` picker.
- In compact mode, `sub N` opens the same picker.
- Agent rows, the title, and the `subagent status unavailable` line do nothing.

While the mouse is over a clickable line, the line turns white with dark red text (#B00020 on #FFFFFF), speed boxes included, and its text is underlined; the empty space after the text is not. These colours are fixed, so the highlight shows in any theme, light or dark. No text moves. Right and middle clicks are ignored, and clicking never selects panel text. If opening fails (for example, the session ended a moment ago), OpenCode shows a toast and the panel stays as it was.

## Quick start

Add the plugin to your `opencode.json` (or `opencode.jsonc`):

```jsonc
{
  "plugins": [
    { "package": "subagent-live-status-plugin" }
  ]
}
```

Then run `/reload` in OpenCode, or restart it. OpenCode fetches the package from npm itself: no clone, no build, no `node_modules`. When a newer version is published, `/reload` picks it up.

The panel appears in the sidebar as soon as OpenCode knows at least one subagent. Type `/subagents` to open the picker. To change where the panel sits, bind a key, or shrink it, see [Configuration](#configuration).

## User guide

A typical session: you ask your main agent for something, it dispatches subagents, and the sidebar shows each agent with the sessions it is working on, each with its model and a live speed bar. Glance at the colours to see who is working, at the model to check it is the one you configured, and at the boxes to see whether it is producing or stalled. Type `/subagents` to jump into any running session. When the work finishes, the rows fold away.

### Team panel

The panel is a tree. Each top-level row is an agent; each session that agent is running nests under it with its session title, its model (only when it differs from the agent's model), and a speed bar. It does not matter whether the session is a top-level session or a subagent session: the panel shows which agent is working on which session.

```text
Project Team Members 2/4
 1.build        [built-in]
 └ Ship R15 Zen/Opus 5.5      ▓▓▓░░
 2.coder        Go/GLM-5.3
 ├ Implement sessions panel   ▓▓▓▓░
 └ Add bou… Go/Grok 4.7       ▓▓░░░
 3.explore      [built-in]
 └ Inspect repo layout        ▓░░░░
 4.code-review… Go/Kimi K3.1
 └ Review collect.ts diff     ░░░░░
 5.design-revi… Go/Kimi K3.1
```

Reading it:

- `2/4` in the title means 2 of the 4 agents defined in `.opencode/agents` are working. Only your own definitions count: the temporary `build` and `explore` rows count in neither number.
- `build` is a main agent and one of OpenCode's built-in agents. Main agents and built-ins get a row only while they have a running session, and the row disappears when it ends. Built-in rows carry the `[built-in]` tag instead of a model, so their sessions show theirs.
- A grey agent is idle. A coloured agent has at least one running session; the colour comes from the agent definition's `color`, or the theme's success green when none is set.
- `├` and `└` rows are sessions, one per running session of the current project, top-level or subagent, whichever tab it runs in.
- `[built-in]` marks one of OpenCode's built-in agents (such as `build` or `explore`) rather than one of your own definitions. Its agent row shows no model; its session rows do.
- A session's model is shown only when it carries information: when the session runs on a different model from its agent's definition (for example a per-session override), or when the model is unknown. In the example, the second `coder` session was started on Grok instead of the agent's GLM, so its model is shown; the first runs the agent's default, so its title gets the space.
- A finished session disappears at once. A failed or interrupted one stays for 30 seconds in the theme's warning colour, then folds back into its agent. In the example, `code-reviewer` just failed.
- The body holds 10 lines. Anything beyond folds into one line, `+2 more · /subagents`, and an agent is never split from its sessions.

Agents with running sessions come first, longest-running first; idle agents follow alphabetically.

The speed bar measures the session's own output: output tokens divided by the time they took to stream. Each box is a speed band, not a proportional fraction:

| Boxes | Output speed |
| --- | --- |
| `░░░░░` | below 5 tokens/sec, or not measured yet |
| `▓░░░░` | 5 to 19.9 |
| `▓▓░░░` | 20 to 49.9 |
| `▓▓▓░░` | 50 to 69.9 |
| `▓▓▓▓░` | 70 to 100 |
| `▓▓▓▓▓` | above 100 |

### What counts

A session shows when it belongs to the current OpenCode project and is running (or inside its 30-second failure window), in any tab, started by you, by a subagent dispatch, or by another tool such as `opencode run` or Claude. The `+N more` fold, the `sub N` compact count and the `/subagents` picker use the same set. Sessions of other projects, archived sessions, sessions of hidden background agents, and sessions with no agent never appear. If OpenCode cannot tell which project you are in, the agents show as idle rather than guessing. A job started with `opencode run --standalone` uses its own private server, so the panel cannot see it.

### Compact mode

If you want less on screen, compact mode replaces the whole panel with one line, where the number is the count of running sessions:

```text
sub 3
```

Toggle it from the command palette with `Toggle compact subagent status` (the choice persists), or force it with the `compact` option.

## Commands

| Command | What it does |
| --- | --- |
| `/subagents` | Opens a searchable picker of running sessions. `/subagent-models` is an alias. |
| `Show running subagent models` (palette) | Opens the same picker. |
| `Toggle compact subagent status` (palette) | Switches between the full panel and `sub N`. Shown but disabled when the `compact` option forces a mode. |

The picker lists each running session of the project, main-agent sessions included, whichever tab it runs in, with its agent name, model, session title, elapsed time, and session ID. Type to filter across all of them, or pass a filter directly, as in `/subagents explore`. Press Enter to open the selected session, or `alt+o` to open it and keep the picker open. Set the `bind` option to open the picker with a key.

## Configuration

All options are optional. A full example:

```jsonc
{
  "plugins": [
    {
      "package": "subagent-live-status-plugin",
      "options": {
        "placement": "sidebar.content",
        "bind": "ctrl+shift+s",
        "compact": false,
        "width": 35
      }
    }
  ]
}
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `placement` | `"sidebar.content"` \| `"sidebar.footer"` \| `"prompt.footer"` | `"sidebar.content"` | Where the panel renders. |
| `bind` | `string` | unset | Keybind that opens the subagent picker. |
| `compact` | `boolean` | unset | Forces compact (`true`) or full (`false`) mode and disables the palette toggle. Unset lets the toggle decide. |
| `width` | `number` | `35` | Row width in cells. Used as a cap when the plugin can measure the sidebar, and as the width when it cannot. |
| `cellPx` | `number` | `8` | Pixels per cell, used only when the terminal reports no pixel size. Modern terminals do not need it. |

Row width normally needs no configuration. The plugin measures it at runtime, in this order: the sidebar container's width from the renderer's layout tree, then an estimate from the terminal's pixel width and cell size, then the `width` option. When a row is too narrow, text clips with `…`; a model label keeps at most half its space for the provider and gives the rest to the model name.

A `debug` option exists for troubleshooting; it is not part of the requirements contract. `debug: true` appends one JSONL record per panel update to `$XDG_STATE_HOME/opencode/subagent-model-debug.jsonl` (or `~/.local/state/opencode/subagent-model-debug.jsonl` when `XDG_STATE_HOME` is unset); a string value sets a different path. The file is created `0600` in a `0700` directory, and logging stops after 2000 records per run. It is off by default and may be removed in a later version.

## How it works

Which agents always have a row depends on your project, decided once when the session starts:

- If the project has at least one agent definition in `.opencode/agents`, those definitions always have a row, and `M` in the title counts them.
- Otherwise, all of OpenCode's discovered subagents always have a row.

Any other agent, such as a main agent (`build`, `plan`) or a built-in, gets a temporary row only while it has a running session in this project. Agents marked `hidden: true` never get a row. Adding or removing a definition mid-session takes effect from the next session.

Each session's model is resolved in this order, first hit wins:

1. the session's own model,
2. the model in the agent's definition,
3. the nearest parent session's model,
4. `unknown model`.

The picker shows the full label, `ProviderName/ModelName` plus ` (variant)` when there is one. The sidebar uses a short form: the provider's last word (`OpenCode Go` becomes `Go`) and no variant.

The plugin syncs each running session and its messages into OpenCode's TUI data layer when the session appears and as its messages stream, so the model and speed stay current. If anything inside the plugin fails, the error shows as an OpenCode toast; the sidebar is never left blank.

## Install from source

Use this to modify the plugin, run its tests, or install without npm. It needs Node.js 22.6 or later.

```sh
git clone https://github.com/rjdev-git/subagent-live-status-plugin.git
cd subagent-live-status-plugin
npm install
mkdir -p ~/.config/opencode/plugins
ln -s "$PWD" ~/.config/opencode/plugins/subagent-live-status-plugin
```

OpenCode discovers plugins in two directories: `~/.config/opencode/plugins/` for all projects, and `<project>/.opencode/plugins/` for one project. Copying the directory instead of symlinking also works, but then every update needs a fresh copy.

To update a source install:

```sh
git pull
npm install        # only when package-lock.json changed
```

Then run `/reload` or restart OpenCode.

## Development

```sh
npm install
npm run typecheck
npm test
```

```text
src/index.ts             plugin bootstrap entry
src/tui.tsx              TUI slots, commands, picker, and width measurement
src/lib/collect.ts       pure view model: role tree, model resolution, layout
src/lib/collect.test.ts  unit tests for the view model
docs/Product.md          numbered requirements (R1-R15), the behaviour contract
docs/design.md           design that implements the requirements
AGENTS.md                how changes flow through the role pipeline
```

Changes follow a fixed path: a requirement is agreed and numbered in `docs/Product.md`, the design in `docs/design.md` is updated and reviewed, and only then is code written and reviewed against it. Every number in the requirements (row widths, the 10-line cap, the 30-second window, the speed bands) is pinned by tests on both sides of its boundary. If you want to propose a change, open an issue describing the behaviour you want; see `AGENTS.md` for the full process.

## License

MIT
