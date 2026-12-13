#!/usr/bin/env bash
# Install the Claude Code, Codex, and Pi coding agents with their official
# installers. An agent that is already on PATH is left alone.
set -euo pipefail
. "$DOTFILES_DIR/lib/common.sh"

bin_dir="$HOME/.local/bin"
temporary_dir="$(mktemp -d)"
trap 'rm -rf "$temporary_dir"' EXIT HUP INT TERM

# All three installers pick ~/.local/bin when it is on PATH; with it there the
# Codex installer also leaves shell profiles alone. The zsh module puts the
# directory on PATH for interactive shells.
mkdir -p "$bin_dir"
PATH="$bin_dir:$PATH"
export PATH

# download <url> <file>: fetch an installer script over TLS.
download() {
  curl --proto '=https' --tlsv1.2 -fsSL --connect-timeout 15 --retry 2 "$1" -o "$2" \
    || die "Unable to download $1."
  [ -s "$2" ] || die "The download from $1 is empty."
}

# without_tty <command>...: run a command in a new session with no controlling
# terminal. The Pi installer reads its answers from /dev/tty even when stdin is
# redirected and has no switch to skip them; without a terminal it takes the
# default action and asks nothing. The fork keeps setsid from failing when perl
# happens to lead its process group.
without_tty() {
  perl -MPOSIX -e '
    my $pid = fork;
    die "fork: $!\n" unless defined $pid;
    if ($pid) {
      waitpid($pid, 0);
      exit($? & 127 ? 128 + ($? & 127) : $? >> 8);
    }
    POSIX::setsid() or die "setsid: $!\n";
    exec { $ARGV[0] } @ARGV or die "exec $ARGV[0]: $!\n";
  ' "$@" </dev/null
}

if command -v claude >/dev/null 2>&1; then
  log "Claude Code is already installed at $(command -v claude)."
else
  download "https://claude.ai/install.sh" "$temporary_dir/claude-install.sh"
  step "Installing Claude Code" "*"
  bash "$temporary_dir/claude-install.sh" </dev/null || die "The Claude Code installer failed."
  [ -x "$bin_dir/claude" ] || die "Claude Code is missing from $bin_dir after installation."
fi

if command -v codex >/dev/null 2>&1; then
  log "Codex is already installed at $(command -v codex)."
else
  download "https://chatgpt.com/codex/install.sh" "$temporary_dir/codex-install.sh"
  step "Installing Codex" "*"
  # CODEX_NON_INTERACTIVE skips every prompt, including the offer to start Codex.
  CODEX_INSTALL_DIR="$bin_dir" CODEX_NON_INTERACTIVE=1 sh "$temporary_dir/codex-install.sh" </dev/null \
    || die "The Codex installer failed."
  [ -x "$bin_dir/codex" ] || die "Codex is missing from $bin_dir after installation."
fi

if command -v pi >/dev/null 2>&1; then
  log "Pi is already installed at $(command -v pi)."
else
  command -v node >/dev/null 2>&1 || die "Pi needs Node.js; the node26 module should have installed it."
  command -v perl >/dev/null 2>&1 || die "Pi's installer must run without a terminal, which needs perl."
  download "https://pi.dev/install.sh" "$temporary_dir/pi-install.sh"
  step "Installing Pi" "*"
  without_tty sh "$temporary_dir/pi-install.sh" || die "The Pi installer failed."
  [ -x "$bin_dir/pi" ] || die "Pi is missing from $bin_dir after installation."
fi

# The owner's Herdr icon goes on the app when it is installed. A failure here
# must not fail the module.
if [ "$OS" = "mac" ]; then
  "$MODULE_DIR/herdr-app/build/set-app-icon.sh" || warn "The Herdr app icon was not set."
fi

success "Claude Code, Codex, and Pi are installed."
