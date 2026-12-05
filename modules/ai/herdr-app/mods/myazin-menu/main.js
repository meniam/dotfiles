// Context menus (Herdr's items), from Herdr's menu 0.1.18. Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }. A space's menu also offers
// its color: a row of dots that writes shared "space.colors", which every list reads.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
// The fill of an active, selected or highlighted item: lavender, Catppuccin's (Mocha on a
// dark background, Latte on a light one), see-through so text stays readable. Before it was
// the theme's t.selected, and t.hover under the pointer.
function activeFill(t) {
  const hex = /^#([0-9a-f]{6})/i.exec(t.background ?? "")?.[1] ?? "000000";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 128 ? "#7287fd33" : "#b4befe2e";
}

import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, shared, setShared, window } from "herdr";

// The space colors as stored in "space.colors", eight hues by three shades: a column keeps its
// hue, the middle line is lighter, the last deeper. The first six of the top line are Herdr's
// theme names (the ones handed out to new spaces, drawn as myazin-sidebar's AVATAR_COLORS);
// the rest are picked #rrggbb, which every mod draws as it is.
const hues = (...list) => list.map((c) => [c, c]);
const SPACE_COLORS = [
  [
    ["ansi6", "#22a99a"],
    ["ansi3", "#e3814f"],
    ["ansi4", "#5b8def"],
    ["ansi5", "#8b7cf6"],
    ["ansi2", "#3fae6a"],
    ["ansi1", "#d9649a"],
    ["#d9a52b", "#d9a52b"],
    ["#e05252", "#e05252"],
  ],
  hues("#4cc4b5", "#f0a06e", "#7fa6f2", "#a89bf8", "#62c48a", "#e889b5", "#e8c05a", "#ec7b7b"),
  hues("#157a70", "#b0562c", "#2f5fbf", "#5b47c9", "#2a7a48", "#a83c72", "#9a7419", "#a13636"),
];

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

// "Open in <editor>" and "Open in Finder" for the shown space's folder, as Myazin Files'
// folder menu has them: its found editors, app icons and file manager are shared state
// ("myazin-files.*", actions/outside.js). Rows are ["Open in X", "open-in", { program, args,
// icon, what }]; this computer only, so none for a space on another machine.
function openItems() {
  const space = spaces().find((sp) => sp.active);
  const platform = window()?.platform;
  const folder = space && !space.machine && place(space);
  if (!folder || (platform !== "macos" && platform !== "linux")) return [];
  const icons = shared("myazin-files.app-icons") ?? {};
  const rows = (shared("myazin-files.editors") ?? [])
    .filter((e) => !e.markdown)
    .map((e) => {
      const cmd = platform === "macos" ? { program: "open", args: ["-b", e.bundle, folder] } : { program: e.exe, args: [folder] };
      return [`Open in ${e.name}`, "open-in", { ...cmd, icon: icons[e.bundle], what: e.name }];
    });
  const own = shared("myazin-files.file-manager");
  const command = Array.isArray(own?.command) && own.command.length && own.command.every((c) => typeof c === "string" && c) ? own.command : null;
  const name = command ? (typeof own.name === "string" && own.name.trim()) || "file manager" : platform === "macos" ? "Finder" : "file manager";
  const cmd = command
    ? { program: command[0], args: [...command.slice(1), folder] }
    : { program: platform === "macos" ? "open" : "xdg-open", args: [folder] };
  rows.push([`Open in ${name}`, "open-in", { ...cmd, icon: command ? undefined : icons.finder, what: name }]);
  return rows;
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(inTab
          ? [
              ["Rename", "pane.rename", { pane: tg.pane }],
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    // The side panel's buttons (Files, Changes), as VS Code's Activity Bar menu: the panel's
    // views, then hide it. "myazin-tabs.open:" shows a view without toggling it away.
    case "panel":
      return [
        ...openItems(),
        ["Files", "myazin-tabs.open:files"],
        ["Changes", "myazin-tabs.open:files:changes"],
        ["Commits", "myazin-tabs.open:files:commit"],
        ["Pull requests", "myazin-tabs.open:files:prs"],
        ["Filter files", "myazin-tabs.open:files:search"],
        ["Hide side panel", "layout.hide", { id: "panel" }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

const PANEL_ICONS = { "files": "files", "files:changes": "git-compare", "files:commit": "git-branch", "files:prs": "git-branch", "files:search": "search" };

function menuIcon(command, args) {
  if (command.startsWith("myazin-tabs.open:")) return `mods/workspace-chrome/${PANEL_ICONS[command.slice(17)] ?? "files"}.svg`;
  if (command === "open-in") return "mods/myazin-files/icons/code.svg";
  if (command === "layout.hide") return "mods/workspace-chrome/panel-right.svg";
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  // The panel menu's "open:" rows show the key of the matching "focus:" binding.
  const bound = name.replace(".open:", ".focus:");
  const k = keys().find((b) => b.section === "global" && (b.action === bound || b.action === `${bound}:${value}`));
  return k ? k.keys : "";
}

const FADE = { duration: 120, easing: "ease-out" };

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.fadeIn(cx);
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  // The menu fades in: its first frame is drawn transparent, then made opaque, and Herdr
  // animates the change (FADE). The flip waits for that frame, up to ~0.3 s; a new id each
  // time, since Herdr keeps a transition's last value per element. Closing is instant.
  fadeIn(cx) {
    this.fadeId = `menu-${Date.now()}`;
    this.shown = false;
    this.drawn = false;
    let tries = 0;
    const flip = (cx) => {
      if (!this.drawn && ++tries < 20) return cx.timer.after(16, flip);
      this.shown = true;
      cx.notify();
    };
    cx.timer.after(16, flip);
  }

  // A row of the space colors, the current one ringed; a pick saves it and closes the menu.
  colorRow(t, id) {
    const now = (shared("space.colors") ?? {})[id];
    return v_flex()
      .id("mi-colors")
      .px(8)
      .py(4)
      .gap(6)
      .children(SPACE_COLORS.map((line, n) => this.colorLine(t, id, now, line, n)));
  }

  colorLine(t, id, now, line, n) {
    return h_flex()
      .id(`mi-colors-${n}`)
      .gap(6)
      .items_center()
      .children(
        line.map(([name, hex]) =>
          div()
            .id(`mi-color-${name.replace("#", "")}`)
            .size(16)
            .flex_none()
            .rounded_full()
            .bg(hex)
            .cursor_pointer()
            .when(name === now, (el) => el.border_2().border_color(t.foreground))
            .hover((s) => s.opacity(0.8))
            .on_click(() => {
              setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: name });
              closeOverlay(props()?.overlay);
            }),
        ),
      );
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it) return;
    closeOverlay(props()?.overlay);
    if (it[1] === "open-in") exec(it[2].program, it[2].args, {}).catch(() => null);
    else if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    this.drawn = true;
    return v_flex()
      .id(this.fadeId ?? "menu")
      .opacity(this.shown === false ? 0 : 1)
      .transition("opacity", FADE)
      // Opened with frame: "none" (props.frame), it draws Herdr's border, corners and shadow.
      .when(Boolean(props()?.frame), (el) => el.rounded(7).border_1().border_color(t.border).shadow_lg())
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            // A space's colors sit above Close, between its own lines.
            .when(it[1] === "space.close", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)).child(this.colorRow(t, it[2].id)))
            .when(i > 0 && list[i - 1][1] === "open-in" && it[1] !== "open-in", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .when(it[1] === "layout.hide", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .when(i > 0 && (it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            // A menu row as in every Myazin menu: 24 high (Myazin Files' context menu).
            .h(24)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(activeFill(t)))
            .hover((s) => s.bg(activeFill(t)))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(it[1] === "open-in" && it[2].icon
              ? image(it[2].icon).w(14).h(14).flex_none()
              : svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
