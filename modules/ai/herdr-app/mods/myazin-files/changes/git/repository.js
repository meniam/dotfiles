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
  readStatus,
  readBranchAndRepo,
  readCommitted,
  readRemoteHead,
  readBehind,
  readLog,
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
  hidden() {
    if (this.mode !== "sidebar") return false;
    // Inside Myazin Files' panel, Git reads on while its Files tab shows: the Changes and
    // Commits tabs above the tree show its counts. Hidden only with the panel or the window.
    if (this.hostFiles)
      return !panelShown(layout(), "myazin-files") || appWindow()?.visible === false;
    return !panelShown(layout(), "myazin-files", "changes") || appWindow()?.visible === false;
  },

  refresh(cx) {
    if (checking() || this.loading || this.busy) return;
    if (this.hidden()) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const { cwd, on } = this.location();
    const context = this.contextKey();
    if (context !== this.context) this.startNewContext(context);
    if (!cwd) return;

    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.readRepository(cwd, on, context, cx);
      } catch (error) {
        if (this.isCurrent(context)) this.error = error.message;
      } finally {
        this.loading = false;
        cx.notify();
        // The diff tab moved to another file while its status was read: read for that one.
        if (this.awaitStatus) this.refresh(cx);
      }
    });
  },

  // Forget everything about the last repository, including diffs still loading.
  startNewContext(context) {
    this.context = context;
    this.root = null;
    this.files = [];
    this.committed = null;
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
    const top = await this.git(["rev-parse", "--show-toplevel"], cwd, on);
    if (!this.isCurrent(context)) return;
    if (top.code !== 0) {
      this.root = null;
      this.files = [];
      this.error = "Not a Git repository";
      return;
    }

    const root = top.stdout.trim();
    const git = (args) => this.git(args, root, on);
    // A diff tab reads the status of its own file only (statusFor); the side panel reads all.
    const only = this.mode !== "sidebar" && this.path && !COMMIT_SCOPES.includes(this.scope) ? this.path : null;
    const status = await readStatus(git, only ? [only] : null);
    if (!this.isCurrent(context)) return;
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
    this.watch(root, cx);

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
    const committed = await readCommitted(git, this.committed, this.settings.limits.files);
    const { branch, repo } = await readBranchAndRepo(git);
    const sync = await readSync(git);
    const stashes = await readStashes(git);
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
    if (this.tab === "commit") this.loadCommits(cx);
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
  watch(root, cx) {
    if (checking() || this.on || this.watchState?.root === root) return;
    const state = { root, request: watchFolder(root) };
    this.watchState = state;
    this.watched = root;
    cx.spawn(async (cx) => {
      try {
        while (this.watchState === state) {
          await state.request;
          if (this.watchState !== state) return;
          this.refresh(cx);
          if (this.watchState !== state) return;
          state.request = watchFolder(root);
        }
      } catch {
        if (this.watchState === state) this.stopWatching();
      }
    });
  },

  stopWatching() {
    const state = this.watchState;
    this.watchState = null;
    this.watched = null;
    state?.request?.cancel?.();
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
    const commands = path ? [this.indexArgs(action, path)] : this.bulkIndexCommands(action);
    const root = this.root;
    const on = this.on;
    this.busy = true;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        for (const args of commands) {
          const result = await this.git(args, root, on, WRITE_TIMEOUT);
          if (result.code !== 0) throw Error((result.stderr || result.stdout).trim());
        }
        this.reload = Date.now();
        setShared("myazin-git.reload", { root, on: on ?? null, at: this.reload });
      } catch (error) {
        this.failWrite(action === "stage" ? "Stage" : "Unstage", error);
      } finally {
        this.busy = false;
        this.refresh(cx);
        cx.notify();
      }
    });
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
  runWrite(label, commands, cx, { done } = {}) {
    if (!this.root || this.busy || this.contextKey() !== this.context) return;
    const { root, on, context } = this;
    this.busy = true;
    this.operation = label.toLowerCase();
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        for (const args of commands) {
          const result = await this.git(args, root, on, WRITE_TIMEOUT);
          if (result.code !== 0) throw Error((result.stderr || result.stdout).trim());
        }
        this.reload = Date.now();
        setShared("myazin-git.reload", { root, on: on ?? null, at: this.reload });
        if (done) notify({ title: done, level: "success", timeout: 3000 });
      } catch (error) {
        if (this.isCurrent(context)) this.failWrite(label, error);
      } finally {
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
    this.runWrite("Stash", [args], cx, { done: staged ? "Stashed staged changes" : "Stashed changes" });
  },

  // Pop keeps the stash when applying it conflicts, so nothing is lost.
  stashPop(ref, cx) {
    this.runWrite("Pop", [["stash", "pop", ref]], cx, { done: `Applied ${ref}` });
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
    if (this.commitsLoading || !this.root) return;
    if (!this.hasHead) {
      this.commitsDone = true;
      return;
    }
    const context = this.context;
    const token = ++this.commitsToken;
    const isStale = () => token !== this.commitsToken || !this.isCurrent(context);
    const pageSize = this.settings.limits.commits_per_page;
    const count = more ? pageSize : Math.max(pageSize, this.commits.length);
    const skip = more ? this.commits.length : 0;
    const git = (args) => this.git(args);

    this.commitsLoading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const page = await readLog(git, count, skip);
        if (isStale()) return;
        if (!more) {
          const behind = await readBehind(git, this.committed);
          const remoteHead = await readRemoteHead(git, this.committed);
          if (isStale()) return;
          this.behind = behind;
          this.remoteHead = remoteHead;
        }
        this.commits = more ? [...this.commits, ...page] : page;
        this.commitsDone = page.length < count;
        this.commitsError = null;
      } catch (error) {
        if (token === this.commitsToken) this.commitsError = error.message;
      } finally {
        if (token === this.commitsToken) {
          this.commitsLoading = false;
          cx.notify();
        }
      }
    });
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
    const shownBranch = this.branch;
    this.busy = true;
    this.operation = amend ? "amend" : "commit";
    this.commitMenuOpen = false;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // A commit lands on whatever branch is checked out when it runs. Another terminal
        // may have switched since the panel showed this one (git-graph checks the same).
        const branch = await this.git(["symbolic-ref", "-q", "--short", "HEAD"], root, on);
        if (![0, 1].includes(branch.code)) throw Error("Cannot verify the current branch. Refresh and retry.");
        const current = branch.code === 0 ? branch.stdout.trim() : "HEAD";
        if (shownBranch && current !== shownBranch)
          throw Error(`The branch changed to ${current}. Check the changes and commit again.`);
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
