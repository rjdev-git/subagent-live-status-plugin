# subagent-live-status-plugin

[![License: MIT](https://img.shields.io/github/license/rjdev-git/subagent-live-status-plugin.svg?style=flat-square)](https://github.com/rjdev-git/subagent-live-status-plugin/blob/main/LICENSE)
[![npm version](https://img.shields.io/npm/v/subagent-live-status-plugin.svg)](https://www.npmjs.com/package/subagent-live-status-plugin)
[![TypeScript](https://img.shields.io/badge/TypeScript-100%25-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

A live status panel for subagents in the [OpenCode](https://opencode.ai) terminal UI.

When your main agent hands work to subagents, OpenCode hides what they are doing inside child sessions. This plugin puts it in the sidebar: which subagents exist, which are working right now, which model each one actually runs on, and how fast it is producing output. A second section lists every running session of the project, across all tabs, with its model.

It is most useful when your subagents run on different models from your main agent: you can confirm at a glance that each one is using the model you configured, without opening its session.

<img src="./docs/images/opencode-window.png" alt="OpenCode with three subagents running: the team panel and Active Sessions in the sidebar" width="85%" />

<p>
  <img src="./docs/images/panel-working.png" alt="Team panel and Active Sessions while three subagents are working" width="44%" />
  &nbsp;
  <img src="./docs/images/panel-idle.png" alt="Team panel and Active Sessions when nothing is running" width="44%" />
</p>

Real captures from OpenCode 2.6.4 with plugin 1.5.0, in a project with four agent definitions. Top and left: the main agent has dispatched two `code-reviewer` instances and one `designer` instance (the demo subagents only sleep, so their speed bars stay empty). Right: nothing running, so every role is grey and Active Sessions shows the last active session. Colours follow your OpenCode theme and each agent's `color`.

Version in this repo: `1.5.0`. Latest on npm: see the badge above. The Active Sessions section arrives with `1.5.0`; until that version is published, npm installs get `1.4.6` without it.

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

A typical session: you ask your main agent for something, it dispatches subagents, and the sidebar shows each one appear under its role with its model and a live speed bar. Glance at the colours to see who is working, at the model to check it is the one you configured, and at the boxes to see whether it is producing or stalled. Type `/subagents` to jump into any running subagent's session. When the work finishes, the rows fold away and Active Sessions shows the last session you worked in.

### Team panel

The panel is a tree. Each top-level row is a subagent role (an agent definition); each running instance of that role nests under it with its session title, its model (only when it differs from the role's model), and a speed bar.

```text
Project Team Members 2/4
 1.coder        Go/GLM-5.3
 ├ Implement sessions panel   ▓▓▓▓░
 └ Add bou… Go/Grok 4.7       ▓▓░░░
 2.explore      [built-in]
 └ Inspect repo layout        ▓░░░░
 3.code-review… Go/Kimi K3.1
 └ Review collect.ts diff     ░░░░░
 4.design-revi… Go/Kimi K3.1
 5.designer     Claude/Sonnet 4.5
```

Reading it:

- `2/4` in the title means 2 roles are working out of the 4 defined in `.opencode/agents`. The temporary `explore` row is not counted in the 4.
- A grey role is idle. A coloured role has at least one running instance; the colour comes from the agent definition's `color`, or the theme's success green when none is set.
- `├` and `└` rows are running instances, one per child session, for the tab you are viewing.
- `[built-in]` marks one of OpenCode's built-in agents (such as `explore`) rather than one of your own definitions. Its role row shows no model; its instance rows do.
- An instance's model is shown only when it carries information: when the session runs on a different model from its role's definition (for example a per-session override), or when the model is unknown. In the example, the second `coder` instance was started on Grok instead of the role's GLM, so its model is shown; the first runs the role's default, so its title gets the space.
- A finished instance disappears at once. A failed or interrupted one stays for 30 seconds in the theme's warning colour, then folds back into its role. In the example, `code-reviewer` just failed.
- The body holds 10 lines. Anything beyond folds into one line, `+2 more · /subagents`, and a role is never split from its instances.

Roles with running instances come first, longest-running first; idle roles follow alphabetically.

The speed bar measures the instance's own output: output tokens divided by the time they took to stream. Each box is a speed band, not a proportional fraction:

| Boxes | Output speed |
| --- | --- |
| `░░░░░` | below 5 tokens/sec, or not measured yet |
| `▓░░░░` | 5 to 19.9 |
| `▓▓░░░` | 20 to 49.9 |
| `▓▓▓░░` | 50 to 69.9 |
| `▓▓▓▓░` | 70 to 100 |
| `▓▓▓▓▓` | above 100 |

### Active Sessions

Below the team panel, a second section lists the running sessions of the current OpenCode project. Unlike the team panel, it covers all tabs, and it includes your top-level (parent) sessions as well as subagent sessions. Each entry is the session title with its model on a `└` line beneath; a running child session nests under its nearest running ancestor.

```text
Active Sessions 6
Ship Active Sessions (R13)
└ Claude/Sonnet 4.5
  Implement sessions panel
  └ Go/GLM-5.3
  Add boundary fixtures
  └ Go/Grok 4.7
+3 more
```

The count says 6 sessions are running in the project; 3 fit in the 6-line body and the rest fold into `+3 more`. One of those is a session in another tab (`Fix Safari export button`), which the team panel above does not show because it is scoped to the tab you are viewing.

When nothing is running, the section shows the single most recently active session in grey, titled `Active Sessions · last active` (right-hand capture above). Archived sessions never appear. The body holds 6 lines (3 sessions); more sessions fold into `+N more`, where N counts sessions. Entries are not clickable. Set `sessions: false` to hide the section; compact mode hides it too.

### Compact mode

If you want less on screen, compact mode replaces the whole panel with one line, where the number is the count of running subagents:

```text
sub 3
```

Toggle it from the command palette with `Toggle compact subagent status` (the choice persists), or force it with the `compact` option.

## Commands

| Command | What it does |
| --- | --- |
| `/subagents` | Opens a searchable picker of running subagents. `/subagent-models` is an alias. |
| `Show running subagent models` (palette) | Opens the same picker. |
| `Toggle compact subagent status` (palette) | Switches between the full panel and `sub N`. Shown but disabled when the `compact` option forces a mode. |

The picker lists each running subagent with its agent name, model, session title, elapsed time, and session ID. Type to filter across all of them, or pass a filter directly, as in `/subagents explore`. Press Enter to open the selected session, or `alt+o` to open it and keep the picker open. Set the `bind` option to open the picker with a key.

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
        "sessions": true,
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
| `sessions` | `boolean` | `true` | Shows the Active Sessions section. `false` hides it. |
| `width` | `number` | `35` | Row width in cells. Used as a cap when the plugin can measure the sidebar, and as the width when it cannot. |
| `cellPx` | `number` | `8` | Pixels per cell, used only when the terminal reports no pixel size. Modern terminals do not need it. |

Row width normally needs no configuration. The plugin measures it at runtime, in this order: the sidebar container's width from the renderer's layout tree, then an estimate from the terminal's pixel width and cell size, then the `width` option. When a row is too narrow, text clips with `…`; a model label keeps at most half its space for the provider and gives the rest to the model name.

A `debug` option exists for troubleshooting; it is not part of the requirements contract. `debug: true` appends one JSONL record per panel update to `$XDG_STATE_HOME/opencode/subagent-model-debug.jsonl` (or `~/.local/state/opencode/subagent-model-debug.jsonl` when `XDG_STATE_HOME` is unset); a string value sets a different path. The file is created `0600` in a `0700` directory, and logging stops after 2000 records per run. It is off by default and may be removed in a later version.

## How it works

Which roles the panel lists depends on your project, decided once when the session starts:

- If the project has at least one agent definition in `.opencode/agents`, the panel lists only those definitions. OpenCode's built-in agents get a temporary `[built-in]` row only while one of their sessions is running in this tab, and `M` in the title counts your definitions only.
- Otherwise, the panel lists all of OpenCode's discovered agents.

In both cases agents marked `hidden: true` and primary agents are left out. Adding or removing a definition mid-session takes effect from the next session.

Each instance's model is resolved in this order, first hit wins:

1. the session's own model,
2. the model in the agent's definition,
3. the nearest parent session's model,
4. `unknown model`.

The picker shows the full label, `ProviderName/ModelName` plus ` (variant)` when there is one. The sidebar uses a short form: the provider's last word (`OpenCode Go` becomes `Go`) and no variant.

The plugin syncs each running subagent session and its messages into OpenCode's TUI data layer when the session appears and as its messages stream, so the model and speed stay current. If anything inside the plugin fails, the error shows as an OpenCode toast; the sidebar is never left blank.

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
docs/Product.md          numbered requirements (R1-R13), the behaviour contract
docs/design.md           design that implements the requirements
docs/images/             README images
AGENTS.md                how changes flow through the role pipeline
```

Changes follow a fixed path: a requirement is agreed and numbered in `docs/Product.md`, the design in `docs/design.md` is updated and reviewed, and only then is code written and reviewed against it. Every number in the requirements (row widths, the 10-line cap, the 30-second window, the speed bands) is pinned by tests on both sides of its boundary. If you want to propose a change, open an issue describing the behaviour you want; see `AGENTS.md` for the full process.

## Upgrading from `opencode-subagent-model`

This project was previously published as `opencode-subagent-model`. The plugin id, storage namespace, and command ids changed with the rename, so after switching packages your saved compact toggle resets once.

## License

MIT
