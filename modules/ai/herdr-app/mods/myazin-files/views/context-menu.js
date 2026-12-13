// The right-click menu: its own small copy of this mod, in a popup at the pointer.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, shared, theme, window } from "herdr";
import { appear, arm } from "./motion.js";
import { askGit, askTree, clipboardItem } from "../actions/fileops.js";
import { nameOf } from "../files/ops.js";
import { appIcons, editorId, foundEditors, foundMicro, ownFileManager } from "../actions/outside.js";
import { isImage, isMarkdown } from "../files/model.js";
import { openFolderLabel, revealLabel } from "../files/shell.js";
import { agentName } from "../actions/agents.js";
import { Button, Icon, TextField, TEXT, activeFill } from "./ui.js";

// The menu, and beside it the submenu a row with more opens on hover, as Finder's does.
export const MENU_WIDTH = 260;
// A submenu is as wide as its longest row, between these.
const SUB_WIDTH = 280;
const SUB_MIN = 160;
// Rough width of one character of the menu's text, and what a row has besides its label:
// padding, the icon and its gap, the panel's padding and border.
const CHAR = 7.2;
const ROW_CHROME = 8 + 14 + 9 + 8 + 10;
// The popup's height (tree.js opens it so): the menu and a submenu stay inside it.
export const MENU_POPUP_HEIGHT = 520;
const SUB_GAP = 2;
// What a submenu takes beside the menu.
export const SUB_SPAN = SUB_GAP + SUB_WIDTH;
export const MENU_POPUP_WIDTH = MENU_WIDTH + SUB_SPAN;
const ROW = 24;
const RULE = 9; // A line between groups with its margins.
// Moving the pointer from a row with more toward its submenu may cross other rows: while it
// heads that way they close it only after this long; any other move closes it at once.
const SUB_CLOSE_MS = 120;

// A press on a panel stays there; one on the popup's clear room closes it (popupRoot).
const stop = (_e, cx) => cx.stop_propagation();
const panel = (t, id) =>
  v_flex().id(id).flex_none().p(4).rounded(7).border_1().border_color(t.border).bg(t.popover).shadow_lg()
    .text_color(t.foreground).text_size(TEXT.tab)
    .on_mouse_down("left", stop).on_mouse_down("right", stop);

// A row's picture: an agent's own program icon (Herdr's program table: a one-color glyph
// tinted like the other icons, or a picture as it is), else the row's icon.
function rowIcon(t, item) {
  const p = item.program;
  if (p?.icon) return p.tint ? svg(p.icon).size(14).flex_none().text_color(t.muted) : image(p.icon).w(14).h(14).flex_none();
  return Icon(item.icon ?? "bot", 14).text_color(t.muted);
}

export const contextMenuMethods = {
  // The tree's empty space (target.tree): the header's "⋯" menu (views/tree.js folderMenu).
  // The tree's own actions run in the panel's copy, asked through shared TREE_ASK
  // (actions/fileops.js followTreeAsk).
  treeMenuItems(target) {
    const icons = appIcons();
    const picture = (id) => (icons[id] ? { icon: icons[id], tint: false } : undefined);
    const editors = target.on ? [] : foundEditors().filter((e) => !e.markdown);
    const ask = (action) => () => askTree(target.root, action);
    const open = target.on
      ? []
      : [
          ...editors.map((e) => ({
            id: `editor-${editorId(e)}`,
            icon: "code",
            program: picture(e.bundle),
            label: `Open in ${e.name}`,
            run: () => this.openInEditor(e, target.root),
          })),
          {
            id: "finder",
            icon: "folder",
            program: ownFileManager() ? undefined : picture("finder"),
            label: openFolderLabel(window()?.platform, ownFileManager()),
            run: () => this.openFolder(target.root),
          },
        ];
    const tree = [
      { id: "refresh", icon: "refresh", label: target.loading ? "Refreshing…" : "Refresh", run: ask("refresh") },
      { id: "dotfiles", icon: target.dotfiles ? "eye-off" : "eye", label: target.dotfiles ? "Hide dotfiles" : "Show dotfiles", run: ask("dotfiles") },
      ...(target.canCollapse ? [{ id: "collapse", icon: "chevrons-down-up", label: "Collapse all", run: ask("collapse") }] : []),
    ];
    return [Object.assign(open, { title: "Open" }), Object.assign(tree, { title: "Tree" })].filter((group) => group.length);
  },

  // The Changes list's empty space (target.changes): its header's "⋮" menu (changes/views/
  // sidebar.js renderMore). The panel's copy, which has the repository, does the work
  // (askGit, actions/fileops.js followGitAsk).
  changesMenuItems(target) {
    const ask = (action) => () => askGit(target.top, action, null, target.on);
    const option = (id, icon, label, checked, action) => ({ id, icon, label, checked, run: ask(action) });
    return [
      [
        option("view-flat", "flat", "Flat list", target.view === "flat", "view:flat"),
        option("view-tree", "tree", "Tree list", target.view === "tree", "view:tree"),
      ],
      [
        { id: "refresh", icon: "refresh", label: target.loading ? "Refreshing…" : "Refresh", run: ask("refresh") },
        { id: "stash-all", icon: "archive", label: "Stash all changes", run: ask("stash-all") },
        ...(target.hasStaged ? [{ id: "stash-staged", icon: "archive", label: "Stash staged changes", run: ask("stash-staged") }] : []),
        ...(target.hasRemote ? [{ id: "fetch", icon: "arrow-down", label: "Fetch", run: ask("fetch") }] : []),
      ],
      [
        option("layout-inline", "diff-inline", "Inline diff", target.diffLayout === "inline", "layout:inline"),
        option("layout-split", "diff-split", "Side-by-side diff", target.diffLayout === "split", "layout:split"),
      ],
    ];
  },

  menuItems(target) {
    if (target.tree) return this.treeMenuItems(target);
    if (target.changes) return this.changesMenuItems(target);
    const local = !target.on;
    // Typora is for markdown files only; Micro, a terminal editor, takes any text file.
    const md = !target.dir && isMarkdown(target.path);
    const text = !target.dir && !isImage(target.path);
    const editors = local ? foundEditors().filter((e) => !e.markdown || md) : [];
    const file = { path: target.path, root: target.root, on: target.on };
    const groups = [];
    // The apps' own icons where read (actions/outside.js readAppIcons), else the glyphs.
    const icons = appIcons();
    const picture = (id) => (icons[id] ? { icon: icons[id], tint: false } : undefined);
    const openIn = [
      ...editors.map((e) => ({
        id: `editor-${editorId(e)}`,
        icon: "code",
        program: picture(e.bundle),
        label: `Open in ${e.name}`,
        run: () => this.openInEditor(e, target.path),
      })),
      ...(local && text && foundMicro() ? [{ id: "micro", icon: "code", label: "Open in Micro", run: () => this.openInMicro(target.path, this.menuSpace) }] : []),
      ...(local && !target.dir
        ? [{ id: "default", icon: "external-link", label: "Open in default app", run: () => this.openWithDefault(target.path) }]
        : []),
      ...(local
        ? [{ id: "reveal", icon: "folder", program: ownFileManager() ? undefined : picture("finder"), label: revealLabel(window()?.platform, ownFileManager()), run: () => this.reveal(target.path) }]
        : []),
      ...(local ? [{ id: "terminal", icon: "terminal", program: { icon: "icons/shell.svg", tint: true }, label: "Open in terminal", run: () => this.openInTerminal(target, this.menuSpace) }] : []),
    ];
    // Open in… is a submenu: the row turns the popup into its list, with a way back.
    groups.push(Object.assign([
      ...(target.dir ? [] : [
        { id: "open", icon: "file", label: "Open", run: (cx) => this.openFile(file, cx) },
        { id: "open-tab", icon: "external-link", label: "Open in new tab", run: (cx) => this.openInNewTab(file, cx) },
      ]),
      ...(openIn.length
        // Hovering shows the list; a click opens the first app in it, as its default.
        ? [{ id: "open-in", icon: "code", label: "Open in", more: openIn, run: (cx) => openIn[0].run(cx) }]
        : []),
    ], { title: target.dir ? "Folder" : "File" }));
    // Making, moving and removing files (actions/fileops.js): on this computer only.
    if (this.fileOpsHere(target)) {
      this.probeFileTools();
      const held = clipboardItem();
      const trash = this.trashOf();
      // New file and New folder go inside a folder, so only a folder's menu has them.
      if (target.dir)
        groups.push(Object.assign([
          { id: "new-file", icon: "file-plus", label: "New file…", keep: true, run: (cx) => this.askName("new-file", target, cx) },
          { id: "new-folder", icon: "folder-plus", label: "New folder…", keep: true, run: (cx) => this.askName("new-folder", target, cx) },
          { id: "expand", icon: "chevrons-up-down", label: "Expand all", run: () => this.askExpand(target) },
        ], { title: "New" }));
      // The tree's own folder (target.isRoot) can be copied and pasted into, not moved,
      // renamed or removed from here: that would pull the folder from under the panel.
      const whole = !target.isRoot;
      groups.push(Object.assign([
        ...(whole ? [{ id: "cut", icon: "scissors", label: "Cut", run: () => this.cutOrCopy(target, true) }] : []),
        { id: "copy", icon: "copy", label: "Copy", run: () => this.cutOrCopy(target, false) },
        ...(held ? [{ id: "paste", icon: "clipboard-paste", label: `Paste ${nameOf(held.path)}`, run: () => this.paste(target) }] : []),
        ...(whole ? [
          { id: "duplicate", icon: "copy-plus", label: "Duplicate", run: () => this.duplicate(target) },
          { id: "rename", icon: "pencil", label: "Rename…", keep: true, run: (cx) => this.askName("rename", target, cx) },
          ...(trash ? [{ id: "trash", icon: "trash-2", label: "Move to Trash", run: () => this.moveToTrash(target) }] : []),
          { id: "delete", icon: "trash-2", label: "Delete…", keep: true, run: (cx) => this.askDelete(target, cx) },
        ] : []),
      ], { title: "Edit" }));
    }
    if (target.top && !target.dir && target.relative && !target.relative.startsWith("/")) {
      const ask = action => () => askGit(target.top, action, target.relative, target.on);
      groups.push([
        { id: "history", icon: "commit", label: "File history", run: ask("history") },
        ...(target.changed && !target.missing ? [{ id: "discard", icon: "archive", label: "Discard changes…", run: ask("discard") }] : []),
      ]);
    }
    // Git: Stage or Unstage (a row of Changes says which, a changed file in the tree is
    // staged unless it's staged already), and the diff of a file.
    if (target.changed && target.top && shared("myazin-files.has-changes")) {
      const stage = target.git ? target.git.stage : target.dir ? null : target.staged ? "unstage" : "stage";
      groups.push(Object.assign([
        ...(stage ? [{ id: "stage", icon: stage === "stage" ? "plus" : "minus", label: stage === "stage" ? "Stage" : "Unstage", run: () => askGit(target.top, stage, target.relative, target.on) }] : []),
        ...(!target.dir ? [{ id: "diff", icon: "diff", label: "Show diff", run: (cx) => this.showDiff(target, cx) }] : []),
      ], { title: "Git" }));
    }
    groups.push(Object.assign([
      { id: "copy-name", icon: "copy", label: "Copy name", run: (cx) => cx.write_to_clipboard(nameOf(target.path)) },
      {
        id: "copy-relative",
        icon: "copy",
        label: "Copy relative path",
        run: (cx) => cx.write_to_clipboard(target.relative),
      },
      { id: "copy-path", icon: "copy", label: "Copy full path", run: (cx) => cx.write_to_clipboard(target.path) },
    ], { title: "Copy" }));
    const running = this.spaceAgents(this.menuSpace);
    const sendTo = [
      ...running.flatMap((a) => [
        {
          id: `agent-${a.address}`,
          label: `Send to ${agentName(a)}`,
          program: a.program,
          run: () => this.askForPrompt(target, a.address),
        },
        ...(this.spawnRun(a)
          ? [
              {
                id: `agent-spawn-${a.address}`,
                label: `Send to ${agentName(a)} (spawn)`,
                program: a.program,
                run: () => this.askForPrompt(target, `spawn:${a.address}`),
              },
            ]
          : []),
      ]),
      // A line between the agents running here and the ones a row starts.
      ...(running.length && this.newAgentChoices().length ? [{ id: "agents-rule", rule: true }] : []),
      // Below the line, a row starts a new agent: its name alone, without "new".
      ...this.newAgentChoices().map((a) => ({
        id: `agent-${a.address}`,
        label: `Send to ${agentName(a).replace(/^new /, "")}`,
        program: a.program,
        run: () => this.askForPrompt(target, a.address),
      })),
    ];
    // Send to… is a submenu too, its rows the agents.
    if (sendTo.length)
      groups.push(Object.assign([
        { id: "send-to", icon: "bot", label: "Send to", more: sendTo, keep: true, run: (cx) => this.showSubmenu("send-to", sendTo, cx) },
      ], { title: "Agents" }));
    // A deleted file (a row of Changes) has nothing to open, edit or send: Git and Copy only.
    if (target.missing) return groups.filter((group) => group.length && (group.title === "Git" || group.title === "Copy"));
    return groups.filter((group) => group.length);
  },

  closeMenu() {
    closeOverlay(props()?.overlay);
  },

  // The popup is wider and taller than what it shows (room for a submenu), and without
  // Herdr's frame a press on that clear room counts as inside it: it closes the menu, as a
  // press beside it would.
  popupRoot(id) {
    return h_flex()
      .id(id)
      .size_full()
      .items_start()
      .when(props()?.side === "left", (el) => el.justify_end())
      .on_mouse_down("left", () => this.closeMenu())
      .on_mouse_down("right", () => this.closeMenu());
  },

  showSubmenu(id, items, cx) {
    if (this.submenu?.id === id) return;
    // A submenu's rows drop the words its row already says: "Open in VS Code" is "VS Code",
    // "Send to Claude" is "Claude".
    const short = (label) => label.replace(/^Open in (\S)/, (_m, c) => c.toUpperCase()).replace(/^Send to (?=\S)/, "");
    this.submenu = { id, top: this.rowTops?.[id] ?? 0, items: items.map((item) => (item.rule ? item : { ...item, label: short(item.label) })) };
    arm(`context-submenu:${id}`, cx);
    cx.notify();
  },

  // The pointer on a row: one with more opens its submenu, any other closes the open one
  // once it stays there a moment.
  hoverRow(item, hovered, cx) {
    if (!hovered) return;
    this.hoveredRow = item.id;
    if (item.more) return this.showSubmenu(item.id, item.more, cx);
    if (!this.submenu || this.inSubmenu) return;
    // Each call gets the context it runs in: a timer's own, not the hover's, which is gone
    // by then and would redraw nothing.
    const close = (cx) => {
      if (this.hoveredRow !== item.id || this.inSubmenu || !this.submenu) return;
      this.submenu = null;
      cx.notify();
    };
    // Heading toward the submenu's side: a moment's grace, as macOS gives.
    const toward = props()?.side === "left" ? this.pointerDx < 0 : this.pointerDx > 0;
    if (toward) cx.timer.after(SUB_CLOSE_MS, (cx) => close(cx));
    else close(cx);
  },

  // Which way the pointer last moved across the menu, for hoverRow.
  trackPointer(event) {
    const x = event?.position?.x;
    if (typeof x !== "number") return;
    if (this.pointerX !== undefined && x !== this.pointerX) this.pointerDx = x - this.pointerX;
    this.pointerX = x;
  },

  menuRow(t, item, inSub = false) {
    const open = Boolean(item.more) && this.submenu?.id === item.id;
    return div()
      .id(`files-menu-${item.id}`)
      .flex_none()
      .h(24)
      .px(8)
      .gap(9)
      .flex()
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .when(open, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(activeFill(t)))
      .when(!inSub, (el) => el.on_hover((hovered, cx) => this.hoverRow(item, hovered, cx)))
      .on_click((_e, cx) => {
        item.run(cx);
        // An item that asks first, or opens a submenu, keeps the popup.
        if (!item.keep) this.closeMenu();
      })
      .child(rowIcon(t, item))
      .child(div().flex_1().min_w(0).truncate().child(item.label))
      .when(Boolean(item.checked), (el) => el.child(Icon("check", 14).text_color(t.muted)))
      .when(Boolean(item.more), (el) => el.child(Icon("chevron-right", 12).text_color(t.dim)));
  },

  // New, Rename or Delete, asked in place of the menu: a name field, or a question.
  askView(t) {
    const ask = this.ask;
    const name = nameOf(ask.target.path);
    const title =
      ask.kind === "new-file" ? "New file"
      : ask.kind === "new-folder" ? "New folder"
      : ask.kind === "rename" ? `Rename ${name}`
      : `Delete ${name}?`;
    const action = ask.kind === "delete" ? "Delete" : ask.kind === "rename" ? "Rename" : "Create";
    return v_flex()
      .id("files-ask")
      .w(MENU_WIDTH)
      .shadow_lg()
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .p(10)
      .gap(8)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.tab)
      .on_key_down((event, cx) => {
        if (event.keystroke === "escape") this.closeMenu();
        else if (event.keystroke === "enter" && ask.kind === "delete") this.submitAsk(cx);
        else return;
        cx.stop_propagation();
      })
      .child(div().font_medium().truncate().child(title))
      .when(ask.kind === "delete", (el) =>
        el.child(div().text_size(TEXT.small).text_color(t.muted).child(
          ask.target.dir ? "The folder and everything in it are deleted for good." : "It is deleted for good, not moved to the Trash.",
        )),
      )
      .when(ask.kind !== "delete", (el) => el.child(TextField({ id: "files-ask-name", state: ask.field, focused: true })))
      .when(Boolean(ask.error), (el) => el.child(div().text_size(TEXT.small).text_color(t.blocked).child(ask.error)))
      .child(
        div().flex().gap(6).justify_end()
          .child(Button({ id: "files-ask-cancel", label: "Cancel", onClick: () => this.closeMenu() }))
          .child(Button({ id: "files-ask-ok", label: ask.busy ? `${action}…` : action, primary: true, disabled: Boolean(ask.busy), onClick: (cx) => this.submitAsk(cx) })),
      );
  },

  menuView() {
    const t = theme();
    // The question takes the menu's place, at the click.
    if (this.ask) return this.popupRoot("files-ask-popup").child(this.askView(t));
    const target = props()?.target ?? this.menuTarget;
    let menu = panel(t, "files-menu").w(MENU_WIDTH)
      .on_mouse_move((event) => this.trackPointer(event));
    // Where each row starts, for its submenu to line up with it (the border and padding first).
    const tops = {};
    let y = 1;
    // Groups split by a line, without their titles: the rows say enough.
    this.menuItems(target).forEach((group, i) => {
      if (i) {
        menu.child(div().h(1).my(4).flex_none().bg(t.border));
        y += RULE;
      }
      for (const item of group) {
        tops[item.id] = y;
        menu.child(this.menuRow(t, item));
        y += ROW;
      }
    });
    this.rowTops = tops;
    // Scrolling only for a menu taller than the popup, as for the submenu below.
    if (y + 5 > MENU_POPUP_HEIGHT) menu = menu.h(MENU_POPUP_HEIGHT).overflow_y_scrollbar();
    const sub = this.submenu;
    // The menu sits at the click; the submenu on the side tree.js found room on.
    const left = props()?.side === "left";
    let list = null;
    if (sub) {
      // Level with its row, or higher where the list would run past the popup's bottom; a
      // list taller than the popup scrolls.
      const height = sub.items.reduce((h, item) => h + (item.rule ? RULE : ROW), 10);
      const top = Math.max(0, Math.min(sub.top - 1, MENU_POPUP_HEIGHT - height));
      // Scrolling only for a list taller than the popup: a scrolling box stretches to the
      // menu's height and would leave empty room under a short list.
      const longest = Math.max(0, ...sub.items.filter((item) => !item.rule).map((item) => item.label.length));
      const width = Math.round(Math.min(SUB_WIDTH, Math.max(SUB_MIN, ROW_CHROME + longest * CHAR)));
      list = panel(t, "files-submenu").w(width).mt(top)
        .when(height > MENU_POPUP_HEIGHT, (el) => el.h(MENU_POPUP_HEIGHT).overflow_y_scrollbar())
        .on_hover((hovered, cx) => {
          this.inSubmenu = hovered;
          if (hovered) this.hoveredRow = null;
        });
      for (const item of sub.items)
        list.child(item.rule ? div().h(1).my(4).flex_none().bg(t.border) : this.menuRow(t, item, true));
    }
    // The menu fades in and drops 4px into place, as the header's menus do (views/ui.js
    // Select, views/motion.js); a submenu only fades, so a quick pass over rows doesn't jolt.
    menu = appear(menu, "context-menu", { drop: true });
    if (list) list = appear(list, `context-submenu:${sub.id}`);
    return this.popupRoot("files-menu-popup")
      .gap(SUB_GAP)
      .when(left && Boolean(list), (el) => el.child(list))
      .child(menu)
      .when(!left && Boolean(list), (el) => el.child(list));
  },
};
