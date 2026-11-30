// Reading from Git, with no view state: each function takes a `git(args)` runner
// and returns plain data. Nothing here fetches, so it all reads the last fetch.
import { changedFiles, parseLog, commitFiles, githubRepo } from "./model.js";

const NO_HELPERS = ["--no-renames", "--no-ext-diff", "--no-textconv"];
const LOG_FORMAT = "--format=%H%x00%h%x00%an%x00%ae%x00%at%x00%P%x00%s%x00%b%x1e";

const lines = (text) => text.split("\n").filter(Boolean);

// `paths`, when given, limits the read to them: a diff tab needs its own file, and parsing
// a repository's 50 000 untracked files took 200 ms on each poll.
export async function readStatus(git, paths = null) {
  // `--literal-pathspecs`: a name like `[a].txt` is that file, not a pattern.
  const only = paths ? ["--", ...paths] : [];
  const literal = paths ? ["--literal-pathspecs"] : [];
  const status = await git([
    ...literal,
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    ...only,
  ]);
  if (status.code !== 0) throw Error(status.stderr || "Cannot read changes");

  const staged = await git([...literal, "diff", "--cached", "--numstat", "-z", ...NO_HELPERS, ...only]);
  const unstaged = await git([...literal, "diff", "--numstat", "-z", ...NO_HELPERS, ...only]);
  if (staged.code !== 0) throw Error(staged.stderr || "Cannot read change statistics");
  if (unstaged.code !== 0) throw Error(unstaged.stderr || "Cannot read change statistics");

  const head = await git(["rev-parse", "--verify", "HEAD"]);
  return {
    files: changedFiles(status.stdout, [staged.stdout, unstaged.stdout]),
    hasHead: head.code === 0,
  };
}

// The current branch, and "owner/repo" when origin is on GitHub.
export async function readBranchAndRepo(git) {
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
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
async function comparisonRef(git) {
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
export async function readCommitted(git, previous, fileLimit) {
  try {
    const against = await comparisonRef(git);
    if (!against) return null;

    const base = await git(["merge-base", "HEAD", against.ref]);
    const head = await git(["rev-parse", "--verify", "HEAD"]);
    if (base.code !== 0 || head.code !== 0) return null;
    const from = base.stdout.trim();
    const key = `${from}:${head.stdout.trim()}`;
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

export async function readLog(git, count, skip) {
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
  ]);
  if (log.code !== 0) throw Error(log.stderr || "Cannot read history");
  return parseLog(log.stdout);
}

export async function readCommitFiles(git, hash) {
  // Together, --numstat and --name-status print only the last, so ask twice.
  const show = (flag) =>
    git(["show", "--diff-merges=first-parent", "--format=", ...NO_HELPERS, flag, "-z", hash]);
  const numstat = await show("--numstat");
  const names = await show("--name-status");
  if (numstat.code !== 0 || names.code !== 0) {
    throw Error(numstat.stderr || names.stderr || "Cannot read commit");
  }
  return commitFiles(numstat.stdout, names.stdout);
}

// The branch against its upstream, for the sync button: pull when behind, push when
// ahead, publish a branch that has none, else fetch (as git-changes and Zed choose).
export async function readSync(git) {
  const branch = await git(["symbolic-ref", "-q", "--short", "HEAD"]);
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"]);
  const remotes = await git(["remote"]);
  const sync = {
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    hasHead: head.code === 0,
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

const STASH_FORMAT = "--format=%gd%x1f%s%x1f%ct";

// Stashes, newest first: { ref, message, time }.
export async function readStashes(git) {
  const list = await git(["stash", "list", STASH_FORMAT]);
  if (list.code !== 0) return [];
  return lines(list.stdout).map((line) => {
    const [ref, message, time] = line.split("\x1f");
    return { ref, message: message ?? "", time: Number(time) || 0 };
  });
}
