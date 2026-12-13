// Preferences a person may change in the installed mod.json under `settings`, read by
// more than one view. `combined` is read by the lists view: tabs, or spaces above agents.
// `agent_name` is read by the agents view: "tab" names a row after its tab, "title" after
// the terminal's live title. `show_usual_branches` shows main and master beside a space too.
export const DEFAULT_SETTINGS = {
  git: { poll_every: "60s" },
  nest_worktrees: true,
  ahead_behind: "selected",
  show_repo: "different",
  row_agents: "badge",
  containers: true,
  filter: "always",
  keys: { next: "cmd-alt-down", prev: "cmd-alt-up" },
  show_usual_branches: true,
  combined: true,
  agent_name: "tab",
};
