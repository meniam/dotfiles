# Karabiner

Karabiner-Elements keyboard customizer and its settings.

- Platforms: macOS
- Default: off
- Dependencies: none

The cask manifest installs `karabiner-elements`. Its installer asks for the
system extension and the Input Monitoring permission, which only the user can
approve in System Settings.

## Configuration

| Target | Behavior |
| --- | --- |
| `~/.config/karabiner` | Link to `modules/karabiner/karabiner/`, created by `setup.sh`. |
| `karabiner/karabiner.json` | The single profile, `Default`, with its simple modifications, per-device rules, and complex modifications. |

The settings folder is linked as a whole and is not a GNU Stow payload, so the
module has no `config/` directory. Karabiner-Elements does not notice changes to
a `karabiner.json` that is itself a symlink, and it also writes next to the
file. Through the folder link the application edits the tracked file in place,
and `git diff` shows what a change in its window did.

`karabiner/.gitignore` keeps the timestamped `karabiner.json.bak-*` copies, the
`automatic_backups/` snapshots, and the imported-rules cache `assets/` out of
the repository.

## Setup

`setup.sh` links the folder. A real `~/.config/karabiner` or a link pointing
elsewhere is moved to `.backups/<timestamp>/.config/karabiner` in the
repository first, and a running Karabiner-Elements user agent is restarted so
that it watches the new location. A repeated run changes nothing.

## Limitations

- The tracked rules are tied to this keyboard setup. `devices` names two
  keyboards by vendor and product id, one of which disables the built-in
  keyboard while it is connected, and the Caps Lock rule switches between
  an English layout and the custom `dev.myazin.keyboardlayout.miazins`
  layouts. That layout bundle lives in `~/Library/Keyboard Layouts` and is not
  part of this repository, so install it separately. Other hardware or
  layouts need those entries changed.
- The cask installer does not adopt an application that was installed from a
  disk image: `brew install --cask` stops with "already an App at
  /Applications/Karabiner-Elements.app". Remove the application, or adopt it
  with `brew install --cask --adopt karabiner-elements`, then run the module
  again.
- The module has no uninstall step; remove the `~/.config/karabiner` link by
  hand.
