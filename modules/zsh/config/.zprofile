# Login-shell setup shared with programs that never read .zshrc, such as the
# terminals herdr's `hc` starts. macOS runs `path_helper` from /etc/zprofile
# before this file, and it puts the system directories ahead of Homebrew, so a
# bare `bash` resolves to Apple's 3.2 until PATH is rebuilt here.
zsh_config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/zsh"

# Locale and command paths come from the same files the interactive shell
# loads, so both kinds of shell agree.
[[ -r "$zsh_config_dir/05-locale.zsh" ]] && source "$zsh_config_dir/05-locale.zsh"
[[ -r "$zsh_config_dir/20-path.zsh" ]] && source "$zsh_config_dir/20-path.zsh"
unset zsh_config_dir

# mise shims resolve node, pnpm and the like per directory for processes that
# have no `mise activate` hook. Interactive shells get the real tool paths from
# the hook, which sits ahead of this entry.
[[ -d "$HOME/.local/share/mise/shims" ]] && path=("$HOME/.local/share/mise/shims" "${path[@]}")

# Untracked machine-specific login setup, such as installer-added lines.
[[ -r "${ZDOTDIR:-$HOME}/.zprofile.local" ]] && source "${ZDOTDIR:-$HOME}/.zprofile.local"
