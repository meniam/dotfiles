// Context menus (Herdr's items), from Herdr's menu 0.1.18. Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "agent" | "global", target }. A space's menu also offers
// its color: a row of dots that writes shared "space.colors", which every list reads.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.

import { displayNames } from "./privacy.js";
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

import { checking, run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, agents, exec, shared, setShared, window } from "herdr";

// An agent's unread mark, as myazin-sidebar keeps it (views/unread.js there): shared
// { address: { left } }; the agents list draws a marked idle agent as done.
const UNREAD = "myazin-sidebar.unread";
const unreadMarks = () => {
  const m = shared(UNREAD);
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
};
function toggleUnread(address) {
  const marks = { ...unreadMarks() };
  if (marks[address]) delete marks[address];
  else if (agents().find((a) => a.address === address)?.status === "idle") marks[address] = { left: false };
  else return;
  setShared(UNREAD, marks);
}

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

// Keep the worktree root separate from the shared Git directory.
async function checkout(folder, on) {
  const args = ["rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir"];
  const result = await exec("git", args, { cwd: folder, on });
  if (result.code !== 0) return null;
  const paths = result.stdout.replace(/\r?\n$/, "").split(/\r?\n/);
  if (paths.length === 2 && paths.every(Boolean))
    return { root: paths[0], linked: paths[1] !== `${paths[0]}/.git` };
  // A path can contain newlines. Query it separately to avoid guessing the boundary.
  if (paths.length < 3 || paths[1] === "--path-format=absolute") return null;
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  const root = top.stdout.replace(/\r?\n$/, "");
  return { root, linked: common.stdout.replace(/\r?\n$/, "") !== `${root}/.git` };
}

// "Open in <editor>" and "Open in Finder" for the shown space's folder, as Myazin Files'
// folder menu has them: its found editors, app icons and file manager are shared state
// ("myazin-files.*", actions/outside.js). Rows are ["Open in X", "open-in", { program, args,
// icon, what }]; this computer only, so none for a space on another machine.
function openItems(space = spaces().find((sp) => sp.active), root = null) {
  const platform = window()?.platform;
  const folder = space && !space.machine && (root || place(space));
  if (!folder || (platform !== "macos" && platform !== "linux")) return [];
  const icons = shared("myazin-files.app-icons") ?? {};
  const editors = shared("myazin-files.editors");
  const rows = (Array.isArray(editors) ? editors : [])
    .filter((e) => {
      const app = platform === "macos" ? e?.bundle : e?.exe;
      return !e?.markdown && typeof app === "string" && app.trim() && typeof e.name === "string" && e.name.trim();
    })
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

const FOLDERS = "myazin-sidebar.folders";
const back = ["Back", "page", { page: null }];

function folderItems(space, current) {
  const names = displayNames();
  const list = shared(FOLDERS)?.[space.machine ?? ""]?.list ?? [];
  return [
    back,
    ...list.map((f) => [names.name(f.name), "move-folder", { id: f.id, checked: current === f.id }]),
    ["Out of folder", "move-folder", { id: "", checked: !current }],
    ["New folder…", "new-folder"],
  ];
}

function moveSpace(space, id, project) {
  const all = shared(FOLDERS) ?? {};
  const key = space.machine ?? "";
  const data = all[key] ?? { list: [], of: {} };
  if (id && !data.list.some((f) => f.id === id)) return;
  const next = { ...data, of: { ...data.of, [space.id]: id }, recorded: { ...data.recorded } };
  if (project) {
    next.projects = { ...data.projects, [project]: id };
    next.recorded[space.id] = id;
  } else delete next.recorded[space.id];
  setShared(FOLDERS, { ...all, [key]: next });
}

function items(p, git, page) {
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
        ...(parent ? [[`Send back to ${displayNames().name(parent.name || parent.address)}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    // A schedule's row in myazin-cron: the items come translated from there, as
    // [label, "myazin-cron.<action>:<name>"], and run as that mod's commands.
    case "cron":
      return Array.isArray(tg.items) ? tg.items : [];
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
    // An agent's row in myazin-sidebar: its unread mark, its pin, and Close while it isn't
    // working or waiting for you (closing ends the terminal).
    case "agent": {
      const a = agents().find((x) => x.address === tg.address);
      if (!a) return [];
      const marked = Boolean(unreadMarks()[a.address]);
      return [
        ...(marked || a.status === "idle"
          ? [[marked ? "Mark as read" : "Mark as unread", "myazin-sidebar.unread", { address: a.address, marked }]]
          : []),
        [a.pinned ? "Unpin" : "Pin to the top", "terminal.pin", { terminal: a.address, pinned: !a.pinned }],
        ...(a.pane && (a.status === "idle" || a.status === "done") ? [["Close", "pane.close", { pane: a.pane }]] : []),
      ];
    }
    case "space": {
      const space = spaces().find((w) => w.id === tg.id);
      if (!space) return [];
      if (page === "folders") return folderItems(space, tg.folder);
      if (page === "apps") return [back, ...openItems(space, git?.root)];
      if (page === "stacks") return [back, ...tg.stacks.map((s) => [s.label, "stack", { token: s.token }])];
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(!tg.tree ? [["Move to…", "page", { page: "folders" }]] : []),
        ...(!space.machine && (git?.root || space.folder) ? [["Open in…", "page", { page: "apps" }]] : []),
        ...(tg.stacks?.length ? [["Containers…", "page", { page: "stacks" }]] : []),
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git?.linked ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    }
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

const CRON_ICONS = { run: "play", pause: "pause", resume: "play", edit: "pencil", history: "history", delete: "trash" };

function menuIcon(command, args) {
  if (command.startsWith("myazin-cron.")) return `mods/myazin-cron/${CRON_ICONS[command.slice(12).split(":")[0]] ?? "play"}.svg`;
  if (command.startsWith("myazin-tabs.open:")) return `mods/workspace-chrome/${PANEL_ICONS[command.slice(17)] ?? "files"}.svg`;
  if (command === "page" && !args.page) return "mods/workspace-chrome/chevron-left.svg";
  if (command === "page" && args.page === "apps") return "mods/workspace-chrome/monitor.svg";
  if (command === "stack" || args?.page === "stacks") return "mods/workspace-chrome/server.svg";
  if (command === "new-folder") return "mods/workspace-chrome/folder-plus.svg";
  if (command === "move-folder" || command === "page") return "mods/workspace-chrome/folder.svg";
  if (command === "open-in") return "mods/myazin-files/icons/code.svg";
  if (command === "layout.hide") return "mods/workspace-chrome/panel-right.svg";
  if (command === "myazin-sidebar.unread") return `mods/myazin-sidebar/icons/${args.marked ? "check" : "circle-dot"}.svg`;
  if (command === "terminal.pin") return `mods/myazin-sidebar/icons/${args.pinned ? "pin" : "pin-off"}.svg`;
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

// keys.json's spelling as the person's keyboard has it: "cmd-shift-t" is ⇧⌘T on a Mac and
// "⇧ Super T" elsewhere, two strokes are joined by a comma. From Herdr's menu 0.1.21.
function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

// The key bound to a command, for the hint on the right.
function shortcut(bindings, name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  // The panel menu's "open:" rows show the key of the matching "focus:" binding.
  const bound = name.replace(".open:", ".focus:");
  const specific = `${bound}:${value}`;
  const k = bindings.find((b) => b.section === "global" && (b.action === bound || b.action === specific));
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

const FADE = { duration: 120, easing: "ease-out" };

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    this.fadeIn(cx);
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    this.git = p?.target?.checkout ?? null;
    const folder = space && !this.git && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        const git = await checkout(folder, space.machine).catch(() => null);
        if (!git) return;
        this.git = git;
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

  // Dispatch the visible row even if a probe or shared state changes before the next render.
  choose(it, cx) {
    if (!it) return;
    if (it[1] === "page") {
      this.page = it[2].page;
      this.at = this.page ? 1 : 0;
      cx.notify();
      return;
    }
    const target = props()?.target;
    closeOverlay(props()?.overlay);
    if (it[1] === "move-folder" || it[1] === "new-folder") {
      const space = spaces().find((w) => w.id === target.id);
      if (!space || target.tree) return;
      if (it[1] === "move-folder") return moveSpace(space, it[2].id, target.project);
      openOverlay({
        mod: "myazin-sidebar", kind: "dialog", width: 470, height: 400,
        props: { view: "folder-dialog", machine: space.machine ?? null, folder: `f${Date.now().toString(36)}`, fresh: true, moveSpace: space.id, project: target.project },
      });
    } else if (it[1] === "stack") run(`myazin-sidebar.stack:${it[2].token}`);
    else if (it[1] === "myazin-sidebar.unread") toggleUnread(it[2].address);
    else if (it[1] === "open-in") exec(it[2].program, it[2].args, {}).catch(() => null);
    else if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const p = props();
    const list = items(p, this.git, this.page);
    const bindings = list.length ? keys() : [];
    const fill = activeFill(t);
    if (this.at >= list.length) this.at = 0;
    this.drawn = true;
    return v_flex()
      .id(this.fadeId ?? "menu")
      .opacity(this.shown === false ? 0 : 1)
      .transition("opacity", FADE)
      // Opened with frame: "none" (props.frame), it draws Herdr's border, corners and shadow.
      .when(Boolean(p?.frame), (el) => el.rounded(7).border_1().border_color(t.border).shadow_lg())
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .when(list.length > 14, (el) => el.h(380).overflow_y_scrollbar())
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (!list.length && e.key !== "escape") return;
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (this.page && (e.key === "left" || e.key === "escape")) this.choose(back, cx);
        else if (e.key === "enter" || (e.key === "right" && list[this.at]?.[1] === "page")) this.choose(list[this.at], cx);
        else if (e.key === "escape") closeOverlay(p?.overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex().flex_none()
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
            .when(i === this.at, (el) => el.bg(fill))
            .hover((s) => s.bg(fill))
            .on_click((_e, cx) => this.choose(it, cx))
            .child(it[1] === "open-in" && it[2].icon
              ? image(it[2].icon).w(14).h(14).flex_none()
              : svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child(it[0]))
            .when(Boolean(it[2]?.checked), (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14)))
            .when(Boolean(it[2]?.page), (el) => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(12)))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(bindings, it[1], it[2])))),
        ),
      );
  }
}
