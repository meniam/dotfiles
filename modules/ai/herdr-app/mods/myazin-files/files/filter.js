// The filter: every file under the folder, which names match, and the tree that shows them.
// Plain data, no Herdr calls.
import { sortEntries } from "./model.js";

export const MAX_MATCHES = 200;
export const MAX_INDEXED = 40000;

// A NUL-separated listing of files, relative to the folder on show, with the folders they're
// in added, since a list of files names a folder only through what's inside it. A listing that
// was cut short ends mid-name, so its last piece is dropped.
export function indexOf(stdout) {
  const text = String(stdout ?? "");
  // Stop scanning at the cap without splitting the rest of a large Git listing.
  const files = new Set();
  let capped = false;
  for (let start = 0; start < text.length; ) {
    const end = text.indexOf("\0", start);
    if (end < 0) {
      capped = true;
      break;
    }
    const path = text.slice(start, end).replace(/^\.\//, "");
    start = end + 1;
    if (!path || path === ".") continue;
    if (files.size >= MAX_INDEXED) {
      capped = true;
      break;
    }
    files.add(path);
  }
  const dirs = new Set();
  for (const file of files)
    for (let cut = file.lastIndexOf("/"); cut > 0; cut = file.lastIndexOf("/", cut - 1)) {
      const dir = file.slice(0, cut);
      if (dirs.has(dir)) break;
      dirs.add(dir);
    }
  return { files: [...files], dirs: [...dirs], capped };
}

// A file or folder matches when its name holds the query, or, for a query with a /, its path:
// exactly (the letters together) first, names that start with it first among them, then
// shorter paths; then fuzzily, as fzf and Myazin Search do (the letters in order, not
// together), the best score first. With dotfiles off, nothing whose path has a part starting
// with a dot matches. Each hit carries `marks`: the matched letters' places in its name.
export const isHidden = (path) => path.startsWith(".") || path.includes("/.");

// Each indexed path with its lower-case name and path and whether it's hidden, worked out once
// per index: a query typed letter by letter ran them all again for each letter.
const PREPARED = new WeakMap();
const LAST_SEARCH = new WeakMap();
function prepared(index) {
  let entries = PREPARED.get(index);
  if (!entries) {
    entries = [];
    const add = (path, dir) => {
      const lower = path.toLowerCase();
      entries.push({ path, dir, lower, name: lower.slice(lower.lastIndexOf("/") + 1), hidden: isHidden(path) });
    };
    for (const dir of index.dirs) add(dir, true);
    for (const file of index.files) add(file, false);
    PREPARED.set(index, entries);
  }
  return entries;
}

// Fuzzy score of the query `q` (lower case, no spaces) in `t` (lower case), with the matched
// places; null: no match. From Myazin Search (model.js fuzzyLower): word starts and runs of
// letters rank higher, long paths a little lower.
const WORD_START = new Set([..." \t:.-_/"]);
function fuzzy(q, t) {
  let score = 0;
  let at = 0;
  let run = 0;
  const hits = [];
  for (const ch of q) {
    const i = t.indexOf(ch, at);
    if (i < 0) return null;
    const start = i === 0 || WORD_START.has(t[i - 1]);
    run = i === at && hits.length ? run + 1 : 0;
    score += 1 + (start ? 6 : 0) + run * 3 - Math.min(i - at, 6) * 0.3;
    hits.push(i);
    at = i + 1;
  }
  return { score: score - t.length * 0.02, hits };
}

// Exact matches before fuzzy ones; exact: starting with the query, then shorter paths;
// fuzzy: higher score, then shorter paths.
const before = (a, b) =>
  a.exact !== b.exact ? a.exact
  : a.exact && a.early !== b.early ? a.early
  : !a.exact && a.score !== b.score ? a.score > b.score
  : a.path.length !== b.path.length ? a.path.length < b.path.length
  : a.path !== b.path ? a.path < b.path
  // A folder and a file of one path: the folder first, as the index lists them.
  : a.dir && !b.dir;

export function findMatches(index, query, { dotfiles = true } = {}) {
  const wanted = String(query ?? "").trim().toLowerCase();
  if (!wanted || !index) return { hits: [], more: false };
  const byPath = wanted.includes("/");
  // The best MAX_MATCHES in order, not every match sorted: tens of thousands of names took
  // most of a frame for each letter typed. A match goes in by binary search; an exact match
  // that can't make the list is turned away before one is made (`outranked`), and marks are
  // made only for those shown. (A heap made more comparisons and was slower in QuickJS.)
  const best = [];
  const outranked = (early, path) => {
    if (best.length < MAX_MATCHES) return false;
    const last = best[best.length - 1];
    if (!last.exact) return false;
    if (early !== last.early) return !early;
    return path.length !== last.path.length ? path.length > last.path.length : path >= last.path;
  };
  let count = 0;
  const squeezed = wanted.replace(/\s+/g, "");
  // Extending a query can only narrow the candidates within the same mode.
  // Keep even the ones outside the displayed top 200. Switching to a path
  // search, deleting text or toggling dotfiles starts from the complete index.
  const last = LAST_SEARCH.get(index);
  const source = last && last.byPath === byPath && last.dotfiles === dotfiles && wanted.startsWith(last.wanted)
    ? last.candidates : prepared(index);
  const candidates = [];
  for (const entry of source) {
    if (!dotfiles && entry.hidden) continue;
    const text = byPath ? entry.lower : entry.name;
    // Where the name starts in `text`, so marks count from the name.
    const nameAt = byPath ? entry.lower.length - entry.name.length : 0;
    const at = text.indexOf(wanted);
    let hit;
    if (at !== -1) {
      candidates.push(entry);
      count++;
      if (outranked(at === 0, entry.path)) continue;
      count--;
      hit = { path: entry.path, dir: entry.dir, exact: true, early: at === 0, score: 0, at, nameAt };
    }
    else {
      // A single letter already failed the exact search. Once overflow is known
      // and the list is all exact, only another exact hit can change the result.
      if (wanted.length === 1) continue;
      if (count > MAX_MATCHES && best[MAX_MATCHES - 1].exact) {
        // No scoring needed now, but this may be a fuzzy hit for the next letter.
        if (text.includes(squeezed.at(-1))) candidates.push(entry);
        continue;
      }
      const found = fuzzy(squeezed, text);
      if (!found) continue;
      candidates.push(entry);
      hit = { path: entry.path, dir: entry.dir, exact: false, early: false, score: found.score, found: found.hits, nameAt };
    }
    count++;
    if (best.length === MAX_MATCHES && !before(hit, best[best.length - 1])) continue;
    // A match better than the best so far goes first with no search: names that come worst
    // first (file40000 down to file00001) each do.
    let lo = 0;
    if (!best.length || !before(hit, best[0]))
      for (let hi = best.length; lo < hi; ) {
        const mid = (lo + hi) >> 1;
        if (before(best[mid], hit)) lo = mid + 1;
        else hi = mid;
      }
    best.splice(lo, 0, hit);
    if (best.length > MAX_MATCHES) best.pop();
  }
  LAST_SEARCH.set(index, { wanted, byPath, dotfiles, candidates });
  for (const hit of best) {
    if (hit.exact) {
      hit.marks = [];
      for (let i = Math.max(hit.at, hit.nameAt); i < hit.at + wanted.length; i++) hit.marks.push(i - hit.nameAt);
    } else hit.marks = hit.found.filter((i) => i >= hit.nameAt).map((i) => i - hit.nameAt);
  }
  return { hits: best.map(({ path, dir, marks }) => ({ path, dir, marks })), more: count > MAX_MATCHES };
}

// The matches as tree rows, each under the folders that hold it, in the tree's own order.
// A folder shows open when matches are inside it; a matching folder is marked as a hit.
export function matchRows(hits) {
  const top = new Map();
  for (const { path, dir, marks } of hits) {
    const parts = path.split("/");
    let level = top;
    parts.forEach((name, i) => {
      const last = i === parts.length - 1;
      let node = level.get(name);
      if (!node) level.set(name, (node = { name, dir: last ? dir : true, hit: false, marks: null, inside: new Map() }));
      if (last) {
        node.hit = true;
        node.marks = marks ?? null;
      }
      level = node.inside;
    });
  }
  const rows = [];
  // An explicit stack, not recursion: a path a few thousand folders deep overflows the QuickJS stack.
  const sorted = (level) => sortEntries([...level.values()]).map(({ name }) => level.get(name));
  const stack = [{ nodes: sorted(top), at: 0, prefix: "", depth: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.at >= frame.nodes.length) {
      stack.pop();
      continue;
    }
    const node = frame.nodes[frame.at++];
    const relative = frame.prefix ? `${frame.prefix}/${node.name}` : node.name;
    rows.push({ relative, name: node.name, dir: node.dir, depth: frame.depth, hit: node.hit, marks: node.marks, open: node.inside.size > 0 });
    if (node.inside.size) stack.push({ nodes: sorted(node.inside), at: 0, prefix: relative, depth: frame.depth + 1 });
  }
  return rows;
}

// The folders to open so a path shows in the tree: each one above it, and itself if a folder.
export function foldersTo(path, dir) {
  const parts = path.split("/");
  const count = dir ? parts.length : parts.length - 1;
  return Array.from({ length: count }, (_, i) => parts.slice(0, i + 1).join("/"));
}
