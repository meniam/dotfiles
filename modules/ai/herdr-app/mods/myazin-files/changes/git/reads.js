import { checkout, decodeStatus, statusArgs } from "./snapshot.js";
// Reading from Git, with no view state: each function takes a `git(args)` runner
// and returns plain data. Nothing here fetches, so it all reads the last fetch.
import { changedFiles, parseLog, parseLogStats, commitFiles, githubRepo } from "./model.js";

const NO_HELPERS = ["--no-renames", "--no-ext-diff", "--no-textconv"];
const LOG_FORMAT = "--format=%H%x00%h%x00%an%x00%ae%x00%at%x00%P%x00%s%x00%b%x1e";

const lines = (text) => text.split("\n").filter(Boolean);

// The two halves of one panel receive the same watch event a few frames apart.
// Share one read only across consumers, never across hosts or successive reads
// by the same consumer. A Git write invalidates the slot.
export function panelStatus(panel, consumer, cwd, on) {
  const prior = panel.scan;
  const now = Date.now();
  if (prior && prior.consumer !== consumer && prior.cwd === cwd && prior.on === on && now - prior.at < 350) {
    panel.scan = null;
    return prior.task;
  }
  const task = (async () => {
    const at = await checkout(args => panel.git(args, cwd, on));
    if (!at) return { top: { code: 1 } };
    const status = decodeStatus(await panel.git([...statusArgs, "--ignored=matching"], at.root, on));
    return { top: { code: 0, stdout: at.root + "\n" }, status, at };
  })();
  panel.scan = { consumer, cwd, on, at: now, task };
  return task;
}

// `paths`, when given, limits the read to them: a diff tab needs its own file, and parsing
// a repository's 50 000 untracked files took 200 ms on each poll.
export async function readStatus(git, paths = null, sharedStatus = null) {
  // `--literal-pathspecs`: a name like `[a].txt` is that file, not a pattern.
  const only = paths ? ["--", ...paths] : [];
  const literal = paths ? ["--literal-pathspecs"] : [];
  const status = sharedStatus ?? decodeStatus(await git([...literal, ...statusArgs, ...only]));
  if (status.code !== 0) throw Error(status.stderr || "Cannot read changes");

  const [staged, unstaged, head] = await Promise.all([
    git([...literal, "diff", "--cached", "--numstat", "-z", ...NO_HELPERS, ...only]),
    git([...literal, "diff", "--numstat", "-z", ...NO_HELPERS, ...only]),
    status.meta ? { code: status.meta.head ? 0 : 1 } : git(["rev-parse", "--verify", "HEAD"]),
  ]);
  if (staged.code !== 0) throw Error(staged.stderr || "Cannot read change statistics");
  if (unstaged.code !== 0) throw Error(unstaged.stderr || "Cannot read change statistics");

  return {
    files: changedFiles(status.stdout, [staged.stdout, unstaged.stdout]),
    hasHead: head.code === 0, meta: status.meta,
  };
}

// The current branch, and "owner/repo" when origin is on GitHub.
export async function readBranchAndRepo(git, meta) {
  const branch = meta ? { code: 0, stdout: meta.branch ?? "HEAD" } : await git(["rev-parse", "--abbrev-ref", "HEAD"]);
  // shortcut: only GitHub remotes get a commit link, upgrade when another host is needed.
  const origin = await git(["remote", "get-url", "origin"]);
  return {
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    repo: origin.code === 0 ? githubRepo(origin.stdout) : null,
  };
}

// What to compare HEAD with: its upstream, or on a branch never pushed, the
// remote's default branch. Null with neither.
// shortcut: a branch pushed without an upstream compares with the default branch, upgrade by also trying <remote>/<branch>.
async function comparisonRef(git, meta) {
  if (meta?.upstream) return { ref: "@{u}", name: meta.upstream };
  const upstream = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (upstream.code === 0) return { ref: "@{u}", name: upstream.stdout.trim() };

  const ref = "refs/remotes/origin/HEAD";
  const defaultBranch = await git(["symbolic-ref", "--short", ref]);
  if (defaultBranch.code === 0 && defaultBranch.stdout.trim()) {
    return { ref, name: defaultBranch.stdout.trim() };
  }
  return null;
}

// The files and commits HEAD has over that ref. `previous` is the last result:
// this runs with every status poll, and only a new commit or fetch can change it.
export async function readCommitted(git, previous, fileLimit, meta) {
  try {
    const against = await comparisonRef(git, meta);
    if (!against) return null;

    const base = await git(["merge-base", "HEAD", against.ref]);
    const head = meta?.head ? { code: 0, stdout: meta.head } : await git(["rev-parse", "--verify", "HEAD"]);
    if (base.code !== 0 || head.code !== 0) return null;
    const from = base.stdout.trim();
    const key = JSON.stringify([from, head.stdout.trim(), against.name, fileLimit]);
    if (previous?.key === key) return previous;

    const numstat = await git(["diff", ...NO_HELPERS, "--numstat", "-z", from, "HEAD"]);
    const names = await git(["diff", ...NO_HELPERS, "--name-status", "-z", from, "HEAD"]);
    const commits = await git(["rev-list", `${from}..HEAD`]);
    if (numstat.code !== 0 || names.code !== 0 || commits.code !== 0) return null;

    const files = commitFiles(numstat.stdout, names.stdout);
    return {
      key,
      base: from,
      ref: against.ref,
      name: against.name,
      total: files.length,
      files: files.slice(0, fileLimit),
      unpushed: new Set(lines(commits.stdout)),
    };
  } catch {
    return null;
  }
}

// The remote's default branch: its name, how far behind it we are, and which
// commits it lacks. Null when the clone never recorded one.
export async function readRemoteHead(git, committed) {
  const remote = committed?.name.split("/")[0] ?? "origin";
  const ref = `refs/remotes/${remote}/HEAD`;
  const target = await git(["symbolic-ref", "--short", ref]);
  if (target.code !== 0 || !target.stdout.trim()) return null;

  const base = await git(["merge-base", "HEAD", ref]);
  if (base.code !== 0) return null;
  const behind = await git(["rev-list", "--count", `HEAD..${ref}`]);
  const ahead = await git(["rev-list", `${base.stdout.trim()}..HEAD`]);
  if (behind.code !== 0 || ahead.code !== 0) return null;

  return {
    name: `${remote}/HEAD`,
    target: target.stdout.trim(),
    behind: Number(behind.stdout) || 0,
    ahead: new Set(lines(ahead.stdout)),
  };
}

// How many commits the compared ref has that HEAD lacks.
export async function readBehind(git, committed) {
  if (!committed) return 0;
  const behind = await git(["rev-list", "--count", `HEAD..${committed.ref}`]);
  return behind.code === 0 ? Number(behind.stdout) || 0 : 0;
}

// `extra`: more arguments for `git log`, such as the search's --grep or a hash.
export async function readLog(git, count, skip, extra = []) {
  const log = await git([
    "log",
    "--no-color",
    // Every child before its parents, which the graph's lanes rely on.
    "--date-order",
    LOG_FORMAT,
    "-n",
    String(count),
    "--skip",
    String(skip),
    ...extra,
  ]);
  if (log.code !== 0) throw Error(log.stderr || "Cannot read history");
  return parseLog(log.stdout);
}

// How many files and lines each commit changed: a Map by hash. A merge counts against its
// first parent, as its file list does.
export async function readLogStats(git, hashes) {
  const log = await git([
    "log", "--no-walk=unsorted", "--no-color", "--diff-merges=first-parent", ...NO_HELPERS,
    "--shortstat", "--format=%x1e%H", ...hashes, "--",
  ]);
  if (log.code !== 0) throw Error(log.stderr || "Cannot read commit statistics");
  return parseLogStats(log.stdout);
}

export async function readCommitFiles(git, hash) {
  // Together, --numstat and --name-status print only the last, so ask twice.
  const show = (flag) =>
    git(["show", "--diff-merges=first-parent", "--format=", ...NO_HELPERS, flag, "-z", hash]);
  const [numstat, names] = await Promise.all([show("--numstat"), show("--name-status")]);
  if (numstat.code !== 0 || names.code !== 0) {
    throw Error(numstat.stderr || names.stderr || "Cannot read commit");
  }
  return commitFiles(numstat.stdout, names.stdout);
}

// The branch against its upstream, for the sync button: pull when behind, push when
// ahead, publish a branch that has none, else fetch (as git-changes and Zed choose).
export async function readSync(git, hasHead, meta) {
  if (meta) {
    const remotes = await git(["remote"]);
    const { branch, upstream, ahead, behind } = meta;
    return { branch, upstream, ahead, behind, hasHead, remote: lines(remotes.stdout ?? "")[0] ?? null };
  }
  const branch = await git(["symbolic-ref", "-q", "--short", "HEAD"]);
  if (hasHead === undefined) hasHead = (await git(["rev-parse", "--verify", "-q", "HEAD"])).code === 0;
  const remotes = await git(["remote"]);
  const sync = {
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    hasHead,
    remote: lines(remotes.stdout ?? "")[0] ?? null,
    upstream: null,
    ahead: 0,
    behind: 0,
  };
  const upstream = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (upstream.code !== 0) return sync;
  sync.upstream = upstream.stdout.trim();
  const counts = await git(["rev-list", "--left-right", "--count", "@{u}...HEAD"]);
  if (counts.code === 0) {
    const [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number);
    sync.behind = behind || 0;
    sync.ahead = ahead || 0;
  }
  return sync;
}

// What the sync button does now: { type, label, count }.
export function syncAction(sync) {
  if (!sync?.remote) return null;
  if (sync.upstream && sync.behind > 0) return { type: "pull", label: "Pull", count: sync.behind, icon: "arrow-down" };
  if (sync.upstream && sync.ahead > 0) return { type: "push", label: "Push", count: sync.ahead, icon: "arrow-up" };
  if (!sync.upstream && sync.branch && sync.hasHead) return { type: "publish", label: "Publish", icon: "cloud-upload" };
  return { type: "fetch", label: "Fetch", icon: "refresh" };
}

// The commands behind an action. Pull only fast-forwards: a merge or rebase is the
// person's call in a terminal. Push never forces.
export function syncCommands(type, sync) {
  if (type === "pull") return [["pull", "--ff-only"]];
  if (type === "push") return [["push"]];
  if (type === "publish") return [["push", "--set-upstream", sync.remote, sync.branch]];
  return [["fetch", "--prune"]];
}

const STASH_FORMAT = "--format=%gd%x1f%H%x1f%ct%x1f%s";

// Stashes, newest first: { ref, message, time }.
export async function readStashes(git) {
  const list = await git(["stash", "list", STASH_FORMAT]);
  if (list.code !== 0) return [];
  return lines(list.stdout).map((line) => {
    const [ref, hash, time, ...parts] = line.split("\x1f");
    const message = parts.join("\x1f");
    return { ref, hash, message: message ?? "", time: Number(time) || 0 };
  });
}
