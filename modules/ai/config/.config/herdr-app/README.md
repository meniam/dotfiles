# Herdr app: Myazin's setup

A personal configuration of the [Herdr](https://herdr.dev) desktop app, built
around AI coding agents: Claude Code, Codex, Pi and Qwen Code. It replaces most of
Herdr's stock chrome with nine own mods, `myazin-*`, and ties them together with
one layout, one theme and one keymap.

Stow links this folder into `~/.config/herdr-app` (module `ai`, see
[the module README](../../../README.md)), so an edit on either side is an edit in
this repository.

## The window

The `myazin` layout, from `layouts/myazin.json`:

```text
┌──────────────┬──────────────────────────────────────────────────────┐
│ brand        │ tabs                              Files Changes  ● ● │
├──────────────┼─────────────────────────────────────┬────────────────┤
│ spaces       │ ┌ pane header ────────────────────┐ │ Files          │
│              │ │ icon  name  folder  branch  ctx │ │   or           │
│              │ │                                 │ │ Changes        │
├──────────────┤ │ terminal                        │ │                │
│ agents       │ │                                 │ │                │
│              │ └─────────────────────────────────┘ │                │
├──────────────┼─────────────────────────────────────┴────────────────┤
│ footer       │ status                                               │
└──────────────┴──────────────────────────────────────────────────────┘
   268 px                                                  368 px
```

| Area | Drawn by |
| --- | --- |
| Brand, spaces, agents, footer | `myazin-sidebar`, one block per `view` prop |
| Tab bar | `myazin-tabs` |
| Pane header | `myazin-panels` |
| Right panel, a stack of two | `myazin-files` and Herdr's `changes` |
| Status line | Herdr's `workspace-status` |
| Toasts and the alert bubble | `myazin-alerts`, a floating block at the bottom right |

The window has no title bar: the traffic lights sit at 12×16 px, and the brand
and tab bar blocks drag the window. The canvas is `#14191e` at 85% opacity with
window blur. A Cmd-click on a file path in a terminal goes to `myazin-files`
(`link_handlers`).

## Files

| Path | What it holds |
| --- | --- |
| `settings.json` | App-wide settings: zoom 1.1, theme `myazin`, agent status colors (`working` lavender, `done` green), Herdr's own sounds off. |
| `keys.json` | Key bindings: `global`, `terminal`, and overrides per layout (`layout:myazin`, `layout:better`). |
| `layouts/myazin.json` | The window above. Cloned from Herdr's `main` layout 0.1.16. |
| `themes/myazin.json` | The terminal palette: background `#14191e`, foreground `#c7c7c7`, 16 ANSI colors. |
| `AGENTS.local.md` | The owner's rules for mods and their `meta.json`, in Russian. Agents read it next to Herdr's own `AGENTS.md`. |
| `mods/AGENTS.md` | Rules for working on mods and a summary of each `myazin-*` mod, in Russian. |
| `mods/myazin-*` | Symlinks to the mod folders in `modules/ai/herdr-app/mods/`. |

## Mods

Each mod is named `Myazin's <Something>` in its `mod.json`. Several started as a
stock Herdr mod or a `better-*` mod from munza/herdr-mods; the mod's `meta.json`
records the source, what changed since, and how to update.

| Mod | What it does |
| --- | --- |
| `myazin-alerts` | Watches agent statuses and alerts by sound, an in-window bubble, a system notification and a Dock badge. Draws every toast. Notifications go through `bin/MyazinAlerts.app`, built by `helper/build.sh`. |
| `myazin-files` | File tree and viewer with VS Code style Git colors. Opens paths Cmd-clicked in a terminal. |
| `myazin-icons` | Material Icon Theme file icons for the other mods. No layout block. `build.py` rebuilds the icons from VS Code. |
| `myazin-menu` | Context menus for panes, tabs and spaces; picks a space's color. |
| `myazin-panels` | The pane header: program icon, name, folder, branch, agent status and buttons. For an agent it adds the conversation name, a context meter, sub-agents, fork, side chat, brief and copy mode. Its `zoom` view widens the Files or Changes panel. |
| `myazin-palette` | Search popup for tabs, agents, commands, files, spaces, agent output, pull requests and issues. |
| `myazin-sentry` | Sentry popup: unresolved, new and assigned issues, an issue's exception, stack and tags; resolve, archive or take it; one key starts an agent on it in its project's folder. The server, organization and token come from a profile in `~/.config/expert-sentry/config.json`. |
| `myazin-settings` | One dialog for the settings of every mod. Writes the values into each mod's `mod.json`. |
| `myazin-sidebar` | The left column: brand line, spaces, agents, footer, right panel toggle. |
| `myazin-tabs` | Tab bar with auto names, program icons, drag to reorder, Files and Changes buttons and window buttons. Also the close confirmation and a list of all tabs. |

### Search prefixes

`cmd-p` opens `myazin-palette`. A prefix narrows it:

| Prefix | Searches |
| --- | --- |
| none | Tabs |
| `@` | Agents |
| `>` | Commands |
| `/` | Files |
| `~` | Spaces |
| `?` | Agent output |
| `#` | Pull requests |
| `$` | Issues |

### Agent header

`myazin-panels` reads agent sessions from `~/.claude`, `~/.codex`,
`~/.pi/agent` and `~/.qwen` every 5 seconds. A click on the conversation name
copies its session id. The context meter assumes a 1,000,000-token window and
warns at 80%.

For an exact Pi session in the header, link
`myazin-panels/integrations/pi.ts` into `~/.pi/agent/extensions/`.

## Keys

The bindings that differ from a plain terminal app. The full list is in
`keys.json`.

### Navigation

| Key | Action |
| --- | --- |
| `cmd-1` … `cmd-9` | Tab 1 to 9 |
| `ctrl-1` … `ctrl-9` | Space 1 to 9 |
| `cmd-left` / `cmd-right` | Previous / next tab |
| `cmd-'` | Last used tab |
| `cmd-ctrl-up` / `cmd-ctrl-down` | Previous / next space |
| `cmd-[` / `cmd-]` | Previous / next agent |
| `cmd-shift-<arrow>` | Focus the pane in that direction |
| `cmd-p` | Search |
| `cmd-shift-p` | Herdr's command palette |
| `cmd-shift-a` | List of all tabs |
| `cmd-shift-s` | Sentry issues |

### Tabs, panes, spaces

| Key | Action |
| --- | --- |
| `cmd-t` | New tab |
| `cmd-n` | New space |
| `cmd-d` / `cmd-shift-d` | Split right / down |
| `cmd-w` | Close the pane |
| `cmd-shift-w` | Close the tab, with confirmation |
| `cmd-ctrl-left` / `cmd-ctrl-right` | Move the tab left / right |
| `cmd-alt-shift-<arrow>` | Swap the pane with its neighbor |
| `cmd-shift-enter` | Zoom the pane |
| `cmd-f2` / `cmd-shift-f2` | Rename the tab / space |

### Panels and sidebar

| Key | Action |
| --- | --- |
| `cmd-b` | Toggle the sidebar |
| `cmd-alt-left` / `cmd-alt-right` | Hide / show the sidebar |
| `cmd-alt-up` / `cmd-alt-down` | Previous / next space in the sidebar list |
| `cmd-shift-e` | Focus the Files panel |
| `cmd-shift-9` | Toggle the Files panel |
| `cmd-shift-0` | Toggle the Scheduler panel (herdr-scheduler) |

### Agents

These act on the focused pane's header.

| Key | Action |
| --- | --- |
| `cmd-alt-f` | Fork the conversation |
| `cmd-alt-s` | Open a side chat |
| `cmd-alt-m` | Ask the side chat for a brief |
| `cmd-alt-a` | Show sub-agents |
| `cmd-alt-c` | Copy mode |

### Settings

| Key | Action |
| --- | --- |
| `cmd-,` | Herdr's settings |
| `cmd-alt-,` | Settings of all `myazin-*` mods |
| `cmd-alt-p` | Herdr's mod picker |

In a terminal, `alt-left` and `alt-right` jump by word, `alt-backspace` deletes a
word, `cmd-backspace` deletes to the line start, and `ctrl-v` pastes an image.

## How the files are linked

Stow links the files of this folder into `~/.config/herdr-app` one by one. The mod
folders are different: each `mods/myazin-*` here is a relative symlink to
`modules/ai/herdr-app/mods/<mod>`, and Stow links that symlink as it is. The live
mod folder then points at the repository folder as a whole.

A link per file inside a mod does not work. Herdr refuses a mod whose modules
resolve outside the mod's folder.

Herdr also writes into the mod folders. It adds `gpui-kit.d.ts` and
`jsconfig.json` to every mod; `modules/ai/herdr-app/mods/.gitignore` keeps them out
of Git. Settings saved from Myazin's Settings land in the mod's `mod.json` and
show up in `git status`.

## Working on a mod

1. Create the folder in `modules/ai/herdr-app/mods/<mod>`, starting with a
   `mod.json` that has `"place": "none"`. Herdr docks a copy of every mod folder
   it sees for the first time; without `mod.json` it puts the mod in a block on
   the right. A renamed folder counts as new.
2. Add `meta.json` in the same step: source, install date, method, `modified`,
   `notes`. The field list is in `AGENTS.local.md`.
3. Link it here: `ln -s ../../../../herdr-app/mods/<mod> mods/<mod>`, then rerun
   the `ai` module or Stow.
4. Check it: `herdr-app check mods/<mod>`.

Herdr reloads a mod when a file in its folder changes, so an edit shows up in the
running app without a restart.

Mods by other authors are not edited without the owner's permission. A mod that
leaves this machine goes without `meta.json`: its notes describe this Mac.

## Limitations

- The Dock badge, the traffic lights and the `MyazinAlerts.app` notifier are
  macOS features.
- `myazin-alerts/bin/` is not tracked. On a new machine run
  `myazin-alerts/helper/build.sh` before system notifications work.
- Only the alert sounds whose licenses allow publishing are tracked: Android,
  KDE, Kenney, Lamb and Material. The macOS, Codex and TD sounds stay on this
  Mac; see `myazin-alerts/sounds/README.md`.
- `keys.json` also binds a `better` layout, which this folder does not ship.
