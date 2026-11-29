// folders.js: the folder tree of the exclude dialog and the per-project store, without Herdr
// calls, so it runs in Node as it is. main.js reads the counts and the store and draws the rows.

// How a project is named in projects.json: its machine (or "local") and its repository root.
export const projectKey = (on, root) => `${on ?? "local"}:${root}`;

// The folders a project leaves out of file search, from projects.json's text.
export function projectExclude(text, on, root) {
  let store = {};
  try {
    store = JSON.parse(text ?? "{}") ?? {};
  } catch {
    return [];
  }
  const list = store?.[projectKey(on, root)]?.exclude;
  return Array.isArray(list) ? list.filter((x) => typeof x === "string" && x) : [];
}

// projects.json's text with this project's list replaced; an empty list drops the project.
export function storeWith(text, on, root, list) {
  let store = {};
  try {
    const read = JSON.parse(text ?? "{}");
    if (read && typeof read === "object" && !Array.isArray(read)) store = read;
  } catch {}
  const key = projectKey(on, root);
  if (list.length) store[key] = { ...(store[key] ?? {}), exclude: [...list].sort() };
  else delete store[key];
  return `${JSON.stringify(store, null, 2)}\n`;
}

// "count<TAB>folder" lines, as the counting script prints them, into a tree:
// { counts: Map(path → files under it), children: Map(parent path or "" → [paths]) }.
export function parseFolders(text) {
  const counts = new Map();
  const children = new Map();
  for (const line of (text ?? "").split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 1) continue;
    const path = line.slice(tab + 1);
    if (!path) continue;
    counts.set(path, Number(line.slice(0, tab)) || 0);
  }
  for (const path of counts.keys()) {
    const slash = path.lastIndexOf("/");
    const parent = slash < 0 ? "" : path.slice(0, slash);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(path);
  }
  // Biggest first: the folders worth leaving out are the ones with the most files.
  const order = (a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b);
  for (const list of children.values()) list.sort(order);
  return { counts, children };
}

// Whether `path` is left out by `list`: itself or a folder above it.
export function coveredBy(list, path) {
  return list.find((x) => path === x || path.startsWith(`${x}/`)) ?? null;
}

// Leaves `path` out, or brings it back. Leaving out a folder drops the folders under it from
// the list, which it now covers; a folder covered from above can't be brought back alone.
export function toggle(list, path) {
  if (list.includes(path)) return list.filter((x) => x !== path);
  if (coveredBy(list, path)) return list;
  return [...list.filter((x) => !x.startsWith(`${path}/`)), path];
}

// The rows on show. Without a filter, the open folders' children under each other; with one,
// every folder whose path holds it, biggest first, at most `most`.
export function folderRows({ tree, open, list, filter = "", most = 300 }) {
  const { counts, children } = tree;
  const row = (path, depth) => {
    const own = list.includes(path);
    const above = own ? null : coveredBy(list, path);
    return {
      kind: "folder",
      id: path,
      path,
      title: filter ? path : path.slice(path.lastIndexOf("/") + 1),
      depth,
      count: counts.get(path) ?? 0,
      has: (children.get(path)?.length ?? 0) > 0,
      open: open.has(path),
      state: own ? "on" : above ? "above" : "off",
    };
  };
  const needle = filter.trim().toLowerCase();
  if (needle) {
    const hits = [...counts.keys()].filter((p) => p.toLowerCase().includes(needle));
    hits.sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
    return hits.slice(0, most).map((p) => row(p, 0));
  }
  const out = [];
  const walk = (parent, depth) => {
    for (const path of children.get(parent) ?? []) {
      out.push(row(path, depth));
      if (open.has(path)) walk(path, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

// Groups digits by three with a thin space: 21 013.
export const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
