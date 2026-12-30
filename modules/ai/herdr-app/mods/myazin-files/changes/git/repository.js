import { guard, checkout, historyKey } from "./snapshot.js";
// The mod's Git state: following the repository, changing the index, history,
// commit and amend. The reads themselves are in git-reads.js.
import { spaces, panes, focused, watchFolder, shared, setShared, checking, notify, layout, window as appWindow } from "herdr";
import { panelShown } from "../panel.js";
import { diffTabIn } from "../tabs.js";

// How often the open pull requests are read while their tab is closed.
const PRS_MS = 120000;
import { run, WRITE_TIMEOUT } from "./shell.js";
import { markViewed, checkViewed } from "./viewed.js";
import { COMMIT_SCOPES } from "./model.js";
import { readRepoPRs } from "./github.js";
import {
  panelStatus,
  readStatus,
  readBranchAndRepo,
  readCommitted,
  readRemoteHead,
  readBehind,
  readLog,
  readLogStats,
  readCommitFiles,
  readSync,
  readStashes,
  syncCommands,
} from "./reads.js";

// Reads must not take optional index locks or start fsmonitor helpers.
const READ_ONLY = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "diff.autoRefreshIndex=false",
];
const STATS_BATCH = 50; // Commits per statistics read, so the top of the list fills in first.
const BULK_PATHS = 200; // Per command, to stay under the system's argument limit.

// The active terminal's folder, or the repository saved for our own diff tab,
// since a mod pane has no terminal folder.
function activeLocation() {
  const space = spaces().find((s) => s.active);
  const tab = space?.tabs?.find((t) => t.active)?.id;
  const candidates = panes().filter((p) => p.tab === tab && p.cwd);
  if (!candidates.length && tab && diffTabIn(space) === tab) {
    const source = (shared("myazin-git.diff-tabs") ?? {})[space?.id]?.source;
    if (source) return source;
  }
  const current = candidates.find((p) => p.focused)?.cwd ?? candidates[0]?.cwd;
  if (current && space) lastTerminal.set(space.id, current);
  // A tab with no terminal, such as a file, keeps the space's last terminal folder,
  // or after a reload takes any terminal of the space.
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const inSpace = () => panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd;
  return {
    cwd: current ?? lastTerminal.get(space?.id) ?? inSpace() ?? focused()?.cwd ?? space?.folder,
    on: space?.machine ?? null,
  };
}

// Each space's last terminal folder, for tabs that have none.
const lastTerminal = new Map();

export const gitMethods = {
  // ── Repository ────────────────────────────────────────────────────────────

  location() {
    if (this.mode === "diff")
      return (
        (shared("myazin-git.diff-tabs") ?? {})[this.diffSpace]?.source ??
        this.source ??
        activeLocation()
      );
    return this.source ?? activeLocation();
  },

  // Both folder and machine: the same path on two machines is two repositories.
  contextKey() {
    return JSON.stringify(this.location());
  },

  git(args, root = this.root, on = this.on, timeout) {
    return run("git", [...READ_ONLY, ...args], { cwd: root, on, timeout });
  },

  // A slow read may finish after the person moved to another repository.
  isCurrent(context) {
    return context === this.contextKey();
  },

  // The side panel reads Git only while someone can see it: hidden in the layout, or the
  // window minimized or covered, a refresh is only noted, and follow() runs it on return.
  frozen() {
    return this.mode === "diff" && ["commit", "patch", "review", "history"].includes(this.scope);
  },

  hidden() {
    if (appWindow()?.active === false || appWindow()?.visible === false) return true;
    if (this.mode === "diff") {
      const tab = this.diffTab();
      return Boolean(tab && !spaces().some(s => s.active && s.tabs.some(t => t.active && t.id === tab)));
    }
    if (this.mode !== "sidebar") return false;
    // Inside Myazin Files' panel, Git reads on while its Files tab shows: the Changes and
    // Commits tabs above the tree show its counts. Hidden only with the panel or the window.
    if (this.hostFiles)
      return !panelShown(layout(), "myazin-files") || appWindow()?.visible === false;
    return !panelShown(layout(), "myazin-files", "changes") || appWindow()?.visible === false;
  },

  refresh(cx, automatic = false) {
    if (checking() || this.disposed) return;
    if (this.loading || this.busy) { this.stale = true; return; }
    if (automatic && this.frozen() && this.context === this.contextKey()) return;
    if (automatic && Date.now() < this.nextScan) { this.stale = true; return; }
    if (this.hidden()) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const { cwd, on } = this.location();
    const context = this.contextKey();
    if (context !== this.context) this.startNewContext(context);
    if (!cwd) return;
    if (this.mode === "diff" && !this.path) this.syncSelection(cx);

    this.loading = true;
    this.lastScan = Date.now();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.readRepository(cwd, on, context, cx);
      } catch (error) {
        if (this.isCurrent(context)) this.error = error.message;
      } finally {
        this.nextScan = this.lastScan + Math.min(30000, 4 * (Date.now() - this.lastScan));
        this.loading = false;
        cx.notify();
        // The diff tab moved to another file while its status was read: read for that one.
        if (this.awaitStatus && !this.error && this.context === context) this.refresh(cx);
      }
    });
  },

  // Forget everything about the last repository, including diffs still loading.
  startNewContext(context) {
    this.context = context;
    this.dropPicture();
    this.snapshot = this.tool = this.rawDiff = this.patchDoc = this.noteAnchor = null;
    this.historyStamp = this.loadedStamp = null;
    this.nextScan = 0;
    this.scope = null;
    this.commitRef = this.commitFile = null;
    this.pairedRows = [];
    this.awaitStatus = false;
    this.root = null;
    this.files = [];
    this.committed = null;
    this.repo = this.branch = null;
    this.sync = null;
    this.stashes = [];
    this.viewed = new Set();
    this.prs = null;
    this.prsError = null;
    this.prsAt = 0;
    this.prsToken = (this.prsToken ?? 0) + 1;
    this.path = null;
    this.rows = [];
    this.closed = new Set();
    this.diffToken++;
    this.selection = null;
    this.error = null;
    this.note = null;
    this.stopWatching();
    this.resetCommits();
    this.resetSearch();
    if (this.input) {
      this.message = "";
      this.input.set_value("");
      this.commitMode = "commit";
      this.commitMenuOpen = false;
      this.amendToken++;
      this.amendLoading = false;
      this.amendHead = null;
    }
  },

  async readRepository(cwd, on, context, cx) {
    const scan = this.hostFiles ? await panelStatus(this, "changes", cwd, on) : null;
    const at = scan ? scan.at : await checkout(args => this.git(args, cwd, on));
    if (!this.isCurrent(context)) return;
    if (!at) {
      this.root = this.snapshot = this.tool = null;
      this.files = [];
      this.error = "Not a Git repository";
      this.stopWatching();
      return;
    }
    const { root } = at;
    const git = (args) => this.git(args, root, on);
    if (this.frozen()) {
      this.root = root;
      this.on = on;
      this.stopWatching();
      this.awaitStatus = this.diffLoading = false;
      this.error = null;
      this.loadDiff(cx);
      return;
    }
    // A diff tab reads the status of its own file only (statusFor); the side panel reads all.
    const only = this.mode !== "sidebar" && this.path && !COMMIT_SCOPES.includes(this.scope) ? this.path : null;
    const status = await readStatus(git, only ? [only] : null, scan?.status);
    if (!this.isCurrent(context)) return;
    this.snapshot = { ...at, on, meta: status.meta };
    this.storeStatus(root, on, status);
    this.statusFor = only;
    // The tab moved to another file while this was read: it isn't that file's status. Keep
    // waiting; refresh() reads again when this one is done.
    const wanted = this.mode !== "sidebar" && this.path && !COMMIT_SCOPES.includes(this.scope) ? this.path : null;
    if (wanted !== only) {
      this.awaitStatus = true;
      return;
    }
    if (this.awaitStatus) {
      this.awaitStatus = false;
      this.diffLoading = false;
    }
    this.watch(root, cx, at.common);

    if (this.mode === "sidebar") {
      await this.readSidebarState(git, context, cx);
    } else {
      this.syncSelection(cx);
      if (this.path && !this.diffLoading) this.loadDiff(cx);
    }
  },

  storeStatus(root, on, { files, hasHead }) {
    this.root = root;
    this.on = on;
    this.hasHead = hasHead;
    this.total = files.length;
    this.allFiles = files;
    this.files = files.slice(0, this.settings.limits.files);
    this.stagedCount = files.filter((f) => f.staged).length;
    this.conflictPaths = files.filter((f) => f.conflict).map((f) => f.path);
    this.conflicts = this.conflictPaths.length > 0;
    this.error = null;
  },

  async readSidebarState(git, context, cx) {
    const meta = this.snapshot.meta;
    const [committed, { branch, repo }, sync, stashes, refs] = await Promise.all([
      readCommitted(git, this.committed, this.settings.limits.files, meta),
      readBranchAndRepo(git, meta),
      readSync(git, this.hasHead, meta),
      readStashes(git),
      git(["for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes"]),
    ]);
    if (!this.isCurrent(context)) return;
    const listed = new Set();
    for (const f of this.files) {
      if (f.staged) listed.add(`staged:${f.path}`);
      if (f.unstaged) listed.add(`unstaged:${f.path}`);
    }
    for (const f of committed?.files ?? []) listed.add(`committed:${f.path}`);
    const viewed = await checkViewed(git, this.root, listed).catch(() => new Set());
    if (!this.isCurrent(context)) return;
    this.viewed = viewed;
    this.sync = sync;
    this.stashes = stashes;
    this.committed = committed;
    this.branch = branch;
    this.repo = repo;
    this.historyStamp = historyKey(meta, committed, sync, refs.stdout);
    if (this.tab === "commit" && (!this.hostFiles || this.hostFiles.part === "git")) this.loadCommits(cx);
    // With each refresh while the tab shows; otherwise every PRS_MS, so the tab
    // appears when a pull request is opened.
    if (
      this.shownTab() === "prs" ||
      (this.prs === null && !this.prsError) ||
      Date.now() - (this.prsAt ?? 0) > PRS_MS
    )
      this.loadPRs(cx);
  },

  // Remote repositories rely on the poll: watchFolder is local only.
  watch(root, cx, common) {
    if (checking() || this.on || this.frozen() || this.watchState?.root === root) return;
    this.stopWatching();
    const state = { root, requests: new Map() };
    this.watchState = state;
    this.watched = root;
    const dirs = [root];
    if (common && !common.startsWith(root + "/")) dirs.push(common);
    for (const dir of dirs) cx.spawn(async (cx) => {
      try {
        while (this.watchState === state) {
          const request = watchFolder(dir);
          state.requests.set(dir, request);
          const paths = await request;
          if (this.watchState !== state || !paths.length) break;
          if (state.scheduled) continue;
          state.scheduled = true;
          cx.timer.after(Math.max(200, this.hostFiles?.context?.watchDelay ?? 0), (cx) => {
            state.scheduled = false;
            if (this.watchState === state) this.refresh(cx, true);
          });
        }
      } catch {
        // Poll if the host cannot watch the checkout or its shared refs.
      } finally {
        if (this.watchState === state) this.watched = null;
      }
    });
  },

  stopWatching() {
    const state = this.watchState;
    this.watchState = this.watched = null;
    if (state) for (const request of state.requests.values()) request.cancel?.();
  },

  shell(script, args = [], root = this.root, on = this.on) {
    return run("sh", ["-c", script, "myazin-files", ...args], { cwd: root, on });
  },

  async verify(expected, options = {}) {
    const { context, root, on } = this;
    if (this.disposed || !expected || expected.root !== root || (expected.on ?? null) !== (on ?? null) || !this.isCurrent(context)) throw Error("Refresh the checkout first.");
    await guard(args => this.git(args, root, on), (script, args) => this.shell(script, args, root, on), expected, options);
    if (this.disposed || !this.isCurrent(context) || this.context !== context) throw Error("The checkout changed.");
  },

  // ── Stage and unstage ─────────────────────────────────────────────────────

  // Never touches working files. Before the first commit there is no HEAD to
  // reset to. Literal pathspecs keep names such as [a].txt from being patterns.
  // With no path, it acts on the whole repository, including files past the list
  // limit, but never on a conflict: staging one would mark it resolved with its
  // markers still in, and unstaging would throw away Git's record of the conflict.
  indexArgs(action, path) {
    const literal = ["--literal-pathspecs"];
    if (action === "stage") return [...literal, "add", "--", path];
    if (this.hasHead) return [...literal, "reset", "-q", "HEAD", "--", path];
    return [...literal, "rm", "--cached", "-r", "-f", "--", path];
  },

  // The commands for Stage all or Unstage all. Git's exclude pathspecs don't stop
  // `add -A` from resolving a conflict, so during a merge they name each file.
  bulkIndexCommands(action) {
    const stage = action === "stage";
    if (!this.conflicts) {
      if (stage) return [["add", "-A"]];
      if (this.hasHead) return [["--literal-pathspecs", "reset", "-q", "HEAD", "--", "."]];
      return [["--literal-pathspecs", "rm", "--cached", "-r", "-f", "--", "."]];
    }
    const wanted = this.allFiles.filter((f) => !f.conflict && (stage ? f.unstaged : f.staged));
    const commands = [];
    for (let i = 0; i < wanted.length; i += BULK_PATHS) {
      const paths = wanted.slice(i, i + BULK_PATHS).map((f) => f.path);
      commands.push(
        stage
          ? ["--literal-pathspecs", "add", "--", ...paths]
          : ["--literal-pathspecs", "reset", "-q", "HEAD", "--", ...paths],
      );
    }
    return commands;
  },

  indexAction(action, path, cx) {
    if (!this.root || this.busy || this.contextKey() !== this.context) return;
    if (path && !this.allFiles?.some(f => f.path === path || f.path.startsWith(path + "/")))
      return this.failWrite("Stage", Error("This path is no longer in the list. Refresh first."));
    const commands = path ? [this.indexArgs(action, path)] : this.bulkIndexCommands(action);
    this.runWrite(action === "stage" ? "Stage" : "Unstage", commands, cx, { index: true });
  },

  // A write failed: the whole message goes above the commit field (shown on every tab),
  // and a toast carries its gist, git's last line without the "hint:" lines.
  failWrite(label, error) {
    const text = String(error?.message ?? error ?? "");
    this.note = `${label} failed: ${text}`;
    this.noteCopied = false;
    const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("hint:"));
    notify({ title: `${label} failed`, body: lines.at(-1) ?? "", level: "error", timeout: 10000 });
  },

  // Runs commands that change the repository, one after another, then reads it again.
  // `label` names the action in the failure note.
  runWrite(label, commands, cx, { done, expected = this.snapshot, index = false, refs, check } = {}) {
    if (!this.root || this.busy || this.contextKey() !== this.context) return;
    const { root, on, context } = this;
    this.busy = true;
    this.operation = label.toLowerCase();
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.verify(expected, { index, refs });
        if (check) await check();
        if (!this.isCurrent(context)) throw Error("The checkout changed.");
        for (const args of commands) {
          const result = typeof args === "function" ? await args() : await this.git(args, root, on, WRITE_TIMEOUT);
          if (result.code !== 0) throw Error((result.stderr || result.stdout).trim());
        }
        this.reload = Date.now();
        setShared("myazin-git.reload", { root, on: on ?? null, at: this.reload });
        if (done) notify({ title: done, level: "success", timeout: 3000 });
      } catch (error) {
        if (this.isCurrent(context)) this.failWrite(label, error);
      } finally {
        this.scan = null;
        this.busy = false;
        this.operation = null;
        this.refresh(cx);
        cx.notify();
      }
    });
  },

  // The repository's open pull requests, for the PRs tab (git/github.js). Read when the
  // tab shows and with each refresh while it does; the list stays while a new one loads.
  loadPRs(cx) {
    if (!this.repo || this.prsLoading) {
      if (!this.repo && this.root) this.prsError = "Not a GitHub repository";
      return;
    }
    const { repo, context } = this;
    const token = ++this.prsToken;
    this.prsLoading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const prs = await readRepoPRs(repo, this.radar?.me);
        if (token !== this.prsToken || !this.isCurrent(context)) return;
        this.prs = prs;
        this.prsError = null;
        this.prsAt = Date.now();
      } catch (error) {
        if (token === this.prsToken) {
          this.prsError = String(error?.message ?? error);
          this.prsAt = Date.now(); // A failing gh is retried on the same clock.
        }
      } finally {
        if (token === this.prsToken) this.prsLoading = false;
        cx.notify();
      }
    });
  },

  // Opening a file's diff marks it seen as it is now (git/viewed.js).
  markSeen(file, scope, cx) {
    const { root, on, context } = this;
    if (!root) return;
    cx.spawn(async (cx) => {
      await markViewed((args) => this.git(args, root, on), root, scope, file.path).catch(() => {});
      if (!this.isCurrent(context)) return;
      this.viewed = new Set(this.viewed ?? []).add(`${scope}:${file.path}`);
      cx.notify();
    });
  },

  syncNow(type, cx) {
    const labels = { pull: "Pull", push: "Push", publish: "Publish", fetch: "Fetch" };
    const done = {
      pull: `Pulled ${this.sync?.upstream ?? ""}`.trim(),
      push: `Pushed to ${this.sync?.upstream ?? ""}`.trim(),
      publish: `Published ${this.sync?.branch ?? ""}`.trim(),
      fetch: "Fetched",
    };
    this.runWrite(labels[type], syncCommands(type, this.sync), cx, { done: done[type] });
  },

  // Stashes untracked files too; `staged` keeps only what's in the index (git 2.35+).
  stashPush(staged, cx) {
    const message = this.message?.trim();
    const args = ["stash", "push", ...(staged ? ["--staged"] : ["--include-untracked"])];
    if (message) args.push("-m", message);
    this.runWrite("Stash", [args], cx, { index: true, done: staged ? "Stashed staged changes" : "Stashed changes" });
  },

  // Pop keeps the stash when applying it conflicts, so nothing is lost.
  stashPop({ ref, hash }, cx) {
    this.runWrite("Pop", [["stash", "pop", ref]], cx, { index: true, refs: [[ref, hash]], done: `Applied ${ref}` });
  },

  // ── History ───────────────────────────────────────────────────────────────

  resetCommits() {
    this.commits = [];
    this.remoteHead = null;
    this.behind = 0;
    this.commitsDone = false;
    this.commitsLoading = false;
    this.commitsError = null;
    this.selectedCommit = null;
    this.commitFiles = [];
    this.commitFilesLoading = false;
    this.commitFilesError = null;
    this.commitsToken = (this.commitsToken ?? 0) + 1;
    this.commitToken = (this.commitToken ?? 0) + 1;
  },

  // `more` appends the next page; otherwise this reloads the pages already shown.
  loadCommits(cx, more = false) {
    if (this.commitsLoading || !this.root || this.disposed) return;
    const stamp = this.historyStamp;
    if (!more && stamp && this.loadedStamp === stamp && !this.commitsError) return;
    if (!this.hasHead) {
      this.commits = [];
      this.commitsDone = true;
      return;
    }
    const { context, root, on } = this;
    const token = ++this.commitsToken;
    const isStale = () => token !== this.commitsToken || stamp !== this.historyStamp || !this.isCurrent(context);
    const pageSize = this.settings.limits.commits_per_page;
    const count = more ? pageSize : Math.max(pageSize, this.commits.length);
    const skip = more ? this.commits.length : 0;
    const git = (args) => this.git(args, root, on);

    this.commitsLoading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const page = await readLog(git, count, skip, this.snapshot?.meta?.head ? [this.snapshot.meta.head] : []);
        if (isStale()) return;
        if (!more) {
          const [behind, remoteHead] = await Promise.all([readBehind(git, this.committed), readRemoteHead(git, this.committed)]);
          if (isStale()) return;
          this.behind = behind;
          this.remoteHead = remoteHead;
        }
        this.loadedStamp = stamp;
        this.commits = more ? [...this.commits, ...page] : page;
        this.commitsDone = page.length < count;
        this.commitsError = null;
      } catch (error) {
        if (token === this.commitsToken) this.commitsError = error.message;
      } finally {
        if (token === this.commitsToken) {
          this.commitsLoading = false;
          if (stamp !== this.historyStamp && this.tab === "commit") this.loadCommits(cx);
          cx.notify();
        }
      }
      if (!isStale()) await this.loadCommitStats(this.commits, cx);
    });
  },

  // The totals of the listed commits. They need every commit's diff, far slower than the
  // log, so the list shows first. A commit never changes: its totals are read once.
  async loadCommitStats(commits, cx) {
    const { context, root, on } = this;
    this.commitStats ??= new Map();
    const missing = commits.map((c) => c.hash).filter((hash) => !this.commitStats.has(hash));
    for (let i = 0; i < missing.length; i += STATS_BATCH) {
      try {
        const read = await readLogStats((args) => this.git(args, root, on), missing.slice(i, i + STATS_BATCH));
        for (const [hash, stats] of read) this.commitStats.set(hash, stats);
      } catch {
        return; // The list reads fine without totals; the next load asks again.
      }
      if (this.disposed || !this.isCurrent(context)) return;
      cx.notify();
    }
  },

  // ── Commit and amend ──────────────────────────────────────────────────────

  setCommitMode(mode, cx) {
    if (
      !this.input ||
      !this.root ||
      this.busy ||
      this.contextKey() !== this.context ||
      (mode === "amend" && !this.hasHead)
    )
      return;
    // Leaving Amend takes back the message it loaded, unless it was edited.
    if (mode === "commit" && this.amendLoaded && this.message === this.amendLoaded) {
      this.message = "";
      this.input.set_value("");
    }
    this.amendLoaded = null;
    this.commitMode = mode;
    this.commitMenuOpen = false;
    this.note = null;
    this.amendHead = null;
    const token = ++this.amendToken;
    this.amendLoading = mode === "amend";
    cx.notify();
    if (mode !== "amend") return;
    const { context, root, on } = this;
    const revision = this.messageRevision;
    cx.spawn(async (cx) => {
      try {
        const result = await this.git(["log", "-1", "--format=%H%x00%B"], root, on);
        if (token !== this.amendToken || !this.isCurrent(context)) return;
        if (result.code !== 0) throw Error((result.stderr || result.stdout).trim());
        const separator = result.stdout.indexOf("\0");
        const head = result.stdout.slice(0, separator);
        if (separator < 0 || !/^[0-9a-f]{40,64}$/i.test(head))
          throw Error("Cannot read the latest commit.");
        this.amendHead = head;
        // Never replace a draft, or one edited while this read was running.
        if (!this.message.trim() && this.messageRevision === revision) {
          this.message = result.stdout.slice(separator + 1).trimEnd();
          this.input.set_value(this.message);
          this.amendLoaded = this.message;
        }
      } catch (error) {
        if (token === this.amendToken && this.isCurrent(context))
          this.note = `Cannot prepare amend: ${error.message}`;
      } finally {
        if (token === this.amendToken) {
          this.amendLoading = false;
          cx.notify();
        }
      }
    });
  },

  canCommit() {
    if (
      !this.input ||
      !this.message.trim() ||
      !this.root ||
      this.busy ||
      // Not `this.loading`: a refresh only reads (with --no-optional-locks), and
      // greying the button for every one made it blink.
      this.conflicts ||
      this.contextKey() !== this.context
    )
      return false;
    // A message-only amend is valid; a new commit needs something staged.
    return Boolean(
      this.commitMode === "amend"
        ? this.hasHead && this.amendHead && !this.amendLoading
        : this.stagedCount,
    );
  },

  // Both use the index as it is, never `-a`. A failure keeps the draft, and a
  // success keeps anything typed while it ran.
  commit(cx) {
    if (!this.canCommit()) return;
    const { root, on, context } = this;
    const draft = this.message;
    const amend = this.commitMode === "amend";
    const expected = this.amendHead;
    const snapshot = this.snapshot;
    this.busy = true;
    this.operation = amend ? "amend" : "commit";
    this.commitMenuOpen = false;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.verify(snapshot, { index: true });
        if (amend) {
          // Another tool may have moved HEAD since Amend was chosen.
          const head = await this.git(["rev-parse", "--verify", "HEAD"], root, on);
          if (head.code !== 0 || head.stdout.trim() !== expected)
            throw Error("The latest commit changed. Choose Amend again before retrying.");
        }
        const result = await this.git(
          ["commit", ...(amend ? ["--amend"] : []), "-m", draft.trim()],
          root,
          on,
          WRITE_TIMEOUT,
        );
        if (result.code !== 0) throw Error((result.stderr || result.stdout).trim());
        this.reload = Date.now();
        setShared("myazin-git.reload", { root, on: on ?? null, at: this.reload });
        if (this.isCurrent(context)) {
          if (this.message === draft) {
            this.message = "";
            this.input.set_value("");
          }
          this.commitMode = "commit";
          this.amendHead = null;
        }
      } catch (error) {
        if (this.isCurrent(context)) this.failWrite(amend ? "Amend" : "Commit", error);
      } finally {
        this.scan = null;
        this.busy = false;
        this.operation = null;
        this.refresh(cx);
        cx.notify();
      }
    });
  },

  openCommit(commit, cx) {
    const context = this.context;
    const token = ++this.commitToken;
    this.selectedCommit = commit;
    this.commitFiles = [];
    this.commitFilesError = null;
    this.commitFilesLoading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const files = await readCommitFiles((args) => this.git(args), commit.hash);
        if (token !== this.commitToken || !this.isCurrent(context)) return;
        this.commitFiles = files;
      } catch (error) {
        if (token === this.commitToken) this.commitFilesError = error.message;
      } finally {
        if (token === this.commitToken) {
          this.commitFilesLoading = false;
          cx.notify();
        }
      }
    });
  },
};
