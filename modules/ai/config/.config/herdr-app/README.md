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
| Right panel | `myazin-files` with Files, Changes, Commits and PRs |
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
| `programs.json` | Program names and icons on top of Herdr's table: `just` shows as itself, not as Make. |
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
| `myazin-files` | File tree, editor, Git history and [branch review](#git-in-files). Cmd-click a path in a terminal to open it. |
| `myazin-icons` | Material Icon Theme file icons for the other mods. No layout block. `build.py` rebuilds the icons from VS Code. |
| `myazin-menu` | Context menus for panes, tabs and spaces; picks a space's color. |
| `myazin-panels` | The pane header: program icon, name, folder, branch, agent status and buttons. For an agent it adds the conversation name, a context meter, sub-agents, fork, side chat, brief and copy mode. Its `zoom` view widens the Files or Changes panel. |
| `myazin-palette` | Search popup for tabs, agents, commands, files, spaces, agent output, pull requests and issues. |
| `myazin-sentry` | Sentry popup: unresolved, new and assigned issues, an issue's exception, stack and tags; resolve, archive or take it; one key starts an agent on it in its project's folder. The server, organization and token come from a profile in `~/.config/expert-sentry/config.json`. |
| `myazin-usage` | [Agent usage](#agent-usage): a dashboard and a sidebar widget with limits, forecasts, balances, tokens and costs. |
| `myazin-settings` | One dialog for the settings of every mod. Writes the values into each mod's `mod.json`. |
| `myazin-sidebar` | The left column: brand line, spaces, agents, footer, right panel toggle. |
| `myazin-sessions` | Agent sessions navigator: Claude Code, Codex and pi sessions, searched and resumed in a new tab, or the running one focused. |
| `myazin-skills` | [Agent skills](#agent-skills): the skills library, which agent gets which skill, updates upstream and a trash. |
| `myazin-tabs` | Tab bar with auto names (a `just` tab takes its recipe, as in `just sync products`), program icons, drag to reorder, Files and Changes buttons and window buttons. Also the close confirmation, a list of all tabs, and reopening closed tabs with their splits and agent sessions. |

### Spaces

Drag the folder icon over another folder or one of its spaces on the same
machine. Release the mouse when the line marks the position you want.
Right-click **Spaces** or the empty area below the list to collapse or expand
all folders. Both commands also appear in the command palette.

Right-click a space and choose **Move to…** to pick a folder, create one or
leave the space outside folders. Dragging a space does the same. The sidebar
remembers the choice on that machine by Git repository or, outside Git, by
directory. A saved choice takes precedence over folder rules. Nested worktrees
follow the main checkout. **Open in…** opens the local checkout root or
the current directory in an editor or file manager.

The avatar counts agents. Its color follows the highest priority among them,
from blocked to done to working. A muted count means all are idle. Change
**Agents on the space row** in Myazin's Settings to restore the side indicators.

#### Unread agents

Click the ring at the end of an idle agent's row to mark the agent unread. It
moves under **Done** with a check mark until you return to it from another pane
or it starts working again. Click the check to clear the mark.

Right-click an agent's row for its menu: **Mark as unread** or **Mark as read**,
**Pin to the top** or **Unpin**, and **Close** for an idle or finished agent.
Close shuts the pane and ends its terminal. `cmd-alt-u` marks or clears the focused
agent. The mark shows only in the agents list; tabs and space rows still show
the agent as idle.

#### Local containers

Click a whale for Docker Compose or a globe for DDEV to start or stop the
project. Hover to check the action first. Green means running, yellow means
partly running or unhealthy, gray means stopped or new, and red means the
status check failed. Right-click a space and choose **Containers…** for
individual actions, a status refresh and links to running DDEV services.

The sidebar looks for `.ddev/config.yaml` at the project root and standard
Compose filenames there and in `.devcontainer`, `docker`, `deploy` and `infra`.
It checks local projects every 30 seconds in the active window. Turn off
**Docker Compose and DDEV** in Myazin's Settings to disable the checks.
Start only trusted projects. Starting a new Compose project runs
`docker compose up -d`. Stopping a project keeps its volumes.

### Editing in Files

Click a file once to preview it. Double-click to keep it open. Each
Herdr viewer tab holds up to 40 file tabs across two sides. Right-click
a file tab to **Pin**, **Unpin**, or **Reveal in Files**. Drag tabs to
reorder them or move a file to the other side.

Choose **Split right** or **Split down** in the tab strip. If only one
file is open, click another file in the tree to fill the empty side.
Closing a side moves its tabs to the remaining side.

| In the editor | Action |
| --- | --- |
| `Cmd+\` / `Cmd+Shift+\` | Split right / down |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous file on this side |
| `Ctrl+1` / `Ctrl+2` | Focus the first / second side |
| `Cmd+W` | Close the current file |

When a file has unsaved edits, choose **Save**, **Discard** or **Cancel**.
Closing the outer Herdr tab or quitting the app gives Files a short time
to keep drafts without prompting. Save important changes first. When
Herdr restores the viewer, Files restores its tabs, pins and split.

Click **Edit** to change a text file. **Cmd+S** saves it. Files keeps
unsaved text in a separate draft and checks it against the disk version
when you reopen the file. If you type during a save, the newer text
stays unsaved until the next save.

In a terminal, Cmd-click `src/app.ts:42:7` to open line 42, column 7.
Use Ctrl-click on Linux. Paths in an SSH terminal refer to that machine.

For SSH files, Files keeps drafts on this computer, separate for each
machine and path. Saving needs `hc` here and a POSIX shell, `mktemp`,
`stat` and a SHA-256 tool on the remote machine. Files checks both the
upload and the original before replacing the file. If someone changed
the original, review the conflict before you overwrite it.

With the cursor in editable code, use these shortcuts. For Markdown, turn
off **Live** to edit the source.

| Shortcut | Action |
| --- | --- |
| `Alt+click` | Add or remove a cursor |
| `Cmd+Alt+↑` / `Cmd+Alt+↓` | Add a cursor above or below |
| `Alt+Shift+drag` | Select a rectangle |
| `Cmd+D` | Select the current word, then add the next match |
| `Esc` | Keep only the main selection |
| `Cmd+/` | Toggle comments in the current language |
| `Ctrl+Shift+[` / `Ctrl+Shift+]` | Fold or unfold a block |
| `Alt+Z` | Toggle soft wrap |

Click a chevron beside a line number to fold or unfold that block.
The status bar shows the cursor position, selection, indentation, size
as saved, encoding and line endings. **Wrap** changes how long lines
appear without inserting line breaks.

With **Changed lines** on, the gutter compares your draft with Git HEAD.
Green marks additions, blue marks edits and red marks deletions.
Large rewrites may appear as a single range.

While editing Markdown, click **Side preview** to read the rendered
draft beside the source. These shortcuts work in Live and source mode.

| Shortcut | Action |
| --- | --- |
| `Cmd+B` / `Cmd+I` | Bold / italic |
| `Cmd+E` / `Cmd+Shift+X` | Inline code / strikethrough |
| `Cmd+K` | Insert a link |
| `Cmd+Shift+8` / `Cmd+Shift+7` / `Cmd+Shift+9` | Bullets / numbers / tasks |

Markdown previews use Python 3 on macOS and Linux. Files checks up to
32 distinct raster images per document, each up to 8 MiB and 40 megapixels.
Local images must resolve inside the Git working tree or, outside Git,
inside the document's folder. Open SVG files separately.

Web images are off by default. In **Myazin's Settings → Files → Markdown
image hosts**, add only the exact hostnames you trust. Opening a document
can then send requests to those hosts. Files accepts HTTPS on port 443
and rejects redirects and private network addresses.

### File previews

Choose **Source** to read the code in a CSV, SVG or HTML file. While
editing, use **Side preview** to see how unsaved changes look.

- **CSV, TSV and PSV.** Files draws the visible rows and nearby columns.
  Choose a delimiter if **Auto** splits the fields incorrectly. Turn off
  **Header row** if the first row contains data. Drag a column edge to
  resize it or double-click the edge to fit the contents.
- **Images and SVG.** Use **Fit** or **1:1**, pinch or hold Cmd or Ctrl
  while scrolling to zoom, and drag to pan. SVG previews omit scripts,
  animations and external resources.
- **HTML.** The preview shows the page as formatted text without scripts,
  styles or network requests. **Open in browser** opens the saved local
  file. The browser can run its scripts and load external resources.
- **PDF.** Use the arrows or Page Up and Page Down to turn pages. Home
  and End go to the first and last pages. Files keeps up to four rendered
  pages. Rendering needs Python 3 and uses PDFKit on macOS or Poppler
  (`pdfinfo` and `pdftoppm`) on Linux.

Herdr reads up to 1 MiB of text. Local PDFs can be up to 200 MiB.
For SSH images and PDFs, Files caches a local copy up to 5 MiB and
checks the remote file before downloading it again. The remote machine
needs `stat`, `head` and `base64`.

### Git in Files

Open **Changes** or **Commits**. The **⋯** menu contains **Refs and branch
review**, **GitHub Actions** and **Draft commit message**.

- **Stage a hunk.** Open a modified file in Changes. Select a hunk by its
  header or use the arrows. Choose **Stage hunk** or **Unstage hunk**.
  Turn off **Full file** first. For binary files, new files, deletions,
  mode changes and truncated patches, use the file's **+** or **−**.
  **+ lines** reveals up to 80 earlier lines per click.
- **Recover a file.** Right-click a changed regular file and choose
  **Discard changes**. Confirm to stash that file and restore it from
  HEAD. Find the entry under Stashes. To recover staged and unstaged
  changes separately, use `git stash apply --index` with the matching
  stash reference in the terminal.
- **Read history.** Right-click a file and choose **File history**.
  Select a commit to see the diff. The list follows renames and loads
  100 commits at a time.
- **Compare branches.** In Refs, select the branch to review, click
  **Review** and choose the base. Open a file and click an added or
  removed line to leave a local note. **Notes** lets you copy the review.
  **Mark reviewed** saves the tip. **Since last review** shows subsequent
  changes. If the common ancestor changes or the saved tip leaves the
  branch, Files shows the whole branch again.
- **Compare images.** Open a local PNG, JPEG, GIF or WebP diff. When both
  versions exist, choose **Slider** and drag the divider. Each image can
  be up to 8 MiB.
- **Inspect CI.** GitHub Actions uses the signed-in `gh` CLI. Select a
  workflow on HEAD or the selected commit to read failed steps.
- **Draft a commit.** Stage changes and review the diff for secrets.
  **Send to Codex** or **Send to Claude** sends that preview to the
  selected local CLI. The limit is 24,000 characters. **Use message**
  fills the commit field. Committing takes a separate click.

Use a recent Git with `rev-parse --path-format=absolute` and a POSIX shell.
Files rechecks the checkout, branch and HEAD before writes. Refresh after
another process changes the index or moves a reference. Finish merges,
rebases and conflicts in the terminal.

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

### Agent usage

The widget above the sidebar footer shows one row per limit or balance and the
limit expected to run out first. It is off by default: turn on Settings > Look >
Usage widget, an option of the `myazin` layout. Click the widget, or press
`cmd-shift-u`, for the dashboard: limits with an even-pace mark and a forecast, tokens and costs for
24 hours, 7 days, 30 days or all time, the projects (click one to filter), the
models, the biggest sessions, the machines and the year. Keys: `1` to `4` pick
the range, `r` reads again, `h` hides names. The language, English or Russian,
is **Language** in Myazin's Settings (`settings.language` in `mod.json`).

`collect.mjs` reads the files the agents keep, on this computer and on every
connected machine, with the `node` on that machine's PATH (Node 26 expected):

| Agent | Read from | Limits |
| --- | --- | --- |
| Claude Code | `~/.claude/projects` | five-hour and weekly, from `~/.cache/herdr-app/myazin-usage/claude-quota.json`, written by `~/.claude/statusline.sh`; Fable's weekly limit from Claude Code itself |
| Codex | `~/.codex/sessions` | the account's windows, from the same files |
| Pi | `~/.pi/agent/sessions` (DeepSeek, z.ai GLM, Kimi and others) | none in the files |
| Qwen Code | `~/.qwen/usage` | the subscription's weekly quota, with Qwen Code's own sign-in |

Click an account on its limit card to name it; an empty name gives its own back.
The names are kept in `data/myazin-usage-accounts.json`. The limits of a Claude
account that isn't signed in leave the list once they reset.

The Fable limit comes from one `get_usage` request to the installed Claude Code,
with no prompt. Claude Code calls that request experimental; turn it off with
**Claude's Fable limit** in Myazin's Settings.

With the online checks on, this computer also asks DeepSeek for the balance
(`DEEPSEEK_API_KEY`) and z.ai for the coding plan's quota (`ZAI_API_KEY`). A key
missing from Herdr's environment is read from an interactive `$SHELL -ic`.
z.ai does not document that endpoint. Qwen's quota uses the sign-in Qwen Code keeps in
`~/.qwen/subscription_credentials.json` and renews it there; if it is lost, run `qwen`
and sign in again. Costs are API prices, the price of the same
tokens without a subscription: Pi reports its own, Claude Code and Codex use
Pi's price table and the `prices` setting.

The collector keeps how far it read every file in `~/.cache/herdr-app/myazin-usage`,
so a later run reads only what was appended. The daily totals of every machine
are kept in `data/myazin-usage-history.json` and outlive the agents' transcripts.

### Agent skills

`ctrl-shift-a` opens the library. Every skill lives once, in `~/.agents/library/skills`, and
agents get symlinks to it. The columns show who sees a skill: a green check is a link, a
pale one means the agent reads it through the shared folder `~/.agents/skills` (Codex and
Pi do), a ring is off, a triangle is a problem. Click one to turn it. `cmd-enter` turns the
chosen skill on in the shared folder and Claude Code, or off everywhere.

`~/.agents/library/skills.json` says which links should exist. When the disk differs, **Sync**
appears. Sync never replaces a real folder or a link that leads elsewhere.

| Section | What it holds |
| --- | --- |
| Library | Every skill, on or off, its source, files and text. |
| Outside | Skills in an agent's own folder. Move one to the library or to the trash. |
| Plugins | Skills from Claude Code plugins, read only. |
| Doubles | One name in several folders the same agent reads. |
| Trash | Removed skills, in `~/.agents/library/.trash`. Restore puts one back with its links. |

**Check for updates** asks GitHub, through the signed-in `gh`, whether the paths recorded in
each `meta.json` changed since the recorded commit. **Update with an agent…** opens a tab
with an agent told to compare and propose a plan. The mod itself never overwrites a skill.

It needs `node` (26 expected). `skills.mjs` also works from a shell: see its header.

## Keys

The bindings that differ from a plain terminal app. The full list is in
`keys.json`.

### Navigation

| Key | Action |
| --- | --- |
| `cmd-1` … `cmd-9` | Tab 1 to 9 |
| `ctrl-1` … `ctrl-9` | Space 1 to 9 |
| `cmd-left` / `cmd-right`, `cmd-shift-left` / `cmd-shift-right` | Previous / next tab |
| `cmd-'` | Last used tab |
| `ctrl-tab` / `ctrl-shift-tab` | Next / previous tab; with Myazin's Tabs **Ctrl+Tab by recent use** on, the tab used before this one, and quick presses go further back |
| `cmd-shift-up` / `cmd-shift-down` | Previous / next space |
| `cmd-alt-<arrow>` | Focus the pane in that direction |
| `cmd-ctrl-up` / `cmd-ctrl-down` | Focus the pane above / below |
| `cmd-[` / `cmd-]` | Previous / next agent |
| `cmd-p` | Search |
| `cmd-shift-p` | Herdr's command palette |
| `cmd-shift-a` | List of all tabs |
| `cmd-shift-s` | Sentry issues |
| `cmd-shift-u` | Agent usage |
| `ctrl-shift-a` | Agent skills |
| `cmd-shift-h` | Hide Names / Show Names |

For screen sharing, press `cmd-shift-h` to replace names in the sidebar, tabs,
pane headers and palette. Alerts omit message previews. Press it again to
restore names. Restarting Herdr or reloading Myazin's Tabs also restores them.
Terminal output, editor content, the right panel, native dialogs, input fields
and copied text still show real data.

### Tabs, panes, spaces

| Key | Action |
| --- | --- |
| `cmd-t` | New tab |
| `cmd-n` | New space |
| `cmd-d` / `cmd-shift-d` | Split right / down |
| `cmd-w` | Close the pane |
| `cmd-shift-w` | Close the tab, with confirmation |
| `cmd-shift-t` | Reopen the tab closed last: its splits, folders, side panel and agent sessions |
| `cmd-shift-\` | Agent sessions: find a Claude Code, Codex or pi session and resume it |
| `cmd-ctrl-shift-left` / `cmd-ctrl-shift-right` | Move the tab left / right |
| `cmd-alt-shift-<arrow>` | Swap the pane with its neighbor |
| `cmd-shift-enter` | Zoom the pane |
| `cmd-f2` / `cmd-shift-f2` | Rename the tab / space |

### Panels and sidebar

| Key | Action |
| --- | --- |
| `cmd-b` | Toggle the sidebar |
| `cmd-ctrl-left` / `cmd-ctrl-right` | Hide / show the sidebar |
| `cmd-shift-e` | Focus the Files panel |
| `cmd-ctrl-shift-f` | Search the Files panel tab on show: files, changes (by path) or commits (message, author, hash) |
| `cmd-shift-f` / `cmd-shift-9` | Toggle the Files panel |
| `cmd-shift-0` | Toggle the Cron panel (myazin-cron) in the side panel |

### Agents

These act on the focused pane's header.

| Key | Action |
| --- | --- |
| `cmd-alt-f` | Fork the conversation |
| `cmd-alt-s` | Open a side chat |
| `cmd-alt-m` | Ask the side chat for a brief |
| `cmd-alt-a` | Show sub-agents |
| `cmd-alt-c` | Copy mode |

These act on the agents list.

| Key | Action |
| --- | --- |
| `cmd-alt-1` … `cmd-alt-9` | Go to the agent at that place in the list |
| `cmd-alt-u` | Mark the focused agent unread, or read |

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
