#!/usr/bin/env bash
# Link ~/.config/karabiner to the settings folder tracked in this module.
set -euo pipefail
. "$DOTFILES_DIR/lib/common.sh"

[ -n "${HOME:-}" ] || die "HOME is not set; refusing to touch ~/.config."

step "Linking Karabiner-Elements settings" "*"

# The folder is linked as a whole instead of stowing karabiner.json. Karabiner-
# Elements does not notice changes to a karabiner.json that is a symlink, and
# it writes its backups and snapshots next to the file (see .gitignore there).
source_dir="$(cd -P "$MODULE_DIR/karabiner" && pwd -P)"
target="$HOME/.config/karabiner"
mkdir -p "$HOME/.config"

if [ -L "$target" ]; then
  destination="$(link_destination "$target")" || destination=""
  if [ "$destination" = "$source_dir" ]; then
    success "The Karabiner settings folder is already linked."
    exit 0
  fi
fi

# A real folder or a foreign link is moved aside, as stow_module does, so the
# settings it held stay recoverable.
if [ -e "$target" ] || [ -L "$target" ]; then
  repo_root="$(cd -P "$DOTFILES_DIR" && pwd -P)"
  backup="$repo_root/.backups/$(date +%Y%m%d-%H%M%S)-$$/.config/karabiner"
  mkdir -p "$(dirname "$backup")"
  mv "$target" "$backup"
  warn "Backed up ~/.config/karabiner to $backup"
fi

ln -s "$source_dir" "$target"
success "Linked ~/.config/karabiner to $source_dir"

# Karabiner-Elements watches the path it started with. A running copy keeps
# watching the folder that was just moved aside until its user agent restarts.
# The launchd label carries a version suffix (-v3 at the time of writing), so
# it is looked up instead of spelled out.
label="$(launchctl list 2>/dev/null | awk '$3 ~ /^org\.pqrs\.service\.agent\.Karabiner-Console-User-Server/ { print $3; exit }')"
if [ -n "$label" ]; then
  launchctl kickstart -k "gui/$(id -u)/$label" >/dev/null 2>&1 \
    || warn "Could not restart $label; log out and in again."
fi
