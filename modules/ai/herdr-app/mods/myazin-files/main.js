// Myazin Files: a file browser with an editor. One class plays three roles, each its own copy:
//   the sidebar        the tree, and the box for a prompt to an agent
//   a viewer           a file in a centre tab, which Edit turns into an editor
//   the menu           a popup at the pointer on right-click
// shared("myazin-files.*") connects them. Git's copies (the Changes panel, the diff tab)
// are another class, changes/main.js, once the myazin-git mod; init below hands them over.
// The class is built from:
//   files/reads.js        the folder tree and Git's view of it
//   files/file-icons.js   Myazin Icons' pictures, when it's installed
//   files/filter.js       what the filter matches, from a list of every file
//   actions/open.js       opening tabs, and handing a file to the diff tab (changes/)
//   link.js               Cmd/Ctrl-clicked paths in terminals, opened here
//   actions/outside.js    code editors, Finder/Explorer/the file manager
//   actions/agents.js     sending a file to an agent
//   actions/menus.js      popup menus
//   views/tree.js, filter.js, tools.js, viewer.js, context-menu.js   the drawing
//   views/keys.js         the tree from the keyboard
//   views/editor.js       the viewer's edit mode, over editor/core.js (edits) and
//                         editor/language.js (Lezer's colours, vendor/lezer.js)
// files/model.js says what the data means; views/ui.js holds every look but the token
// colours: syntax.js colours the file view's code, and changes/syntax.js is a copy.
import { arm } from "./views/motion.js";
import { readTrees, storeTrees } from "./files/state.js";
import MyazinGit from "./changes/main.js";
import { View } from "gpui-kit";
import { InputState, ScrollHandle, TextareaState, VirtualListScrollHandle } from "gpui-base";
import { appHome, checking, exec, focused, nextCommand, props, run, setShared, shared, spaces, window } from "herdr";
import { loadSettings, duration } from "./settings.js";
import { DEFAULT_SETTINGS } from "./defaults.js";
import { followFileIcons } from "./files/file-icons.js";
import { readMethods } from "./files/reads.js";
import { pickCleanupListing } from "./files/shell.js";
import { OPENED, openMethods } from "./actions/open.js";
import { outsideMethods } from "./actions/outside.js";
import { agentMethods } from "./actions/agents.js";
import { menuMethods } from "./actions/menus.js";
import { treeMethods } from "./views/tree.js";
import { filterMethods } from "./views/filter.js";
import { savedDotfiles, toolMethods } from "./views/tools.js";
import { keyMethods } from "./views/keys.js";
import { viewerMethods } from "./views/viewer.js";
import { editingMethods } from "./views/editing.js";
import { contextMenuMethods } from "./views/context-menu.js";
import { fileOpMethods } from "./actions/fileops.js";
import { DOC_OWNERS, DOCS, workbenchMethods } from "./views/workbench.js";

const SYNC_MS = 300;
const CLEANUP_KEY = "myazin-files.cleanup";
const CLEANUP_OVERFLOW = "myazin-files.cleanupOverflow";
const CLEANUP_GENERATION = "myazin-files.cleanupGeneration";
const CLEANUP_LIMIT = 256;
const CLEANUP_DELAY_MS = 10000;
const CLEANUP_BATCH = 32;
const CACHE_COPY = /^mods\/myazin-files\/\.cache\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/;
// -m: a Markdown picture, -p: a PDF page, -s: a sanitized SVG (views/previews.js).
const SWEEP_COPY = /^v[a-z0-9]+(?:-[mps]\d+)?-(?:\d+|[0-9a-f]{16})-\d+\.(?:png|jpe?g|gif|webp|bmp|svg|pdf)(?:\.part)?$/i;
let cleanupWorker = null;
const cacheOwners = new Set();
const cleanupProtectedOwners = new Set();
// Who may hold picture copies now: open viewers, this realm's owners, and the docs of open
// viewers (views/workbench.js), whose ids aren't in the viewer registry.
const liveOwners = () => {
  const viewers = shared("myazin-files.viewers") ?? {};
  const owners = [...Object.keys(viewers), ...cacheOwners];
  for (const [doc, host] of Object.entries(shared(DOC_OWNERS) ?? {})) if (host in viewers || cacheOwners.has(host)) owners.push(doc);
  return owners;
};

// Copies that are Git's (changes/main.js, once the myazin-git mod): the Changes panel
// (props.view "changes"), the diff tab (mode "diff"), a pane header (Herdr's props.pane) and
// a panel key's overlay (props.overlay without a mode; Files' own menu has mode "menu").
const PART = "myazin-files.part";
// What the panel showed on each Herdr tab: { [tab id]: { part, git } }, git being Changes,
// Commits or PRs. Switching tabs brings it back (followTab).
const PART_BY_TAB = "myazin-files.part-by-tab";
const isGitCopy = (p) =>
  p.view === "changes" || p.mode === "diff" || Boolean(p.pane) || Boolean(p.overlay && !p.mode);

class BetterFiles extends View {
  init(given, cx) {
    // A doc (views/workbench.js) is a nested copy: its props are the ones it was made with.
    const p = given?.embedded ? given : props() ?? given ?? {};
    // One mod, two classes: a Git copy becomes a MyazinGit, both being Views, and runs
    // that class's init and methods from here on.
    if (isGitCopy(p)) {
      Object.setPrototypeOf(this, MyazinGit.prototype);
      return MyazinGit.prototype.init.call(this, given, cx);
    }
    this.mode = p.mode ?? "sidebar";
    if (this.mode === "menu") {
      this.menuTarget = p.target;
      this.menuSpace = spaces().find((s) => s.active)?.id;
      // It fades in (views/context-menu.js menuView).
      arm("context-menu", cx);
      return;
    }
    if (checking()) {
      if (this.mode === "sidebar") this.initSidebar(cx, true);
      return;
    }
    this.menuFocus = cx.focus_handle();
    // Better Tabs draws this on a file's tab.
    setShared("mod-icons", {
      ...(shared("mod-icons") ?? {}),
      "myazin-files": "mods/myazin-files/icons/file.svg",
    });
    // A doc takes its host's icons (views/workbench.js syncDocs) rather than watching too.
    if (!p.embedded) followFileIcons(this, cx);
    if (this.mode === "viewer") return this.initViewer(p, cx);
    this.initSidebar(cx);
  }

  initViewer(p, cx) {
    this.viewerId = p.viewer;
    if (this.viewerId) cacheOwners.add(this.viewerId);
    this.viewerSpace = p.space;
    this.viewerFile = p.file;
    // A viewer tab holds file tabs (views/workbench.js); each file is a nested copy, a doc.
    if (!p.embedded) return this.initHost(p, cx);
    this.embedded = p.embedded;
    this.tabId = p.tab;
    this.docKey = p.docKey;
    DOCS.set(p.docKey, this);
    // `editing: true` opens the file straight in the editor.
    this.viewerEditing = Boolean(p.editing);
    this.edFocus = cx.focus_handle();
    this.codeFocus = cx.focus_handle();
    this.gutterOn = true;
    this.markdownDefault = DEFAULT_SETTINGS.markdown;
    this.hunks = [];
    this.openHunks = new Set();
    // The preview's position, so an `#anchor` link can scroll it. A handle must be made here.
    this.previewScroll = ScrollHandle.new();
    // The file's lines, so a clicked terminal link can scroll to its line.
    this.linesScroll = VirtualListScrollHandle.new();
    // A table's sideways scroll, so only the columns in view are drawn (views/previews.js).
    this.tableX = ScrollHandle.new();
    this.syncViewer(cx);
    cx.timer.every(SYNC_MS, (cx) => this.syncViewer(cx));
    cx.spawn(async (cx) => {
      const { settings } = await loadSettings("myazin-files", DEFAULT_SETTINGS);
      if (this.closed) return;
      this.markdownDefault = ["code", "rich"].includes(settings.markdown) ? settings.markdown : "preview";
      this.imageHosts = (Array.isArray(settings.markdownImageHosts) ? settings.markdownImageHosts : [])
        .filter(host => typeof host === "string")
        .map(host => host.toLowerCase().trim())
        .slice(0, 64);
      this.viewerReady = true;
      this.readMarkdownImages(cx);
      cx.notify();
      // Folding can't change once a view is made, so turning the gutter off starts a new one.
      if (settings.gutter === false) {
        this.gutterOn = false;
        this.hunks = [];
        this.code?.release();
        this.code = null;
        this.text = undefined;
        this.readFile(cx);
      }
      this.resumeEditing(cx);
      cx.timer.every(Math.max(500, duration(settings.refresh.file, 2000)), (cx) => {
        if (window()?.active === false || window()?.visible === false) return;
        // A doc behind another tab, or in a host not on screen, waits until it shows.
        if (this.embedded && !this.hostOf()?.shows(this.tabId)) return;
        const tab = this.viewerEntry()?.tab;
        if (tab && !spaces().some((s) => s.active && s.tabs?.some((t) => t.active && t.id === tab))) return;
        this.readFile(cx);
      });
    });
  }

  initSidebar(cx, checkingOnly = false) {
    this.startedAt = Date.now();
    this.saved = checkingOnly ? new Map() : readTrees();
    this.entries = new Map();
    this.folders = new Set();
    this.marks = {};
    this.editor = TextareaState.new({ placeholder: "What should it do with this?", rows: 3 });
    this.editor.on("change", (_e, cx) => cx.notify());
    this.editor.on("focus", (_e, cx) => {
      this.editorFocused = true;
      cx.notify();
    });
    this.editor.on("blur", (_e, cx) => {
      this.editorFocused = false;
      cx.notify();
    });
    this.filter = InputState.new({ placeholder: "Filter files" });
    this.filter.on("change", (_e, cx) => {
      // New words, new matches: the arrows start again from the top.
      this.cursor = null;
      this.ensureIndex(cx);
      cx.notify();
    });
    this.filter.on("submit", (_e, cx) => this.openFirstMatch(cx));
    this.filter.on("focus", (_e, cx) => {
      this.filterFocused = true;
      cx.notify();
    });
    this.filter.on("blur", (_e, cx) => {
      this.filterFocused = false;
      // With neither the keyboard nor words, the filter row hides (views/filter.js).
      if (!this.filterText() && this.filterOpen) {
        this.filterOpen = false;
        this.filterClosedAt = Date.now();
      }
      cx.notify();
    });
    this.treeScroll = VirtualListScrollHandle.new();
    this.treeFocus = cx.focus_handle();
    this.dotfiles = savedDotfiles();
    if (checkingOnly) return;
    // The panel's Git half: a MyazinGit made by hand, sharing this copy's context. Its tabs
    // (Changes, Commits, PRs) sit beside Files in one strip; `part` says which half shows.
    this.part = localStorage.getItem(PART) === "git" ? "git" : "files";
    const git = Object.create(MyazinGit.prototype);
    git.hostFiles = this;
    MyazinGit.prototype.init.call(git, {}, cx);
    this.git = git;
    this.refresh(cx);
    this.findMyazinGit(cx);
    this.findNewAgents(this.on, cx);
    this.agentsOn = this.on ?? null;
    cx.timer.every(SYNC_MS, (cx) => {
      this.follow(cx);
      git.follow(cx);
    });
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings("myazin-files", DEFAULT_SETTINGS);
      for (const problem of problems) console.warn(`myazin-files mod.json settings: ${problem}`);
      this.findEditors(cx, Array.isArray(settings.editors) ? settings.editors : []);
      this.shareFileManager(settings.fileManager);
      cx.timer.every(Math.max(1000, duration(settings.refresh.tree, 10000)), (cx) => this.tick(cx));
    });
    cx.spawn(async (cx) => {
      // "focus" gives the tree the keyboard, for a key bound to myazin-files.focus.
      for (;;) {
        let command = await nextCommand();
        // "again:<command>": the key was pressed with this panel already shown
        // (myazin-tabs.focus:files:<command>). On what it would show, it hides the panel.
        if (command.startsWith("again:")) {
          command = command.slice(6);
          const showing =
            command === "search" ? (this.part === "files" ? this.filterOpen : Boolean(this.git?.searchShown()))
            : command === "changes" ? this.part === "git" && this.git?.tab === "changes"
            : false;
          if (showing) {
            if (command === "search" && this.part === "files") this.closeFilter(cx);
            else if (command === "search") this.git?.closeSearch(this.git.shownTab(), cx);
            run("layout.hide", { id: "panel" });
            continue;
          }
        }
        if (command === "focus") {
          this.showPart("files", cx);
          this.focusTree(cx);
        } else if (command === "search") {
          // The search row of the tab on show, open and typed into
          // (myazin-tabs.focus:files:search): Changes and Commits have their own
          // (changes/views/search.js); the rest, PRs too, open the tree's filter.
          if (this.part === "git" && this.git?.openSearch(cx)) continue;
          this.showPart("files", cx);
          this.openFilter(cx);
        } else if (command === "reveal") {
          // A viewer's Reveal in Files (views/workbench.js askReveal).
          this.showPart("files", cx);
          this.followReveal(cx);
        } else if (command === "refresh") {
          if (this.part === "git") this.git?.command("refresh", cx);
          else this.refresh(cx);
        } else if (["changes", "commit", "prs"].includes(command)) {
          this.showPart("git", cx);
          this.git?.command(command, cx);
          // cmd-shift-g gives the Changes list the keyboard, as cmd-shift-e gives the tree.
          if (command === "changes") this.git?.focusChanges(cx);
        } else this.git?.command(command, cx);
      }
    });
  }

  // A closing tab takes its copies of images with it, and any copy still being made when it
  // closes goes as soon as it is done.
  async close() {
    if (this.git) this.rememberTree();
    this.closed = true;
    // A host's docs keep their drafts, all started at once: the host has only a moment.
    if (this.isHost) await this.closeHost();
    if (this.mode === "menu") setShared("myazin-files.menu-for", null);
    this.git?.close();
    // Unsaved edits wait as a draft for the next time this file is edited.
    if (this.ed?.dirty) await this.writeDraft().catch(() => {});
    if (cleanupWorker?.owner === this) cleanupWorker = null;
    this.cancelReads();
    if (this.imageReading || this.mediaJob) this.markCleanupPending(true);
    cacheOwners.delete(this.viewerId);
    if (cleanupProtectedOwners.delete(this.viewerId)) this.markCleanupPending(false);
    const copies = [...new Set([this.imageCopy, ...(this.imageCopies ?? []), ...(this.markdownCopies?.values() ?? []), ...(this.previewCopies ?? [])])].filter((c) => c && !c.startsWith("mods/myazin-files/.cache/web-"));
    this.queueCleanup(copies);
    if (await this.dropCopies(copies)) {
      this.imageCopies?.clear();
      this.imageCopy = null;
      const queue = shared(CLEANUP_KEY);
      if (Array.isArray(queue)) setShared(CLEANUP_KEY, queue.filter(path => !copies.includes(path)));
    }
  }

  queueCleanup(copies) {
    const queue = shared(CLEANUP_KEY);
    const previous = Array.isArray(queue) ? queue.filter(path => typeof path === "string" && CACHE_COPY.test(path)) : [];
    const all = [...new Set([...previous, ...copies.filter(path => CACHE_COPY.test(path))])];
    if (all.length > CLEANUP_LIMIT) this.markCleanupPending(false);
    setShared(CLEANUP_KEY, all.slice(0, CLEANUP_LIMIT));
  }

  markCleanupPending(wait) {
    setShared(CLEANUP_GENERATION, (Number(shared(CLEANUP_GENERATION)) || 0) + 1);
    setShared(CLEANUP_OVERFLOW, true);
    if (wait) setShared("myazin-files.cleanupNotBefore", Math.max(Number(shared("myazin-files.cleanupNotBefore")) || 0, Date.now() + 15000));
  }

  releaseCacheOwner() {
    cacheOwners.delete(this.viewerId);
  }

  retryCleanup(cx) {
    if (this.closed) return;
    let queue = shared(CLEANUP_KEY);
    if (Array.isArray(queue) && queue.length > CLEANUP_LIMIT) {
      this.queueCleanup([]);
      queue = shared(CLEANUP_KEY);
    }
    const overflow = shared(CLEANUP_OVERFLOW) === true;
    if (cleanupWorker || Date.now() < (this.cleanupNext ?? 0) || (!Array.isArray(queue) && !overflow)) return;
    if (Date.now() < (Number(shared("myazin-files.cleanupNotBefore")) || 0)) return;
    const active = liveOwners();
    if (this.mode === "viewer" && this.viewerId) active.push(this.viewerId);
    const batch = (Array.isArray(queue) ? queue : []).filter(path => typeof path === "string" && CACHE_COPY.test(path) &&
      !active.some(id => path.startsWith(`mods/myazin-files/.cache/${id}-`))).slice(0, CLEANUP_BATCH);
    if (!batch.length && !overflow) return;
    this.cleanupNext = Date.now() + CLEANUP_DELAY_MS;
    const worker = { owner: this };
    cleanupWorker = worker;
    cx.spawn(async () => {
      try {
        if (batch.length) {
          const failed = [];
          for (const path of batch) {
            const owners = liveOwners();
            if (cleanupWorker !== worker) return;
            if (owners.some(id => path.startsWith(`mods/myazin-files/.cache/${id}-`)) || !(await this.dropCopies([path]))) failed.push(path);
            if (cleanupWorker !== worker) return;
          }
          const latest = shared(CLEANUP_KEY);
          if (Array.isArray(latest)) {
            setShared(CLEANUP_KEY, latest.filter(path => !batch.includes(path)));
            this.queueCleanup(failed);
          }
        }
        if (overflow && Date.now() >= (Number(shared("myazin-files.cleanupNotBefore")) || 0)) await this.sweepCleanup(active, worker);
      } finally {
        if (cleanupWorker === worker) cleanupWorker = null;
      }
    });
  }

  async sweepCleanup(active, worker) {
    const generation = Number(shared(CLEANUP_GENERATION)) || 0;
    if (this.cleanupGeneration !== generation) {
      this.cleanupGeneration = generation;
      this.cleanupOffset = 0;
      this.cleanupSawCopies = false;
      this.cleanupSawProtected = false;
      this.cleanupConfirmEmpty = false;
    }
    const offset = this.cleanupOffset ?? 0;
    const { program, args } = pickCleanupListing(`${appHome()}/mods/myazin-files/.cache`, offset, window()?.platform);
    const result = await exec(program, args, {}).catch(() => null);
    if (cleanupWorker !== worker || result?.code !== 0 || generation !== (Number(shared(CLEANUP_GENERATION)) || 0) ||
      Date.now() < (Number(shared("myazin-files.cleanupNotBefore")) || 0)) return;
    active = [...new Set([...active, ...liveOwners()])];
    for (const id of cleanupProtectedOwners) if (!active.includes(id)) cleanupProtectedOwners.delete(id);
    const fields = result.stdout.split("\0");
    const count = (fields.length - 1) / 2;
    const consumed = Math.min(count, CLEANUP_BATCH);
    const names = [];
    for (let i = 0; i < consumed * 2; i += 2) {
      const name = fields[i + 1];
      if (fields[i] !== "f" || !SWEEP_COPY.test(name)) continue;
      const owners = active.filter(id => name.startsWith(`${id}-`));
      if (owners.length) {
        this.cleanupSawProtected = true;
        for (const id of owners) cleanupProtectedOwners.add(id);
      } else names.push(`mods/myazin-files/.cache/${name}`);
    }
    let removed = 0;
    if (names.length) {
      this.cleanupSawCopies = true;
      this.cleanupConfirmEmpty = false;
      for (const path of names) {
        if (cleanupWorker !== worker || generation !== (Number(shared(CLEANUP_GENERATION)) || 0)) return;
        const owners = liveOwners();
        const protectedBy = owners.filter(id => path.startsWith(`mods/myazin-files/.cache/${id}-`));
        if (protectedBy.length) {
          this.cleanupSawProtected = true;
          for (const id of protectedBy) cleanupProtectedOwners.add(id);
        } else {
          if (await this.dropCopies([path])) removed++;
          if (cleanupWorker !== worker || generation !== (Number(shared(CLEANUP_GENERATION)) || 0)) return;
        }
      }
    }
    if (count > consumed) this.cleanupOffset = offset + consumed - removed;
    else {
      this.cleanupOffset = 0;
      if (!this.cleanupSawCopies && !this.cleanupSawProtected && !(shared(CLEANUP_KEY)?.length)) {
        if (this.cleanupConfirmEmpty && generation === (Number(shared(CLEANUP_GENERATION)) || 0) &&
          Date.now() >= (Number(shared("myazin-files.cleanupNotBefore")) || 0)) setShared(CLEANUP_OVERFLOW, false);
        else this.cleanupConfirmEmpty = true;
      } else this.cleanupConfirmEmpty = false;
      this.cleanupSawCopies = false;
      this.cleanupSawProtected = false;
    }
  }

  // Avoid writing navigation state on idle timer ticks.
  rememberTree() {
    if (!this.root || this.restoreRow != null || this.part !== "files" || this.filterText()) return;
    if (!this.rootClosed) this.treeRow = Math.floor(this.treeScroll.offset().y / 26);
    if (this.savedEntries === this.entries && this.savedRow === this.treeRow && this.savedClosed === this.rootClosed) return;
    this.savedEntries = this.entries;
    this.savedRow = this.treeRow;
    this.savedClosed = this.rootClosed;
    storeTrees(this.saved, this);
  }

  follow(cx) {
    this.rememberTree();
    this.followTab(cx);
    this.retryCleanup(cx);
    const space = spaces().find((s) => s.active)?.id ?? null;
    if (space !== this.filterSpace) {
      this.swapFilter(space, cx);
      // Another space: the panel's content fades in (views/motion.js).
      arm("panel-body", cx);
    }
    if (this.stale || this.placeKey() !== this.key) {
      this.stale = !this.shown();
      if (!this.stale) {
        this.refresh(cx);
        if ((this.on ?? null) !== this.agentsOn) {
          this.agentsOn = this.on ?? null;
          this.findNewAgents(this.on, cx);
        }
      }
    }
    this.pruneViewers();
    this.syncCompose(cx);
    this.followExpand(cx);
    this.followReveal(cx);
    this.followTreeAsk(cx);
    this.followGitAsk(cx);
    // The right-click menu closed: its row isn't marked any more.
    if (this.menuFor && shared("myazin-files.menu-for") !== this.menuFor) {
      this.menuFor = null;
      cx.notify();
    }
  }

  // Each Herdr tab keeps its own half of the panel: Files on one, Changes on another. A tab
  // that never had a choice starts on Files. Whether the panel is open at all is
  // myazin-tabs' (panel.remember).
  followTab(cx) {
    if (!this.git) return;
    const all = spaces();
    const tab = all.find((s) => s.active)?.tabs?.find((t) => t.active)?.id ?? null;
    if (!tab) return;
    if (!this.partByTab) {
      try { this.partByTab = JSON.parse(localStorage.getItem(PART_BY_TAB) ?? "{}"); } catch {}
      if (!this.partByTab || typeof this.partByTab !== "object" || Array.isArray(this.partByTab)) this.partByTab = {};
    }
    const saved = this.partByTab[tab];
    // The copy starts when the panel first shows, often with a command (Changes) already
    // applied: its first tab keeps what it shows.
    if (this.partTab === undefined) this.partTab = tab;
    if (tab !== this.partTab) {
      this.partTab = tab;
      // The tree's filled row is the shown tab's file (views/tree.js openFiles).
      cx.notify();
      // A tab this panel just opened or selected (a file's viewer, a diff: panelRun in
      // actions/open.js) keeps the half and the Git tab the click was made in, whatever that
      // tab remembered; myazin-tabs does the same for whether the panel is open.
      if (Date.now() - (Number(shared(OPENED)) || 0) < 2000) {
        this.rememberPart(tab, all);
        return;
      }
      const want = saved?.part === "git" ? "git" : "files";
      if (want === "git" && saved.git && saved.git !== this.git.tab) this.git.command(saved.git, cx);
      this.showPart(want, cx);
      return;
    }
    if (saved?.part === this.part && saved?.git === this.git.tab) return;
    this.rememberPart(tab, all);
  }

  // The shown half and Git tab become `tab`'s own.
  rememberPart(tab, all) {
    this.partByTab[tab] = { part: this.part, git: this.git.tab };
    // Closed local tabs are forgotten; a remote one (machine/ id) may only be offline.
    const open = new Set(all.flatMap((s) => (s.tabs ?? []).map((t) => t.id)));
    for (const id of Object.keys(this.partByTab)) if (!open.has(id) && !id.includes("/")) delete this.partByTab[id];
    localStorage.setItem(PART_BY_TAB, JSON.stringify(this.partByTab));
  }

  // Files or Git in the panel, from its tab strip.
  showPart(part, cx) {
    if (!this.git || this.part === part) return;
    this.part = part;
    localStorage.setItem(PART, part);
    arm("panel-body", cx);
    cx.notify();
  }

  render(cx) {
    // Herdr redraws on tab changes. Defer I/O to the next tick, keeping the
    // periodic check for changes that do not request a frame.
    const activeTab = (this.git || this.mode === "viewer") && !checking() && focused()?.tab;
    if (activeTab && !this.syncQueued && activeTab !== this.renderTab) {
      this.renderTab = activeTab;
      this.syncQueued = true;
      cx.timer.after(0, (cx) => {
        this.syncQueued = false;
        if (this.closed) return;
        if (this.isHost) return this.hostSync(cx);
        if (this.mode === "viewer") return this.syncViewer(cx);
        this.follow(cx);
        this.git.follow(cx);
      });
    }
    if (this.mode === "menu") return this.menuView();
    if (this.isHost) return this.hostView();
    if (this.mode === "viewer") {
      // The host's asks (views/workbench.js queueDoc) run in a tick of the doc's own.
      if (this.docQueue?.length && !this.docDrainQueued) {
        this.docDrainQueued = true;
        cx.timer.after(0, (cx) => this.drainDoc(cx));
      }
      const view = this.viewerView();
      // Tables, SVG and HTML a render asked for are parsed in steps after it.
      this.queueJobs?.(cx);
      return view;
    }
    if (this.part === "git" && this.git) return this.git.render();
    return this.sidebarView();
  }
}

Object.assign(
  BetterFiles.prototype,
  readMethods,
  openMethods,
  outsideMethods,
  agentMethods,
  menuMethods,
  treeMethods,
  filterMethods,
  toolMethods,
  keyMethods,
  viewerMethods,
  editingMethods,
  contextMenuMethods,
  fileOpMethods,
  workbenchMethods,
);

export default BetterFiles;
