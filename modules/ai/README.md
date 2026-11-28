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

The module stows these files into `~/.config/herdr-app`:

| Target | Purpose |
| --- | --- |
| `settings.json` | Zoom, sounds, terminal metrics, and the `myazin` theme. |
| `keys.json` | Global, terminal, and per-layout key bindings. |
| `layouts/myazin.json` | The `myazin` layout: blocks, colors, pane frames, window chrome. |
| `themes/myazin.json` | The `myazin` terminal palette. |
| `mods/myazin-close-tab/` | Asks before closing a tab; bound to `cmd-shift-w`. |
| `mods/myazin-files/` | File tree and viewer with VS Code style Git colors. |
| `mods/myazin-icons/` | Material Icon Theme file icons; `build.py` rebuilds them from VS Code. |
| `mods/myazin-pane-dim/` | Pane header: program icon, title, folder, agent status, and split, zoom, and close buttons. |
| `mods/myazin-panel-zoom/` | Shows the Files or Changes panel alone across the work area; `cmd-shift-enter` in the `myazin` layout. |
| `mods/myazin-tabs-calm/` | The tab bar with window controls. |

Only files the person writes are tracked. Herdr writes the rest itself and they
stay out of the repository: shipped mods, `icons/`, `frame/`, `view.json`,
`window.json`, `shared.json`, `data/`, `installed.json`, layout `.state`, and the
`gpui-kit.d.ts` and `jsconfig.json` files it adds to every mod. Stow links file
by file, so those generated files land in real directories under `$HOME`.

`keys.json` also binds `cmd-alt-,`, `cmd-shift-e`, and `cmd-alt-p` to the
`better-config`, `better-files`, and `better-search` mods, which the module does
not ship. Those keys do nothing until the mods are added by hand. The bindings
use `cmd`, so they target macOS.

The module does not install the Herdr app itself; on macOS it is available as
the `herdr-app` Homebrew cask.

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
- Herdr writes some of its files atomically. If it rewrites a stowed file such
  as `settings.json` after a change in its settings screen, the symlink becomes
  a regular file; copy it back into the module and restow.
- Uninstalling is manual. Pi's installer offers an uninstall action when run
  in a terminal; Claude Code and Codex document their own removal steps.
