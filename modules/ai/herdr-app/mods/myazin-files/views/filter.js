// The filter row under the header, and the matches it shows in place of the tree.
import { h_flex } from "gpui-base";
import { findMatches, foldersTo, matchRows, MAX_INDEXED, MAX_MATCHES } from "../files/filter.js";
import { IconButton, Loading, Message, TextField } from "./ui.js";

const thousands = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export const filterMethods = {
  filterText() {
    return this.filter?.value().trim() ?? "";
  },

  clearFilter(cx) {
    this.filter.set_value("");
    cx.notify();
  },

  // The filter row hides until the header's search button or "/" asks for it, and goes
  // again from the same button, Escape on an empty field, or losing the keyboard while empty.
  filterShown() {
    return Boolean(this.filterOpen || this.filterText());
  },

  // One panel serves every space, so each space keeps its own filter: on a switch, the
  // words and whether the row was open are stored for the space left and restored for the
  // one arrived at (empty and closed the first time). Kept while Herdr runs.
  swapFilter(space, cx) {
    this.filterBySpace ??= new Map();
    if (this.filterSpace !== undefined)
      this.filterBySpace.set(this.filterSpace, { text: this.filter.value(), open: Boolean(this.filterOpen) });
    const saved = this.filterBySpace.get(space);
    this.filterSpace = space;
    this.filterOpen = saved?.open ?? false;
    const text = saved?.text ?? "";
    if (text !== this.filter.value()) this.filter.set_value(text);
    cx.notify();
  },

  openFilter(cx) {
    this.filterOpen = true;
    cx.notify();
    // The field exists from the next frame on.
    cx.timer.after(16, (cx) => {
      this.filter.focus();
      cx.notify();
    });
  },

  closeFilter(cx) {
    this.filterOpen = false;
    this.filter.set_value("");
    this.treeFocus.focus();
    cx.notify();
  },

  // Worked out again only when the words, the list of files or the dotfiles choice change,
  // not on every redraw.
  matches() {
    const text = this.filterText();
    const index = this.index?.key === this.key ? this.index : null;
    const { dotfiles } = this;
    if (this.matched?.index !== index || this.matched?.text !== text || this.matched?.dotfiles !== dotfiles) {
      const found = findMatches(index, text, { dotfiles });
      this.matched = { index, text, dotfiles, ...found, rows: matchRows(found.hits) };
    }
    return this.matched;
  },

  // Enter opens the marked match, else the first file that matches, as a click would.
  openFirstMatch(cx) {
    const row = this.matches().rows.find((r) => r.relative === this.cursor);
    if (row) return this.activateRow(row, cx);
    const hit = this.matches().hits.find((h) => !h.dir);
    if (hit) this.openFile(this.fileOf(hit.path), cx);
  },

  // A folder picked from the matches opens in the tree, with the filter cleared and the tree
  // holding the keyboard on it. Its folders are read here, as a click on a chevron does: a
  // refresh skips a tree that is still loading.
  revealFolder(relative, cx) {
    const { root, on, context } = this;
    const folders = foldersTo(relative, true);
    for (const folder of folders) this.folders.add(folder);
    this.scrollTo = relative;
    this.filterOpen = false;
    this.clearFilter(cx);
    this.cursor = relative;
    this.treeFocus.focus();
    cx.spawn(async (cx) => {
      try {
        for (const folder of folders) {
          if (!this.current(context)) return;
          await this.loadFolder(folder, root, on, context);
        }
      } catch (e) {
        if (this.current(context)) this.treeError = e.message ?? String(e);
      }
      cx.notify();
    });
  },

  filterRow(t) {
    const text = this.filterText();
    return h_flex()
      .id("files-filter")
      .flex_none()
      .px(10)
      .py(8)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .on_key_down((event, cx) => {
        if (!text) {
          if (event.keystroke !== "escape") return;
          this.closeFilter(cx);
          cx.stop_propagation();
          return;
        }
        if (event.keystroke === "escape") this.clearFilter(cx);
        else if (event.keystroke === "down" || event.keystroke === "up") this.moveCursor(event.keystroke === "down" ? 1 : -1, cx);
        else return;
        cx.stop_propagation();
      })
      .child(TextField({
        id: "files-filter-input",
        state: this.filter,
        focused: Boolean(this.filterFocused),
      }))
      .when(Boolean(text), (el) =>
        el.child(
          IconButton({ id: "files-filter-clear", icon: "close", label: "Clear filter", small: true, onClick: (cx) => this.clearFilter(cx) }),
        ),
      );
  },

  matchesView(body, t, light) {
    if (this.indexError) return body.child(Message(this.indexError, true));
    const { hits, more, rows, index } = this.matches();
    if (!index) return body.child(Loading("files-searching", "Searching"));
    if (!hits.length) return body.child(Message("No matches."));
    this.openNow = this.openFiles();
    body.children(rows.map((r) => this.row(r.relative, r.name, r.dir, r.depth, t, light, r)));
    this.openNow = null;
    if (more) body.child(Message(`Showing the first ${MAX_MATCHES} matches.`));
    if (index.capped) body.child(Message(`This folder is large, so only part of it was searched (at most ${thousands(MAX_INDEXED)} files).`));
    return body;
  },
};
