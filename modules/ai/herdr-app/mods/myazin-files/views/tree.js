// The sidebar: the folder tree, and the box for a prompt to an agent.
import { appear, armed } from "./motion.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { openOverlay, shared, theme, window } from "herdr";
import { isLight } from "../files/file-icons.js";
import { openFolderLabel } from "../files/shell.js";
import { baseName, changeOf, holdsChange, markKey, TOTAL_ROWS } from "../files/model.js";
import { viewerEntries } from "../actions/open.js";
import { editorId, foundEditors, ownFileManager } from "../actions/outside.js";
import { agentName } from "../actions/agents.js";
import { TEXT, Button, IconButton, Chevron, FileIcon, Icon, markColor, Message, Panel, PanelHeader, StatusLetter, TextBox } from "./ui.js";

const INDENT = 14;
// Every row has a border, so the marker's doesn't move the text.
const CLEAR = "#00000000";
// The filter row's height (8px padding, a 28px field, 8px padding, its 1px rule) and how
// it slides.
const FILTER_HEIGHT = 45;
const FILTER_MOTION = { duration: 120, easing: "ease-out" };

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

  showRowMenu(target) {
    openOverlay({
      mod: "myazin-files",
      kind: "popup",
      width: 260,
      height: 520,
      props: { mode: "menu", target },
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

  // match: the row's place among the filter's matches, which decides whether it shows open.
  row(relative, name, dir, depth, t, light, match = null) {
    const path = `${this.root}/${relative}`;
    const open = match ? match.open : this.folders.has(relative);
    // A folder's own mark (ignored, a submodule) comes first, then the first change inside.
    const change = changeOf(this.marks, path);
    const inside = dir ? holdsChange(this.marks, path) : null;
    const color = markColor(change) ?? markColor(inside);
    const selected = !dir && Object.values(viewerEntries()).some((v) => v.file?.path === path);
    const marked = relative === this.cursor && this.showsCursor();
    return h_flex()
      .id(`files-row-${relative}`)
      .h(26)
      .flex_none()
      .pl(8 + depth * INDENT)
      .pr(8)
      .gap(6)
      .min_w(0)
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(marked ? t.accent : CLEAR)
      .text_size(TEXT.body)
      .cursor_pointer()
      .drag_paths([path], { on: this.on ?? null })
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((event, cx) => {
        this.cursor = relative;
        if (!this.filterText()) this.treeFocus.focus();
        if (!dir) this.clickFile(relative, event, cx);
        else if (match) this.revealFolder(relative, cx);
        else if (event?.click_count !== 2) this.toggleFolder(relative, cx);
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.showRowMenu(this.targetOf(relative, dir));
      })
      .child(dir ? Chevron(open) : div().w(14).flex_none())
      .child(FileIcon({ icons: this.fileIcons, path, dir, open, color: t.muted, light }))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .when(Boolean(color), (el) => el.text_color(color))
          .when(Boolean(match && !match.hit && !color), (el) => el.text_color(t.dim))
          .child(name),
      )
      .on_hover((hovered, cx) => {
        if (hovered) this.hotRow = relative;
        else if (this.hotRow === relative) this.hotRow = null;
        cx.notify();
      })
      // The right-click menu, for those who don't think to right-click.
      .when(this.hotRow === relative, (el) =>
        el.child(
          div()
            .id(`files-row-more-${relative}`)
            .flex_none()
            .px(5)
            .rounded(5)
            .text_color(t.dim)
            .hover((s) => s.bg(t.raised).text_color(t.foreground))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.showRowMenu(this.targetOf(relative, dir));
            })
            .child("⋯"),
        ),
      )
      // The Git status stays at the row's edge, after the menu button.
      .when(Boolean(change?.mark), (el) => el.child(StatusLetter(change)))
      .when(Boolean(inside), (el) => el.child(div().size(6).flex_none().rounded(3).bg(color)));
  },

  // The folder itself, first in the tree as in VS Code's explorer: its name in place of
  // the header's old badge, and a chevron that folds the whole tree.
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
      .text_size(TEXT.body)
      .font_medium()
      .cursor_pointer()
      .drag_paths([this.root], { on: this.on ?? null })
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.rootClosed = open;
        cx.notify();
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

  // The rows on show, in order, as data: what the tree draws and what the keys move through.
  visibleRows() {
    if (this.filterText()) return this.matches().rows;
    if (this.rootClosed) return [];
    const out = [];
    // `fresh` names the folder just opened above a row, so its rows fade in.
    const walk = (prefix, depth, fresh) => {
      for (const entry of this.entries.get(prefix) ?? []) {
        if (out.length >= TOTAL_ROWS) return;
        if (!this.dotfiles && entry.name.startsWith(".")) continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        out.push({ relative, name: entry.name, dir: entry.dir, depth, fresh });
        if (entry.dir && this.folders.has(relative))
          walk(relative, depth + 1, fresh ?? (armed(`open:${relative}`) ? `open:${relative}` : undefined));
      }
    };
    walk("", 0);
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
          ...editors.map((e) => ({ id: editorId(e), group: "Open", icon: "code", label: `Open in ${e.name}` })),
          { id: FINDER, group: "Open", icon: "folder", label: openFolderLabel(window()?.platform, ownFileManager()) },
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
      .overflow_y_scrollbar()
      .track_scroll(this.treeScroll)
      .track_focus(this.treeFocus)
      .on_key_down((event, cx) => this.treeKey(event, cx))
      .p(6);
    if (!this.root) body.child(Message("Select a space to see its files."));
    else if (this.filterText()) this.matchesView(body, t, light);
    else {
      const rows = this.visibleRows();
      body.child(this.rootRow(t, light));
      if (!rows.length && !this.loading && !this.rootClosed) body.child(Message("This folder is empty."));
      body.children(
        rows.map((r) => {
          const row = this.row(r.relative, r.name, r.dir, r.depth + 1, t, light);
          return r.fresh ? appear(row, r.fresh) : row;
        }),
      );
      if (rows.length >= TOTAL_ROWS) body.child(Message(`Showing the first ${TOTAL_ROWS} rows.`));
      else if (this.limited) body.child(Message("File list limited to 500 entries per folder and 5,000 total."));
      // A folder revealed from the filter is scrolled to once its row is there.
      const at = this.scrollTo ? rows.findIndex((r) => r.relative === this.scrollTo) : -1;
      if (at !== -1) {
        this.treeScroll.scroll_to_item(at);
        this.scrollTo = null;
      }
    }
    root.child(appear(body, "panel-body", { grow: true }));
    if (this.composer) root.child(this.composerView());
    return root;
  },
};
