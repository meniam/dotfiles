// The sidebar: its tabs, options menu, file groups and commit views.
import { appear, arm } from "../../views/motion.js";
import { div, list } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, TextView, v_virtual_list } from "gpui-base";
import { theme, shared, setShared, settings } from "herdr";
import { fileTree, unwrapBody, formatDate } from "../git/model.js";
import { syncAction } from "../git/reads.js";
import { pathMatches } from "../git/search.js";
import { layoutLanes } from "../git/lanes.js";
import { recap } from "../git/github.js";
import { exec } from "herdr";
import { EmptyState, GIT_COLORS, Loading, RADIUS, RAM, activeFill } from "../../views/ui.js";
import { PathBuilder } from "gpui-kit";
import {
  TEXT,
  SPIN_MS,
  codeFont,
  FileIcon,
  Icon,
  Chevron,
  Panel,
  PanelHeader,
  HeaderTab,
  IconButton,
  TextButton,
  SyncButton,
  GroupHeader,
  Row,
  DiffStat,
  SIZE,
  StatusLetter,
  ChevronSlot,
  statusColor,
  Message,
  Menu,
  MenuDivider,
  MenuOption,
  TextBox,
  SplitButton,
  SplitTrigger,
} from "./ui.js";

// The failure message's height limit, in px: its default and the range dragging allows.
const NOTE_HEIGHT = 160;
const NOTE_MIN = 60;
const NOTE_MAX = 600;

// A file's added and deleted lines in a group: the index's, the work tree's or the commit's.
const fileStats = (file, scope) =>
  scope === "staged" ? file.stagedStats : scope === "unstaged" ? file.unstagedStats : file;

// The lines of all a group's listed files together, for its header.
const sumStats = (files, scope) =>
  files.reduce(
    (sum, file) => {
      const own = fileStats(file, scope);
      return { add: sum.add + (own?.add || 0), del: sum.del + (own?.del || 0) };
    },
    { add: 0, del: 0 },
  );

// Its status letter in a group.
const fileStatus = (file, scope) =>
  scope === "staged" ? file.stagedStatus : scope === "unstaged" ? file.unstagedStatus : file.status;

// The colour a folder takes from a file, as in VS Code: deleted files don't tint folders.
const folderTint = (file, scope) => {
  const status = fileStatus(file, scope);
  return status === "D" ? null : statusColor(status, scope);
};

const VIEWS = [
  { id: "flat", label: "Flat list", icon: "flat" },
  { id: "tree", label: "Tree list", icon: "tree" },
];
// The changes list draws only the rows on screen, so a checkout with thousands of changes
// stays within Herdr's render budget. Rows there can't hold handlers: the list takes the
// click and tells a row's button from the row by how far from the right edge it was pressed.
const ROW_BUTTON_ZONE = 38; // List padding, row padding and a small icon button, in px.
const HEADER_BUTTON_ZONE = 100; // The same with a "Stage all" text button.
// The groups' names in the file tree's colours (views/ui.js GIT_COLORS): unstaged blue as
// a modified file, staged yellow as a staged one, committed green as an added one.
const GROUP_COLORS = { unstaged: GIT_COLORS.modified, staged: GIT_COLORS.stageModified, committed: GIT_COLORS.added };

// The tabs' names in a narrow panel.
const TAB_SHORT = { Changes: "Chg", Commits: "Cmt" };
// How wide the tabs are with their full names: a pill's padding and border (22), the text
// at about 7 px a character (13 px text), " · n" after a name with a count, 4 between pills;
// the strip's own -8 margin gives it 8 more.
function fullTabsWidth(tabs) {
  const text = (label, count) => label.length + (count == null ? 0 : 3 + String(count).length);
  return tabs.reduce((sum, [label, count]) => sum + 22 + 7 * text(label, count), 0) + 4 * (tabs.length - 1) - 8;
}

const BULK = {
  unstaged: { action: "stage", icon: "plus", label: "Stage all" },
  staged: { action: "unstage", icon: "minus", label: "Unstage all" },
};

// The graph column: lane width and padding in px, and how many lanes show before it clips.
const COMMIT_ROW = 42;
const GRAPH_LANE = 12;
const GRAPH_PAD = 4;
const GRAPH_MAX_LANES = 6;

const LAYOUTS = [
  { id: "inline", label: "Inline diff", icon: "diff-inline" },
  { id: "split", label: "Side-by-side diff", icon: "diff-split" },
];

export const sidebarMethods = {
  // ── Preferences ───────────────────────────────────────────────────────────

  setTab(tab, cx) {
    this.tool = null;
    if (tab !== this.tab) arm("panel-body", cx);
    this.tab = tab;
    localStorage.setItem("tab", tab);
    if (tab === "commit") this.loadCommits(cx);
    if (tab === "prs") this.loadPRs(cx);
    cx.notify();
  },

  // PRs is a tab only while the repository has open pull requests. Opened before the
  // list came, it waits for it; once the list is empty the panel falls back to Changes,
  // and the choice comes back with the next pull request.
  hasPRsTab() {
    if (!this.repo) return false;
    if (this.prs?.length) return true;
    return this.tab === "prs" && this.prs === null && !this.prsError;
  },

  shownTab() {
    return this.tab === "prs" && !this.hasPRsTab() ? "changes" : this.tab;
  },

  setView(view, cx) {
    this.view = view;
    localStorage.setItem("view", view);
    cx.notify();
  },

  toggleGroup(scope, cx) {
    if (!this.collapsed.delete(scope)) this.collapsed.add(scope);
    localStorage.setItem("collapsed", JSON.stringify([...this.collapsed]));
    cx.notify();
  },

  diffLayoutSwitch() {
    const t = theme();
    return h_flex().flex_none().items_center().gap(2).children(
      LAYOUTS.map(({ id, icon, label }) => {
        const selected = this.diffLayout === id;
        return IconButton({
          id: "diff-layout-" + id,
          icon,
          label,
          small: true,
          disabled: selected,
          onClick: (cx) => this.setDiffLayout(id, cx),
        }).when(selected, (el) => el.bg(activeFill(t)).text_color(t.foreground));
      }),
    );
  },

  setDiffLayout(style, cx) {
    this.diffLayout = style;
    localStorage.setItem("diff-layout", style);
    setShared("myazin-git.diff-layout", style);
    cx.notify();
  },

  // ── Sidebar ───────────────────────────────────────────────────────────────

  render() {
    if (this.mode === "panel-key") return div();
    if (this.mode === "pane-header") return this.renderPaneHeader();
    if (this.mode === "diff") return this.renderDiff();
    return Panel({ id: "myazin-git" })
      .when(Boolean(this.noteDrag), (el) =>
        el
          .cursor_row_resize()
          .on_mouse_move((e, cx) => {
            if (e.pressed_button !== "left") return this.endNoteDrag();
            const zoom = settings().zoom || 1;
            const next = this.noteDrag.height + (this.noteDrag.y - e.position.y) / zoom;
            const most = Math.min(NOTE_MAX, this.noteContent ?? NOTE_MAX);
            this.noteHeight = Math.round(Math.max(NOTE_MIN, Math.min(most, next)));
            cx.notify();
          })
          .on_mouse_up("left", (_e, cx) => {
            this.endNoteDrag();
            cx.notify();
          }),
      )
      .child(this.renderHeader())
      .when(!this.tool && Boolean(this.searchSlide()), (el) => el.child(this.searchSlide()))
      .child(
        // The tab's content fades in on a switch (views/motion.js); the header stays.
        appear(
          v_flex()
            .id("git-body")
            .flex_1()
            .min_h(0)
            .child(
              this.tool ? this.renderTool() : this.shownTab() === "prs"
                ? this.renderPRs()
                : this.shownTab() === "commit"
                  ? this.selectedCommit
                    ? this.renderCommit()
                    : this.searchText("commit")
                      ? this.renderFound()
                      : this.renderHistory()
                  : this.renderChanges(),
            ),
          "panel-body",
          { grow: true },
        ),
      )
      // Changes shows the note in its commit box; the other tabs get it at the bottom.
      .when(Boolean(this.note) && this.shownTab() !== "changes", (el) =>
        el.child(
          div().flex_none().p(10).border_t(1).border_color(theme().border).child(this.renderNote()),
        ),
      );
  },

  // The panel's tabs. In Myazin Files' panel (hostFiles set) a Files tab comes first, and
  // the same strip heads the file tree, with `active` "files".
  // `withSync`: the Git header's strip, with the sync button beside it.
  renderTabStrip(active = this.shownTab(), withSync = false) {
    const unpushed = this.committed?.unpushed.size;
    const host = this.hostFiles;
    const open = (tab) => (cx) => {
      host?.showPart("git", cx);
      this.setTab(tab, cx);
    };
    // A narrow panel shortens the names (TAB_SHORT) when the full ones wouldn't fit the
    // strip's width, measured as it's drawn.
    const tabs = [
      ...(host ? [["Files", null]] : []),
      ["Changes", this.total || null],
      ["Commits", unpushed || null],
      ...(this.hasPRsTab() ? [["PRs", this.prs?.length || null]] : []),
    ];
    // Beside the strip, the Push (Pull…) button drops its word when the names are short. The
    // room that frees is taken off again here (syncSaved), or the strip, wider now, would
    // fit the full names, bring the word back and flip on every frame.
    const key = withSync ? "git" : "files";
    const width = this.stripWidths?.[key] ?? 0;
    const room = width - (withSync && this.syncCompact ? this.syncSaved() : 0);
    const short = width > 0 && room < fullTabsWidth(tabs);
    if (withSync) this.tabsShort = short;
    const name = (label) => (short ? TAB_SHORT[label] ?? label : label);
    return h_flex()
      .id("tab-strip")
      .flex_1()
      .min_w(0)
      .ml(-8) // Lines the pills up with the list rows below.
      .gap(4)
      .items_center()
      .on_size_change((size, cx) => {
        const width = Math.floor(size.width / (settings().zoom || 1));
        this.stripWidths ??= {};
        if (width === this.stripWidths[key]) return;
        this.stripWidths[key] = width;
        cx.notify();
      })
      .role("tab_list")
      .when(Boolean(host), (el) =>
        el.child(
          HeaderTab({
            id: "tab-files",
            label: name("Files"),
            active: active === "files",
            onClick: (cx) => host.showPart("files", cx),
          }),
        ),
      )
      .child(
        HeaderTab({
          id: "tab-changes",
          label: name("Changes"),
          count: this.total || null,
          active: active === "changes",
          onClick: open("changes"),
        }),
      )
      .child(
        HeaderTab({
          id: "tab-commit",
          label: name("Commits"),
          count: unpushed || null,
          active: active === "commit",
          onClick: open("commit"),
        }),
      )
      .when(this.hasPRsTab(), (el) =>
        el.child(
          HeaderTab({
            id: "tab-prs",
            label: name("PRs"),
            count: this.prs?.length || null,
            active: active === "prs",
            onClick: open("prs"),
          }),
        ),
      );
  },

  renderHeader() {
    return PanelHeader()
      .child(this.renderTabStrip(this.shownTab(), true))
      .when(Boolean(this.renderSync()), (el) => el.child(this.renderSync()))
      .when(!this.tool && Boolean(this.searchButton()), (el) => el.child(this.searchButton()))
      .child(this.renderMore());
  },

  // Pull, Push, Publish or Fetch, whichever the branch needs now.
  renderSync() {
    const action = syncAction(this.sync);
    if (!action || action.type === "fetch") {
      this.syncCompact = false;
      return null;
    }
    const running = this.operation === action.label.toLowerCase();
    const label = running ? `${action.label}…` : action.label;
    const count = running ? null : action.count;
    // With short tab names (a narrow panel) the button keeps its icon and count only.
    const compact = Boolean(this.tabsShort);
    this.syncCompact = compact;
    this.syncLabel = `${label}:${count ?? ""}`;
    return SyncButton({
      id: "sync",
      icon: action.icon,
      label,
      count,
      running,
      compact,
      onSize: (width, cx) => {
        this.syncWidths ??= {};
        const at = `${this.syncLabel}:${compact ? "compact" : "full"}`;
        if (Math.abs((this.syncWidths[at] ?? 0) - width) < 0.5) return;
        this.syncWidths[at] = width;
        cx.notify();
      },
      onClick: (cx) => this.syncNow(action.type, cx),
    });
  },

  // How much narrower the sync button is without its word: measured once both widths were
  // drawn, else about 7 px a character and the 6 px gap.
  syncSaved() {
    const w = this.syncWidths ?? {};
    const full = w[`${this.syncLabel}:full`];
    const compact = w[`${this.syncLabel}:compact`];
    if (full && compact) return full - compact;
    return 6 + 7 * String(this.syncLabel ?? "").split(":")[0].length;
  },

  refreshAll(cx) {
    this.loadedStamp = null;
    this.refresh(cx);
    if (this.tab === "commit" && this.searchText("commit")) this.runCommitSearch(cx);
    if (this.tab === "prs") this.loadPRs(cx);
    if (this.refreshSpinning) return;
    this.refreshSpinning = true;
    cx.notify();
    cx.timer.after(SPIN_MS, (cx) => this.stopSpinningWhenRead(cx));
  },

  // Git usually answers at once, so the icon always makes a full turn to be seen.
  stopSpinningWhenRead(cx) {
    if (this.loading || this.commitsLoading || this.prsLoading) {
      cx.timer.after(SPIN_MS, (cx) => this.stopSpinningWhenRead(cx));
      return;
    }
    this.refreshSpinning = false;
    cx.notify();
  },

  renderMore() {
    const option = (group, choice, selected, set) =>
      MenuOption({
        id: `${group}-${choice.id}`,
        icon: choice.icon,
        label: choice.label,
        selected,
        onClick: (cx) => {
          this.menuOpen = false;
          set(choice.id, cx);
          cx.notify();
        },
      });
    return Menu({
      id: "more",
      open: this.menuOpen,
      focus: this.menuFocus,
      onOpenChange: (open, cx) => {
        this.menuOpen = open;
        cx.notify();
      },
      trigger: IconButton({ id: "more-trigger", icon: "more", label: "Options" }),
      children: [
        ...[
          ["refs", "list", "Refs and branch review…"],
          ["ci", "flame", "GitHub Actions…"],
          ["write", "bot", "Draft commit message…"],
        ].map(([id, icon, label]) => MenuOption({
          id: "git-" + id, icon, label, onClick: (cx) => this.command(id, cx),
        })),
        MenuDivider(),
        ...VIEWS.map((v) =>
          option("view", v, this.view === v.id, (id, cx) => this.setView(id, cx)),
        ),
        MenuDivider(),
        MenuOption({
          id: "refresh",
          icon: "refresh",
          label: this.refreshSpinning || this.loading ? "Refreshing…" : "Refresh",
          onClick: (cx) => {
            this.menuOpen = false;
            this.refreshAll(cx);
          },
        }),
        MenuOption({
          id: "stash-all",
          icon: "archive",
          label: "Stash all changes",
          onClick: (cx) => {
            this.menuOpen = false;
            this.stashPush(false, cx);
          },
        }),
        ...(this.files.some((f) => f.staged)
          ? [
              MenuOption({
                id: "stash-staged",
                icon: "archive",
                label: "Stash staged changes",
                onClick: (cx) => {
                  this.menuOpen = false;
                  this.stashPush(true, cx);
                },
              }),
            ]
          : []),
        ...(this.sync?.remote
          ? [
              MenuOption({
                id: "fetch",
                icon: "arrow-down",
                label: "Fetch",
                onClick: (cx) => {
                  this.menuOpen = false;
                  this.syncNow("fetch", cx);
                },
              }),
            ]
          : []),
        MenuDivider(),
        ...LAYOUTS.map((l) =>
          option("layout", l, this.diffLayout === l.id, (id, cx) => this.setDiffLayout(id, cx)),
        ),
      ],
    });
  },

  renderChanges() {
    const all = this.changeItems();
    // Messages (loading, none, errors, the limit) wrap to any height, so they sit outside
    // the list, whose rows all have known heights (changeItemHeight).
    const items = all.filter((item) => !["message", "empty", "loading"].includes(item.kind));
    const before = items.length ? [] : all;
    const after = items.length ? all.filter((item) => item.kind === "message") : [];
    this.changeItemsByKey = new Map(items.map((item) => [item.key, item]));
    this.changeList = items;
    const body = v_flex()
      .id("changes-list-box")
      .relative()
      .flex_1()
      .min_h(0)
      .px(6)
      // Room under the header's line, as the file tree has (p(6)): the first group
      // otherwise sits right against it.
      .pt(6)
      .when(Boolean(this.changesFocus), (el) => el.track_focus(this.changesFocus).on_key_down((event, cx) => this.changesKey(event, cx)))
      .on_mouse_down("left", (e) => {
        const zoom = settings().zoom || 1;
        this.pressFromRight =
          e.local_position && e.bounds ? (e.bounds.width - e.local_position.x) / zoom : Infinity;
      })
      // The empty space below the rows (they stop their own right presses): the "⋮" menu
      // at the click.
      .on_mouse_down("right", (event, cx) => this.changesSpaceMenu(event, cx))
      .children(before.map((item) => this.changeItemRow(item)))
      .when(items.length > 0, (el) =>
        el
          .child(
            v_virtual_list(
              "changes-list",
              items.length,
              items.map((item) => this.changeItemHeight(item)),
              (i) => items[i].key,
              (range) => items.slice(range.start, range.end).map((item) => this.changeItemRow(item)),
            )
              .when(Boolean(this.changesScroll), (el) => el.track_scroll(this.changesScroll))
              .flex_1()
              .min_h(0)
              .on_item_click((key, cx) => this.clickChangeItem(key, cx))
              .on_item_secondary_click((key, event, cx) => this.changeMenu(key, event, cx)),
          )
          .child(Scrollbar.vertical("changes-list").absolute().inset_0()),
      )
      .children(after.map((item) => this.changeItemRow(item)));
    return v_flex().id("changes").flex_1().min_h(0).child(body).when(this.showsCommitBox(), (el) => el.child(this.renderCommitBox()));
  },

  // A row's height in the list: a group's header (30) with 4 above it after the first, any
  // other row 26 (views/ui.js SIZE.group, ROW_HEIGHT).
  changeItemHeight(item) {
    if (item.kind === "group") return 30 + (item.divided ? 4 : 0);
    return 26;
  },

  // Where the branch stands against its remote, for the empty Changes: "main · in sync",
  // "main · 2 to push", "main · no remote".
  branchState() {
    const sync = this.sync;
    const branch = sync?.branch ?? this.branch ?? "detached HEAD";
    if (!sync?.remote) return `${branch} \u00b7 no remote`;
    if (!sync.upstream) return `${branch} \u00b7 not published`;
    const parts = [sync.ahead > 0 && `${sync.ahead} to push`, sync.behind > 0 && `${sync.behind} to pull`].filter(Boolean);
    return `${branch} \u00b7 ${parts.length ? parts.join(", ") : "in sync"}`;
  },

  // Whether the lavender marker is on an item: the keyboard cursor while the list has the
  // keyboard, or the item whose right-click menu is open (Myazin Files' menuFor).
  changeMarked(key, path = null) {
    if (key === this.changeCursor && this.changesFocus?.is_focused()) return true;
    const menu = this.hostFiles?.menuFor;
    return Boolean(path && menu && menu === `${this.root}/${path}`);
  },

  // The changes tab as plain data, one entry per row, in the order drawn.
  changeItems() {
    const items = [];
    const message = (text, error = false) =>
      items.push({ key: `message:${items.length}`, kind: "message", text, error });
    if (this.error) {
      message(this.error, true);
      return items;
    }
    if (this.root && !this.loading) this.readContext = this.context;
    // The search row's words (views/search.js) keep the files whose path holds them all.
    const words = this.changeWords?.() ?? [];
    const filtered = words.length > 0;
    const keep = (files) => (filtered ? files.filter((f) => pathMatches(f.path, words)) : files);
    const conflicts = keep(this.files.filter((f) => f.conflict));
    const unstaged = keep(this.files.filter((f) => f.unstaged && !f.conflict));
    const staged = keep(this.files.filter((f) => f.staged));
    const committedFiles = this.committed?.total ? keep(this.committed.files) : [];
    const committed = this.committed?.total && (!filtered || committedFiles.length) ? this.committed : null;
    if (filtered && !conflicts.length && !unstaged.length && !staged.length && !committed) {
      if (this.files.length || this.committed?.total) message("No changed files match.");
      else items.push({ key: "empty", kind: "empty" });
    } else if (!conflicts.length && !unstaged.length && !staged.length && !committed)
      // Loading only before this repository's first read: a refresh reads every few
      // seconds, and the ram would flick between asleep and looking about.
      if (!this.root || (this.loading && this.readContext !== this.context)) items.push({ key: "loading", kind: "loading" });
      // Nothing to commit: the sleeping ram, and where the branch stands (renderChanges).
      else items.push({ key: "empty", kind: "empty" });
    const group = (scope, label, files, detail, count = files.length) => {
      if (!files.length) return;
      const collapsed = this.collapsed.has(scope);
      items.push({
        key: `group:${scope}`,
        kind: "group",
        scope,
        label,
        count,
        detail,
        // A conflict's files show their kind, not their lines.
        stats: scope === "conflict" ? null : sumStats(files, scope),
        collapsed,
        divided: items.some((item) => item.kind === "group"),
      });
      if (!collapsed) for (const item of this.rowItems(scope, files, 1)) items.push(item);
    };
    group("conflict", "Conflicts", conflicts);
    // Unstaged, Staged, Committed: the way a change goes.
    group("unstaged", "Unstaged", unstaged);
    group("staged", "Staged", staged);
    if (committed)
      group("committed", "Committed", committedFiles, `not on ${committed.name}`, filtered ? committedFiles.length : committed.total);
    // Stashes have no path to match, so a filter hides them.
    if (this.stashes?.length && !filtered) {
      const collapsed = this.collapsed.has("stash");
      items.push({
        key: "group:stash",
        kind: "group",
        scope: "stash",
        label: "Stashes",
        count: this.stashes.length,
        collapsed,
        divided: items.some((item) => item.kind === "group"),
      });
      if (!collapsed)
        for (const stash of this.stashes) items.push({ key: `stash:${stash.ref}`, kind: "stash", stash });
    }
    const limit = this.settings.limits.files;
    if (this.total > limit) message(`Showing the first ${limit.toLocaleString()} changed files.`);
    return items;
  },

  changeItemRow(item) {
    if (item.kind === "loading") return Loading("changes-loading", "Loading changes");
    if (item.kind === "empty")
      return EmptyState({ id: "changes-empty", art: RAM.asleep, title: "Nothing to commit", detail: this.branchState() });
    if (item.kind === "message") return div().pt(6).child(Message(item.text, item.error));
    if (item.kind === "group") {
      const bulk = BULK[item.scope];
      // The 4 above a later group is the wrapper's, so the row keeps its known height.
      return div().flex_none().when(item.divided, (el) => el.pt(4)).child(GroupHeader({
        marked: this.changeMarked(item.key),
        id: item.key,
        label: item.label,
        count: item.count,
        detail: item.detail,
        stats: item.stats,
        danger: item.scope === "conflict",
        labelColor: GROUP_COLORS[item.scope],
        collapsed: item.collapsed,
        collapsible: true,
        // A filtered group shows only some of its files: Stage all would take every one.
        action: bulk && !this.changeWords().length && TextButton({ id: `${bulk.action}-all`, icon: bulk.icon, label: bulk.label, framed: true }),
      }));
    }
    if (item.kind === "stash") return this.stashRow(item.stash);
    return this.itemRow(item, false);
  },

  // The PRs tab: the repository's open pull requests, yours on this branch first, then
  // the ones waiting on you, then the rest by last update.
  renderPRs() {
    const list = v_flex().id("pr-list").flex_1().min_h(0).overflow_y_scrollbar().p(6);
    if (this.prsError && !this.prs) return list.child(Message(this.prsError, true));
    if (!this.prs) return list.child(Loading("prs-loading", "Loading pull requests"));
    if (!this.prs.length) return list.child(EmptyState({ id: "prs-empty", art: RAM.shrug, title: "No open pull requests", detail: this.repo ?? null }));
    const rank = (p) => (p.branch === this.branch ? 0 : recap(p, p.asked).you ? 1 : 2);
    const sorted = [...this.prs].sort(
      (a, b) => rank(a) - rank(b) || String(b.updated).localeCompare(String(a.updated)),
    );
    for (const p of sorted) list.child(this.prRow(p));
    return list;
  },

  prRow(p) {
    const t = theme();
    const r = recap(p, p.asked && !p.mine);
    const here = p.branch === this.branch;
    return h_flex()
      .id(`pr-${p.number}`)
      .flex_none()
      .px(8)
      .py(6)
      .gap(8)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .when(here, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(here ? activeFill(t) : t.hover))
      .on_click(() => exec("open", [p.url]).catch(() => {}))
      .child(
        div()
          .flex_none()
          .w(34)
          .text_size(TEXT.small)
          .text_color(t.dim)
          .font_family(codeFont())
          .child(`#${p.number}`),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(div().truncate().child(p.title))
          .child(
            div()
              .truncate()
              .text_size(TEXT.caption)
              .text_color(t.dim)
              .child(`${p.author} · ${p.branch}`),
          ),
      )
      .child(
        div()
          .flex_none()
          .max_w(140)
          .truncate()
          .text_size(TEXT.small)
          .text_color(r.you ? t.ansi3 : t.dim)
          .child(r.text),
      );
  },

  stashRow(stash) {
    const t = theme();
    // "On main: message" or "WIP on main: abc123 subject": the part after the colon says most.
    const text = stash.message.replace(/^(WIP )?[Oo]n [^:]+: /, "");
    return Row({ id: `stash-${stash.ref}`, depth: 1, marked: this.changeMarked(`stash:${stash.ref}`) })
      .child(Icon("archive", 14).text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(text || stash.ref))
      .child(
        div()
          .flex_none()
          .text_size(TEXT.small)
          .text_color(t.dim)
          .child(stash.time ? formatDate(stash.time, "relative", this.settings.dates.locale) : stash.ref),
      )
      .child(IconButton({ id: `pop-${stash.ref}`, icon: "archive-restore", label: "Pop", small: true }));
  },

  clickChangeItem(key, cx) {
    const item = this.changeItemsByKey?.get(key);
    if (!item) return;
    // A click gives the list the keyboard, on the clicked row, as the file tree does.
    this.changeCursor = key;
    this.changesFocus?.focus();
    const fromRight = this.pressFromRight ?? Infinity;
    if (item.kind === "group") {
      const bulk = BULK[item.scope];
      if (bulk && !this.changeWords().length && fromRight < HEADER_BUTTON_ZONE) this.indexAction(bulk.action, null, cx);
      else this.toggleGroup(item.scope, cx);
    } else if (item.kind === "folder") this.toggleFolder(item.scope, item.row.path, cx);
    else if (item.kind === "stash") {
      if (fromRight < ROW_BUTTON_ZONE) this.stashPop(item.stash, cx);
    }
    else if (item.kind === "file") {
      const action = { unstaged: "stage", staged: "unstage" }[item.scope];
      if (action && fromRight < ROW_BUTTON_ZONE) this.indexAction(action, item.file.path, cx);
      else {
        this.pick(item.file, item.scope, cx);
        this.markSeen(item.file, item.scope, cx);
      }
    }
  },

  // The message's height limit as drawn: the chosen one, but no taller than the text.
  noteShown() {
    return Math.max(NOTE_MIN, Math.min(this.noteHeight ?? NOTE_HEIGHT, this.noteContent ?? Infinity));
  },

  endNoteDrag() {
    if (!this.noteDrag) return;
    this.noteDrag = null;
    this.noteHeight = this.noteShown();
    localStorage.setItem("note-height", String(this.noteHeight));
  },

  // A failed write's message: selectable with the mouse (Herdr's TextView, as a code
  // block so git's line breaks and indents stay) and copied whole by the button.
  renderNote() {
    const t = theme();
    const note = this.note ?? "";
    this.noteHeight ??= Number(localStorage.getItem("note-height")) || NOTE_HEIGHT;
    return v_flex()
      .gap(4)
      .child(
        h_flex()
          .id("note-grip")
          .gap(4)
          .justify_end()
          .cursor_row_resize()
          // Dragging this row up or down sets how tall the message may grow; the
          // panel follows the mouse (see render), and the height is kept.
          .on_mouse_down("left", (e, cx) => {
            this.noteDrag = { y: e.position.y, height: this.noteShown() };
            cx.notify();
          })
          .child(
            TextButton({
              id: "note-copy",
              icon: this.noteCopied ? "check" : "copy",
              label: this.noteCopied ? "Copied" : "Copy",
              onClick: (cx) => {
                cx.write_to_clipboard(note);
                this.noteCopied = true;
                cx.timer.after(1500, (cx) => {
                  this.noteCopied = false;
                  cx.notify();
                });
                cx.notify();
              },
            }),
          )
          .child(
            TextButton({
              id: "note-close",
              icon: "close",
              label: "",
              onClick: (cx) => {
                this.note = null;
                this.noteCopied = false;
                cx.notify();
              },
            }),
          ),
      )
      .child(
        div()
          .id("note-text")
          .max_h(this.noteShown())
          .overflow_y_scroll()
          .text_color(t.ansi1)
          .child(
            // Its own height, so the limit never goes past the text and a drag
            // always moves the edge.
            div()
              .id("note-content")
              .w_full()
              .on_size_change((size, cx) => {
                const height = Math.ceil(size.height / (settings().zoom || 1));
                if (height === this.noteContent) return;
                this.noteContent = height;
                cx.notify();
              })
              .child(
                TextView.markdown("note-view", `~~~~\n${note.replace(/~{4,}/g, "~~~")}\n~~~~`)
                  .text_size(TEXT.small)
                  .text_color(t.ansi1)
                  .w_full()
                  .min_w(0)
                  .scrollable(false)
                  .selectable(true),
              ),
          ),
      );
  },

  // The commit box only when there's something to commit, or to amend, or the box holds
  // something already: a message being typed, or a failed write's note.
  showsCommitBox() {
    return this.files.length > 0 || this.commitMode === "amend" || Boolean(this.message?.trim()) || Boolean(this.note);
  },

  renderCommitBox() {
    const t = theme();
    const hint = this.commitBoxHint();
    return v_flex()
      .id("commit-box")
      .flex_none()
      .p(10)
      .gap(8)
      .border_t(1)
      .border_color(t.border)
      .when(Boolean(this.note), (el) => el.child(this.renderNote()))
      .child(
        TextBox({
          id: "commit-message",
          state: this.input,
          focused: this.typing,
          label: "Commit message",
          // Lower than the agent's prompt field (96): the commit box stays under the list.
          height: 84,
        }),
      )
      .child(this.renderCommitButton())
      .when(Boolean(hint), (el) =>
        el.child(
          div()
            .text_size(TEXT.caption)
            .text_color(this.commitMode === "amend" ? t.working : t.dim)
            .whitespace_normal()
            .child(hint ?? ""),
        ),
      );
  },

  commitBoxHint() {
    if (this.amendLoading) return "Loading the latest commit…";
    if (this.conflicts) return "Resolve conflicts and stage the files before committing.";
    if (this.commitMode === "amend") {
      return "Amend rewrites the latest commit. Unstaged changes stay untouched.";
    }
    return null;
  },

  commitButtonLabel() {
    if (this.operation === "commit") return "Committing…";
    if (this.operation === "amend") return "Amending…";
    return this.commitMode === "amend" ? "Amend" : "Commit";
  },

  renderCommitButton() {
    const amend = this.commitMode === "amend";
    return SplitButton({
      id: "commit",
      icon: amend ? "amend" : "commit",
      label: this.commitButtonLabel(),
      enabled: this.canCommit(),
      primary: !amend,
      onClick: (cx) => this.commit(cx),
      menu: this.renderCommitMenu(),
    });
  },

  renderCommitMenu() {
    const amend = this.commitMode === "amend";
    const choose = (mode) => (cx) => this.setCommitMode(mode, cx);
    const options = [
      MenuOption({
        id: "mode-commit",
        icon: "commit",
        label: "Commit",
        selected: !amend,
        onClick: choose("commit"),
      }),
    ];
    if (this.hasHead) {
      options.push(
        MenuOption({
          id: "mode-amend",
          icon: "amend",
          label: "Amend",
          selected: amend,
          onClick: choose("amend"),
        }),
      );
    }
    return Menu({
      id: "commit-menu",
      open: this.commitMenuOpen,
      focus: this.commitMenuFocus,
      anchor: "bottom_right",
      onOpenChange: (open, cx) => {
        this.commitMenuOpen = open;
        cx.notify();
      },
      trigger: SplitTrigger({ id: "commit-options", label: "Commit options" }),
      children: options,
    });
  },

  // A group's files as row entries, flat or nested as chosen in the options menu. `nest`:
  // levels the rows step in, 1 under a collapsible group's header, so they sit inside it.
  rowItems(scope, files, nest = 0) {
    if (this.view === "flat")
      return files.map((file) => ({ key: `file:${scope}:${file.path}`, kind: "file", scope, file, depth: nest }));
    const closed = new Set(
      [...this.closed]
        .filter((key) => key.startsWith(`${scope}:`))
        .map((key) => key.slice(scope.length + 1)),
    );
    return fileTree(
      files,
      closed,
      (file) => fileStats(file, scope),
      (file) => folderTint(file, scope),
    ).map((row) =>
      row.kind === "folder"
        ? { key: `folder:${scope}:${row.path}`, kind: "folder", scope, row: { ...row, depth: row.depth + nest }, closed: closed.has(row.path) }
        : { key: `file:${scope}:${row.file.path}`, kind: "file", scope, file: row.file, depth: row.depth + nest },
    );
  },

  itemRow(item, interactive) {
    return this.freshRow(
      item,
      item.kind === "folder"
        ? this.folderRow(item.row, item.scope, item.closed, interactive)
        : this.fileRow(item.file, item.scope, item.depth, interactive),
    );
  },

  toggleFolder(scope, path, cx) {
    const key = `${scope}:${path}`;
    if (!this.closed.delete(key)) this.closed.add(key);
    // An opened folder's rows fade in (views/motion.js).
    else {
      this.justOpened = { scope, prefix: `${path}/` };
      arm(`git-open:${key}`, cx);
    }
    cx.notify();
  },

  // A row inside the folder just opened fades in.
  freshRow(item, row) {
    const open = this.justOpened;
    if (!open || item.scope !== open.scope) return row;
    const path = item.kind === "folder" ? item.row.path : item.file?.path;
    if (!path?.startsWith(open.prefix)) return row;
    return appear(row, `git-open:${open.scope}:${open.prefix.slice(0, -1)}`);
  },

  folderRow(row, scope, closed, interactive = true) {
    const t = theme();
    const key = `${scope}:${row.path}`;
    return Row({
      id: `folder-${key}`,
      depth: row.depth,
      marked: this.changeMarked(`folder:${key}`, row.path),
      onClick: interactive ? (cx) => this.toggleFolder(scope, row.path, cx) : null,
    })
      .child(Chevron(!closed))
      .when(Boolean(this.fileIcons), (el) =>
        el.child(FileIcon({ icons: this.fileIcons, path: `${this.root}/${row.path}`, dir: true, open: !closed, t })),
      )
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .when(Boolean(row.color), (el) => el.text_color(row.color))
          .child(row.name),
      )
      // A closed folder sums the files it hides; an open one shows them instead.
      // The empty room is the status letter's and stage button's, so the sums line up.
      .when(closed, (el) =>
        el
          .child(DiffStat(row))
          .child(div().w(12).flex_none())
          .when(scope === "unstaged", (el) => el.child(div().w(SIZE.iconSmall).flex_none())),
      );
  },

  fileRow(file, scope, depth, interactive = true) {
    const t = theme();
    const parts = file.path.split("/");
    const name = parts.pop();
    const tree = this.view === "tree";
    const stats = fileStats(file, scope);
    const status = fileStatus(file, scope);
    // A viewed file is dimmed whole; otherwise its name takes its status colour.
    const nameColor = this.viewed?.has(`${scope}:${file.path}`) ? null : statusColor(status, scope);
    const open = shared("myazin-git.selection");
    const seen = this.viewed?.has(`${scope}:${file.path}`);
    const row = Row({
      id: `file-${scope}-${file.path}`,
      depth,
      selected: open?.path === file.path && open?.scope === scope,
      marked: this.changeMarked(`file:${scope}:${file.path}`, file.path),
      onClick: interactive ? (cx) => this.pick(file, scope, cx) : null,
    })
      .when(tree, (el) => el.child(ChevronSlot()))
      .child(FileIcon({ icons: this.fileIcons, path: `${this.root}/${file.path}`, color: t.muted, t }));
    if (seen) row.text_color(t.dim);
    if (tree)
      row.child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .when(Boolean(nameColor), (el) => el.text_color(nameColor))
          .child(name),
      );
    else
      row.child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .items_center()
          .child(
            div()
              .max_w(190)
              .flex_none()
              .truncate()
              .when(Boolean(nameColor), (el) => el.text_color(nameColor))
              .child(name),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(TEXT.small)
              .text_color(t.dim)
              .child(parts.join("/")),
          ),
      );
    if (file.conflict)
      row.child(
        div().flex_none().text_size(TEXT.caption).text_color(t.ansi1).child(file.conflictKind),
      );
    else
      row
        .when(Boolean(seen), (el) => el.child(Icon("check", 12).text_color(t.dim)))
        .child(DiffStat(stats))
        .child(StatusLetter(status, scope));
    if (scope === "unstaged")
      row.child(
        IconButton({
          id: `stage-${file.path}`,
          icon: "plus",
          label: "Stage",
          small: true,
          onClick: interactive ? (cx) => this.indexAction("stage", file.path, cx) : null,
        }),
      );
    if (scope === "staged")
      row.child(
        IconButton({
          id: `unstage-${file.path}`,
          icon: "minus",
          label: "Unstage",
          small: true,
          onClick: interactive ? (cx) => this.indexAction("unstage", file.path, cx) : null,
        }),
      );
    return row;
  },

  // The graph's lanes over the commits read so far, worked out again only when they change.
  commitLanes() {
    if (this.lanesFor !== this.commits) {
      const { rows, width } = layoutLanes(this.commits);
      this.lanesFor = this.commits;
      this.lanes = { width, byHash: new Map(this.commits.map((c, i) => [c.hash, rows[i]])) };
    }
    return this.lanes;
  },

  // A commit's slice of the graph, after git-graph: one stroked path per lane colour,
  // curves where branches fork or merge, a dot on the commit's lane (a ring for HEAD).
  graphCell(commit) {
    const t = theme();
    const { width, byHash } = this.commitLanes();
    const row = byHash.get(commit.hash);
    if (!row) return div();
    const colors = [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1];
    const lanes = Math.min(width, GRAPH_MAX_LANES);
    const x = (lane) => GRAPH_PAD + lane * GRAPH_LANE + GRAPH_LANE / 2;
    // paint_path outside a lazy list is in screen pixels, while the rest follows the zoom.
    const z = settings().zoom || 1;
    const paths = new Map();
    for (const [a, ya, b, yb, c] of row.segments) {
      const color = colors[c % colors.length];
      let p = paths.get(color) ?? PathBuilder.stroke(1.5 * z);
      const y1 = ya * COMMIT_ROW * z;
      const y2 = yb * COMMIT_ROW * z;
      p = p.move_to(x(a) * z, y1);
      if (a === b) p = p.line_to(x(b) * z, y2);
      else {
        const mid = (y1 + y2) / 2;
        p = p.cubic_bezier_to(x(b) * z, y2, x(a) * z, mid, x(b) * z, mid);
      }
      paths.set(color, p);
    }
    const color = colors[row.lane % colors.length];
    const head = commit.hash === this.commits[0]?.hash; // The log starts at HEAD.
    const dot = div()
      .absolute()
      .left(x(row.lane) - 4)
      .top(COMMIT_ROW / 2 - 4)
      .size(8)
      .rounded_full();
    return div()
      .relative()
      .flex_none()
      .w(GRAPH_PAD * 2 + lanes * GRAPH_LANE)
      .h(COMMIT_ROW)
      .overflow_hidden()
      .children(
        [...paths].map(([c, p]) => window.paint_path(p.build(), c).absolute().top(0).left(0).size_full()),
      )
      .child(head ? dot.bg(t.background).border(2).border_color(color) : dot.bg(color));
  },

  renderHistory() {
    const list = v_flex().id("commit-list").flex_1().min_h(0).p(6);
    if (this.commitsError) return list.child(Message(this.commitsError, true));
    if (!this.commits.length)
      return list.child(
        this.commitsLoading || !this.root
          ? Loading("commits-loading", "Loading history")
          : EmptyState({ id: "commits-empty", art: RAM.waiting, title: "No commits yet", detail: "The first one starts the history" }),
      );
    const groups = [];
    const remote = this.committed;
    const more = this.commitsDone ? "" : "+";
    const local = this.branch ?? "HEAD";
    if (!remote) {
      groups.push({
        scope: "branch",
        label: local,
        count: `${this.commits.length}${more}`,
        commits: this.commits,
      });
      return this.commitList(groups);
    }
    const notPulled = (n) => (n ? `${n} not pulled` : null);
    const detail = (...parts) => parts.filter(Boolean).join(" · ");
    const head = this.remoteHead;
    const pushed = this.commits.filter((c) => !remote.unpushed.has(c.hash));
    groups.push({
      scope: "branch",
      label: local,
      count: remote.unpushed.size,
      commits: this.commits.filter((c) => remote.unpushed.has(c.hash)),
    });
    if (head && head.target !== remote.name) {
      // A feature branch: what the remote branch has, then the default branch under it.
      const onBranch = pushed.filter((c) => head.ahead.has(c.hash));
      const onDefault = pushed.filter((c) => !head.ahead.has(c.hash));
      groups.push({
        scope: "remote",
        label: remote.name,
        count: onBranch.length,
        commits: onBranch,
        detail: notPulled(this.behind),
      });
      groups.push({
        scope: "default",
        label: head.name,
        count: `${onDefault.length}${more}`,
        commits: onDefault,
        detail: detail(head.target, notPulled(head.behind)),
      });
      return this.commitList(groups);
    }
    groups.push({
      scope: "remote",
      label: remote.name,
      count: `${pushed.length}${more}`,
      commits: pushed,
      detail: detail(head?.name, notPulled(this.behind)),
    });
    return this.commitList(groups);
  },

  commitList(groups, search = false) {
    const id = search ? "commit-found-rows" : "commit-rows";
    const items = [];
    for (const group of groups) {
      if (!group.commits.length) continue;
      const collapsed = !search && this.collapsed.has(group.scope);
      items.push({ key: "group:" + group.scope, group, collapsed, height: SIZE.group });
      if (!collapsed) for (const commit of group.commits)
        items.push({ key: commit.hash, commit, height: COMMIT_ROW });
    }
    const source = search ? this.found : this;
    if (!(search ? source.done : source.commitsDone)) items.push({ key: "more", height: 26 });
    const byKey = new Map(items.map(item => [item.key, item]));
    const more = (search ? source.loading : source.commitsLoading) ? "Loading…" : "Load more";
    return v_flex().relative().flex_1().min_h(0).p(6)
      .child(v_virtual_list(id, items.length, items.map(item => item.height), i => items[i].key,
        range => items.slice(range.start, range.end).map(({ key, group, collapsed, commit }) => {
          if (group) return GroupHeader({ id: key, label: group.label, count: group.count,
            detail: group.detail, collapsed, collapsible: !search });
          if (commit) return this.commitRow(commit, !search);
          return Row({ id: key }).justify_center().text_color(theme().muted).child(more);
        }))
        .flex_1().min_h(0)
        .on_item_click((key, cx) => {
          const item = byKey.get(key);
          if (!item) return;
          if (item.commit) this.openCommit(item.commit, cx);
          else if (item.group) { if (!search) this.toggleGroup(item.group.scope, cx); }
          else if (search) this.runCommitSearch(cx, true);
          else this.loadCommits(cx, true);
        }))
      .child(Scrollbar.vertical(id).absolute().inset_0());
  },

  // `graph`: the history's lanes beside it; search results have none.
  commitRow(commit, graph = true) {
    const t = theme();
    const stats = this.commitStats?.get(commit.hash);
    return h_flex()
      .id(`commit-${commit.hash}`)
      .flex_none()
      .h(COMMIT_ROW)
      .pr(8)
      .gap(6)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(graph, (el) => el.child(this.graphCell(commit)))
      .when(!graph, (el) => el.pl(8))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().flex_1().min_w(0).truncate().child(commit.subject))
              .child(
                div()
                  .flex_none()
                  .text_size(TEXT.caption)
                  .text_color(t.dim)
                  .font_family(codeFont())
                  .child(commit.short),
              ),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .text_size(TEXT.caption)
              .text_color(t.dim)
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .child(`${commit.author} · ${formatDate(commit.at, this.settings.dates.list, this.settings.dates.locale)}`),
              )
              // Empty until the totals are read (loadCommitStats).
              .when(Boolean(stats), (el) =>
                el
                  .child(div().flex_none().child(`${stats.files} ${stats.files === 1 ? "file" : "files"}`))
                  .child(DiffStat(stats)),
              ),
          ),
      );
  },

  renderCommit() {
    return v_flex()
      .id("commit-detail")
      .flex_1()
      .min_h(0)
      .child(this.renderCommitTopRow())
      .child(this.renderCommitList());
  },

  // The commit's message and files in one lazy list, like Changes: a commit that
  // touches thousands of files draws only the rows on screen. Rows hold no handlers;
  // the list takes the click (clickCommitItem).
  renderCommitList() {
    const items = this.commitItems();
    this.commitItemsByKey = new Map(items.map((item) => [item.key, item]));
    return v_flex()
      .id("commit-list-box")
      .relative()
      .flex_1()
      .min_h(0)
      .child(
        list(
          "commit-list",
          items.length,
          (i) => items[i].key,
          (i) => this.commitItemRow(items[i]),
        )
          .size_full()
          .on_item_click((key, cx) => this.clickCommitItem(key, cx)),
      )
      .child(Scrollbar.vertical("commit-list").absolute().inset_0());
  },

  commitItems() {
    const items = [{ key: "about", kind: "about" }];
    const message = (text, error = false) => items.push({ key: "message", kind: "message", text, error });
    if (this.commitFilesError) message(this.commitFilesError, true);
    else if (this.commitFilesLoading) message("Loading changes…");
    else if (this.commitFiles.length) {
      items.push({ key: "group-commit", kind: "group" });
      // A loop, not a spread: QuickJS allows at most 65534 call arguments.
      for (const item of this.rowItems("commit", this.commitFiles)) items.push(item);
    }
    return items;
  },

  commitItemRow(item) {
    if (item.kind === "about") return this.renderCommitAbout();
    const pad = (el) => div().px(6).child(el);
    if (item.kind === "message") return pad(Message(item.text, item.error));
    if (item.kind === "group")
      return pad(GroupHeader({ id: "group-commit", label: "Changes", count: this.commitFiles.length }));
    return pad(this.itemRow(item, false));
  },

  clickCommitItem(key, cx) {
    const item = this.commitItemsByKey?.get(key);
    if (item?.kind === "folder") this.toggleFolder(item.scope, item.row.path, cx);
    else if (item?.kind === "file") this.pick(item.file, item.scope, cx);
  },

  // Only a commit the remote has can be opened there.
  commitUrl(commit) {
    if (!this.repo || this.committed?.unpushed.has(commit.hash)) return null;
    return `https://github.com/${this.repo}/commit/${commit.hash}`;
  },

  renderCommitTopRow() {
    const t = theme();
    const commit = this.selectedCommit;
    const url = this.commitUrl(commit);
    const row = PanelHeader()
      .px(8)
      .gap(4)
      // The whole title goes back, not the arrow alone.
      .child(
        h_flex()
          .id("commit-back")
          .flex_1()
          .min_w(0)
          .h(26)
          .px(5)
          .gap(8)
          .items_center()
          .rounded(RADIUS.control)
          .text_color(t.dim)
          .accessibility_label("Back to commits")
          .tooltip("Back to commits")
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            this.selectedCommit = null;
            this.commitToken++;
            cx.notify();
          })
          .child(Icon("chevron-left", 15))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(TEXT.small)
              .font_family(codeFont())
              .child(commit.short),
          ),
      );
    if (url) {
      row.child(
        IconButton({
          id: "commit-open",
          icon: "external-link",
          label: "Open on GitHub",
          onClick: (cx) => cx.open_url(url),
        }),
      );
    }
    return row;
  },

  renderCommitAbout() {
    const t = theme();
    const commit = this.selectedCommit;
    const when = formatDate(commit.at, this.settings.dates.commit, this.settings.dates.locale);
    const about = v_flex()
      .id("commit-about")
      .flex_none()
      .px(14)
      .py(10)
      .gap(4)
      .border_b(1)
      .border_color(t.border)
      .child(div().font_medium().whitespace_normal().child(commit.subject))
      .child(
        div()
          .text_size(TEXT.caption)
          .text_color(t.dim)
          .whitespace_normal()
          .child(`${commit.author} · ${when}`),
      );
    if (commit.body) {
      about.child(
        div()
          .pt(6)
          .text_size(TEXT.small)
          .text_color(t.muted)
          .whitespace_normal()
          .child(unwrapBody(commit.body)),
      );
    }
    return about;
  },
};
