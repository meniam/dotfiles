# AI coding agents

Claude Code, Codex, and Pi, installed with the vendors' own installers, plus
the personal configuration of the [Herdr](https://herdr.dev) desktop app.

- Platforms: macOS and Linux
- Default: off
- Dependencies: `node26`

## Included tools

| Tool | Installer | Updates |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs) | `https://claude.ai/install.sh` | `claude update`. |
| [Codex](https://github.com/openai/codex) | `https://chatgpt.com/codex/install.sh` | Rerun the installer or follow Codex's update notice. |
| [Pi](https://pi.dev) | `https://pi.dev/install.sh` | `pi update`. |

Claude Code and Codex are standalone binaries. Pi runs on Node.js 22.19 or
newer, which is why the module depends on `node26`. Pi's installer pins every
npm dependency through its shrinkwrap file, unlike a plain
`npm install -g`.

## Herdr app configuration

Stow links the Herdr app files into `~/.config/herdr-app` like any other
module payload, so an edit on either side is an edit in this repository.

- Files under `config/.config/herdr-app/` are linked one by one.
- Each `myazin-*` mod lives in `herdr-app/mods/<mod>/`. The package holds a
  relative symlink `config/.config/herdr-app/mods/<mod>` to that folder, and
  Stow links it as it is, so the live mod folder points at the repository
  folder as a whole. A link per file inside a mod does not work: Herdr refuses
  a mod whose modules resolve outside the mod's folder.

| Path in `~/.config/herdr-app` | Purpose |
| --- | --- |
| `settings.json` | Zoom, sounds, terminal metrics, agent status colors, and the `myazin` theme. |
| `keys.json` | Global, terminal, and per-layout key bindings. |
| `layouts/myazin.json` | The `myazin` layout: blocks, colors, pane frames, window chrome, link handler, toast mod. |
| `themes/myazin.json` | The `myazin` terminal palette. |
| `programs.json` | Program names and icons on top of Herdr's table: `just` shows as itself, not as Make. |
| `AGENTS.local.md` | The owner's notes on the setup, read by agents together with Herdr's `AGENTS.md`. |
| `mods/AGENTS.md` | Rules for working on mods and a summary of each `myazin-*` mod. |
| `mods/myazin-alerts/` | Agent alerts: sound, in-window alert, system notification, Dock badge; also the layout's toast mod. |
| `mods/myazin-files/` | File tree and viewer with VS Code style Git colors; opens file paths Cmd-clicked in a terminal. [Markdown image previews](config/.config/herdr-app/README.md#editing-in-files) need Python 3. Its `changes/` part adds Changes, Commits and PRs tabs beside Files in the same panel: hunk staging, commit and amend, file history, pull requests, [branch review and image diffs](config/.config/herdr-app/README.md#git-in-files). |
| `mods/myazin-icons/` | Material Icon Theme file icons for the other mods; `build.py` rebuilds them from VS Code. |
| `mods/myazin-menu/` | Context menus for panes, tabs, and spaces, with space colors. |
| `mods/myazin-panels/` | Pane header with agent details (conversation, context meter, fork, side chat, sub-agents, copy mode) and the `zoom` view for the Files or Changes panel. For an exact Pi session, link `integrations/pi.ts` into `~/.pi/agent/extensions/`. |
| `mods/myazin-palette/` | Search popup on `cmd-p` for tabs, agents, commands, files, spaces, agent output, pull requests, and issues. |
| `mods/myazin-sentry/` | Sentry popup on `cmd-shift-s`: unresolved, new and assigned issues, an issue's exception, stack and tags, status changes, and an agent started on an issue. Connects through the expert-sentry skill's profile. |
| `mods/myazin-usage/` | Agent usage on `cmd-shift-u` and in the sidebar: limits of Claude, Codex and z.ai with forecasts, the DeepSeek balance, tokens and API-price costs of Claude Code, Codex, Pi and Qwen Code by project, model, machine and session. Needs Node.js (26). |
| `mods/myazin-settings/` | One dialog for every mod's settings, on `cmd-alt-,`. |
| `mods/myazin-sidebar/` | Left column: brand line, spaces, agents, footer, right panel toggle. |
| `mods/myazin-sessions/` | Agent sessions navigator (Cmd+Shift+\\): Claude Code, Codex and pi sessions, searched and resumed in a new tab. |
| `mods/myazin-skills/` | Agent skills (Ctrl+Shift+A): the library in `~/.agents/library/skills`, symlinks for Claude Code, Codex and Pi, updates upstream, trash. |
| `mods/myazin-tabs/` | Tab bar with auto names, program icons, drag to reorder, Files and Changes buttons, window controls, close confirmation, a list of all tabs, and reopening closed tabs with their splits and agent sessions (Cmd+Shift+T). |

Each mod's `meta.json` records where it came from, how to update it, and what
changed since. Each feature has a setting in the mod's `mod.json`.

Herdr writes into the linked mod folders: the `gpui-kit.d.ts` and
`jsconfig.json` files it adds to every mod, and a mod's settings saved from
Myazin's Settings. `herdr-app/mods/.gitignore` keeps the generated files out of
Git; settings changes show up in `git status`.

A new mod made in `~/.config/herdr-app/mods` is a plain folder. To track it,
move it into `herdr-app/mods/`, add its folder link next to the others in
`config/.config/herdr-app/mods/`, and restow the module.

Herdr may save `settings.json` from its settings screen by replacing the file,
which turns the link into a plain file. Copy it back into the module and
restow.

Herdr recreates a missing `settings.json` or `keys.json` at once. If the app
runs while Stow first replaces live files, Stow can abort on that conflict;
quit Herdr for the first install.

Not shipped; on this Mac they stay in the repository folder, ignored by Git:

- `mods/myazin-alerts/bin/MyazinAlerts.app`, the macOS notifier. Build it with
  `mods/myazin-alerts/helper/build.sh` (needs `swiftc`); without it system
  notifications come from `osascript`, with no icon and no click action.
- The macOS, Codex, and TD sounds from `mods/myazin-alerts/sounds/`: their
  licenses forbid publishing them (see `sounds/README.md`). The Android, KDE,
  Kenney, Lamb, and Material sounds are included.

`mods/myazin-alerts/mod.json` uses absolute sound paths. If your home
directory differs, select the sounds again in Myazin's Settings.

The bindings use `cmd`, so they target macOS. The module does not install the
Herdr app itself; on macOS it is available as the `herdr-app` Homebrew cask.

`config/.config/herdr-app/app-icon/` holds the owner's app icon: `ram.png`
(1024 px) and `ram.py`, the script that drew it. On macOS `setup.sh` puts
`ram.png` on `Herdr.app` (`~/Applications` or `/Applications`) as a custom
Finder icon with `herdr-app/build/set-app-icon.sh`, and the Myazin alerts
notifier built by `helper/build.sh` uses the same picture. A Herdr update
replaces the app bundle and the icon with it; run the script again after
updating:

```bash
modules/ai/herdr-app/build/set-app-icon.sh
```

The script does nothing when the icon is already there, the app is missing, or
the picture is missing.

## Installation behavior

`setup.sh` checks each agent separately. An agent whose command is already on
`PATH` is skipped, whatever installed it: a Homebrew cask, a global npm
package, or an earlier run of this module. The installers are therefore never
asked to replace or uninstall another copy.

A missing agent is installed this way:

1. its installer script is downloaded over TLS to a temporary directory;
2. the script runs with `~/.local/bin` at the front of `PATH`; and
3. `setup.sh` fails unless the agent's launcher then exists in `~/.local/bin`.

Each installer keeps its releases in its own directory, for example
`~/.codex/packages/standalone` for Codex and `~/.pi/agent/install` for Pi. Agent
configuration, credentials, and sessions are not part of this module; sign in
to each agent on first run.

The installers are interactive by default. `setup.sh` suppresses the prompts:

- Claude Code asks nothing when stdin is not a terminal.
- Codex gets `CODEX_NON_INTERACTIVE=1`, which skips its prompts, such as the
  offer to start Codex.
- Pi reads answers from `/dev/tty` even with stdin redirected. `setup.sh`
  starts it through perl in a new session without a controlling terminal, so
  the installer takes its default action, installs, and asks nothing. This
  needs `perl`, which ships with macOS and with every Debian and Ubuntu system.

## PATH

All three launchers land in `~/.local/bin`. Because that directory is on the
installers' `PATH`, none of them edits shell profiles. The `zsh` module adds
`~/.local/bin` to `PATH` for interactive shells; other shells need it added
from a machine-local rc file.

## Probe

The probe prepends `~/.local/bin` to `PATH` and requires `claude`, `codex`, and
`pi` to resolve. Like `setup.sh`, it accepts copies installed by other means.

## Limitations

- The installers always fetch the latest release; the module pins no versions.
- Uninstalling is manual. Pi's installer offers an uninstall action when run
  in a terminal; Claude Code and Codex document their own removal steps.
