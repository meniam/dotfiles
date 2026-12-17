# Enable Powerlevel10k instant prompt: replay the prompt cached during the
# previous session so plugin loading and the mise and direnv hooks happen behind a
# visible prompt instead of an empty terminal. It must stay above everything that
# prints or reads from the terminal. The cache is written by the theme, so without
# Powerlevel10k the file never exists and this block does nothing.
#
# Keep the literal form: `p10k configure` scans ~/.zshrc for exactly this block
# and prepends its own copy when it does not find it.
if [[ -r "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh" ]]; then
  source "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh"
fi

# Load the numbered Zsh configuration modules for interactive shells only.
[[ -o interactive ]] || return

# Prompt settings, generated and overwritten in full by `p10k configure`. The
# path is declared here, before the loader, so the loop can skip the file: it is
# sourced at the end instead, because the wizard scans only ~/.zshrc and
# `source "$POWERLEVEL9K_CONFIG_FILE"` is one of the forms it recognizes.
# Without a recognized line every wizard run appends another one. The file
# re-declares POWERLEVEL9K_CONFIG_FILE at its end, which is what tells the
# wizard where to write.
typeset -g POWERLEVEL9K_CONFIG_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/zsh/85-p10k.zsh"

# Load the numbered configuration files from the XDG configuration directory.
# Modules other than `zsh` drop their own fragments in here, which is why the
# loader globs a directory instead of naming files.
zsh_config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/zsh"

for zsh_config_file in "$zsh_config_dir"/[0-9][0-9]-*.zsh(N); do
  [[ "$zsh_config_file" == "$POWERLEVEL9K_CONFIG_FILE" ]] && continue
  source "$zsh_config_file"
done

unset zsh_config_dir zsh_config_file

[[ ! -r "$POWERLEVEL9K_CONFIG_FILE" ]] || source "$POWERLEVEL9K_CONFIG_FILE"

# The plugins above rebuild PATH, so Node 26 is pinned after they load.
export PATH="/opt/homebrew/opt/node@26/bin:$PATH"

# kimi-code
export PATH="/Users/eugene/.kimi-code/bin:$PATH"

# Claude Code runs through the GLM Coding Plan (Z.ai); its settings live in
# ~/.zshrc.ai.

# NOTE FOR AGENTS: never put API keys, tokens, or other private values in this
# file. It is tracked in Git and pushed to a remote. Secrets live only in
# ~/.zshrc.ai, which is not tracked.
[[ -r ~/.zshrc.ai ]] && source ~/.zshrc.ai


# Added by Antigravity CLI installer
export PATH="/Users/eugene/.local/bin:$PATH"

# Added by LM Studio CLI (lms)
export PATH="$PATH:/Users/eugene/.lmstudio/bin"
# End of LM Studio CLI section

