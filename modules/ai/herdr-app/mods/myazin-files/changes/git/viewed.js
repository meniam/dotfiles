// Viewed marks, after commit-review (Mantiq-com/herdr-commit-review, Apache-2.0; the idea,
// not its code): opening a file's diff marks it, and the mark holds the blob the file had
// then. When an agent or anyone changes the file, the blob differs and the mark is gone,
// so a dimmed row always means "seen exactly as it is now".
//
// localStorage "viewed": { "<root>\u0000<scope>\u0000<path>": blob }. Only the marked
// files are hashed on a refresh, so a checkout with thousands of changes costs no more.

const KEY = "viewed";
const MAX_MARKS = 2000; // Oldest marks go first; a mark is a few dozen bytes.

const markKey = (root, scope, path) => `${root}\u0000${scope}\u0000${path}`;

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function save(marks) {
  const keys = Object.keys(marks);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_MARKS))) delete marks[key];
  localStorage.setItem(KEY, JSON.stringify(marks));
}

// The blob each path has in a scope: the index for "staged", the work tree for "unstaged",
// HEAD for "committed". A missing file (deleted) reads as "-", so deleting it is a change too.
async function blobs(git, scope, paths) {
  const found = new Map();
  if (!paths.length) return found;
  if (scope === "unstaged") {
    // hash-object stops at a missing file, so the paths that exist go in one call.
    const listed = await git(["ls-files", "-z", "--cached", "--others", "--", ...paths]);
    const deleted = await git(["ls-files", "-z", "--deleted", "--", ...paths]);
    const gone = new Set((deleted.stdout ?? "").split("\0").filter(Boolean));
    const present = new Set((listed.stdout ?? "").split("\0").filter((p) => p && !gone.has(p)));
    const existing = paths.filter((p) => present.has(p));
    for (const p of paths) if (!present.has(p)) found.set(p, "-");
    if (existing.length) {
      const hashed = await git(["hash-object", "--", ...existing]);
      if (hashed.code === 0) {
        const ids = hashed.stdout.trim().split("\n");
        existing.forEach((p, i) => ids[i] && found.set(p, ids[i]));
      }
    }
    return found;
  }
  const args = scope === "staged" ? ["ls-files", "-s", "-z", "--"] : ["ls-tree", "-z", "HEAD", "--"];
  const listed = await git([...args, ...paths]);
  for (const entry of (listed.stdout ?? "").split("\0").filter(Boolean)) {
    // ls-files -s: "<mode> <blob> <stage>\t<path>"; ls-tree: "<mode> blob <blob>\t<path>".
    // The path runs from the first tab on and may hold tabs itself.
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const meta = entry.slice(0, tab);
    const path = entry.slice(tab + 1);
    const parts = meta.split(" ");
    found.set(path, scope === "staged" ? parts[1] : parts[2]);
  }
  for (const p of paths) if (!found.has(p)) found.set(p, "-");
  return found;
}

// Marks a file as seen as it is now.
export async function markViewed(git, root, scope, path) {
  if (!["staged", "unstaged", "committed"].includes(scope)) return;
  const blob = (await blobs(git, scope, [path])).get(path);
  if (!blob) return;
  const marks = load();
  delete marks[markKey(root, scope, path)];
  marks[markKey(root, scope, path)] = blob;
  save(marks);
}

// Which of this repository's marks still match: a Set of "<scope>:<path>". Marks whose
// file changed or left the list are dropped.
export async function checkViewed(git, root, listed) {
  const marks = load();
  const prefix = `${root}\u0000`;
  const byScope = new Map();
  // Marks to drop, with the value each had when checked.
  const stale = new Map();
  for (const key of Object.keys(marks)) {
    if (!key.startsWith(prefix)) continue;
    const [, scope, path] = key.split("\u0000");
    if (!listed.has(`${scope}:${path}`)) {
      stale.set(key, marks[key]);
      continue;
    }
    if (!byScope.has(scope)) byScope.set(scope, []);
    byScope.get(scope).push(path);
  }
  const seen = new Set();
  for (const [scope, paths] of byScope) {
    const now = await blobs(git, scope, paths);
    for (const path of paths) {
      const key = markKey(root, scope, path);
      if (now.get(path) === marks[key]) seen.add(`${scope}:${path}`);
      else stale.set(key, marks[key]);
    }
  }
  if (stale.size) {
    // Read the marks again: a file marked while git ran must stay marked, and a mark set
    // again since the check holds a new value and stays too.
    const fresh = load();
    for (const [key, value] of stale) if (fresh[key] === value) delete fresh[key];
    save(fresh);
  }
  return seen;
}
