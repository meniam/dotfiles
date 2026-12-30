// The search row of the Git tabs, under the header, as the file tree has its filter row
// (views/filter.js in Myazin Files). Changes filters its files by path, on the list already
// read. Commits asks Git (git/search.js): message, author or hash, over the whole history.
// Each tab keeps its own words. The header's search button, "/" in the Changes list or the
// `search` command opens the row; Escape clears it, then closes it.
import { InputState, h_flex, v_flex } from "gpui-base";
import { div } from "gpui-kit";
import { theme } from "herdr";
import { readSearch, wordsOf } from "../git/search.js";
import { TextField } from "../../views/ui.js";
import { EmptyState, Loading, RAM } from "../../views/ui.js";
import { IconButton, Message } from "./ui.js";

// The same slide as the file tree's filter row (views/tree.js).
const SEARCH_HEIGHT = 45;
const SEARCH_MOTION = { duration: 120, easing: "ease-out" };
// Typing waits this long before Git is asked, so a word costs one search, not one a key.
const SEARCH_DELAY_MS = 300;
const PLACEHOLDER = { changes: "Filter changes", commit: "Search commits" };
export const SEARCH_TABS = Object.keys(PLACEHOLDER);

export const searchMethods = {
  initSearch(cx) {
    this.searches = {};
    this.found = null;
    this.searchToken = 0;
    for (const tab of SEARCH_TABS) {
      const entry = { state: InputState.new({ placeholder: PLACEHOLDER[tab] }), open: false, focused: false, closedAt: 0 };
      entry.state.on("change", (_e, cx) => {
        if (tab === "commit") this.queueCommitSearch(cx);
        // New words, new rows: the Changes cursor starts again from the top.
        else this.changeCursor = null;
        cx.notify();
      });
      entry.state.on("submit", (_e, cx) => this.submitSearch(tab, cx));
      entry.state.on("focus", (_e, cx) => {
        entry.focused = true;
        cx.notify();
      });
      entry.state.on("blur", (_e, cx) => {
        entry.focused = false;
        // With neither the keyboard nor words, the row hides, as the file tree's does.
        if (!this.searchText(tab) && entry.open) {
          entry.open = false;
          entry.closedAt = Date.now();
        }
        cx.notify();
      });
      this.searches[tab] = entry;
    }
  },

  searchOf(tab = this.shownTab()) {
    return this.searches?.[tab] ?? null;
  },

  searchText(tab = this.shownTab()) {
    return this.searchOf(tab)?.state.value().trim() ?? "";
  },

  searchShown(tab = this.shownTab()) {
    const entry = this.searchOf(tab);
    return Boolean(entry && (entry.open || this.searchText(tab)));
  },

  // The words Changes is filtered by; empty when it isn't.
  changeWords() {
    return wordsOf(this.searchText("changes"));
  },

  openSearch(cx) {
    const entry = this.searchOf();
    if (!entry) return false;
    entry.open = true;
    cx.notify();
    // The field exists from the next frame on.
    cx.timer.after(16, (cx) => {
      entry.state.focus();
      cx.notify();
    });
    return true;
  },

  closeSearch(tab, cx) {
    const entry = this.searchOf(tab);
    if (!entry) return;
    entry.open = false;
    this.clearSearch(tab, cx);
    if (tab === "changes") this.changesFocus?.focus();
  },

  clearSearch(tab, cx) {
    this.searchOf(tab)?.state.set_value("");
    if (tab === "commit") this.stopCommitSearch();
    else this.changeCursor = null;
    cx.notify();
  },

  // A new repository starts with no words in either tab.
  resetSearch() {
    if (!this.searches) return;
    for (const tab of SEARCH_TABS) {
      this.searches[tab].open = false;
      this.searches[tab].state.set_value("");
    }
    this.stopCommitSearch();
  },

  stopCommitSearch() {
    this.searchToken++;
    this.found = null;
  },

  // Enter: in Changes the first file that matches opens, as a click would; in Commits the
  // search runs now, without the typing delay.
  submitSearch(tab, cx) {
    if (tab === "commit") return this.runCommitSearch(cx);
    const item = (this.changeList ?? []).find((i) => i.kind === "file");
    if (!item) return;
    this.pick(item.file, item.scope, cx);
    this.markSeen(item.file, item.scope, cx);
  },

  queueCommitSearch(cx) {
    const token = ++this.searchToken;
    if (!this.searchText("commit")) {
      this.found = null;
      return;
    }
    cx.timer.after(SEARCH_DELAY_MS, (cx) => {
      if (token === this.searchToken) this.runCommitSearch(cx);
    });
  },

  // `more` keeps the words and reads one more page; otherwise the search starts over.
  runCommitSearch(cx, more = false) {
    const text = this.searchText("commit");
    if (!text || !this.root) return;
    const context = this.context;
    const token = ++this.searchToken;
    const page = this.settings.limits.commits_per_page;
    const same = this.found?.text === text && this.found.context === context;
    const limit = more && same ? this.found.limit + page : page;
    this.found = { text, context, limit, commits: same ? this.found.commits : [], done: false, loading: true, error: null };
    cx.notify();
    if (!this.hasHead) {
      this.found = { ...this.found, done: true, loading: false };
      return;
    }
    cx.spawn(async (cx) => {
      let result = null;
      let error = null;
      try {
        result = await readSearch((args) => this.git(args), text, limit);
      } catch (e) {
        error = e.message ?? String(e);
      }
      if (token !== this.searchToken || !this.isCurrent(context)) return;
      this.found = { ...this.found, ...(result ?? {}), loading: false, error };
      cx.notify();
      if (result) await this.loadCommitStats(result.commits, cx);
    });
  },

  // ── Drawing ───────────────────────────────────────────────────────────────

  // The header's search button, on the tabs that have a search.
  searchButton() {
    const tab = this.shownTab();
    const entry = this.searchOf(tab);
    if (!entry || !this.root) return null;
    const shown = this.searchShown(tab);
    return IconButton({
      id: "git-search",
      icon: "search",
      label: shown ? "Close search" : PLACEHOLDER[tab],
      onClick: (cx) => {
        // A press on the button blurs an empty field first, which hides it; that press
        // meant "close", so it doesn't open the row again.
        if (Date.now() - entry.closedAt < 400) return;
        if (shown) this.closeSearch(tab, cx);
        else this.openSearch(cx);
      },
    });
  },

  // The row slides open and shut: always drawn, its height and opacity change.
  searchSlide() {
    const tab = this.shownTab();
    const entry = this.searchOf(tab);
    if (!entry || !this.root) return null;
    const open = this.searchShown(tab);
    return div()
      .id("git-search-slide")
      .flex_none()
      .overflow_hidden()
      .h(open ? SEARCH_HEIGHT : 0)
      .opacity(open ? 1 : 0)
      .transition("height", SEARCH_MOTION)
      .transition("opacity", SEARCH_MOTION)
      .child(this.searchRow(tab, entry));
  },

  searchRow(tab, entry) {
    const t = theme();
    const text = this.searchText(tab);
    return h_flex()
      .id(`git-search-${tab}`)
      .flex_none()
      .px(10)
      .py(8)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .on_key_down((event, cx) => {
        if (event.keystroke === "escape") {
          if (text) this.clearSearch(tab, cx);
          else this.closeSearch(tab, cx);
        } else if (event.keystroke === "down" && tab === "changes" && text) this.focusChanges(cx);
        else return;
        cx.stop_propagation();
      })
      .child(TextField({ id: `git-search-input-${tab}`, state: entry.state, focused: entry.focused }))
      .when(Boolean(text), (el) =>
        el.child(IconButton({ id: `git-search-clear-${tab}`, icon: "close", label: "Clear search", small: true, onClick: (cx) => this.clearSearch(tab, cx) })),
      );
  },

  // The Commits tab while it has words: what Git found, newest first, without the graph,
  // whose lanes join only a whole history.
  renderFound() {
    const list = v_flex().id("commit-found").flex_1().min_h(0).overflow_y_scrollbar().p(6);
    const found = this.found;
    if (!found || (found.loading && !found.commits.length)) return list.child(Loading("commits-searching", "Searching history"));
    if (found.error) list.child(Message(found.error, true));
    if (!found.commits.length) {
      if (!found.error) list.child(EmptyState({ id: "commits-none", art: RAM.shrug, title: "No commits match", detail: "Message, author or hash" }));
      return list;
    }
    return this.commitList([{ scope: "found", label: "Found", count: `${found.commits.length}${found.done ? "" : "+"}`, commits: found.commits }], true);
  },
};
