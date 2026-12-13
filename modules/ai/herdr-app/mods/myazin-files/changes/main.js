import { reviewMethods } from "./views/review.js";
import { releasePictures } from "./git/pictures.js";
import { toolsMethods, stored } from "./views/tools.js";
// Myazin Files' Git half (it was the myazin-git mod): a Git sidebar, and the diff tab it
// opens in the centre. Myazin Files' main.js hands it the copies whose props ask for Git
// (view: changes, mode: diff, a pane header, a panel key). shared("myazin-git.*") keeps its
// old name and connects the copies.
// The class is built from separate files, so a method used here may live in any of:
//   git/repository.js   following the repository, the index, history, commit and amend
//   views/sidebar.js    the tabs, options menu, file groups and commit views
//   views/search.js     the search row of Changes and Commits
//   views/diff.js       opening a file in the centre tab, reading it, and drawing it
//   views/pane-header.js  the header row above a pane
// git/reads.js reads from Git, git/model.js parses its output, views/ui.js holds every look
// but the token colours: syntax.js colours a diff's code, and Myazin Files has the same file.
import { View } from "gpui-kit";
import { TextareaState, VirtualListScrollHandle } from "gpui-base";
import { props, shared, setShared, nextCommand, layout, run, notify, closeOverlay, checking, window as appWindow } from "herdr";
import { readRadar, announce } from "./git/github.js";
import { loadSettings, duration } from "../settings.js";
import { followFileIcons } from "./file-icons.js";
import { panelCommands } from "./panel.js";
import { claimDiffTab } from "./tabs.js";
import { gitMethods } from "./git/repository.js";
import { sidebarMethods } from "./views/sidebar.js";
import { changesKeyMethods } from "./views/keys.js";
import { searchMethods } from "./views/search.js";
import { diffMethods } from "./views/diff.js";
import { paneHeaderMethods } from "./views/pane-header.js";

const CONTEXT_POLL_MS = 300;
const STATUS_POLL_MS = 10000;
const RADAR_MS = 120000;
// Preferences a person may change in the installed mod.json under `settings`.
const DEFAULT_SETTINGS = {
  refresh: { status: "10s" },
  limits: { files: 1000, diff_lines: 1500, line_length: 4000, commits_per_page: 50 },
  default: { view: "tree", diff: "inline" },
  dates: { list: "relative", commit: "short-relative", locale: "en" },
  panel: { toggle: false },
};

function savedCollapsed() {
  try {
    const saved = JSON.parse(localStorage.getItem("collapsed") ?? "[]");
    return Array.isArray(saved) ? saved.filter((scope) => typeof scope === "string") : [];
  } catch {
    return [];
  }
}

// The Git settings live under `settings.git` of Myazin Files' mod.json. The rest of that
// object is Files' own, so only problems inside `git` are reported here.
async function loadGitSettings() {
  const { settings, problems } = await loadSettings("myazin-files", { git: DEFAULT_SETTINGS });
  return { settings: settings.git, problems: problems.filter((p) => p.startsWith("git")) };
}

class MyazinGit extends View {
  init(given, cx) {
    const p = props() ?? given ?? {};
    // Herdr hands a pane header its pane. One copy runs per pane, so it reads no Git.
    if (p.pane) {
      this.mode = "pane-header";
      this.hovered = false;
      return;
    }
    if (p.overlay) {
      this.mode = "panel-key";
      if (!checking()) this.runPanelKey(p.overlay, cx);
      return;
    }
    this.mode = p.mode ?? "sidebar";
    this.diffSpace = p.space;
    this.source = p.source;
    this.settings = DEFAULT_SETTINGS;
    this.tab = ["commit", "prs"].includes(localStorage.getItem("tab")) ? localStorage.getItem("tab") : "changes";
    this.view = localStorage.getItem("view") === "flat" ? "flat" : "tree";
    this.diffLayout =
      shared("myazin-git.diff-layout") ??
      (localStorage.getItem("diff-layout") === "split" ? "split" : "inline");
    if (this.mode === "sidebar") setShared("myazin-git.diff-layout", this.diffLayout);
    this.menuOpen = false;
    this.menuFocus = cx.focus_handle();
    this.closed = new Set();
    this.collapsed = new Set(savedCollapsed());
    this.files = [];
    this.rows = [];
    this.splitOffset = 0;
    this.diffToken = 0;
    this.resetCommits();
    if (this.mode === "diff") this.initReview();
    if (this.mode === "sidebar") {
      this.initTools();
      this.initCommitBox(cx);
      // The Changes list's keyboard (views/keys.js).
      this.changesFocus = cx.focus_handle();
      this.changesScroll = VirtualListScrollHandle.new();
      // The search row of Changes and Commits (views/search.js).
      this.initSearch(cx);
    }

    if (checking()) return;
    this.restoreDiffSelection(p);
    if (this.hostFiles) {
      // The parent already watches the icon pack and drives the panel timer.
      Object.defineProperty(this, "fileIcons", { get: () => this.hostFiles.fileIcons });
    } else {
      followFileIcons(this, cx);
      cx.timer.every(CONTEXT_POLL_MS, (cx) => this.follow(cx));
    }
    this.applySettings(cx);
    // Inside Myazin Files' panel, its loop takes the commands and hands Git its own.
    if (!this.hostFiles)
      cx.spawn(async (cx) => {
        for (;;) this.command(await nextCommand(), cx);
      });
    this.refresh(cx);
    if (this.mode === "sidebar") this.startRadar(cx);
  }

  // Your pull requests and the reviews asked of you, every RADAR_MS (git/github.js).
  // The sidebar copy lives while its block is in the layout, shown or not, so it is the
  // one that watches. Failures (no gh, logged out, offline) only leave the group empty.
  startRadar(cx) {
    const check = (cx) => {
      if (this.hidden() || this.disposed) return;
      cx.spawn(async (cx) => {
        try {
          const radar = await readRadar();
          let seen = null;
          try {
            seen = JSON.parse(localStorage.getItem("radar-seen") ?? "null");
          } catch {}
          const { next, toasts } = announce(radar, seen);
          localStorage.setItem("radar-seen", JSON.stringify(next));
          for (const toast of toasts) notify({ ...toast, timeout: 15000 });
          this.radar = radar;
          this.radarError = null;
          if (this.tab === "prs" && !this.prs) this.loadPRs(cx);
        } catch (error) {
          this.radarError = String(error?.message ?? error);
        }
        cx.notify();
      });
    };
    cx.timer.after(3000, check);
    cx.timer.every(RADAR_MS, check);
  }

  close() {
    this.disposed = true;
    this.stopWatching();
    return releasePictures(this.picture);
  }

  // `mod.open:myazin-git` from a key. `<mod>.<command>` can't reach a hidden
  // panel, so a copy opens as an overlay for a moment and acts on the layout.
  runPanelKey(overlay, cx) {
    cx.spawn(async () => {
      try {
        const { settings } = await loadGitSettings();
        const commands = panelCommands(layout(), "myazin-files", settings.panel.toggle, "changes");
        if (commands) for (const [name, args] of commands) run(name, args);
        else notify({ title: "Myazin's Git isn't in this layout" });
      } finally {
        closeOverlay(overlay);
      }
    });
  }

  initCommitBox(cx) {
    this.message = "";
    this.messageRevision = 0;
    this.commitMode = "commit";
    this.commitMenuOpen = false;
    this.commitMenuFocus = cx.focus_handle();
    this.amendToken = 0;
    this.amendLoading = false;
    this.amendHead = null;
    this.typing = false;
    // Enter makes a new line here; only the button commits.
    this.input = TextareaState.new({ placeholder: "Commit message", rows: 4 });
    this.input.on("change", (_e, cx) => {
      this.message = this.input.value();
      this.messageRevision++;
      cx.notify();
    });
    this.input.on("focus", (_e, cx) => {
      this.typing = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.typing = false;
      cx.notify();
    });
  }

  // Read the installed mod.json once, then start the status poll at its pace.
  // The view and diff defaults apply only where nothing was chosen before.
  applySettings(cx) {
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadGitSettings();
      for (const problem of problems) console.warn(`myazin-files mod.json settings: ${problem}`);
      // A limit of zero would empty the panel, so it falls back like a bad value.
      for (const key of Object.keys(settings.limits))
        if (!(settings.limits[key] > 0)) settings.limits[key] = DEFAULT_SETTINGS.limits[key];
      this.settings = settings;
      if (localStorage.getItem("view") === null && ["tree", "flat"].includes(settings.default.view))
        this.view = settings.default.view;
      if (
        this.mode === "sidebar" &&
        localStorage.getItem("diff-layout") === null &&
        ["inline", "split"].includes(settings.default.diff)
      ) {
        this.diffLayout = settings.default.diff;
        setShared("myazin-git.diff-layout", this.diffLayout);
      }
      // A floor, so a bare number read as milliseconds cannot spin Git.
      const interval = Math.max(1000, duration(settings.refresh.status, STATUS_POLL_MS));
      cx.timer.every(interval, (cx) => {
        // Local events trigger reads immediately. Keep a safety poll for missed
        // changes, including Git metadata outside a worktree.
        if (this.mode === "sidebar" && this.watched && Date.now() - this.lastScan < Math.max(interval, 30000)) return;
        this.refresh(cx, true);
      });
      cx.notify();
    });
  }

  // `myazin-git.<command>`, for keys.
  command(command, cx) {
    if (command === "refresh") this.refreshAll(cx);
    if (command === "refs") this.openRefs(cx);
    if (command === "ci") this.openCI(cx);
    if (command === "write") this.openWriter(cx);
    if (["changes", "commit", "prs"].includes(command)) this.setTab(command, cx);
    if (command === "flat" || command === "tree") this.setView(command, cx);
    if (command === "inline" || command === "split") this.setDiffLayout(command, cx);
    if (command.startsWith("open:")) {
      const file = this.files.find((f) => f.path === command.slice(5));
      if (file)
        this.pick(file, file.conflict ? "conflict" : file.unstaged ? "unstaged" : "staged", cx);
    }
  }

  follow(cx) {
    if (this.disposed) return;
    if (appWindow()?.active === false) { this.away = true; return; }
    if (this.away) {
      this.away = false;
      this.nextScan = 0;
      this.stale = !this.frozen();
    }
    if (this.tool?.range || this.tool?.notes || this.scope === "review") {
      const updated = shared("myazin-git.review-updated");
      if (updated !== this.reviewUpdated) {
        this.reviewUpdated = updated;
        if (this.tool?.notes) this.tool.notes = stored(this.tool.key).notes ?? [];
        cx.notify();
      }
    }
    // The diff's colouring stopped short of the screen in the last frame: draw again, and it
    // goes on from where it was (views/diff.js runsOf).
    if (this.syntaxBehind) {
      this.syntaxBehind = false;
      cx.notify();
    }
    const style = shared("myazin-git.diff-layout");
    if (style && style !== this.diffLayout) {
      this.diffLayout = style;
      localStorage.setItem("diff-layout", style);
      cx.notify();
    }
    if (this.contextKey() !== this.context) this.refresh(cx);
    else if (this.stale && !this.loading && !this.busy && !this.hidden()) {
      this.stale = false;
      this.refresh(cx, true);
    }
    if (this.mode === "diff") {
      claimDiffTab(this.diffSpace);
      this.syncSelection(cx);
      if (this.root && this.path && this.shownFull !== this.fullFile()) this.loadDiff(cx);
      this.publishHead();
    }
    const reload = shared("myazin-git.reload");
    if (
      reload &&
      reload.at !== this.reload &&
      reload.root === this.root &&
      reload.on === (this.on ?? null) &&
      !this.loading &&
      !this.busy
    ) {
      this.reload = reload.at;
      if (!this.frozen()) this.refresh(cx);
    }
  }
}

Object.assign(MyazinGit.prototype, gitMethods, toolsMethods, reviewMethods, sidebarMethods, changesKeyMethods, searchMethods, diffMethods, paneHeaderMethods);

export default MyazinGit;
