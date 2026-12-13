// The sidebar: the folder tree, and the box for a prompt to an agent.
import { appear, armed } from "./motion.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { openOverlay, setShared, settings, shared, spaces, theme, window } from "herdr";
// The path whose right-click menu is open.
export const MENU_FOR = "myazin-files.menu-for";
import { isLight } from "../files/file-icons.js";
import { openFolderLabel } from "../files/shell.js";
import { baseName, changeOf, holdsChange, markKey } from "../files/model.js";
import { viewerEntries } from "../actions/open.js";
import { appIcons, editorId, foundEditors, ownFileManager } from "../actions/outside.js";
import { agentName } from "../actions/agents.js";
import { MENU_POPUP_HEIGHT, MENU_POPUP_WIDTH, MENU_WIDTH, SUB_SPAN } from "./context-menu.js";
import { TEXT, Button, EmptyState, IconButton, Chevron, FileIcon, Icon, RAM, activeFill, fieldBorder, hairline, markColor, Message, Panel, PanelHeader, StatusLetter, TextBox } from "./ui.js";

// Where the menu goes for a click at `x` (window pixels; null: Herdr's pointer default).
// Widths are the mod's, which Herdr scales by settings().zoom.
function menuPlace(x) {
  let width = null;
  try {
    width = globalThis.window?.viewport_size?.()?.width ?? null;
  } catch {}
  if (typeof x !== "number" || !width) return { menuX: null, popupX: null, side: "right" };
  const zoom = settings()?.zoom || 1;
  const menu = MENU_WIDTH * zoom, sub = SUB_SPAN * zoom;
  // At the click; near the window's right edge, moved left only as far as it must.
  const menuX = Math.max(0, Math.min(x, width - menu));
  const side = menuX + menu + sub <= width ? "right" : "left";
  return { menuX, popupX: side === "right" ? menuX : Math.max(0, menuX - sub), side };
}

const INDENT = 14;
const ROW_HEIGHT = 26;
// Every row has a border, so the marker's doesn't move the text.
const CLEAR = "#00000000";
// The filter row's height (8px padding, a 28px field, 8px padding, its 1px rule) and how
// it slides.
const FILTER_HEIGHT = 45;
const FILTER_MOTION = { duration: 120, easing: "ease-out" };

// A name with the filter's matched letters lit (files/filter.js marks): bold, in the lavender
// of the cursor and the focused field (fieldBorder). Themes don't all have `hit`.
function litName(name, marks, t) {
  const lavender = fieldBorder(t, true);
  const lit = new Set(marks);
  const parts = [];
  [...name].forEach((ch, i) => {
    const on = lit.has(i);
    if (parts.length && parts[parts.length - 1][1] === on) parts[parts.length - 1][0] += ch;
    else parts.push([ch, on]);
  });
  return h_flex()
    .min_w(0)
    .overflow_hidden()
    .children(parts.map(([text, on]) => div().flex_none().when(on, (el) => el.text_color(lavender).font_bold()).child(text.replace(/ /g, "\u00a0"))));
}

export const treeMethods = {
  // What a menu or an agent needs to know about a row, all of it plain data: it crosses to
  // the menu's own copy of this mod.
  targetOf(relative, dir) {
    const path = `${this.root}/${relative}`;
    const key = markKey(path);
    const change = changeOf(this.marks, path);
    const top = this.top && markKey(this.top);
    return {
      path,
      root: this.root,
      on: this.on ?? null,
      top: this.top,
      dir,
      relative: top && key.startsWith(`${top}/`) ? key.slice(top.length + 1) : relative,
      changed: Boolean(change?.mark) && change.kind !== "submodule",
      staged: Boolean(change?.staged),
    };
  },

  // The menu opens at the click, moved left only as far as the window's edge needs.
  // The popup is wide enough for a submenu beside it, on the side with room (views/
  // context-menu.js), and has no frame of Herdr's: the menu draws its own and the room for
  // the submenu stays clear until one opens.
  showRowMenu(target, event, cx) {
    // The row stays marked while its menu is open: the menu's copy clears this when it
    // closes (main.js close), and the panel's follow() notices.
    this.menuFor = target.path;
    setShared(MENU_FOR, target.path);
    cx?.notify();
    const { menuX, popupX, side } = menuPlace(event?.position?.x);
    const y = event?.position?.y;
    openOverlay({
      mod: "myazin-files",
      kind: "popup",
      width: MENU_POPUP_WIDTH,
      height: MENU_POPUP_HEIGHT,
      frame: "none",
      ...(popupX !== null && y !== undefined ? { at: { x: popupX, y } } : {}),
      props: { mode: "menu", target, side },
    });
  },

  fileOf(relative) {
    return { path: `${this.root}/${relative}`, root: this.root, on: this.on ?? null };
  },

  clickFile(relative, event, cx) {
    const file = this.fileOf(relative);
    if (event?.click_count === 2) this.keepFile(file, cx);
    else this.openFile(file, cx);
  },

  // Only files open in the active tab take the selection fill.
  openFiles() {
    const out = new Set();
    const space = spaces().find((s) => s.active);
    const tab = space?.tabs?.find((t) => t.active)?.id;
    for (const v of Object.values(viewerEntries())) {
      // A viewer whose tab isn't bound yet is one that opens just now, in the shown space.
      const here = v.tab ? v.tab === tab : v.space === space?.id && Date.now() - (v.at ?? 0) < 1500;
      if (here && v.file?.path) out.add(`${v.file.on ?? ""}\0${v.file.path}`);
    }
    return out;
  },

  row(relative, name, dir, depth, t, light, match, openFiles) {
    const path = `${this.root}/${relative}`;
    const open = match ? match.open : this.folders.has(relative);
    // A folder's own mark (ignored, a submodule) comes first, then the first change inside.
    const change = changeOf(this.marks, path);
    const inside = dir ? holdsChange(this.marks, path) : null;
    const color = markColor(change) ?? markColor(inside);
    const selected = !dir && openFiles.has(`${this.on ?? ""}\0${path}`);
    const marked = (relative === this.cursor && this.showsCursor()) || path === this.menuFor;
    return h_flex()
      .id(`files-row-${relative}`)
      .h(ROW_HEIGHT)
      .flex_none()
      .pl(8 + depth * INDENT)
      .pr(8)
      .gap(6)
      .min_w(0)
      .items_center()
      .rounded(7)
      // The keyboard cursor: a lavender hairline, as a focused field (fieldBorder).
      .border(hairline())
      .border_color(marked ? fieldBorder(t, true) : CLEAR)
      .text_size(TEXT.body)
      .cursor_pointer()
      .drag_paths([path], { on: this.on ?? null })
      .when(selected, (el) => el.bg(activeFill(t)))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .child(dir ? Chevron(open) : div().w(14).flex_none())
      .child(FileIcon({ icons: this.fileIcons, path, dir, open, color: t.muted, light }))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .when(Boolean(color), (el) => el.text_color(color))
          .when(Boolean(match && !match.hit && !color), (el) => el.text_color(t.dim))
          .child(match?.marks?.length ? litName(name, match.marks, t) : name),
      )
      // The Git status stays at the row's edge.
      .when(Boolean(change?.mark), (el) => el.child(StatusLetter(change)))
      .when(Boolean(inside), (el) => el.child(div().size(6).flex_none().rounded_full().bg(color)));
  },

  // Virtual rows cannot register handlers. Resolve clicks against the same snapshot
  // as the visible range, even if a refresh has reordered the tree in the meantime.
  rowList(rows, t, light, filtered = false) {
    const open = this.openFiles();
    const context = this.context;
    const id = filtered ? "files-matches" : "files-tree";
    const find = (key) => this.context === context && rows.find((r) => r.relative === key);
    const list = v_virtual_list(id, rows.length, ROW_HEIGHT, (i) => rows[i].relative, (range) => {
      const visible = [];
      for (let i = range.start; i < range.end; i++) {
        const r = rows[i];
        if (r.more !== undefined) {
          visible.push(h_flex().h(ROW_HEIGHT).items_center().pl(8 + (r.depth + 1) * INDENT)
            .rounded(7).cursor_pointer().text_size(TEXT.body).text_color(t.foreground)
            .border(hairline()).border_color(this.cursor === r.relative ? fieldBorder(t, true) : CLEAR)
            .hover((el) => el.bg(t.hover)).child("Show more…"));
          continue;
        }
        const row = this.row(r.relative, r.name, r.dir, r.depth + (filtered ? 0 : 1), t, light, filtered ? r : null, open);
        visible.push(r.fresh && armed(r.fresh) ? appear(row, r.fresh) : row);
      }
      return visible;
    })
      .track_scroll(this.treeScroll)
      .flex_1()
      .min_h(0)
      .on_item_click((key, cx) => {
        const row = find(key);
        if (!row) return;
        this.cursor = key;
        if (!filtered) this.treeFocus.focus();
        if (row.more !== undefined) this.moreEntries(row.more, cx);
        else if (!row.dir) this.clickFile(key, this.treePress, cx);
        else if (filtered) this.revealFolder(key, cx);
        else if (this.treePress?.click_count !== 2) this.toggleFolder(key, cx);
      })
      .on_item_secondary_click((key, event, cx) => {
        cx.stop_propagation();
        const row = find(key);
        if (row && row.more === undefined) this.showRowMenu(this.targetOf(key, row.dir), event, cx);
      });
    return v_flex().relative().flex_1().min_h(0).min_w(0)
      .on_mouse_move((event, cx) => {
        if (filtered || context !== this.context || event.pressed_button) return;
        const y = event.local_position.y / (settings().zoom || 1) + this.treeScroll.offset().y;
        const row = rows[Math.floor(y / ROW_HEIGHT)];
        this.hoverFolder(row?.dir ? row.relative : null, cx);
      })
      .on_hover((inside, cx) => { if (!inside) this.hoverFolder(null, cx); })
      .on_mouse_down("left", (event) => { this.treePress = event; })
      .child(list)
      .child(Scrollbar.vertical(id).absolute().inset_0());
  },

  // VirtualListScrollHandle aligns to the top by default. Keep the viewport still
  // when the keyboard moves within it, and scroll just enough at either edge.
  revealRow(index) {
    const y = this.treeScroll.offset().y;
    const height = this.treeScroll.viewport_size().height;
    if (index * ROW_HEIGHT < y || height < ROW_HEIGHT) this.treeScroll.scroll_to_item(index);
    else if ((index + 1) * ROW_HEIGHT > y + height)
      this.treeScroll.scroll_to_item(index + 1 - Math.floor(height / ROW_HEIGHT));
  },

  // The tree itself, for the menu of its empty space: what that menu shows depends on.
  treeTarget() {
    return {
      tree: true,
      path: null,
      root: this.root,
      on: this.on ?? null,
      loading: Boolean(this.loading),
      dotfiles: Boolean(this.dotfiles),
      canCollapse: !this.filterText() && this.folders.size > 0,
    };
  },

  // The folder the tree shows, as a menu's target. `isRoot`: the menu leaves out what
  // would move or remove the whole folder (Cut, Duplicate, Rename, Trash, Delete).
  rootTarget() {
    const top = this.top && markKey(this.top);
    const key = markKey(this.root);
    return {
      path: this.root,
      root: this.root,
      on: this.on ?? null,
      top: this.top,
      dir: true,
      isRoot: true,
      relative: top && key.startsWith(`${top}/`) ? key.slice(top.length + 1) : ".",
      changed: false,
      staged: false,
    };
  },

  rootRow(t, light) {
    const open = !this.rootClosed;
    const color = markColor(holdsChange(this.marks, this.root));
    return h_flex()
      .id("files-row-root")
      .h(26)
      .flex_none()
      .pl(8)
      .pr(8)
      .gap(6)
      .min_w(0)
      .items_center()
      .rounded(7)
      // Marked as a row is while its menu is open.
      .border(hairline())
      .border_color(this.root === this.menuFor ? fieldBorder(t, true) : CLEAR)
      .text_size(TEXT.body)
      .font_medium()
      .cursor_pointer()
      .drag_paths([this.root], { on: this.on ?? null })
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.rootClosed = open;
        cx.notify();
      })
      .on_mouse_down("right", (event, cx) => {
        cx.stop_propagation();
        this.showRowMenu(this.rootTarget(), event, cx);
      })
      .child(Chevron(open))
      .child(FileIcon({ icons: this.fileIcons, path: this.root, dir: true, open, color: t.muted, light }))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .when(Boolean(color), (el) => el.text_color(color))
          .child(baseName(this.root) || this.root),
      );
  },

  // Each sorted listing is immutable. Rebuild only the row descriptions
  // for listings that changed. Keep directory positions for cheap expansion.
  folderRows(list, prefix, depth, fresh) {
    const cache = this.folderRowCache ??= new WeakMap();
    const known = cache.get(list);
    // A reveal shows the hidden names on its way with dotfiles off (fileops.js followReveal).
    const shown = this.revealShown ?? null;
    if (known && known.prefix === prefix && known.dotfiles === this.dotfiles && known.fresh === fresh && known.shown === shown) return known;
    const rows = [], directories = [];
    for (const entry of list) {
      const relative = prefix ? prefix + "/" + entry.name : entry.name;
      if (!this.dotfiles && entry.name.startsWith(".") && !shown?.has(relative)) continue;
      if (entry.dir) directories.push(rows.length);
      rows.push({ relative, name: entry.name, dir: entry.dir, depth, fresh });
    }
    const group = { prefix, dotfiles: this.dotfiles, fresh, shown, rows, directories };
    cache.set(list, group);
    return group;
  },

  // The tree and keyboard share the same snapshot. Join unchanged ranges by
  // reference so an old frame can still resolve clicks against its own rows.
  visibleRows() {
    if (this.filterText()) return this.matches().rows;
    if (this.rootClosed) return [];
    const cached = this.rowCache;
    if (cached?.entries === this.entries && cached.dotfiles === this.dotfiles && cached.shown === (this.revealShown ?? null)) return cached.rows;
    const chunks = [];
    const walk = (prefix, depth, fresh) => {
      const list = this.entries.get(prefix);
      if (!list) return;
      const { rows, directories } = this.folderRows(list, prefix, depth, fresh);
      let start = 0;
      for (const i of directories) {
        const path = rows[i].relative;
        if (!this.entries.has(path) || !this.folders.has(path)) continue;
        chunks.push(rows.slice(start, i + 1));
        start = i + 1;
        walk(path, depth + 1, fresh ?? (armed("open:" + path) ? "open:" + path : undefined));
      }
      if (!start) chunks.push(rows);
      else if (start < rows.length) chunks.push(rows.slice(start));
      if (this.more?.has(prefix)) chunks.push([{ relative: prefix + "/", more: prefix, depth }]);
    };
    walk("", 0);
    const out = chunks.length < 512 ? [].concat(...chunks) : chunks.flat();
    this.rowCache = { entries: this.entries, dotfiles: this.dotfiles, shown: this.revealShown ?? null, rows: out };
    return out;
  },

  // The panel's "⋯" menu: the whole folder in an editor or Finder/Explorer/the file
  // manager (this computer's apps only), Refresh, then the tree's tools: dotfiles,
  // collapse all.
  folderMenu(t) {
    const FINDER = "finder";
    const DOTFILES = "dotfiles";
    const COLLAPSE = "collapse";
    const REFRESH = "refresh";
    // A folder opens in a code editor; Typora reads only markdown files.
    const editors = this.on ? [] : foundEditors().filter((e) => !e.markdown);
    const open = this.on
      ? []
      : [
          // The apps' own icons where read (actions/outside.js readAppIcons), as in the right-click menu.
          ...editors.map((e) => ({ id: editorId(e), group: "Open", icon: "code", picture: appIcons()[e.bundle], label: `Open in ${e.name}` })),
          {
            id: FINDER,
            group: "Open",
            icon: "folder",
            picture: ownFileManager() ? undefined : appIcons().finder,
            label: openFolderLabel(window()?.platform, ownFileManager()),
          },
        ];
    return this.chooser({
      id: "files-folder",
      accessibilityLabel: "More",
      width: 200,
      trigger: div()
        .id("files-folder-trigger")
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.dim)
        .cursor_pointer()
        .accessibility_label("More")
        .tooltip("More")
        .hover((el) => el.bg(t.hover).text_color(t.foreground))
        .child(Icon("more", 15)),
      choices: [
        ...open,
        { id: REFRESH, group: "Tree", icon: "refresh", label: this.loading ? "Refreshing…" : "Refresh" },
        {
          id: DOTFILES,
          group: "Tree",
          icon: this.dotfiles ? "eye-off" : "eye",
          label: this.dotfiles ? "Hide dotfiles" : "Show dotfiles",
        },
        {
          id: COLLAPSE,
          group: "Tree",
          icon: "chevrons-down-up",
          label: "Collapse all",
          disabled: Boolean(this.filterText()) || this.folders.size === 0,
        },
      ],
      onChoose: (id, cx) => {
        if (id === REFRESH) this.refresh(cx);
        else if (id === DOTFILES) this.toggleDotfiles(cx);
        else if (id === COLLAPSE) this.collapseAll(cx);
        else if (id === FINDER) this.openFolder(this.root);
        else this.openInEditor(editors.find((e) => editorId(e) === id), this.root);
      },
    });
  },

  composerView() {
    const t = theme();
    const { target, address } = this.composer;
    const agent = this.agentAt(address);
    return v_flex()
      .id("files-composer")
      .flex_none()
      .p(10)
      .gap(8)
      .border_t(1)
      .border_color(t.border)
      .child(
        div()
          .truncate()
          .text_size(TEXT.small)
          .font_medium()
          .child(agent ? `Send to ${agentName(agent)}` : "That agent is no longer running."),
      )
      .child(div().truncate().text_size(TEXT.caption).text_color(t.dim).child(target.relative))
      .child(TextBox({ id: "files-prompt", state: this.editor, label: "What should it do?", focused: Boolean(this.editorFocused) }))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(
            Button({
              id: "files-prompt-close",
              label: "Close",
              onClick: (cx) => this.closeComposer(cx),
            }),
          )
          .child(
            Button({
              id: "files-prompt-send",
              label: this.sending ? "Sending…" : "Send",
              primary: true,
              disabled: this.sending || !agent || !this.editor.value().trim(),
              onClick: (cx) => this.sendToAgent(cx),
            }),
          ),
      );
  },

  sidebarView() {
    const t = theme();
    const light = isLight(t.background);
    const failure = this.error ?? this.treeError ?? shared("myazin-files.error");
    const root = Panel({ id: "myazin-files" }).child(
      PanelHeader()
        .child(
          // With Git inside the panel, the tab strip (Files, Changes, Commits, PRs) is the title.
          this.git
            ? this.git.renderTabStrip("files")
            : h_flex()
                .id("files-title")
                .flex_1()
                .min_w(0)
                .gap(6)
                .items_center()
                .child(div().flex_none().font_medium().child("Files")),
        )
        .when(Boolean(this.root), (el) =>
          el
            .child(
              IconButton({
                id: "files-search",
                icon: "search",
                label: this.filterShown() ? "Close filter" : "Filter files",
                onClick: (cx) => {
                  // A press on the button blurs an empty filter first, which hides it; that
                  // press meant "close", so it doesn't open the filter again.
                  if (Date.now() - (this.filterClosedAt ?? 0) < 400) return;
                  if (this.filterShown()) this.closeFilter(cx);
                  else this.openFilter(cx);
                },
              }),
            )
            .child(this.folderMenu(t)),
        ),
    );
    // The filter row slides open and shut: always drawn, its height and opacity change and
    // Herdr animates them.
    if (this.root) {
      const open = this.filterShown();
      root.child(
        div()
          .id("files-filter-slide")
          .flex_none()
          .overflow_hidden()
          .h(open ? FILTER_HEIGHT : 0)
          .opacity(open ? 1 : 0)
          .transition("height", FILTER_MOTION)
          .transition("opacity", FILTER_MOTION)
          .child(this.filterRow(t)),
      );
    }
    if (failure) root.child(Message(failure, true));
    if (shared("myazin-files.cleanupOverflow")) root.child(Message("Image cache cleanup is pending. Keep Myazin Files open to retry.", true));
    if (this.notice) root.child(Message(this.notice));
    const body = v_flex()
      .id("files-list")
      .flex_1()
      .min_h(0)
      .min_w(0)
      .overflow_hidden()
      .track_focus(this.treeFocus)
      .on_key_down((event, cx) => this.treeKey(event, cx))
      // The empty space below and between the rows (they stop their own right clicks):
      // the header's "⋯" menu, at the click.
      .on_mouse_down("right", (event, cx) => {
        if (this.root) this.showRowMenu(this.treeTarget(), event, cx);
      })
      .p(6);
    if (!this.root) body.child(Message("Select a space to see its files."));
    else if (this.filterText()) this.matchesView(body, t, light);
    else {
      const rows = this.visibleRows();
      body.child(this.rootRow(t, light));
      if (!rows.length && !this.loading && !this.rootClosed) body.child(EmptyState({ id: "files-empty", art: RAM.looking, title: "Empty folder" }));
      if (rows.length) body.child(this.rowList(rows, t, light));
      // A folder revealed from the filter is scrolled to once its row is there.
      const at = this.scrollTo ? rows.findIndex((r) => r.relative === this.scrollTo) : -1;
      if (at !== -1) {
        this.restoreRow = null;
        this.revealRow(at);
        this.scrollTo = null;
      } else if (this.restoreRow != null && !this.rootClosed && (rows.length > this.restoreRow || !this.loading)) {
        if (rows.length) this.treeScroll.scroll_to_item(Math.min(this.restoreRow, rows.length - 1));
        this.restoreRow = null;
      }
    }
    root.child(appear(body, "panel-body", { grow: true }));
    if (this.composer) root.child(this.composerView());
    return root;
  },
};
