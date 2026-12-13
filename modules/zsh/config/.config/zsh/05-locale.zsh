# UTF-8 everywhere. macOS terminals export LANG on their own, but a container,
# `ssh -T`, cron, `docker build`, and programs started by herdr's `hc` do not:
# without it sort order, ls, and less fall back to the POSIX locale and mangle
# non-ASCII output.
#
# The file is sourced by ~/.zprofile as well as by the interactive loader, so
# login shells that never read .zshrc get the same locale.
#
# LC_ALL is set alongside it, as it was in the previous configuration. Note that
# ssh forwards both (SendEnv LANG LC_*), so a server without this locale answers
# with `setlocale: LC_ALL: cannot change locale`. Drop the LC_ALL line if that
# warning shows up more often than the guarantee is worth.
export LANG="en_US.UTF-8"
export LC_ALL="en_US.UTF-8"
