// The settings this mod ships with. mod.json's `settings` block holds only what the owner
// changed; mod.schema.json describes each one for Myazin's Settings.
export const DEFAULT_SETTINGS = {
  tabs: {
    max_width: 210,
    min_width: 100,
    naming: "auto",
    show_icon: true,
    show_status: true,
    hide_settled: true,
    close_button: true,
    middle_click_close: true,
    overflow: "scroll",
    wheel_switch: true,
    recent_switch: false,
    recent_scope: "space",
    recent_delay: "800ms",
    double_click_rename: true,
    drag_reorder: true,
    drag_delay: "250ms",
  },
  buttons: {
    new_tab: true,
    all_tabs: true,
    files: true,
    changes: true,
  },
  panel: {
    remember: "tab",
    focus_delay: "80ms",
  },
  close: {
    confirm: true,
  },
  reopen: {
    keep: 10,
    resume: true,
  },
};
