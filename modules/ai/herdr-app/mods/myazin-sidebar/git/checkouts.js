// Reading a space's checkout from Git, with no view state.
import { exec } from "herdr";

const basename = (path) => path.replace(/\/+$/, "").split("/").pop();

// A Git read that hangs (a lock, a slow mount) must not hold up the whole list.
const GIT_TIMEOUT_MS = 10000;

// The first terminal defines a space's checkout, not whichever pane is focused.
// Pass a panes() snapshot: each API call copies the full pane list.
export function spaceFolder(space, paneList) {
  const tabIDs = new Set((space.tabs ?? []).map((tab) => tab.id));
  return paneList.find((pane) => tabIDs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
}

// A checkout or repo key is JSON of [machine, path]; the tick asks for its parts often.
export const keyParts = new Map();
export const partsOf = (key) => {
  let parts = keyParts.get(key);
  if (!parts) keyParts.set(key, (parts = JSON.parse(key)));
  return parts;
};

// The first terminal in each space defines its checkout. Index the pane list once.
export function checkoutSnapshot(sp, ps) {
  const spaceByTab = new Map();
  for (const w of sp) {
    for (const tab of w.tabs ?? []) spaceByTab.set(tab.id, w.id);
  }
  const firstPaneBySpace = new Map();
  for (const p of ps) {
    if (!p.cwd) continue;
    const sid = spaceByTab.get(p.tab);
    if (sid !== undefined && !firstPaneBySpace.has(sid)) firstPaneBySpace.set(sid, p);
  }
  const checkoutKeyBySpace = new Map();
  for (const w of sp) {
    const firstPane = firstPaneBySpace.get(w.id);
    const folder = firstPane?.cwd || w.folder;
    checkoutKeyBySpace.set(w.id, JSON.stringify([w.machine ?? null, folder]));
  }
  return { spaceByTab, firstPaneBySpace, checkoutKeyBySpace };
}

export const checkoutKey = (space, paneList) =>
  JSON.stringify([space.machine ?? null, spaceFolder(space, paneList)]);

// Both runs, finished: a read isn't done while one of its pair still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// Branch, ahead/behind and repository, or null if this isn't a repository.
// Throws when Git couldn't be asked, so the caller keeps what it knew.
// Ref-only reads: they don't scan the worktree and don't wake the index watch.
// Two processes, side by side: rev-parse names the top, the shared .git folder and the
// branch at once, and rev-list counts against the upstream (it fails harmlessly without
// one, or outside a repository). A repository with no commit yet costs one more.
export async function readCheckout(cwd, on) {
  const git = (args) => exec("git", args, { cwd, on, timeout: GIT_TIMEOUT_MS });
  const [head, counts] = await both(
    git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--symbolic-full-name", "HEAD"]),
    git(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]),
  );
  const [root = "", repo = "", ref = ""] = head.stdout.split("\n");
  let name = ref;
  if (head.code !== 0) {
    // Only Git's own "no" is remembered as no repo; anything else is asked again.
    if (/not a git repository/i.test(head.stderr ?? "")) return null;
    if (!root || !repo) throw new Error("Cannot read repository metadata");
    // No commit yet: HEAD names a branch that doesn't exist, so rev-parse can't resolve it.
    const symbolic = await git(["symbolic-ref", "-q", "HEAD"]);
    name = symbolic.code === 0 ? symbolic.stdout.trim() : "HEAD";
  }
  const info = {
    name: repo.endsWith("/.git") ? basename(repo.slice(0, -5)) : basename(repo).replace(/\.git$/, ""),
    // A detached HEAD reads as HEAD itself.
    branch: name.startsWith("refs/heads/") ? name.slice("refs/heads/".length) : "(detached)",
    ahead: 0,
    behind: 0,
    repo: JSON.stringify([on, repo]),
    // The repo's own .git folder names it; a worktree's top differs from it.
    linked: repo !== `${root}/.git`,
  };
  if (counts.code === 0) {
    const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
    info.ahead = ahead || 0;
    info.behind = behind || 0;
  }
  return info;
}
